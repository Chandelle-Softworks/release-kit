// Finding what GitHub built for a version tag, and looking for it regularly.
import { join } from 'node:path';
import { KIT, WINDOWS, run, stop } from './tools.mjs';

const TASK = 'Chandelle release-kit';
const api = (path) => JSON.parse(run('gh', ['api', path]));

// Runs that a push started, on the app's own repository
export const runsOf = (repo) => api(`repos/${repo}/actions/runs?event=push&per_page=100`).workflow_runs;
const number = (tag) => tag.slice(1).split('.').map(Number);
const order = (a, b) => number(a.tag).map((n, i) => n - number(b.tag)[i]).find((d) => d) || 0;
// Oldest first, the newest finished run for each tag
export function newestTags(runs) {
  const seen = new Map();
  for (const r of [...runs].sort((a, b) => a.id - b.id)) if (/^v\d+\.\d+\.\d+$/.test(r.head_branch) && r.path === '.github/workflows/release.yml' && r.conclusion) seen.set(r.head_branch, { id: r.id, tag: r.head_branch, sha: r.head_sha, passed: r.conclusion === 'success', url: r.html_url });
  return [...seen.values()].sort(order);
}
export const tagsOut = (repo) => new Set(api(`repos/${repo}/releases?per_page=100`).filter((r) => !r.draft).map((r) => r.tag_name));

export const newerThanAll = (tag, out) => [...out].filter((t) => /^v\d+\.\d+\.\d+$/.test(t)).every((t) => order({ tag }, { tag: t }) > 0);

// A Windows scheduled task. It runs while Josiah is signed in to Windows, locked or not, because Nutcracker does too.
// A pass missed while the PC slept or was off runs as soon as it is back. It never wakes the PC.
export function schedule(repos) {
  if (!WINDOWS) stop('This runs on a Windows PC');
  const q = (s) => `'${String(s).replaceAll("'", "''")}'`;
  const command = repos && `--headless "${process.execPath}" "${join(KIT, 'release.mjs')}" local watch ${repos.join(' ')} --log`;
  run('powershell', ['-NoProfile', '-NonInteractive', '-Command', repos ? `$ErrorActionPreference='Stop'
$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ${q(command)}
$t = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10)
$s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
Register-ScheduledTask -TaskName ${q(process.env.RELEASE_KIT_TASK || TASK)} -Action $a -Trigger $t -Settings $s -Force | Out-Null`
    : `Unregister-ScheduledTask -TaskName ${q(process.env.RELEASE_KIT_TASK || TASK)} -Confirm:$false -ErrorAction Stop`]);
}
