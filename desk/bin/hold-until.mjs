// The conditions `queue.mjs hold <TICKET> --until "<condition>" --reason "<why>"` holds a ticket on
// (#1940): a hold the orchestrator takes on purpose, which no person has to lift. The pass releases it
// once its condition is met (pass/parks.mjs decideUntilHolds), and desk-q shows it waiting, never as
// needing the person.
//
//   <owner/name> has <N> running   that repo has at least N tickets running across its live batches
//   after <ISO time>                that time has passed (the time names its zone, Z or +hh:mm)
//
// Imports nothing of desk's but machine.mjs, so batch-state.mjs can read a hold without a cycle.
import { isRealDay } from './machine.mjs';

export const UNTIL_FORMS = '"<owner/name> has <N> running" or "after <ISO time with its zone>" (e.g. "after 2026-12-01T18:00:00Z")';

const REPO = /^([A-Za-z0-9][\w.-]*)(?:\/|__)([\w.-]+)\s+has\s+(\d+)\s+running$/i;
const AFTER = /^(?:after\s+)?(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))$/i;

// `raw` as a condition: { ok: true, cond } with cond { kind: 'running', repo: '<owner/name>', slug, n }
// or { kind: 'after', at: an ISO time in UTC }; else { ok: false, why }.
export function parseUntil(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, ' ');
  const r = REPO.exec(s);
  if (r) {
    const n = Number(r[3]);
    if (n < 1) return { ok: false, why: `"${s}": N must be 1 or more, as any repo has 0 running` };
    return { ok: true, cond: { kind: 'running', repo: `${r[1]}/${r[2]}`, slug: `${r[1]}__${r[2]}`, n } };
  }
  const a = AFTER.exec(s);
  if (a) {
    const ms = isRealDay(a[1].slice(0, 10)) ? Date.parse(a[1].toUpperCase()) : NaN;
    return Number.isNaN(ms) ? { ok: false, why: `"${a[1]}" is not a real time` } : { ok: true, cond: { kind: 'after', at: new Date(ms).toISOString() } };
  }
  return { ok: false, why: `"${s}" is not one of: ${UNTIL_FORMS}` };
}

// The condition as words, after "starts once".
export const describeUntil = (c) => (c.kind === 'running' ? `${c.repo} has ${c.n} running` : `${c.at} has passed`);

// Whether condition `c` is met: `now` in ms, and `runningOf(slug)` the tickets running across that
// repo's live batches (borrow.mjs liveRunning).
export function untilMet(c, { now = Date.now(), runningOf = () => 0 } = {}) {
  if (c.kind === 'after') return now >= Date.parse(c.at);
  if (c.kind === 'running') return (runningOf(c.slug) ?? 0) >= c.n;
  return false;
}
