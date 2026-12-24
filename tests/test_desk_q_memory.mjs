// suite: desk-q's memory: a fresh screen's RSS at its first frame, and its growth over a compressed day of refreshes
// layer: L2
// covers: bin/desk-q desk/bin/desk-q.mjs desk/bin/desk-q-launch.mjs desk/bin/build-memo.mjs desk/bin/usage-pace.mjs desk/bin/codex-usage.mjs desk/bin/marked-lines.mjs desk/bin/never-started.mjs desk/bin/leases.mjs tests/lib/desk_q_memory_child.mjs
// budget: 30 DS-1857 (startup and one minute open, 1.4% of the unsplit suite's local CPU: about 10 of its 717 CPU s at p90; the rest runs in test_desk_q_memory_day.mjs)
// desk-q is started with the node flags bin/desk-q starts it with, against fixture worlds of
// tests/desk_q_setup.mjs under a throwaway HOME. AC2: started as bin/desk-q starts it, in a pseudo-terminal
// (tests/lib/pty_run.py) over three repos of 120 tickets each, every one with a worker log and the logs
// desk-q meets on a real queue at their real sizes (atRealSizes), its RSS once its first frame holding the
// queues is drawn is at most FIRST_MB, and SETTLED_S later, with no input and its live logs growing, at
// most SETTLED_MB. AC3: an open screen
// (tests/lib/desk_q_memory_child.mjs) whose queue changes on every refresh, its clock run through a day
// (the first five minutes at two seconds a refresh, the rest compressed into DAY_RUN refreshes), grows its
// RSS and heap at most GROWTH over their values after the first five minutes, at every mark and with its
// heap's rise carried across a real day's 43,200 refreshes, holds no more read answers than build-memo.mjs's
// cap, keeps its listeners constant, gains no entries in any Map or Set its modules made as they loaded
// from the middle third of the day run to its last, and, its usage probe and login check each starting real children,
// leaves no timer, listener or other handle behind once it finishes. Each
// per-tick cache's cap is also checked on its own: build-memo's held answers, usage-pace's parsed logs and
// codex-usage's log readings.
import {
  BIN,
  qPath,
  world,
} from './desk_q_setup.mjs';
import {
  spawn,
  spawnSync,
} from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const { gzipSync } = zlib;

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); return ok; };

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const LAUNCH = join(ROOT, 'desk', 'bin', 'desk-q-launch.mjs');
const FIRST_MB = 150, GROWTH = 0.2, SETTLED_S = 60, SETTLED_MB = 200;
// A real day at desk-q's two-second refresh is 43,200 refreshes; the run compresses it into DAY_RUN
// after the first five minutes, and carries the heap's rise per refresh across the rest of the day.
const REAL_DAY = 24 * 3600 / 2, DAY_RUN = 1200;
const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The node flags bin/desk-q starts desk-q-launch.mjs with.
const launcher = readFileSync(join(ROOT, 'bin', 'desk-q'), 'utf8');
const FLAGS = /^exec node (.*?)\s*"\$HOME\/\.claude\/desk\/bin\/desk-q-launch\.mjs" "\$@"$/m.exec(launcher)?.[1].split(/\s+/).filter(Boolean) ?? null;
t('bin/desk-q starts node with flags this suite can read', Array.isArray(FLAGS), true);

// A repo of `n` tickets in every state, each with a triage record and a worker log.
const STATES = [{ state: 'running', stage: '4/9' }, { state: 'parked', park: { question: 'which copy?' } }, { state: 'triaged', open_questions: 0 },
  { state: 'done', result: { pr: 7 } }, { state: 'failed' }];
function repos(names, n, states = STATES) {
  return Object.fromEntries(names.map((name, r) => {
    const keys = Array.from({ length: n }, (_, i) => `M${r}-${i}`);
    return [name, { port: 4000 + r * 10, conc: '3 / 5', beat: 1,
      queue: { batch: name, concurrency: 3, tickets: Object.fromEntries(keys.map((k, i) => [k, { session_id: `S-${k}`, ...states[i % states.length] }])) },
      triage: Object.fromEntries(keys.map((k) => [k, { summary: `${k} title`, size: 'M', lane: 'A' }])) }];
  }));
}
function withLogs(W, rs) {
  for (const [name, r] of Object.entries(rs)) {
    const logs = join(W.env.HOME, '.desk-autopilot', `acme__${name}`, 'logs');
    mkdirSync(logs, { recursive: true });
    for (const k of Object.keys(r.queue.tickets)) writeFileSync(join(logs, `${k}.log`), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'AUTOPILOT_STAGE: 4/9 verify' }] } })}\n`.repeat(400));
  }
  return W;
}

// The real queue's state at the sizes desk-q meets on it: each repo's worker logs written in the last
// hours at the sizes the largest real ones run to (6 to 13 MB, a rate_limit_event only at the session's
// start, so none in the last MB), a gzipped earlier round, three rotated supervisor logs of 11 MB, and the
// machine's rotated lease log of 20 MB, with the usage ledgers and the GitHub mirror's store beside them.
// The rest of the logs are days old, as most of a real logs/ is.
const MB_LOGS = [13, 9, 6];
const logLine = (i) => `${JSON.stringify({ type: 'assistant', message: { id: `msg_${i}`, content: [{ type: 'text', text: `AUTOPILOT_STAGE: 4/9 verify ${'x'.repeat(900)}` }] } })}\n`;
const limitLine = `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 4102444800 }, seven_day: { utilization: 0.2, resetsAt: 4102444800 } } } })}\n`;
const sized = (mb) => { const one = logLine(0); return limitLine + one.repeat(Math.ceil(mb * MB / one.length)); };
function atRealSizes(W, rs) {
  const daysAgo = Date.now() / 1000 - 3 * 24 * 3600;
  for (const [name, r] of Object.entries(rs)) {
    const state = join(W.env.HOME, '.desk-autopilot', `acme__${name}`);
    const keys = Object.keys(r.queue.tickets);
    for (const k of keys) utimesSync(join(state, 'logs', `${k}.log`), daysAgo, daysAgo);
    const live = keys.filter((k) => r.queue.tickets[k].state === 'running').slice(0, MB_LOGS.length);
    live.forEach((k, i) => writeFileSync(join(state, 'logs', `${k}.log`), sized(MB_LOGS[i])));
    writeFileSync(join(state, 'logs', `${keys[1]}.log.round1.gz`), gzipSync(sized(6)));
    for (const n of [1, 2, 3]) writeFileSync(join(state, `supervisor.log.${n}`), `${'supervisor: pass ran, nothing to spawn\n'.repeat(Math.ceil(11 * MB / 38))}`);
    writeFileSync(join(state, 'supervisor.log'), 'supervisor: pass ran, nothing to spawn\n'.repeat(2000));
    r.live = live.map((k) => join(state, 'logs', `${k}.log`));
  }
  const machine = join(W.env.HOME, '.desk-autopilot', 'machine');
  mkdirSync(machine, { recursive: true });
  const lease = `${JSON.stringify({ at: new Date().toISOString(), event: 'acquire', kind: 'test', key: 'k', units: 1, pid: 1 })}\n`;
  writeFileSync(join(machine, 'leases.log.jsonl.1'), lease.repeat(Math.ceil(20 * MB / lease.length)));
  writeFileSync(join(machine, 'leases.log.jsonl'), lease.repeat(1000));
  // The usage ledgers at their real sizes: the use reading for this month (3 MB), the session ledger
  // (1.5 MB), usage-pace's kept log events (160 KB) and quota-per-ticket's kept requests (13 MB).
  const filled = (mb, one) => Array.from({ length: Math.ceil(mb * MB / JSON.stringify(one(0)).length) }, (_, i) => one(i));
  const costs = join(W.env.HOME, '.desk-autopilot', 'costs'), usage = join(W.env.HOME, '.desk-autopilot', 'usage');
  mkdirSync(costs, { recursive: true });
  mkdirSync(usage, { recursive: true });
  const d = new Date();
  const use = { at: Date.now(), period: { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 },
    repos: Object.fromEntries(Object.keys(rs).map((name) => [`acme__${name}`, { claude: 120, codex: 30 }])),
    unpriced: { claude: 0, codex: 0 }, other: { claude: 5, codex: 1 },
    sessions: filled(3, (i) => ({ session: `S-${i}`, repo: 'acme__mem-a', model: 'claude-opus', tokens: { input: 1000, output: 2000, cache_read: 300000, cache_write: 4000 }, usd: 1.5 })) };
  writeFileSync(join(costs, 'use.json'), JSON.stringify(use));
  writeFileSync(join(costs, 'usage.jsonl'), filled(1.5, (i) => JSON.stringify({ v: 1, id: `M0-${i}:r`, at: d.toISOString(), repo: 'acme__mem-a', batch: null, ticket: `M0-${i % 120}`, session: `S-${i}`, run: `S-${i}@0`, round: 0, caller: 'worker', model: 'claude-opus', tokens: { input: 1000, output: 2000, cache_read: 300000, cache_write: 4000 }, usd: 1.5, ms: 600000 })).join('\n') + '\n');
  writeFileSync(join(usage, 'log-events.json'), JSON.stringify(Object.fromEntries(filled(0.16, (i) => [`/logs/old-${i}.log.round1.gz`, { size: 1000, mtimeMs: 0, ino: i, events: [] }]))));
  writeFileSync(join(usage, 'quota-requests.json'), JSON.stringify(Object.fromEntries(filled(13, (i) => [`R-${i}`, { at: d.toISOString(), ticket: `M0-${i % 120}`, model: 'claude-opus', tokens: 300000 }]))));
  // The GitHub mirror's store for each repo (mirror/store.mjs): 6 MB of open PRs and 0.5 MB of closed ones.
  for (const name of Object.keys(rs)) {
    const mirror = join(W.env.DESK_HOME, 'state', 'github', `acme__${name}`);
    mkdirSync(mirror, { recursive: true });
    const pr = (i) => [i, { value: { number: i, title: `PR ${i}`, body: 'x'.repeat(2000) }, fetched_at: d.toISOString(), source: 'snapshot', fingerprint: `f${i}`, full_at: d.toISOString() }];
    writeFileSync(join(mirror, 'prs.json'), JSON.stringify({ at: d.toISOString(), prs: Object.fromEntries(filled(6, pr)) }));
    writeFileSync(join(mirror, 'closed.json'), JSON.stringify({ prs: Object.fromEntries(filled(0.5, pr)) }));
  }
  return W;
}
// A process's resident memory in bytes, as ps reports it (Linux and macOS alike).
const rssOf = (pid) => Number(spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()) * 1024;
// Where Linux has /proc, the process's peak RSS and its RSS split into anonymous and file-backed pages,
// and of the anonymous pages malloc's own heap and those in transparent huge pages, printed beside each
// figure so a failure shows whether V8's heap, malloc or the mapped binary holds it.
const rssParts = (pid) => {
  let s, maps;
  try { s = readFileSync(`/proc/${pid}/status`, 'utf8'); maps = readFileSync(`/proc/${pid}/smaps`, 'utf8'); } catch { return ''; }
  const mb = (text, re) => (Number(re.exec(text)?.[1] ?? 0) / 1024).toFixed(0);
  const of = (k) => mb(s, new RegExp(`^${k}:\\s+(\\d+)`, 'm'));
  const huge = [...maps.matchAll(/^AnonHugePages:\s+(\d+)/gm)].reduce((a, m) => a + Number(m[1]), 0) / 1024;
  return ` (peak ${of('VmHWM')} MB, anonymous ${of('RssAnon')} MB, of it malloc's heap ${mb(maps, /\[heap\]\n(?:.+\n)*?Rss:\s+(\d+)/)} MB and huge pages ${huge.toFixed(0)} MB, file ${of('RssFile')} MB)`;
};

const dayPart = process.argv.includes('--day');
if (!dayPart) {
// ---- AC2: a fresh desk-q's first frame --------------------------------------------------------------
const bigRepos = repos(['mem-a', 'mem-b', 'mem-c'], 120);
const W2 = atRealSizes(withLogs(world(bigRepos), bigRepos), bigRepos);
// On the default login whatever login runs the suite, as a screen opened from a terminal is: under a
// worker's own CLAUDE_CONFIG_DIR desk-q reads none of the fixture's logs for its usage, the gzipped
// rounds among them, and the frame measured is lighter than the one a terminal's desk-q draws.
const env2 = { ...process.env, ...W2.env, TERM: 'xterm-256color' };
delete env2.NO_COLOR;
delete env2.CLAUDE_CONFIG_DIR;
const p = spawn('python3', ['-B', join(HERE, 'lib', 'pty_run.py'), '160', '45', process.execPath, ...(FLAGS ?? []), LAUNCH, '--all'], { env: env2, cwd: W2.T, stdio: ['pipe', 'pipe', 'pipe'] });
let text = '';
p.stdout.setEncoding('utf8').on('data', (d) => { text += d; });
for (let i = 0; i < 300 && !/mem-c/.test(text); i++) await sleep(50);
const drawn = /mem-c/.test(text);
await sleep(300);
const kid = spawnSync('pgrep', ['-P', String(p.pid)], { encoding: 'utf8' }).stdout.trim().split('\n')[0];
const first = kid ? rssOf(kid) : NaN;
console.log(`first frame: ${(first / MB).toFixed(0)} MB RSS${kid ? rssParts(kid) : ''}`);
t('AC2 the first frame drew the queues', drawn, true);
t(`AC2 its RSS once drawn is at most ${FIRST_MB} MB`, first <= FIRST_MB * MB, true);
// Left open with no input for SETTLED_S, while the live workers' logs grow as running workers write them.
let tick = 0;
for (const until = Date.now() + SETTLED_S * 1000; Date.now() < until; tick++) {
  for (const r of Object.values(bigRepos)) for (const f of r.live) appendFileSync(f, logLine(tick).repeat(20));
  text = text.slice(-4096);
  await sleep(2000);
}
const settled = kid ? rssOf(kid) : NaN;
console.log(`${SETTLED_S} s after the first frame: ${(settled / MB).toFixed(0)} MB RSS${kid ? rssParts(kid) : ''}`);
t(`its RSS ${SETTLED_S} s after the first frame, its live logs growing, is at most ${SETTLED_MB} MB`, settled <= SETTLED_MB * MB, true);
p.stdin.write('q');
const code = await Promise.race([new Promise((res) => p.on('close', res)), sleep(5000).then(() => 'still running')]);
if (code === 'still running') p.kill('SIGKILL');
t('it left on q', code, 0);
}

if (dayPart) {
// ---- AC3: a day of refreshes on one open screen ------------------------------------------------------
// No worker runs on this machine (the fixture world's voicepa, whose do, is left out), and the screen runs
// on the default login whatever login runs the suite, so the usage probe is due whenever its timer fires
// (probesDue).
const dayRepos = repos(['day-a'], 40, STATES.filter((s) => s.state !== 'running'));
const W3 = withLogs(world({ ...dayRepos, voicepa: null }), dayRepos);
// Probe children still run throughout, without starting one every four refresh timers.
const args = { BIN, QUEUE: qPath(W3, 'day-a'), LOGS: join(W3.env.HOME, '.desk-autopilot', 'acme__day-a', 'logs'), WARM_TICKS: 150, DAY_TICKS: DAY_RUN, NEW_EVERY: 25, MARK_EVERY: 20, PROBE_MS: 200 };
const env3 = { ...process.env, ...W3.env };
delete env3.CLAUDE_CONFIG_DIR;
const r = spawnSync(process.execPath, [...(FLAGS ?? []), join(HERE, 'lib', 'desk_q_memory_child.mjs'), JSON.stringify(args)],
  { env: env3, cwd: W3.T, encoding: 'utf8', timeout: 600000 });
const out = r.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
const at5 = out.find((o) => o.mark === '5min'), at24 = out.find((o) => o.mark === '24h'), end = out.find((o) => o.done);
if (!at5 || !at24 || !end) console.log(r.stdout, r.stderr);
const mb = (b) => `${(b / MB).toFixed(1)} MB`;
if (at5 && at24) console.log(`after 5 minutes: RSS ${mb(at5.rss)}, heap ${mb(at5.heap)}, ${at5.held} held reads; after 24 hours: RSS ${mb(at24.rss)}, heap ${mb(at24.heap)}, ${at24.held} held reads`);
t('AC3 the screen ran the day through, every reread read', [!!at5, !!at24, end?.rereadFailed, r.status], [true, true, false, 0]);
t(`AC3 its RSS after 24 hours is within ${GROWTH * 100}% of its RSS after the first 5 minutes`, !!at5 && !!at24 && at24.rss <= at5.rss * (1 + GROWTH), true);
t(`AC3 its live heap after 24 hours is within ${GROWTH * 100}% of its heap after the first 5 minutes`, !!at5 && !!at24 && at24.heap <= at5.heap * (1 + GROWTH), true);
// The endpoints alone pass a small retention on every refresh. So every mark of the day run stays within
// GROWTH of the 5-minute heap, and the heap's ceiling is carried across a real day: the rise per refresh
// from the highest mark of the run's middle third to the highest of its last third, carried over the real
// day's refreshes the run did not make, added to that last peak, stays within GROWTH too. Peaks, not a
// fitted line: the heap rises for some hundreds of refreshes after the 5-minute mark, then levels off into
// a sawtooth as capped caches trim, and a line through either reads as a climb. The carry multiplies the rise
// by about 105, so 50 KB of noise between two peaks would fail it: it is taken over `data`, the heap less V8's
// own compiled code (desk_q_memory_child.mjs), against the same measure after 5 minutes. A retention lifts the
// whole sawtooth, its lowest mark as well as its highest, so the rise carried is the smaller of the two
// thirds' rises: one mark's tenth of a MB more on a slow runner, with the lowest marks level and no
// collection climbing, read as a 6 MB climb.
const dayMarks = out.filter((o) => o.mark === 'day' || o.mark === '24h');
const third = Math.floor(dayMarks.length / 3);
const peak = (ms) => ms.reduce((a, o) => (o.data > a.data ? o : a));
const floor = (ms) => ms.reduce((a, o) => (o.data < a.data ? o : a));
const thirds = dayMarks.length >= 9 ? [dayMarks.slice(third, 2 * third), dayMarks.slice(2 * third)] : null;
const mid = thirds && peak(thirds[0]), last = thirds && peak(thirds[1]);
const midLow = thirds && floor(thirds[0]), lastLow = thirds && floor(thirds[1]);
// The thirds' centres are a third of the marks apart, so the rise is over that many refreshes.
const perRefresh = thirds ? Math.max(0, Math.min(last.data - mid.data, lastLow.data - midLow.data)) / (third * args.MARK_EVERY) : NaN;
const projected = last ? last.data + perRefresh * (REAL_DAY - (at24?.tick ?? 0)) : NaN;
if (at5 && last) console.log(`heap over the day run, compiled code aside: ${mb(at5.data)} after 5 minutes; peaks ${mb(mid.data)} in its middle third, ${mb(last.data)} in its last; lowest marks ${mb(midLow.data)} and ${mb(lastLow.data)}; ${perRefresh.toFixed(0)} bytes a refresh, ${mb(projected)} at the end of a real day's ${REAL_DAY} refreshes`);
t(`AC3 every mark of the day run keeps its heap within ${GROWTH * 100}% of its heap after the first 5 minutes`,
  [dayMarks.length >= 9, !!at5 && dayMarks.every((o) => o.heap <= at5.heap * (1 + GROWTH))], [true, true]);
t(`AC3 its heap's peak, compiled code aside, its rise carried across a real day's ${REAL_DAY} refreshes, stays within ${GROWTH * 100}% of its heap after 5 minutes`,
  !!at5 && projected <= at5.data * (1 + GROWTH), true);
// The projection above cannot see a retention smaller than its noise, so the entries of every Map and
// Set desk-q's modules made as they loaded (the modules' caches, whichever module holds one) are counted
// at every mark too. A collection's largest count in the last third of the day run is no more than its
// largest in the middle third: a cache gaining a key every refresh climbs by hundreds between the two,
// however few bytes a key costs (one key a forecast, planted in desk-q-model.mjs's forecasts, climbed
// 480 -> 680 while the projection above read 0 bytes a refresh), and one gaining a key with every new
// ticket climbs too.
const sites = [...new Set(dayMarks.flatMap((o) => Object.keys(o.entries ?? {})))];
const most = (ms, s) => Math.max(0, ...ms.map((o) => o.entries?.[s] ?? 0));
const climbs = sites.filter((s) => most(dayMarks.slice(2 * third), s) > most(dayMarks.slice(third, 2 * third), s))
  .map((s) => `${s} ${at5?.entries?.[s] ?? 0} -> ${most(dayMarks.slice(third, 2 * third), s)} -> ${most(dayMarks.slice(2 * third), s)}`);
console.log(`loaded collections counted: ${sites.length}; their entries after 5 minutes ${Object.values(at5?.entries ?? {}).reduce((a, n) => a + n, 0)}, after 24 hours ${Object.values(at24?.entries ?? {}).reduce((a, n) => a + n, 0)}`);
for (const s of sites) if ((at24?.entries?.[s] ?? 0) !== (at5?.entries?.[s] ?? 0)) console.log(`  ${s}: ${at5?.entries?.[s] ?? 0} after 5 minutes, ${most(dayMarks.slice(third, 2 * third), s)} at most in the middle third, ${most(dayMarks.slice(2 * third), s)} in the last`);
t('AC3 no Map or Set its modules made as they loaded gains entries from the middle third of the day run to its last', [sites.length > 0, climbs], [true, []]);
t('AC3 the usage probe and the login check each started real children during the day', [end?.started?.probe > 0, end?.started?.logins > 0], [true, true]);
const { HELD_MAX } = await import(join(ROOT, 'desk', 'bin', 'build-memo.mjs'));
t(`AC3 it holds no more than ${HELD_MAX} read answers`, !!at24 && at24.held <= HELD_MAX, true);
t('AC3 its input and output listeners are the same after 24 hours as after 5 minutes', [at5?.listeners > 0, at24?.listeners === at5?.listeners], [true, true]);
t('AC3 once finished it leaves no timer, listener or other handle behind', [end?.timers, end?.listeners, end?.handles], [0, 0, []]);

// ---- AC3: the held answers are capped, the ones asked longest ago dropped first ------------------------
const M = await import(join(ROOT, 'desk', 'bin', 'build-memo.mjs'));
M.holdReads();
const ask = (i) => M.newBuild(() => M.heldRead(['k', i], () => i, async () => i));
for (let i = 0; i < HELD_MAX + 200; i++) ask(i);
await M.readsLanded();
M.newBuild(() => ask(0));
M.staleReads();
t(`AC3 past ${HELD_MAX} keys a reread keeps ${HELD_MAX}`, M.askedKeys().length, HELD_MAX);
t('AC3 the answer asked again is kept, the oldest others dropped', [M.newBuild(() => M.heldRead(['k', 0], () => 'x', async () => 'x')), M.newBuild(() => M.heldRead(['k', 1], () => 'x', async () => 'x')).pending], [0, true]);
M.releaseReads();

// ---- AC3: the usage caches drop a log, so a log changed in place without a new size or time is read again --
const DAY = 24 * 3600 * 1000, t0 = Math.floor(Date.now() / 1000) * 1000;
// Writes `text` at `path`, its modified time set to `at` (ms) to the whole second.
const writeAt = (path, text, at) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); utimesSync(path, at / 1000, at / 1000); };
// usage-pace: a log last written five days ago, read in a ten-day window, then six days later past every window read so far.
const P = await import(join(ROOT, 'desk', 'bin', 'usage-pace.mjs'));
const paceLog = join(W3.T, 'pace', 'logs', 'a.log');
const paceEvent = (u) => `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization: u, resetsAt: 4102444800 } } } })}\n`;
writeAt(paceLog, paceEvent(0.1), t0 - 5 * DAY);
const pace = (now, recent) => P.newestReading({ dirs: [join(W3.T, 'pace')], files: [], now, recent }).seven_day?.utilization;
const paceFirst = pace(t0, 10 * DAY);
pace(t0 + 6 * DAY, 10 * DAY);
writeAt(paceLog, paceEvent(0.2), t0 - 5 * DAY);
t('AC3 usage-pace drops a log past every window read, and reads it afresh in a wider one', [paceFirst, pace(t0 + 6 * DAY, 12 * DAY)], [0.1, 0.2]);
// codex-usage: the newest reading's log, read first, then more than 512 others after it.
const C = await import(join(ROOT, 'desk', 'bin', 'codex-usage.mjs'));
const codexDir = join(W3.T, 'codex-a');
const rollout = (i) => join(codexDir, 'sessions', '2026', '01', '01', `rollout-${i}.jsonl`);
const tokenCount = (used, day) => `${JSON.stringify({ timestamp: `2001-01-0${day}T00:00:00.000Z`, payload: { type: 'token_count', rate_limits: { primary: { used_percent: used, window_minutes: 10080, resets_at: 4102444800 } } } })}\n`;
writeAt(rollout(0), tokenCount(10, 2), t0);
for (let i = 1; i <= 512; i++) writeAt(rollout(i), tokenCount(50, 1), t0 - i * 1000);
const codexFirst = C.readCodexUsage({ login: { dir: codexDir }, now: t0 }).seven_day?.used;
writeAt(rollout(0), tokenCount(20, 2), t0);
t('AC3 codex-usage keeps 512 logs\' readings, so the 513th read drops the first', [codexFirst, C.readCodexUsage({ login: { dir: codexDir }, now: t0 }).seven_day?.used], [10, 20]);

// ---- the chunked line reader: whole lines across chunk ends, from one buffer kept between scans ----------
const L = await import(join(ROOT, 'desk', 'bin', 'marked-lines.mjs'));
const linesFile = join(W3.T, 'lines.log');
// Lines of every length about a chunk of 16 bytes, one longer than the 1 MB buffer, and no final line end.
const body = `${['a', 'bb mark', 'c'.repeat(15), 'd'.repeat(16), 'e mark'.repeat(5), 'f'.repeat(MB + 7), 'g mark'].join('\n')}\nlast mark`;
writeFileSync(linesFile, body);
const runs = (chunk) => { const got = []; for (const b of L.lineChunks(linesFile, chunk)) got.push(b.toString('utf8')); return got; };
const small = runs(16), whole = runs(undefined);
t('lineChunks gives the file back whole, in runs of whole lines, at a 16-byte chunk and at its default',
  [small.join('') === body, whole.join('') === body, small.slice(0, -1).every((s) => s.endsWith('\n')), small.at(-1)], [true, true, true, 'last mark']);
t('markedLines finds each marked line, the unended last one too',
  L.markedLines(linesFile, 'mark'), ['bb mark', 'e mark'.repeat(5), 'g mark', 'last mark']);
const firstOnly = []; for (const b of L.lineChunks(linesFile, 4)) { firstOnly.push(b.toString('utf8')); break; }
t('leaving the loop stops the read at its first run', firstOnly, ['a\n']);
const shortFile = join(W3.T, 'short.log');
writeFileSync(shortFile, 'one mark\ntwo\n'.repeat(1000));
const lentA = L.borrow(1); L.giveBack(lentA);
L.markedLines(shortFile, 'mark');
const lentB = L.borrow(1); L.giveBack(lentB);
t('a scan reads into the buffer lent before it, and gives it back', lentA === lentB, true);
const inner = L.borrow(1), outer = L.borrow(1);
t('a buffer lent is not lent again until given back', inner === outer, false);
L.giveBack(inner); L.giveBack(outer);

// ---- a gzipped round: the lines it inflates to, read into the same lent buffer, never inflated whole ----
const gzLines = (file, chunk) => { const got = []; for (const b of L.lineChunks(file, chunk)) got.push(b.toString('utf8')); return got; };
const gzFile = join(W3.T, 'lines.log.round1.gz');
writeFileSync(gzFile, gzipSync(body));
const gzSmall = gzLines(gzFile, 16);
t('lineChunks gives a gzipped file back as it inflates, in runs of whole lines, at a 16-byte chunk and at its default',
  [gzSmall.join('') === body, gzLines(gzFile).join('') === body, gzSmall.slice(0, -1).every((s) => s.endsWith('\n')), gzSmall.at(-1)], [true, true, true, 'last mark']);
t('markedLines finds a gzipped file\'s marked lines', L.markedLines(gzFile, 'mark'), ['bb mark', 'e mark'.repeat(5), 'g mark', 'last mark']);
// 390 KB of lines that halve when gzipped, so the file is read in several 64 KB pieces and inflates to
// more than a buffer of 64 KB holds.
const hexBody = Array.from({ length: 6000 }, (_, i) => `${createHash('sha256').update(String(i)).digest('hex')}${i % 500 ? '' : ' mark'}\n`).join('');
const hexGz = gzipSync(hexBody);
const hexFile = join(W3.T, 'hex.log.round1.gz');
writeFileSync(hexFile, hexGz);
const lentC = L.borrow(1); L.giveBack(lentC);
const hexMarked = L.markedLines(hexFile, 'mark').length;
const lentD = L.borrow(1); L.giveBack(lentD);
t('a gzipped file longer than one 64 KB piece inflates whole, into the buffer lent before it',
  [hexGz.length > 3 * 64 * 1024, gzLines(hexFile, 64 * 1024).join('') === hexBody, hexMarked, lentC === lentD], [true, true, 12, true]);
const twoFile = join(W3.T, 'two.log.round1.gz');
writeFileSync(twoFile, Buffer.concat([gzipSync('a mark\n'), gzipSync('b mark\n')]));
t('two gzip members in one file are both read, as gunzipSync reads them', L.markedLines(twoFile, 'mark'), ['a mark', 'b mark']);
const threw = (file) => { try { L.markedLines(file, 'mark'); return false; } catch { return true; } };
const cutFile = join(W3.T, 'cut.log.round1.gz'), notGz = join(W3.T, 'plain.log.round1.gz');
writeFileSync(cutFile, hexGz.subarray(0, 100000));
writeFileSync(notGz, hexBody);
t('a gzipped file cut short, and a file that is not gzip, throw rather than give part of a log', [threw(cutFile), threw(notGz)], [true, true]);
// A zlib stream with no handle to drive (another node's): the file is inflated whole instead.
const realGunzip = Object.getOwnPropertyDescriptor(zlib, 'createGunzip');
let handleless = 0;
Object.defineProperty(zlib, 'createGunzip', { ...realGunzip, value: () => { handleless++; return { close() {} }; } });
syncBuiltinESMExports();
const wholeMarked = L.markedLines(hexFile, 'mark').length, wholeLines = gzLines(gzFile).join('') === body;
Object.defineProperty(zlib, 'createGunzip', realGunzip);
syncBuiltinESMExports();
t('with no zlib handle to inflate through, a gzipped file is still read', [handleless, wholeMarked, wholeLines, L.markedLines(hexFile, 'mark').length], [2, 12, true, 12]);
// The stream's own error for the two files above comes a turn later: it must not end the process.
await sleep(50);
}

console.log(fails ? `${fails} FAILED` : 'all desk-q memory checks passed');
process.exit(fails ? 1 : 0);
