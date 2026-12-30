// suite: control-plane report (dollars and calls per control-plane caller per day, checked against its records)
// layer: L2
// covers: desk/bin/control-plane-report.mjs desk/bin/control-plane-records.mjs desk/bin/prompt-openings.mjs desk/bin/triage-runs.mjs
// control-plane-report.mjs on fixtures/control-plane/files.txt, unpacked into a scratch folder: two Claude
// logins' transcripts, one Codex login's session logs, a state folder's records and the probe logs, for
// 2 to 8 Nov 2026.
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rangeWindow } from '../desk/bin/cache-report.mjs';
import { controlPlane, daysOf, reconcile, reportText, windowOf } from '../desk/bin/control-plane-report.mjs';
import { semanticPrompt } from '../desk/bin/triage-checker.mjs';
import { runRow } from '../desk/bin/triage-runs.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-control-plane-');
const unpack = (into) => {
  const text = readFileSync(new URL('./fixtures/control-plane/files.txt', import.meta.url), 'utf8');
  for (const part of text.split(/^=== /m).slice(1)) {
    const [path, ...body] = part.split('\n');
    mkdirSync(dirname(join(into, path)), { recursive: true });
    writeFileSync(join(into, path), `${body.filter((l) => l && !l.startsWith('# ')).join('\n').replaceAll('{{T}}', into)}\n`);
  }
};
unpack(T);

// The logins as the subscriptions file names them, so each probe log is found by its login's name. Set
// before the report reads either; the modules read both at call time.
const SUBS = join(T, 'subs.md');
writeFileSync(SUBS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| \`claude\` | \`a\` | \`${T}/a\` | \`in rotation\` |\n| \`claude\` | \`b\` | \`${T}/b\` | \`in rotation\` |\n| \`codex\` | \`c\` | \`${T}/codex\` | \`in rotation\` |\n`);
process.env.DESK_SUBSCRIPTIONS = SUBS;
const WORLD = { dirs: [join(T, 'a/projects'), join(T, 'b/projects')], worktrees: ['/x/repo-worktrees'], codexDirs: [join(T, 'codex')], usage: join(T, 'usage'), states: [join(T, 'state')] };
const report = (range, over = {}) => controlPlane({ window: rangeWindow('window', range), ...WORLD, ...over });
const rep = report('2026-11-02..2026-11-08');
const text = reportText(rep);

const day = (d) => rep.days.find((x) => x.day === `2026-11-0${d}`);
const row = (d, caller) => day(d).rows.find((r) => r.caller === caller);
const cents = (n) => (n == null ? n : Math.round(n * 100) / 100);
const figures = (d, caller) => { const r = row(d, caller); return r && [r.calls, cents(r.usd)]; };
const check = (d, caller) => { const c = row(d, caller)?.check; return c && [c.state, c.why]; };

// ---- AC1: dollars and calls per caller per day, each caller by name
t('AC1 3 Nov lists each caller by name', day(3).rows.map((r) => r.caller), ['triage', 'decider', 'follow-steps', 'investigator', 'epic planning', 'dispute judge', 'review misses', 'usage probe',
  'codex: dispute judge', 'codex: fix diagnosis', 'codex: other', 'codex: review']);
t('AC1 a request logged twice counts once, at its final output', figures(3, 'decider'), [1, 1]);
t('AC1 a session\'s subagents are its own call\'s', figures(3, 'follow-steps'), [1, 0.5]);
t('AC1 both triage passes are calls', figures(3, 'triage'), [2, 0.2]);
t('AC1 a call in the second login counts', figures(4, 'decider'), [1, 1]);
t('AC1 the dispute judge in a worktree is not a worker', figures(3, 'dispute judge'), [1, 1]);
t('AC1 the table prints the day, caller, calls and dollars', /^ {2}2026-11-05\s+triage\s+1\s+\$0\.10 /m.test(text) && /^ {2}\s+decider\s+2\s+\$2\.00\s+1\s+\$1\.00 {2}not reconciled: /m.test(text), true);
t('AC1 and each caller\'s total and dollars a day, over the 6 days with transcripts', /^ {2}decider\s+6\s+\$6\.00\s+\$1\.00$/m.test(text), true);

// ---- AC2: the decider against its result files and session rows
t('AC2 matching counts and dollars reconcile', check(3, 'decider'), ['reconciled', null]);
t('AC2 a gap over 5% does not, with both figures', check(4, 'decider'), ['not reconciled', '$1.00 in transcripts, $0.80 recorded']);
t('AC2 a count mismatch does not, with both counts', check(5, 'decider'), ['not reconciled', '2 call(s) in transcripts, 1 recorded; $2.00 in transcripts, $1.00 recorded']);
t('AC2 a session row stands in for a removed result file, and a 2% gap reconciles', check(6, 'decider'), ['reconciled', null]);
const recs = { decider: { calls: [], ids: new Set(), oldest: 0, latest: new Map() } };
const gap = (spent) => reconcile('decider', [{ id: 'x', at: 1, usd: spent }], [{ session: 'x', at: 1, usd: 1 }], recs).state;
t('AC2 5% either way is within the gap, past it is not', [0.95, 1.05, 0.94, 1.06].map(gap), ['reconciled', 'reconciled', 'not reconciled', 'not reconciled']);
t('AC2 a recorded call with no cost says so', reconcile('decider', [{ id: 'x', at: 1, usd: 1 }], [{ session: 'x', at: 1, usd: null }], recs).why, '$1.00 in transcripts, no cost recorded; 1 recorded with no cost');

// ---- AC3: follow-steps and investigators against their result files
t('AC3 follow-steps reconcile', check(3, 'follow-steps'), ['reconciled', null]);
t('AC3 follow-steps with a dollar gap', check(4, 'follow-steps'), ['not reconciled', '$0.50 in transcripts, $1.00 recorded']);
// A live read's checkers keep their results outside the state folder, a batch's under its own name for good.
{
  const { readRecords, recordOf } = await import('../desk/bin/control-plane-records.mjs');
  const { followReadDir } = await import('../desk/bin/live-read.mjs');
  const { followPrompt } = await import('../desk/bin/follow-steps.mjs');
  const state = join(T, 'reads', 'acme__x'), at = Date.parse('2026-11-03T12:00:00Z');
  const put = (st, id) => { const d = join(followReadDir(st), 'checkers'); mkdirSync(d, { recursive: true }); writeFileSync(join(d, `L-1-${at}.json`), JSON.stringify({ type: 'result', session_id: id, total_cost_usd: 1 })); };
  put(state, 'own'); put(join(state, 'batches', 'b1'), 'batch');
  const recs = readRecords({ states: [state, join(state, 'batches', 'b1'), join(state, 'batches', '.done', 'b2')], projects: [], usage: join(T, 'usage'), from: at });
  t('DS-2027 a live read\'s checkers are recorded once each, a batch\'s too', [[...recs['follow-steps'].ids].sort(), recs['follow-steps'].calls.length], [['batch', 'own'], 2]);
  const prompt = followPrompt({ slug: 's', repo: 'a/b', t: { key: 'L-1' }, steps: [{ step: 'x' }], bin: '/b', dirs: [followReadDir(state)], ran: { out: join(followReadDir(state), 'x.out'), live_read: { name: 'n', at: 'a' } } });
  t('DS-2027 and found from the prompt', recordOf({ caller: 'follow-steps', prompt }).map((p) => p.endsWith('/reads/follow-reads/acme__x/checkers')), [true]);
}
t('AC3 investigators reconcile', check(3, 'investigator'), ['reconciled', null]);
t('AC3 investigators with a dollar gap', check(5, 'investigator'), ['not reconciled', '$0.50 in transcripts, $0.40 recorded']);

// ---- AC4: triage's count against its stream logs and call records, for the Claude passes it ran on before
// Codex (its Codex calls: DS-1864 below)
t('AC4 both passes in the log and the call record reconcile', check(3, 'triage'), ['reconciled', null]);
t('AC4 a call record past the transcripts does not, with both counts', check(4, 'triage'), ['not reconciled', '1 call(s) in transcripts, 2 recorded']);

// ---- AC5: the probe's count against each login's log
t('AC5 a login\'s probe in its log reconciles', check(3, 'usage probe'), ['reconciled', null]);
t('AC5 a probe logged with no transcript is listed and does not', [figures(5, 'usage probe'), check(5, 'usage probe')], [[0, 0], ['not reconciled', '0 call(s) in transcripts, 1 recorded']]);

// ---- AC6: pruned, neither a mismatch nor reconciled
t('AC6 a day older than every decider record is pruned', check(2, 'decider'), ['pruned', 'the record of 1 of 1 call(s) removed']);
t('AC6 an investigator record a later look overwrote is pruned', check(4, 'investigator'), ['pruned', 'the record of 1 of 1 call(s) overwritten']);
t('AC6 a triage log that was removed is pruned', check(5, 'triage'), ['pruned', 'the record of 1 of 1 call(s) removed']);
t('AC6 a probe log a later probe overwrote is pruned', check(4, 'usage probe'), ['pruned', 'the record of 1 of 1 call(s) overwritten']);
t('AC6 a pruned day still prints its transcript figures, and no recorded ones', /^ {2}2026-11-02\s+decider\s+1\s+\$1\.00\s+-\s+- {2}pruned: /m.test(text), true);

// ---- AC7: no record of its own
t('AC7 callers with no record are unknown, with their figures', ['epic planning', 'review misses', 'dispute judge'].map((c) => [...figures(3, c), ...check(3, c)]), Array(3).fill([1, 1, 'unknown', null]));

// ---- AC8: other, never dropped
t('AC8 both unknown sessions count, the one with no request too', [...figures(6, 'other'), ...check(6, 'other')], [2, 1, 'unknown', null]);
t('AC8 each is listed by the first line of its prompt', ['$1.00  Summarise the overnight failures  (/x/tools)', '$0.00  List the open branches  (/x/tools)'].map((l) => text.includes(l)), [true, true]);

// ---- AC9: Codex
t('AC9 the Codex dispute judge, wherever it ran, at its readings\' dollars', [...figures(3, 'codex: dispute judge'), ...check(3, 'codex: dispute judge')], [1, 0.5, 'unknown', null]);
t('AC9 with no reading its dollars are unknown', [figures(3, 'codex: fix diagnosis'), figures(3, 'codex: review')], [[1, null], [1, null]]);
t('AC9 and print as unknown', /^ {2}\s+codex: fix diagnosis\s+1\s+unknown\s+-\s+- {2}unknown$/m.test(text), true);
t('AC9 a review row with no session log is listed by its role', figures(4, 'codex: refuter'), [1, null]);
t('AC9 a call nothing names is listed by its prompt, and a person\'s is not', [figures(3, 'codex: other'), text.includes('unknown  Explain this error  (/x/repo)'), text.includes('hello')], [[1, null], true, false]);
t('AC9 a worker\'s own are left out, and said', [rep.workers, text.includes('2 Codex call(s) left out as a worker\'s')], [2, true]);

// Scenes of their own, each a folder of files: a Claude transcript, a Codex session log, and records.
const scene = (name, files) => {
  const at = join(T, name);
  for (const [path, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(at, path)), { recursive: true });
    writeFileSync(join(at, path), [lines].flat().map((l) => `${typeof l === 'string' ? l : JSON.stringify(l)}\n`).join(''));
  }
  return at;
};
const said = (prompt, ts, { cwd = '/x/repo', id = prompt, entrypoint = 'sdk-cli' } = {}) => [
  { type: 'user', cwd, entrypoint, timestamp: ts, message: { role: 'user', content: prompt } },
  { type: 'assistant', requestId: id, timestamp: ts, message: { model: 'claude-opus-5-5', usage: { output_tokens: 50000 } } }];
const codexLog = (prompt, ts, cwd, tokens = 0) => [
  { type: 'session_meta', timestamp: ts, payload: { cwd, originator: 'codex_exec', source: 'exec' } },
  { type: 'turn_context', timestamp: ts, payload: { model: 'gpt-6-sol' } },
  { type: 'response_item', timestamp: ts, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] } },
  ...(tokens ? [{ type: 'event_msg', timestamp: ts, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: tokens } } } }] : [])];
const DAY3 = '2026-11-03..2026-11-03';
const of = (at, range = DAY3, over = {}) => controlPlane({ window: rangeWindow('window', range), dirs: [join(at, 'a/projects')], worktrees: WORLD.worktrees,
  codexDirs: [join(at, 'codex'), join(at, 'codex-2')], usage: join(at, 'usage'), states: [join(at, 'state')], ...over });
const rowsOf = (r) => r.days.flatMap((d) => d.rows.map((x) => [x.caller, x.calls, cents(x.usd)]));
const LOGS = 'sessions/2026/11/03';

const probed = scene('probed', {
  'a/projects/p/w.jsonl': said('fix this', '2026-11-03T12:00:00.000Z', { entrypoint: 'cli' }),
  [`codex/${LOGS}/rollout-1-probe.jsonl`]: codexLog('Reply with exactly: CODEX_OK', '2026-11-03T12:00:00.000Z', '/x/repo'),
  'state/codex-review-calls.jsonl': [{ at: '2026-11-03T12:00:02.000Z', role: 'probe', checkout: '/x/pr' }],
});
t('AC9 a probe given another checkout is one call, not two', rowsOf(of(probed)), [['codex: probe', 1, null]]);

const same = '2026-11-03T12:00:00.000Z';
const twoLogins = (rows) => scene(`logins-${rows.length}${'log' in rows[0]}`, {
  'a/projects/p/w.jsonl': said('fix this', same, { entrypoint: 'cli' }),
  [`codex/${LOGS}/rollout-1-one.jsonl`]: codexLog('Refute this', same, '/x/repo', 50000),
  [`codex-2/${LOGS}/rollout-1-two.jsonl`]: codexLog('Find faults', '2026-11-03T12:00:01.000Z', '/x/repo'),
  'state/codex-review-calls.jsonl': rows,
});
const bothRoles = [['codex: finder', 1, null], ['codex: refuter', 1, 0.5]];
t('AC9 a row names its session log, so each role has its own dollars', rowsOf(of(twoLogins([
  { at: '2026-11-03T12:00:01.500Z', role: 'refuter', checkout: '/x/repo', log: 'rollout-1-one.jsonl' },
  { at: '2026-11-03T12:00:02.000Z', role: 'finder', checkout: '/x/repo', log: 'rollout-1-two.jsonl' }]))), bothRoles);
t('AC9 an older row, which names none, takes a log of its own login', rowsOf(of(twoLogins([
  { at: '2026-11-03T12:00:01.500Z', role: 'refuter', checkout: '/x/repo', dir: join(T, 'logins-2false', 'codex') },
  { at: '2026-11-03T12:00:02.000Z', role: 'finder', checkout: '/x/repo', dir: join(T, 'logins-2false', 'codex-2') }]))), bothRoles);

// Two calls at once on one login: the first row could not tell its log, and the second names its own, which
// ended just before the first was written too.
t('AC9 two calls at once in one checkout are two calls, each at its own dollars', rowsOf(of(scene('at-once', {
  'a/projects/p/w.jsonl': said('fix this', same, { entrypoint: 'cli' }),
  [`codex/${LOGS}/rollout-1-first.jsonl`]: codexLog('Refute one', same, '/x/repo', 50000),
  [`codex/${LOGS}/rollout-1-second.jsonl`]: codexLog('Find two', '2026-11-03T12:00:01.000Z', '/x/repo'),
  'state/codex-review-calls.jsonl': [
    { at: '2026-11-03T12:00:00.500Z', role: 'refuter', checkout: '/x/repo' },
    { at: '2026-11-03T12:00:01.500Z', role: 'finder', checkout: '/x/repo', log: 'rollout-1-second.jsonl' }],
}))), bothRoles);

const whose = of(scene('whose', {
  'a/projects/p/w.jsonl': said('fix this', same, { entrypoint: 'cli' }),
  [`codex/${LOGS}/rollout-1-person.jsonl`]: codexLog('Review this', same, '/x/repo-worktrees/DS-1'),
  [`codex/${LOGS}/rollout-1-worker.jsonl`]: codexLog('Review that', same, '/x/repo'),
  'state/codex-review-calls.jsonl': [
    { at: '2026-11-03T12:00:02.000Z', role: 'finder', checkout: '/x/repo-worktrees/DS-1', log: 'rollout-1-person.jsonl', worker: false },
    { at: '2026-11-03T12:00:02.000Z', role: 'review', checkout: '/x/repo', log: 'rollout-1-worker.jsonl', worker: true }],
}));
t('AC9 a call its row says no worker made is listed though it ran in a worktree, and a worker\'s is not wherever it ran', [rowsOf(whose), whose.workers], [[['codex: finder', 1, null]], 1]);

const codexOnly = of(scene('codex-only', {
  'a/projects/p/w.jsonl': said('You are the autopilot decider for x', '2026-11-04T12:00:00.000Z'),
  [`codex/${LOGS}/rollout-1-a.jsonl`]: codexLog('Explain', same, '/x/repo', 50000),
}), '2026-11-03..2026-11-05');
const codexText = reportText(codexOnly);
t('AC10 a day with Codex logs alone is missing for Claude and not as a whole', [codexOnly.days.map((d) => d.missing), /^ {2}2026-11-03 .*missing: no Claude transcript under any login$/m.test(codexText), /^ {2}2026-11-05 .*missing: no transcript under any login$/m.test(codexText)],
  [[false, false, true], true, true]);
t('AC10 and each caller\'s dollars a day are over the days it could be read', [/^ {2}codex: other\s+1\s+\$0\.50\s+\$0\.25$/m.test(codexText), /^ {2}decider\s+1\s+\$1\.00\s+\$1\.00$/m.test(codexText)], [true, true]);

// A triage that died before its session began leaves a log with no session in it.
const died = join(T, 'died', 'state');
t('AC6 a triage log a later failed triage overwrote is pruned', of(scene('died', {
  'a/projects/p/tri.jsonl': said(`Triage ticket DS-1 in x.\nWrite ONLY this JSON to ${died}/triage/DS-1.json — no prose`, same),
  'state/triage/DS-1.log': 'could not start',
  'state/triage/DS-1.calls': '1',
})).days[0].rows.map((r) => [r.check.state, r.check.why]), [['pruned', 'the record of 1 of 1 call(s) overwritten']]);

// An investigation from two minutes before the window to three minutes into it: its record is dated by its end.
const midnight = rangeWindow('window', DAY3).from;
const iso = (ms) => new Date(ms).toISOString();
const late = scene('late', {
  'a/projects/p/inv.jsonl': [said('You are desk\'s Sentry investigator for x', iso(midnight - 120000), { cwd: join(T, 'late/state/investigators/i1.tree') })[0],
    said('x', iso(midnight + 170000), { id: 'late' })[1]],
  'state/investigators/i1.json': { type: 'result', session_id: 'inv', total_cost_usd: 1 },
});
utimesSync(join(late, 'state/investigators/i1.json'), (midnight + 180000) / 1000, (midnight + 180000) / 1000);
t('AC3 an investigation begun before the window is no call of its first day', rowsOf(of(late)), []);

// ---- repeat verdicts, on fixtures/control-plane/repeat-calls.jsonl (the count itself: test_call_fingerprint.mjs)
const repeated = reportText(of(scene('repeats', {
  'a/projects/p/w.jsonl': said('fix this', same, { entrypoint: 'cli' }),
  'state/decider.jsonl': readFileSync(new URL('./fixtures/control-plane/repeat-calls.jsonl', import.meta.url), 'utf8').trim().split('\n'),
})));
t('the report counts the calls that repeat, whether the verdict matched, and the unknown apart',
  [/^ {2}caller\s+calls\s+first\s+repeats\s+same verdict\s+changed\s+no verdict\s+unknown$/m.test(repeated), /^ {2}decider\s+8\s+2\s+4\s+2\s+1\s+1\s+2$/m.test(repeated)], [true, true]);
t('calls from before fingerprints are all unknown', /^ {2}decider\s+4\s+0\s+0\s+0\s+0\s+0\s+4$/m.test(text), true);

// ---- a subagent's transcript filed beside its session's, and a session with no prompt
// Every line of agent-<id>.jsonl is a sidechain's and names its session, as Claude Code files some subagents.
const sidechain = (session, prompt, id) => [
  { type: 'user', isSidechain: true, sessionId: session, cwd: '/x/repo', entrypoint: 'cli', timestamp: same, message: { role: 'user', content: prompt } },
  { type: 'assistant', isSidechain: true, sessionId: session, requestId: id, timestamp: same, message: { model: 'claude-opus-5-5', usage: { output_tokens: 50000 } } }];
const beside = of(scene('beside', {
  'a/projects/p/int.jsonl': said('fix this', same, { entrypoint: 'cli' }),
  'a/projects/p/agent-a1.jsonl': sidechain('int', 'Review this diff for faults', 'a1'),
  'a/projects/p/agent-a2.jsonl': sidechain('int', 'Find the callers', 'a2'),
  'a/projects/p/dec.jsonl': said('You are the autopilot decider for x', same, { id: 'd' }),
  'a/projects/p/agent-d1.jsonl': sidechain('dec', 'Read the queue', 'd1'),
  'a/projects/p/np.jsonl': [{ type: 'assistant', cwd: '/x/repo', entrypoint: 'sdk-ts', requestId: 'np', timestamp: same, message: { model: 'claude-opus-5-5', usage: { output_tokens: 50000 } } }],
}));
t('DS-1657 a person\'s subagents filed beside their session are the person\'s, and a decider\'s are its call\'s', rowsOf(beside), [['decider', 1, 2], ['other', 1, 1]]);
t('DS-1657 a session with no prompt is listed by what started it', beside.other.map((s) => s.prompt), ['(no prompt, entrypoint sdk-ts)']);

// ---- triage's runs, none overwritten, and its repeats
const runsAt = join(T, 'runs', 'state');
const triaged = (id, ts) => said(`Triage ticket DS-1 in x.\nWrite ONLY this JSON to ${runsAt}/triage/DS-1.json — no prose`, ts, { id });
const run = (at, sessions, over = {}) => ({ at, ticket: 'DS-1', calls: sessions.length, sessions, fingerprint: 'h1', fingerprint_version: 1, verdict: { lane: 'A', sized: 'S' }, ...over });
const runs = of(scene('runs', {
  'a/projects/p/tri-a.jsonl': triaged('ta', '2026-11-03T10:00:00.000Z'),
  'a/projects/p/tri-b.jsonl': triaged('tb', '2026-11-03T14:00:00.000Z'),
  'a/projects/p/tri-c.jsonl': triaged('tc', '2026-11-03T16:00:00.000Z'),
  'state/triage/runs.jsonl': [run('2026-11-03T10:00:00.000Z', ['tri-a']), run('2026-11-03T14:00:00.000Z', ['tri-b']), run('2026-11-03T16:00:00.000Z', ['tri-c'], { fingerprint: 'h2', verdict: { lane: 'B', sized: 'S' } })],
  // The latest run's log alone, as triage.sh leaves it: already counted from its row.
  'state/triage/DS-1.log': [{ type: 'system', subtype: 'init', session_id: 'tri-c' }, { type: 'assistant', timestamp: '2026-11-03T16:00:00.000Z' }],
  'state/triage/DS-1.calls': '1',
}));
t('DS-1657 every run of a ticket is counted from its row, so none reads as overwritten', [rowsOf(runs), runs.days[0].rows.map((r) => [r.check.state, r.check.why])], [[['triage', 3, 3]], [['reconciled', null]]]);
t('DS-1657 a run on the same inputs as an earlier one is a repeat', /^ {2}triage\s+3\s+2\s+1\s+1\s+0\s+0\s+0$/m.test(reportText(runs)), true);
// A run still going, or one whose row was not written, is counted from its log until a row names it.
const goingAt = join(T, 'runs-going', 'state');
const triagedGoing = (id, ts) => said(`Triage ticket DS-1 in x.\nWrite ONLY this JSON to ${goingAt}/triage/DS-1.json — no prose`, ts, { id });
const going = of(scene('runs-going', {
  'a/projects/p/tri-a.jsonl': triagedGoing('ta', '2026-11-03T10:00:00.000Z'),
  'a/projects/p/tri-d.jsonl': triagedGoing('td', '2026-11-03T18:00:00.000Z'),
  'state/triage/runs.jsonl': [run('2026-11-03T10:00:00.000Z', ['tri-a'])],
  'state/triage/DS-1.log': [{ type: 'system', subtype: 'init', session_id: 'tri-d' }, { type: 'assistant', timestamp: '2026-11-03T18:00:00.000Z' }],
}));
t('DS-1657 a ticket\'s run with no row yet is counted from its log', [rowsOf(going), going.days[0].rows.map((r) => [r.check.state, r.check.why])], [[['triage', 2, 2]], [['reconciled', null]]]);

// ---- triage on Codex: its sessions in the login's own logs, and its row as triage.sh writes one, from the
// log triage-route.mjs left. Two semantic checks, the first pass and a challenge.
const TICKET_KEY = 'DS-1';
const PASSES = [['chk-1', semanticPrompt({ version: 1, ticket: TICKET_KEY, kind: 'scope' })], ['chk-2', semanticPrompt({ version: 1, ticket: TICKET_KEY, kind: 'prior-art' })],
  ['first', `Triage ticket ${TICKET_KEY} in acme/widgets. Read-only: change nothing`], ['chal', `A first triage pass put ticket ${TICKET_KEY} in lane C, which means it will be parked`]];
const codexTriage = (id, prompt, ts, tokens = 50000) => {
  const [meta, ...rest] = codexLog(prompt, ts, '/x/repo', tokens);
  return [{ ...meta, payload: { ...meta.payload, id } }, ...rest];
};
const triageFiles = (ids, { at = same, over = {} } = {}) => Object.fromEntries(PASSES.filter(([id]) => ids.includes(id))
  .map(([id, prompt]) => [`codex/${LOGS}/rollout-1-${id}.jsonl`, codexTriage(id, prompt, at, over[id])]));
const callLog = (ids) => ids.map((id) => JSON.stringify({ type: 'desk_call', call_id: `call-${id}`, session_id: id, runner: 'codex' })).join('\n');
const triageRow = (name, ids) => {
  scene(name, { [`state/triage/${TICKET_KEY}.log`]: callLog(ids) });
  return runRow({ ticket: TICKET_KEY, started: same, calls: ids.length, log: join(T, name, `state/triage/${TICKET_KEY}.log`), rc: 1 });
};
const ALL = PASSES.map(([id]) => id);
const person = { 'a/projects/p/w.jsonl': said('fix this', same, { entrypoint: 'cli' }) };
const checksOf = (r) => r.days.flatMap((d) => d.rows.map((x) => [x.caller, x.check.state, x.check.why]));

const onCodex = of(scene('codex-triage', { ...person, ...triageFiles(ALL), 'state/triage/runs.jsonl': [triageRow('codex-triage', ALL)] }));
t('DS-1864 every Codex triage call is triage\'s, at its dollars, reconciled with its row, and none is codex: other',
  [rowsOf(onCodex), checksOf(onCodex), onCodex.other], [[['triage', 4, 2]], [['triage', 'reconciled', null]], []]);
const alone = of(scene('codex-triage-alone', { ...triageFiles(ALL), 'state/triage/runs.jsonl': [triageRow('codex-triage-alone', ALL)] }));
t('DS-1864 a day with no Claude transcript still prints its triage row, and its dollars a day', [/^ {2}2026-11-03 .*missing: no Claude transcript under any login$/m.test(reportText(alone)),
  /^ {2}\s+triage\s+4\s+\$2\.00\s+4\s+- {2}reconciled$/m.test(reportText(alone)), /^ {2}triage\s+4\s+\$2\.00\s+\$2\.00$/m.test(reportText(alone))], [true, true, true]);
t('DS-1864 a Codex triage call its row does not hold does not reconcile, with both counts',
  checksOf(of(scene('codex-triage-short', { ...person, ...triageFiles(ALL), 'state/triage/runs.jsonl': [triageRow('codex-triage-short', ALL.slice(1))] }))), [['triage', 'not reconciled', '4 call(s) in transcripts, 3 recorded']]);
t('DS-1864 a call with no reading of its cost is counted, and its row\'s dollars say so', (() => {
  const r = of(scene('codex-triage-unread', { ...person, ...triageFiles(['first', 'chal'], { over: { chal: 0 } }), 'state/triage/runs.jsonl': [triageRow('codex-triage-unread', ['first', 'chal'])] }));
  return [rowsOf(r), /^ {2}2026-11-03\s+triage\s+2\s+\$0\.50\+ /m.test(reportText(r))];
})(), [[['triage', 2, 0.5]], true]);
t('DS-1864 a call is triage\'s by its id in a row, whatever its prompt', rowsOf(of(scene('codex-triage-id', { ...person,
  [`codex/${LOGS}/rollout-1-first.jsonl`]: codexTriage('first', 'Some other prompt', same), 'state/triage/runs.jsonl': [triageRow('codex-triage-id', ['first'])] }))), [['triage', 1, 0.5]]);
t('DS-1864 a Codex triage whose state folder is gone is pruned', checksOf(of(scene('codex-triage-gone', { ...person, ...triageFiles(ALL) }))), [['triage', 'pruned', 'the record of 4 of 4 call(s) removed']]);
// Begun two minutes before the window: its row is dated by its session, so it is no call of the first day.
t('DS-1864 a Codex triage begun before the window is no call of its first day', rowsOf(of(scene('codex-triage-late', { ...person,
  ...triageFiles(['first'], { at: iso(midnight - 120000) }), 'state/triage/runs.jsonl': [{ ...triageRow('codex-triage-late', ['first']), at: iso(midnight + 1000) }] }))), []);
t('DS-1864 an older review row that names no log does not take a triage\'s', rowsOf(of(scene('codex-triage-review', { ...person, ...triageFiles(['first']),
  'state/triage/runs.jsonl': [triageRow('codex-triage-review', ['first'])], 'state/codex-review-calls.jsonl': [{ at: '2026-11-03T12:00:01.000Z', role: 'review', checkout: '/x/repo' }] }))), [['triage', 1, 0.5], ['codex: review', 1, null]]);

// ---- AC10: missing, not zero
t('AC10 a day with no transcript is missing', [day(8).missing, /^ {2}2026-11-08\s+-\s+-\s+-\s+-\s+- {2}missing: no transcript under any login$/m.test(text)], [true, true]);
t('AC10 a day with only a worker and a person has no calls, and is not missing', [day(7).missing, /^ {2}2026-11-07\s+-\s+0 .*no control-plane calls$/m.test(text)], [false, true]);
t('a line that is not JSON is counted', rep.skipped, 1);
// Read 16 bytes at a time, every line spans chunks; 5 at a time, a character of several bytes does too.
const chunked = report('2026-11-02..2026-11-08', { chunk: 16 });
const accents = scene('accents', { 'a/projects/p/w.jsonl': said('Résumé — 日本語のまとめ', same, { cwd: '/x/tools' }) });
t('a transcript larger than a chunk is counted as when read whole', [JSON.stringify(chunked) === JSON.stringify(rep), reportText(chunked) === text,
  reportText(of(accents, DAY3, { chunk: 5 })) === reportText(of(accents)), reportText(of(accents)).includes('Résumé — 日本語のまとめ')], [true, true, true, true]);
t('a subagent whose session\'s transcript is gone is listed, not dropped', (() => {
  const G = join(T, 'gone');
  unpack(G);
  rmSync(join(G, 'a/projects/-repo/fol-1.jsonl'));
  return controlPlane({ window: rangeWindow('window', '2026-11-03..2026-11-03'), ...WORLD, dirs: [join(G, 'a/projects')], states: [join(G, 'state')] }).other[0].prompt;
})(), 'Read the log');

// ---- the window
t('the default window is 14 local days, today included', daysOf(windowOf([], new Date(2026, 10, 20, 15).getTime())).filter((_, i, a) => i === 0 || i === a.length - 1).concat(daysOf(windowOf([], new Date(2026, 10, 20, 15).getTime())).length), ['2026-11-07', '2026-11-20', 14]);
t('a comparison of two windows is refused', windowOf(['--before', '2026-11-01..2026-11-02', '--after', '2026-11-03..2026-11-04']), null);

// ---- the CLI finds the logins, the repos' worktrees and the state folders itself
const CONFIG = join(T, 'config');
mkdirSync(join(CONFIG, 'repos', 'acme__widgets'), { recursive: true });
writeFileSync(join(CONFIG, 'repos', 'acme__widgets', 'config.md'), '## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | `/x/repo` |\n');
const HOME = join(T, 'home');
mkdirSync(HOME);
const cli = (args, { home = HOME, subs = SUBS, state = join(T, 'state') } = {}) => spawnSync('node', [fileURLToPath(new URL('../desk/bin/control-plane-report.mjs', import.meta.url)), ...args],
  { cwd: T, env: { ...process.env, HOME: home, DESK_SUBSCRIPTIONS: subs, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', DESK_CONFIG_ROOT: CONFIG, DESK_USAGE_DIR: join(T, 'usage'), DESK_AUTOPILOT_STATE: state }, encoding: 'utf8' });
const out = cli(['--since', '2026-11-02', '--until', '2026-11-08']);
t('the CLI prints the same report', [out.status, out.stdout.trim() === text || out.stderr || out.stdout], [0, true]);
// A batch archived since: its sessions name its old state folder, and its records are under batches/.done.
const repo = join(T, 'ended', '.desk-autopilot', 'acme__widgets');
const DONE = '.desk-autopilot/acme__widgets/batches/.done/EP-1.2026-11-09T00-00-00-000Z';
const ended = scene('ended', {
  'a/projects/p/dec-e.jsonl': said(`You are the autopilot decider for x, with files in the batch state directory (${repo}/batches/EP-1)`, same),
  'a/projects/p/tri-e.jsonl': said(`Triage ticket DS-1 in x.\nWrite ONLY this JSON to ${repo}/batches/EP-1/triage/DS-1.json — no prose`, same),
  [`${DONE}/decider/2026-11-03T12-00-00-000Z.json`]: { type: 'result', session_id: 'dec-e', total_cost_usd: 1 },
  [`${DONE}/triage/DS-1.log`]: [{ type: 'system', subtype: 'init', session_id: 'tri-e' }, { type: 'assistant', timestamp: same }],
  [`${DONE}/triage/DS-1.calls`]: '1',
  'subs.md': ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', `| \`claude\` | \`a\` | \`${join(T, 'ended', 'a')}\` | \`in rotation\` |`],
});
const archived = cli(['--since', '2026-11-03', '--until', '2026-11-03'], { home: ended, subs: join(ended, 'subs.md'), state: repo });
t('AC2 AC4 an archived batch\'s records are still compared', ['triage', 'decider'].map((c) => new RegExp(`${c}\\s+1\\s+\\$1\\.00\\s+1 .* reconciled$`, 'm').test(archived.stdout) || archived.stdout + archived.stderr), [true, true]);
t('a window that does not parse is a usage error', cli(['--since', 'last week']).status, 2);

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
