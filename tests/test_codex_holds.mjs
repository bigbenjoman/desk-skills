// suite: DS-1936 a slow Codex start fails its own call, and only a wrong model blocks the login
// layer: L2
// covers: desk/bin/codex-holds.mjs desk/bin/codex-exec.mjs desk/bin/worker-policy.mjs desk/bin/desk-codex.mjs desk/bin/needs-you-logins.mjs desk/bin/review-wait.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codexExec, execArgs } from '../desk/bin/codex-exec.mjs';
import { SILENT, SLOW_HOLD_MS, START_LIMIT_MS, loginStop, mismatchFile, slowFile, slowHold, startSilent, takeStart } from '../desk/bin/codex-holds.mjs';
import { POLICY_FLAGS, codexCliFault } from '../desk/bin/host-eligibility.mjs';
import { repoLogin } from '../desk/bin/pass/start-login.mjs';
import { reviewWaitOf, reviewWaitQuestion, reviewWaitText } from '../desk/bin/review-wait.mjs';
import { HOLD, routeGuard } from '../desk/bin/worker-policy.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const MODEL = 'gpt-6.2-sol';
const T = scratch('codex-holds-');
const PATH = [T, dirname(process.execPath), '/usr/bin', '/bin'].join(':');

// A Codex login: its own folder, and an environment whose HOME is the scratch one.
const login = (name) => {
  const dir = join(T, '.codex-logins', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
  writeFileSync(join(dir, 'config.toml'), `model = "${MODEL}"\n`);
  writeFileSync(join(dir, 'models_cache.json'), JSON.stringify({ models: [{ slug: MODEL }] }));
  return { dir, env: { HOME: T, CODEX_HOME: dir, PATH } };
};
// The fake codex: `silent` never reports its route, `quiet` exits 0 having reported none, `half` reports
// its provider alone, `slow` reports it after a second, `wrong` reports another model, `drift` is silent
// with a session log on another model, `held` is silent and leaves a process outside its group holding
// its stderr open.
writeFileSync(join(T, 'codex'), `#!/bin/sh
if [ "$1" = mcp ]; then echo '[]'; exit 0; fi
echo x >> "${T}/calls"
echo answer > "${T}/last"
mode="$(cat "${T}/mode")"
case "$mode" in
  silent) sleep 20 ;;
  quiet) exit 0 ;;
  half) echo "provider: openai" >&2; sleep 20 ;;
  slow) sleep 1 ;;
  wrong) echo "model: gpt-other" >&2; sleep 20 ;;
  drift) mkdir -p "$CODEX_HOME/sessions/2026/12/24"
    printf '{"type":"session_meta","payload":{"cwd":"%s"}}\\n{"type":"turn_context","payload":{"model":"gpt-other"}}\\n' "${T}" > "$CODEX_HOME/sessions/2026/12/24/rollout-1.jsonl"
    sleep 20 ;;
  fail) echo "no network" >&2; exit 1 ;;
  held) perl -MPOSIX -e 'POSIX::setsid(); sleep 30' & sleep 20 ;;
esac
echo "provider: openai" >&2
echo "model: ${MODEL}" >&2
`, { mode: 0o700 });
const last = join(T, 'last');
const calls = () => (existsSync(join(T, 'calls')) ? readFileSync(join(T, 'calls'), 'utf8').trim().split('\n').length : 0);
const call = (l, mode, startLimit = 700) => {
  writeFileSync(join(T, 'mode'), mode);
  rmSync(last, { force: true });
  return codexExec({ args: execArgs({ sandbox: 'read-only', model: MODEL, last, prompt: 'test' }), last, cwd: T, env: l.env, timeout: 15, startLimit });
};
const count = (l) => JSON.parse(readFileSync(slowFile(l.dir), 'utf8')).count;
// The login's hold as if it had begun `ms` earlier.
const age = (l, ms) => { const s = JSON.parse(readFileSync(slowFile(l.dir), 'utf8')); writeFileSync(slowFile(l.dir), JSON.stringify({ ...s, until: s.until - ms })); };

// AC5
t('AC5 a call has at least 60 seconds to report its model', START_LIMIT_MS >= 60_000, true);
const a = login('a');
t('AC5 a slow start inside the limit is used', [(await call(a, 'slow', 8000)).message.trim(), existsSync(slowFile(a.dir))], ['answer', false]);

// AC1
let r = await call(a, 'silent');
t('AC1 a call that reports nothing in time fails, its output unused', [r.code !== 0, r.message, r.error], [true, '', SILENT]);
t('AC1 and the login is not blocked', [existsSync(mismatchFile(a.dir)), slowHold(a.dir)], [false, null]);
t('AC1 so the next call runs, and ends the run', [(await call(a, 'ok', 8000)).message.trim(), existsSync(slowFile(a.dir))], ['answer', false]);
r = await call(a, 'half');
t('AC1 a provider with no model is no report', [r.error, existsSync(mismatchFile(a.dir)), count(a)], [SILENT, false, 1]);
r = await call(a, 'quiet', 8000);
t('AC1 nor is an exit 0 that reported neither', [r.error, r.message, count(a)], [SILENT, '', 2]);
r = await call(a, 'fail', 8000);
t('a call that fails by itself before reporting is neither counted nor a clean start', [r.code, r.tail.trim(), count(a)], [1, 'no network', 2]);
r = await call(login('e'), 'held', 2000);
t('AC1 a silent call whose stderr another process holds open still ends before its timeout', [r.error, r.timedOut], [SILENT, false]);
await call(a, 'ok', 8000);
await call(a, 'silent');
t('AC2 silent calls either side of one that reported are not in a row', count(a), 1);

// AC2
const b = login('b');
for (let i = 0; i < 3; i++) await call(b, 'silent');
const lifts = slowHold(b.dir) - Date.now();
t('AC2 the third in a row holds the login for 10 minutes', [SLOW_HOLD_MS, lifts > SLOW_HOLD_MS - 30_000 && lifts <= SLOW_HOLD_MS], [600_000, true]);
let ran = calls();
r = await call(b, 'ok', 8000);
t('AC2 a held login starts no call, and says until when', [/^this Codex login is held until \d{4}-.*Z: /.test(r.error), r.message, calls() - ran], [true, '', 0]);
const waits = [];
const coding = { repoSub: { codex: { tool: 'codex', name: 'b', dir: b.dir } }, checkLogin: () => ({ state: 'signed in' }), codexReading: () => ({ until: null }), nativeModel: () => MODEL, sayWait: (cause, line) => waits.push([cause, line]) };
t('AC2 new coding work on a held login waits for it, and no ticket fails', [repoLogin(coding), waits.length, waits[0]?.[0], /new work waits: Codex b is held until /.test(waits[0]?.[1])], [null, 1, 'timer', true]);
t('AC2 another login is not held', (await call(a, 'ok', 8000)).message.trim(), 'answer');
t('AC3 a wrong model read during the hold still blocks the login', typeof routeGuard(b.env), 'function');
const began = loginStop(b.dir).at;
age(b, SLOW_HOLD_MS);
await call(b, 'silent');
t('AC2 the one call tried after it, silent too, holds the login again in the same run', [slowHold(b.dir) > Date.now() + SLOW_HOLD_MS - 30_000, loginStop(b.dir).at === began], [true, true]);
age(b, SLOW_HOLD_MS);
t('AC2 only one call is let through once the hold lapses', [takeStart(b.dir), takeStart(b.dir) > Date.now()], [null, true]);
age(b, SLOW_HOLD_MS);
r = await call(b, 'ok', 8000);
t('AC2 and one that reports its model lifts it', [r.message.trim(), loginStop(b.dir)], ['answer', null]);

// AC3
const c = login('c');
r = await call(c, 'wrong', 8000);
t('AC3 another model at start-up blocks the login', [r.error, readFileSync(mismatchFile(c.dir), 'utf8').split('\n')[1]], [HOLD, 'startup model mismatch']);
ran = calls();
t('AC3 until a person clears it: no call starts', [(await call(c, 'ok', 8000)).error, calls() - ran], [HOLD, 0]);
const d = login('d');
r = await call(d, 'drift');
t('AC3 a silent start whose session names another model blocks it too', [r.code, r.message, loginStop(d.dir)?.reason], [77, '', 'session route mismatch']);

// AC2 and AC4: the needs-you items, and what desk-codex and the pass say of a held login. Read in a child
// with this scratch HOME, as a pass lists them.
const now = Date.now();
for (let i = 0; i < 4; i++) startSilent(a.dir, { now, slug: 'acme__one' });
const items = () => {
  const js = `const m = await import(${JSON.stringify(join(BIN, 'needs-you.mjs'))}); const b = (slug) => ({ slug, stateDir: ${JSON.stringify(T)}, q: { tickets: {} } });`
    + ' console.log(JSON.stringify(m.codexStopItems([b("acme__two"), b("acme__one")], () => b("acme__two")).map((s) => ({ key: s.t.key, slug: s.r.slug, need: s.item.need, off: s.item.putOffNeed }))));';
  const x = spawnSync('node', ['--input-type=module', '-e', js], { cwd: T, encoding: 'utf8', env: { HOME: T, PATH, DESK_CONFIG_ROOT: join(T, 'config'), DESK_HOME: join(T, 'desk') } });
  return x.status === 0 ? JSON.parse(x.stdout) : [{ key: `exit ${x.status}: ${x.stderr}` }];
};
const listed = items();
const item = (l) => listed.filter((i) => i.key === `codex-stop:${l}`);
t('AC2 one item names the held login, in the batch of the repo whose call held it', [item('a').length, item('a')[0]?.slug, item('a')[0]?.need.startsWith('codex a is held: ')], [1, 'acme__one', true]);
t('AC4 one item names the blocked login, the reason and the command that clears it',
  [item('c').length, item('c')[0]?.need.startsWith('codex c is blocked (startup model mismatch): '), item('c')[0]?.need.endsWith(`run: rm ${mismatchFile(c.dir)}`)], [1, true, true]);
t('a login nothing stops has no item', item('b'), []);
startSilent(a.dir, { now: now + SLOW_HOLD_MS, slug: 'acme__one' });
const again = items().filter((i) => i.key === 'codex-stop:a');
t('AC2 held again it is the same single item, a put-off one staying put off', [again.length, again[0]?.off === item('a')[0]?.off, again[0]?.need === item('a')[0]?.need], [1, true, true]);
rmSync(mismatchFile(c.dir));
t('AC4 cleared, the item goes', items().some((i) => i.key === 'codex-stop:c'), false);

// DS-1935 AC1: this host's codex CLI lacking a flag desk passes, found by a review in acme__one.
{
  const bin = join(T, 'codex');
  const was = readFileSync(bin, 'utf8');
  const install = (version, help) => writeFileSync(bin, was.replace('#!/bin/sh\n', `#!/bin/sh\n[ "$1" = --version ] && { echo "codex-cli ${version}"; exit 0; }\n[ "$1 $2" = "exec --help" ] && { echo "Usage: codex exec"; echo "${help}"; exit 0; }\n`));
  const cli = () => items().filter((i) => i.key === 'codex-stop:host-cli');
  const every = POLICY_FLAGS.codex.join(' ');
  install('0.150.1', every.replace('--no-subagents', ''));
  t('DS-1935 a host no review has checked lists nothing', cli(), []);
  const file = join(T, 'desk', 'hosts', `${hostname()}.codex-cli.json`);
  codexCliFault({ env: { PATH }, file });
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), slug: 'acme__one' }));
  const [one, ...more] = cli();
  t('DS-1935 AC1 one item, in the batch of the repo that found it, names the version, the flag and the upgrade command',
    [more.length, one?.slug, one?.need.startsWith("this computer's codex-cli 0.150.1 does not accept --no-subagents, "), one?.need.endsWith('in a terminal: codex update')], [0, 'acme__one', true, true]);
  install('0.151.0', every.replace('--no-subagents', ''));
  t('DS-1935 AC1 an upgrade that still lacks it stays listed, naming the new version, and a put-off one is asked again', cli().map((i) => [i.slug, i.need.includes('codex-cli 0.151.0'), i.off === one?.off]), [['acme__one', true, false]]);
  install('0.180.0', every);
  t('DS-1935 AC1 one that accepts every flag drops it', cli(), []);
  // A version manager's shim: PATH's codex is a launcher whose own file no upgrade touches.
  const real = join(T, 'real-codex');
  const upgradeTo = (version, help) => { install(version, help); writeFileSync(real, readFileSync(bin, 'utf8'), { mode: 0o700 }); writeFileSync(bin, `#!/bin/sh\nexec "${real}" "$@"\n`); };
  upgradeTo('0.150.1', every.replace('--no-subagents', ''));
  const shim = () => codexCliFault({ env: { PATH }, file })?.version ?? null;
  const lacking = [shim(), cli().length];
  writeFileSync(real, readFileSync(real, 'utf8').replaceAll('0.150.1', '0.180.0').replace(every.replace('--no-subagents', ''), every));
  const upgraded = [cli().length, shim()];
  writeFileSync(real, readFileSync(real, 'utf8').replaceAll('0.180.0', '0.150.1').replace(every, every.replace('--no-subagents', '')));
  t('DS-1935 AC1 behind a launcher an upgrade does not rewrite, a fault clears and a new one is found', [lacking, upgraded, shim()], [['codex-cli 0.150.1', 1], [0, null], 'codex-cli 0.150.1']);
  t('DS-1935 the upgrade command follows how codex was installed', ['Caskroom/codex/0.150.1', 'lib/node_modules/@openai/codex/bin'].map((d) => {
    mkdirSync(join(T, d), { recursive: true });
    writeFileSync(join(T, d, 'codex'), '#!/bin/sh\n', { mode: 0o700 });
    return codexCliFault({ env: { PATH: join(T, d) }, run: (c, a) => (a.includes('--help') ? 'Usage: codex' : 'codex-cli 1'), file: join(T, 'other.json') }).upgrade;
  }), ['brew upgrade --cask codex', 'npm install -g @openai/codex@latest']);
}

const until = '2026-12-03T16:10:00.000Z';
const wait = reviewWaitOf({ question: reviewWaitQuestion('#4 Codex Pro', `this Codex login is held until ${until}: its last calls`) });
t('AC2 a review waiting on a held login is requeued when the hold lifts, and is not said to be at its limit', [wait?.until, reviewWaitText(wait).includes(`held after slow starts until ${until}`)], [until, true]);

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
