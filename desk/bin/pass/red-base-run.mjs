// What a pass does while its base branch is red: a repair ticket asked for, followed, replaced or held
// back, and one another PR made needless closed. pass.mjs calls checkOwedBase, repairRedBase and
// closeNeedlessRepairs from its red-base steps. Each takes the pass context (pass/ctx.mjs) first and reads
// from it, at the call, the pass's state and helpers by their pass.mjs names (STATE, DRY, MAIN, BIN and
// FACTS as its state, dry, main, bin and facts), what reads GitHub or runs git among them, so a stand-in
// context starts no process. The red's repair (baseRedRepair) and its key, mark and since are set on the
// context, as later phases of the pass read them.
import {
  addAsk,
  readAsks,
} from '../asks.mjs';
import {
  RUN_TIMEOUT_MS as BASE_FORMAT_RUN_MS,
  fixesFor,
  readRuns as readBaseFormatRuns,
  writeRun as writeBaseFormatRun,
} from '../base-format.mjs';
import {
  holdPending,
  releasePending,
  stoppedOutcome,
  writeQuarantine,
} from '../base-quarantine.mjs';
import { memo } from '../base-reads.mjs';
import {
  FOLLOW_FILE,
  REPAIR_CAP_MS,
  TIMEOUT_AGAIN_MS,
  baseRerun,
  failedOn,
  liveBaseRed,
  repairAfter,
  repairFields,
  repairTicket,
  repairTriage,
} from '../base-red.mjs';
import * as BL from '../baseline.mjs';
import { parseFixChecks } from '../config-schema.mjs';
import {
  appendDecisions,
  decisionEntry,
} from '../decisions.mjs';
import { parseFlaky } from '../gate.mjs';
import { baseSyncSlot } from '../preview-slot.mjs';
import { withBaseSyncLock } from '../promotion-owner.mjs';
import {
  everyTicket,
  isArchived,
  owesReopen,
  prClosed,
} from '../queue-store.mjs';
import {
  repairStall,
  stalledRepair,
} from './base-repair-stalled.mjs';
import * as PRR from './pr-read.mjs';
import {
  headWait,
  redRunHolds,
} from './repair-admit.mjs';
import { holdsRed } from './repair-flaky.mjs';
import {
  noteFlakyPr,
  noteFlakyTicket,
  supersededRead,
} from './repair-reads.mjs';
import {
  decideSupersededRepairs,
  unpushedRepair,
} from './repair-superseded.mjs';
import { yieldRepair } from './repair-yield.mjs';
import { runSteps } from './run-phase.mjs';
import {
  BASE_FORMAT,
  FORMAT_HOLD_MS,
  baseFormat,
  formatSpell,
  ranId,
} from './settle.mjs';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// A resting batch has no driver to keep the merge driver's record of the red. So while a repair owes its
// push (push_owed) and the record is not current, the driver's own check reads the base here and keeps both
// records, red and green: the push goes by the first, and whether a rerun showed a flake by the second
// (pass/repair-superseded.mjs). Called before the pass reads the record.
export function checkOwedBase(ctx) {
  const { state: STATE, dry: DRY, bin: BIN, queue, shOut, DEFAULT_BRANCH, GH_REPO } = ctx;
  if (!DRY && !liveBaseRed(STATE) && Object.values(queue().tickets).some((t) => t.push_owed)) {
    shOut('node', [join(BIN, 'base-red.mjs'), 'check', '--branch', DEFAULT_BRANCH, '--repo', GH_REPO, '--state', STATE, '--cache', join(STATE, 'merge-driver', 'base-runs.json')], { timeout: 120_000 });
  }
}

// The base the merge driver holds on (base-red.mjs) is reported once for the batch by a later phase, and
// repaired by one ticket of its own, admitted here so this pass can spawn it, where the base worker's push
// grant allows. Its key is the spell's own (desk-env baseRedKey). While an earlier spell's repair is still open
// (not done, or done with its PR neither merged nor closed), no second one is admitted: the new red is
// noted on that one (admitBaseRepair), and the merge driver lets its PR in. A row under this key, live or archived, is this
// spell's repair: none is admitted beside it while it is unfinished. Once it merged with the base still
// red, the next is keyed from its merge (base-red.mjs repairAfter) and admitted only once a failed run on
// a commit holding that merge shows the red outlived it, and not past the cap on repairs merged in a
// day, which asks the person instead (capRepairs). One done with its PR closed unmerged is done with, and the key admitted again: an
// archived row needs nothing first, and a live one (a batch that archives nothing) is dropped, which an
// unmerged PR's row allows, since it owes no step after a merge. A drop that refuses (its worktree holds
// commits no origin ref has) leaves it to the person, as needs-you offers for any closed PR.
// Where the push grant allows, an unfinished repair that has stalled (parked, failed, or not progressing:
// pass/base-repair-stalled.mjs) holds nothing back: an open PR that fixes the red is followed in its
// place, and with none a second repair is admitted, under the spell's key suffixed `-2` for the spell's
// own repair, or under the spell's key for an earlier spell's. A second that stalls too is the person's.
// Before a repair is admitted, a base red only where the runner failed it (an install or other setup
// step, or a timeout) or only on §4 Known flaky checks (base-red.mjs baseRerun) has its failed runs re-run once, under §3 ci-rerun; the ids re-run are
// kept in BASE_RERAN_FILE, so a rerun that fails again admits the repair on a later pass. So are the jobs
// re-run for a timeout, with when: one that times out on the base again within a day is not re-run again.
// No repair, first, next or second, is admitted while the base's current head has passed or may yet (headWaits).
// -> the other desk's open PR this batch's repair of the red waits on (pass/repair-yield.mjs), its rows
// parked or let go on, or null. That is read on a base not red too, for a row still waiting on such a PR.
export function repairRedBase(ctx) {
  const {
    dry: DRY, queue, shOut, E, GH_REPO, BASE_RED, BASE_PUSH, BASE_RERAN_FILE,
    baseReran, baseTimeouts, ghRun, jobAnnotations, repairScope, takenRerun,
    ADVANCE_HANDLERS, advanceLog, recordStopRow,
  } = ctx;
  const REPAIR_YIELD = yieldRepair(ctx, BASE_RED, {
    openPrs: () => readOpenPrs(ctx), contains: (sha, head) => inHistory(ctx, sha, head), prState: (pr) => prStateNow(ctx, pr), kill: ADVANCE_HANDLERS.kill,
    stopRow: (t) => recordStopRow(t, advanceLog(t) ?? { h: '' }, [{ type: 'kill', key: t.key }]),
  });
  if (!BASE_RED) return REPAIR_YIELD;
  const qB = queue();
  // A PR the pass closed to reopen for its CI (reopening, naming that PR) is not closed for good; a marker
  // left from an earlier PR owes the current one nothing.
  const closedRow = (w) => w?.state === 'done' && !w.merged_at && !owesReopen(w) && prClosed(w);
  const chain = repairAfter(BASE_RED, {
    row: (k) => { const w = qB.tickets[k] ?? null; return w && !closedRow(w) ? w : null; },
    contains: (w) => redRunHolds({ shOut, repo: GH_REPO, red: BASE_RED }, w),
    merged: Object.values(everyTicket(qB)).filter((x) => x.merged_at && E.isBaseRedKey(x.key, BASE_RED.branch)),
  });
  const key = chain.key ?? chain.last.key;
  ctx.baseRedRepairKey = key;
  // The time that key is cut from (the spell's start, or the merge of the repair it follows), which keys
  // its second repair (repairScope) where it stalls.
  ctx.baseRedRepairSince = chain.key ? chain.after?.row.merged_at ?? BASE_RED.since : null;
  ctx.baseRedRepairMark = `${key}${chain.wait ? ' waiting' : chain.cap ? ' capped' : ''}`;
  const was = qB.tickets[key] ?? null;
  const closed = closedRow(was);
  const had = was && !closed ? was : null;
  const noBasePush = `config §3 ${BASE_PUSH.key} is "${BASE_PUSH.perm}", so no worker is started to repair it`;
  const merged = chain.last ? `Repair ticket ${chain.last.key}${chain.last.row.result?.pr != null ? ` (PR #${chain.last.row.result.pr})` : ''} merged at ${chain.last.row.merged_at}` : '';
  if (REPAIR_YIELD) [ctx.baseRedRepair, ctx.baseRedRepairMark] = [{ key, line: REPAIR_YIELD.line }, `${key} waits on #${REPAIR_YIELD.pr}`];
  else if (chain.wait === 'before') ctx.baseRedRepair = { key, line: `${merged}, and ${BASE_RED.branch}'s newest failed run is on a commit from before it (its merge commit ${String(chain.merge ?? '?').slice(0, 12)}), so no second repair starts: waiting for a run that includes the repair` };
  else if (chain.wait) ctx.baseRedRepair = { key, line: `${merged}, and whether ${BASE_RED.branch}'s newest failed run includes it could not be read${chain.why ? ` (${chain.why})` : ''}, so no second repair starts: waiting for a run that includes the repair` };
  // An earlier spell's repair still open takes this red as a note, cap or not: none would be admitted beside it.
  else if (chain.cap && openRepair(ctx, key, qB)) noteOnOpen(ctx, openRepair(ctx, key, qB), key);
  else if (chain.cap) ctx.baseRedRepair = { key, line: capRepairs(ctx, chain), needs: true };
  else if (had) {
    // Without the push grant a stalled repair is never replaced, so it holds no repair live (`dead`).
    ctx.baseRedRepair = { key, state: had.state, ...(!BASE_PUSH.ok && stallOf(ctx, had) ? { dead: true } : {}) };
    // A repair that stalled is followed by an open PR that fixes the red, else a second repair.
    if (BASE_PUSH.ok) {
      const nextKey = repairScope().secondKey;
      const r = replaceStalled(ctx, had, qB.tickets[nextKey] ?? null);
      if (r.admit && headWaits(ctx, nextKey, `${key} is ${r.admit}, and `)) { /* held for the base's head */ }
      else if (r.admit && DRY) ctx.baseRedRepair = { key: nextKey, state: `to be admitted (dry run), as ${key} is ${r.admit}` };
      else if (r.admit) admitRepairAs(ctx, nextKey, `as ${key} is ${r.admit} and no open PR fixes the red`);
    }
  }
  // An earlier spell's repair still open is told of this red whatever the push grant says: the grant
  // stops a new worker, not word reaching one already there.
  else if ((!BASE_PUSH.ok || DRY) && openRepair(ctx, key, qB)) noteOnOpen(ctx, openRepair(ctx, key, qB), key);
  else if (DRY) { if (!BASE_PUSH.ok || !headWaits(ctx, key)) ctx.baseRedRepair = BASE_PUSH.ok ? { key, state: 'to be admitted (dry run)' } : { off: noBasePush }; }
  else if (BASE_PUSH.ok && (ctx.baseRedRepair = baseFormatSettle(ctx, key))) { /* the format or codegen settle holds the repair back */ }
  else {
    const reran = baseReran(), timeouts = baseTimeouts();
    const first = baseRerun(BASE_RED, { reran, timeouts, view: (id) => ghRun(id, 'jobs'), status: (id) => ghRun(id, 'status,conclusion'), perm: E.classPerm('ci-rerun'),
      notes: (jobId) => jobAnnotations(GH_REPO, jobId), flaky: parseFlaky(E.configValues('flaky-checks')).flaky.map((x) => x.name) });
    const refused = [];
    if (first.rerun) {
      for (const id of first.rerun) { const r = shOut('gh', ['run', 'rerun', id, '--repo', GH_REPO, '--failed']); if (!r.ok) refused.push(`run ${id}: ${r.out.split('\n').pop()}`); else takenRerun(`reran run ${id} on the red base`); }
      // Kept whether GitHub took it or not, so a refusal is one try and the next pass admits the repair.
      const kept = timeouts.filter((t) => Date.now() - Date.parse(t?.at) < TIMEOUT_AGAIN_MS);
      try { writeFileSync(BASE_RERAN_FILE, `${JSON.stringify({ runs: [...new Set([...reran, ...first.rerun])].slice(-500), timeouts: [...kept, ...(first.timeouts ?? [])].slice(-200) }, null, 2)}\n`); } catch {}
    }
    // The rerun is config §3 ci-rerun's, so it needs no push grant; the repair after it does.
    const waits = first.rerun && !refused.length ? first.why : first.wait;
    if (waits) ctx.baseRedRepair = BASE_PUSH.ok ? { key, first: waits } : { key, line: `No repair ticket is admitted: ${waits}` };
    else if (!BASE_PUSH.ok) ctx.baseRedRepair = { off: noBasePush };
    else {
      const after = chain.after ? { key: chain.after.key, pr: chain.after.row.result?.pr ?? null, merged_at: chain.after.row.merged_at } : null;
      const notes = [...(after ? [`after ${after.key} merged with ${BASE_RED.branch} still red on a run that includes it`] : []), ...(refused.length ? [`its re-run was refused (${refused.join('; ')})`] : first.why ? [first.why] : [])];
      admitBaseRepair(ctx, key, was, closed, qB, notes.join('; ') || null, after);
    }
  }
  return REPAIR_YIELD;
}
// A batch base red only on checks §4 "Checks a format or codegen run fixes" names (pass/settle.mjs
// baseFormat, under §3b settle-base-format) has §4 Format or §4 Codegen run in its own worktree, keyless,
// once per red spell; what they change is pushed as a fast-forward (base-format.mjs runBaseFormat).
// -> the repair's state for batchLine where the settle holds the repair back (it pushed, and waits for the
// runs of its commit; or git refused the push, which is the person's once), or null where the repair goes
// on as before: the verb is off, its preconditions fail, it is in shadow, its run changed nothing or
// failed, or the base is still red after its push.
function baseFormatSettle(ctx, key) {
  const {
    state: STATE, main: MAIN, bin: BIN, report, queue, E, GH_REPO, PASS_AT, WORKTREES, BASE_RED, BASE_NOW,
    BASE_PUSH, RECONCILE_MODES, lastLine, slotOpts, endOnGitStop, ensureBaseWorktree, runBaseFormat,
  } = ctx;
  const mode = RECONCILE_MODES[BASE_FORMAT] ?? 'off';
  if (mode === 'off') return null;
  // The red checks as the pass read them now (readBaseNow), never the driver's older record alone: a check
  // gone red since is in the fresh read. A summary check's failed jobs are carried from the record where
  // the fresh read names none for the same run. No fresh red read, and the verb does not run.
  const kept = new Map((BASE_RED.checks ?? []).map((c) => [c.name, c]));
  const fresh = BASE_NOW?.state === 'red' && Array.isArray(BASE_NOW.checks) ? BASE_NOW.checks.filter(Boolean).map((c) => {
    const k = kept.get(c.name);
    return c.jobs || !k?.jobs || k.url !== c.url ? c : { ...c, jobs: k.jobs };
  }) : null;
  const checks = fresh ?? BASE_RED.checks;
  const sha = fresh ? BASE_NOW.sha : BASE_RED.sha;
  // The commits the red checks failed on: a push that fixed nothing is followed by runs failing on its commit.
  const redHead = [...new Set(checks.map((c) => c.sha).filter(Boolean))].sort().join(',') || sha;
  // One record per red spell (its since): a run's later passes read it, whatever head the red moves to.
  const id = ranId(BASE_FORMAT, BASE_RED.branch, BASE_RED.since ?? redHead);
  const now = Date.parse(PASS_AT);
  const spell = formatSpell(readBaseFormatRuns(STATE)[id] ?? null, redHead, now);
  const { ran } = spell;
  const red = checks.map((c) => `"${c.name}"`).join(', ');
  if (spell.hold || spell.after) {
    const mins = Math.max(0, Math.floor((now - Date.parse(ran.at)) / 60_000));
    const age = Number.isFinite(mins) ? `${mins} min ago` : 'at a time not recorded';
    // Still red on the commits it was red on, within FORMAT_HOLD_MS of the push: the runs of the pushed commit are to come.
    if (spell.hold) return { key, line: `desk ran ${ran.fixes?.join(' and ') ?? 'its fix'} on ${BASE_RED.branch} for ${red} and pushed ${String(ran.commit).slice(0, 12)} ${age} (${ran.at}): no repair ticket is admitted while the runs of that commit are to come, for up to ${FORMAT_HOLD_MS / 3_600_000} h from the push. Repair ticket ${key} is admitted if it is still red after them (undo: ${baseFormat.undo({ branch: BASE_RED.branch }, ran.commit)})` };
    const why = ran.redHead === redHead ? `no run of it has turned the red after ${FORMAT_HOLD_MS / 3_600_000} h (pushed ${age})` : 'still red';
    report.clears.push(`settle ${BASE_FORMAT}: ${BASE_RED.branch}: ${why} on ${red} after desk pushed ${String(ran.commit).slice(0, 12)}, so the repair goes on as before`);
    return null;
  }
  const cmds = (row) => { const v = E.configValues(row); return !v || E.isNone(v[0]) ? [] : v.map(E.parseCommandItem); };
  const st = { branch: BASE_RED.branch, sha, batchBase: E.batchBase(), checks, fresh: !!fresh,
    fixChecks: parseFixChecks(E.configValues('fix-checks')), commands: { format: cmds('format-cmd'), codegen: cmds('codegen-cmd') },
    push: BASE_PUSH, fixRunning: !!queue().base_fix?.running, gateRunning: queue().gate?.state === 'running', ran };
  const pre = baseFormat.preconditions(st);
  if (!pre.ok) {
    // A base none of whose red checks a fix is named for is not this verb's, and is said nowhere.
    if (st.branch === st.batchBase && fixesFor(st.checks, st.fixChecks.checks).fixes.length) report.clears.push(`settle ${BASE_FORMAT}: ${BASE_RED.branch}: not run: ${pre.why}`);
    return null;
  }
  const act = baseFormat.act(st);
  const what = `${act.fixes.join(' and ')} (${act.items.map((i) => (i.dir === '.' ? i.cmd : `${i.dir}: ${i.cmd}`)).join(', ')})`;
  if (mode !== 'on') {
    // Logged once per spell: the shadow record is no run, so turning the verb on runs it in this spell.
    if (!spell.logged) {
      report.clears.push(`settle (shadow) ${BASE_FORMAT}: ${BASE_RED.branch}: would run ${what} on it, red on ${red}, and push what it changes as a fast-forward`);
      writeBaseFormatRun(STATE, id, { at: PASS_AT, sha, redHead, outcome: 'shadow', fixes: act.fixes });
    }
    return null;
  }
  // Under the base-sync lock the pass's, the base gate's and the merge driver's syncs of the base take
  // (promotion-owner.mjs), so none of them runs git in the base worktree while the commands do. Each
  // command runs under run-for.mjs in a process group of its own, all of which is stopped when it ends
  // or runs out of time (`reap`), so nothing it started writes after the run is checked and put back,
  // or after the lock is given up. Its push starts a preview build, so it holds the base's unit of the
  // preview-build slot, as the pass's own sync does.
  // The git stop is held pending (base-quarantine.mjs holdPending) before the commands run, while the
  // state directory is still desk's alone: a run that keeps the stop from being written after it, or never
  // returns, leaves that one standing. It is taken off only once the run ends in no stop. A run that
  // throws is a stop: what it put back is unknown.
  let held = false;
  const locked = withBaseSyncLock(STATE, BASE_RED.branch, () => {
    const wt = ensureBaseWorktree({ main: MAIN, worktrees: WORKTREES, base: BASE_RED.branch, state: STATE });
    // A stop another batch set since this pass's start: a live pending one holds this run, unrecorded; a
    // full one ends the pass (below), so neither spends the spell's try as an `error`.
    if (wt.stopped) return stoppedOutcome(STATE, wt.why);
    if (!wt.ok) return { outcome: 'error', why: wt.why };
    const until = new Date(Date.now() + act.items.length * (BASE_FORMAT_RUN_MS + 120_000) + 15 * 60_000).toISOString();
    try { holdPending(STATE, { at: PASS_AT, branch: BASE_RED.branch, path: wt.path, until }); held = true; }
    catch (e) {
      // Another batch's run holds it, or a stop set since this pass began: nothing runs, and the next pass reads it.
      if (e.code === 'EEXIST') return stoppedOutcome(STATE, 'the repository\'s git stop is already held, by another format or codegen run or a stop');
      return { outcome: 'error', why: `the git stop could not be held before the run (${lastLine(e.message)}), so nothing ran` };
    }
    try {
      return runBaseFormat({ path: wt.path, base: BASE_RED.branch, sha, items: act.items, checks: checks.map((c) => c.name),
        slot: baseSyncSlot(BASE_RED.branch, slotOpts()),
        run: (it, env) => BL.runItem({ bin: BIN, root: wt.path, dir: it.dir, cmd: it.cmd, lock: 'nolock', prefix: E.commandPrefix(), env,
          runFor: BASE_FORMAT_RUN_MS, reap: true, timeout: BASE_FORMAT_RUN_MS + 60_000 }) });
    } catch (e) { return { outcome: 'stop', path: wt.path, left: [`the base worktree ${wt.path}`], why: `the run threw before it finished putting the repository back (${lastLine(e.message)})` }; }
  });
  // A lock not taken is withBaseSyncLock's { ok: false, why }: nothing ran.
  const r = locked?.outcome ? locked : { outcome: 'error', why: locked?.why ?? `the base-sync lock of ${BASE_RED.branch} was not taken` };
  if (held && r.outcome !== 'stop') {
    try { releasePending(STATE); }
    catch (e) { report.stalled.push(`git stop: the pending stop of ${BASE_RED.branch}'s ${what} run could not be taken off (${lastLine(e.message)}), so it holds as a stop once its time is up`); }
  }
  // A base that moved since the red read is read again next pass, at its new head; one whose preview-build
  // slot is taken runs nothing, and is tried again next pass. Neither is recorded as the spell's run.
  if (r.outcome === 'moved') return { key, line: `desk did not run ${what} on ${BASE_RED.branch}: ${r.why}, so the next pass reads it again before any repair ticket is admitted` };
  if (r.outcome === 'slot') return { key, line: `desk did not push ${what} on ${BASE_RED.branch} yet: ${r.why}, so the next pass tries it again before any repair ticket is admitted` };
  if (r.outcome === 'held') return { key, line: `desk did not run ${what} on ${BASE_RED.branch} yet: ${r.why}, so the next pass reads it again before any repair ticket is admitted` };
  // A full stop set since this pass began (another batch's run left one): the pass ends on it, nothing recorded.
  if (r.outcome === 'gitstop') endOnGitStop(r.rec, { status: 'error', said: `${BASE_RED.branch}: desk did not run ${what}, red on ${red}: ` });
  // A run that left something desk could not put back is the repository's git stop, kept until the person
  // clears it: every git call in any checkout of the repository would run what it left. The stop is saved
  // first; where it cannot be, the run's own record (outcome `stop`) holds in its place. The pass then
  // ends, running no further git.
  if (r.outcome === 'stop') {
    const rec = { at: PASS_AT, branch: BASE_RED.branch, path: r.path ?? null, why: `${what} on ${BASE_RED.branch} left ${(r.left ?? []).join(', ') || 'the repository'} not as before (${r.why})` };
    let unsaved = '';
    try { writeQuarantine(STATE, rec); } catch (e) { unsaved = `the stop file could not be written (${lastLine(e.message)}); `; }
    try { writeBaseFormatRun(STATE, id, { at: PASS_AT, sha, redHead, outcome: 'stop', fixes: act.fixes, why: rec.why }); }
    catch (e) { unsaved += `its run record could not be written either (${lastLine(e.message)}), so the next pass may not see the stop; `; }
    endOnGitStop(rec, { status: 'error', said: `${BASE_RED.branch}: desk ran ${what}, red on ${red}, and it left the repository not as before; ${unsaved}` });
  }
  writeBaseFormatRun(STATE, id, { at: PASS_AT, sha, redHead, outcome: r.outcome, fixes: act.fixes, ...(r.commit ? { commit: r.commit } : {}), ...(r.why ? { why: r.why } : {}) });
  if (r.outcome === 'pushed') {
    const undo = baseFormat.undo(st, r.commit);
    report.advanced.push(`${BASE_RED.branch}: settle ${BASE_FORMAT}: ran ${what} on it, red on ${red}, and pushed ${r.commit.slice(0, 12)} as a fast-forward (undo: ${undo})`);
    const decision = { question: `${BASE_RED.branch} is red only on ${red}: run ${act.fixes.join(' and ')} on it and push the result?`, options: [`run ${act.fixes.join(' and ')} and push`, 'admit a repair ticket'], chose: `run ${act.fixes.join(' and ')} and push`, category: 'engineering' };
    appendDecisions([{ ...decisionEntry({ decision, ticket: key, run: `settle:${PASS_AT}`, repo: GH_REPO, pr: null, at: PASS_AT, source: 'reconcile' }), rule: BASE_FORMAT }], STATE);
    return { key, line: `desk ran ${what} on ${BASE_RED.branch} and pushed ${r.commit.slice(0, 12)}: no repair ticket is admitted while the runs of that commit are to come. Repair ticket ${key} is admitted if it is still red after them (undo: ${undo})` };
  }
  if (r.outcome === 'rejected') return { key, line: `desk ran ${what} on ${BASE_RED.branch}, red on ${red}, and did not force its push: ${r.why}. Fix ${BASE_RED.branch} by hand, or leave it: the next pass admits repair ticket ${key} as before`, needs: true };
  report.clears.push(`settle ${BASE_FORMAT}: ${BASE_RED.branch}: ${r.outcome === 'unchanged' ? `${what} changed nothing` : r.why}, so the repair goes on as before`);
  return null;
}
// Whether repair `key` waits on the base's head (pass/repair-admit.mjs headWait), so none is admitted this
// pass: the red's line says why, after `why`, and its mark changes, so the wait and its end are each said.
// It is no live repair (`dead`): the red still goes to the person at BASE_RED_MS where the head settles nothing.
function headWaits(ctx, key, why = '') {
  const { state: STATE, dry: DRY, GH_REPO, BASE_RED, headRead } = ctx;
  const wait = headWait(BASE_RED, headRead(GH_REPO, BASE_RED.branch, STATE, DRY));
  if (!wait) return false;
  ctx.baseRedRepair = { key, first: `${why}${wait}`, dead: true };
  ctx.baseRedRepairMark = `${ctx.baseRedRepairMark} waiting`;
  return true;
}
// Past the cap on repairs of one failure (base-red.mjs redSignature), no further one starts for it: the
// person is asked once, on needs-you, naming what it blocks (every merge into the base), the failing
// suite and its FAIL lines, the repairs that merged and their PRs, what to do, and what desk does while
// it waits. Its text changes with the red's run (its URL and FAIL lines move on a rerun or a new failing
// push), so an ask is found again by what does not: a cap ask on needs-you for this base (isCapAsk) naming
// the same capped repairs is the one item, raised once until green takes it off (capAsksOf), whatever its
// run says now. The ask is also marked on the newest merged repair's row (cap_asked, with the spell it was
// asked in, cap_spell) where that row is still live to take it. -> the batch line.
function capRepairs(ctx, chain) {
  const { state: STATE, dry: DRY, qTry, E, BASE_RED, BASE_PUSH, CAP_ASK_STOP, isCapAsk, lastLine } = ctx;
  const repairs = chain.cap.map((m) => `${m.key}${m.result?.pr != null ? ` (PR #${m.result.pr})` : ''}`).join(', ');
  const jobs = failedOn(BASE_RED).map((j) => `"${j}"`).join(', ');
  const b = BASE_RED.branch;
  const files = [...new Set(BASE_RED.checks.flatMap((c) => c.files ?? []))];
  const lines = [...new Set(BASE_RED.checks.flatMap((c) => c.lines ?? []))];
  const runs = BASE_RED.checks.filter((c) => c.url).map((c) => `${c.name}: ${c.url}`);
  const failing = `${files.length ? `suite ${files.map((f) => `"${f}"`).join(', ')}` : 'no test file named in its log'}`
    + `${lines.length ? `, at ${lines.map((l) => `"${l}"`).join('; ')}` : ''}${runs.length ? ` (run ${runs.join(', ')})` : ''}`;
  const prs = chain.cap.map((m) => (m.result?.pr != null ? `PR #${m.result.pr}` : m.key)).join(' and ');
  const text = `${b} is still red on ${jobs} after ${chain.cap.length} repairs of that same failure merged within ${REPAIR_CAP_MS / 3600e3} hours (${repairs}), ${CAP_ASK_STOP}: `
    + `blocked: every merge into ${b}, as the merge driver merges nothing into it until it reads green. `
    + `Failing: ${failing}. `
    + `Recommended: read why ${prs} did not hold, then fix ${b} by hand with a PR into it, or requeue a repair once you know why it keeps failing. `
    + `Meanwhile desk holds every PR into ${b}${BASE_PUSH.ok ? ', starts a repair for any different failure' : ''}, and takes this item off once ${b} reads green.`;
  const newest = chain.cap.reduce((a, m) => (Date.parse(m.merged_at) > Date.parse(a.merged_at) ? m : a));
  let asked = '';
  const open = readAsks(E.repoStateOf(STATE)).find((a) => isCapAsk(String(a?.text ?? ''), b) && String(a.text).includes(` hours (${repairs}), ${CAP_ASK_STOP}: `));
  if (open || (newest.cap_asked != null && newest.cap_spell === BASE_RED.since)) asked = 'asked on needs-you';
  else if (DRY) asked = 'to be asked on needs-you (dry run)';
  else {
    try {
      const { id } = addAsk(E.repoStateOf(STATE), text);
      // A row archived since cannot take the mark; the ask found again by its repairs (above) keeps it one item.
      qTry(['set', newest.key, `cap_asked=${id}`, `cap_spell=${BASE_RED.since}`]);
      asked = 'asked on needs-you';
    } catch (e) { asked = `it could not be put on needs-you (${lastLine(e.message)})`; }
  }
  return `${chain.cap.length} repairs of ${BASE_RED.branch} merged within ${REPAIR_CAP_MS / 3600e3} hours (${repairs}) and it is still red on ${jobs}, failing as it did for them, so no further repair starts for that failure: ${asked}`;
}
// Why repair `t` has stalled now (pass/base-repair-stalled.mjs), by the fixes this pass can push, or null.
const stallOf = (ctx, t) => repairStall(t, Date.now(), (x) => willPushFix(ctx, x), (x) => redOnFix(ctx, x));
// The repair admitted, as before any rerun; `note` says why no rerun held it, where one was weighed.
// While an earlier spell's repair of this base is still open (being worked, parked included, or done with
// its PR still open) and has not stalled, no second one
// is admitted: this red is noted on that one instead (`red_again` on its row, and a line in its ticket
// file, which its worker reads), once per spell.
// Open: still being worked (parked included), or done with its PR neither merged nor closed. Where an
// earlier spell has more than one (its repair stalled and a second was admitted), the one not stalled.
// One kept for a flaky check fixes that check alone, so it holds back no repair of another failure (holdsRed).
function openRepair(ctx, key, qB) {
  const { E, BASE_RED } = ctx;
  const open = Object.values(qB.tickets).filter((x) => x.key !== key && E.isBaseRedKey(x.key, BASE_RED.branch) && holdsRed(x, BASE_RED)
    && (x.state !== 'done' || (x.result?.pr && !x.merged_at && !prClosed(x))));
  return (open.length > 1 ? open.find((x) => !stallOf(ctx, x)) : null) ?? open[0] ?? null;
}
// A dry run says so and writes nothing.
function noteOnOpen(ctx, open, key) {
  const { state: STATE, dry: DRY, q, BASE_RED } = ctx;
  const checks = BASE_RED.checks.map((c) => c.name).join(', ');
  if (!DRY && open.red_again?.key !== key) {
      const red = { key, at: BASE_RED.since, sha: BASE_RED.sha, checks: BASE_RED.checks.map((c) => ({ name: c.name, url: c.url ?? null })) };
      q('set', open.key, `red_again=${JSON.stringify(red)}`);
      try {
        appendFileSync(join(STATE, 'tickets', `${open.key}.md`), `\n${BASE_RED.branch} went red again since this ticket was made: ${BASE_RED.checks.map((c) => `${c.name}${c.url ? ` (run ${c.url})` : ''}`).join(', ')} at ${String(BASE_RED.sha).slice(0, 12)}, since ${BASE_RED.since}. Fix it with this repair; no second repair ticket is made while this one is open.\n`);
      } catch {}
  }
  ctx.baseRedRepair = { key: open.key, state: `${open.state}, the repair of an earlier red, so no second repair is admitted: this red (${checks}) is ${DRY ? 'to be noted on it (dry run)' : 'noted on it'}`,
    ...(stallOf(ctx, open) ? { dead: true } : {}) };
}
// An earlier spell's repair that stalled (replaceStalled) no longer holds this one back.
function admitBaseRepair(ctx, key, was, closed, qB, note, after = null) {
  const { qTry } = ctx;
  const open = openRepair(ctx, key, qB);
  if (open) {
    const r = replaceStalled(ctx, open, null);
    if (!r.admit) { if (r.live) noteOnOpen(ctx, open, key); return; }
    note = [`as ${open.key}, the repair of an earlier red, is ${r.admit} and no open PR fixes this one`, note].filter(Boolean).join(', ');
  }
  if (headWaits(ctx, key)) return;
  // Dropped first, so one that refuses leaves its round's files as they were.
  const dropped = closed && !isArchived(qB, key) ? qTry(['drop', key]) : { ok: true };
  if (!dropped.ok) ctx.baseRedRepair = { key, state: `done with its PR #${was.result.pr} closed unmerged, and could not be dropped to start again (${dropped.out.split('\n').pop()}): drop or requeue it, which needs-you offers`, needs: true, held: true };
  else admitRepairAs(ctx, key, note, after);
}
// Repair ticket `key` for this red written and admitted: the spell's own, one after a merged repair
// (`after`, base-red.mjs repairAfter), or a stalled one's second.
function admitRepairAs(ctx, key, note, after = null) {
  const { state: STATE, qTry, E, BASE_RED } = ctx;
  const red = { ...BASE_RED, repair_key: key };
  mkdirSync(join(STATE, 'tickets'), { recursive: true });
  mkdirSync(join(STATE, 'triage'), { recursive: true });
  writeFileSync(join(STATE, 'tickets', `${key}.md`), repairTicket(red, after));
  writeFileSync(join(STATE, 'triage', `${key}.json`), `${JSON.stringify(repairTriage(red), null, 2)}\n`);
  // A repair closed unmerged left its log under the same key, whose AUTOPILOT_DONE would keep this one
  // from spawning: moved aside, as a requeue does.
  E.rotateRound(key);
  const r = qTry(['admit', key, '--by', 'base-red']);
  // The failure it repairs, for the cap (repairAfter), and its failed runs, which it holds while parked (sameRun).
  if (r.ok) qTry(['set', key, ...repairFields(BASE_RED)]);
  ctx.baseRedRepair = r.ok ? { key, state: `admitted to start as a slot frees${note ? `, ${note}` : ''}` } : { off: `its repair ticket ${key} could not be admitted (${r.out.split('\n').pop()})`, needs: true };
}
// A repair paused or dead (pass/base-repair-stalled.mjs): an open PR that fixes the red is followed in its
// place, its ticket let in by the merge driver (base-red.mjs FOLLOW_FILE, written for this spell only), and
// with none `{ admit: why }` is returned for the caller to admit another repair. Every other answer sets
// this red's line here, and `{ live }` leaves it to the caller. A dry run writes nothing.
function replaceStalled(ctx, repair, second) {
  const { state: STATE, dry: DRY, BASE_RED } = ctx;
  const d = stalledRepair({ repair, second, red: BASE_RED, now: Date.now(), openPrs: () => readOpenPrs(ctx), contains: (head) => redIn(ctx, head),
    unpushed: (t) => willPushFix(ctx, t), redOnFix: (t) => redOnFix(ctx, t), prClosed: closedForGood, state: STATE });
  if (!DRY) writeFollow(ctx, d.follow ? { repair_key: BASE_RED.repair_key, pr: d.follow.number, key: d.follow.key ?? null } : null);
  const checks = BASE_RED.checks.map((c) => c.name).join(', ');
  if (d.live && second) ctx.baseRedRepair = { key: second.key, state: `${second.state}, the second repair of this red, admitted when ${repair.key} stalled` };
  else if (d.exhausted) {
    ctx.baseRedRepair = { key: second.key, state: `${d.exhausted}, the second repair of this red after ${repair.key} stalled, so no third starts: requeue one of them, or fix ${BASE_RED.branch} by hand`, needs: true, held: true };
  } else if (d.follow) {
    const p = d.follow;
    ctx.baseRedRepair = { key: repair.key, state: `${d.why}, so open PR #${p.number}${p.key ? ` (${p.key})` : ''} is followed in its place: it passes ${checks} on a head holding ${String(BASE_RED.sha).slice(0, 12)}, so no second repair starts${p.key ? ', and the merge driver lets it in' : '; it is not a batch PR, so it merges outside the batch'}`, held: true };
  } else if (d.unread) ctx.baseRedRepair = { key: repair.key, state: `${d.why}, and ${d.unread}, so no second repair starts until a later pass reads it`, dead: true, held: true };
  return d;
}
// Whether repair `t`'s PR closed unmerged for good: not closed by the pass to reopen it for its CI.
function closedForGood(t) { return !owesReopen(t) && prClosed(t); }
function writeFollow(ctx, rec) {
  const path = join(ctx.state, FOLLOW_FILE);
  try {
    if (rec) writeFileSync(path, `${JSON.stringify(rec)}\n`);
    else if (existsSync(path)) unlinkSync(path);
  } catch {}
}
// The open PRs into the red base, each with the queue ticket whose PR it is, or null where unread. A repair is
// admitted or a PR followed on them, so they are read live.
function readOpenPrs(ctx) {
  const { queue, readOrThrow, DEFAULT_BRANCH, LIVE } = ctx;
  let list = null;
  try { list = PRR.openPrsNow(DEFAULT_BRANCH, { ...LIVE, read: (what, args, o) => readOrThrow(what, 'gh', args, o) }); } catch { /* unread */ }
  if (!Array.isArray(list)) return null;
  const tickets = Object.values(queue().tickets);
  const keyOf = (n) => tickets.find((t) => String(t.result?.pr ?? t.draft_pr ?? '') === String(n))?.key ?? null;
  return list.map((p) => ({ number: p.number, head: p.headRefOid, checks: p.statusCheckRollup ?? [], key: keyOf(p.number), branch: p.headRefName, body: p.body, url: p.url, author: p.author?.login }));
}
// PR `pr` as gh reads it now: { state, mergedAt, mergeCommit }, or null unread.
function prStateNow(ctx, pr) {
  const r = ctx.shOut('gh', ['pr', 'view', String(pr), '--repo', ctx.GH_REPO, '--json', 'state,mergedAt,mergeCommit'], { fresh: true });
  try { const v = r.ok ? JSON.parse(r.out) : null; return v?.state ? { state: String(v.state).toUpperCase(), mergedAt: v.mergedAt || null, mergeCommit: v.mergeCommit?.oid ?? null } : null; } catch { return null; }
}
// Whether closeNeedlessRepairs pushes repair `t`'s committed fix this pass: it has one to push, and none of
// pushDraft's own checks refuses it, so a fix that can never go (a dirty worktree, a row not granted, a push
// already refused at this head) leaves the repair stalled rather than holding the base.
function willPushFix(ctx, t) {
  const { dry: DRY, repairScope, ownFixTree, pushRowsDenied, dirtyTree, branchHead } = ctx;
  if (DRY || !unpushedRepair(t, repairScope())) return false;
  const wt = ownFixTree(t);
  if (!wt || pushRowsDenied().length || dirtyTree(wt)) return false;
  return !t.push_refused || t.push_refused !== branchHead(wt, t.branch);
}
// Whether `sha` is in `head`'s history: GitHub's compare of the two reads `head` ahead of it, or the same.
// Null where it could not be read. Kept for the pass (ctx.historyReads), a commit's history being fixed once read.
function inHistory(ctx, sha, head) {
  return (ctx.historyReads ??= memo())(`${sha}...${head}`, () => {
    const r = ctx.shOut('gh', ['api', `repos/${ctx.GH_REPO}/compare/${sha}...${head}`, '--jq', '.status']);
    return r.ok ? ['ahead', 'identical'].includes(r.out.trim()) : null;
  });
}
function redIn(ctx, head) { return inHistory(ctx, ctx.BASE_RED.sha, head); }
// Whether a red check of the live red failed on a commit holding repair `t`'s fix: the base commit it was
// closed as superseded on (closed_tip) in the history of the commit that check's failing run is on. With
// no closed_tip, or a history that could not be read, it has not: the repair holds the red as before.
function redOnFix(ctx, t) {
  const tip = t?.closed_tip;
  return !!tip && (ctx.BASE_RED?.checks ?? []).some((c) => c?.sha && inHistory(ctx, tip, c.sha) === true);
}

// A git command in the main checkout.
export const mainGit = (ctx, args) => ctx.shOut('git', ['-C', ctx.main, ...args]);
const REPAIR_HANDLERS = (ctx) => {
  const { facts: FACTS, report, queue, q, shOut, GH_REPO, PHASE_HANDLERS, CLEARS_HANDLERS, ownFixTree, pushRepairFix } = ctx;
  return {
    ...PHASE_HANDLERS,
    superseded: (a, s) => supersededRead(ctx, s.tickets[a.key], (pr) => prStateNow(ctx, pr)),
    'own-fix': (a, s) => !!ownFixTree(s.tickets[a.key]),
    'flaky-ticket': (a) => noteFlakyTicket(ctx, a),
    'flaky-pr': (a) => noteFlakyPr(ctx, a),
    'pr-close': (a) => FACTS.write('close', a, () => shOut('gh', ['pr', 'close', a.pr, '--repo', GH_REPO, '--comment', a.comment])),
    'pr-state': (a) => prStateNow(ctx, a.pr),
    merged: (a) => { const before = report.failed.length; q('merged', a.key, ...(a.at ? [a.at] : []), '--pr', a.pr); return report.failed.length === before; },
    // The row as it is now: the step may have marked it flaky just before.
    'push-fix': (a) => pushRepairFix(queue().tickets[a.key]),
    write: CLEARS_HANDLERS.write,
    'drop-worktree': CLEARS_HANDLERS['drop-worktree'],
  };
};
// Before any spawn: a repair the base no longer needs (pass/repair-reads.mjs supersededRead) is closed and
// recorded done by the PR that fixed the base. One whose red run passed on a rerun is kept, to fix that.
export function closeNeedlessRepairs(ctx) {
  const { dry: DRY, report, queue, DEFAULT_BRANCH, repairScope } = ctx;
  runSteps({
    name: 'red-base repairs done elsewhere',
    snapshot: () => ({ tickets: queue().tickets, base: DEFAULT_BRANCH, dry: DRY, now: Date.now(), ...repairScope() }),
    decide: decideSupersededRepairs,
    handlers: REPAIR_HANDLERS(ctx),
    report,
  });
}
