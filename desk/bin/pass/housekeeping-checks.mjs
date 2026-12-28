// What GitHub shows of desk's own housekeeping PRs (housekeeping.mjs), for the pass's ticketless step to
// record: each one's checks, green, red with the check named, or still waiting, and the §4 Merge holds it
// falls under, which needs-you shows. And the person's approvals, which that step carries over clean updates.
import { createHash } from 'node:crypto';
import { evaluateGate, normaliseRollup, skippedOnly } from '../gate.mjs';
import { housekeepingKind } from '../housekeeping.mjs';
import { readStates } from '../pr-states.mjs';
import { ticketlessPrs } from './ticketless-prs.mjs';

const REASONS = 3;
// A PR's rollup as { state: 'green' | 'red' | 'waiting', why }, `why` the reasons it is not green. It is judged
// as the merge driver's gate judges it. Checks all skipped are waiting: a draft's run once it leaves draft.
export function checksState(rollup, lists) {
  const checks = normaliseRollup(rollup), gate = evaluateGate(checks, lists);
  const named = gate.failing.map((f) => `"${f.name}" ${f.conclusion}`);
  if (named.length) return { state: 'red', why: named };
  if (gate.state === 'pass') return { state: 'green', why: [] };
  if (skippedOnly(checks)) return { state: 'waiting', why: ['every check was skipped, as CI does on a draft'] };
  return { state: gate.state === 'fail' ? 'red' : 'waiting', why: gate.reasons.slice(0, REASONS) }; // cut-ok: a list
}

// Each housekeeping PR of `prs` (gh's open PRs) on GitHub repo `repo`: Map(number -> { head, checks }), read
// in one call for every PAGE of them, and none where there is no such PR. One GitHub did not give is left out.
// `run(args)` is gh -> { ok, out }; `lists` the gate's { required, advisory, extra }.
export function housekeepingChecks(prs, repo, lists, run) {
  const mine = (prs ?? []).filter((p) => housekeepingKind(p.headRefName)).map((p) => Number(p.number));
  if (!mine.length) return new Map();
  const { states } = readStates(repo, mine, { run: (args) => { const r = run(args); return { status: r.ok ? 0 : 1, stdout: r.out, stderr: r.ok ? '' : r.out }; } });
  return new Map([...states].map(([n, s]) => [n, { head: s.headRefOid, checks: checksState(s.statusCheckRollup, lists) }]));
}

// The holds that leave PR `n`'s merge to a person at `head`, as { at, why }: `why` null where there are none, and
// `at` names the head and `rows` (what the config says of holds) they were read under, so `was`, the one
// recorded, stands while neither changes. Null where `heldAt(n)` (gate.mjs held) could not read them there.
export function holdAt(n, head, was, rows, heldAt) {
  const at = createHash('sha256').update(JSON.stringify([head, rows])).digest('hex').slice(0, 12); // cut-ok: a digest
  if (was?.at === at) return was;
  const r = heldAt(n);
  return r?.head === head ? { at, why: r.holds.map((h) => `${h.why} (${h.glob})`).join('; ') || null } : null;
}

// The ticketless step's snapshot `s` (ticketless-prs.mjs) with `states`: housekeepingChecks for the PRs of it
// that no ticket owns, each with its `hold` (holdAt), and `approvals`, the person's (housekeeping.mjs).
export function withHousekeeping(s, repo, lists, { run, rows, heldAt, approvals }) {
  const listed = new Set(ticketlessPrs(s).map((p) => p.pr)), was = new Map((s.recorded ?? []).map((p) => [Number(p?.pr), p]));
  const states = housekeepingChecks(s.prs?.filter((p) => listed.has(Number(p.number))), repo, lists, run);
  for (const [n, x] of states) x.hold = holdAt(n, x.head, was.get(n)?.hold, rows, heldAt);
  return { ...s, states, approvals: states.size ? approvals() : {} };
}
