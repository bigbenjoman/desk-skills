// suite: no progress in shadow (a worker that repeats the same failure is recorded and left alone, and the report compares it with similar sessions from a matched point)
// layer: L2
// covers: desk/bin/no-progress.mjs desk/bin/no-progress-report.mjs desk/bin/pass/liveness.mjs desk/bin/pass/advance.mjs desk/bin/pr-states.mjs
// The worker logs in fixtures/no-progress, whose every model turn costs $1: one whose command fails three
// times with the same error (its flag: turn 3, minute 6, $3), one that fails twice with different errors
// and gets on, and one with fewer turns than the flag. The report runs as its command, with a stub gh
// answering from a file. Scratch state only.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cohorts, repeatedFailure, sessionIn } from '../desk/bin/no-progress.mjs';
import { jsonlRows } from '../desk/bin/jsonl-rows.mjs';
import { decideAdvance } from '../desk/bin/pass/advance.mjs';
import { recordNoProgress } from '../desk/bin/pass/liveness.mjs';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { registryView } from '../desk/bin/pass/shared.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const j = JSON.stringify;
const t = (name, got, want) => { const ok = j(got) === j(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };
const HERE = dirname(fileURLToPath(import.meta.url));
const T = scratch('desk-noprogress-');
const GREEN = 'aaaaaaaaaa', RED = 'bbbbbbbbbb', MADE = 'cccccccccc';
// A fixture log as session `sid`'s, its pushed commit `sha`.
const fixture = (name, sid = 's1', sha = GREEN) => readFileSync(join(HERE, 'fixtures/no-progress', `${name}.jsonl`), 'utf8').replaceAll('SESSION', sid).replaceAll('PUSHED', sha);
const write = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const REPEATS = fixture('repeats');

// ---- AC1, AC2: the pass's liveness check records it, and does nothing else with it ---------------------
const advance = (text, { state, dry = false } = {}) => {
  const tk = { key: 'T-1', state: 'running', branch: 'feat/T-1', session_id: 's1', progress_at: '2026-11-20T10:05:00.000Z' };
  const raw = Buffer.from(text);
  const log = { path: join(state, 'logs/T-1.log'), h: '', raw, text, size: raw.length, mtimeMs: Date.parse('2026-11-20T10:06:00.000Z') };
  const report = { failed: [] };
  const actions = runSteps({
    name: 'advance', report, decide: decideAdvance,
    snapshot: () => ({ t: tk, log, registry: registryView({ live: [{ sessionId: 's1', pid: 9 }] }), now: Date.parse('2026-11-20T10:07:00.000Z'), stateDir: state,
      resume: { limit: 2 }, bootMs: 0, upload: {}, read: {} }),
    handlers: { set: () => {}, report: () => {}, progress: () => null, 'open-question': () => null,
      'no-progress': (a, s) => recordNoProgress({ state, dry, report }, s.t, s.log, a.repeat) },
  });
  return { actions, failed: report.failed };
};
// The log as the pass reads it while the session runs: up to the line of the last failure.
const live = REPEATS.slice(0, REPEATS.indexOf('{"type":"assistant","message":{"model":"claude-opus-5-5","id":"m4"'));
const S1 = join(T, 'live');
write(join(S1, 'triage/T-1.json'), j({ size: 'S' }));
const flagged = advance(live, { state: S1 });
const RECORD = { at: '2026-11-20T10:06:00.000Z', ticket: 'T-1', session: 's1', run: 's1@2026-11-20T10:00:00.000Z', size: 'S', stage: '4/9', start_stage: '0', turn: 3, minutes: 6, usd: 3.00012,
  command: 'bash tests/run.sh test_a.sh', error: 'Exit code 1\nred test_a.sh: 3 failed in 1.4s (log /tmp/run.Qq77/a.log)' };
t('AC1 the same command failing with the same error three times writes one record', jsonlRows(join(S1, 'no-progress.jsonl')).map((r) => ({ ...r, usd: Math.round(r.usd) })), [{ ...RECORD, usd: 3 }]);
t('AC1 and the write reports nothing', flagged.failed, []);
advance(REPEATS, { state: S1 });
t('AC1 a later pass over the same session writes no second record', jsonlRows(join(S1, 'no-progress.jsonl')).length, 1);
const S2 = join(T, 'calm');
mkdirSync(S2, { recursive: true });
const calm = live.replace('3 failed in 1.4s', '2 failed in 1.4s');
const unflagged = advance(calm, { state: S2 });
t('AC1 a third failure with another error is not the same failure', jsonlRows(join(S2, 'no-progress.jsonl')), []);
t('AC2 but for the record, the pass does exactly what it does with a session it does not flag', flagged.actions.filter((a) => a.type !== 'no-progress'), unflagged.actions);
t('AC2 it stops, parks and requeues nothing', flagged.actions.filter((a) => ['kill', 'park', 'fail', 'done', 'handoff'].includes(a.type) || (a.type === 'set' && a.fields.some((f) => /^(state|resume)=/.test(f)))), []);
advance(live, { state: S2, dry: true });
t('a dry run writes no record', jsonlRows(join(S2, 'no-progress.jsonl')), []);
t('a record that cannot be written fails no pass, and says so', advance(live, { state: join(T, 'gone') }).failed.map((l) => /its shadow no-progress record was not written/.test(l)), [true]);

t('a refused call did not run, so it is no failing command', repeatedFailure(live.replaceAll('Exit code 1\\n', 'Permission to use Bash has been denied. ')), null);
t('a subagent\'s failures are not the session\'s', repeatedFailure(live.replaceAll('"parent_tool_use_id":null', '"parent_tool_use_id":"toolu_1"')), null);

// ---- AC3: the comparison points ----------------------------------------------------------------------
const FLAGS = new Map([[RECORD.run, RECORD]]);
const session = (text, key, size = 'S') => sessionIn(text, { key, size, file: `${key}.log` });
// A session over by the flag's minute, with fewer turns than it.
const early = (sid) => fixture('few-turns', sid).replaceAll('T10:30:00', 'T10:04:00');
{
  const [row] = cohorts([session(REPEATS, 'T-1'), session(fixture('steady', 's2'), 'T-2'), session(fixture('few-turns', 's3'), 'T-3'), session(early('s4'), 'T-4'),
    session(fixture('steady', 's5'), 'T-5', 'M'), session(fixture('steady', 's6').replace('"stage":"0"', '"stage":"7"'), 'T-6')], FLAGS);
  t('AC3 each unflagged session of the size and stage gets a point at the flag\'s turn, or its minutes where it had fewer turns',
    row.sets[0].points.map((p) => [p.session.key, new Date(p.at).toISOString(), p.ended]),
    [['T-2', '2026-11-20T10:04:30.000Z', false], ['T-3', '2026-11-20T10:06:00.000Z', false], ['T-4', '2026-11-20T10:06:00.000Z', true]]);
  t('AC3 one over by its point is not comparable', row.comparable.map((s) => s.key), ['T-2', 'T-3']);
}

// ---- AC4, AC5: the report ----------------------------------------------------------------------------
const bin = join(T, 'bin');
write(join(bin, 'gh'), `#!${process.execPath}
const { readFileSync } = require('node:fs');
const { checks, made } = JSON.parse(readFileSync(process.env.STUB_GH, 'utf8'));
const args = process.argv.slice(2);
if (args[1] === 'graphql') {
  const repository = {};
  for (const [, alias, sha] of args.join(' ').matchAll(/(c\\d+):object\\(expression:"([0-9a-f]+)"\\)/g)) {
    const nodes = checks[sha];
    repository[alias] = nodes ? { oid: sha, statusCheckRollup: { all: { totalCount: nodes.length }, contexts: { nodes } } } : null;
  }
  console.log(JSON.stringify({ data: { repository } }));
} else console.log(JSON.stringify(made));
`);
chmodSync(join(bin, 'gh'), 0o755);
const clock = (hm) => `2026-11-20T${hm}:00Z`;
const check = (started, completed, conclusion = 'SUCCESS', run = 1) => ({ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion, startedAt: clock(started), completedAt: clock(completed), detailsUrl: `https://github.com/o/r/actions/runs/${run}/job/1` });
const CHECKS = { [GREEN]: [check('10:07', '10:20')], [RED]: [check('10:07', '10:20', 'FAILURE')], [MADE]: [check('10:09', '10:15')] };
const CREATED = [{ after: MADE, timestamp: '2026-11-20T10:07:58Z', activity_type: 'branch_creation' }];
const DAYS = String(Math.ceil((Date.now() - Date.parse('2026-11-19T00:00:00Z')) / 86_400_000));

// A batch holding the flagged session, nine steady ones (five of them pushing a head that went green) and
// one with fewer turns, all size S; and one flagged session of size M beside a single steady one.
const state = join(T, 'batch');
const log = (key, text, size = 'S') => { write(join(state, 'logs', `${key}.log`), text); write(join(state, 'triage', `${key}.json`), j({ size })); };
log('T-1', REPEATS);
for (let i = 1; i <= 9; i++) log(`T-1${i}`, fixture('steady', `steady${i}`, i <= 5 ? GREEN : RED));
log('T-20', fixture('few-turns', 'few'));
log('T-21', early('early'));
log('T-30', fixture('repeats', 'm1'), 'M');
log('T-31', fixture('steady', 'm2'), 'M');
const records = (rows) => write(join(state, 'no-progress.jsonl'), rows.map((r) => `${j(r)}\n`).join(''));
const M1 = { ...RECORD, ticket: 'T-30', session: 'm1', run: 'm1@2026-11-20T10:00:00.000Z', size: 'M' };
records([RECORD, M1]);
const config = join(T, 'config.md');
write(config, '# Config\n\n## 0. This repo\n| Field | Value |\n|---|---|\n| GitHub repo | `o/r` |\n\n## 4. Project facts\n| Field | Value |\n|---|---|\n| Required checks | `tests` |\n| Advisory checks | `none` |\n');
const run = ({ checks = CHECKS, made = CREATED, tickets = {}, args = ['--days', DAYS] } = {}) => {
  write(join(T, 'gh.json'), j({ checks, made }));
  write(join(T, 'queue.json'), j({ tickets }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DESK_|AUTOPILOT_)/.test(k)));
  const r = spawnSync(process.execPath, [join(HERE, '../desk/bin/no-progress-report.mjs'), ...args], { encoding: 'utf8', cwd: T, env: { ...env, HOME: join(T, 'home'), PATH: `${bin}:${process.env.PATH}`, STUB_GH: join(T, 'gh.json'),
    DESK_CONFIG: config, DESK_GH_REPO: 'o/r', DESK_AUTOPILOT_STATE: state, DESK_QUEUE: join(T, 'queue.json') } });
  return r.status === 0 ? r.stdout : `exit ${r.status}: ${r.stderr}`;
};
// A row's cells, by its size and start stage.
const row = (out, size) => out.split('\n').find((l) => l.startsWith(`  ${size} `))?.trim().split(/ {2,}/) ?? out;
const out = run();
t('AC4 each side\'s share that reached a green head after its point, and the dollars spent after it', row(out, 'S'), ['S', '0', '1', '10', '100% (1 of 1)', '60%', '$2.00', '$1.90']);
t('AC5 a row with fewer than 10 comparable unflagged sessions is too few to compare', row(out, 'M'), ['M', '0', '1', '1', 'too few to compare']);
t('the header counts the sessions and says none was stopped', out.split('\n')[0],
  `NO PROGRESS (shadow): 14 worker session(s) of o/r started in the last ${DAYS} day(s) and ended, 2 flagged for one command failing with the same error 3 times. No session was stopped or changed.`);
t('without --days it reads 14 days, and these sessions are older', run({ args: [] }).split('\n').slice(0, 3).map((l) => /: 0 worker session\(s\) .* last 14 day|No flagged session/.test(l)), [true, false, true]);

const flaggedGreen = (checks, made) => row(run({ checks: { ...CHECKS, ...checks }, made }), 'S')[4];
t('a head green before the flag is not green after it', flaggedGreen({ [MADE]: [check('10:02', '10:05')] }), '0% (0 of 1)');
t('a head green only after the session ended is not its recovery', flaggedGreen({ [MADE]: [check('10:09', '10:45')] }), '0% (0 of 1)');
t('checks started after the session ended do not undo the green it reached', flaggedGreen({ [MADE]: [check('10:09', '10:15'), check('11:00', '11:10', 'FAILURE', 2)] }), '100% (1 of 1)');
const later = (name, run = 1) => ({ ...check('10:40', '10:45', 'FAILURE', run), name });
t('a head whose own run had jobs still to start when the session ended was not green', flaggedGreen({ [MADE]: [check('10:09', '10:15'), later('e2e')] }), '0% (0 of 1)');
t('a job run again after the session ended does not undo the green it reached', flaggedGreen({ [MADE]: [check('10:09', '10:15'), later('tests')] }), '100% (1 of 1)');
t('a push with a variable before it and flags before push is a push', session(REPEATS.replace('git push -u', 'GIT_TRACE=1 git -c k=v push -u'), 'T-1').pushes.map((p) => p.branch), ['feat/T-1']);
t('a head whose checks GitHub does not give is unknown, not a failure', flaggedGreen({ [MADE]: null }), 'unknown');
t('so is a new branch whose creation cannot be read', flaggedGreen({}, []), 'unknown');
t('an unread unflagged head is left out of the share and counted', row(run({ checks: { ...CHECKS, [RED]: null } }), 'S')[5], '100%, 4 unknown');
{
  const skipped = run({ checks: { ...CHECKS, [MADE]: [check('10:09', '10:15', 'SKIPPED')] } });
  t('a head whose checks were all skipped is no green head, and the report says so', [row(skipped, 'S')[4], /1 session\(s\) pushed only heads whose checks were all skipped/.test(skipped)], ['0% (0 of 1)', true]);
}
{
  const killed = REPEATS.split('\n').filter((l) => !l.startsWith('{"type":"result"')).join('\n');
  log('T-1', killed);
  t('a killed session recorded no total, so its dollars are unknown', row(run(), 'S')[6], 'unknown');
  log('T-1', REPEATS);
}
{
  const during = run({ tickets: { 'T-1': { key: 'T-1', state: 'running' } } });
  t('a flagged session still running is left out until it ends', [/^ {2}S /m.test(during), /1 flagged session\(s\) are still running/.test(during)], [false, true]);
}
records([M1]);
t('a repeat the pass never recorded is on neither side', /1 session\(s\) repeated a failure with no record of it/.test(run()), true);
rmSync(join(state, 'no-progress.jsonl'));
t('with no record there is nothing to compare', /No flagged session to compare/.test(run()), true);
t('an unknown argument is a usage error', run({ args: ['--day', '3'] }).startsWith('exit 2: usage'), true);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
