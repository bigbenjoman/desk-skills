// Live model routing: whether the router chooses the model of one repo's review repairs, and which routes it may choose.
// It is off until a person approves it by hand (levers.mjs route), behind a pilot whose report passes
// (model-router-pilot.mjs pilotReport), and off again as soon as a limit is crossed or they turn it off. The pass starts
// what it chooses (pass/router-live-run.mjs). Nothing here starts, stops or approves anything by itself.
//
// Its folder is <usage>/model-router-live, one approval for the computer, so never two repos or kinds of work at once:
//   approval.json  {"v": 1, "repo": "<slug>", "activity": "repairs", "arm": "control", "routes": ["<the pilot's>", "<its control's>"],
//                   "plan_digest": "<the pilot plan its report is of>", "cap_usd": <n>,
//                   "limits": {"failed_attempts": <int>, "unknown_costs": <int>}, "approved_at": "<ISO time>", "revoked_at": null | "<ISO time>"}
//     `routes` are the two the pilot measured, the one that passed first: no other is approved. `arm` is the router's pick
//     the report names (model-router-report.mjs armOf). `limits` are the plan's own abort counts. A Codex route is passed over
//     unless the report the pilot's folder keeps of that plan is of a trial of it, and passes (router-codex.mjs codexPassed).
//   paid/ledger.jsonl  one line for each thing the pass did, `approval` the one it was under (approvalId):
//     start     {approval, repo, state, ticket, session, route, passed_over: [{route, why}], ready_at, at}: the one decision
//     preflight {approval, ticket, session, usd, at}: one it paid for, whether or not that session started
//     void      {approval, session}: that session never started
//     end       {approval, session, status: "completed" | "cut_short" | "failed", identity, launched, usd, at}, `usd` with its preflights'
//     rule_out  {approval, ticket, ready_at, route, why, at}: not to be chosen again, for that repair, or for any with a null ticket
//     stop      {approval, type: "quality" | "cost" | "safety", why, at}: live routing is over for that approval
import { existsSync } from 'node:fs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { evaluateActivities } from './model-router-activity.mjs';
import { has } from './model-router-classify.mjs';
import { approvalPath, readApproval, readLedger } from './model-router-paid.mjs';
import { LIVE_ACTIVITY, launchFault, pinned } from './model-router-pilot.mjs';
import { planDigest } from './model-router-report.mjs';
import { isoTime, parseRoute, takeSnapshot } from './model-router.mjs';
import { codexPassed, liveDir, onCodex, pilotDir } from './router-codex.mjs';

const VERSION = 1;
export { liveDir };

// ---- the approval -----------------------------------------------------------------------------------
// The same whether or not it has been turned off since.
export const approvalId = (a) => planDigest({ ...a, revoked_at: null });
const least1 = (n) => Number.isInteger(n) && n >= 1;
// A route the pass can start that names one release, which no Fable is.
const startable = (id) => pinned(id) && !launchFault(parseRoute(id));
const approvalOk = (a) => has(a, ['v', 'repo', 'activity', 'arm', 'routes', 'plan_digest', 'cap_usd', 'limits', 'approved_at', 'revoked_at']) && a.v === VERSION
  && typeof a.repo === 'string' && a.activity === LIVE_ACTIVITY && Array.isArray(a.routes) && a.routes.length > 0 && a.routes.every(startable)
  && Number.isFinite(a.cap_usd) && a.cap_usd > 0 && has(a.limits, ['failed_attempts', 'unknown_costs']) && Object.values(a.limits).every(least1)
  && isoTime(a.approved_at) && (a.revoked_at === null || isoTime(a.revoked_at));

// Whether live routing is on now.
//   -> null with no approval, { approval, id, why: null } where it is on, or { approval, id, why } (both null where the
//      file cannot be used) where it is not
export function liveStanding(out = liveDir()) {
  if (!existsSync(approvalPath(out))) return null;
  const { approval: a, refusal } = readApproval(out);
  if (refusal || !approvalOk(a)) return { approval: null, id: null, why: `the approval at ${approvalPath(out)} cannot be used` };
  const id = approvalId(a), stop = readLedger(out).find((r) => r.kind === 'stop' && r.approval === id);
  return { approval: a, id, why: a.revoked_at ? `it was turned off at ${a.revoked_at}` : stop ? `${stop.type}: ${stop.why}` : null };
}

// Turns live routing on for one repo's `activity`, on the evidence of `report` (pilotReport's), spending up to `cap_usd`.
//   -> { approval } | { refused: why }, which writes nothing
export function approveLive({ repo, activity, cap_usd, report, out = liveDir(), now = new Date() }) {
  const refused = (why) => ({ refused: why });
  if (activity !== LIVE_ACTIVITY) return refused(`the router chooses the model of ${LIVE_ACTIVITY} alone, not of ${activity}`);
  if (!(Number.isFinite(cap_usd) && cap_usd > 0)) return refused('it needs the most it may spend, in dollars at API prices');
  const was = liveStanding(out);
  if (was?.approval && !was.why && was.approval.repo !== repo) return refused(`it is on for ${was.approval.activity} in ${was.approval.repo}, and one repo is allowed at a time: turn that off first`);
  if (report.verdict !== 'ready_for_decision') return refused(`the pilot report is not a pass (${report.verdict}): ${report.blocks.map((b) => `${b.type}: ${b.why}`).join('; ')}`);
  const { plan } = report;
  if (plan.repo !== repo || plan.activity !== activity) return refused(`the pilot report is of ${plan.activity} in ${plan.repo}`);
  if (!plan.arm) return refused('the pilot report does not say which of the router\'s picks it tested');
  const routes = [plan.route, plan.control_route].filter(startable);
  if (routes[0] !== plan.route) return refused(`desk cannot start ${plan.route}`);
  const { failed_attempts, unknown_costs } = plan.thresholds.abort;
  const approval = { v: VERSION, repo, activity, arm: plan.arm, routes, plan_digest: plan.digest, cap_usd, limits: { failed_attempts, unknown_costs }, approved_at: now.toISOString(), revoked_at: null };
  writeJsonAtomic(approvalPath(out), approval, { mode: 0o600, sync: true });
  return { approval };
}

// Turns it off for `repo`: the next pass starts its repairs as before.  -> { approval } as left, or null where none is on there
export function endLive({ repo, out = liveDir(), now = new Date() }) {
  const was = liveStanding(out);
  if (was?.approval?.repo !== repo || was.approval.revoked_at) return null;
  const approval = { ...was.approval, revoked_at: now.toISOString() };
  writeJsonAtomic(approvalPath(out), approval, { mode: 0o600, sync: true });
  return { approval };
}

// ---- the limits ----------------------------------------------------------------------------------------
// What approval `id`'s starts in the ledger's `rows` came to, with the preflights of each session that has no end, which
// an end's own cost holds.  -> { starts, failed, unknown_costs, spent_usd }
export function liveTally(rows, id) {
  const mine = rows.filter((r) => r.approval === id), of = (kind) => mine.filter((r) => r.kind === kind), ends = of('end');
  const none = new Set(of('void').map((r) => r.session)), ended = new Set(ends.map((r) => r.session));
  const paid = [...ends, ...of('preflight').filter((r) => !ended.has(r.session))];
  return { starts: of('start').filter((r) => !none.has(r.session)).length, failed: ends.filter((r) => r.status === 'failed').length,
    unknown_costs: new Set(paid.filter((r) => r.usd === null).map((r) => r.session)).size, spent_usd: paid.reduce((n, r) => n + (r.usd ?? 0), 0) };
}
// The limit of `standing` that `rows` have crossed, or a safety stop the pilot it rests on has recorded since it was
// approved.  -> { type, why } | null
export function limitCrossed({ approval: a, id }, rows, pilotRows = readLedger(pilotDir())) {
  const n = liveTally(rows, id);
  if (n.failed >= a.limits.failed_attempts) return { type: 'quality', why: `${n.failed} repair(s) did not finish or ran on another model, and the limit is ${a.limits.failed_attempts}` };
  if (n.unknown_costs >= a.limits.unknown_costs) return { type: 'cost', why: `${n.unknown_costs} start(s) have no known cost, and the limit is ${a.limits.unknown_costs}` };
  if (n.spent_usd >= a.cap_usd) return { type: 'cost', why: `${n.spent_usd.toFixed(2)} USD was spent, and the limit is ${a.cap_usd}` };
  const unsafe = pilotRows.find((r) => r.kind === 'stop' && r.plan_digest === a.plan_digest && r.reason !== 'approval_expired' && Date.parse(r.at) > Date.parse(a.approved_at));
  return unsafe ? { type: 'safety', why: `the pilot it rests on was stopped: ${unsafe.why}` } : null;
}

// ---- the choice ----------------------------------------------------------------------------------------
// The approved routes repair `ticket` (ready at `ready_at`) may start on now, the router's choice first: its static order
// over the approved routes, less those that fail its own checks or were ruled out.
//   opts: rows (the ledger's), policy (model-router.mjs loadPolicy's), sensitivity (the ticket's), now, standing (takeSnapshot's),
//     pilot (the pilot's folder)
//   -> { routes: [route id], passed_over: [{ route, why }], outside: <bool> (every route was refused for how sensitive the ticket
//        is, so the approval does not reach it) }
export function chooseRoutes({ approval, id }, { ticket, ready_at }, { rows, policy: { policy }, sensitivity, now = Date.now(), standing, pilot = pilotDir() }) {
  const passed_over = [], over = (route, why) => { passed_over.push({ route, why }); return false; };
  const open = approval.routes.filter((route) => {
    const out = rows.find((r) => r.kind === 'rule_out' && r.approval === id && r.route === route && (r.ticket === null || (r.ticket === ticket && r.ready_at === ready_at)));
    if (out) return over(route, out.why);
    if (onCodex(route) && !codexPassed(pilot, { digest: approval.plan_digest, route })) return over(route, 'no report of a Codex trial that passes is kept');
    return policy.activities?.[approval.activity]?.routes.includes(route) || over(route, `the router's settings do not approve it for ${approval.activity}`);
  });
  const own = { ...policy, candidates: policy.candidates.filter((c) => open.includes(c.route)), activities: { ...policy.activities, [approval.activity]: { ...policy.activities?.[approval.activity], routes: open } } };
  const snapshot = takeSnapshot({ policy: own, digest: null }, { now, ...(standing ? { standing } : {}) });
  const [judged] = evaluateActivities({ policy: own, snapshot, activities: [approval.activity], facts: { sensitivity } });
  const no = new Map(judged.rejections.map((r) => [r.route, r.reasons]));
  const routes = open.filter((route) => !no.has(route) || over(route, no.get(route).join(', ')));
  return { routes, passed_over, outside: no.size > 0 && no.size === open.length && [...no.values()].every((why) => why.includes('sensitive_disallowed')) };
}
