// The approval window lists every key it hands over, so a very long list would not fit on the screen.
export const KEYS_PER_APPROVAL = 20;
// Splits signing jobs into rounds, one approval each. An app's keys always stay in the same round.
export function rounds(jobs, most = KEYS_PER_APPROVAL) {
  const all = [[]], size = (round) => round.reduce((n, j) => n + Object.keys(j.entries).length, 0);
  for (const j of jobs) {
    if (all.at(-1).length && size(all.at(-1)) + size([j]) > most) all.push([]);
    all.at(-1).push(j);
  }
  return all;
}
