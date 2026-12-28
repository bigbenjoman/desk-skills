// What the pass does with a finished cloud session: ends it once and watches its branch for a push after
// (endFinishedCloud); and with a push from a session desk had given up on, seen as a fix try's new writer
// starts (lateCloudPush), or told apart from that writer's own later (abandonedPushed). Each takes the
// pass context (pass/ctx.mjs) first and reads from it, at the call, the pass's state and helpers by their
// pass.mjs names (STATE, DRY and MAIN as its state, dry and main), the two calls that run the claude CLI
// (claudeHelp and endCloud) among them.
import {
  CLOUD_CLAIM_GRACE_MS,
  CLOUD_END_WATCH_MS,
  CLOUD_USAGE_WHY,
  archiveListed,
  claimedHead,
  cloudPushedAfter,
  endedAs,
  finishedCloud,
  goneClaims,
  madeHere,
  readArchived,
  readEnded,
  readPending,
  recordEnded,
  writerMade,
  writerSaid,
} from '../cloud-worker.mjs';
import { readArchive } from '../queue-store.mjs';
import {
  noTokens,
  wallTime,
} from '../worker-cost.mjs';
import { existsSync } from 'node:fs';

// A fix try's new writer starting on the PR of ticket `t`, whose head is `head` now, while `t.cloud` is
// still the session it replaces: where that session was given up on at another head (abandoned_head,
// abandonCloud), it pushed after it was recorded abandoned. Reported as a push after a session was ended
// is (endFinishedCloud), and recorded on its ended record, so needs-you asks the person to archive it with
// that reason (cloud-worker.mjs cloudArchiveAsks). Read only after the new writer has started: the head it
// was given up at is then dropped (`strip`, or by the caller's own write of the new session). With no push
// from it yet, its ended record is written to watch it from the head the new writer starts from, naming
// that writer (`writer`, cloud-worker.mjs madeHere / leaseRefused): endFinishedCloud reads every later move
// of the branch, and reports one that is not the new writer's as this one's (abandonedPushed). A new
// session leases its pushes against that head, and a local worker's unforced push is refused, so that push
// is never overwritten.
export function lateCloudPush(ctx, t, head, { strip = true, writer = null } = {}) {
  const { state: STATE, dry: DRY, q, report, sayWait, lastLine } = ctx;
  const c = t.cloud ?? {};
  if (!c.abandoned_head || !head) return;
  const { abandoned_head: was, ...rest } = c;
  if (!DRY && strip) { q('set', t.key, `cloud=${JSON.stringify(rest)}`); t.cloud = rest; }
  if (!c.abandoned_at || !c.session) return;
  const where = c.url ?? c.session;
  // `claim`, its id where it was told to claim its pushes: one it posts from `at` on is no writer's.
  const row = { key: t.key, session: c.session, name: c.name ?? null, url: c.url, branch: t.branch ?? null, at: c.abandoned_at, via: 'abandoned', ...(c.claim ? { claim: c.claim } : {}) };
  if (head === was) {
    if (DRY || !c.url || !writer || !t.branch) return;
    try { recordEnded(STATE, [{ ...row, head, writer }]); } catch (e) {
      sayWait('step', `${t.key}: cloud session ${where}, recorded abandoned, could not be put on watch for a push while its new writer works (${lastLine(String(e?.message ?? e))})`);
    }
    return;
  }
  report.stalled.push(`${t.key}: cloud session ${where} pushed ${t.branch ?? 'its branch'} to ${head.slice(0, 7)} after desk recorded it abandoned at ${c.abandoned_at}; ` +
    `the new writer starts from that head${DRY ? ' (dry run: nothing recorded)' : ', and needs-you asks you to archive the session'}`);
  if (DRY || !c.url) return;
  const at = new Date().toISOString();
  try {
    recordEnded(STATE, [{ ...row, head: was, pushed_at: at, pushed_head: head }]);
  } catch (e) { sayWait('step', `${t.key}: the push from cloud session ${where} after it was recorded abandoned could not be recorded (${lastLine(String(e?.message ?? e))})`); }
}

// Whether the move of watched abandoned session `e`'s branch to `head` (e.writer, lateCloudPush) is that
// session's push rather than a writer of ticket `t`'s since: -> { pushed: true, head } where it is,
// { writer: true } where the move is a writer's (the record then watches from `head`), { unclaimed }
// where no writer has claimed it yet (recorded on `e`, so its grace runs from when it was first seen),
// or { wait } where it cannot be told this pass. Whoever wrote the PR since (the first new writer, a
// later try's local worker or cloud session, the pass itself) is a writer, each told apart so:
//   the pass       its own rewrite of the branch (`t.pass_rewrite`, rewriteCloudCommits)
//   local worker   every commit the branch gained past e.head, not on the default branch, was made in
//                  the worktree it worked in (cloud-worker.mjs writerMade): the first writer's, or the
//                  ticket's own
//   cloud session  a `desk:pushed` PR comment since the first writer started names the head
//                  (cloud-worker.mjs writerSaid); every session on the PR after an abandoned one is
//                  told to claim each push (cloudFixPrompt, and a sent try's lease, sendCloudFix)
// A refused-lease comment that does not name the pass's rewrite, or a head no writer claims within
// CLOUD_CLAIM_GRACE_MS of being first seen, is the abandoned session's push. Every session pushes and
// comments as the same login, so each claim names its writer's id (writerId), and one posted by a
// session once desk gave it up or ended it (goneClaims, from `ended`, readEnded's, and the ticket's
// cloud record) is read as no writer's: this one's own, or a later writer's since given up on.
export function abandonedPushed(ctx, e, head, t, ended = new Map()) {
  const { shOut, lastLine, DEFAULT_BRANCH, GH_REPO } = ctx;
  const rewrite = t?.pass_rewrite?.sha ?? null;
  if (rewrite && rewrite === head) return { writer: true };
  const w = e.writer ?? {};
  for (const wt of [...new Set([w.worktree, t?.worktree].filter(Boolean))]) {
    if (!existsSync(wt) || !shOut('git', ['-C', wt, 'cat-file', '-e', `${head}^{commit}`]).ok) continue;
    const gained = shOut('git', ['-C', wt, 'rev-list', head, `^${e.head}`, `^refs/remotes/origin/${DEFAULT_BRANCH}`]);
    const log = shOut('git', ['-C', wt, 'reflog', '--format=%H %gs', 'HEAD']);
    if (!gained.ok || !log.ok) return { wait: `the worktree ${wt} could not be read (${lastLine((gained.ok ? log : gained).out)})` };
    if (writerMade(gained.out.split('\n').map((l) => l.trim()).filter(Boolean), madeHere(log.out))) return { writer: true };
  }
  const pr = w.pr ?? t?.result?.pr ?? t?.fix?.pr ?? null;
  let said = { pushed: [], refused: null };
  if (pr != null) {
    const got = shOut('gh', ['pr', 'view', String(pr), '--repo', GH_REPO, '--json', 'comments'], { proven: true });
    let comments = null;
    try { comments = got.ok ? JSON.parse(got.out)?.comments ?? [] : null; } catch { comments = null; }
    if (!comments) return { wait: `PR #${pr}'s comments could not be read (${got.ok ? 'no comments in its reply' : lastLine(got.out)})` };
    said = writerSaid(comments, w.started, goneClaims(e.key, [...ended.values(), e], t?.cloud));
  }
  if (said.refused && !(rewrite && said.refused.head && rewrite.startsWith(said.refused.head))) return { pushed: true, head };
  if (claimedHead(said.pushed, head)) return { writer: true };
  const seen = e.unclaimed?.head === head ? Date.parse(e.unclaimed.at) || Date.now() : Date.now();
  return Date.now() - seen > CLOUD_CLAIM_GRACE_MS ? { pushed: true, head } : { unclaimed: { head, at: new Date(seen).toISOString() } };
}

// A done ticket's cloud session (cloud-worker.mjs finishedCloud) is ended once, with the CLI's archive
// command where `claude --help` lists one and otherwise the closing follow-up, and recorded with its
// branch's head on origin then. An ended one is watched for a push past that head for CLOUD_END_WATCH_MS.
// needs-you asks the person to archive a session only where its end failed or it pushed after it
// (cloud-worker.mjs cloudArchiveAsks). The standing batch also takes those archived batches handed it.
export function endFinishedCloud(ctx) {
  const { E, state: STATE, dry: DRY, main: MAIN, QUEUE_FILE, queue, report, sayWait, shOut, lastLine, cloudEnv, claudeHelp, endCloud } = ctx;
  let rows = [];
  let ended = new Map();
  try {
    rows = finishedCloud(queue().tickets, readArchive(QUEUE_FILE).tickets, readArchived(STATE), E.batchName() == null ? readPending(STATE) : []);
    ended = readEnded(STATE);
  } catch (e) { sayWait('rerun', `cloud sessions: the finished ones could not be read (${lastLine(String(e?.message ?? e))})`); }
  // A done one still on watch as abandoned, with no push seen (`writer`, lateCloudPush: a local writer
  // keeps the ticket's session), was never ended, so it is ended as any done one is, and its end's
  // record replaces the watch.
  const onWatch = (e) => !!e?.writer && !e.pushed_at && !e.error;
  const toEnd = rows.filter((d) => d.done && (!ended.has(d.session) || onWatch(ended.get(d.session))));
  // An ended session is watched from its end. One recorded abandoned while a fix try's new writer works
  // its PR (`writer`, lateCloudPush) is watched from that writer's start, by the batch whose ticket it is
  // (the file is the repo's), whether or not it is listed in `rows`: every move is read, and one that is
  // not the writer's is reported (abandonedPushed).
  const tickets = queue().tickets ?? {};
  const mine = new Set(Object.keys(tickets));
  const watchFrom = (e) => Date.parse(e.writer?.started ?? e.at) || 0;
  const watched = [...new Map([...rows.map((d) => ended.get(d.session)), ...[...ended.values()].filter((e) => e.writer && mine.has(e.key))]
    .filter(Boolean).map((e) => [e.session, e])).values()]
    .filter((e) => e?.branch && !e.error && !e.pushed_at && Date.now() - watchFrom(e) <= CLOUD_END_WATCH_MS);
  if (toEnd.length || watched.length) {
    const ls = shOut('git', ['-C', MAIN, 'ls-remote', '--heads', 'origin'], { fresh: true });
    if (!ls.ok) {
      sayWait('rerun', `cloud sessions: ${toEnd.length} to end and ${watched.length} to watch wait for the next pass, as origin's branches could not be read (${lastLine(ls.out)})`);
    } else {
      const heads = new Map(ls.out.split('\n').map((l) => l.trim().split(/\s+/)).filter((p) => p.length === 2 && p[1].startsWith('refs/heads/'))
        .map(([sha, ref]) => [ref.slice('refs/heads/'.length), sha]));
      const at = new Date().toISOString();
      const records = [];
      const unresolved = new Set();
      for (const e of watched) {
        const head = cloudPushedAfter(e, heads);
        if (!head) continue;
        if (e.writer) {
          const who = abandonedPushed(ctx, e, head, tickets[e.key], ended);
          // Not told yet: its session is not ended below this pass, as the end's record would replace
          // the watch and lose the move.
          if ('wait' in who || who.unclaimed) unresolved.add(e.session);
          if ('wait' in who) {
            report.quiet.push(`${e.key}: cloud session ${e.url}, recorded abandoned, may have pushed ${e.branch} to ${head.slice(0, 7)}: ${who.wait}; read again next pass`);
            continue;
          }
          if (who.unclaimed) {
            report.quiet.push(`${e.key}: ${e.branch} moved to ${head.slice(0, 7)}, which its new cloud session has not yet said it pushed; unclaimed past ${wallTime(CLOUD_CLAIM_GRACE_MS)} from ${who.unclaimed.at}, it is taken as abandoned session ${e.url}'s push`);
            if (!DRY && e.unclaimed?.head !== head) records.push({ ...e, unclaimed: who.unclaimed });
            continue;
          }
          if (who.writer) { if (!DRY) records.push({ ...e, head, unclaimed: null }); continue; }
          records.push({ ...e, pushed_at: at, pushed_head: who.head });
          report.stalled.push(`${e.key}: cloud session ${e.url} pushed ${e.branch} to ${String(who.head).slice(0, 7)} after desk recorded it abandoned at ${e.at}, while its new writer worked the PR${DRY ? ' (dry run: nothing recorded)' : ': needs-you asks you to archive it'}`);
          continue;
        }
        records.push({ ...e, pushed_at: at, pushed_head: head });
        report.stalled.push(`${e.key}: cloud session ${e.url} pushed ${e.branch} to ${head.slice(0, 7)} after desk ${endedAs(e)} at ${e.at}${DRY ? ' (dry run: nothing recorded)' : ': needs-you asks you to archive it'}`);
      }
      const archive = toEnd.length && !DRY ? archiveListed(claudeHelp()) : false;
      for (const d of toEnd) {
        if (DRY) { report.advanced.push(`${d.key}: cloud session ${d.url} is finished (dry run: not ended)`); continue; }
        if (unresolved.has(d.session)) { report.quiet.push(`${d.key}: cloud session ${d.url} is finished, and is ended once the move of ${d.branch} read above is told apart`); continue; }
        const got = endCloud(d.session, { archive, env: cloudEnv({ login: d.login }) });
        const head = d.branch ? heads.get(d.branch) ?? null : null;
        // Over a watch record (onWatch), the end replaces it: an ended session is watched from its end.
        // Its id (writerId) is kept: a claim it posts once ended is no writer's (abandonedPushed).
        const live = tickets[d.key]?.cloud;
        const claim = ended.get(d.session)?.claim ?? (live?.session === d.session ? live.claim : null) ?? null;
        // Its token use as the session ends, in a local worker's record shape: unread (CLOUD_USAGE_WHY) until
        // its usage hook's ref is collected (usage-ledger.mjs recordCloudUsage).
        records.push({ key: d.key, session: d.session, name: d.name ?? null, url: d.url, branch: d.branch ?? null, head, at, via: got.via, writer: null, unclaimed: null, usage: noTokens(CLOUD_USAGE_WHY), ...(claim ? { claim } : {}), ...(got.error ? { error: got.error } : {}) });
        const how = got.via === 'archive' ? 'ended, archived with claude archive' : 'is finished: sent no message, as a session with nothing left to do needs no stop';
        if (got.error) report.stalled.push(`${d.key}: cloud session ${d.url} could not be ended (claude archive: ${got.error}): needs-you asks you to archive it`);
        else report.advanced.push(`${d.key}: cloud session ${d.url} ${how}${d.branch ? `; a push to ${d.branch} after it goes on needs-you` : ''}`);
      }
      if (!DRY && records.length) {
        // A file that cannot be read stays so whatever the next pass does: that is the person's to fix.
        try { recordEnded(STATE, records); } catch (e) {
          const why = lastLine(String(e?.message ?? e));
          if (e?.unreadable) sayWait('step', `cloud sessions: what was ended could not be recorded (${why})`);
          else sayWait('rerun', `cloud sessions: what was ended could not be recorded (${why}); the next pass tries again`);
        }
      }
    }
  }
}
