// suite: fix-try inventory (each CI-red and conflict try and base-red repair run, with its cause, dollars and outcome)
// layer: L2
// covers: desk/bin/fix-try-inventory.mjs desk/bin/rework.mjs
// Two repos' queues and archive, the round logs of their tickets and the ledger's lines of those runs, in
// tests/fixtures/fix-try-inventory. T-1 merged, T-2 parked with every kind of missing field, T-3 is open;
// base-red-main landed and base-red-feat-x did not.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, runInventory } from '../desk/bin/fix-try-inventory.mjs';
import { ticketRework, ticketTries } from '../desk/bin/rework.mjs';
import { readUsageLog } from '../desk/bin/usage-ledger.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fix-try-inventory');
const batch = (dir) => ({ queue: join(dir, 'queue.json'), state: dir });
const repo = (name) => ({ slug: `acme__${name}`, gh: `acme/${name}`, branch: 'main', batches: [batch(join(FIX, name))] });
const entries = readUsageLog(join(FIX, 'usage.jsonl'));
const now = Date.parse('2026-12-12T12:00:00Z');
// PR #n as GitHub lists it, opened and closed on the days of December given, on branch `branch`.
const pull = (n, state, opened = '01T00', closed = null, branch = `pr-${n}`, headRefOid = '') => ({ number: n, state, title: '', headRefName: branch, headRefOid,
  createdAt: opened === '01T00' ? '2026-10-01T00:00:00Z' : `2026-12-${opened}:00:00Z`, closedAt: closed && `2026-12-${closed}:00:00Z` });
const PULLS = { 'acme/shop': [pull(1, 'MERGED', undefined, '02T12'), pull(2, 'OPEN'), pull(3, 'OPEN'), pull(4, 'MERGED', undefined, '04T15')], 'acme/web': [pull(9, 'OPEN')] };
// GitHub holding `pulls` by repo, and the commits of a PR by its number.
const hub = (pulls, commits = {}) => ({ prs: (gh) => pulls[gh] ?? [], commits: (gh, n) => commits[n] ?? [] });
const run = (argv = [], o = {}) => runInventory(parseArgs(argv), { now, repos: [repo('shop'), repo('web')], entries, github: hub(PULLS), ...o });

const { inventory: v, text } = run();
const start = (r) => (r.started ? r.dollars : 'not started');
const rows = (name, kinds) => v.rows.filter((r) => r.repo === `acme__${name}` && kinds.includes(r.kind));

// ---- AC1: each try once, with its start's dollars, the carried part apart, and its outcome ----
const tries = rows('shop', ['checks', 'conflict']);
t('AC1 a try\'s start, what carried it on (a resume, then a restart after a park) apart, and its outcome', tries.filter((r) => r.ticket === 'T-1').map((r) => [r.try, r.kind, r.at, r.head.slice(0, 4), r.cause, start(r), r.carried, r.outcome]), [
  [1, 'checks', '2026-12-01T10:00:00Z', 'a1a1', 'CI red', 3.5, 3, 'merged'],
  [2, 'checks', '2026-12-02T08:00:00Z', 'a2a2', 'CI red', 'not started', null, 'merged'],
  [1, 'conflict', '2026-12-02T10:00:00Z', 'a3a3', 'conflict', 2, 0, 'merged'],
]);
t('AC1 a carried start that recorded no cost is counted, and the PR is still open', tries.filter((r) => r.ticket === 'T-3').map((r) => [r.try, r.cause, start(r), r.carried, r.lost, r.outcome]), [[2, 'CI red', 6, 0, 1, 'still open']]);
t('AC1 every repo is in the one run, a same-named ticket of another repo kept apart', rows('web', ['conflict']).map((r) => [r.ticket, r.cause, start(r), r.outcome]), [['T-1', 'conflict', 'not started', 'still open']]);
t('AC1 a wider window lists the older try, at a head a later try left', run(['--days', '60']).inventory.rows.filter((r) => r.ticket === 'T-3').map((r) => [r.try, r.outcome]), [[1, 'later checks try at c1c1c1c1c1c1'], [2, 'still open']]);

// ---- AC2: a missing field makes a try unknown, its dollars apart ----
t('AC2 each missing field is named', tries.filter((r) => r.ticket === 'T-2').map((r) => [r.try, r.kind, r.cause, r.missing, start(r), r.total, r.outcome]), [
  [1, 'checks', 'unknown', ['checks'], 1, 1, 'later checks try at b4b4b4b4b4b4'],
  [2, 'checks', 'unknown', ['head'], 1.5, 1.5, 'later checks try at b4b4b4b4b4b4'],
  [1, 'conflict', 'unknown', ['base_sha', 'merge_base'], 'not started', 0, 'parked or stuck'],
  [3, 'checks', 'unknown', ['start cost'], null, 5, 'parked or stuck'],
]);
t('AC2 the unknown dollars and count are printed apart', text.includes('Unknown, in no cause above:\n  unknown: $7.75 ($5.00 of it carried on), $0.37 a day, 5 listed, 1 not started, 2 with no start cost recorded\n'), true);
t('AC2 a try with no readable time is said', text.includes('Left out, with no readable time: 1 try\n'), true);

// ---- AC3: the repairs' ledger runs ----
t('AC3 each run of a repair, main or a feature branch, with its dollars and whether it landed', v.rows.filter((r) => r.ticket.startsWith('base-red-')).map((r) => [r.ticket.slice(9, 15), r.kind, r.cause, r.dollars, r.outcome]), [
  ['main-2', 'repair', 'base red (main)', 5.25, 'landed'],
  ['main-2', 'checks', 'base red (main)', 2, 'merged'],
  ['feat-x', 'repair', 'base red (feature branch)', 3, 'not landed'],
  ['feat-x', 'repair', 'unknown', null, 'not landed'],
  ['main-2', 'repair', 'base red (main)', 1, 'landing not recorded'],
]);

// ---- AC4: the dollars by day, repo and cause against the ledger ----
t('AC4 each day and repo: CI red, conflict, base red main and feature, unknown, other tries, the ledger, the difference', v.daily.map((d) => [d.day, d.repo, ...Object.values(d.by), d.ledger, d.difference]), [
  ['2026-12-01', 'acme__shop', 6.5, 0, 0, 0, 0, 0, 6.5, 0],
  ['2026-12-02', 'acme__shop', 0, 2, 0, 0, 0, 0, 2, 0],
  ['2026-12-03', 'acme__shop', 0, 0, 0, 0, 7.5, 4, 11.5, 0],
  ['2026-12-04', 'acme__shop', 6, 0, 7.25, 0, 0, 0, 7.25, -6],
  ['2026-12-05', 'acme__shop', 0, 0, 0, 3, 0.25, 0, 3.25, 0],
  ['2026-12-06', 'acme__web', 0, 0, 1, 0, 0, 0, 1, 0],
  ['2026-12-07', 'acme__shop', 0, 0, 0, 0, 0, 0, 8, 8],
]);
t('AC4 the difference is printed, and a run with no session cost named', [text.includes('differ from the ledger\'s on 2 lines above.'), text.includes('2 ledger runs recorded no session cost')], [true, true]);
t('AC4 a Codex build\'s zero in the ledger is a cost not recorded', run([], { entries: entries.map((l) => (l.run === 'x1' ? { ...l, runner: 'codex', usd: 0 } : l)) }).text, text);
const web = run([], { repos: [repo('web')] });
t('AC4 a repo not configured is left out, its repairs too, and a match is said', [web.inventory.rows.map((r) => r.repo), web.text.includes('The dollars match the ledger\'s.\n')], [['acme__web', 'acme__web'], true]);

// ---- AC5: rework's own figures, and the matches made apart from them ----
const s = (at, o = {}) => ({ at, stage: 'task', first: true, cost: 1, known: true, result: 1, end: null, limited: false, ...o });
const checks = (at) => ({ kind: 'checks', at, head: `h${at}` });
const twoTries = { fix_tries: [checks('2026-12-01T01:00:00Z'), checks('2026-12-01T03:00:00Z')] };
const parked = { end: { kind: 'AUTOPILOT_PARK', value: 'which copy?' } };
const done = { end: { kind: 'AUTOPILOT_DONE', value: 'pr=1' } }, handedOff = { stage: '4b', end: { kind: 'AUTOPILOT_HANDOFF', value: '7' } };
const matched = (starts, t = twoTries) => ticketTries(starts, t).map((m) => [m.head.slice(12, 14), m.start.at.slice(11, 13), m.carried.map((c) => c.at.slice(11, 13))]);
const day = (h, o) => s(`2026-12-01T${h}:00:00Z`, o);
const starts = [s('2026-12-01T00:00:00Z', { stage: '0' }), s('2026-12-01T02:00:00Z', parked), s('2026-12-01T02:30:00Z', { stage: '0' }), s('2026-12-01T04:00:00Z'), s('2026-12-01T05:00:00Z', { stage: 'resume' })];
const r = ticketRework(starts, twoTries);
t('AC5 the figures are what they were', [r.share, r.by_cause, r.by_class], [4 / 5, { 'CI red': 2, other: 1, killed: 1 }, { 'application defect': 2, 'missing decision': 1,'runner or resource': 1 }]);
// Each match as the hour its try was made, the hour its start started and the hours it was carried on.
t('a fresh rebuild ends a try, and a resume carries one on', matched(starts), [['01', '02', []], ['03', '04', ['05']]]);
t('a try\'s worker sent again after a park carries it on, and one sent after it was done does not', [parked, done].map((end) => matched([day('02', end), day('05')], { fix_tries: [twoTries.fix_tries[0]] })), [[['01', '02', ['05']]], [['01', '02', []]]]);
t('a first start sent as a try is matched, and so is one sent in place of a handoff\'s next session', [matched([day('02')]), matched([day('00', handedOff), day('02')])], [[['01', '02', []]], [['01', '02', []]]]);
t('a try withdrawn before any start is never matched, and one withdrawn after its start is', ['01:30', '02:30'].map((at) => matched([day('00', { stage: '0' }), day('02')], { fix_tries: [{ ...twoTries.fix_tries[0], withdrawn: `2026-12-01T${at}:00Z` }] })), [[], [['01', '02', []]]]);
t('a start sent for a person\'s handback or answer after a park does not carry the try on', matched([day('02', parked), day('05'), day('06', { stage: 'resume' })], { fix_tries: [twoTries.fix_tries[0]], fix: { kind: 'instruction', at: '2026-12-01T04:00:00Z' } }), [['01', '02', []]]);
const handback = { kind: 'instruction', from: 'handback', at: '2026-12-01T04:00:00Z' };
t('a person\'s handback after a try with no start here (a cloud session\'s) is not that try\'s start, and a try made after it still finds its own', [
  matched([day('00', { stage: '0' }), day('05')], { fix_tries: [twoTries.fix_tries[0]], fix: handback }),
  matched([day('00', { stage: '0' }), day('05'), day('07')], { fix_tries: [twoTries.fix_tries[0], checks('2026-12-01T06:00:00Z')], fix: handback }),
  matched([day('02'), day('05')], { fix_tries: [twoTries.fix_tries[0]], fix: handback }),
], [[], [['06', '07', []]], [['01', '02', []]]]);

// ---- reading the queues ----
const dir = scratch('fix-try-inventory-');
mkdirSync(join(dir, 'bad'));
writeFileSync(join(dir, 'bad', 'queue.json'), '{');
writeFileSync(join(dir, 'queue.json'), '{"tickets":{}}');
writeFileSync(join(dir, 'queue.archive.json'), '{');
t('a queue or archive that does not read is named, and the rest goes on', run([], { repos: [{ slug: 'x', branch: 'main', batches: [batch(join(dir, 'bad')), batch(dir), batch(join(dir, 'none'))] }, repo('web')] }).text.split('\n')[1], `Could not read, so left out: ${join(dir, 'bad', 'queue.json')}, ${join(dir, 'queue.archive.json')}`);
const twice = { ...repo('shop'), batches: [batch(join(FIX, 'shop')), { queue: join(FIX, 'shop', 'queue.json'), state: dir }] };
t('a try held by two batches is listed once, by the one whose logs hold its start', run([], { repos: [twice, repo('web')] }).inventory.rows, v.rows);
// M-1 merged its first PR and was requeued onto a second, still open; M-2's PR is closed until the pass
// reopens it to start its CI, M-3's was closed for good; M-4 is in an archive a new batch set aside, with no
// PR recorded but one named for it; M-5 merged two PRs and is on its third.
const set = join(dir, 'set');
mkdirSync(set);
const red = (at, head) => ({ kind: 'checks', at: `${at}T10:00:00Z`, head, checks: ['unit'] });
const closed = (key, o) => ({ key, state: 'done', result: { pr: 7 }, pr_status: { pr: 7, state: 'CLOSED' }, fix_tries: [red('2026-12-08', 'h1')], ...o });
writeFileSync(join(set, 'queue.json'), JSON.stringify({ tickets: {
  'M-1': { key: 'M-1', state: 'done', merged_at: '2026-12-07T00:00:00Z', merged_pr: 5, result: { pr: 6 }, pr_status: { pr: 6, state: 'OPEN', at: '2026-12-09T00:00:00Z' }, fix_tries: [{ ...red('2026-12-06', 'h1'), kind: 'conflict', base_sha: 'b', merge_base: 'm' }, red('2026-12-08', 'h2')] },
  'M-2': closed('M-2', { reopening: 7 }), 'M-3': closed('M-3'),
  'M-5': { key: 'M-5', state: 'done', merged_at: '2026-12-07T00:00:00Z', merge: { pr: 16, at: '2026-12-09T00:00:00Z' }, merged_pr: 16, result: { pr: 18 }, pr_status: { pr: 18, state: 'OPEN', at: '2026-12-11T00:00:00Z' }, fix_tries: [red('2026-12-08', 'h1'), { ...red('2026-12-10', 'h2'), kind: 'conflict', base_sha: 'b', merge_base: 'm' }] },
} }));
writeFileSync(join(set, 'queue.archive.json.bak-2026-12-09T00-00-00-000Z'), JSON.stringify({ tickets: { 'M-4': { key: 'M-4', state: 'done', merged_at: '2026-12-08T12:00:00Z', fix_tries: [red('2026-12-08', 'h1')] } } }));
t('AC1 the outcome is the try\'s own PR\'s, and a set-aside archive is read', run([], { repos: [{ slug: 'm', gh: 'o/m', branch: 'main', batches: [batch(set)] }], entries: [], github: hub({ 'o/m': [
  pull(5, 'MERGED', undefined, '07T00'), pull(6, 'OPEN', '07T12'), pull(7, 'CLOSED', undefined, '09T00'), pull(4, 'MERGED', undefined, '08T12', 'fix/M-4'),
  pull(16, 'MERGED', '07T12', '09T00'), pull(18, 'OPEN', '09T12')] }) }).inventory.rows.map((x) => [x.ticket, x.kind, x.outcome]), [
  ['M-1', 'conflict', 'merged'], ['M-1', 'checks', 'still open'], ['M-2', 'checks', 'still open'], ['M-3', 'checks', 'parked or stuck'], ['M-4', 'checks', 'merged'], ['M-5', 'checks', 'merged'], ['M-5', 'conflict', 'still open'],
]);
// V-1's try ran in one batch, whose log ends with a resume refused before it ran; moved to another batch, it
// was sent again there.
const left = join(dir, 'left'), into = join(dir, 'into');
for (const d of [left, into]) mkdirSync(join(d, 'logs'), { recursive: true });
const ran = (at, usd, stage = 'task') => [{ type: 'desk_spawn', stage, at }, { type: 'system', subtype: 'init' }, { type: 'result', total_cost_usd: usd }].map((l) => `${JSON.stringify(l)}\n`).join('');
writeFileSync(join(left, 'queue.json'), '{"tickets":{}}');
writeFileSync(join(left, 'logs', 'V-1.log'), `${ran('2026-12-08T10:05:00Z', 4)}${JSON.stringify({ type: 'desk_spawn', stage: 'resume', at: '2026-12-08T11:00:00Z' })}\nrefused: no session to resume\n`);
writeFileSync(join(into, 'queue.json'), JSON.stringify({ tickets: { 'V-1': { key: 'V-1', state: 'done', added_at: '2026-01-01T00:00:00Z', fix_tries: [red('2026-12-08', 'h1')] } } }));
writeFileSync(join(into, 'logs', 'V-1.log'), ran('2026-12-08T13:00:00Z', 2));
t('AC1 a moved ticket\'s try finds its start in the batch it left, past a refused resume, and is carried on in the next', run([], { repos: [{ slug: 'v', gh: 'o/v', branch: 'main', batches: [batch(into), batch(left)] }], entries: [] }).inventory.rows.map((x) => [x.ticket, start(x), x.carried]), [['V-1', 4, 2]]);
// C-1, built on Codex: a checks try on Claude, then two review fix-ups on Codex, one that failed and one
// that left a patch. Neither has dollars in a result event.
const codexDir = join(dir, 'codex');
mkdirSync(join(codexDir, 'logs'), { recursive: true });
const codexRan = (at, usd, ...rest) => [{ type: 'desk_spawn', stage: 'task', at }, { type: 'system', subtype: 'codex_progress' }, { type: 'desk_codex_usage', model: 'gpt-6.1-sol', tokens: null, usd, why: null, at }, ...rest].map((l) => `${JSON.stringify(l)}\n`).join('');
writeFileSync(join(codexDir, 'queue.json'), JSON.stringify({ tickets: { 'C-1': { key: 'C-1', state: 'done', added_at: '2026-01-01T00:00:00Z', fix_tries: [red('2026-12-08', 'h1'), { kind: 'review', at: '2026-12-08T12:00:00Z', head: 'h2' }, { kind: 'review', at: '2026-12-08T14:00:00Z', head: 'h3' }] } } }));
writeFileSync(join(codexDir, 'logs', 'C-1.log.round1'), ran('2026-12-08T10:05:00Z', 4));
writeFileSync(join(codexDir, 'logs', 'C-1.log.round2'), codexRan('2026-12-08T12:05:00Z', 0.5, { type: 'result', subtype: 'codex_failed', is_error: true }));
writeFileSync(join(codexDir, 'logs', 'C-1.log'), codexRan('2026-12-08T14:05:00Z', 0.25));
const codexLines = [['r1', '10', 'claude', 4], ['r2', '12', 'codex', 0.5], ['r3', '14', 'codex', 0.25]].map(([id, hour, runner, usd]) => ({ v: 1, repo: 'c', ticket: 'C-1', run: id, session: id, runner, start: 'task', started_at: `2026-12-08T${hour}:05:00Z`, usd, preflight_usd: 0 }));
const codexBuilt = run([], { repos: [{ slug: 'c', gh: 'o/c', branch: 'main', batches: [batch(codexDir)] }], entries: codexLines });
t('DS-1912 a Codex fix-up\'s dollars are the ledger\'s, whether it failed or left a patch', [codexBuilt.inventory.daily.map((d) => [d.by['CI red'], d.by['other tries'], d.ledger, d.difference]), codexBuilt.text.includes('The dollars match the ledger\'s.\n')], [[[4, 0.75, 4.75, 0]], true]);
// Tickets with several PRs, each try at 10:00 on its day.
//   P-1  merged PR 1, had PR 2 closed unmerged, merged PR 3 and has PR 4 open
//   P-2  had PR 42 closed here, then was recorded done on another repo's merged PR 42; its worker named 42
//   P-3  the same, its worker naming none, and PR 43 here is another ticket's, merged
//   P-4  had PR 20, closed, and PR 21, merged, both open at once: only PR 20 holds the try's head
//   P-5  the same of PRs 22 and 23, neither holding it
//   P-6  the same of PRs 24 and 25, its worker naming PR 24
//   P-7  the same of PRs 26 and 27, PR 26 still at the try's head
//   P-8  a ticket with no PR on GitHub, and P-9 one opened only after the try
const many = join(dir, 'many');
mkdirSync(join(many, 'logs'), { recursive: true });
const pr = (key, o) => ({ key, state: 'done', added_at: '2026-01-01T00:00:00Z', merged_at: '2026-12-05T00:00:00Z', ...o });
const said = (at, n) => ran(at, 1).replace('{"type":"result"', `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `AUTOPILOT_DONE: pr=${n} jira=In Review` }] } })}\n{"type":"result"`);
const last = (n, state, o = {}) => ({ result: { pr: n }, pr_status: { pr: n, state, at: '2026-12-10T00:00:00Z', ...o } });
const elsewhere = (n) => ({ merge: { pr: n, at: '2026-12-09T00:00:00Z' }, ...last(n, 'MERGED', { url: `https://github.com/other/repo/pull/${n}` }) });
const both = (key, n) => pr(key, { merged_at: '2026-12-09T00:00:00Z', merged_pr: n, ...last(n + 1, 'MERGED'), fix_tries: [red('2026-12-07', `h-${key}`)] });
writeFileSync(join(many, 'queue.json'), JSON.stringify({ tickets: {
  'P-1': pr('P-1', { merged_pr: [1, 2, 3], merge: { pr: 3, at: '2026-12-09T00:00:00Z' }, ...last(4, 'OPEN'), fix_tries: ['04', '07', '08', '10'].map((d) => red(`2026-12-${d}`, 'h')) }),
  'P-2': pr('P-2', { ...elsewhere(42), fix_tries: [red('2026-12-07', 'h')] }),
  'P-3': pr('P-3', { ...elsewhere(43), branch: 'side', fix_tries: [red('2026-12-07', 'h')] }),
  'P-4': both('P-4', 20), 'P-5': both('P-5', 22), 'P-6': both('P-6', 24), 'P-7': both('P-7', 26),
  'P-8': pr('P-8', { state: 'running', fix_tries: [red('2026-12-07', 'h')] }),
  'P-9': pr('P-9', { ...last(28, 'MERGED'), fix_tries: [red('2026-12-07', 'h')] }),
} }));
writeFileSync(join(many, 'logs', 'P-2.log'), said('2026-12-07T11:00:00Z', 42));
writeFileSync(join(many, 'logs', 'P-6.log'), said('2026-12-07T11:00:00Z', 24));
const manyRepo = { slug: 'p', gh: 'o/p', branch: 'main', batches: [batch(many)] };
const manyPulls = [pull(1, 'MERGED', undefined, '05T00'), pull(2, 'CLOSED', '06T00', '08T00'), pull(3, 'MERGED', '08T06', '09T00'), pull(4, 'OPEN', '09T12'),
  pull(42, 'CLOSED', '06T00', '08T00'), pull(43, 'MERGED', '06T00', '08T00'), pull(44, 'CLOSED', '06T00', '08T00', 'side'),
  ...[20, 22, 24, 26].flatMap((n) => [pull(n, 'CLOSED', '06T00', '08T00', undefined, n === 26 ? 'h-P-7' : ''), pull(n + 1, 'MERGED', '06T12', '09T00')]), pull(28, 'MERGED', '08T00', '09T00')];
const p = run([], { repos: [manyRepo], entries: [], github: hub({ 'o/p': manyPulls }, { 20: ['g', 'h-P-4'], 21: ['g'] }) });
t('AC1 a try takes its own PR\'s end from GitHub, never another PR\'s or another repo\'s of the same number', p.inventory.rows.map((x) => [x.ticket, x.at.slice(8, 10), x.outcome, x.placed]), [
  ['P-1', '04', 'merged', true], ['P-1', '07', 'parked or stuck', true], ['P-2', '07', 'parked or stuck', true], ['P-3', '07', 'parked or stuck', true],
  ['P-4', '07', 'parked or stuck', true], ['P-5', '07', 'parked or stuck', false], ['P-6', '07', 'parked or stuck', true], ['P-7', '07', 'parked or stuck', true],
  ['P-8', '07', 'still open', false], ['P-9', '07', 'parked or stuck', false], ['P-1', '08', 'merged', true], ['P-1', '10', 'still open', true],
]);
t('AC1 a try whose PR is not known is named', p.text.includes('PR not known, so the outcome is the ticket\'s state: P-5 checks at 2026-12-07T10:00:00Z, P-8 checks at 2026-12-07T10:00:00Z, P-9 checks at 2026-12-07T10:00:00Z\n'), true);
// The same from gh itself, and a run gh refuses stops, saying so.
const bin = join(dir, 'bin'), path = process.env.PATH;
mkdirSync(bin);
const answer = (name, v) => writeFileSync(join(bin, name), JSON.stringify(v));
answer('list--state', manyPulls);
for (const n of [20, 21, 22, 23]) answer(`view${n}`, { commits: [{ oid: n === 20 ? 'h-P-4' : 'g' }] });
writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncat '${bin}'/"$2$3"\n`, { mode: 0o755 });
process.env.PATH = `${bin}:${path}`;
t('AC1 the PRs and commits are read through gh', run([], { repos: [manyRepo], entries: [], github: undefined }).inventory.rows, p.inventory.rows);
writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho "HTTP 401" >&2\nexit 1\n', { mode: 0o755 });
let refused = '';
try { run([], { repos: [manyRepo], entries: [], github: undefined }); } catch (e) { refused = e.message; }
process.env.PATH = path;
t('AC1 GitHub unread stops the run, so no outcome is guessed', refused, 'the PRs of o/p could not be read from GitHub, so how its fix tries ended is not known: HTTP 401');
t('arguments',[parseArgs([]).days, parseArgs(['--days', '7']).days, ...[['--days', '0'], ['--days'], ['--x', '1']].map((a) => { try { parseArgs(a); return 'parsed'; } catch { return 'refused'; } })], [21, 7, 'refused', 'refused', 'refused']);

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
