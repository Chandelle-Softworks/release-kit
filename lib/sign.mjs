// Signing. Key values come in through the environment, go to Java through a pipe, and are never written, shown or logged.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { KIT, apksigner, run, stop } from './tools.mjs';

// A key is either one value holding both parts, {"keystore": base64, "password": ...}, as `new` makes it,
// or the older pair: the keystore in one value and its password in another.
export function parseKey(value, password) {
  if (!value) return null;
  let both = null;
  try { both = JSON.parse(value); } catch { /* the older pair */ }
  const key = both?.keystore ? { keystore: both.keystore, password: both.password } : { keystore: value, password };
  if (!key.password) stop('The signing key came without its password');
  return { keystore: key.keystore.replace(/\s/g, ''), password: key.password.trim() };
}

const java = (args, key) => {
  const r = run('java', ['-cp', apksigner(), join(KIT, 'Sign.java'), ...args], { input: `${key.keystore}\n${key.password}\n`, quiet: true });
  if (r.status !== 0) stop((r.status === 2 && r.stdout.trim()) || 'The signer did not run');
  return r.stdout.trim();
};
export const signApk = (from, to, certificate, key) => java(['sign', from, to, certificate], key);
export const fingerprint = (key) => java(['fingerprint'], key);
export const isSigned = (file, certificate) => existsSync(file)
  && run('java', ['-cp', apksigner(), join(KIT, 'Sign.java'), 'verify', file, certificate], { quiet: true }).status === 0;
