// The conditions `queue.mjs hold <TICKET> --until "<condition>" --reason "<why>"` holds a ticket on:
// a hold the orchestrator takes on purpose, which no person has to lift. The pass releases it once its
// condition is met (pass/parks.mjs decideUntilHolds), and desk-q shows it waiting, never as needing
// the person.
//
//   <owner/name> has <N> running   that repo has at least N tickets running across its live batches
//   after <ISO time>                that time has passed (the time names its zone, Z or +hh:mm)
//
// Imports only clears-when.mjs, whose `after <ISO time>` it reads the same way, so batch-state.mjs can
// read a hold without a cycle.
import { ISO_TIME, afterCond } from './clears-when.mjs';

export const UNTIL_FORMS = '"<owner/name> has <N> running" or "after <ISO time with its zone>" (e.g. "after 2026-12-01T18:00:00Z")';

const REPO = /^([A-Za-z0-9][\w.-]*)(?:\/|__)([\w.-]+)\s+has\s+(\d+)\s+running$/i;
const AFTER = new RegExp(`^(?:after\\s+)?(${ISO_TIME})$`, 'i');

// The wait only the pass lays, on a red base's repair while another desk's PR repairs the same red
// (pass/repair-yield.mjs, which alone ends it, so untilMet never does): `red base repair PR <owner/name>#<n> ends`.
const REPAIR_PR = /^red base repair PR ([A-Za-z0-9][\w.-]*\/[\w.-]+)#([1-9]\d*) ends$/;
export const repairPrCond = (repo, n) => ({ kind: 'repair-pr', repo, n: Number(n), raw: `red base repair PR ${repo}#${n} ends` });

// `raw` as a condition: { ok: true, cond } with cond { kind: 'running', repo: '<owner/name>', slug, n },
// { kind: 'after', at: an ISO time in UTC } or repairPrCond's; else { ok: false, why }. The slug is lower
// case, as desk-env slugOf names every repo's folders.
export function parseUntil(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, ' ');
  const pr = REPAIR_PR.exec(s);
  if (pr) return { ok: true, cond: repairPrCond(pr[1], pr[2]) };
  const r = REPO.exec(s);
  if (r) {
    const n = Number(r[3]);
    if (n < 1) return { ok: false, why: `"${s}": N must be 1 or more, as any repo has 0 running` };
    return { ok: true, cond: { kind: 'running', repo: `${r[1]}/${r[2]}`, slug: `${r[1]}__${r[2]}`.toLowerCase(), n } };
  }
  const a = AFTER.exec(s);
  if (a) {
    const c = afterCond(a[1]);
    return c.why ? { ok: false, why: c.why } : { ok: true, cond: c };
  }
  return { ok: false, why: `"${s}" is not one of: ${UNTIL_FORMS}` };
}

// The condition as words, after "starts once".
export const describeUntil = (c) => (c.kind === 'running' ? `${c.repo} has ${c.n} running`
  : c.kind === 'repair-pr' ? `#${c.n} closes unmerged, or merges and the base fails again after it` : `${c.at} has passed`);

// Whether condition `c` is met: `now` in ms, and `runningOf(slug)` the tickets running across that
// repo's live batches (borrow.mjs liveRunning).
export function untilMet(c, { now = Date.now(), runningOf = () => 0 } = {}) {
  if (c.kind === 'after') return now >= Date.parse(c.at);
  if (c.kind === 'running') return (runningOf(c.slug) ?? 0) >= c.n;
  return false;
}
