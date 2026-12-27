// What the pass does about a running cloud ticket: reading the PR its session opened, or a fix try's
// push to it, and recording the ticket done or parked on it; the retry follow-up, the nudge and the
// stuck flag for a session with no PR; a PR its session marked unfinished; its screenshots brought here;
// and the scrub of a PR that breaks the repo's commit and PR rules. pass.mjs calls advanceCloud from
// its advance step. Each function takes the pass context (pass/ctx.mjs) first and reads from it, at the
// call, the pass's state and helpers by their pass.mjs names (STATE, DRY and MAIN as its state, dry and
// main). The idle-nudge window, read once a pass, is kept on the context (`nudgeWindow`).
import {
  CLOUD_COST_UNKNOWN,
  CLOUD_IDLE_FOLLOWUPS,
  CLOUD_NUDGE_MSG,
  CLOUD_RETRY_MSG,
  DESK_NOT_BUILT,
  attributionFound,
  authorMismatches,
  cloudEta,
  cloudFixReply,
  cloudFixWait,
  cloudFollowUpMsg,
  cloudIdle,
  cloudIdleNudge,
  cloudNudgeWindow,
  cloudStall,
  cloudWall,
  deskCommitOf,
  deskReviewEnabled,
  findCloudPr,
  noVerdictReason,
  readEnded,
  readPending,
  rewriteCommits,
  sendCloud,
  sessionIdle,
  staleDesk,
  staleDeskId,
  stripAttribution,
  unfinishedMark,
} from '../cloud-worker.mjs';
import {
  readEstimates,
  readHistory,
  recentHistory,
  sizeOf,
  typicalSlotHours,
} from '../desk-q-eta.mjs';
import { commentMarkers } from '../dispute-judge.mjs';
import { ticketShotDir } from '../evidence.mjs';
import { findingEntry, hasFinding } from '../findings-log.mjs';
import { gitAnswer } from '../git-answers.mjs';
import {
  isBot,
  latestPerCheck,
  loginIn,
  normaliseRollup,
} from '../gate.mjs';
import { readInstalled } from '../installed.mjs';
import * as MS from '../merge-stages.mjs';
import { execGit } from '../remote-git.mjs';
import { wallTime } from '../worker-cost.mjs';
import { tryLabel } from './fix-tries.mjs';
import {
  abandonCloud,
  cloudAuthor,
  cloudSettings,
} from './start-cloud.mjs';
import {
  execFileSync,
  spawnSync,
} from 'node:child_process';
import {
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';

// A cloud session (cloud-worker.mjs) writes no log here: its result is the PR it opened, on the branch
// it was told to use or with the key in its title. Once one shows, the ticket is done on that PR's
// branch, which the merge driver matches it by. The session has no tracker access, so the tracker steps
// a local worker's Stage 8 makes are made here, on its behalf (tracker_steps=due, below).
export function advanceCloud(ctx, t) {
  const { E, dry: DRY, GH_REPO, q, report, sh, shOut, sayWait, openPrList, mergedPrList, cloudEnv, cloudOn, prVerdict, selfReviewOffSaid, closesOnPr, uploadPerm, UPLOAD_GRANT, UNREADS } = ctx;
  const c = t.cloud ?? {};
  // A session whose details were not recorded after it started has only `started` (spawnCloud).
  const where = c.url ?? c.session ?? '(its session URL was not recorded)';
  // A failed read (a held one, exit 75, included) is unread, never "no PR": `unread` keeps the session
  // from being nudged or flagged on it this pass.
  let unread = null;
  const read = (args) => {
    const out = sh('gh', ['pr', 'list', '--repo', GH_REPO, '--state', 'all', ...args, '--json', 'number,title,url,headRefName,createdAt']);
    if (out.startsWith('ERROR: ')) { unread = out; return []; }
    try { return JSON.parse(out || '[]'); } catch { unread = 'its PR list was not JSON'; return []; }
  };
  // The PRs naming the key in their title, from the pass's shared open and merged lists (openPrList,
  // mergedPrList), never a GitHub search; an unread list adds none.
  const titled = () => [openPrList, mergedPrList].flatMap((list) => {
    try { const l = list(); return Array.isArray(l) ? l : l.prs; } catch { return []; }
  });
  // A fix try out to the session reads its own PR, for a push past the head the try was made for.
  const pr = c.fix ? cloudFixPr(ctx, t, c, where) : findCloudPr([...(t.branch ? read(['--head', t.branch]) : []), ...titled()], { key: t.key, branch: t.branch, since: c.started });
  if (!pr && c.fix) return;
  if (!pr && unread) {
    // The PR an earlier pass knew it by, where one did: with none, there is no PR to say is unread.
    const known = c.unfinished?.pr ?? t.pr_unread?.pr;
    if (known != null) UNREADS.note({ key: t.key, pr: known }, unread);
    report.quiet.push(`${t.key}: cloud session ${where}: GitHub's read of its PRs failed, so it is neither nudged nor flagged this pass`);
    return;
  }
  if (!pr) {
    // A session whose login is at a limit cannot work until that login's reset: it is sent nothing, parked
    // or called stuck before then, since the requeue those lines name starts it on the login new work uses.
    // The reset is kept (`cloud.held_until`), and its waits run from it (sinceLift).
    const hold = ctx.cloudLoginHold(c);
    const heldUntil = hold?.until ?? liftedAt(c.held_until);
    if (!DRY && c.held_until !== heldUntil) q('set', t.key, `cloud=${JSON.stringify({ ...c, held_until: heldUntil })}`);
    if (hold) {
      sayWait('usage-reset', `${t.key}: cloud session ${where} has no PR yet, and its ${hold.why}, so it waits for that reset: neither nudged nor parked until then`);
      return;
    }
    const waits = sinceLift({ ...c, held_until: heldUntil });
    if (cloudNudged(ctx, t, c, where, waits)) return;
    const since = `${wallTime(Math.max(0, Date.now() - Date.parse(c.started)) || 0)} since it started${waits.lifted ? '; its login was at a limit, and its waits run from that limit\'s reset' : ''}`;
    const stuck = cloudStuck(ctx, t, waits);
    const causes = ['stopped on an error',
      ...(c.env ? [`stopped as started outside cloud environment ${c.env} (it ends "wrong cloud environment")`] : []),
      ...(c.desk ? [`stopped as it could not build desk release ${c.desk.slice(0, 12)} (it ends "${DESK_NOT_BUILT}")`] : [])]; // cut-ok: a sha
    const stopped = causes.map((x, i) => `, ${i === causes.length - 1 ? 'or ' : ''}${x}`).join('');
    const flag = (why) => report.stalled.push(`${t.key}: cloud session ${where} possibly stuck (quiet${stopped}) — no PR, and ${why}. ` +
      `Open the session to see; to start it again: queue.mjs stop ${t.key} (records the session abandoned), then queue.mjs requeue ${t.key}`);
    if (!stuck) report.quiet.push(`${t.key}: cloud session ${where}, no PR yet (${since})`);
    else if (!stuck.retry) flag(`${stuck.why}, and nothing since the one retry follow-up sent at ${c.retried_at}`);
    else if (DRY) report.quiet.push(`${t.key}: cloud session ${where}, no PR and ${stuck.why} (dry run: no retry follow-up sent)`);
    else {
      // One follow-up first, which restarts a session that stopped on an error (cloud-worker.mjs cloudStall).
      const sent = sendCloud(c.session, CLOUD_RETRY_MSG, { env: cloudEnv(c) });
      if (sent.error) flag(`${stuck.why}; its retry follow-up could not be sent (${sent.error}); tried${cloudOn(c)}`);
      else {
        q('set', t.key, `cloud=${JSON.stringify({ ...c, retried_at: new Date().toISOString() })}`);
        report.advanced.push(`${t.key}: cloud session ${where} — no PR, and ${stuck.why}: sent it one retry follow-up, in case it stopped on an error. It is flagged if nothing is pushed within ${wallTime(stuck.margin)}; sent${cloudOn(c)}`);
      }
    }
    return;
  }
  // `kept` holds a fix try out to the session while the PR is read again next pass (a scrub); `cloud`,
  // which the ticket keeps once it is done or parked on the PR, has none out.
  const { unfinished: _was, held_until: _held, ...kept } = c;
  const { fix: _fix, ...settled } = kept;
  const cloud = { ...settled, pr_at: c.fix ? c.pr_at ?? pr.createdAt : pr.createdAt };
  const got = shOut('gh', ['pr', 'view', String(pr.number), '--repo', GH_REPO, '--json', 'body,commits,comments,baseRefName,headRefName,author,title,headRefOid'], { proven: true });
  let view = null;
  try { view = got.ok ? JSON.parse(got.out) : null; } catch { view = null; }
  const lost = (why) => UNREADS.note({ key: t.key, pr: pr.number, type: 'pr-next' }, why);
  if (!view) {
    lost(got.ok ? 'its commits, body and comments were not JSON' : got.out);
    report.quiet.push(`${t.key}: cloud session ${where} opened PR #${pr.number}, whose commits, body and comments could not be read (${got.ok ? 'not JSON' : got.out.split('\n').pop()}); read again next pass`);
    return;
  }
  UNREADS.got({ key: t.key, pr: pr.number });
  // A PR its session marked unfinished (cloudPrompt's step 5) keeps the ticket running on its session,
  // and nothing of it is rewritten while the session may still push.
  const mark = unfinishedMark({ title: view.title ?? pr.title, body: view.body });
  if (mark) {
    // Its checks move with no change to the PR itself, so they are a read of their own.
    const run = shOut('gh', ['pr', 'view', String(pr.number), '--repo', GH_REPO, '--json', 'headRefOid,statusCheckRollup']);
    let at = null;
    try { at = run.ok ? JSON.parse(run.out) : null; } catch { at = null; }
    if (!at || at.headRefOid !== view.headRefOid) {
      // A head that moved between the two reads is a PR that was read.
      if (!at) lost(run.ok ? 'its checks were not JSON' : run.out);
      report.quiet.push(`${t.key}: cloud session ${where} left PR #${pr.number} unfinished (${mark}), whose checks could not be read at its head; read again next pass`);
      return;
    }
    cloudUnfinished(ctx, t, c, pr, { ...view, statusCheckRollup: at.statusCheckRollup }, mark, where);
    return;
  }
  // The PR is read against the rules its session was told (cloudRules) before the ticket is done: where
  // §5 forbids AI attribution, for that (a cloud session's harness adds a co-author trailer and a session
  // link by default, and no hook here sees its commits), and where an author is known, for commits
  // authored as anyone else. Broken, the pass removes it itself, once (scrubCloudPr), and reads the PR
  // again next pass. It parks on its PR's branch, where a requeue is a local worker (cloudPrHere), only
  // where it may not or could not, or where the PR still breaks them after that one scrub.
  const forbidden = E.attributionForbidden(E.configValue('ai-attribution'));
  const author = cloudAuthor(ctx);
  if (forbidden || author) {
    const found = [...(forbidden ? attributionFound(view) : []), ...authorMismatches(view, author)];
    if (found.length) {
      const prior = Number(c.scrubbed) || 0;
      const s = prior ? { park: 'it still does after the pass removed what it found once' } : scrubCloudPr(ctx, t, pr, view, { forbidden, author });
      if (s.wait) {
        sayWait('rerun', `${t.key}: cloud PR #${pr.number} breaks this repo's commit and PR rules (${found.join('; ')}), which the pass removes, but ${s.wait}; tried again next pass`);
        return;
      }
      if (s.park) {
        const why = s.did?.length ? `The pass ${s.did.join(', ')}, but ${s.park}` : `${s.park[0].toUpperCase()}${s.park.slice(1)}`;
        // Someone else's PR keeps the ticket on its own branch, so a requeue never works theirs.
        const tail = s.foreign ? `If it is this ticket's PR, fix its commits, body and comments; either way, a requeue of ${t.key} works ${t.branch} locally` : `Fix its commits, body and comments, then requeue ${t.key}`;
        const line = `cloud PR #${pr.number} breaks this repo's commit and PR rules: ${found.join('; ')}. ${why}. ${tail}`;
        q('set', t.key, ...(s.foreign ? [] : [`branch=${pr.headRefName}`]), `cloud=${JSON.stringify(cloud)}`);
        q('park', t.key, line);
        report.parked.push(`${t.key}: ${line}`);
        return;
      }
      // No pr_at yet: it would make the ticket cloudPrHere, and so never read here again.
      q('set', t.key, `branch=${pr.headRefName}`, `cloud=${JSON.stringify({ ...kept, scrubbed: prior + 1 })}`);
      report.advanced.push(`${t.key}: cloud PR #${pr.number} broke this repo's commit and PR rules (${found.join('; ')}): the pass ${s.did.join(', ')}, and reads it again next pass`);
      return;
    }
  }
  // A fix try's push: done on its PR again, as a local fix worker's is (its try finished by the PR's
  // status read). Its tracker steps were made with the PR.
  if (c.fix) {
    const label = tryLabel(c.fix);
    q('set', t.key, 'state=done', 'handoff_stage=null', `branch=${pr.headRefName}`, `cloud=${JSON.stringify(cloud)}`,
      `result.pr=${pr.number}`, `result.summary=cloud session pushed its ${label} to PR #${pr.number}`);
    const fixVerdict = prVerdict(pr.number, { ...t, location: 'cloud', cloud });
    const fixOff = noVerdictReason({ line: fixVerdict, enabled: () => deskReviewEnabled(cloudSettings(ctx)), repo: GH_REPO, said: selfReviewOffSaid });
    report.done.push(`${t.key}: ${fixVerdict}${fixOff}; cloud session ${where} pushed its ${label} to PR #${pr.number} (${CLOUD_COST_UNKNOWN})`);
    closesOnPr(t, pr.number, view.body);
    return;
  }
  // Its screenshots are brought here before it is done: a done ticket is not read here again.
  const shots = c.shots ? fetchCloudShots(ctx, t, c.shots) : null;
  if (shots?.wait) { sayWait('rerun', `${t.key}: cloud PR #${pr.number} is finished, but ${shots.wait}; read again next pass`); return; }
  if (shots?.n) report.advanced.push(`${t.key}: ${shots.n} screenshot(s) from ${c.shots} copied into ${shots.dir}, for the undraft step to upload into PR #${pr.number}${shots.left ? `; ${shots.left}` : ''}`);
  // Where config §3 pr-images leaves uploads to the person, they are asked as for a local worker's
  // screenshots (pass/advance.mjs), and the undraft step holds the PR on that ask (undraft.mjs).
  const ask = shots?.n > 0 && uploadPerm !== 'yes' && !process.env.DESK_UPLOAD_APPROVED;
  if (ask) sayWait('grant', `${t.key}: screenshots for PR #${pr.number} are in ${shots.dir} — config §3 ${UPLOAD_GRANT.key} is "${UPLOAD_GRANT.perm}". ` +
    `Ask, then: DESK_UPLOAD_APPROVED=1 node ${UPLOAD_GRANT.command} ${pr.number} ${shots.dir}`);
  const wall = wallTime(cloudWall(cloud) ?? 0);
  // The head the session left, where its desk-review posted the verdict: a verdict there is read as the
  // cloud's (pass/shared.mjs cloudHead), and the pass spends no review try on it.
  if (view.headRefOid) cloud.head = view.headRefOid;
  // Who opened it: their desk-format verdict counts on this PR alone (pass/shared.mjs verdictHandle).
  cloud.pr = pr.number;
  if (view.author?.login) cloud.opener = view.author.login;
  q('set', t.key, 'state=done', 'handoff_stage=null', `branch=${pr.headRefName}`, `cloud=${JSON.stringify(cloud)}`,
    `result.pr=${pr.number}`, `result.summary=cloud session opened PR #${pr.number} in ${wall}`, 'tracker_steps=due', ...(ask ? ['images_reported=true'] : []));
  const verdictLine = prVerdict(pr.number, { ...t, location: 'cloud', cloud });
  const off = noVerdictReason({ line: verdictLine, enabled: () => deskReviewEnabled(cloudSettings(ctx)), repo: GH_REPO, said: selfReviewOffSaid });
  report.done.push(`${t.key}: ${verdictLine}${off}; PR #${pr.number} from cloud session ${where} in ${wall} (${CLOUD_COST_UNKNOWN}: no tokens or cost are reported for a cloud session; its tracker steps are made by the pass)`);
  closesOnPr(t, pr.number, view.body);
  cloudDesk(ctx, t, pr.number, view.body);
}

// The PR of the fix try out to cloud session `c` (`c.fix`), once its head has moved past the one the try
// was made for: a row as findCloudPr gives one, which advanceCloud reads on as any cloud PR. Null, said
// in the report, while it has not: the session is waited on, until its window (cloud-worker.mjs
// cloudFixWait: CLOUD_STALL_SHARE of the ticket's ETA) passes from the send with no push and no reply,
// a reply on the PR (cloudFixReply) renewing the window from it, which counts it gone, and the try goes back to the queue for a new
// session (cloudFixRoute 'new'). A PR merged or closed meanwhile ends the ticket on it, done, its try
// finished by its PR's status read.
export function cloudFixPr(ctx, t, c, where) {
  const { dry: DRY, GH_REPO, q, report, shOut, sayWait, addDisputes, UNREADS } = ctx;
  const f = c.fix;
  const label = tryLabel(f);
  const got = shOut('gh', ['pr', 'view', String(f.pr), '--repo', GH_REPO, '--json', 'number,state,headRefOid,headRefName,title,url,createdAt,comments,reviews'], { proven: true });
  let v = null;
  try { v = got.ok ? JSON.parse(got.out) : null; } catch { v = null; }
  if (!v?.state || !v.headRefOid) {
    UNREADS.note({ key: t.key, pr: f.pr }, got.ok ? 'GitHub gave no state or head for it' : got.out);
    report.quiet.push(`${t.key}: its ${label} is out to cloud session ${where}, and PR #${f.pr} could not be read (${got.ok ? 'no state or head' : got.out.split('\n').pop()}); read again next pass`);
    return null;
  }
  UNREADS.got({ key: t.key, pr: f.pr });
  const { fix: _f, ...rest } = c;
  if (v.state !== 'OPEN') {
    const ended = v.state === 'MERGED' ? 'merged' : 'closed unmerged';
    if (!DRY) q('set', t.key, 'state=done', `cloud=${JSON.stringify(rest)}`, `result.pr=${f.pr}`, `result.summary=PR #${f.pr} ${ended} while its ${label} was out to its cloud session`);
    report.done.push(`${t.key}: PR #${f.pr} ${ended} while its ${label} was out to cloud session ${where}: done on it again`);
    return null;
  }
  if (v.headRefOid !== f.head) {
    // A review try's disputes are in the session's PR comments (cloud-worker.mjs CLOUD_DISPUTE_LINE).
    if (f.kind === 'review') addDisputes(t, commentMarkers({ comments: v.comments, reviews: v.reviews, opener: c.opener, since: f.sent_at }), f);
    return { number: v.number ?? f.pr, title: v.title, url: v.url, headRefName: v.headRefName, createdAt: v.createdAt };
  }
  const given = cloudFixWait(cloudEtaOf(ctx, t));
  const reply = cloudFixReply({ comments: v.comments, reviews: v.reviews, opener: c.opener, since: f.sent_at });
  const replied = reply ? `, its last reply at ${reply}` : '';
  // A session whose login is at a limit cannot work until that login's reset, so its window starts over
  // there: the reset is kept on the try (`fix.held_until`) whenever a pass finds the login at its limit,
  // within the window or past it, and the wait is measured from it once it has passed (from the pass that
  // found the limit gone, where it lifted before it: liftedAt). Otherwise the first pass after the reset
  // would hand the try on.
  const now = Date.now();
  const hold = ctx.cloudLoginHold(c);
  const heldUntil = hold?.until ?? liftedAt(f.held_until, now);
  if (heldUntil !== f.held_until && !DRY) q('set', t.key, `cloud=${JSON.stringify({ ...c, fix: { ...f, held_until: heldUntil } })}`);
  const lifted = hold ? NaN : Date.parse(heldUntil ?? '');
  const last = Date.parse(reply ?? f.sent_at);
  const sinceLift = Number.isFinite(lifted) && !(lifted < last);
  const waited = now - (sinceLift ? lifted : last);
  if (!(waited > given)) {
    const back = sinceLift ? `; its login's limit lifted ${wallTime(waited)} ago, and its window runs from there` : '';
    report.quiet.push(`${t.key}: its ${label} is out to cloud session ${where}, no push to PR #${f.pr} yet (${wallTime(Math.max(0, now - Date.parse(f.sent_at)) || 0)} since it was sent${replied}${back})`);
    return null;
  }
  const quiet = sinceLift ? `no push to PR #${f.pr} and no reply in ${wallTime(waited)} since its login's limit lifted`
    : reply ? `no push to PR #${f.pr} and no reply in ${wallTime(waited)} since its last reply` : `no push to PR #${f.pr} and no reply in ${wallTime(waited)}`;
  // A session quiet because its login is at a limit waits for that login's reset: a new writer would run
  // on another Claude login.
  if (hold) {
    sayWait('usage-reset', `${t.key}: its ${label} out to cloud session ${where} has ${quiet}, but its ${hold.why}, so it waits for that reset rather than going to a new writer`);
    return null;
  }
  if (DRY) { report.stalled.push(`${t.key}: its ${label} out to cloud session ${where} has ${quiet} (dry run: nothing recorded)`); return null; }
  // Counted gone: queued again with the try kept, so the next pass routes it to a new cloud session, or
  // a local worker as placement says. The head it was abandoned at is kept, so a push from it after this
  // is seen when the next writer starts (lateCloudPush).
  const done = abandonCloud(ctx, t, null, ['state=triaged', `result.pr=${f.pr}`], f.head);
  const outside = c.env ? ` (if it ends "wrong cloud environment", it started outside cloud environment ${c.env}: check config §3b "Cloud environment" names ${c.env}'s own id, which every start keeps to, and that ${c.env} was not archived, as Claude Code then starts its sessions in another)` : '';
  report.stalled.push(`${t.key}: its ${label} out to cloud session ${where} has ${quiet}${outside}, past the ${wallTime(given)} a sent fix is given, so ${done}. The next pass starts the try in a new cloud session, or a local worker where placement says local`);
  return null;
}

// A cloud session cannot reach this computer's upload queue, so its prompt has it push its Stage 5
// screenshots to `ref` on origin (cloud-worker.mjs shotsRef) and leave `_drag <file>_` cells in its PR.
// The screenshots at that ref's root are copied into the ticket's screenshot directory, where the undraft
// step's upload puts them in those cells as it does a local worker's (undraft.mjs cellCall `upload`).
// The ref is then deleted on origin where config §3 branch-delete allows; otherwise it is left, and said.
//   -> { n, dir, left } (n is 0 where the session pushed none), or { wait } naming why it is read again
export function fetchCloudShots(ctx, t, ref) {
  const { E, state: STATE, dry: DRY, main: MAIN, sh, shOut, lastLine, deleteOnOrigin } = ctx;
  const dir = ticketShotDir(t, STATE);
  const seen = shOut('git', ['-C', MAIN, 'ls-remote', 'origin', `refs/heads/${ref}`], { fresh: true });
  if (!seen.ok) return { wait: `whether its session pushed screenshots to ${ref} could not be read (${lastLine(seen.out)})` };
  const sha = seen.out.split(/\s+/)[0];
  if (!sha) return { n: 0, dir, left: null };
  if (DRY) return { n: 0, dir, left: `dry run: ${ref} is not fetched` };
  const local = `refs/desk-shots/${t.key}`;
  const got = shOut('git', ['-C', MAIN, 'fetch', '--no-tags', 'origin', `+refs/heads/${ref}:${local}`]);
  if (!got.ok) return { wait: `its screenshots on ${ref} could not be fetched (${lastLine(got.out)})` };
  let n = 0;
  try {
    const names = execFileSync('git', ['-C', MAIN, 'ls-tree', '-z', '--name-only', local], { encoding: 'utf8' }).split('\0')
      .filter((f) => E.SCREENSHOT_FILE.test(f) && !f.includes('/') && !f.startsWith('.'));
    mkdirSync(dir, { recursive: true });
    for (const f of names) { writeFileSync(join(dir, f), execFileSync('git', ['-C', MAIN, 'show', `${local}:${f}`], { maxBuffer: 256 * 1024 * 1024 })); n += 1; }
  } catch (e) { return { wait: `its screenshots on ${ref} could not be copied into ${dir} (${lastLine(e.message)})` }; }
  finally { sh('git', ['-C', MAIN, 'update-ref', '-d', local], { tolerant: true }); }
  return { n, dir, left: deleteOnOrigin(ref, sha) };
}

// The desk a cloud session ran, as its PR body names it (cloud-worker.mjs deskCommitOf): a desk finding
// where it is older than the release its session was brought to (`cloud.desk`; the installed one where
// none was recorded), so a release made while it worked is none. Judged against the checkout the
// installed release came from (installed.json `from`). Reported once per installed release (staleDeskId), not once per PR: a
// later PR on the same stale build, this pass or a later one, adds nothing.
function cloudDesk(ctx, t, pr, body) {
  const { report, deskFindings, state: STATE } = ctx;
  const reported = deskCommitOf(body);
  const installed = readInstalled();
  const older = (a, b) => {
    if (!installed?.from) return null;
    const args = ['-C', installed.from, 'merge-base', '--is-ancestor', a, b];
    const r = gitAnswer(args, () => spawnSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    return r.status === 0 ? true : r.status === 1 ? false : null;
  };
  const finding = staleDesk({ key: t.key, pr, reported, installed: t.cloud?.desk ?? installed?.commit, older });
  if (!finding) return;
  const { release, ...fields } = finding;
  const id = staleDeskId(release);
  if (deskFindings.some((e) => e.id === id) || hasFinding(STATE, id)) return;
  deskFindings.push(findingEntry({ finding: fields, source: 'pass', ticket: t.key, id }));
  report.advanced.push(`${t.key}: ${finding.what}: logged as a desk finding, once for this release`);
}

// Cloud PR `pr` (its `view`) its session marked unfinished (`mark`): the ticket stays running at stage
// cloud, recorded in `cloud.unfinished`, with no pr_at, so the next pass reads the PR again. Once CI on
// its head settles, its session is sent the results (cloud-worker.mjs cloudIdle); after
// CLOUD_IDLE_FOLLOWUPS with no push it is moved to this computer (issue-1689): pinned local
// (location=local, so no pass starts another cloud session for it) and triaged, so a local worker
// carries on from the PR's branch at origin's tip (fromCloudPr), naming the session it leaves.
export function cloudUnfinished(ctx, t, c, pr, view, mark, where) {
  const { dry: DRY, q, report, sayWait, cloudEnv, cloudOn } = ctx;
  const checks = latestPerCheck(normaliseRollup(view.statusCheckRollup));
  const last = (view.commits ?? []).at(-1);
  const head = view.headRefOid ?? last?.oid ?? null;
  const pushedAt = last?.committedDate ?? last?.authoredDate ?? pr.createdAt ?? null;
  // A session whose login is at its limit could not answer its last follow-up: the reset is kept
  // (`unfinished.held_until`) whenever a pass finds it so, within the follow-up's wait or past it. Once
  // that limit has lifted, the follow-up is counted unsent, so it is sent again and the session has its
  // full wait on its own login before it is moved. No hold here means lifted, never just unread:
  // cloudLoginHold holds to the kept reset while no recent reading shows the limit gone.
  const hold = ctx.cloudLoginHold(c);
  const { held_until: heldUntil, ...was } = c.unfinished ?? {};
  const prior = !c.unfinished ? null : heldUntil && !hold ? { ...was, sent: Math.max(0, (Number(was.sent) || 0) - 1) } : c.unfinished;
  const d = cloudIdle({ prior, pr: pr.number, head, pushedAt, checks });
  if (hold) d.record.held_until = hold.until;
  const keep = (record) => q('set', t.key, 'stage=cloud', `branch=${pr.headRefName}`, `cloud=${JSON.stringify({ ...c, unfinished: record })}`);
  const idle = `idle since ${d.record.pushed_at ?? 'its PR opened'}`;
  if (hold && d.act === 'park') {
    // Idle at its login's limit: it waits for that reset, since a local worker would run on another login.
    if (!DRY && c.unfinished?.held_until !== hold.until) keep(d.record);
    sayWait('usage-reset', `${t.key}: cloud session ${where} left PR #${pr.number} unfinished (${mark}) and is ${idle}, but its ${hold.why}, so it waits for that reset rather than moving to this computer`);
    return;
  }
  if (d.act === 'park') {
    // No fix try is out to the session any more: the ticket goes on in a local worker.
    const { unfinished: _u, fix: _f, ...rest } = c;
    const line = `cloud session ${where} left PR #${pr.number} unfinished (${mark}) and has not pushed since ${d.record.pushed_at ?? 'it opened'}, after ${d.record.sent} follow-ups, ` +
      `so it was moved to this computer: pinned local (queue.mjs set ${t.key} location=auto clears that), a local worker carries on from ${pr.headRefName}`;
    // start_place local too, so clearing the pin later (location=auto) never sends it back to the cloud.
    const at = new Date().toISOString();
    q('set', t.key, 'state=triaged', 'stage=null', 'session_id=null', 'location=local', `branch=${pr.headRefName}`,
      `cloud=${JSON.stringify({ ...rest, pr_at: pr.createdAt, moved_local_at: at })}`, `requeued_at=${at}`,
      `start_place=${JSON.stringify({ where: 'local', why: `moved here: cloud session ${where} went idle on PR #${pr.number}`, at })}`);
    report.advanced.push(`${t.key}: ${line}`);
    return;
  }
  if (d.act === 'send' && DRY) { sayWait('timer', `${t.key}: cloud PR #${pr.number} unfinished (${mark}), session ${idle}: ${d.why} (dry run: no follow-up sent)`); return; }
  if (d.act === 'send') {
    const sent = sendCloud(c.session, cloudFollowUpMsg({ pr: pr.number, head, mark, checks }), { env: cloudEnv(c) });
    if (sent.error) {
      keep(d.record);
      report.stalled.push(`${t.key}: cloud PR #${pr.number} unfinished (${mark}), session ${where} ${idle}: ${d.why}, but its follow-up could not be sent (${sent.error}); tried${cloudOn(c)}, and again next pass`);
      return;
    }
    const record = { ...d.record, sent: d.record.sent + 1, sent_at: new Date().toISOString() };
    keep(record);
    report.advanced.push(`${t.key}: cloud PR #${pr.number} unfinished (${mark}), session ${where} ${idle}: ${d.why}, so it was sent follow-up ${record.sent} of ${CLOUD_IDLE_FOLLOWUPS} with the check results,${cloudOn(c)}`);
    return;
  }
  keep(d.record);
  sayWait('timer', `${t.key}: cloud PR #${pr.number} unfinished (${mark}), waiting on its session ${where} (${idle}; ${d.why})`);
}

// The ETA a cloud ticket's stall check reads (cloud-worker.mjs cloudEta): its saved first estimate, or
// the forecast's typical slot time for its size. -> cloudEta's result
export function cloudEtaOf(ctx, t) {
  const { E, state: STATE } = ctx;
  let estimate = null;
  try { estimate = readEstimates(STATE).get(t.key) ?? null; } catch { /* no estimate: the typical slot time */ }
  const saved = cloudEta({ estimate });
  if (saved) return saved;
  let typicalH = null;
  try {
    const now = Date.now();
    let stages = [];
    try { stages = MS.forecastStages(E.repoStateOf(STATE)); } catch { /* none read */ }
    typicalH = typicalSlotHours({ history: recentHistory(readHistory(STATE) ?? [], now), stages, size: sizeOf(STATE, t.key), now });
  } catch { /* no history: no ETA */ }
  return cloudEta({ typicalH });
}

// When ticket `t`'s branch on origin was last committed to (ISO), or null with no branch there, or none
// read: cloudNudged and cloudStuck read a push from it. `strict` tells a failed read from no branch: null
// only where GitHub answered (a 404, or no commit date), undefined where the read itself failed.
function branchPushedAt(ctx, t, { strict = false } = {}) {
  const { sh, GH_REPO } = ctx;
  const head = t.branch ? sh('gh', ['api', `repos/${GH_REPO}/branches/${encodeURIComponent(t.branch)}`, '--jq', '.commit.commit.committer.date'], strict ? {} : { tolerant: true }) : '';
  if (/^\d{4}-\d\d-\d\dT/.test(head)) return head;
  return strict && head.startsWith('ERROR: ') && !/\(HTTP 404\)/.test(head) ? undefined : null;
}

// A kept reset `heldUntil` as a pass that finds its limit gone keeps it: `now` where that is before the
// reset, so every later pass counts the session's wait from the one moment it lifted; else as it was.
const liftedAt = (heldUntil, now = Date.now()) => (Date.parse(heldUntil ?? '') > now ? new Date(now).toISOString() : heldUntil);

// Cloud record `c` as the waits of a session with no PR read it. Where its login was at a limit that has
// lifted (`held_until`, liftedAt's), it reads as started then, and a nudge or retry sent before then as
// unsent, since the session could not answer it: each wait runs in full on its own login. For reading
// only: what is recorded is `c`.
//   -> c, or a copy with `started` moved, any earlier nudged_at and retried_at dropped, and `lifted` true
function sinceLift(c) {
  const lifted = Date.parse(c.held_until ?? '');
  if (!(lifted > Date.parse(c.started ?? ''))) return c;
  const after = (at) => (Date.parse(at ?? '') >= lifted ? at : undefined);
  return { ...c, started: new Date(lifted).toISOString(), nudged_at: after(c.nudged_at), retried_at: after(c.retried_at), lifted: true };
}

// issue-1974: a cloud session with no PR that the orchestrator names idle (--cloud-idle) and that has
// pushed nothing to origin: one nudge once §3b "Nudge an idle cloud session after (minutes)" has passed
// since its start, then, still idle with nothing pushed a window after it, parked for the person as a
// stuck cloud start, its session recorded abandoned and listed for archiving as queue.mjs stop does
// (abandonCloud), so a requeue starts it again in a new session (cloud-worker.mjs cloudIdleNudge). The
// branch is read from GitHub only once the window has passed. -> true where it acted or waits on its
// nudge, so the ETA retry (cloudStuck) sends nothing beside it; false leaves the session to that.
// `waits` is `c` as its windows are counted (sinceLift).
function cloudNudged(ctx, t, c, where, waits) {
  const { E, state: STATE, dry: DRY, q, report, cloudEnv, CLOUD_IDLE } = ctx;
  if (!CLOUD_IDLE.size) return false;
  let others = [];
  try { others = [...readPending(STATE), ...readEnded(STATE).values()]; } catch { /* none read: a name matches alone */ }
  if (!sessionIdle(CLOUD_IDLE, c, others)) return false;
  if (!ctx.nudgeWindow) {
    let raw = null;
    try { raw = E.configValue('cloud-idle-nudge'); } catch { /* no config: the default */ }
    ctx.nudgeWindow = cloudNudgeWindow(raw, E.CONFIG_ROWS['cloud-idle-nudge'].row);
    if (ctx.nudgeWindow.bad) report.quiet.push(ctx.nudgeWindow.bad);
  }
  const { nudgeWindow } = ctx;
  const args = { started: waits.started, nudged: waits.nudged_at ?? null, windowMs: nudgeWindow.ms };
  if (!cloudIdleNudge(args)) return false;
  const mins = `${Math.round(nudgeWindow.ms / 60_000)} min`;
  const branch = t.branch ?? 'its branch';
  // A failed read is never "nothing pushed": in a GitHub outage a session that pushed would be parked.
  const pushedAt = branchPushedAt(ctx, t, { strict: true });
  if (pushedAt === undefined) {
    report.quiet.push(`${t.key}: cloud session ${where} idle, but GitHub's read of ${branch} failed, so it is neither nudged nor parked this pass`);
    return true;
  }
  const act = cloudIdleNudge({ ...args, pushed: pushedAt != null });
  if (!act) return false;
  if (act === 'wait') {
    report.quiet.push(`${t.key}: cloud session ${where} idle with nothing pushed to ${branch}, nudged at ${c.nudged_at}; parked as a stuck cloud start if still so ${mins} after that`);
    return true;
  }
  if (act === 'park') {
    const head = `stuck cloud start: cloud session ${where} is idle with nothing pushed to ${branch}, ${mins} after desk nudged it at ${c.nudged_at}`;
    if (DRY) { report.stalled.push(`${t.key}: ${head} (dry run: not parked)`); return true; }
    const done = abandonCloud(ctx, t, null);
    const line = `${head}, so ${done}. Open the session to see what stopped it; queue.mjs requeue ${t.key} starts the ticket again in a new session`;
    q('park', t.key, '--act', 'requeue', line);
    report.parked.push(`${t.key}: ${line}`);
    return true;
  }
  if (DRY) { report.quiet.push(`${t.key}: cloud session ${where} idle with nothing pushed to ${branch} for over ${mins} (dry run: no nudge sent)`); return true; }
  const sent = sendCloud(c.session, CLOUD_NUDGE_MSG, { env: cloudEnv(c) });
  if (sent.error) {
    report.stalled.push(`${t.key}: cloud session ${where} idle with nothing pushed to ${branch} for over ${mins}, but its nudge could not be sent (${sent.error}); tried again next pass`);
    return true;
  }
  q('set', t.key, `cloud=${JSON.stringify({ ...c, nudged_at: new Date().toISOString() })}`);
  report.advanced.push(`${t.key}: cloud session ${where} idle with nothing pushed to ${branch} for over ${mins}: sent it one nudge to carry on, or push and open a draft PR naming what blocks it`);
  return true;
}

// Whether a cloud session with no PR may be stuck (cloud-worker.mjs cloudStall): past its ETA with no
// push for half that ETA, so it is sent one retry follow-up (`retry`), or, once one was sent, past its
// start plus its ETA plus half that again with no push since. The branch is read from GitHub only once
// that time has passed. `c` is its record as its waits are counted (sinceLift).
// -> { retry, why, margin }, or null
export function cloudStuck(ctx, t, c) {
  const { state: STATE } = ctx;
  const eta = cloudEtaOf(ctx, t);
  if (!cloudStall({ started: c.started, eta, retried: c.retried_at })) return null;
  // A failed read is never "nothing pushed", as in cloudNudged: the session waits for a pass that reads it.
  const lastPush = branchPushedAt(ctx, t, { strict: true });
  if (lastPush === undefined) return null;
  const s = cloudStall({ started: c.started, eta, lastPush, retried: c.retried_at });
  if (!s) return null;
  const was = eta.from === 'estimate' ? 'its saved estimate' : `the typical slot time for its size (${sizeOf(STATE, t.key)})`;
  const pushed = lastPush ? `no push to ${t.branch} since ${lastPush}` : `nothing pushed to ${t.branch ?? 'its branch'}`;
  return { retry: s.retry, margin: s.margin, why: `${pushed}, past its ETA of ${wallTime(eta.ms)} from its ${c.lifted ? 'login\'s limit lifting' : 'start'} (${was})${s.retry ? '' : ` plus ${wallTime(s.margin)}`}` };
}

// Removes from cloud PR `pr` (its `view`, gh pr view --json body,commits,comments,baseRefName,headRefName,author)
// what breaks the repo's rules, without asking: where `forbidden`, the attribution in its
// body and comments, and its commits rewritten as `author` with their attribution lines dropped wherever a
// commit carries a mark or another author. -> { did: [what it did] }, { wait } for a later pass to try
// again, or { park, did } naming why it stopped and what it had done by then.
export function scrubCloudPr(ctx, t, pr, view, { forbidden, author }) {
  const { E, state: STATE, dry: DRY, DEFAULT_BRANCH, GH_REPO, shOut, lastLine, conflictHandle, UNREADS } = ctx;
  // Whose PR it is comes first, so no park of someone else's PR puts the ticket on their branch. It is
  // the session's where desk's own login (§1 GitHub handle or §4 Review account) opened it, wherever its
  // branch: a cloud session names its own. On the branch the session was told to use, it is the
  // session's too, unless a person other than desk's login opened it.
  const head = view.headRefName || pr.headRefName;
  const opener = String(view.author?.login ?? '');
  // gh pr view gives an app's PR `author.is_bot` where GraphQL gives the `__typename` isBot reads.
  const bot = isBot({ login: opener, __typename: view.author?.is_bot === true ? 'Bot' : undefined });
  if (!loginIn(opener, conflictHandle) && !(head === t.branch && (bot || !conflictHandle))) {
    const logins = conflictHandle ? String(conflictHandle).split(',').map((x) => x.trim()).join(' or ') : 'the §1 GitHub handle, which is unset';
    return { foreign: true, park: `the pass will not rewrite or edit it: it is on ${head}${head === t.branch ? '' : `, not ${t.branch ?? 'the branch the session was given'}`}, and was opened by ${opener || 'an account not read'}, not ${logins}` };
  }
  const marked = (o) => forbidden && attributionFound(o).length > 0;
  const commits = marked({ commits: view.commits }) || authorMismatches(view, author).length > 0;
  let body = marked({ body: view.body });
  let comments = (view.comments ?? []).filter((x) => marked({ body: x?.body }));
  const rows = [...(commits ? ['git-force-with-lease'] : []), ...(body || comments.length ? ['pr-edit'] : [])].filter((k) => E.permission(k) !== 'yes');
  if (rows.length) return { park: `the pass may not remove it: config §3 ${rows.map((k) => `${E.permissionKey(k)} is "${E.permission(k)}"`).join(' and ')}` };
  if (commits && !author) return { park: 'its commits need rewriting as the repo identity, and neither §1 Git author nor the repo\'s git user.name and user.email is set' };
  if (DRY) return { wait: 'this is a dry run' };
  const did = [];
  if (commits) {
    const r = rewriteCloudCommits(ctx, t, head, view.baseRefName || DEFAULT_BRANCH, author, forbidden);
    if (!r.did) return r;
    did.push(r.did);
  }
  // The body and comments are edited from a copy read now, after the push, which sets CI and bots
  // adding their own sections: gh pr edit has no compare-and-swap, so an edit from the first read
  // would delete what they added since.
  let live = view;
  if (body || comments.length) {
    const got = shOut('gh', ['pr', 'view', String(pr.number), '--repo', GH_REPO, '--json', 'body,comments'], { fresh: true });
    try { live = got.ok ? JSON.parse(got.out) : null; } catch { live = null; }
    if (!live) {
      UNREADS.note({ key: t.key, pr: pr.number, type: 'pr-next' }, got.ok ? 'its body and comments were not JSON' : got.out);
      return { wait: `${did.length ? `the pass ${did.join(', ')}, and then ` : ''}could not read its body and comments again before editing them (${got.ok ? 'not JSON' : lastLine(got.out)})` };
    }
    body = marked({ body: live.body });
    comments = (live.comments ?? []).filter((x) => marked({ body: x?.body }));
  }
  if (body) {
    const file = join(STATE, 'cloud', `${t.key.replace(/[^\w.-]/g, '-')}-pr-${pr.number}-body.md`);
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${stripAttribution(live.body)}\n`); }
    catch (e) { return { park: `the pass could not write the PR body to ${file} (${lastLine(e.message)})`, did }; }
    const r = shOut('gh', ['pr', 'edit', String(pr.number), '--repo', GH_REPO, '--body-file', file]);
    if (!r.ok) return { park: `the pass's gh pr edit ${pr.number} --body-file ${file} was refused (${lastLine(r.out)})`, did };
    did.push('stripped it from the PR body');
  }
  for (const x of comments) {
    const id = /#issuecomment-(\d+)$/.exec(String(x?.url ?? ''))?.[1];
    if (!id) return { park: `the pass could not tell which comment to edit from its URL "${x?.url ?? ''}"`, did };
    const left = stripAttribution(x.body);
    const r = shOut('gh', ['api', '-X', left.trim() ? 'PATCH' : 'DELETE', `repos/${GH_REPO}/issues/comments/${id}`, ...(left.trim() ? ['-f', `body=${left}`] : [])]);
    if (!r.ok) return { park: `the pass could not ${left.trim() ? 'edit' : 'delete'} comment ${id} (${lastLine(r.out)})`, did };
    did.push(left.trim() ? `stripped it from comment ${id}` : `deleted comment ${id}, which was nothing but attribution`);
  }
  return { did };
}

// Rewrites the commits on cloud branch `head` that `base` lacks as `author` (cloud-worker.mjs
// rewriteCommits: same tree, checked by git diff) and force-pushes them with a lease on the head it fetched.
// A lease refused (the branch moved meanwhile) is tried once more from a new fetch. -> { did }, { wait }
// or { park }. The refs it fetches into are its own, deleted after.
export function rewriteCloudCommits(ctx, t, head, base, author, strip) {
  const { main: MAIN, PASS_AT, q, shOut, lastLine, previewSlot, keepSlot, freeSlot } = ctx;
  const ref = `refs/desk/cloud/${t.key.replace(/[^\w.-]/g, '-')}`;
  const git = (args, { env, input } = {}) => execGit('git', ['-C', MAIN, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...(env ? { env } : {}), input: input ?? '' });
  try {
    for (let i = 0; i < 2; i++) {
      const got = shOut('git', ['-C', MAIN, 'fetch', '--no-tags', 'origin', `+refs/heads/${base}:${ref}-base`, `+refs/heads/${head}:${ref}`]);
      if (!got.ok) return { wait: `the pass could not fetch ${head} to rewrite it (${lastLine(got.out)})` };
      const old = shOut('git', ['-C', MAIN, 'rev-parse', ref]);
      if (!old.ok) return { wait: `the pass could not read the ${head} it fetched (${lastLine(old.out)})` };
      let r;
      try { r = rewriteCommits(git, { head: old.out, base: `${ref}-base`, author, strip }); }
      catch (e) { r = { error: `the rewrite of ${head} failed (${lastLine(`${e.stderr ?? ''}` || e.message)})` }; }
      if (r.error) return { park: r.error };
      const slot = previewSlot(t, head);
      if (slot.wait) return { wait: `its rewritten push ${slot.wait}` };
      const pushed = shOut('git', ['-C', MAIN, 'push', `--force-with-lease=refs/heads/${head}:${old.out}`, 'origin', `${r.head}:refs/heads/${head}`]);
      if (pushed.ok) {
        keepSlot(slot);
        // Recorded with the rules it enforced, so a later recovery of the branch (busyWorktree) never pushes
        // back commits that break them.
        q('set', t.key, `pass_rewrite=${JSON.stringify({ sha: r.head, branch: head, at: PASS_AT, base, author: { name: author.name, email: author.email }, strip: Boolean(strip) })}`);
        return { did: `rewrote its ${r.n} commit(s) as ${author.name} <${author.email}> with the same tree (${head} ${old.out.slice(0, 9)} → ${r.head.slice(0, 9)})` }; // cut-ok: a sha
      }
      freeSlot(slot);
      if (!/stale info/.test(pushed.out)) return { park: `the pass's push of its rewritten commits to ${head} was refused (${lastLine(pushed.out)})` };
    }
    return { park: `the pass's lease on ${head} failed twice: the branch moved while it was rewritten` };
  } finally {
    for (const r of [ref, `${ref}-base`]) shOut('git', ['-C', MAIN, 'update-ref', '-d', r]);
  }
}
