// What the two desk-q interactive suites share, test_desk_q_interactive.mjs (part 1) and
// test_desk_q_interactive_part2.mjs (part 2): the check counter, the default seven-repo world and the
// screen's fixture world built over tests/desk_q_setup.mjs, desk/bin/desk-q.mjs imported in-process
// against it, the injected-key screen, and the fixtures both parts read. Importing it builds those
// worlds and points this process's env at the screen's; a helper only one part reads stays in that part.
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { BIN, NOW, minsAgo, put, world } from './desk_q_setup.mjs';

let fails = 0;
export const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
// The suite's last line and exit code.
export const finish = () => { console.log(fails ? `${fails} FAILED` : 'all desk-q checks passed'); process.exit(fails ? 1 : 0); };

// The default seven-repo world, as test_desk_q.mjs opens with, for the checks that read it
// (DS-186 AC11, DS-215 AC8, DS-701's command line), and part 1 its overview from the shell. They read
// nothing that suite's one-shot commands change on its world, so a fresh one here stands in for it.
export const W = world();

// ---- the interactive screen, driven in-process through an injected key stream and an 80-column
// output. desk-env reads HOME when it is first imported, so the module loads after the env is set.
const LONG ='Rebook the client automatically when the gap between two bookings is longer than the salon allows';
export const vpQueue = (first = {}) => ({ batch: 'vp', concurrency: 3, tickets: {
  ...first,
  'VPL-1': { state: 'running', stage: '4/9' },
  'VPL-2': { state: 'running', stage: '2/9' },
  'VPL-3': { state: 'parked', held_by: 'VPL-1', park: { question: 'held by orchestrator: blocked by VPL-1' } },
  'VPL-4': { state: 'triaged', open_questions: 0 },
  'VPL-0': { state: 'done', result: { pr: 10 } },
} });
export const I = world({ voicepa: { port: 3100, conc: '3 / 5', beat: 4, jira: 'acme.atlassian.net', queue: vpQueue(), triage: {
  'VPL-1': { summary: 'Running-late sheet' }, 'VPL-4': { summary: LONG },
  'VPL-3': { summary: 'Long gaps', files_in_scope: Array.from({ length: 30 }, (_, i) => `src/gap-${i}.ts`) },
} } });
Object.assign(process.env, I.env);
// A dark terminal theme without truecolor: COLORFGBG or COLORTERM from the shell running the suite
// would pick the light greys or the 24-bit colours.
delete process.env.COLORFGBG;
delete process.env.COLORTERM;
export const Q = await import(BIN);
// A string made safe for a RegExp.
export const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const { PassThrough } = await import('node:stream');
export const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
// SGR and cursor codes, and an OSC 8 hyperlink's opening and closing codes.
export const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\]8;;[^\x07]*\x07/g;

// `opts` is passed on to interactive (its `word`, `leversWith`, …).
export function screen(start, columns = 80, clock = Date.now, M = Q, opts = {}) {
  const input = new PassThrough();
  const modes = [];
  Object.assign(input, { isTTY: true, setRawMode: (b) => modes.push(b) });
  // `resize` holds the screen's resize listener, so a test can change `columns` and call it.
  const output = { buf: '', columns, rows: 24, write(s) { this.buf += s; }, on(e, f) { if (e === 'resize') this.resize = f; }, removeListener() {} };
  const codes = [], opened = [];
  const ui = M.interactive({ input, output, start, exit: (c) => codes.push(c), opener: (u) => opened.push(u), refreshMs: start?.refreshMs ?? 600000, clock, probeWith: async () => ({ ran: false }),
    loginsWith: (args, done) => setImmediate(() => done({ code: 0, out: '{"logins":[]}', err: '' })), ...opts });
  const frame = () => output.buf.split('\x1b[H').at(-1).replace(ANSI, '').split('\r\n');
  return {
    input, output, modes, codes, opened, ui, frame,
    // A lone Esc is only told apart from an escape sequence after readline's 500ms wait.
    press: async (s) => { input.write(s); await sleep(s === '\x1b' ? 600 : 20); },
    // The crumbs, less the time and the parked note that follow them.
    crumbs: () => frame()[0].split('    ')[0].replace(/ · \d\d:\d\d$/, ''),
    selected: () => frame().find((l) => l.startsWith('›')) ?? '',
    // The tab drawn in reverse video on the tab line, the view shown.
    tabOn: () => /\x1b\[7m([^\x1b]+)\x1b\[27m/.exec(output.buf.split('\x1b[H').at(-1).split('\r\n')[1] ?? '')?.[1] ?? null,
    // A left click at a 1-based column and row: the SGR press and release a terminal sends.
    click: async (x, y) => { input.write(`\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`); await sleep(20); },
  };
}
// The last frame's lines as drawn, less the erase-to-end-of-line each ends in.
export const lastFrame = (s) => s.output.buf.split('\x1b[H').at(-1).split('\r\n').map((l) => l.replace(/\x1b\[K$/, ''));

// ---- Fixtures both parts read.
// DS-163's fixed clock: Mon 19 Oct 2026 18:51, local time.
export const FIXED = new Date(2026, 9, 19, 18, 51).getTime();
export const HOUR = 3_600_000, DAY = 24 * HOUR;
// A repo with a ship history: `hours` per merged size M ticket, each merged an hour before the last.
// Its pass was a minute before the real clock, so it is live at FIXED too: a quiet batch is paused.
export function dated(name, port, { workers = 2, tickets, hours, at = FIXED, perms = null, supervised = false }) {
  const triage = Object.fromEntries(Object.keys(tickets).map((k) => [k, { summary: `${k} title`, size: 'M' }]));
  put(I.T, I.env, name, { port, conc: '2 / 3', beat: 1, perms, queue: { batch: name, concurrency: workers, ...(supervised ? { supervised } : {}), tickets }, triage });
  writeFileSync(join(I.env.HOME, '.desk-autopilot', `acme__${name}`, 'eta-history.jsonl'), hours.map((h, i) => {
    const merged = at - (i + 1) * HOUR;
    return `${JSON.stringify({ key: `H-${i}`, size: 'M', spawned_at: new Date(merged - h * HOUR).toISOString(), merged_at: new Date(merged).toISOString(), hours: h })}\n`;
  }).join(''));
}
export const ready = { state: 'triaged', open_questions: 0 };
// Times before NOW, and a passed check, as the pass records them.
export const ago194 = (m) => new Date(NOW - m * 60000).toISOString();
export const build = { name: 'build', status: 'completed', conclusion: 'success', started: ago194(20), completed: ago194(12), runner: true };
// A repo Queue's row by its TICKET cell.
export const fxRow = (ls, key) => ls.find((l) => new RegExp(`^ +(-|\\*?\\d+) {2}${key} `).test(l)) ?? '';
// One cell of a repo Queue row, trimmed, cut where the header puts its column: WAITING is there only
// while a row shows a time, and TICKET widens to the longest key, so no column has a fixed place.
export const QUEUE_COLS = ['TICKET', 'STATE', 'WAITING', 'WHAT IT NEEDS', 'STARTS', 'SHIPS', 'TITLE'];
export const queueHeadOf = (ls) => ls.find((l) => /TICKET +STATE /.test(l)) ?? '';
// `rowOf` finds the row: by default the one whose TICKET cell is exactly `key`.
export const cellOf = (ls, key, name, rowOf = fxRow) => {
  const h = queueHeadOf(ls);
  const cols = QUEUE_COLS.map((c) => [c, h.indexOf(c)]).filter(([, i]) => i >= 0);
  const at = cols.findIndex(([c]) => c === name);
  return at < 0 ? null : rowOf(ls, key).slice(cols[at][1], cols[at + 1]?.[1]).trim();
};
// A repo whose standing batch last passed a minute ago, held by `hold` (pass/report.mjs holdOf's shape)
// with no progress for 185 minutes (DS-1048), and a hold of a cause and scope (DS-1049).
export const put1048 = (name, port, hold) => put(I.T, I.env, name, { port, conc: '2 / 3', beat: 1, queue: { batch: name, concurrency: 2,
  pass: { at: minsAgo(1), by: 'session', held: `held: ${hold.cause}`, hold, errors: 0, progress_at: minsAgo(185) },
  tickets: { [`${name.toUpperCase()}-1`]: { state: 'triaged', open_questions: 0 } } } });
export const hold1049 = (cause, scope, more = {}) => ({ cause, scope, numbers: null, holders: [], tickets: [], action: null, ...more });
// A batch whose worker count is 0 (DS-1049 AC2's acta).
export const putActa = () => put1048('acta', 5930, hold1049('concurrency', 'batch', { numbers: { concurrency: 0 }, action: { text: 'raise it', cmd: `node ${I.env.HOME}/.claude/desk/bin/queue.mjs set-batch concurrency=1` } }));
// DS-1064: a batch the person using this computer holds. Every overview after it reads this fixture
// too, so each test that wants it puts it and removes it.
export const put1064 = () => put1048('pua', 6010, hold1049('person', 'batch', { numbers: { floor: 1, used: 1, since: minsAgo(190) }, action: { text: 'turn person-use off on this computer', cmd: 'desk-env machine set person-use=off' } }));
export const rm1064 = () => { for (const d of [join(I.env.DESK_CONFIG_ROOT, 'repos'), join(I.env.DESK_HOME, 'repos'), join(I.env.HOME, '.desk-autopilot')]) rmSync(join(d, 'acme__pua'), { recursive: true, force: true }); };
// DS-1049 AC5: no note has a formula, a worktree path, a test command, a PID word, an exit code or an
// internal word; and home's note block, from its first "note" line to the blank line after it.
export const banned1049 = /\b(hold|share|room|gate|suite-bound)\b|standing batch|Stage 4|exit \d|\(exit|worktrees\/|--maxWorkers|tests\/run\.sh|\bpid\b|kill \d|\b(4242|4243|4244|4101|4102)\b|budget_usd|AUTOPILOT_USER_APPROVED|ceil\(| = \d|of the §3b cap|this pass/i;
export const noteBlock = (ls) => { const at = ls.findIndex((l) => l.startsWith('note ')); return at < 0 ? [] : ls.slice(at, ls.indexOf('', at) < 0 ? ls.length : ls.indexOf('', at)); };
// A dense hold graph: each ticket held by every one before it (as collision holds leave a batch).
export const dense = { tickets: { 'D-0': { key: 'D-0', state: 'running', stage: '3/9' } } };
for (let i = 1; i <= 30; i++) {
  const by = Array.from({ length: i }, (_, j) => `D-${j}`).join('|');
  dense.tickets[`D-${i}`] = { key: `D-${i}`, state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by.split('|').join(', ')} — starts once their PRs merge` } };
}
