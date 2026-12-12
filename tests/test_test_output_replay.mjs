// suite: test output replay (test and build output in start-4b worker logs, ranked, with what each treatment covers)
// layer: L2
// covers: desk/bin/test-output-replay.mjs desk/bin/test-output.mjs
import { appendFileSync, chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSample, parseArgs, replay, stageSessions, testOutput } from '../desk/bin/test-output-replay.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'test-output-replay.mjs');
const dir = realpathSync(scratch('test-output-replay-test-'));
const logs = join(dir, 'logs');
mkdirSync(logs);

const spawn = (session, stage, at) => ({ type: 'desk_spawn', session, stage, model: 'default', effort: 'default', at });
const call = (id, name, input, extra = {}) => ({ type: 'assistant', message: { id: `m_${id}`, content: [{ type: 'tool_use', id, name, input }] }, ...extra });
const result = (id, text, failed = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(failed ? { is_error: true } : {}) }] } });
// The result event as claude writes it, its type not the first key.
const end = { duration_api_ms: 1, stop_reason: 'end_turn', type: 'result', subtype: 'success', result: 'done' };
const lines = (...events) => `${events.map((e) => JSON.stringify(e)).join('\n')}\n`;

const suites = Array.from({ length: 30 }, (_, i) => `== suite ${i}\nok: 4\ntook: 1 s\ncpu: 0.200 s\n`).join('\n');
const passed = `bash 5.2\n\n${suites}\nall passed: 120 checks`;
const failed = `Exit code 1\nbash 5.2\n\n${suites}\n== widgets\nok: 1\ntook: 1 s\ncpu: 0.100 s\nFAIL adds: 3 (want 4)\n\nFAILURES above (121 checks passed)\nfailed suites: test_w.mjs`;
const TASK = '/private/tmp/claude-501/x/tasks/b12ab.output';
const launched = `Command running in background with ID: b12ab. Output is being written to: ${TASK}. You will be notified when it completes. To check interim output, use Read on that file path.`;
const numbered = passed.split('\n').map((l, i) => `${i + 1}\t${l}`).join('\n');
const tsc = 'src/a.ts(1,1): error TS2322: no\n';
const session = [
  call('a', 'Bash', { command: '~/.claude/desk/bin/with-lock.sh test -- bash tests/related.sh' }), result('a', launched),
  call('b', 'Bash', { command: `~/.claude/desk/bin/desk-wait.mjs ${TASK} --max 540` }), result('b', 'waiting (another run) 4'),
  call('c', 'Bash', { command: `~/.claude/desk/bin/desk-wait.mjs ${TASK} --max 540` }), result('c', `done ?\n${passed}`),
  call('d', 'Read', { file_path: TASK }), result('d', numbered),
  call('d2', 'Grep', { pattern: 'all', path: TASK }), result('d2', 'all passed: 120 checks'),
  call('e', 'Bash', { command: 'bash tests/run.sh test_w.mjs' }, { parent_tool_use_id: 'agent' }), result('e', failed, true),
  call('f', 'Bash', { command: 'npx tsc --noEmit' }), result('f', `Exit code 2\n${tsc}`, true),
  call('g', 'Bash', { command: 'bash tests/run.sh test_w.mjs | tail -2' }), result('g', 'all passed: 1 checks'),
  call('h', 'Bash', { command: 'bash tests/run.sh && git status' }), result('h', 'all passed: 1 checks\nclean'),
  call('i', 'Bash', { command: 'npx jest' }), result('i', 'Permission to use Bash has been denied because', true),
  call('j', 'Bash', { command: 'git log' }), result('j', 'x'.repeat(500)),
  end,
];
const size = (s) => Buffer.byteLength(s);

// ---- the sessions read ----
const other = lines(spawn('s0', '0', '2026-12-01T00:00:00.000Z'), ...session, spawn('s1', '4b', '2026-12-02T00:00:00.000Z'), ...session, spawn('s2', '4b', '2026-12-09T00:00:00.000Z'), call('z', 'Bash', { command: 'bash tests/run.sh' }));
t('only finished sessions that started at 4b', stageSessions(other).map((s) => s.session).join(), 's1');

// ---- what the model was shown ----
const seen = testOutput(lines(...session));
const by = (label, form = 'plain') => seen.commands.find((c) => c.label === label && c.form === form);
t('a background run\'s output is what was read back later', by('tests/related.sh').results.map((r) => r.later).join(), 'false,true,true,true,true');
t('its bytes are every result\'s', by('tests/related.sh').results.reduce((n, r) => n + r.bytes, 0), size(launched) + size('waiting (another run) 4') + size(`done ?\n${passed}`) + size(numbered) + size('all passed: 120 checks'));
t('a Read is the output without its line numbers', by('tests/related.sh').results[3].text === passed, true);
t('a subagent\'s run counts, with its exit status', by('tests/run.sh').results[0].exit, 1);
t('a refused command shows no output', seen.commands.some((c) => c.label === 'jest'), false);

// ---- the figures ----
const r = replay([lines(...session)], { why: 'rtk is not on PATH' });
t('AC1 commands rank by the bytes shown', r.rows.map((x) => x.label).join(' > '), 'tests/related.sh > tests/run.sh > tsc');
t('AC1 a row holds every run of its command', `${r.rows[1].runs} ${r.rows[1].bytes}`, `2 ${size(failed) + size('all passed: 1 checks')}`);
t('AC1 the share compact covers is the output it can read', r.rows[0].compact.covered, size(`done ?\n${passed}`) + size(numbered) + size('all passed: 120 checks'));
t('AC1 a piped run is not covered', r.rows[1].compact.covered, size(failed));
t('AC3 output it cannot read is counted with why', r.compact.why.get('output not recognised') >= size(`Exit code 2\n${tsc}`), true);
t('AC1 the estimate falls where output is shortened', r.rows[0].compact.after < r.rows[0].bytes / 3, true);
t('and not where it is not, the wrapper\'s own lines counted', r.rows[2].compact.after > r.rows[2].bytes, true);
t('a run beside another command is totalled, not ranked', `${r.mixed.runs} ${r.mixed.bytes}`, `1 ${size('all passed: 1 checks\nclean')}`);
t('every tool result is in the total', r.shown > r.bytes + r.mixed.bytes + 500, true);
t('rtk not there measures nothing', r.rtk, null);
t('but says how much its filters name', r.rtkSupported, size(`Exit code 2\n${tsc}`));

// ---- the fixed sample, through the command ----
const at = (n) => `2026-12-0${n}T10:00:00.000Z`;
writeFileSync(join(logs, 'DS-1.log'), lines(spawn('one', '4b', at(1)), ...session));
writeFileSync(join(logs, 'DS-2.log.round1.gz'), gzipSync(lines(spawn('two', '4b', at(2)), ...session)));
writeFileSync(join(logs, 'DS-3.log'), lines(spawn('three', '4b', at(3)), ...session));
const sample = join(dir, 'kept', 'sample.json');
const bin = join(dir, 'bin');
mkdirSync(bin);
const run = (args, path = dir) => spawnSync(process.execPath, [SCRIPT, '--sample', sample, '--logs', logs, ...args], { encoding: 'utf8', env: { ...process.env, PATH: path } });
let out = run(['--sessions', '2']);
t('AC1 the replay runs', `${out.status} ${out.stderr}`, '0 ');
const saved = readFileSync(sample, 'utf8');
t('AC1 the sample is the newest sessions', JSON.parse(saved).sessions.map((s) => s.ticket).join(), 'DS-3,DS-2');
t('and holds none of their text', saved.includes('all passed'), false);
t('AC1 the table ranks them', /\| 1 \| tests\/related\.sh \| test \| 2 \|/.test(out.stdout), true);
t('AC4 rtk missing reads unavailable', out.stdout.includes('rtk: unavailable (rtk is not on PATH)'), true);
writeFileSync(join(logs, 'DS-4.log'), lines(spawn('four', '4b', at(4)), ...session));
const first = out.stdout.replace('saved to', 'in');
t('AC1 a later run reads the same sessions, newer ones or not', run([]).stdout === first, true);
appendFileSync(join(logs, 'DS-3.log'), lines(call('k', 'Bash', { command: 'ls' })));
out = run([]);
t('a session whose log changed is left out and named', /1 session\(s\)/.test(out.stdout) && out.stdout.includes(`Left out of the sample: DS-3 (started ${at(3)}): its log has changed since the sample was made.`), true);
t('so is one whose log is gone', loadSample({ sample, sessions: 2, logs: [join(dir, 'none')] }).missing.map((m) => m.why).join(), 'it is not in the logs read,it is not in the logs read');
t('no session to sample is refused', /no finished session/.test(throws(() => loadSample({ sample: join(dir, 'new.json'), sessions: 1, logs: [join(dir, 'none')] }))), true);

// 24 logs of 8 MB, read with a 100 MB heap.
const big = join(dir, 'big');
mkdirSync(big);
const bigLog = gzipSync(lines(spawn('big', '4b', at(1)), call('a', 'Bash', { command: 'ls' }), ...Array.from({ length: 80 }, () => result('a', 'x'.repeat(100_000))), end));
for (let i = 1; i <= 24; i++) writeFileSync(join(big, `DS-${i}.log.round1.gz`), bigLog);
out = spawnSync(process.execPath, ['--max-old-space-size=100', SCRIPT, '--sample', join(dir, 'big.json'), '--sessions', '1', '--logs', big], { encoding: 'utf8', env: { ...process.env, PATH: dir } });
t('AC1 logs larger together than the heap can be sampled', `${out.status} ${/1 session\(s\)/.test(out.stdout)}`, '0 true');

writeFileSync(join(bin, 'rtk'), `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('rtk 1.3.0'); process.exit(0); }
const text = require('fs').readFileSync(0, 'utf8');
process.stdout.write(a.includes('--passthrough') ? text : 'TS2322 x1\\n');
`);
chmodSync(join(bin, 'rtk'), 0o755);
const withRtk = replay([lines(...session)], { version: '1.3.0' });
t('AC1 rtk covers only the commands it has a filter for', withRtk.rtk.why.get('rtk has no filter for the command'), r.rows[0].bytes + size(failed));
out = run([], bin);
t('AC1 with rtk there, its own share is measured', out.stdout.includes('rtk 1.3.0, through rtk pipe.') && !out.stdout.includes('unavailable'), true);

t('--sample is required', /--sample is required/.test(throws(() => parseArgs([]))), true);
t('a bad --sessions is refused', /--sessions must be/.test(throws(() => parseArgs(['--sample', 'x', '--sessions', '0']))), true);
t('the default logs are every batch\'s', parseArgs(['--sample', 'x'], () => ['/a/logs', '/b/logs']).logs.join(), '/a/logs,/b/logs');

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
