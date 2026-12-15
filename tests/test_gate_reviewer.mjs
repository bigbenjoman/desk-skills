// suite: gate reviewer (an outside reviewer that stops reviewing across the repo is one ask, not a wait per PR)
// layer: L1
// covers: desk/bin/gate-reviewer.mjs
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import * as GR from '../desk/bin/gate-reviewer.mjs';
import { readAsks, removeAsk, answerAsk } from '../desk/bin/asks.mjs';

// Working hours are local time: the checks below read them on a UK clock.
process.env.TZ = 'Europe/London';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = JSON.stringify;
const T0 = Date.parse('2026-11-24T10:00:00Z');
const at = (min) => T0 + min * 60000;
const iso = (min) => new Date(at(min)).toISOString();
const BOT = 'agent-pullbot';
const wait = (pr, head = `h${pr}`) => ({ login: BOT, pr, head, line: `fix tries: PR #${pr} (T-${pr}) is out of draft: its "Review gate" check reads ${BOT}'s review, so it waits for ${BOT} to review the head` });

t('#1365 with no lags recorded, the threshold is the hour floor', GR.threshold([]), 60);
t('#1365 four times the median lag, at least an hour', `${GR.threshold([5, 9, 7])} ${GR.threshold([30, 40, 20])} ${GR.threshold([5, 6])}`, '60 120 60');

// A wait keeps when it began while the head stays; a review at that head records its lag.
let rec = GR.update({ reviewers: {} }, { waits: [wait(1)], now: at(0) });
rec = GR.update(rec, { waits: [wait(1)], now: at(5) });
t('#1365 a PR waiting at the same head keeps when it began', rec.reviewers[BOT].waiting[1].since, iso(0));
rec = GR.update(rec, { seen: [{ login: BOT, pr: 1, head: 'h1', reviewedAtHead: true, last: iso(7) }], waits: [], now: at(8) });
t('#1365 its review at that head records the lag, the latest review, and ends the wait', j([rec.reviewers[BOT].lags, rec.reviewers[BOT].last, rec.reviewers[BOT].waiting]), j([[7], iso(7), {}]));
rec = GR.update(rec, { waits: [wait(2)], now: at(10) });
rec = GR.update(rec, { waits: [wait(2, 'h2b')], now: at(20) });
t('#1365 a new head starts the wait again', rec.reviewers[BOT].waiting[2].since, iso(20));

// Down: PRs waiting longer than the threshold, and no review from it in that time.
const quiet = { reviewers: { [BOT]: { last: iso(0), lags: [5, 6, 7], waiting: { 3: { head: 'h3', since: iso(10) }, 4: { head: 'h4', since: iso(30) } } } } };
t('#1365 within the threshold it is not down', GR.verdict(quiet, BOT, at(60)).down, false);
const v = GR.verdict(quiet, BOT, at(80));
t('#1365 past it, with PRs waiting and no review since, it is down, naming them oldest first', j([v.down, v.since, v.prs, v.threshold]), j([true, iso(0), [3, 4], 60]));
t('#1365 with nothing waiting it is never down', GR.verdict({ reviewers: { [BOT]: { last: iso(0), lags: [], waiting: {} } } }, BOT, at(600)).down, false);
t('#1365 a recent review elsewhere keeps it up, however long one PR waits', GR.verdict({ reviewers: { [BOT]: { last: iso(70), lags: [], waiting: { 3: { head: 'h3', since: iso(0) } } } } }, BOT, at(80)).down, false);

const a = GR.downAsk(BOT, v, { repo: 'acme/widgets', owner: 'Sam Ops' });
t('#1365 the ask names the reviewer, since when, the PRs, and who runs it, with a message to send as it is',
  a.text.startsWith(`gate reviewer down: ${BOT} has posted no review since ${iso(0)} (over 60 minutes, four times its usual wait), and 2 ready PRs are waiting on it (#3, #4). Sam Ops runs it (§4 Infra and security owner): send this as it is: "Hi Sam Ops, ${BOT} has posted no review on acme/widgets since ${iso(0)}, and 2 ready PRs are waiting on it (#3, #4).`) && a.text.endsWith(`This clears itself on ${BOT}'s next review`), true);
t('#1365 with no owner named, the draft is for whoever runs it', GR.downAsk(BOT, v, { repo: 'acme/widgets' }).text.includes('Send whoever runs it this as it is: "agent-pullbot has posted'), true);

// The pass's step: one ask in place of each PR's wait, replaced as it changes, gone on the next review.
const S = scratch('gate-reviewer-');
GR.writeRecord(S, quiet);
let lines = GR.reviewerStep(S, { waits: [wait(3, 'h3'), wait(4, 'h4')], now: at(80), repo: 'acme/widgets' });
t('#1365 down: one line in place of each PR\'s wait', j([lines.length, lines[0].startsWith(`gate reviewer: ${BOT} reads as down: no review since ${iso(0)}`), lines.some((l) => l.startsWith('fix tries:'))]), j([1, true, false]));
let asks = readAsks(S);
t('#1365 and one repo-level ask for it', j(asks.map((x) => [x.settles, x.login])), j([['reviewer', BOT]]));
GR.reviewerStep(S, { waits: [wait(3, 'h3'), wait(4, 'h4'), wait(5)], now: at(90), repo: 'acme/widgets' });
asks = readAsks(S);
t('#1365 a third PR waiting replaces the ask, still one', j([asks.length, /3 ready PRs are waiting on it \(#3, #4, #5\)/.test(asks[0].text)]), j([1, true]));
lines = GR.reviewerStep(S, { seen: [{ login: BOT, pr: 3, head: 'h3', reviewedAtHead: true, last: iso(95) }], waits: [wait(4, 'h4'), wait(5)], now: at(96), repo: 'acme/widgets' });
t('#1365 its next review drops the ask, and the PRs still waiting are reported each as before',
  j([readAsks(S).length, lines.filter((l) => l.startsWith('fix tries:')).length, lines.some((l) => /^needs-you: ask \d+ dropped, as the gate reviewer it named reviews again/.test(l))]), j([0, 2, true]));
t('#1365 that review records its lag from when PR #3 began waiting', GR.readRecord(S).reviewers[BOT].lags.at(-1), 85);
// A clean review, its check green at the head, is the reviewer at work: it clears the ask, though another PR still waits.
const C = scratch('gate-reviewer-clean-');
GR.writeRecord(C, quiet);
GR.reviewerStep(C, { waits: [wait(3, 'h3'), wait(4, 'h4')], now: at(80) });
const cl = GR.reviewerStep(C, { seen: [{ login: BOT, pr: 3, head: 'h3', reviewedAtHead: true, last: iso(95) }], waits: [wait(4, 'h4')], now: at(96) });
t('#1365 a clean review of one PR clears the ask, and the other PR\'s wait is its own line again', j([readAsks(C).length, cl.filter((l) => l.startsWith('fix tries: PR #4')).length]), j([0, 1]));
// A red base's repair PR waiting on the reviewer is put to the person after REPAIR_WAIT_MIN, long
// before the reviewer reads as down (four times a 90-minute usual wait here).
{
  const REPAIR = 'base-red-main-20261124100000';
  const rwait = (pr, key) => ({ ...wait(pr), key });
  const urgent = (k) => k === REPAIR;
  const slow = { reviewers: { [BOT]: { last: iso(0), lags: [60, 90, 120], waiting: {} } } };
  const R = scratch('gate-reviewer-repair-');
  GR.writeRecord(R, slow);
  const step = (o, dir = R) => GR.reviewerStep(dir, { repo: 'acme/widgets', urgent, ...o });
  step({ waits: [rwait(7, REPAIR), rwait(8, 'T-8')], now: at(10) });
  let l = step({ waits: [rwait(7, REPAIR), rwait(8, 'T-8')], now: at(39) });
  t('DS-1659 AC4 a repair PR waiting under 30 minutes is no ask, and its wait line is reported as before', j([readAsks(R).length, l.filter((x) => x.startsWith('fix tries:')).length]), j([0, 2]));
  t('DS-1659 AC4 the record marks the repair\'s wait alone', j(Object.entries(GR.readRecord(R).reviewers[BOT].waiting).map(([pr, w]) => [pr, !!w.repair])), j([['7', true], ['8', false]]));
  l = step({ waits: [rwait(7, REPAIR), rwait(8, 'T-8')], now: at(41) });
  let ra = readAsks(R);
  t('DS-1659 AC4 past 30 minutes the repair is one ask, naming it and not the other PR, with the reviewer not down',
    j([ra.length, ra[0]?.settles, /^red base repair waits on review: agent-pullbot has not reviewed #7 on acme\/widgets in 31 minutes/.test(ra[0]?.text ?? ''), /#8/.test(ra[0]?.text ?? ''),
      GR.verdict(GR.readRecord(R), BOT, at(41)).down, l.some((x) => x.startsWith(`gate reviewer: ${BOT} has kept red base repair #7 waiting`))]), j([1, 'reviewer', true, false, false, true]));
  const id = ra[0]?.id;
  step({ seen: [{ login: BOT, pr: 8, head: 'h8', reviewedAtHead: true, last: iso(45) }], waits: [rwait(7, REPAIR)], now: at(50) });
  ra = readAsks(R);
  t('DS-1659 AC4 a review of another PR keeps the repair\'s ask, under the same id', j([ra.length, ra[0]?.id]), j([1, id]));
  GR.reviewerStep(R, { repo: 'acme/widgets', waits: [], now: at(52), batch: 'X-1', live: ['X-1'] });
  t('DS-1659 AC4 another batch\'s pass, with nothing of its own waiting and no repair of its own, keeps it', readAsks(R).length, 1);
  l = step({ seen: [{ login: BOT, pr: 7, head: 'h7', reviewedAtHead: true, last: iso(55) }], waits: [], now: at(56) });
  t('DS-1659 AC4 the repair\'s review drops the ask', j([readAsks(R).length, l.some((x) => /^needs-you: ask \d+ dropped/.test(x))]), j([0, true]));
  const N = scratch('gate-reviewer-norepair-');
  GR.writeRecord(N, slow);
  GR.reviewerStep(N, { repo: 'acme/widgets', waits: [rwait(7, REPAIR)], now: at(10) });
  GR.reviewerStep(N, { repo: 'acme/widgets', waits: [rwait(7, REPAIR)], now: at(41) });
  t('DS-1659 AC4 with the base not red (no urgent), the same wait asks nothing before the reviewer is down', readAsks(N).length, 0);
}
// Each batch's pass replaces only its own waits: the standing batch's pass with nothing waiting leaves a
// named batch's waits, and the reviewer still reads as down from them.
let mb = GR.update({ reviewers: {} }, { waits: [wait(6)], now: at(0), batch: 'X-1' });
mb = GR.update(mb, { waits: [wait(7)], now: at(0) });
mb = GR.update(mb, { waits: [], now: at(90) });
t('#1365 a batch\'s pass with nothing waiting leaves another batch\'s waits', j(Object.keys(mb.reviewers[BOT].waiting)), j(['6']));
t('#1365 and the reviewer reads as down from them', j([GR.verdict(mb, BOT, at(90)).down, GR.verdict(mb, BOT, at(90)).prs]), j([true, [6]]));
mb = GR.update(mb, { waits: [], now: at(91), batch: 'X-1' });
t('#1365 that batch\'s own pass with nothing waiting clears them', j(mb.reviewers[BOT].waiting), '{}');
let ar = GR.update({ reviewers: {} }, { waits: [wait(8)], now: at(0), batch: 'X-2' });
ar = GR.update(ar, { waits: [], now: at(120), live: ['X-1'] });
t('#1365 a batch archived without a last pass has its waits dropped by the next pass, so the reviewer is not read as down from them', j([ar.reviewers[BOT].waiting, GR.verdict(ar, BOT, at(120)).down]), j([{}, false]));

// Seeded from GitHub: a record that starts while the reviewer is already down reads as down at once,
// from its last review. Its last review on the repo was at 09:46, and PR #9 left draft at 12:38; the
// record starts at 14:17.
const H = (h, m) => `2026-11-24T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`;
const pr = (number, { created, ready = [], reviews = [], commit = null }) => ({ number, createdAt: created,
  commits: { nodes: commit ? [{ commit: { committedDate: commit } }] : [] },
  timelineItems: { nodes: ready.map((createdAt) => ({ createdAt })) },
  reviews: { nodes: reviews.map(([login, submittedAt]) => ({ author: { login }, submittedAt })) } });
const payload = { data: {
  recent: { nodes: [
    pr(9, { created: H(11, 0), ready: [H(12, 38)], commit: H(12, 30) }),
    pr(7, { created: H(8, 0), ready: [H(9, 0)], reviews: [[BOT, H(9, 6)], ['sam', H(9, 30)]] }),
    pr(8, { created: H(9, 37), reviews: [[BOT, H(9, 46)]] }),
  ] },
  repository: { p9: pr(9, { created: H(11, 0), ready: [H(12, 38)], commit: H(12, 30) }) } } };
const sd = GR.seedOf(payload, BOT);
t('#1370 a seed reads the reviewer\'s latest review on the repo', sd.last, H(9, 46));
t('#1370 its lags, from each PR\'s ready time (or its opening, never drafted) to its first review', j(sd.lags), j([6, 9]));
t('#1370 and when each waiting PR began waiting: the latest of its ready time, head commit and last review', sd.began[9], new Date(H(12, 38)).toISOString());
t('#1370 the query reads the recent PRs only when cold, and each waiting PR by number', j([/recent: search/.test(GR.seedQuery([9], true)), /recent: search/.test(GR.seedQuery([9], false)), /p9: pullRequest\(number:9\)/.test(GR.seedQuery([9], false))]), j([true, false, true]));
// A cold seed reads further pages until it has the reviewer's latest review: one no older than the
// oldest PR read (a review updates its PR), or none left to read.
const upd = (p, updatedAt) => ({ ...p, updatedAt });
const pages = [
  { nodes: [upd(pr(20, { created: H(13, 0) }), H(14, 0)), upd(pr(21, { created: H(13, 5) }), H(13, 50))], pageInfo: { hasNextPage: true, endCursor: 'c1' } },
  { nodes: [upd(pr(8, { created: H(9, 37), reviews: [[BOT, H(9, 46)]] }), H(9, 46))], pageInfo: { hasNextPage: true, endCursor: 'c2' } },
  { nodes: [upd(pr(5, { created: H(7, 0), reviews: [[BOT, H(7, 5)]] }), H(7, 5))], pageInfo: { hasNextPage: false } },
];
const gqlCalls = [];
const gql = (q, vars) => { gqlCalls.push(vars.after ?? null); return { data: { recent: pages[gqlCalls.length - 1], repository: {} } }; };
const rd = GR.seedRead(gql, 'acme/widgets', BOT, [], true);
t('#1370 a cold seed reads on past PRs updated since, and stops at the page holding its latest review', j([rd.last, gqlCalls]), j([H(9, 46), [null, 'c1']]));
const endless = () => ({ data: { recent: { nodes: [upd(pr(30, { created: H(13, 0) }), H(13, 30))], pageInfo: { hasNextPage: true, endCursor: 'x' } }, repository: {} } });
t('#1370 with its latest review past the pages it reads, its last review is unknown: no other activity stands in for it', GR.seedRead(endless, 'acme/widgets', BOT, [], true).last, null);
t('#1370 a page GitHub cannot answer is no seed', GR.seedRead(() => null, 'acme/widgets', BOT, [9], true), null);
// A PR showing only its latest reviews, none of the reviewer's, has its earlier ones read until one is.
const busy = () => { const b = { ...pr(40, { created: H(8, 0), reviews: [['sam', H(13, 10)], ['kim', H(13, 20)]] }), updatedAt: H(13, 20) }; b.reviews.pageInfo = { hasPreviousPage: true, startCursor: 'r1' }; return b; };
const older = { r1: { pageInfo: { hasPreviousPage: true, startCursor: 'r0' }, nodes: [{ author: { login: 'sam' }, submittedAt: H(11, 0) }] }, r0: { pageInfo: { hasPreviousPage: false }, nodes: [{ author: { login: BOT }, submittedAt: H(10, 15) }] } };
const bq = [];
const bgql = (q, vars) => {
  if (vars.before) { bq.push(vars.before); return { data: { repository: { pullRequest: { reviews: older[vars.before] } } } }; }
  return { data: { recent: { nodes: [busy()], pageInfo: { hasNextPage: false } }, repository: { p40: busy() } } };
};
const bs = GR.seedRead(bgql, 'acme/widgets', BOT, [40], true);
t('#1370 a PR whose reviews are cut off, none shown the reviewer\'s, has its earlier reviews read until one is', j([bs.last, bs.began[40], bq]), j([H(10, 15), new Date(H(10, 15)).toISOString(), ['r1', 'r0', 'r1', 'r0']]));
t('#1370 no other author\'s review stands in: earlier reviews that cannot be read are no seed', GR.seedRead((q, vars) => (vars.before ? null : bgql(q, vars)), 'acme/widgets', BOT, [40], true), null);
const stale = () => ({ data: { recent: { nodes: [upd(pr(31, { created: H(6, 0), reviews: [[BOT, H(6, 30)]] }), H(13, 40)), upd(pr(32, { created: H(13, 0) }), H(13, 30))], pageInfo: { hasNextPage: true, endCursor: 'x' } }, repository: {} } });
t('#1370 nor does an older review read before the pages ran out, as a later one may sit on a PR not read', GR.seedRead(stale, 'acme/widgets', BOT, [], true).last, null);
const SD = scratch('gate-reviewer-seed-');
const calls = [];
const seed = (login, prs, cold) => { calls.push([login, prs, cold]); return sd; };
const now = Date.parse(H(14, 17));
let sl = GR.reviewerStep(SD, { waits: [wait(9, 'h9')], now, repo: 'acme/widgets', seed });
t('#1370 a cold record seeded from GitHub reads as down on its first pass, since the last review', j([sl.some((l) => l.startsWith(`gate reviewer: ${BOT} reads as down: no review since ${H(9, 46)}`)), readAsks(SD).length]), j([true, 1]));
t('#1372 a reviewer seeded cold this pass, and down, is not read across the repo a second time', calls.length, 1);
t('#1370 the waiting PR\'s wait starts when it left draft, not when the pass first saw it', GR.readRecord(SD).reviewers[BOT].waiting[9].since, new Date(H(12, 38)).toISOString());
GR.reviewerStep(SD, { waits: [wait(9, 'h9'), wait(10)], now: now + 60000, repo: 'acme/widgets', seed });
t('#1370 seeded once: the next pass reads GitHub only for a PR new to its waits', j(calls.filter((c) => c[1].length).map((c) => [c[1], c[2]])), j([[[9], true], [[10], false]]));
const SU = scratch('gate-reviewer-seedunknown-');
const ul = GR.reviewerStep(SU, { waits: [wait(9, 'h9')], now, seed: () => ({ last: null, lags: [], began: { 9: new Date(H(12, 38)).toISOString() } }) });
t('#1370 with its last review unknown, it still reads as down at once, from when the PR began waiting', ul.some((l) => l.startsWith(`gate reviewer: ${BOT} reads as down: no review since ${new Date(H(12, 38)).toISOString()}`)), true);
const SF = scratch('gate-reviewer-seedfail-');
const fl = GR.reviewerStep(SF, { waits: [wait(9, 'h9')], now, seed: () => null });
t('#1370 a seed GitHub cannot answer says so, and the record goes on what the passes see', j([fl.some((l) => /could not be read from GitHub/.test(l)), GR.readRecord(SF).reviewers[BOT].waiting[9].since, GR.readRecord(SF).reviewers[BOT].seeded ?? null]), j([true, new Date(now).toISOString(), null]));
// A record from before seeding (no `seeded`) is seeded on its next pass, moving an observed start back.
const OLD = scratch('gate-reviewer-old-');
GR.writeRecord(OLD, { reviewers: { [BOT]: { last: null, lags: [], waiting: { 9: { head: 'h9', since: H(14, 17) } } } } });
GR.reviewerStep(OLD, { waits: [wait(9, 'h9')], now: now + 120000, seed: () => sd });
t('#1370 a record written before seeding is seeded on its next pass, its wait moved back to when it began', j([GR.readRecord(OLD).reviewers[BOT].last, GR.readRecord(OLD).reviewers[BOT].waiting[9].since]), j([H(9, 46), new Date(H(12, 38)).toISOString()]));

// Before calling it down, its latest review is read across the repo: the record sees only desk's PRs.
const elsewhere = (last) => { const R = scratch('gate-reviewer-elsewhere-'); GR.writeRecord(R, { reviewers: { [BOT]: { ...quiet.reviewers[BOT], seeded: iso(0) } } }); const calls = []; return { R, calls, seed: (login, prs, cold) => { calls.push([login, prs, cold]); return last === undefined ? null : { last, lags: [], began: {} }; } }; };
{
  const e = elsewhere(iso(70));
  const el = GR.reviewerStep(e.R, { waits: [wait(3, 'h3'), wait(4, 'h4')], now: at(80), repo: 'acme/widgets', seed: e.seed });
  t('#1372 reviewing PRs desk does not track within the threshold, it is not down: only behind on desk\'s PRs', j([readAsks(e.R).length, el.filter((l) => l.startsWith('fix tries:')).length, GR.readRecord(e.R).reviewers[BOT].last]), j([0, 2, iso(70)]));
  t('#1372 that read is across the repo, for no PR in particular', j(e.calls), j([[BOT, [], true]]));
  const f = elsewhere(iso(5));
  GR.reviewerStep(f.R, { waits: [wait(3, 'h3'), wait(4, 'h4')], now: at(80), repo: 'acme/widgets', seed: f.seed });
  t('#1372 still down, the ask names its real latest review', readAsks(f.R)[0]?.text.includes(`has posted no review since ${iso(5)}`), true);
  const g = elsewhere(undefined);
  const gl = GR.reviewerStep(g.R, { waits: [wait(3, 'h3'), wait(4, 'h4')], now: at(80), seed: g.seed });
  t('#1372 a repo-wide read GitHub cannot answer says so, and the verdict goes on what the passes saw', j([gl.some((l) => /latest review across the repo could not be read/.test(l)), readAsks(g.R).length]), j([true, 1]));
  const h = elsewhere(null);
  GR.reviewerStep(h.R, { waits: [wait(3, 'h3'), wait(4, 'h4')], now: at(80), seed: h.seed });
  t('#1372 one it cannot prove leaves the recorded last review', readAsks(h.R)[0]?.text.includes(`since ${iso(0)}`), true);
}

const D = scratch('gate-reviewer-dry-');
GR.writeRecord(D, quiet);
GR.reviewerStep(D, { waits: [wait(3, 'h3'), wait(4, 'h4')], now: at(80), dry: true });
t('#1365 a dry run records no ask and leaves the record', j([readAsks(D).length, GR.readRecord(D).reviewers[BOT].waiting[3].since]), j([0, iso(10)]));
t('#1365 a repo with no record and nothing seen or waiting does nothing', j(GR.reviewerStep(join(S, 'none'), {})), '[]');

// Working hours: a reviewer down at night or at a weekend is asked about at the next working-hours start.
{
  const HOURS = ['08:00', '17:00'];
  const SAT = Date.parse('2026-12-12T00:40:00Z'); // Saturday 00:40 UK
  const MON = Date.parse('2026-12-14T09:00:00Z'); // Monday 09:00 UK
  const wh = GR.workingHours(HOURS, SAT);
  t('DS-1650 AC1 Saturday 00:40 UK is outside working hours, which next start on Monday at 08:00', j([new Date(SAT).getDay(), wh.open, wh.next?.toISOString()]), j([6, false, '2026-12-14T08:00:00.000Z']));
  t('DS-1650 AC2 Monday 09:00 UK is inside them', j([new Date(MON).getDay(), GR.workingHours(HOURS, MON).open]), j([1, true]));
  t('DS-1650 AC1 a weekday night, before the first check-in or from the last, is outside them', j([
    GR.workingHours(HOURS, Date.parse('2026-12-14T07:59:00Z')).next?.toISOString(), GR.workingHours(HOURS, Date.parse('2026-12-14T17:00:00Z')).next?.toISOString(),
    GR.workingHours(HOURS, Date.parse('2026-12-11T22:00:00Z')).next?.toISOString()]), j(['2026-12-14T08:00:00.000Z', '2026-12-15T08:00:00.000Z', '2026-12-14T08:00:00.000Z']));
  t('DS-1650 AC1 with one check-in time, working hours run from it to midnight', j([GR.workingHours(['09:30'], Date.parse('2026-12-14T23:00:00Z')).open, GR.workingHours(['09:30'], Date.parse('2026-12-14T09:00:00Z')).open]), j([true, false]));

  const since = '2026-12-11T23:32:00.000Z';
  const fri = { reviewers: { [BOT]: { last: since, lags: [5, 6, 7], seeded: since, waiting: { 3: { head: 'h3', since } } } } };
  const W = scratch('gate-reviewer-hours-');
  GR.writeRecord(W, fri);
  const step = (o) => GR.reviewerStep(W, { waits: [wait(3, 'h3')], repo: 'acme/widgets', hours: HOURS, ...o });
  let l = step({ now: SAT });
  t('DS-1650 AC1 down at Saturday 00:40: no needs-you ask, and the line says it asks at the next working-hours start',
    j([readAsks(W).length, l.length, l[0].startsWith(`gate reviewer: ${BOT} reads as down: no review since ${since}`), l[0].includes('outside working hours'), l[0].endsWith('at the next working-hours start, Mon 14 Dec 08:00, if still down'), l.some((x) => x.startsWith('fix tries:'))]),
    j([0, 1, true, true, true, false]));
  t('DS-1650 AC1 the outage is still recorded while it waits', GR.readRecord(W).outages.filter((o) => o.to == null).length, 1);
  l = step({ now: MON });
  const asks = readAsks(W);
  t('DS-1650 AC2 still quiet at Monday 09:00, the ask is raised as before', j([asks.length, asks[0]?.settles, asks[0]?.text.startsWith(`gate reviewer down: ${BOT} has posted no review since ${since}`), l[0].endsWith('on the needs-you list in place of each PR\'s wait')]), j([1, 'reviewer', true, true]));
  t('DS-1650 AC3 the ask says what is blocked and what desk does if the person is silent', j([asks[0]?.blocked, asks[0]?.if_silent]),
    j([`#3: it cannot merge until ${BOT} reviews it`, `the PR waits for ${BOT} to review; each pass checks again and drops this on its next review`]));
  step({ now: MON + 10 * 60000, waits: [wait(3, 'h3'), wait(4)] });
  t('DS-1650 AC3 brought up to date under its id, its contract follows its PRs', j([readAsks(W).length, readAsks(W)[0]?.id === asks[0]?.id, readAsks(W)[0]?.blocked]), j([1, true, `#3, #4: none of them can merge until ${BOT} reviews them`]));
  // The person takes it off the list (done, or answered): the same quiet spell raises no second ask.
  removeAsk(W, asks[0].id);
  l = step({ now: MON + 20 * 60000 });
  t('DS-1650 a done gate-reviewer ask is not raised again for the same quiet spell', j([readAsks(W).length, l[0].includes(`needs-you ask ${asks[0].id} for this quiet spell was taken off the list`)]), j([0, true]));
  l = step({ seen: [{ login: BOT, pr: 3, head: 'h3', reviewedAtHead: true, last: new Date(MON + 25 * 60000).toISOString() }], waits: [wait(5)], now: MON + 26 * 60000 });
  t('DS-1650 AC4 its review ends the spell, and the record forgets the ask', j([readAsks(W).length, GR.readRecord(W).reviewers[BOT].asked ?? null]), j([0, null]));
  step({ waits: [wait(5)], now: MON + 100 * 60000 });
  const again = readAsks(W);
  t('DS-1650 a new quiet spell is asked about again', j([again.length, again[0]?.text.includes(`since ${new Date(MON + 25 * 60000).toISOString()}`)]), j([1, true]));
  answerAsk(W, again[0].id, { chose: 'sent it to Sam', at: MON + 101 * 60000 });
  step({ waits: [wait(5)], now: MON + 110 * 60000 });
  t('DS-1650 an answered gate-reviewer ask is not raised again for the same quiet spell', readAsks(W).length, 0);
  // AC4: a pending ask (outside hours) and a raised one both clear on the review.
  const P = scratch('gate-reviewer-hours-pending-');
  GR.writeRecord(P, fri);
  GR.reviewerStep(P, { waits: [wait(3, 'h3')], hours: HOURS, now: MON });
  const fl = GR.reviewerStep(P, { seen: [{ login: BOT, pr: 3, head: 'h3', reviewedAtHead: true, last: new Date(MON + 60000).toISOString() }], waits: [], hours: HOURS, now: SAT + 7 * 86400000 });
  t('DS-1650 AC4 a review clears a raised ask, even outside working hours', j([readAsks(P).length, fl.some((x) => /^needs-you: ask \d+ dropped/.test(x))]), j([0, true]));
  t('DS-1650 with no check-in times read, it asks at any hour as before', (() => { const N = scratch('gate-reviewer-hours-none-'); GR.writeRecord(N, fri); GR.reviewerStep(N, { waits: [wait(3, 'h3')], now: SAT }); return readAsks(N).length; })(), 1);
  // In summer the UK clock is an hour ahead of UTC, so these fail if the hours are read in UTC.
  const BST_EARLY = Date.parse('2026-07-13T06:30:00Z'); // Monday 07:30 UK
  t('DS-1650 AC1 hours are local: Monday 08:30 UK in summer is inside them, 07:30 is not, and opens at 08:00 UK', j([
    GR.workingHours(HOURS, Date.parse('2026-07-13T07:30:00Z')).open, GR.workingHours(HOURS, BST_EARLY).open, GR.workingHours(HOURS, BST_EARLY).next?.toISOString()]), j([true, false, '2026-07-13T07:00:00.000Z']));
  const sun = '2026-07-12T20:00:00.000Z';
  const B = scratch('gate-reviewer-hours-bst-');
  GR.writeRecord(B, { reviewers: { [BOT]: { last: sun, lags: [5, 6, 7], seeded: sun, waiting: { 3: { head: 'h3', since: sun } } } } });
  const bl = GR.reviewerStep(B, { waits: [wait(3, 'h3')], hours: HOURS, now: BST_EARLY });
  t('DS-1650 AC1 the line gives the next start in local time', j([readAsks(B).length, bl[0]?.endsWith('at the next working-hours start, Mon 13 Jul 08:00, if still down')]), j([0, true]));
  // A down ask later rewritten as a red base repair's keeps none of the outage's contract.
  const REPAIR = 'base-red-main-20261214080000';
  const RC = scratch('gate-reviewer-hours-repair-');
  GR.writeRecord(RC, fri);
  const rstep = (o) => GR.reviewerStep(RC, { repo: 'acme/widgets', hours: HOURS, urgent: (k) => k === REPAIR, ...o });
  rstep({ waits: [{ ...wait(3, 'h3'), key: REPAIR }, wait(4)], now: MON });
  const down = readAsks(RC)[0];
  rstep({ seen: [{ login: BOT, pr: 4, head: 'h4', reviewedAtHead: true, last: new Date(MON + 60000).toISOString() }], waits: [{ ...wait(3, 'h3'), key: REPAIR }], now: MON + 2 * 60000 });
  const rep = readAsks(RC);
  t('DS-1650 AC3 a down ask rewritten as a repair\'s keeps its id and drops the outage\'s contract', j([!!down?.blocked, rep.length, rep[0]?.id === down?.id, /^red base repair waits on review/.test(rep[0]?.text ?? ''), rep[0]?.blocked ?? null, rep[0]?.if_silent ?? null]),
    j([true, 1, true, true, null, null]));
}

// #1417: a PR red only on a down reviewer's gate waits on that reviewer (desk-q), and no rerun is spent on it.
{
  const sc = [{ name: '🔐 Review gate', kind: 'external', login: BOT }, { name: 'Title', kind: null }];
  const open = [{ login: BOT, from: iso(0), to: null }];
  t('#1417 red only on the down reviewer\'s gate: it waits on that reviewer, since the outage began', j(GR.waitingOnDown(['🔐 Review gate'], sc, open)), j({ login: BOT, since: iso(0) }));
  t('#1417 red on anything else as well, or with the outage closed, or none recorded: not waiting on it',
    j([GR.waitingOnDown(['🔐 Review gate', 'tests'], sc, open), GR.waitingOnDown(['🔐 Review gate'], sc, [{ ...open[0], to: iso(90) }]), GR.waitingOnDown(['🔐 Review gate'], sc, []), GR.waitingOnDown(['Title'], sc, open)]), j([null, null, null, null]));
}

// Who runs it: §4 Infra and security owner, a People row no other script reads, read as get --json reads it.
{
  const { writeFileSync } = await import('node:fs');
  const C = join(scratch('gate-reviewer-cfg-'), 'config.md');
  writeFileSync(C, '## 4. People\n| Field | Value |\n|---|---|\n| Infra and security owner | `Sam Ops` |\n');
  process.env.DESK_CONFIG = C;
  const E = await import('../desk/bin/desk-env.mjs');
  t('#1365 the owner is read from §4 Infra and security owner', E.declaredValue('infra-owner'), 'Sam Ops');
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
