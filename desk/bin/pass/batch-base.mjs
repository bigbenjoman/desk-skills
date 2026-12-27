// The "batch base" step of a pass, and its "baseline checks", as decisions. A batch with a base keeps
// its own worktree for it (every pass makes sure it exists), and the default branch is merged into the
// base before a pass that will spawn, so new workers start on a current tree, and on any pass where a
// child PR's CI waits on the base, the epic PR is open or a promotion PR opens. A base that is only
// behind syncs once per sync interval, or at once past the lag it may have. A sync that is due waits while
// the base's own open PR runs or has passed its checks (pass/sync-hold.mjs). A sync that cannot
// run is reported; in feature mode it also holds this pass's spawns, since the feature's children are
// built and tested against the base as one. Outside feature mode it holds them only once the base lags
// the default branch by more than it may.
//
// Each decision is a generator (pass/run-phase.mjs runSteps): a read only some cases make (the base's
// lag, a fix try's log, origin's heads) and a write whose result it goes on to use (the sync, the end
// of a fix try) is an action it yields, and what the handler returns is what the yield gives back. It
// starts no process and writes nothing; the handlers that do are pass.mjs's.
//
// The base sync snapshot:
//   queue        the queue as the pass's spawn section read it
//   base, source the batch base, and the default branch it is synced from
//   willSpawn    this pass has slots and tickets to spawn
//   frozen       how many tickets are ready to spawn, which a sync that holds spawns keeps waiting
//   epicOpen     an epic batch's epic PR is open
//   openPr       the batch's open promotion or epic PR and its checks (pass/sync-hold.mjs prAtHead), or null
//   sliceBad     config §3b "Promotion slice size (children)" said as unreadable, or null
//   behindMax    how many commits behind the default branch a base outside feature mode may be and
//                still spawn while its sync is blocked, and any base under Feature main first on while
//                it is not synced
//   syncEvery    the sync interval in ms: a base only behind the default branch syncs once this long
//                after its last sync (queue base_synced_at); 0 syncs it on every pass
//   promotionDue this pass may open a promotion or epic PR (pass/promotion-pr.mjs promotionOpens)
//   gateBusy     a base gate recorded as running still has its process
//   resumeHeld   why a fix try's worker may not resume this pass, or null
//   registry     the pass's session-registry read (pass/shared.mjs registryView)
//   fixKey       the base fix's key
//   fixRoom      a base worker may start this pass;  noFixRoom  why not, when it may not
//   conflictPerm config §3 pr-conflict-unreviewed
//   push         the base push grant: { perm, key, ok }
//   passBy, passAt   who runs the pass, and when it started
//   usageHold    the batch's usage hold as the pass found it, or null
//   repoLogin    the repo's own login: only a limit there holds the batch
//   pin          the repo's endpoint subscription at its start gate: { key_file, why it refuses a start or null,
//                kind: 'limit' or 'key' where it does, resetsAt, moved: whether new work on the base has moved
//                to another provider }, or null
//   creditHeld   the used-up credit no base worker may start for: { type, resets_at }, or null
//   baselineOn   config §4 Baseline checks is on
//   mainFirst    config §3b "Feature main first" as read: off, shadow or on;  mainFirstBad  the row
//                said as unreadable, or null
//   repeats      the files the base's sync conflicted on at REPEAT_HEADS base heads within REPEAT_WINDOW_MS
//                (conflict-record.mjs repeatBaseConflicts), [] at off
//   dry          a dry run
//   now          the time, in ms
//
// Actions, beside the shared `report` ({ type, ... }; "->" is what the handler returns):
//   base-line {line}            a line of the report's base section
//   set-batch {fields}          a batch-level queue write (queue.mjs set-batch)
//   behind                      -> how many commits origin's base is behind the default branch, fetched
//                               first, or null unread
//   worktree                    -> the base worktree, made where missing, with the env files it lacked
//                               copied in: { ok, path, made, env: { copied, missing }, why }
//   fix-log                     -> the running fix try's log: { raw, text, recent, bytes }
//   kill {sid, pid}             stop the fix try's worker, as pass/advance.mjs's kill does
//   landed {sha}                -> whether origin's base holds commit sha (a try's push landed)
//   end-try {outcome, path, extra, reaped}  -> base_fix once its last try ends with `outcome`; `reaped`
//                               (set only when true) its worker was killed first. The handler writes the
//                               session's stop row (stop-row.mjs recordBaseStop)
//   stop-row {resume}           write the try's session's stop row: it exited at a usage limit it waits
//                               to resume after (resume-<resume>), its try not ended
//   fix-login {login}           -> the login the fix try's session lives in
//   lifted {limit, login}       -> whether the limit on that login has lifted
//   login-limit {login}         -> the limit that login is at now, { type, resetsAt }, or null
//   usage-hold {hold}           the batch's usage hold: { type, resetsAt, preflight, login }
//   usage-stop                  no more workers start this pass
//   origin-sha {branch}         -> origin's head of branch, or null
//   merges-clean, head-pushed, must-be-current   the reads of a held sync (pass/sync-hold.mjs syncHold)
//   catch-up {path}             the base worktree put at origin's base, with nothing merged in
//   sync {path, front}          -> base-sync.mjs syncBase's result for the base worktree; `front`: it has
//                               waited for the preview-build slot past SLOT_FRONT_MS, so it claims the next unit
//   drop-ref {ref}              delete a kept ref
//   note-conflict {what, entry} -> a line where the conflict's files could not be recorded, else null
//   fetch                       fetch the base and the default branch
//   synced {state}              what the sync settled, for the rest of the pass: { bf, baseHold,
//                               baseLag, baseNotSynced, baseWt, baseWtWhy, baseFix, baseFixLive,
//                               baseFixResume, gateConflict }
//   baseline {path}             record the baseline checks in the base worktree (decideBaseline)
import { workerMarkers, endedNormally, startFailure } from '../harvest.mjs';
import { creditKind, creditType, usageLimit, limitName } from '../usage-limit.mjs';
import { VERCEL_TOKEN_PASS, splitModel } from '../endpoint-subscriptions.mjs';
import { wroteSince } from '../worker-cost.mjs';
import { waitsForGo } from '../worker-endpoint.mjs';
import { baseFixCall, baseFixOutcome, lockWaitPark, mergeTry, countedTry, notStarted, tryOf } from '../base-fix.mjs';
import { tries } from '../fix-tries.mjs';
import { behindPrs } from '../desk-q-model.mjs';
import { baselineLint, lintsAny, summary } from '../baseline.mjs';
import { baseFixWaits, creditBack, creditMark, QUIET_PASSES, WEDGE_PASSES, sameLogin, liftedHow, untilText, resumeText, pausedOn, usageHeldText, tryWhat, tryNo, waitOn as waitOnFor, SLOT_FRONT_MS } from './shared.mjs';
import { MAIN_FIRST_ROW } from '../main-first.mjs';
import { REPEAT_WINDOW_MS } from '../conflict-record.mjs';
import { utc } from '../utc.mjs';
import { syncHold } from './sync-hold.mjs';

// What endTry kept of the last try, for its report line.
const keptNote = (x) => (!x?.kept ? '' : x.kept.ref ? `; its unpushed ${String(x.kept.sha).slice(0, 12)} is kept on ${x.kept.ref}`
  : `; its unpushed ${String(x.kept.sha).slice(0, 12)} could not be kept on a ref (${x.kept.error})`);

const loginText = (l) => `login ${l?.name ?? l?.dir ?? '?'}`;

// A duration in ms, in hours and minutes.
const minutesText = (ms) => {
  const m = Math.max(0, Math.floor(ms / 60_000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
};

// ---- batch base ------------------------------------------------------------
export function* decideBaseSync(s) {
  const { queue: q, base: BASE, source: SOURCE, fixKey: KEY } = s;
  let bf = q.base_fix ?? null;
  let baseHold = false;
  let baseLag = null;
  let baseNotSynced = null;
  let baseSlotWait = null;
  let baseFix = null;
  let baseFixLive = false;
  let baseFixResume = null;
  let gateConflict = null;
  // A try whose worker exited at a usage limit that has not lifted, waiting to resume on its own login:
  // what the base's lines say in place of a try still merging. { limit, where, alone, how? }, or null.
  let fixAtLimit = null;
  // plan-batch records the decision on the queue when it seeds; feature.json alone can name a spine
  // for a batch that runs as an ordinary one.
  const featureMode = q.feature === true;
  // A config row only the person can correct: the pass reads it as its default until they do.
  if (featureMode && s.sliceBad) yield waitOn('step', s.sliceBad);
  const mainFirst = s.mainFirst ?? 'off';
  if (s.mainFirstBad) yield waitOn('step', s.mainFirstBad);
  // An open child PR whose required check the default branch's workflow runs on the base, but the
  // base's does not (pr_status.behind, from the last pass), gets CI only once the base is synced, so the
  // base syncs even with nothing to spawn. So does an open epic PR, which merges into the default branch.
  const staleCI = behindPrs(q);
  // A base behind the default branch syncs, spawning or not: a batch whose every ticket is held spawns
  // nothing, and a park waiting on "base contains <branch>" would otherwise wait for ever. Being behind
  // alone syncs it at most once per sync interval (syncEvery; 0 is every pass), or at once past the lag
  // it may have: every sync is a base push, and each starts the base's CI and its promotion PR's.
  // Read from origin as fetched now; a fetch that fails reads the refs as they were.
  // null when the count cannot be read (a ref never fetched): unknown, never reported as 0.
  const behindBy = yield { type: 'behind' };
  const behindNow = behindBy > 0;
  const lastSynced = Date.parse(q.base_synced_at ?? '');
  const sinceSync = Number.isFinite(lastSynced) ? s.now - lastSynced : null;
  const every = s.syncEvery ?? 0;
  // A sync that has not landed since it was last tried is tried on every pass, as before the interval: a
  // merge try on record (running or not), a conflict or failure left to the person or a fix try, a wait
  // for the preview-build slot or a push to be granted. The sync meets it again, which starts the next
  // try, keeps the person's item or reports the running one; one deferred would drop those records.
  const unsettled = (bf?.tries ?? []).some(mergeTry)
    || ['base_sync_stuck', 'base_sync_failing', 'base_slot_wait', 'base_push_ask'].some((k) => q[k] != null);
  const behindDue = behindNow && (every <= 0 || sinceSync == null || sinceSync >= every || behindBy > s.behindMax || unsettled);
  // So does one whose conflict fix has not started (base_fix.start): the sync is what finds the conflict
  // resolved by hand, and drops the record. A promotion or epic PR this pass opens is opened from a
  // synced base; the base gate syncs the base itself before it checks it (base-gate.mjs). And so does a
  // base whose stuck sync is on needs-you (base_sync_stuck), with tickets to spawn or none: the sync is what
  // reads it again, and clears it once the base worktree matches origin.
  const wantSync = s.willSpawn || staleCI.length > 0 || s.epicOpen || !!s.promotionDue || behindDue || (bf?.start != null && !bf.running)
    || q.base_sync_stuck != null;
  // Deferred: behind, and nothing needs it synced before the interval is up.
  if (behindNow && !wantSync) {
    yield baseLine(`base sync: deferred, ${BASE} is ${behindBy} commit(s) behind ${SOURCE} and was last synced ${minutesText(sinceSync)} ago; it next syncs at ${utc(lastSynced + every)}, or sooner if a spawn, the base gate, a promotion, a child PR's CI or more than ${s.behindMax} commit(s) of lag needs it`);
  }
  // A sync that does not land holds spawns in feature mode, and otherwise once the base lags too far.
  // A lag that cannot be read holds nothing outside feature mode, and the note says it was not read.
  const lag = behindBy === null ? `how far ${BASE} is behind ${SOURCE} could not be read` : `${BASE} is ${behindBy} commit(s) behind ${SOURCE}`;
  const lagHolds = !featureMode && behindBy !== null && behindBy > s.behindMax;
  const syncHolds = featureMode || lagHolds;
  const holdNote = featureMode ? 'feature mode, so nothing spawns this pass'
    : lagHolds ? `${lag}, more than the ${s.behindMax} it may lag and still spawn, so nothing spawns this pass`
      : `spawning carries on from the base as it stands (${lag}${behindBy === null ? '' : `, within the ${s.behindMax} it may lag`})`;
  const holdSpawns = () => {
    if (!syncHolds) return;
    baseHold = true;
    if (lagHolds) baseLag = `${lag}, more than the ${s.behindMax} it may lag`;
  };
  // A base missing on origin holds spawns in any mode: there is nothing there for a worker to branch from.
  const goneNote = `${BASE} is not on origin for a worker to branch from, so nothing spawns this pass`;
  function* blocked(why, gone = false, cause = 'step') {
    baseNotSynced = why;
    yield waitOn(cause, `base sync: ${why} — ${gone ? goneNote : holdNote}`);
    if (gone) baseHold = true;
    else holdSpawns();
  }
  // Held as a blocked sync is, but a worker's to clear, not the person's.
  function* heldForFix(why) {
    baseNotSynced = why;
    yield baseLine(`base sync: ${why} — ${syncHolds ? holdNote.replace('nothing spawns', 'nothing else spawns') : holdNote}`);
    holdSpawns();
  }
  const wt = yield { type: 'worktree' };
  const copied = wt.env?.copied?.length ? `§4 Env files copied in (${wt.env.copied.join(', ')}), with every §4 Database URL variable blanked` : null;
  const missing = wt.env?.missing?.length ? `§4 Env files not copied (${wt.env.missing.join(', ')}): not in the primary checkout, or not ignored by git` : null;
  if (wt.ok && wt.made) yield baseLine(`base worktree for ${BASE} made at ${wt.path}${[copied, missing].filter(Boolean).map((l) => `; ${l}`).join('')}`);
  else if (wt.ok && copied) yield baseLine(`base worktree for ${BASE} at ${wt.path}: ${copied}`);
  // A try's worker that has finished leaves its outcome on the try. One whose last word is a park or a
  // done has finished whether or not its session exits, and one quiet for six passes is wedged: either
  // is stopped, as a ticket's worker is, so the try ends and the next conflict at this head goes to the
  // person. Otherwise the registry unread, or a log written in the last two minutes that has not ended,
  // reads as still at it.
  // A try's worker resumes, after the usage limit or the maintenance window, only when a ticket's
  // resume would: nothing holds spawns (pacing aside, which never holds a fix) and memory allows.
  const { resumeHeld, registry: reg } = s;
  // The limit a Claude try's login stands at now, off the repo's login: it waits for that before a resume,
  // rather than being resumed and refused again every pass. On the repo's own its preflight holds the batch.
  function* limitElsewhere(login) {
    return !bf.go && !sameLogin(s.repoLogin, login) ? yield { type: 'login-limit', login } : null;
  }
  // The repo's endpoint subscription where this try runs on it, else null: the repo has moved to another.
  const pin = bf?.running && s.pin?.key_file === bf.go?.key_file ? s.pin ?? null : null;
  // One the maintenance window stopped, on Token Pass credit that is used up or no longer the repo's, or that
  // already waited for it: a try gone at its credit, by the one rule below, whether or not its log says so.
  const onTokenPass = splitModel(bf?.model ?? bf?.go?.model).provider === VERCEL_TOKEN_PASS.kind;
  const windowed = bf?.resume === 'maintenance';
  const windowCredit = windowed && !!bf.go && onTokenPass && (!pin || pin.kind === 'limit' || baseFixWaits(bf));
  if (bf?.running && windowed && !windowCredit) {
    // Stopped for the maintenance window with its session kept: the same try, resumed once the window
    // is done, never ended or counted as spent.
    baseFixLive = true;
    const ended = 'stopped for the maintenance window';
    const from = yield { type: 'fix-login', login: bf.login };
    const limit = yield* limitElsewhere(from);
    if (limit) {
      fixAtLimit = { how: `was ${ended}, its login at`, limit, where: loginText(from), alone: false };
      yield say('paused', `${KEY} on ${limitName(limit.type)}${untilText(limit)}, ${resumeText(limit)}`);
    } else if (!resumeHeld) baseFixResume = { wt: wt.ok ? wt.path : null, why: wt.ok ? null : wt.why, ended, clear: { resume: null } };
    else yield say('paused', `${KEY}: ${ended}; it resumes once nothing holds spawns (${resumeHeld})`);
  } else if (bf?.running) {
    const { raw, text, recent, bytes } = yield { type: 'fix-log' };
    const markers = workerMarkers(text);
    const said = markers.some(([k]) => k === 'AUTOPILOT_DONE' || k === 'AUTOPILOT_PARK');
    // At a usage limit it has not answered since, as a ticket's worker: never stopped or failed for it,
    // and while it waits for the limit to lift it is paused, not quiet.
    const usage = !said ? usageLimit(text) : null;
    const logged = usage?.last?.kind === 'limit' && !usage.last.resumed ? usage.last : null;
    const atLimit = !windowCredit || said || creditKind(logged?.type) != null ? logged
      : { type: creditType(VERCEL_TOKEN_PASS.kind), resetsAt: pin?.resetsAt ?? bf.usage_paused?.resets_at ?? null };
    // It gave its slot up as it waits for its credit, on an earlier pass.
    const freed = baseFixWaits(bf);
    const paused = pausedOn(atLimit, s.now);
    // A pass a worker's exit woke counts no quiet pass, as for a ticket's worker (advance.mjs).
    const idle = wroteSince(raw, bf.log_bytes ?? 0) || paused || freed ? 0 : (bf.idle_passes ?? 0) + (s.woken ? 0 : 1);
    const sidLive = reg.read && reg.liveSids.has(bf.running);
    const exited = reg.read && !sidLive && !(recent && !endedNormally(text));
    // A headless worker ends its session at the limit rather than waiting for it to lift. As a ticket's
    // worker: held until the limit lifts, then resumed in its own session (resumeBaseFix), never ended
    // as no marker. Once per limit: a resume that ends before the model answers, with no new rejection,
    // leaves the same count of limits in the log, and then ends the try as any other exit.
    const awaitsLift = !!atLimit && (windowCredit || (exited && bf.resume_limits !== usage.limits.length));
    // A Claude try's session gone at a limit that has not lifted waits for that login's reset, whichever login
    // new work starts on now: ending it so a new try starts on another Claude login would carry the work
    // around the limit. One whose limit lifted is resumed there (resumeBaseFix).
    const from = awaitsLift || paused ? yield { type: 'fix-login', login: bf.login } : null;
    // One gone at its endpoint subscription's used-up credit, weeks from its reset, is asked for by the repo's
    // start gate rather than the login: it resumes once the gate takes a start, ends spending none where new
    // work on the base has moved to another provider (or the repo to another subscription), and else waits on
    // no slot. Any other limit of an endpoint try is its subscription's, which no Claude login's probe answers
    // for: its resume asks the provider, and there it resumes, waits, or ends spending none (resumeBaseFix).
    const onCredit = awaitsLift && creditKind(atLimit.type) != null;
    const lifted = awaitsLift && (onCredit ? !!pin && !pin.why : !!bf.go || (yield { type: 'lifted', limit: atLimit, login: from }));
    const movedOff = onCredit && !lifted && (!pin || pin.moved);
    // Another limit may stand behind the one its log names (a weekly one behind a five-hour one, noted when
    // its resume was refused).
    const nextLimit = lifted ? yield* limitElsewhere(from) : null;
    const up = lifted && !nextLimit;
    const waitsOn = nextLimit ?? atLimit;
    const stoppedAt = windowCredit ? `stopped for the maintenance window, with its session at ${limitName(atLimit?.type)}` : `exited at ${limitName(atLimit?.type)}`;
    const where = onCredit ? bf.go?.label ?? 'its subscription' : loginText(from);
    // Its Go subscription refused the start after the pass recorded it running (worker-endpoint.mjs
    // runWorker): no worker ran, so its try ends spending none, and the next waits for Go at the pass's
    // start gate. The line alone says so, so it is read on the first pass that sees it, the registry unread
    // or the log new: a pass that took the try as live would move log_bytes past it.
    const unstarted = !sidLive && !said ? startFailure(Buffer.from(raw ?? '').subarray(bf.log_bytes ?? 0).toString()) : null;
    const goWait = waitsForGo(unstarted);
    const unspent = movedOff || goWait;
    const outcome = goWait ? `was refused at its start: ${unstarted}`
      : movedOff ? `${windowCredit ? 'was ' : ''}${stoppedAt}${untilText(atLimit)} on ${where}, which new work has moved off, so it ends`
      : awaitsLift ? null
      : idle >= WEDGE_PASSES && !said ? `was stopped as wedged, with no output for ${idle} passes`
        : reg.read && (said || exited) ? baseFixOutcome(markers)
          : null;
    if (outcome) {
      const pid = (reg.read ? reg.sessions : []).find((a) => a.sessionId === bf.running)?.pid;
      if (pid && !s.dry) yield { type: 'kill', sid: bf.running, pid };
      const lockWait = said && lockWaitPark(markers);
      // A merge try whose push put the default branch it merged on origin's base settled that conflict,
      // so the next one starts its tries afresh (base-fix.mjs liveTries).
      const trying = bf.tries?.[bf.tries.length - 1];
      const landed = mergeTry(trying) && trying?.source ? (yield { type: 'landed', sha: trying.source }) === true : false;
      const extra = { ...(lockWait ? { lock_wait: true } : unspent ? { usage_moved: true } : {}), ...(landed ? { landed: true } : {}) };
      bf = yield { type: 'end-try', outcome, path: wt.ok ? wt.path : null, extra, ...(pid && !s.dry ? { reaped: true } : {}) };
      const ended = bf.tries[bf.tries.length - 1];
      yield baseLine(`base ${tryWhat(ended)}: try ${tryNo(bf)} of ${tryOf(tryNo(bf))} on ${BASE} ${outcome}${pid ? ` (session still live, stopped pid ${pid})` : ''}${keptNote(ended)}${lockWait ? '; it waited only on the busy test lock, so it spends no try' : unspent ? '; it spends no try' : ''}${landed ? `; its push landed on ${BASE}, so the next conflict starts its tries afresh` : ''}`);
    } else {
      baseFixLive = true;
      // Its session ended at the limit: the stop row says so (once per wait, recordBaseStop), as a
      // ticket's worker's does when it is queued to resume.
      if (awaitsLift && !windowCredit && !s.dry) yield { type: 'stop-row', resume: 'usage' };
      // `usage_paused` marks one waiting at its limit, for the load limit's count (borrow.mjs pausedIn): the
      // credit and its reset where it holds no slot meanwhile (pass/shared.mjs baseFixHolds), else true. With the
      // registry unread, one that waited so still does.
      const mark = onCredit && !up ? creditMark(atLimit.type, pin.resetsAt ?? atLimit.resetsAt ?? null, s.now)
        : freed && up ? creditBack(bf.usage_paused, s.now) : freed && !reg.read ? bf.usage_paused : awaitsLift || !!paused;
      if (idle !== (bf.idle_passes ?? 0) || bytes !== (bf.log_bytes ?? 0) || JSON.stringify(mark) !== JSON.stringify(bf.usage_paused ?? false)) {
        const { usage_paused: _was, ...rest } = bf;
        bf = { ...rest, log_bytes: bytes, idle_passes: idle, ...(mark ? { usage_paused: mark } : {}) };
        if (!s.dry) yield setBatch(`base_fix=${JSON.stringify(bf)}`);
      }
      // Resumed once its limit lifts (its reset passed, or the pass's one probe call succeeded) and
      // nothing else holds spawns: another limit, the maintenance window, the budget, memory.
      const ended = !up ? null : onCredit ? `${stoppedAt}, which lifted (the credit is back)`
        : bf.go ? `${stoppedAt} on ${bf.go.label}` : `${stoppedAt}, which lifted (${liftedHow(atLimit, s.now)})`;
      // Until then it waits on its own login, whose folder holds its transcript.
      // One that gave its slot up needs one again.
      const noRoom = freed && !s.fixRoom ? s.noFixRoom : null;
      if (up && !resumeHeld && !noRoom) baseFixResume = { wt: wt.ok ? wt.path : null, why: wt.ok ? null : wt.why, ended, clear: { resume_limits: usage.limits.length, usage_paused: null, ...(windowed ? { resume: null } : {}) } };
      else if (up) yield say('paused', `${KEY}: ${ended}; it resumes once nothing holds spawns (${resumeHeld ?? noRoom})`);
      else if (paused || awaitsLift) {
        if (awaitsLift) fixAtLimit = { limit: waitsOn, where, alone: sameLogin(s.repoLogin, from) };
        yield say('paused', `${KEY} on ${limitName(waitsOn.type)}${untilText(waitsOn)}, ${resumeText(waitsOn)}${onCredit ? ', on no worker slot' : ''}`);
        // On the repo's login its limit holds the batch, as a paused ticket's worker does.
        if (sameLogin(s.repoLogin, from) && !(yield { type: 'lifted', limit: atLimit, login: from })) {
          if (!s.usageHold) {
            const hold = { type: atLimit.type, resetsAt: atLimit.resetsAt, preflight: null, login: from };
            yield { type: 'usage-hold', hold };
            yield say('stalled', `${KEY}: ${usageHeldText(hold)}`);
          }
          yield { type: 'usage-stop' };
        }
      }
      else if (idle >= QUIET_PASSES) yield say('quiet', `${KEY}: quiet for ${idle} passes`);
    }
  }
  const originSha = (branch) => ({ type: 'origin-sha', branch });
  // A conflict, met by the sync or by the base gate. A fix worker takes it where §3 lets one: -> { line,
  // fix } for the report, `fix` the try that has it ({ what, try, of, state }). What no worker may take,
  // or what its tries left, is the person's: -> { person }.
  function* conflicted(files, check = null) {
    const head = yield originSha(BASE);
    const source = yield originSha(SOURCE);
    const c = baseFixCall(bf, { head, source, files, perm: s.conflictPerm, alive: baseFixLive, push: s.push, check });
    const said = check
      ? `merging ${SOURCE} into ${BASE} fails §4 Merged-tree check (${check.command}), nothing pushed. Its output: ${check.output.replace(/\n/g, ' / ')}`
      : `merging ${SOURCE} into ${BASE} conflicts, nothing pushed. Conflicting files: ${files?.length ? files.join(', ') : 'not listed'}`;
    const what = tryWhat({ check });
    const Try = `${what[0].toUpperCase()}${what.slice(1)}`;
    const fix = (n, state) => ({ what, try: n ?? null, of: tryOf(n), state });
    if (c.call === 'person' || c.call === 'stuck') return { person: `${said}. ${c.why[0].toUpperCase()}${c.why.slice(1)}: resolve it by hand in ${wt.path} and push`, start: !!c.start };
    if (c.call === 'wait') return { line: `${said}. ${Try} try ${c.try?.try ?? '?'} of ${tryOf(c.try?.try)} ${baseFixWaits(bf) ? 'waits for its credit' : 'is resolving it'} (session ${bf.running}); the base is synced once it pushes`, fix: fix(c.try?.try, 'running') };
    if (!s.fixRoom) {
      bf = notStarted(bf, c.fix, s.noFixRoom, { at: s.passAt, paused: s.creditHeld });
      if (!s.dry) yield setBatch(`base_fix=${JSON.stringify(bf)}`);
      return { line: `${said}. ${Try} try ${c.fix.try} of ${c.fix.of} starts once a worker may (none may this pass: ${s.noFixRoom})`, fix: fix(c.fix.try, 'waiting') };
    }
    baseFix = { wt: wt.path, fix: c.fix };
    return { line: `${said}. ${Try} try ${c.fix.try} of ${c.fix.of} starts this pass in ${wt.path}`, fix: fix(c.fix.try, 'starting') };
  }
  // A slice gate runs in the base worktree while children still spawn: nothing else touches it until
  // the gate is done, and spawns carry on from origin's base as it stands.
  const { gateBusy } = s;
  let metConflict = false;
  // The sync ran and left the base current (a dry run: as it would).
  let synced = false;
  // A failed sync that holds every spawn (a refused push, a base missing on origin or not granted to be
  // pushed back, one that could not be fetched, a base worktree that could not be made) is the person's,
  // as one needs-you item for the batch. Only a refused push carries a command.
  let stuck = null;
  const stick = (why, cmd = null) => {
    if (baseHold) stuck = { base: BASE, source: SOURCE, behind: behindBy, frozen: s.frozen ?? 0, why, path: wt.path, ...(cmd ? { cmd } : {}) };
  };
  // A sync a fix try holds, before anything is the person's: desk-q and the check-in digest show it from
  // the pass that first met the conflict. `fix` is the try: { what, try, of, state }.
  let failing = null;
  const fail = (why, fix) => { failing = { base: BASE, source: SOURCE, why, ...fix }; };
  // A sync that is due waits for the base's open PR, whose run its push would cancel. It is a wait, not a
  // failure, so in any mode it holds spawns only past the lag the base may have. A running fix worker's
  // merge is its own to push, and the pass merges nothing meanwhile (below).
  const wait = wantSync && behindNow && !gateBusy && !baseFixLive ? yield* syncHold(s, bf) : null;
  if (wait) {
    baseNotSynced = `held until ${utc(wait.until)} for PR #${wait.pr}'s checks`;
    const far = behindBy > s.behindMax;
    const spawns = far ? `${lag}, more than the ${s.behindMax} it may lag and still spawn, so nothing spawns this pass`
      : `spawning carries on from the base as it stands (${lag}, within the ${s.behindMax} it may lag)`;
    yield baseLine(`base sync: held until ${utc(wait.until)}, since merging ${SOURCE} into ${BASE} would restart PR #${wait.pr}'s checks, which ${wait.running ? 'are queued or running' : 'have finished with no required one failed'} at its head ${wait.head.slice(0, 12)}; it syncs sooner if the PR conflicts with ${SOURCE} or a required check fails — ${spawns}`); // cut-ok: a sha
    if (far) {
      baseHold = true;
      baseLag = `${lag}, more than the ${s.behindMax} it may lag`;
    }
    // A conflict fix still due to start has nothing left to fix, and while it is on record the promotion
    // owner reads a conflict and leaves the PR unmerged, green or not. Its tries stay, as no sync landed.
    if (bf?.start && !s.dry) {
      const { start: _settled, ...rest } = bf;
      bf = rest.tries?.length ? rest : null;
      yield setBatch(`base_fix=${bf ? JSON.stringify(bf) : 'null'}`);
    }
    if (!wt.ok) yield waitOn('step', `base worktree: ${wt.why}`);
  } else if (!wt.ok) {
    if (wantSync) {
      yield* blocked(wt.why);
      stick(wt.why);
    } else yield waitOn('step', `base worktree: ${wt.why}`);
  } else if (wantSync && gateBusy) {
    baseNotSynced = `skipped while the base gate runs in ${wt.path}`;
    yield baseLine(`base sync: ${baseNotSynced}; spawning carries on from ${BASE} as it stands`);
  } else if (wantSync && baseFixLive) {
    // The worktree is the fix worker's until it ends.
    metConflict = true;
    const last = bf.tries[bf.tries.length - 1];
    const line = fixAtLimit ? `${tryWhat(last)} try ${tryNo(bf)} of ${tryOf(tryNo(bf))} in ${wt.path} ${fixAtLimit.how ?? 'exited at'} ${limitName(fixAtLimit.limit.type)}${untilText(fixAtLimit.limit)} on ${fixAtLimit.where} (session ${bf.running})${fixAtLimit.alone ? ', and no other login takes new work' : ''}: it resumes its own session there once the limit lifts`
      : !mergeTry(last) ? `${tryWhat(last)} try ${last.try} is working in ${wt.path} (session ${bf.running}); the base is synced once it ends`
      : `${tryWhat(last)} try ${tryNo(bf)} of ${tryOf(tryNo(bf))} is merging ${SOURCE} into ${BASE} in ${wt.path} (session ${bf.running}); the base is synced once it pushes`;
    yield* heldForFix(line);
    if (mergeTry(last)) fail(line, { what: tryWhat(last), try: tryNo(bf), of: tryOf(tryNo(bf)), state: 'running' });
    gateConflict = { worker: true, line };
  } else if (wantSync) {
    // A sync that has waited for the preview-build slot past SLOT_FRONT_MS claims the next free unit
    // (base_slot_wait.since, from the pass that first waited), so pushes that keep taking the slot between
    // passes cannot starve it.
    const waitedSince = Date.parse(q.base_slot_wait?.since ?? '');
    const front = Number.isFinite(waitedSince) && s.now - waitedSince >= SLOT_FRONT_MS;
    const sync = yield { type: 'sync', path: wt.path, front };
    synced = sync.ok === true;
    if (sync.reason === 'slot' && !q.base_slot_wait && !s.dry) yield setBatch(`base_slot_wait=${JSON.stringify({ since: s.passAt })}`);
    const ciNote = staleCI.length ? `, and syncing it starts CI on ${staleCI.join(', ')}, whose required checks only ${SOURCE}'s workflow runs on ${BASE}` : '';
    // A base that syncs is no longer in conflict, so a later conflict starts its tries afresh. The epic
    // PR's review tries and the promotion PR's check tries are kept: they count per head.
    const conflictTries = (bf?.tries ?? []).filter(mergeTry);
    // A start the base gate's conflict at the base's head left stays, as a sync that moved nothing does
    // not settle it: the gate meets it again below and counts the pass.
    const keepStart = sync.ok && bf?.start != null && !sync.merged && !sync.recreated && q.gate?.state === 'failed'
      && Array.isArray(q.gate.conflict) && q.gate.sha != null && q.gate.sha === (yield originSha(BASE));
    if (sync.ok && !sync.dry && (conflictTries.length || (bf?.start && !keepStart)) && !s.dry) {
      if (conflictTries.length) yield baseLine(`base conflict fix: ${BASE} is current with ${SOURCE} again, after ${tries(conflictTries.filter(countedTry).length)}`);
      for (const x of conflictTries) if (x.kept?.ref) yield { type: 'drop-ref', ref: x.kept.ref };
      const kept = bf.tries.filter((x) => !mergeTry(x));
      bf = kept.length || keepStart ? { tries: kept, running: null, port: null, ...(keepStart ? { start: bf.start } : {}) } : null;
      yield setBatch(`base_fix=${bf ? JSON.stringify(bf) : 'null'}`);
    }
    // Merged into the default branch and then deleted on origin (delete-branch-on-merge): put back at the
    // default branch's head, which holds everything the base had.
    const sha = (x) => String(x).slice(0, 12); // cut-ok: a sha
    const mergedGone = (r) => `${BASE} is missing on origin, and its last known head ${sha(r.last)} is in ${SOURCE} (merged, then deleted)`;
    if (sync.recreated) yield baseLine(`base sync: ${mergedGone(sync.recreated)}, so it was recreated at ${SOURCE}'s head ${sha(sync.recreated.at)} and pushed`);
    // Commits only a merged promotion PR carries (base-sync.mjs promotedWork): kept on a ref, never pushed.
    if (sync.promoted) {
      const p = sync.promoted;
      yield baseLine(`base sync: the base worktree held ${p.count} commit(s) origin's ${BASE} does not, none newer than PR #${p.pr}'s merge into ${SOURCE} at ${p.merged_at}, which carries them, so ${p.dry ? `(dry run) they would be saved on ${p.ref} and the worktree moved` : `they are saved on ${p.ref} (${sha(p.sha)}) and the worktree moved`} to origin's ${BASE}`);
    }
    // Under config §3 standing-base-push yes it is listed under Taken for you (standing.mjs).
    if (sync.ok && !sync.dry && sync.recreated) yield { type: 'taken', class: 'base-push', what: `recreated ${BASE} at ${SOURCE}'s head ${sha(sync.recreated.at)} and pushed it` };
    if (sync.ok && !sync.dry && sync.merged) yield { type: 'taken', class: 'base-push', what: `merged ${sync.merged} commit(s) from ${SOURCE} into ${BASE} and pushed it` };
    if (sync.ok && sync.dry && sync.recreate) {
      yield baseLine(`base sync (dry run): ${mergedGone(sync.recreate)}: would recreate it at ${SOURCE}'s head ${sha(sync.recreate.at)}; nothing pushed`);
      baseHold = true;
    } else if (sync.ok && sync.dry) yield baseLine(`base sync (dry run): would merge ${sync.merged} commit(s) from ${SOURCE} into ${BASE}; nothing pushed`);
    else if (sync.ok && sync.merged) yield baseLine(`base sync: merged ${sync.merged} commit(s) from ${SOURCE} into ${BASE} and pushed${sync.retried ? ' (the first push was refused as non-fast-forward: fetched, merged again, retried once)' : ''}${sync.hookSkipped ? `; the pre-push hook could not run its checks in the base worktree (${sync.hookSkipped}, an environment failure, not a failing check), so it was pushed without them and CI checks it` : ''}${staleCI.length ? `; ${staleCI.join(', ')} ${staleCI.length === 1 ? 'is' : 'are'} reopened so CI runs` : ''}`);
    else if (sync.ok) yield baseLine(`base sync: ${BASE} already has everything on ${SOURCE}`);
    else if (sync.reason === 'conflict' || sync.reason === 'check') {
      metConflict = true;
      if (sync.reason === 'conflict') {
        const head = yield originSha(BASE);
        const source = yield originSha(SOURCE);
        const noted = yield { type: 'note-conflict', what: `the base ${BASE}`, entry: { files: sync.files, ticket: KEY, pr: null, head, source } };
        if (noted) yield baseLine(noted);
      }
      const c = yield* conflicted(sync.files, sync.check ?? null);
      if (c.person) {
        yield* blocked(c.person);
        // The person's whether or not it holds spawns, since no try will settle it (`holds` false when it
        // holds none). A fix worker that could not be started is needs-you's base-fix-start item already.
        if (!c.start) stuck = { base: BASE, source: SOURCE, behind: behindBy, frozen: baseHold ? s.frozen ?? 0 : 0, why: c.person, path: wt.path, ...(baseHold ? {} : { holds: false }), ...(sync.check ? { check_head: yield originSha(BASE) } : {}) };
      }
      if (c.line) {
        yield* heldForFix(c.line);
        fail(c.line, c.fix);
      }
      gateConflict = { worker: !!c.line, line: c.line ?? c.person, said: !c.line };
    } else if (sync.reason === 'slot') {
      // Another push's preview build holds the slot: a later pass syncs, and it is nobody's to clear. The
      // merge came in clean (no conflict, and the §4 Merged-tree check passed) and holds only the default
      // branch's commits, so it holds no spawn in any mode: workers start on the base as it stands, and the
      // sync follows once the slot frees. Only a base missing on origin holds them, as nothing is there.
      const gone = !!sync.recreate;
      baseSlotWait = sync.why;
      baseNotSynced = `waits for the preview-build slot (${sync.why})`;
      const claim = front ? `; it has waited since ${q.base_slot_wait.since}, so it claims the next free unit` : '';
      yield baseLine(`base sync: ${baseNotSynced}; nothing pushed, and a later pass syncs it${claim} — ${gone ? goneNote : `spawning carries on from ${BASE} as it stands (${lag})`}`);
      if (gone) baseHold = true;
    } else if (sync.reason === 'permission') {
      const gone = !!sync.recreate;
      const why = gone
        ? `${mergedGone(sync.recreate)}, and config §3 ${s.push.key} is "${s.push.perm}", so it was not recreated at ${SOURCE}'s head ${sha(sync.recreate.at)}`
        : `${BASE} is ${sync.merged} commit(s) behind ${SOURCE} and config §3 ${s.push.key} is "${s.push.perm}", so it was not synced${ciNote}`;
      if (s.push.perm === 'ask' && s.passBy === 'supervisor') {
        // No session is there to ask, so the batch is asked once, as one needs-you item; the approval
        // it records on the queue is passed to every later pass by the supervisor.
        // A gone base's ask says so, for needs-you: approving it recreates the base rather than merging into it.
        if ((!q.base_push_ask || !!q.base_push_ask.recreate !== gone) && !s.dry) {
          yield setBatch(`base_push_ask=${JSON.stringify({ since: q.base_push_ask?.since ?? s.passAt, base: BASE, source: SOURCE, ...(gone ? { recreate: true } : {}) })}`);
        }
        baseNotSynced = why;
        yield baseLine(`base sync: ${why}: asked once for the batch in /desk-needs-you (its base-push item) — ${gone ? goneNote : holdNote}`);
        if (gone) baseHold = true;
        else holdSpawns();
      } else {
        const held = `${why}${s.push.perm === 'ask' ? ': ask once for the batch, then run passes with AUTOPILOT_BASE_PUSH_APPROVED=1' : ''}`;
        yield* blocked(held, gone, 'grant');
        stick(held);
      }
    } else {
      const gone = sync.reason === 'missing' || !!sync.recreate;
      yield* blocked(sync.why, gone);
      // A refused push's command rolls the merge back when the push is refused again, as the sync does: a
      // merge left unpushed in the base worktree would fail every later sync as an error. A refused
      // recreation's command is that push alone.
      stick(sync.why, sync.reason !== 'push' ? null : sync.recreate ? `git -C ${wt.path} push origin ${sync.recreate.at}:refs/heads/${BASE}`
        : `git -C ${wt.path} fetch -q origin && git -C ${wt.path} merge --no-edit origin/${SOURCE} && git -C ${wt.path} push origin HEAD:refs/heads/${BASE} || git -C ${wt.path} reset -q --hard origin/${BASE}`);
    }
    // When it was last current with the default branch, which a base merely behind syncs from at most
    // once per interval. With no interval, every pass syncs it and nothing reads the record.
    if (every > 0 && sync.ok && !sync.dry && !s.dry) yield setBatch(`base_synced_at=${new Date(s.now).toISOString()}`);
    // The ask is settled once the base is current, its push is granted, or the row no longer asks.
    if (q.base_push_ask && (sync.ok || s.push.ok || s.push.perm !== 'ask') && !s.dry) yield setBatch('base_push_ask=null');
  }
  // The wait for the slot is timed only while every pass waits: one that did not starts the clock again.
  if (!s.dry && !baseSlotWait && q.base_slot_wait) yield setBatch('base_slot_wait=null');
  // Kept from the pass that first met it, so its age is the freeze's; cleared on any pass that does not,
  // but for one that holds the sync, which settles nothing.
  const was = q.base_sync_stuck ?? null;
  const same = (a, b) => ['base', 'source', 'behind', 'frozen', 'why', 'cmd', 'holds', 'check_head'].every((k) => a[k] === b[k]);
  if (!s.dry && stuck && !(was && same(was, stuck))) yield setBatch(`base_sync_stuck=${JSON.stringify({ since: was?.since ?? s.passAt, ...stuck })}`);
  else if (!s.dry && !stuck && was && !wait) yield setBatch('base_sync_stuck=null');
  const wasFailing = q.base_sync_failing ?? null;
  const sameFailing = (a, b) => ['base', 'source', 'why', 'what', 'try', 'of', 'state'].every((k) => a[k] === b[k]);
  if (!s.dry && failing && !(wasFailing && sameFailing(wasFailing, failing))) yield setBatch(`base_sync_failing=${JSON.stringify({ since: wasFailing?.since ?? s.passAt, ...failing })}`);
  else if (!s.dry && !failing && wasFailing) yield setBatch('base_sync_failing=null');
  // The base gate met a conflict at the head origin's base is still at: the same fix worker takes it,
  // and the gate runs again once the base moves.
  const g = q.gate;
  if (wt.ok && !metConflict && !gateBusy && g?.state === 'failed' && Array.isArray(g.conflict)) {
    yield { type: 'fetch' };
    if (baseFixLive) {
      gateConflict = { worker: true, line: `conflict fix try ${tryNo(bf)} of ${tryOf(tryNo(bf))} is resolving it (session ${bf.running})` };
    } else if (wait && g.sha === wait.head) {
      // The default branch has settled it since: a fix worker's push would restart the PR's checks too.
      gateConflict = { worker: true, line: `it merges cleanly now, and the base syncs once its hold for PR #${wait.pr}'s checks ends` };
    } else if (g.sha && g.sha === (yield originSha(BASE))) {
      const c = yield* conflicted(g.conflict, g.tree_check ?? null);
      gateConflict = c.line ? { worker: true, line: c.line } : { worker: false, line: c.person };
    }
  }
  // Config §3b "Feature main first". A file the base's sync keeps conflicting on is one item each: the
  // batch's change to it lands on the default branch first, so later syncs stop meeting it. And a base
  // past its lag that this pass did not sync (the base gate runs, or the sync waits for the preview-build
  // slot) starts no new ticket until it syncs; one whose sync is blocked holds as above.
  if (mainFirst !== 'off') {
    for (const r of s.repeats ?? []) {
      yield waitOn('step', `main first: syncing ${SOURCE} into ${BASE} conflicted on ${r.file} at ${r.heads} base heads within ${REPEAT_WINDOW_MS / 86400000} days, the last ${String(r.last).slice(0, 10)}: land this batch's change to ${r.file} on ${SOURCE} first, so the next sync stops meeting it (config §3b "${MAIN_FIRST_ROW}" ${mainFirst})`); // cut-ok: a date
    }
    if (!baseHold && !synced && behindBy !== null && behindBy > s.behindMax) {
      const past = `${lag}, more than the ${s.behindMax} it may lag, and not synced this pass`;
      if (mainFirst === 'on') {
        baseHold = true;
        baseLag = `${lag}, more than the ${s.behindMax} it may lag`;
        yield waitOn('rerun', `base sync: ${past}, so no new ticket spawns until it syncs (config §3b "${MAIN_FIRST_ROW}" on)`);
      } else yield baseLine(`base sync: ${past}; config §3b "${MAIN_FIRST_ROW}" on would start no new ticket until it syncs (shadow, so spawning carries on)`);
    }
  }
  // The base worktree is a running fix worker's, or about to be, so nothing else works in it this pass.
  const fixOwns = baseFixLive || baseFix != null;
  yield { type: 'synced', state: { bf, baseHold, baseLag, baseNotSynced, baseSlotWait, baseWt: wt.ok ? wt.path : null, baseWtWhy: wt.ok ? null : wt.why, baseFix, baseFixLive, baseFixResume, gateConflict } };
  if (wt.ok && s.willSpawn && !gateBusy && !baseHold && !fixOwns && s.baselineOn) {
    // The baseline is of origin's base, which a sync would have moved the worktree to.
    if (wait && !s.dry) yield { type: 'catch-up', path: wt.path };
    yield { type: 'baseline', path: wt.path };
  }
  // The promotion or epic PR it opens next is pass/promotion-pr.mjs decidePromotion's.
}

// ---- baseline checks -------------------------------------------------------
// With config §4 Baseline checks on, the base's Typecheck and Lint errors are recorded in the base
// worktree before a pass spawns, whenever the base has moved since the last record, so workers fail
// only on errors they add (baseline.mjs). A base that cannot be recorded leaves no baseline at all:
// workers then run the full checks rather than compare against an older base.
// Workers branch from origin's base, so a base worktree that a failed sync left behind it is not
// recorded either.
//
// The snapshot:
//   base, path   the batch base, and its worktree
//   prior        the baseline last recorded (baseline.mjs readBaseline), or null
//   checks       config §4 Typecheck and Lint's items ({ typecheck, lint }), or null where they do
//                not parse;  checksError  why not
//   related      config §4 Related lint's items
//   install      config §4 Install's items ([] where they do not parse)
//   dry          a dry run
//
// Actions, beside the shared `report` ("->" is what the handler returns):
//   heads              -> { head, origin }: the base worktree's HEAD and origin's base there ('' unread)
//   base-line {line}   a line of the report's base section
//   drop-baseline      remove the recorded baseline
//   dirty              -> whether the base worktree has uncommitted changes
//   install {item}     -> the exit code of an Install item run there
//   restore            -> whether the base worktree had changes, now put back
//   changes {from, to}  -> the files changed between two commits there (test-scope.mjs changesIn), or null
//   lint-memory        reserve the lint's memory under the machine's ceiling, waiting a short bound
//                      (mem-lease.mjs reserveForLint) -> { refused }: who holds it, or null once it may run
//   lint-memory-back   give that reservation back
//   defer-baseline {sha}  keep the record for a later related lint, with no worker comparing to it
//   record {checks, sha, lint}  -> the baseline recorded (baseline.mjs recordBaseline)
//
// The lint waits for memory only briefly, since the pass waits with it: refused, a later pass records.
export function* decideBaseline(s) {
  const { base: BASE, path, prior } = s;
  const { head, origin } = yield { type: 'heads' };
  if (head && head === origin && prior && prior.base === BASE && prior.sha === head && !prior.deferred) return;
  if (s.dry) { yield baseLine(`baseline (dry run): would record ${BASE} at ${head.slice(0, 12)}`); return; }
  function* drop(why) {
    yield { type: 'drop-baseline' };
    yield waitOn('rerun', `baseline: not recorded for ${BASE} at ${head.slice(0, 12) || '?'}: ${why} — workers run the full Typecheck and Lint`);
  }
  if (!head) { yield* drop(`could not read the base worktree's HEAD in ${path}`); return; }
  if (head !== origin) { yield* drop(`the base worktree ${path} is not at origin's ${BASE} (${origin.slice(0, 12) || 'unreadable'}), which workers start from`); return; } // cut-ok: a sha
  if (yield { type: 'dirty' }) { yield* drop(`the base worktree ${path} has uncommitted changes`); return; }
  if (!s.checks) { yield* drop(s.checksError); return; }
  const changes = s.related.length && prior?.base === BASE ? yield { type: 'changes', from: prior.sha, to: head } : null;
  const lint = baselineLint({ prior, base: BASE, changes, relatedItems: s.related, fullItems: s.checks.lint });
  // Reserved before the install, so a pass with no room does none of the work.
  const reserves = lintsAny(lint);
  if (reserves) {
    const { refused } = yield { type: 'lint-memory' };
    if (refused) {
      yield { type: 'defer-baseline', sha: head };
      yield baseLine(`baseline: deferred for ${BASE} at ${head.slice(0, 12)}: ${refused}; a later pass records it, and until then workers run the full Typecheck and Lint`); // cut-ok: a sha
      return;
    }
  }
  // The base worktree is a plain checkout, so it gets the dependencies the checks need.
  for (const it of s.install) {
    const code = yield { type: 'install', item: it };
    if (code !== 0) {
      if (reserves) yield { type: 'lint-memory-back' };
      yield { type: 'restore' };
      yield* drop(`config §4 Install (${it.cmd}) failed there with exit ${code}`);
      return;
    }
  }
  const b = yield { type: 'record', checks: s.checks, sha: head, lint };
  if (reserves) yield { type: 'lint-memory-back' };
  const changed = yield { type: 'restore' };
  yield baseLine(`baseline: recorded ${BASE} at ${head.slice(0, 12)}: ${summary(b)}${changed ? ' (the checks changed files in the base worktree; put back)' : ''}`);
}

const say = (list, line) => ({ type: 'report', list, line });
const waitOn = (cause, line) => waitOnFor(null, cause, line);
const baseLine = (line) => ({ type: 'base-line', line });
const setBatch = (...fields) => ({ type: 'set-batch', fields });
