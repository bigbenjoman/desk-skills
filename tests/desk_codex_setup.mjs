// The fixture test_desk_codex.mjs and test_desk_codex_models.mjs run desk/bin/desk-codex.mjs against.
// A fake codex on PATH records its argv and behaves as $T/mode says: answer (progress, then a final
// message), hang, read stdin, or fail. Scratch config and state only, removed when the suite exits
// (scratch.mjs).
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { POLICY_FLAGS } from '../desk/bin/host-eligibility.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
export const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
export const finish = (suite) => { console.log(fails ? `${fails} failed` : `${suite}: all checks passed`); process.exit(fails ? 1 : 0); };
export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(root, 'desk', 'bin', 'desk-codex.mjs');

export const T = scratch('desk-codex-');
for (const d of ['bin', 'state', 'codex']) mkdirSync(join(T, d), { recursive: true });
// The Codex login's model catalog: the recorded one (tests/fixtures/codex_models_cache.json), or its
// shape listing `slugs`, in that order; null takes it away.
const RECORDED = readFileSync(join(root, 'tests', 'fixtures', 'codex_models_cache.json'), 'utf8');
export const CATALOG = join(T, 'codex', 'models_cache.json');
writeFileSync(join(T, 'codex', 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
writeFileSync(join(T, 'codex', 'config.toml'), 'model = "gpt-5.6-sol"\n');
export const catalog = (slugs) => {
  if (slugs === null) return rmSync(CATALOG, { force: true });
  const j = JSON.parse(RECORDED);
  writeFileSync(CATALOG, slugs === 'recorded' ? RECORDED : JSON.stringify({ ...j, models: slugs.map((slug, i) => ({ ...j.models[0], slug, priority: i + 1 })) }));
};
// Every model the suites' probes name, so the catalog check passes them on to codex.
export const LISTED_MODELS = ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-6.1-astra', 'gpt-6.1-terra'];
catalog(LISTED_MODELS);
// Shell builtins wherever they do: the suites call it over a hundred times, and a grep, tail and cat
// per call were part of their CPU.
const fake = join(T, 'bin', 'codex');
writeFileSync(fake, `#!/usr/bin/env bash
if [ "$1 $2" = "exec --help" ]; then printf '%s\\n' "$(<"${T}/help")"; exit 0; fi
if [ "$1" = --version ]; then printf '%s\\n' "$(<"${T}/version")"; exit 0; fi
if [ "$1 $2" = "mcp list" ]; then [ -f "${T}/latehold" ] && cp "${T}/latehold" "$CODEX_HOME/.desk-slow-starts"; echo '[]'; exit 0; fi
m=""; out=""; wd="$PWD"; prev=""
for a in "$@"; do
  case "$prev" in -m) m="$a" ;; --output-last-message) out="$a" ;; --cd) wd="$a" ;; esac
  prev="$a"
done
echo "provider: openai" >&2
echo "model: $m" >&2
printf '%s\\n' "$@" > "${T}/argv"
echo x >> "${T}/calls"
IFS= read -r mode < "${T}/mode"
case "$mode" in
  answer) echo "progress: reading files"; echo "tokens used: 42" >&2; printf 'FINAL ANSWER\\nsecond line\\n' > "$out" ;;
  probe) echo "progress"; echo CODEX_OK > "$out" ;;
  clean) printf '**NO FINDINGS**\\nFILES READ: a.js\\n' > "$out" ;;
  hang) echo $$ > "${T}/pid"; sleep 30 & echo $! > "${T}/sleep"; wait ;;
  stubborn) ( trap '' TERM; exec sleep 30 ) </dev/null >/dev/null 2>&1 & echo $! > "${T}/stubborn"; wait ;;
  long) head -c 300000 /dev/zero | tr '\\0' a > "$out" ;;
  stdin) if IFS= read -r line; then echo "STDIN:$line" > "$out"; else echo "NO STDIN" > "$out"; fi ;;
  fail) echo "You've hit your usage limit." >&2; exit 1 ;;
  logged) [ -s "${T}/ranmodel" ] && m="$(cat "${T}/ranmodel")"
    d="$CODEX_HOME/sessions/2026/12/09"; mkdir -p "$d"; now="$(date +%s)"
    printf '{"type":"session_meta","payload":{"cwd":"%s"}}\\n{"type":"turn_context","payload":{"model":"%s","effort":"low"}}\\n{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"%s"}]}}\\n{"timestamp":"%s","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":12,"window_minutes":300,"resets_at":%s},"secondary":{"used_percent":42,"window_minutes":10080,"resets_at":%s},"plan_type":"pro"}}}\\n' "$wd" "$m" "$prev" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$((now + 3600))" "$((now + 86400))" > "$d/rollout-$$-$RANDOM.jsonl"
    printf 'FINAL ANSWER\\n' > "$out" ;;
  usage) printf '%s\\n' "$(<"${T}/usage")" >&2; exit 2 ;;
  notfound) echo "ERROR: unexpected status 404 Not Found: model not found: $m" >&2; exit 1 ;;
  catalog) echo "error: The model is not in catalog for this account" >&2; exit 1 ;;
  notaccessible) echo "ERROR: The model $m is not accessible" >&2; exit 1 ;;
  refuse) echo "$m" >> "${T}/models"
    if grep -qx -- "$m" "${T}/refuse"; then echo "ERROR: model not found: $m" >&2; exit 1; fi; echo CODEX_OK > "$out" ;;
esac
`);
chmodSync(fake, 0o755);
// The fake's version and the flags its `exec --help` lists, less `drop`.
export const cliAt = (version, drop = []) => {
  writeFileSync(join(T, 'version'), `codex-cli ${version}\n`);
  writeFileSync(join(T, 'help'), `Usage: codex exec [OPTIONS] [PROMPT]\n${POLICY_FLAGS.codex.filter((f) => !drop.includes(f)).map((f) => `      ${f} <VALUE>\n`).join('')}`);
};
cliAt('0.180.0');
// What codex-cli 0.180.0 prints for an argument it does not take, which mode `usage` fails with.
export const USAGE_ERROR = `error: unexpected argument '--bogus-flag' found

  tip: to pass '--bogus-flag' as a value, use '-- --bogus-flag'

Usage: codex exec [OPTIONS] [PROMPT]
       codex exec [OPTIONS] <COMMAND> [ARGS]

For more information, try '--help'.
`;
writeFileSync(join(T, 'usage'), USAGE_ERROR);
export const mode = (m) => writeFileSync(join(T, 'mode'), `${m}\n`);
export const config = (name, levers, row = '') => {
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
export const env = (cfg) => {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete e[k];
  // No subscriptions file, whatever this computer has: the call keeps the caller's environment
  // (test_codex_login.mjs covers the subscriptions).
  return { ...e, PATH: `${join(T, 'bin')}:${process.env.PATH}`, DESK_CONFIG: cfg, DESK_HOME: join(T, 'desk'), DESK_AUTOPILOT_STATE: join(T, 'state'),
    DESK_SUBSCRIPTIONS: join(T, 'no-subscriptions.md'), CODEX_HOME: join(T, 'codex') };
};
export const codex = (args, { cfg = ON, input } = {}) => {
  rmSync(join(T, 'calls'), { force: true });
  const start = Date.now();
  const r = spawnSync('node', [SCRIPT, ...args], { env: env(cfg), encoding: 'utf8', timeout: 30000, ...(input == null ? {} : { input }) });
  const calls = existsSync(join(T, 'calls')) ? readFileSync(join(T, 'calls'), 'utf8').trim().split('\n').length : 0;
  return { status: r.status, out: r.stdout, err: r.stderr, secs: (Date.now() - start) / 1000, calls };
};
export const argv = () => readFileSync(join(T, 'argv'), 'utf8').trim().split('\n');
export const pair = (flag) => flag === '-c' ? argv().find((arg) => arg.startsWith('model_reasoning_effort=')) : argv()[argv().indexOf(flag) + 1];
export const record = join(T, 'state', 'codex-probe.json');
