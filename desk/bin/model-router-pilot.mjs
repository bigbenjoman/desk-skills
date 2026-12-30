// The model router's pilot gate: whether one ticket may start on the one route a person approved for one repo
// and one activity, within one spend ceiling. It is off unless that person's signed approval is on this
// computer. A start needs a `launcher` its caller passes in: desk's one is the pass's (pass/router-trial-run.mjs),
// which starts review repairs alone (LIVE_ACTIVITY). The command below starts nothing.
//
//   node model-router-pilot.mjs simulate <TICKET> --activity <activity>   what a start would be told; writes nothing
//   node model-router-pilot.mjs replay       settles what the pilot owns and records why new starts stopped
//   node model-router-pilot.mjs report [--json]   the pilot against its matched controls, and what blocks widening it;
//                                                 writes nothing
//
// Its folder is <usage>/model-router-pilot, one pilot for the computer, laid out as a paid trial's
// (model-router-paid.mjs), whose ledger, reservations and containment probes it uses:
//   plan.json      frozen before any outcome:
//     {"v": 1, "digest": "<planDigest of the rest>", "repo": "<slug>", "activity": "repairs", "frozen_at": "<ISO time>",
//      "route": "<route id>", "control_route": "<route id>",
//      "cases": [{"ticket": "<key>", "head": "<the commit its work is at>", "control": "<the key it is matched with>"}],
//      "limits": {"attempt_usd": <n>, "total_usd": <n>, "retries": <int>},
//      "thresholds": {"min_pairs": <int>, "quality_min_diff": <-1..1>, "throughput_min_ratio": <n>, "cost_max_ratio": <n>,
//                     "abort": {"failed_attempts": <int>, "unknown_costs": <int>}}}
//     A plan with a Codex route on either side is refused until a trial with Claude on both has a finished report (below).
//     The differences and ratios are the pilot's over its matched controls'. This gate enforces only `abort`,
//     as counts that stop new starts once reached; `report` judges the rest (model-router-report.mjs pilotCohort).
//   approval.json  the person's, signed after the plan was frozen:
//     {"v": 1, "plan_digest", "repo", "activity", "repo_revision": "<the desk commit that runs it>", "approved_by": "<name>",
//      "approved_at", "expires_at", "revoked_at": null | "<ISO time>", "cap_usd": <n>, "adapter": "<containment adapter>",
//      "signature": "<base64 Ed25519 over desk-ci.mjs stable() of every other field>"}
//     Setting revoked_at revokes it, with no new signature. The adapter `desk-worker` (LIVE_ADAPTER) is no
//     containment: naming it accepts that an attempt runs with desk's ordinary worker permissions, as a repair
//     must push to its pull request. It holds for a live pilot of review repairs alone, and a live start takes no
//     other; every other adapter must pass the containment probes.
//   approvers.json {"<name>": "<Ed25519 public key, PEM>"}: whose signatures count. Desk never writes it.
//   paid/ledger.jsonl  each reservation, attempt, settlement and `stop`, and of a live pilot:
//     launch       {attempt_id, plan_digest, ticket, session, ready_at, at}: the session an attempt is to start as
//     preflight    {attempt_id, usd}: what the preflight made for it cost, null where that is not known
//     launch_void  {attempt_id}: that session never started, so the attempt cost its preflight alone
//     control      {plan_digest, ticket, pair, session, model, effort, ready_at, at}: a matched control's start
//     end          {plan_digest, ticket, pr, outcome}: how a ticket or control went once merged or closed, `outcome`
//                  an outcomes.jsonl line
//   outcomes.jsonl how a ticket or control went as a person records it, which stands in place of its `end` line; its
//                  shape is in model-router-report.mjs. Desk never writes it. What a ticket cost is in neither: that is
//                  read from its worker logs, every run, from its trial start on where the ledger has one.
//   reports/<plan digest>.json  the report of each finished trial of review repairs, whatever its verdict, which the pass
//                  keeps (saveReport) so it outlives its plan (router-codex.mjs). One plan is in the folder at a time.
//
// Costs are in dollars at API prices, a plan's allowance included, so the ceiling holds where nothing is
// charged. A route paid per use never qualifies, and neither does one whose allowance was not read. An OpenCode
// Go or Token Pass route cannot be a pilot's: it runs on a key file the containment probes are not given.
//
// A stop (the approval expired or revoked, a case's head moved, another model proven or none, an attempt over its
// limit) is recorded once the pilot owns an attempt, and holds against every approval given by then: only one given
// later than the last such stop was recorded lifts it, never the same approval, or an earlier one, put back. An abort
// count reached ends the plan, whoever signs it again. Any other refusal holds only while it is true.
// An attempt already running on its approved model drains; one on another model is
// stopped; one that cannot be seen, or whose cost is unknown, keeps its whole reservation. A contained attempt's
// commits stay in its own workspace, so a case's head moving is always someone else's change; a live one pushes to
// its pull request, so its case's head is looked at only between attempts, against the commit the last one left. The
// work of every attempt is `held`: nothing here verifies or accepts it, and a live one's goes to the same reviews,
// checks and merge gate as any other.
import { createPublicKey, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readQueue } from './batch-state.mjs';
import { UNAPPROVED_MODEL } from './claude-policy.mjs';
import { providersPath } from './bench-endpoint.mjs';
import { resultsPath } from './bench-report.mjs';
import { CODEX_EFFORT } from './codex-worker.mjs';
import { stable } from './desk-ci.mjs';
import { EFFORTS, SAFE_ID, queueFile, repoSlug, repoStateOf, stateDir } from './desk-env.mjs';
import { isEndpointKind } from './endpoint-subscriptions.mjs';
import { runningVersion } from './installed.mjs';
import { isMain } from './is-main.mjs';
import { initModel, launchIdentity, namesRelease } from './launched-model.mjs';
import { lastEnding, readLogFile } from './harvest.mjs';
import { evaluateActivities } from './model-router-activity.mjs';
import { has, plain } from './model-router-classify.mjs';
import { factsNow } from './model-router-observe.mjs';
import { PAID_ADAPTERS, adapterRefusal, append, bindingRefusal, fits, ledgerFile, ledgerState, nextAttempt, paidDir, readApproval, readLedger, refusal, reserve, revokedRefusal, withLedgerLock } from './model-router-paid.mjs';
import { pilotCohort, pilotUnread, planDigest, readResults, renderPilot } from './model-router-report.mjs';
import { planPath } from './model-router-trial.mjs';
import { ACTIVITIES, isoTime, leverOf, loadPolicy, parseRoute, takeSnapshot } from './model-router.mjs';
import { FX } from './models-common.mjs';
import { missesFile, readMisses } from './review-misses.mjs';
import { claudeReported, onCodex, pilotDir, readReport, writeReport } from './router-codex.mjs';
import { batchTickets, codexSession, codexUsage, preflightUsage, runDollars, runStart, spawnStarts, taskCost, workerLogs } from './worker-cost.mjs';

const VERSION = 1;
const ARM = 'pilot';
export const LIVE_ADAPTER = 'desk-worker';
export const LIVE_ACTIVITY = 'repairs';
export { pilotDir };
const COMMIT = /^[0-9a-f]{40}$/;
const positive = (n) => Number.isFinite(n) && n > 0;
const count = (n, least) => Number.isInteger(n) && n >= least;

export const cliOf = (route) => (route.provider === 'codex' ? 'codex' : 'claude');
// Whether a route names one release of a model the worker policy fixes, which no Fable is.
export function pinned(id) {
  const r = parseRoute(id);
  return !!r && namesRelease(cliOf(r), leverOf(r));
}
// Why the pass cannot launch parsed route `r` itself, or null. A Codex worker runs at one effort.
export function launchFault(r) {
  if (cliOf(r) === 'codex') return r.harness === 'codex' && r.effort === CODEX_EFFORT ? null : `desk starts Codex in its own harness at ${CODEX_EFFORT} effort alone`;
  if (r.provider !== 'claude' || r.harness !== 'claude-code') return 'desk starts a live attempt on Claude or Codex alone';
  return r.effort === 'default' || EFFORTS.includes(r.effort) ? null : `${r.effort} is no effort a worker can be started at`;
}

// ---- the plan and its approval --------------------------------------------------------------------
// A plan checked.  -> null | why it is invalid
function planProblem(p) {
  if (!has(p, ['v', 'digest', 'repo', 'activity', 'frozen_at', 'route', 'control_route', 'cases', 'limits', 'thresholds']) || p.v !== VERSION) return 'fields';
  if (p.digest !== planDigest(p)) return 'digest';
  if (typeof p.repo !== 'string' || !p.repo || !isoTime(p.frozen_at)) return 'repo or frozen_at';
  if (!Object.hasOwn(ACTIVITIES, p.activity) || ACTIVITIES[p.activity].software === 'only') return 'activity';
  if (!pinned(p.route) || isEndpointKind(parseRoute(p.route).provider) || !pinned(p.control_route) || p.route === p.control_route) return 'routes';
  const { limits: l, thresholds: t } = p;
  if (!has(l, ['attempt_usd', 'total_usd', 'retries']) || !positive(l.attempt_usd) || !positive(l.total_usd) || l.attempt_usd > l.total_usd || !count(l.retries, 0)) return 'limits';
  if (!has(t, ['min_pairs', 'quality_min_diff', 'throughput_min_ratio', 'cost_max_ratio', 'abort']) || !count(t.min_pairs, 1)
    || !(Number.isFinite(t.quality_min_diff) && Math.abs(t.quality_min_diff) <= 1) || !positive(t.throughput_min_ratio) || !positive(t.cost_max_ratio)
    || !has(t.abort, ['failed_attempts', 'unknown_costs']) || !Object.values(t.abort).every((n) => count(n, 1))) return 'thresholds';
  if (!Array.isArray(p.cases) || p.cases.length < t.min_pairs
    || !p.cases.every((c) => has(c, ['ticket', 'head', 'control']) && SAFE_ID.test(c.ticket) && SAFE_ID.test(c.control) && COMMIT.test(c.head))) return 'cases';
  const keys = p.cases.flatMap((c) => [c.ticket, c.control]);
  return new Set(keys).size === keys.length ? null : 'cases';
}

// The plan in the pilot's folder.  -> { plan } | { why } it cannot be used
export function planIn(out) {
  let plan;
  try { plan = JSON.parse(readFileSync(planPath(out), 'utf8')); } catch { return { why: `there is no readable plan at ${planPath(out)}` }; }
  const bad = planProblem(plan);
  return bad ? { why: `the plan's ${bad} cannot be used` } : { plan };
}

const SIGNED = ['v', 'plan_digest', 'repo', 'activity', 'repo_revision', 'approved_by', 'approved_at', 'expires_at', 'revoked_at', 'cap_usd', 'adapter', 'signature'];

// Why approval `a` was not signed by an approver this computer knows, or null.
function signatureRefusal({ signature, ...body }, out) {
  let keys = null;
  try { keys = JSON.parse(readFileSync(join(out, 'approvers.json'), 'utf8')); } catch { /* none is known */ }
  const pem = plain(keys) && Object.hasOwn(keys, body.approved_by) ? keys[body.approved_by] : null;
  if (typeof pem !== 'string') return refusal('approver_unknown', `${body.approved_by} is not an approver on this computer`);
  let good = false;
  try {
    const key = createPublicKey(pem);
    good = key.asymmetricKeyType === 'ed25519' && verify(null, Buffer.from(stable(body)), key, Buffer.from(signature, 'base64'));
  } catch { /* not a key or a signature */ }
  return good ? null : refusal('signature_invalid', `the approval is not signed by ${body.approved_by}`);
}

function approvalProblem(a, plan, { out, repo, revision, now }) {
  if (!plain(a)) return refusal('approval_invalid', 'the approval is not an object');
  const revoked = revokedRefusal(a);
  if (revoked) return revoked;
  if (!has(a, SIGNED) || a.v !== VERSION || !['approved_by', 'adapter', 'signature'].every((k) => typeof a[k] === 'string' && a[k])
    || !isoTime(a.approved_at) || !isoTime(a.expires_at) || !positive(a.cap_usd)) return refusal('approval_invalid', 'the approval has a missing, unknown or unreadable field');
  const no = signatureRefusal(a, out) ?? bindingRefusal(a, plan, revision);
  if (no) return no;
  if (a.repo !== plan.repo || a.activity !== plan.activity) return refusal('approval_mismatch', `the approval is for ${a.activity} in ${a.repo}, and the plan is ${plan.activity} in ${plan.repo}`);
  if (a.repo !== repo) return refusal('scope_mismatch', `the approval is for ${a.repo}, not ${repo}`);
  if (Date.parse(a.approved_at) < Date.parse(plan.frozen_at) || Date.parse(a.approved_at) > now()) return refusal('approval_invalid', 'the approval was not given between the plan being frozen and now');
  if (Date.parse(a.expires_at) <= now()) return refusal('approval_expired', `the approval expired at ${a.expires_at}`);
  return null;
}

// Why `plan` may not try a Codex route yet, or null: Claude is tried against Claude first.
const codexTooSoon = (plan, out) => ([plan.route, plan.control_route].some(onCodex) && !claudeReported(out)
  ? refusal('claude_report_missing', `the plan tries a Codex route (${[plan.route, plan.control_route].find(onCodex)}), and no finished report of a trial with Claude on both sides is kept in ${join(out, 'reports')}`) : null);

// The digest of what a person signed, the same however the file is laid out and whether or not it is revoked.
const consentOf = (a) => (plain(a) ? planDigest({ ...a, signature: null, revoked_at: null }) : null);

// The plan and approval in force now, read afresh.
//   -> { plan (null where not readable), approval, digest (of the approval's bytes, null with none), consent (consentOf it),
//        approvedAt (when it was given, in ms), approves (the digest of the plan it names, null with none),
//        refusal (null where both are good) }
function gate(c) {
  const ap = readApproval(c.out);
  const signed = { consent: consentOf(ap.approval), approvedAt: Date.parse(ap.approval?.approved_at), approves: ap.approval?.plan_digest ?? null };
  const none = { plan: null, approval: null, digest: ap.digest ?? null, ...signed };
  if (ap.refusal) return { ...none, refusal: ap.refusal };
  const { plan, why } = planIn(c.out);
  if (why) return { ...none, refusal: refusal('plan_invalid', why) };
  return { plan, approval: ap.approval, digest: ap.digest, ...signed, refusal: approvalProblem(ap.approval, plan, c) ?? codexTooSoon(plan, c.out) };
}

// ---- this computer, unless a caller says otherwise -------------------------------------------------
// opts: out (the pilot's folder), repo (its slug), revision (desk's commit), now, policy (loadPolicy's), standing
// (takeSnapshot's), facts (`(key) -> { head, moved, sensitivity, authors }`), adapters (PAID_ADAPTERS),
// contained (`(adapter) -> refusal | null`), launcher, adapter (the only one a start would run on: the launcher's where
// it names one, else any)
function context(opts) {
  const out = opts.out ?? pilotDir();
  return {
    out, repo: opts.repo ?? repoSlug(), revision: opts.revision === undefined ? runningVersion() : opts.revision, now: opts.now ?? Date.now,
    policy: opts.policy ?? loadPolicy(), standing: opts.standing, launcher: opts.launcher ?? null, adapter: opts.adapter ?? opts.launcher?.adapter ?? null,
    facts: opts.facts ?? ((key) => { const t = readQueue(queueFile()).tickets?.[key]; return t ? factsNow(stateDir(), t) : { head: null }; }),
    contained: opts.contained ?? ((name) => adapterRefusal(name, 'worker', opts.adapters ?? PAID_ADAPTERS, { keyFile: null, live: providersPath(), shared: dirname(resultsPath()), out })),
  };
}

// ---- which route fits ------------------------------------------------------------------------------
// Every route of the router's policy judged for the plan's activity, each with all that rules it out.
//   -> [{ route, fits, reasons }]; at most one fits, as only the approved route is authorised
function candidatesFor(c, plan, facts, affordable) {
  if (c.policy.invalid) return [];
  const snapshot = takeSnapshot(c.policy, { now: c.now(), ...(c.standing ? { standing: c.standing } : {}) });
  const { policy } = c.policy;
  const [judged] = evaluateActivities({ policy, snapshot, activities: [plan.activity], facts });
  const ruled = new Map(judged.rejections.map((r) => [r.route, r.reasons]));
  return policy.candidates.map(({ route }) => {
    const reasons = [...(ruled.get(route) ?? [])];
    if (route !== plan.route) reasons.push('not_authorised');
    if (snapshot.routes[route]?.allowance === 'unread') reasons.push('allowance_unread');
    if (!affordable) reasons.push('over_cap');
    return { route, fits: !reasons.length, reasons };
  });
}

const ceilingOf = ({ plan, approval }) => Math.min(plan.limits.total_usd, approval.cap_usd);
const unsettled = (rows) => [...ledgerState(rows).attempts].filter(([, a]) => a.reserve && !a.settle);
// The stops that hold against an approval (its consent and approvedAt, from gate): those recorded against it, and all
// recorded since it was given, whichever approval was in force then.
const stopsOf = (rows, { consent, approvedAt }) => rows.filter((r) => r.kind === 'stop' && (r.consent === consent || approvedAt <= Date.parse(r.at)))
  .map((r) => refusal(r.reason, r.why));

// Why the adapter the approval names may not hold a start here, or null.
function adapterFault(c, plan, { adapter }) {
  if (c.adapter && adapter !== c.adapter) return refusal('adapter_unsupported', `the approval names ${adapter}, and this start would run on ${c.adapter}`);
  if (adapter !== LIVE_ADAPTER) return c.contained(adapter);
  if (plan.activity === LIVE_ACTIVITY && (c.adapter || !c.launcher)) return null;
  return refusal('adapter_unsupported', `${LIVE_ADAPTER} holds for a live pilot of ${LIVE_ACTIVITY} alone`);
}
// The commit a case's next attempt starts from: the plan's, or the one its last live attempt left it at (null where
// someone else had moved it by then).
function headFor(rows, plan, kase) {
  const ended = reserved(rows, plan.digest).filter(([, a]) => a.reserve.case === kase.ticket && a.record && Object.hasOwn(a.record, 'left')).at(-1);
  return ended ? ended[1].record.left : kase.head;
}

// ---- a start ---------------------------------------------------------------------------------------
// What a start of `ticket` for `activity` is told, refused where `plan_digest` names another plan than the one there
// now. With no launcher it is a simulation: nothing is written.
// With one, the attempt's limit is reserved, under the ledger's lock and on a second reading of the approval, before
// `launcher.start({ attempt_id, ticket, activity, route, head, adapter, attempt_usd })`, which must hold the attempt to
// `attempt_usd`; a launch that throws keeps its reservation until a replay can say what became of it.
//   -> { admitted: false, refusal: { type, why }, candidates? }
//    | { admitted: true, started: <bool>, route, attempt_usd, candidates, attempt_id?, why? }
export function pilotStart(request, opts = {}) {
  try { return startOf(request, context(opts)); } catch (e) { return { admitted: false, refusal: refusal('pilot_unreadable', e.message) }; }
}

function startOf({ ticket, activity, plan_digest = null }, c) {
  const no = (r, more = {}) => ({ admitted: false, refusal: r, ...more });
  const seen = replayOf(c, { record: !!c.launcher });
  if (seen.stops.length) return no(seen.stops[0]);
  const g = gate(c);
  if (g.refusal) return no(g.refusal);
  const { plan, approval } = g;
  if (plan_digest !== null && plan_digest !== plan.digest) return no(refusal('approval_changed', 'another plan was approved while the start was being decided'));
  const kase = plan.cases.find((x) => x.ticket === ticket);
  if (!kase || activity !== plan.activity) return no(refusal('scope_mismatch', `the pilot does not cover ${activity ?? 'no activity'} on ${ticket}`));
  const rows = readLedger(c.out);
  const openFor = (all) => (unsettled(all).some(([, a]) => a.reserve.case === ticket) ? refusal('attempt_open', `${ticket} has an attempt that is not settled`) : null);
  const open = openFor(rows);
  if (open) return no(open);
  const facts = c.facts(ticket), head = headFor(rows, plan, kase);
  if (!facts.head) return no(refusal('head_unknown', `no commit is recorded for ${ticket}`));
  if (facts.moved || facts.head !== head) return no(refusal('head_moved', `${ticket} is no longer at ${head ?? 'the commit its last attempt left'}`));
  const spent = refusal('attempts_spent', `${ticket} has no attempt left`);
  const st = ledgerState(rows);
  if (nextAttempt(st, plan, ticket, ARM).done) return no(spent);
  const { attempt_usd } = plan.limits;
  const candidates = candidatesFor(c, plan, facts, fits(st.total, attempt_usd, ceilingOf(g)));
  const [fit] = candidates.filter((x) => x.fits);
  if (!fit) {
    const why = candidates.find((x) => x.route === plan.route)?.reasons ?? [c.policy.invalid ?? 'not_in_policy'];
    return no(why.every((r) => r === 'over_cap') ? refusal('total_exhausted', `an attempt at ${attempt_usd} USD does not fit what is left of the limit`)
      : refusal('route_unqualified', `${plan.route}: ${why.join(', ')}`), { candidates });
  }
  // A start's probes try the ledger's own folder, so it is there before they run.
  if (c.launcher) mkdirSync(paidDir(c.out), { recursive: true });
  const loose = adapterFault(c, plan, approval);
  if (loose) return no(loose, { candidates });
  const yes = { admitted: true, started: false, route: fit.route, attempt_usd, candidates };
  if (!c.launcher) return yes;

  const res = reserve({ out: c.out, plan: { limits: { ...plan.limits, total_usd: ceilingOf(g) } }, provider: parseRoute(fit.route).provider, acct: { hard_cap_usd: approval.cap_usd }, kase: ticket, arm: ARM,
    extra: { route: fit.route, head, plan_digest: plan.digest, consent: g.consent, ...(approval.adapter === LIVE_ADAPTER ? { adapter: LIVE_ADAPTER } : {}) },
    guard: (all) => {
      const again = gate(c);
      if (again.refusal) return again.refusal;
      if (again.digest !== g.digest) return refusal('approval_changed', 'the approval changed while the start was being decided');
      return stopsOf(all, g)[0] ?? openFor(all);
    } });
  if (res.refusal || res.done) return no(res.refusal ?? spent, { candidates });
  const { attempt_id } = res.row;
  try { c.launcher.start({ attempt_id, ticket, activity, route: fit.route, head, adapter: approval.adapter, attempt_usd, plan_digest: plan.digest }); } catch (e) {
    return { ...yes, attempt_id, why: `the launch did not confirm, so its reservation stands: ${e.message}` };
  }
  return { ...yes, started: true, attempt_id };
}

// Whether the approval still holds and nothing has stopped the pilot. Where `attempt_id` is given, it must be the very
// one that attempt was reserved under: another may give a lower limit or accept another adapter. It writes nothing.
//   -> { plan } | { refusal }
export function pilotHolds({ attempt_id = null } = {}, opts = {}) {
  try {
    const c = context(opts), g = gate(c);
    const stop = g.refusal ?? replayOf(c, { record: false }).stops[0] ?? null;
    if (stop) return { refusal: stop };
    const same = attempt_id === null || ledgerState(readLedger(c.out)).attempts.get(attempt_id)?.reserve?.consent === g.consent;
    return same ? { plan: g.plan } : { refusal: refusal('approval_changed', 'another approval was given after it was reserved') };
  } catch (e) { return { refusal: refusal('pilot_unreadable', e.message) }; }
}

// Whether matched control `ticket` may start as one now, while the pilot holds. It reserves nothing, as it runs on the
// model it would have run on anyway.
//   -> { admitted: true, plan_digest, control_route } | { admitted: false, refusal }
export function controlStart({ ticket, activity }, opts = {}) {
  const { plan, refusal: no } = pilotHolds({}, opts);
  if (no) return { admitted: false, refusal: no };
  if (activity !== plan.activity || !plan.cases.some((x) => x.control === ticket)) return { admitted: false, refusal: refusal('scope_mismatch', `${ticket} is no control of the pilot`) };
  return { admitted: true, plan_digest: plan.digest, control_route: plan.control_route };
}

// ---- what the pilot owns ---------------------------------------------------------------------------
// Reads every attempt the pilot owns against the plan, the approval and `launcher.observe(attempt_id)`:
// { live: <bool> | null, launched: <the model its session named> | null, silent, ok, usd } or null where it cannot be seen. One
// that ended is settled at its cost, and `launcher.stop(attempt_id)` is called on one proven on another model, or that is
// `silent`: its start check's wait is over and it has named none. With
// `ran` false its session never started, so it cost `usd` (null where not known; nothing where not given), and says
// nothing of the model; with `cut` something other than its own work ended it (a usage limit, a restart), which is no failure of the route.
//   -> { starts: 'open' | 'stopped', stops: [{ type, why }],
//        attempts: [{ attempt_id, action: 'run' | 'drain' | 'stop' | 'reconcile' | 'settled', identity, usd, work: 'held' }],
//        debits: debitsOf them }
export function replayPilot(opts = {}) {
  const c = context(opts);
  return { ...replayOf(c, { record: true }), debits: debitsOf(reserved(readLedger(c.out))) };
}

// The attempts of the ledger's `rows` that took a reservation, under plan `digest` where given.
const reserved = (rows, digest = null) => [...ledgerState(rows).attempts].filter(([, a]) => a.reserve && (digest === null || a.reserve.plan_digest === digest));
// Where each reservation stands: spent at its known cost and the rest released (less than nothing where it cost more),
// or held whole while its attempt is open or its cost unknown. What was reserved is always spent, released and held.
//   -> { reconciled, reserved_usd, spent_usd, released_usd, held_usd, attempts: [{ attempt_id, state, reserved_usd, spent_usd, released_usd, held_usd }] }
function debitsOf(attempts) {
  const rows = attempts.map(([attempt_id, { reserve: r, settle }]) => {
    const spent = Number.isFinite(settle?.usd) ? settle.usd : null;
    return { attempt_id, state: !settle ? 'open' : spent === null ? 'unknown_cost' : 'settled', reserved_usd: r.usd, spent_usd: spent ?? 0, released_usd: spent === null ? 0 : r.usd - spent, held_usd: spent === null ? r.usd : 0 };
  });
  const total = (k) => rows.reduce((n, r) => n + r[k], 0);
  return { reconciled: rows.every((r) => r.state === 'settled'), reserved_usd: total('reserved_usd'), spent_usd: total('spent_usd'), released_usd: total('released_usd'), held_usd: total('held_usd'), attempts: rows };
}

function replayOf(c, { record }) {
  if (!existsSync(ledgerFile(c.out))) {
    const { refusal: r } = gate(c);
    return { starts: r ? 'stopped' : 'open', stops: r ? [r] : [], attempts: [] };
  }
  return record ? withLedgerLock(c.out, () => reviewOf(c, (row) => append(c.out, row))) : reviewOf(c, () => {});
}

// The refusals of an approval that a stop records: the others are of where or when it was read.
const LASTING = ['approval_revoked', 'approval_expired'];
// The stops that happen once to an approval, so one line each. Any other can happen again after a later approval was
// given, with nothing in the file to tell the two apart, so it is recorded each time it is seen.
const ONCE = ['approval_expired', 'abort_threshold'];

// Whether a plan's `ended` attempts ([{ record, usd }]) reach its abort counts.  -> refusal | null
function abortOf(plan, ended) {
  const { failed_attempts, unknown_costs } = plan.thresholds.abort;
  const failed = ended.filter((a) => a.record.status === 'failed').length, unknown = ended.filter((a) => a.usd == null).length;
  return failed >= failed_attempts || unknown >= unknown_costs ? refusal('abort_threshold', `${failed} attempt(s) failed and ${unknown} have no known cost`) : null;
}

function reviewOf(c, write) {
  const rows = readLedger(c.out);
  const g = gate(c);
  const stops = stopsOf(rows, g);
  // Stops starts now, and for good under each of `consents`: the approval in force and, for an attempt, the one it
  // ran under, which may not be the file there now. `plan_digest` is the plan it counts against (null: any).
  const stop = (r, consents, plan_digest = g.plan?.digest ?? null) => {
    if (!stops.some((s) => s.type === r.type)) stops.push(r);
    for (const consent of new Set(consents)) {
      if (!consent || (ONCE.includes(r.type) && rows.some((s) => s.kind === 'stop' && s.consent === consent && s.reason === r.type))) continue;
      const row = { kind: 'stop', consent, plan_digest, reason: r.type, why: r.why, at: new Date(c.now()).toISOString() };
      rows.push(row);
      write(row);
    }
  };
  // An approval's end counts against the plan it names, which may not be the one frozen since.
  if (g.refusal) stop(g.refusal, LASTING.includes(g.refusal.type) ? [g.consent] : [], g.approves);
  // Another repo's queue says nothing of these tickets' heads.
  for (const [id, { reserve: r }] of g.refusal?.type === 'scope_mismatch' ? [] : unsettled(rows)) {
    if (r.adapter === LIVE_ADAPTER) continue;
    const f = c.facts(r.case);
    if (f.head && (f.moved || f.head !== r.head)) stop(refusal('head_moved', `${r.case} left ${r.head} while ${id} was open`), [g.consent, r.consent], r.plan_digest);
  }
  const owned = [...ledgerState(rows).attempts].filter(([, a]) => a.reserve).map(([id, a]) => ({ plan_digest: a.reserve.plan_digest,
    ...(a.settle ? { attempt_id: id, record: a.record, usd: a.settle.usd } : { attempt_id: id, ...openAttempt(c, id, a.reserve, { stop: (r) => stop(r, [g.consent, a.reserve.consent], a.reserve.plan_digest), write }) }) }));
  if (g.plan) {
    const abort = abortOf(g.plan, owned.filter((a) => a.record && a.plan_digest === g.plan.digest));
    if (abort) stop(abort, [g.consent]);
  }
  const shown = ({ attempt_id, action, identity, record, usd }) => ({ attempt_id, identity: record?.identity ?? identity ?? 'unproven', usd: usd ?? null, work: 'held',
    action: action === 'run' && stops.length ? 'drain' : action ?? (usd == null ? 'reconcile' : 'settled') });
  return { starts: stops.length ? 'stopped' : 'open', stops, attempts: owned.map(shown) };
}

// One attempt with no settlement: still running, stopped here, out of sight, or ended and settled now.
//   -> { action, identity } | { record, usd }
function openAttempt(c, id, r, { stop, write }) {
  let o = null;
  try { o = c.launcher?.observe(id) ?? null; } catch { /* out of sight */ }
  // The attempt's line goes first: a crash between the two leaves it unsettled, and so its reservation whole.
  const settle = (record, usd) => {
    write({ kind: 'attempt', attempt_id: id, record });
    write({ kind: 'settle', attempt_id: id, usd });
    return { record, usd };
  };
  if (o?.live === false && o.ran === false) return settle({ status: 'not_run', identity: 'unproven', launched: null, head: r.head }, o.usd === undefined ? 0 : o.usd);
  const route = parseRoute(r.route);
  const identity = launchIdentity(cliOf(route), leverOf(route), o?.launched);
  if (identity === 'mismatch') stop(refusal('identity_mismatch', `${id} was approved for ${r.route} and ran ${o.launched}`));
  const silent = identity === 'unproven' && o?.live === true && o.silent === true;
  if (silent) stop(refusal('identity_unproven', `${id} named no model by the end of its start check's wait`));
  if (o?.live !== false) {
    if (identity !== 'mismatch' && !silent) return { action: o?.live ? 'run' : 'reconcile', identity };
    try { c.launcher.stop(id); } catch { return { action: 'reconcile', identity }; }
    return { action: 'stop', identity };
  }
  if (identity === 'unproven') stop(refusal('identity_unproven', `${id} ended without naming the model it ran on`));
  const usd = Number.isFinite(o.usd) && o.usd >= 0 ? o.usd : null;
  if (usd !== null && !fits(0, usd, r.usd)) stop(refusal('attempt_over_limit', `${id} cost ${usd} USD against its limit of ${r.usd}`));
  const status = identity !== 'matched' ? 'failed' : o.ok === true ? 'completed' : o.cut ? 'cut_short' : 'failed';
  const left = r.adapter === LIVE_ADAPTER ? c.facts(r.case) : null;
  return settle({ status, identity, launched: o.launched ?? null, head: r.head, ...(left ? { left: left.moved ? null : left.head } : {}) }, usd);
}

// ---- a live attempt's session ------------------------------------------------------------------------
// The ends of a Codex run that wait for its subscription (codex-worker.mjs outcome).
const CODEX_WAITS = ['limit', 'held', 'signed-out'];
// What a session's starts were, as one value: theirs where they agree, else each in turn, which is no route's, and null
// where none was given.
const eachOf = (values) => [...new Set(values.filter((v) => v != null))].join(' then ') || null;
// What session `session` of ticket `key` left in its worker log: whether it ran at all (one ended for naming a model of
// another family did, though its log holds no more than that line), the model it named and the effort it was started at
// (`default` where none was passed), over every resume of it, whether it said it was done or parked, and its cost with its
// preflight's, null where either is not known. A Codex one names its model, or that it has named none by the end of its start
// check's wait (`silent`), as its worker reads it from Codex's own log (codex-worker.mjs modelWatch). `end` is how a Codex
// run ended, null for any other, and `cut` whether that was its subscription's doing: it waits for that.
//   -> { ran, launched, effort, ok, parked, silent, end, cut, usd } | null
export function sessionRun(state, key, session) {
  for (const f of workerLogs(state, key)) {
    let text;
    try { text = readLogFile(f); } catch { continue; }
    const run = runStart(text);
    if (run.session !== session) continue;
    const p = preflightUsage(text), spent = runDollars(run, codexUsage(text)), { models, silent, started, end } = codexSession(run.events);
    return { ran: started ?? (!!run.init || models.length > 0 || silent || run.events.some((d) => d.type === 'assistant' || d.type === 'result') || text.includes(UNAPPROVED_MODEL)),
      launched: eachOf([...run.events.filter((d) => d.type === 'system' && d.subtype === 'init').map(initModel), ...models]), effort: eachOf(spawnStarts(text).map((s) => s.effort)), ok: lastEnding(text)?.[0] === 'AUTOPILOT_DONE', parked: lastEnding(text)?.[0] === 'AUTOPILOT_PARK',
      silent, end, cut: CODEX_WAITS.includes(end), usd: Number.isFinite(spent) && !p.unknown ? spent + p.cost : null };
  }
  return null;
}

// ---- the report --------------------------------------------------------------------------------------
const outcomesPath = (out) => join(out, 'outcomes.jsonl');
// The ledger's lines of `kinds` for sessions that were started live: an attempt given up before its own began is none,
// and its ticket's ordinary start may have taken that session's id.
export function startsOf(rows, kinds = ['launch', 'control']) {
  const given = new Set(rows.filter((r) => r.kind === 'launch_void').map((r) => r.attempt_id));
  return rows.filter((r) => kinds.includes(r.kind) && !given.has(r.attempt_id));
}
// Each ticket and control the plan's ledger `rows` say was started live, by key: when it first was, when its repair was
// ready, and the session of its last start.  -> Map key -> { at, ready_at, session }
export function liveStarts(rows, digest) {
  const out = new Map();
  for (const r of startsOf(rows)) {
    if (r.plan_digest !== digest) continue;
    const { at, ready_at } = out.get(r.ticket) ?? r;
    out.set(r.ticket, { at, ready_at, session: r.session });
  }
  return out;
}
export const endsOf = (rows, digest) => rows.filter((r) => r.kind === 'end' && r.plan_digest === digest);
// What each ticket of this repo's batch took in all, by key (worker-cost.mjs taskCost). One started live is counted
// from that start, on the model that session named and at its effort: the work before it was not the pilot's.
function batchCosts(starts) {
  const state = stateDir(), byKey = new Map(batchTickets(readQueue(queueFile())).map((t) => [t.key, t]));
  return (key) => {
    if (!byKey.has(key)) return { runs: 0, usd: null, ms: null, model: null, why: ['not_in_the_queue'] };
    const start = starts.get(key);
    if (!start) return taskCost(state, byKey.get(key));
    const run = sessionRun(state, key, start.session);
    return { ...taskCost(state, byKey.get(key), { from: start.at }), model: run?.launched ?? null, effort: run?.effort ?? null };
  };
}
// The defects this repo's outside reviewer found in pull request `pr` after desk had called it clean, or null where that
// was not read (review-misses.mjs).
function escapesOf(pr) {
  const row = pr == null ? null : readMisses(repoStateOf(stateDir())).find((r) => Number(r.pr) === Number(pr));
  return Array.isArray(row?.misses) ? row.misses.length : null;
}
// How each ticket went: a person's lines, then the ledger's for every ticket they leave out.  -> readResults' shape
function outcomesOf(c, rows, digest, escapes) {
  let text = '';
  try { text = readFileSync(outcomesPath(c.out), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const told = readResults(text), named = new Set(told.records.filter((o) => o?.plan_digest === digest).map((o) => o.ticket));
  return { ...told, records: [...told.records, ...endsOf(rows, digest).filter((r) => !named.has(r.ticket)).map((r) => ({ ...r.outcome, escaped: r.outcome.escaped ?? escapes(r.pr) }))] };
}
// `cost` as evidence of a ticket meant to run on `route`: with the figure, whether that is what ran, at its effort too
// where the session's is known.
function onRoute(cost, route) {
  const r = parseRoute(route), model = launchIdentity(cliOf(r), leverOf(r), cost.model);
  const ran = model === 'matched' && cost.effort != null && cost.effort !== r.effort ? 'mismatch' : model;
  return { ...cost, why: [...cost.why, ...(ran === 'matched' ? [] : [ran === 'unproven' ? 'route_unproven' : 'ran_on_another_route'])] };
}
// A stop that says nothing against the pilot: its approval simply ran out.
const ENDED = ['approval_expired'];

// The pilot beside its matched controls, from its plan, its ledger, its outcomes and each ticket's own logs. It writes
// nothing, needs no approval in force, and never says more than that a person may decide.
//   opts: context's, with `costs` ((key) -> taskCost's answer) and `fx` ({ gbp, as_of })
//   -> pilotCohort's report
export function pilotReport(opts = {}) {
  const c = context(opts);
  const { plan, why } = planIn(c.out);
  if (why) return pilotUnread(why);
  if (plan.repo !== c.repo) return pilotUnread(`the plan is for ${plan.repo}, and this is ${c.repo}`);
  const rows = readLedger(c.out), attempts = reserved(rows, plan.digest), byTicket = Map.groupBy(attempts, ([, a]) => a.reserve.case);
  const costOf = opts.costs ?? batchCosts(liveStarts(rows, plan.digest));
  const costs = new Map(plan.cases.flatMap(({ ticket, control }) => {
    // One whose session never started is no run of the ticket's, and its preflight is in no start's log.
    const mine = (byTicket.get(ticket) ?? []).filter(([, a]) => a.record?.status !== 'not_run'), cost = onRoute(costOf(ticket), plan.route), { spent_usd } = debitsOf(mine);
    return [[control, onRoute(costOf(control), plan.control_route)], [ticket, { ...cost, completed: mine.some(([, a]) => a.record?.status === 'completed'),
      // The logs hold every run, so attempts that cost more than all of them mean a run is missing.
      why: [...cost.why, ...(mine.length ? [] : ['no_pilot_attempt']), ...(cost.usd !== null && !fits(0, spent_usd, cost.usd) ? ['logs_short_of_the_ledger'] : [])] }]];
  }));
  const counts = (digest) => digest == null || digest === plan.digest;
  const stops = rows.filter((r) => r.kind === 'stop' && !ENDED.includes(r.reason) && counts(r.plan_digest)).map((r) => refusal(r.reason, r.why));
  // What a replay would record, where none has run since.
  const { approval } = readApproval(c.out);
  for (const r of [counts(approval?.plan_digest) ? revokedRefusal(approval) : null, abortOf(plan, attempts.filter(([, a]) => a.record).map(([, a]) => ({ record: a.record, usd: a.settle?.usd })))]) {
    if (r && !stops.some((s) => s.type === r.type)) stops.push(r);
  }
  return pilotCohort(plan, { outcomes: outcomesOf(c, rows, plan.digest, escapesOf), costs, debits: debitsOf(attempts), fx: opts.fx ?? FX.USD,
    stops: [...new Map(stops.map((r) => [`${r.type} ${r.why}`, r])).values()] });
}

// The tickets and controls of plan `digest` that have ended, by the ledger's `rows` and a person's lines.
const endedOf = (c, rows, digest) => new Set(outcomesOf(c, rows, digest, () => null).records.filter((o) => o?.plan_digest === digest && o.ended_at).map((o) => o.ticket));
// Whether `plan`'s trial is over: nothing it started is open, and every ticket and control of it has ended, or, where its
// abort count ended it, every one it started.
function trialOver(c, plan, rows) {
  const aborted = rows.some((r) => r.kind === 'stop' && r.reason === 'abort_threshold' && r.plan_digest === plan.digest);
  const keys = aborted ? [...liveStarts(rows, plan.digest).keys()] : plan.cases.flatMap((x) => [x.ticket, x.control]), ended = endedOf(c, rows, plan.digest);
  return keys.length > 0 && keys.every((k) => ended.has(k)) && reserved(rows, plan.digest).every(([, a]) => a.settle);
}
// Keeps the report of the plan there now once its trial is over (router-codex.mjs writeReport), and again wherever what it is
// worked out from has changed since: the ledger, a person's outcomes or the outside reviewer's findings.
//   opts: pilotReport's  -> the report kept now, or null where none was
export function saveReport(opts = {}) {
  const c = context(opts), { plan } = planIn(c.out);
  if (plan?.activity !== LIVE_ACTIVITY || plan.repo !== c.repo || !trialOver(c, plan, readLedger(c.out))) return null;
  const seen = (file) => { try { const { size, mtimeMs } = statSync(file); return `${size}@${mtimeMs}`; } catch { return 'none'; } };
  const stamp = [ledgerFile(c.out), outcomesPath(c.out), missesFile(repoStateOf(stateDir()))].map(seen).join(' ');
  if (readReport(c.out, plan.digest)?.stamp === stamp) return null;
  const report = pilotReport(opts);
  writeReport(c.out, report, { stamp, now: c.now() });
  return report;
}

// How far the live pilot has got, for the Routing screen, whichever repo is asked from, or null with no plan of review
// repairs, or none of it approved or started. Only what its settled attempts cost is spent.
//   -> { state: 'running' | 'stopped', finished: <pairs>, needed: <pairs>, spent_usd, limit_usd: <n> | null } | null
export function trialProgress(opts = {}) {
  const { plan } = planIn(opts.out ?? pilotDir());
  if (plan?.activity !== LIVE_ACTIVITY) return null;
  const c = context({ ...opts, repo: plan.repo }), g = gate(c), rows = readLedger(c.out);
  if (g.refusal && !liveStarts(rows, plan.digest).size) return null;
  const ended = endedOf(c, rows, plan.digest);
  return { state: g.refusal || stopsOf(rows, g).length ? 'stopped' : 'running', finished: plan.cases.filter((x) => ended.has(x.ticket) && ended.has(x.control)).length, needed: plan.thresholds.min_pairs,
    spent_usd: debitsOf(reserved(rows, plan.digest)).spent_usd, limit_usd: g.approval ? ceilingOf(g) : null };
}

// ---- the command ------------------------------------------------------------------------------------
const USAGE = 'usage: model-router-pilot.mjs simulate <TICKET> --activity <activity>\n       model-router-pilot.mjs replay\n       model-router-pilot.mjs report [--json]';
export const SUBCOMMANDS = {
  simulate([ticket, flag, activity, ...rest]) {
    if (!SAFE_ID.test(ticket ?? '') || flag !== '--activity' || !activity || rest.length) throw new Error(USAGE);
    const r = pilotStart({ ticket, activity });
    console.log(JSON.stringify(r, null, 2));
    if (!r.admitted) process.exit(1);
  },
  replay(rest) {
    if (rest.length) throw new Error(USAGE);
    console.log(JSON.stringify(replayPilot(), null, 2));
  },
  report([flag, ...rest]) {
    if (rest.length || (flag !== undefined && flag !== '--json')) throw new Error(USAGE);
    const r = pilotReport();
    console.log(flag ? JSON.stringify(r, null, 2) : renderPilot(r).join('\n'));
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (!Object.hasOwn(SUBCOMMANDS, cmd ?? '')) throw new Error(USAGE);
    SUBCOMMANDS[cmd](rest);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
