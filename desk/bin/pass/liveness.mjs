// What the pass does about a running worker once it has ended: the exit code its spawn recorded, a
// finished ticket recorded done, a handoff queued for a fresh session, and its screenshots put in its
// PR through the machine's upload queue. pass.mjs calls these from its advance and upload steps. Each
// takes the pass context (pass/ctx.mjs) first and reads from it, at the call, the pass's state and
// helpers by their pass.mjs names (STATE, DRY, MAIN and BIN as its state, dry, main and bin). The
// upload state of one pass (`uploadedThisPass`, `pumpedThisPass`, `uploadStop`, `selfTested`) is kept
// on the context.
import { cutText } from '../cut-text.mjs';
import { sizeOf } from '../desk-q-eta.mjs';
import { dragCells } from '../evidence.mjs';
import {
  findingEntry,
  hasFinding,
} from '../findings-log.mjs';
import {
  EMPTY_SEVEN_MAX,
  EMPTY_STAGES,
  emptySevenTry,
} from '../fix-tries.mjs';
import {
  HANDOFF_STAGES,
  STAGELESS_RAISE,
  handoffStage,
  raisedThreshold,
  readHandoff,
  sessionThreshold,
} from '../handoff.mjs';
import { jsonlRows } from '../jsonl-rows.mjs';
import {
  flagRecord,
  recordsPath,
} from '../no-progress.mjs';
import {
  UPLOAD_TRIES,
  crashOf,
} from '../undraft.mjs';
import * as UQ from '../upload-queue.mjs';
import {
  FROM_ZERO,
  HANDOFF_ORDER,
  RESUME_OR_ZERO,
} from './shared.mjs';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// The exit code spawn-worker.sh recorded when session `sid`'s process ended, or null when it recorded none.
export function exitCodeOf(ctx, key, sid) {
  const { state: STATE } = ctx;
  try {
    const e = JSON.parse(readFileSync(join(STATE, 'workers', `${key}.exit.json`), 'utf8'));
    return sid && e?.session === sid && Number.isInteger(e.code) ? e.code : null;
  } catch { return null; }
}

// The shadow record of the failure `repeat` ticket t's session repeated (no-progress.mjs), once for each
// session, however many passes read its log again.
export function recordNoProgress(ctx, t, log, repeat) {
  const { state: STATE, dry: DRY, report } = ctx;
  if (DRY) return;
  try {
    const file = recordsPath(STATE);
    const record = flagRecord(log.text, repeat, { key: t.key, size: sizeOf(STATE, t.key), file: log.path });
    if (!jsonlRows(file).some((r) => r.run === record.run)) appendFileSync(file, `${JSON.stringify(record)}\n`);
  } catch (e) { report.failed.push(`${t.key}: its shadow no-progress record was not written (${String(e?.message ?? e).split('\n')[0]}); the next pass tries again`); }
}

// A finished ticket recorded done: its cost (a ticket whose sessions handed off spent what each of them
// did), its decisions, the done record with `sets` beside it, the report line, and its scope and specs.
export function recordDone(ctx, t, { log, h, pr, summary, line, sets = [] }) {
  const { q, report, logDecisions, closesOnPr, recordScope, isSpine, parkSpine, ownsSpecs, checkOwned } = ctx;
  const cost = /notional=\$([\d.]+)/.exec(h)?.[1];
  if (cost) q('set', t.key, `cost=${(Number(cost) + (Number(t.handoff_cost) || 0)).toFixed(2)}`);
  logDecisions(t, log, pr);
  q('set', t.key, 'state=done', 'handoff_stage=null', `result.summary=${cutText(summary, 200)}`, ...(pr ? [`result.pr=${pr}`] : []), ...sets);
  report.done.push(`${t.key}: ${line}`);
  closesOnPr(t, pr);
  recordScope(t);
  if (isSpine(t)) parkSpine(t, pr);
  else if (ownsSpecs(t)) checkOwned(t, pr);
}

// A ticket the advance step parked because its worker finished short of its PR (pass/advance.mjs
// stoppedShort), sent back to a worker that resumes its round at `stage`: requeued as queue.mjs requeue
// does it, which moves the round's log aside (its AUTOPILOT_DONE would keep any worker from spawning)
// and lets this pass's spawn start it. `early_done` keeps the stage, so a second stop short there stays
// parked. A refused requeue leaves it parked, saying why. -> whether it went.
export function sentBack(ctx, t, { stage, line }) {
  const { q, qRun, report, dry: DRY } = ctx;
  if (DRY) { report.advanced.push(`${line} (dry run: not sent back)`); return false; }
  const rq = qRun(['requeue', t.key]);
  if (!rq.ok) {
    const why = `its requeue to resume at Stage ${stage} was refused (${String(rq.out).split('\n').pop()})`;
    q('set', t.key, `park.recovery=${why}`);
    report.failed.push(`${t.key}: ${why}; it stays parked`);
    return false;
  }
  q('set', t.key, `early_done=${stage}`);
  report.advanced.push(line);
  return true;
}

// Mid-stage handoffs in a row at one stage before the ticket parks (handedOff).
const MID_STAGE_REPEATS = 2;
// The mid-stage handoff in a row at one stage that parks the ticket even when each session added a
// commit of its own, which resets MID_STAGE_REPEATS' count: the hook has every session commit its work
// in progress before it hands off, so a commit alone does not bound the stage's sessions.
const MID_STAGE_CEILING = 6;

export function handedOff(ctx, t, said, { log, h, imgs, stopped }) {
  const { E, state: STATE, DEFAULT_BRANCH, q, report, queue, sh, sayWait, logDecisions, handoffRefusal, handoffPr, prAtHandoff, applyFix } = ctx;
  logDecisions(t, log, null);
  const stage = handoffStage(said);
  const parkIt = (why) => { q('park', t.key, why); report.parked.push(`${t.key}: ${why}`); };
  if (!stage) return parkIt(`handed off to "${said}", which no session starts at (only Stage ${HANDOFF_ORDER.join(', ')}), so no session was spawned. ${FROM_ZERO(t)}`);
  const refused = handoffRefusal(t, stage);
  if (refused) return parkIt(refused);
  // A handoff partway through a stage, on context (hooks/desk-handoff.py): one at the stage the last
  // one was also mid-way through counts as a repeat, and the third in a row parks, so a stage whose
  // own start fills the context past the threshold cannot hand off for ever.
  const mid = readHandoff(STATE, t.key).data?.midStage ?? null;
  // One the pass asked for as the default login passed its switch share (pass/share-handoff-run.mjs) is a
  // login switch, not the context: it leaves the ticket's run of context handoffs as it found it.
  const share = Boolean(mid && t.session_id && t.share_handoff === t.session_id);
  const again = !share && Boolean(mid && t.handoff_mid != null && String(t.handoff_mid) === stage);
  let repeats = share ? Number(t.handoff_repeats) || 0 : again ? (Number(t.handoff_repeats) || 0) + 1 : 0;
  // This handoff's place in the run of mid-stage handoffs at this stage, commits or none.
  let runs = share ? Number(t.handoff_mid_runs) || 0 : again ? (Number(t.handoff_mid_runs) || repeats) + 1 : 1;
  // A session that started at this stage (the last handoff's) and handed off partway through it with
  // the branch where that handoff left it moved no stage and added no commit. The second such session
  // in a row raises the ticket's threshold once, for the sessions after it, before any repeat parks.
  const head = t.worktree ? sh('git', ['-C', t.worktree, 'rev-parse', 'HEAD'], { tolerant: true }) : '';
  const stageless = !share && Boolean(mid && head && t.handoff_stage != null && String(t.handoff_stage) === stage && head === t.handoff_head);
  // A session that added a commit of its own since the last handoff made progress, so its handoff
  // starts the streak again. Commits from the base, merges, and a rebase's copies of commits the
  // branch already had are not its own.
  if (repeats && head && t.handoff_head && head !== t.handoff_head
    && Number(sh('git', ['-C', t.worktree, 'rev-list', '--count', '--no-merges', '--cherry-pick', '--right-only', `${t.handoff_head}...${head}`, `^origin/${DEFAULT_BRANCH}`], { tolerant: true })) > 0) repeats = 0;
  // At Stage 7 or 4b a session that posted a review verdict at the head moved the PR on, commit or none.
  const seven = stageless && EMPTY_STAGES[stage] ? prAtHandoff(handoffPr(queue().tickets[t.key] ?? t)) : null;
  const posted = Boolean(seven?.verdict && head.startsWith(seven.verdict.sha));
  const stuck = share ? Number(t.handoff_stuck) || 0 : stageless && !posted ? (Number(t.handoff_stuck) || 0) + 1 : 0;
  // Stage 7 or 4b stops resuming in a session after EMPTY_SEVEN_MAX empty handoffs: its PR's head goes
  // to a review try, then Stage 4b to a Stage 5 session and a tracker ticket's Stage 7 to a Stage 8 one
  // (fix-tries.mjs emptySevenTry, thenStage). A PR that could not be read is not one with no PR: the
  // stage resumes this pass, and the next empty handoff reads it again.
  const instead = EMPTY_STAGES[stage] && mid && !share && !seven?.unread ? emptySevenTry(t, { empties: stuck, s: seven, head, tracker: E.ticketKind(t.key).kind === 'tracker', stage }) : null;
  if (seven?.unread && stuck >= EMPTY_SEVEN_MAX) sayWait('rerun', `${t.key}: handed off partway through Stage ${stage} ${stuck} times in a row with no new commit and no review verdict posted, but PR #${seven.pr} could not be read (${seven.unread}), so Stage ${stage} resumes in a session this pass and the next empty handoff reads it again`);
  const empty = `handed off partway through Stage ${stage} ${stuck} times in a row with no new commit and no review verdict posted`;
  if (instead?.call === 'park') return parkIt(`${empty}, and ${instead.why}: there is no PR head for a review try to read. ${FROM_ZERO(t)}`);
  if (instead?.call === 'stuck') return parkIt(`${empty}, and PR #${seven.pr} has ${instead.why}. ${FROM_ZERO(t)}`);
  if (instead) {
    // The ticket's cost so far, this session's included, is kept through the try's spawn (`replaces`).
    const spent = /notional=\$([\d.]+)/.exec(h)?.[1];
    const cost = spent || t.handoff_cost != null ? (Number(spent || 0) + (Number(t.handoff_cost) || 0)).toFixed(2) : null;
    const fields = { state: 'triaged', handoff: null, handoff_stage: null, handoff_mid: null, handoff_repeats: null, handoff_mid_runs: null, handoff_stuck: null, handoff_head: null, handoff_cost: cost, ...(imgs ? { images_dir: imgs } : {}) };
    if (applyFix(t, seven.pr, head, instead, { requeue: false, fields, instead: `resuming Stage ${stage} after ${stuck} empty handoffs` }) === 'requeued') return undefined;
  }
  // The threshold the session ran on: its hook's stamp, else the one its briefing names.
  const ranOn = () => sessionThreshold(E.deskHome(), t.session_id) ?? (Number(mid?.threshold) || null);
  // A run of mid-stage handoffs that would park (a repeat, or the ceiling, commits or none) raises the
  // ticket's threshold once first, as STAGELESS_RAISE stageless ones do, and starts the run again: it
  // parks only when the run recurs at the raised threshold.
  const wouldPark = repeats >= MID_STAGE_REPEATS || runs >= MID_STAGE_CEILING;
  const ran = !share && (stuck >= STAGELESS_RAISE || wouldPark) && t.handoff_pct == null ? ranOn() : null;
  const raise = ran && raisedThreshold(ran) > ran ? raisedThreshold(ran) : null;
  if (raise) { repeats = 0; if (wouldPark) runs = 1; }
  if (!share && (repeats >= MID_STAGE_REPEATS || runs >= MID_STAGE_CEILING)) {
    q('set', t.key, 'handoff_mid=null', 'handoff_repeats=null', 'handoff_mid_runs=null', 'handoff_stuck=null');
    // Resuming at the stage with a higher threshold is the first option, unless it is at the cap.
    const cur = Number(t.handoff_pct) || ranOn();
    const next = cur ? raisedThreshold(cur) : null;
    const options = RESUME_OR_ZERO(t, stage, next != null && next <= cur ? { cap: cur } : { next });
    if (repeats < MID_STAGE_REPEATS) return parkIt(`handed off partway through Stage ${stage} ${runs} times in a row on context (${mid.context}% used; handoff-threshold ${mid.threshold}), so no session was spawned: its sessions add commits but do not finish Stage ${stage}. ${options}`);
    return parkIt(`handed off partway through Stage ${stage} ${repeats + 1} times in a row on context (${mid.context}% used; handoff-threshold ${mid.threshold}), so no session was spawned: its sessions leave Stage ${stage} no further. ${options}`);
  }
  // The session's cost so far, added to the ticket's when its last session finishes.
  const cost = /notional=\$([\d.]+)/.exec(h)?.[1];
  const midAt = share ? t.handoff_mid ?? 'null' : mid ? stage : 'null';
  q('set', t.key, 'state=triaged', 'handoff=pending', `handoff_stage=${stage}`, `handoff_mid=${midAt}`, `handoff_repeats=${midAt === 'null' ? 'null' : repeats}`, `handoff_mid_runs=${midAt === 'null' ? 'null' : runs}`,
    `handoffs=${(Number(t.handoffs) || 0) + 1}`, `handoff_head=${head || 'null'}`, `handoff_stuck=${raise ? 0 : stuck}`, ...(raise ? [`handoff_pct=${raise}`] : []),
    ...(cost ? [`handoff_cost=${(Number(cost) + (Number(t.handoff_cost) || 0)).toFixed(2)}`] : []), ...(imgs ? [`images_dir=${imgs}`] : []));
  const raised = !raise ? ''
    : stuck >= STAGELESS_RAISE ? `; its last ${stuck} sessions handed off partway through Stage ${stage} without moving a stage or adding a commit, so its handoff threshold is raised from ${ran}% to ${raise}% for the sessions after this`
      : `; its run of handoffs partway through Stage ${stage} would have parked it, so its handoff threshold is raised once, from ${ran}% to ${raise}%, and Stage ${stage} resumes instead`;
  report.advanced.push(share
    ? `${t.key} handed off partway through Stage ${stage} as its login passed the switch share: queued for a fresh session from Stage ${stage}${stopped}`
    : mid ? `${t.key} handed off partway through Stage ${stage} on context (${mid.context}% used; handoff-threshold ${mid.threshold}): queued for a fresh session from Stage ${stage}${raised}${stopped}`
    : `${t.key} handed off at the end of Stage ${HANDOFF_STAGES[stage]}: queued for a fresh session from Stage ${stage}${stopped}`);
  return undefined;
}

// Puts a ticket's screenshots in PR #prNo's body, once a pass. Only `0 placeholder(s) left` counts as
// uploaded. An upload with no result line crashed: its whole output is kept, and it is tried again by
// a later pass (the "crashed uploads" step) until UPLOAD_TRIES is spent, when the undraft step names it.
// A crash spends a try only when the body has as many `_drag <file>_` cells after it as before it:
// one that filled cells made progress, so it is tried again however often it has crashed.
// A round whose log names its screenshots is always uploaded: the cap holds back only the retries.
// The shared profile in use (the uploader's exit 2) and GitHub's rate limit (its exit 7) are waits,
// so they spend no try; a throttled one is not tried again before the upload queue's back-off ends,
// which holds every repo's uploads till then.
// Every upload goes through the machine's one upload queue (upload-queue.mjs): uploadShots adds the
// ticket's job and pumps the queue, which may run other repos' jobs first and leave this one for a
// later pass, and recordUpload takes each result the queue holds for this batch.
// The uploader run for `job` in its own repo, with `args` after the script (max given: the job's upload).
function runUploader(ctx, job, args) {
  const { E, bin: BIN, QUEUE_FILE, shOut } = ctx;
  const own = job.queue === QUEUE_FILE;
  const env = { ...(own ? process.env : E.otherRepoEnv()) };
  if (job.approved) env.DESK_UPLOAD_APPROVED = '1';
  else delete env.DESK_UPLOAD_APPROVED;
  const run = shOut('node', [join(BIN, 'upload-images.mjs'), ...args], { env, ...(own ? {} : { cwd: job.root }) });
  return { code: run.ok ? 0 : run.code, out: run.out };
}
// The job's own batch's state dir, where its PR's preview-database record is: another batch's job run
// here keeps this pass's DESK_BATCH and DESK_AUTOPILOT_STATE (otherRepoEnv), which name this batch. A
// job queued before jobs carried it is never run here (uploadable): it stays queued for its own pass.
function runUploadJob(ctx, job, max) {
  const { state: STATE, QUEUE_FILE } = ctx;
  return runUploader(ctx, job, [String(job.pr), job.dir, '--max', String(max), '--state', job.queue === QUEUE_FILE ? STATE : job.state]);
}
const uploadable = (ctx, job) => job.queue === ctx.QUEUE_FILE || !!job.state;
// The upload queue paused on GitHub's PR page (upload-queue.mjs `page`) is a serious desk finding, once
// for each page record, so a fix is queued and not only reported.
export function pageFinding(ctx, p) {
  const { state: STATE, deskFindings } = ctx;
  const id = `upload-page-${createHash('sha256').update(`${p.install}\n${p.at}`).digest('hex').slice(0, 12)}`;
  if (deskFindings.some((e) => e.id === id) || hasFinding(STATE, id)) return;
  deskFindings.push(findingEntry({ id, source: 'pass', finding: {
    what: `desk's screenshot uploader stopped every repo's screenshot upload at ${p.at}: ${p.why}`,
    evidence: ['desk/bin/pr-composer.mjs', 'desk/bin/upload-images.mjs', 'desk/bin/upload-queue.mjs'],
    fix: "Update findComposer in desk/bin/pr-composer.mjs for GitHub's changed PR page, building a fixture from the page snapshot and the selectors tried that the uploader saved in the state folder's upload-page directory",
    label: 'serious',
  } }));
}
// The upload queue not run, a job not joined to it or its results not read: said in the report, and
// kept for needs-you as the pass ends (settleUploadFaults).
function uploadFault(ctx, why, next, { key = null, pr = null } = {}) {
  ctx.report.failed.push(`${why}; ${next}`);
  if (!ctx.uploadFaults.some((f) => f.why === why)) ctx.uploadFaults.push({ key, pr, why });
}
// Once every upload step of the pass has run: its faults recorded, or the last pass's record removed.
export function settleUploadFaults(ctx) {
  const { state: STATE, dry: DRY, report } = ctx;
  if (DRY) return;
  try { UQ.settleUploadFault(STATE, ctx.uploadFaults); } catch (e) { report.failed.push(`the pass's upload faults were not recorded for needs-you: ${e.message}`); }
}
export function pumpUploads(ctx) {
  const { dry: DRY, QUEUE_FILE, report, queue } = ctx;
  if (DRY) return;
  // Once after each install, before any upload: the uploader's self-test on the first queued job's PR,
  // which pauses the queue where GitHub's page takes no file and clears a pause where it does.
  if (!ctx.selfTested) {
    ctx.selfTested = true;
    try {
      const said = UQ.selfTest({ run: (job) => runUploader(ctx, job, ['--selftest', String(job.pr)]), eligible: (job) => uploadable(ctx, job) });
      if (said) report.advanced.push(said);
    } catch (e) { report.failed.push(`the uploader's self-test did not run: ${e.message}; the next pass tries again`); }
  }
  try {
    ctx.uploadStop = UQ.pump({ run: (job, max) => runUploadJob(ctx, job, max), tried: ctx.pumpedThisPass, eligible: (job) => uploadable(ctx, job) }).stop;
  } catch (e) { uploadFault(ctx, `the machine's upload queue did not run: ${e.message}`, 'the next pass tries again'); }
  const pause = UQ.uploadPause();
  if (pause) pageFinding(ctx, pause.page);
  let results = [];
  try { results = UQ.takeResults(QUEUE_FILE); } catch (e) { uploadFault(ctx, `the upload queue's results were not read: ${e.message}`, 'the next pass reads them'); }
  for (const r of results) {
    const t = queue().tickets[r.key];
    if (!t) continue;
    // A result of an earlier round is not this round's: recorded, it would mark this round's
    // screenshots uploaded before they are.
    if ((r.round ?? null) !== (t.upload_round ?? null)) {
      report.advanced.push(`${t.key}: an upload to PR #${r.pr} from an earlier round ended after its next round started, so it is not recorded`);
      continue;
    }
    ctx.uploadedThisPass.add(r.key);
    recordUpload(ctx, t, String(r.pr), r.dir, { ok: r.code === 0, code: r.code, out: r.out ?? '', until: r.until ?? null }, r.cells_before ?? null);
  }
}
const cellsIn = (ctx, prNo) => { const { body } = ctx.prBody(prNo); return body == null ? null : dragCells(body); };
export function uploadShots(ctx, t, prNo, imgDir) {
  const { E, state: STATE, dry: DRY, main: MAIN, GH_REPO, QUEUE_FILE, report, uploadPerm } = ctx;
  if (ctx.uploadedThisPass.has(t.key)) return;
  ctx.uploadedThisPass.add(t.key);
  if (DRY) { report.advanced.push(`${t.key} images → #${prNo} (dry run): would join the machine's upload queue`); return; }
  try {
    // The body's cells when the job first joined for this round and PR: a crash that leaves fewer
    // filled some, so it spends no try (recordUpload), however many paced runs it took.
    const round = t.upload_round ?? null;
    const queued = UQ.readUploadQueue().jobs.find((j) => j.queue === QUEUE_FILE && j.key === t.key && String(j.pr) === String(prNo) && (j.round ?? null) === round);
    const before = queued && 'cells_before' in queued ? queued.cells_before : cellsIn(ctx, prNo);
    UQ.enqueue({ queue: QUEUE_FILE, repo: GH_REPO, root: MAIN, key: t.key, round, pr: Number(prNo), dir: imgDir, state: STATE, approved: uploadPerm !== 'yes' && !!process.env.DESK_UPLOAD_APPROVED, cells_before: before, profile: E.browserProfile() });
  } catch (e) {
    uploadFault(ctx, `${t.key}: image upload to PR #${prNo} did not join the machine's upload queue: ${e.message}`, 'a later pass tries again', { key: t.key, pr: Number(prNo) });
    return;
  }
  pumpUploads(ctx);
  let waiting = false;
  try { waiting = UQ.isQueued(UQ.readUploadQueue(), QUEUE_FILE, t.key); } catch { /* reported by the pump */ }
  if (waiting) report.advanced.push(`${t.key} images → #${prNo} wait in the machine's upload queue: ${ctx.uploadStop ?? 'part are uploaded, at the most the pace allows, and a later pass uploads the rest'}`);
}
// What the uploader's run for t's PR #prNo ended with, recorded on t; `before` is the body's cells
// when its job joined the queue (null where unread).
export function recordUpload(ctx, t, prNo, imgDir, run, before) {
  const { state: STATE, q, report } = ctx;
  const was = crashOf(t, prNo);
  const up = run.out;
  const doneLine = /done: (\d+) image\(s\) in the body, (\d+) placeholder\(s\) left/.exec(up);
  const tail = up.split('\n').slice(-2).join(' ');
  const saved = join(STATE, 'images', `${t.key}.upload.log`);
  const save = () => { try { mkdirSync(join(STATE, 'images'), { recursive: true }); writeFileSync(saved, `${up}\n`); } catch { /* best effort */ } };
  const ended = t.upload_crash ? ['upload_crash=null'] : [];
  if (run.ok && doneLine && Number(doneLine[1]) > 0 && Number(doneLine[2]) === 0) {
    q('set', t.key, 'images_uploaded=true', ...ended);
    report.advanced.push(`${t.key} images → #${prNo}`);
    // The worker leaves the PR in draft; the undraft step below takes it out once the review
    // checks in SKILL.md hold. Report evidence completeness so that decision has what it needs.
    report.advanced.push(`${t.key} #${prNo} evidence complete — still draft`);
  } else if (doneLine || /uploaded, but found no/.test(up)) {
    // The assets now exist on GitHub but the body is not finished (placeholders left, or none
    // matched). Re-uploading would duplicate them, so mark it partial — never uploaded=true — and
    // keep the full output. A shortfall is desk's to settle, never a person's: the cells left go to
    // the undraft step, which says what fills each.
    save();
    q('set', t.key, 'images_uploaded=partial', ...ended);
    // The cells left go to whatever fills them at the undraft step, which says if nothing can.
    if (Number(doneLine?.[2]) > 0) report.advanced.push(`${t.key} images → #${prNo}, ${doneLine[2]} cell(s) left for the undraft step (tags saved in ${saved})`);
    else report.advanced.push(`${t.key}: image upload to PR #${prNo} placed no image: none of its files matches a cell in the body — ${tail}. Its tags are saved in ${saved}, nothing is re-uploaded, and any cell left goes to the undraft step`);
  } else if (run.code === 2) {
    save();
    q('set', t.key, `upload_crash=${JSON.stringify({ pr: Number(prNo), dir: imgDir, tries: was?.tries ?? 0, log: saved, busy: true })}`);
    report.advanced.push(`${t.key} images → #${prNo} wait: the shared browser profile is in use, so the next pass tries again without counting a try`);
  } else if (run.code === 7) {
    save();
    const until = run.until ?? /nothing is uploaded before (\S+)/.exec(up)?.[1] ?? null;
    q('set', t.key, `upload_crash=${JSON.stringify({ pr: Number(prNo), dir: imgDir, tries: was?.tries ?? 0, log: saved, throttled: until ?? true })}`);
    report.advanced.push(`${t.key} images → #${prNo} wait: GitHub's rate limit throttled the upload, so it is tried again ${until ? `after ${until}` : 'by the next pass'} without counting a try`);
  } else {
    save();
    const after = cellsIn(ctx, prNo);
    const filled = before != null && after != null && after < before ? before - after : 0;
    const tries = (was?.tries ?? 0) + (filled ? 0 : 1);
    q('set', t.key, `upload_crash=${JSON.stringify({ pr: Number(prNo), dir: imgDir, tries, log: saved, ...(filled ? { filled } : {}) })}`);
    const next = tries < UPLOAD_TRIES ? 'the next pass tries it again' : 'its cells go to the undraft step, which puts them to the person';
    const spent = filled ? `after filling ${filled} cell(s), so it spends no try (${tries} of ${UPLOAD_TRIES} spent)` : `(try ${tries} of ${UPLOAD_TRIES})`;
    report.failed.push(`${t.key}: image upload to PR #${prNo} crashed ${spent}, and ${next}; its whole output is saved in ${saved}`);
  }
}
