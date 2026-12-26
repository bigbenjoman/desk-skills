// suite: desk-q eta history (spawn to merge, per merged ticket) and ship forecast
// layer: L2
// budget: 115 DS-1858 (92 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
// The eta history against a fixture queue, fixture worker logs and a temporary state directory, with
// a fake gh on PATH; then the forecast against fixture repos under a temporary HOME and DESK_HOME.
// Nothing touches your real queue, state or GitHub.
import { mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildHistory, recordMerge, readHistory, firstSpawnFromLogs } from '../desk/bin/desk-q-eta.mjs';
import { cleanEnv, dropLogin } from './desk_q_env.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const ANSI_ETA = /\x1b\[[0-9;?]*[A-Za-z]/g;
// The CLI windows on the real clock, so the fixtures are dated from it.
const NOW = Date.now();
const hoursAgo = (h, from = NOW) => new Date(from - h * 3_600_000).toISOString();
const daysAgo = (d) => hoursAgo(d * 24);

// One stream-json log: the init line carries no stamp, the first event after it does.
const log = (stamp) => `${JSON.stringify({ type: 'system', subtype: 'init', session_id: 's' })}\n${JSON.stringify({ type: 'user', timestamp: stamp })}\n${JSON.stringify({ type: 'user', timestamp: hoursAgo(-1, Date.parse(stamp)) })}\n`;

function world({ tickets, logs = {}, sizes = {}, merged = {} }) {
  const T = scratch('desk-eta-');
  const state = join(T, 'state');
  mkdirSync(join(state, 'logs'), { recursive: true });
  mkdirSync(join(state, 'triage'), { recursive: true });
  for (const [f, stamp] of Object.entries(logs)) writeFileSync(join(state, 'logs', f), stamp === '' ? '{"type":"system","subtype":"init"}\n' : log(stamp));
  for (const [k, size] of Object.entries(sizes)) writeFileSync(join(state, 'triage', `${k}.json`), JSON.stringify({ ticket: k, size }));
  const queue = { version: 1, batch: 'b', tickets };
  writeFileSync(join(T, 'queue.json'), JSON.stringify(queue));
  mkdirSync(join(T, 'stub'));
  writeFileSync(join(T, 'stub', 'gh'), `#!${process.execPath}\nrequire('fs').appendFileSync(${JSON.stringify(join(T, 'gh.log'))}, process.argv.slice(2).join(' ') + '\\n');\nconsole.log(JSON.stringify(${JSON.stringify(Object.entries(merged).map(([number, mergedAt]) => ({ number: Number(number), mergedAt })))}));\n`);
  chmodSync(join(T, 'stub', 'gh'), 0o755);
  // A worker runs this with DESK_REPO_DIR on its real checkout, and that repo's origin outranks
  // DESK_GH_REPO, so drop the inherited repo pins and force the fixture repo. (Not otherRepoEnv:
  // importing desk-env.mjs here would load it before the forecast below points HOME at its fixtures.)
  const inherited = Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !k.startsWith('DESK_REPO')));
  const env = { ...inherited, PATH: `${join(T, 'stub')}:${process.env.PATH}`, DESK_QUEUE: join(T, 'queue.json'), DESK_AUTOPILOT_STATE: state, DESK_GH_REPO: 'acme/widgets', DESK_REPO_OVERRIDE: 'acme/widgets', DESK_HOME: join(T, 'deskhome') };
  const run = (script, ...args) => spawnSync(process.execPath, [join(BIN, script), ...args], { cwd: T, env, encoding: 'utf8' });
  const lines = () => readHistory(state) ?? [];
  const queueNow = () => JSON.parse(readFileSync(join(T, 'queue.json'), 'utf8'));
  return { T, state, queue, run, lines, queueNow, ghCalls: () => (existsSync(join(T, 'gh.log')) ? readFileSync(join(T, 'gh.log'), 'utf8').trim().split('\n') : []) };
}

// ---- AC1: the merge lands on the ticket and as one line ----------------------------------------
{
  const w = world({ tickets: { 'DS-1': { key: 'DS-1', state: 'done', result: { pr: 1 }, spawned_at: hoursAgo(3) } }, sizes: { 'DS-1': 'S' } });
  writeFileSync(join(w.state, 'eta-history.jsonl'), '');
  const r = w.run('queue.mjs', 'merged', 'DS-1', hoursAgo(1));
  const mergedAt = w.queueNow().tickets['DS-1'].merged_at;
  t('AC1: queue.mjs merged exits 0', r.status, 0);
  t('AC1: the queue entry records the merge time', mergedAt, hoursAgo(1));
  t('AC1: one line with the key, size, first spawn, merge time and hours', w.lines(), [{ key: 'DS-1', size: 'S', spawned_at: hoursAgo(3), merged_at: hoursAgo(1), hours: 2 }]);
  w.run('queue.mjs', 'merged', 'DS-1', hoursAgo(0));
  t('AC1: a second merged call keeps the first merge time and adds no line', [w.queueNow().tickets['DS-1'].merged_at, w.lines().length], [hoursAgo(1), 1]);
}

// ---- AC2: the first build, from the queue, the logs and GitHub ---------------------------------
{
  const w = world({
    tickets: {
      'DS-10': { key: 'DS-10', state: 'done', merged_at: daysAgo(2), result: { pr: 10 } },
      'DS-11': { key: 'DS-11', state: 'done', result: { pr: 11 } },
      'DS-12': { key: 'DS-12', state: 'done', merged_at: daysAgo(3), result: { pr: 12 } },
      'DS-13': { key: 'DS-13', state: 'done', merged_at: daysAgo(40), result: { pr: 13 } },
      'DS-14': { key: 'DS-14', state: 'running' },
      'DS-15': { key: 'DS-15', state: 'done', result: { pr: 15 } },
    },
    // DS-10's first round started before its current log; DS-11's first round died before any stamp.
    logs: { 'DS-10.log.round1': hoursAgo(54), 'DS-10.log': hoursAgo(50), 'DS-11.log.round1': '', 'DS-11.log': hoursAgo(30), 'DS-13.log': daysAgo(41), 'DS-14.log': hoursAgo(2) },
    sizes: { 'DS-10': 'S', 'DS-11': 'm', 'DS-12': 'XS', 'DS-13': 'M' },
    merged: { 11: hoursAgo(24), 15: daysAgo(1) },
  });
  t('AC2: the first spawn is the earliest round with a stamp', firstSpawnFromLogs(w.state, 'DS-10'), hoursAgo(54));
  const r = w.run('desk-q-eta.mjs', 'build');
  t('AC2: the build exits 0', r.status, 0);
  t('AC2: one line per merged ticket in the window whose log records a spawn', w.lines().map((l) => [l.key, l.size, l.hours]), [['DS-10', 'S', 6], ['DS-11', 'M', 6]]);
  t('AC2: the build reports the merged tickets left out for having no spawn record', r.stdout.split('\n').find((l) => l.startsWith('left out')), 'left out 2 merged ticket(s) with no spawn record: DS-12, DS-15');
  t('AC2: merge times missing from the queue come from one gh pr list', w.ghCalls(), ['pr list --repo acme/widgets --state merged --limit 1000 --json number,mergedAt']);
}

// ---- AC3: a merge after the build adds one line and reads no log -------------------------------
{
  const w = world({
    tickets: {
      'DS-20': { key: 'DS-20', state: 'done', merged_at: daysAgo(1), result: { pr: 20 } },
      'DS-21': { key: 'DS-21', state: 'done', result: { pr: 21 }, spawned_at: hoursAgo(5) },
    },
    logs: { 'DS-20.log': hoursAgo(30), 'DS-21.log': hoursAgo(9) },
    sizes: { 'DS-20': 'S', 'DS-21': 'XS' },
  });
  w.run('desk-q-eta.mjs', 'build');
  const before = w.lines().length;
  const ghBefore = w.ghCalls().length;
  chmodSync(join(w.state, 'logs'), 0o000);
  const r = w.run('queue.mjs', 'merged', 'DS-21', hoursAgo(1));
  chmodSync(join(w.state, 'logs'), 0o755);
  t('AC3: the merge exits 0 with the logs unreadable', r.status, 0);
  t('AC3: the history gains exactly one line, from spawned_at', [before, w.lines().length, w.lines().at(-1)], [1, 2, { key: 'DS-21', size: 'XS', spawned_at: hoursAgo(5), merged_at: hoursAgo(1), hours: 4 }]);
  t('AC3: no GitHub lookup on a merge after the build', w.ghCalls().length - ghBefore, 0);
}

// ---- AC4: building again repeats nothing -------------------------------------------------------
{
  const w = world({
    tickets: { 'DS-30': { key: 'DS-30', state: 'done', merged_at: daysAgo(1), result: { pr: 30 } }, 'DS-31': { key: 'DS-31', state: 'done', merged_at: daysAgo(2), result: { pr: 31 } } },
    logs: { 'DS-30.log': daysAgo(1.5), 'DS-31.log': daysAgo(2.5) },
  });
  w.run('desk-q-eta.mjs', 'build');
  const r = w.run('desk-q-eta.mjs', 'build');
  const raw = readFileSync(join(w.state, 'eta-history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).key);
  t('AC4: a second build adds nothing and says so', r.stdout.trim(), 'eta history: 0 line(s) added, 2 already recorded');
  t('AC4: no ticket appears twice in the file', raw, ['DS-30', 'DS-31']);
  const again = buildHistory({ state: w.state, queue: w.queue, now: NOW });
  t('AC4: the module build is idempotent too', [again.added.length, again.already], [0, 2]);
}

// ---- AC5: no size is recorded as unknown -------------------------------------------------------
{
  const w = world({
    tickets: { 'DS-40': { key: 'DS-40', state: 'done', merged_at: hoursAgo(1), spawned_at: hoursAgo(2) }, 'DS-41': { key: 'DS-41', state: 'done', merged_at: hoursAgo(1), spawned_at: hoursAgo(3) } },
    sizes: { 'DS-41': '' },
  });
  writeFileSync(join(w.state, 'triage', 'DS-42.json'), '{ torn');
  const built = buildHistory({ state: w.state, queue: w.queue, now: NOW });
  t('AC5: a ticket with no triage record, or no size in it, is recorded as unknown', built.added.map((l) => [l.key, l.size]), [['DS-40', 'unknown'], ['DS-41', 'unknown']]);
  w.queue.tickets['DS-42'] = { key: 'DS-42', state: 'done', merged_at: hoursAgo(0), spawned_at: hoursAgo(1) };
  t('AC5: a torn triage record is unknown too, never guessed', recordMerge({ state: w.state, queue: w.queue, key: 'DS-42', now: NOW }).added.map((l) => l.size), ['unknown']);
}

// ==== The forecast, against fixture repos under a throwaway HOME, DESK_HOME and config root.
// Every check but the CLI's runs on a fixed clock: Mon 19 Oct 2026 18:51, local time.
const FIXED = new Date(2026, 9, 19, 18, 51).getTime();
const HOUR = 3_600_000;
const Z = scratch('desk-q-ships-');
const zenv = { HOME: join(Z, 'home'), DESK_HOME: join(Z, 'deskhome'), DESK_CONFIG_ROOT: join(Z, 'config'), DESK_MACHINE: join(Z, 'machine.md') };
// A machine cap the fixture repos' workers together never fill, so each batch's own slots decide;
// person-use on, so desk-q shows the mode a batch recorded (it never does on a machine that has not opted in).
const SIZING = '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 100` | x |\n';
const PERSON_ON = `${SIZING}| person-use | \`on\` | x |\n| person-use-floor | \`1\` | x |\n`;
writeFileSync(zenv.DESK_MACHINE, PERSON_ON);
const heldBy = (by) => ({ state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by}` } });

// One repo: its config, queue, triage sizes and history. `history` is [size, hours] per merged
// ticket, each merged an hour before the last, counting back from `at`. Its last pass is `pass`
// (default `at`, so it is live then); null means no pass yet. With `batch`, it is that named batch.
function repo(name, port, { workers = 2, tickets, sizes = {}, epics = {}, history, at = FIXED, pass = at, next = null, tracker = null, batch = null, cloud = null }) {
  const slug = `acme__${name}`;
  mkdirSync(join(zenv.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(zenv.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${port}\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`${workers} / 3\` |\n`
    + (cloud == null ? '' : `| Cloud sessions at once | \`4\` | \`${cloud}\` |\n`)
    + (tracker ? `\n## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Tracker | \`${tracker}\` |\n` : ''));
  const tail = batch ? ['batches', batch] : [];
  const qp = join(zenv.DESK_HOME, 'repos', slug, ...tail, 'queue.json');
  mkdirSync(dirname(qp), { recursive: true });
  writeFileSync(qp, JSON.stringify({ version: 1, batch: batch ?? name, concurrency: workers, tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, ...v }])) }));
  const state = join(zenv.HOME, '.desk-autopilot', slug, ...tail);
  mkdirSync(join(state, 'triage'), { recursive: true });
  for (const [k, size] of Object.entries(sizes)) writeFileSync(join(state, 'triage', `${k}.json`), JSON.stringify({ ticket: k, summary: `${k} title`, size, epic: epics[k] ?? null }));
  if (pass != null) {
    mkdirSync(join(state, 'orchestrators'), { recursive: true });
    writeFileSync(join(state, 'orchestrators', 'q.json'), JSON.stringify({ queue: qp, batch: batch ?? name, pid: 1, at: new Date(pass).toISOString(),
      ...(next == null ? {} : { next: new Date(next).toISOString() }) }));
    writeFileSync(join(state, 'passes.jsonl'), `${JSON.stringify({ at: new Date(pass).toISOString(), cap: { config: 3, effective: 3, why: null } })}\n`);
  }
  writeFileSync(join(state, 'eta-history.jsonl'), history.map(([size, hours], i) => {
    const merged = at - (i + 1) * HOUR;
    return `${JSON.stringify({ key: `H-${i}`, size, spawned_at: new Date(merged - hours * HOUR).toISOString(), merged_at: new Date(merged).toISOString(), hours })}\n`;
  }).join(''));
}

const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
// desk-skills is read by the CLI on the real clock, so its history is dated from it.
repo('desk-skills', 3500, {
  tickets: { 'DS-1': { state: 'running', stage: '6/9' }, 'DS-2': { state: 'triaged' }, 'DS-3': { state: 'parked', park: { question: 'which copy?' } }, 'DS-4': heldBy('DS-2') },
  sizes: { 'DS-1': 'M', 'DS-2': 'M', 'DS-3': 'S', 'DS-4': 'M' },
  history: range(12, (i) => ['M', 2 + (i % 5)]), at: Date.now(),
});
repo('alpha', 3100, {
  tickets: {
    'A-1': { state: 'running', stage: '6/9' },
    'A-2': { state: 'triaged' },
    'A-3': { state: 'triaged', collides_with: 'A-4' },
    'A-4': { state: 'triaged', collides_with: 'A-3' },
    'A-5': heldBy('A-3'),
    'A-6': { state: 'parked', park: { question: 'which copy?' } },
    'A-7': { ...heldBy('A-6'), open_questions: 1, outside_blockers: [{ key: 'EXT-7', category: 'new' }] },
  },
  sizes: { 'A-1': 'M', 'A-2': 'S', 'A-3': 'M', 'A-4': 'M', 'A-5': 'S', 'A-6': 'M', 'A-7': 'S' },
  history: [...range(6, (i) => ['S', 1 + i]), ...range(6, (i) => ['M', 2 + i])],
});
// beta has no size L history, only 3 of size M, and B-2 has no triage record at all.
repo('beta', 3300, {
  workers: 3,
  tickets: { 'B-1': { state: 'triaged' }, 'B-2': { state: 'triaged' }, 'B-3': { state: 'triaged' } },
  sizes: { 'B-1': 'L', 'B-3': 'M' },
  history: [...range(10, (i) => ['S', 1 + i]), ...range(3, (i) => ['M', 2 + i])],
});
repo('nine', 3200, { tickets: { 'N-1': { state: 'triaged' } }, sizes: { 'N-1': 'S' }, history: range(9, () => ['S', 2]) });

// ---- forecast AC1: `desk-q ships <repo> --plain` from the shell
const DESK_Q = join(BIN, 'desk-q.mjs');
const cli = (...args) => spawnSync(process.execPath, [DESK_Q, ...args], { encoding: 'utf8', env: { ...zenv, PATH: process.env.PATH } });
const shipped = cli('ships', 'desk-skills', '--plain');
const dsRows = shipped.stdout.split('\n').filter((l) => /^ {2}DS-\d+ /.test(l));
t('DS-161 AC1: ships exits 0', shipped.status, 0);
t('DS-161 AC1: a STARTS and SHIPS header', shipped.stdout.split('\n').some((l) => /^ {2}TICKET\s+STATE\s+STARTS\s+SHIPS$/.test(l)), true);
t('DS-161 AC1: one line per unfinished ticket, with its key and state', dsRows.map((l) => l.trim().split(/\s+/).slice(0, 3).join(' ')), ['DS-1 ● running', 'DS-2 ○ ready', 'DS-3 ◆ needs', 'DS-4 · waiting']);
t('DS-161 AC1: the running and ready rows carry a start and a ship time', [/^ {2}DS-1\s+● running\s+running\s+\S/.test(dsRows[0]), /^ {2}DS-2\s+○ ready\s+now\s+\S/.test(dsRows[1])], [true, true]);
t('DS-161 AC1: when is an alias of ships', cli('when', 'desk-skills', '--plain').stdout.split('\n').filter((l) => /^ {2}DS-\d+ /.test(l)).length, 4);

Object.assign(dropLogin(), zenv);
delete process.env.COLORFGBG;
delete process.env.COLORTERM;
const Q = await import(DESK_Q);
const { forecast, when } = await import('../desk/bin/desk-q-eta.mjs');
const alpha = Q.loadRepos(FIXED).find((r) => r.name === 'alpha');
const F = Q.forecastOf(alpha, { now: FIXED });
const show = (key, opts = {}) => Q.ticketScreen(alpha, key, { now: FIXED, ...opts }).split('\n');

// ---- forecast AC2 and AC3: a hold and a collision each wait for the other ticket's ship time
t('DS-161 AC2: a waiting ticket starts no earlier than its blocker ships', F.T['A-5'].start >= F.T['A-3'].likely, true);
t('DS-161 AC3: of two colliding tickets, the later starts no earlier than the earlier ships', F.T['A-4'].start >= F.T['A-3'].likely, true);

// ---- forecast AC4: running and ready-now on the repo screen
const alphaRows = Q.repoScreen(alpha, { now: FIXED }).split('\n');
const rowFor = (rows, key) => rows.find((l) => new RegExp(`^\\s+\\*?\\d+\\s+${key}\\s`).test(l)) ?? '';
t('DS-161 AC4: a running ticket starts "running"', /A-1\s+● running\s+stage 6\/9 as of \d\d:\d\d\s+running\s+\S/.test(rowFor(alphaRows, 'A-1')), true);
t('DS-161 AC4: a ready ticket a free worker takes starts "now"', /A-2\s+○ ready\s+starts at the next pass\s+now\s+\S/.test(rowFor(alphaRows, 'A-2')), true);
// DS-1703 AC3: a last pass that recorded its phases puts its time and three slowest phases under the pass line.
const alphaPass = alpha.passLine;
alpha.passLine = { ...alphaPass, duration_ms: 229000, phases: { setup: 1000, spawn: 121000, reconcile: 40000, 'live reads': 20400, verdict: 300 } };
const phasedRows = Q.repoScreen(alpha, { now: FIXED, width: 200 }).split('\n');
alpha.passLine = { ...alphaPass, duration_ms: 90_000_000, phases: { spawn: 3_725_000 } };
const longRows = Q.repoScreen(alpha, { now: FIXED, width: 200 }).split('\n');
alpha.passLine = alphaPass;
t('DS-1703 AC3: a pass past an hour reads in desk-q\'s one duration format', longRows.find((l) => l.includes('last pass took'))?.trim(), 'last pass took 1d 1h; slowest: spawn 1h 2m');
const phasedAt = phasedRows.findIndex((l) => l.includes('last pass took'));
t('DS-1703 AC3: the repo screen shows the last pass\'s time and its three slowest phases', phasedRows[phasedAt]?.trim(), 'last pass took 3m 49s; slowest: spawn 2m 1s · reconcile 40s · live reads 20s');
t('DS-1703 AC3: and none for a last pass that recorded no phases', alphaRows.some((l) => l.includes('slowest:')), false);

// ---- forecast AC5 and AC6: no date while it waits on the user, or is stuck
t('DS-161 AC5: a ticket waiting on the user has no date', F.T['A-6'], null);
t('DS-161 AC5 (DS-218 AC5): and its screen starts once answered, with no date, and says to press c',
  [show('A-6').includes('Starts    once you answer it'), show('A-6').includes('Ships     no date  Press c to date it as if answered at the next check-in.')], [true, true]);
t('DS-161 AC6: a stuck ticket has no date', F.T['A-7'], null);
t('DS-161 AC6 (DS-218 AC5): and its screen says it starts once its outside blockers are done, with no date',
  [show('A-7').includes('Starts    not until its outside blockers are done'), show('A-7').includes('Ships     no date')], [true, true]);

// ---- forecast AC7: too little history gives no dates
const nine = Q.run(['ships', 'nine', '--plain'], { now: FIXED });
t('DS-161 AC7: 9 merged tickets: says so, and that estimates need 10', nine, 'nine · No ship estimate: nine has 9 merged autopilot tickets in its history (the last 30 days), and estimates need 10.');

// ---- forecast AC8: dates counted in calendar days
const at = (...a) => new Date(...a).getTime();
t('DS-161 AC8: today, the next 6 days, a week out, and another year', [at(2026, 9, 19, 21, 30), at(2026, 9, 22, 14, 30), at(2026, 9, 26, 10, 0), at(2027, 0, 4, 9, 0)].map((x) => when(x, FIXED)),
  ['today 21:30', 'Thu 14:30', '26 Oct', '4 Jan 2027']);

// ---- forecast AC9: STARTS and SHIPS on the queue, ALL DONE BY on the overview
t('DS-161 AC9: the queue screen has STARTS and SHIPS columns', alphaRows.some((l) => /^\s+#\s+TICKET\s+STATE\s+WHAT IT NEEDS\s+STARTS\s+SHIPS\s+TITLE$/.test(l)), true);
const ov = Q.overview(Q.loadRepos(FIXED), { now: FIXED, avail: 30, all: true }).split('\n');
t('DS-161 AC9 (DS-279 AC16): the overview has an ALL DONE BY column', ov.some((l) => /DONE\s+ALL DONE BY\s+WORKERS$/.test(l)), true);
t('DS-161 AC9: giving when the repo\'s last dated ticket ships', (ov.find((l) => /^ {2}alpha /.test(l)) ?? '').includes(`  ${when(F.clears, FIXED)}`), true);

// ---- forecast AC10: the ticket screen's dates and the history behind them
// A ticket page field's text: its line and the lines it wraps onto, indented under its value.
const field = (ls, label) => {
  const i = ls.findIndex((l) => l.startsWith(`${label.padEnd(10)}`));
  if (i < 0) return '';
  const out = [ls[i]];
  for (let j = i + 1; j < ls.length && /^ {10}\S/.test(ls[j]); j++) out.push(ls[j].trim());
  return out.join(' ');
};
const a3 = show('A-3');
t('DS-161 AC10: starts, then ships and could run to', [/^Starts {4}\S/.test(field(a3, 'Starts')), /^Ships {5}\S.*? {2}could run to \S.*? \(1 run in 5 is later\)$/.test(field(a3, 'Ships'))], [true, true]);
t('DS-161 AC10: could run to is no earlier than ships', F.T['A-3'].late >= F.T['A-3'].likely, true);
t('DS-161 AC10: then how many merged tickets of its size the history holds', field(a3, 'Based on').startsWith('Based on  6 merged size M tickets in alpha · typical '), true);
const beta = Q.loadRepos(FIXED).find((r) => r.name === 'beta');
const histLine = (key) => field(Q.ticketScreen(beta, key, { now: FIXED }).split('\n'), 'Based on');
t('DS-161 AC10 (#1487 AC7): a size the history has none of still names its count, 0, and the sizes it borrowed', histLine('B-1').startsWith('Based on  13 merged tickets in beta (0 of size L; sizes M, S scaled to L) · typical '), true);
t('DS-161 AC10: a ticket triage gave no size says so', histLine('B-2').startsWith('Based on  13 merged tickets in beta (triage recorded no size) · typical '), true);
t('DS-161 AC10 (#1487 AC7): a size with too few to use alone names its count, and the sizes it borrowed', histLine('B-3').startsWith('Based on  13 merged tickets in beta (3 of size M; sizes S scaled to M) · typical '), true);

// ---- forecast AC11: the same files and clock give the same dates
const rows = alpha.rows.map(({ t: tk, k }) => ({ key: tk.key, k, size: 'M', stage: tk.stage, held: String(tk.held_by ?? '').split('|').filter(Boolean), collides: String(tk.collides_with ?? '').split('|').filter(Boolean) }));
const hist = range(12, (i) => ({ size: 'M', hours: 1 + i }));
t('DS-161 AC11: two forecasts over the same input are identical', JSON.stringify(forecast({ rows, workers: 2, history: hist, now: FIXED })) === JSON.stringify(forecast({ rows, workers: 2, history: hist, now: FIXED })), true);
// A second copy of the model, which holds the forecast cache, starts with it empty, so its ships runs
// the simulation afresh.
const Q2 = await import(`${pathToFileURL(join(BIN, 'desk-q-model.mjs')).href}?again`);
t('DS-161 AC11: and ships prints the same dates twice', Q2.run(['ships', 'alpha', '--plain'], { now: FIXED }), Q.run(['ships', 'alpha', '--plain'], { now: FIXED }));

// ---- forecast AC12: c dates tickets waiting on the user at the next check-in, and c again undoes it
const { PassThrough } = await import('node:stream');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const input = new PassThrough();
Object.assign(input, { isTTY: true, setRawMode: () => {} });
const output = { buf: '', columns: 160, rows: 40, write(s) { this.buf += s; }, on() {}, removeListener() {} };
const ui = Q.interactive({ input, output, start: { kind: 'repo', slug: 'acme__alpha' }, exit: () => {}, refreshMs: 600000, clock: () => FIXED, probeWith: async () => ({ ran: false }) });
const frame = () => output.buf.split('\x1b[H').at(-1).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\r\n');
const a6 = () => frame().find((l) => /\sA-6\s/.test(l)) ?? '';
// The note follows the tab line, under the breadcrumb, or takes the line below it when the tabs leave
// no room (at 160 columns, with seven tabs, it does).
const note = () => frame().slice(1, 3).find((l) => l.includes('Tickets that need your answer'))?.trimEnd() ?? '';
await sleep(20);
const UNDATED = 'Tickets that need your answer have no date · c: date them as if answered at the next check-in';
t('DS-161 AC12 (DS-188 AC3): before c, the header says tickets that need your answer have no date', note().endsWith(UNDATED) && /no date/.test(a6()), true);
input.write('c'); await sleep(20);
t('DS-161 AC12 (DS-188 AC4): after c, the header says they are dated at the next check-in', note().endsWith('Tickets that need your answer dated at the next check-in · c to undo'), true);
t('DS-161 AC12: and the ticket waiting on the user has a date', a6().includes(`  ${when(Q.forecastOf(alpha, { now: FIXED, checkin: true }).T['A-6'].likely, FIXED)}  `) && !/no date/.test(a6()), true);
t('DS-161 AC12: from no earlier than the next check-in, Tue 08:00', Q.forecastOf(alpha, { now: FIXED, checkin: true }).T['A-6'].start >= at(2026, 9, 20, 8, 0), true);
input.write('c'); await sleep(20);
t('DS-161 AC12: c again takes the dates away', note().endsWith(UNDATED) && /no date/.test(a6()), true);
ui.finish(0);

// ==== DS-162: each ticket's first estimate, kept beside its merge, and how often it held.
const { readEstimates, ESTIMATE_MODEL } = await import('../desk/bin/desk-q-eta.mjs');
const stateOf = (name) => join(zenv.HOME, '.desk-autopilot', `acme__${name}`);
const repoAt = (name, now = FIXED) => Q.loadRepos(now).find((r) => r.name === name);
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60_000;

// ---- AC1: the first forecast to date a ticket saves it; a later one leaves it alone
repo('gamma', 3600, {
  tickets: { 'G-1': { state: 'triaged' }, 'G-2': { state: 'triaged' }, 'G-3': { state: 'parked', park: { question: 'which copy?' } } },
  sizes: { 'G-1': 'M', 'G-2': 'M', 'G-3': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]),
});
const gF = Q.forecastOf(repoAt('gamma'), { now: FIXED });
const g1 = readEstimates(stateOf('gamma')).get('G-1');
t('DS-162 AC1: the first forecast saves its starts, ships and could-run-to times, and the model that made them', g1 && [g1.at, g1.starts, g1.ships, g1.could_run_to, g1.model],
  [iso(FIXED), iso(gF.T['G-1'].start), iso(gF.T['G-1'].likely), iso(gF.T['G-1'].late), ESTIMATE_MODEL]);
const gFile = () => readFileSync(join(stateOf('gamma'), 'eta.jsonl'), 'utf8');
const gBefore = gFile();
const gLater = Q.forecastOf(repoAt('gamma', FIXED + 10 * MIN), { now: FIXED + 10 * MIN });
Q.forecastOf(repoAt('gamma', FIXED + 10 * MIN), { now: FIXED + 10 * MIN, checkin: true });
t('DS-162 AC1: a later forecast with other dates does not overwrite it', [gLater.T['G-1'].likely !== gF.T['G-1'].likely, gFile() === gBefore], [true, true]);
t('DS-162 AC1: a ticket dated only at the next check-in (c) saves no estimate', readEstimates(stateOf('gamma')).has('G-3'), false);
// ---- A batch asked again in one build and minute (home asks each repo's queueDone three times a
// build) is answered as first, its inputs not read again: a history emptied since is not seen until the
// next minute, the next build (one after held reads land, over the same listing) or outside a build.
const { newBuild } = await import(pathToFileURL(join(BIN, 'build-memo.mjs')).href);
const gNow = FIXED + 20 * MIN, gOnce = repoAt('gamma', gNow), gHist = join(stateOf('gamma'), 'eta-history.jsonl'), gHistText = readFileSync(gHist, 'utf8');
// The first build's last answer for the listing is the full history's, so a memo that outlived the build
// would answer the next build with it.
const gAsked = newBuild(() => {
  const first = Q.forecastOf(gOnce, { now: gNow });
  writeFileSync(gHist, '');
  return [first.none, Q.forecastOf(gOnce, { now: gNow }) === first];
});
t('one build answers a batch again in its minute as first, its history unread', gAsked, [undefined, true]);
t('a new build over the same listing, or a call outside a build, works it out again', [newBuild(() => Q.forecastOf(gOnce, { now: gNow }).none), Q.forecastOf(gOnce, { now: gNow }).none], [true, true]);
// Each in a build of its own, so neither call is checked against an entry the other replaced.
const againIn = (opts) => newBuild(() => { const first = Q.forecastOf(gOnce, { now: gNow }); return Q.forecastOf(gOnce, opts) === first; });
t('in one build another check-in, or another minute, works it out again', [againIn({ now: gNow, checkin: true }), againIn({ now: gNow + MIN })], [false, false]);
writeFileSync(gHist, gHistText);

// ---- AC2: the merge time goes beside the saved estimate
const gQueue = join(zenv.DESK_HOME, 'repos', 'acme__gamma', 'queue.json');
const merge = (key, when) => spawnSync(process.execPath, [join(BIN, 'queue.mjs'), 'merged', key, when], { encoding: 'utf8',
  env: cleanEnv({ ...zenv, DESK_QUEUE: gQueue, DESK_AUTOPILOT_STATE: stateOf('gamma'), DESK_GH_REPO: 'acme/gamma' }) });
const m1 = merge('G-1', iso(FIXED + 3 * HOUR));
t('DS-162 AC2: queue.mjs merged exits 0 and says the estimate was kept', [m1.status, /first estimate kept with its merge/.test(m1.stdout)], [0, true]);
t('DS-162 AC2: the merge time is saved beside the estimate', readEstimates(stateOf('gamma')).get('G-1'), { ...g1, merged_at: iso(FIXED + 3 * HOUR) });
merge('G-1', iso(FIXED + 5 * HOUR));
t('DS-162 AC2: a second merged call keeps the first merge time', readEstimates(stateOf('gamma')).get('G-1').merged_at, iso(FIXED + 3 * HOUR));

// Saved estimates, oldest merge first: [shipped before could-run-to?] per ticket.
const saved = (name, hits) => writeFileSync(join(stateOf(name), 'eta.jsonl'), hits.flatMap((hit, i) => {
  const merged = FIXED - (hits.length - i) * HOUR;
  return [{ key: `E-${i}`, at: iso(merged - 5 * HOUR), starts: iso(merged - 5 * HOUR), ships: iso(merged - HOUR), could_run_to: iso(merged + (hit ? HOUR : -HOUR / 2)), model: ESTIMATE_MODEL },
    { key: `E-${i}`, merged_at: iso(merged) }];
}).map((l) => `${JSON.stringify(l)}\n`).join(''));

// ---- AC3: 31 of the last 40 merged before their could-run-to time; 5 older misses do not count
repo('hits', 3700, { tickets: { 'X-1': { state: 'triaged' } }, sizes: { 'X-1': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]) });
saved('hits', [...range(5, () => false), ...range(40, (i) => i % 40 >= 9)]);
const RATE = '78% shipped before their could-run-to time (last 40 tickets) · median error +1.0 h late · 80% within 1.0 h';
t('DS-162 AC3 (DS-218 AC8): the Timeline\'s forecast line, under the Queue\'s header, gives the hit rate',
  Q.timelineScreen(Q.loadRepos(FIXED), 'acme__hits', { now: FIXED }).split('\n')[4], `hit rate  ${RATE}`);
t('DS-162 AC3: and so does --plain', Q.run(['ships', 'hits', '--plain'], { now: FIXED }).split('\n').slice(0, 3).includes(RATE), true);

// ---- AC4: no pass for 15 minutes stops the dates
repo('quiet', 3800, { tickets: { 'Q-1': { state: 'triaged' } }, sizes: { 'Q-1': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]), pass: FIXED - 20 * MIN });
const quiet = repoAt('quiet');
const STOPPED = ['quiet · passes stopped 20m ago (last pass 18:31)',
  'Running workers carry on, but nothing new starts and stages are not updated.',
  'To resume: run /desk-autopilot in quiet.'];
t('DS-162 AC4 (DS-188 AC1, AC6): ships gives no dates, says passes stopped and how to resume them', Q.run(['ships', 'quiet', '--plain'], { now: FIXED }).split('\n').slice(0, 3), STOPPED);
t('DS-162 AC4 (DS-185 AC3): the queue screen dates nothing, and no cell reads paused', /\sQ-1\s+○ ready\s+starts when passes resume\s+—\s+—\s/.test(Q.repoScreen(quiet, { now: FIXED })), true);
t('DS-162 AC4 (DS-188 AC1): the ticket screen says passes stopped in place of its dates', field(Q.ticketScreen(quiet, 'Q-1', { now: FIXED }).split('\n'), 'Ships'),
  'Ships     no date  Passes stopped 20m ago, so no dates until they resume.');
const quietRow = Q.overview(Q.loadRepos(FIXED), { now: FIXED, avail: 30, all: true }).split('\n').find((l) => /^ {2}quiet /.test(l)) ?? '';
t('DS-162 AC4 (DS-188 AC1): the overview\'s ALL DONE BY reads passes stopped, not paused', [/\spasses stopped\s/.test(quietRow), /paused/.test(quietRow)], [true, false]);
t('DS-162 AC4: and a stopped forecast saves no estimate', readEstimates(stateOf('quiet')).size, 0);
// Every screen that describes a stopped batch.
const quietViews = { repo: Q.repoScreen(quiet, { now: FIXED }), ticket: Q.ticketScreen(quiet, 'Q-1', { now: FIXED }), ships: Q.run(['ships', 'quiet', '--plain'], { now: FIXED }),
  timeline: Q.timelineScreen(Q.loadRepos(FIXED), 'acme__quiet', { now: FIXED }), days: Q.daysScreen(Q.loadRepos(FIXED), 'acme__quiet', { now: FIXED }),
  epics: await epicsView('acme__quiet'), overview: Q.overview(Q.loadRepos(FIXED), { now: FIXED, avail: 30, all: true }).split('\n').find((l) => /^ {2}quiet /.test(l)) ?? '' };
// The overview's row says it in two columns: LAST PASS "■ stopped · 20m", ALL DONE BY "passes stopped";
// the repo screen's header "■ stopped · 20m", then the last pass's time.
const saysStopped = { overview: /stopped · 20m .*passes stopped/, repo: /^■ stopped · 20m {2}last pass 18:31 │ /m };
t('DS-188 AC1: every screen of a stopped batch says passes stopped 20m ago and never paused',
  Object.fromEntries(Object.entries(quietViews).map(([k, s]) => [k, [(saysStopped[k] ?? /passes stopped 20m ago/i).test(s), /paused/i.test(s)]])),
  Object.fromEntries(Object.keys(quietViews).map((k) => [k, [true, false]])));

// ---- DS-185: a batch between passes more than 15 minutes apart is live until its next pass is overdue
const between = { tickets: { 'B-1': { state: 'running', stage: '3/9' }, 'B-2': { state: 'running', stage: '0/9' }, 'B-3': { state: 'triaged' }, 'B-4': { state: 'triaged' } },
  sizes: { 'B-1': 'M', 'B-2': 'M', 'B-3': 'M', 'B-4': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]) };
repo('waiting', 4600, { ...between, pass: FIXED - 22 * MIN, next: FIXED + 5 * MIN });
repo('gone', 4610, { ...between, pass: FIXED - 22 * MIN });
repo('overdue', 4620, { ...between, pass: FIXED - 40 * MIN, next: FIXED - 15 * MIN });
const bRow = (out, key) => out.split('\n').find((l) => new RegExp(`\\s${key}\\s`).test(l)) ?? '';
const waiting = Q.repoScreen(repoAt('waiting'), { now: FIXED, width: 200 });
t('DS-185 AC1: a recorded next pass in the future keeps a batch live 22m after its last pass', repoAt('waiting').live, true);
t('DS-185 AC1: its rows are dated, the running one reads running, and no cell reads paused',
  [/\sB-1\s+● running\s+.*\srunning\s+\S/.test(bRow(waiting, 'B-1')), /\spaused\s/.test(waiting), /\sB-3\s+○ ready\s+.*\s(now|\S+ \d\d:\d\d|\d\d:\d\d)\s/.test(bRow(waiting, 'B-3'))], [true, false, true]);
t('DS-185 AC2 (DS-215 AC11): the header gives the next pass\'s time', /^● session {2}last pass 22m ago · next pass 18:56 │ workers 2 of 2 · cap \d+ · machine \d+ of 100 │ batch waiting$/.test(waiting.split('\n')[2]), true);
const gone = Q.repoScreen(repoAt('gone'), { now: FIXED, width: 200 });
const overdue = Q.repoScreen(repoAt('overdue'), { now: FIXED, width: 200 });
t('DS-185 AC3: with no next pass recorded, 22m without a pass is stopped', repoAt('gone').live, false);
t('DS-185 AC3: and with its next pass more than the grace period overdue', repoAt('overdue').live, false);
t('DS-185 AC3: no STARTS or SHIPS cell reads paused, and running rows start "running"',
  [gone, overdue].map((s) => [/paused/.test(s), /\sB-1\s+● running\s+stage 3\/9 as of \d\d:\d\d\s+running\s+—\s/.test(bRow(s, 'B-1'))]), [[false, true], [false, true]]);
const CARRY_ON = ['Running workers carry on, but nothing new starts and stages are not updated.', 'To resume: run /desk-autopilot in gone.'];
t('DS-185 AC3 (DS-188 AC6, DS-215 AC5): the header says passes stopped, when, what carries on, and how to resume',
  [/^■ stopped · 22m {2}last pass 18:29 │ workers 2 of 2 · cap \d+ · machine \d+ of 100 │ batch gone$/.test(gone.split('\n')[2]), gone.split('\n').slice(3, 5)], [true, CARRY_ON]);
t('DS-185 AC3: an overdue next pass is named', /^■ loop stopped · 40m {2}last pass 18:11, next was due 18:36 │ /.test(overdue.split('\n')[2]), true);
// issue-1747: a session's batch whose next pass is overdue says its loop stopped, as a problem, before how to resume.
t('issue-1747 an overdue next pass says the loop stopped and the session to restart', overdue.split('\n')[3], 'The next pass was due at 18:36 and has not run: the loop stopped.');
t('DS-185 AC4: a running row\'s stage is as of the last pass', /\sB-2\s+● running\s+stage 0\/9 as of 18:29\s/.test(bRow(waiting, 'B-2')), true);
t('DS-185 AC5: a ready row with every worker busy says it waits for one', /\sB-3\s+○ ready\s+waits for a worker \(2 of 2 busy\)\s/.test(bRow(waiting, 'B-3')), true);
// issue-1543 AC5: a ready row the last pass held behind running tickets on a shared file's budget names
// them, not a worker, and one from another batch (B-9) too. A collision recorded with no pass hold
// (B-4 with B-2: the file still had a place) holds nothing, nor a holder no longer running (B-6). A
// handoff of this batch waiting for its next session (B-8) still holds (pass.mjs budgetHolds).
repo('shared', 4640, { ...between, tickets: { ...between.tickets, 'B-3': { state: 'triaged', collides_with: 'B-1' }, 'B-4': { state: 'triaged', collides_with: 'B-2' },
  'B-5': { state: 'triaged' }, 'B-6': { state: 'triaged' }, 'B-7': { state: 'triaged' }, 'B-8': { state: 'triaged', handoff: 'pending' } },
  sizes: { ...between.sizes, 'B-5': 'M', 'B-6': 'M', 'B-7': 'M', 'B-8': 'M' }, pass: FIXED - 2 * MIN, next: FIXED + 5 * MIN });
writeFileSync(join(stateOf('shared'), 'passes.jsonl'), [
  { at: new Date(FIXED - 30 * MIN).toISOString(), collisions: [{ key: 'B-4', with: ['B-2'], files: ['a.mjs'] }] },
  { at: new Date(FIXED - 2 * MIN).toISOString(), collisions: [{ key: 'B-3', with: ['B-1', 'B-9'], files: ['a.mjs'] }, { key: 'B-5', with: ['B-6'], files: ['b.mjs'] },
    { key: 'B-7', with: ['B-8'], files: ['c.mjs'] }] },
].map((l) => `${JSON.stringify(l)}\n`).join(''));
const shared = Q.repoScreen(repoAt('shared'), { now: FIXED, width: 200 });
t('issue-1543 AC5: a ready row the last pass held on shared files names its holders while every worker is busy', /\sB-3\s+○ ready\s+waits for B-1, B-9 \(shared files\)\s/.test(bRow(shared, 'B-3')) || bRow(shared, 'B-3'), true);
t('issue-1543 AC5: a collision the last pass did not hold on still waits for a worker', /\sB-4\s+○ ready\s+waits for a worker \(2 of 2 busy\)\s/.test(bRow(shared, 'B-4')) || bRow(shared, 'B-4'), true);
t('issue-1543 AC5: a holder no longer running holds nothing', /\sB-5\s+○ ready\s+waits for a worker \(2 of 2 busy\)\s/.test(bRow(shared, 'B-5')) || bRow(shared, 'B-5'), true);
t('issue-1543 AC5: a handoff of this batch waiting for its next session is named as a holder', /\sB-7\s+○ ready\s+waits for B-8 \(shared files\)\s/.test(bRow(shared, 'B-7')) || bRow(shared, 'B-7'), true);
// No ready ticket ahead of B-4 takes the one free slot.
const { 'B-3': _b3, ...noB3 } = between.tickets;
repo('sharedRoomy', 4650, { ...between, workers: 3, tickets: { ...noB3, 'B-4': { state: 'triaged', collides_with: 'B-2' } }, pass: FIXED - 2 * MIN });
t('issue-1543 AC5: with a free slot and no pass hold, a colliding ready row starts at the next pass', /\sB-4\s+○ ready\s+starts at the next pass\s/.test(bRow(Q.repoScreen(repoAt('sharedRoomy'), { now: FIXED, width: 200 }), 'B-4')), true);
repo('roomy', 4630, { ...between, workers: 3, pass: FIXED - 2 * MIN });
t('DS-185 AC5: with a free slot, a ready row starts at the next pass', /\sB-3\s+○ ready\s+starts at the next pass\s/.test(bRow(Q.repoScreen(repoAt('roomy'), { now: FIXED, width: 200 }), 'B-3')), true);
// DS-1181 AC5: a ticket the last pass held behind a higher priority (its line's `priority`) waits for
// that ticket, neither ready nor needing you; once the higher one has started, it is ready again.
repo('prio', 4675, { tickets: { 'P-1': { state: 'triaged' }, 'P-2': { state: 'triaged' }, 'P-3': { state: 'triaged' }, 'P-4': { state: 'running', stage: '3/9', spawned_at: iso(FIXED - 9 * MIN) } },
  sizes: { 'P-1': 'M', 'P-2': 'M', 'P-3': 'M', 'P-4': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]), workers: 3, pass: FIXED - 2 * MIN });
writeFileSync(join(stateOf('prio'), 'passes.jsonl'), `${JSON.stringify({ at: new Date(FIXED - 2 * MIN).toISOString(), held_by: { 'P-2': 'priority', 'P-3': 'priority' }, priority: { 'P-2': 'P-1', 'P-3': 'P-4' } })}\n`);
const prio = Q.repoScreen(repoAt('prio'), { now: FIXED, width: 200 });
t('DS-1181 AC5 a ticket held behind a higher priority shows waiting for that key, not ready or needs you',
  /\sP-2\s+\S+ waiting\s+waits for P-1, a higher priority\s/.test(bRow(prio, 'P-2')) || bRow(prio, 'P-2'), true);
t('DS-1181 AC5 once the higher ticket has started, the held one is ready again', /\sP-3\s+○ ready\s/.test(bRow(prio, 'P-3')) || bRow(prio, 'P-3'), true);
// ---- #1564: a cloud session takes no worker slot, only one of §3b "Cloud sessions at once"
const clouded = { tickets: { 'C-1': { state: 'running', stage: '3/9' }, 'C-2': { state: 'running', stage: '3/9', location: 'cloud' }, 'C-3': { state: 'running', stage: '2/9', location: 'cloud' },
  'C-4': { state: 'triaged', location: 'cloud' }, 'C-5': { state: 'triaged' } }, sizes: { 'C-1': 'M', 'C-2': 'M', 'C-3': 'M', 'C-4': 'M', 'C-5': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]), pass: FIXED - 2 * MIN };
repo('cloudfull', 4640, { ...clouded, workers: 1, cloud: 2 });
repo('cloudroom', 4650, { ...clouded, workers: 1, cloud: 3 });
const cloudFull = Q.repoScreen(repoAt('cloudfull'), { now: FIXED, width: 200 });
const cloudRoom = Q.repoScreen(repoAt('cloudroom'), { now: FIXED, width: 200 });
t('#1564 AC4: the counts line shows local and cloud running apart', /● 1 local · ☁ 2 cloud(\s|$)/m.test(cloudFull), true);
t('#1564 AC4: at the cloud limit, a ready cloud ticket waits for a cloud session, and a local one for a worker',
  [/\sC-4\s+○ ready\s+waits for a cloud session \(2 of 2 busy\)\s/.test(bRow(cloudFull, 'C-4')), /\sC-5\s+○ ready\s+waits for a worker \(1 of 1 busy\)\s/.test(bRow(cloudFull, 'C-5'))], [true, true]);
t('#1564 AC1: with every worker busy but a cloud session free, a ready cloud ticket starts at the next pass',
  [/\sC-4\s+○ ready\s+starts at the next pass\s/.test(bRow(cloudRoom, 'C-4')), /\sC-5\s+○ ready\s+waits for a worker \(1 of 1 busy\)\s/.test(bRow(cloudRoom, 'C-5'))], [true, true]);
// issue-1543 AC5: the pass holds a cloud start behind shared files too (spawn-loop's file-budget step),
// so a ready cloud ticket it held names its holders even with a cloud session free.
repo('cloudheld', 4655, { ...clouded, workers: 1, cloud: 3 });
writeFileSync(join(stateOf('cloudheld'), 'passes.jsonl'), `${JSON.stringify({ at: new Date(FIXED - 2 * MIN).toISOString(), collisions: [{ key: 'C-4', with: ['C-2'], files: ['a.mjs'] }] })}\n`);
t('issue-1543 AC5: a ready cloud ticket the last pass held on shared files names its holders, not a free cloud session',
  /\sC-4\s+○ ready\s+waits for C-2 \(shared files\)\s/.test(bRow(Q.repoScreen(repoAt('cloudheld'), { now: FIXED, width: 200 }), 'C-4')) || bRow(Q.repoScreen(repoAt('cloudheld'), { now: FIXED, width: 200 }), 'C-4'), true);
// #1564 AC2: the limit counts every batch of the repo, as the pass does, so a named batch's own screen
// names it when the standing batch's cloud sessions fill it.
repo('cloudsib', 4660, { tickets: { 'D-1': { state: 'running', stage: '3/9', location: 'cloud' }, 'D-2': { state: 'running', stage: '3/9', location: 'cloud' } },
  sizes: { 'D-1': 'M', 'D-2': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]), pass: FIXED - 2 * MIN, cloud: 2 });
repo('cloudsib', 4660, { batch: 'side', tickets: { 'D-3': { state: 'triaged', location: 'cloud' } }, sizes: { 'D-3': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]), pass: FIXED - 2 * MIN, cloud: 2 });
const sideBatch = Q.loadRepos(FIXED).find((r) => r.repo === 'cloudsib' && r.batch === 'side');
t('#1564 AC2: a named batch\'s ready cloud ticket waits on the cloud sessions its sibling batch holds',
  /\sD-3\s+○ ready\s+waits for a cloud session \(2 of 2 busy\)\s/.test(bRow(Q.repoScreen(sideBatch, { now: FIXED, width: 200 }), 'D-3')), true);
// #1581: a running cloud session's row names the account it started under; back for a local try, it does not.
repo('cloudy', 4670, { tickets: { 'C-1': { state: 'running', stage: 'cloud', location: 'cloud', cloud: { started: iso(FIXED - 5 * MIN), login: { name: 'studia', email: 'ops@acme.test' } } },
  'C-2': { state: 'running', stage: '3/9', location: 'cloud', result: { pr: 7 }, cloud: { pr_at: iso(FIXED - 9 * MIN), login: { name: 'studia', email: 'ops@acme.test' } } } },
  sizes: { 'C-1': 'M', 'C-2': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]), pass: FIXED - 2 * MIN });
const cloudy = Q.repoScreen(repoAt('cloudy'), { now: FIXED, width: 200 });
t('#1581 AC2 a cloud session\'s row names its account', [/\sC-1\s+● running\s+stage cloud as of \d\d:\d\d · on ops@acme\.test\s/.test(bRow(cloudy, 'C-1')), / on ops@acme\.test/.test(bRow(cloudy, 'C-2'))], [true, false]);
// issue-1587 AC4: the mode the last pass recorded while the person uses the computer, and each ticket's
// place at start with why (or, cloud-able and not started, that it is placed when it starts).
repo('inuse', 4680, { tickets: { 'P-1': { state: 'running', stage: '3/9', start_place: { where: 'local', why: 'it must run on this computer', at: iso(FIXED - 5 * MIN) } },
  'P-2': { state: 'triaged', cloud_ok: true } }, sizes: { 'P-1': 'M', 'P-2': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]), pass: FIXED - 2 * MIN });
{
  const qp = join(zenv.DESK_HOME, 'repos', 'acme__inuse', 'queue.json');
  const qj = JSON.parse(readFileSync(qp, 'utf8'));
  writeFileSync(qp, JSON.stringify({ ...qj, person_use: { on: true, since: '2026-11-27T09:05:00.000Z', calm_since: null, gb: 14, cpu: 2, floor: 1 } }));
}
const inUse = Q.repoScreen(repoAt('inuse'), { now: FIXED, width: 200 });
t('issue-1587 AC4 desk-q says the person is using this computer: local cap 1, cloud first', inUse.split('\n').some((l) => l.startsWith('you\'re using this computer: local cap 1, cloud first · since 09:05')), true);
t('issue-1587 AC4 and says nothing of it with the mode off', cloudy.includes('using this computer'), false);
// DS-1064 AC3 / AC4: "cloud first" only while a cloud-able ticket waits to start.
repo('inuselocal', 4685, { tickets: { 'P-3': { state: 'triaged' } }, sizes: { 'P-3': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]), pass: FIXED - 2 * MIN });
{
  const qp = join(zenv.DESK_HOME, 'repos', 'acme__inuselocal', 'queue.json');
  const qj = JSON.parse(readFileSync(qp, 'utf8'));
  writeFileSync(qp, JSON.stringify({ ...qj, person_use: { on: true, since: '2026-11-27T09:05:00.000Z', calm_since: null, gb: 14, cpu: 2, floor: 1 } }));
}
const modeOf = (s) => s.split('\n').find((l) => l.startsWith('you\'re using this computer')) ?? '';
t('DS-1064 AC3 with no cloud-able ticket waiting, the mode line does not say cloud first',
  modeOf(Q.repoScreen(repoAt('inuselocal'), { now: FIXED, width: 200 })), 'you\'re using this computer: local cap 1 · since 09:05');
t('DS-1064 AC4 with a cloud-able ticket waiting, it does', modeOf(inUse), 'you\'re using this computer: local cap 1, cloud first · since 09:05');
// DS-1504 AC5: person-use-floor raised mid-episode shows at once, though the record still holds floor 1.
writeFileSync(zenv.DESK_MACHINE, `${SIZING}| person-use | \`on\` | x |\n| person-use-floor | \`2\` | x |\n`);
{
  const s = Q.repoScreen(repoAt('inuselocal'), { now: FIXED, width: 200 });
  t('DS-1504 AC5 the mode line shows the floor the pass applies now, not the one recorded', modeOf(s), 'you\'re using this computer: local cap 2 · since 09:05');
  // The floor is not in the cap shown, which is the last pass's alone.
  t('DS-1580 AC1 the Queue shows the last pass\'s cap, not that floor', / · cap 3 [·│]/.test(s), true);
  const home = Q.homeJson(Q.loadRepos(FIXED), { all: true, now: FIXED });
  t('DS-1580 AC1 so does its home row', (({ workers: w }) => [w.cap_now, w.cap_why])(home.repos.find((x) => x.name === 'inuselocal')), [3, null]);
  t('DS-1580 the forecast still starts workers up to the floor', Q.capNow(repoAt('inuselocal')), 2);
}
writeFileSync(zenv.DESK_MACHINE, PERSON_ON);
{
  // A batch still holding an "on" record from before its machine's row went off (its pass has not
  // run since) shows nothing on a machine with no person-use row, or with it off.
  let n = 0;
  const screen = (rows) => {
    const machine = join(Z, `machine-person-${++n}.md`);
    writeFileSync(machine, `${SIZING}${rows}`);
    return spawnSync(process.execPath, [DESK_Q, 'inuse'], { encoding: 'utf8', env: { ...zenv, DESK_MACHINE: machine, PATH: process.env.PATH } }).stdout;
  };
  t('DS-1058 AC2 desk-q shows the recorded mode on a machine with person-use on', screen('| person-use | `on` | x |\n').includes('using this computer'), true);
  t('DS-1058 AC2 desk-q shows no mode line on a machine with no person-use row, whatever a batch recorded', screen('').includes('using this computer'), false);
  t('DS-1058 AC4 nor with person-use off', screen('| person-use | `off` | x |\n').includes('using this computer'), false);
}
t('issue-1587 AC4 a started ticket\'s screen gives its place at start, and why', field(Q.ticketScreen(repoAt('inuse'), 'P-1', { now: FIXED }).split('\n'), 'Place'), 'Place     this computer · it must run on this computer');
t('issue-1587 AC4 a cloud-able one not yet started is placed when it starts', field(Q.ticketScreen(repoAt('inuse'), 'P-2', { now: FIXED }).split('\n'), 'Place'), 'Place     cloud-able · placed when it starts: the cloud while it has room');
const shipsW = Q.run(['ships', 'waiting', '--plain'], { now: FIXED });
const shipsG = Q.run(['ships', 'gone', '--plain'], { now: FIXED });
t('DS-185 AC7: ships --plain prints no paused cell, for a batch between passes or stopped', [/paused/.test(shipsW), /paused/.test(shipsG)], [false, false]);
t('DS-185 AC7: and prints the next pass, or that passes stopped and how to resume',
  [shipsW.split('\n').includes('orchestrator live, last pass 22m ago · next pass 18:56'), shipsG.split('\n').slice(0, 3).join('\n') === ['gone · passes stopped 22m ago (last pass 18:29)', ...CARRY_ON].join('\n')], [true, true]);
t('DS-185 AC7: a stopped batch\'s running row still reads running in ships', /^ {2}B-1\s+● running\s+running\s+—$/m.test(shipsG), true);

// ---- AC5: under 10 merged estimates, no percentage
repo('few', 3900, { tickets: { 'F-1': { state: 'triaged' } }, sizes: { 'F-1': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]) });
saved('few', range(9, () => true));
const fewHead = Q.timelineScreen(Q.loadRepos(FIXED), 'acme__few', { now: FIXED }).split('\n').slice(0, 5);
t('DS-162 AC5: 9 merged estimates give no percentage, and say a rate needs 10', [fewHead.some((l) => l.includes('%')), fewHead[4] === 'hit rate  none yet: 9 of the 10 saved estimates it needs'],
  [false, true]);

// ==== DS-165: each epic dated as the moment its last child merges, inside the same runs.
const { epicFact } = await import('../desk/bin/desk-q-eta.mjs');

// ---- AC1: triage records the parent epic's key and summary, from Jira's parent field
const epicType = { name: 'Epic', hierarchyLevel: 1 };
const issueUnder = (type) => ({ key: 'V-1', fields: { parent: { key: 'EP-1', fields: { summary: 'Smart scheduling, your day', issuetype: type } } } });
const kidsJson = [{ key: 'V-1', fields: { status: { statusCategory: { key: 'new' } } } }, { key: 'V-4', fields: { status: { statusCategory: { key: 'done' } } } }];
t('DS-165 AC1: a ticket under an epic records its key, summary and children', epicFact(issueUnder(epicType), kidsJson),
  { key: 'EP-1', summary: 'Smart scheduling, your day', children: [{ key: 'V-1', done: false }, { key: 'V-4', done: true }] });
t('DS-165 AC1: a parent that is not an epic, or none, records no epic', [epicFact(issueUnder({ name: 'Story', hierarchyLevel: 0 }), kidsJson), epicFact({ fields: {} }, null)], [null, null]);
t('DS-165 AC1: a children read that failed leaves the list out', epicFact(issueUnder(epicType), null), { key: 'EP-1', summary: 'Smart scheduling, your day' });

// One repo with an epic of each kind, and one ticket with none.
const ep = (key, summary, kids) => ({ key, summary, children: kids.map(([k, done = false]) => ({ key: k, done })) });
const EP1 = ep('EP-1', 'Smart scheduling, your day', [['V-1'], ['V-2'], ['V-3'], ['V-4', true]]);
const EP2 = ep('EP-2', 'Beats', [['V-5'], ['V-6'], ['V-7']]);
const EP3 = ep('EP-3', 'Notes', [['V-8'], ['V-9']]);
const EP4 = ep('EP-4', 'Sign-in', [['V-10', true], ['V-11', true]]);
repo('voicepa', 4000, {
  tickets: {
    'V-1': { state: 'running', stage: '6/9' }, 'V-2': { state: 'triaged' }, 'V-3': heldBy('V-2'), 'V-4': { state: 'done', merged_at: iso(FIXED - 2 * HOUR) },
    'V-5': { state: 'triaged' },
    'V-8': { state: 'parked', park: { question: 'which copy?' } }, 'V-9': { state: 'triaged' },
    'V-10': { state: 'done', merged_at: iso(FIXED - 5 * HOUR) },
    'V-12': { state: 'triaged' },
  },
  sizes: Object.fromEntries(['V-1', 'V-2', 'V-3', 'V-4', 'V-5', 'V-8', 'V-9', 'V-10', 'V-12'].map((k) => [k, 'M'])),
  epics: { 'V-1': EP1, 'V-2': EP1, 'V-3': EP1, 'V-4': EP1, 'V-5': EP2, 'V-8': EP3, 'V-9': EP3, 'V-10': EP4 },
  history: range(12, (i) => ['M', 2 + (i % 5)]),
});
const vp = repoAt('voicepa');
const VF = Q.forecastOf(vp, { now: FIXED });
const vShips = Q.run(['ships', 'voicepa', '--plain'], { now: FIXED }).split('\n');
const epicRow = (key) => vShips.find((l) => l.startsWith(`  ${key} `)) ?? '';

// ---- AC2: an epic ships no earlier than its slowest child, and starts with its first
const kids1 = ['V-1', 'V-2', 'V-3'];
t('DS-165 AC2: the epic ships no earlier than its slowest child ships', VF.E['EP-1'].likely >= Math.max(...kids1.map((k) => VF.T[k].likely)), true);
t('DS-165 AC2: its starts is its first child\'s starts', VF.E['EP-1'].start, Math.min(...kids1.map((k) => VF.T[k].start)));
t('DS-165 AC2: and its could-run-to is no earlier than its ships', VF.E['EP-1'].late >= VF.E['EP-1'].likely, true);

// ---- AC3: children not queued yet make the date provisional, with the count
t('DS-165 AC3: an epic with children not queued still gets a date', VF.E['EP-2'] != null, true);
t('DS-165 AC3: marked provisional, saying how many are not queued', epicRow('EP-2').endsWith(`${when(VF.E['EP-2'].likely, FIXED).padEnd(14)}provisional: 2 not queued`), true);
t('DS-165 AC3: no earlier than its queued child ships', VF.E['EP-2'].likely >= VF.T['V-5'].likely, true);

// ---- AC4: a child waiting on the user leaves the epic undated
t('DS-165 AC4: an epic with a child waiting on the user has no date', VF.E['EP-3'], null);
t('DS-165 AC4: and says so, with c', epicRow('EP-3').endsWith('No date: 1 needs you · c: date them as if answered at the next check-in'), true);

// ---- AC5: every child done shows when it shipped
t('DS-165 AC5: an epic whose children are all done shows when it shipped', /\s2\/2\s+—\s+shipped today 13:51$/.test(epicRow('EP-4')), true);

// ---- AC6: ships --plain prints one line per epic with children in the queue
t('DS-165 AC6: an EPICS header after the tickets', vShips.some((l) => /^ {2}EPIC\s+TITLE\s+DONE\s+STARTS\s+SHIPS$/.test(l)), true);
t('DS-165 AC6: one line per epic, with key, summary and children done of total', vShips.filter((l) => /^ {2}EP-\d+ /.test(l)).map((l) => l.slice(2, 51).replace(/\s+/g, ' ').trim()),
  ['EP-1 Smart scheduling, your day 1/4', 'EP-2 Beats 0/3', 'EP-3 Notes 0/2', 'EP-4 Sign-in 2/2']);
t('DS-165 AC6: a dated epic gives STARTS and SHIPS, and the child that sets it', epicRow('EP-1').endsWith(`running      ${when(VF.E['EP-1'].likely, FIXED).padEnd(14)}set by ${VF.E['EP-1'].setBy}`), true);

// ---- AC7: a ticket with no epic is dated as before, and counted
const vRows = vp.rows.map(({ t: tk, k }) => ({ key: tk.key, k, size: 'M', stage: tk.stage ?? null, held: String(tk.held_by ?? '').split('|').filter(Boolean), collides: [], epic: VF.of[tk.key] ?? null }));
const vHist = recentHistoryOf('voicepa');
t('DS-165 AC7: the tickets are dated exactly as with no epics at all', forecast({ rows: vRows, workers: 2, history: vHist, now: FIXED }).T, VF.T);
t('DS-165 AC7: a ticket with no epic has a date', VF.T['V-12'] != null, true);
t('DS-165 AC7: and is counted as having no epic', [VF.noEpic, vShips.includes('Other work: 1 ticket with no epic.')], [1, true]);

// ---- review round 1: an epic with nothing queued and an unread children list has shipped; no workers, no date
const { epicsOf } = await import('../desk/bin/desk-q-eta.mjs');
const unread = epicsOf({ 'U-1': { state: 'done', merged_at: iso(FIXED - HOUR) } }, { 'U-1': { epic: { key: 'EP-9', summary: 'Unread' } } }).epics['EP-9'];
t('DS-165 fix: an epic whose children were not read reads as unknown, not as none missing', [unread.queued, unread.missing], [0, null]);
repo('unread', 4100, {
  tickets: { 'U-1': { state: 'done', merged_at: iso(FIXED - HOUR) }, 'U-2': { state: 'triaged' } },
  sizes: { 'U-1': 'M', 'U-2': 'M' }, epics: { 'U-1': { key: 'EP-9', summary: 'Unread' } }, history: range(12, (i) => ['M', 2 + (i % 5)]),
});
t('DS-165 fix: and with nothing queued it shows as shipped, not run forward',
  [Q.forecastOf(repoAt('unread'), { now: FIXED }).E['EP-9'], Q.run(['ships', 'unread', '--plain'], { now: FIXED }).split('\n').find((l) => l.startsWith('  EP-9 '))?.endsWith('shipped today 17:51 · children not read')], [undefined, true]);
t('DS-165 fix: with workers set to 0, children not queued leave the epic undated',
  forecast({ rows: [], workers: 0, history: vHist, now: FIXED, epics: { 'EP-9': { missing: 2 } } }).E['EP-9'], null);

// ---- a batch with nothing left for autopilot is not paused, and a paused batch keeps its tickets
const hist12 = range(12, (i) => ['M', 2 + (i % 5)]);
// The frame the interactive screen draws at `start` once each key is pressed, with its colours.
async function frameAfter(start, keys, rows = 200) {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns: 200, rows, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  Q.interactive({ input, output, start, exit() {}, opener() {}, refreshMs: 600000, clock: () => FIXED, probeWith: async () => ({ ran: false }) });
  for (const key of keys) {
    input.write(key);
    await new Promise((res) => setTimeout(res, 20));
  }
  const frame = output.buf.split('\x1b[H').at(-1);
  input.write('q');
  return frame;
}
// The Epics view is on the interactive screen only: open the repo, press 4, read the frame, plain or
// with its colours (`raw`).
async function epicsView(slug, raw = false) {
  const frame = await frameAfter({ kind: 'repo', slug }, ['4'], 60);
  return raw ? frame : frame.replace(ANSI_ETA, '');
}
repo('idle', 4700, { tickets: { 'I-1': { state: 'parked', lane: 'C', park: { question: 'lane C: agree the plan first' } }, 'I-2': { state: 'parked', lane: 'C', park: { question: 'which copy?' } },
  'I-3': { state: 'done', result: { pr: 4 } } }, sizes: { 'I-1': 'M', 'I-2': 'M' }, history: hist12, pass: FIXED - 112 * MIN });
const IDLE = 'idle · Nothing left for autopilot: 2 tickets need you (2 need an interactive session).';
// The screens put it in the overview's note template: the repo tagged once, the text after it.
const IDLE_NOTE = 'note  idle         nothing left for autopilot, as 2 tickets need you (2 need an interactive session).';
const idleViews = { Timeline: Q.timelineScreen(Q.loadRepos(FIXED), 'acme__idle', { now: FIXED }), 'By day': Q.daysScreen(Q.loadRepos(FIXED), 'acme__idle', { now: FIXED }),
  Epics: await epicsView('acme__idle'), ships: Q.run(['ships', 'idle', '--plain'], { now: FIXED }) };
t('DS-184 AC1-AC4: Timeline, By day, Epics and ships say nothing is left for autopilot, and not that dates are paused',
  Object.fromEntries(Object.entries(idleViews).map(([k, s]) => [k, [s.split(/\r?\n/).includes(k === 'ships' ? IDLE : IDLE_NOTE), /paused|passes stopped/i.test(s)]])),
  { Timeline: [true, false], 'By day': [true, false], Epics: [true, false], ships: [true, false] });
// issue-1747: its parked tickets are work left, so it waits on you rather than reading nothing left.
t('DS-184 AC5: the overview\'s ALL DONE BY for it does not read paused',
  (Q.overview(Q.loadRepos(FIXED), { now: FIXED, avail: 30, all: true }).split('\n').find((l) => /^ {2}idle /.test(l)) ?? '').match(/\s(paused|nothing left|waits on you)\s/)?.[1], 'waits on you');
repo('idle1', 4710, { tickets: { 'J-1': { state: 'failed', park: { question: 'tests red' } } }, sizes: { 'J-1': 'M' }, history: hist12, pass: FIXED - 30 * MIN });
t('DS-184 AC1: one ticket, none needing a session, reads in the singular with no session count',
  Q.timelineScreen(Q.loadRepos(FIXED), 'acme__idle1', { now: FIXED }).split('\n').includes('note  idle1        nothing left for autopilot, as 1 ticket needs you.'), true);

repo('stalled', 4720, { tickets: { 'P-1': { state: 'running', stage: '3/9' }, 'P-2': { state: 'triaged' }, 'P-3': { state: 'parked', park: { question: 'which copy?' } } },
  sizes: { 'P-1': 'M', 'P-2': 'M', 'P-3': 'M' }, history: hist12, pass: FIXED - 20 * MIN });
// A paused batch's reason and its fix are one amber note under the rows (DS-218 AC10).
const stalledNote = 'note  ▲ stalled    passes stopped 20m ago, so no dates until they resume. Run /desk-autopilot in stalled.';
const noteOf = (s) => s.split('\n').find((l) => l.startsWith('note  ▲ ')) ?? '';
const row = (s, key) => s.split('\n').find((l) => new RegExp(`^ +${key} `).test(l)) ?? '';
const stl = Q.timelineScreen(Q.loadRepos(FIXED), 'acme__stalled', { now: FIXED });
const sdy = Q.daysScreen(Q.loadRepos(FIXED), 'acme__stalled', { now: FIXED });
t('DS-184 AC6 (DS-218 AC10): a paused batch\'s Timeline shows each unfinished ticket undated with its state and reason, then the note',
  [noteOf(stl), /^ {2}P-1 +● running +Stage 3\/9 · dated again at the next pass/.test(row(stl, 'P-1')), /^ {2}P-2 +○ ready +Starts when passes resume/.test(row(stl, 'P-2')), /^ {2}P-3 +◆ needs you +Needs your answer/.test(row(stl, 'P-3'))],
  [stalledNote, true, true, true]);
t('DS-184 AC6: and so does By day, the tickets under "No date yet"',
  [noteOf(sdy), sdy.split('\n').some((l) => l.startsWith('  No date yet · 3 tickets')), /^ {4}P-2 +○ ready +Starts when passes resume/.test(row(sdy, 'P-2'))], [stalledNote, true, true]);
repo('stalledep', 4730, { tickets: { 'S-1': { state: 'triaged' } }, sizes: { 'S-1': 'M' }, epics: { 'S-1': { key: 'EP-5', summary: 'Stalled epic', children: [{ key: 'S-1', done: false }] } }, history: hist12, pass: FIXED - 20 * MIN });
const sepRaw = await epicsView('acme__stalledep', true);
const sep = sepRaw.replace(ANSI_ETA, '').split('\r\n');
const sepNote = sep.findIndex((l) => l.startsWith('note  ▲ stalledep')), sepRow = sep.findIndex((l) => /^[ ›] {1,2}EP-5 .*no date while passes are stopped$/.test(l));
t('DS-184 AC6 (DS-218 AC10): and Epics lists its epics undated, then the one note', [sepRow >= 0, sepNote > sepRow, sep.filter((l) => l.includes('passes stopped 20m ago')).length], [true, true, 1]);
t('DS-218 AC10: on Epics, "no date while passes are stopped" is grey, and the note\'s tag amber with its fix bold',
  [sepRaw.includes('\x1b[38;5;247mno date while passes are stopped\x1b[39m'), sepRaw.includes('\x1b[38;5;180m▲ stalledep'), sepRaw.includes('\x1b[1mRun /desk-autopilot in stalledep.\x1b[22m'), /\x1b\[38;5;176mno date/.test(sepRaw), sep.filter((l) => l.startsWith('key ')).length],
  [true, true, true, false, 1]);

// ---- an Epics row fits the width, its long no-date reason cut and its bar and count whole
repo('longwhy', 4735, { tickets: { 'W-1': { state: 'parked', park: { question: 'which copy?' } }, 'W-2': heldBy('W-1') }, sizes: { 'W-1': 'M', 'W-2': 'M' },
  epics: { 'W-1': ep('EP-1788', 'An epic whose reason runs long', [['W-1'], ['W-2'], ['W-3', true]]), 'W-2': ep('EP-1788', 'An epic whose reason runs long', [['W-1'], ['W-2'], ['W-3', true]]) }, history: hist12 });
const whyParts = (width) => Q.epicsParts(Q.loadRepos(FIXED), null, { now: FIXED, width });
const whyRow = (width) => whyParts(width).rows.find((x) => x.id.endsWith('EP-1788'));
const whyOf = (line) => line.split(' 1/3  ')[1];
const fullWhy = whyOf(whyRow(null).line);
t('issue-1788: with no width, the row keeps its whole reason', fullWhy, 'No date: 1 needs you, 1 behind those · c: date them as if answered at the next check-in');
for (const width of [175, 120, 100, 80, 70]) {
  const x = whyRow(width), why = whyOf(x.line), bar = x.line.match(/■+□*|■*□+/)?.[0].length;
  const heading = whyParts(width).head.filter((l) => typeof l === 'string').map((l) => l.replace(ANSI_ETA, '')).find((l) => /^ {2}REPO +EPIC +TITLE/.test(l)) ?? '';
  t(`issue-1788 AC1-AC3: at ${width} columns the row and its heading fit, the bar keeps EP_BAR and the count stays, and the reason is cut with …`,
    [x.line.length <= width, heading.length <= width, bar, why != null, why === fullWhy || (why.endsWith('…') && fullWhy.startsWith(why.slice(0, -1))), x.segs.map((s) => s[0]).join('') === x.line],
    [true, true, 16, true, true, true]);
}
t('issue-1788 AC3: where SHIPS has room, the title is not cut', whyRow(120).line.includes('An epic whose reason runs long  '), true);
t('issue-1788 AC2: at 40 columns, too narrow for the bar, the whole row is cut to the width with …',
  [whyRow(40).line.length, whyRow(40).line.endsWith('…'), whyRow(40).segs.map((s) => s[0]).join('') === whyRow(40).line], [40, true, true]);

// ---- an Epics row whose title and bar together pass the width: the audit finds no width break on
// Epics, the bar stays whole, and the title is cut with … at a whole character (the emoji straddles the cut)
const LONG_TITLE = `[Exit survey] Families who leave🚪 are asked why before their account closes, ${'and each answer reaches the team that owns retention. '.repeat(3)}`;
const longKids = [['L-1'], ['L-2'], ['L-3', true]];
repo('longtitle', 4736, { tickets: { 'L-1': { state: 'parked', park: { question: 'which copy?' } }, 'L-2': heldBy('L-1') }, sizes: { 'L-1': 'M', 'L-2': 'M' },
  epics: { 'L-1': ep('EP-1204', LONG_TITLE, longKids), 'L-2': ep('EP-1204', LONG_TITLE, longKids) }, history: hist12 });
const { auditViews } = await import('../desk/bin/desk-q-audit.mjs');
const longRepos = Q.loadRepos(FIXED), longPlace = longRepos.find((r) => r.name === 'longtitle');
for (const width of [120, 175, 200]) {
  const audit = Q.auditInput(longRepos, longPlace, { now: FIXED, width, homeChecks: false });
  const epicsLines = audit.lines.filter((l) => l.view === 'epics');
  const row = epicsLines.find((l) => l.text.includes('EP-1204'))?.text ?? '';
  const shown = row.match(/\[Exit survey\][^■□]*?…/)?.[0] ?? '';
  t(`DS-1204 AC1-AC3: at ${width} columns a title and bar wider than that fit, with no width break on Epics, the bar whole, and the title cut with … at a whole character`,
    [LONG_TITLE.length + 16 > width, row !== '', auditViews(audit).filter((b) => b.invariant === 'width' && b.text.startsWith('epics ')), epicsLines.every((l) => l.text.length <= width), row.match(/[■□]+/)?.[0].length, shown],
    [true, true, [], true, 16, '[Exit survey] Families who leave…']);
}

// AC7: at a width narrower than the note, it wraps at word boundaries; AC8: with no width it is one line.
const narrow = Q.timelineScreen(Q.loadRepos(FIXED), 'acme__stalled', { now: FIXED, width: 50 }).split('\n');
const at7 = narrow.findIndex((l) => l.startsWith('note  ▲ '));
const wrapped = narrow.slice(at7, at7 + narrow.slice(at7 + 1).findIndex((l) => !/^ {19}\S/.test(l)) + 1);
t('DS-184 AC7: the paused note wraps within the width, every word whole', [wrapped.length > 1, wrapped.every((l) => l.length <= 50), wrapped.map((l, i) => (i ? l.trim() : l)).join(' ')], [true, true, stalledNote]);
repo('fresh', 4740, { tickets: { 'N-1': { state: 'triaged' } }, sizes: { 'N-1': 'M' }, history: range(2, () => ['M', 3]) });
const fromNote = (ls) => ls.slice(ls.findIndex((l) => l.startsWith('note  fresh ')));
const freshNote = fromNote(Q.timelineScreen(Q.loadRepos(FIXED), 'acme__fresh', { now: FIXED }).split('\n'))[0];
const freshNarrow = fromNote(Q.timelineScreen(Q.loadRepos(FIXED), 'acme__fresh', { now: FIXED, width: 40 }).split('\n')).filter(Boolean);
t('DS-184 AC7: and so does the no-history note', [freshNarrow.length > 1, freshNarrow.every((l) => l.length <= 40), freshNarrow.map((l, i) => (i ? l.trim() : l)).join(' ')], [true, true, freshNote]);
t('DS-184 AC8: --plain prints each note on one line, as before', [noteOf(stl), freshNote], [stalledNote,
  'note  fresh        no ship estimate yet, with 2 of the 10 merged autopilot tickets an estimate needs (the last 30 days).']);

// ---- DS-190: a running ticket's stage is its worker's last marker, read from the end of its log
const said = (text, at) => JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { content: [{ type: 'text', text }] } });
const echoed = (command, at) => JSON.stringify({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { content: [{ type: 'tool_use', name: 'Bash', input: { command } }] } });
const filler = (bytes) => `${JSON.stringify({ type: 'stream_event', event: { pad: 'x'.repeat(200) } })}\n`.repeat(Math.ceil(bytes / 240));
const logOf = (name, key) => join(stateOf(name), 'logs', `${key}.log`);
const writeLog = (name, key, text) => { mkdirSync(dirname(logOf(name, key)), { recursive: true }); writeFileSync(logOf(name, key), text); };
repo('logged', 4750, { workers: 3, pass: FIXED - 6 * MIN,
  tickets: { 'L-1': { state: 'running', stage: '0/9' }, 'L-2': { state: 'running', stage: '0/9' }, 'L-3': { state: 'running', stage: '0/9' }, 'L-4': { state: 'triaged' } },
  sizes: { 'L-1': 'M', 'L-2': 'M', 'L-3': 'M', 'L-4': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]) });
const shipsBefore = Q.forecastOf(repoAt('logged'), { now: FIXED }).T['L-1'].likely;
writeLog('logged', 'L-1', [said('AUTOPILOT_STAGE: 0/9 triage', FIXED - 5 * MIN), said('Reading the code.\nAUTOPILOT_STAGE: 4/9 verify', FIXED - 2 * MIN), said('Running the suite.', FIXED - MIN)].join('\n') + '\n');
writeLog('logged', 'L-3', `${said('Reading the ticket.', FIXED - 3 * MIN)}\n`);
const logged = Q.repoScreen(repoAt('logged'), { now: FIXED, width: 200 });
t('DS-190 AC1: a log past the queue\'s stage shows the worker\'s stage and when it said it', /\sL-1\s+● running\s+stage 4\/9 verify since 18:49\s/.test(bRow(logged, 'L-1')), true);
t('DS-190 AC1: and so does its ticket page', Q.ticketScreen(repoAt('logged'), 'L-1', { now: FIXED }).includes('▌ Moves without you: a worker is on it, stage 4/9 verify since 18:49.'), true);
t('DS-190 AC2: the forecast runs from stage 4/9, so it ships earlier than from 0/9', Q.forecastOf(repoAt('logged'), { now: FIXED }).T['L-1'].likely < shipsBefore, true);
t('DS-190 AC3: no log, or a log with no stage marker, falls back to the last pass\'s reading',
  ['L-2', 'L-3'].map((k) => /stage 0\/9 as of 18:45\s/.test(bRow(logged, k))), [true, true]);
writeLog('logged', 'L-2', `${said('AUTOPILOT_STAGE: 2/9 understand', FIXED - 4 * MIN)}\n${echoed('echo "AUTOPILOT_STAGE: 4b/9 self-review"; git status', FIXED - MIN)}\n`);
t('DS-190: a stage echoed at the start of a Bash command counts, as it does for pass.mjs', Q.logStage(logOf('logged', 'L-2')), { stage: '4b/9', label: '4b/9 self-review', at: FIXED - MIN });
writeLog('logged', 'L-6', `${said('AUTOPILOT_STAGE:  6/9 hygiene', FIXED - MIN)}\n`);
t('DS-190: the stage is the first run of non-space, as pass.mjs reads it, even after a non-breaking space', Q.logStage(logOf('logged', 'L-6'))?.stage, '6/9');

// AC4: only the log's last STAGE_TAIL bytes are read: a marker before them is not seen, one inside is,
// and five fresh 4 MB logs read in well under 100 ms.
writeLog('logged', 'L-5', `${said('AUTOPILOT_STAGE: 3/9 implement', FIXED - 9 * MIN)}\n${filler(Q.STAGE_TAIL + 4096)}`);
t('DS-190 AC4: a marker further back than the tail is not read', Q.logStage(logOf('logged', 'L-5')), null);
for (let i = 0; i < 5; i++) writeLog('logged', `BIG-${i}`, `${filler(4 * 1024 * 1024)}${said('AUTOPILOT_STAGE: 5/9 evidence', FIXED)}\n`);
const t0 = performance.now();
const bigStages = range(5, (i) => Q.logStage(logOf('logged', `BIG-${i}`))?.stage);
const tookMs = performance.now() - t0;
t('DS-190 AC4: five 4 MB logs each give their last marker, in under 100 ms', [bigStages.join(' '), tookMs < 100], ['5/9 5/9 5/9 5/9 5/9', true]);

// ---- DS-191: a record written before epics were recorded is "not read yet", never "no epic"
repo('predates', 4760, { tickets: { 'R-1': { state: 'triaged' }, 'R-2': { state: 'triaged' } }, sizes: { 'R-1': 'M', 'R-2': 'M' }, history: hist12, tracker: 'jira' });
repo('nojira', 4770, { tickets: { 'J-1': { state: 'triaged' } }, sizes: { 'J-1': 'M' }, history: hist12 });
writeFileSync(join(stateOf('nojira'), 'triage', 'J-1.json'), JSON.stringify({ ticket: 'J-1', summary: 'J-1 title', size: 'M' }));
t('DS-191: where the Tracker is not jira no pass reads epics, so a record with no epic key has none, not "not read yet"',
  [Q.forecastOf(repoAt('nojira'), { now: FIXED }).unread, Q.forecastOf(repoAt('nojira'), { now: FIXED }).noEpic], [0, 1]);
writeFileSync(join(stateOf('predates'), 'triage', 'R-1.json'), JSON.stringify({ ticket: 'R-1', summary: 'R-1 title', size: 'M' }));
const preF = Q.forecastOf(repoAt('predates'), { now: FIXED });
const preView = await epicsView('acme__predates');
t('DS-191: a record with no epic key counts as not read, apart from one with epic null', [preF.unread, preF.noEpic], [1, 1]);
t('DS-191: and the Epics view says the epics are not read yet, not that none belongs to an epic',
  [preView.includes('Epics not read yet for 1 ticket: the next pass reads them from Jira.'), preView.includes('No queued ticket here belongs to an epic.')], [true, false]);
t('DS-191: so does ships --plain', Q.run(['ships', 'predates', '--plain'], { now: FIXED }).split('\n').includes('Epics not read yet for 1 ticket: the next pass reads them from Jira.'), true);
writeFileSync(join(stateOf('predates'), 'triage', 'R-1.json'), JSON.stringify({ ticket: 'R-1', summary: 'R-1 title', size: 'M', links: 'n/a' }));
t('DS-191: a non-tracker key, which never records an epic, is not counted as unread', Q.forecastOf(repoAt('predates'), { now: FIXED + MIN }).unread, 0);
writeFileSync(join(stateOf('predates'), 'triage', 'R-1.json'), JSON.stringify({ ticket: 'R-1', summary: 'R-1 title', size: 'M', epic: null }));
const postView = await epicsView('acme__predates');
t('DS-191: once read with no epic, the view says none belongs to an epic again', [postView.includes('No queued ticket here belongs to an epic.'), postView.includes('not read yet')], [true, false]);

// ---- DS-504: an epic whose children sit in two batches of one repo is one row on home's Epics view
const { utimesSync } = await import('node:fs');
// Home's Epics view: every repo's open epics, one line each, plain or with its colours (`raw`).
async function homeEpics(raw = false) {
  const frame = await frameAfter({ kind: 'overview' }, ['4']);
  return (raw ? frame : frame.replace(ANSI_ETA, '')).split('\r\n');
}
const epicRows = (lines, key) => lines.filter((l) => new RegExp(`^[ ›] {1,2}\\S.*?\\s${key}\\s`).test(l)).map((l) => l.slice(1).trim().replace(/\s{2,}/g, ' | '));
// When a batch read the epic's children: its triage records' times.
const readAt = (name, batch, keys, ms) => keys.forEach((k) => utimesSync(join(stateOf(name), ...(batch ? ['batches', batch] : []), 'triage', `${k}.json`), ms / 1000, ms / 1000));
const EP7old = ep('EP-7', 'Twin epic', [['T-1'], ['T-2', true], ['T-3'], ['T-4']]);
const EP7new = ep('EP-7', 'Twin epic', [['T-1'], ['T-2', true], ['T-3'], ['T-4'], ['T-5', true]]);
repo('twin', 4800, { tickets: { 'T-1': { state: 'triaged' }, 'T-2': { state: 'done', merged_at: iso(FIXED - 3 * HOUR) } }, sizes: { 'T-1': 'M', 'T-2': 'M' }, epics: { 'T-1': EP7old, 'T-2': EP7old }, history: hist12 });
repo('twin', 4800, { batch: 'feat', tickets: { 'T-3': { state: 'triaged' }, 'T-4': heldBy('T-3') }, sizes: { 'T-3': 'M', 'T-4': 'M' }, epics: { 'T-3': EP7new, 'T-4': EP7new }, history: range(12, (i) => ['M', 6 + (i % 5)]) });
readAt('twin', null, ['T-1', 'T-2'], Date.now() - 2 * HOUR);
readAt('twin', 'feat', ['T-3', 'T-4'], Date.now() - HOUR);
// Another repo with an epic of the same key, in one batch.
repo('other', 4810, { tickets: { 'O-1': { state: 'triaged' } }, sizes: { 'O-1': 'M' }, epics: { 'O-1': ep('EP-7', 'Other epic', [['O-1'], ['O-2', true]]) }, history: hist12 });
// A repo whose second batch cannot date the epic: its child there needs an answer.
const EP8 = ep('EP-8', 'Half dated', [['W-1'], ['W-2']]);
repo('pair', 4820, { tickets: { 'W-1': { state: 'triaged' } }, sizes: { 'W-1': 'M' }, epics: { 'W-1': EP8 }, history: hist12 });
repo('pair', 4820, { batch: 'side', tickets: { 'W-2': { state: 'parked', park: { question: 'which copy?' } } }, sizes: { 'W-2': 'M' }, epics: { 'W-2': EP8 }, history: hist12 });
// A repo whose newer read could not load the epic's children list: the older read that did sets the counts.
repo('listed', 4830, { tickets: { 'L-1': { state: 'triaged' } }, sizes: { 'L-1': 'M' }, epics: { 'L-1': ep('EP-9', 'Listed epic', [['L-1'], ['L-2'], ['L-3']]) }, history: hist12 });
repo('listed', 4830, { batch: 'feat', tickets: { 'L-2': { state: 'triaged' } }, sizes: { 'L-2': 'M' }, epics: { 'L-2': { key: 'EP-9', summary: 'Listed epic' } }, history: hist12 });
readAt('listed', null, ['L-1'], Date.now() - 2 * HOUR);
readAt('listed', 'feat', ['L-2'], Date.now() - HOUR);
// A repo whose second batch has too little history of its own, and holds a child of a dated epic: the
// repo's history dates it (DS-1422 AC4).
const EP10 = ep('EP-10', 'Thin epic', [['N-1'], ['N-2']]);
repo('thin', 4840, { tickets: { 'N-1': { state: 'triaged' } }, sizes: { 'N-1': 'M' }, epics: { 'N-1': EP10 }, history: hist12 });
repo('thin', 4840, { batch: 'new', tickets: { 'N-2': { state: 'triaged' } }, sizes: { 'N-2': 'M' }, epics: { 'N-2': EP10 }, history: range(3, (i) => ['M', 2 + i]) });
const byId = (id) => Q.loadRepos(FIXED).find((r) => r.id === id);
const home = await homeEpics();
const twinRows = epicRows(home, 'EP-7').filter((l) => l.startsWith('twin'));
t('DS-504 AC1: an epic with children in two batches of one repo is one row, named for the repo', twinRows.map((l) => l.split(' | ').slice(0, 2)), [['twin', 'EP-7']]);
t('DS-504 AC2: its done/total is the most recent read\'s, and the other batch\'s queued child counts as queued, not as not queued',
  twinRows.map((l) => [l.split(' | ').slice(3, 5).join(' '), /provisional/.test(l)]), [['■■■■■■■■■■■■■■■■ 2/5', false]]);
// On screen not-queued children are grey squares, the same glyph as the rest: none may be grey.
const twinRaw = (await homeEpics(true)).filter((l) => /^[ ›] {1,2}twin\s+EP-7\s/.test(l.replace(ANSI_ETA, '')));
t('DS-504 AC2: the bar draws the other batch\'s queued children as queued, so no square is the not-queued grey', [twinRaw.length, twinRaw.some((l) => /\x1b\[38;5;247m■/.test(l))], [1, false]);
t('DS-504 AC2: a newer read without the children list does not set the counts; the read that has it does, with the other batch\'s child queued',
  epicRows(home, 'EP-9').map((l) => [l.split(' | ').slice(0, 2).join(' '), l.split(' | ')[4], l.split(' | ').at(-1)]), [['listed EP-9', '0/3', 'provisional: 1 not queued']]);
t('DS-504 AC4 (DS-1422 AC4): a batch with too little history of its own is dated from its repo\'s, so the row has a date',
  epicRows(home, 'EP-10').map((l) => [l.split(' | ').slice(0, 2).join(' '), l.split(' | ')[4], /No date/.test(l), Q.forecastOf(byId('acme__thin:new'), { now: FIXED }).T['N-2'] != null]), [['thin EP-10', '0/2', false, true]]);
const twinShips = Math.max(...['acme__twin', 'acme__twin:feat'].map((id) => Q.forecastOf(byId(id), { now: FIXED }).E['EP-7'].likely));
t('DS-504 AC3: SHIPS is the later of the two batches\' dates', [twinRows[0]?.split(' | ')[5], Q.forecastOf(byId('acme__twin'), { now: FIXED }).E['EP-7'].likely !== Q.forecastOf(byId('acme__twin:feat'), { now: FIXED }).E['EP-7'].likely],
  [when(twinShips, FIXED), true]);
const pairRows = epicRows(home, 'EP-8');
t('DS-504 AC4: a batch that cannot date its children leaves the row undated, with that batch\'s reason',
  [pairRows.length, pairRows[0]?.startsWith('pair | EP-8'), pairRows[0]?.endsWith('No date: 1 needs you · c: date them as if answered at the next check-in'), Q.forecastOf(byId('acme__pair'), { now: FIXED }).E['EP-8'] != null], [1, true, true, true]);
t('DS-504 AC5: another repo\'s epic with the same key keeps its own row', epicRows(home, 'EP-7').map((l) => l.split(' | ').slice(0, 2).join(' ')).sort(), ['other EP-7', 'twin EP-7']);
const otherF = Q.forecastOf(byId('acme__other'), { now: FIXED });
t('DS-504 AC6: a repo with one batch reads as it did: its own counts, date and note', epicRows(home, 'EP-7').find((l) => l.startsWith('other')),
  `other | EP-7 | Other epic | ■■■■■■■■■■■■■■■■ | 1/2 | ${when(otherF.E['EP-7'].likely, FIXED)} | set by O-1`);

// ---- a repo's Epics, Timeline and By day read every batch of it
const placeView = async (start, ...keys) => (await frameAfter(start, keys)).replace(ANSI_ETA, '').split('\r\n');
const repoView = (name, key) => placeView({ kind: 'repo', slug: `acme__${name}` }, key);
// The standing batch read the epic's list before the named batch merged its children.
const SP = ep('EP-20', 'Split epic', [['S-1', true], ['S-2'], ['S-3'], ['S-4']]);
repo('split', 4850, { tickets: { 'S-1': { state: 'done', merged_at: iso(FIXED - 3 * HOUR) }, 'S-5': { state: 'triaged' } }, sizes: { 'S-1': 'M', 'S-5': 'M' },
  epics: { 'S-1': SP, 'S-5': ep('EP-21', 'Standing epic', [['S-5'], ['S-6', true]]) }, history: hist12 });
repo('split', 4850, { batch: 'rotation', tickets: { 'S-2': { state: 'done', merged_at: iso(FIXED - 2 * HOUR) }, 'S-3': { state: 'done', merged_at: iso(FIXED - HOUR) }, 'S-4': { state: 'triaged' }, 'S-7': { state: 'triaged' } },
  sizes: { 'S-2': 'M', 'S-3': 'M', 'S-4': 'M', 'S-7': 'M' }, epics: { 'S-2': SP, 'S-3': SP, 'S-4': SP, 'S-7': ep('EP-22', 'Named batch epic', [['S-7'], ['S-8', true]]) }, history: hist12 });
readAt('split', null, ['S-1', 'S-5'], Date.now() - HOUR);
readAt('split', 'rotation', ['S-2', 'S-3', 'S-4', 'S-7'], Date.now() - 2 * HOUR);
const splitEpics = await repoView('split', '4');
const rowOf = (lines, key) => lines.filter((l) => new RegExp(`^[ ›] ${key}\\s`).test(l));
t('DS-516 AC1: every open epic with a child in either batch has exactly one row, the named batch\'s too',
  ['EP-20', 'EP-21', 'EP-22'].map((k) => rowOf(splitEpics, k).length), [1, 1, 1]);
const row20 = rowOf(splitEpics, 'EP-20')[0] ?? '';
t('DS-516 AC2: a child merged in the named batch counts as done, not as not queued, with the standing batch\'s list the latest read',
  [/\s3\/4\s/.test(row20), /not queued/.test(row20)], [true, false]);
const queueOf = await repoView('split', '1');
const countsOf = (lines) => lines.find((l) => /✓ \d+ done/.test(l));
for (const [label, key] of [['Epics', '4'], ['Timeline', '2'], ['By day', '3']]) {
  const v = key === '4' ? splitEpics : await repoView('split', key);
  t(`DS-516 AC3: ${label}'s header counts are its Queue view's, the sums of both batches`, [countsOf(v), /✓ 3 done/.test(countsOf(v) ?? ''), v.some((l) => /batch rotation|batch split/.test(l))], [countsOf(queueOf), true, false]);
}
const splitDays = await repoView('split', '3');
t('DS-516 AC3: By day lists the tickets of both batches', ['S-5', 'S-4', 'S-7'].map((k) => splitDays.some((l) => l.includes(`${k} `))), [true, true, true]);
const splitTime = await repoView('split', '2');
t('DS-516 AC3: the Timeline has one bar per epic across both batches', ['Split epic', 'Standing epic', 'Named batch epic'].map((n) => splitTime.filter((l) => l.includes(n)).length), [1, 1, 1]);
// Enter on a merged row goes to the batch still holding a child: the standing batch here has only a merged one.
const epicKeys = splitEpics.filter((l) => /^[ ›] EP-\d+\s/.test(l)).map((l) => l.slice(2).split(/\s/)[0]);
const openedEp20 = await placeView({ kind: 'repo', slug: 'acme__split' }, '4', ...Array(epicKeys.indexOf('EP-20')).fill('\x1b[B'), '\r');
t('DS-516 AC2: enter on a split epic opens the batch that holds its unfinished child', [openedEp20.some((l) => l.includes('has no unfinished tickets')), openedEp20.some((l) => /\sS-4\s/.test(l))], [false, true]);
// A repo too young to date: a named batch draws on its standing batch's history too (DS-1422 AC4).
repo('young', 4860, { tickets: { 'Y-1': { state: 'triaged' } }, sizes: { 'Y-1': 'M' }, epics: { 'Y-1': ep('EP-30', 'Dated epic', [['Y-1']]) }, history: range(3, (i) => ['M', 2 + i]) });
repo('young', 4860, { batch: 'new', tickets: { 'Y-2': { state: 'triaged' } }, sizes: { 'Y-2': 'M' }, epics: { 'Y-2': ep('EP-31', 'Young epic', [['Y-2']]) }, history: range(3, (i) => ['M', 2 + i]) });
const youngEpics = await repoView('young', '4');
t('DS-516 AC1: an epic held only by a batch too young to date has its row, with the reason', [rowOf(youngEpics, 'EP-30').length, rowOf(youngEpics, 'EP-31').length, /has 3 of the 10 merged tickets dates need/.test(rowOf(youngEpics, 'EP-31')[0] ?? '')], [1, 1, true]);
const otherOpts = { now: FIXED };
const otherLike = when(otherF.E['EP-7'].likely, FIXED);
const otherTime = Q.timelineScreen(Q.loadRepos(FIXED), 'acme__other', otherOpts).split('\n').filter((l) => l.includes('Other epic'));
t('DS-516 AC4: with only a standing batch, the Timeline has its one epic bar, its counts and its date', [otherTime.length, /\s1\/2\s/.test(otherTime[0] ?? ''), (otherTime[0] ?? '').includes(otherLike)], [1, true, true]);
const otherDay = Q.daysScreen(Q.loadRepos(FIXED), 'acme__other', otherOpts).split('\n').filter((l) => /\sO-1\s/.test(l));
t('DS-516 AC4: with only a standing batch, By day has its one ticket on its date', [otherDay.length, (otherDay[0] ?? '').includes(when(otherF.T['O-1'].likely, FIXED))], [1, true]);
t('DS-516 AC4: with only a standing batch, Epics has its row as before', rowOf(await repoView('other', '4'), 'EP-7').map((l) => l.slice(2).trim().replace(/\s{2,}/g, ' | ')), [`EP-7 | Other epic | ■■■■■■■■■■■■■■■■ | 1/2 | ${otherLike} | set by O-1`]);
t('DS-516 AC5: an epic\'s own place says it has no Epics view', (await placeView({ kind: 'epic', slug: 'acme__split', epic: 'EP-21' }, '4')).some((l) => l.includes(Q.NO_EPICS_HERE)), true);
const namedEpics = await placeView({ kind: 'repo', slug: 'acme__split:rotation' }, '4');
t('DS-516 AC5 (decision): a named batch\'s place lists that one batch\'s epics', [rowOf(namedEpics, 'EP-22').length, rowOf(namedEpics, 'EP-21').length], [1, 0]);

// ---- Long keys and short, in every view at 60, 80 and 120 columns. Each ticket row keeps a
// space between its key and its state, every row's state starts in one column (the STATE heading's, where
// the view has one), a row's title is whole, cut with an ellipsis or (where a Queue drops TITLE) not
// shown at all, and every row and heading fits
// the width. A repo name longer than its column is cut with an ellipsis too.
const MIXED = ['issue-1484', 'SV-12', 'issue-1480', 'SV-7', 'issue-1479'];
repo('mixed-up-repo', 4870, {
  tickets: { 'issue-1484': { state: 'running', stage: '6/9' }, 'SV-12': { state: 'triaged' }, 'issue-1480': { state: 'triaged' }, 'SV-7': { state: 'parked', park: { question: 'which copy?' } }, 'issue-1479': heldBy('SV-12') },
  sizes: Object.fromEntries(MIXED.map((k) => [k, 'M'])),
  history: range(12, (i) => ['M', 2 + (i % 5)]),
});
{
  const rs = Q.loadRepos(FIXED), mixed = rs.find((r) => r.name === 'mixed-up-repo'), slug = 'acme__mixed-up-repo';
  const STATE = /[●○▸·◆✓◇◑] (running|ready|merging|waiting|needs you|done|put off|finishing)\b/;
  // A ticket row: a state with something before it, above the key lines.
  const ticketRows = (ls) => ls.slice(0, (ls.findIndex((l) => l.startsWith('key ')) + 1 || ls.length + 1) - 1)
    .filter((l) => STATE.test(l) && l.slice(0, l.search(STATE)).trim());
  const mixedRow = (l) => MIXED.some((k) => new RegExp(`(^|\\s)${k}\\s`).test(l));
  const layoutOf = (text, width = Infinity) => {
    const ls = text.replace(ANSI_ETA, '').split('\n');
    const rows = ticketRows(ls), at = rows.map((l) => l.search(STATE));
    const head = ls.find((l) => /\sTICKET\s+STATE\s/.test(l));
    return {
      rows: rows.filter(mixedRow).length,
      apart: rows.every((l, i) => l[at[i] - 1] === ' '),
      aligned: new Set([...at, ...(head ? [head.indexOf('STATE')] : [])]).size === 1,
      // A Queue narrower than every column drops TITLE whole (DS-1046 AC3): its heading has no TITLE,
      // and no row shows any of its title, which starts with the row's own key.
      cut: head && !/\sTITLE$/.test(head.trimEnd())
        ? rows.filter(mixedRow).every((l) => { const k = MIXED.find((x) => new RegExp(`^[ ›]*\\S+ +${x} `).test(l)); return l.split(k).length === 2 && !/title$/.test(l); })
        : rows.filter(mixedRow).every((l) => /(title|…)$/.test(l)),
      fits: [...rows, ...ls.filter((l) => /\bSTARTS\b/.test(l))].every((l) => [...l].length <= width),
    };
  };
  for (const width of [60, 80, 120]) {
    const views = {
      'repo table': Q.repoScreen(mixed, { now: FIXED, width }),
      'compact list (every repo\'s Timeline)': Q.timelineScreen(rs, null, { now: FIXED, width }),
      'ship timeline': Q.timelineScreen(rs, slug, { now: FIXED, width }),
      'By day': Q.daysScreen(rs, slug, { now: FIXED, width }),
      'every repo\'s By day': Q.daysScreen(rs, null, { now: FIXED, width }),
    };
    for (const [name, text] of Object.entries(views)) t(`issue-1485 AC1-AC3: ${name} at ${width} columns`, layoutOf(text, width), { rows: 5, apart: true, aligned: true, cut: true, fits: true });
    t(`issue-1485 AC2: every repo's By day cuts a long repo name with an ellipsis, a space before the key, at ${width} columns`,
      Q.daysScreen(rs, null, { now: FIXED, width }).split('\n').filter((l) => l.startsWith('    mixed-up-r')).map((l) => /^ {4}mixed-up-r… issue-|^ {4}mixed-up-r… SV-/.test(l)), [true, true, true, true, true]);
    const home = Q.overview(rs, { now: FIXED, width, avail: 20, cap: 4, gate: 4, perWorker: 1 }).split('\n');
    const homeRow = home.find((l) => l.startsWith('  mixed-up-repo ')) ?? '', homeHead = home.find((l) => l.startsWith('  REPO ')) ?? '';
    t(`issue-1485 AC2: home's row keeps its name apart and is cut where its heading is, at ${width} columns`, [/^ {2}mixed-up-repo {2,}●/.test(homeRow), homeRow.endsWith(' …'), homeRow.length <= width],
      [true, homeHead.endsWith(' …'), true]);
  }
  const { rows, apart, aligned, fits } = layoutOf(Q.shipsScreen(rs, slug, { now: FIXED }));
  t('issue-1485 AC1: desk-q ships keeps a space between a long key and its state', { rows, apart, aligned, fits }, { rows: 5, apart: true, aligned: true, fits: true });
}

// ==== The external review drawn apart, recency weights, borrowed sizes, and the forecast
// calibrated from its own saved estimates.
const E = await import('../desk/bin/desk-q-eta.mjs');
// `n` merged tickets of `size`, `hours` each, merged `ago` hours before FIXED, one an hour apart.
const histOf = (n, size, hours, ago = 1) => range(n, (i) => {
  const merged = FIXED - (ago + i) * HOUR;
  return { key: `${size}${hours}-${ago}-${i}`, size, spawned_at: iso(merged - hours * HOUR), merged_at: iso(merged), hours };
});
const two = [{ key: 'K-1', k: 'ready', size: 'M', held: [], collides: [] }, { key: 'K-2', k: 'ready', size: 'M', held: [], collides: [] }];

// ---- AC1: the slot is held to the undraft; the outside review and merge after it hold none
const hist10 = histOf(12, 'M', 10);
const undrafted = hist10.map((l) => ({ key: l.key, ready: Date.parse(l.merged_at) - 8 * HOUR, merged: Date.parse(l.merged_at) }));
const split = E.forecast({ rows: two, workers: 1, history: hist10, now: FIXED, stages: undrafted });
t('#1487 AC1: one ticket ships after its 2 h slot and its 8 h outside review', split.T['K-1'].likely - FIXED, 10 * HOUR);
t('#1487 AC1: the next ticket takes the slot at the first one\'s undraft, not its merge', [split.T['K-2'].start - FIXED, split.T['K-2'].likely - FIXED], [2 * HOUR, 12 * HOUR]);
t('#1487 AC1: with too few merge stages read, spawn to merge is drawn whole as before',
  E.forecast({ rows: two, workers: 1, history: hist10, now: FIXED, stages: undrafted.slice(0, 4) }).T['K-2'].start - FIXED, 10 * HOUR);
const down = E.forecast({ rows: two, workers: 1, history: hist10, now: FIXED, stages: undrafted, outageFrom: FIXED - 5 * HOUR });
t('#1487 AC1: an open outage 5 h old holds every outside review back 5 h more, from its start', [down.T['K-1'].likely - FIXED, down.T['K-2'].start - FIXED], [13 * HOUR, 2 * HOUR]);
const clash = [two[0], { ...two[1], collides: ['K-1'] }];
t('#1487 AC1: a colliding ticket waits for the other\'s worker to finish at its undraft, not for its merge',
  E.forecast({ rows: clash, workers: 2, history: hist10, now: FIXED, stages: undrafted }).T['K-2'].start - FIXED, 2 * HOUR);
const outageWaits = undrafted.map((e, i) => (i < 8 ? { ...e, ready: e.merged - 30 * HOUR, outage: true } : e));
t('#1487 AC1: a wait recorded inside a reviewer outage is not drawn as an outside review',
  E.forecast({ rows: two, workers: 1, history: hist10, now: FIXED, stages: outageWaits }).T['K-2'].start - FIXED, 10 * HOUR);

// ---- issue-1785 AC2/AC4: a ready ticket with a free slot and no hold starts at the next pass
{
  const busy = [{ key: 'K-0', k: 'running', size: 'M', stage: '1/9', held: [], collides: [] }, { ...two[1], now: true }];
  const nextPass = FIXED + 0.5 * HOUR;
  const held = E.forecast({ rows: busy, workers: 1, history: hist10, now: FIXED, start: nextPass }).T['K-2'].start;
  t('issue-1785 AC2: a ready ticket behind a full slot waits for it', held > nextPass, true);
  const free = E.forecast({ rows: [busy[0], { ...busy[1], free: true }], workers: 1, history: hist10, now: FIXED, start: nextPass }).T['K-2'];
  t('issue-1785 AC2: with a free slot and no hold it starts at the next pass', free.start, nextPass);
  t('issue-1785 AC2: and ships after it', free.likely > nextPass, true);
}

// ---- AC5: recent merges count most
t('#1487 AC5: a merge a week old weighs half as much', [E.weightOf(FIXED - 7 * 86_400_000, FIXED), E.weightOf(iso(FIXED), FIXED), E.weightOf(undefined, FIXED)], [0.5, 1, 1]);
const paced = E.forecast({ rows: two.slice(0, 1), workers: 1, history: [...histOf(6, 'M', 2), ...histOf(6, 'M', 10, 20 * 24)], now: FIXED });
t('#1487 AC5: six 2 h merges from today outweigh six 10 h merges from 20 days ago', paced.T['K-1'].likely - FIXED, 2 * HOUR);

// ---- AC7: a size with too few merges borrows its neighbours, scaled by their ratio
const slots = [...range(6, () => ({ size: 'S', h: 2, w: 1 })), ...range(6, () => ({ size: 'M', h: 4, w: 1 }))];
t('#1487 AC7: each size up takes twice as long here', E.sizeStep(slots), 2);
t('#1487 AC7: size L, with none, borrows M doubled', [E.poolFor(slots, 'L').v.map((l) => l.h), E.poolFor(slots, 'L').from, E.poolFor(slots, 'L').own], [range(6, () => 8), ['M'], false]);
t('#1487 AC7: size XS borrows S halved', [...new Set(E.poolFor(slots, 'XS').v.map((l) => l.h))], [1]);
t('#1487 AC7: a size with its own five uses them alone, and no size uses all unscaled', [E.poolFor(slots, 'S').own, E.poolFor(slots, 'unknown').v.length], [true, 12]);
const fewM = [...range(6, () => ({ size: 'S', h: 2, w: 1 })), ...range(2, () => ({ size: 'M', h: 4, w: 1 }))];
t('#1487 AC7: two merges of a size are enough to measure its ratio, so M borrows S doubled', [E.sizeStep(fewM), [...new Set(E.poolFor(fewM, 'M').v.map((l) => l.h))], E.poolFor(fewM, 'M').scaled], [2, [4], true]);
t('#1487 AC7: with one size alone there is no ratio, and the pool says its borrowed times are unscaled', E.poolFor(range(6, () => ({ size: 'S', h: 2, w: 1 })), 'M').scaled, false);
// issue-1553 AC2: a cloud ticket with no saved estimate is judged by the typical slot time for its size.
t('issue-1553 AC2 the typical slot time for a size is its pool\'s median, borrowed and scaled as the forecast does',
  [E.typicalSlotHours({ history: [...histOf(6, 'S', 2), ...histOf(6, 'M', 4)], size: 'M', now: FIXED }), E.typicalSlotHours({ history: [...histOf(6, 'S', 2), ...histOf(6, 'M', 4)], size: 'L', now: FIXED }), E.typicalSlotHours({ history: [], size: 'M', now: FIXED })], [4, 8, null]);

// ---- AC4 and AC6: the error figures, and the calibration fitted to the last 10
// Ten merged estimates, merged an hour apart, each `late` hours after its ships time and its could-run-to `span` hours after ships.
const scoredOf = (lates, span = 1, applied = null, model = E.ESTIMATE_MODEL) => new Map(lates.map((late, i) => {
  const merged = FIXED - (lates.length - i) * HOUR, ships = merged - late * HOUR;
  const at = applied ? { ships: iso(ships + applied.shift_h * HOUR), could_run_to: iso(ships + applied.shift_h * HOUR + span * applied.stretch * HOUR), ...applied }
    : { ships: iso(ships), could_run_to: iso(ships + span * HOUR) };
  return [`C-${i}`, { key: `C-${i}`, at: iso(merged - 9 * HOUR), starts: iso(merged - 9 * HOUR), ...at, ...(model == null ? {} : { model }), merged_at: iso(merged) }];
}));
const errs = E.hitRate(scoredOf([-6, -4, 1, 2, 3, 5, 7, 8, 9, 10]));
t('#1487 AC4: the median signed and absolute error, in hours, beside the hit rate', [errs.signed, errs.abs, errs.pct], [4, 5.5, 20]);
const lates = range(10, (i) => i + 1);
const cal = E.calibration(scoredOf(lates));
t('#1487 AC6: ships moves by the median error, and the range stretches until 8 of the 10 merged inside it', cal, { n: 10, shift: 5.5 * HOUR, stretch: 2.5, holds: 80 });
t('#1487 AC6: an estimate\'s own calibration is taken off before fitting', E.calibration(scoredOf(lates, 1, { shift_h: 2, stretch: 2 })), cal);
t('#1487 AC6: fewer than 10 merged estimates give no calibration', E.calibration(scoredOf(lates.slice(1))), null);
const mixedModels = new Map([...scoredOf(lates, 1, null, null)].map(([k, e]) => [`old-${k}`, { ...e, merged_at: iso(Date.parse(e.merged_at) - 20 * HOUR) }]).concat([...scoredOf(lates.slice(1))]));
t('#1487 AC6: estimates an older forecast model made are not fitted, though the hit rate still counts them',
  [E.calibration(scoredOf(lates, 1, null, null)), E.calibration(mixedModels), E.hitRate(mixedModels).n], [null, null, 19]);
t('#1487 AC6: an early correction never takes more than half the time left',
  E.calibrated({ start: FIXED, likely: FIXED + 4 * HOUR, late: FIXED + 6 * HOUR }, { shift: -10 * HOUR, stretch: 1 }, FIXED), { start: FIXED, likely: FIXED + 2 * HOUR, late: FIXED + 4 * HOUR, shift: -2 * HOUR, stretch: 1 });
const shifted = E.forecast({ rows: two, workers: 1, history: hist10, now: FIXED, stages: undrafted, calib: cal });
t('#1487 AC6: the forecast\'s ships times move by the shift, its starts do not', [shifted.T['K-1'].likely - split.T['K-1'].likely, shifted.T['K-2'].start === split.T['K-2'].start], [5.5 * HOUR, true]);
t('#1487 AC2: desk-q shows the calibrated share on the forecast line', Q.run(['ships', 'hits', '--plain'], { now: FIXED }).split('\n')[0].endsWith(' · 2 workers · range holds 100% of the last 10 merges'), true);
const hitsSaved = readFileSync(join(stateOf('hits'), 'eta.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((l) => l.key === 'X-1');
t('#1487 AC6: a calibrated estimate is saved with the calibration applied to it', [hitsSaved?.shift_h, hitsSaved?.stretch], [1, 1]);

// ---- AC3: a ticket past its first estimate is re-forecast from now and marked overdue
repo('behind', 4880, { tickets: { 'O-1': { state: 'triaged' } }, sizes: { 'O-1': 'M' }, history: hist12 });
writeFileSync(join(stateOf('behind'), 'eta.jsonl'), `${JSON.stringify({ key: 'O-1', at: iso(FIXED - 9 * HOUR), starts: iso(FIXED - 9 * HOUR), ships: iso(FIXED - 2 * HOUR), could_run_to: iso(FIXED - HOUR) })}\n`);
const behindF = Q.forecastOf(repoAt('behind'), { now: FIXED });
const behindRow = Q.run(['ships', 'behind', '--plain'], { now: FIXED }).split('\n').find((l) => l.startsWith('  O-1 ')) ?? '';
t('#1487 AC3: ships dates it from now, marked overdue, with the first estimate it missed',
  [behindF.T['O-1'].likely > FIXED, behindRow.endsWith(`▲${when(behindF.T['O-1'].likely, FIXED)}`.padEnd(14) + 'overdue: first estimate Mon 19 Oct 16:51, re-forecast from now')], [true, true]);
t('#1487 AC3: so does its ticket page', field(Q.ticketScreen(repoAt('behind'), 'O-1', { now: FIXED }).split('\n'), 'Ships'),
  `Ships     ▲${when(behindF.T['O-1'].likely, FIXED)} overdue: first estimate Mon 19 Oct 16:51, re-forecast from now could run to ${when(behindF.T['O-1'].late, FIXED)} (1 run in 5 is later)`);
t('#1487 AC3: and the Timeline\'s key says what the mark means', Q.timelineScreen(Q.loadRepos(FIXED), 'acme__behind', { now: FIXED }).includes('▲ overdue: its first estimate passed, re-forecast from now'), true);

// ---- issue-1553 AC3: cloud tickets on the forecast and on Costs ----------------
// A cloud ticket is dated with the local ones and marked cloud before its title; Costs lists it as
// cost unknown (cloud) with its session URL, and leaves the local one off that list.
repo('cloudy', 4790, {
  tickets: { 'CL-1': { state: 'running', stage: '3/9', location: 'cloud', cloud: { session: 'session_9', url: 'https://claude.ai/code/session_9', started: new Date(FIXED - HOUR).toISOString() } }, 'CL-2': { state: 'triaged' } },
  sizes: { 'CL-1': 'M', 'CL-2': 'M' }, history: range(12, (i) => ['M', 2 + (i % 5)]),
});
const cloudyTl = Q.timelineScreen(Q.loadRepos(FIXED), 'acme__cloudy', { now: FIXED }).split('\n');
const cloudyDays = Q.daysScreen(Q.loadRepos(FIXED), 'acme__cloudy', { now: FIXED }).split('\n');
const cloudRow = (lines, k) => lines.find((l) => new RegExp(`\\s${k}\\s`).test(l)) ?? '';
t('issue-1553 AC3 the timeline dates the cloud ticket and marks it cloud; the local one is not marked',
  [cloudRow(cloudyTl, 'CL-1').includes('cloud · CL-1 title'), cloudRow(cloudyTl, 'CL-2').includes('CL-2 title'), cloudRow(cloudyTl, 'CL-2').includes('cloud ·')], [true, true, false]);
t('issue-1553 AC3 so does the by-day view', [cloudRow(cloudyDays, 'CL-1').includes('cloud · CL-1 title'), cloudRow(cloudyDays, 'CL-2').includes('cloud ·')], [true, false]);
const cloudyCosts = Q.costsScreen(Q.loadRepos(FIXED), { now: FIXED, costs: { exists: false, entries: [] }, cache: {}, use: null, subs: { logins: [] }, pinUsage: true }).split('\n');
t('issue-1553 AC3 Costs lists the cloud ticket as cost unknown (cloud) with its session URL', /CL-1\s+cost unknown \(cloud\)\s+https:\/\/claude\.ai\/code\/session_9$/.test(cloudRow(cloudyCosts, 'CL-1')), true);
t('issue-1553 AC3 and says why, leaving the local ticket off it', [cloudyCosts.some((l) => l.includes('Claude Code reports no tokens or cost for a cloud session')), cloudRow(cloudyCosts, 'CL-2')], [true, '']);
const cloudyJson = JSON.parse(JSON.stringify(Q.costsJson(Q.loadRepos(FIXED), {}, { now: FIXED, costs: { exists: false, entries: [] }, cache: {} })));
t('issue-1553 AC3 desk-q --json costs carries it too', JSON.stringify((cloudyJson.data?.cloud ?? cloudyJson.cloud ?? []).find((x) => x.key === 'CL-1')),
  JSON.stringify({ repo: 'cloudy', key: 'CL-1', cost: null, why: 'cost unknown (cloud)', url: 'https://claude.ai/code/session_9' }));

// ---- issue-1621 AC2: the cloud sessions the pass ended are listed on Costs, not on needs-you ----------
const endRec = (key, ago, more = {}) => ({ key, session: `session_${key}`, url: `https://claude.ai/code/session_${key}`, branch: `feat/${key}`, head: 'a', at: iso(FIXED - ago), via: 'follow-up', ...more });
writeFileSync(join(stateOf('cloudy'), 'cloud-archived.json'), JSON.stringify({ sessions: [], pending: [], ended: [
  endRec('CL-5', 3 * HOUR), endRec('CL-6', 2 * HOUR, { pushed_at: iso(FIXED - HOUR), pushed_head: 'b' }), endRec('CL-7', HOUR, { error: 'no answer in 60s' }), endRec('CL-4', 8 * 24 * HOUR),
] }));
const endedCosts = Q.costsScreen(Q.loadRepos(FIXED), { now: FIXED, costs: { exists: false, entries: [] }, cache: {}, use: null, subs: { logins: [] }, pinUsage: true }).split('\n');
const endedRow = (k) => endedCosts.find((l) => l.includes(`cloudy ${k} `)) ?? '';
t('issue-1621 AC2 Costs lists each session the pass ended this week, newest first, with its state and URL',
  [endedCosts.some((l) => /CLOUD SESSION\s+STATE\s+ENDED \(UTC\)\s+SESSION/.test(l)), /cloudy CL-7\s+end failed\s+\d{4}-\d\d-\d\d \d\d:\d\d\s+https:\/\/claude\.ai\/code\/session_CL-7$/.test(endedRow('CL-7')),
    /cloudy CL-6\s+pushed after\s/.test(endedRow('CL-6')), /cloudy CL-5\s+ended\s/.test(endedRow('CL-5')),
    endedCosts.indexOf(endedRow('CL-7')) < endedCosts.indexOf(endedRow('CL-5')), endedRow('CL-4')], [true, true, true, true, true, '']);
const endedJson = JSON.parse(JSON.stringify(Q.costsJson(Q.loadRepos(FIXED), {}, { now: FIXED, costs: { exists: false, entries: [] }, cache: {} })));
t('issue-1621 AC2 desk-q --json costs carries them too', (endedJson.data?.cloudEnded ?? endedJson.cloudEnded ?? []).map((x) => `${x.key}:${x.state}`).join(), 'CL-7:end failed,CL-6:pushed after,CL-5:ended');

// ---- issue-1865 AC2: a conflict-only try on a PR built here, that the pass sends to its live cloud
// session, is not shown waiting on that session's archive; with work in its worktree origin lacks, the
// pass runs it locally, and desk-q shows it waiting there as the pass does.
{
  const d = scratch('desk-q-localpr-');
  const git = (cwd, ...a) => spawnSync('git', ['-C', cwd, '-c', 'user.email=t@example.com', '-c', 'user.name=T', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
  const origin = join(d, 'origin.git'), wt = join(d, 'wt');
  spawnSync('git', ['init', '-q', '--bare', origin]);
  spawnSync('git', ['clone', '-q', origin, wt]);
  writeFileSync(join(wt, 'a.txt'), '1\n'); git(wt, 'add', 'a.txt'); git(wt, 'commit', '-qm', 'one'); git(wt, 'push', '-q', 'origin', 'HEAD:refs/heads/b');
  const r = repoAt('cloudy');
  const t1865 = { key: 'CL-9', state: 'triaged', cloud_ok: true, location: 'cloud', worktree: wt, result: { pr: 40 },
    fix: { try: 1, of: 2, pr: 40, kind: 'conflict', base: 'main', head: 'h' }, pr_status: { state: 'OPEN', mergeable: 'CONFLICTING', reviewDecision: null, checks: [] },
    cloud: { session: 'session_lp', url: 'https://claude.ai/code/session_lp', pr_at: iso(FIXED - HOUR), local_pr: true } };
  t('issue-1865 AC2 desk-q shows no archive wait for a conflict-only try the pass sends to its live session', Q.archiveSession(r, t1865), null);
  writeFileSync(join(wt, 'a.txt'), '2\n');
  t('issue-1865 AC3 with uncommitted work in its worktree it runs here, and desk-q shows it waiting on that archive, as the pass does', Q.archiveSession(r, t1865), 'https://claude.ai/code/session_lp');
  const lapsed = { ...t1865, cloud: { ...t1865.cloud, abandoned_at: iso(FIXED - HOUR) } };
  t('DS-1296 AC2 past the pass\'s 30-minute bound desk-q no longer shows it waiting on you for that archive', Q.archiveSession(r, lapsed, FIXED), null);
  t('DS-1296 AC1 within the bound it still does', Q.archiveSession(r, lapsed, FIXED - HOUR + 10 * 60000), 'https://claude.ai/code/session_lp');
}

// ---- issue-1747 AC4: a ready ticket starts at the next pass while a slot is free for it, local or cloud
const ahead1747 = [{ key: 'W-1', k: 'waiting', size: 'M', held: [], collides: [] }, { key: 'R-1', k: 'ready', size: 'M', held: [], collides: [], now: true }];
const f1747 = E.forecast({ rows: ahead1747, workers: 1, history: hist10, now: FIXED, start: FIXED + 10 * MIN });
t('issue-1747 AC4 a ready ticket takes the slot free at the next pass, before a waiting one ahead of it in the queue',
  [f1747.T['R-1'].start, f1747.T['W-1'].start > f1747.T['R-1'].start], [FIXED + 10 * MIN, true]);
const c1747 = E.forecast({ rows: [{ key: 'L-1', k: 'running', size: 'M', stage: '3/9', held: [], collides: [] }, { key: 'C-9', k: 'ready', size: 'M', held: [], collides: [], cloud: true, now: true },
  { key: 'L-2', k: 'ready', size: 'M', held: [], collides: [], now: true }], workers: 1, history: hist10, now: FIXED, start: FIXED + 5 * MIN, cloudSlots: 1 });
t('issue-1747 AC4 a cloud ticket starts at the next pass in a free cloud session while the one worker is busy; a local one waits for the worker',
  [c1747.T['C-9'].start, c1747.T['L-2'].start > FIXED + 5 * MIN], [FIXED + 5 * MIN, true]);
// issue-1747 AC4: a cloud session needs no worker, so with workers at 0 a cloud ticket is still dated
// at the next pass; a local one, or a cloud one with no session for it, is not.
const z1747 = E.forecast({ rows: [{ key: 'C-9', k: 'ready', size: 'M', held: [], collides: [], cloud: true, now: true },
  { key: 'L-2', k: 'ready', size: 'M', held: [], collides: [], now: true }], workers: 0, history: hist10, now: FIXED, start: FIXED + 5 * MIN, cloudSlots: 1 });
t('issue-1747 AC4 with 0 workers a cloud ticket starts at the next pass in a free cloud session; a local one has no date',
  [z1747.T['C-9']?.start, z1747.T['L-2'] ?? null], [FIXED + 5 * MIN, null]);
const zc1747 = E.forecast({ rows: [{ key: 'C-9', k: 'ready', size: 'M', held: [], collides: [], cloud: true, now: true }], workers: 0, history: hist10, now: FIXED, start: FIXED + 5 * MIN, cloudSlots: 0 });
t('issue-1747 AC4 with 0 workers and no cloud session free, a cloud ticket has no date', zc1747.T['C-9'] ?? null, null);
// issue-1747 AC4: the hit rate's two error figures are the median signed miss and the miss 80% stayed within.
t('issue-1747 AC4 the hit rate gives the p80 miss apart from the median', [errs.signed, errs.p80], [4, 8.2]);
// issue-1747 AC5: a requeued ticket's step has a first estimate of its own, and overdue is judged by it.
repo('stepped', 4890, { tickets: { 'P-1': { state: 'triaged', requeued_at: iso(FIXED - 30 * MIN) } }, sizes: { 'P-1': 'M' }, history: hist12 });
writeFileSync(join(stateOf('stepped'), 'eta.jsonl'), `${JSON.stringify({ key: 'P-1', at: iso(FIXED - 9 * HOUR), starts: iso(FIXED - 9 * HOUR), ships: iso(FIXED - 2 * HOUR), could_run_to: iso(FIXED - HOUR) })}\n`);
const stepRow = () => Q.run(['ships', 'stepped', '--plain'], { now: FIXED }).split('\n').find((l) => l.startsWith('  P-1 ')) ?? '';
t('issue-1747 AC5 a ticket requeued since its first estimate passed is not overdue: its step has none yet', /▲|overdue/.test(stepRow()), false);
const stepLines = readFileSync(join(stateOf('stepped'), 'eta.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
t('issue-1747 AC5 the step\'s first estimate is saved with its step, and the hit rate still scores the first',
  [stepLines.length, stepLines[1]?.step, readEstimates(stateOf('stepped')).get('P-1').ships], [2, iso(FIXED - 30 * MIN), iso(FIXED - 2 * HOUR)]);

// DS-1422 AC4: a feature batch with no merges of its own is dated from its repo's history, so its
// running ticket has STARTS and SHIPS as a standing-batch ticket does, and the repo's ALL DONE BY a date.
repo('featx', 4900, { tickets: { 'X-1': { state: 'triaged' } }, sizes: { 'X-1': 'M' }, history: hist12 });
repo('featx', 4900, { batch: 'feat', tickets: { 'X-2': { state: 'running', stage: '6/9' } }, sizes: { 'X-2': 'M' }, history: [] });
{
  const feat = byId('acme__featx:feat'), F1422 = Q.forecastOf(feat, { now: FIXED });
  const x2 = Q.run(['ships', 'featx', '--plain'], { now: FIXED }).split('\n').find((l) => l.startsWith('  X-2 ')) ?? '';
  t('DS-1422 AC4 the feature batch\'s running ticket starts running and has a ship date',
    [F1422.none ?? false, F1422.T['X-2'] != null, /^ {2}X-2\s+● running\s+running\s+\S/.test(x2), x2.includes('—')], [false, true, true, false]);
  const done = (Q.overview(Q.loadRepos(FIXED), { now: FIXED, avail: 30 }).split('\n').find((l) => /^ {2}featx /.test(l)) ?? '');
  t('DS-1422 AC4 and the repo\'s ALL DONE BY is a date, not "no date yet"', [done !== '', /no date yet|no history/.test(done)], [true, false]);
}
// DS-1422 AC4: the "need your answer" note shows only where a ticket waits on the person: an item that
// is no ticket (a step, a check) leaves no ticket undated.
t('DS-1422 AC4 the undated note follows tickets waiting on the person, not other items',
  [Q.ticketWaitsOnYou({ shown: 1, rows: [], stepRows: [], items: [{}] }), Q.ticketWaitsOnYou({ shown: 1, rows: [{}], stepRows: [] }), Q.ticketWaitsOnYou({ shown: 0, rows: [], stepRows: [{}] }), Q.ticketWaitsOnYou(null)],
  [false, true, true, false]);

function recentHistoryOf(name) { return readFileSync(join(stateOf(name), 'eta-history.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); }

console.log(fails ? `${fails} FAILED` : 'all eta history checks passed');
process.exit(fails ? 1 : 0);
