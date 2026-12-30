// Starting a worker on the batch base: a base conflict fix, epic review or promotion check try, and
// resuming one, the shared-budget recount it starts under, the PR that fixed a red base, and a
// merge-time conflict's record. pass.mjs calls these from its base sync, spawn and repair steps. Each
// takes the pass context (pass/ctx.mjs) first and reads from it, at the call, the pass's state and
// helpers by their pass.mjs names (STATE, DRY and MAIN as its state, dry and main). `bf`, the queue's
// base_fix record, `attempts` and `borrowLock` are read and set on the context, as the pass changes
// them around these calls. A held or dry-run line goes in `baseOut`: the base's lines until the pass
// declares its report's `out`, which comes after its first base try, then `out`.
import {
  FIX_TRIES_MAX,
  START_TRIES_MAX,
  baseFixBrief,
  baseFixTask,
  baseFixTicket,
  epicReviewBrief,
  epicReviewTask,
  epicReviewTicket,
  mergeTry,
  notStarted,
  promotionChecksBrief,
  promotionChecksTask,
  promotionChecksTicket,
  startDue,
} from '../base-fix.mjs';
import {
  dropUnpushed,
  startFromKept,
} from '../base-sync.mjs';
import { isEndpointModel } from '../bench-gate.mjs';
import {
  otherBatches,
  otherQueues,
  repoCap,
  runningIn,
  takeSlotLocks,
} from '../borrow.mjs';
import { loginOf } from '../claude-logins.mjs';
import { recordConflicts } from '../conflict-record.mjs';
import { setAsideRound } from '../handoff.mjs';
import { memLeases } from '../mem-lease.mjs';
import { launchAttempt } from '../model-router-evidence.mjs';
import { endpointResumeWhy } from '../worker-endpoint.mjs';
import { startRefusal } from '../worker-policy.mjs';
import { lastWriterHeld, writerHeld } from '../worker-stop.mjs';
import { pressureRead } from './computer-run.mjs';
import {
  decideSlots,
  machineWait,
  runningHereOf,
} from './eligibility.mjs';
import { ROUTE_HELD, heldStart } from './route-holds-run.mjs';
import {
  baseFixWaits,
  sameLogin,
  tryNo,
  tryWhat,
} from './shared.mjs';
import { writeBrief } from './start-local.mjs';
import {
  defaultMoved,
  goResumeHeld,
  goResumeHitLimit,
  goWaitWhy,
  heldWait,
  loginVars,
  movedPick,
  poolWhy,
  preflight,
  preflightHitLimit,
  preflightNote,
  signedOut,
  taskLogin,
  taskPick,
} from './start-login.mjs';
import {
  existsSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// Whether a base conflict fix worker may start with no ticket to spawn, so the pass counts it under the
// borrow lock as it does a ticket's spawn: queue `q`'s base gate failed on a conflict, an earlier pass could
// not start its try, or its try waited for credit that is back or has moved. ctx.baseHeld
// (limit-chain-run.mjs) holds every base worker. Pacing holds none.
export function baseConflictDue(ctx, q) {
  if (ctx.baseHeld) return false;
  if (q.base_fix?.running) return baseFixWaits(q.base_fix) && (!ctx.repoGo?.why || !!ctx.baseMoved);
  return (q.gate?.state === 'failed' && Array.isArray(q.gate.conflict)) || startDue(q.base_fix);
}

const MERGE_PR = /^Merge pull request #(\d+)\b|\(#(\d+)\)\s*$/;
// The PR that fixed the base, from one commit only, so an unrelated merge is never named: with `files`,
// the newest first-parent commit on the base since the repair began that touched them; without, the
// only first-parent commit between then and the green read `until`, where there is exactly one. Its PR
// is read from its merge subject, else as GitHub links it. -> { pr, at } | null, null too where the
// history cannot be read or the commit has no PR: the base is fixed either way, and none is named.
export function baseFixer(ctx, since, files, until = null) {
  const { mainGit, shOut, DEFAULT_BRANCH, GH_REPO } = ctx;
  const log = mainGit(['log', '--first-parent', '--format=%H%x09%cI%x09%s', `--since=${since}`, ...(until ? [`--until=${until}`] : []),
    `origin/${DEFAULT_BRANCH}`, ...(files.length ? ['--', ...files] : [])]);
  if (!log.ok) return null;
  const commits = log.out.split('\n').filter(Boolean);
  if (!commits.length || (!files.length && commits.length !== 1)) return null;
  const [sha, at, subject] = commits[0].split('\t');
  const m = MERGE_PR.exec(subject ?? '');
  const pr = m ? Number(m[1] ?? m[2]) : Number(shOut('gh', ['api', `repos/${GH_REPO}/commits/${sha}/pulls`, '--jq', '.[0].number // empty']).out.trim()) || null;
  return pr ? { pr, at } : null;
}

// Records a merge-time conflict's files for `what` (a PR, or a base sync) -> a line for the report
// when nothing could be recorded, else null. A PR's `branch` marks the files it conflicts on in
// import lines only, which lower no file's places. A dry run records nothing.
export function noteConflict(ctx, what, { files, ...entry }, branch = null) {
  const { dry: DRY, importOnlyIn, CONFLICTS_FILE, PASS_AT } = ctx;
  if (DRY) return null;
  if (!files?.length) return `conflicts: ${what} is in conflict, but its files could not be worked out, so none went on the conflict record`;
  const imports = branch ? importOnlyIn(branch, files) : [];
  const r = recordConflicts(CONFLICTS_FILE, { files, imports, ...entry, at: PASS_AT });
  return r.error ? `conflicts: ${what}'s conflicting files did not go on the conflict record: ${r.error}` : null;
}

// A base conflict fix try: a task worker in the base worktree, on the base, under BASE_FIX_KEY, which
// reads its ticket file. A review or check try is recorded however the spawn goes, so one that could
// not start counts as one made at this head, and the next pass at the same head puts it to the person.
// A merge try that does not start spends no try: it goes on base_fix.start (base-fix.mjs notStarted),
// and the next pass tries again until START_TRIES_MAX spawns have failed or been refused.
//
// sharedRoom takes the lock the slots were counted without and counts them again under it, with the
// other queues read afresh, for one base worker: why none may start, or null where one may. With room,
// the one slot is claimed on the queue and the machine-wide lock let go, the repo's kept (takeSlotLocks).
export async function sharedRoom(ctx) {
  const { QUEUE_FILE, SLOTS_SNAP, COUNT_MACHINE, REPO_SLUG, repoSideOf, repoSidesOf, queue, qRun, dry } = ctx;
  const l = await takeSlotLocks({ slug: REPO_SLUG });
  if (!l.ok) return `the repo's batches share its §3b cap, and ${l.why}`;
  ctx.borrowLock = l;
  process.on('exit', l.drop);
  const queues = ctx.withUnstarted(otherQueues({ self: QUEUE_FILE }));
  // The other batches' claims are read afresh too: SLOTS_SNAP's `others` is empty when the slots were
  // counted without the lock, and a higher Batch priority's claim must still hold this worker back.
  const snap = {
    ...SLOTS_SNAP, lockWhy: null, baseWanted: true, otherRepos: queues, others: otherBatches({ self: QUEUE_FILE, queues, sideOf: repoSideOf }),
    repoCaps: !COUNT_MACHINE ? {} : Object.fromEntries(queues.filter((o) => o.error).map((o) => [o.slug, repoCap(o.slug)])),
    repoSides: repoSidesOf(queues),
    repoBatches: otherBatches({ self: QUEUE_FILE, queues: queues.filter((o) => o.slug === REPO_SLUG) }),
  };
  // The measured room is what those queues' workers leave now, not what the first count did.
  if (snap.pressure) snap.pressure = pressureRead(ctx, { running: runningHereOf(snap), cap: snap.machineCap });
  const [again] = decideSlots(snap);
  const none = again.machine.room <= 0 ? machineWait(again) : again.baseRepo.room <= 0 ? again.baseRepo.line
    : again.priorityRoom <= 0 ? again.priorityLine : null;
  l.claimSlots({ n: none ? 0 : 1, running: runningIn(queue(), null, { claim: false }), write: qRun, dry });
  return none;
}
// What worker-stop.mjs reads a base fix session's processes with; `ctx.processRows` stands in for the process table.
const writerReads = (ctx) => ({ bootMs: ctx.bootMs ?? null, rows: ctx.processRows });
// Says that the base stays held, since the last base fix session is not known to have ended (`writer`, the why).
function heldWriter(ctx, what, writer) {
  ctx.sayWait('step', `${ctx.BASE_FIX_KEY}: ${what}: its last session is not known to have ended: ${writer}. ${ctx.BASE} stays held and nothing is started on it. End what is left of that session; the next pass looks again`);
}
export async function spawnBaseFix(ctx, { wt, fix: asked }) {
  const { state: STATE, dry: DRY, main: MAIN, bin: BIN, E, PASS_AT, report, q, flushQueue, fresh, baseLines, BASE, SOURCE, BASE_FIX_KEY,
    lockWhy, BORROW, COUNT_MACHINE, SIBLINGS, LOCK_QUEUE, takeLockRoom, models, tierFor, logPreflight, memHeld, sayWait, freePort, shOut,
    spawnRefusal, leaseToWorker } = ctx;
  let fix = asked;
  const review = !mergeTry(fix);
  const texts = fix.kind === 'checks' ? { ticket: promotionChecksTicket, brief: promotionChecksBrief, task: promotionChecksTask }
    : review ? { ticket: epicReviewTicket, brief: epicReviewBrief, task: epicReviewTask }
      : { ticket: baseFixTicket, brief: baseFixBrief, task: baseFixTask };
  const waited = (why, failed = false) => {
    if (review || DRY) return;
    ctx.bf = notStarted(ctx.bf, asked, why, { failed, at: PASS_AT });
    q('set-batch', `base_fix=${JSON.stringify(ctx.bf)}`);
  };
  // A conflict the sync met with nothing else wanting the lock was counted against the shared budgets
  // without it, so two passes could each take the same last slot: take it now and count again under it.
  if (!review && !DRY && !ctx.borrowLock && lockWhy == null && (BORROW.on || COUNT_MACHINE || SIBLINGS)) {
    const none = await sharedRoom(ctx);
    if (none) { ctx.baseOut.push(`base ${tryWhat(fix)}: starts once a worker may (none may this pass: ${none})`); waited(none); return; }
  }
  // A base try runs suites as a ticket's worker does, so it takes a unit of the test lock gate's room
  // first: with room for one, a pass starts the base try or a ticket, not both.
  if (takeLockRoom(['test', 'light'])) { ctx.baseOut.push(`base ${tryWhat(fix)}: held, ${LOCK_QUEUE.line}`); waited(LOCK_QUEUE.line); return; }
  if (DRY) { ctx.baseOut.push(`base ${tryWhat(fix)} (dry run): would start try ${fix.try} of ${fix.of} on ${BASE} in ${wt}`); return; }
  // The last try's session may still write to the base: no try is spent, and the next pass looks again.
  const writer = lastWriterHeld(join(STATE, 'workers'), BASE_FIX_KEY, null, writerReads(ctx));
  if (writer) {
    const held = `its last session is not known to have ended: ${writer}`;
    heldWriter(ctx, `the next ${tryWhat(fix)} try waits`, writer);
    waited(held);
    return { held };
  }
  // Where a Token Pass pin's new work moved, its credit used up, as a ticket's start takes it, else the repo's
  // own. No login to start on: no try is spent, and the next pass looks again.
  const pick = ctx.baseMoved ? movedPick(ctx, ctx.baseMoved) : taskPick(ctx);
  if (!pick) { waited('no Claude login this repo may start a worker on'); return; }
  const model = models[tierFor({ key: BASE_FIX_KEY })];
  const pool = poolWhy(ctx, pick) ?? ctx.routeWhy?.(BASE_FIX_KEY, { AUTOPILOT_MODEL: model, ...pick.vars });
  if (pool) { ctx.baseOut.push(`base ${tryWhat(fix)}: held, ${pool}`); waited(pool); return; }
  const key = BASE_FIX_KEY;
  // The last merge try's kept merge is where this one starts, while origin's base and source are still
  // what it holds; otherwise it starts from the base, and the try says why the kept merge was not used.
  const prev = review ? null : [...(ctx.bf?.tries ?? [])].reverse().find(mergeTry);
  let start = {};
  if (prev?.kept?.sha) {
    const where = `${prev.kept.ref ?? 'no ref'} at ${String(prev.kept.sha).slice(0, 12)}`;
    const stale = startFromKept({ path: wt, base: BASE, branch: SOURCE, kept: prev.kept });
    if (stale) {
      start = { kept_stale: `${where}: ${stale}` };
      baseLines.push(`base ${tryWhat(fix)}: try ${prev.try}'s kept merge (${where}) is stale, since ${stale}, so try ${fix.try} starts from ${BASE}`);
    } else {
      fix = { ...fix, from: { try: prev.try, ref: prev.kept.ref ?? null, sha: prev.kept.sha } };
      start = { from: fix.from };
      baseLines.push(`base ${tryWhat(fix)}: try ${fix.try} starts from try ${prev.try}'s kept merge (${where}), not resolving it again`);
    }
  }
  // A try that does not start leaves the worktree at origin's base for the next sync, and one that
  // started from a kept merge passes it on.
  const unstart = () => { if (fix.from) dropUnpushed({ path: wt, base: BASE }); };
  const fixCtx = { base: BASE, source: SOURCE, epic: fresh.epic, fix };
  mkdirSync(join(STATE, 'tickets'), { recursive: true });
  writeFileSync(join(STATE, 'tickets', `${key}.md`), texts.ticket({ key, ...fixCtx }));
  const made = [...(ctx.bf?.tries ?? []), review ? { kind: fix.kind, try: fix.try, head: fix.head, pr: fix.pr, ...(fix.failing ? { failing: fix.failing } : {}), ...(fix.accepted ? { accepted: fix.accepted.at } : {}), ...(fix.fresh ? { fresh: fix.fresh.at } : {}), ...(fix.seat ? { seat: true } : {}), at: PASS_AT }
    : { try: fix.try, head: fix.head, source: fix.source, files: fix.files, check: fix.check, ...start, at: PASS_AT }];
  // A review or check try keeps the merge try's start; a merge try that starts drops it.
  const kept = review && ctx.bf?.start ? { start: ctx.bf.start } : {};
  const record = (rest) => q('set-batch', `base_fix=${JSON.stringify({ tries: made, running: null, port: null, ...kept, ...rest })}`);
  const failed = (outcome, line) => {
    if (!review) {
      unstart();
      waited(`${outcome}: ${String(line).split('\n').map((l) => l.trim()).filter(Boolean).slice(-1)[0] ?? 'no reason given'}`, true);
      report.failed.push(`${key}: ${line}; ${ctx.bf.start.failed} of ${START_TRIES_MAX} failed starts, so ${ctx.bf.start.failed < START_TRIES_MAX ? 'the next pass tries again' : 'it goes to the person'}`);
      return;
    }
    made[made.length - 1].outcome = outcome;
    if (fix.from) made[made.length - 1].kept = { ref: fix.from.ref, sha: fix.from.sha };
    unstart();
    record({});
    report.failed.push(`${key}: ${line}`);
  };
  ctx.attempts += 1;
  const workerEnv = { AUTOPILOT_BRANCH: BASE, AUTOPILOT_DATABASE: 'none', AUTOPILOT_MODEL: model, ...pick.vars };
  const briefPath = writeBrief(ctx, { key }, wt, texts.brief(fixCtx), { notes: true });
  // Its route evidence, as the spawn loop records a start's (model-router-evidence.mjs).
  const launch = launchAttempt(STATE, { key }, { kind: 'fix', path: 'base_fix', configured: model, drawn: model, on: !DRY });
  // On the repo's Go subscription, at its limit by the pass's own check: no try is spent, and it waits for
  // the reset. One that filled since is refused at the preflight, or as its worker starts (pass/batch-base.mjs).
  if (goWaitWhy(ctx, pick)) { launch.end('usage_limit', { preflight: null, pick }); unstart(); return; }
  const pre = preflight(ctx, key, wt, workerEnv);
  const ended = (outcome, session = null) => launch.end(outcome, { preflight: workerEnv.AUTOPILOT_MODEL, pre, pick, session, reservation: memLeases.get(key) });
  // Refused at the usage limit: no try is spent, and the batch holds until the limit lifts.
  if (pre.limit) { ended('usage_limit'); unstart(); preflightHitLimit(ctx, { key }, pre.cost, pick.login, pre.limitDetails, pick.go, pre.limitWhy); return; }
  // A hold on its Codex login after slow starts: no try is spent, and it starts once the hold lifts.
  const held = heldWait(ctx, pre, pick);
  if (held) { ended('usage_limit'); unstart(); logPreflight(key, pre.cost); waited(held); return; }
  // Refused as the coding default changed since the pass began: no try is spent, and the next pass starts it. Asked first, as the route it left is not at fault.
  const moved = (out) => { if (!defaultMoved(ctx, key, out)) return false; unstart(); waited('the subscription this repo codes on changed as it started'); return true; };
  if (pre.failure && moved(pre.failure)) { ended('preflight_failed'); logPreflight(key, pre.cost); return; }
  // Its route is held, whatever ticket starts on it (route-holds-run.mjs): no try is spent, and it starts once the route's check passes.
  if (pre.failure && await heldStart(ctx, key, pre.failure, workerEnv, { on: pick })) { ended('preflight_failed'); unstart(); logPreflight(key, pre.cost); waited(ROUTE_HELD); return; }
  // An environment outage (pass/env-outage.mjs): no try is spent, and it starts once a probe start succeeds.
  if (pre.failure && ctx.envOutage(key, { pre })) { ended('preflight_failed'); unstart(); logPreflight(key, pre.cost); waited('claude cannot start on this computer (an environment outage)'); return; }
  if (pre.failure) { ended('preflight_failed'); logPreflight(key, pre.cost); failed('failed its preflight', `preflight failed, not spawned —\n${pre.failure}`); return; }
  // No room under the memory ceiling: no try is spent, as at the usage limit, and the next pass looks again.
  const memWhy = memHeld(key);
  if (memWhy) { ended('memory_held'); unstart(); logPreflight(key, pre.cost); sayWait('slot', `${key}: ${memWhy}; the ${tryWhat(fix)} try waits for the next pass`); waited(memWhy); return; }
  const sid = E.uuid();
  const port = await freePort();
  E.rotateRound(key);
  const logBytes = logPreflight(key, pre.cost);
  // Each try is a fresh session: an earlier try's handoff briefing or resume file must not stand in for it.
  setAsideRound(STATE, key);
  const spawned = shOut('bash', [join(BIN, 'spawn-worker.sh'), key, wt, sid, briefPath], {
    cwd: MAIN,
    env: { ...process.env, ...workerEnv, AUTOPILOT_PORT: String(port), AUTOPILOT_TASK: texts.task(fixCtx), AUTOPILOT_ATTEMPT: launch.attempt },
  });
  const refused = spawnRefusal(spawned.out);
  ended(refused ? 'spawn_refused' : 'spawned', sid);
  if (refused && moved(refused)) return;
  if (refused && await heldStart(ctx, key, refused, workerEnv, { on: pick })) { unstart(); waited(ROUTE_HELD); return; }
  if (refused) { failed('could not be spawned', refused); return; }
  leaseToWorker(key, port, spawned.out);
  made[made.length - 1].session = sid;
  // A try on the repo's OpenCode Go subscription keeps it and the model it runs on, so a resume runs
  // there too, with its key file, as a ticket's row does (resumeBaseFix, start-local.mjs resumeKilled).
  record({ running: sid, port, log_bytes: logBytes, idle_passes: 0, model: workerEnv.AUTOPILOT_MODEL, ...(pick.go ? { go: pick.go } : {}) });
  // In the file now, as a ticket's running write is, so a pass that ends early never loses the session.
  flushQueue();
  report.spawned.push(`${key} port=${port} model=${workerEnv.AUTOPILOT_MODEL || 'default'}${pick.line} (${tryWhat(fix)} try ${fix.try} of ${fix.of} on ${BASE}${review ? `, PR #${fix.pr}` : ''}); ${preflightNote(pre.cost)}`);
}

// A try's worker that exited at a usage limit since lifted, or was stopped for the maintenance window,
// resumed in its own session, worktree and log, as resumeKilled resumes a ticket's: the same try, not a
// new one. `clear` is what the resume settles on base_fix. One that cannot be resumed ends its try,
// and the next conflict at this head goes to the person with that reason.
export async function resumeBaseFix(ctx, { wt, why, ended, clear }) {
  const { state: STATE, dry: DRY, main: MAIN, bin: BIN, inherits: INHERITS, E, report, q, flushQueue, BASE, BASE_FIX_KEY, endTry, recordBaseStopRow,
    loginDirOf, models, tierFor, logPreflight, memHeld, sayWait, freePort, shOut, spawnRefusal, leaseToWorker } = ctx;
  const key = BASE_FIX_KEY;
  const sid = ctx.bf.running;
  if (DRY) { ctx.baseOut.push(`base conflict fix (dry run): would resume session ${sid} on ${BASE}, which ${ended}`); return; }
  const fail = (reason) => {
    const outcome = `could not be resumed after it ${ended}: ${reason}`;
    endTry(outcome, wt);
    recordBaseStopRow(key, sid, { outcome, killed: true });
    report.failed.push(`${key}: ${ended}, and ${outcome}`);
  };
  if (!wt) return fail(why ?? 'the base worktree is gone');
  // As resumeKilled's ticket: resumed only once nothing of the session is left running.
  const writer = writerHeld(sid, { pidFile: join(STATE, 'workers', `${key}.pid`), ...writerReads(ctx) });
  if (writer) return heldWriter(ctx, `${ended}, and waits to resume`, writer);
  const loginDir = loginDirOf({ key, login: ctx.bf.login });
  const login = loginOf(loginDir);
  // Ends a Go try spending none (usage_moved), so the next conflict starts a try on the login new work
  // starts on. A merge try whose push put the default branch it merged on origin's base settled that conflict, so
  // the next one starts its tries afresh (base-fix.mjs liveTries), as the base sync's end of a try says.
  const endUnspent = (outcome) => {
    const trying = ctx.bf.tries?.[ctx.bf.tries.length - 1];
    const landed = mergeTry(trying) && !!trying?.source && ctx.landed(trying.source);
    const extra = { usage_moved: true, ...(landed ? { landed: true } : {}) };
    endTry(outcome, wt, extra);
    recordBaseStopRow(key, sid, { outcome, extra });
    report.advanced.push(`${key}: ${outcome}; it spends no try, and the next starts on the login new work starts on`);
  };
  // A try started on an OpenCode Go subscription (spawnBaseFix) resumes on that subscription's key file
  // and model, whatever the repo codes on now, and needs no Claude sign-in, as resumeKilled's ticket does.
  const go = ctx.bf.go ?? null;
  // A Claude try resumes on its own login, whichever login a new base try would start on now: ending it
  // so the next starts on another Claude login would carry its work around that login's limit.
  const signedOutWhy = go ? null : signedOut(ctx, login);
  if (signedOutWhy) return fail(signedOutWhy);
  const pool = poolWhy(ctx, { login, email: ctx.bf.login?.email, go });
  if (pool) {
    // Its wait holds the base worktree, so a try on an endpoint provider, or one whose next would start there,
    // ends where new work on the base starts on an account this computer may use (ctx.baseMoved: where a pin out
    // of credit moved it). Between two Claude logins it waits on
    // its own: ending it would carry its work to the other.
    const next = ctx.baseMoved?.sub ?? ctx.repoSub?.go ?? taskLogin(ctx);
    if ((go || ctx.repoSub?.go) && next && !ctx.poolHeld(next)) endUnspent(`${ended}, but ${pool}, which new work has moved off, so it ends`);
    else sayWait('rerun', `${key}: ${pool}; it waits to resume`);
    return undefined;
  }
  const model = go ? ctx.bf.model ?? go.model : ctx.bf.model ?? models[tierFor({ key })];
  // On an endpoint model it resumes there or not at all: while its endpoint refuses a start, it waits.
  // Where new work starts on a Claude login instead, a Go try's wait would hold the base worktree, and every
  // spawn the base sync holds, until the Go subscription's next reset, or a person mends its key. The try
  // ends now, spending none (usage_moved), and the next conflict starts a try on the login new work starts on.
  let goCheck = null;
  const endpointWhy = isEndpointModel(model) ? await endpointResumeWhy(model, { keyFile: go?.key_file ?? null, onCheck: (check) => { goCheck = check; } }) : null;
  if (endpointWhy && go && ctx.REPO_LOGIN) {
    endUnspent(`${ended}, but its resume was refused on ${go.label} (${endpointWhy}), which new work has moved off, so it ends`);
    return undefined;
  }
  if (endpointWhy && go) goResumeHeld(ctx, go, goCheck);
  if (endpointWhy) { sayWait('rerun', `${key}: its session runs on ${go ? `${go.label} (${model})` : model}, whose endpoint refuses a start now: ${endpointWhy}; it waits to resume on the next pass`); return undefined; }
  const workerEnv = { AUTOPILOT_BRANCH: BASE, AUTOPILOT_DATABASE: 'none', AUTOPILOT_MODEL: model, ...(go ? { AUTOPILOT_GO_KEY: go.key_file } : {}), ...loginVars(ctx, loginDir) };
  // The start check no longer allows the subscription or model it started on: the next try starts on what is.
  // The spawn is asked too: a preflight passes on the subscription new work moved to, a resume does not.
  // Not a Claude try whose next would start on another Claude login, which would carry its work there: that
  // one fails, for the person.
  const endsHere = !!go || !!ctx.repoSub?.go || sameLogin(taskLogin(ctx), login);
  const endIfRefused = (out) => {
    const by = endsHere ? startRefusal(out) : null;
    if (by) endUnspent(`${ended}, but its resume was refused (${by}), so it ends`);
    return !!by;
  };
  // Its route held, no resume is tried on it, and the try ends as a refused one does: its wait would hold the
  // base worktree, and every spawn the base sync holds. The next try waits for the route the repo is on.
  const routed = ctx.routeWhy?.(key, workerEnv);
  if (routed && !endsHere) return fail(routed);
  if (routed) { endUnspent(`${ended}, but ${routed}, so it ends`); return undefined; }
  const endIfHeld = async (out) => {
    const held = !!out && endsHere && await heldStart(ctx, key, out, workerEnv, { on: { login, go } });
    if (held) endUnspent(`${ended}, but ${ROUTE_HELD}, so it ends`);
    return held;
  };
  // One that waited for its credit held no slot, so it takes one now.
  if (baseFixWaits(ctx.bf)) ctx.attempts += 1;
  const pre = preflight(ctx, key, wt, workerEnv);
  // Refused at the usage limit: a Claude try stays running, paused, on its own login, as a ticket's does
  // (preflightHitLimit), holding the batch only on the login a new base try starts on. On another login
  // the limit it hit now is noted for that login, where the base sync reads it (batch-base.mjs
  // login-limit), so the resume is not tried again before that reset. A Go try, filled since the check
  // above, waits for its own subscription while new work has no Claude login to start on (REPO_LOGIN null),
  // and otherwise ends, as above.
  if (pre.limit) {
    if (!go) {
      const noted = sameLogin(taskLogin(ctx), login) ? null : ctx.probeOnce(login)?.limit;
      if (noted) ctx.noteLimit(login, noted);
      preflightHitLimit(ctx, { key }, pre.cost, login, pre.limitDetails);
      return undefined;
    }
    if (!ctx.REPO_LOGIN) { goResumeHitLimit(ctx, { key }, pre.cost, go, pre.limitWhy); return undefined; }
    logPreflight(key, pre.cost);
    endUnspent(`${ended}, but its resume was refused at its usage limit on ${go.label} (${pre.limitWhy ?? 'no reason given'}), which new work has moved off, so it ends`);
    return undefined;
  }
  if (await endIfHeld(pre.failure) || endIfRefused(pre.failure)) { logPreflight(key, pre.cost); return undefined; }
  if (pre.failure && !startRefusal(pre.failure) && ctx.envOutage(key, { pre })) { logPreflight(key, pre.cost); sayWait('slot', `${key}: claude cannot start on this computer (an environment outage); it waits to resume once a probe start succeeds`); return undefined; }
  if (pre.failure) { logPreflight(key, pre.cost); return fail(`preflight failed —\n${pre.failure}`); }
  const memWhy = memHeld(key);
  if (memWhy) { logPreflight(key, pre.cost); sayWait('slot', `${key}: ${memWhy}; it waits to resume on the next pass`); return undefined; }
  const port = await freePort();
  const briefPath = join(STATE, 'briefings', `${key}.md`);
  const prompt = `Your previous run of this session ended (${ended}). Carry on with your base ${tryWhat(ctx.bf.tries[ctx.bf.tries.length - 1])} on ${BASE} from where you stopped, in your worktree ${wt}. ` +
    'A command may have been cut off part way: check git status, git log and any suite you had running before you go on, and redo only what did not finish. ' +
    `Your dev-server port is ${port} — never use ${E.configValue('dev-port') ?? 'the user\'s own port'}. The worker contract in your system prompt still binds.`;
  const logBytes = logPreflight(key, pre.cost);
  const spawned = shOut('bash', [join(BIN, 'spawn-worker.sh'), key, wt, sid, ...(existsSync(briefPath) ? [briefPath] : [])], {
    cwd: MAIN,
    env: { ...process.env, ...workerEnv, AUTOPILOT_PORT: String(port), AUTOPILOT_RESUME: prompt, AUTOPILOT_NO_HANDOFF: '1' },
  });
  const refused = spawnRefusal(spawned.out);
  if (refused) return await endIfHeld(refused) || endIfRefused(refused) ? undefined : fail(refused);
  leaseToWorker(key, port, spawned.out);
  ctx.bf = { ...ctx.bf, port, log_bytes: logBytes, idle_passes: 0, model: workerEnv.AUTOPILOT_MODEL, ...clear };
  q('set-batch', `base_fix=${JSON.stringify(ctx.bf)}`);
  flushQueue();
  report.spawned.push(`${key} resumed — ${ended}; session ${sid} port=${port}${go ? ` on ${go.label}` : INHERITS ? '' : ` login=${login.name}`} (conflict fix try ${tryNo(ctx.bf)} of ${FIX_TRIES_MAX} on ${BASE}); ${preflightNote(pre.cost)}`);
}
