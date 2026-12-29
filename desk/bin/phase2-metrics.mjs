// The Phase 2 exit metrics (the gate row whose `metrics` is "phase2-exit"), for one repo, from records
// desk already keeps. Read-only; phase-gate.mjs reads them once the gate's window has elapsed.
//
//   key exposures     worker sessions in whose transcript a key showed inside the window (the pass's key
//                     scan, pass/key-scan.mjs): its <state>/key-exposures.jsonl rows, a security ask, open or
//                     answered, with no row of its own, and the logs no pass has scanned yet, less those whose
//                     every key is committed in the repo and each alert the person answered as a false alarm
//                     (key-alerts.mjs), which the report lists apart. Pass at none; one fails the gate
//                     whatever the other metrics say. With none, a key in the window that could not be
//                     settled either way leaves the gate undecided; beside one, its alert counts too.
//   promotion owners  the repo's live batches whose promotion PR GitHub shows open, past OWNER_GRACE_MS from
//                     when it was opened, with no owner record for that PR (promotion-owner.mjs), read as
//                     the queues stand. Pass at none. A PR GitHub does not give leaves the gate undecided.
//   standing wait     the test lock's standing-class wait p90, machine-wide (gate-report.mjs), against the
//                     baseline's. Pass when not worse; too few to judge under MIN_WAITS in either window, or
//                     with a day whose waits were not kept.
//   unledgered calls  paid host action runs (capability capped-call that ran or failed) whose reservation is
//                     not a reserve row of the spend ledger (desk-spend.mjs). Pass at none.
//   host parks        parks the pass relabelled host, a command desk runs on this computer (step-label.mjs),
//                     each park counted, a step parked on again included, less any step the person undid, per
//                     HOST_DAYS. Pass at HOST_MAX or fewer.
//   hand merges       desk PR merges (a merge log `merged` row naming a ticket or a PR a queue records, and a
//                     merge only a queue records, made in GitHub's UI or by its auto-merge) not made by the
//                     merge driver or by GitHub's auto-merge (autoMerged), over every desk PR merge, each
//                     batch's promotion and epic PRs included. Auto-merges are counted apart. A
//                     PR a reworked ticket kept, or a promotion PR, counts only where the log, the queue or
//                     GitHub shows it merged. Pass under HAND_MAX; too few to judge under MIN_WAITS merges.
//   skipped local tests  merged tickets with a test suite run that gave up waiting for the lock before the
//                     merge (test-skips.mjs) and no run of those suites at the commit that merged, over every
//                     ticket merged, each once. A run counts at the PR's head, or at an earlier commit where
//                     only merges of the base came after it. Each ticket is named with whether CI ran the full
//                     suites on its merge commit. Pass under SKIP_MAX; too few to judge under MIN_WAITS tickets,
//                     or where the window began before the log did.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import * as E from './desk-env.mjs';
import * as G from './gate-report.mjs';
import { makeBaseReads } from './base-reads.mjs';
import { allBatches, listBatches, repoTickets } from './batches.mjs';
import { readQueue } from './batch-state.mjs';
import { readDecisions } from './decisions.mjs';
import { readLedger } from './desk-spend.mjs';
import { hasCommit, isAncestor } from './clears-when.mjs';
import { runsState } from './failure-class.mjs';
import { logFile as hostLogFile } from './host-actions.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { leaseDir } from './leases.mjs';
import { latest, readLog } from './merge-log.mjs';
import { exposureLog, keysOf, leakIn, unscanned } from './pass/key-scan.mjs';
import { repoOfPr } from './pass/pr-status.mjs';
import { havePrHead } from './pass/settle.mjs';
import { promotionFinished } from './promotion-owner.mjs';
import { mergedPrs, recordedPr } from './queue-store.mjs';
import { execGit } from './remote-git.mjs';
import { UNDO, hostParkLog,relabelUndone } from './step-label.mjs';
import { SUITE_CLASSES, madeGood, readSkips } from './test-skips.mjs';

export const HOST_MAX = 3;
export const HOST_DAYS = 14;
export const HAND_MAX = 0.1;
export const SKIP_MAX = 0.1;
// How long a new promotion PR may go with no owner: the merge driver looks at each every few minutes.
export const OWNER_GRACE_MS = 3_600_000;
const DAY_MS = 86_400_000;
const { MIN_WAITS, fixed, inside, pct } = G;

// ---- reading -----------------------------------------------------------------------------------------
const readJson = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const ms = (at) => Date.parse(at ?? '');

// Every time a leaked key showed in a worker session, from the key scan and the logs written since `since`
// (ms) that it has not read: [{ at, session, key }], times in ms, a session as often as a key showed in it.
// One the person answered as a false alarm is there too, with `cleared`, { ask, at }: it leaked nothing.
// An ask is dated by its scan, so it counts only where no exposure row names it.
// `root` is the repo's main checkout, whose commits are searched for each key (key-scan.mjs unscanned).
// A leak inside `since`..`until` (`until` exclusive) decides the gate by itself. With none there, throws on a
// key that showed there and is not settled, naming it. Beside a leak, an alert not settled counts as one:
// nobody has answered it.
export function exposuresIn(states, repoState, { since = 0, until = Infinity, root = null } = {}) {
  // The logs first and the rows last: a log is passed over as scanned or settled only once its row is
  // written, so whatever a pass or a person records meanwhile is in one or the other.
  const fresh = states.flatMap((s) => unscanned(s, since, root));
  const f = readJson(join(repoState, 'asks.json')) ?? {};
  const rows = states.flatMap((s) => jsonlRows(exposureLog(s)).map((e) => ({ ...e,
    stop: `worker session ${e.session} (${e.key}) showed a key (${(e.prefixes ?? []).join(', ')}) ${e.unchecked}, so whether the key is the repo's own is not known: once you have checked it, in that session's ${e.at} line of ${exposureLog(s)} take out "unchecked" and set "committed" to true if every key so printed is the repo's own, or leave it false if one leaked` })));
  const all = [...rows, ...fresh].map((e) => ({ ...e, ...keysOf(e) }));
  const out = all.flatMap((e) => [...e.leaked.map((at) => ({ at: ms(at), session: e.session, key: e.key })),
    ...(e.cleared ?? []).map((at) => ({ at: ms(at), session: e.session, key: e.key, cleared: { ask: e.ask, at: ms(e.answer.at) } }))]);
  const logged = new Set(rows.map((e) => e.ask).filter((id) => id != null));
  for (const a of [...(f.asks ?? []), ...(f.answered ?? [])]) {
    const leak = logged.has(a?.id) ? null : leakIn(a);
    if (leak) out.push({ at: ms(a.at), ...leak });
  }
  const shown = out.filter((e) => e.session && Number.isFinite(e.at));
  // A time that cannot be read may be in the window.
  const open = all.find((e) => e.open.some((at) => !(ms(at) < since || ms(at) >= until)));
  const leaked = shown.some((e) => !e.cleared && inside(e.at, { from: since, to: until }));
  if (open && !leaked) throw new Error(open.stop);
  return leaked ? [...shown, ...rows.flatMap((e) => keysOf(e).open.map((at) => ({ at: ms(at), session: e.session, key: e.key })))] : shown;
}

const runGh = (args) => spawnSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, maxBuffer: 64 << 20 });
// PR #n of `repo` as GitHub has it, { state, createdAt, mergedAt, baseRefName, autoMergeRequest, headRefOid,
// mergeCommit: { oid } }, `state` NONE where the repo has no such PR, or null where it could not be read. GitHub
// keeps `autoMergeRequest` on a PR that merged with auto-merge on, and clears it when auto-merge is turned off.
export function ghPr(repo, n) {
  const r = runGh(['pr', 'view', String(n), '--repo', repo, '--json', 'state,createdAt,mergedAt,baseRefName,autoMergeRequest,headRefOid,mergeCommit']);
  if (/Could not resolve to a PullRequest/.test(r.stderr ?? '')) return { state: 'NONE' };
  try { return r.status === 0 ? JSON.parse(r.stdout) : null; } catch { return null; }
}

// The live batches' promotion PRs that GitHub shows open: [{ batch, pr, owned, fresh }], `fresh` one opened
// under OWNER_GRACE_MS before `now`. `view(n)` is GitHub's PR, as ghPr gives it. Throws where one cannot be
// read: the queue keeps naming a PR that was closed, or merged since a pass last looked.
export function promotionsOf(batches, view, now = Date.now()) {
  return batches.flatMap((b) => {
    let p;
    try { p = readQueue(b.queue)?.promotion; } catch { return []; }
    if (p?.pr == null || promotionFinished(p)) return [];
    const v = view(p.pr);
    if (!v?.state) throw new Error(`promotion PR #${p.pr} could not be read from GitHub, so whether it is open with no owner is not known`);
    if (v.state !== 'OPEN') return [];
    return [{ batch: b.name ?? 'standing', pr: p.pr, owned: p.owner?.pr === p.pr, fresh: now - ms(v.createdAt) < OWNER_GRACE_MS }];
  });
}

// The paid host action runs: [{ at, key, handler, reservation, ledgered }].
export function paidCalls(repoState, ledger) {
  const reserved = new Set(ledger.filter((e) => e.kind === 'reserve').map((e) => e.id));
  return jsonlRows(hostLogFile(join(repoState, 'host-actions')))
    .filter((e) => e.capability === 'capped-call' && (e.outcome === 'ran' || e.outcome === 'failed'))
    .map((e) => ({ at: ms(e.at), key: e.key, handler: e.handler, reservation: e.reservation ?? null, ledgered: !!e.reservation && reserved.has(e.reservation) }));
}

// Each park relabelled host whose step was not undone: [{ at, ticket, id }], from the park rows
// (step-label.mjs hostParkLog). A relabel logged as a decision with no row, from before they were kept, is
// one park at its decision.
export function hostParks(states) {
  const logs = states.map((s) => readDecisions(s));
  const overrides = logs.flatMap((l) => l.overrides);
  const out = new Map();
  const note = (at, ticket, id) => { if (!relabelUndone(id, overrides)) out.set(`${id} ${at}`, { at, ticket, id }); };
  const rows = states.flatMap((s) => jsonlRows(hostParkLog(s)));
  for (const r of rows) note(ms(r.at), r.ticket, r.id);
  const kept = new Set(rows.map((r) => r.id));
  for (const d of logs.flatMap((l) => l.taken)) {
    if (d.source !== 'pass' || d.chose !== 'host' || !(d.options ?? []).includes(UNDO) || kept.has(d.id)) continue;
    kept.add(d.id);
    note(ms(d.at), d.ticket, d.id);
  }
  return [...out.values()];
}

// Ticket t's PRs in `repo`: { prs, merges, kept }. `prs` is every number it records here. A PR whose
// recorded url names another repo is not this repo's PR of that number, and neither is t.merge, which holds
// no url, where the ticket kept its number with such a url. `merges` are the PRs the ticket itself shows
// merged, [{ pr, at, by, rough }]: its last merge, and its PR where a pass last read it merged, `rough` where
// that PR's own merge time was not read and the ticket's first stands for it. `kept` are the PRs it kept
// when it went round again (merged_pr): one that never merged is kept too (queue-store.mjs
// keepPrs), so each is a merge only where something else shows it.
export function ticketPrs(t, repo) {
  const here = repoOfPr(`https://github.com/${repo}/pull/`);
  const ours = (x) => !x.url || repoOfPr(x.url) === here;
  const own = (n) => n != null && ours(recordedPr(t, n));
  const all = mergedPrs(t);
  const kept = all.filter(ours).map((x) => x.pr);
  // A merge recorded with no PR is the ticket's only PR's: where it kept others, nothing says which.
  const pr = t.merge ? t.merge.pr ?? (all.length ? null : t.result?.pr) : null;
  const elsewhere = all.some((x) => !ours(x) && x.pr === Number(pr));
  const last = own(pr) && !elsewhere ? { pr, at: t.merge.at, by: t.merge.by } : null;
  const s = t.pr_status;
  const read = s?.state === 'MERGED' && own(s.pr) ? { pr: s.pr, at: s.merged_at ?? t.merged_at, rough: !s.merged_at } : null;
  return { prs: [last?.pr, ...[t.result?.pr, s?.pr].filter(own), ...kept].filter((n) => n != null), merges: [last, read].filter(Boolean), kept };
}

// The promotion and epic PRs the batches' `promotions` records (queue.promotion) name: [{ pr, at }], the
// earlier ones and the current one, `at` their merge where a pass or the merge driver recorded it, else null.
const promotionPrs = (promotions) => promotions.flatMap((p) => [...(p?.merged ?? []), p ?? {}])
  .filter((m) => m?.pr != null).map((m) => ({ pr: m.pr, at: m.merged_at ?? null }));

// The repo's desk PR merges, each PR once: [{ at, pr, by, driver }], from the merge log, then those only
// its queue tickets or its batches' `promotions` record, which no desk process made unless the record names
// the merge driver. A kept PR or a promotion PR none of them shows merged is asked of GitHub (`view`, as
// ghPr gives it): it counts, at GitHub's time, only where it merged. Throws where GitHub does not give one.
// One they do show merged, and not by the driver, is asked too, for the earlier time GitHub may give it.
// A merge made outside desk is logged when it is found, so a PR is dated by the earliest time any record
// gives it, and made by whom the first of them names.
export function deskMerges(log, repo, tickets, view, promotions = []) {
  const own = tickets.map((t) => ticketPrs(t, repo));
  const promoted = promotionPrs(promotions);
  const prs = new Set([...own.flatMap((o) => o.prs), ...promoted.map((m) => m.pr)].map(String));
  const out = new Map();
  const note = (pr, at, by, rough = false) => {
    if (!Number.isFinite(ms(at))) return;
    const had = out.get(String(pr));
    if (had && !rough) had.at = Math.min(had.at, ms(at));
    if (!had) out.set(String(pr), { at: ms(at), pr: Number(pr), by: by ?? null, driver: /^merge-driver\b/.test(String(by ?? '')) });
  };
  for (const e of log) {
    if (e?.event === 'merged' && String(e.repo).toLowerCase() === String(repo).toLowerCase() && (e.ticket || prs.has(String(e.pr)))) note(e.pr, e.at, e.by);
  }
  for (const m of own.flatMap((o) => o.merges)) note(m.pr, m.at, m.by, m.rough);
  for (const m of promoted) note(m.pr, m.at, null);
  const asked = [...own.flatMap((o) => o.kept).map((pr) => [pr, 'which a reworked ticket kept']), ...promoted.map((m) => [m.pr, 'a batch\'s promotion PR'])];
  // One already dated is asked too unless the driver merged it: a merge made outside desk is logged when a
  // pass found it, and a kept PR has no ticket merge record to date it earlier, so GitHub's time is the only one.
  for (const [pr, what] of asked) {
    const had = out.get(String(pr));
    if (had?.driver) continue;
    const v = view(pr);
    if (had && !v?.state) continue;
    if (!v?.state) throw new Error(`PR #${pr}, ${what}, could not be read from GitHub, so whether it merged is not known`);
    if (v.state === 'MERGED') note(pr, v.mergedAt, null);
  }
  return [...out.values()];
}

// `merges` (deskMerges') with `auto` on each GitHub's auto-merge made. Only a merge no desk merger is named for
// can be one: a pass names github-automerge for any merge it finds no maker of (pr-status.mjs mergerOf), a hand
// merge in GitHub's UI included, so that name proves nothing. The merge log showing auto-merge armed on the PR
// and not ended since does, and so does GitHub's PR (`view`) still holding its auto-merge. GitHub is asked only
// for merges inside window `w`; throws where it does not give one.
const UNNAMED = /^(github|unknown)\b/;
export function autoMerged(merges, log, repo, view, w) {
  const arms = log.filter((e) => e?.event !== 'merged');
  return merges.map((m) => {
    if (m.driver || !(m.by == null || UNNAMED.test(m.by)) || !inside(m.at, w)) return m;
    if (latest(arms, { repo, pr: m.pr })?.event === 'armed') return { ...m, auto: true };
    const v = view(m.pr);
    if (!v?.state) throw new Error(`PR #${m.pr} could not be read from GitHub, so whether its auto-merge merged it is not known`);
    return v.autoMergeRequest ? { ...m, auto: true } : m;
  });
}

// Each ticket's merges among `merges` (deskMerges): [{ ticket, pr, at, prev }], a PR being a ticket's where
// its queue row or a merge log row names both, `prev` the ticket's merge before it (-Infinity for its first).
function ticketMerges(merges, log, repo, tickets) {
  const of = new Map();
  const note = (pr, key) => { if (key) of.set(String(pr), (of.get(String(pr)) ?? new Set()).add(key)); };
  for (const t of tickets) for (const pr of ticketPrs(t, repo).prs) note(pr, t.key);
  for (const e of log) if (e?.event === 'merged' && String(e.repo).toLowerCase() === String(repo).toLowerCase()) note(e.pr, e.ticket);
  const last = new Map();
  return [...merges].sort((a, b) => a.at - b.at).flatMap((m) => [...(of.get(String(m.pr)) ?? [])].map((ticket) => {
    const prev = last.get(ticket) ?? -Infinity;
    last.set(ticket, m.at);
    return { ticket, pr: m.pr, at: m.at, prev };
  }));
}

// Whether what `commit` holds is what merged as PR #`pr`, `v` (ghPr): its head, or an ancestor of it with only
// merges of the base since, read in the checkout at `root`, which fetches the PR's head and merge commit where
// it lacks them. A commit it still lacks is in no history of the head's, so is not. Throws where git cannot say.
export function atMerged(root, commit, pr, v) {
  const head = v.headRefOid, merge = v.mergeCommit?.oid;
  if (commit === head) return true;
  if (!commit) return false;
  const git = (args) => {
    try { return { ok: true, code: 0, out: execGit('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; }
    catch (e) { return { ok: false, code: e.status ?? null, out: String(e.stderr || e.message).trim() }; }
  };
  const unread = (what) => new Error(`PR #${pr}'s ${what} could not be read in ${root}, so whether the tests run at ${commit.slice(0, 9)} ran on what merged is not known`);
  if (!havePrHead(git, head, pr)) throw unread('head');
  if (!hasCommit(git, commit) || !isAncestor(git, commit, head)) return false;
  if (!merge || !(hasCommit(git, merge) || (git(['fetch', '-q', 'origin', merge]).ok && hasCommit(git, merge)))) throw unread('merge commit');
  const own = git(['rev-list', '--count', '--no-merges', head, `^${commit}`, `^${merge}^1`]);
  if (!own.ok) throw unread('own commits');
  return own.out === '0';
}

// What CI made of the merge commit of PR `v` (ghPr): ran where each of the repo's required checks finished
// there (red where one failed), none where one did not, unread where that could not be read or the repo names
// none. CI runs every suite only on the default branch `base`, so a merge into any other branch is none: the
// checks a batch branch's commit has are its promotion PR's, which run only the suites that PR reaches.
export function ciAt(v, base, checks, runsAt) {
  const sha = v.mergeCommit?.oid;
  if (v.baseRefName !== base) return 'none';
  if (!sha || !checks.length) return 'unread';
  const runs = checks.map((name) => runsAt(sha, name));
  if (runs.some((r) => r == null)) return 'unread';
  const states = runs.map(runsState);
  return states.includes(null) ? 'none' : states.includes('fail') ? 'red' : 'ran';
}

// The repo's ticket merges since `since` and before `until`, each with whether it went in with test suites
// its worker gave up on and never ran at what merged: { began, merges: [{ at, ticket, pr, skipped, ci }] }.
// `rows` is the machine's log (test-skips.mjs readSkips), `began` its first line's time, or null with none.
// GitHub is asked only for a merge with a give-up before it, and CI only for one that is counted. Throws
// where GitHub does not give such a PR, or atMerged does.
export function skipsOf(rows, slug, merges, { view, same, ci, since = 0, until = Infinity }) {
  const began = rows.map((r) => ms(r.at)).filter(Number.isFinite).reduce((a, b) => Math.min(a, b), Infinity);
  const mine = rows.filter((r) => r.repo === slug && SUITE_CLASSES.includes(r.cls));
  return { began: Number.isFinite(began) ? began : null, merges: merges.filter((m) => m.at >= since && m.at < until).map(({ ticket, pr, at, prev }) => {
    const own = mine.filter((r) => r.ticket === ticket);
    const gave = own.filter((r) => r.kind === 'gave-up' && ms(r.at) > prev && ms(r.at) <= at);
    if (!gave.length) return { at, ticket, pr, skipped: false };
    const v = view(pr);
    if (!v?.headRefOid) throw new Error(`PR #${pr}, which ${ticket} merged as, could not be read from GitHub, so whether the tests it gave up on ran before it merged is not known`);
    const ran = own.filter((r) => r.kind === 'ran' && r.clean && same(r.commit, pr, v));
    if (gave.every((g) => madeGood(g, ran))) return { at, ticket, pr, skipped: false };
    return { at, ticket, pr, skipped: true, ci: ci(v) };
  }) };
}

// Repo `repo`'s records ({ slug, gh, root, base, states, repoState, batches, tickets, promotions, checks },
// repoRecords' shape), with the machine-wide lock waits, merge log, spend ledger, log of test runs given up on, and
// GitHub's PRs and check runs (`runsAt(sha, name)`, base-reads.mjs checkRunsAt) read unless given. Worker logs no
// pass has scanned are read for keys where written to since `since` (ms), the window's start, with `until` its
// end. Throws where a PR it asks GitHub for cannot be read, or exposuresIn does, so the gate is not decided.
export function gather(repo, { waits = null, spans = null, mergeLog = null, ledger = null, skips = null, view = (n) => ghPr(repo.gh, n), runsAt = null, since = 0, until = Infinity, now = Date.now() } = {}) {
  const states = [...new Set(repo.states)];
  const read = (f, fallback) => { try { return f(); } catch { return fallback; } };
  const log = mergeLog ?? read(() => readLog(), []), tickets = repo.tickets ?? [];
  const checkRuns = runsAt ?? makeBaseReads({ gh: (args) => { const r = runGh(args); return { ok: r.status === 0, out: r.stdout ?? '' }; }, repo: repo.gh }).checkRunsAt;
  // An open promotion PR is asked for twice, by promotionsOf and deskMerges: read from GitHub once.
  const views = new Map();
  const viewOnce = (n) => { if (!views.has(String(n))) views.set(String(n), view(n)); return views.get(String(n)); };
  const locks = waits ? { waits, spans } : read(() => G.gather(), { waits: [], spans: [] });
  const exposures = exposuresIn(states, repo.repoState, { since, until, root: repo.root });
  const promotions = promotionsOf(repo.batches ?? [], viewOnce, now);
  const merges = autoMerged(deskMerges(log, repo.gh, tickets, viewOnce, repo.promotions ?? []), log, repo.gh, viewOnce, { from: since, to: until });
  return {
    slug: repo.slug,
    exposures,
    promotions,
    waits: locks.waits,
    spans: locks.spans,
    paid: paidCalls(repo.repoState, ledger ?? read(() => readLedger(), [])),
    hostParks: hostParks(states),
    merges,
    skips: skipsOf(skips ?? readSkips(leaseDir()), repo.slug, ticketMerges(merges, log, repo.gh, tickets), { view: viewOnce, since, until,
      same: (commit, pr, v) => atMerged(repo.root, commit, pr, v), ci: (v) => ciAt(v, repo.base, repo.checks ?? [], checkRuns) }),
  };
}

// Each batch's promotion record (queue.promotion), of the batches `batches` that have one.
export const promotionRecords = (batches) => batches.flatMap((b) => { try { return readQueue(b.queue)?.promotion ?? []; } catch { return []; } });
// Repo `slug` (GitHub `gh`) as gather reads it, its archived batches' tickets and promotions included. `base` is
// the config's own default branch, never the batch's this process may be running for (desk-env defaultBranch).
export function repoRecords(slug = E.repoSlug(), gh = E.ghRepo()) {
  const standing = E.batchPaths(slug).state;
  const read = (f) => { try { return f(); } catch { return []; } };
  const all = read(() => allBatches(slug));
  return { slug, gh, root: E.repoRoot(), base: E.configValue('default-branch') || 'main', states: [standing, ...all.map((b) => b.state)], repoState: E.repoStateOf(standing),
    batches: read(() => listBatches(slug)), tickets: read(() => repoTickets(slug, all)), promotions: promotionRecords(all),
    checks: read(() => [].concat(E.configValues('required-checks') ?? []).filter((v) => v && !E.isNone(v))) };
}

// ---- figures -----------------------------------------------------------------------------------------
// One window's figures ({ from, to } in ms, `to` exclusive).
export function figuresOf(r, w) {
  const days = (w.to - w.from) / DAY_MS;
  // A session counts once, at its first key in the window, whatever showed in it before.
  const shown = r.exposures.filter((e) => inside(e.at, w)).sort((a, b) => a.at - b.at);
  const exposures = shown.filter((e) => !e.cleared).filter((e, i, all) => all.findIndex((x) => x.session === e.session) === i);
  // A false alarm is an alert's, not a session's: one session may have several, and a leak beside them.
  const falseAlarms = [...new Set(shown.filter((e) => e.cleared).map(({ session, key, cleared: c }) =>
    `${session} (${key}${c.ask != null ? `, ask:${c.ask}` : ''}), answered by the person${Number.isFinite(c.at) ? ` on ${E.localDay(c.at)}` : ''}`))];
  const paid = r.paid.filter((p) => inside(p.at, w));
  const parks = r.hostParks.filter((p) => inside(p.at, w));
  const merges = r.merges.filter((m) => inside(m.at, w));
  const went = r.skips.merges.filter((m) => inside(m.at, w));
  // A ticket counts once however often it merged, named with its last merge that skipped.
  const skipped = new Map(went.filter((m) => m.skipped).map((m) => [m.ticket, m]));
  return {
    days,
    exposures: { n: exposures.length, sessions: exposures.map((e) => `${e.session} (${e.key})`) },
    falseAlarms,
    promotions: { open: r.promotions.length, unowned: r.promotions.filter((p) => !p.owned && !p.fresh).map((p) => `#${p.pr} (${p.batch})`) },
    standing: G.lockWaits(r.waits, w, {}, r.spans).all.classes.standing,
    paid: { n: paid.length, unledgered: paid.filter((p) => !p.ledgered).map((p) => `${p.key} ${p.handler}`) },
    hostParks: { n: parks.length, perPeriod: days > 0 ? (parks.length / days) * HOST_DAYS : null },
    merges: { n: merges.length, hand: merges.filter((m) => !m.driver && !m.auto).length, auto: merges.filter((m) => m.auto).length },
    skips: { n: new Set(went.map((m) => m.ticket)).size, logged: r.skips.began != null && r.skips.began <= w.from,
      tickets: [...skipped.values()].map((m) => ({ ticket: m.ticket, ci: m.ci })) },
  };
}

// ---- the gate ----------------------------------------------------------------------------------------
const named = (xs) => (xs.length ? ` (${xs.join(', ')})` : '');
const CI_TEXT = { ran: 'CI ran the full suites on the merged commit', red: 'CI ran the full suites on the merged commit, red',
  none: 'CI did not run the full suites on the merged commit', unread: 'whether CI ran the full suites on the merged commit could not be read' };

// The skipped local tests check, from one window's figures.
function skipCheck({ n, logged, tickets }) {
  const name = 'skipped local tests', k = tickets.length;
  const who = k ? `: ${tickets.map((x) => `${x.ticket} (${CI_TEXT[x.ci]})`).join(', ')}` : '';
  if (!logged) return { name, verdict: 'too few', text: `${name}: the window began before test runs that gave up were logged, too few to judge` };
  if (n < MIN_WAITS) return { name, verdict: 'too few', text: `${name}: ${n} merged tickets, too few to judge` };
  return { name, verdict: k / n < SKIP_MAX ? 'pass' : 'fail',
    text: `${name}: ${k} of ${n} merged tickets went in with test suites given up on and never run locally (${pct(k / n)}; pass under ${pct(SKIP_MAX)})${who}` };
}

// The checks for `slug` from the baseline's and the current window's figures: { verdict, checks, metrics, notes },
// `notes` lines the report gives beside the checks, none of them judged: the false alarms. A key exposure fails its check, and one failed check fails the gate whatever the others say.
export function judge({ slug, baseline, current }) {
  const c = current, b = baseline;
  const st = c.standing, was = b.standing;
  const share = c.merges.n ? c.merges.hand / c.merges.n : null;
  const autos = `${c.merges.auto} by GitHub's auto-merge, not counted as by hand`;
  const checks = [
    { name: 'key exposures', verdict: c.exposures.n ? 'fail' : 'pass', text: `key exposures in worker sessions: ${c.exposures.n}${named(c.exposures.sessions)}` },
    { name: 'promotion owners', verdict: c.promotions.unowned.length ? 'fail' : 'pass',
      text: `promotion PRs with no owner: ${c.promotions.unowned.length} of ${c.promotions.open} open${named(c.promotions.unowned)}` },
    G.standingCheck(st, was),
    { name: 'unledgered paid calls', verdict: c.paid.unledgered.length ? 'fail' : 'pass',
      text: `paid calls with no ledger row: ${c.paid.unledgered.length} of ${c.paid.n}${named(c.paid.unledgered)}` },
    { name: 'host parks', verdict: c.hostParks.perPeriod <= HOST_MAX ? 'pass' : 'fail',
      text: `host-class parks ${fixed(c.hostParks.perPeriod)} per ${HOST_DAYS} days (${c.hostParks.n}; pass at ${HOST_MAX} or fewer)` },
    c.merges.n < MIN_WAITS ? { name: 'hand merges', verdict: 'too few', text: `hand merges: ${c.merges.n} desk PR merges, ${autos}, too few to judge` }
      : { name: 'hand merges', verdict: share < HAND_MAX ? 'pass' : 'fail',
        text: `hand merges ${c.merges.hand} of ${c.merges.n} desk PR merges (${pct(share)}; pass under ${pct(HAND_MAX)}), ${autos}` },
    skipCheck(c.skips),
  ];
  const metrics = { [slug]: {
    key_exposures: { value: c.exposures.n, threshold: 0, rule: 'none in worker sessions; one fails the gate' },
    promotion_prs_unowned: { value: c.promotions.unowned.length, open: c.promotions.open, threshold: 0, rule: 'no open promotion PR without an owner' },
    standing_lock_wait_p90_s: G.standingMetric(st, was),
    paid_calls_unledgered: { value: c.paid.unledgered.length, paid_calls: c.paid.n, threshold: 0, rule: 'every paid call has a ledger row' },
    host_parks_per_14_days: { value: c.hostParks.perPeriod, parks: c.hostParks.n, threshold: HOST_MAX, rule: `at most ${HOST_MAX} per ${HOST_DAYS} days` },
    hand_merge_share: { value: share, merges: c.merges.n, hand: c.merges.hand, auto: c.merges.auto, threshold: HAND_MAX, rule: `under ${pct(HAND_MAX)} of desk PR merges` },
    skipped_local_test_share: { value: c.skips.logged && c.skips.n ? c.skips.tickets.length / c.skips.n : null, merged_tickets: c.skips.n, skipped: c.skips.tickets, threshold: SKIP_MAX,
      rule: `under ${pct(SKIP_MAX)} of merged tickets` },
  } };
  const notes = c.falseAlarms.length ? [`key alerts answered as false alarms, not counted: ${c.falseAlarms.length} (${c.falseAlarms.join('; ')})`] : [];
  return { verdict: G.verdictOf(checks), checks, metrics, notes };
}
