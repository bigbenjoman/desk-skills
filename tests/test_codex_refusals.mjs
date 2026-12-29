// suite: DS-1933 a worker's review reaches Codex, and a call desk's own policy refuses says which policy, why and with what arguments
// layer: L2
// covers: desk/bin/codex-refusals.mjs desk/bin/worker-policy.mjs desk/bin/native-worker-config.py desk/bin/codex-exec.mjs desk/bin/desk-codex.mjs desk/bin/needs-you-logins.mjs
// Each review call runs as a worker makes it: spawn-worker.sh's mark, the model variables claude-policy.mjs
// sets on every worker, and a login whose config.toml holds the settings the Codex app writes.
// test_worker_settings.sh checks that a worker's settings allow the call. A fake codex and claude on PATH;
// scratch config, login and state only.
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
const [login, repo, state, ...others] = ['login', 'repo', 'state', 'no-catalog', 'old-catalog', 'mixed-catalog'].map((d) => join(T, d));
for (const d of [join(T, 'bin'), login, state, join(repo, '.codex'), ...others, join(T, 'claude-rev')]) mkdirSync(d, { recursive: true });
spawnSync('git', ['init', '-q', repo]);
const toml = join(login, 'config.toml');
for (const d of [login, ...others]) writeFileSync(join(d, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
for (const d of others) writeFileSync(join(d, 'config.toml'), `model = "${MODEL}"\n`);
for (const [d, ...slugs] of [[login, MODEL], [join(T, 'old-catalog'), 'gpt-5.5'], [join(T, 'mixed-catalog'), MODEL, 'gpt-5.5']]) writeFileSync(join(d, 'models_cache.json'), JSON.stringify({ models: slugs.map((slug) => ({ slug })) }));
writeFileSync(join(repo, '.codex', 'hooks.json'), '{"hooks":{}}');
writeFileSync(join(T, 'bin', 'codex'), `#!/bin/sh
if [ "$1" = mcp ]; then [ -e "${T}/block-first" ] && echo x > "${login}/.desk-model-mismatch"; echo '[]'; exit 0; fi
if [ "$1 $2" = "exec --help" ]; then exit 0; fi
echo x >> "${T}/calls"
echo "provider: openai" >&2
[ -e "${T}/wrong-model" ] && { echo "model: gpt-other" >&2; sleep 20; }
echo "model: ${MODEL}" >&2
prev=""
for a in "$@"; do [ "$prev" = --output-last-message ] && echo ANSWER > "$a"; prev="$a"; done
`, { mode: 0o755 });
writeFileSync(join(T, 'bin', 'claude'), '#!/bin/sh\necho \'{"loggedIn":true}\'\n', { mode: 0o755 });
const config = (lever, model = MODEL) => {
  const p = join(T, `lever-${lever}-${model}.md`);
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
| Codex review | \`none\` | \`finder=${model}:medium refuter=${model}:low timeout=10\` |
`);
  return p;
};
const [OFF, ON] = [config('none'), config('codex')];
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
t('AC2 with the codex lever on it is the same fault', [r.status, r.ran, r.err.includes(`desk-codex: config fault: native-worker-config.py refused the Codex call: ${why}; arguments: exec --sandbox read-only --skip-git-repo-check -m ${MODEL} -c model_reasoning_effort="low" --output-last-message … (the refuter's)\n`)], [78, false, true]);
t('AC2 and the same item, met again on another call', [readRefusal(state).at === at, items().length, items()[0]?.item.putOffNeed === one?.item.putOffNeed], [true, 1, true]);

// What a refusal says of settings whose text holds a path, a value or markup: the setting, and none of it.
for (const [what, text, says] of [
  ['a table named twice', '[projects."/mnt/c/Users/SECRET/x"]\n[projects."/mnt/c/Users/SECRET/x"]\n', 'unreadable TOML at line 2, column '],
  ['a table written as an array', '[shell_environment_policy]\nset = ["TOKEN=SECRET"]\n', 'set is not a table'],
  ['a name that is a link', '[features]\n"[SECRET](https://example.invalid)" = true\n', 'custom feature policy (a name with other characters)'],
  ['a file that is not text', Buffer.from([0x53, 0xff, 0xfe]), 'its check failed (UnicodeDecodeError)'],
]) {
  writeFileSync(toml, text);
  const { err } = review();
  t(`AC2 ${what} is refused without its text`, [err.includes(`native-worker-config.py refused the Codex call: ${says}`), /SECRET|example/.test(err + readRefusal(state).text)], [true, false]);
}

writeFileSync(toml, APP);
for (const [lever, call] of [['none', review], ['codex', refute]]) {
  r = call({ DESK_CONFIG: config(lever, 'gpt-5.5'), CODEX_HOME: join(T, 'mixed-catalog') });
  t(`AC2 lever ${lever}: a listed model desk cannot verify in the review row is put down to that row, not to the login`,
    [r.status, r.ran, /config fault: worker-policy\.mjs refused the Codex call: gpt-5\.5 is not a model desk can verify; arguments: exec .* -m gpt-5\.5 /.test(r.err), readRefusal(state).fix.startsWith('Set config §3b Codex review')], [78, false, true, true]);
  r = call({ CODEX_HOME: join(T, 'no-catalog') });
  t(`AC2 lever ${lever}: so is an unreadable catalog, named`, [r.status, r.ran, r.err.includes("config fault: worker-policy.mjs refused the Codex call: the login's model catalog is unreadable; arguments: exec "), items().length], [78, false, true, 1]);
  r = call({ CODEX_HOME: join(T, 'old-catalog') });
  t(`AC2 lever ${lever}: so is a model the catalog does not list with none to fall back on, and not by the catalog's path`,
    [r.status, r.ran, r.err.includes(`config fault: worker-policy.mjs refused the Codex call: the login's catalog does not list ${MODEL}; arguments: exec `), r.err.includes(T), items().length], [78, false, true, false, 1]);
}
const pin = join(T, 'claude-reviews.md');
writeFileSync(pin, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| codex | main | ${login} | default |\n| claude | rev | ${join(T, 'claude-rev')} | unused |\n\n| Repo | Coding | Reviews |\n|---|---|---|\n| acme__widgets | - | claude rev |\n`);
r = run('codex-exec.mjs', ['review', '--cd', repo, '--codex-only', PROMPT], { DESK_SUBSCRIPTIONS: pin, DESK_REPO_OVERRIDE: 'acme/widgets' });
t('DS-2045 a call for Codex alone is refused where the reviews subscription is not a Codex one, and leaves the item as it was',
  [r.status, r.ran, r.err.includes("config fault: codex-exec.mjs refused the Codex call: the repo's reviews subscription is not a Codex one"), readRefusal(state).policy], [78, false, true, 'worker-policy.mjs']);

for (const [lever, call] of [['off', review], ['on', refute]]) {
  r = call({ OPENAI_BASE_URL: 'https://SECRET.example' });
  t(`AC2 lever ${lever}: a variable the policy refuses is named, never its value`, [r.status, /config fault: worker-policy\.mjs refused the Codex call: the environment sets OPENAI_BASE_URL, .*; arguments: exec /.test(r.err), /SECRET/.test(r.err)], [78, true, false]);
}
t('AC2 another cause is listed in its place, asked again where the first was put off', [items().length, items()[0]?.item.putOffNeed === one?.item.putOffNeed], [1, false]);
r = refute();
t('a call the policy lets through drops the item', [r.status, r.out, items().length], [0, 'ANSWER\n', 0]);

const slow = join(login, '.desk-slow-starts');
writeFileSync(slow, JSON.stringify({ count: 3, at: 1, until: Date.now() + 600_000, slug: null }));
r = review();
t('a login held after slow starts says so, exit 127, and is left to its own needs-you item', [r.status, r.ran, /codex-exec: codex did not start: codex-holds\.mjs refused the Codex call: this Codex login is held until .* as they started; arguments: exec /.test(r.err), items().length], [127, false, true, 0]);
rmSync(slow);
writeFileSync(join(login, '.desk-model-mismatch'), 'x\nstartup model mismatch\n\n');
r = review();
t('a blocked login says so, exit 127, and is left to its own needs-you item', [r.status, r.err.includes('codex-exec: codex did not start: codex-holds.mjs refused the Codex call: a call on this login reported another model'), items().length], [127, true, 0]);

// With the codex lever on, a block read before the call is a wait; one that begins during it is named.
const levered = (...args) => run('desk-codex.mjs', args, { DESK_CONFIG: ON });
for (const [how, flag, started] of [['codex reports another model as it starts', 'wrong-model', true], ['another call blocks the login', 'block-first', false]]) {
  for (const args of [['probe'], ['finder', PROMPT], ['refuter', PROMPT]]) {
    rmSync(join(login, '.desk-model-mismatch'), { force: true });
    writeFileSync(join(T, flag), '');
    r = levered(...args);
    rmSync(join(T, flag));
    t(`AC2 lever on: ${how} during the ${args[0]}'s call, which names the policy, why and the arguments, exit 127`,
      [r.status, r.out, r.ran, /desk-codex: codex did not start: codex-holds\.mjs refused the Codex call: a call on this login reported another model or provider, .*; arguments: exec --sandbox read-only .* -m gpt-6\.2-sol /.test(r.err), r.err.includes('Worker held'), items().length],
      [127, '', started, true, false, 0]);
  }
}

t('the longest refusal fits the results file\'s codex.fault', `config fault: ${refusal({ policy: 'native-worker-config.py', why: 'w'.repeat(500) }, ['exec', 'a'.repeat(500), '--']).text} (the refuter's)`.length <= 400, true);

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
