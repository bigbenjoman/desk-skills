// The Phase 2 exit metrics (the gate row whose `metrics` is "phase2-exit"), for one repo, from records
// desk already keeps. Read-only; phase-gate.mjs reads them once the gate's window has elapsed.
//
//   key exposures     worker sessions in whose transcript a key showed inside the window (the pass's key
//                     scan, pass/key-scan.mjs): its <state>/key-exposures.jsonl rows, a security ask, open or
//                     answered, with no row of its own, and the logs no pass has scanned yet, less those whose
//                     every source was a file committed in the repo. Pass at none; one fails the gate whatever
//                     the other metrics say.
//   promotion owners  the repo's live batches whose promotion PR GitHub shows open, past OWNER_GRACE_MS from
//                     when it was opened, with no owner record for that PR (promotion-owner.mjs), read as
//                     the queues stand. Pass at none. A PR GitHub does not give leaves the gate undecided.
//   standing wait     the test lock's standing-class wait p90, machine-wide (gate-report.mjs), against the
//                     baseline's. Pass when not worse; too few to judge under MIN_WAITS in either window.
//   unledgered calls  paid host action runs (capability capped-call that ran or failed) whose reservation is
//                     not a reserve row of the spend ledger (desk-spend.mjs). Pass at none.
//   host parks        parks the pass relabelled host, a command desk runs on this computer (step-label.mjs),
//                     each park counted, a step parked on again included, less any step the person undid, per
//                     HOST_DAYS. Pass at HOST_MAX or fewer.
//   hand merges       desk PR merges (a merge log `merged` row naming a ticket or a PR a queue ticket records,
//                     and a merge only a queue ticket records, made in GitHub's UI or by its auto-merge) not
//                     made by the merge driver, over every desk PR merge. Pass under HAND_MAX; too few to
//                     judge under MIN_WAITS merges.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import * as E from './desk-env.mjs';
import * as G from './gate-report.mjs';
import { allBatches, listBatches, repoTickets } from './batches.mjs';
import { readQueue } from './batch-state.mjs';
import { readDecisions } from './decisions.mjs';
import { readLedger } from './desk-spend.mjs';
import { logFile as hostLogFile } from './host-actions.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { readLog } from './merge-log.mjs';
import { exposureLog, unscanned } from './pass/key-scan.mjs';
import { repoOfPr } from './pass/pr-status.mjs';
import { promotionFinished } from './promotion-owner.mjs';
import { mergedPrs, recordedPr } from './queue-store.mjs';
import { UNDO, hostParkLog, relabelUndone } from './step-label.mjs';

export const HOST_MAX = 3;
export const HOST_DAYS = 14;
export const HAND_MAX = 0.1;
// How long a new promotion PR may go with no owner: the merge driver looks at each every few minutes.
export const OWNER_GRACE_MS = 3_600_000;
const DAY_MS = 86_400_000;
const { MIN_WAITS } = G;

// ---- reading -----------------------------------------------------------------------------------------
const readJson = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const ms = (at) => Date.parse(at ?? '');
const ASK = /^Security: worker session (\S+) \(([^)]*)\) has a key in its transcript/;

// Every time a key showed in a worker session, from the key scan and the logs written since `since` (ms)
// that it has not read: [{ at, session, key }], times in ms, a session as often as a key showed in it. An
// ask is dated by its scan, so it counts only where no exposure row names it.
export function exposuresIn(states, repoState, since = 0) {
  const rows = states.flatMap((s) => jsonlRows(exposureLog(s)));
  const out = [...rows, ...states.flatMap((s) => unscanned(s, since))].filter((e) => !e.committed)
    .flatMap((e) => (e.times ?? [e.at]).map((at) => ({ at: ms(at), session: e.session, key: e.key })));
  const logged = new Set(rows.map((e) => e.ask).filter((id) => id != null));
  const f = readJson(join(repoState, 'asks.json')) ?? {};
  for (const a of [...(f.asks ?? []), ...(f.answered ?? [])]) {
    const m = a?.kind === 'security' && !logged.has(a.id) ? ASK.exec(String(a.text ?? '')) : null;
    if (m) out.push({ at: ms(a.at), session: m[1], key: m[2] });
  }
  return out.filter((e) => e.session && Number.isFinite(e.at));
}

// PR #n of `repo` as GitHub has it, { state, createdAt }, or null where it could not be read.
function ghPr(repo, n) {
  const r = spawnSync('gh', ['pr', 'view', String(n), '--repo', repo, '--json', 'state,createdAt'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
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

// Ticket t's PRs in `repo`, as strings: one whose recorded url names another repo's PR is not this repo's
// PR of the same number.
const prsHere = (t, repo) => [...[t.result?.pr, t.merge?.pr, t.pr_status?.pr].filter((n) => n != null).map((n) => recordedPr(t, n)), ...mergedPrs(t)]
  .filter((x) => !x.url || repoOfPr(x.url) === repoOfPr(`https://github.com/${repo}/pull/`)).map((x) => String(x.pr));

// The merges ticket t itself records: [{ pr, at, by }], its last merge, its PR as a pass last read it, and
// each earlier PR kept when it went round again, the first dated by the ticket's first merge and any
// between by its last.
function mergesOn(t) {
  const last = t.merge ? { pr: t.merge.pr ?? t.result?.pr, at: t.merge.at, by: t.merge.by } : null;
  const read = t.pr_status?.state === 'MERGED' ? { pr: t.pr_status.pr, at: t.pr_status.merged_at ?? t.merged_at } : null;
  const earlier = mergedPrs(t).map((x, i) => ({ pr: x.pr, at: i === 0 ? t.merged_at : t.merge?.at ?? t.merged_at }));
  return [last, read, ...earlier].filter((m) => m?.pr != null);
}

// The repo's desk PR merges, each PR once: [{ at, pr, by, driver }], from the merge log, then those only
// its queue tickets record, which no desk process made unless the record names the merge driver.
export function deskMerges(log, repo, tickets) {
  const own = tickets.map((t) => ({ t, prs: new Set(prsHere(t, repo)) }));
  const prs = new Set(own.flatMap((o) => [...o.prs]));
  const out = new Map();
  const note = (pr, at, by) => {
    if (!out.has(String(pr)) && Number.isFinite(ms(at))) out.set(String(pr), { at: ms(at), pr: Number(pr), by: by ?? null, driver: /^merge-driver\b/.test(String(by ?? '')) });
  };
  for (const e of log) {
    if (e?.event === 'merged' && String(e.repo).toLowerCase() === String(repo).toLowerCase() && (e.ticket || prs.has(String(e.pr)))) note(e.pr, e.at, e.by);
  }
  for (const { t, prs: mine } of own) for (const m of mergesOn(t)) if (mine.has(String(m.pr))) note(m.pr, m.at, m.by);
  return [...out.values()];
}

// Repo `repo`'s records ({ slug, gh, states, repoState, batches, tickets }, repoRecords' shape), with the
// machine-wide lock waits, merge log, spend ledger and GitHub's promotion PRs read unless given. Worker
// logs no pass has scanned are read for keys where written to since `since` (ms). Throws where a promotion
// PR or such a log cannot be read, so the gate is not decided on it.
export function gather(repo, { waits = null, mergeLog = null, ledger = null, view = (n) => ghPr(repo.gh, n), since = 0, now = Date.now() } = {}) {
  const states = [...new Set(repo.states)];
  const read = (f, fallback) => { try { return f(); } catch { return fallback; } };
  return {
    slug: repo.slug,
    exposures: exposuresIn(states, repo.repoState, since),
    promotions: promotionsOf(repo.batches ?? [], view, now),
    waits: waits ?? read(() => G.gather().waits, []),
    paid: paidCalls(repo.repoState, ledger ?? read(() => readLedger(), [])),
    hostParks: hostParks(states),
    merges: deskMerges(mergeLog ?? read(() => readLog(), []), repo.gh, repo.tickets ?? []),
  };
}

// Repo `slug` (GitHub `gh`) as gather reads it.
export function repoRecords(slug = E.repoSlug(), gh = E.ghRepo()) {
  const standing = E.batchPaths(slug).state;
  const read = (f) => { try { return f(); } catch { return []; } };
  const all = read(() => allBatches(slug));
  return { slug, gh, states: [standing, ...all.map((b) => b.state)], repoState: E.repoStateOf(standing),
    batches: read(() => listBatches(slug)), tickets: read(() => repoTickets(slug, all)) };
}

// ---- figures -----------------------------------------------------------------------------------------
const inside = (at, { from, to }) => at >= from && at < to;

// One window's figures ({ from, to } in ms, `to` exclusive).
export function figuresOf(r, w) {
  const days = (w.to - w.from) / DAY_MS;
  // A session counts once, at its first key in the window, whatever showed in it before.
  const exposures = r.exposures.filter((e) => inside(e.at, w)).sort((a, b) => a.at - b.at)
    .filter((e, i, all) => all.findIndex((x) => x.session === e.session) === i);
  const paid = r.paid.filter((p) => inside(p.at, w));
  const parks = r.hostParks.filter((p) => inside(p.at, w));
  const merges = r.merges.filter((m) => inside(m.at, w));
  return {
    days,
    exposures: { n: exposures.length, sessions: exposures.map((e) => `${e.session} (${e.key})`) },
    promotions: { open: r.promotions.length, unowned: r.promotions.filter((p) => !p.owned && !p.fresh).map((p) => `#${p.pr} (${p.batch})`) },
    standing: G.lockWaits(r.waits, w).all.classes.standing,
    paid: { n: paid.length, unledgered: paid.filter((p) => !p.ledgered).map((p) => `${p.key} ${p.handler}`) },
    hostParks: { n: parks.length, perPeriod: days > 0 ? (parks.length / days) * HOST_DAYS : null },
    merges: { n: merges.length, hand: merges.filter((m) => !m.driver).length },
  };
}

// ---- the gate ----------------------------------------------------------------------------------------
const pct = (x) => `${Math.floor(x * 100)}%`;
const fixed = (x) => (x == null ? '-' : Number(x).toFixed(2));
const named = (xs) => (xs.length ? ` (${xs.join(', ')})` : '');

// The checks for `slug` from the baseline's and the current window's figures: { verdict, checks, metrics }.
// A key exposure fails the gate whatever the other checks say.
export function judge({ slug, baseline, current }) {
  const c = current, b = baseline;
  const st = c.standing, was = b.standing;
  const share = c.merges.n ? c.merges.hand / c.merges.n : null;
  const checks = [
    { name: 'key exposures', verdict: c.exposures.n ? 'fail' : 'pass', text: `key exposures in worker sessions: ${c.exposures.n}${named(c.exposures.sessions)}` },
    { name: 'promotion owners', verdict: c.promotions.unowned.length ? 'fail' : 'pass',
      text: `promotion PRs with no owner: ${c.promotions.unowned.length} of ${c.promotions.open} open${named(c.promotions.unowned)}` },
    st.tooFew || was.tooFew ? { name: 'standing lock wait', verdict: 'too few', text: `standing lock wait: ${st.n} waits now, ${was.n} in the baseline, too few to judge` }
      : { name: 'standing lock wait', verdict: st.p90 <= was.p90 ? 'pass' : 'fail',
        text: `standing lock wait p90 ${G.secs(st.p90)} against ${G.secs(was.p90)} in the baseline${st.p90 <= was.p90 ? '' : ', worse'}` },
    { name: 'unledgered paid calls', verdict: c.paid.unledgered.length ? 'fail' : 'pass',
      text: `paid calls with no ledger row: ${c.paid.unledgered.length} of ${c.paid.n}${named(c.paid.unledgered)}` },
    { name: 'host parks', verdict: c.hostParks.perPeriod <= HOST_MAX ? 'pass' : 'fail',
      text: `host-class parks ${fixed(c.hostParks.perPeriod)} per ${HOST_DAYS} days (${c.hostParks.n}; pass at ${HOST_MAX} or fewer)` },
    c.merges.n < MIN_WAITS ? { name: 'hand merges', verdict: 'too few', text: `hand merges: ${c.merges.n} desk PR merges, too few to judge` }
      : { name: 'hand merges', verdict: share < HAND_MAX ? 'pass' : 'fail',
        text: `hand merges ${c.merges.hand} of ${c.merges.n} desk PR merges (${pct(share)}; pass under ${pct(HAND_MAX)})` },
  ];
  const verdict = c.exposures.n || checks.some((x) => x.verdict === 'fail') ? 'fail' : checks.some((x) => x.verdict === 'too few') ? 'too few to judge' : 'pass';
  const metrics = { [slug]: {
    key_exposures: { value: c.exposures.n, threshold: 0, rule: 'none in worker sessions; one fails the gate' },
    promotion_prs_unowned: { value: c.promotions.unowned.length, open: c.promotions.open, threshold: 0, rule: 'no open promotion PR without an owner' },
    standing_lock_wait_p90_s: { value: st.p90, waits: st.n, threshold: was.p90, baseline_waits: was.n, rule: 'not worse than the baseline' },
    paid_calls_unledgered: { value: c.paid.unledgered.length, paid_calls: c.paid.n, threshold: 0, rule: 'every paid call has a ledger row' },
    host_parks_per_14_days: { value: c.hostParks.perPeriod, parks: c.hostParks.n, threshold: HOST_MAX, rule: `at most ${HOST_MAX} per ${HOST_DAYS} days` },
    hand_merge_share: { value: share, merges: c.merges.n, hand: c.merges.hand, threshold: HAND_MAX, rule: `under ${pct(HAND_MAX)} of desk PR merges` },
  } };
  return { verdict, checks, metrics };
}
