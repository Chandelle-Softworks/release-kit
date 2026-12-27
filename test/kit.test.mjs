// Runs the ThinkPad path end to end with throwaway keys and stand-ins for Nutcracker and GitHub: node --test
// It needs a JDK and the Android build-tools, and touches nothing outside a temporary folder.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, test } from 'node:test';
import { KIT, androidHome, apksigner } from '../lib/tools.mjs';
import { rounds } from '../lib/rounds.mjs';
import { fingerprint, isSigned, parseKey, signApk } from '../lib/sign.mjs';

const box = mkdtempSync(join(tmpdir(), 'release-kit-test-'));
after(() => rmSync(box, { recursive: true, force: true }));
const vaultFile = join(box, 'vault.json'), hub = join(box, 'hub.json'), source = join(box, 'source');
const env = { ...process.env, GITHUB_ACTIONS: '', RELEASE_KIT_WORK: join(box, 'work'), RELEASE_KIT_SOURCE: `file://${source.replaceAll('\\', '/').replace(/^(?=[A-Z]:)/i, '/')}`,
  RELEASE_KIT_NUTCRACKER: join(KIT, 'fakes/fake-nutcracker.mjs'), FAKE_VAULT: vaultFile, FAKE_HUB: hub, NODE_OPTIONS: `--import=${new URL('../fakes/fake-gh.mjs', import.meta.url)}` };
delete env.NODE_TEST_CONTEXT;
const kit = (args, more = {}) => { const r = spawnSync(process.execPath, [join(KIT, 'release.mjs'), ...args], { encoding: 'utf8', env: { ...env, ...more } }); return { code: r.status, text: r.stdout + r.stderr }; };
const vault = () => JSON.parse(readFileSync(vaultFile, 'utf8')), github = () => JSON.parse(readFileSync(hub, 'utf8'));
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, stdio: 'pipe' });

const keys = {};
function makeKey(name) {
  const file = join(box, `${name}.p12`);
  execFileSync('keytool', ['-genkeypair', '-keystore', file, '-storetype', 'PKCS12', '-alias', name, '-keyalg', 'RSA', '-keysize', '2048', '-validity', '30', '-dname', `CN=${name}`, '-storepass', `word-${name}`], { stdio: 'pipe' });
  const key = { keystore: readFileSync(file).toString('base64'), password: `word-${name}` };
  return { ...key, certificate: fingerprint(key) };
}
const APPS = ['one', 'two', 'three'];
before(() => {
  // A bare app: a manifest, and nothing in it
  const platform = join(androidHome(), 'platforms', readdirSync(join(androidHome(), 'platforms')).pop(), 'android.jar');
  const tools = join(apksigner(), '../..');
  const entries = {};
  APPS.forEach((name, i) => {
    const k = keys[name] = makeKey(name), src = join(source, name), old = name === 'two';
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'AndroidManifest.xml'), `<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="test.${name}" android:versionCode="1" android:versionName="1.0.${i}"><uses-sdk android:minSdkVersion="26" android:targetSdkVersion="35"/><application/></manifest>`);
    execFileSync(join(tools, 'aapt2'), ['link', '-o', join(src, 'made.apk'), '-I', platform, '--manifest', join(src, 'AndroidManifest.xml')], { stdio: 'pipe' });
    const number = 1000000 + i * 10;
    // "two" keeps its key the older way, in a pair of entries
    if (old) { entries[number] = { name: `${name} key`, value: k.keystore }; entries[number + 1] = { name: `${name} word`, value: k.password }; } else entries[number] = { name: `${name} key`, value: JSON.stringify({ keystore: k.keystore, password: k.password }) };
    writeFileSync(join(src, 'release.json'), JSON.stringify({ app: name, name: `App ${name}`, repo: `Chandelle-Softworks/${name}`, planner: name, public: name === 'one', version: { file: 'AndroidManifest.xml', match: 'versionName="([^"]+)"' }, check: ['test -f made.apk'],
      android: { build: 'mkdir -p dist && cp made.apk dist/unsigned.apk', unsigned: 'dist/unsigned.apk', file: `${name}-v{version}.apk`, permanent: name === 'one' ? 'One.apk' : undefined, certificate: k.certificate, nutcracker: old ? { key: number, password: number + 1 } : { key: number } } }));
    git(src, 'init', '-q', '-b', 'main'); git(src, 'add', '.'); git(src, 'commit', '-qm', 'x');
  });
  writeFileSync(vaultFile, JSON.stringify({ entries, approvals: [], requests: [], answer: 'yes' }));
  writeFileSync(hub, JSON.stringify({ releases: {}, files: {}, secrets: {}, next: 1 }));
});

test('three apps are signed with one approval, each with its own key', () => {
  let r = kit(['local', 'prepare', ...APPS]);
  assert.equal(r.code, 0, r.text);
  r = kit(['local', 'sign']);
  assert.equal(r.code, 0, r.text);
  assert.equal(vault().approvals.length, 1);
  APPS.forEach((n, i) => assert.ok(isSigned(join(box, 'work', n, 'out', `${n}-v1.0.${i}.apk`), keys[n].certificate), n));
  const everything = r.text + APPS.map((n) => readFileSync(join(box, 'work', n, 'state.json'), 'utf8')).join('');
  for (const n of APPS) assert.ok(!everything.includes(keys[n].password) && !everything.includes(keys[n].keystore.slice(0, 60)), 'a key showed up in the output');
});

test('they are released, and only the public one goes to chandelle-releases', () => {
  const r = kit(['local', 'publish']);
  assert.equal(r.code, 0, r.text);
  const h = github(), pub = h.releases['Chandelle-Softworks/chandelle-releases'];
  assert.deepEqual(pub.map((x) => x.tag_name), ['one-v1.0.0', 'one-latest']);
  assert.equal(pub[1].assets[0].digest, pub[0].assets[0].digest);
  assert.equal(pub[1].assets[0].name, 'One.apk');
  assert.equal(JSON.parse(h.files['one/latest.json']).platforms.android.version, '1.0.0');
  for (const n of APPS) assert.equal(h.releases[`Chandelle-Softworks/${n}`][0].draft, false);
  const told = vault().requests.filter((q) => q.method === 'PUT').map((q) => q.body.installers[0].url);
  assert.equal(told.length, 3);
  assert.ok(told.some((u) => u.includes('chandelle-releases/releases/download/one-v1.0.0/one-v1.0.0.apk')));
});

test('a second machine releasing the same version offers the file that is already out', () => {
  const out = github().releases['Chandelle-Softworks/one'][0].assets[0].digest;
  const app = join(source, 'one');
  mkdirSync(join(app, 'dist/release'), { recursive: true });
  writeFileSync(join(app, 'dist/release/one-v1.0.0.apk'), 'another build');
  const r = spawnSync(process.execPath, [join(KIT, 'release.mjs'), 'publish'], { cwd: app, encoding: 'utf8', env: { ...env, GITHUB_REF_NAME: 'v1.0.0' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /already has one-v1\.0\.0\.apk/);
  assert.equal(github().releases['Chandelle-Softworks/one'][0].assets[0].digest, out);
});

test('a refused approval signs nothing, and trying again works', () => {
  writeFileSync(vaultFile, JSON.stringify({ ...vault(), answer: 'no', approvals: [] }));
  assert.equal(kit(['local', 'prepare', 'two']).code, 0);
  const r = kit(['local', 'sign']);
  assert.equal(r.code, 1);
  assert.match(r.text, /not approved/i);
  assert.ok(!existsSync(join(box, 'work/two/out/two-v1.0.1.apk')));
  assert.match(kit(['local', 'publish', 'two']).text, /not signed yet/);
  writeFileSync(vaultFile, JSON.stringify({ ...vault(), answer: 'yes' }));
  assert.equal(kit(['local', 'sign']).code, 0);
});

test('a wrong key, a wrong password and a missing key all stop', () => {
  const from = join(source, 'one/made.apk'), to = join(box, 'no.apk');
  assert.throws(() => signApk(from, to, keys.one.certificate, keys.two), /not the app's permanent key/);
  assert.throws(() => signApk(from, to, keys.one.certificate, { ...keys.one, password: 'nope' }), /password does not fit/);
  assert.throws(() => parseKey(keys.one.keystore), /without its password/);
  assert.ok(!existsSync(to));
  cpSync(from, join(source, 'one/dist/release/unsigned.apk'));
  const r = spawnSync(process.execPath, [join(KIT, 'release.mjs'), 'sign'], { cwd: join(source, 'one'), encoding: 'utf8', env: { ...env, ANDROID_SIGNING_KEY: '' } });
  assert.equal(r.status, 1);
});

test('a long batch is split so the approval window fits on the screen', () => {
  const jobs = Array.from({ length: 24 }, () => ({ entries: { key: 1, password: 2 } }));
  assert.deepEqual(rounds(jobs).map((r) => r.length), [10, 10, 4]);
  assert.deepEqual(rounds([...jobs.slice(0, 9), { entries: { key: 1 } }, ...jobs.slice(0, 1)]).map((r) => r.length), [10, 1]);
  assert.equal(rounds(jobs.slice(0, 1), 1).length, 1);
});

test('a new app gets a key that is kept and proved before GitHub has it', () => {
  writeFileSync(vaultFile, JSON.stringify({ ...vault(), answer: 'spoil' }));
  let r = kit(['new', 'four', '--name', 'App Four']);
  assert.equal(r.code, 1);
  assert.equal(github().secrets['Chandelle-Softworks/four']?.ANDROID_SIGNING_KEY, undefined, 'GitHub got a key whose copy was not proved');
  const v = vault(); v.answer = 'yes'; for (const k of Object.keys(v.entries)) if (/Four/.test(v.entries[k].name)) delete v.entries[k];
  writeFileSync(vaultFile, JSON.stringify(v));
  r = kit(['new', 'four', '--name', 'App Four']);
  assert.equal(r.code, 0, r.text);
  const kept = Object.values(vault().entries).find((e) => /Four/.test(e.name)).value;
  assert.equal(github().secrets['Chandelle-Softworks/four'].ANDROID_SIGNING_KEY, kept);
  assert.ok(!r.text.includes(JSON.parse(kept).password));
  assert.ok(r.text.includes(fingerprint(parseKey(kept))));
  assert.match(kit(['new', 'four', '--name', 'App Four']).text, /already has a signing key/);
});

test('GitHub builds, and this PC signs in Nutcracker and releases with nobody asked', () => {
  const app = join(source, 'three'), about = JSON.parse(readFileSync(join(app, 'release.json'), 'utf8'));
  about.android.nutcracker = { sign: 1000020 };
  writeFileSync(join(app, 'release.json'), JSON.stringify(about));
  writeFileSync(join(app, 'AndroidManifest.xml'), readFileSync(join(app, 'AndroidManifest.xml'), 'utf8').replace('versionName="1.0.2"', 'versionName="1.1.0"'));
  git(app, 'add', 'release.json', 'AndroidManifest.xml'); git(app, 'commit', '-qm', 'y'); git(app, 'tag', 'v1.1.0');
  const sha = git(app, 'rev-parse', 'HEAD').toString().trim();
  // GitHub's half, with no key there
  mkdirSync(join(app, 'dist/release'), { recursive: true });
  cpSync(join(app, 'made.apk'), join(app, 'dist/release/unsigned.apk'));
  const there = (c) => spawnSync(process.execPath, [join(KIT, 'release.mjs'), c], { cwd: app, encoding: 'utf8', env: { ...env, ANDROID_SIGNING_KEY: '', GITHUB_REF_NAME: 'v1.1.0' } });
  for (const c of ['sign', 'publish']) assert.equal(there(c).status, 0, c);
  assert.deepEqual(readdirSync(join(app, 'dist/release')), ['unsigned.apk']);
  const releases = () => github().releases['Chandelle-Softworks/three'].filter((r) => !r.draft).map((r) => r.tag_name);
  assert.ok(!releases().includes('v1.1.0'));

  const run = { id: 7, head_branch: 'v1.1.0', head_sha: sha, path: '.github/workflows/release.yml', conclusion: 'success', html_url: 'https://run' };
  const set = (r) => writeFileSync(hub, JSON.stringify({ ...github(), runs: { 'Chandelle-Softworks/three': [r, { ...run, id: 6, head_branch: 'main' }] }, artifacts: { 7: { 'release-android': join(app, 'dist/release') } } }));
  const say = (more) => writeFileSync(vaultFile, JSON.stringify({ ...vault(), off: false, answer: 'yes', approvals: [], signed: [], ...more }));
  say(); set({ ...run, head_sha: 'f'.repeat(40) });
  assert.match(kit(['local', 'watch', 'three']).text, /moved after GitHub built it/);
  set(run); say({ off: true });
  assert.match(kit(['local', 'watch', 'three']).text, /not switched on/);
  assert.equal(vault().signed.length, 0, 'a key that is off was asked, which alerts every time');
  say({ answer: 'signed out' });
  assert.match(kit(['local', 'watch', 'three']).text, /not signed in/);
  assert.ok(!releases().includes('v1.1.0'));
  say();
  let r = kit(['local', 'watch', 'three']);
  assert.equal(r.code, 0, r.text);
  assert.ok(releases().includes('v1.1.0'));
  assert.ok(isSigned(join(box, 'work/watch/three/out/three-v1.1.0.apk'), keys.three.certificate));
  assert.deepEqual([vault().approvals.length, vault().signed], [0, [{ entry: '1000020', app: 'App three', version: '1.1.0' }]]);
  r = kit(['local', 'watch', 'three']);
  assert.deepEqual([r.code, r.text, vault().signed.length], [0, '', 1], 'a second pass did something');
});

test('a version older than the newest one released stays back, fetched already or not', () => {
  const app = join(source, 'three'), repo = 'Chandelle-Softworks/three', manifest = join(app, 'AndroidManifest.xml');
  const built = (id, version) => {
    writeFileSync(manifest, readFileSync(manifest, 'utf8').replace(/versionName="[^"]+"/, `versionName="${version}"`));
    git(app, 'commit', '-qam', version); git(app, 'tag', `v${version}`);
    return { id, head_branch: `v${version}`, head_sha: git(app, 'rev-parse', 'HEAD').toString().trim(), path: '.github/workflows/release.yml', conclusion: 'success', html_url: `https://run/${id}` };
  };
  const files = { 'release-android': join(app, 'dist/release') };
  const set = (runs, more = {}) => writeFileSync(hub, JSON.stringify({ ...github(), ...more, runs: { [repo]: runs }, artifacts: Object.fromEntries(runs.map((r) => [r.id, files])) }));
  const say = (more) => writeFileSync(vaultFile, JSON.stringify({ ...vault(), off: false, answer: 'yes', approvals: [], signed: [], ...more }));
  const releases = () => github().releases[repo].filter((r) => !r.draft).map((r) => r.tag_name);
  const quiet = (why) => { const r = kit(['local', 'watch', 'three']); assert.deepEqual([r.code, r.text, vault().signed], [0, '', []], why); };
  assert.ok(releases().includes('v1.1.0'));

  // Its failed build was run again and passed, after a newer version was out
  const old = built(20, '1.0.5');
  say(); set([old]);
  quiet('an older version was signed or released');
  assert.ok(!releases().includes('v1.0.5'));

  // Fetched and waiting for Nutcracker, while a newer version is released by hand
  const waits = built(21, '1.2.0');
  say({ off: true }); set([old, waits]);
  assert.match(kit(['local', 'watch', 'three']).text, /not switched on/);
  const all = github().releases;
  say(); set([old, waits], { releases: { ...all, [repo]: [...all[repo], { id: 900, tag_name: 'v1.2.1', draft: false, assets: [] }] } });
  quiet('a fetched build was finished after a newer version was out');
  assert.ok(!releases().includes('v1.2.0'));

  // The next version still goes out by itself
  set([old, waits, built(22, '1.3.0')]);
  const r = kit(['local', 'watch', 'three']);
  assert.equal(r.code, 0, r.text);
  assert.ok(releases().includes('v1.3.0'));
  assert.deepEqual(vault().signed.map((s) => s.version), ['1.3.0']);
});

test('a stuck release is told once, on the screen when Volet Ballet is out of reach, and closed when it is over', () => {
  const repo = 'Chandelle-Softworks/two', bad = { id: 9, head_branch: 'v9.0.0', head_sha: 'x', path: '.github/workflows/release.yml', conclusion: 'failure', html_url: 'https://run/9' };
  const runs = (list) => writeFileSync(hub, JSON.stringify({ ...github(), runs: { [repo]: list } }));
  const toast = join(box, 'toast.txt'), pass = (minutes = '0') => kit(['local', 'watch', 'two'], { RELEASE_KIT_STUCK_MINUTES: minutes, RELEASE_KIT_TOAST: toast });
  const asked = () => vault().requests.filter((q) => /api\/tasks/.test(q.url));
  writeFileSync(vaultFile, JSON.stringify({ ...vault(), answer: 'signed out', requests: [] }));
  runs([{ ...bad, conclusion: null }]);
  assert.equal(pass().text, '', 'a build that is still running is not stuck');
  runs([{ ...bad, id: 8, head_branch: 'v0.0.1' }]);
  assert.equal(pass().text, '', 'an old failed build is not stuck');
  runs([bad]);
  for (let i = 0; i < 2; i++) assert.match(pass().text, /did not build v9/);
  assert.ok(!existsSync(toast), 'too early');
  pass('30'); assert.ok(!existsSync(toast), 'too early');
  pass(); assert.match(readFileSync(toast, 'utf8'), /two: a release is stuck[^]*v9\.0\.0/);
  writeFileSync(vaultFile, JSON.stringify({ ...vault(), answer: 'yes' }));
  pass(); pass();
  assert.deepEqual(asked().map((q) => [q.method, q.body.assignee, q.body.project_id]), [['POST', 'Josiah', 'two']]);
  runs([]);
  assert.equal(pass().text, '');
  assert.deepEqual(asked().slice(1).map((q) => [q.method, q.body.status]), [['PATCH', 'done']]);
  pass(); assert.equal(asked().length, 2);
});
