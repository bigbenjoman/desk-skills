// The post-merge watch. For WATCH_DAYS after a ticket's PR merges, a revert of it on the default
// branch, or a default-branch run that fails within RED_HOURS of the merge, is recorded against the
// ticket in <state>/post-merge.jsonl. A merge's runs are the default branch's push runs on its merge
// commit, matched by commit in one paged list of the branch's push runs since the earliest merge still
// read, so the reads do not grow with the merges: a scheduled or workflow_run run on that commit is not
// the merge's doing. A failure its workflow has since gone green
// on, in a later push run on the default branch, is recorded as recovered rather than red.
// The queue maps a PR to its ticket and its merge time. Appended only, one line per record:
//   {kind: 'revert',   ticket, pr, merged_at, commit, subject, at}
//   {kind: 'red_main', ticket, pr, merged_at, run: {id, name, url, created_at}, at}
//   {kind: 'red_recovered', ticket, pr, merged_at, run, green: {id, url, created_at}, at}   a red_main
//       run (recorded or not) whose workflow's newest completed push run since is green
//   {kind: 'scan', at, complete, why?, deploys_unread?, unshipped?, left?, partial?, runs_done?}   the next scan is
//       due SCAN_EVERY_MS after it. `unshipped` says why a watched merge got no staging or production time.
//       A scan writes one, incomplete, as it starts, so a pass killed mid-scan still puts the next a day
//       off, and another when it ends. A scan stops at SCAN_BUDGET_MS, or the pass's deadline if sooner;
//       `left` names the merges it did not reach (ticket#pr), which the next scan reads first, and
//       `partial` those of them it stopped part-way through, which the next scan reads last. After a
//       line naming merges `left`, the next scan is due SCAN_RETRY_MS on, not a day.
//       `runs_done` names the merges whose runs it read once their RED_HOURS had passed (ticket#pr@sha):
//       no later scan reads them again
// A scan that could not read a source says so on its scan line and records nothing from that source.
// The scan also records when each watched merge shipped, from deployment records alone (ship-times.mjs,
// which has those records' shapes). A deployment not read is `deploys_unread`, never `complete: false`,
// which says reverts and red runs may have been missed. The deployments whose outcome can no longer
// change are kept in <state>/ship-deploys.json (shipReader's `final`), rewritten by each scan, so the next
// scan does not read them again.
import { readFileSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { everyTicket, mergedPrs } from './queue-store.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { jsonEvents } from './jsonl-rows.mjs';
import { promotionPr } from './batch-state.mjs';
import { repoOfPr } from './pass/pr-status.mjs';
import { configValue, ownerRepoFromUrl, previewTeam } from './desk-env.mjs';
import { shipReader, shipTargets, ghDeploys, vercelProduction, firstLine, TARGETS } from './ship-times.mjs';
// gh with a buffer a page of runs fits in: one can pass spawnSync's 1 MiB default.
import { gh as ghRead } from './gate.mjs';

export const FILE = 'post-merge.jsonl';
export const WATCH_DAYS = 14;
export const RED_HOURS = 24;
export const SCAN_EVERY_MS = 86_400_000;
// A scan that stopped at its budget with merges left is due again this long after, so the merges it
// did not reach are read within hours while a slow scan still runs in at most one pass an hour.
export const SCAN_RETRY_MS = 3_600_000;
// A scan is not started with less than this before the pass's soft deadline (pass/repo-watches.mjs):
// one cut short at once would read next to nothing and still count as the hour's scan.
export const SCAN_MIN_MS = 2 * 60_000;
// A scan's reads stop after this, well inside the pass's own limit (supervisor.mjs PASS_TIMEOUT_MS).
export const SCAN_BUDGET_MS = 5 * 60_000;
// A run created inside a merge's RED_HOURS can still be going this much later.
const RUN_SLACK_MS = 6 * 3_600_000;
const DAY_MS = 86_400_000;
const RUN_PAGE = 100;
export const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);

export const postMergePath = (state) => join(state, FILE);
export const DEPLOYS_FILE = 'ship-deploys.json';

// The deployments an earlier scan read to a final outcome, or none where the file is missing or torn.
export function readShipDeploys(state) {
  try {
    const d = JSON.parse(readFileSync(join(state, DEPLOYS_FILE), 'utf8'));
    return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  } catch { return {}; }
}

export function readPostMerge(state) {
  const path = postMergePath(state);
  return existsSync(path) ? jsonEvents(readFileSync(path, 'utf8')) : [];
}

// The PR a commit subject reverts, or null: `Revert "<title> (#N)"` (a squash merge, with or without
// the revert's own ` (#M)` after it) or `Revert "Merge pull request #N from …"` (a merge commit). A
// revert of a revert puts the change back, so it reverts nothing.
export function revertedPr(subject) {
  const m = /^Revert "(.*)"/.exec(String(subject ?? ''));
  return m ? landedPr(m[1]) : null;
}

// Every ticket in the queue with a merged PR, archived ones included (a merged ticket is archived
// within a pass of its merge): [{ticket, pr, merged_at, own, base, promotion, repo}]. `own` is the merge
// commit the pass read from the PR (pr_status.merge_commit) or null, `base` the branch it merged into,
// and `promotion` the promotion PR that took a batch child on (batch-state promotionPr) or null.
// `merged_at` is the ticket's first merge, so a reworked ticket's `promotion` may predate this PR:
// `shipPromotion` is the first after this PR's own merge (prMergeRead), null where unread, and
// `pr_merged_at` that merge's time (the recorded merge of this PR, else its status's, else merged_at).
// `repo` is the owner/name its PR status url names ('' for a url naming none), or null with no url: a
// ticket done on another repo's PR (needs-you's elsewhereDone) keeps that PR's url, and this repo's
// reverts and runs are not its own, though its PR may have the same number as one of this repo's.
export function mergedTickets(queue) {
  const out = [];
  for (const [ticket, t] of Object.entries(everyTicket(queue))) {
    const pr = mergedPr(t);
    // Its status's facts are this PR's only where it names it: the merge may be an earlier PR's (mergedPr).
    const st = t.pr_status?.pr == null || Number(t.pr_status.pr) === pr ? t.pr_status : null;
    const own = SHA40.test(String(st?.merge_commit ?? '')) ? st.merge_commit : null;
    const url = st ? st.url : mergedPrs(t).find((x) => x.pr === pr)?.url;
    const base = (st ? st.base : Number(t.merge?.pr) === pr ? t.merge.base : null) ?? null;
    if (pr) {
      out.push({ ticket, pr, merged_at: t.merged_at, pr_merged_at: prMergedAt(t, pr), own, base, promotion: promotionPr(queue, t),
        shipPromotion: promotionPr(queue, { merged_at: prMergeRead(t, pr) }), repo: url ? ownerRepoFromUrl(repoOfPr(url)) ?? '' : null });
    }
  }
  return out;
}
const SHA40 = /^[0-9a-f]{40}$/;
// When ticket t's PR pr merged, as read for that PR: its recorded merge (queue.mjs merged), else its PR
// status, each only where it names that PR; null where neither does.
export const prMergeRead = (t, pr) => (Number(t.merge?.pr) === pr && t.merge?.at) || (Number(t.pr_status?.pr) === pr && t.pr_status?.merged_at) || null;
// The same, else the ticket's first merge. The one rule for it: the watch here, the held Done move's
// expiry (pass/done-when.mjs) and the promotion that lands it (pass.mjs) all date that merge by it.
export const prMergedAt = (t, pr) => prMergeRead(t, pr) || t.merged_at;

// The commit that put merge `m`'s code on the default branch, among `commits` (the default branch's,
// since the watch began), and when it landed: its own merge commit, else its promotion PR's, else the
// commit whose subject lands either PR. -> { sha, at } or null.
// Only the default branch's own commits count (`first` false marks one a merged side branch brought in).
function landing(m, all) {
  const commits = all.filter((c) => c.first !== false);
  const on = (sha) => (sha && commits.some((c) => c.sha === sha) ? sha : null);
  const by = (pr) => (pr == null ? null : commits.find((c) => landedPr(c.subject) === Number(pr))?.sha ?? null);
  const p = m.promotion;
  const own = on(m.own) ?? by(m.pr);
  if (own) return { sha: own, at: m.merged_at };
  const promoted = on(p?.merge_commit) ?? by(p?.pr);
  return promoted ? { sha: promoted, at: p.merged_at } : null;
}

// The PR a default-branch commit subject lands, or null: `<title> (#N)` (a squash merge) or
// `Merge pull request #N from …` (a merge commit).
export function landedPr(subject) {
  const s = String(subject ?? '');
  if (s.startsWith('Revert "')) return null;
  const n = /^Merge pull request #(\d+)\b/.exec(s) ?? /\(#(\d+)\)\s*$/.exec(s);
  return n ? Number(n[1]) : null;
}

// Whether owner/name `name` is this repo, `repo` (origin's spelling). A rename leaves origin, and every
// PR url recorded before it, on the old name, while later PR urls name the new one, so a name spelt
// otherwise than origin is judged by the repo GitHub resolves each to now (`resolveRepo(name)` gives
// GitHub's url for it, following a rename). A name GitHub does not resolve is judged by its spelling,
// and `why` says so: the scan is then incomplete, as it may have left out one of this repo's tickets.
function repoJudge(repo, resolveRepo, why) {
  const now = new Map();
  const resolved = (name) => {
    const k = name.toLowerCase();
    if (!now.has(k)) {
      let r = k;
      if (resolveRepo) {
        try { r = ownerRepoFromUrl(resolveRepo(name))?.toLowerCase() ?? ''; if (!r) throw new Error('not a repo url'); }
        catch (e) { r = k; why.push(`${name} not looked up on GitHub, so judged by that name: ${firstLine(e)}`); }
      }
      now.set(k, r);
    }
    return now.get(k);
  };
  return (name) => !!name && (name.toLowerCase() === repo.toLowerCase() || resolved(name) === resolved(repo));
}

// Queue ticket `t`'s merged PR number, or null when it has none merged. Where its current PR was last read
// closed, the merge is the one recorded (queue.mjs merged, which leaves that reading as it was), else the
// first PR it kept when it went round again (merged_pr), whose merge its merged_at is. One done by another
// ticket's PR (done_by) has that PR's merge as its merged_at, so with no merge of its own it has none.
export const mergedPr = (t) => {
  let pr = Number(t?.pr_status?.pr ?? t?.result?.pr);
  const state = t?.pr_status?.state;
  const other = t?.done_by?.pr ?? null;
  if (state === 'CLOSED' || (other != null && Number(other) !== pr && state !== 'MERGED')) {
    const own = [t.merge?.pr, mergedPrs(t)[0]?.pr].find((n) => n != null && Number(n) !== Number(other ?? NaN));
    if (own == null && other != null) return null;
    pr = Number(own ?? pr);
  }
  return Number.isInteger(pr) && pr > 0 && Number.isFinite(Date.parse(t?.merged_at)) ? pr : null;
};

const recordKey = (r) => (r.kind === 'revert' ? `${r.ticket}|revert|${r.commit}` : ['red_main', 'red_recovered'].includes(r.kind) ? `${r.ticket}|${r.kind}|${r.run?.id}` : null);

// The records a scan finds. `commits` are [{sha, at, subject, first}] from the default branch; `runs` are
// [{id, name, url, conclusion, created_at, event, workflow_id, sha}], each on the commit `sha` it was
// read for, or null when none could be read. A merge's `sha` and `landed_at` are where and when its code
// reached the default branch: a push run on that commit failing within RED_HOURS of then is the merge's.
export function findRecords({ merges, commits, runs, at }) {
  // A PR can be recorded on more than one ticket, so its revert is each one's.
  const byPr = new Map();
  for (const m of merges) byPr.set(m.pr, [...(byPr.get(m.pr) ?? []), m]);
  const found = [];
  for (const c of commits) {
    for (const m of byPr.get(revertedPr(c.subject)) ?? []) {
      const gap = Date.parse(c.at) - Date.parse(m.merged_at);
      if (gap >= 0 && gap <= WATCH_DAYS * DAY_MS) found.push({ kind: 'revert', ticket: m.ticket, pr: m.pr, merged_at: m.merged_at, commit: c.sha, subject: c.subject, at });
    }
  }
  for (const r of runs ?? []) {
    if (!FAILED.has(r.conclusion) || r.event !== 'push') continue;
    for (const m of merges.filter((x) => x.sha && x.sha === r.sha)) {
      const gap = Date.parse(r.created_at) - Date.parse(m.landed_at ?? m.merged_at);
      if (gap > 0 && gap <= RED_HOURS * 3_600_000) {
        found.push({ kind: 'red_main', ticket: m.ticket, pr: m.pr, merged_at: m.merged_at, run: { id: r.id, name: r.name, url: r.url, created_at: r.created_at }, workflow_id: r.workflow_id, at });
      }
    }
  }
  return found;
}

// When the next scan is due (epoch ms; -Infinity with no scan yet): SCAN_EVERY_MS after the newest scan
// line, or SCAN_RETRY_MS after it where that line names merges `left`. A scan's started line and one
// stopped by an error name none, so a pass killed mid-scan, or a scan that throws, still waits the day.
const nextScan = (have) => {
  const last = have.filter((r) => r.kind === 'scan' && Number.isFinite(Date.parse(r.at))).reduce((a, r) => (a && Date.parse(a.at) > Date.parse(r.at) ? a : r), null);
  return last ? Date.parse(last.at) + (Array.isArray(last.left) && last.left.length ? SCAN_RETRY_MS : SCAN_EVERY_MS) : -Infinity;
};
// A merge a day older than the watch is still read, so a scan a day late misses nothing in it.
// A batch child's code reaches the default branch with its promotion, so its watch runs from that merge:
// the one that carried its current PR, once reworked. Any other runs from its current PR's own merge, as
// a held Done move's expiry does (pass/done-when.mjs), and so does a child whose only known promotion
// predates that merge. No deployment before this holds the merge's code, so its ship times are read
// from here too (ship-times.mjs): never from earlier than the watch, or one long-merged child could
// send the deployment listing past its page cap and cost every merge its time.
const watchFrom = (m) => {
  const p = m.shipPromotion?.merged_at ?? m.promotion?.merged_at;
  return p && Date.parse(p) > Date.parse(m.pr_merged_at) ? p : m.pr_merged_at;
};
const watched = (queue, now) => mergedTickets(queue).filter((m) => now - Date.parse(watchFrom(m)) <= (WATCH_DAYS + 1) * DAY_MS);

// Whether a scan is due and has a merge to watch: the supervisor runs a pass for it on an idle batch,
// which would otherwise run none, so the watch lasts its WATCH_DAYS after the batch's last merge. A
// Done move the merge driver held (pass/done-when.mjs) counts too: only a pass makes it.
export function postMergeDue({ state, queue, now = Date.now() }) {
  return now >= nextScan(readPostMerge(state))
    && (watched(queue, now).length > 0 || Object.values(queue?.tickets ?? {}).some((t) => t?.done_when === 'due'));
}

// One scan, if one is due: `log(sinceIso)` gives the default branch's commits since then,
// `runs(sha, { wanted, over })` the default branch's runs on one commit (`wanted` is every commit this
// scan asks for with when it landed, so a reader can list them together), each throwing when it cannot
// read all of them,
// and `latest(workflowId)` that workflow's newest completed push run on the default branch, or null.
// Each merge's runs are read on the commit that put its code there (landing). A batch child merged into
// another branch (`branch` names the default) whose promotion has not merged is not there yet: it has
// no runs to read. Given `repo` (origin's owner/name), a ticket whose PR url names another repo is left
// out (repoJudge, with `resolveRepo`).
// `targets` and `deploys` are shipReader's; with no target configured, no deployment is read.
// The reads stop at `budgetMs` on `clock`, or at `deadline` (epoch ms on that clock) if sooner.
// -> {ran, written: [records], line}
export function postMergeScan({ state, queue, now = Date.now(), ...rest }) {
  const have = readPostMerge(state);
  if (now < nextScan(have)) return { ran: false, written: [], line: null };
  const at = new Date(now).toISOString();
  const append = (lines) => { mkdirSync(state, { recursive: true }); appendFileSync(postMergePath(state), lines.map((l) => `${JSON.stringify(l)}\n`).join('')); };
  append([{ kind: 'scan', at, complete: false, why: 'started: the scan line after this one is its result, and with none the pass ended mid-scan' }]);
  try { return scan({ state, queue, have, at, now, append, ...rest }); }
  catch (e) {
    append([{ kind: 'scan', at, complete: false, why: `stopped by an error: ${firstLine(e)}` }]);
    return { ran: true, written: [], line: `post-merge watch: scan stopped by an error (${firstLine(e)})` };
  }
}

const mergeKey = (m) => `${m.ticket}#${m.pr}`;
const runsKey = (m) => `${mergeKey(m)}@${m.sha}`;

function scan({ state, queue, have, at, now, append, log, runs, latest = () => null, branch = null, repo = null, resolveRepo = null, targets = [], deploys = null,
  budgetMs = SCAN_BUDGET_MS, deadline = null, clock = Date.now }) {
  const stopAt = Math.min(clock() + budgetMs, deadline ?? Infinity);
  const why = [];
  const here = repo ? repoJudge(repo, resolveRepo, why) : null;
  // The merges the last scan to stop early did not reach come first, in its order, then the ones it read:
  // a round, so each is read within a few scans. One it stopped part-way through comes last, so its walk,
  // which goes on where it stopped, holds up no other merge.
  const lastStop = have.filter((r) => r.kind === 'scan' && Array.isArray(r.left)).at(-1);
  const lastLeft = lastStop?.left ?? [];
  const lastPartial = new Set(lastStop?.partial ?? []);
  const place = (m) => { const k = mergeKey(m), i = lastLeft.indexOf(k); return i < 0 ? lastLeft.length : lastPartial.has(k) ? lastLeft.length + 1 + i : i; };
  const merges = watched(queue, now).filter((m) => !here || m.repo === null || here(m.repo)).sort((a, b) => (place(a) - place(b)) || 0);
  const runsDone = new Set(have.flatMap((r) => (r.kind === 'scan' && Array.isArray(r.runs_done) ? r.runs_done : [])));
  let commits = [];
  let runList = null;
  const runsRead = [];
  const left = [];
  const partial = [];
  let ships = { written: [], unshipped: [], unread: [] };
  if (merges.length) {
    // An hour early, so a merge commit dated a moment before the PR's merge time is in the log.
    const since = new Date(Math.min(...merges.map((m) => Date.parse(m.merged_at))) - 3_600_000).toISOString();
    let logged = true;
    try { commits = log(since); } catch (e) { logged = false; why.push(`default-branch log not read: ${firstLine(e)}`); }
    // A merge's own commit and the one that put it on the default branch: a deployment of either holds it.
    const shas = (m) => [...new Set([m.own, landing({ ...m, promotion: m.shipPromotion }, commits)?.sha].filter(Boolean))];
    const shipping = targets.length && deploys ? merges.map((m) => ({ ...m, shas: shas(m), from: watchFrom(m) })) : [];
    const reader = shipping.length ? shipReader({ merges: shipping, have, targets, deploys, at, over: () => clock() >= stopAt, final: readShipDeploys(state) }) : null;
    const unread = [];
    // Where each merge landed: undefined for one not on the default branch yet, null for one with no commit there.
    const lands = merges.map((m) => (branch && m.base && m.base !== branch && !m.promotion ? undefined : logged ? landing(m, commits) : null));
    // A reworked ticket's first merge can be months back: its runs are read on their own, so the list of
    // the rest never reaches back past the watch.
    const listFrom = now - (WATCH_DAYS + 1) * DAY_MS;
    // The run list is one read, inside the first merge's that needs its runs: it takes no more than half
    // the time left once it is under way, so a long one still leaves the deployments, and the merges it
    // did reach, their share of the scan.
    let listStop = null;
    const ask = { wanted: merges.flatMap((m, i) => (lands[i]?.sha && Date.parse(lands[i].at) >= listFrom && !runsDone.has(runsKey({ ...m, sha: lands[i].sha }))
      ? [{ sha: lands[i].sha, at: lands[i].at }] : [])),
      over: () => clock() >= (listStop ??= (clock() + stopAt) / 2) };
    merges.forEach((m, i) => {
      if (clock() >= stopAt) { left.push(m); return; }
      if (lands[i] !== undefined) {
        const l = lands[i];
        m.sha = l?.sha ?? null; m.landed_at = l?.at ?? null;
        if (!m.sha) unread.push(`#${m.pr}: no merge commit${logged ? ' on the default branch' : ' (the log was not read)'}`);
        else if (!runsDone.has(runsKey(m))) {
          try { (runList ??= []).push(...runs(m.sha, ask).map((r) => ({ ...r, sha: m.sha }))); runsRead.push(m); }
          catch (e) { unread.push(`#${m.pr} at ${m.sha.slice(0, 12)}: ${firstLine(e)}`); }
        }
      }
      if (reader) {
        try { if (!reader.judge(shipping[i])) partial.push(m); } catch (e) { ships.unread.push(firstLine(e)); }
      }
    });
    if (unread.length) why.push(`default-branch runs not read: ${unread.join('; ')}`);
    // A merge stopped part-way goes behind the ones not started, so a walk longer than the budget holds
    // up no other merge.
    left.push(...partial);
    if (left.length) why.push(`stopped at its time budget: ${merges.length - left.length} of ${merges.length} merges read, ${left.length} left for the next scan`);
    if (reader) {
      const { final, ...done } = reader.done();
      ships = { ...done, unread: [...done.unread, ...ships.unread] };
      try { writeJsonAtomic(join(state, DEPLOYS_FILE), final); } catch (e) { ships.unread.push(`${DEPLOYS_FILE} not written: ${firstLine(e)}`); }
    }
  }
  const newest = new Map();
  const unrecovered = [];
  const found = findRecords({ merges, commits, runs: runList, at }).map(({ workflow_id: wf, ...r }) => {
    if (r.kind !== 'red_main' || wf == null) return r;
    // One read a workflow, past the budget but never the pass's deadline: a red run whose workflow went
    // green is said so, and one not looked up keeps its merge's runs read until it is.
    if (!newest.has(wf)) {
      if (deadline != null && clock() >= deadline) { newest.set(wf, null); unrecovered.push(`workflow ${wf}: past the pass's deadline`); }
      else { try { newest.set(wf, latest(wf)); } catch (e) { newest.set(wf, null); unrecovered.push(`workflow ${wf}: ${firstLine(e)}`); } }
    }
    const g = newest.get(wf);
    return g?.conclusion === 'success' && Date.parse(g.created_at) > Date.parse(r.run.created_at)
      ? { ...r, kind: 'red_recovered', green: { id: g.id, url: g.url, created_at: g.created_at } } : r;
  });
  if (unrecovered.length) why.push(`later runs not read: ${unrecovered.join('; ')}`);
  const seen = new Set(have.map(recordKey).filter(Boolean));
  const written = found.filter((r) => !seen.has(recordKey(r)) && seen.add(recordKey(r)));
  const complete = !why.length;
  // Runs read past their window add nothing later, unless a red one still waits for its workflow to go green.
  const red = new Set();
  for (const r of [...have, ...written]) {
    const k = `${r.ticket}#${r.pr}|${r.run?.id}`;
    if (r.kind === 'red_main') red.add(k); else if (r.kind === 'red_recovered') red.delete(k);
  }
  const redOf = (m) => [...red].some((k) => k.startsWith(`${mergeKey(m)}|`));
  // A run still going is read again, however long it runs.
  const going = (m) => (runList ?? []).some((r) => r.sha === m.sha && (r.status ? r.status !== 'completed' : r.conclusion == null));
  const closed = runsRead.filter((m) => now - Date.parse(m.landed_at ?? m.merged_at) > RED_HOURS * 3_600_000 + RUN_SLACK_MS && !redOf(m) && !going(m)).map(runsKey);
  const record = { kind: 'scan', at, complete, ...(complete ? {} : { why: why.join('; ') }),
    ...(ships.unread.length ? { deploys_unread: ships.unread.join('; ') } : {}), ...(ships.unshipped.length ? { unshipped: ships.unshipped } : {}),
    ...(left.length ? { left: left.map(mergeKey) } : {}), ...(partial.length ? { partial: partial.map(mergeKey) } : {}), ...(closed.length ? { runs_done: closed } : {}) };
  append([...written, ...ships.written, record]);
  const named = written.map((r) => `${r.ticket} ${r.kind === 'revert' ? `reverted by ${r.commit.slice(0, 12)}`
    : r.kind === 'red_recovered' ? `red main in run ${r.run.id}, since green in run ${r.green.id}` : `red main in run ${r.run.id}`}`);
  named.push(...ships.written.map((r) => (r.kind === 'shipped' ? `${r.ticket} on ${TARGETS[r.target]} at ${r[`${r.target}_at`]}`
    : `${r.ticket} rolled back from ${TARGETS[r.target]} (${r.why})`)));
  const notes = [
    ...(complete ? [] : [`scan incomplete (${why.join('; ')})`]),
    ...(ships.unread.length ? [`deployments not read (${ships.unread.join('; ')})`] : []),
    ...ships.unshipped.map((u) => `no ${TARGETS[u.target]} time for ${u.tickets.join(', ')}: ${u.why}`),
  ];
  const line = named.length || notes.length
    ? [`post-merge watch: ${named.length ? named.join(', ') : 'nothing recorded'}`, ...notes].join('; ')
    : null;
  return { ran: true, written: [...written, ...ships.written], line };
}

// The default branch's commits since `since`, from `ref` in the repo at `cwd`: every commit it reaches,
// so a revert inside a merged PR's branch is read, each marked `first` when it is on the branch's own
// first-parent line (a commit that landed there, not one a merge brought in).
export function gitLog(cwd, ref, since) {
  const read = (...a) => execFileSync('git', ['-C', cwd, 'log', ref, ...a, `--since=@${Math.floor(Date.parse(since) / 1000)}`, '--format=%H%x09%cI%x09%s'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    .split('\n').filter(Boolean).map((l) => { const [sha, at, ...s] = l.split('\t'); return { sha, at, subject: s.join('\t') }; });
  const first = new Set(read('--first-parent').map((c) => c.sha));
  return read().map((c) => ({ ...c, first: first.has(c.sha) }));
}

// The default branch's push runs on GitHub on commit `sha`. A merge commit has a few runs, so one
// page holds them; one with more than a page throws rather than pass for a complete read.
export function ghRuns(repo, branch, sha, gh = ghRead) {
  const page = runsPage(repo, branch, `head_sha=${sha}`, gh);
  const list = page.workflow_runs ?? [];
  if (Number(page.total_count) > list.length) throw new Error(`${page.total_count} runs on ${sha.slice(0, 12)}, more than one page read`);
  return list.map(runRow);
}

// One page of the default branch's push runs on GitHub that match `query`.
const runsPage = (repo, branch, query, gh) => JSON.parse(gh(['api', `repos/${repo}/actions/runs?${query}&branch=${encodeURIComponent(branch)}&event=push&per_page=${RUN_PAGE}`]));
const runRow = (r) => ({ id: r.id, name: r.name, url: r.html_url, status: r.status, conclusion: r.conclusion, attempt: r.run_attempt, created_at: r.created_at, event: r.event, workflow_id: r.workflow_id });
// GitHub lists no more than this many results of a filtered run list, whatever its total_count says.
const RUN_LIST_CAP = 1000;
const MAX_RUN_PAGES = 50;
// A run can be on a clock a little behind its merge's: a commit's runs are looked for from this long
// before it landed, and the list covers the commit only where it was read back that far.
const RUN_EARLY_MS = 3_600_000;
const noMs = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');

// The default branch's push runs created since `since` (epoch ms), newest first, a page a call. Past
// GitHub's cap the list goes on from the oldest run read. -> { rows, back, why }: the list holds every
// run created after `back` (epoch ms; -Infinity where it was read whole, Infinity where none of it was),
// and `why` says what stopped it short.
function pushRuns(repo, branch, since, gh, over) {
  const byId = new Map();
  let back = Infinity, until = null, pagesRead = 0;
  const stop = (why) => ({ rows: [...byId.values()], back, why });
  for (;;) {
    const had = byId.size;
    const created = until == null ? `>=${noMs(since)}` : `${noMs(since)}..${noMs(until)}`;
    for (let page = 1; page <= RUN_LIST_CAP / RUN_PAGE; page++) {
      if (pagesRead && over()) return stop('the scan reached its time budget');
      if (pagesRead >= MAX_RUN_PAGES) return stop(`more than ${MAX_RUN_PAGES} pages of push runs`);
      let rows, counted;
      try {
        const answer = runsPage(repo, branch, `created=${encodeURIComponent(created)}&page=${page}`, gh);
        rows = answer.workflow_runs;
        counted = Number(answer.total_count);
        if (!Array.isArray(rows) || rows.some((r) => !Number.isFinite(Date.parse(r?.created_at)))) throw new Error('no run list in the answer');
      } catch (e) { return stop(firstLine(e)); }
      pagesRead++;
      for (const r of rows) byId.set(r.id, r);
      back = Math.min(back, ...rows.map((r) => Date.parse(r.created_at)));
      if (rows.length < RUN_PAGE) {
        // A short page ends the list only where GitHub counts no more runs than it has listed, as ghRuns checks.
        const listed = (page - 1) * RUN_PAGE + rows.length;
        if (counted > listed) return stop(`${counted} push runs counted and ${listed} listed`);
        back = -Infinity;
        return stop(null);
      }
    }
    if (byId.size === had) return stop(`more than ${RUN_LIST_CAP} push runs created at ${noMs(back)}`);
    until = back;
  }
}

// The default branch's push runs for every commit a scan asks about, from one paged list rather than a
// read a commit: (sha, { wanted: [{sha, at}], over }) -> that commit's runs, as ghRuns gives them.
// `wanted` names each commit the scan will ask for and when it landed: the list is read once, back to
// the earliest, and no page starts once `over()` is true. A commit the list was not read back
// to throws, so it is never taken for one with no failed run. One not in `wanted` is read on its own.
export function ghRunsBulk(repo, branch, gh = ghRead) {
  let list = null;
  return (sha, { wanted = [], over = () => false } = {}) => {
    const want = wanted.find((w) => w.sha === sha);
    if (!want) return ghRuns(repo, branch, sha, gh);
    if (!Number.isFinite(Date.parse(want.at))) throw new Error('no time it landed at');
    list ??= pushRuns(repo, branch, Math.min(...wanted.map((w) => Date.parse(w.at)).filter(Number.isFinite)) - RUN_EARLY_MS, gh, over);
    if (!(Date.parse(want.at) - RUN_EARLY_MS > list.back)) throw new Error(`push runs not read back to its merge (${list.why})`);
    return list.rows.filter((r) => r.head_sha === sha).map(runRow);
  };
}

// Workflow `id`'s newest completed push run on the default branch, or null when it has none.
export function ghLatest(repo, branch, id, gh = ghRead) {
  const r = JSON.parse(gh(['api', `repos/${repo}/actions/workflows/${id}/runs?branch=${encodeURIComponent(branch)}&event=push&status=completed&per_page=1`])).workflow_runs?.[0];
  return r ? { id: r.id, url: r.html_url, conclusion: r.conclusion, created_at: r.created_at } : null;
}

// The scan as a pass runs it, once a day, or an hour after one that left merges unread: the default branch fetched in `cwd`, then read from origin.
// `deadline` (epoch ms) is the pass's soft deadline, which the scan stops at if it comes first.
// -> the line for the pass's report, or null when there is nothing to say.
export function postMergeWatch({ state, queue, repo, branch, cwd, deadline = null }) {
  try {
    // A config that cannot be read costs the ship times, never the revert and red-run watch.
    let targets = [], unset = null;
    try { targets = shipTargets(configValue); } catch (e) { unset = `post-merge watch: ship times not read (${firstLine(e)})`; }
    const { line } = postMergeScan({
      state, queue, branch, repo, targets, deploys: ghDeploys(repo, cwd, undefined, { production: vercelProduction(previewTeam()) }), deadline,
      // GitHub follows a rename, so this names a repo as its PR urls do now.
      resolveRepo: (name) => execFileSync('gh', ['repo', 'view', name, '--json', 'url', '--jq', '.url'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
      log: (since) => {
        execFileSync('git', ['-C', cwd, 'fetch', '-q', 'origin', branch], { stdio: 'ignore' });
        return gitLog(cwd, `origin/${branch}`, since);
      },
      runs: ghRunsBulk(repo, branch),
      latest: (id) => ghLatest(repo, branch, id),
    });
    return [line, unset].filter(Boolean).join('; ') || null;
  } catch (e) { return `post-merge watch: not run (${firstLine(e)})`; }
}
