// suite: usage pace (a pass holds new spawns while 7-day usage runs ahead of an even weekly pace)
// layer: L3
// usage-pace.mjs with a fixed clock against fake worker logs carrying rate_limit_event lines, then the
// real pass.mjs, with stub claude, gh, setup-worktree and spawn-worker, once per acceptance criterion.
// A throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT: nothing touches your real state.
import { mkdirSync, writeFileSync, readFileSync, symlinkSync, utimesSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-usage-pace-');
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), DESK_LOCK_DIR: join(T, 'locks') };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'CLAUDE_CODE_SESSION_ID', 'AUTOPILOT_DRY_RUN', 'AUTOPILOT_RERUN', 'AUTOPILOT_PORT_FLOOR',
  'AUTOPILOT_MIN_AVAIL_GB', 'AUTOPILOT_BATCH_BUDGET_USD', 'DESK_UPLOAD_APPROVED', 'DESK_USAGE_DIR', 'DESK_AUTOPILOT_WORKER',
  'CLAUDE_CONFIG_DIR', 'CODEX_HOME']) delete process.env[k];
Object.assign(process.env, env);
mkdirSync(env.DESK_LOCK_DIR, { recursive: true });
// Imported after the environment is set: desk-env reads HOME once.
const P = await import(join(BIN, 'usage-pace.mjs'));

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
// One rate_limit_event line, as real workers write it (tests/fixtures/usage-limit-allowed.json).
const event = (utilization, resetsAt) => JSON.stringify({
  type: 'rate_limit_event',
  rate_limit_info: { status: 'allowed', resetsAt: 1, rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 1 }, seven_day: { utilization, resetsAt } } },
});
const resetIn = (now, ms) => Math.round((now + ms) / 1000);
// A worker log in `state` holding `lines`, last written `ago` ms before the real clock.
function log(state, name, lines, ago = 0) {
  mkdirSync(join(state, 'logs'), { recursive: true });
  const path = join(state, 'logs', `${name}.log`);
  writeFileSync(path, `${lines.join('\n')}\n`);
  const at = (Date.now() - ago) / 1000;
  utimesSync(path, at, at);
}

// ---- the module, with a fixed clock --------------------------------------------------------
const NOW = Date.UTC(2026, 9, 22, 18, 0);
t('the row unset is a headroom of 5', JSON.stringify(P.pacingSetting(null)), '{"headroom":5}');
t('a number is a headroom in points', JSON.stringify(P.pacingSetting(' 10 ')), '{"headroom":10}');
t('off is off', JSON.stringify(P.pacingSetting('OFF')), '{"off":true}');
t('anything else is bad, naming the row', /Usage pacing headroom \(points\)" is "5 points"/.test(P.pacingSetting('5 points').bad), true);
t('pace with 3.5 days left is 50%', P.paceAt(resetIn(NOW, 3.5 * DAY), NOW), 50);
t('pace just after a reset is 0%', Math.round(P.paceAt(resetIn(NOW, 7 * DAY), NOW)), 0);
t('a top-level event is read', JSON.stringify(P.windowEvents(event(0.4, 100)).map((e) => e.seven_day)), '[{"utilization":0.4,"resetsAt":100}]');
t('the event quoted inside a tool result is not', P.windowEvents(`{"type":"user","content":${JSON.stringify(event(0.9, 100))}}`).length, 0);
const at = (u, ms) => ({ utilization: u, resetsAt: resetIn(NOW, ms) });
const pace = (setting, usage) => P.usagePace({ setting: P.pacingSetting(setting), usage, now: NOW });
t('AC1 unit: 40% at pace 50 spawns', JSON.stringify(pace(null, at(0.4, 3.5 * DAY))), '{"hold":false,"bad":null,"line":"usage: 7-day 40%, pace 50%"}');
t('AC2 unit: 62% at pace 50 + 5 holds', JSON.stringify(pace('5', at(0.62, 3.5 * DAY))), '{"hold":true,"bad":null,"line":"usage: 7-day 62%, pace 50% + 5: holding spawns"}');
t('at exactly pace + headroom it still spawns', pace('5', at(0.55, 3.5 * DAY)).hold, false);
t('AC3 unit: no reading spawns and says so', JSON.stringify(pace(null, null)), '{"hold":false,"bad":null,"line":"usage: no recent data"}');
t('AC4 unit: off spawns ahead of pace and says off', JSON.stringify(pace('off', at(0.9, 3.5 * DAY))), '{"hold":false,"bad":null,"line":"usage: 7-day 90%, pace 50%, pacing off (config §3b \\"Usage pacing headroom (points)\\")"}');
t('AC5 unit: a bad row holds', pace('lots', at(0.1, 3.5 * DAY)).hold && !!pace('lots', null).bad, true);
t('AC7 unit: a reading whose window reset is unknown, and spawns', /^usage: no recent data \(the newest reading's 7-day window reset at /.test(pace('5', at(0.99, -HOUR)).line) && !pace('5', at(0.99, -HOUR)).hold, true);

// Logs: the 6-hour window, and the newest reading across every repo's state directory.
const root = join(env.HOME, '.desk-autopilot');
const A = join(root, 'acme__a');
const B = join(root, 'acme__b');
const real = Date.now();
log(A, 'A-1', [event(0.3, resetIn(real, 2 * DAY)), event(0.4, resetIn(real, 2 * DAY))], HOUR);
log(B, 'B-1', [event(0.62, resetIn(real, 2 * DAY))]);
t('AC6 unit: the newest reading across both repos', JSON.stringify(P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real })), JSON.stringify({ utilization: 0.62, resetsAt: resetIn(real, 2 * DAY) }));
log(B, 'B-1', [event(0.9, resetIn(real, -DAY))]);
t('DS-342 AC3 unit: a newest reading whose window has reset is kept, and reads as reset', P.usagePace({ setting: P.pacingSetting('5'), usage: P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real }), now: real }).line.startsWith('usage: no recent data (the newest reading'), true);
// Two subscriptions: the one left behind (A-1, an hour ago) resets later than the one in use (B-1).
const both = (five, seven) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { ...(five && { five_hour: five }), ...(seven && { seven_day: seven }) } } });
const win = (utilization, ms) => ({ utilization, resetsAt: resetIn(real, ms) });
log(A, 'A-1', [both(win(0.2, 4 * HOUR), win(0.38, 5 * DAY))], HOUR);
log(B, 'B-1', [both(win(0.1, 4 * HOUR), win(0.94, 2 * DAY))]);
const reading = () => P.newestReading({ dirs: P.stateDirs({ self: A, root }), now: real });
t('DS-342 AC1 unit: both windows come from the newest event, not the latest reset', JSON.stringify([reading().five_hour, reading().seven_day]), JSON.stringify([win(0.1, 4 * HOUR), win(0.94, 2 * DAY)]));
t('DS-342 AC4 unit: weekly pacing judges on the same 7-day reading', JSON.stringify(P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real })), JSON.stringify(reading().seven_day));
// After a switch with no worker running, desk-q's probe alone holds the subscription in use: a pass
// reads it as desk-q does.
const U = await import(join(BIN, 'usage-probe.mjs'));
mkdirSync(P.usageDir(), { recursive: true });
writeFileSync(P.probeLog(), `${both(win(0.3, 4 * HOUR), win(0.97, DAY))}\n`);
const shown = U.readUsage({ dirs: P.stateDirs({ self: A, root }), now: real }).seven_day;
t('DS-342 AC4 unit: a probe reading newer than every worker log is the one both judge on',
  JSON.stringify([P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real }), shown]), JSON.stringify([win(0.97, DAY), win(0.97, DAY)]));
rmSync(P.usageDir(), { recursive: true, force: true });
// A window the newest event lists but cannot be read, or an event with no unifiedWindows, is not a
// subscription without that window: the newest event that has it gives it.
const bare = (windows) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', resetsAt: resetIn(real, HOUR), ...(windows && { unifiedWindows: windows }) } });
log(B, 'B-1', [both(win(0.05, 4 * HOUR), win(0.9, 2 * DAY)), bare({ five_hour: win(0.1, 4 * HOUR), seven_day: { status: 'allowed' } })]);
t('DS-342 AC2 unit: a window the newest event lists but cannot read comes from the newest event that has it', JSON.stringify([reading().five_hour, reading().seven_day, reading().none]), JSON.stringify([win(0.1, 4 * HOUR), win(0.9, 2 * DAY), []]));
log(B, 'B-1', [both(win(0.05, 4 * HOUR), win(0.9, 2 * DAY)), bare(null)]);
t('DS-409 AC3 unit: an event with no unifiedWindows, naming one window, leaves both to the newest event that has them', JSON.stringify([reading().five_hour, reading().seven_day, reading().none]), JSON.stringify([win(0.05, 4 * HOUR), win(0.9, 2 * DAY), []]));
// A subscription with no 5-hour window lists seven_day alone: five_hour is none, not an older reading.
log(B, 'B-1', [both(win(0.97, 4 * HOUR), win(0.54, 2 * DAY)), both(null, win(0.54, 5 * DAY))]);
t('DS-409 AC1 unit: a window the newest event\'s unifiedWindows leaves out is none, not the older event\'s', JSON.stringify([reading().five_hour, reading().seven_day, reading().none]), JSON.stringify([null, win(0.54, 5 * DAY), ['five_hour']]));
// The same switch with a real event from a subscription with no 5-hour window (tests/fixtures/usage-limit-seven-day-only.json).
log(B, 'B-1', [both(win(0.97, 4 * HOUR), win(0.54, 2 * DAY)), readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'usage-limit-seven-day-only.json'), 'utf8').trim()]);
t('DS-409 AC1 unit: a recorded seven_day-only event leaves five_hour none', JSON.stringify([reading().five_hour, reading().seven_day, reading().none]), JSON.stringify([null, { utilization: 0.12, resetsAt: 1793901600 }, ['five_hour']]));
log(B, 'B-1', [both(win(0.97, 4 * HOUR), win(0.54, 2 * DAY)), both(null, win(0.54, 5 * DAY))]);
t('DS-409 and weekly pacing still reads its 7-day window', JSON.stringify(P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real })), JSON.stringify(win(0.54, 5 * DAY)));
// Every other window: the recorded overage one (tests/fixtures/usage-windows-overage.jsonl), with a
// model's own window and a key desk has never seen added to it, as no event here has carried either.
{
  const [overage, plain] = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'usage-windows-overage.jsonl'), 'utf8').trim().split('\n');
  const ev = JSON.parse(overage);
  Object.assign(ev.rate_limit_info.unifiedWindows, { seven_day_opus: { utilization: 0.81, resetsAt: 1796637600, status: 'allowed' }, lunar_cycle: { utilization: 0.07, resetsAt: 1796637600, status: 'allowed' } });
  log(B, 'B-1', [JSON.stringify(ev)]);
  t('DS-1448 AC1 AC2 AC3 unit: a model window, the overage window and an unknown key are each kept under its own key',
    JSON.stringify([reading().seven_day, reading().none, reading().others]),
    JSON.stringify([{ utilization: 0.5, resetsAt: 1796637600 }, ['five_hour'], { seven_day_overage_included: { utilization: 0.5, resetsAt: 1796637600 }, seven_day_opus: { utilization: 0.81, resetsAt: 1796637600 }, lunar_cycle: { utilization: 0.07, resetsAt: 1796637600 } }]));
  t('DS-1448 AC1 unit: and listed among the windows the event names', JSON.stringify(P.windowEvents(JSON.stringify(ev))[0].named), JSON.stringify(['seven_day', 'seven_day_overage_included', 'seven_day_opus', 'lunar_cycle']));
  log(B, 'B-1', [overage, plain]);
  t('DS-1448 a window the newest recorded event leaves out is not an older event\'s', JSON.stringify([reading().seven_day?.utilization, reading().others ?? null]), '[0.5,null]');
  const onlyOther = { type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day_overage_included: { utilization: 0.6, resetsAt: 1796637600 } } } };
  log(B, 'B-1', [plain, JSON.stringify(onlyOther)]);
  t('DS-1448 a newest event of other windows alone leaves the 7-day reading and its none as they were', JSON.stringify([reading().seven_day?.utilization, reading().none, reading().others]),
    JSON.stringify([0.5, ['five_hour'], { seven_day_overage_included: { utilization: 0.6, resetsAt: 1796637600 } }]));
  log(B, 'B-1', [both(win(0.2, 4 * HOUR), win(0.4, 2 * DAY))]);
  t('DS-1448 AC6 unit: a reading of the two windows alone is the shape it always was', JSON.stringify(Object.keys(reading())), '["five_hour","seven_day","at","none"]');
}
// A window only an older log can give keeps that log's time, so its age is not the newest log's.
log(B, 'B-1', [bare({ five_hour: { status: 'allowed' }, seven_day: win(0.4, 2 * DAY) })]);
t('DS-1829 a window read from an older log than the newest carries its own time', [reading().five_hour?.utilization, Object.keys(reading().older ?? {}).join(), Math.round((reading().at - reading().older?.five_hour) / HOUR)].join(' '), '0.2 five_hour 1');
// A log over the 1 MB tail: the tail's newest reading, and the whole log when the tail has none.
const filler = Array(12000).fill(JSON.stringify({ type: 'user', pad: 'x'.repeat(100) }));
log(A, 'A-1', [event(0.3, resetIn(real, 2 * DAY)), ...filler, event(0.45, resetIn(real, 2 * DAY)), ...filler.slice(0, 10)]);
rmSync(join(B, 'logs'), { recursive: true });
t('a long log is read from its tail', P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real }).utilization, 0.45);
log(A, 'A-1', [event(0.35, resetIn(real, 2 * DAY)), ...filler]);
t('a long log whose tail has no reading is read whole', P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real }).utilization, 0.35);
log(A, 'A-1', [event(0.4, resetIn(real, 2 * DAY))], 7 * HOUR);
log(B, 'B-1', ['{"type":"assistant"}'], 0);
t('AC3 unit: a log last written over 6 hours ago does not count', P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real }), null);
t('DS-465 AC4 unit: a wider `recent` reads it', P.newestReading({ dirs: P.stateDirs({ self: A, root }), now: real, recent: P.WEEK_MS }).seven_day?.utilization, 0.4);
writeFileSync(join(B, 'logs', 'B-2.log.round1.gz'), gzipSync(`${event(0.5, resetIn(real, 2 * DAY))}\n`));
t('a round moved aside gzipped is read too', P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real })?.utilization, 0.5);
// Every pass is a new process, and gunzipping each recent round again is most of a pass's own CPU.
// A log's events are kept on disk by its path, size, modified time and inode, so a new process reads an unchanged round from there. Its bytes are swapped for garbage of the same length, its time
// put back: only the cache can still give 0.55.
{
  process.env.DESK_USAGE_DIR = join(T, 'usage-794');
  mkdirSync(P.usageDir(), { recursive: true });
  const gz = join(B, 'logs', 'B-3.log.round1.gz');
  const s = Math.ceil(Date.now() / 1000) + 2;
  const body = gzipSync(`${event(0.55, resetIn(real, 2 * DAY))}\n`);
  writeFileSync(gz, body); utimesSync(gz, s, s);
  t('DS-794 the round is read', P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real })?.utilization, 0.55);
  t('DS-794 and its events are kept on disk', JSON.stringify(JSON.parse(readFileSync(P.eventsCachePath(), 'utf8'))[gz]?.events?.map((e) => e.seven_day?.utilization)), '[0.55]');
  writeFileSync(gz, Buffer.alloc(body.length, 0x78)); utimesSync(gz, s, s);
  const child = (extra = {}) => spawnSync(process.execPath, ['--input-type=module', '-e',
    `const P = await import(${JSON.stringify(join(BIN, 'usage-pace.mjs'))}); console.log(P.newestUsage({ dirs: P.stateDirs({ self: ${JSON.stringify(A)}, root: ${JSON.stringify(root)} }), now: ${real} })?.utilization ?? null);`],
  { encoding: 'utf8', env: { ...process.env, ...extra } }).stdout.trim();
  t('DS-794 a new process takes the unchanged round from the cache, not by gunzipping it', child(), '0.55');
  t('DS-794 with no cache it would have read the round again (the garbage is no reading)', child({ DESK_USAGE_DIR: join(T, 'usage-794-none') }), '0.5');
  utimesSync(gz, s + 1, s + 1);
  t('DS-794 a round whose time changed is read again', child(), '0.5');
  // That read failed (the bytes are not gzip), so nothing was kept for it: the round readable again at
  // the same size, time and inode is read, not taken as no reading from the cache.
  writeFileSync(gz, body); utimesSync(gz, s + 1, s + 1);
  t('DS-794 a read that failed is kept nowhere, so the next process reads the round again', child(), '0.55');
  // A live log can be rewritten at the same size within the same millisecond, so only rounds go on disk.
  const live = join(B, 'logs', 'B-4.log');
  writeFileSync(live, `${event(0.61, resetIn(real, 2 * DAY))}\n`); utimesSync(live, s + 3, s + 3);
  t('DS-794 a live log is read', P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real })?.utilization, 0.61);
  writeFileSync(live, `${event(0.62, resetIn(real, 2 * DAY))}\n`); utimesSync(live, s + 3, s + 3);
  t('DS-794 a live log rewritten at the same size and time is read again by a new process', child(), '0.62');
  rmSync(live);
  rmSync(gz);
  delete process.env.DESK_USAGE_DIR;
}
// A named batch's logs sit under its repo's state directory, in batches/<name>/.
const dirsOf = (self) => JSON.stringify(P.stateDirs({ self, root }).sort());
t('DS-305 AC5 unit: with only standing batches, the directories are the repos\'', dirsOf(A), JSON.stringify([A, B]));
const X = join(A, 'batches', 'X-1');
utimesSync(join(B, 'logs', 'B-2.log.round1.gz'), (real - HOUR) / 1000, (real - HOUR) / 1000);
log(X, 'X-2',[event(0.7, resetIn(real, 2 * DAY))]);
mkdirSync(join(A, 'batches', '.done', 'X-0'), { recursive: true });
t('DS-305 a named batch is listed, an archived one is not', dirsOf(A), JSON.stringify([A, X, B].sort()));
t('DS-305 AC3 unit: a named batch\'s worker logs count', P.newestUsage({ dirs: P.stateDirs({ self: A, root }), now: real })?.utilization, 0.7);
t('DS-305 AC3 unit: and from inside the named batch, its repo\'s do too', P.stateDirs({ self: X, root }).includes(A), true);
rmSync(root, { recursive: true, force: true });

// ---- the real pass.mjs ---------------------------------------------------------------------
// A world for passes: a DESK_HOME whose bin holds the real queue scripts beside stubs, and this repo
// with one running worker and one ready ticket. -> { state, run }, where run() resolves to the output.
let floor = 46100;
function world({ pacing, sub } = {}) {
  rmSync(join(T, 'w'), { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
  rmSync(env.DESK_HOME, { recursive: true, force: true });
  const W = join(T, 'w');
  const bin = join(env.DESK_HOME, 'bin');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(W, 'stub'), { recursive: true });
  for (const f of ['queue.mjs', 'harvest.mjs', 'desk-env.mjs', 'batch-state.mjs', 'briefing.mjs']) symlinkSync(join(BIN, f), join(bin, f));
  writeFileSync(join(bin, 'setup-worktree.sh'), 'mkdir -p "$WT_DIR/$2"; echo "[setup-worktree] worktree=$WT_DIR/$2"; echo "[setup-worktree] branch=$3"\n');
  writeFileSync(join(bin, 'spawn-worker.sh'), 'if [ "$3" = preflight ]; then echo "[preflight] pass"; else echo "[spawn] ticket=$1"; fi\n');
  writeFileSync(join(W, 'stub', 'claude'), `#!/bin/sh
if [ "$1 $2" = "auth status" ]; then echo '{"loggedIn":true}'; else echo '[{"sessionId":"live-1"}]'; fi
`, { mode: 0o755 });
  writeFileSync(join(W, 'stub', 'gh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const slug = 'acme__widgets';
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(W, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n  email = t@example.com\n  name = t\n');
  spawnSync('git', ['init', '-q', '-b', 'main', join(W, 'repo')], { env: gitEnv });
  spawnSync('git', ['-C', join(W, 'repo'), 'commit', '-q', '--allow-empty', '-m', 'init'], { env: gitEnv });
  mkdirSync(join(W, 'wt'), { recursive: true });
  const state = join(root, slug);
  mkdirSync(join(state, 'logs'), { recursive: true });
  const config = join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md');
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, [
    '## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
    '## 2. Paths', '| Field | Value |', '|---|---|', `| Primary repo root | \`${join(W, 'repo')}\` |`, `| Worktrees directory | \`${join(W, 'wt')}\` |`, '',
    '## 3. Permissions', '| Key | Capability | Recommended | Your setting |', '|---|---|---|---|', '| `autopilot-workers` | Run workers | `yes` | `yes` |', '',
    '## 3b. Cost and autonomy', '| Field | Recommended | Your setting |', '|---|---|---|', '| Autopilot worker concurrency | `2 / 3` | `2 / 3` |',
    ...(pacing ? [`| Usage pacing headroom (points) | \`5\` | \`${pacing}\` |`] : []), ...(sub ? [`| Subscription | \`default\` | \`${sub.email}\` |`] : []), '',
  ].join('\n'));
  const q = join(env.DESK_HOME, 'repos', slug, 'queue.json');
  mkdirSync(dirname(q), { recursive: true });
  writeFileSync(q, JSON.stringify({ version: 1, batch: slug, tickets: {
    'R-1': { key: 'R-1', state: 'running', session_id: 'live-1', branch: 'fix/R-1' },
    'Y-1': { key: 'Y-1', state: 'triaged', open_questions: 0, branch: 'fix/Y-1' },
  } }));
  const penv = { ...gitEnv, PATH: `${join(W, 'stub')}:${process.env.PATH}`, DESK_CONFIG: config, DESK_QUEUE: q, DESK_AUTOPILOT_STATE: state,
    WT_DIR: join(W, 'wt'), AUTOPILOT_MIN_AVAIL_GB: '0', AUTOPILOT_HEALTH_CHECKS: 'off', AUTOPILOT_ORCHESTRATOR: 'test', AUTOPILOT_PORT_FLOOR: String(floor += 100),
    ...(sub ? { DESK_SUBSCRIPTIONS: sub.file } : {}) };
  const run = () => new Promise((res) => {
    const c = spawn('node', [join(BIN, 'pass.mjs')], { env: penv, cwd: join(W, 'repo') });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', () => res(out));
  });
  const ticket = (k) => JSON.parse(readFileSync(q, 'utf8')).tickets[k].state;
  return { state, run, ticket };
}
const soon = (days) => resetIn(Date.now(), days * DAY);

// AC1: 40% with 3.5 days left, headroom 5.
let w = world({ pacing: '5' });
log(w.state, 'R-1', [event(0.4, soon(3.5))]);
let out = await w.run();
t('pass AC1: it spawns as usual', w.ticket('Y-1'), 'running');
t('pass AC1: it reports usage and pace', /^usage: 7-day 40%, pace 50%$/m.test(out), true);

// AC2: 62% with 3.5 days left, headroom 5.
w = world({ pacing: '5' });
log(w.state, 'R-1', [event(0.62, soon(3.5))]);
out = await w.run();
t('pass AC2: it starts no new worker', w.ticket('Y-1'), 'triaged');
t('pass AC2: and leaves the running one alone', w.ticket('R-1'), 'running');
t('pass AC2: it reports the hold', /^usage: 7-day 62%, pace 50% \+ 5: holding spawns$/m.test(out), true);

// AC3: the only event is in a log last written 7 hours ago.
w = world();
log(w.state, 'R-1', [event(0.9, soon(3.5))], 7 * HOUR);
out = await w.run();
t('pass AC3: it spawns as usual', w.ticket('Y-1'), 'running');
t('pass AC3: it reports no recent data, naming the login it read', /^usage: no recent data for login default; pacing has no reading for it, as the probe call for one failed \(claude exited 0 with no answer\)$/m.test(out), true);

// AC4: pacing off, usage well ahead of pace.
w = world({ pacing: 'off' });
log(w.state, 'R-1', [event(0.9, soon(3.5))]);
out = await w.run();
t('pass AC4: it spawns as usual', w.ticket('Y-1'), 'running');
t('pass AC4: it reports pacing as off', /^usage: 7-day 90%, pace 50%, pacing off /m.test(out), true);

// AC5: a row that is neither points nor off.
w = world({ pacing: 'five' });
log(w.state, 'R-1', [event(0.1, soon(3.5))]);
out = await w.run();
t('pass AC5: it holds every spawn', w.ticket('Y-1'), 'triaged');
t('pass AC5: it names the row', /Usage pacing headroom \(points\)" is "five" — want a number of percentage points, or `off` — not spawning until it is fixed/.test(out), true);

// AC6: this repo's log is under pace; another repo's newer reading is ahead of it.
w = world({ pacing: '5' });
log(w.state, 'R-1', [event(0.4, soon(3.5))], HOUR);
log(join(root, 'acme__other'), 'O-1', [event(0.62, soon(3.5))]);
out = await w.run();
t('pass AC6: the other repo\'s newer reading holds this repo\'s spawns', w.ticket('Y-1'), 'triaged');
t('pass AC6: and is the one reported', /^usage: 7-day 62%, pace 50% \+ 5: holding spawns$/m.test(out), true);

// AC7: the only reading's window has reset.
w = world({ pacing: '5' });
log(w.state, 'R-1', [event(0.99, soon(-0.1))]);
out = await w.run();
t('pass AC7: usage is unknown, so it spawns', w.ticket('Y-1'), 'running');
t('pass AC7: it reports no recent data', /^usage: no recent data for login default \(the newest reading's 7-day window reset at /m.test(out), true);

// #772: the pass paces on the login this repo's workers spawn on, not the one it runs under. The
// repo's subscription is a second login; its worker's log is ahead of pace; the pass runs on default.
{
  const acct = (dir, email, json = join(dir, '.claude.json')) => { mkdirSync(dir, { recursive: true }); writeFileSync(json, JSON.stringify({ oauthAccount: { emailAddress: email, planDisplayName: 'Max' } })); };
  acct(join(env.HOME, '.claude'), 'own@example.com', join(env.HOME, '.claude.json'));
  const second = join(env.HOME, '.claude-logins', 'login-2');
  acct(second, 'repo@example.com');
  const file = join(T, 'subscriptions-772.md');
  writeFileSync(file, '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `default` | `~/.claude` | `default` |\n| `claude` | `login-2` | `~/.claude-logins/login-2` | `unused` |\n');
  w = world({ pacing: '5', sub: { file, email: 'repo@example.com' } });
  mkdirSync(join(w.state, 'workers'), { recursive: true });
  writeFileSync(join(w.state, 'workers', 'R-1.login.json'), JSON.stringify({ config_dir: second }));
  log(w.state, 'R-1', [event(0.62, soon(3.5))]);
  out = await w.run();
  t('#772 a worker log on the repo\'s login, ahead of pace, holds its spawns', `${w.ticket('Y-1')} ${/^usage: 7-day 62%, pace 50% \+ 5: holding spawns$/m.test(out)}`, 'triaged true');
}

// #772: with no reading for the login it paces on, the pass probes it once; a plan whose newest event
// names no 7-day window has none to read, so it is not probed.
{
  const stamp = () => existsSync(join(root, 'usage', 'probe.at'));
  w = world({ pacing: '5' });
  out = await w.run();
  t('#772 no reading at all: the pass probes the login once', stamp(), true);
  w = world({ pacing: '5' });
  log(w.state, 'R-1', [both(win(0.1, 4 * HOUR), null)]);
  out = await w.run();
  t('#772 a plan with no 7-day window is not probed', `${stamp()} ${w.ticket('Y-1')}`, 'false running');
}

// DS-842: the repo pinned to the second login, with no reading for it. The probe of that login fails
// (the stub claude gives no answer): the usage line says so and why, and from the third pass in a row
// the health section says pacing has no reading for that login.
{
  w = world({ pacing: '5', sub: { file: join(T, 'subscriptions-772.md'), email: 'repo@example.com' } });
  const blind = /^health: pacing has had no 7-day usage reading for login login-2 for (\d+) passes in a row, so it holds no spawn whatever that login has used; the last probe call for one failed \(claude exited 0 with no answer\)$/m;
  out = await w.run();
  t('DS-842 AC3 a failed probe: the usage line names the login, says pacing has no reading and why', /^usage: no recent data for login login-2; pacing has no reading for it, as the probe call for one failed \(claude exited 0 with no answer\)$/m.test(out), true);
  t('DS-842 AC5 one pass with no reading is not told in the health section', blind.test(out), false);
  out = await w.run();
  t('DS-842 AC5 nor two', blind.test(out), false);
  out = await w.run();
  t('DS-842 AC5 the third in a row is, naming the login and the last probe\'s failure', out.match(blind)?.[1], '3');
  log(w.state, 'R-1', [event(0.4, soon(3.5))]);
  mkdirSync(join(w.state, 'workers'), { recursive: true });
  writeFileSync(join(w.state, 'workers', 'R-1.login.json'), JSON.stringify({ config_dir: join(env.HOME, '.claude-logins', 'login-2') }));
  out = await w.run();
  t('DS-842 AC5 a reading for the login ends it', `${blind.test(out)} ${/^usage: 7-day 40%, pace 50%$/m.test(out)}`, 'false true');
}

console.log(fails ? `${fails} FAILED` : 'all usage pace checks passed');
process.exit(fails ? 1 : 0);
