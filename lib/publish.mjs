// Puts finished files on the app's GitHub release, on chandelle-releases when the app is public there, and on Volet Ballet.
// Every step can be repeated. Whatever was released first wins, so GitHub and the ThinkPad can never offer two different files for one version.
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, nameOf, run, stop } from './tools.mjs';
import { nutcracker } from './vault.mjs';

const PUBLIC = process.env.RELEASE_KIT_PUBLIC || 'Chandelle-Softworks/chandelle-releases';
const PLANNER = process.env.RELEASE_KIT_PLANNER || 'https://projects-tracker.josiahtgrindrod.workers.dev';
const PLATFORM = { android: 'Android', windows: 'Windows' };

const gh = (args, { input, token } = {}) => run('gh', args, { input, env: token ? { ...process.env, GH_TOKEN: token } : process.env });
const get = (path, token) => JSON.parse(gh(['api', path], { token }));
const find = (repo, tag, token) => JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`], { token })).flat().find((r) => r.tag_name === tag);

// files: [{platform, path, name}]. Uploads into a draft first, so a failed upload releases nothing.
function release(repo, tag, title, files, { target, token, latest } = {}) {
  let rel = find(repo, tag, token);
  if (!rel) rel = JSON.parse(gh(['api', '-X', 'POST', `repos/${repo}/releases`, '--input', '-'], { token, input: JSON.stringify({ tag_name: tag, name: title, draft: true, ...(target ? { target_commitish: target } : {}) }) }));
  for (const f of files) {
    const there = rel.assets.find((a) => a.name === f.name && a.state === 'uploaded');
    if (there?.digest === digest(f.path)) continue;
    if (there && !rel.draft) {
      console.log(`${tag} already has ${f.name}, so that one is used`);
      gh(['release', 'download', tag, '-R', repo, '-p', f.name, '-O', f.path, '--clobber'], { token });
      if (digest(f.path) !== there.digest) stop(`${f.name} did not download whole`);
      continue;
    }
    gh(['release', 'upload', tag, f.path, '-R', repo, '--clobber'], { token });
  }
  if (rel.draft) gh(['api', '-X', 'PATCH', `repos/${repo}/releases/${rel.id}`, '-F', 'draft=false', '-f', `make_latest=${latest === false ? 'false' : 'true'}`], { token });
  rel = get(`repos/${repo}/releases/tags/${tag}`, token);
  for (const f of files) {
    const a = rel.assets.find((x) => x.name === f.name);
    if (a?.digest !== digest(f.path)) stop(`${f.name} on ${repo} differs from the one here`);
    f.asset = a;
  }
  return rel;
}

const newer = (a, b) => { const [x, y] = [a, b].map((v) => (v || '0.0.0').split('.').map(Number)); return (x.map((n, i) => n - y[i]).find((d) => d) || 0) >= 0; };

// Same layout as Volet Ballet's "Publish publicly…" button: <app>/latest.json is what installed copies read.
function goPublic(app, files, token) {
  const tag = `${app.app}-${app.tag}`;
  const copies = files.map((f) => ({ ...f }));
  release(PUBLIC, tag, `${app.name} ${app.version}`, copies, { token, latest: false });
  const read = (path) => { const r = run('gh', ['api', `repos/${PUBLIC}/contents/${app.app}/${path}`], { quiet: true, env: token ? { ...process.env, GH_TOKEN: token } : process.env });
    if (r.status === 0) { const f = JSON.parse(r.stdout); return { sha: f.sha, text: Buffer.from(f.content, 'base64').toString('utf8') }; }
    return /404/.test(r.stderr + r.stdout) ? { text: '' } : stop(`Could not read ${path} on ${PUBLIC}`); };
  const put = (path, old, body) => { if (old.text !== body) gh(['api', '-X', 'PUT', `repos/${PUBLIC}/contents/${app.app}/${path}`, '--input', '-'], { token, input: JSON.stringify({ message: `${app.name} ${app.version}`, content: Buffer.from(body).toString('base64'), ...(old.sha ? { sha: old.sha } : {}) }) }); };
  const [json, readme] = [read('latest.json'), read('README.md')];
  const latest = json.text ? JSON.parse(json.text) : { name: app.name, platforms: {} };
  for (const { platform, name, asset } of copies) {
    if (!newer(app.version, latest.platforms[platform]?.version)) { console.log(`latest.json already offers a newer ${platform} version, so it stays`); continue; }
    latest.platforms[platform] = { version: app.version, tag, files: [{ name, url: asset.browser_download_url, size: asset.size, digest: asset.digest }] };
  }
  put('latest.json', json, `${JSON.stringify(latest, null, 2)}\n`);
  put('README.md', readme, `# ${app.name}\n${Object.keys(PLATFORM).filter((p) => latest.platforms[p]).map((p) => {
    const { version, files: [f] } = latest.platforms[p];
    return `\n## ${PLATFORM[p]}\n\nVersion ${version}\n\n- [${f.name}](${f.url}) (${(f.size / 1048576).toFixed(1)} MB)\n`;
  }).join('')}`);
  for (const f of copies) if (app.platforms[f.platform].permanent && latest.platforms[f.platform].version === app.version) permanent(app, f, token);
  return copies;
}

// One link that always gives the newest file, such as .../download/magpie-latest/Magpie.apk
function permanent(app, file, token) {
  const tag = `${app.app}-latest`, name = app.platforms[file.platform].permanent;
  let rel = find(PUBLIC, tag, token);
  if (!rel) rel = JSON.parse(gh(['api', '-X', 'POST', `repos/${PUBLIC}/releases`, '--input', '-'], { token, input: JSON.stringify({ tag_name: tag, name: app.name, make_latest: 'false' }) }));
  if (rel.assets.find((a) => a.name === name)?.digest === file.asset.digest) return;
  inFolder((folder) => { copyFileSync(file.path, join(folder, name)); gh(['release', 'upload', tag, join(folder, name), '-R', PUBLIC, '--clobber'], { token }); });
  gh(['api', '-X', 'PATCH', `repos/${PUBLIC}/releases/${rel.id}`, '-f', `name=${app.name} (newest: ${app.version})`, '-f', 'make_latest=false'], { token });
}
const inFolder = (work) => { const folder = mkdtempSync(join(tmpdir(), 'release-kit-')); try { return work(folder); } finally { rmSync(folder, { recursive: true, force: true }); } };

// The planner's token: from the job's secrets on GitHub, or through Nutcracker, which fills it in without showing it.
export async function planner(method, path, body) {
  const { PLANNER_CLIENT_ID: id, PLANNER_CLIENT_SECRET: secret, RELEASE_KIT_PLANNER_ENTRY: entry = '3804018' } = process.env;
  if (id && secret) {
    const r = await fetch(PLANNER + path, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret, 'X-Actor': 'GitHub Actions' } });
    return { ok: r.ok, status: r.status, text: await r.text() };
  }
  if (process.env.GITHUB_ACTIONS) return null;
  return inFolder((folder) => {
    writeFileSync(join(folder, 'body.json'), JSON.stringify(body));
    const r = nutcracker(['request', entry, PLANNER + path, '--method', method, '--header', 'CF-Access-Client-Id: {{id}}', '--header', 'CF-Access-Client-Secret: {{secret}}',
      '--header', 'X-Actor: Claude', '--header', 'content-type: application/json', '--body-file', join(folder, 'body.json')]);
    return { ok: r.status === 0, status: r.status, text: `${r.stdout}${r.stderr}` };
  });
}

export async function publish(app, files, { target } = {}) {
  const rel = release(app.repo, app.tag, `${app.name} ${app.tag}`, files, { target });
  console.log(`${app.name} ${app.version} is on ${rel.html_url}`);
  let offered = files;
  if (app.public) {
    const token = process.env.CHANDELLE_RELEASES_TOKEN;
    if (process.env.GITHUB_ACTIONS && !token) console.log('::warning::CHANDELLE_RELEASES_TOKEN is not set, so installed copies will not get this version yet.');
    else { offered = goPublic(app, files, token); console.log(`Installed copies are now offered ${app.version}`); }
  }
  if (!app.planner) return;
  const day = rel.published_at.slice(0, 10);
  const put = await planner('PUT', `/api/projects/${app.planner}/installers`, { installers: offered.map((f) => ({ url: f.asset.browser_download_url, version: app.version, released_at: day, size_bytes: f.asset.size, platform: f.platform, label: app.platforms[f.platform].label || `${app.name} for ${PLATFORM[f.platform]}` })) });
  if (!put) { console.log('::notice::No planner secrets, so Volet Ballet was not told.'); return; }
  if (!put.ok) stop(`Volet Ballet refused the installers (${put.status}): ${put.text.slice(0, 300)}`);
  const post = await planner('POST', '/api/releases', { project_id: app.planner, version: app.version, tag: app.tag, released_at: rel.published_at, url: rel.html_url, notes: `${files.map((f) => PLATFORM[f.platform]).join(' and ')} attached.` });
  console.log(post.ok ? 'Volet Ballet has it' : `Volet Ballet has the installers, but not the release note (it may already be there): ${post.text.slice(0, 200)}`);
}
export const filesOf = (app, folder, only) => Object.entries(app.platforms).filter(([p]) => !only || only === p).map(([platform, { file }]) => ({ platform, name: nameOf(file), path: join(folder, nameOf(file)) }));
