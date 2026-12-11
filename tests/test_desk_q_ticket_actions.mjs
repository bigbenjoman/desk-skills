// suite: desk-q acts on a ticket (r requeue, p park, u resume, x drop, m move to a batch, e set a field, i admit)
// layer: L2
// desk-q's interactive screen, in process, against fixed queues under a throwaway HOME, DESK_HOME and
// DESK_CONFIG_ROOT. requeue, park, release, drop and set run the real queue.mjs on those queues; a move's
// transfer (which reads GitHub) and an admit's intake.mjs (which triages with a model) are stubs that
// record their arguments and the checkout they were run in.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
  return ok;
};

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-q-acts-');
const H = join(T, 'home');
const env = { HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), DESK_PLATFORM: 'none',
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_SKILLS_DIR: join(T, 'skills'), NO_COLOR: '1' };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH', 'DESK_QUEUE',
  'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'DESK_SUBSCRIPTION', 'COLORFGBG', 'COLORTERM', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_AUTOPILOT_WORKER', 'AUTOPILOT_MIN_AVAIL_GB',
  'DESK_ASK_BY', 'CLAUDE_CODE_SESSION_ID']) delete process.env[k];
Object.assign(process.env, env);
for (const d of [env.DESK_LOCK_DIR, env.DESK_USAGE_DIR, join(H, '.claude')]) mkdirSync(d, { recursive: true });
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `2 / 7` | x |\n');

const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const HOUR = 3_600_000;

// One repo, `act`, with a checkout, its standing batch and a named batch `epx`.
const slug = 'acme__act';
const root = join(T, 'checkout');
mkdirSync(root, { recursive: true });
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
  `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root}\` |\n\n`
  + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3300` |\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n');
const qp = join(env.DESK_HOME, 'repos', slug, 'queue.json');
const epxQ = join(env.DESK_HOME, 'repos', slug, 'batches', 'epx', 'queue.json');
const state = join(H, '.desk-autopilot', slug);
const epxState = join(state, 'batches', 'epx');
const capacity = (from) => ({ question: 'held for capacity: the review queue is full', since: iso(NOW - HOUR), kind: 'capacity', held_for: 'the review queue is full', from });
function seed() {
  mkdirSync(dirname(qp), { recursive: true });
  mkdirSync(dirname(epxQ), { recursive: true });
  writeFileSync(qp, JSON.stringify({ version: 1, batch: 'act', concurrency: 2, tickets: {
    'A-1': { key: 'A-1', state: 'parked', park: { question: 'which copy, A or B?', since: iso(NOW - HOUR) } },
    'A-2': { key: 'A-2', state: 'triaged' },
    'A-3': { key: 'A-3', state: 'parked', park: capacity('triaged') },
    'A-4': { key: 'A-4', state: 'failed', lane: 'A' },
    'A-5': { key: 'A-5', state: 'triaged' },
  } }));
  writeFileSync(epxQ, JSON.stringify({ version: 1, batch: 'epx', concurrency: 1, tickets: { 'E-1': { key: 'E-1', state: 'triaged' } } }));
  for (const [s, keys] of [[state, ['A-1', 'A-2', 'A-3', 'A-4', 'A-5']], [epxState, ['E-1']]]) {
    for (const d of ['triage', 'orchestrators', 'logs']) mkdirSync(join(s, d), { recursive: true });
    for (const k of keys) writeFileSync(join(s, 'triage', `${k}.json`), JSON.stringify({ ticket: k, summary: `${k} title`, size: 'M', lane: 'A', epic: null }));
  }
}
seed();
const ticketOf = (key, file = qp) => JSON.parse(readFileSync(file, 'utf8')).tickets[key] ?? null;

const Q = { ...(await import(join(BIN, 'desk-q.mjs'))), ...(await import(join(BIN, 'desk-q-ticket-acts.mjs'))), queueEnv: (await import(join(BIN, 'desk-q-model.mjs'))).queueEnv };
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const ESC = '\x1b', TAB = '\t', ENTER = '\r', BS = '\x7f';

// The real queue.mjs on batch `r`, as desk-q runs it, except transfer: that moves the ticket's record
// between the two queue files itself, as a transfer that GitHub let through would.
function queueStub(calls) {
  return (r, args, at, done) => {
    calls.push({ args, cwd: at?.cwd ?? null });
    if (args[0] === 'transfer') {
      const from = JSON.parse(readFileSync(r.queuePath, 'utf8')), to = JSON.parse(readFileSync(epxQ, 'utf8'));
      to.tickets[args[1]] = { ...from.tickets[args[1]] };
      delete from.tickets[args[1]];
      writeFileSync(r.queuePath, JSON.stringify(from));
      writeFileSync(epxQ, JSON.stringify(to));
      return setImmediate(() => done({ code: 0, out: `${args[1]} moved to batch epx\n`, err: '' }));
    }
    const res = spawnSync(process.execPath, [join(BIN, 'queue.mjs'), ...args], { encoding: 'utf8', env: Q.queueEnv(r, at), cwd: at?.cwd });
    setImmediate(() => done({ code: res.status, out: res.stdout, err: res.stderr }));
  };
}

function screen(start, { admitLines = [], admitCode = 0, queueWith = null } = {}) {
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns: 200, rows: 60, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  const calls = [], admits = [];
  const admitWith = (args, at, onLine, done) => {
    admits.push({ args, cwd: at.cwd, pins: [at.env.DESK_QUEUE, at.env.DESK_AUTOPILOT_STATE, at.env.DESK_BATCH ?? null] });
    setImmediate(() => { for (const l of admitLines) onLine(l); done({ code: admitCode, out: admitLines.join('\n'), err: '' }); });
  };
  const ui = Q.interactive({ input, output, start, exit() {}, refreshMs: 600000, clock: () => NOW, probeMs: 600000,
    probeWith: async () => ({ ran: false }), loginsWith: (args, done) => setImmediate(() => done({ code: 0, out: '{"logins":[]}', err: '' })),
    queueWith: queueWith ?? queueStub(calls), admitWith });
  const frame = () => plain(output.buf.split('\x1b[H').at(-1)).split('\r\n');
  const type = async (...keys) => { for (const k of keys) { input.write(k); await sleep(k === ESC ? 600 : 60); } };
  return { ui, calls, admits, frame, type, last: () => frame().filter((l) => l.trim()).at(-1) ?? '', text: () => frame().join('\n') };
}
const ticket = (key, s = slug) => ({ kind: 'ticket', slug: s, key });

// ---- the pieces, alone ----
t('resume releases a capacity hold', Q.resumeArgs({ key: 'A-3', state: 'parked', park: capacity('triaged') }), ['release', 'A-3']);
t('resume requeues a park', Q.resumeArgs({ key: 'A-1', state: 'parked', park: { question: 'q?' } }), ['requeue', 'A-1']);
let why = null;
try { Q.resumeArgs({ key: 'A-2', state: 'triaged' }); } catch (e) { why = e.message; }
t('resume refuses a ticket neither parked nor held', why, 'A-2 is triaged, neither parked nor held, so there is nothing to resume. Nothing changed.');
t('a set takes a field and its value', Q.setPair(' priority = 1 '), 'priority=1');
t('a set takes a path under a field', Q.setPair('levers.values.worker-model=opus'), 'levers.values.worker-model=opus');
for (const bad of ['state=done', 'result.pr=4', 'priority', '=1']) {
  let e = null;
  try { Q.setPair(bad); } catch (x) { e = x instanceof Q.Usage; }
  t(`a set of "${bad}" is refused`, e, true);
}
t('admit takes keys by spaces or commas, to the front', Q.admitArgs('A-9, A-10  A-11', { batch: null }, true), ['admit', 'A-9', 'A-10', 'A-11', '--front']);
t('admit into a named batch names it', Q.admitArgs('A-9', { batch: 'epx' }), ['admit', 'A-9', '--into', 'epx']);
let none = null;
try { Q.admitArgs('  ', { batch: null }); } catch (e) { none = e.message; }
t('admit with no key runs nothing', none, 'Type one or more ticket keys to admit. Nothing ran.');
{
  const r = { id: slug, slug }, others = [r, { id: `${slug}:epx`, slug, batch: 'epx', q: { tickets: { 'E-1': { state: 'triaged' } } } },
    { id: `${slug}:old`, slug, batch: 'old', q: { tickets: { 'O-1': { state: 'done' } } } }, { id: 'acme__other', slug: 'acme__other', q: { tickets: {} } }];
  t('a move goes to another batch of the repo, never one finished or another repo\'s', Q.moveTargetsOf(others, r), [{ id: `${slug}:epx`, to: 'epx', label: 'epx' }]);
  t('a named batch moves to the standing batch', Q.moveTargetsOf([{ id: slug, slug, batch: null, q: { tickets: {} } }, { id: `${slug}:epx`, slug, batch: 'epx' }], { id: `${slug}:epx`, slug }),
    [{ id: slug, to: 'standing', label: 'the standing batch' }]);
}

// ---- AC1: requeue, park, resume, drop and move, each read back ----
{
  const s = screen(ticket('A-4'));
  await s.type('r');
  t('AC1 r requeues the ticket with queue.mjs requeue', s.calls.map((c) => c.args), [['requeue', 'A-4']]);
  t('it is requeued in the queue', ticketOf('A-4').state, 'triaged');
  t('AC1 what requeue said shows, and its new state read back', ['A-4 requeued', 'A-4 is now ○ ready in act.'].every((l) => s.text().includes(l)), true);
  s.ui.finish(0);
}
{
  const s = screen(ticket('A-2'));
  await s.type('p');
  t('AC1 p opens a line for the question', s.last(), "A-2's question: _  enter park · esc cancel");
  await s.type(ENTER);
  t('an empty question parks nothing', s.calls, []);
  await s.type(...'which copy?', ENTER);
  t('the question is parked with queue.mjs park', s.calls.map((c) => c.args), [['park', 'A-2', 'which copy?']]);
  t('it is parked on that question', [ticketOf('A-2').state, ticketOf('A-2').park?.question], ['parked', 'which copy?']);
  t('the park is read back with its question', s.text().includes('which copy?.'), true);
  s.ui.finish(0);
}
seed();
{
  const s = screen(ticket('A-3'));
  await s.type('u');
  t('AC1 u on a capacity hold releases it', s.calls.map((c) => c.args), [['release', 'A-3']]);
  t('it is back to triaged', ticketOf('A-3').state, 'triaged');
  s.ui.finish(0);
}
{
  const s = screen(ticket('A-1'));
  await s.type('u');
  t('AC1 u on a park requeues it', s.calls.map((c) => c.args), [['requeue', 'A-1']]);
  s.ui.finish(0);
}
{
  const s = screen(ticket('A-5'));
  await s.type('u');
  t('u on a ticket neither parked nor held runs nothing, and says why', [s.calls, s.text().includes('nothing to resume')], [[], true]);
  s.ui.finish(0);
}
// AC4: drop asks once, naming the ticket.
{
  const s = screen(ticket('A-5'));
  await s.type('x');
  t('AC4 x asks first, naming the ticket and the action', s.last(), 'Drop A-5 from act?  y / n');
  await s.type('n');
  t('n drops nothing', [s.calls, ticketOf('A-5')?.state], [[], 'triaged']);
  await s.type('x', 'y');
  t('AC1 y drops it with queue.mjs drop', s.calls.map((c) => c.args), [['drop', 'A-5']]);
  t('it is out of the queue, and read back so', [ticketOf('A-5'), s.text().includes("A-5 is no longer in act's queue.")], [null, true]);
  s.ui.finish(0);
}
// AC1 and AC4: a move picks the batch, asks once, runs in the checkout, and follows the ticket there.
{
  const s = screen(ticket('A-2'));
  await s.type('m');
  t('AC1 m offers the other batches of the repo, numbered', s.last(), 'A-2: move to 1 epx  esc cancel');
  await s.type('1');
  t('AC4 the move asks once, naming the ticket and both batches', s.last(), 'Move A-2 from act to epx?  y / n');
  await s.type('y');
  t('it runs queue.mjs transfer in the repo\'s checkout', s.calls, [{ args: ['transfer', 'A-2', 'epx'], cwd: root }]);
  t('AC1 it is read back in the batch it moved to', s.text().includes('A-2 is now'), true);
  t('the ticket\'s screen follows it there', s.frame()[0].includes('act · epx'), true);
  s.ui.finish(0);
}
seed();
// AC3: a field set through queue.mjs set, the value read back.
{
  const s = screen(ticket('A-2'));
  await s.type('e');
  t('AC3 e offers the fields', s.last(), 'A-2: set which field? 1 levers · 2 priority · 3 notes  esc cancel');
  await s.type('2');
  t('the field picked opens its line', s.last(), 'set priority=_  enter set · esc cancel');
  await s.type('1', ENTER);
  t('AC3 it is set with queue.mjs set', s.calls.map((c) => c.args), [['set', 'A-2', 'priority=1']]);
  t('the queue holds it', ticketOf('A-2').priority, 1);
  t('AC3 the value is read back', s.text().includes("A-2's priority is now 1."), true);
  s.ui.finish(0);
}
{
  const s = screen(ticket('A-2'));
  await s.type('e', '3', ...Array(6).fill(BS), ...'state=done', ENTER);
  t('a field outside levers, priority and notes is refused, and nothing runs', [s.calls, s.text().includes('desk-q sets only levers, priority, notes, not state.')], [[], true]);
  t('the line stays open to fix', s.last(), 'set state=done_  enter set · esc cancel');
  await s.type(ESC);
  t('esc closes it', s.last().includes('set state=done'), false);
  s.ui.finish(0);
}
// On a repo's Queue, the selected ticket row is the one acted on.
{
  const s = screen({ kind: 'repo', slug });
  await s.type('x');
  t('on a Queue the selected ticket is the one named', /^Drop A-\d from act\? {2}y \/ n$/.test(s.last()), true);
  s.ui.finish(0);
}
// AC2: admit from the repo view, in the background, its progress and summary shown.
{
  const s = screen({ kind: 'repo', slug }, { admitLines: ['A-9: triaging', 'A-9: admitted, ready', 'admitted 1 of 1'] });
  await s.type('i');
  t('AC2 i opens a line for the keys', s.last(), 'admit: _  enter admit · tab to the front: off · esc cancel');
  await s.type(...'A-9', TAB);
  t('tab puts them at the front', s.last(), 'admit: A-9_  enter admit · tab to the front: on · esc cancel');
  // desk-q's own process pinned to another queue and batch: admit still acts on act's standing queue.
  Object.assign(process.env, { DESK_QUEUE: join(T, 'elsewhere', 'queue.json'), DESK_AUTOPILOT_STATE: join(T, 'elsewhere'), DESK_BATCH: 'elsewhere' });
  await s.type(ENTER);
  for (const k of ['DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_BATCH']) delete process.env[k];
  t('AC2 intake.mjs admit runs in the repo\'s checkout, to the front, on its standing queue and state',
    s.admits, [{ args: ['admit', 'A-9', '--front'], cwd: root, pins: [qp, state, null] }]);
  t('AC2 its progress lines and summary show', ['A-9: triaging', 'A-9: admitted, ready', 'admitted 1 of 1', 'Admitted: act'].every((l) => s.text().includes(l)), true);
  s.ui.finish(0);
}
// Admitting from a named batch's Queue names it with --into, on the repo's standing queue as /desk-admit does.
{
  const s = screen({ kind: 'repo', slug: `${slug}:epx` });
  await s.type('i', ...'E-9', ENTER);
  t('admit from a named batch runs --into it', s.admits, [{ args: ['admit', 'E-9', '--into', 'epx'], cwd: root, pins: [qp, state, null] }]);
  s.ui.finish(0);
}
{
  const s = screen(ticket('A-2'));
  await s.type('i');
  t('i admits only from a repo\'s Queue', s.text().includes('admit: _'), false);
  s.ui.finish(0);
}
// One ticket action at a time: i while a queue.mjs command still runs opens no admit line over it.
{
  const held = [];
  const s = screen({ kind: 'repo', slug }, { queueWith: (r, args, at, done) => held.push({ args, done }) });
  await s.type('r', 'i');
  t('i while a ticket action runs says what is running, and opens no admit line',
    [/^Still running requeue on A-\d\.$/m.test(s.text()), s.text().includes('admit: _')], [true, false]);
  held[0].done({ code: 0, out: '', err: '' });
  await s.type('i');
  t('once it ends, i opens the admit line', s.last(), 'admit: _  enter admit · tab to the front: off · esc cancel');
  s.ui.finish(0);
}

console.log(fails ? `${fails} FAILED` : 'all desk-q ticket action checks passed');
process.exit(fails ? 1 : 0);
