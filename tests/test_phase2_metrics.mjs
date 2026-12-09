// suite: phase 2 exit metrics (gate 2 to 3 decided from key exposures, promotion owners, standing lock wait, unledgered paid calls, host parks and hand merges)
// layer: L1
// covers: desk/bin/phase2-metrics.mjs, desk/bin/phase-gate.mjs, desk/bin/gates.json, desk/bin/pass/key-scan.mjs
// phase2-metrics.mjs over fixture records: each criterion's pass and fail (and too few where it divides),
// a key exposure failing the gate whatever the rest say, the records read from a repo's state folders,
// queues, host action log, spend ledger and merge log; then the Gate 2 to 3 row and phase-gate.mjs
// deciding it with a stubbed Jira.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as M from '../desk/bin/phase2-metrics.mjs';
import * as P from '../desk/bin/phase-gate.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? `ok   ${name}` : `FAIL ${name}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`); };
const DAY = 86_400_000;
const at = (m, d, h = 10) => new Date(Date.UTC(2026, m, d, h)).getTime();
const iso = (ms) => new Date(ms).toISOString();
const n = (k, f) => Array.from({ length: k }, (_, i) => f(i));
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join('');

// Baseline Nov 2..6 (5 days), window Dec 1..15 (14 days).
const BASE = { from: at(10, 2, 0), to: at(10, 7, 0) };
const WIN = { from: at(11, 1, 0), to: at(11, 15, 0) };
// Baseline records sit mid-window, so a gate's baseline read as local days holds them in any time zone.
const MID = at(10, 4);
const wait = (ms, s) => ({ at: ms, wait_s: s, caller: 'standing', repo: 'o__r', broker: 'on', priority: 'on' });
// Records as phase2-metrics.mjs gather gives them; every criterion met by default.
const recs = (o = {}) => {
  const c = { exposures: 0, unowned: 0, baseWaits: 20, waits: 20, baseWait: 60, curWait: 60, paid: 2, unledgered: 0, parks: 3, merges: 20, hand: 1, ...o };
  return {
    slug: 'o__r',
    exposures: n(c.exposures, (i) => ({ at: WIN.from + DAY, session: `s${i}`, key: `K-${i}` })),
    promotions: [{ batch: 'standing', pr: 1, owned: true }, ...n(c.unowned, (i) => ({ batch: `E-${i}`, pr: 10 + i, owned: false }))],
    waits: [...n(c.baseWaits, (i) => wait(MID + i * 1000, c.baseWait)), ...n(c.waits, (i) => wait(WIN.from + i * 1000, c.curWait))],
    paid: n(c.paid, (i) => ({ at: WIN.from + i * 1000, key: `P-${i}`, handler: 'gateway-broker', reservation: `sp-${i}`, ledgered: i >= c.unledgered })),
    hostParks: n(c.parks, (i) => ({ at: WIN.from + i * 1000, ticket: `H-${i}`, id: `h${i}` })),
    merges: n(c.merges, (i) => ({ at: WIN.from + i * 1000, pr: 100 + i, by: i < c.hand ? 'session x' : 'merge-driver o__r', driver: i >= c.hand })),
  };
};
const judge = (o) => { const r = recs(o); return M.judge({ slug: r.slug, baseline: M.figuresOf(r, BASE), current: M.figuresOf(r, WIN) }); };
const verdictOf = (o, name) => judge(o).checks.find((c) => c.name === name).verdict;

// ---- AC1: each criterion with its threshold ---------------------------------------------------------
{
  const j = judge();
  t('AC1: every criterion met is a pass, each check its own', [j.verdict, j.checks.map((c) => [c.name, c.verdict])],
    ['pass', [['key exposures', 'pass'], ['promotion owners', 'pass'], ['standing lock wait', 'pass'], ['unledgered paid calls', 'pass'], ['host parks', 'pass'], ['hand merges', 'pass']]]);
  const m = j.metrics.o__r;
  t('AC1: the metrics are the repo\'s, each with its threshold',
    [m.key_exposures.threshold, m.promotion_prs_unowned.threshold, m.standing_lock_wait_p90_s.threshold, m.paid_calls_unledgered.threshold, m.host_parks_per_14_days.threshold, m.hand_merge_share.threshold, m.hand_merge_share.value],
    [0, 0, 60, 0, 3, 0.1, 0.05]);
}
t('promotion owners: an open promotion PR with no owner record fails, naming it', [verdictOf({ unowned: 1 }, 'promotion owners'), judge({ unowned: 1 }).checks[1].text],
  ['fail', 'promotion PRs with no owner: 1 of 2 open (#10 (E-0))']);
t('standing lock wait: a p90 worse than the baseline fails, equal passes', [verdictOf({ curWait: 61 }, 'standing lock wait'), verdictOf({ curWait: 60 }, 'standing lock wait')], ['fail', 'pass']);
t('standing lock wait: fewer than 20 waits in either window is too few', [verdictOf({ waits: 19 }, 'standing lock wait'), verdictOf({ baseWaits: 19 }, 'standing lock wait')], ['too few', 'too few']);
t('unledgered paid calls: one paid call with no ledger row fails', [verdictOf({ unledgered: 1 }, 'unledgered paid calls'), judge({ unledgered: 1 }).checks[3].text],
  ['fail', 'paid calls with no ledger row: 1 of 2 (P-0 gateway-broker)']);
t('host parks: four in two weeks fails', verdictOf({ parks: 4 }, 'host parks'), 'fail');
t('hand merges: 2 of 20 (10%) fails, 1 of 20 passes', [verdictOf({ hand: 2 }, 'hand merges'), verdictOf({ hand: 1 }, 'hand merges')], ['fail', 'pass']);
t('hand merges: fewer than 20 desk PR merges is too few', verdictOf({ merges: 19, hand: 0 }, 'hand merges'), 'too few');
t('one fail makes the gate a fail, one too few with none failed too few to judge',
  [judge({ parks: 4, merges: 0 }).verdict, judge({ merges: 0 }).verdict], ['fail', 'too few to judge']);

// ---- AC4: a key exposure fails whatever the rest say ------------------------------------------------
{
  const j = judge({ exposures: 1, merges: 0, waits: 0 });
  t('AC4: a key exposure in the window fails the gate though every other ratio is too few to judge',
    [j.verdict, j.checks[0].verdict, j.checks[0].text], ['fail', 'fail', 'key exposures in worker sessions: 1 (s0 (K-0))']);
  const outside = recs({ exposures: 1 });
  outside.exposures[0].at = WIN.to + DAY;
  t('a key exposure after the window is not in it', M.judge({ slug: 'o__r', baseline: M.figuresOf(outside, BASE), current: M.figuresOf(outside, WIN) }).verdict, 'pass');
}

// ---- reading the records -------------------------------------------------------------------------------
{
  const root = scratch('phase2-');
  const state = join(root, 'state'), batch = join(root, 'batch'), queues = join(root, 'queues');
  for (const d of [state, batch, queues, join(state, 'host-actions')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(state, 'key-exposures.jsonl'), jsonl([
    { at: iso(WIN.from + 1000), key: 'K-1', session: 'sa', prefixes: ['sk-'], committed: false },
    { at: iso(WIN.from + 2000), key: 'K-2', session: 'sb', prefixes: ['private key'], committed: true }]));
  writeFileSync(join(batch, 'key-exposures.jsonl'), jsonl([{ at: iso(WIN.from + 5000), key: 'K-1', session: 'sa', prefixes: ['ghp_'], committed: false }]));
  writeFileSync(join(state, 'asks.json'), JSON.stringify({ next: 4, asks: [
    { id: 1, kind: 'security', at: iso(WIN.from + 3000), text: 'Security: worker session sa (K-1) has a key in its transcript, starting "sk-".' },
    { id: 2, kind: 'security', at: iso(WIN.from), text: 'desk stopped git in this repository: hooks' }],
  answered: [{ id: 3, kind: 'security', at: iso(WIN.from + 4000), text: 'Security: worker session sc (K-3) has a key in its transcript, starting "xoxb-".', chose: 'done' },
    { id: 5, kind: 'security', at: iso(WIN.from), text: 'Security: worker session sd (K-4) read a key committed in the repo, starting "private key".' }] }));
  const queue = (name, promotion) => { const f = join(queues, `${name}.json`); writeFileSync(f, JSON.stringify({ tickets: {}, promotion })); return { name, queue: f, state }; };
  const batches = [queue(null, null), queue('E-1', { pr: 7, owner: { pr: 7, owner: 'driver' } }), queue('E-2', { pr: 8, owner: { pr: 6 } }),
    queue('E-3', { pr: 9, merged_at: iso(WIN.from) }), { name: 'E-4', queue: join(queues, 'none.json'), state }];
  writeFileSync(join(state, 'host-actions', 'host-actions.jsonl'), jsonl([
    { at: iso(WIN.from), key: 'P-1', handler: 'gateway-broker', capability: 'capped-call', outcome: 'ran', reservation: 'sp-1' },
    { at: iso(WIN.from), key: 'P-2', handler: 'gateway-broker', capability: 'capped-call', outcome: 'failed', reservation: 'sp-gone' },
    { at: iso(WIN.from), key: 'P-3', handler: 'gateway-broker', capability: 'capped-call', outcome: 'ran' },
    { at: iso(WIN.from), key: 'P-4', handler: 'gateway-broker', capability: 'capped-call', outcome: 'spend-refused' },
    { at: iso(WIN.from), key: 'P-5', handler: 'compare-pass', capability: 'test-lock', outcome: 'ran' }]));
  const ledger = [{ kind: 'reserve', id: 'sp-1', repo: 'r', cents: 5 }, { kind: 'settle', id: 'sp-gone', cents: 1 }];
  const relabel = (id, ticket, extra = {}) => ({ id, at: iso(WIN.from), ticket, source: 'pass', question: `Its park names x (${ticket})`, options: ['host', 'undo'], chose: 'host', category: 'engineering', ...extra });
  writeFileSync(join(state, 'decisions.jsonl'), jsonl([relabel('h1', 'H-1'), relabel('h2', 'H-2'), { override_of: 'h2', chose: 'undo' },
    relabel('h3', 'H-3', { source: 'worker' }), { id: 'x', at: iso(WIN.from), source: 'reconcile', ticket: 'T-1', chose: 'release' }]));
  writeFileSync(join(batch, 'decisions.jsonl'), jsonl([relabel('h1', 'H-1'), relabel('h4', 'H-4')]));
  const mergeLog = [
    { event: 'merged', repo: 'o/r', pr: 1, by: 'merge-driver o__r', ticket: 'D-1', at: iso(WIN.from) },
    { event: 'merged', repo: 'o/r', pr: 2, by: 'session abc', at: iso(WIN.from) },
    { event: 'merged', repo: 'o/r', pr: 3, by: 'github someone', at: iso(WIN.from) },
    { event: 'merged', repo: 'o/r', pr: 1, by: 'merge-driver o__r', ticket: 'D-1', at: iso(WIN.from + 1000) },
    { event: 'claim', repo: 'o/r', pr: 4, by: 'session abc', ticket: 'D-4', at: iso(WIN.from) },
    { event: 'merged', repo: 'o/other', pr: 5, by: 'session abc', ticket: 'D-5', at: iso(WIN.from) },
    { event: 'merged', repo: 'o/r', pr: 6, by: 'merge-driver o__r base=feat/x', ticket: 'D-6', at: iso(WIN.from) }];
  const tickets = [{ key: 'D-2', result: { pr: 2 } }];
  const r = M.gather({ slug: 'o__r', gh: 'o/r', states: [state, batch, state], repoState: state, batches, tickets }, { waits: [], mergeLog, ledger });
  t('key exposures: each session once at its first record, from the exposure log and the security asks, open or answered; committed ones and other security asks left out',
    r.exposures.map((e) => [e.session, e.key, iso(e.at)]).sort(), [['sa', 'K-1', iso(WIN.from + 1000)], ['sc', 'K-3', iso(WIN.from + 4000)]]);
  t('promotions: each live batch\'s open promotion PR, owned only by an owner record for that PR; a merged one or an unread queue left out',
    r.promotions, [{ batch: 'E-1', pr: 7, owned: true }, { batch: 'E-2', pr: 8, owned: false }]);
  t('paid calls: capped calls that ran or failed, ledgered only where their reservation is a reserve row',
    r.paid.map((p) => [p.key, p.ledgered]), [['P-1', true], ['P-2', false], ['P-3', false]]);
  t('host parks: the pass\'s host relabels, each once across state folders, less one the person undid',
    r.hostParks.map((p) => p.ticket).sort(), ['H-1', 'H-4']);
  t('hand merges: the repo\'s desk PR merges (naming a ticket, or a queue ticket\'s PR), each PR once, the driver\'s from any of its bases',
    r.merges.map((m) => [m.pr, m.driver]), [[1, true], [2, false], [6, true]]);
}

// ---- the Gate 2 to 3 row, and AC2 and AC3 ---------------------------------------------------------------
const ROW = P.loadGates().find((g) => g.id === '2-3');
t('the Gate 2 to 3 row reads the Phase 2 exit metrics over 14 days, admits Phase 3 less its decision-blocked tickets, and has no later gate',
  [ROW.metrics, ROW.window_days, ROW.baseline, ROW.next_gate, ROW.decision_blocked, ROW.admit, ROW.measured],
  [P.PHASE2, 14, { from: '2026-11-24', to: '2026-11-28' }, null, { 'DS-1164': 'D5', 'DS-1166': 'D3', 'DS-1168': 'D2' },
    ['DS-1164', 'DS-1165', 'DS-1166', 'DS-1167', 'DS-1168', 'DS-1169', 'DS-1170'], ['DS-1149']]);
{
  const gate = { ...ROW, measured: ['A-1'], baseline: { from: '2026-11-02', to: '2026-11-06' } };
  const times = new Map([['A-1', WIN.from]]);
  const read = (o) => (g) => ({ records: g.metrics === P.PHASE2 ? recs(o) : null, cycle: { s: 600, from: '--cycle' } });
  const calls = [];
  const jira = { get: () => ({ labels: [], text: 'h2. Verification\n* Unit: x' }), label: (key, op) => calls.push(`${op} ${key}`) };
  const asked = [];
  const ask = (g, rec) => { asked.push(rec.verdict); return { id: 1 }; };
  const pass = scratch('phase2-');
  P.stepGate({ gate, state: pass, mode: 'on', times, read: read(), jira, now: WIN.to, ask });
  const rec = P.readRec(pass, '2-3');
  t('AC2: every criterion met labels the Phase 3 admit list less its decision-blocked tickets, and no gate ticket after it',
    [rec.verdict, calls, rec.decision_blocked.map((b) => b.key)], ['pass', ['add DS-1165', 'add DS-1167', 'add DS-1169', 'add DS-1170'], ['DS-1164', 'DS-1166', 'DS-1168']]);
  const fail = scratch('phase2-');
  calls.length = 0;
  P.stepGate({ gate, state: fail, mode: 'on', times, read: read({ unledgered: 1 }), jira, now: WIN.to, ask });
  const r2 = P.readRec(fail, '2-3');
  t('AC3: a missed criterion records a fail, writes the re-plan report and raises one needs-you item, labelling nothing',
    [r2.verdict, existsSync(P.reportPath(fail, '2-3')), asked, calls], ['fail', true, ['fail'], []]);
  const exposed = scratch('phase2-');
  const lines = P.stepGate({ gate, state: exposed, mode: 'on', times, read: read({ exposures: 1, merges: 0 }), jira, now: WIN.to, ask });
  t('AC4: a key exposure is decided a fail at once, not extended as too few to judge',
    [P.readRec(exposed, '2-3').verdict, P.readRec(exposed, '2-3').extended ?? null, /^gate 2-3: FAIL/.test(lines[0]), calls], ['fail', null, true, []]);
  const few = scratch('phase2-');
  const extended = P.stepGate({ gate, state: few, mode: 'on', times, read: read({ merges: 0 }), jira, now: WIN.to, ask });
  t('too few to judge extends the window once, as for the earlier gates', [P.readRec(few, '2-3').verdict ?? null, /extended once by 14 days/.test(extended[0])], [null, true]);
}

process.exit(fails ? 1 : 0);
