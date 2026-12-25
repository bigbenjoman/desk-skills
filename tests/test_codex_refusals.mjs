// suite: DS-1933 a worker's review reaches Codex, and a call desk's own policy refuses says which policy, why and with what arguments
// layer: L2
// covers: desk/bin/codex-refusals.mjs desk/bin/worker-policy.mjs desk/bin/native-worker-config.py desk/bin/codex-exec.mjs desk/bin/desk-codex.mjs desk/bin/needs-you-logins.mjs
// Each review call runs as a worker makes it: spawn-worker.sh's mark, the model variables claude-policy.mjs
// sets on every worker, and a login whose config.toml holds the settings the Codex app writes, which is
// what refused PR #2924's reviews once their model variables no longer did. test_worker_settings.sh checks
// that a worker's settings allow the call. A fake codex on PATH; scratch config, login and state only.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedClaude } from '../desk/bin/claude-policy.mjs';
import { readRefusal, refusal } from '../desk/bin/codex-refusals.mjs';
import { codexRefusedItems } from '../desk/bin/needs-you-logins.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const MODEL = 'gpt-6.2-sol';
const T = scratch('codex-refusals-');
const [login, repo, state] = ['login', 'repo', 'state'].map((d) => join(T, d));
for (const d of [join(T, 'bin'), login, state, join(repo, '.codex')]) mkdirSync(d, { recursive: true });
spawnSync('git', ['init', '-q', repo]);
const toml = join(login, 'config.toml');
writeFileSync(join(login, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
writeFileSync(join(login, 'models_cache.json'), JSON.stringify({ models: [{ slug: MODEL }] }));
writeFileSync(join(repo, '.codex', 'hooks.json'), '{"hooks":{}}');
writeFileSync(join(T, 'bin', 'codex'), `#!/bin/sh
if [ "$1" = mcp ]; then echo '[]'; exit 0; fi
echo x >> "${T}/calls"
echo "provider: openai" >&2
echo "model: ${MODEL}" >&2
prev=""
for a in "$@"; do [ "$prev" = --output-last-message ] && echo ANSWER > "$a"; prev="$a"; done
`, { mode: 0o755 });
const config = (lever) => {
  const p = join(T, `lever-${lever}.md`);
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
| Phase 0 levers | \`none\` | \`${lever}\` |
| Codex review | \`none\` | \`finder=${MODEL}:medium refuter=${MODEL}:low timeout=10\` |
`);
  return p;
};
const [OFF, ON] = ['none', 'codex'].map(config);
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:DESK_|AUTOPILOT_|CODEX_|OPENAI_)/.test(k)));
const worker = { ...fixedClaude(['-p', 'work the ticket', '--model', 'opus'], base).env, DESK_AUTOPILOT_WORKER: '1', HOME: T, PATH: `${join(T, 'bin')}:${process.env.PATH}`,
  DESK_CONFIG: OFF, DESK_HOME: join(T, 'desk'), DESK_AUTOPILOT_STATE: state, DESK_SUBSCRIPTIONS: join(T, 'none.md'), CODEX_HOME: login };
const PROMPT = 'Refute SECRET-PROMPT';
const run = (script, args, extra) => {
  rmSync(join(T, 'calls'), { force: true });
  const x = spawnSync('node', [join(BIN, script), ...args], { env: { ...worker, ...extra }, cwd: repo, encoding: 'utf8', timeout: 30000 });
  return { status: x.status, out: x.stdout, err: x.stderr, ran: existsSync(join(T, 'calls')) };
};
const review = (extra) => run('codex-exec.mjs', ['review', '--cd', repo, PROMPT], extra);
const refute = (extra) => run('desk-codex.mjs', ['refuter', PROMPT], { DESK_CONFIG: ON, ...extra });
// The repo's items, its standing batch and a named one listed, beside another repo's.
const batch = (slug, name, stateDir) => ({ slug, batch: name, stateDir, q: {} });
const items = () => codexRefusedItems([batch('acme__widgets', 'b1', join(state, 'batches', 'b1')), batch('acme__widgets', null, state), batch('acme__other', null, join(T, 'other'))]);

const APP = `model = "${MODEL}"
service_tier = "default"
[notice.model_migrations]
"gpt-5.4" = "gpt-5.5"
[features]
js_repl = false
[shell_environment_policy.set]
NODE_REPL_TRUSTED_BROWSER_CLIENT_SHA256S = "abc"
[hooks.state."/r/.codex/hooks.json:session_start:0:0"]
trusted_hash = "sha256:abc"
`;
writeFileSync(toml, APP);
let r = review();
t('AC1 AC3 a worker\'s review reaches Codex beside the settings the Codex app writes and a repo\'s own hooks file',
  [!!worker.ANTHROPIC_DEFAULT_FABLE_MODEL, !!worker.CLAUDE_CODE_SUBAGENT_MODEL, r.status, r.out], [true, true, 0, 'ANSWER\n']);

writeFileSync(toml, APP.replace('js_repl = false', 'js_repl = false\nshell_tool = "SECRET-VALUE"'));
r = review();
const why = "custom feature policy (shell_tool) in the login's config.toml";
t('AC2 a refusal is a config fault, exit 78, naming the policy file, the setting, its file and the call\'s arguments, with codex not started',
  [r.status, r.out, r.ran, r.err.slice(r.err.indexOf('codex-exec: config fault:'))], [78, '', false, `codex-exec: config fault: native-worker-config.py refused the Codex call: ${why}; arguments: exec --sandbox read-only --skip-git-repo-check --cd … -m ${MODEL} --output-last-message …\n`]);
const [one, ...more] = items();
t('AC2 needs-you lists it once for the repo, as a desk fault', [more.length, one?.t.key, one?.r.batch, one?.item.need.includes('This is a desk fault, not a finding on any PR: native-worker-config.py refused')], [0, 'codex-stop:policy', null, true]);
const { at } = readRefusal(state);

r = refute();
t('AC2 with the codex lever on it is the same fault', [r.status, r.ran, r.err.includes(`desk-codex: config fault: native-worker-config.py refused the Codex call: ${why}; arguments: exec --sandbox read-only -m ${MODEL}`)], [78, false, true]);
t('AC2 and the same item, met again on another call', [readRefusal(state).at === at, items().length, items()[0]?.item.putOffNeed === one?.item.putOffNeed], [true, 1, true]);

writeFileSync(toml, APP);
for (const [lever, call] of [['off', review], ['on', refute]]) {
  r = call({ OPENAI_BASE_URL: 'https://SECRET.example' });
  t(`AC2 lever ${lever}: a variable the policy refuses is named, never its value`, [r.status, /config fault: worker-policy\.mjs refused the Codex call: the environment sets OPENAI_BASE_URL, .*; arguments: exec /.test(r.err), /SECRET/.test(r.err)], [78, true, false]);
}
t('AC2 another cause is listed in its place, asked again where the first was put off', [items().length, items()[0]?.item.putOffNeed === one?.item.putOffNeed], [1, false]);
r = refute();
t('a call the policy lets through drops the item', [r.status, r.out, items().length], [0, 'ANSWER\n', 0]);

writeFileSync(join(login, '.desk-model-mismatch'), 'x\nstartup model mismatch\n\n');
r = review();
t('a blocked login says so, exit 127, and is left to its own needs-you item', [r.status, r.err.includes('codex-exec: codex did not start: codex-holds.mjs refused the Codex call: a call on this login reported another model'), items().length], [127, true, 0]);

t('the longest refusal fits the results file\'s codex.fault', `config fault: ${refusal({ policy: 'native-worker-config.py', why: 'w'.repeat(500) }, ['exec', 'a'.repeat(500), '--']).text}`.length <= 400, true);

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
