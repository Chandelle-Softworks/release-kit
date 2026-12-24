// What every step needs: running commands, finding tools, reading an app's release.json.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KIT = dirname(dirname(fileURLToPath(import.meta.url)));
export const WINDOWS = process.platform === 'win32';
export const stop = (why) => { throw Object.assign(new Error(why), { plain: true }); };
export const digest = (file) => `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`;

// Runs a program and gives back what it printed. `input` goes to it without being shown, and a failure never repeats it.
export function run(program, args, { input, quiet, ...rest } = {}) {
  const r = spawnSync(program, args, { encoding: 'utf8', input, maxBuffer: 256 * 1024 * 1024, windowsHide: true, ...rest });
  if (r.error) stop(`${program} did not start: ${r.error.code}`);
  if (r.status !== 0 && !quiet) stop(`${program} ${args[0] || ''} failed (${r.status}). ${(r.stderr || r.stdout || '').trim().slice(-1500)}`);
  return quiet ? r : r.stdout;
}

const GIT_BASH = ['C:/Program Files/Git/bin/bash.exe', `${process.env.LOCALAPPDATA}/Programs/PortableGit/bin/bash.exe`, `${process.env.LOCALAPPDATA}/Programs/Git/bin/bash.exe`];
// Commands in release.json are bash on every machine. "bash" alone can mean WSL on Windows, so look for Git's.
export const bash = () => (WINDOWS ? GIT_BASH.find((p) => existsSync(p)) || stop('Git for Windows is needed, for its bash') : 'bash');

// Runs an app's own command, with its output going to `log` (a write stream) or straight through.
export const shell = (command, cwd, log) => new Promise((done, fail) => {
  const child = spawn(bash(), ['-c', command], { cwd, env: { ...process.env, ANDROID_HOME: androidHome() }, stdio: log ? ['ignore', 'pipe', 'pipe'] : 'inherit', windowsHide: true });
  if (log) for (const s of [child.stdout, child.stderr]) s.pipe(log, { end: false });
  child.on('error', fail);
  child.on('close', (code) => (code ? fail(Object.assign(new Error(`"${command}" failed (${code})${log ? `, see ${log.path}` : ''}`), { plain: true })) : done()));
});

export const androidHome = () => process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || (WINDOWS ? 'C:/Android/Sdk' : '/usr/local/lib/android/sdk');
export function apksigner() {
  const all = join(androidHome(), 'build-tools');
  const newest = existsSync(all) && readdirSync(all).filter((v) => /^[\d.]+$/.test(v)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop();
  return newest ? join(all, newest, 'lib', 'apksigner.jar') : stop(`No Android build-tools in ${androidHome()}`);
}

export function readApp(folder) {
  const path = join(folder, 'release.json');
  if (!existsSync(path)) stop(`${folder} has no release.json`);
  const app = JSON.parse(readFileSync(path, 'utf8'));
  for (const k of ['app', 'name', 'repo', 'version']) if (!app[k]) stop(`release.json needs "${k}"`);
  if (!/^[a-z0-9-]+$/.test(app.app)) stop('"app" in release.json is lower-case letters, digits and dashes');
  const version = new RegExp(app.version.match).exec(readFileSync(join(folder, app.version.file), 'utf8'))?.[1];
  if (!/^\d+\.\d+\.\d+$/.test(version || '')) stop(`No version like 1.2.3 in ${app.version.file}`);
  const fill = (s) => s.replaceAll('{version}', version);
  const platforms = {};
  for (const p of ['android', 'windows']) {
    if (!app[p]) continue;
    for (const k of ['build', 'file']) if (!app[p][k]) stop(`release.json needs "${k}" under ${p}`);
    platforms[p] = { ...app[p], file: fill(app[p].file) };
  }
  if (platforms.android) {
    const { unsigned, certificate } = app.android;
    if (!unsigned || !/^[0-9a-f]{64}$/.test(certificate || '')) stop('android in release.json needs "unsigned" and the 64-character "certificate"');
    platforms.android.unsigned = fill(unsigned);
  }
  return { ...app, folder, version, tag: `v${version}`, platforms, check: app.check || [] };
}
export const nameOf = (path) => path.split('/').pop();
