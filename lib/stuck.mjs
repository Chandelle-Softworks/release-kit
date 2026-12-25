// Tells Josiah when a release has been stuck for a while: a task for him in Volet Ballet, which also puts it in his Microsoft To Do.
// If Volet Ballet cannot be reached, for example because Nutcracker is signed out, Windows shows a notification instead.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { planner } from './publish.mjs';
import { WINDOWS, run } from './tools.mjs';

const WHO = 'Josiah', PASSES = 3, MINUTES = Number(process.env.RELEASE_KIT_STUCK_MINUTES ?? 30);
const answer = (r) => { try { return JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)); } catch { return {}; } };

function onScreen(title, text) {
  if (process.env.RELEASE_KIT_TOAST) return writeFileSync(process.env.RELEASE_KIT_TOAST, `${title}\n${text}`);
  if (!WINDOWS) return;
  // The words go in through the environment, so nothing in them can run
  run('powershell', ['-NoProfile', '-NonInteractive', '-Command', `$null=[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
$x=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent('ToastText02');$t=$x.GetElementsByTagName('text')
$null=$t.Item(0).AppendChild($x.CreateTextNode($env:KIT_TITLE));$null=$t.Item(1).AppendChild($x.CreateTextNode($env:KIT_TEXT))
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))`],
  { env: { ...process.env, KIT_TITLE: title, KIT_TEXT: text }, quiet: true });
}

// Called after every pass, with why the app is stuck, or nothing when all is well
export async function stuck(file, repo, why) {
  const was = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  if (!why) {
    if (!was) return;
    if (was.task && !(await planner('PATCH', `/api/tasks/${was.task}`, { status: 'done' })).ok) return;
    return rmSync(file);
  }
  const now = { since: Date.now(), passes: 0, ...was };
  now.passes++;
  const late = now.passes >= PASSES && Date.now() - now.since >= MINUTES * 60000;
  if (late && !now.task) {
    const title = `${repo}: a release is stuck`;
    const day = new Date().toLocaleDateString('sv');
    const made = await planner('POST', '/api/tasks', { project_id: repo, title, assignee: WHO, due_date: day, priority: 1, description: `${why}\n\nThe ThinkPad tries again every 10 minutes and closes this task when the release is out. You can ask Claude to look at it.` });
    const task = made.ok && answer(made);
    now.task = task && (task.id || task.task?.id || task.ref);
    if (now.task) console.log(`${repo}: told ${WHO} that it is stuck`);
    else if (!now.shown) { onScreen(title, why); now.shown = true; console.log(`${repo}: Volet Ballet could not be told (${made.text.trim().slice(0, 200)}), so Windows showed it`); }
  }
  writeFileSync(file, JSON.stringify(now));
}
