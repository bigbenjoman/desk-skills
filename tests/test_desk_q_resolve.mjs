// suite: desk-q resolves a needs-you item (n, the options strip, the answer line, :resolve, desk-q resolve)
// layer: L1
// desk-q's interactive screen, in process, against a fixed queue under a throwaway HOME, DESK_HOME and
// DESK_CONFIG_ROOT. needs-you.mjs is a stub that returns a fixed `list --json` and records each call, so
// each option kind is checked against the exact needs-you.mjs record arguments /desk-needs-you runs;
// one case runs the real needs-you.mjs list and record end to end.
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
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
const T = scratch('desk-q-resolve-');
const H = join(T, 'home');
const env = { HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), DESK_PLATFORM: 'none',
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_SKILLS_DIR: join(T, 'skills'), NO_COLOR: '1' };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH', 'DESK_QUEUE',
  'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'DESK_SUBSCRIPTION', 'COLORFGBG', 'COLORTERM', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_AUTOPILOT_WORKER', 'AUTOPILOT_MIN_AVAIL_GB',
  'DESK_ASK_BY', 'CLAUDE_CODE_SESSION_ID']) delete process.env[k];
Object.assign(process.env, env);
for (const d of [env.DESK_LOCK_DIR, env.DESK_USAGE_DIR, join(H, '.claude'), join(env.DESK_HOME, 'bin')]) mkdirSync(d, { recursive: true });
// needs-you.mjs runs answer.mjs and its other scripts from DESK_HOME/bin, as an install has them.
for (const f of readdirSync(BIN)) symlinkSync(join(BIN, f), join(env.DESK_HOME, 'bin', f));
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `2 / 7` | x |\n');

const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const HOUR = 3_600_000;

// One repo, `res`: a parked ticket, a triaged one, and a session's ask, so its Queue has a ticket row
// and an item row under Needs you.
const slug = 'acme__res';
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
  '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3300` |\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n');
const qp = join(env.DESK_HOME, 'repos', slug, 'queue.json');
mkdirSync(dirname(qp), { recursive: true });
writeFileSync(qp, JSON.stringify({ version: 1, batch: 'res', concurrency: 2, tickets: {
  'R-1': { key: 'R-1', state: 'parked', park: { question: 'which copy, A or B?', since: iso(NOW - HOUR) } },
  'R-2': { key: 'R-2', state: 'triaged' },
  'R-4': { key: 'R-4', state: 'failed' },
  'R-5': { key: 'R-5', state: 'done', result: { pr: 905 }, merged_at: iso(NOW - HOUR), pr_status: { pr: 905, state: 'MERGED', merged_at: iso(NOW - HOUR) },
    follow_on: [{ step: 'check `node desk/bin/totals.mjs` prints the totals', row: null }] },
} }));
const state = join(H, '.desk-autopilot', slug);
for (const d of ['triage', 'orchestrators', 'logs']) mkdirSync(join(state, d), { recursive: true });
for (const k of ['R-1', 'R-2', 'R-4', 'R-5']) writeFileSync(join(state, 'triage', `${k}.json`), JSON.stringify({ ticket: k, summary: `${k} title`, size: 'M', epic: null }));
writeFileSync(join(state, 'asks.json'), JSON.stringify({ next: 2, asks: [{ id: 1, text: 'sign in to the staging dashboard', at: iso(NOW - HOUR) }] }));

// What the stub's list --json gives: a parked question, a PR item, a triage question, an ask, and a
// park offering an override.
const act = (action, recommended = false) => ({ action, recommended, why: recommended ? 'because' : null, note: null });
const item = (key, kind, actions, question = `${key} needs you`) => ({ id: `res:${key}:${kind}`, kind, repo: 'res', batch: 'res', key, ticket: key.includes(':') ? null : key, question, actions });
const LIST = { v: 1, items: [
  item('R-1', 'parked', [act('resume', true), act('drop'), act('not-now'), act('override d-1')], 'which copy, A or B?'),
  item('R-2', 'pr', [act('fix', true), act('resume'), act('done'), act('not-now')]),
  item('R-3', 'triage', [act('answer', true), act('not-now')]),
  item('ask:1', 'ask', [act('done', true), act('not-now')]),
] };

const Q = await import(join(BIN, 'desk-q.mjs'));
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

// A screen on `start` whose needs-you.mjs is the stub: `calls` holds each run's arguments, `reply(args)`
// what a record run returns.
function screen(start, { reply = () => ({ code: 0, out: 'res R-1: recorded.\n', err: '' }), list = LIST } = {}) {
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  // Wide enough that a repo's keys are one line, where a narrower screen splits them into move and act lines.
  const output = { buf: '', columns: 200, rows: 60, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  const calls = [];
  const needsYouWith = (args, done) => {
    calls.push(args);
    setImmediate(() => done(args[0] === 'list' ? { code: 0, out: JSON.stringify(list), err: '' } : reply(args)));
  };
  const ui = Q.interactive({ input, output, start, exit() {}, refreshMs: 600000, clock: () => NOW, probeMs: 600000,
    probeWith: async () => ({ ran: false }), loginsWith: (args, done) => setImmediate(() => done({ code: 0, out: '{"logins":[]}', err: '' })), needsYouWith });
  const frame = () => plain(output.buf.split('\x1b[H').at(-1)).split('\r\n');
  // A lone esc is read as a key only once readline's escape timeout passes.
  const type = async (...keys) => { for (const k of keys) { input.write(k); await sleep(k === ESC ? 600 : 40); } };
  return { ui, calls, frame, type, last: () => frame().filter((l) => l.trim()).at(-1) ?? '', text: () => frame().join('\n') };
}
const ESC = '\x1b', TAB = '\t', ENTER = '\r', DOWN = '\x1b[B';
const ticket = (key) => ({ kind: 'ticket', slug, key });
const records = (calls) => calls.filter((c) => c[0] === 'record');

// An open question: n opens the answer line, and the answer is recorded as a resume.
{
  const s = screen(ticket('R-1'));
  await s.type('n');
  t('n reads the item\'s options from needs-you.mjs list --json, unsettled', s.calls[0], ['list', '--json', '--no-settle', 'res']);
  t('a parked question opens the answer line', s.last(), 'answer: _  enter record · tab options · esc cancel');
  t('its question shows above it', s.text().includes('R-1: which copy, A or B?'), true);
  await s.type(ENTER);
  t('enter on an empty answer records nothing', records(s.calls), []);
  t('and asks for the answer', s.text().includes('Type the answer first, or esc to cancel.'), true);
  await s.type(...'use B');
  t('the answer shows as it is typed', s.last(), 'answer: use B_  enter record · tab options · esc cancel');
  await s.type(ENTER);
  t('the free-text answer is recorded as needs-you.mjs record … resume', records(s.calls), [['record', 'res', 'R-1', 'resume', 'use B']]);
  t('record\'s line is the result shown', s.text().includes('res R-1: recorded.'), true);
  s.ui.finish(0);
}

// The options strip: tab from the answer line, then a digit picks an option with no text.
{
  const s = screen(ticket('R-1'));
  await s.type('n', TAB);
  t('tab opens the options strip, numbered as list gives them', s.last(), 'R-1: 1 resume (recommended) · 2 drop · 3 not-now · 4 override d-1  tab answer · esc cancel');
  await s.type('2');
  t('a picked option with no text is recorded at once', records(s.calls), [['record', 'res', 'R-1', 'drop']]);
  s.ui.finish(0);
}
{
  const s = screen(ticket('R-1'));
  await s.type('n', TAB, '3', ENTER);
  t('not-now is recorded as the skill records it', records(s.calls), [['record', 'res', 'R-1', 'not-now']]);
  s.ui.finish(0);
}
{
  const s = screen(ticket('R-1'));
  await s.type('n', TAB, '3', ...'Ben', ENTER);
  t('DS-1112 not-now takes who owns the put-off as its text', records(s.calls), [['record', 'res', 'R-1', 'not-now', 'Ben']]);
  s.ui.finish(0);
}
// An override names its decision id before the choice.
{
  const s = screen(ticket('R-1'));
  await s.type('n', TAB, '4');
  t('an option that records text opens a line named for it', s.last(), 'override: _  enter record · esc cancel');
  await s.type(...'keep A', ENTER);
  t('an override records its id, then the choice', records(s.calls), [['record', 'res', 'R-1', 'override', 'd-1', 'keep A']]);
  s.ui.finish(0);
}
// esc cancels and records nothing.
{
  const s = screen(ticket('R-1'));
  await s.type('n', TAB, ESC);
  t('esc closes the strip', !s.text().includes('tab answer') && s.text().includes('n resolve'), true);
  t('and records nothing', records(s.calls), []);
  s.ui.finish(0);
}
// r stays desk-q's restart key: it reads no options.
{
  const s = screen(ticket('R-1'));
  await s.type('r');
  t('r opens no options strip', s.calls, []);
  s.ui.finish(0);
}

// An item that is not a question opens the strip first; its resume takes an instruction.
{
  const s = screen(ticket('R-2'));
  await s.type('n');
  t('a PR item opens the options strip', s.last(), 'R-2: 1 fix (recommended) · 2 resume · 3 done · 4 not-now  esc cancel');
  await s.type('2');
  t('resume on it opens its text line', s.last(), 'resume: _  enter record · esc cancel');
  await s.type(...'rebase it', ENTER);
  t('and records the instruction', records(s.calls), [['record', 'res', 'R-2', 'resume', 'rebase it']]);
  s.ui.finish(0);
}
{
  const s = screen(ticket('R-2'));
  await s.type('n', '1');
  t('fix is recorded at once', records(s.calls), [['record', 'res', 'R-2', 'fix']]);
  s.ui.finish(0);
}
// A triage question offers no resume, so its answer is recorded as an answer.
{
  const s = screen(ticket('R-3'));
  await s.type('n', ...'yes, ship it', ENTER);
  t('a triage question is recorded as needs-you.mjs record … answer', records(s.calls), [['record', 'res', 'R-3', 'answer', 'yes, ship it']]);
  s.ui.finish(0);
}

// A Needs you row that is no ticket (a session's ask) is selectable on the Queue and resolves by its key.
{
  const s = screen({ kind: 'repo', slug });
  await s.type('1');
  t('the ask is a row under Needs you', s.frame().some((l) => /\bask:1\b/.test(l)), true);
  for (let i = 0; i < 4 && !s.frame().some((l) => l.startsWith('›') && l.includes('ask:1')); i++) await s.type(DOWN);
  t('the selection reaches it', s.frame().some((l) => l.startsWith('›') && l.includes('ask:1')), true);
  await s.type('n');
  t('n on it lists the repo by its batch name', s.calls[0], ['list', '--json', '--no-settle', 'res']);
  t('and opens its options', s.last(), 'ask:1: 1 done (recommended) · 2 not-now  esc cancel');
  await s.type('1');
  t('done on the ask is recorded by its key', records(s.calls), [['record', 'res', 'ask:1', 'done']]);
  s.ui.finish(0);
}
{
  const s = screen({ kind: 'repo', slug });
  await s.type('1');
  for (let i = 0; i < 4 && !s.frame().some((l) => l.startsWith('›') && l.includes('ask:1')); i++) await s.type(DOWN);
  await s.type('t');
  t('t on an item row moves nothing and says nothing about a ticket', s.text().includes('ask:1 is done'), false);
  s.ui.finish(0);
}
// enter on a Needs you row resolves it, as n does, and the key line says so first.
const selectRow = async (s, key) => {
  for (let i = 0; i < 8 && !s.frame().some((l) => l.startsWith('›') && l.includes(key)); i++) await s.type(DOWN);
};
const keyLine = (s) => s.frame().find((l) => /select/.test(l) && /q quit/.test(l)) ?? '';
{
  const s = screen({ kind: 'repo', slug });
  await s.type('1');
  await selectRow(s, 'R-1');
  t('AC4 a Needs you ticket selected leads the keys with enter resolve', keyLine(s).trim().startsWith('enter resolve · ↑↓ select'), true);
  await s.type(ENTER);
  t('AC1 enter on a parked ticket under Needs you reads its options', s.calls[0], ['list', '--json', '--no-settle', 'res']);
  t('and opens its answer line rather than the ticket', s.last(), 'answer: _  enter record · tab options · esc cancel');
  s.ui.finish(0);
}
{
  const s = screen({ kind: 'repo', slug });
  await s.type('1');
  await selectRow(s, 'ask:1');
  t('AC4 an item row selected leads the keys with enter resolve', keyLine(s).trim().startsWith('enter resolve'), true);
  await s.type(ENTER);
  t('AC1 enter on an item row opens its options', s.last(), 'ask:1: 1 done (recommended) · 2 not-now  esc cancel');
  s.ui.finish(0);
}
{
  const s = screen({ kind: 'repo', slug });
  await s.type('1');
  const y = s.frame().findIndex((l) => / R-1 /.test(l)) + 1;
  await s.type(`\x1b[<0;10;${y}M`);
  t('AC1 a click on a Needs you row opens its answer line', s.last(), 'answer: _  enter record · tab options · esc cancel');
  s.ui.finish(0);
}
{
  const s = screen({ kind: 'repo', slug });
  await s.type('1');
  await selectRow(s, 'R-2');
  t('a row not under Needs you keeps enter open', keyLine(s).trim().startsWith('↑↓ select · enter open'), true);
  s.ui.finish(0);
}
{
  const s = screen({ kind: 'repo', slug });
  await s.type('1');
  t('a check for a session is listed under For a session', s.frame().some((l) => /^ {2}For a session · 1$/.test(l)), true);
  for (let i = 0; i < 12 && !s.frame().some((l) => l.startsWith('›') && l.includes('▹ check')); i++) await s.type(DOWN);
  t('its row can be selected', s.frame().some((l) => l.startsWith('›') && l.includes('▹ check')), true);
  t('with its row selected the keys keep enter open', keyLine(s).trim().startsWith('↑↓ select · enter open'), true);
  await s.type(ENTER);
  t('and enter reads no options for it', s.calls, []);
  s.ui.finish(0);
}
{
  const s = screen({ kind: 'repo', slug });
  await s.type('1');
  await selectRow(s, 'R-4');
  t('AC4 a failed ticket, under Needs you too, leads the keys with enter resolve', keyLine(s).trim().startsWith('enter resolve'), true);
  await s.type(ENTER);
  t('and with no options listed for it, enter opens the ticket', s.text().includes('l log'), true);
  s.ui.finish(0);
}
{
  const s = screen({ kind: 'repo', slug }, { list: { v: 1, items: [] } });
  await s.type('1');
  await selectRow(s, 'R-1');
  await s.type(ENTER);
  t('enter on a Needs you ticket with no options opens the ticket', s.text().includes('l log'), true);
  s.ui.finish(0);
}

// A digit on the empty answer line picks the option it names; once the line holds text, it is typed.
{
  const s = screen(ticket('R-1'));
  await s.type('n', '2');
  t('AC2 a digit on the empty answer line picks that option', records(s.calls), [['record', 'res', 'R-1', 'drop']]);
  s.ui.finish(0);
}
{
  const s = screen(ticket('R-1'));
  await s.type('n', '4');
  t('AC2 an option that records text opens its own line', s.last(), 'override: _  enter record · esc cancel');
  s.ui.finish(0);
}
{
  const s = screen(ticket('R-1'));
  await s.type('n', '9');
  t('a digit naming no option is typed', s.last(), 'answer: 9_  enter record · tab options · esc cancel');
  s.ui.finish(0);
}
{
  const s = screen(ticket('R-1'));
  await s.type('n', ...'B', '2', ENTER);
  t('AC3 a digit after text goes into the answer', records(s.calls), [['record', 'res', 'R-1', 'resume', 'B2']]);
  s.ui.finish(0);
}

// A row that needs nothing has no options.
{
  const s = screen(ticket('R-2'), { list: { v: 1, items: [] } });
  await s.type('n');
  t('an item not on the list says so', s.text().includes('R-2 is not on the needs-you list, so it has no options to pick.'), true);
  t('and records nothing', records(s.calls), []);
  s.ui.finish(0);
}

// A choice ask's options are its numbered answers: a digit records the answer it names.
{
  const choice = item('ask:1', 'ask', [act('green', true), act('blue'), act('done'), act('not-now')], 'which colour?');
  const s = screen({ kind: 'repo', slug }, { list: { v: 1, items: [choice] } });
  await s.type('1');
  for (let i = 0; i < 4 && !s.frame().some((l) => l.startsWith('›') && l.includes('ask:1')); i++) await s.type(DOWN);
  await s.type('n');
  t('a choice ask\'s strip numbers its answers', s.last(), 'ask:1: 1 green (recommended) · 2 blue · 3 done · 4 not-now  esc cancel');
  await s.type('2');
  t('a digit records the answer it numbers', records(s.calls), [['record', 'res', 'ask:1', 'blue']]);
  s.ui.finish(0);
}
{
  const choice = item('ask:2', 'ask', [act('green', true), act('blue'), act('done'), act('not-now')], 'which colour?');
  const s = screen({ kind: 'repo', slug }, { list: { v: 1, items: [choice] } });
  await s.type(':', ...'resolve res ask:2 2', ENTER);
  t('a choice ask\'s numbered answer is recorded by its name', records(s.calls), [['record', 'res', 'ask:2', 'blue']]);
  s.ui.finish(0);
}

// A ticket's own item wins over a proposal:<KEY> naming it as its ticket, even listed first.
{
  const proposal = { ...item('proposal:R-1', 'proposal', [act('promote', true), act('reject'), act('not-now')]), ticket: 'R-1' };
  const s = screen(ticket('R-1'), { list: { v: 1, items: [proposal, ...LIST.items] } });
  await s.type('n');
  t('n on a ticket with a proposal opens its own question', s.last(), 'answer: _  enter record · tab options · esc cancel');
  await s.type(...'use B', ENTER);
  t('and records on the ticket, not the proposal', records(s.calls), [['record', 'res', 'R-1', 'resume', 'use B']]);
  s.ui.finish(0);
}

// What record said is shown whole: a refusal, and a live session's message.
{
  const s = screen(ticket('R-1'), { reply: () => ({ code: 11, out: 'res R-1: drop refused: its worktree holds unpushed work\n', err: '' }) });
  await s.type('n', TAB, '2');
  t('a refusal is shown', s.text().includes('res R-1: drop refused: its worktree holds unpushed work'), true);
  s.ui.finish(0);
}
{
  const s = screen(ticket('R-1'), { reply: () => ({ code: 0, out: 'res R-1: answered.\nMESSAGE res-orch: R-1 was answered; requeue it\n', err: '' }) });
  await s.type('n', ...'B', ENTER);
  t('a MESSAGE line says which session to send it to', s.text().includes('Send session res-orch this: R-1 was answered; requeue it'), true);
  s.ui.finish(0);
}

// :resolve <repo> <id> <option> [<text>]
{
  const s = screen({ kind: 'repo', slug });
  await s.type(':', ...'resolve res R-1 3', ENTER);
  t(':resolve by number records that option', records(s.calls), [['record', 'res', 'R-1', 'not-now']]);
  s.ui.finish(0);
}
{
  const s = screen({ kind: 'repo', slug });
  await s.type(':', ...'resolve res R-1 resume "use A"', ENTER);
  t(':resolve by name records its text, the quotes taken off', records(s.calls), [['record', 'res', 'R-1', 'resume', 'use A']]);
  s.ui.finish(0);
}
{
  const s = screen({ kind: 'repo', slug });
  await s.type(':', ...'resolve res R-2 resume', ENTER);
  t(':resolve naming an option that records text opens its line', s.last(), 'resume: _  enter record · esc cancel');
  s.ui.finish(0);
}
{
  const s = screen({ kind: 'repo', slug });
  await s.type(':', ...'resolve res R-1 9', ENTER);
  t(':resolve with an option the item lacks says which it has', s.text().includes('9 is not one of R-1\'s options: 1 resume (recommended) · 2 drop · 3 not-now · 4 override d-1.'), true);
  t('and records nothing', records(s.calls), []);
  s.ui.finish(0);
}
{
  const s = screen({ kind: 'repo', slug });
  await s.type(':', ...'resolve res R-9 drop', ENTER);
  t(':resolve on an item the list does not name goes to record by name', records(s.calls), [['record', 'res', 'R-9', 'drop']]);
  s.ui.finish(0);
}

// desk-q resolve typed in the shell.
{
  const calls = [];
  const needsYou = (args) => { calls.push(args); return args[0] === 'list' ? { code: 0, out: JSON.stringify(LIST), err: '' } : { code: 0, out: 'res R-1: put off.\n', err: '' }; };
  t('desk-q resolve prints what record said', Q.run(['resolve', 'res', 'R-1', 'not-now'], { needsYou }), 'res R-1: put off.');
  t('after listing the repo, then recording', calls, [['list', '--json', '--no-settle', 'res'], ['record', 'res', 'R-1', 'not-now']]);
  let said = '';
  try { Q.run(['resolve', 'res', 'R-1', 'resume'], { needsYou }); } catch (e) { said = e.message; }
  t('desk-q resolve without the text an option records says how to give it', said, 'resume records your text: desk-q resolve res R-1 resume "<text>".');
  try { Q.run(['resolve', 'res', 'R-1'], { needsYou }); } catch (e) { said = e.message; }
  t('desk-q resolve without an option says what it takes', said.startsWith('Which item, and which option?'), true);
  t('desk-q resolve is a command, not a screen', Q.isCommand(Q.target(Q.loadRepos(NOW), ['resolve', 'res', 'R-1', 'drop'])), true);
}

// The answer is the person's: the child never inherits a default's DESK_ASK_BY.
t('needs-you.mjs runs without DESK_ASK_BY', 'DESK_ASK_BY' in Q.needsYouEnv({ DESK_ASK_BY: 'default', HOME: H }), false);

// End to end: the real needs-you.mjs lists R-1, and not-now is recorded on it in the not-now register.
{
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns: 160, rows: 60, write(x) { this.buf += x; }, on() {}, removeListener() {} };
  const ui = Q.interactive({ input, output, start: { kind: 'repo', slug }, exit() {}, refreshMs: 600000, clock: () => NOW, probeMs: 600000,
    probeWith: async () => ({ ran: false }), loginsWith: (args, done) => setImmediate(() => done({ code: 0, out: '{"logins":[]}', err: '' })) });
  const text = () => plain(output.buf.split('\x1b[H').at(-1));
  input.write(':');
  for (const c of 'resolve res R-1 not-now') input.write(c);
  input.write(ENTER);
  for (let i = 0; i < 150 && !/put off/.test(text()) && !/refused|Could not/.test(text()); i++) await sleep(100);
  const ok = t('the real record puts R-1 off', /res R-1: put off/.test(text()), true);
  if (!ok) console.log(text());
  const register = join(state, 'not-now.jsonl');
  t('in the repo\'s not-now register', existsSync(register) && readFileSync(register, 'utf8').includes('R-1'), true);
  ui.finish(0);
}

// DS-1502 AC1: k on R-5's check after merge types the claim command after :, and the real needs-you.mjs
// claims it for the person named (no session of that id has a transcript here), read back on the screen.
{
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns: 200, rows: 60, write(x) { this.buf += x; }, on() {}, removeListener() {} };
  const ui = Q.interactive({ input, output, start: { kind: 'repo', slug }, exit() {}, refreshMs: 600000, clock: () => NOW, probeMs: 600000,
    probeWith: async () => ({ ran: false }), loginsWith: (args, done) => setImmediate(() => done({ code: 0, out: '{"logins":[]}', err: '' })) });
  const lines = () => plain(output.buf.split('\x1b[H').at(-1)).split('\r\n');
  const picked = () => lines().find((l) => l.startsWith('›')) ?? '';
  await sleep(50);
  input.write('k');
  await sleep(50);
  t('DS-1502 AC1 k off a check after merge says to select one', lines().some((l) => l.startsWith('Select a check after merge first')), true);
  for (let i = 0; i < 12 && !/▹ check/.test(picked()); i++) { input.write('\x1b[B'); await sleep(50); }
  input.write('k');
  await sleep(50);
  const typed = lines().find((l) => l.startsWith(':')) ?? '';
  t('DS-1502 AC1 k on it types the claim command after :', /^:res claim follow:R-5\S* $/.test(typed), true);
  for (const c of 'avi') input.write(c);
  input.write(ENTER);
  for (let i = 0; i < 150 && !/claimed for avi|refused|nothing was claimed/.test(lines().join('\n')); i++) await sleep(100);
  const said = lines().join('\n');
  if (!t('DS-1502 AC1 the real claim records it for avi and shows it read back',
    `${/res follow:R-5\S*: claimed for avi\./.test(said)} ${/Read back: follow:R-5\S* is checking \(avi\), claimed at \d\d:\d\d\./.test(said)}`, 'true true')) console.log(said);
  ui.finish(0);
}

// AC4: an answer desk-q records is the person's in the ask ledger, even where desk-q itself runs under a
// default's DESK_ASK_BY. R-4 is answered with the real needs-you.mjs, the ledger lever on.
{
  const { queueDifference } = await import(join(BIN, 'queue-ledger.mjs'));
  const { ledgerPaths } = await import(join(BIN, 'ticket-ledger.mjs'));
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `${readFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'), 'utf8')}| Phase 0 levers | \`none\` | \`ledger\` |\n`);
  const q = JSON.parse(readFileSync(qp, 'utf8'));
  const since = iso(NOW - 2 * HOUR);
  q.tickets['R-4'] = { key: 'R-4', state: 'parked', park: { kind: 'question', question: 'which tier?', since } };
  writeFileSync(qp, JSON.stringify(q));
  writeFileSync(join(state, 'triage', 'R-4.json'), JSON.stringify({ ticket: 'R-4', summary: 'R-4 title', size: 'M', epic: null }));
  queueDifference(qp, { seed: true });
  process.env.DESK_ASK_BY = 'default';
  let said = '';
  try { said = Q.run(['resolve', 'res', 'R-4', 'resume', 'the top tier']); } catch (e) { said = e.message; }
  delete process.env.DESK_ASK_BY;
  // The fixture's config names no §2 Primary repo root, so the requeue after the answer is refused, and
  // desk-q shows record's refusal whole; the answer itself is recorded.
  if (!t('desk-q resolve answers R-4 through the real record', /^res R-4: answer recorded/.test(said), true)) console.log(said);
  const f = ledgerPaths(dirname(qp)).events;
  const answered = (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
    .filter((e) => e.type === 'ask_answered' && e.key === 'R-4');
  t('AC4 the ledger logs the answer as the person\'s', answered.map((e) => [e.data.ask, e.data.by]), [[`R-4:${since}`, 'person']]);
  if (!answered.length) console.log(said);

  // A choice ask answered by its number through the real record is the person's choice.
  const asks = JSON.parse(readFileSync(join(state, 'asks.json'), 'utf8'));
  asks.asks.push({ id: asks.next, text: 'which colour?', options: ['blue', 'green'], recommended: 'green', at: iso(NOW - HOUR) });
  asks.next += 1;
  writeFileSync(join(state, 'asks.json'), JSON.stringify(asks));
  const id = asks.next - 1;
  process.env.DESK_ASK_BY = 'default';
  try { said = Q.run(['resolve', 'res', `ask:${id}`, '2']); } catch (e) { said = e.message; }
  delete process.env.DESK_ASK_BY;
  const chose = JSON.parse(readFileSync(join(state, 'asks.json'), 'utf8')).answered?.find((a) => a.id === id);
  if (!t('AC4 a choice ask\'s numbered answer is recorded as the person\'s choice', [chose?.chose, chose?.by], ['blue', 'person'])) console.log(said);
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
