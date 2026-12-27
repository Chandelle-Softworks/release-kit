#!/usr/bin/env node
// One way to release every app, the same on GitHub and on the ThinkPad. See README.md.
import { randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fingerprint, isSigned, parseKey, signApk } from './lib/sign.mjs';
import { filesOf, publish } from './lib/publish.mjs';
import { KEYS_PER_APPROVAL, rounds } from './lib/rounds.mjs';
import { nameOf, readApp, run, shell, stop } from './lib/tools.mjs';
import { WHY, maySign, nutcracker, signInVault } from './lib/vault.mjs';
import { stuck } from './lib/stuck.mjs';
import { newerThanAll, newestTags, runsOf, schedule, tagsOut } from './lib/watch.mjs';

const ORG = 'Chandelle-Softworks';
let ROOT = process.env.RELEASE_KIT_WORK || join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'release-kit');
const HELP = `On GitHub, in the app's folder (.github/workflows/release.yml does this):
  build <android|windows>       check, build and test, without any key
  sign [--throwaway]            sign the phone app with ANDROID_SIGNING_KEY
  publish                       release the files in dist/release

On the ThinkPad, when GitHub cannot:
  local all <app>...            the three steps below, one after another
  local prepare <app>...        fetch each app's main branch, check, build and test it
  local sign [<app>...]         sign everything prepared, with no approval for a key that signs inside Nutcracker,
                                and one Windows Hello approval per ${KEYS_PER_APPROVAL} keys for the others
  local publish [<app>...]      release what is signed
  local list                    what is prepared, signed and released
  local watch <app>...          sign and release what GitHub built for a version tag, if it is not out yet. Asks nobody.
  local schedule <app>...       run that every 10 minutes on this PC (--off to stop)
  --only android|windows        leave the other one out
  --windows-tested              the Windows app was tested some other way

Once for each new app:
  new <app> --name "<Name>"     make its signing key, keep it in Nutcracker, prove the copy works, give it to GitHub`;

const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 && !!argv.splice(i, 1); };
const option = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv.splice(i, 2)[1] || stop(`--${name} needs a value`) : undefined; };
const only = option('only'), named = option('name'), throwaway = flag('throwaway'), windowsTested = flag('windows-tested'), off = flag('off');
// The scheduled pass has no window to print in, so it writes to a file, with the time
if (flag('log')) {
  mkdirSync(ROOT, { recursive: true });
  const file = join(ROOT, 'watch.log'), write = (line) => appendFileSync(file, `${new Date().toLocaleString('sv')}  ${line}\n`);
  console.log = write; console.error = write;
  process.on('uncaughtExceptionMonitor', (e) => write(e.stack));
}

async function buildOne(app, platform, log, here) {
  const p = app.platforms[platform] || stop(`${app.name} has no ${platform} app`);
  if (platform === 'android') for (const c of app.check) await shell(c, app.folder, log);
  await shell(p.build, app.folder, log);
  for (const c of [(here ? p.testHere : p.test) || []].flat()) await shell(c, app.folder, log);
  const made = platform === 'android' ? p.unsigned : p.file;
  return existsSync(join(app.folder, made)) ? join(app.folder, made) : stop(`${app.name}: the build finished without ${made}`);
}

const makeKey = (folder, name) => {
  const password = randomBytes(32).toString('base64url'), file = join(folder, 'key.p12');
  run('keytool', ['-genkeypair', '-keystore', file, '-storetype', 'PKCS12', '-alias', 'release', '-keyalg', 'RSA', '-keysize', '4096', '-validity', '10000',
    '-dname', `CN=${name.replace(/[,+"\\<>;=]/g, ' ')}`, '-storepass:env', 'RELEASE_KIT_WORD'], { env: { ...process.env, RELEASE_KIT_WORD: password } });
  return { keystore: readFileSync(file).toString('base64'), password };
};
const inPrivateFolder = (work) => { const folder = mkdtempSync(join(tmpdir(), 'release-kit-')); try { return work(folder); } finally { rmSync(folder, { recursive: true, force: true }); } };

// ---- On GitHub

const github = {
  async build(platform) {
    const app = readApp(resolve('.')), out = join(app.folder, 'dist/release');
    const made = await buildOne(app, platform);
    mkdirSync(out, { recursive: true });
    copyFileSync(made, join(out, platform === 'android' ? 'unsigned.apk' : nameOf(app.platforms.windows.file)));
  },
  sign() {
    const app = readApp(resolve('.')), out = join(app.folder, 'dist/release'), to = join(out, nameOf(app.platforms.android.file));
    // The key is not on GitHub: the PC signs this build and releases it (local watch)
    if (app.android.nutcracker?.sign && !throwaway) return console.log(`::notice::${app.name} ${app.version} is built. The PC signs it with Nutcracker and releases it.`);
    let key = parseKey(process.env.ANDROID_SIGNING_KEY, process.env.ANDROID_SIGNING_PASSWORD), certificate = app.android.certificate;
    if (!key) {
      if (!throwaway) stop('ANDROID_SIGNING_KEY is not set. Signed with any other key, this version could not update installed copies.');
      console.log('::warning::No signing key here, so this test copy cannot update an installed app.');
      key = inPrivateFolder((f) => makeKey(f, 'test'));
      certificate = fingerprint(key);
    }
    signApk(join(out, 'unsigned.apk'), to, certificate, key);
    rmSync(join(out, 'unsigned.apk'));
    console.log(`Signed ${nameOf(to)} with ${certificate}`);
  },
  async publish() {
    const app = readApp(resolve('.'));
    if (process.env.GITHUB_REF_NAME !== app.tag) stop(`The tag is ${process.env.GITHUB_REF_NAME}, but the app says ${app.version}`);
    if (app.android?.nutcracker?.sign) return console.log('::notice::The PC releases this one.');
    const files = filesOf(app, join(app.folder, 'dist/release'), only);
    for (const f of files) if (!existsSync(f.path)) stop(`${f.name} is missing`);
    await publish(app, files);
  },
};

// ---- On the ThinkPad

const place = (repo) => join(ROOT, repo);
const load = (repo) => { const file = join(place(repo), 'state.json'); return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : stop(`${repo} has not been prepared`); };
const save = (s) => writeFileSync(join(place(s.repo), 'state.json'), JSON.stringify(s, null, 2));
const appOf = (s) => readApp(join(place(s.repo), 'src'));
const waiting = (stage) => (existsSync(ROOT) ? readdirSync(ROOT) : []).filter((r) => existsSync(join(ROOT, r, 'state.json'))).map(load).filter((s) => s.stage === stage).map((s) => s.repo);
const checkName = (repo) => (/^[A-Za-z0-9._-]+$/.test(repo) && !/^\.+$/.test(repo) ? repo : stop(`"${repo}" is not the name of an app's repository`));

const local = {
  async prepare(repos) {
    if (!repos.length) stop('Name the apps to release');
    repos.forEach(checkName);
    const results = await Promise.allSettled(repos.map(async (repo) => {
      const home = place(repo), src = join(home, 'src'), out = join(home, 'out');
      rmSync(home, { recursive: true, force: true });
      mkdirSync(out, { recursive: true });
      const from = process.env.RELEASE_KIT_SOURCE ? `${process.env.RELEASE_KIT_SOURCE}/${repo}` : `https://github.com/${ORG}/${repo}.git`;
      // Exactly what is on main, with the line endings GitHub's machines see
      run('git', ['clone', '-q', '--depth', '1', '-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', from, src]);
      const app = readApp(src), sha = run('git', ['-C', src, 'rev-parse', 'HEAD']).trim();
      const platforms = Object.keys(app.platforms).filter((p) => !only || only === p);
      if (!platforms.length) stop(`${app.name} has nothing for ${only}`);
      if (platforms.includes('windows') && app.windows.test && !app.windows.testHere && !windowsTested) stop(`${app.name}: its Windows tests only run on GitHub. Test it here another way and add --windows-tested, or add --only android`);
      const log = createWriteStream(join(home, 'log.txt'));
      try {
        for (const p of platforms) copyFileSync(await buildOne(app, p, log, true), join(out, p === 'android' ? 'unsigned.apk' : nameOf(app.platforms[p].file)));
      } finally { log.end(); }
      save({ repo, version: app.version, sha, platforms, stage: platforms.includes('android') ? 'prepared' : 'signed' });
      console.log(`${app.name} ${app.version} is built and checked`);
    }));
    report(results, repos);
  },
  // Plans hold file names and entry numbers only. The values reach the signing process, and nothing before it.
  sign(repos) {
    const jobs = (repos.length ? repos.map(checkName) : waiting('prepared')).map((repo) => {
      const s = load(repo), app = appOf(s), entries = app.android?.nutcracker || stop(`${app.name}: release.json does not say which Nutcracker entry holds its key`);
      return { s, app: app.name, version: s.version, name: `${app.name} ${s.version}`, from: join(place(repo), 'out/unsigned.apk'), to: join(place(repo), 'out', nameOf(app.platforms.android.file)), certificate: app.android.certificate, entries };
    }).filter((j) => j.s.stage === 'prepared');
    if (!jobs.length) return console.log('Nothing is waiting to be signed');
    const bad = [], done = (j) => { save({ ...j.s, stage: 'signed' }); rmSync(j.from, { force: true }); };
    for (const j of jobs.filter((x) => x.entries.sign)) {
      const why = signInVault(j) || (isSigned(j.to, j.certificate) ? '' : 'Android\'s own checker refused the signed file');
      if (why) { rmSync(j.to, { force: true }); bad.push(`${j.name} (${why})`); } else { done(j); console.log(`Nutcracker signed ${j.name}`); }
    }
    const asked = jobs.filter((x) => !x.entries.sign);
    if (asked.length) for (const round of rounds(asked)) inPrivateFolder((folder) => {
      const plan = join(folder, 'plan.json');
      writeFileSync(plan, JSON.stringify(round.map(({ name, from, to, certificate }) => ({ name, from, to, certificate }))));
      const env = round.flatMap((j, i) => Object.entries(j.entries).flatMap(([part, entry]) => ['--env', `RELEASE_${i}_${part.toUpperCase()}=${entry}`]));
      console.log(`Waiting for one approval in Nutcracker for ${round.map((j) => j.name).join(', ')}`);
      const r = nutcracker(['run', ...env, '--', process.execPath, process.argv[1], 'sign-round', plan], { show: true });
      for (const j of round) {
        if (isSigned(j.to, j.certificate)) done(j); else bad.push(j.name);
      }
      if (WHY[r.status]) stop(`${WHY[r.status]}, so ${bad.join(', ')} ${bad.length > 1 ? 'are' : 'is'} not signed. Run "local sign" to try again.`);
    });
    if (bad.length) stop(`Not signed: ${bad.join(', ')}`);
  },
  async publish(repos) {
    const ready = repos.length ? repos.map(checkName) : waiting('signed');
    if (!ready.length) console.log('Nothing is waiting to be released');
    const failed = [];
    for (const repo of ready) {
      const s = load(repo);
      try {
        if (s.stage === 'prepared') stop('it is not signed yet');
        const app = appOf(s);
        await publish(app, filesOf(app, join(place(repo), 'out')).filter((f) => s.platforms.includes(f.platform)), { target: s.sha });
        save({ ...s, stage: 'released' });
      } catch (e) { if (!e.plain) throw e; failed.push(`${repo}: ${e.message}`); }
    }
    if (failed.length) stop(`Not released.\n${failed.join('\n')}`);
  },
  async all(repos) { await local.prepare(repos); local.sign(repos.filter((r) => load(r).stage === 'prepared')); await local.publish(repos); },
  // GitHub built it, this PC signs and releases it. Every step can be repeated, so a pass that was cut short is finished by the next one.
  async watch(repos) {
    if (!repos.length) stop('Name the apps to watch');
    repos.forEach(checkName);
    ROOT = join(ROOT, 'watch');
    const failed = [];
    for (const repo of repos) {
      let why = '';
      try {
        const begun = existsSync(join(place(repo), 'state.json')) && load(repo);
        let out = tagsOut(`${ORG}/${repo}`);
        // Something newer is out, so this one stays back. One that is partly out is still finished.
        const late = (tag) => !out.has(tag) && !newerThanAll(tag, out);
        if (begun && begun.stage !== 'released' && !late(`v${begun.version}`)) { await finish(repo); out = tagsOut(`${ORG}/${repo}`); }
        for (const r of newestTags(runsOf(`${ORG}/${repo}`))) {
          if (out.has(r.tag) || late(r.tag)) continue;
          if (!r.passed) { why = `GitHub did not build ${r.tag}: ${r.url}`; continue; }
          collect(repo, r);
          await finish(repo);
        }
      } catch (e) { if (!e.plain) throw e; why = e.message; }
      if (why) failed.push(`${repo}: ${why}`);
      mkdirSync(ROOT, { recursive: true });
      await stuck(join(ROOT, `${repo}.stuck.json`), repo, why);
    }
    if (failed.length) stop(failed.join('\n'));
  },
  schedule(repos) {
    if (!off && !repos.length) stop('Name the apps to watch');
    repos.forEach(checkName);
    schedule(off ? null : repos);
    console.log(off ? 'This PC no longer looks for builds' : `This PC looks for finished builds of ${repos.join(', ')} every 10 minutes while you are signed in to Windows`);
  },
  list() { for (const stage of ['prepared', 'signed', 'released']) for (const r of waiting(stage)) console.log(`${r} ${load(r).version} ${stage}`); },
};
// What GitHub's machines made for a tag. Its files come from the run for exactly the commit the tag names.
function collect(repo, { id, tag, sha }) {
  const full = `${ORG}/${repo}`, home = place(repo), src = join(home, 'src'), out = join(home, 'out');
  rmSync(home, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const from = process.env.RELEASE_KIT_SOURCE ? `${process.env.RELEASE_KIT_SOURCE}/${repo}` : `https://github.com/${full}.git`;
  run('git', ['clone', '-q', '--depth', '1', '--branch', tag, '-c', 'advice.detachedHead=false', '-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', from, src]);
  if (run('git', ['-C', src, 'rev-parse', 'HEAD']).trim() !== sha) stop(`${tag} was moved after GitHub built it, so that build is not used`);
  const app = readApp(src), platforms = Object.keys(app.platforms);
  if (app.tag !== tag) stop(`The tag is ${tag}, but the app says ${app.version}`);
  if (!app.android?.nutcracker?.sign) stop(`${app.name}'s key does not sign inside Nutcracker, so GitHub releases it`);
  for (const p of platforms) {
    run('gh', ['run', 'download', String(id), '-R', full, '-n', `release-${p}`, '-D', out]);
    const file = p === 'android' ? 'unsigned.apk' : nameOf(app.platforms[p].file);
    if (!existsSync(join(out, file))) stop(`GitHub's build of ${tag} has no ${file}`);
  }
  save({ repo, version: app.version, sha, platforms, stage: 'prepared' });
  console.log(`Fetched ${app.name} ${app.version} from GitHub`);
}
async function finish(repo) {
  if (load(repo).stage === 'prepared') {
    // Asking a key that is switched off would alert Josiah on every pass
    const { sign } = appOf(load(repo)).android.nutcracker;
    if (!maySign(sign)) stop(`Nutcracker key ${sign} is not switched on for signing, or Nutcracker is signed out`);
    local.sign([repo]);
  }
  await local.publish([repo]);
}
function report(results, repos) {
  const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${repos[i]}: ${r.reason.message}`] : []));
  if (failed.length) stop(`${failed.length} of ${repos.length} did not get through.\n${failed.join('\n')}`);
}

// Started by Nutcracker, after the approval
function signRound(plan) {
  let bad = 0;
  JSON.parse(readFileSync(plan, 'utf8')).forEach((j, i) => {
    try { signApk(j.from, j.to, j.certificate, parseKey(process.env[`RELEASE_${i}_KEY`], process.env[`RELEASE_${i}_PASSWORD`]) || stop('No key came in')); console.log(`Signed ${j.name}`); }
    catch (e) { bad++; console.log(`${j.name}: ${e.message}`); }
  });
  process.exitCode = bad ? 1 : 0;
}

// ---- A new app's key: made, kept, proved, handed over. Nothing goes to GitHub before the kept copy has been proved.
function newApp(repo) {
  checkName(repo);
  if (!named) stop('Give the app\'s name with --name');
  const full = `${ORG}/${repo}`;
  if (JSON.parse(run('gh', ['secret', 'list', '-R', full, '--json', 'name'])).some((s) => /KEYSTORE|SIGNING_KEY|PFX/.test(s.name))) stop(`${full} already has a signing key. A second one would stop its updates.`);
  const title = `${named} Android signing key`;
  if (nutcracker(['find', title]).stdout.includes(title)) stop(`Nutcracker already has "${title}"`);
  const key = inPrivateFolder((f) => makeKey(f, named)), certificate = fingerprint(key), value = JSON.stringify(key);
  console.log('Waiting for an approval in Nutcracker to keep the new key');
  const added = nutcracker(['add', 'secret', '--name', title, '--username', repo, '--url', `https://github.com/${full}`, '--tags', `${repo.toLowerCase()},android,signing`,
    '--note', `The one permanent key for ${named} on Android. Certificate SHA-256 ${certificate}. Made by release-kit. Never replace it: phones would have to uninstall the app.`, '--password-stdin'], { input: value });
  const entry = /#([1-9]\d{6})/.exec(added.stdout)?.[1];
  if (added.status !== 0 || !entry) stop(`${WHY[added.status] || `Nutcracker did not keep it: ${added.stderr.trim()}`}, so the new key was thrown away. Nothing else changed.`);
  console.log('Waiting for a second approval, to prove that the kept copy works');
  const proved = nutcracker(['run', '--env', `RELEASE_0_KEY=${entry}`, '--', process.execPath, process.argv[1], 'prove', certificate], { show: true });
  if (proved.status !== 0) stop(`The copy in Nutcracker (#${entry}) was not proved, so GitHub did not get the key. Delete that entry and run this again.`);
  run('gh', ['secret', 'set', 'ANDROID_SIGNING_KEY', '-R', full], { input: value });
  console.log(`${named}'s key is in Nutcracker (#${entry}) and on GitHub. For its release.json, under "android":\n  "certificate": "${certificate}",\n  "nutcracker": { "key": ${entry} }`);
}

try {
  const [command, ...rest] = argv;
  if (only && !['android', 'windows'].includes(only)) stop('--only is android or windows');
  if (command === 'local' && Object.hasOwn(local, rest[0])) await local[rest[0]](rest.slice(1));
  else if (command === 'new' && rest.length === 1) newApp(rest[0]);
  else if (command === 'sign-round') signRound(rest[0]);
  else if (command === 'prove') { if (fingerprint(parseKey(process.env.RELEASE_0_KEY)) !== rest[0]) stop('The kept key is not the one that was made'); console.log('The kept copy works'); }
  else if (Object.hasOwn(github, command || '')) await github[command](...rest);
  else { console.log(HELP); process.exitCode = command ? 1 : 0; }
} catch (e) {
  if (!e.plain) throw e;
  console.error(e.message);
  if (process.env.GITHUB_ACTIONS) console.log(`::error::${e.message.replace(/\r?\n/g, '%0A')}`);
  process.exitCode = 1;
}
