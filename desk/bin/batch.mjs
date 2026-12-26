#!/usr/bin/env node
// A repo's feature batch: started for an epic on its feature branch, discarded when its plan is
// declined, and archived under `batches/.done/` once its work is promoted or abandoned. A repo runs one
// feature batch per epic, each on its own branch, beside the standing batch.
//   node batch.mjs start <EPIC> <branch>   a batch named <EPIC> in batches/<EPIC>/, its epic and base set,
//                                          not handed to the supervisor; refused on a base no §4
//                                          Required check's workflow runs on (gate.mjs admissionRefusal);
//                                          --no-epic sets no epic: a batch named after its branch for
//                                          tickets admitted onto it one by one (intake.mjs admit --base)
//   node batch.mjs discard <EPIC>          removes a batch no ticket has started in and the supervisor does
//                                          not run: its queue and state folders, and its branch from origin
//                                          when that holds no commit the default branch lacks (never the
//                                          branch of a batch with no epic, which was there before it);
//                                          --keep-triage keeps its state's triage/ records; on a slot
//                                          holding only those, removes them
//   node batch.mjs archive <EPIC>          the supervisor's archive check, once, now
// Every refusal exits 11 (show the person) and changes nothing.
//
// The supervisor runs the archive check for each named batch on every tick. A batch is archived once
// its last promotion PR is merged, or its promotion PR is closed, no ticket runs, no ticket PR is open, and no pass, merge driver
// or queue write holds it. A batch with no open promotion PR is archived the same way once its base on
// origin holds no commit the default branch lacks, no ticket runs or waits to run (queued, triaged or
// parked), and it started EMPTY_BASE_DAYS ago or more. A merge driver still running then has nothing left to merge, so the check
// stops it, and a later tick archives the batch once it has exited; one that has work again before then (a
// ticket running or waiting to run, a ticket PR open) loses that stop, so the repo's driver covers it again. A ticket PR still open then is the person's to merge or close, never desk's:
// it goes to the check-in digest, handed on as kind `archive` until it is merged or closed. A ticket left
// in the batch, not done and not running, is moved to the standing batch first when a merged last
// promotion leaves it ready to run, and otherwise parked and handed on the same way, holding the
// archive until it is moved or dropped.
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, realpathSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { capacityHold, readQueue, EXIT, crashShowsPerson, describeCrash, LEFT_PREFIX, leftPark, promotedAt, sliceMerged, ticketFinished, epicBatch } from './batch-state.mjs';
import { blockersOf } from './queue-states.mjs';
import { listBatches, onlyKeptTriage, finished, prState, prMergedAt, prMergeCommit, lastPromotion, lastPromotionRecorded, recordedPromotion, recordedState, ticketPrOpen, orchestratorHolder, supervisorHolder, batchEnv } from './batches.mjs';
import { readHanded, handItems, dropHanded } from './decider.mjs';
import { admissionRefusal, workflowsCache } from './gate.mjs';
import { followOnPending, postMergeUnmade } from './harvest.mjs';
import { auditsIn } from './levers-audit.mjs';
import { readRecords as readPreviewDbs } from './preview-db.mjs';
import { finishedCloud, handOver, readArchived, readPending } from './cloud-worker.mjs';
import { readArchive } from './queue-store.mjs';
import { landedUnrecorded, lastMergedAt, wakeUnblocked } from './unblock-wake.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DONE_DIR = '.done';

class BatchRefusal extends Error {}
const refuse = (msg) => { throw new BatchRefusal(msg); };

const git = (args) => execFileSync('git', ['-C', E.repoRoot(), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const firstLine = (e) => String(e?.stderr || e?.message || e).split('\n').map((l) => l.trim()).find(Boolean) ?? '';
const defaultBranch = () => E.configValue('default-branch') || 'main';
const onOrigin = (branch) => git(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]) !== '';

const named = (slug, epic) => listBatches(slug).find((b) => b.name === epic);
const checkName = (epic) => {
  if (!epic || !E.SAFE_ID.test(epic) || epic.includes('..')) refuse(`"${epic ?? ''}" is not a batch name (an epic key: letters, digits, . _ - only)`);
};

// The queue.mjs commands a start runs, in the new batch only.
function queueCmd(epic, args) {
  const env = { ...process.env, DESK_BATCH: epic };
  for (const k of ['DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_DEFAULT_BRANCH']) delete env[k];
  const r = spawnSync(process.execPath, [join(HERE, 'queue.mjs'), ...args], { env, encoding: 'utf8' });
  return r.status === 0 ? null : `${r.stderr}${r.stdout}`.trim().replace(/^queue: /, '');
}

// -> lines saying what was made. The base's other rules (a valid name, never a production branch, on
// origin) are queue.mjs set-batch base='s; it clears the default branch rather than refusing it.
function start(epic, branch, { noEpic = false } = {}, slug = E.repoSlug()) {
  checkName(epic);
  if (!branch) refuse(`no batch started for ${epic}: no branch was given`);
  if (branch === defaultBranch()) refuse(`no batch started for ${epic}: ${branch} is the default branch, and a feature batch runs on the epic's own branch`);
  const all = listBatches(slug);
  const own = E.batchPaths(slug, epic);
  if (all.some((b) => b.name === epic) || existsSync(own.queue)) refuse(`batch ${epic} already exists (${own.queue}): no second batch started for it`);
  // The standing batch counts too: an older one may still run on a feature branch (move-batch.mjs).
  for (const b of all.filter((x) => x.name || existsSync(x.queue))) {
    let q;
    try { q = readQueue(b.queue); } catch (e) { refuse(`no batch started for ${epic}: ${b.name ? `batch ${b.name}'s` : 'the standing batch\'s'} queue cannot be read, so it may be live on ${branch} (${describeCrash(e)})`); }
    if (q.base === branch && !finished(q)) refuse(`no batch started for ${epic}: ${b.name ? `feature batch ${b.name}` : 'the standing batch'} is live on ${branch}, and each feature batch runs on its own branch`);
  }
  // A base no §4 Required check's workflow runs on: every child PR into it would wait for good.
  // Unread config or repo: nothing to check, as an unread workflow refuses nothing.
  let required = [], repo = null;
  try { required = [].concat(E.configValues('required-checks') ?? []).filter((c) => c && !E.isNone(c)); if (required.length) repo = E.ghRepo(); } catch { /* unread */ }
  const never = admissionRefusal(branch, { required, defaultBranch: defaultBranch(), repo, cache: workflowsCache(E.cacheDir) });
  if (never) refuse(`no batch started for ${epic}: ${never}`);
  const failed = queueCmd(epic, ['init', epic]);
  if (failed) throw new Error(`queue.mjs init ${epic} failed: ${failed}`);
  const why = queueCmd(epic, ['set-batch', ...(noEpic ? [] : [`epic=${epic}`]), `base=${branch}`, `started_at=${new Date().toISOString()}`]);
  if (why) {
    rmSync(dirname(own.queue), { recursive: true, force: true });
    rmSync(own.state, { recursive: true, force: true });
    refuse(`no batch started for ${epic}: ${why}`);
  }
  return [`batch ${epic} started on ${branch}: ${own.queue}. It is not handed to the supervisor until Stage 4 runs queue.mjs --batch ${epic} set-batch supervised=true`];
}

// A ticket some worker has begun and not finished: spawned, past triage, or with a PR, and not done
// with that PR merged or closed (a finished ticket, a base-red repair say, leaves nothing to lose).
const startedTicket = (t) => !ticketFinished(t) && (t.spawned_at != null || ['running', 'done', 'failed'].includes(t.state) || t.result?.pr != null);

// -> lines saying what was removed and what became of the branch. With `keepTriage`, the state folder's
// triage/ records stay, so the epic's next start triages only the children that have none.
function discard(epic, { keepTriage = false } = {}, slug = E.repoSlug()) {
  checkName(epic);
  const b = named(slug, epic);
  if (!b) {
    const left = E.batchPaths(slug, epic);
    if (!onlyKeptTriage(left)) refuse(`no batch ${epic} in this repo: nothing removed`);
    rmSync(left.state, { recursive: true, force: true });
    return [`batch ${epic} had only the triage records an earlier start kept: removed ${left.state}`];
  }
  let q;
  try { q = readQueue(b.queue); } catch (e) { refuse(`batch ${epic}'s queue cannot be read, so whether a ticket started cannot be told: nothing removed (${describeCrash(e)})`); }
  if (q.supervised === true) refuse(`batch ${epic} is handed to the supervisor: nothing removed. A batch it runs is archived once its work is promoted or abandoned`);
  const begun = Object.values(q.tickets ?? {}).filter(startedTicket).map((t) => t.key);
  if (begun.length) refuse(`batch ${epic} has started tickets (${begun.join(', ')}): nothing removed`);
  rmSync(dirname(b.queue), { recursive: true, force: true });
  const triage = join(b.state, 'triage');
  const kept = keepTriage && existsSync(triage);
  if (kept) for (const f of readdirSync(b.state)) { if (f !== 'triage') rmSync(join(b.state, f), { recursive: true, force: true }); }
  else rmSync(b.state, { recursive: true, force: true });
  const lines = [`batch ${epic} discarded: removed ${dirname(b.queue)} and ${kept ? `everything in ${b.state} but its triage records, which its next start reuses` : b.state}`];
  // A batch with no epic (start --no-epic) was started on a branch that was already there: the person's,
  // which other PRs may target, so it is never deleted with the batch.
  if (q.base) lines.push(q.epic ? branchFate(q.base) : `${q.base} left on origin: batch ${epic} names no epic, so the branch was there before it`);
  return lines;
}

// How many commits origin's `base` holds that the default branch lacks, both fetched first. Throws when
// either cannot be read.
function aheadOf(base) {
  const def = defaultBranch();
  git(['fetch', '-q', 'origin', `+refs/heads/${def}:refs/remotes/origin/${def}`, `+refs/heads/${base}:refs/remotes/origin/${base}`]);
  return Number(git(['rev-list', '--count', `origin/${def}..origin/${base}`]));
}
// The same, or null when it cannot be read.
const commitsAhead = (base) => { try { return aheadOf(base); } catch { return null; } };

// Deletes a discarded batch's branch from origin when the default branch already has all of it.
function branchFate(base) {
  const def = defaultBranch();
  try {
    if (!onOrigin(base)) return `${base} is not on origin: nothing to delete`;
    const ahead = aheadOf(base);
    if (ahead > 0) return `${base} kept on origin: it has ${ahead} commit(s) that are not on ${def}, so deleting it could lose work. Delete it by hand once it can go (git push origin --delete ${base})`;
    const grant = E.permission('git-push');
    if (grant !== 'yes') return `${base} kept on origin: it has no commits that are not on ${def}, but config §3 git-push is "${grant}". Delete it by hand (git push origin --delete ${base})`;
    git(['push', '-q', 'origin', '--delete', base]);
    return `${base} deleted from origin: it had no commits that are not on ${def}`;
  } catch (e) {
    return `${base} kept on origin: it could not be checked or deleted (${firstLine(e)})`;
  }
}

// What still holds a batch's folders: a pass, the supervisor's own run of it, its merge driver, or a
// queue write. A holder that has exited holds nothing.
function holder(b) {
  const pass = orchestratorHolder(b.state);
  if (pass) return `a pass (pid ${pass})`;
  const sup = supervisorHolder(b.state);
  if (sup) return `a supervisor run (pid ${sup})`;
  if (E.mergeDriverHolder(b.state)) return 'its merge driver';
  if (existsSync(`${b.queue}.lock`)) return 'a queue write';
  // A blind audit its pass spawned reads its log and exit record from the batch's folder until a pass
  // records it (levers-audit.mjs auditsIn).
  const audits = auditsIn(E.repoSlug(), b.state);
  if (!audits) return 'the repo\'s audit queue, which does not read';
  if (audits.length) return `the blind audit of ${audits.map((i) => i.ticket).join(', ')}, not yet recorded`;
  return null;
}

// `dir` moved into its parent's .done/ folder, under its own name, or that name and a time when an
// earlier batch of the same name was archived there. -> the new path, or null when there was no folder.
function moveDone(dir, at) {
  if (!existsSync(dir)) return null;
  const done = join(dirname(dir), DONE_DIR);
  mkdirSync(done, { recursive: true });
  let to = join(done, basename(dir));
  if (existsSync(to)) to = `${to}.${at.toISOString().replace(/[:.]/g, '-')}`;
  renameSync(dir, to);
  return to;
}

// The archive check for one named batch {name, queue, state}. -> {archived, lines, log}: `lines` go in
// the batch's own log, `log` in the standing batch's, since an archived batch's own log moves with it.
// `stopped` is set when the check told the batch's merge driver to stop, and the batch waits for it to exit.
export function archiveCheck(b, { commit = prMergeCommit, ...io } = {}) {
  if (!b?.name) return { archived: false, lines: [], log: [] };
  const owed = commitOwed(b);
  const r = checkArchive(b, { commit, ...io });
  // A merge recorded on an earlier tick with no commit: read for the batch that stays, where
  // batch-state.mjs promotionPr finds it. Unread, the next tick asks again.
  const oid = owed != null && !r.archived ? commit(owed) : null;
  if (oid) queueIn(b, ['set-batch', '--if-promotion-pr', String(owed), `promotion_commits.${owed}=${oid}`]);
  return r;
}
function checkArchive(b, { commit, state = prState, mergedAt = prMergedAt, now = new Date(), move = moveToStanding, park = parkIn, mark = markIn, stop = (pid) => process.kill(pid, 'SIGTERM'), ahead = commitsAhead, wake = wakeRepoDriver, record = recordIn }) {
  const none = { archived: false, lines: [], log: [] };
  let q;
  try { q = readQueue(b.queue); } catch { return none; /* the tick says the queue is unreadable */ }
  // A PR the queue records as merged or closed is not read again.
  const p = q.promotion?.pr;
  const rp = recordedPromotion(q);
  const ps = p == null ? null : rp ? 'MERGED' : state(p);
  const pAt = () => rp?.mergedAt ?? mergedAt(p);
  const prOpen = (t) => ticketPrOpen(t, state);
  const rows = Object.values(q.tickets ?? {});
  // Left behind: not done, not running, never merged. A ticket admitted after the last promotion
  // merged is one; a pass that saw that merge recorded it as the last (lastPromotionRecorded).
  const left = rows.filter((t) => !['done', 'running'].includes(t.state) && !t.merged_at);
  const kept = rows.filter((t) => !left.includes(t));
  // A merged promotion ends the batch only when it was the last slice, as pass/promotion-pr.mjs nextPromotion
  // decides; an earlier merged slice is followed by the next one. It is decided here too, since no
  // pass runs for a batch that went idle before its last promotion merged.
  // Recorded as the last: a pass recorded it so, or it is an epic batch's epic PR, recorded merged, with
  // no child still to run (one would open the next epic PR). Then a ticket finished with nothing merged
  // (no PR of its own, or its PR recorded closed) has nothing left to promote, and does not keep the
  // batch. A reworked ticket counts by its latest merge (merge.at), which must precede the promotion too.
  const recordedLast = lastPromotionRecorded(q) || (epicBatch(q) && !!q.promotion?.merged_at && !left.length);
  const unmerged = (t) => t.state === 'done' && !t.merged_at && (t.result?.pr == null ? !t.done_by : recordedState(t) === 'CLOSED');
  const latest = (t) => ({ merged_at: lastMergedAt(t) });
  const last = ps === 'MERGED' && (lastPromotion(q.tickets, pAt())
    || (recordedLast && lastPromotion(kept.filter((t) => !unmerged(t)).map(latest), pAt())));
  const shut = last || ps === 'CLOSED';
  // A batch with no promotion PR, or only an earlier merged slice, also ends once its base holds
  // nothing to promote (emptyBase). An unread promotion PR keeps it.
  const empty = !shut && (p == null || ps === 'MERGED') && emptyBase(b, q, rows, { prOpen, now, ahead });
  const def = defaultBranch();
  const whose = shut ? `promotion PR #${p} is ${ps.toLowerCase()}` : `base ${q.base} has no commit ${def} lacks`;
  // Only open ticket PRs of a shut promotion stay handed on: one merged or closed since goes.
  const openPrs = shut ? rows.filter(prOpen) : [];
  const items = openPrs.map((t) => ({ item: { id: `archive:${b.name}:${t.key}:${t.result.pr}`, ticket: t.key, kind: 'archive',
    text: `PR #${t.result.pr} into ${q.base ?? 'the feature branch'} is still open, and batch ${b.name}'s promotion PR #${p} is ${ps.toLowerCase()}: merge or close it, and the batch is archived once no ticket PR is open` },
  why: 'desk never closes an epic\'s ticket PRs', pr: t.result.pr }));
  // A left-behind ticket's item stays while the ticket is still in the batch.
  const leftId = (t) => `archive:${b.name}:${t.key}:left`;
  const lines = dropArchiveItems(b.state, new Set([...items.map((i) => i.item.id), ...left.map(leftId)]));
  const running = rows.some((t) => t.state === 'running');
  // A merge nothing recorded (a person merged it while the batch was idle) is recorded here, which wakes
  // what is held behind the epic and the children it carried (unblock-wake.mjs): an idle batch gets no pass,
  // and the archive may wait days on a parked child or a follow-on step. An epic PR's, or a feature batch's
  // last, is recorded as the merge driver or a pass records it; any other slice as `promotion.landed` alone,
  // since a pass still opens the next. A live pass records its own.
  const slice = !epicBatch(q) && !(last && !running);
  let recorded = !!rp || String(q.promotion?.landed?.pr) === String(p);
  let written = q; // the queue with that record in it, which the wake at the archive reads
  if (ps === 'MERGED' && !rp && !(slice && recorded) && !orchestratorHolder(b.state)) {
    const at = pAt();
    if (at && !record(b, q, at, slice ? { slice } : { oid: commit(p) })) {
      recorded = true;
      try { written = readQueue(b.queue); } catch { /* as read above */ }
    }
  }
  if (!(shut || empty) || running) {
    // An unread promotion PR says nothing either way, so the mark keeps its time.
    if (p == null || ps != null) markReady(b.state, false, now);
    // A batch with work again keeps no stop told for its archive (liftStop). Only work read for certain
    // lifts it: a read that failed (an unread PR, git) keeps it, so a flaky read never lifts a stop the
    // next tick tells again, stopping the repo's driver each time. A running ticket is work whatever the
    // promotion reads; anything else counts only once the promotion read for certain, and a ticket the
    // archive parked (leftPark) never waits to run here.
    const promotionRead = p == null || (ps != null && (ps !== 'MERGED' || pAt() != null));
    lines.push(...liftStop(b, () => {
      const at = (s) => rows.filter((t) => t.state === s && !leftPark(t)).map((t) => t.key);
      if (at('running').length) return `${at('running').join(', ')} runs in it`;
      if (!promotionRead) return null;
      const waiting = WAITING.filter((s) => s !== 'running').flatMap(at);
      if (waiting.length) return `${waiting.join(', ')} waits to run in it`;
      if (ps === 'OPEN') return `its promotion PR #${p} is open`;
      const open = rows.filter((t) => t.result?.pr != null && !recordedState(t) && state(t.result.pr) === 'OPEN').map((t) => `#${t.result.pr}`);
      return open.length ? `ticket PR${open.length === 1 ? '' : 's'} ${open.join(', ')} open in it` : null;
    }, wake));
    return { ...none, lines };
  }
  if (items.length) {
    markReady(b.state, false, now);
    lines.push(...liftStop(b, () => {
      const open = items.filter((i) => state(i.pr) === 'OPEN').map((i) => `#${i.pr}`);
      return open.length ? `ticket PR${open.length === 1 ? '' : 's'} ${open.join(', ')} open in it` : null;
    }, wake));
    const added = existsSync(b.state) ? handItems(b.state, items, now) : [];
    if (added.length) lines.push(`archive: batch ${b.name} waits on ${added.map((x) => `${x.item.ticket} (PR #${x.pr})`).join(', ')}, handed to the digest`);
    return { ...none, lines };
  }
  // A merged ticket whose follow-on steps the person has not run keeps a batch its last promotion took
  // to the default branch: needs-you held them until now (needs-you.mjs outAt) and reads no archived
  // batch, so archiving would drop them unseen. Each is stamped with the promotion merge that took it
  // out, which needs-you lists it from, and the batch is archived, below, once every one is done.
  const follows = last || empty ? rows.filter(followOnPending) : [];
  // So does one whose review's post-merge criteria a pass has not made follow-on steps yet: the batch
  // is not idle while one is owed (batch-state.mjs batchIdle), so a pass adds them, and they are stamped
  // above on a later tick.
  const owedSteps = last || empty ? rows.filter(postMergeUnmade) : [];
  // And one whose Done move the merge driver held: only this batch's pass makes it (pass/done-when.mjs).
  const owedDone = last || empty ? rows.filter((t) => t.done_when === 'due') : [];
  const stamped = [];
  for (const t of follows.filter((x) => !x.promoted_at)) {
    const r = mark(b, t.key, `promoted_at=${promotedAt(q, t) ?? pAt() ?? now.toISOString()}`);
    if (r) lines.push(`archive: ${t.key} in batch ${b.name} could not be marked promoted (${r}), so needs-you does not list its follow-on steps yet; the next tick tries again`);
    else stamped.push(t.key);
  }
  if (stamped.length) lines.push(`archive: batch ${b.name} waits on the follow-on steps of ${stamped.join(', ')}, which needs-you now lists; it is archived once each is done`);
  // A preview database a worker made (preview-db.mjs) is deleted only by this batch's pass, from the
  // record in its state folder: archiving would move the record where no pass reads it, and the
  // database branch and its preview override would be left. The batch is not idle while one is left,
  // so its pass runs and deletes it, and the batch is archived on a later tick.
  const dbs = readPreviewDbs(b.state);
  const dbsText = `its pass to delete preview database${dbs.length > 1 ? 's' : ''} ${dbs.map((d) => `${d.db} (PR #${d.pr})`).join(', ')}`;
  const doneText = `its pass to move ${owedDone.map((t) => t.key).join(', ')} to Done`;
  // A left-behind ticket ready to run moves to the standing batch, below; any other stays until the person moves or drops it.
  const ready = (t) => ['triaged', 'queued'].includes(t.state) && !blockersOf(t).length && !t.held_outside;
  const stuck = left.filter((t) => ps === 'CLOSED' || !ready(t));
  const steps = [...new Set([...follows, ...owedSteps])];
  const waits = [
    ...(stuck.length ? [`${stuck.map((t) => t.key).join(', ')}, left in it`] : []),
    ...(steps.length ? [`the follow-on steps of ${steps.map((t) => t.key).join(', ')}`] : []),
    ...(owedDone.length ? [doneText] : []),
    ...(dbs.length ? [dbsText] : []),
  ];
  // promises.mjs's batch-archive row reads the mark as an archive due within its window, so a batch that
  // still waits on something, which can take days, has none. A holder that exits by itself leaves it.
  markReady(b.state, !waits.length, now);
  const progress = `archive: batch ${b.name} ${waits.length ? `waits on ${waits.join(' and ')}` : 'is ready to archive'}`;
  const busy = holder(b);
  // A shut batch leaves its merge driver nothing to merge, so it is stopped; a driver mid-merge finishes
  // that merge first. The archive waits for the lock to go, on a later tick.
  const driver = busy === 'its merge driver' ? E.mergeDriverHolder(b.state) : null;
  if (typeof driver === 'number') {
    const told = readStopped(b.state);
    if (told?.pid === driver) return { ...none, stopped: true, lines: [...lines, `${progress}; its merge driver (pid ${driver}) was told to stop at ${told.at} and has not exited yet, so the next tick tries again`] };
    try { stop(driver); } catch (e) {
      if (e.code !== 'ESRCH') return { ...none, lines: [...lines, `${progress}, but its merge driver (pid ${driver}) could not be stopped (${e.code ?? e.message}); the next tick tries again`] };
    }
    writeFileSync(join(b.state, STOPPED), `${JSON.stringify({ pid: driver, at: now.toISOString() })}\n`);
    return { ...none, stopped: true, lines: [...lines, `${progress}: its merge driver (pid ${driver}) has nothing left to merge, so it was told to stop; the batch is archived once ${waits.length ? 'nothing is left to wait for' : 'it has exited'}`] };
  }
  if (busy) return { ...none, lines: [...lines, `${progress}, but ${busy} holds it; the next tick tries again`] };
  // A left-behind ticket must not run here again. After the last promotion merged, one ready to run moves
  // to the standing batch. Any other is the person's: after a closed promotion (the epic abandoned), a
  // park the move would not carry over (queue.mjs transfer re-admits from the triage record), a hold
  // (transfer carries its Jira blockers but leaves this batch's own holds behind and refuses the
  // person's, so whether it moves is theirs to say), or a refused move. One held for capacity moves with its
  // hold, and stays on it where the move is refused, as no pass starts it. Each other is parked under the archive's own question as it is handed, its earlier park
  // kept in the text: a pass releases a hold, a clears-when or a recommended take with no person, and
  // would start it in the finished batch.
  const moved = [];
  const stay = [];
  for (const t of left) {
    const by = blockersOf(t);
    const why = ps === 'CLOSED' ? `batch ${b.name}'s promotion PR #${p} was closed, so its epic may be abandoned`
      : !ready(t) && !capacityHold(t) ? `it is ${t.state}${t.held_outside ? `, held behind ${String(t.held_outside).split('|').join(', ')} outside every batch, so whether it moves with its hold is the person's call` : by.length ? `, held behind ${by.join(', ')}, so whether it moves with its hold is the person's call` : ', which a move would not carry over'}`
        : move(b, t.key);
    if (why) stay.push({ t, why }); else moved.push(t.key);
  }
  const movedText = moved.length ? `moved ${moved.join(', ')} to the standing batch, ` : '';
  if (stay.length) {
    // batch-state.mjs leftPark reads LEFT_PREFIX, so requeue, clears-when, the decider and a pass leave it to the person.
    const leftPrefix = shut ? `${LEFT_PREFIX}${b.name} after its promotion PR #${p} ` : `${LEFT_PREFIX}${b.name} after its base ${q.base} `;
    for (const { t, why } of stay) {
      const was = String(t.park?.question ?? '');
      if (!['triaged', 'queued', 'parked'].includes(t.state) || capacityHold(t) || was.startsWith(leftPrefix)) continue;
      const r = park(b, t.key, `${leftPrefix}${shut ? ps.toLowerCase() : `held no commit ${def} lacks`}, and not moved to the standing batch (${why})${was ? `; it was parked: ${was}` : ''}`);
      if (r) lines.push(`archive: ${t.key} in batch ${b.name} could not be parked (${r}): a pass may start it`);
    }
    const handed = stay.map(({ t, why }) => ({ item: { id: leftId(t), ticket: t.key, kind: 'archive',
      text: `${t.key} is ${t.state} in batch ${b.name}, whose ${whose}, and was not moved to the standing batch (${why}): move it (node queue.mjs --batch ${b.name} transfer ${t.key} standing) or drop it, and the batch is archived once no ticket is left in it` },
    why: 'a ticket left in a finished feature batch never runs there' }));
    const added = existsSync(b.state) ? handItems(b.state, handed, now) : [];
    if (moved.length || added.length) {
      lines.push(`archive: batch ${b.name} ${movedText}${added.length ? `waits on ${added.map((x) => x.item.ticket).join(', ')}, left in it and handed to the digest` : 'and waits on the tickets still left in it'}`);
    }
    return { ...none, lines };
  }
  // Every ticket left behind has moved or been parked by now, so a batch kept for follow-on steps runs
  // nothing more.
  if (follows.length || owedSteps.length) return { ...none, lines: [...lines, ...(moved.length ? [`archive: batch ${b.name} ${movedText}and waits on follow-on steps`] : [])] };
  if (owedDone.length) return { ...none, lines: [...lines, `archive: batch ${b.name} ${movedText}waits on ${doneText}`] };
  if (dbs.length) return { ...none, lines: [...lines, `archive: batch ${b.name} ${movedText}waits on ${dbsText}`] };
  // An archived batch is no longer listed, so its finished cloud sessions the person has not recorded
  // archived move to the standing batch's list (cloud-worker.mjs handOver), where needs-you still asks.
  // The record is the repo's, outside this batch's state folder, so the move below leaves it.
  try {
    handOver(b.state, finishedCloud(q.tickets, readArchive(b.queue).tickets, readArchived(b.state), readPending(b.state)));
  } catch (e) { return { ...none, lines: [...lines, `archive: batch ${b.name} ${movedText}waits: its finished cloud sessions could not be handed to the standing batch (${e.message})`] }; }
  const told = readStopped(b.state);
  // What landed with no merge recorded for it (an empty base, or a merge that could not be recorded above),
  // read before the queue moves. The wake follows the move: an archived epic's merge is read from GitHub.
  const landed = ps === 'CLOSED' ? [] : landedUnrecorded(written, { epic: ps === 'MERGED' && !recorded });
  const q2 = moveDone(dirname(b.queue), now);
  const s2 = moveDone(b.state, now);
  wakeUnblocked(landed);
  const stoppedText = told ? `; its merge driver (pid ${told.pid}) was stopped for it at ${told.at}, since it had nothing left to merge` : '';
  const why = shut ? `its ${whose}` : `its ${whose}, it started over ${EMPTY_BASE_DAYS} days ago, nothing waits to run in it,`;
  return { archived: true, lines: [], log: [`batch ${b.name} archived: ${why} and no ticket runs or has a PR open${stoppedText}; ${movedText}moved ${dirname(b.queue)} to ${q2}${s2 ? ` and ${b.state} to ${s2}` : ''}`] };
}

// A batch whose base holds nothing to promote ends once it is this old, so one just started is never
// taken for an empty one.
export const EMPTY_BASE_DAYS = 7;
// A ticket in one of these is running or waiting to run, which keeps any batch.
const WAITING = ['queued', 'triaged', 'running', 'parked'];

// Whether batch `b` (queue `q`, tickets `rows`) holds nothing to promote: no ticket running or waiting
// to run, no ticket PR open, started EMPTY_BASE_DAYS ago or more, and a base on origin holding no
// commit the default branch lacks. An unread PR state or base keeps it. The git read goes last.
function emptyBase(b, q, rows, { prOpen, now, ahead }) {
  if (!q.base || rows.some((t) => WAITING.includes(t.state))) return false;
  if (rows.some(prOpen)) return false;
  const at = startedAt(b, q);
  if (at == null || now.getTime() - at < EMPTY_BASE_DAYS * 86_400_000) return false;
  return ahead(q.base) === 0;
}

// When batch `b` started: its queue's started_at (batch.mjs start), else its queue folder's birth
// time, else that folder's last change. -> ms, or null when none reads.
function startedAt(b, q) {
  const at = Date.parse(q.started_at ?? '');
  if (Number.isFinite(at)) return at;
  try { const s = statSync(dirname(b.queue)); return s.birthtimeMs > 0 ? s.birthtimeMs : s.mtimeMs; } catch { return null; }
}

// <state>/archive-driver-stopped.json: the merge driver the archive check told to stop, {pid, at}.
const STOPPED = 'archive-driver-stopped.json';
function readStopped(state) {
  try { const v = JSON.parse(readFileSync(join(state, STOPPED), 'utf8')); return Number.isInteger(v?.pid) ? v : null; } catch { return null; }
}
// The repo's driver skips a batch while that stop stands (batches.mjs sweepSkip), so a batch that has work
// again after it (a ticket admitted or run, a PR opened into its base) would wait on no driver for good.
// The stop goes, and the repo's driver is woken through the standing batch's wake, which its
// pause watches, so it covers the batch from its next sweep. `workAgain()`: what the batch has to do
// again, or null when nothing is read for certain; read only where a stop stands. -> report lines.
function liftStop(b, workAgain, wake) {
  const file = join(b.state, STOPPED);
  if (!existsSync(file)) return [];
  const why = workAgain();
  if (!why) return [];
  const told = readStopped(b.state);
  rmSync(file, { force: true });
  wake();
  return [`archive: batch ${b.name} is not finished after all (${why}), so the stop its merge driver${told ? ` (pid ${told.pid})` : ''} was told for the archive is lifted; the repo's merge driver covers it again from its next sweep`];
}
function wakeRepoDriver() {
  try { E.wakeMergeDriver(E.batchPaths(E.repoSlug()).state); } catch { /* it covers the batch once its own pause ends */ }
}

// <state>/archive-ready.json: the batch is ready to archive, its mtime since when (promises.mjs
// batch-archive reads it). Written once, removed when the batch is no longer ready, moved with an archive.
const READY = 'archive-ready.json';
function markReady(state, ready, now) {
  const file = join(state, READY);
  if (!ready) rmSync(file, { force: true });
  else if (existsSync(state) && !existsSync(file)) writeFileSync(file, `${JSON.stringify({ at: now.toISOString() })}\n`);
}

// Runs queue.mjs `args` against named batch `b`. -> null, or why it failed.
function queueIn(b, args) {
  const r = spawnSync(process.execPath, [join(HERE, 'queue.mjs'), ...args], { env: batchEnv(b), encoding: 'utf8' });
  return r.status === 0 ? null : (`${r.stderr}${r.stdout}`.trim().replace(/^queue: /, '').split('\n')[0] || `queue.mjs ${args[0]} exited ${r.status}`);
}
// Moves `key` from named batch `b` to the standing batch (queue.mjs transfer). -> null, or why not.
const moveToStanding = (b, key) => queueIn(b, ['transfer', key, 'standing']);
const parkIn = (b, key, question) => queueIn(b, ['park', key, question]);
const markIn = (b, key, pair) => queueIn(b, ['set', key, pair]);
// Records batch `b`'s promotion PR (queue `q`) merged `at` as commit `oid` (null unread, which commitOwed
// finds later): a feature batch's last as the pass does (pass/promotion-pr.mjs nextPromotion), an epic
// batch's as the merge driver does. With `slice`, a merge that was not the last, as `promotion.landed`
// (unblock-wake.mjs). -> null, or why not.
function recordIn(b, q, at, { oid = null, slice = false } = {}) {
  const p = q.promotion;
  const merge = slice ? [`promotion.landed=${JSON.stringify({ pr: p.pr, merged_at: at })}`]
    : epicBatch(q) ? [`promotion.merged_at=${at}`, ...(oid ? [`promotion.merge_commit=${oid}`] : [])]
      : [`promotion.merged=${JSON.stringify(sliceMerged(p, at, oid))}`];
  return queueIn(b, ['set-batch', '--if-promotion-pr', String(p.pr), ...merge]);
}
// Batch `b`'s promotion PR where its merge is recorded with no merge commit, else null. No pass reads a
// recorded promotion again, and without its commit revert-first.mjs landings never judges it.
function commitOwed(b) {
  let q;
  try { q = readQueue(b.queue); } catch { return null; }
  const p = q.promotion;
  if (!recordedPromotion(q)) return null;
  const m = (p.merged ?? []).find((x) => String(x?.pr) === String(p.pr)) ?? p;
  return m.merge_commit || q.promotion_commits?.[String(p.pr)] ? null : p.pr;
}

// Drops this batch's archive items no longer open. -> report lines.
function dropArchiveItems(state, keep) {
  const gone = Object.values(readHanded(state)).filter((e) => e.kind === 'archive' && !keep.has(e.id));
  if (!gone.length) return [];
  dropHanded(state, gone.map((e) => e.id));
  return [`archive: ${gone.map((e) => e.ticket).join(', ')} no longer waits on the archive, so the digest no longer lists it`];
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

const usage = () => {
  console.error('usage: batch.mjs start <EPIC> <branch> [--no-epic] | discard <EPIC> [--keep-triage] | archive <EPIC>');
  process.exit(EXIT.SHOW_PERSON);
};
// What each subcommand runs, given its arguments. -> the lines to print
export const SUBCOMMANDS = {
  start(rest) {
    const names = rest.filter((a) => a !== '--no-epic');
    if (names.length !== 2) usage();
    return start(...names, { noEpic: rest.includes('--no-epic') });
  },
  discard(rest) {
    const names = rest.filter((a) => a !== '--keep-triage');
    if (names.length !== 1) usage();
    return discard(names[0], { keepTriage: rest.includes('--keep-triage') });
  },
  archive(rest) {
    if (rest.length !== 1) usage();
    checkName(rest[0]);
    const b = named(E.repoSlug(), rest[0]);
    if (!b) refuse(`no batch ${rest[0]} in this repo`);
    const a = archiveCheck(b);
    return a.archived ? a.log : a.lines.length ? a.lines : [`batch ${rest[0]} is not archived: its promotion PR is not merged or closed and its base is not an empty one ${EMPTY_BASE_DAYS} days old, or a ticket still runs or waits to run`];
  },
};

if (isMain) {
  crashShowsPerson((e) => console.error(`batch: ${describeCrash(e)}`));
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    const lines = (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(rest);
    console.log(lines.join('\n'));
  } catch (e) {
    console.error(`batch: ${e instanceof BatchRefusal ? e.message : describeCrash(e)}`);
    process.exit(EXIT.SHOW_PERSON);
  }
}
