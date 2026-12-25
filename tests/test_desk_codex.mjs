// suite: desk-codex (codex review calls: final message only, timed out, no stdin, model and effort per role)
// layer: L2
// budget: 45 DS-1930 (35 CPU s at p90 over 40 CI runs, 2026-12-24)
// covers: desk/bin/desk-codex.mjs desk/bin/codex-exec.mjs desk/bin/codex-catalog.mjs
// A fake codex on PATH records its argv and behaves as $T/mode says: answer (progress, then a final
// message), hang, read stdin, or fail. Scratch config and state only.
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync, renameSync, rmSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCodexReview, parseCodexRiskyPaths } from '../desk/bin/desk-env.mjs';
import { finderRun } from '../desk/bin/codex-exec.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(root, 'desk', 'bin', 'desk-codex.mjs');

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

const T = scratch('desk-codex-');
for (const d of ['bin', 'state', 'codex']) mkdirSync(join(T, d), { recursive: true });
// The Codex login's model catalog: the recorded one (tests/fixtures/codex_models_cache.json), or its
// shape listing `slugs`, in that order; null takes it away.
const RECORDED = readFileSync(join(root, 'tests', 'fixtures', 'codex_models_cache.json'), 'utf8');
const CATALOG = join(T, 'codex', 'models_cache.json');
writeFileSync(join(T, 'codex', 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
writeFileSync(join(T, 'codex', 'config.toml'), 'model = "gpt-5.6-sol"\n');
const catalog = (slugs) => {
  if (slugs === null) return rmSync(CATALOG, { force: true });
  const j = JSON.parse(RECORDED);
  writeFileSync(CATALOG, slugs === 'recorded' ? RECORDED : JSON.stringify({ ...j, models: slugs.map((slug, i) => ({ ...j.models[0], slug, priority: i + 1 })) }));
};
// Every model the probes below name, so the catalog check passes them on to codex (DS-1474's cases).
catalog(['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-6.1-astra', 'gpt-6.1-terra']);
const fake = join(T, 'bin', 'codex');
writeFileSync(fake, `#!/usr/bin/env bash
if [ "$1 $2" = "mcp list" ]; then [ -f "${T}/latehold" ] && cp "${T}/latehold" "$CODEX_HOME/.desk-slow-starts"; echo '[]'; exit 0; fi
m="$(printf '%s\\n' "$@" | grep -A1 -x -- -m | tail -1)"
echo "provider: openai" >&2
echo "model: $m" >&2
printf '%s\\n' "$@" > "${T}/argv"
echo x >> "${T}/calls"
out=""; prev=""
for a in "$@"; do [ "$prev" = --output-last-message ] && out="$a"; prev="$a"; done
case "$(cat "${T}/mode")" in
  answer) echo "progress: reading files"; echo "tokens used: 42" >&2; printf 'FINAL ANSWER\\nsecond line\\n' > "$out" ;;
  probe) echo "progress"; echo CODEX_OK > "$out" ;;
  hang) echo $$ > "${T}/pid"; sleep 30 & echo $! > "${T}/sleep"; wait ;;
  stubborn) ( trap '' TERM; exec sleep 30 ) </dev/null >/dev/null 2>&1 & echo $! > "${T}/stubborn"; wait ;;
  long) head -c 300000 /dev/zero | tr '\\0' a > "$out" ;;
  stdin) if IFS= read -r line; then echo "STDIN:$line" > "$out"; else echo "NO STDIN" > "$out"; fi ;;
  fail) echo "You've hit your usage limit." >&2; exit 1 ;;
  logged) wd="$PWD"; m=""; prev=""
    for a in "$@"; do [ "$prev" = --cd ] && wd="$a"; [ "$prev" = -m ] && m="$a"; prev="$a"; done
    [ -s "${T}/ranmodel" ] && m="$(cat "${T}/ranmodel")"
    d="$CODEX_HOME/sessions/2026/12/09"; mkdir -p "$d"; now="$(date +%s)"
    printf '{"type":"session_meta","payload":{"cwd":"%s"}}\\n{"type":"turn_context","payload":{"model":"%s","effort":"low"}}\\n{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"%s"}]}}\\n{"timestamp":"%s","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":12,"window_minutes":300,"resets_at":%s},"secondary":{"used_percent":42,"window_minutes":10080,"resets_at":%s},"plan_type":"pro"}}}\\n' "$wd" "$m" "$prev" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$((now + 3600))" "$((now + 86400))" > "$d/rollout-$$-$RANDOM.jsonl"
    printf 'FINAL ANSWER\\n' > "$out" ;;
  notfound) echo "ERROR: unexpected status 404 Not Found: model not found: $(printf '%s\n' "$@" | grep -A1 -x -- -m | tail -1)" >&2; exit 1 ;;
  catalog) echo "error: The model is not in catalog for this account" >&2; exit 1 ;;
  notaccessible) echo "ERROR: The model $(printf '%s\n' "$@" | grep -A1 -x -- -m | tail -1) is not accessible" >&2; exit 1 ;;
  refuse) m="$(printf '%s\n' "$@" | grep -A1 -x -- -m | tail -1)"; echo "$m" >> "${T}/models"
    if grep -qx -- "$m" "${T}/refuse"; then echo "ERROR: model not found: $m" >&2; exit 1; fi; echo CODEX_OK > "$out" ;;
esac
`);
chmodSync(fake, 0o755);
const mode = (m) => writeFileSync(join(T, 'mode'), m);
const config = (name, levers, row = '') => {
  const p = join(T, `${name}.md`);
  writeFileSync(p, `## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`codex-review\` | Cross-vendor refutation | \`yes\` | \`yes\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | ${levers} |
${row}
`);
  return p;
};
const ON = config('on', '`codex`', '| Codex review | `none` | `finder=gpt-6.2-sol:medium refuter=gpt-6.1-sol:low timeout=2` |');
const OFF = config('off', '`none`');
const env = (cfg) => {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete e[k];
  // No subscriptions file, whatever this computer has: the call keeps the caller's environment
  // (test_codex_login.mjs covers the subscriptions).
  return { ...e, PATH: `${join(T, 'bin')}:${process.env.PATH}`, DESK_CONFIG: cfg, DESK_AUTOPILOT_STATE: join(T, 'state'),
    DESK_SUBSCRIPTIONS: join(T, 'no-subscriptions.md'), CODEX_HOME: join(T, 'codex') };
};
const codex = (args, { cfg = ON, input } = {}) => {
  rmSync(join(T, 'calls'), { force: true });
  const start = Date.now();
  const r = spawnSync('node', [SCRIPT, ...args], { env: env(cfg), encoding: 'utf8', timeout: 30000, ...(input == null ? {} : { input }) });
  const calls = existsSync(join(T, 'calls')) ? readFileSync(join(T, 'calls'), 'utf8').trim().split('\n').length : 0;
  return { status: r.status, out: r.stdout, err: r.stderr, secs: (Date.now() - start) / 1000, calls };
};
const argv = () => readFileSync(join(T, 'argv'), 'utf8').trim().split('\n');
const record = join(T, 'state', 'codex-probe.json');
const alive = (pidFile) => { try { process.kill(Number(readFileSync(pidFile, 'utf8')), 0); return true; } catch { return false; } };

// AC1: what is read is the final message, and nothing else.
mode('answer');
let r = codex(['refuter', 'Refute this finding: a.ts:1 drops the error']);
t('AC1 stdout is the final message alone, with no progress or log line', [r.status, r.out], [0, 'FINAL ANSWER\nsecond line\n']);
t('AC1 and nothing of codex on stderr', /progress|tokens used/.test(r.err), false);
t('every call is a read-only exec that skips the git check', argv().filter((arg) => ['exec', '--sandbox', 'read-only', '--skip-git-repo-check'].includes(arg)), ['exec', '--sandbox', 'read-only', '--skip-git-repo-check']);
t('the prompt is passed after --, as one argument', argv().slice(-2), ['--', 'Refute this finding: a.ts:1 drops the error']);

// AC4: each role at the model and effort the row names.
const pair = (flag) => flag === '-c' ? argv().find((arg) => arg.startsWith('model_reasoning_effort=')) : argv()[argv().indexOf(flag) + 1];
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

// DS-1474, DS-1664: a configured model the subscription will not serve is recorded and its role runs
// again at its fallback; only with no fallback left is it a configuration fault, named with its role
// and the setting, never a plain failure the review reads as codex unusable.
const fault = (role, model) => new RegExp(`config fault: config §3b Codex review \\(codex-models\\) ${role} model ${model} is not servable`);
const fellBack = (role, model, to) => new RegExp(`model fallback: config §3b Codex review \\(codex-models\\) ${role} model ${model} is not servable on .*, so the ${role} runs at ${to};`);
const probeRecord = () => JSON.parse(readFileSync(record, 'utf8'));
const refusedOf = (role) => (probeRecord().refused ?? []).filter((x) => x.role === role).map((x) => x.model);
mode('notfound');
rmSync(record, { force: true });
r = codex(['probe']);
t('DS-1474 AC1 AC6 a probe answered model not found for every model exits 78, printing no CODEX_OK', [r.status, r.out], [78, '']);
t('DS-1664 AC2 having tried each model the catalog lists, one call each', r.calls, 5);
t('DS-1474 AC2 it names the setting and each role whose model was refused', [fault('finder', 'gpt-6.2-sol').test(r.err), fault('refuter', 'gpt-6.1-sol').test(r.err)], [true, true]);
t('DS-1474 the refusal is recorded as a fault, with each model', [probeRecord().ok, probeRecord().fault, refusedOf('finder'), refusedOf('refuter')], [false, true, ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-6.1-astra', 'gpt-6.1-terra'], ['gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-6.1-astra', 'gpt-6.1-terra']]);
r = codex(['settings']);
t('DS-1474 AC3 settings shows the models not servable', [r.status, r.out], [0, 'finder=gpt-6.2-sol:medium refuter=gpt-6.1-sol:low timeout=2 unservable=finder:gpt-6.2-sol,refuter:gpt-6.1-sol\n']);
t('DS-1474 AC3 and says each as a configuration fault', fault('finder', 'gpt-6.2-sol').test(r.err), true);
const FIXED = config('fixed', '`codex`', '| Codex review | `none` | `finder=gpt-6.2-terra:medium refuter=gpt-6.1-sol:low timeout=2` |');
t('DS-1474 AC3 a role whose model has changed since is not shown', codex(['settings'], { cfg: FIXED }).out, 'finder=gpt-6.2-terra:medium refuter=gpt-6.1-sol:low timeout=2 unservable=refuter:gpt-6.1-sol\n');
mode('catalog');
r = codex(['probe']);
t('DS-1474 AC1 AC6 a probe answered not in catalog is the same fault', [r.status, r.out, fault('refuter', 'gpt-6.1-sol').test(r.err)], [78, '', true]);
mode('notaccessible');
rmSync(record, { force: true });
r = codex(['probe']);
t('DS-1535 AC1 a probe answered model not accessible is the same fault, for each role', [r.status, r.out, fault('finder', 'gpt-6.2-sol').test(r.err), fault('refuter', 'gpt-6.1-sol').test(r.err)], [78, '', true, true]);
t('DS-1535 AC1 and the model is recorded as refused', [refusedOf('finder').includes('gpt-6.2-sol'), refusedOf('refuter').includes('gpt-6.1-sol')], [true, true]);
const { modelRefusal } = await import('../desk/bin/codex-catalog.mjs');
const REFUSALS = ['ERROR: unexpected status 404 Not Found: model not found: gpt-x', 'Error: model_not_found', 'error: The model is not in catalog for this account', 'The model gpt-x is not accessible', 'error code: model-not-accessible', '{"code":"model_not_accessible"}'];
t('DS-1535 AC2 every refusal form, old and new, is a refusal', REFUSALS.map(modelRefusal), REFUSALS.map(() => true));
t('DS-1535 AC2 a "not accessible" naming no model is no refusal', [modelRefusal('gh: Resource not accessible by integration (HTTP 403)'), modelRefusal('The workspace is not accessible'), modelRefusal(undefined)], [false, false, false]);
mode('catalog');
const SAME = config('same', '`codex`', '| Codex review | `none` | `finder=gpt-6.1-astra:medium refuter=gpt-6.1-astra:low timeout=2` |');
rmSync(record, { force: true });
r = codex(['probe'], { cfg: SAME });
t('DS-1474 AC2 one model for both roles: one call a model, both roles named', [r.status, r.calls, fault('finder', 'gpt-6.1-astra').test(r.err), fault('refuter', 'gpt-6.1-astra').test(r.err)], [78, 5, true, true]);
rmSync(record, { force: true });
mode('catalog');
r = codex(['refuter', 'x']);
t('DS-1474 AC4 a refuter call answered not in catalog for every model exits 78 naming the refuter', [r.status, r.out, fault('refuter', 'gpt-6.1-sol').test(r.err), fault('finder', 'gpt-6.2-sol').test(r.err)], [78, '', true, false]);

// DS-1664: a refused model falls back, the other role's model first, and the review runs cross-vendor on it.
const refuse = (...models) => { writeFileSync(join(T, 'refuse'), models.map((m) => `${m}\n`).join('')); rmSync(join(T, 'models'), { force: true }); };
const tried = () => (existsSync(join(T, 'models')) ? readFileSync(join(T, 'models'), 'utf8').trim().split('\n') : []);
mode('refuse');
refuse('gpt-6.2-sol');
rmSync(record, { force: true });
r = codex(['probe']);
t('DS-1664 AC2 AC4 the finder\'s model refused: the probe runs it again at the refuter\'s model and passes', [r.status, r.out, tried()], [0, 'CODEX_OK\n', ['gpt-6.2-sol', 'gpt-6.1-sol']]);
t('DS-1664 AC1 AC4 saying which model of which role fell back, and to what', [fellBack('finder', 'gpt-6.2-sol', 'gpt-6.1-sol').test(r.err), /config fault/.test(r.err), /finder gpt-6.1-sol at medium · refuter gpt-6.1-sol at low/.test(r.err)], [true, false, true]);
t('DS-1664 the pass is recorded on the fallback, with the refusal', [probeRecord().ok, probeRecord().models, probeRecord().refused, probeRecord().fault], [true, 'finder=gpt-6.1-sol refuter=gpt-6.1-sol', [{ role: 'finder', model: 'gpt-6.2-sol' }], undefined]);
r = codex(['settings']);
t('DS-1664 AC2 settings prints the fallback the finder runs at, and the model it could not serve', [r.out, fellBack('finder', 'gpt-6.2-sol', 'gpt-6.1-sol').test(r.err), /config fault/.test(r.err)], ['finder=gpt-6.1-sol:medium refuter=gpt-6.1-sol:low timeout=2 unservable=finder:gpt-6.2-sol\n', true, false]);
refuse('gpt-6.2-sol');
r = codex(['finder', 'x']);
t('DS-1664 AC2 a finder call starts on the fallback, never calling the refused model', [r.status, r.out, tried()], [0, 'CODEX_OK\n', ['gpt-6.1-sol']]);
r = codex(['probe']);
t('DS-1664 and the pass on the fallback stands for the next probe within the hour', [r.status, r.out, r.calls], [0, 'CODEX_OK\n', 0]);
r = codex(['refuter', 'x']);
t('DS-1474 AC3 a refuter answer does not clear the finder\'s refusal from settings', [r.status, codex(['settings']).out], [0, 'finder=gpt-6.1-sol:medium refuter=gpt-6.1-sol:low timeout=2 unservable=finder:gpt-6.2-sol\n']);
refuse('gpt-6.2-sol', 'gpt-6.1-sol');
rmSync(record, { force: true });
r = codex(['probe']);
t('DS-1664 AC2 with the other role\'s model refused too, both run at the catalog\'s first it serves', [r.status, r.out, tried(), fellBack('finder', 'gpt-6.1-sol', 'gpt-5.6-sol').test(r.err) || fellBack('finder', 'gpt-6.2-sol', 'gpt-5.6-sol').test(r.err), fellBack('refuter', 'gpt-6.1-sol', 'gpt-5.6-sol').test(r.err)], [0, 'CODEX_OK\n', ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-5.6-sol'], true, true]);
refuse('gpt-6.2-sol');
rmSync(record, { force: true });
r = codex(['finder', 'x']);
t('DS-1664 AC2 a finder call codex refuses with no probe behind it runs again at its fallback', [r.status, r.out, tried(), fellBack('finder', 'gpt-6.2-sol', 'gpt-6.1-sol').test(r.err)], [0, 'CODEX_OK\n', ['gpt-6.2-sol', 'gpt-6.1-sol'], true]);
t('DS-1664 and records the refusal for the calls after it', refusedOf('finder'), ['gpt-6.2-sol']);
refuse();
writeFileSync(record, JSON.stringify({ ...probeRecord(), ok: true, models: 'finder=gpt-6.1-sol refuter=gpt-6.1-sol', at: new Date(Date.now() - 61 * 60000).toISOString() }));
r = codex(['probe']);
t('DS-1664 a probe over an hour later tries the row\'s own models again', [r.status, tried()], [0, ['gpt-6.2-sol', 'gpt-6.1-sol']]);
t('DS-1474 AC3 and once they pass, settings shows nothing unservable', codex(['settings']).out, 'finder=gpt-6.2-sol:medium refuter=gpt-6.1-sol:low timeout=2\n');
rmSync(record, { force: true });
mode('probe');
codex(['refuter', 'x']);
t('DS-1474 a refuter answer with no probe of this row is no probe pass', codex(['probe']).calls, 2);
mode('fail');
r = codex(['refuter', 'x']);
t('DS-1474 a usage limit is no configuration fault', [r.status, /config fault|model fallback/.test(r.err)], [1, false]);

// AC7: with the lever off nothing runs through here.
r = codex(['probe'], { cfg: OFF });
t('AC7 lever off: refused, and codex is not run', [r.status, r.calls, /codex lever is off/.test(r.err)], [3, 0, true]);
t('a flag in the role\'s place is refused', codex(['-m', 'x', 'finder', 'y']).status, 2);
t('a second prompt is refused rather than passed on', codex(['finder', 'a', '--model', 'b']).status, 2);

// DS-1481: every configured model is checked against the Codex login's catalog before any call.
const { readCatalog, notListed, fallbackModel, REVIEW_ROW } = await import('../desk/bin/codex-catalog.mjs');
catalog('recorded');
const rec = readCatalog({ CODEX_HOME: join(T, 'codex') });
t('DS-1481 the recorded catalog reads as its models, in priority order', rec.models, ['gpt-reserve', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'codex-auto-review']);
t('DS-1481 a model it lists, and no model, pass', [notListed(rec, 'gpt-5.6-sol', 'x'), notListed(rec, null, 'x')], [null, null]);
const row = (finder, refuter) => ({ finder: { model: finder }, refuter: { model: refuter } });
t('DS-1664 the fallback is the other role\'s model where the catalog lists it, else the catalog\'s first, else none',
  [fallbackModel(rec, row('gpt-x', 'gpt-5.6-luna'), 'finder'), fallbackModel(rec, row('gpt-x', null), 'finder'), fallbackModel(rec, row('gpt-x', 'gpt-y'), 'refuter'),
    fallbackModel(rec, row('gpt-x', 'gpt-5.6-luna'), 'finder', (m) => m !== 'codex-auto-review'), fallbackModel(rec, row('gpt-x', 'gpt-y'), 'finder', () => true)],
  ['gpt-5.6-luna', 'gpt-reserve', 'gpt-reserve', 'codex-auto-review', null]);
const TEMPLATE = config('template', '`codex`', '| Codex review | `none` | `finder=gpt-6.1-sol:medium refuter=gpt-6.1-sol:low timeout=2` |');
mode('probe');
rmSync(record, { force: true });
r = codex(['probe'], { cfg: TEMPLATE });
const UNLISTED = 'model fallback: config §3b Codex review (codex-models) finder model gpt-6.1-sol is not in this Codex login\'s catalog';
const OFFERS = 'which offers gpt-reserve, gpt-5.6-sol, gpt-5.6-terra, gpt-5.6-luna, codex-auto-review';
t('DS-1664 AC2 a probe on a model the catalog omits runs at the catalog\'s first instead, and passes', [r.status, r.calls, r.out, pair('-m')], [0, 1, 'CODEX_OK\n', 'gpt-5.6-sol']);
t('DS-1481 AC1 DS-1664 AC1 naming the row, each role, the model, the models the login offers and the fallback', [r.err.includes(`${UNLISTED} (${CATALOG}), ${OFFERS}, so the finder runs at gpt-5.6-sol`), r.err.includes('refuter model gpt-6.1-sol'), /config fault/.test(r.err)], [true, true, false]);
mode('answer');
r = codex(['finder', 'x'], { cfg: TEMPLATE });
t('DS-1481 AC1 so does a finder call, naming only its own role', [r.status, pair('-m'), r.err.includes(UNLISTED), r.err.includes('refuter model')], [0, 'gpt-5.6-sol', true, false]);
const PARTIAL = config('partial', '`codex`', '| Codex review | `none` | `finder=gpt-6.1-sol:medium refuter=gpt-5.6-terra:low timeout=2` |');
r = codex(['finder', 'x'], { cfg: PARTIAL });
t('DS-1664 AC2 a role the catalog omits runs at the other role\'s model where the catalog lists it', [r.status, pair('-m'), pair('-c')], [0, 'gpt-5.6-terra', 'model_reasoning_effort="medium"']);
t('DS-1664 AC2 and settings prints it', codex(['settings'], { cfg: PARTIAL }).out, 'finder=gpt-5.6-terra:medium refuter=gpt-5.6-terra:low timeout=2\n');
const LISTED = config('listed', '`codex`', '| Codex review | `none` | `finder=gpt-5.6-sol:medium refuter=default:low timeout=2` |');
r = codex(['refuter', 'x'], { cfg: LISTED });
t('DS-1481 AC2 a model the catalog lists runs; default pins the verified login model, at the role\'s effort', [r.status, argv().includes('-m'), pair('-c')], [0, true, 'model_reasoning_effort="low"']);
r = codex(['finder', 'x'], { cfg: LISTED });
t('DS-1481 AC2 the listed model is passed on', [r.status, pair('-m')], [0, 'gpt-5.6-sol']);
t('DS-1481 settings prints the verified default model for a role with no model', codex(['settings'], { cfg: LISTED }).out, 'finder=gpt-5.6-sol:medium refuter=gpt-5.6-sol:low timeout=2\n');
catalog(null);
r = codex(['finder', 'x'], { cfg: TEMPLATE });
t('DS-1481 AC3 with the catalog unreadable the seat refuses to start', [r.status, r.calls], [78, 0]);
t('DS-1481 AC3 and says the catalog is unreadable', /model catalog .*models_cache\.json is unreadable \(not found\)/.test(r.err), true);
t('DS-1481 AC3 settings also refuses an unreadable catalog', codex(['settings'], { cfg: TEMPLATE }).status, 78);
writeFileSync(CATALOG, '{"models": []}');
t('DS-1481 AC3 a catalog listing no model is unreadable too', /unreadable \(it lists no models\)/.test(codex(['refuter', 'x'], { cfg: TEMPLATE }).err), true);
mode('notfound');
rmSync(record, { force: true });
r = codex(['probe'], { cfg: TEMPLATE });
t('DS-1664 with the catalog unreadable the probe exits 78 before running any model', [r.status, r.out, r.calls], [78, '', 0]);
catalog('recorded');
const CAT = join(root, 'desk', 'bin', 'codex-catalog.mjs');
const catCli = (args, cfg = TEMPLATE) => spawnSync('node', [CAT, ...args], { env: env(cfg), encoding: 'utf8', timeout: 30000 });
r = catCli(['check']);
t('DS-1481 AC1 the preflight check fails a model the catalog omits, exit 78, one line per role', [r.status, r.stdout.split('\n').filter(Boolean).map((l) => l.startsWith(`  CODEXCAT ${'FA'}IL     (${REVIEW_ROW.slice(0, 6)}`))], [78, [true, true]]);
r = catCli(['check'], LISTED);
t('DS-1481 AC2 and passes models it lists', [r.status, r.stdout], [0, '  CODEXCAT ok       (finder gpt-5.6-sol, refuter default)\n']);
catalog(null);
r = catCli(['check']);
t('DS-1481 AC3 an unreadable catalog is a configuration fault', [r.status, /CODEXCAT FAIL .*unreadable.*review held/.test(r.stdout)], [78, true]);
catalog('recorded');
t('DS-1481 AC5 default prints the catalog\'s first qualified native model by priority, for /desk-setup', catCli(['default']).stdout, 'gpt-5.6-sol\n');
catalog(null);
t('DS-1481 AC5 and nothing where the catalog is unreadable', [catCli(['default']).status, catCli(['default']).stdout], [0, '']);
catalog(['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-5.6-sol']);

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
r = review(['x']);
t('DS-1933 a blocked login says what blocked it, and is not recorded as a policy refusal', [r.status, r.err.includes('codex did not start: codex-holds.mjs refused the Codex call: a call on this login reported another model'), existsSync(join(T, 'state', 'codex-policy-refusal.json'))], [127, true, false]);
rmSync(join(T, 'codex', '.desk-model-mismatch'));

// DS-1933: a worker's review on PR #2924 was refused though DS-1913 had cleared its model variables: the
// login's config.toml held the settings the Codex app writes, and the refusal said none of it. The review
// call runs here as a worker makes it: spawn-worker.sh's mark, the model variables claude-policy.mjs sets
// on every worker, the app's settings in the login and a hooks file in the repo.
{
  const { fixedClaude } = await import('../desk/bin/claude-policy.mjs');
  const { readRefusal } = await import('../desk/bin/codex-refusals.mjs');
  const { codexRefusedItems } = await import('../desk/bin/needs-you-logins.mjs');
  const toml = join(T, 'codex', 'config.toml');
  const APP = 'model = "gpt-5.6-sol"\nservice_tier = "default"\n[notice.model_migrations]\n"gpt-5.4" = "gpt-5.5"\n[features]\njs_repl = false\n[shell_environment_policy.set]\nNODE_REPL_TRUSTED_BROWSER_CLIENT_SHA256S = "abc"\n[hooks.state."/r/.codex/hooks.json:session_start:0:0"]\ntrusted_hash = "sha256:abc"\n';
  const workerEnv = { ...fixedClaude(['-p', 'work the ticket', '--model', 'opus'], env(OFF_TIMED)).env, DESK_AUTOPILOT_WORKER: '1' };
  const asWorker = (script, args, extra = {}) => {
    rmSync(join(T, 'calls'), { force: true });
    const x = spawnSync('node', [script, ...args], { env: { ...workerEnv, ...extra }, encoding: 'utf8', timeout: 30000 });
    return { status: x.status, out: x.stdout, err: x.stderr, ran: existsSync(join(T, 'calls')) };
  };
  const PROMPT = 'Refute SECRET-PROMPT';
  const seat = (extra) => asWorker(EXEC, ['review', '--cd', repo, PROMPT], extra);
  const state = join(T, 'state');
  const items = () => codexRefusedItems([{ slug: 'acme__widgets', batch: 'b1', stateDir: join(state, 'batches', 'b1'), q: {} }, { slug: 'acme__widgets', batch: null, stateDir: state, q: {} }, { slug: 'acme__other', batch: null, stateDir: join(T, 'other'), q: {} }]);
  mode('answer');
  writeFileSync(toml, APP);
  mkdirSync(join(repo, '.codex'), { recursive: true });
  writeFileSync(join(repo, '.codex', 'hooks.json'), '{"hooks":{}}');
  r = seat();
  t('DS-1933 AC1 AC3 a worker\'s review reaches Codex beside the settings the Codex app writes and a repo\'s own hooks file',
    [!!workerEnv.ANTHROPIC_DEFAULT_FABLE_MODEL, !!workerEnv.CLAUDE_CODE_SUBAGENT_MODEL, r.status, r.out], [true, true, 0, 'FINAL ANSWER\nsecond line\n']);

  writeFileSync(toml, APP.replace('js_repl = false', 'js_repl = false\nshell_tool = "SECRET-VALUE"'));
  r = seat();
  const line = r.err.split('\n').find((l) => l.startsWith('codex-exec: config fault: ')) ?? '';
  t('DS-1933 AC2 a refusal names the policy file, the setting, the file it is in and the call\'s arguments, exit 78, with codex not started',
    [r.status, r.out, r.ran, line], [78, '', false, "codex-exec: config fault: native-worker-config.py refused the Codex call: custom feature policy (shell_tool) in the login's config.toml; arguments: exec --sandbox read-only --skip-git-repo-check --cd … --output-last-message …"]);
  t('DS-1933 AC2 and no setting\'s value, prompt or path of this computer', /SECRET/.test(r.err) || line.includes(T), false);
  const [one, ...more] = items();
  t('DS-1933 AC2 needs-you lists it once for the repo, as a desk fault', [more.length, one?.t.key, one?.r.batch, one?.item.need.includes('This is a desk fault, not a finding on any PR: native-worker-config.py refused')], [0, 'codex-stop:policy', null, true]);
  const { at } = readRefusal(state);
  seat();
  t('DS-1933 AC2 the same refusal on another PR is the same item', [readRefusal(state).at === at, items().length, items()[0].item.putOffNeed === one?.item.putOffNeed], [true, 1, true]);
  r = seat({ OPENAI_BASE_URL: 'https://SECRET.example' });
  t('DS-1933 AC2 a variable the policy refuses is named, not its value', [r.status, /worker-policy\.mjs refused the Codex call: the environment sets OPENAI_BASE_URL, /.test(r.err), /SECRET/.test(r.err)], [78, true, false]);
  for (const args of [['probe'], ['finder', PROMPT], ['refuter', PROMPT]]) {
    r = asWorker(SCRIPT, args, { DESK_CONFIG: ON });
    t(`DS-1933 AC2 lever on, ${args[0]}: the same fault, exit 78`, [r.status, r.ran, /^desk-codex: config fault: native-worker-config\.py refused the Codex call: custom feature policy \(shell_tool\) .*; arguments: exec .*-m gpt-/m.test(r.err)], [78, false, true]);
  }
  writeFileSync(toml, APP);
  r = asWorker(SCRIPT, ['refuter', PROMPT], { DESK_CONFIG: ON, OPENAI_BASE_URL: 'x' });
  t('DS-1933 AC2 lever on, a call refused after its settings passed is a fault too', [r.status, /config fault: worker-policy\.mjs refused .*OPENAI_BASE_URL/.test(r.err), items().length], [78, true, 1]);
  r = asWorker(SCRIPT, ['refuter', PROMPT], { DESK_CONFIG: ON });
  t('DS-1933 a call the policy lets through drops the item', [r.status, items().length], [0, 0]);
  const { refusal } = await import('../desk/bin/codex-refusals.mjs');
  t('DS-1933 the longest line fits the results file\'s codex.fault', `config fault: ${refusal({ policy: 'native-worker-config.py', why: 'w'.repeat(500) }, ['exec', 'a'.repeat(500), '--']).text}`.length <= 400, true);
  writeFileSync(toml, 'model = "gpt-5.6-sol"\n');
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
const { claudeReviewCall } = await import('../desk/bin/codex-exec.mjs');
const fakeClaude = recorder('fake-claude');
let c = await claudeReviewCall({ prompt: 'Find bugs in the diff', cd: repo, model: 'opus', effort: 'medium', timeout: 5, bin: fakeClaude });
const { claudeArgs } = await import('../desk/bin/codex-exec.mjs');
t('DS-1279 the legacy Claude review arguments still restrict tools and settings',
  claudeArgs({ prompt: 'Find bugs in the diff', model: 'opus', effort: 'medium' }),
  ['-p', '--output-format', 'json', '--tools', 'Read,Grep,Glob', '--allowedTools', 'Read,Grep,Glob', '--permission-mode', 'dontAsk', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence', '--model', 'opus', '--effort', 'medium', '--', 'Find bugs in the diff']);
const fixedArgs = readFileSync(join(T, 'fake-claude-argv'), 'utf8').trim().split('\n');
t('DS-1856 a Claude reviewer asks for the newest Opus', [c.code, c.message, fixedArgs[fixedArgs.indexOf('--model') + 1]], [0, 'FINDINGS', 'opus']);
t('DS-1856 the reviewer keeps only approved model families', JSON.parse(fixedArgs[fixedArgs.indexOf('--settings') + 1]).availableModels, ['opus', 'sonnet', 'haiku']);
c = await claudeReviewCall({ prompt: 'x', cd: repo, model: 'opus', timeout: 5, bin: recorder('fake-fable', 'claude-fable-9') });
t('DS-1907 a review Claude says ran on Fable is refused; the one above ran on an Opus desk has never seen', [c.code, c.message, /non-Fable/.test(c.refused)], [1, '', true]);
const fakeNode = recorder('fake-node');
const keyDeny = ['Read(//keys/go7.key)', 'Read(//keys/go7.key/**)'];
c = await claudeReviewCall({ prompt: 'Refute: a.ts:1', cd: repo, model: 'opus', effort: 'low', deny: keyDeny, timeout: 5, bin: 'claude', node: fakeNode, go: { keyFile: '/keys/go7.key', model: 'opencode-go/kimi-k3.1-pro' } });
const goArgs = readFileSync(join(T, 'fake-node-argv'), 'utf8').trim().split('\n');
t('DS-1856 a Go reviewer calls the guarded endpoint on its own model', [c.code, c.message, goArgs[goArgs.indexOf('--model') + 1]], [0, 'FINDINGS', 'opencode-go/kimi-k3.1-pro']);
t('DS-1279 key denies remain in the legacy argument builder', JSON.parse(claudeArgs({ prompt: 'x', deny: keyDeny }).find((arg) => arg.startsWith('{'))), { permissions: { deny: keyDeny } });

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'desk-codex: all checks passed');
process.exit(fails ? 1 : 0);
