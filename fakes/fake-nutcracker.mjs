// Stands in for nutcracker.exe in the tests. `answer` in the vault file is what the person at the PC does.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
const v = JSON.parse(readFileSync(process.env.FAKE_VAULT, 'utf8')), save = () => writeFileSync(process.env.FAKE_VAULT, JSON.stringify(v));
const [command, ...a] = process.argv.slice(2);
const value = (n) => a[a.indexOf(`--${n}`) + 1];
if (command === 'run') {
  const at = a.indexOf('--'), pairs = a.slice(0, at).filter((x) => x !== '--env').map((x) => x.split('='));
  v.approvals.push(pairs.map(([, e]) => e)); save();
  if (v.answer === 'no') { console.error('Not approved, so nothing was done.'); process.exit(3); }
  const r = spawnSync(a[at + 1], a.slice(at + 2), { stdio: 'inherit', env: { ...process.env, ...Object.fromEntries(pairs.map(([k, e]) => [k, v.answer === 'spoil' ? 'spoilt' : v.entries[e].value])) } });
  process.exit(r.status);
} else if (command === 'signing') console.log(v.off ? 'It may not sign releases.' : 'It may sign releases.');
else if (command === 'sign-apk') {
  v.signed = [...(v.signed || []), { entry: a[0], app: value('app'), version: value('version') }]; save();
  if (v.answer === 'signed out') { console.error('Nutcracker is not signed in, so nothing was signed.'); process.exit(4); }
  const { signApk, parseKey } = await import('../lib/sign.mjs');
  signApk(value('in'), value('out'), value('fingerprint'), parseKey(v.entries[a[0]].value));
}
else if (command === 'find') { for (const [n, e] of Object.entries(v.entries)) if (e.name.includes(a[0])) console.log(n, e.name); }
else if (command === 'add') { const n = 2000000 + Object.keys(v.entries).length; v.entries[n] = { name: value('name'), value: readFileSync(0, 'utf8') }; save(); console.log(`Added “${value('name')}” (#${n}).`); }
else if (command === 'request' && v.answer === 'signed out') { console.error('Nutcracker is not signed in.'); process.exit(4); }
else if (command === 'request') { v.requests.push({ url: a[1], method: value('method'), body: JSON.parse(readFileSync(value('body-file'), 'utf8')) }); save(); console.log('{"id":"t1"}'); }
else process.exit(1);
