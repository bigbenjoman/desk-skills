// The release watch, the safety net behind the auto-release (maintenance.mjs): every release install.sh
// installs (for the auto-release, the maintenance window or a person) is recorded in releases.jsonl beside
// its state by install.sh's record step (installed.mjs), and once that release's window ends (WINDOW_TICKETS
// tickets finished on it, or WINDOW_HOURS since it went in, whichever comes first) its tickets are
// weighed against the previous release's: fix tries per ticket, the median ticket's parked hours, post-merge
// reverts, and parks in an error class the previous release's tickets never parked in. A ticket counts
// for the release its worker first started on (spawn-worker.sh records each start's desk commit), so one
// begun on the release before and finished on this one is neither's sample (DS-1517). Only what a release
// could have caused is charged to it: a ticket's parked hours are its time parked in an error class while
// its release was live, its error parks and fix tries only those made from the release's install on, and
// a fix try the person started (a needs-you answer, an instruction, a review they sent back) is counted
// apart as theirs, not the release's. Each repo is weighed against its own tickets on the previous
// release, and a repo with fewer than the minimum on either side is not judged.
//
// The trips are the lever registry's (lever-registry.mjs): a post-merge revert of a ticket on the release
// trips it at once, as POST_MERGE_REVERT trips a lever; fix tries and parked hours trip past their
// guardrail's rate-ratio margin, and a new error class trips, each only once both releases have the
// registry's revert_min_per_arm tickets. A trip pins the previous release (the release folder install.sh
// kept for it, held from pruning while it may be needed, made current again, and what runs moved onto
// it), opens one revert PR reverting every merge between the two releases, and raises one needs-you
// item naming the merges, the metric, the tickets each side was weighed on and how to unpin, pushed once
// where §3b Push notification allows (rollbackPush), from the repo the item went to. The pin holds what
// the rollback covers (the tripped release, the releases after it, main as it was then, and anything
// older) until main carries the revert PR's merge, or the PR is closed unmerged (the person kept the
// release); a main merged past that which passes the auto-release's check is installed, and its install
// lifts the pin, so that release is watched as any other. `desk-q rollback <commit>` does the
// same on demand. A rollback takes the auto-release's lock, so it never interleaves with an install.
//
// The check reads every repo's worker logs, which takes minutes, so a pass only starts it when it is due
// (checkDue; maintenance.mjs startReleaseCheck) and it runs in a process of its own. One runs at a time, on
// a lock of its own; the auto-release's lock is held only to begin and to judge, never while logs are read.
//
// Its state is release-watch.json beside the auto-release's: each release judged, with the ticket keys
// each side's figures were taken over, the pin, each rollback's return to a release, a rollback begun and
// not finished, and when a check last began. release-watch-rows.json keeps each ticket's row as last read
// (phase0-report.mjs keptRow), so a check reads only the logs that changed.
//
//   import { recordRelease, checkDue, watchRelease, pinBlocks, rollBack, manualRollback } from './release-watch.mjs'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import * as E from './desk-env.mjs';
import { DECISION_RULE, GUARDRAILS, POST_MERGE_REVERT } from './lever-registry.mjs';
import { releases, makeLive, currentRelease, releaseCommit, holdReleases, restart as restartRunning } from './installed.mjs';
import { CLASSES, WAITING_CLASSES } from './failure-class.mjs';
import { isHeld, sleepSync, writeJsonAtomic } from './dir-lock.mjs';
import { logMemo } from './log-fingerprints.mjs';
import { gitAnswer } from './git-answers.mjs';
import { mergeCommand } from './gate.mjs';
import { openPrFrom } from './gh-confirm.mjs';
import { tryBorrowLock } from './borrow.mjs';
import { addAsk } from './asks.mjs';
import { allBatches } from './batches.mjs';
import { perTicket } from './phase0-report.mjs';
import { withOutcomes, outcomeIn, stuckReader, EVIDENCE_KEEP_DAYS } from './levers-evaluate.mjs';
import { readPostMerge } from './post-merge.mjs';
import { quantile } from './quantile.mjs';
import { parkOfStuck } from './park-cause.mjs';

const HOUR_MS = 3_600_000;
export const WINDOW_TICKETS = 10;
export const WINDOW_HOURS = 72;
// The fewest tickets on each release before a guardrail is weighed; a hard trip needs none.
export const MIN_TICKETS = DECISION_RULE.revert_min_per_arm;
export const FIX_TRIES_MARGIN = GUARDRAILS['fix-tries-parks'].margin.max_rate_ratio;
export const PARKED_HOURS_MARGIN = GUARDRAILS['parked-hours'].margin.max_rate_ratio;
// The park classes that are errors: not a wait, a usage limit, or a park no rule could read.
export const ERROR_CLASSES = Object.freeze(CLASSES.filter((c) => ![...WAITING_CLASSES, 'quota', 'unclassified'].includes(c)));
// Whether a stuck interval's cause (stuck-time.mjs) is one a release can cause: a park in an error class.
// A hold, a wait on a person, a decision or a dependency, a usage limit and a held spawn are not.
const WAIT_KINDS = ['hold', 'capacity', 'person-step'];
export function releaseCaused(cause) {
  const p = parkOfStuck(cause);
  return !!p && !WAIT_KINDS.includes(p.kind) && ERROR_CLASSES.includes(p.class);
}
// How often the rows are read while a release's window is open, and how far back they reach: a ticket
// counts for the release it last started on, however long it queued, so as far back as the lever
// evaluation reads.
export const CHECK_EVERY_MS = HOUR_MS;
const LOOKBACK_MS = EVIDENCE_KEEP_DAYS * 24 * HOUR_MS;
// A release recorded longer ago than this is never judged: its window, and the code it ran, are long gone.
const STALE_MS = 14 * 24 * HOUR_MS;

export const releasesFile = (dir) => join(dir, 'releases.jsonl');
export const watchFile = (dir) => join(dir, 'release-watch.json');
export const rowsFile = (dir) => join(dir, 'release-watch-rows.json');
// How often a long read saves the rows it has, so a check killed part way leaves the next one less to read.
const ROWS_SAVE_MS = 30_000;
// The check's own lock, held from its start to its end.
const CHECK_LOCK = 'release-check.lock.d';
// The auto-release's lock (maintenance.mjs), so a rollback never interleaves with an install.
const RELEASE_LOCK = 'release.lock.d';
const takeReleaseLock = (dir) => { mkdirSync(dir, { recursive: true }); return tryBorrowLock({ dir, name: RELEASE_LOCK }); };
const short = (sha) => String(sha ?? '?').slice(0, 12);
// A git question about fixed commits git has answered before is answered from git-answers.mjs.
const run = (cmd, args, opts = {}) => {
  const ask = () => spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  const r = cmd === 'git' && !opts.env ? gitAnswer(args, ask) : ask();
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: `${r.stderr ?? ''}`.trim() || r.error?.message || `exit ${r.status}` };
};
const lastLine = (s) => String(s ?? '').split('\n').filter(Boolean).pop() ?? '';

export function readWatch(dir) {
  try { return JSON.parse(readFileSync(watchFile(dir), 'utf8')) ?? {}; } catch { return {}; }
}
const writeWatch = (dir, s) => { mkdirSync(dir, { recursive: true }); writeJsonAtomic(watchFile(dir), s); };

// The record of one install: the commit before it, the commit installed, and how many
// merges to main it carried.
// An install made while a release is pinned (install.sh run by hand: the auto-release and the window hold)
// names the pinned commit as `pinned`.
// An install of a release other than the tripped one or the pinned one lifts the pin: a newer release got
// past it (pinBlocks), so the watch judges that one as it judges any other.
export function recordRelease(dir, { at, from, to, merges }, home = E.deskHome()) {
  mkdirSync(dir, { recursive: true });
  const s = readWatch(dir);
  const pin = s.pinned?.commit;
  appendFileSync(releasesFile(dir), `${JSON.stringify({ at: new Date(at).toISOString(), from, to, merges, ...(pin ? { pinned: pin } : {}) })}\n`);
  if (s.pinned && to && to !== s.pinned.commit && to !== s.pinned.tripped) {
    s.pin_lifted = { ...s.pinned, by: to, at: new Date(at).toISOString() };
    delete s.pinned;
    writeWatch(dir, s);
  }
  holdOpen(dir, +new Date(at), home);
}
// The recorded releases watch state `s` has not judged and that are not too old to be.
const openReleases = (s, recs, now) => recs.filter((r) => !s.judged?.[r.to] && now - Date.parse(r.at) < STALE_MS);
// Keeps install.sh from pruning a release a rollback may still need: the one before each release not
// yet judged, and the pinned one.
function holdOpen(dir, now, home) {
  const s = readWatch(dir);
  const held = [...openReleases(s, readReleases(dir), now).map((r) => r.from), s.pinned?.commit, s.rolling_back?.previous].filter(Boolean);
  try { holdReleases(held, home); } catch { /* the next record or watch writes it again */ }
}
export function readReleases(dir) {
  let body = '';
  try { body = readFileSync(releasesFile(dir), 'utf8'); } catch { return []; }
  return body.split('\n').flatMap((l) => { try { const r = JSON.parse(l); return r?.to && r.from && r.at ? [r] : []; } catch { return []; } });
}

// ---- which tickets a release holds ---------------------------------------------------------------------
const commitStarts = (r) => (r.start_records ?? []).filter((s) => s.desk_commit).sort((a, b) => String(a.at).localeCompare(String(b.at)));
// The desk commit a row's last recorded start ran on, or null: the release its parked time is charged while.
const lastCommit = (r) => commitStarts(r).at(-1)?.desk_commit ?? null;
// The desk commit its worker first started on, or null: the release the ticket is a sample of.
export const startCommit = (r) => commitStarts(r)[0]?.desk_commit ?? null;
// When a row finished: its merge, else its last start.
const finishedAt = (r) => Date.parse(r.merged_at ?? '') || Math.max(0, ...(r.start_records ?? []).map((s) => Date.parse(s.at) || 0));
// The repo a row is from.
const repoOf = (r) => r.slug ?? '?';
// The first WINDOW_TICKETS rows whose outcome is in and whose worker first started on `commit`, in the
// order they finished. With `only`, a row any of whose starts ran on another commit is left out: the
// previous release's baseline takes no ticket that also ran on the release it is weighed against, so
// one begun on the one and finished on the other is neither's sample.
export const ticketsOn = (rows, commit, { only = false } = {}) => rows
  .filter((r) => outcomeIn(r) && startCommit(r) === commit && (!only || commitStarts(r).every((x) => x.desk_commit === commit)))
  .sort((a, b) => finishedAt(a) - finishedAt(b)).slice(0, WINDOW_TICKETS); // cut-ok: a list
// `rows` by repo, as [slug, rows], in slug order.
const byRepo = (rows) => [...new Set(rows.map(repoOf))].sort().map((slug) => [slug, rows.filter((r) => repoOf(r) === slug)]);

// Release `rel`'s window at `now`: closed once one repo has WINDOW_TICKETS tickets started on it in, as
// each repo is judged on its own (compare), or WINDOW_HOURS after it went in. `tickets` are the fullest
// repo's. -> { closed, tickets }
export function windowOf(rel, rows, now) {
  const tickets = byRepo(rows).map(([, mine]) => ticketsOn(mine, rel.to)).reduce((a, b) => (b.length > a.length ? b : a), []);
  return { closed: tickets.length >= WINDOW_TICKETS || now - Date.parse(rel.at) >= WINDOW_HOURS * HOUR_MS, tickets };
}

// Every change of the live desk, oldest first, as { at (ms), to }: each recorded install (readReleases)
// and each rollback that made a release live again (the watch state's `rollbacks`), led by the first
// recorded install's `from`, live since before any record (install.sh records no first install).
export function liveChanges(recs, rollbacks = []) {
  const changes = [...recs, ...rollbacks].map((r) => ({ at: Date.parse(r?.at), to: r?.to, from: r?.from }))
    .filter((r) => r.to && Number.isFinite(r.at)).sort((a, b) => a.at - b.at);
  const first = changes.find((r) => r.from);
  return [...(first ? [{ at: -Infinity, to: first.from }] : []), ...changes.map(({ at, to }) => ({ at, to }))];
}
// When release `commit` was live, as [from, to] spans in ms: from each change to it to the change after,
// else still live; one unbounded span where `changes` (liveChanges) records none to it.
export function liveSpans(changes, commit) {
  const spans = changes.flatMap((r, i) => (r.to === commit ? [[r.at, i + 1 < changes.length ? changes[i + 1].at : Infinity]] : []));
  return spans.length ? spans : [[-Infinity, Infinity]];
}
// `rows` with each one's parked_hours what its release could have caused: its time parked in an error
// class (releaseCaused) from its admission, while the release its last start ran on was live (liveSpans
// over `changes`), up to `now`. `stuckOf(row, from, opts)` reads the hours (levers-evaluate.mjs stuckReader).
export function chargedRows(rows, changes, stuckOf, now = Date.now()) {
  return rows.map((r) => {
    const admitted = Date.parse(r.admitted_at ?? '');
    let parked = 0;
    for (const [lo, hi] of liveSpans(changes, lastCommit(r))) {
      const h = stuckOf(r, Math.max(lo, Number.isFinite(admitted) ? admitted : -Infinity), { to: Math.min(hi, now), counts: releaseCaused });
      if (h == null) return { ...r, parked_hours: null };
      parked += h;
    }
    return { ...r, parked_hours: parked };
  });
}

const mean = (rows, f) => {
  const v = rows.map(f).filter(Number.isFinite);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};
// The middle value, so one or two long-lived tickets do not move it.
const median = (rows, f) => quantile(rows.map(f), 0.5);
const ticketName = (r) => `${r.slug ? `${r.slug} ` : ''}${r.key}`;
// A row's parks (park_records) as their classes, those made from `since` (ms) on; one with no time is
// left out then.
const parksOf = (r, since) => (r.park_records ?? [])
  .filter((p) => since === -Infinity || Date.parse(p?.at ?? '') >= since).map((p) => p?.class);
// A row's fix tries made from `since` (ms) on, as { release, person }: the person's (a needs-you answer,
// an instruction, a review they sent back) apart from the rest. A row with no per-try records
// (fix_try_records) gives its fix_tries count as the release's, and no person's.
const triesOf = (r, since) => {
  if (!Array.isArray(r.fix_try_records)) return { release: r.fix_tries, person: null };
  const made = r.fix_try_records.filter((x) => since === -Infinity || !(Date.parse(x?.at ?? '') < since));
  return { release: made.filter((x) => !x?.person).length, person: made.filter((x) => x?.person).length };
};
// One release's figures over its tickets, named in `keys`, its error parks and fix tries those made from
// `since` (ms) on; the person's fix tries are `person_tries`, not in `fix_tries`.
export function figures(tickets, since = -Infinity) {
  const errorParks = {};
  for (const r of tickets) for (const c of parksOf(r, since)) if (ERROR_CLASSES.includes(c)) errorParks[c] = (errorParks[c] ?? 0) + 1;
  return {
    tickets: tickets.length,
    keys: tickets.map(ticketName),
    fix_tries: mean(tickets, (r) => triesOf(r, since).release),
    person_tries: mean(tickets, (r) => triesOf(r, since).person),
    parked_hours: median(tickets, (r) => r.parked_hours),
    reverts: tickets.filter((r) => r.reverts > 0).map(ticketName),
    error_parks: errorParks,
  };
}
const label = (m) => `${m.tickets} ticket(s), fix tries ${m.fix_tries?.toFixed(2) ?? 'none recorded'}${m.person_tries ? ` (and ${m.person_tries.toFixed(2)} the person started)` : ''}, median parked hours ${m.parked_hours?.toFixed(1) ?? 'none recorded'}, `
  + `${m.reverts.length} reverted, error parks ${Object.entries(m.error_parks).map(([c, n]) => `${c} ${n}`).join(', ') || 'none'}`;

// Release `rel`'s figures beside the previous release's, and the trips among them, each repo weighed
// against its own tickets on the previous release (DS-1517): a repo with fewer than MIN_TICKETS on either
// side is not judged. Its own error parks and fix tries count from its install; the previous release's
// tickets that ran on it alone (ticketsOn `only`), every park and try of theirs, are the baseline. A post-merge revert is a hard trip in any repo.
//   -> { now: figures, before: figures (each over every repo), repos: { <slug>: { now, before, judged } },
//        trips: [{ metric, repo, why }], note }
export function compare(rel, rows) {
  const since = Date.parse(rel.at);
  const repos = {};
  const trips = [];
  const nowAll = [];
  const beforeAll = [];
  for (const [slug, mine] of byRepo(rows)) {
    const nowT = ticketsOn(mine, rel.to);
    const beforeT = ticketsOn(mine, rel.from, { only: true });
    if (!nowT.length && !beforeT.length) continue;
    nowAll.push(...nowT);
    beforeAll.push(...beforeT);
    const now = figures(nowT, since);
    const before = figures(beforeT);
    const judged = now.tickets >= MIN_TICKETS && before.tickets >= MIN_TICKETS;
    repos[slug] = { now, before, judged };
    if (now.reverts.length) trips.push({ metric: POST_MERGE_REVERT.id, repo: slug, why: `${now.reverts.join(', ')} ${now.reverts.length > 1 ? 'were' : 'was'} reverted after merging, a hard trip whatever the sample` });
    if (!judged) continue;
    const ratio = (key, margin, what) => {
      if (!(before[key] > 0) || now[key] == null) return;
      const x = now[key] / before[key];
      if (x > margin) trips.push({ metric: key.replace('_', '-'), repo: slug, why: `${slug}: ${what} per ticket rose from ${before[key].toFixed(2)} to ${now[key].toFixed(2)}, ${x.toFixed(2)}x, past the ${margin}x margin` });
    };
    ratio('fix_tries', FIX_TRIES_MARGIN, 'fix tries');
    ratio('parked_hours', PARKED_HOURS_MARGIN, 'median parked hours');
    const fresh = Object.keys(now.error_parks).filter((c) => !before.error_parks[c]);
    if (fresh.length) trips.push({ metric: 'new-error-class-parks', repo: slug, why: `${slug}: its tickets parked in ${fresh.map((c) => `${c} (${now.error_parks[c]})`).join(', ')}, a class the previous release's tickets in ${slug} never parked in` });
  }
  const unjudged = Object.entries(repos).filter(([, x]) => !x.judged).map(([slug, x]) => `${slug} (${x.now.tickets} started on it, ${x.before.tickets} on the one before)`);
  const note = unjudged.length
    ? `the guardrails were not weighed in ${unjudged.join(', ')}, against the ${MIN_TICKETS} ticket(s) each side needs; the hard trips were read`
    : Object.keys(repos).length ? null : `the guardrails were not weighed, no ticket started on either release against the ${MIN_TICKETS} each needs; the hard trips were read`;
  return { now: figures(nowAll, since), before: figures(beforeAll), repos, trips, note };
}

// ---- the rows -------------------------------------------------------------------------------------------
// Every configured repo's per-ticket rows admitted since `since`, each with its parked hours its release
// could have caused (chargedRows, over the live desk's `changes`, liveChanges), and its `reverts`:
// post-merge.jsonl's revert records for it. With `saved`, a file, each ticket's row is kept there and its
// logs read again only once they change.
export function machineRows({ since, now = Date.now(), changes = [], configRoot = E.deskConfigRoot(), saved = null } = {}) {
  const out = [];
  const memo = saved ? logMemo(saved, 'tickets', { saveEveryMs: ROWS_SAVE_MS }) : null;
  for (const c of E.configuredRepos(configRoot)) {
    try {
      const batches = allBatches(c.slug);
      const outcomes = withOutcomes(perTicket({ slug: c.slug, batches, since, until: now, ci: false, repo: c.ghRepo, memo }).rows, batches, now);
      const rows = chargedRows(outcomes.rows, changes, stuckReader(batches, now), now);
      const reverts = new Map();
      for (const b of batches) for (const x of readPostMerge(b.state)) if (x.kind === 'revert') reverts.set(`${b.name ?? ''}|${x.ticket}`, (reverts.get(`${b.name ?? ''}|${x.ticket}`) ?? 0) + 1);
      out.push(...rows.map((r) => ({ ...r, reverts: reverts.get(`${r.batch ?? ''}|${r.key}`) ?? 0 })));
    } catch { /* a repo that cannot be read adds no rows */ }
  }
  memo?.save();
  return out;
}

// ---- rolling back ----------------------------------------------------------------------------------------
// The kept release whose commit is `commit` (a full sha, or a prefix of 7 or more), or null.
export function releaseOf(commit, home = E.deskHome()) {
  const want = String(commit ?? '');
  if (want.length < 7) return null;
  return releases(home).find((r) => releaseCommit(r.name, r.info).startsWith(want)) ?? null;
}

// Main's commits from `from` to `to`, newest first, each { sha, subject, merge }: what a revert undoes.
export function mergesBetween(src, from, to) {
  const r = run('git', ['-C', src, 'log', '--first-parent', '--format=%H%x09%P%x09%s', `${from}..${to}`]);
  if (!r.ok) return null;
  return r.out.split('\n').filter(Boolean).map((l) => {
    const [sha, parents, ...subject] = l.split('\t');
    return { sha, subject: subject.join('\t'), merge: parents.trim().split(' ').length > 1 };
  });
}

// One branch off origin/main reverting each of `merges` (newest first), pushed, and a PR opened from it.
// The work runs in a worktree of its own, so the checkout's main is never touched. A PR already open from
// that branch, which a rollback killed before it noted the PR leaves, is the answer (`already`); a branch
// left with no PR is made again.
//   -> { ok: true, pr, url, branch, already? } | { ok: false, why }
export function openRevertPr({ src, dir, tripped, merges, title, body }) {
  const branch = `revert/desk-release-${short(tripped)}`;
  const wt = join(dir, `revert-${short(tripped)}`);
  const git = (...a) => run('git', ['-C', src, ...a]);
  const inWt = (...a) => run('git', ['-C', wt, ...a]);
  const open = openPrFrom(branch, (cmd, args, opts) => run(cmd, args, { ...opts, cwd: src })); // none read: one is made
  if (open) return { ok: true, pr: open.number, url: open.url, branch, already: true };
  const fetched = git('fetch', '-q', 'origin', 'main');
  if (!fetched.ok) return { ok: false, why: `git fetch failed in ${src}: ${lastLine(fetched.err)}` };
  rmSync(wt, { recursive: true, force: true });
  git('worktree', 'prune');
  const add = git('worktree', 'add', '-q', '-B', branch, wt, 'refs/remotes/origin/main');
  if (!add.ok) return { ok: false, why: `could not make a worktree for ${branch}: ${lastLine(add.err)}` };
  try {
    for (const m of merges) {
      const r = inWt('revert', '--no-edit', ...(m.merge ? ['-m', '1'] : []), m.sha);
      if (!r.ok) { inWt('revert', '--abort'); return { ok: false, why: `${short(m.sha)} does not revert cleanly on origin/main: ${lastLine(r.err || r.out)}` }; }
    }
    // A branch desk pushed before is replaced only where nobody has pushed to it since. One deleted on
    // GitHub is expected gone, as the checkout still holds where it was.
    const there = git('ls-remote', 'origin', `refs/heads/${branch}`).out;
    const push = inWt('push', '-q', there ? '--force-with-lease' : `--force-with-lease=${branch}:`, '-u', 'origin', branch);
    if (!push.ok) return { ok: false, why: `git push of ${branch} failed: ${lastLine(push.err)}` };
    const made = run('gh', ['pr', 'create', '--base', 'main', '--head', branch, '--title', title, '--body', body], { cwd: wt });
    const url = /https:\/\/\S+\/pull\/\d+/.exec(made.out)?.[0];
    if (!made.ok || !url) return { ok: false, why: `${branch} was pushed, but gh pr create failed (${lastLine(made.err || made.out)})` };
    return { ok: true, pr: Number(url.split('/').pop()), url, branch };
  } finally {
    git('worktree', 'remove', '--force', wt);
  }
}

// The GitHub repo (owner/name) the checkout `src` is a clone of, or null.
const originOf = (src) => E.ownerRepoFromUrl(run('git', ['-C', src, 'config', '--get', 'remote.origin.url']).out);
// The needs-you state folder for the desk-skills repo the checkout `src` is a clone of, else `fallback`:
// by default the standing batch's of the repo this runs in, or null outside one.
const ownState = () => { try { return E.batchPaths(E.repoSlug()).state; } catch { return null; } };
export function fyiState(src, fallback = ownState()) {
  const ownerRepo = originOf(src);
  return ownerRepo ? E.batchPaths(E.slugOf(ownerRepo)).state : fallback;
}

// Rolls back release `tripped` to `previous`: pins the previous release where install.sh kept it, opens one
// revert PR for every merge between them, and raises one needs-you item. `metric` and `evidence` say why.
// `samples` ({ now, before }, each a list of ticket names) are the tickets each side was weighed on. The
// pin is kept in the watch state, and the needs-you text as the rollback's push (rollbackPush).
// -> { lines, pinned, pr }
export function rollBack({ dir, src, tripped, previous, metric, evidence, samples = null, home = E.deskHome(), restart = restartRunning, state = fyiState(src), now = Date.now() }) {
  const lines = [];
  const merges = mergesBetween(src, previous, tripped);
  const named = merges?.length ? merges.map((m) => `${short(m.sha)} ${m.subject}`).join('; ') : `the merges between ${short(previous)} and ${short(tripped)} (not read from ${src})`;

  // The pin: the kept release made current, and every merge driver and supervisor moved onto it. It is
  // written first, so a rollback killed from there on already holds the auto-release. One begun before
  // (`resumed`) keeps what its pin covers and the revert PR it waits for.
  let pinned = null;
  const before = readWatch(dir);
  const resumed = before.pinned?.tripped === tripped;
  const rel = releaseOf(previous, home);
  if (!rel) lines.push(`release watch: the previous release ${short(previous)} is not among the releases install.sh keeps, so it could not be pinned`);
  else {
    try {
      const moving = currentRelease(home) !== rel.name;
      const commit = releaseCommit(rel.name, rel.info);
      const s = readWatch(dir);
      if (s.rolling_back?.tripped === tripped) s.rolling_back.pinned = true;
      // `covers`: the newest commit the rollback undoes, main's head as the checkout last read it (the
      // releases installed after the tripped one were rolled back with it). Only a commit past it gets by
      // the pin (pinBlocks).
      s.pinned = { covers: coveredHead(src, dir, tripped), pr: null, ...(resumed ? before.pinned : {}), commit, tripped, at: new Date(now).toISOString() };
      // install.sh records no move back, so the watch records when the pinned release went live again: no
      // earlier than any change already recorded, as an install this pass made is timed after its `now`.
      if (moving || !resumed) {
        const last = Math.max(now, ...liveChanges(readReleases(dir), s.rollbacks).map((r) => r.at));
        s.rollbacks = [...(s.rollbacks ?? []), { at: new Date(last).toISOString(), to: commit }];
      }
      writeWatch(dir, s);
      // Both again for one begun before: it may have been killed between them.
      if (moving || resumed) {
        makeLive(rel, home);
        for (const l of restart()) lines.push(`release watch: ${l}`);
      }
      pinned = commit;
      lines.push(`release watch: pinned the previous release ${short(pinned)} (${rel.name})`);
    } catch (e) {
      writeWatch(dir, before);
      lines.push(`release watch: could not pin ${rel.name}: ${e.message}`);
    }
  }

  // Nothing records whether Codex read the revert PR, so its merge is by the command that asks.
  const pinnedTo = (n) => `, pinned to its head (${mergeCommand(n, originOf(src) ?? '<owner/name>')}),`;
  const title = `revert: roll back desk release ${short(tripped)}`;
  const body = [`The release watch rolled back desk release ${short(tripped)} to ${short(previous)}.`, '',
    `Metric: ${metric}`, `Evidence: ${evidence}`, '', 'Reverts every merge between the two releases:', ...(merges ?? []).map((m) => `- ${short(m.sha)} ${m.subject}`), '',
    `Merge this${pinnedTo('<n>')} to bring main back to the previous release; close it unmerged to keep the release, which lifts the pin.`].join('\n');
  const earlier = resumed ? before.pinned.pr : null;
  const pr = earlier ? { ok: true, pr: earlier, already: true } : merges?.length ? openRevertPr({ src, dir, tripped, merges, title, body }) : { ok: false, why: merges ? 'there is no merge between them to revert' : `git log ${short(previous)}..${short(tripped)} failed in ${src}` };
  lines.push(!pr.ok ? `release watch: no revert PR opened: ${pr.why}` : pr.already ? `release watch: revert PR #${pr.pr} was opened before` : `release watch: opened revert PR #${pr.pr} (${pr.url})`);

  const s = readWatch(dir);
  // A pin lifted while this ran (desk-q rollback --unpin, an install by hand) stays lifted.
  const holds = !!pinned && s.pinned?.tripped === tripped;
  // The PR's fetch may have moved main on since the pin was written.
  if (holds) s.pinned = { ...s.pinned, pr: pr.ok ? pr.pr : null, ...(resumed ? {} : { covers: coveredHead(src, dir, tripped) }) };
  writeWatch(dir, s);
  holdOpen(dir, now, home);

  const keys = (l) => (l?.length ? l.join(', ') : 'none');
  const text = `desk release ${short(tripped)} rolled back on ${metric}: ${evidence}. `
    + (samples ? `Weighed on the tickets started on ${short(tripped)}: ${keys(samples.now)}; against those started on ${short(previous)}: ${keys(samples.before)}. ` : '')
    + `${holds ? `The previous release ${short(pinned)} is pinned` : pinned ? `The previous release ${short(pinned)} was pinned, and the pin was lifted while the rollback ran` : `The previous release ${short(previous)} could not be pinned`}; `
    + `${pr.ok ? `revert PR #${pr.pr} reverts` : `no revert PR was opened (${pr.why}) for`} ${named}. `
    + (pr.ok ? `Merge it${pinnedTo(pr.pr)} to keep the rollback, or close it unmerged to keep the release.` : `Revert those merges by hand${holds ?', then run desk-q rollback --unpin' : ''}.`)
    + (holds ? ` The pin holds only ${short(tripped)}: the next release past it that passes the auto-release's check is installed and watched. To lift it now: desk-q rollback --unpin` : '');
  const w = readWatch(dir);
  // The push goes out from the repo the needs-you item is raised in, once (rollbackPush).
  w.notice = { key: `release-rollback-${short(tripped)}`, text, at: new Date(now).toISOString(), by: noticeRepo(src) };
  writeWatch(dir, w);
  if (state) {
    try { addAsk(state, text, now); lines.push(`release watch: raised a needs-you item: ${text}`); }
    catch (e) { lines.push(`release watch: could not raise the needs-you item (${e.message}): ${text}`); }
  } else lines.push(`release watch: no repo to raise the needs-you item in: ${text}`);
  return { lines, pinned, pr: pr.ok ? pr.pr : null };
}

// The repo slug of the desk-skills checkout `src` (its origin), else the repo this runs in, else null.
function noticeRepo(src) {
  const ownerRepo = originOf(src);
  if (ownerRepo) return E.slugOf(ownerRepo);
  try { return E.repoSlug(); } catch { return null; }
}
// The newest of `tripped`, the releases recorded after it and origin/main as the checkout `src` last
// fetched it: what a rollback of `tripped` covers.
function coveredHead(src, dir, tripped) {
  const sha = (ref) => (ref ? run('git', ['-C', src, 'rev-parse', '--verify', '-q', `${ref}^{commit}`]).out || null : null);
  const ancestor = (a, b) => a === b || run('git', ['-C', src, 'merge-base', '--is-ancestor', a, b]).ok;
  let head = tripped;
  for (const c of [...readReleases(dir).map((r) => r.to), 'refs/remotes/origin/main'].map(sha)) if (c && ancestor(head, c)) head = c;
  return head;
}

// ---- the check -----------------------------------------------------------------------------------------
// A rollback begun, by a check or by hand, and not finished (it was killed), or null: one not yet pinned,
// or whose pin still holds. A pin lifted since, by a newer install or by hand, ended it.
const unfinished = (s) => {
  const r = s.rolling_back;
  return r && (!r.pinned || s.pinned?.tripped === r.tripped) ? r : null;
};
// Clears what the watch state keeps of a rollback that is done.
function endRollBack(dir) {
  const s = readWatch(dir);
  delete s.rolling_back;
  writeWatch(dir, s);
}
// Whether a check is due at `now` (ms): at once while a rollback is unfinished, which reads no logs, else
// at most one every CHECK_EVERY_MS, while a release is not yet judged and no pin holds.
function dueAt(dir, now) {
  const s = readWatch(dir);
  if (unfinished(s)) return true;
  if (now - Date.parse(s.checked_at ?? '') < CHECK_EVERY_MS) return false;
  return !s.pinned && openReleases(s, readReleases(dir), now).length > 0;
}
// Whether a pass should start a check: one is due and none is running. It reads no logs.
export const checkDue = ({ dir, src, at = new Date() }) => !!src && existsSync(src) && dueAt(dir, +at) && !isHeld(join(dir, CHECK_LOCK));

// fn()'s result with the auto-release's lock held around it, waited for up to `waitMs`; null without it.
function withReleaseLock(dir, waitMs, fn) {
  const until = Date.now() + waitMs;
  for (;;) {
    const lock = takeReleaseLock(dir);
    if (lock.ok) { try { return fn(); } finally { lock.release(); } }
    if (!lock.held || Date.now() >= until) return null;
    sleepSync(500);
  }
}

// One check: judges each recorded release whose window has closed, once, and rolls back the first that
// trips. It holds its own lock throughout, so a second does nothing. The auto-release's lock is held to
// begin it, then, waited for up to `waitMs` once the rows are read, to judge on the watch state as it is
// by then. `at` is when it began, `clock` the time (ms) it judges and rolls back at. -> { lines }
export function watchRelease({ dir, src, at = new Date(), clock = () => +at, waitMs = 0, rowsFor = machineRows, home = E.deskHome(), ...rest }) {
  const now = +at;
  const none = { lines: [] };
  if (!checkDue({ dir, src, at })) return none;
  const own = tryBorrowLock({ dir, name: CHECK_LOCK });
  if (!own.ok) return none;
  const act = { dir, src, home, clock, rest };
  try {
    const begun = withReleaseLock(dir, 0, () => {
      // Another check may have ended between the look above and this lock.
      if (!dueAt(dir, now)) return null;
      const s = readWatch(dir);
      s.checked_at = new Date(now).toISOString();
      writeWatch(dir, s);
      return unfinished(s) ? { lines: finishRollBack(act) } : { changes: liveChanges(readReleases(dir), s.rollbacks) };
    });
    if (!begun) return none;
    if (begun.lines) return begun;
    const rows = rowsFor({ since: now - LOOKBACK_MS, now, changes: begun.changes, saved: rowsFile(dir) });
    return withReleaseLock(dir, waitMs, () => ({ lines: judge({ ...act, rows, now }) }))
      ?? { lines: ['release watch: nothing judged: an install or a rollback held desk-skills throughout; the next check judges it'] };
  } finally { own.release(); }
}

// Judges the releases still open on `rows`, as read at `now`. Nothing while a pin holds or a rollback is
// unfinished: a release was rolled back by hand while the rows were read. -> the lines
function judge({ rows, now, ...act }) {
  const { dir, home, clock } = act;
  const s = readWatch(dir);
  if (s.pinned || unfinished(s)) return [];
  s.judged ??= {};
  const lines = [];
  for (const rel of openReleases(s, readReleases(dir), now).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    if (!windowOf(rel, rows, now).closed) continue;
    const c = compare(rel, rows);
    const verdict = c.trips.length ? 'tripped' : 'clean';
    s.judged[rel.to] = { at: new Date(clock()).toISOString(), from: rel.from, verdict, now: c.now, before: c.before, trips: c.trips, ...(c.note ? { note: c.note } : {}) };
    if (c.trips.length) {
      // Written with the verdict, so a check killed from here on is finished by the next one.
      s.rolling_back = { tripped: rel.to, previous: rel.from, metric: c.trips[0].metric,
        evidence: `${c.trips.map((x) => x.why).join('; ')} (${label(c.now)}, against ${label(c.before)})`, samples: { now: c.now.keys, before: c.before.keys } };
    }
    writeWatch(dir, s);
    lines.push(`release watch: desk ${short(rel.from)} -> ${short(rel.to)} ${verdict}: ${label(c.now)}; before it ${label(c.before)}${c.note ? `; ${c.note}` : ''}`);
    if (c.trips.length) return [...lines, ...finishRollBack(act)];
  }
  holdOpen(dir, clock(), home);
  return lines;
}

// Rolls back the release the watch state says is being rolled back, then clears that. -> the lines
function finishRollBack({ dir, src, home, clock, rest }) {
  const now = clock();
  const s = readWatch(dir);
  const { tripped, previous, metric, evidence, samples } = s.rolling_back;
  // A release recorded after the tripped one carries its merges: the rollback covers it.
  const recs = readReleases(dir);
  const from = Date.parse(recs.find((r) => r.to === tripped)?.at);
  for (const later of openReleases(s, recs, now).filter((r) => Date.parse(r.at) > from)) {
    s.judged[later.to] = { at: new Date(now).toISOString(), from: later.from, verdict: 'superseded', note: `rolled back with ${short(tripped)}` };
  }
  writeWatch(dir, s);
  const { lines } = rollBack({ dir, src, tripped, previous, metric, evidence, samples, now, home, ...rest });
  endRollBack(dir);
  holdOpen(dir, now, home);
  return lines;
}

// Whether the pin holds the auto-release's install of `to`: a reason, or null. The pin lifts once main
// carries the revert PR's merge (and `to` has it), or the PR was closed unmerged. It holds what the
// rollback covers (the tripped release, the releases after it rolled back with it, and main as it was
// then): a `to` past all of that (main merged more since, fixes among them) is not held, and its
// install lifts the pin (recordRelease). `view(n, fields, repo)`, a pass's read of a PR it asks about every
// time (pass.mjs keptPr), answers while the revert PR waits; one that reads as closed is read live before
// the pin lifts, as it may have been reopened.
export function pinBlocks({ dir, src, to, view = null }) {
  const why = pinReason({ dir, src, to, view });
  const p = readWatch(dir).pinned;
  return why && !pastCovered(src, p?.covers ?? p?.tripped, to) ? why : null;
}
// Whether commit `to` is a later commit than `covers`: `covers` is its ancestor, and it is not `covers`.
function pastCovered(src, covers, to) {
  if (!covers || !to) return false;
  const sha = run('git', ['-C', src, 'rev-parse', '--verify', '-q', `${to}^{commit}`]).out;
  return !!sha && sha !== covers && run('git', ['-C', src, 'merge-base', '--is-ancestor', covers, sha]).ok;
}
// The revert PR as `view` gives it, or null where it cannot, or shows it closed: it is read live then.
function keptRevert(src, n, view) {
  const repo = view && E.ownerRepoFromUrl(run('git', ['-C', src, 'config', '--get', 'remote.origin.url']).out);
  if (!repo) return null;
  try { const pr = view(n, 'state,mergeCommit', repo); return ['OPEN', 'MERGED'].includes(pr?.state) ? pr : null; } catch { return null; }
}
function pinReason({ dir, src, to, view }) {
  const s = readWatch(dir);
  const p = s.pinned;
  if (!p) return null;
  const held = `desk is pinned to ${short(p.commit)} after release ${short(p.tripped)} was rolled back`;
  if (!p.pr) return `${held}, with no revert PR to wait for: run desk-q rollback --unpin once the release is fixed`;
  let pr = keptRevert(src, p.pr, view);
  if (!pr) {
    const v = run('gh', ['pr', 'view', String(p.pr), '--json', 'state,mergeCommit'], { cwd: src });
    try { pr = JSON.parse(v.out); } catch { /* read below */ }
    if (!v.ok || !pr?.state) return `${held}; revert PR #${p.pr} could not be read (${lastLine(v.err)})`;
  }
  const lift = () => { delete s.pinned; writeWatch(dir, s); return null; };
  if (pr.state === 'CLOSED') return lift();
  if (pr.state !== 'MERGED') return `${held}, until revert PR #${p.pr} merges or is closed`;
  const sha = pr.mergeCommit?.oid;
  if (sha && run('git', ['-C', src, 'merge-base', '--is-ancestor', sha, to]).ok) return lift();
  return `${held}; revert PR #${p.pr} merged, and ${short(to)} does not carry it yet`;
}

// The push for the last rollback, once its needs-you item is raised: [{ key, text }], sent once per key
// (supervisor.mjs) and only from the repo the item went to (`self`, the repo this pass runs for), as
// every repo's pass reads the machine's watch state; [] where §3b Push notification when a batch
// needs you is `no`.
export function rollbackPush({ dir, self = null, pushRow = () => E.configValue('push-notify') } = {}) {
  const n = readWatch(dir).notice;
  if (!n?.key || !n.text || !n.by || n.by !== self) return [];
  let row = null;
  try { row = pushRow(); } catch { /* an unreadable row reads as its default, yes */ }
  return /^no$/i.test(String(row ?? '').trim()) ? [] : [{ key: n.key, text: n.text }];
}

// `desk-q rollback <commit>`: rolls back the release installed at `commit` to the release before it, as
// a trip does. `--unpin` lifts a pin. -> { code, text }
export function manualRollback(argv, { dir, src, home = E.deskHome(), now = Date.now(), ...rest }) {
  const [arg] = argv.filter((a) => a !== '--plain');
  const usage = 'usage: desk-q rollback <commit> | desk-q rollback --unpin';
  if (!arg) return { code: 2, text: usage };
  if (arg === '--unpin') {
    const s = readWatch(dir);
    if (!s.pinned) return { code: 0, text: 'nothing to unpin: no release is pinned' };
    const was = s.pinned;
    delete s.pinned;
    writeWatch(dir, s);
    return { code: 0, text: `unpinned ${short(was.commit)}: the auto-release installs main again once its check passes` };
  }
  // A commit is named by 7 or more hex digits, so a typo never matches some other release.
  if (!/^[0-9a-f]{7,40}$/i.test(arg)) return { code: 2, text: `${usage}  (<commit>: 7 to 40 hex digits)` };
  const want = arg.toLowerCase();
  if (!src || !existsSync(src)) return { code: 1, text: `nothing rolled back: no desk-skills checkout (${src ?? `${join(home, 'source-checkout')} names none`})` };
  const lock = takeReleaseLock(dir);
  if (!lock.ok) return { code: 1, text: `nothing rolled back: a pass is checking or installing desk-skills (${lock.why ?? `pid ${lock.holder ?? '?'}`}); run it again in a minute` };
  try {
    const list = releases(home);
    const rel = releaseOf(want, home);
    const recorded = readReleases(dir).filter((r) => r.to.startsWith(want)).at(-1);
    const tripped = recorded?.to ?? (rel ? releaseCommit(rel.name, rel.info) : null);
    const before = rel ? list[list.findIndex((r) => r.name === rel.name) - 1] : null;
    const previous = recorded?.from ?? (before ? releaseCommit(before.name, before.info) : null);
    if (!tripped || !previous) {
      const kept = list.map((r) => short(releaseCommit(r.name, r.info))).join(', ') || 'none';
      return { code: 1, text: `nothing rolled back: ${arg} is not a release with one before it (releases kept: ${kept})` };
    }
    const s = readWatch(dir);
    // One killed part way is finished by running it again, or by the next check, and before any other is
    // begun: the watch state keeps one.
    const left = unfinished(s);
    if (left && left.tripped !== tripped) {
      return { code: 1, text: `nothing rolled back: the rollback of release ${short(left.tripped)} was stopped part way. The next pass finishes it, or desk-q rollback ${short(left.tripped)} does now` };
    }
    if (s.pinned?.tripped === tripped && !left) {
      return { code: 1, text: `nothing rolled back: release ${short(tripped)} is already rolled back, with ${short(s.pinned.commit)} pinned${s.pinned.pr ? ` until revert PR #${s.pinned.pr} merges or is closed` : ''}` };
    }
    const why = { metric: 'asked by hand', evidence: `desk-q rollback ${arg}` };
    s.rolling_back = { tripped, previous, ...why, samples: null };
    s.judged = { ...(s.judged ?? {}), [tripped]: { at: new Date(now).toISOString(), from: previous, verdict: 'rolled back by hand' } };
    writeWatch(dir, s);
    const r = rollBack({ dir, src, tripped, previous, ...why, home, now, ...rest });
    endRollBack(dir);
    return { code: r.pinned || r.pr ? 0 : 1, text: r.lines.join('\n') };
  } finally { lock.release(); }
}
