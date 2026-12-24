// Loaded into the kit during tests: answers `gh` from a file, the way GitHub would, and leaves every other program alone.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
const real = childProcess.spawnSync;
childProcess.spawnSync = (program, args, options) => {
  if (program !== 'gh') return real(program, args, options);
  const h = JSON.parse(readFileSync(process.env.FAKE_HUB, 'utf8')), ok = (x = '') => { writeFileSync(process.env.FAKE_HUB, JSON.stringify(h)); return { status: 0, stdout: typeof x === 'string' ? x : JSON.stringify(x), stderr: '' }; };
  const after = (f) => args[args.indexOf(f) + 1], body = () => JSON.parse(options.input);
  if (args[0] === 'secret') { const s = (h.secrets[after('-R')] ??= {}); if (args[1] === 'list') return ok(Object.keys(s).map((name) => ({ name }))); s[args[2]] = options.input; return ok(); }
  if (args[0] === 'release') {
    const rel = h.releases[after('-R')].find((r) => r.tag_name === args[2]);
    if (args[1] === 'download') { copyFileSync(rel.assets.find((a) => a.name === after('-p')).kept, after('-O')); return ok(); }
    const name = basename(args[3]), kept = `${process.env.FAKE_HUB}.${h.next++}`, bytes = readFileSync(args[3]);
    copyFileSync(args[3], kept);
    rel.assets = rel.assets.filter((a) => a.name !== name).concat({ name, kept, state: 'uploaded', size: bytes.length, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, browser_download_url: `https://github.com/${after('-R')}/releases/download/${rel.tag_name}/${name}` });
    return ok();
  }
  if (args[0] === 'run') { for (const f of readdirSync(h.artifacts[args[2]][after('-n')])) copyFileSync(join(h.artifacts[args[2]][after('-n')], f), join(after('-D'), f)); return ok(); }
  const path = args.find((a) => a.startsWith('repos/')), [, owner, name, kind, ...rest] = path.split('?')[0].split('/'), repo = `${owner}/${name}`, all = (h.releases[repo] ??= []);
  if (kind === 'actions') return ok({ workflow_runs: h.runs?.[repo] || [] });
  if (kind === 'contents') {
    const f = rest.join('/');
    if (args.includes('PUT')) { h.files[f] = Buffer.from(body().content, 'base64').toString(); return ok({}); }
    return f in h.files ? ok({ sha: 'x', content: Buffer.from(h.files[f]).toString('base64') }) : { status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
  }
  if (args.includes('POST')) { const r = { id: h.next++, assets: [], published_at: '2026-12-24T00:00:00Z', html_url: `https://github.com/${repo}/releases/tag/${body().tag_name}`, ...body() }; all.push(r); return ok(r); }
  if (args.includes('PATCH')) { all.find((r) => String(r.id) === rest[0]).draft = false; return ok({}); }
  if (rest[0] === 'tags') return ok(all.find((r) => !r.draft && r.tag_name === rest[1]));
  return ok(args.includes('--slurp') ? [all] : all);
};
syncBuiltinESMExports();
