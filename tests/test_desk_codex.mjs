// suite: desk-codex (codex review calls: final message only, timed out, no stdin, model and effort per role)
// layer: L2
// budget: 45 DS-1930 (35 CPU s at p90 over 40 CI runs, 2026-12-24)
// covers: desk/bin/desk-codex.mjs desk/bin/codex-exec.mjs desk/bin/codex-catalog.mjs
// Runs desk-codex against the fake codex of tests/desk_codex_setup.mjs. A configured model the login
// refuses or does not list, and codex-catalog's own commands, are test_desk_codex_models.mjs.
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseCodexReview, parseCodexRiskyPaths } from '../desk/bin/desk-env.mjs';
import { claudeArgs, claudeReviewCall, codexVerdict, errorText, finderRun } from '../desk/bin/codex-exec.mjs';
import { codexCliFile } from '../desk/bin/host-eligibility.mjs';
import { T, USAGE_ERROR, argv, cliAt, codex, config,env, finish, mode, pair, record, root, t } from './desk_codex_setup.mjs';

// Config §3b "Codex review".
const parse = (...items) => { try { return JSON.stringify(parseCodexReview(items)); } catch (e) { return e.message; } };
t('row unset: no model (the login\'s default), finder at medium, refuter at low, 600s, risky at the finder\'s effort', parse(), '{"finder":{"model":null,"effort":"medium"},"refuter":{"model":null,"effort":"low"},"timeout":600,"risky":"medium"}');
t('DS-1481 a model of default is no model', parse('finder=default:high refuter=m:low').slice(0, 40), '{"finder":{"model":null,"effort":"high"}');
t('row none reads as unset', parse('none'), parse());
t('each role and the timeout set', parse('finder=a:high refuter=b:minimal timeout=90'), '{"finder":{"model":"a","effort":"high"},"refuter":{"model":"b","effort":"minimal"},"timeout":90,"risky":"high"}');
t('DS-1218 risky=<effort> sets the risky effort apart from the finder\'s', [JSON.parse(parse('finder=a:low risky=medium')).risky, JSON.parse(parse('finder=a:low risky=medium')).finder.effort], ['medium', 'low']);
t('DS-1218 AC5 an unknown risky effort is refused, naming it and the row', /Codex review.*unknown effort `deep`/.test(parse('risky=deep')), true);
t('DS-1218 risky named twice is refused', /`risky` is named twice/.test(parse('risky=low risky=high')), true);

// Config §3b "Codex risky paths", and the finder's effort it chooses.
const paths = (...items) => { try { return parseCodexRiskyPaths(items.length ? items : null); } catch (e) { return e.message; } };
t('DS-1218 AC3 risky paths unset or none name no glob', [paths(), paths('none')], [[], []]);
t('DS-1218 risky paths are kept as written', paths('src/billing/**', 'prisma/migrations/'), ['src/billing/**', 'prisma/migrations/']);
t('DS-1218 a risky path that is not a repo glob is refused, naming it and the row', /Codex risky paths.*`\/etc\/x`.*`a\/\.\.\/b`/.test(paths('/etc/x', 'a/../b', 'ok/**')), true);
const lowRisky = parseCodexReview(['finder=m:low risky=medium']);
const globs = ['src/billing/**', 'prisma/migrations/', 'calendar.ts'];
t('DS-1218 AC1 a diff touching a risky path runs the finder at the risky effort, naming the file', finderRun(lowRisky, globs, ['docs/a.md', 'src/billing/stripe/webhook.ts']), { model: 'm', effort: 'medium', risky: 'src/billing/stripe/webhook.ts' });
t('DS-1218 AC1 a trailing / covers the whole directory', finderRun(lowRisky, globs, ['prisma/migrations/2026_x/migration.sql']).risky, 'prisma/migrations/2026_x/migration.sql');
t('DS-1218 AC1 a glob with no / matches at any depth', finderRun(lowRisky, globs, ['apps/web/lib/calendar.ts']).effort, 'medium');
t('DS-1218 AC2 a diff touching none runs at the finder\'s own effort', finderRun(lowRisky, globs, ['docs/a.md', 'src/billingx/a.ts', 'README.md']), { model: 'm', effort: 'low', risky: null });
t('DS-1218 AC3 no globs: the finder\'s own effort whatever the diff', finderRun(lowRisky, [], ['src/billing/a.ts']), { model: 'm', effort: 'low', risky: null });
t('a role left out keeps its default', JSON.parse(parse('finder=a:high')).refuter, { model: null, effort: 'low' });
t('an unknown effort is refused, naming it and the row', /Codex review.*unknown effort `turbo`/.test(parse('finder=a:turbo')), true);
t('an unknown role is refused', /unknown role `probe`/.test(parse('probe=a:low')), true);
t('a timeout that is not whole seconds is refused', /timeout `1.5`/.test(parse('timeout=1.5')), true);
t('a role named twice is refused', /`finder` is named twice/.test(parse('finder=a:low finder=b:low')), true);

const OFF = config('off', '`none`');
const alive = (pidFile) => { try { process.kill(Number(readFileSync(pidFile, 'utf8')), 0); return true; } catch { return false; } };

// AC1: what is read is the final message, and nothing else.
mode('answer');
let r = codex(['refuter', 'Refute this finding: a.ts:1 drops the error']);
t('AC1 stdout is the final message alone, with no progress or log line', [r.status, r.out], [0, 'FINAL ANSWER\nsecond line\n']);
t('AC1 and nothing of codex on stderr', /progress|tokens used/.test(r.err), false);
t('every call is a read-only exec that skips the git check', argv().filter((arg) => ['exec', '--sandbox', 'read-only', '--skip-git-repo-check'].includes(arg)), ['exec', '--sandbox', 'read-only', '--skip-git-repo-check']);
t('the prompt is passed after --, as one argument', argv().slice(-2), ['--', 'Refute this finding: a.ts:1 drops the error']);

// AC4: each role at the model and effort the row names.
t('AC4 the refuter runs at its model and effort', [pair('-m'), pair('-c')], ['gpt-6.1-sol', 'model_reasoning_effort="low"']);
r = codex(['finder', '--cd', T, 'Read the review brief in b.txt']);
t('AC4 the finder runs at its model and effort', [r.status, pair('-m'), pair('-c')], [0, 'gpt-6.2-sol', 'model_reasoning_effort="medium"']);
t('--cd is passed on to codex', pair('--cd'), T);
r = codex(['settings']);
t('AC4 settings prints what each role runs at, for the review record', r.out, 'finder=gpt-6.2-sol:medium refuter=gpt-6.1-sol:low timeout=2\n');
t('DS-1218 AC3 with no risky paths, --base changes nothing and no diff is read', codex(['settings', '--base', 'no-such-ref']).out, 'finder=gpt-6.2-sol:medium refuter=gpt-6.1-sol:low timeout=2\n');

// With risky paths named, the finder's effort follows the diff from --base in --cd.
const repo = join(T, 'repo');
mkdirSync(join(repo, 'src', 'billing'), { recursive: true });
const git = (...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
git('init', '-q', '-b', 'main');
writeFileSync(join(repo, 'README.md'), 'a\n');
writeFileSync(join(repo, 'src', 'billing', 'charge.ts'), 'a\n');
git('add', '-A'); git('commit', '-q', '-m', 'base');
git('checkout', '-q', '-b', 'docs');
writeFileSync(join(repo, 'README.md'), 'b\n');
git('commit', '-q', '-am', 'docs');
git('checkout', '-q', '-b', 'billing', 'main');
writeFileSync(join(repo, 'src', 'billing', 'charge.ts'), 'b\n');
git('commit', '-q', '-am', 'billing');
const RISKY = config('risky', '`codex`', '| Codex review | `none` | `finder=gpt-6.2-sol:low refuter=gpt-6.1-sol:low timeout=2 risky=medium` |\n| Codex risky paths | `none` | `src/billing/**` `prisma/migrations/` |');
mode('answer');
r = codex(['finder', '--cd', repo, '--base', 'main', 'Read the review brief in b.txt'], { cfg: RISKY });
t('DS-1218 AC1 a billing diff runs the finder at the risky effort', [r.status, pair('-m'), pair('-c')], [0, 'gpt-6.2-sol', 'model_reasoning_effort="medium"']);
t('DS-1218 AC4 and it says which risky path chose it', /finder at medium: risky path src\/billing\/charge\.ts/.test(r.err), true);
t('DS-1218 AC4 settings records the effort and the path', codex(['settings', '--cd', repo, '--base', 'main'], { cfg: RISKY }).out, 'finder=gpt-6.2-sol:medium refuter=gpt-6.1-sol:low timeout=2 risky=src/billing/charge.ts\n');
git('checkout', '-q', 'docs');
r = codex(['finder', '--cd', repo, '--base', 'main', 'x'], { cfg: RISKY });
t('DS-1218 AC2 a docs-only diff runs the finder at its own effort', [r.status, pair('-c'), /finder at low: no risky path in the diff/.test(r.err)], [0, 'model_reasoning_effort="low"', true]);
t('DS-1218 AC4 settings records risky=no', codex(['settings', '--cd', repo, '--base', 'main'], { cfg: RISKY }).out, 'finder=gpt-6.2-sol:low refuter=gpt-6.1-sol:low timeout=2 risky=no\n');
r = codex(['finder', '--cd', repo, 'x'], { cfg: RISKY });
t('DS-1218 without --base the finder runs at its own effort and says no diff was read', [r.status, pair('-c'), /no --base/.test(r.err)], [0, 'model_reasoning_effort="low"', true]);
r = codex(['finder', '--cd', repo, '--base', 'no-such-ref', 'x'], { cfg: RISKY });
t('DS-1218 a --base git cannot diff exits 2 and runs nothing', [r.status, r.calls, /git diff no-such-ref\.\.\.HEAD failed/.test(r.err)], [2, 0, true]);
t('DS-1218 a refuter takes no --base', codex(['refuter', '--base', 'main', 'x'], { cfg: RISKY }).status, 2);
const BAD = config('bad-risky', '`codex`', '| Codex review | `none` | `risky=deep` |');
r = codex(['settings'], { cfg: BAD });
t('DS-1218 AC5 an unknown risky effort refuses every call, naming it', [r.status, /unknown effort `deep`/.test(r.err)], [3, true]);

// AC3: codex never reads input, even when the caller has some.
mode('stdin');
r = codex(['refuter', 'x'], { input: 'an answer typed at a prompt\n' });
t('AC3 codex reads no stdin', r.out, 'NO STDIN\n');

// AC2: a call still running at the timeout is ended, with what it started.
mode('hang');
r = codex(['finder', 'x']);
t('AC2 a hung call is ended at the timeout, exit 124', [r.status, r.secs < 10], [124, true]);
t('AC2 it says timed out, and prints no answer', [/timed out after 2s/.test(r.err), r.out], [true, '']);
t('AC2 codex and its children are gone', [alive(join(T, 'pid')), alive(join(T, 'sleep'))], [false, false]);
mode('stubborn');
r = codex(['finder', 'x']);
const gone = (pidFile) => { const end = Date.now() + 2000; while (alive(pidFile) && Date.now() < end) spawnSync('sleep', ['0.1']); return !alive(pidFile); };
t('AC2 a child that ignores the end signal is killed too, once codex has closed', [r.status, gone(join(T, 'stubborn'))], [124, true]);

// AC1: a final message larger than a pipe buffer reaches the caller whole.
mode('long');
r = codex(['refuter', 'x']);
t('AC1 a long final message is not cut short', [r.status, r.out.length], [0, 300001]);

// A failure passes codex's exit and its error through.
mode('fail');
r = codex(['refuter', 'x']);
t('a failed call exits with codex\'s code and names its error', [r.status, /usage limit/.test(r.err), r.out], [1, true, '']);

// DS-1451: the model each call ran, read from codex's own session log, and its login's weekly allowance.
const calls = join(T, 'state', 'codex-review-calls.jsonl');
const lastCall = () => readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
mode('logged');
rmSync(join(T, 'ranmodel'), { force: true });
r = codex(['finder', '--cd', T, 'Read the review brief in b.txt']);
t('DS-1451 AC2 the finder runs on its model and says the model its session log names', [r.status, pair('-m'), /desk-codex: ran gpt-6.2-sol at low\n/.test(r.err)], [0, 'gpt-6.2-sol', true]);
t('DS-1451 AC4 it says the login\'s weekly allowance after the call', /desk-codex: allowance weekly 42% used, resets \d{4}-\d\d-\d\dT/.test(r.err), true);
let call = lastCall();
t('DS-1451 AC2 AC4 the call is logged with its role, checkout, the model named and the model that ran, and the allowance',
  [call.role, call.want, call.ran, call.mismatch, call.answered, call.allowance.used, call.allowance.why], ['finder', 'gpt-6.2-sol', 'gpt-6.2-sol', false, true, 42, null]);
t('DS-1627 AC9 and with the folder it ran in, its session log and that no worker made it', [call.cwd, /^rollout-.*\.jsonl$/.test(call.log), call.worker], [T, true, false]);
r = codex(['refuter', '--cd', T, 'Refute: a.ts:1']);
t('DS-1451 AC2 the refuter runs on its own model, and that is the one logged', [r.status, pair('-m'), lastCall().role, lastCall().ran], [0, 'gpt-6.1-sol', 'refuter', 'gpt-6.1-sol']);
writeFileSync(join(T, 'ranmodel'), 'gpt-other');
r = codex(['finder', '--cd', T, 'x']);
t('DS-1451 AC3 a call whose log names another model has failed, exit 77, saying which and to record the seat as died',
  [r.status, /codex ran gpt-other, not gpt-6.2-sol, the model config §3b Codex review names for the finder: this call failed \(record the seat as died/.test(r.err)], [77, true]);
call = lastCall();
t('DS-1451 AC3 the log marks it a mismatch, with the allowance still read', [call.ran, call.mismatch, call.allowance.used], ['gpt-other', true, 42]);
t('DS-1451 AC3 and the probe record does not stand for it', JSON.parse(readFileSync(record, 'utf8')).ok, false);
t('DS-1856 a mismatch suppresses the answer and quarantines the native login', [r.out, existsSync(join(T, 'codex', '.desk-model-mismatch'))], ['', true]);
t('DS-1856 a quarantined review login starts nothing', [codex(['finder', 'x']).status, existsSync(join(T, 'calls'))], [76, false]);
rmSync(join(T, 'codex', '.desk-model-mismatch'));
const slowUntil = Date.now() + 600_000;
writeFileSync(join(T, 'codex', '.desk-slow-starts'), JSON.stringify({ count: 3, at: Date.now(), until: slowUntil, slug: null }));
r = codex(['finder', 'x']);
t('DS-1936 AC2 a login held after slow starts starts nothing, exit 76, saying when it lifts', [r.status, r.calls, r.err.includes(`waits until ${new Date(slowUntil).toISOString()}`)], [76, 0, true]);
// The hold begins after the login was picked: the fake writes it as the call's own checks run codex.
renameSync(join(T, 'codex', '.desk-slow-starts'), join(T, 'latehold'));
for (const role of ['finder', 'refuter', 'probe']) {
  rmSync(record, { force: true });
  r = codex(role === 'probe' ? [role] : [role, 'x']);
  t(`DS-1936 AC2 a ${role} that meets a hold begun after its login was picked waits too`, [r.status, r.calls, r.err.includes(`waits until ${new Date(slowUntil).toISOString()}`)], [76, 0, true]);
  rmSync(join(T, 'codex', '.desk-slow-starts'));
}
rmSync(join(T, 'latehold'));
rmSync(join(T, 'ranmodel'), { force: true });
// The session logs alone: the login's catalog in the same folder stays.
rmSync(join(T, 'codex', 'sessions'), { recursive: true, force: true });
mode('answer');
r = codex(['refuter', 'x']);
t('DS-1451 a call with no session log is not failed, and says codex reported no model and no reading', [r.status, /ran a model codex did not report/.test(r.err), /allowance no weekly reading/.test(r.err), lastCall().ran], [0, true, true, null]);

// AC5 and AC8: a passing probe under an hour old stands; a failure never does.
mode('probe');
rmSync(record, { force: true });
r = codex(['probe']);
t('with no record the probe runs, once for each configured model', [r.status, r.out, r.calls], [0, 'CODEX_OK\n', 2]);
t('the probe names what each role runs at', /finder gpt-6.2-sol at medium · refuter gpt-6.1-sol at low · timeout 2s/.test(r.err), true);
t('a pass is recorded', JSON.parse(readFileSync(record, 'utf8')).ok, true);
r = codex(['probe']);
t('AC5 a pass under an hour old: no new probe', [r.status, r.out, r.calls], [0, 'CODEX_OK\n', 0]);
writeFileSync(record, JSON.stringify({ ok: true, at: new Date(Date.now() - 61 * 60000).toISOString() }));
t('a pass over an hour old: the probe runs', codex(['probe']).calls, 2);
writeFileSync(record, JSON.stringify({ ok: false, at: new Date().toISOString() }));
r = codex(['probe']);
t('AC8 a failure under an hour old: the probe runs', [r.status, r.calls], [0, 2]);
mode('fail');
codex(['refuter', 'x']);
t('a failed call clears the pass', JSON.parse(readFileSync(record, 'utf8')).ok, false);
mode('probe');
t('so the next probe runs', codex(['probe']).calls, 2);
const pass = JSON.parse(readFileSync(record, 'utf8'));
writeFileSync(record, JSON.stringify({ ...pass, models: 'finder=other refuter=gpt-6.1-sol' }));
t('DS-1474 a pass on other models does not stand for the row\'s', codex(['probe']).calls, 2);

// AC7: with the lever off nothing runs through here.
r = codex(['probe'], { cfg: OFF });
t('AC7 lever off: refused, and codex is not run', [r.status, r.calls, /codex lever is off/.test(r.err)], [3, 0, true]);
t('a flag in the role\'s place is refused', codex(['-m', 'x', 'finder', 'y']).status, 2);
t('a second prompt is refused rather than passed on', codex(['finder', 'a', '--model', 'b']).status, 2);

// DS-857 AC5: with the lever off, a finder or refuter call runs through codex-exec's review form,
// which is read-only at ~/.codex/config.toml's model and ends a hung call at the row's timeout.
const EXEC = join(root, 'desk', 'bin', 'codex-exec.mjs');
const OFF_TIMED = config('off-timed', '`none`', '| Codex review | `none` | `timeout=2` |');
const review = (args) => {
  const start = Date.now();
  const x = spawnSync('node', [EXEC, 'review', ...args], { env: env(OFF_TIMED), encoding: 'utf8', timeout: 30000, input: 'typed\n' });
  return { status: x.status, out: x.stdout, err: x.stderr, secs: (Date.now() - start) / 1000 };
};
mode('answer');
r = review(['--cd', T, 'Refute this finding: a.ts:1 drops the error']);
t('DS-857 AC5 the review form prints the final message alone', [r.status, r.out], [0, 'FINAL ANSWER\nsecond line\n']);
t('DS-857 AC5 it is a read-only exec with an explicit verified native model, --cd passed on', [argv().filter((arg) => ['exec', '--sandbox', 'read-only', '--skip-git-repo-check'].includes(arg)), argv().includes('-m'), argv().includes('-c'), pair('--cd'), argv().slice(-2)],
  [['exec', '--sandbox', 'read-only', '--skip-git-repo-check'], true, true, T, ['--', 'Refute this finding: a.ts:1 drops the error']]);
mode('hang');
r = review(['x']);
t('DS-857 AC5 a hung lever-off call is ended at the timeout, exit 124, saying timed out', [r.status, r.secs < 10, /timed out after 2s/.test(r.err), r.out], [124, true, true, '']);
t('DS-857 AC5 codex and its children are gone', [alive(join(T, 'pid')), alive(join(T, 'sleep'))], [false, false]);
t('DS-857 the review form takes no codex flag', [review(['-m', 'x', 'y']).status, review(['a', '--model', 'b']).status], [2, 2]);
mode('logged');
r = review(['--cd', T, 'x']);
t('DS-1451 AC4 with the lever off a review call says and logs its weekly allowance too', [r.status, /codex-exec: allowance weekly 42% used/.test(r.err), lastCall().role, lastCall().allowance.used], [0, true, 'review', 42]);
writeFileSync(join(T, 'ranmodel'), 'gpt-other');
r = review(['--cd', T, 'lever-off mismatch']);
t('DS-1856 lever-off review suppresses an unexpected model and quarantines the login',
  [r.status, r.out, lastCall().want, lastCall().mismatch, lastCall().answered, existsSync(join(T, 'codex', '.desk-model-mismatch'))],
  [77, '', 'gpt-5.6-sol', true, false, true]);
rmSync(join(T, 'ranmodel'));
rmSync(join(T, 'codex', '.desk-model-mismatch'));

// DS-1935: a codex CLI that lacks a flag desk passes runs no review call, lever on or off, and says why.
{
  const calls = () => existsSync(join(T, 'calls'));
  const faultLine = (tool, version, flag) => `${tool}: config fault: this host's codex-cli ${version} does not accept ${flag}, which desk passes on its codex calls, so none ran; upgrade it with: codex update\n`;
  mode('probe');
  t('DS-1935 AC3 a CLI listing every flag runs the review, and is recorded with none missing',
    [codex(['probe']).out, JSON.parse(readFileSync(codexCliFile(undefined, join(T, 'desk')), 'utf8')).flags_missing], ['CODEX_OK\n', []]);
  cliAt('0.150.1', ['--no-subagents']);
  for (const args of [['probe'], ['finder', 'x'], ['refuter', 'x']]) {
    r = codex(args);
    t(`DS-1935 AC2 ${args[0]}: exit 78, codex not called, the version, flag and upgrade named`, [r.status, r.out, r.calls, r.err], [78, '', 0, faultLine('desk-codex', '0.150.1', '--no-subagents')]);
  }
  rmSync(join(T, 'calls'), { force: true });
  r = review(['x']);
  t('DS-1935 AC2 the lever-off review form does the same', [r.status, r.out, calls(), r.err], [78, '', false, faultLine('codex-exec', '0.150.1', '--no-subagents')]);
  cliAt('0.151.0', ['--no-subagents', '--cd']);
  t('DS-1935 an upgrade that still lacks a flag stays ineligible, named at its own version', review(['x']).err, faultLine('codex-exec', '0.151.0', '--no-subagents, --cd'));
  cliAt('0.180.0');
  t('DS-1935 AC3 one that lacks none runs again, with nothing to clear', [review(['x']).status, calls()], [0, true]);
  writeFileSync(join(T, 'help'), 'no help here\n');
  t('DS-1935 help that cannot be read is no fault: the call runs', review(['x']).status, 0);
  cliAt('0.180.1');
}

// Codex refusing its arguments is reported whole, its `error:` line first, not by the usage it ends with.
{
  const whole = "error: unexpected argument '--bogus-flag' found | tip: to pass '--bogus-flag' as a value, use '-- --bogus-flag' | Usage: codex exec [OPTIONS] [PROMPT] | codex exec [OPTIONS] <COMMAND> [ARGS] | For more information, try '--help'.";
  mode('usage');
  r = review(['x']);
  t('DS-1944 the review form prints codex\'s full argument error', [r.status, r.out, r.err.includes(`codex-exec: codex exited 2: ${whole}\n`)], [2, '', true]);
  r = codex(['refuter', 'x']);
  t('DS-1944 so does desk-codex', [r.status, r.err.includes(`: ${whole}\n`)], [2, true]);
  t('DS-1944 and a coding run\'s verdict', codexVerdict({ code: 2, timedOut: false, tail: `model: m\n${USAGE_ERROR}` }, 9).why, `codex exited 2: ${whole}`);
  t('DS-1944 any other failure keeps its last lines, whatever a tool printed above them', errorText('error: from a tool\na\nb\n\nstream lost\n', 2), 'b | stream lost');
  t('DS-1944 no output is said', errorText('\n', 3), 'no error text');
}

// DS-1279: a Claude or OpenCode Go reviewer's call command lines (codex-exec.mjs claudeReviewCall). A fake
// claude, and a fake node standing in for worker-endpoint.mjs's, record their argv and answer as claude -p
// --output-format json does.
const recorder = (name, ran = 'claude-opus-9-1') => {
  const p = join(T, 'bin', name);
  writeFileSync(p, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${T}/${name}-argv"\nprintf '%s' "$PWD" > "${T}/${name}-cwd"\necho '{"type":"result","is_error":false,"result":"FINDINGS","modelUsage":{"${ran}":{}}}'\n`);
  chmodSync(p, 0o755);
  return p;
};
const fakeClaude = recorder('fake-claude');
let c = await claudeReviewCall({ prompt: 'Find bugs in the diff', cd: repo, model: 'opus', effort: 'medium', timeout: 5, bin: fakeClaude });
t('DS-1279 the legacy Claude review arguments still restrict tools and settings',
  claudeArgs({ prompt: 'Find bugs in the diff', model: 'opus', effort: 'medium' }),
  ['-p', '--output-format', 'json', '--tools', 'Read,Grep,Glob', '--allowedTools', 'Read,Grep,Glob', '--permission-mode', 'dontAsk', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence', '--model', 'opus', '--effort', 'medium', '--', 'Find bugs in the diff']);
const fixedArgs = readFileSync(join(T, 'fake-claude-argv'), 'utf8').trim().split('\n');
t('DS-1856 a Claude reviewer asks for the newest Opus', [c.code, c.message, fixedArgs[fixedArgs.indexOf('--model') + 1]], [0, 'FINDINGS', 'opus']);
t('DS-1856 the reviewer keeps only approved model families', JSON.parse(fixedArgs[fixedArgs.indexOf('--settings') + 1]).availableModels, ['opus', 'sonnet', 'haiku']);
c = await claudeReviewCall({ prompt: 'x', cd: repo, model: 'opus', timeout: 5, bin: recorder('fake-fable', 'claude-fable-9') });
t('DS-1907 a review Claude says ran on Fable is refused; the one above ran on an Opus desk has never seen', [c.code, c.message, c.mismatch], [77, '', 'ran claude-fable-9, not opus']);
const fakeNode = recorder('fake-node', 'kimi-k3.1-pro');
const keyDeny = ['Read(//keys/go7.key)', 'Read(//keys/go7.key/**)'];
c = await claudeReviewCall({ prompt: 'Refute: a.ts:1', cd: repo, model: 'opus', effort: 'low', deny: keyDeny, timeout: 5, bin: 'claude', node: fakeNode, go: { keyFile: '/keys/go7.key', model: 'opencode-go/kimi-k3.1-pro' } });
const goArgs = readFileSync(join(T, 'fake-node-argv'), 'utf8').trim().split('\n');
t('DS-1856 a Go reviewer calls the guarded endpoint on its own model', [c.code, c.message, goArgs[goArgs.indexOf('--model') + 1]], [0, 'FINDINGS', 'opencode-go/kimi-k3.1-pro']);
t('DS-1279 key denies remain in the legacy argument builder', JSON.parse(claudeArgs({ prompt: 'x', deny: keyDeny }).find((arg) => arg.startsWith('{'))), { permissions: { deny: keyDeny } });

finish('desk-codex');
