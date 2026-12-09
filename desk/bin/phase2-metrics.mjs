// The Phase 2 exit metrics (the gate row whose `metrics` is "phase2-exit"), for one repo, from records
// desk already keeps. Read-only; phase-gate.mjs reads them once the gate's window has elapsed.
//
//   key exposures     worker sessions whose transcript held a key (the pass's key scan,
//                     pass/key-scan.mjs): its <state>/key-exposures.jsonl rows and its security asks, open
//                     or answered, less those whose every source was a file committed in the repo. Pass at
//                     none; one fails the gate whatever the other metrics say.
//   promotion owners  the repo's live batches whose open promotion PR has no owner record for that PR
//                     (promotion-owner.mjs), read as the queues stand. Pass at none.
//   standing wait     the test lock's standing-class wait p90, machine-wide (gate-report.mjs), against the
//                     baseline's. Pass when not worse; too few to judge under MIN_WAITS in either window.
//   unledgered calls  paid host action runs (capability capped-call that ran or failed) whose reservation is
//                     not a reserve row of the spend ledger (desk-spend.mjs). Pass at none.
//   host parks        parks the pass relabelled host, a command desk runs on this computer (step-label.mjs),
//                     one per ticket and step, less any the person undid, per HOST_DAYS. Pass at HOST_MAX
//                     or fewer.
//   hand merges       merge log `merged` rows for a desk PR (one naming a ticket, or a PR a queue ticket
//                     records) not made by the merge driver, over every desk PR merge. Pass under HAND_MAX;
//                     too few to judge under MIN_WAITS merges.
import { readFileSync } from 'node:fs';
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
import { exposureLog } from './pass/key-scan.mjs';
import { promotionFinished } from './promotion-owner.mjs';
import { UNDO, relabelUndone } from './step-label.mjs';

export const HOST_MAX = 3;
export const HOST_DAYS = 14;
export const HAND_MAX = 0.1;
const DAY_MS = 86_400_000;
const { MIN_WAITS } = G;

// ---- reading -----------------------------------------------------------------------------------------
const readJson = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
const ms = (at) => Date.parse(at ?? '');
const ASK = /^Security: worker session (\S+) \(([^)]*)\) has a key in its transcript/;

// The worker sessions a key reached, each once at its first record: [{ at, session, key }], times in ms.
export function exposuresIn(states, repoState) {
  const seen = new Map();
  const note = (at, session, key) => { if (Number.isFinite(at) && session && !(seen.get(session)?.at <= at)) seen.set(session, { at, session, key }); };
  for (const s of states) for (const e of jsonlRows(exposureLog(s))) if (!e.committed) note(ms(e.at), e.session, e.key);
  const f = readJson(join(repoState, 'asks.json')) ?? {};
  for (const a of [...(f.asks ?? []), ...(f.answered ?? [])]) {
    const m = a?.kind === 'security' ? ASK.exec(String(a.text ?? '')) : null;
    if (m) note(ms(a.at), m[1], m[2]);
  }
  return [...seen.values()];
}

// The live batches' open promotion PRs: [{ batch, pr, owned }].
export function promotionsOf(batches) {
  return batches.flatMap((b) => {
    let p;
    try { p = readQueue(b.queue)?.promotion; } catch { return []; }
    if (p?.pr == null || promotionFinished(p)) return [];
    return [{ batch: b.name ?? 'standing', pr: p.pr, owned: p.owner?.pr === p.pr }];
  });
}

// The paid host action runs: [{ at, key, handler, reservation, ledgered }].
export function paidCalls(repoState, ledger) {
  const reserved = new Set(ledger.filter((e) => e.kind === 'reserve').map((e) => e.id));
  return jsonlRows(hostLogFile(join(repoState, 'host-actions')))
    .filter((e) => e.capability === 'capped-call' && (e.outcome === 'ran' || e.outcome === 'failed'))
    .map((e) => ({ at: ms(e.at), key: e.key, handler: e.handler, reservation: e.reservation ?? null, ledgered: !!e.reservation && reserved.has(e.reservation) }));
}

// The parks relabelled host and not undone: [{ at, ticket, id }].
export function hostParks(states) {
  const out = new Map();
  for (const s of states) {
    const { taken, overrides } = readDecisions(s);
    for (const d of taken) {
      if (d.source !== 'pass' || d.chose !== 'host' || !(d.options ?? []).includes(UNDO) || relabelUndone(d.id, overrides)) continue;
      if (!out.has(d.id)) out.set(d.id, { at: ms(d.at), ticket: d.ticket, id: d.id });
    }
  }
  return [...out.values()];
}

// The repo's desk PR merges from the merge log, each PR once: [{ at, pr, by, driver }].
export function deskMerges(log, repo, tickets) {
  const prs = new Set(tickets.flatMap((t) => [t.result?.pr, t.merge?.pr, t.pr_status?.pr]).filter((p) => p != null).map(String));
  const out = new Map();
  for (const e of log) {
    if (e?.event !== 'merged' || e.repo !== repo || out.has(String(e.pr))) continue;
    if (!e.ticket && !prs.has(String(e.pr))) continue;
    out.set(String(e.pr), { at: ms(e.at), pr: e.pr, by: e.by ?? null, driver: /^merge-driver\b/.test(String(e.by ?? '')) });
  }
  return [...out.values()];
}

// Repo `repo`'s records ({ slug, gh, states, repoState, batches, tickets }, repoRecords' shape), with the
// machine-wide lock waits, merge log and spend ledger read unless given.
export function gather(repo, { waits = null, mergeLog = null, ledger = null } = {}) {
  const states = [...new Set(repo.states)];
  const read = (f, fallback) => { try { return f(); } catch { return fallback; } };
  return {
    slug: repo.slug,
    exposures: exposuresIn(states, repo.repoState),
    promotions: promotionsOf(repo.batches ?? []),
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
  const exposures = r.exposures.filter((e) => inside(e.at, w));
  const paid = r.paid.filter((p) => inside(p.at, w));
  const parks = r.hostParks.filter((p) => inside(p.at, w));
  const merges = r.merges.filter((m) => inside(m.at, w));
  return {
    days,
    exposures: { n: exposures.length, sessions: exposures.map((e) => `${e.session} (${e.key})`) },
    promotions: { open: r.promotions.length, unowned: r.promotions.filter((p) => !p.owned).map((p) => `#${p.pr} (${p.batch})`) },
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
