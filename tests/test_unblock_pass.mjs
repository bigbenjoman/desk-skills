// suite: unblock pass (DS-1810: what it would do about each root, once each; DS-1130: the item that frees the most, pushed while nothing runs)
// layer: L2
// budget: 60 DS-1812 (each repair check runs the real step over a fixture queue; 41 CPU s on one CI run, 2026-12-24)
// covers: desk/bin/unblock-pass.mjs desk/bin/unblock-acts.mjs desk/bin/unblock-ledger.mjs
// The CLI runs over fixture queues under a throwaway HOME, DESK_HOME and config root. Nothing touches your
// real ~/.claude or state.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const T = scratch('unblock-pass-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'deskhome');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
for (const k of ['DESK_CONFIG', 'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_BATCH', 'DESK_STATE', 'DESK_SLUG']) delete process.env[k];
const { idlePasses, passLimits, passMode, pickUnblock, unblockPush, UNBLOCK_AFTER_MS, wouldDo } = await import('../desk/bin/unblock-pass.mjs');
const { ROWS } = await import('../desk/bin/config-schema.mjs');
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// ---- DS-1810: when it looks, and at what ---------------------------------------------------------
{
  const NOW = Date.parse('2026-12-20T14:00:00.000Z'), HOUR = 3600000;
  const LIMITS = { idlePasses: 2, heldTickets: 3, heldHours: 4 };
  const at = (...running) => running.map((n, i) => ({ at: NOW - (running.length - i) * 180000, running: n }));
  const root = (key, startable, hours, extra = {}) => ({ id: `t:${key}`, kind: 'ticket', key, label: key, batch: null, action: `answer ${key}`, act: null, who: 'Sam Person', authority: 'person:Sam Person',
    desk_may_act: 'no', frees: { startable: Array.from({ length: startable }, (_, i) => `${key}-H${i}`), closes: [key] }, since: new Date(NOW - hours * HOUR).toISOString(), dead: null, state: 'parked', question: 'Which?', ...extra });
  const would = (roots, { busy = false, passes = [at(0, 0)], limits = LIMITS, items = [{}] } = {}) => wouldDo({ repo: { roots, items }, busy, passes, limits, now: NOW });
  const said = (...a) => { const { entries } = would(...a); return entries.map((e) => `${e.trigger} ${e.key}`); };

  t('DS-1810 AC1 no worker for 2 passes and a ticket parked: every root is taken', said([root('A', 0, 1), root('B', 1, 1)]), ['idle A', 'idle B']);
  t('DS-1810 AC1 negative control: after one such pass, nothing', said([root('A', 0, 1)], { passes: [at(1, 0)] }), []);
  t('DS-1810 AC1 nor with nothing blocked', said([root('A', 0, 1)], { items: [] }), []);
  t('DS-1810 AC1 the number of passes is the row\'s', [2, 3].map((n) => said([root('A', 0, 1)], { passes: [at(1, 0, 0)], limits: { ...LIMITS, idlePasses: n } }).length), [1, 0]);
  t('DS-1810 a root put off, never to clear, or with a worker on it is left out', said([root('A', 0, 1, { dead: { why: 'put off' } }), root('B', 0, 1, { state: 'running' }), root('C', 0, 1)]), ['idle C']);
  t('DS-1810 AC2 a root holding 3 startable tickets for over 4 h sets it off while a worker runs', said([root('A', 3, 4.1), root('B', 0, 1)], { busy: true }), ['held A', 'held B']);
  t('DS-1810 AC2 negative control: not at 2 tickets, at 4 h exactly, or with no time it began', [root('A', 2, 9), root('A', 3, 4), root('A', 3, 9, { since: null })].map((r) => said([r], { busy: true }).length), [0, 0, 0]);
  t('DS-1810 AC2 nor by a root put off or one a worker is on', [{ dead: { why: 'put off' } }, { state: 'running' }].map((x) => said([root('A', 5, 9, x), root('B', 0, 1)], { busy: true }).length), [0, 0]);
  t('DS-1810 AC2 both limits are the rows\'', [{ heldTickets: 5 }, { heldHours: 10 }].map((l) => said([root('A', 4, 9)], { busy: true, limits: { ...LIMITS, ...l } }).length), [0, 0]);

  t('two batches passed in one round are one pass', idlePasses([at(0), at(0)]), 1);
  t('passes made while another batch\'s worker ran do not count', idlePasses([[{ at: 1, running: 0 }, { at: 3, running: 0 }, { at: 5, running: 0 }], [{ at: 2, running: 1 }, { at: 4, running: 0 }]]), 1);
  t('nor do those before a batch\'s last pass, when it ran a worker then and has made none since', idlePasses([[{ at: 1, running: 0 }, { at: 3, running: 0 }], [{ at: 4, running: 1 }]]), 0);
  t('nor those before a step last saw a worker', [idlePasses([[{ at: 1, running: 0 }, { at: 3, running: 0 }, { at: 5, running: 0 }]], 2), idlePasses([[{ at: 1, running: 0 }]], 2)], [2, 0]);
  t('no pass at all is none', [idlePasses([]), idlePasses([[]])], [0, 0]);

  const inputs = (r) => would([r]).entries[0].inputs, base = root('A', 1, 1);
  t('DS-1810 AC5 the inputs change with the action, whose it is and the question, not with what waits or its age',
    [{ action: 'x' }, { authority: 'desk-auto' }, { question: 'Other?' }, { frees: { startable: [], closes: [] } }, { since: null }].map((x) => inputs({ ...base, ...x }) === inputs(base)), [false, false, false, true, true]);

  t('the hash of those is as every ledger so far has it, so no line is said twice', inputs(base), createHash('sha256').update(JSON.stringify([base.action, base.authority, base.question])).digest('hex').slice(0, 16));

  t('DS-1810 AC3 the row reads off, report and on, and anything else as unset', ['off', 'Report', 'on', null, 'shadow'].map(passMode), ['off', 'report', 'on', null, null]);
  const rows = Object.fromEntries(ROWS.filter((r) => r.id.startsWith('unblock-')).map((r) => [r.id, r.default]));
  t('DS-1810 AC4 an unset limit, or one that is no number, is the schema\'s default', [passLimits(() => null), passLimits(() => 'soon')], Array(2).fill({ idlePasses: Number(rows['unblock-idle-passes']), heldTickets: Number(rows['unblock-held-tickets']), heldHours: Number(rows['unblock-held-hours']) }));
  t('DS-1810 AC4 a set limit is read', passLimits((id) => ({ 'unblock-idle-passes': '5', 'unblock-held-tickets': '7', 'unblock-held-hours': '1.5' })[id]), { idlePasses: 5, heldTickets: 7, heldHours: 1.5 });
}
// AC4: /desk-setup asks every §3b row of the template, its Recommended value first.
{
  const rec = Object.fromEntries(readFileSync(join(HERE, '..', 'desk-config.md'), 'utf8').split('\n').filter((l) => l.startsWith('| Unblock pass')).map((l) => l.split('|').slice(1, 3).map((c) => c.trim())));
  t('DS-1810 AC4 the template recommends report, and asks each threshold as a row', rec, { 'Unblock pass': '`report`', 'Unblock pass: idle passes': '`2`', 'Unblock pass: tickets held': '`3`', 'Unblock pass: hours held': '`4`', 'Unblock pass: tries a day': '`4`' });
}

// ---- DS-1810: the CLI over a repo's own queue, passes and config ---------------------------------
{
  const SLUG = 'acme__shop', now = Date.now(), ago = (h) => new Date(now - h * 3600000).toISOString();
  const queueDir = join(process.env.DESK_HOME, 'repos', SLUG), state = join(process.env.HOME, '.desk-autopilot', SLUG), conf = join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG);
  for (const d of [queueDir, state, conf, join(T, 'repo')]) mkdirSync(d, { recursive: true });
  const row = (v, more = '') => writeFileSync(join(conf, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/shop\` |\n\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n${v ? `| Unblock pass | \`report\` | \`${v}\` |\n` : ''}${more}`);
  const queue = (question) => writeFileSync(join(queueDir, 'queue.json'), JSON.stringify({ version: 1, batch: 'b1', tickets: {
    'Q-1': { key: 'Q-1', state: 'parked', added_at: ago(9), park: { question, since: ago(5) } },
    ...Object.fromEntries(['H-1', 'H-2', 'H-3'].map((k) => [k, { key: k, state: 'parked', added_at: ago(9), held_by: 'Q-1', park: { question: 'held by orchestrator: blocked by Q-1 — starts once their PRs merge', since: ago(5) } }])),
  } }));
  const passes = (...running) => writeFileSync(join(state, 'passes.jsonl'), running.map((n, i) => `${JSON.stringify({ at: new Date(now - (running.length - i) * 180000).toISOString(), running: n })}\n`).join(''));
  const run = (...args) => {
    const r = spawnSync(process.execPath, [join(HERE, '..', 'desk', 'bin', 'unblock-pass.mjs'), ...args], { cwd: join(T, 'repo'), encoding: 'utf8', env: { ...process.env, DESK_REPO_OVERRIDE: 'acme/shop' } });
    try { return JSON.parse(r.stdout); } catch { return { status: r.status, out: `${r.stdout}${r.stderr}` }; }
  };
  const file = join(state, 'unblock-ledger.jsonl');
  const ledger = () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

  queue('Which colour?'); passes(1, 0, 0);
  for (const v of ['off', null]) {
    row(v);
    t(`DS-1810 AC3 with the row ${v ?? 'unset'}, it says and keeps nothing`, [run('step'), run('step', '--busy'), existsSync(file)], [{ lines: [] }, { lines: [] }, false]);
  }
  t('an unset row still pushes the item that frees the most, as before the row existed', run('push').push?.text.startsWith('Nothing is running. Answer Q-1 first (3 tickets held behind it, waiting 5 h): '), true);
  row('off');
  t('DS-1810 AC3 with the row off, that push stops too', run('push'), { push: null });

  row('report');
  t('DS-2015 AC1 at report, as a missing row is filled, that push is sent', run('push').push?.text.startsWith('Nothing is running. Answer Q-1 first (3 tickets held behind it, waiting 5 h): '), true);
  const first = run('step');
  t('DS-1810 AC1 it logs one would do line for the root', [first.lines?.length, first.lines?.[0], /^would do: ask .+ to answer Q-1: lets 4 start \(.*Q-1.*\), standing 5 h$/.test(first.lines?.[1])], [2, 'no worker for 2 pass(es), 4 ticket(s) blocked (report, nothing done)', true]);
  t('DS-1810 and one ledger line', ledger().map((e) => [e.mode, e.trigger, e.key, e.desk_may_act, [...e.frees.startable].sort()]), [['report', 'idle', 'Q-1', 'no', ['H-1', 'H-2', 'H-3', 'Q-1']]]);
  t('DS-1810 AC5 the next tick logs nothing, whichever condition sets it off', [run('step'), run('step', '--busy'), ledger().length], [{ lines: [] }, { lines: [] }, 1]);
  queue('Which colour, now the logo is blue?');
  const again = run('step', '--busy');
  t('DS-1810 AC2, AC5 a new question on that root is logged again, with a worker running', [again.lines?.[0], ledger().map((e) => e.trigger)], ['Q-1 has held 4 ticket(s) that could start for 5 h (report, nothing done)', ['idle', 'held']]);
  // That step saw a worker, one a pass's own count may leave out (a cloud session, a base fix).
  const busyFile = join(state, 'unblock-busy.json');
  row('report', '| Unblock pass: tickets held | `3` | `9` |\n');
  queue('Which font?');
  t('DS-1810 AC1 passes made before a step last saw a worker do not count', run('step'), { lines: [] });
  writeFileSync(busyFile, JSON.stringify({ at: ago(1) }));
  t('DS-1810 AC1 and those made since do', run('step').lines?.[0], 'no worker for 2 pass(es), 4 ticket(s) blocked (report, nothing done)');
  const broken = join(queueDir, 'batches', 'b2', 'queue.json'), kept = ledger().length;
  mkdirSync(dirname(broken), { recursive: true });
  writeFileSync(broken, '{');
  queue('Which paper?');
  const unread = run('step');
  t('a queue of the repo\'s that cannot be read is named, and nothing is said of its roots', [unread.lines?.length, unread.lines?.[0].startsWith(`nothing said of the repo's roots, as a queue could not be read: ${broken}: `), ledger().length], [1, true, kept]);
  t('and a worker may run there, so the passes are counted afresh', Date.parse(JSON.parse(readFileSync(busyFile, 'utf8')).at) >= now, true);
  rmSync(dirname(broken), { recursive: true });
  writeFileSync(busyFile, JSON.stringify({ at: ago(1) }));
  row('on');
  queue('Which size?');
  t('at on it logs as at report, and does nothing else', [run('step').lines?.[0], ledger().at(-1).mode, JSON.parse(readFileSync(join(queueDir, 'queue.json'), 'utf8')).tickets['Q-1'].state], ['no worker for 2 pass(es), 4 ticket(s) blocked (on, nothing done)', 'on', 'parked']);
  row('report', '| Unblock pass: tickets held | `3` | `9` |\n| Unblock pass: idle passes | `2` | `3` |\n');
  queue('Which weight?');
  t('DS-1810 AC4 the thresholds are read from their rows', [run('step'), run('step', '--busy')], [{ lines: [] }, { lines: [] }]);
  t('a command it does not have is a usage error', run('nope').status, 2);
}

// ---- DS-1812: the repairs it makes itself --------------------------------------------------------
{
  const { spawn } = await import('node:child_process');
  const { MAX_ACTS, takeActs } = await import('../desk/bin/unblock-acts.mjs');
  const { putOffEntry } = await import('../desk/bin/not-now.mjs');
  const { unblockLines } = await import('../desk/bin/unblock-view.mjs');
  const SLUG = 'acme__mill', now = Date.now(), ago = (h) => new Date(now - h * 3600000).toISOString();
  const queueDir = join(process.env.DESK_HOME, 'repos', SLUG), state = join(process.env.HOME, '.desk-autopilot', SLUG), conf = join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG);
  const main = join(T, 'mill'), trees = join(T, 'mill-worktrees'), file = join(state, 'unblock-ledger.jsonl');
  for (const d of [queueDir, state, conf, main, trees]) mkdirSync(d, { recursive: true });
  const row = (v) => writeFileSync(join(conf, 'config.md'), `## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/mill\` |\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${main}\` |\n| Worktrees directory | \`${trees}\` |\n\n## 3. Permissions\n\n| Key | Your setting |\n|---|---|\n| \`standing-merge\` | \`yes\` |\n| \`db-per-ticket\` | \`yes\` |\n| \`codex-review\` | \`yes\` |\n\n## 3b. Cost and autonomy\n\n| Field | Your setting |\n|---|---|\n| Unblock pass | \`${v}\` |\n\n## 4. Services\n\n| Field | Value |\n|---|---|\n| Env files | \`.env.local\` |\n| Local database | \`postgres container mill-db\` |\n| Database URL variable | \`DATABASE_URL\` |\n| Health fixes | \`gh: fix-it gh\` \`claude: fix-it claude\` \`codex: fix-it codex\` \`database: fix-it database\` |\n`);
  const queue = (tickets, batch = null) => {
    const dir = batch ? join(queueDir, 'batches', batch) : queueDir;
    mkdirSync(dir, { recursive: true });
    mkdirSync(batch ? join(state, 'batches', batch) : state, { recursive: true });
    writeFileSync(join(dir, 'queue.json'), JSON.stringify({ version: 1, batch: batch ?? 'b1', supervised: true, tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, added_at: ago(9), ...v }])) }));
  };
  const run = (cmd = 'unblock-pass.mjs', ...args) => {
    const r = spawnSync(process.execPath, [join(HERE, '..', 'desk', 'bin', cmd), ...args], { cwd: join(T, 'repo'), encoding: 'utf8', env: { ...process.env, DESK_REPO_OVERRIDE: 'acme/mill' } });
    try { return JSON.parse(r.stdout); } catch { return { status: r.status, out: `${r.stdout}${r.stderr}` }; }
  };
  const step = () => run('unblock-pass.mjs', 'step');
  const ledger = () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const did = () => ledger().filter((e) => e.result).map((e) => `${e.result} ${e.root.replace(`:${SLUG}`, '')}`);
  const cleared = () => run('desk-q.mjs', '--json', 'unblock', SLUG).cleared;
  // The kept view goes too: against it, the next fixture's map would list this one's roots as gone.
  const reset = () => { for (const f of [file, join(state, 'health.json'), join(state, 'not-now.jsonl'), join(process.env.HOME, '.desk-autopilot', 'unblock', 'view.json')]) rmSync(f, { force: true }); rmSync(join(queueDir, 'batches'), { recursive: true, force: true }); };

  // A child done on an open PR, a ticket held behind it, and no merge driver.
  const stopped = { 'D-1': { state: 'done', result: { pr: 7 }, pr_status: { pr: 7, state: 'OPEN', head: 'abc', at: ago(2) } }, 'D-2': { state: 'parked', held_by: 'D-1', park: { question: 'held by orchestrator: blocked by D-1 — starts once their PRs merge', since: ago(2) } } };
  queue(stopped);
  row('report');
  const said = step();
  t('DS-1812 AC5 at report a stopped driver is only said: none is asked for, and no line has a result', [said.driver, said.lines?.[0]?.startsWith('would do: restart the merge driver standing'), did()], [undefined, true, []]);
  rmSync(file, { force: true });
  row('on');
  const asked = step();
  t('DS-1812 AC1 at on, with unmerged children and no live driver, the step asks for the driver', asked.driver, true);
  t('DS-1812 AC1 and the ledger records it, with what it holds', ledger().filter((e) => e.result).map((e) => [e.result, e.root, e.mode, e.frees.startable]), [['asked', `driver:${SLUG}:standing`, 'on', ['D-2']]]);
  t('DS-1812 AC3 a driver only asked for is not yet cleared', cleared(), []);
  // The driver the supervisor started, holding the repo's lock.
  const driver = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' }), lock = join(state, 'merge-driver', 'repo.lock.d');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'pid'), `${driver.pid}\n`);
  t('DS-1812 AC1 once it runs, the next step asks for none', step().driver, undefined);
  t('DS-1812 AC3 and the next map lists it as already cleared, with what it freed', cleared().map((c) => [c.kind, c.frees, c.freed.startable]), [['driver', 1, ['D-2']]]);
  t('DS-1812 AC3 the map\'s lines say so too', unblockLines(run('desk-q.mjs', '--json', 'unblock', SLUG)).slice(-2).map((l) => l.replace(/^\S+ \S+ UTC/, '<time>')), ['Already cleared by desk in the last 7 days:', '<time> restart the merge driver standing (the merge driver is running): freed 1 (D-2)']);
  step();
  t('DS-1812 a driver cleared once is recorded once', did(), ['asked driver:standing', 'cleared driver:standing']);
  driver.kill('SIGKILL');
  rmSync(lock, { recursive: true });
  step(); step();
  const third = step();
  t('DS-1812 AC1 a driver that does not come up is asked for and recorded on every tick', [did().filter((x) => x === 'asked driver:standing').length, third.driver], [4, true]);

  // With no ticket behind the PR, the map has no root for its driver.
  reset();
  queue({ 'D-1': stopped['D-1'] });
  t('DS-1812 AC1 a stopped driver no ticket waits on is asked for and recorded too', [step().driver, did()], [true, ['asked driver:standing']]);

  // The batch's last pass found it idle, having read that PR merged, which the queue does not record yet.
  const { batchFingerprint } = await import('../desk/bin/batches.mjs');
  const sup = join(state, 'supervisor.json');
  const restIdle = () => writeFileSync(sup, JSON.stringify({ idle: batchFingerprint(JSON.parse(readFileSync(join(queueDir, 'queue.json'), 'utf8'))) }));
  reset();
  restIdle();
  t('DS-1812 AC1 no driver is asked for, or recorded, for a batch its last pass found idle', [step().driver, did()], [undefined, []]);
  rmSync(sup);
  t('DS-1812 AC1 nor for one this round\'s pass found idle and has not recorded', [run('unblock-pass.mjs', 'step', '--idle=standing').driver, did()], [undefined, []]);
  t('DS-1812 AC1 another batch being idle changes nothing', run('unblock-pass.mjs', 'step', '--busy', '--idle=B-7').driver, true);
  reset();
  queue(stopped);
  restIdle();
  t('DS-1812 AC1 nor where the map still has a ticket waiting on that driver', [step().driver, did()], [undefined, []]);
  rmSync(sup);

  // The supervisor starts the driver, whether or not the step asked for it.
  const starting = (...args) => run('unblock-pass.mjs', 'starting', `--since=${ago(0)}`, ...args);
  reset();
  row('report');
  t('DS-1812 AC5 at report a driver the supervisor starts is not recorded', [starting('--wanted=standing'), did()], [{ lines: [] }, []]);
  row('on');
  const begun = starting();
  t('DS-1812 AC1 a driver started with no step is recorded, with what waits on it', [begun.lines?.length, ledger().map((e) => [e.result, e.root, e.mode, e.frees.startable])], [1, [['asked', `driver:${SLUG}:standing`, 'on', ['D-2']]]]);
  reset();
  step();
  t('DS-1812 AC1 one the step asked for in the same round is recorded once', [starting().lines, did()], [[], ['asked driver:standing']]);
  t('DS-1812 AC1 and again when a later round starts it', [run('unblock-pass.mjs', 'starting', `--since=${new Date(Date.now() + 1).toISOString()}`).lines?.length, did().length], [1, 2]);
  // A pass asks for the driver where the queue has no ticket's unmerged PR yet.
  reset();
  queue({ 'D-3': { state: 'queued' } });
  t('DS-1812 AC1 a batch whose pass asked for the driver is recorded though none of its PRs is open', [starting().lines, starting('--wanted=standing').lines?.length, did()], [[], 1, ['asked driver:standing']]);
  // Another batch's queue cannot be read: the step does nothing, and the driver still starts for this one.
  reset();
  queue(stopped);
  queue({}, 'B-8');
  writeFileSync(join(queueDir, 'batches', 'B-8', 'queue.json'), '{ not json');
  t('DS-1812 AC1 a queue that cannot be read keeps no other batch\'s start out of the ledger', [step().driver, did(), starting().lines?.length, did()], [undefined, [], 1, ['asked driver:standing']]);
  reset();
  restIdle();
  t('DS-1812 AC1 a start for another batch records none for an idle one', [starting('--wanted=B-7').lines, did()], [[], []]);
  rmSync(sup);
  t('DS-1812 a start with no round time is a usage error', run('unblock-pass.mjs', 'starting').status, 2);

  // A check whose fix a pass has run: health.mjs keeps the run while the streak lasts.
  reset();
  queue({ 'H-1': { state: 'queued' } });
  const health = (rec, dir = state) => writeFileSync(join(dir, 'health.json'), JSON.stringify({ at: ago(0), results: {}, failing: [], holding: [], since: {}, ...rec }));
  const fixed = { since: ago(1), at: ago(0), command: 'fix-it database', ok: true, passed: true, tried: 'desk ran its fix, and the check passed' };
  health({ fix_runs: { database: fixed } });
  step(); step();
  t('DS-1812 AC2 a fix run is recorded once per failure streak', did(), ['cleared health:database']);
  t('DS-1812 AC3 with the ticket the failing check was holding', cleared().map((c) => [c.kind, c.freed.startable]), [['health', ['H-1']]]);
  health({ failing: ['database'], holding: ['database'], since: { database: ago(0.5) }, fix_runs: { database: { ...fixed, since: ago(0.5), passed: false } } });
  step(); step();
  t('DS-1812 AC2 a new streak is a new line, and a fix that failed is not listed as cleared', [did(), cleared().length], [['cleared health:database', 'failed health:database'], 1]);

  // Another batch's pass ran the fix and started a ticket, then this one's found the check passing.
  reset();
  const other = join(state, 'batches', 'B-9');
  queue({ 'H-2': { state: 'running', running_at: ago(0.45) }, 'H-3': { state: 'running', running_at: ago(2) } }, 'B-9');
  health({ at: ago(0.5), fix_runs: { database: { ...fixed, at: ago(0.5) } } }, other);
  health({ at: ago(0.4) });
  step(); step();
  t('DS-1812 AC3 a fix is recorded whichever batch\'s pass ran it, with the ticket that pass then started', [did(), cleared()[0]?.freed.startable], [['cleared health:database'], ['H-1', 'H-2']]);
  rmSync(join(other, 'health.json'));

  // No pass has read the checks for a while (a batch at rest): the step runs them, and so the fix, itself.
  const { tierOne } = await import('../desk/bin/unblock-acts.mjs');
  const { loadBatches } = await import('../desk/bin/wait-graph.mjs');
  const due = (at, more = {}) => {
    health({ at, failing: ['database'], holding: ['database'], since: { database: ago(3) }, ...more });
    return tierOne({ slug: SLUG, view: null, past: [], batches: loadBatches({ slugs: [SLUG] }).batches, fixes: [{ check: 'database', command: 'fix-it database' }], rows: { files: [] } }).todo.map((a) => a.entries.map((e) => `${e.root} ${e.frees.startable}`));
  };
  t('DS-1812 AC2 a failing check no pass has read for 15 minutes has its fix run by the step', due(ago(1)), [[`health:${SLUG}:database H-1`]]);
  t('DS-1812 AC2 not while passes still read it, nor where its fix has run this streak', [due(ago(0.1)), due(ago(1), { fix_runs: { database: { ...fixed, passed: false } } })], [[], []]);
  const failedThere = { failing: ['database'], holding: ['database'], since: { database: ago(3) }, fix_runs: { database: { ...fixed, since: ago(3), at: ago(2), passed: false } } };
  health({ at: ago(2), ...failedThere }, other);
  t('DS-1812 AC2 nor where another batch has run it this streak', due(ago(1)), []);

  // The same through the CLI, with every tool the checks call faked: each answers once its own fix has run,
  // and the container's restart, which health.mjs makes itself, brings nothing up.
  const fakes = join(T, 'fakes'), calls = join(T, 'fix.calls'), realPath = process.env.PATH, ALL = ['gh', 'claude', 'codex', 'database'];
  mkdirSync(fakes, { recursive: true });
  const fake = (name, body) => writeFileSync(join(fakes, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  for (const c of ['gh', 'claude', 'codex']) fake(c, `[ -f "${T}/up-${c}" ]`);
  fake('desk-jira', 'exit 0');
  fake('docker', `[ "$1" != exec ] || [ -f "${T}/up-database" ]`);
  fake('fix-it', `echo "$1" >> "${calls}"; touch "${T}/up-$1"`);
  Object.assign(process.env, { PATH: `${fakes}:${realPath}`, DESK_HEALTH_RETRY_MS: '0', DESK_FREE_DISK_GB: '500' });
  const fixes = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []);
  // Every check answers but `ids`, which no pass has read for an hour.
  const resting = (ids) => {
    for (const f of [file, calls]) rmSync(f, { force: true });
    for (const c of ALL) { if (ids.includes(c)) rmSync(join(T, `up-${c}`), { force: true }); else writeFileSync(join(T, `up-${c}`), ''); }
    health({ at: ago(1), failing: ids, holding: ids, since: Object.fromEntries(ids.map((c) => [c, ago(3)])) });
  };
  const hold = (dir) => writeFileSync(join(dir, 'orchestrator.lock'), JSON.stringify({ pid: process.pid, since: new Date().toISOString() }));
  const letGo = (dir) => rmSync(join(dir, 'orchestrator.lock'), { force: true });
  row('on');
  resting(['database']);
  const healthRun = (dir) => [process.execPath, ['--input-type=module', '-e', `const { health } = await import(${JSON.stringify(join(HERE, '..', 'desk', 'bin', 'health.mjs'))}); await health({ state: ${JSON.stringify(dir)}, slug: ${JSON.stringify(SLUG)} });`], { cwd: join(T, 'repo'), encoding: 'utf8', env: { ...process.env, DESK_REPO_OVERRIDE: 'acme/mill' } }];
  const runHealth = () => spawnSync(...healthRun(state));
  const ran = runHealth();
  t('DS-1812 AC2 a pass does not run again the fix another batch ran this streak, and keeps its run', [ran.status, fixes(), JSON.parse(readFileSync(join(state, 'health.json'), 'utf8')).fix_runs?.database?.at], [0, [], failedThere.fix_runs.database.at]);
  // The other batch saw it pass, then failed it itself with no fix run, while this one's record still holds
  // the old failed run, which the ledger has.
  resting(['database']);
  health({ at: ago(1), ...failedThere });
  step();
  health({ at: ago(0.4), failing: ['database'], holding: ['database'], since: { database: ago(0.4) }, ok_at: { database: ago(0.5) } }, other);
  const again = runHealth(), kept = JSON.parse(readFileSync(join(state, 'health.json'), 'utf8'));
  t('DS-1812 AC2 the check passing in any batch since ends the streak, so the next failure runs it', [again.status, fixes(), kept.ok_at.database >= kept.at], [0, ['database'], true]);
  step();
  t('DS-1812 AC3 and that run is a line of its own, not the old streak\'s', did(), ['failed health:database', 'cleared health:database']);
  // Two batches' passes at once, whose checks both fail before either's fix has run: the fix waits until both
  // have asked docker whether the database answers.
  const asks = join(T, 'asks'), recOf = (dir) => JSON.parse(readFileSync(join(dir, 'health.json'), 'utf8'));
  const both = async (clears) => {
    resting(['database']);
    for (const f of [asks, join(other, 'health.json')]) rmSync(f, { force: true });
    fake('docker', `[ "$1" != exec ] || { echo "$PPID" >> "${asks}"; [ -f "${T}/up-database" ]; }`);
    fake('fix-it', `echo "$1" >> "${calls}"; i=0\nwhile [ "$(sort -u "${asks}" | wc -l)" -lt 2 ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done\nsleep 0.5${clears ? `; touch "${T}/up-$1"` : ''}`);
    const codes = await Promise.all([state, other].map((dir) => new Promise((done) => {
      const [cmd, args, opts] = healthRun(dir);
      spawn(cmd, args, { ...opts, stdio: 'ignore' }).on('exit', done);
    })));
    return { codes, asked: new Set(readFileSync(asks, 'utf8').trim().split('\n')).size, recs: [state, other].map(recOf) };
  };
  const once = await both(true);
  t('DS-1812 AC2 two passes at once run a fix once, and the one that waited finds the check passing', [once.codes, once.asked, fixes(), once.recs.map((r) => r.holding), once.recs.filter((r) => r.fix_runs).length], [[0, 0], 2, ['database'], [[], []], 1]);
  const stuck = await both(false);
  t('DS-1812 AC2 nor twice where it does not clear the check, and both keep that one run', [stuck.codes, stuck.asked, fixes(), stuck.recs.map((r) => r.holding), new Set(stuck.recs.map((r) => r.fix_runs?.database?.at)).size], [[0, 0], 2, ['database'], [['database'], ['database']], 1]);
  // The other batch sees the check pass once this run's has begun, so this run checks again, and its fix clears
  // nothing: the next run is in the same streak.
  resting(['database']);
  const passes = join(T, 'passes.mjs'), seen = join(T, 'passed-there');
  writeFileSync(passes, `import { writeFileSync } from 'node:fs';\nconst at = new Date().toISOString();\nwriteFileSync(${JSON.stringify(join(other, 'health.json'))}, JSON.stringify({ at, results: {}, failing: [], holding: [], since: {}, ok_at: { database: at } }));\n`);
  rmSync(join(other, 'health.json'));
  fake('docker', `[ "$1" != exec ] || { [ -f "${seen}" ] || { touch "${seen}"; "${process.execPath}" "${passes}"; }; false; }`);
  fake('fix-it', `echo "$1" >> "${calls}"`);
  runHealth();
  const first = [fixes(), recOf(state).fix_runs?.database?.at > recOf(other).ok_at.database];
  runHealth();
  t('DS-1812 AC2 a fix run after another batch\'s pass is dated after it, so the next run of the streak runs none', [first, fixes()], [[['database'], true], ['database']]);
  // A check that answers a while after its run began has its pass dated then, so a fix that failed in between
  // is of the streak that pass ended.
  resting([]);
  fake('docker', '[ "$1" != exec ] || sleep 0.5');
  health({ at: ago(1), failing: ['database'], holding: ['database'], since: { database: ago(3) } });
  runHealth();
  t('DS-1812 AC2 a pass is dated when the check answered, not when its run began', Date.parse(recOf(state).ok_at.database) - Date.parse(recOf(state).at) >= 500, true);
  fake('docker', `[ "$1" != exec ] || [ -f "${T}/up-database" ]`);
  // The API takes one batch's real call, then refuses every one, though `claude auth status` passes. That
  // batch's own checks run on every pass, as its database is down, and rest on the call it kept.
  resting(['database']);
  const refuses = join(T, 'api-refuses'), realCalls = join(T, 'real.calls');
  fake('claude', `[ "$1" = -p ] || exit 0\necho call >> "${realCalls}"\n[ -f "${refuses}" ] && { echo '{"type":"result","is_error":true,"api_error_status":403,"result":"API Error: 403"}'; exit 1; }\necho '{"type":"result","subtype":"success","is_error":false,"result":"ok"}'`);
  fake('fix-it', `echo "$1" >> "${calls}"`);
  rmSync(join(other, 'health.json'), { force: true });
  runHealth();
  const callAt = recOf(state).calls?.claude?.at, claudeFixes = () => fixes().filter((c) => c === 'claude').length;
  writeFileSync(refuses, '');
  const runOther = () => spawnSync(...healthRun(other));
  runOther();
  const refusedOnce = [claudeFixes(), recOf(other).holding.includes('claude')];
  for (let i = 0; i < 3; i++) { runHealth(); runOther(); }
  t('DS-1812 AC2 a Claude pass resting on a kept call does not end another batch\'s streak, so the fix runs once', [refusedOnce, claudeFixes(), recOf(state).failing], [[1, true], 1, ['database']]);
  t('DS-1812 AC2 as that pass is dated when the API took the call', [callAt != null, recOf(state).ok_at.claude === callAt, recOf(state).calls.claude.at === callAt], [true, true, true]);
  // The kept call has aged out and a new one is taken: that ends the streak, and the next refusal is a new one.
  const aged = recOf(state);
  writeFileSync(join(state, 'health.json'), JSON.stringify({ ...aged, calls: { claude: { at: ago(0.5) } } }));
  rmSync(refuses);
  runHealth();
  writeFileSync(refuses, '');
  runOther();
  t('DS-1812 AC2 a new real call the API takes ends it, so the next refusal runs the fix', [recOf(state).ok_at.claude > callAt, claudeFixes()], [true, 2]);
  // A call that gets no answer passes the check, and says nothing of the refusal either.
  fake('claude', 'exit 0');
  writeFileSync(join(state, 'health.json'), JSON.stringify({ ...recOf(state), calls: {} }));
  const beforeNone = recOf(state).ok_at.claude;
  runHealth();
  t('DS-1812 AC2 a pass whose real call got no answer is not dated as one', [recOf(state).failing, recOf(state).ok_at.claude === beforeNone], [['database'], true]);
  fake('claude', `[ -f "${T}/up-claude" ]`);
  fake('fix-it', `echo "$1" >> "${calls}"; touch "${T}/up-$1"`);
  rmSync(join(queueDir, 'batches'), { recursive: true });
  row('report');
  resting(['database']);
  step();
  t('DS-1812 AC5 at report the fix is not run', [fixes(), did()], [[], []]);
  row('on');
  resting(['database']);
  hold(state);
  const waits = step();
  t('DS-1812 AC2 while a pass holds the batch its checks are left to it, and nothing is recorded', [fixes(), did(), waits.lines?.includes('1 more repair(s) wait for the next tick')], [[], [], true]);
  letGo(state);
  step(); step();
  t('DS-1812 AC2 at on it is run once, the check passes, and the ticket it held is freed', [fixes(), did(), cleared()[0]?.freed.startable], [['database'], ['cleared health:database'], ['H-1']]);
  t('DS-1812 AC2 and the ledger names the command it ran', ledger().find((e) => e.result)?.detail.includes('(fix-it database), and the check passed'), true);
  resting(ALL);
  const three = step();
  t('DS-1812 AC4 with 4 fixes due, one step runs 3', [fixes(), did().length, three.lines?.includes('1 more repair(s) wait for the next tick')], [['gh', 'claude', 'codex'], 3, true]);
  t('DS-1812 AC3 a root the step\'s own new map had is listed once, whoever saw it go', cleared().map((c) => c.id.replace(`:${SLUG}`, '')).sort(), ['health:claude', 'health:codex', 'health:gh']);
  health({ ...JSON.parse(readFileSync(join(state, 'health.json'), 'utf8')), at: ago(1) });
  step();
  t('DS-1812 AC4 and the fourth runs once the checks are next due', [fixes(), did().at(-1)], [ALL, 'cleared health:database']);
  process.env.PATH = realPath;

  // A register with a duplicate, in four batches at once.
  reset();
  const twice = (dir) => writeFileSync(join(dir, 'not-now.jsonl'), [30, 20].map((h) => `${JSON.stringify(putOffEntry({ question: 'which?', ticket: 'P-1', at: ago(h) }))}\n`).join(''));
  const dirs = [state, ...['B-1', 'B-2', 'B-3'].map((b) => { queue({ [`${b}0`]: { state: 'queued' } }, b); return join(state, 'batches', b); })];
  queue({ 'P-1': { state: 'parked', park: { question: 'which?', since: ago(30) } } });
  for (const d of dirs) twice(d);
  const lines = () => dirs.map((d) => readFileSync(join(d, 'not-now.jsonl'), 'utf8').trim().split('\n').filter((l) => !JSON.parse(l).migrated).length);
  row('report');
  const report = step();
  t('DS-1812 AC5 at report every repair is said and no register is changed', [report.lines?.filter((l) => l.startsWith('would do: merge the duplicate lines')).length, lines(), did()], [4, [2, 2, 2, 2], []]);
  row('on');
  const capped = step();
  t('DS-1812 AC4 with 4 repairs to make, 3 are made', [did().length, lines().filter((n) => n === 1).length, capped.lines?.includes('1 more repair(s) wait for the next tick')], [3, 3, true]);
  step(); step();
  t('DS-1812 AC4 the next tick makes the fourth, and none is made or recorded twice', [did().length, lines()], [4, [1, 1, 1, 1]]);

  // What a pass's own repairs did counts towards the 3.
  const act = (n) => ({ entries: [{ root: `r${n}` }], run: (es) => es.map((e) => ({ ...e, result: 'cleared' })) });
  const took = await takeActs({ records: [{ root: 'done' }], todo: [1, 2, 3].map(act) });
  t('DS-1812 AC4 a repair already made this tick is one of the 3', [MAX_ACTS, took.entries.map((e) => e.root), took.left], [3, ['done', 'r1', 'r2'], 1]);
  const full = await takeActs({ records: ['a', 'b', 'c'].map((root) => ({ root })), todo: [{ ...act(0), driver: true }, act(1)] });
  t('DS-1812 AC4 with 3 already made the merge driver waits for the next tick too', [full.driver, full.entries.map((e) => e.root), full.left], [false, ['a', 'b', 'c'], 2]);
  const second = await takeActs({ records: [], todo: [{ ...act(0), driver: true }, ...[1, 2, 3].map(act)] });
  t('DS-1812 AC4 the merge driver is the first of the 3', [second.driver, second.entries.map((e) => e.root), second.left], [true, ['r0', 'r1', 'r2'], 1]);

  // The step and the supervisor's own driver start, in one tick: 3 between them.
  const inTick = (id, cmd, ...args) => run('unblock-pass.mjs', cmd, ...(cmd === 'starting' ? [`--since=${ago(0)}`] : []), `--tick=${id}`, ...args);
  const ofTick = (id) => ledger().filter((e) => e.result && e.tick === id).map((e) => `${e.result} ${e.root.replace(`:${SLUG}`, '')}`);
  const again4 = () => { rmSync(file, { force: true }); for (const d of dirs) twice(d); };
  again4();
  const firstTick = inTick('t1', 'step', '--wanted=standing');
  t('DS-1812 AC4 a driver the supervisor wants is the first of the step\'s 3', [firstTick.driver, ofTick('t1').length, ofTick('t1')[0], firstTick.lines?.at(-1)], [true, 3, 'asked driver:standing', '2 more repair(s) wait for the next tick']);
  t('DS-1812 AC4 and its start in that tick is neither held nor a fourth line', [inTick('t1', 'starting', '--wanted=standing'), ofTick('t1').length], [{ lines: [] }, 3]);
  again4();
  inTick('t2', 'step');
  const heldStart = inTick('t2', 'starting', '--wanted=standing');
  t('DS-1812 AC4 a start the step did not know of waits where the step made 3 repairs', [ofTick('t2').length, heldStart.hold, heldStart.lines?.length], [3, true, 1]);
  t('DS-1812 AC4 and the next tick may make it', [inTick('t3', 'starting', '--wanted=standing').hold, ofTick('t3')], [undefined, ['asked driver:standing']]);
  t('DS-1812 AC4 a start made earlier in a tick counts towards its step\'s 3', [inTick('t4', 'starting', '--wanted=standing').hold, (again4(), inTick('t4', 'starting', '--wanted=standing'), inTick('t4', 'step'), ofTick('t4').length)], [undefined, 3]);
  row('report');
  again4();
  t('DS-1812 AC5 at report a start is never held, and the step says nothing of a driver only the supervisor wants', [inTick('t5', 'starting', '--wanted=standing'), inTick('t5', 'step', '--wanted=standing').lines?.some((l) => l.includes('merge driver'))], [{ lines: [] }, false]);
  row('on');
  const threw = await takeActs({ records: [], todo: [{ entries: [{ root: 'r' }], run: () => { throw new Error('disk full'); } }] });
  t('DS-1812 a repair that throws is recorded as failed', threw.entries, [{ root: 'r', result: 'failed', detail: 'disk full' }]);

  // A worktree's env file from before placeholders were kept.
  reset();
  const wt = join(trees, 'E-1'), busyWt = join(trees, 'E-2'), left = '# APP_API_KEY left out by desk: workers hold no keys\n# REAL_API_KEY left out by desk: workers hold no keys\nMODE=dev\n';
  for (const d of [wt, busyWt]) { mkdirSync(d, { recursive: true }); writeFileSync(join(d, '.env.local'), left); }
  writeFileSync(join(main, '.env.local'), `APP_API_KEY=dummy\nREAL_API_KEY=${'a1b2c3d4'.repeat(4)}\nMODE=live\n`);
  queue({ 'E-1': { state: 'parked', worktree: wt, park: { question: 'which?', since: ago(1) } }, 'E-2': { state: 'running', worktree: busyWt } });
  const env = (d) => readFileSync(join(d, '.env.local'), 'utf8');
  row('report');
  step();
  t('DS-1812 AC5 at report the env file is left as it is', env(wt), left);
  row('on');
  hold(state);
  step();
  t('DS-1812 while a pass holds the batch, which may start a worker there, it is left as it is', [env(wt), did()], [left, []]);
  letGo(state);
  // A worker started there between the look and the repair.
  const looked = tierOne({ slug: SLUG, view: null, past: [], batches: loadBatches({ slugs: [SLUG] }).batches, fixes: [], rows: { files: ['.env.local'], main } });
  const waiting = readFileSync(join(queueDir, 'queue.json'), 'utf8');
  queue({ 'E-1': { state: 'running', worktree: wt } });
  t('DS-1812 a worktree whose ticket has started since is left alone', [looked.todo.length, (await takeActs(looked)).entries, env(wt)], [1, [], left]);
  writeFileSync(join(queueDir, 'queue.json'), waiting);
  step(); step();
  t('DS-1812 a waiting ticket\'s worktree gets its placeholder back, and never a key', env(wt), left.replace(/^# APP_API_KEY.*$/m, 'APP_API_KEY=dummy'));
  t('DS-1812 a worktree a worker runs in is left alone', env(busyWt), left);
  t('DS-1812 it is recorded once, naming the variable and not its value', ledger().filter((e) => e.result).map((e) => [e.key, e.detail]), [['E-1', 'put back APP_API_KEY in .env.local']]);
  row('off');
}

// ---- DS-1130: the one item pushed ----------------------------------------------------------------

const now = Date.parse('2026-11-30T12:00:00Z');
const H = 3600000;
const r = { slug: 'acme__widgets', word: 'widgets' };
const other = { slug: 'acme__other', word: 'other' };
// needs-you collect's items, in its order: production broken, then base sync, then most held behind.
const item = (key, behind, waited, at = r, need = `${key} asks which colour`) => ({ r: at, t: { key }, kind: 'parked', behind, since: now - waited, need });
const items = [item('Y-1', 5, 1 * H), item('O-1', 4, 3 * H, other), item('A-1', 3, 2 * H), item('B-1', 1, 30 * H)];

t('AC1 of this repo\'s items older than 2 hours, the one holding the most tickets is picked', pickUnblock(items, r.slug, now)?.t.key, 'A-1');
t('AC1 a production-broken item holding nothing loses to one holding more', pickUnblock([{ ...item('P-1', 0, 3 * H), broken: true }, item('M-1', 5, 3 * H)], r.slug, now)?.t.key, 'M-1');
t('AC1 on a tie, collect\'s order decides', pickUnblock([{ ...item('P-1', 2, 3 * H), broken: true }, item('M-1', 2, 9 * H)], r.slug, now)?.t.key, 'P-1');
const sync = { r, t: { key: 'base-sync' }, kind: 'base-sync', holdsAll: true, repoLevel: true, since: now - 3 * H, need: 'the base sync failed' };
t('AC1 a stuck base sync holds every ticket waiting to spawn, so it is picked', pickUnblock([item('M-1', 9, 3 * H), sync], r.slug, now)?.t.key, 'base-sync');
t('AC1 an item younger than 2 hours is never picked, however many wait behind it', pickUnblock([item('Y-1', 9, UNBLOCK_AFTER_MS - 1)], r.slug, now), null);
t('AC1 an item exactly 2 hours old is picked', pickUnblock([item('E-1', 0, UNBLOCK_AFTER_MS)], r.slug, now)?.t.key, 'E-1');
t('AC1 an item with no time it started waiting is never picked', pickUnblock([{ ...item('N-1', 2, 3 * H), since: null }], r.slug, now), null);
t('AC1 nothing old enough in this repo picks nothing', pickUnblock(items.slice(0, 2), r.slug, now), null);
const failed = (at) => ({ r, t: { key: 'F-1', state: 'failed', ...(at ? { failed: { why: 'x', at } } : {}) }, kind: 'stopped', behind: 2, since: now - 30 * H, need: 'F-1 failed' });
t('AC1 a failed ticket waits from its failure, not from when it was added', pickUnblock([failed(new Date(now - 60000).toISOString())], r.slug, now), null);
t('AC1 a ticket that failed 3 hours ago is picked', pickUnblock([failed(new Date(now - 3 * H).toISOString())], r.slug, now)?.t.key, 'F-1');
t('AC1 a failed ticket with no failure time recorded is never picked', pickUnblock([failed(null)], r.slug, now), null);
t('DS-1170 AC1 an item queued for an interactive session (a browser read) is never pushed, however long it waits',
  pickUnblock([{ ...item('Q-1', 9, 30 * H), queued: 'browser-read' }, item('M-1', 1, 3 * H)], r.slug, now)?.t.key, 'M-1');
t('DS-2001 AC1 nor is one a session can take: a stopped flow, or a check after merge',
  ['ask', 'follow'].map((kind) => pickUnblock([{ ...item('S-1', 9, 30 * H), kind, who: 'agent' }], r.slug, now)), [null, null]);

const p = unblockPush(items[2], now);
t('AC2 the push is keyed by the item and when its wait started', p.key, `unblock:widgets:A-1:parked:${now - 2 * H}`);
t('AC2 a new park on the same ticket is a new key', unblockPush({ ...items[2], since: now - 3 * H }, now).key === p.key, false);
t('AC1 the push names the item, how many wait behind it and how long it has waited', p.text, 'Nothing is running. Answer A-1 first (3 tickets held behind it, waiting 2 h): A-1 asks which colour');
t('AC1 one ticket behind is said in the singular', unblockPush(items[3], now).text.includes('(1 ticket held behind it, waiting 30 h)'), true);
t('AC1 an item nothing waits behind says so', unblockPush(item('Z-1', 0, 4 * H), now).text.includes('(no ticket held behind it, waiting 4 h)'), true);
t('AC1 a repo-level item is not named as a ticket, and a base sync says it holds every spawn', unblockPush(sync, now).text, 'Nothing is running. Answer this first (every ticket waiting to spawn held behind it, waiting 3 h): the base sync failed');
const planFirst = { r, t: { key: 'plan-first' }, kind: 'plan-first', ticket: 'K-1', behind: 4, since: now - 3 * H, need: 'plan-first: K-1, K-2' };
t('AC1 an item carrying its ticket is named by that ticket, not by its key', unblockPush(planFirst, now).text.startsWith('Nothing is running. Answer K-1 first ('), true);
t('AC1 a failed ticket says how long since it failed', unblockPush(failed(new Date(now - 3 * H).toISOString()), now).text.includes('waiting 3 h'), true);
const long = unblockPush(item('L-1', 1, 3 * H, r, `x${'y'.repeat(400)}\nz`), now).text;
t('a long question is cut to fit a notification', long.endsWith('…') && long.length < 300, true);

console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
