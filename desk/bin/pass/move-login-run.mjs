// The usage-limit step's move of a paused worker (pass/advance.mjs decideUsageLimit `move-login`), run
// for pass.mjs: queue.mjs requeue's own path for a paused worker, its process ended if it still runs,
// its worktree committed, and the ticket queued for a fresh session from its handoff stage.
//   a        the move: { key, from, limit }
//   qRun     runs queue.mjs, -> { ok, out }; `report` the pass's report; `noteLimit(login, limit)`
// -> requeue's line, or null where it refused
export function requeueMoved(a, { qRun, report, noteLimit }) {
  const r = qRun(['requeue', a.key, '--end-paused']);
  // A requeue whose worktree could not be committed is still made, and exits for the person.
  const head = `${a.key} requeued: `;
  const line = r.out.split('\n').find((l) => l.startsWith(head));
  if (line && !r.ok) report.failed.push(`${a.key}: moved off login ${a.from.name ?? a.from.dir} to a fresh session, but its worktree's work was not committed: look at it before its next worker starts (${line.slice(head.length)})`);
  // The worker was what kept its login from being probed: its known reset is noted for the login it
  // left, so desk-q's probe and a pass's wait for it (usage-probe.mjs probeHeld).
  if (line && a.limit) noteLimit(a.from, a.limit);
  if (line) return line.slice(head.length);
  report.failed.push(`${a.key}: not moved off login ${a.from.name ?? a.from.dir}, where it waits at a usage limit: queue.mjs requeue refused (${r.out.split('\n').pop()})`);
  return null;
}
