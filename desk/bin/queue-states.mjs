// A ticket's states in the queue, and the finished ones. A module of its own, importing nothing, so
// the ticket ledger can read them while the queue store, which appends to that ledger, is still loading.
export const STATES = ['queued', 'triaged', 'running', 'parked', 'done', 'failed'];
export const FINISHED = ['done', 'failed'];
// What a park waits on: a step only the person takes, a question, a blocker, a stop, a date, a
// condition the pass reads (queue.mjs hold --until), a failure, a step desk runs itself that a worker
// parked as the person's (step-label.mjs: host, follow), or the orchestrator holding it back to free
// capacity for other work (queue.mjs hold --for).
export const PARK_KINDS = ['person-step', 'question', 'hold', 'stopped', 'date', 'until', 'failure', 'host', 'follow', 'capacity'];

// Ticket `t`'s blockers, in the order they were added. held_by, the pipe-joined string every writer
// still sets (null once released), is read wherever the ticket has the field, so a writer that changes
// only held_by is read as it left it; `holds` is the same list, which each queue write lays beside it
// (holdsLaid), read only for a ticket without held_by.
export const blockersOf = (t) => {
  if (!t || typeof t !== 'object') return [];
  if ('held_by' in t || !Array.isArray(t.holds)) return String(t.held_by ?? '').split('|').filter(Boolean);
  return t.holds.filter((k) => typeof k === 'string' && k !== '');
};

// Whether ticket `t` is a red base's repair, admitted by the pass (pass/red-base-run.mjs admitRepairAs). The merge
// driver merges nothing into the base until it lands, so it starts before every other ticket.
export const isBaseRedRepair = (t) => t?.admitted_by === 'base-red';

// The red line for a red base's repair waiting to start past the pass interval, from the batch's red
// record (queue `base_red`, pass/base-gate.mjs: its `repair_wait` { key, since, why, every_ms }), or null.
// desk-q and needs-you both draw it.
const span = (ms) => (ms < 120 * 60_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${(ms / 3_600_000).toFixed(1)} h`);
export function repairWaitLine(red, now = Date.now()) {
  const w = red?.repair_wait;
  const waited = now - Date.parse(w?.since ?? '');
  if (!w?.key || !(waited > (Number(w.every_ms) || 0))) return null;
  const redFor = now - Date.parse(red.since ?? '');
  return `${w.key}, the repair of ${red.branch}, has not started in ${span(waited)}${Number.isFinite(redFor) ? `, and ${red.branch} has been red for ${span(redFor)}` : ''}. Why: ${w.why}.`;
}

// Another desk's repair PR as every line names it, from a wait `w` ({ pr, branch, author }).
export const repairPrName = (w) => `PR #${w.pr} (${w.branch}${w.author ? `, by ${w.author}` : ''})`;
// The red base's line on desk-q: the other desk's repair PR this batch waits on (the record's `waits_on`,
// pass/repair-yield.mjs), which needs nobody, else its own repair waiting to start (repairWaitLine), or null.
export function redBaseLine(red, now = Date.now()) {
  const w = red?.waits_on;
  if (w?.pr == null) return repairWaitLine(red, now);
  const redFor = now - Date.parse(red.since ?? '');
  return `${red.branch} ${Number.isFinite(redFor) ? `has been red for ${span(redFor)}` : 'is red'}. Its repair waits on ${repairPrName(w)}, already open for the same red: ${w.url}`;
}

// Queue `q` with each ticket that has a held_by given `holds`, the same blockers as a list. -> `q`.
export function holdsLaid(q) {
  for (const t of Object.values(q?.tickets ?? {})) {
    if (t && typeof t === 'object' && 'held_by' in t) t.holds = blockersOf(t);
  }
  return q;
}
