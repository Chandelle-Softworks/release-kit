// Nutcracker's command line. Whatever hands out a value asks Josiah with Windows Hello, once per command.
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { stop } from './tools.mjs';

// RELEASE_KIT_NUTCRACKER is for tests: a script to run with Node in its place.
const program = () => {
  const stand = process.env.RELEASE_KIT_NUTCRACKER;
  if (stand) return [process.execPath, stand];
  const app = join(process.env.LOCALAPPDATA || '', 'Programs/Nutcracker/cli/nutcracker.exe');
  return existsSync(app) ? [app] : stop('Nutcracker is not installed on this PC');
};
export function nutcracker(args, { input, show } = {}) {
  const [exe, ...before] = program();
  const r = spawnSync(exe, [...before, ...args], { encoding: 'utf8', input, stdio: show ? 'inherit' : 'pipe', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) stop(`Nutcracker did not start: ${r.error.code}`);
  return r;
}
// The key stays in the vault and nobody is asked. Gives back why it did not work, or nothing.
export function signInVault({ app, version, from, to, certificate, entries }) {
  const r = nutcracker(['sign-apk', String(entries.sign), '--in', from, '--out', to, '--app', app, '--version', version, '--fingerprint', certificate, '--by', 'release-kit', '--force']);
  return r.status === 0 ? '' : (r.stderr || r.stdout || `Nutcracker ended with ${r.status}`).trim();
}
export const maySign = (entry) => / may sign releases/.test(nutcracker(['signing', String(entry)]).stdout || '');
export const WHY = { 3: 'It was not approved in Nutcracker', 4: 'Nutcracker is signed out on this PC' };
