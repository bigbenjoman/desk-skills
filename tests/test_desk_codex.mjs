// suite: desk-codex (codex review calls: final message only, timed out, no stdin, model and effort per role)
// layer: L2
// covers: desk/bin/desk-codex.mjs desk/bin/codex-exec.mjs
// A fake codex on PATH records its argv and behaves as $T/mode says: answer (progress, then a final
// message), hang, read stdin, or fail. Scratch config and state only.
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync, rmSync, realpathSync } from 'node:fs';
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
const catalog = (slugs) => {
  if (slugs === null) return rmSync(CATALOG, { force: true });
  const j = JSON.parse(RECORDED);
  writeFileSync(CATALOG, slugs === 'recorded' ? RECORDED : JSON.stringify({ ...j, models: slugs.map((slug, i) => ({ ...j.models[0], slug, priority: i + 1 })) }));
};
// Every model the probes below name, so the catalog check passes them on to codex (DS-1474's cases).
catalog(['m-find', 'm-ref', 'a', 'm-one', 'm-new']);
const fake = join(T, 'bin', 'codex');
writeFileSync(fake, `#!/usr/bin/env bash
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
  findnotfound) if printf '%s\n' "$@" | grep -qx m-find; then echo "Error: model_not_found" >&2; exit 1; fi; echo CODEX_OK > "$out" ;;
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
const ON = config('on', '`codex`', '| Codex review | `none` | `finder=m-find:medium refuter=m-ref:low timeout=2` |');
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
t('every call is a read-only exec that skips the git check', argv().slice(0, 4), ['exec', '--sandbox', 'read-only', '--skip-git-repo-check']);
t('the prompt is passed after --, as one argument', argv().slice(-2), ['--', 'Refute this finding: a.ts:1 drops the error']);

// AC4: each role at the model and effort the row names.
const pair = (flag) => argv()[argv().indexOf(flag) + 1];
t('AC4 the refuter runs at its model and effort', [pair('-m'), pair('-c')], ['m-ref', 'model_reasoning_effort="low"']);
r = codex(['finder', '--cd', T, 'Read the review brief in b.txt']);
t('AC4 the finder runs at its model and effort', [r.status, pair('-m'), pair('-c')], [0, 'm-find', 'model_reasoning_effort="medium"']);
t('--cd is passed on to codex', pair('--cd'), T);
r = codex(['settings']);
t('AC4 settings prints what each role runs at, for the review record', r.out, 'finder=m-find:medium refuter=m-ref:low timeout=2\n');
t('DS-1218 AC3 with no risky paths, --base changes nothing and no diff is read', codex(['settings', '--base', 'no-such-ref']).out, 'finder=m-find:medium refuter=m-ref:low timeout=2\n');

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
const RISKY = config('risky', '`codex`', '| Codex review | `none` | `finder=m-find:low refuter=m-ref:low timeout=2 risky=medium` |\n| Codex risky paths | `none` | `src/billing/**` `prisma/migrations/` |');
mode('answer');
r = codex(['finder', '--cd', repo, '--base', 'main', 'Read the review brief in b.txt'], { cfg: RISKY });
t('DS-1218 AC1 a billing diff runs the finder at the risky effort', [r.status, pair('-m'), pair('-c')], [0, 'm-find', 'model_reasoning_effort="medium"']);
t('DS-1218 AC4 and it says which risky path chose it', /finder at medium: risky path src\/billing\/charge\.ts/.test(r.err), true);
t('DS-1218 AC4 settings records the effort and the path', codex(['settings', '--cd', repo, '--base', 'main'], { cfg: RISKY }).out, 'finder=m-find:medium refuter=m-ref:low timeout=2 risky=src/billing/charge.ts\n');
git('checkout', '-q', 'docs');
r = codex(['finder', '--cd', repo, '--base', 'main', 'x'], { cfg: RISKY });
t('DS-1218 AC2 a docs-only diff runs the finder at its own effort', [r.status, pair('-c'), /finder at low: no risky path in the diff/.test(r.err)], [0, 'model_reasoning_effort="low"', true]);
t('DS-1218 AC4 settings records risky=no', codex(['settings', '--cd', repo, '--base', 'main'], { cfg: RISKY }).out, 'finder=m-find:low refuter=m-ref:low timeout=2 risky=no\n');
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
t('DS-1451 AC2 the finder runs on its model and says the model its session log names', [r.status, pair('-m'), /desk-codex: ran m-find at low\n/.test(r.err)], [0, 'm-find', true]);
t('DS-1451 AC4 it says the login\'s weekly allowance after the call', /desk-codex: allowance weekly 42% used, resets \d{4}-\d\d-\d\dT/.test(r.err), true);
let call = lastCall();
t('DS-1451 AC2 AC4 the call is logged with its role, checkout, the model named and the model that ran, and the allowance',
  [call.role, call.want, call.ran, call.mismatch, call.answered, call.allowance.used, call.allowance.why], ['finder', 'm-find', 'm-find', false, true, 42, null]);
t('DS-1627 AC9 and with the folder it ran in, its session log and that no worker made it', [call.cwd, /^rollout-.*\.jsonl$/.test(call.log), call.worker], [T, true, false]);
r = codex(['refuter', '--cd', T, 'Refute: a.ts:1']);
t('DS-1451 AC2 the refuter runs on its own model, and that is the one logged', [r.status, pair('-m'), lastCall().role, lastCall().ran], [0, 'm-ref', 'refuter', 'm-ref']);
writeFileSync(join(T, 'ranmodel'), 'gpt-other');
r = codex(['finder', '--cd', T, 'x']);
t('DS-1451 AC3 a call whose log names another model has failed, exit 77, saying which and to record the seat as died',
  [r.status, /codex ran gpt-other, not m-find, the model config §3b Codex review names for the finder: this call failed \(record the seat as died/.test(r.err)], [77, true]);
call = lastCall();
t('DS-1451 AC3 the log marks it a mismatch, with the allowance still read', [call.ran, call.mismatch, call.allowance.used], ['gpt-other', true, 42]);
t('DS-1451 AC3 and the probe record does not stand for it', JSON.parse(readFileSync(record, 'utf8')).ok, false);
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
t('the probe names what each role runs at', /finder m-find at medium · refuter m-ref at low · timeout 2s/.test(r.err), true);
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
writeFileSync(record, JSON.stringify({ ...pass, models: 'finder=other refuter=m-ref' }));
t('DS-1474 a pass on other models does not stand for the row\'s', codex(['probe']).calls, 2);

// DS-1474: a configured model the subscription will not serve is a configuration fault, named with its
// role and the setting, never a plain failure the review reads as codex unusable.
const fault = (role, model) => new RegExp(`config fault: config §3b Codex review \\(codex-models\\) ${role} model ${model} is not servable`);
mode('notfound');
rmSync(record, { force: true });
r = codex(['probe']);
t('DS-1474 AC1 AC6 a probe answered model not found exits 78, printing no CODEX_OK', [r.status, r.out], [78, '']);
t('DS-1474 AC2 it names the setting and each role whose model was refused', [fault('finder', 'm-find').test(r.err), fault('refuter', 'm-ref').test(r.err)], [true, true]);
t('DS-1474 the refusal is recorded as a failure, with each model', [JSON.parse(readFileSync(record, 'utf8')).ok, JSON.parse(readFileSync(record, 'utf8')).refused], [false, [{ role: 'finder', model: 'm-find' }, { role: 'refuter', model: 'm-ref' }]]);
r = codex(['settings']);
t('DS-1474 AC3 settings shows the models not servable', [r.status, r.out], [0, 'finder=m-find:medium refuter=m-ref:low timeout=2 unservable=finder:m-find,refuter:m-ref\n']);
t('DS-1474 AC3 and says each as a configuration fault', fault('finder', 'm-find').test(r.err), true);
const FIXED = config('fixed', '`codex`', '| Codex review | `none` | `finder=m-new:medium refuter=m-ref:low timeout=2` |');
t('DS-1474 AC3 a role whose model has changed since is not shown', codex(['settings'], { cfg: FIXED }).out, 'finder=m-new:medium refuter=m-ref:low timeout=2 unservable=refuter:m-ref\n');
mode('catalog');
r = codex(['probe']);
t('DS-1474 AC1 AC6 a probe answered not in catalog is the same fault', [r.status, r.out, fault('refuter', 'm-ref').test(r.err)], [78, '', true]);
mode('notaccessible');
rmSync(record, { force: true });
r = codex(['probe']);
t('DS-1535 AC1 a probe answered model not accessible is the same fault, for each role', [r.status, r.out, fault('finder', 'm-find').test(r.err), fault('refuter', 'm-ref').test(r.err)], [78, '', true, true]);
t('DS-1535 AC1 and the model is recorded as refused', JSON.parse(readFileSync(record, 'utf8')).refused, [{ role: 'finder', model: 'm-find' }, { role: 'refuter', model: 'm-ref' }]);
const { modelRefusal } = await import('../desk/bin/codex-catalog.mjs');
const REFUSALS = ['ERROR: unexpected status 404 Not Found: model not found: gpt-x', 'Error: model_not_found', 'error: The model is not in catalog for this account', 'The model gpt-x is not accessible', 'error code: model-not-accessible', '{"code":"model_not_accessible"}'];
t('DS-1535 AC2 every refusal form, old and new, is a refusal', REFUSALS.map(modelRefusal), REFUSALS.map(() => true));
t('DS-1535 AC2 a "not accessible" naming no model is no refusal', [modelRefusal('gh: Resource not accessible by integration (HTTP 403)'), modelRefusal('The workspace is not accessible'), modelRefusal(undefined)], [false, false, false]);
mode('catalog');
const SAME = config('same', '`codex`', '| Codex review | `none` | `finder=m-one:medium refuter=m-one:low timeout=2` |');
r = codex(['probe'], { cfg: SAME });
t('DS-1474 AC2 one model for both roles: one call, both roles named', [r.status, r.calls, fault('finder', 'm-one').test(r.err), fault('refuter', 'm-one').test(r.err)], [78, 1, true, true]);
mode('findnotfound');
r = codex(['probe']);
t('DS-1474 AC1 only the finder\'s model refused: the probe still fails, naming the finder alone', [r.status, r.out, fault('finder', 'm-find').test(r.err), fault('refuter', 'm-ref').test(r.err)], [78, '', true, false]);
r = codex(['finder', 'x']);
t('DS-1474 AC4 a finder call on a refused model exits 78 with the fault, not a bare failure', [r.status, r.out, fault('finder', 'm-find').test(r.err)], [78, '', true]);
r = codex(['refuter', 'x']);
t('DS-1474 the refuter, on a model served, still answers', [r.status, r.out], [0, 'CODEX_OK\n']);
t('DS-1474 AC3 and its answer does not clear the finder\'s refusal from settings', codex(['settings']).out, 'finder=m-find:medium refuter=m-ref:low timeout=2 unservable=finder:m-find\n');
r = codex(['probe']);
t('DS-1474 AC1 nor does it stand as a probe pass: the next probe runs and fails on the finder', [r.status, r.calls > 0, fault('finder', 'm-find').test(r.err)], [78, true, true]);
rmSync(record, { force: true });
mode('probe');
codex(['refuter', 'x']);
t('DS-1474 a refuter answer with no probe of this row is no probe pass', codex(['probe']).calls, 2);
mode('findnotfound');
mode('catalog');
r = codex(['refuter', 'x']);
t('DS-1474 AC4 a refuter call answered not in catalog exits 78 naming the refuter', [r.status, fault('refuter', 'm-ref').test(r.err)], [78, true]);
mode('fail');
r = codex(['refuter', 'x']);
t('DS-1474 a usage limit is no configuration fault', [r.status, /config fault/.test(r.err)], [1, false]);
mode('probe');
codex(['probe']);
t('DS-1474 AC3 once a probe passes, settings shows nothing unservable', codex(['settings']).out, 'finder=m-find:medium refuter=m-ref:low timeout=2\n');

// AC7: with the lever off nothing runs through here.
r = codex(['probe'], { cfg: OFF });
t('AC7 lever off: refused, and codex is not run', [r.status, r.calls, /codex lever is off/.test(r.err)], [3, 0, true]);
t('a flag in the role\'s place is refused', codex(['-m', 'x', 'finder', 'y']).status, 2);
t('a second prompt is refused rather than passed on', codex(['finder', 'a', '--model', 'b']).status, 2);

// DS-1481: every configured model is checked against the Codex login's catalog before any call.
const { readCatalog, notListed, REVIEW_ROW } = await import('../desk/bin/codex-catalog.mjs');
catalog('recorded');
const rec = readCatalog({ CODEX_HOME: join(T, 'codex') });
t('DS-1481 the recorded catalog reads as its models, in priority order', rec.models, ['gpt-reserve', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'codex-auto-review']);
t('DS-1481 a model it lists, and no model, pass', [notListed(rec, 'gpt-5.6-sol', 'x'), notListed(rec, null, 'x')], [null, null]);
const TEMPLATE = config('template', '`codex`', '| Codex review | `none` | `finder=gpt-6.1-sol:medium refuter=gpt-6.1-sol:low timeout=2` |');
mode('probe');
r = codex(['probe'], { cfg: TEMPLATE });
const FAULT = 'config fault: config §3b Codex review (codex-models) finder model gpt-6.1-sol is not in this Codex login\'s catalog';
t('DS-1481 AC1 a probe on a model the catalog omits runs no call, exit 78', [r.status, r.calls, r.out], [78, 0, '']);
t('DS-1481 AC1 naming the row, each role, the model and the models the login offers', [r.err.includes(FAULT), r.err.includes('refuter model gpt-6.1-sol'),
  r.err.includes('which offers gpt-reserve, gpt-5.6-sol, gpt-5.6-terra, gpt-5.6-luna, codex-auto-review')], [true, true, true]);
mode('answer');
r = codex(['finder', 'x'], { cfg: TEMPLATE });
t('DS-1481 AC1 so does a finder call, naming only its own role', [r.status, r.calls, r.err.includes(FAULT), r.err.includes('refuter model')], [78, 0, true, false]);
const LISTED = config('listed', '`codex`', '| Codex review | `none` | `finder=gpt-5.6-sol:medium refuter=default:low timeout=2` |');
r = codex(['refuter', 'x'], { cfg: LISTED });
t('DS-1481 AC2 a model the catalog lists runs; default passes no model, at the role\'s effort', [r.status, argv().includes('-m'), pair('-c')], [0, false, 'model_reasoning_effort="low"']);
r = codex(['finder', 'x'], { cfg: LISTED });
t('DS-1481 AC2 the listed model is passed on', [r.status, pair('-m')], [0, 'gpt-5.6-sol']);
t('DS-1481 settings prints default for a role with no model', codex(['settings'], { cfg: LISTED }).out, 'finder=gpt-5.6-sol:medium refuter=default:low timeout=2\n');
catalog(null);
r = codex(['finder', 'x'], { cfg: TEMPLATE });
t('DS-1481 AC3 with the catalog unreadable the seat runs at the login\'s default model, never the row\'s', [r.status, argv().includes('-m'), argv().includes('gpt-6.1-sol'), pair('-c')], [0, false, false, 'model_reasoning_effort="medium"']);
t('DS-1481 AC3 and says the catalog is unreadable', /model catalog .*models_cache\.json is unreadable \(not found\), so codex runs at the login's own default model/.test(r.err), true);
t('DS-1481 AC3 settings records the default it ran at', codex(['settings'], { cfg: TEMPLATE }).out, 'finder=default:medium refuter=default:low timeout=2\n');
writeFileSync(CATALOG, '{"models": []}');
t('DS-1481 AC3 a catalog listing no model is unreadable too', /unreadable \(it lists no models\)/.test(codex(['refuter', 'x'], { cfg: TEMPLATE }).err), true);
catalog('recorded');
const CAT = join(root, 'desk', 'bin', 'codex-catalog.mjs');
const catCli = (args, cfg = TEMPLATE) => spawnSync('node', [CAT, ...args], { env: env(cfg), encoding: 'utf8', timeout: 30000 });
r = catCli(['check']);
t('DS-1481 AC1 the preflight check fails a model the catalog omits, exit 78, one line per role', [r.status, r.stdout.split('\n').filter(Boolean).map((l) => l.startsWith(`  CODEXCAT ${'FA'}IL     (${REVIEW_ROW.slice(0, 6)}`))], [78, [true, true]]);
r = catCli(['check'], LISTED);
t('DS-1481 AC2 and passes models it lists', [r.status, r.stdout], [0, '  CODEXCAT ok       (finder gpt-5.6-sol, refuter default)\n']);
catalog(null);
r = catCli(['check']);
t('DS-1481 AC3 an unreadable catalog is said, and the seat runs at the login\'s default', [r.status, /CODEXCAT skipped .*unreadable.*login's own default model/.test(r.stdout)], [0, true]);
catalog('recorded');
t('DS-1481 AC5 default prints the catalog\'s first model by priority, for /desk-setup', catCli(['default']).stdout, 'gpt-reserve\n');
catalog(null);
t('DS-1481 AC5 and nothing where the catalog is unreadable', [catCli(['default']).status, catCli(['default']).stdout], [0, '']);
catalog(['m-find', 'm-ref', 'a']);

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
t('DS-857 AC5 it is a read-only exec with no model or effort, --cd passed on', [argv().slice(0, 4), argv().includes('-m'), argv().includes('-c'), pair('--cd'), argv().slice(-2)],
  [['exec', '--sandbox', 'read-only', '--skip-git-repo-check'], false, false, T, ['--', 'Refute this finding: a.ts:1 drops the error']]);
mode('hang');
r = review(['x']);
t('DS-857 AC5 a hung lever-off call is ended at the timeout, exit 124, saying timed out', [r.status, r.secs < 10, /timed out after 2s/.test(r.err), r.out], [124, true, true, '']);
t('DS-857 AC5 codex and its children are gone', [alive(join(T, 'pid')), alive(join(T, 'sleep'))], [false, false]);
t('DS-857 the review form takes no codex flag', [review(['-m', 'x', 'y']).status, review(['a', '--model', 'b']).status], [2, 2]);
mode('logged');
r = review(['--cd', T, 'x']);
t('DS-1451 AC4 with the lever off a review call says and logs its weekly allowance too', [r.status, /codex-exec: allowance weekly 42% used/.test(r.err), lastCall().role, lastCall().allowance.used], [0, true, 'review', 42]);

// DS-1279: a Claude or OpenCode Go reviewer's call command lines (codex-exec.mjs claudeReviewCall). A fake
// claude, and a fake node standing in for worker-endpoint.mjs's, record their argv and answer as claude -p
// --output-format json does.
const recorder = (name) => {
  const p = join(T, 'bin', name);
  writeFileSync(p, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${T}/${name}-argv"\nprintf '%s' "$PWD" > "${T}/${name}-cwd"\necho '{"type":"result","is_error":false,"result":"FINDINGS"}'\n`);
  chmodSync(p, 0o755);
  return p;
};
const lines = (name) => readFileSync(join(T, `${name}-argv`), 'utf8').trim().split('\n');
const { claudeReviewCall } = await import('../desk/bin/codex-exec.mjs');
const fakeClaude = recorder('fake-claude');
let c = await claudeReviewCall({ prompt: 'Find bugs in the diff', cd: repo, model: 'opus', effort: 'medium', timeout: 5, bin: fakeClaude });
t('DS-1279 a Claude reviewer\'s call: claude -p, JSON out, read-only tools only, no settings or MCP, opus at the role\'s effort, the prompt after --, in --cd',
  [c.code, c.message, lines('fake-claude'), readFileSync(join(T, 'fake-claude-cwd'), 'utf8')],
  [0, 'FINDINGS', ['-p', '--output-format', 'json', '--tools', 'Read,Grep,Glob', '--allowedTools', 'Read,Grep,Glob', '--permission-mode', 'dontAsk', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence', '--model', 'opus', '--effort', 'medium', '--', 'Find bugs in the diff'], realpathSync(repo)]);
const fakeNode = recorder('fake-node');
const keyDeny = ['Read(//keys/go7.key)', 'Read(//keys/go7.key/**)'];
c = await claudeReviewCall({ prompt: 'Refute: a.ts:1', cd: repo, model: 'opus', effort: 'low', deny: keyDeny, timeout: 5, bin: 'claude', node: fakeNode, go: { keyFile: '/keys/go7.key', model: 'opencode-go/kimi-k3.1-pro' } });
const goArgv = lines('fake-node');
const after = (flag) => goArgv[goArgv.indexOf(flag) + 1];
t('DS-1279 a Go reviewer\'s call runs claude through worker-endpoint.mjs on the subscription\'s key and model',
  [c.code, c.message, goArgv[0].endsWith('desk/bin/worker-endpoint.mjs'), goArgv[1], after('--ticket'), after('--key-file'), after('--model'), goArgv[goArgv.indexOf('--') + 1]],
  [0, 'FINDINGS', true, 'run', 'review', '/keys/go7.key', 'opencode-go/kimi-k3.1-pro', 'claude']);
// (worker-endpoint's own --model keeps the full id: it picks the provider by its prefix.)
const goClaude = goArgv.slice(goArgv.indexOf('--') + 2);
t('DS-1279 and claude there is read-only, at the model after opencode-go/ as a Go worker is, with no effort, the prompt last',
  [goClaude[goClaude.indexOf('--tools') + 1], goClaude[goClaude.indexOf('--model') + 1], goClaude.includes('--effort'), goClaude.slice(-2)],
  ['Read,Grep,Glob', 'kimi-k3.1-pro', false, ['--', 'Refute: a.ts:1']]);
t('DS-1279 and its only settings deny the key file to its tools', JSON.parse(goClaude[goClaude.indexOf('--settings') + 1]), { permissions: { deny: keyDeny } });
writeFileSync(fakeNode, '#!/usr/bin/env bash\necho "worker-endpoint: refusing to start review on opencode-go/kimi-k3.1-pro: #7 Go is at its 5-hour limit" >&2\nexit 1\n');
c = await claudeReviewCall({ prompt: 'x', timeout: 5, node: fakeNode, go: { keyFile: '/keys/go7.key', model: 'opencode-go/kimi-k3.1-pro' } });
t('DS-1279 AC3 an endpoint that refuses the subscription is named as a call that could not start', [c.code, c.refused], [1, 'refusing to start review on opencode-go/kimi-k3.1-pro: #7 Go is at its 5-hour limit']);
writeFileSync(fakeNode, '#!/usr/bin/env bash\necho "could not run claude: spawn claude ENOENT" >&2\nexit 127\n');
c = await claudeReviewCall({ prompt: 'x', timeout: 5, node: fakeNode, go: { keyFile: '/keys/go7.key', model: 'opencode-go/kimi-k3.1-pro' } });
t('DS-1279 AC3 so is a proxy that could not run claude', [c.code, c.refused], [127, 'could not run claude: spawn claude ENOENT']);
writeFileSync(fakeClaude, '#!/usr/bin/env bash\necho \'{"type":"result","is_error":true,"api_error_status":429,"result":"limit reached"}\'\nexit 1\n');
c = await claudeReviewCall({ prompt: 'x', timeout: 5, bin: fakeClaude });
t('DS-1279 AC3 an account answering 429 is a limit, with no answer read', [c.limit, c.message], [true, '']);

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'desk-codex: all checks passed');
process.exit(fails ? 1 : 0);
