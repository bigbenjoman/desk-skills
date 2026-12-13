// bench-replay.mjs --reuse-opportunity: how often a recorded worker's next step was already given by the
// tool result before it, so a harness could have taken that step without a model turn. It reads the
// worker logs in each batch state folder and prints a report. It runs no recorded tool and calls no model.
//
// A model turn (one assistant message, a subagent's included) is eligible when it made exactly one tool
// call, that call only reads, every call of the turn before it is known to have succeeded with nothing on
// stderr, and that turn's results determine the call. Two rules decide the last part:
//
//   exact  a result gives the whole Bash command, as a command of its own and not part of a longer one, or
//          another tool's whole input as JSON. This is the headline.
//   loose  every argument value is in the results verbatim, whatever chose the tool or the command. An
//          upper bound: a listing of 30 files holds the path of whichever one is read next.
//
// Claude Code logs what a shell command wrote to stderr inside its stdout, so no log shows that a command
// wrote nothing there. A turn after one is never eligible: it is counted in rows of its own, and in the
// upper bound.
//
// A command counts as read-only only when this file knows it reads: an unknown program, a redirection to
// a file, a substitution or anything that reaches the network (gh, curl, git fetch) does not.
import { readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { num } from './bench-report.mjs';
import { requestOf, requestUsd, usd } from './cache-report.mjs';
import { readLogFile } from './harvest.mjs';
import { resultsIn, shellCommands } from './log-tool-calls.mjs';
import { modelFamily, WORKER_LOG } from './worker-cost.mjs';

// ---- which calls only read ---------------------------------------------------------------------
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead']);

const always = () => true;
const without = (re) => (args) => !args.some((a) => re.test(a));
// The arguments that are no flag: everything after a `--` is one, whatever it starts with.
const operands = (args) => {
  const end = args.includes('--') ? args.indexOf('--') : args.length;
  return args.filter((a, i) => i > end || (i < end && !a.startsWith('-')));
};
const LINE_RANGE = /^[\d,$p;\s]+$/;

// A `git branch` or `git tag` that only lists.
const lists = (args) => args.every((a) => !a.startsWith('-') || /^(-a|-r|-l|-vv?|--(all|remotes|list|show-current|merged|no-merged|contains|points-at)|--(format|sort)=.*)$/.test(a))
  && (!operands(args).length || args.some((a) => /^(-l|--(list|merged|no-merged|contains|points-at))$/.test(a)));
const GIT = {
  ...Object.fromEntries(['status', 'log', 'show', 'diff', 'blame', 'grep', 'ls-files', 'ls-tree', 'rev-parse', 'rev-list', 'merge-base',
    'cat-file', 'describe', 'shortlog', 'name-rev', 'for-each-ref', 'show-ref', 'check-ignore', 'count-objects'].map((s) => [s, always])),
  branch: lists,
  tag: lists,
  worktree: (a) => a[0] === 'list',
  stash: (a) => a[0] === 'list' || a[0] === 'show',
  remote: (a) => !a.length || (a[0] === '-v' && a.length === 1) || a[0] === 'get-url',
  config: (a) => /^(--get|--get-all|--list|-l)$/.test(a[0] ?? ''),
};
// git's arguments from its subcommand on, past the options that only say where it runs.
function gitArgs(args) {
  let i = 0;
  while (args[i] === '-C' || args[i] === '--no-pager' || args[i] === '-P') i += args[i] === '-C' ? 2 : 1;
  return args.slice(i); // cut-ok: a list
}
const gitReads = (args) => {
  const [sub, ...rest] = gitArgs(args);
  return Object.hasOwn(GIT, sub ?? '') && without(/^(--output|--ext-diff|--textconv|--open-files|-O)/)(rest) && GIT[sub](rest);
};

const DESK_ENV_READS = new Set(['where', 'show', 'get', 'list', 'cmds', 'perm', 'ids', 'paths', 'review-cmd', 'lines']);
const PROGRAMS = {
  ...Object.fromEntries(['cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'diff', 'cmp', 'jq', 'tr', 'cut', 'stat', 'du', 'df', 'pwd', 'echo',
    'printf', 'true', 'test', '[', 'basename', 'dirname', 'realpath', 'readlink', 'ps', 'pgrep', 'nl', 'comm', 'shasum', 'which', 'ls', 'cd'].map((p) => [p, always])),
  rg: without(/^--(pre|hostname-bin)(=|$)/),
  sort: without(/^(-[a-zA-Z]*o|--o|--compress-program)/),
  uniq: (a) => operands(a).length <= 1,
  find: without(/^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/),
  sed: (a) => a[0] === '-n' && LINE_RANGE.test(a[1] ?? '') && without(/^-/)(a.slice(2)), // cut-ok: a list
  git: gitReads,
  'desk-env': (a) => DESK_ENV_READS.has(a[0]),
};
// The program a command runs, by its PROGRAMS name: a path outside the system's own folders is a script
// that only shares the name (`script/test`), so it stays whole and matches nothing.
const SYSTEM_BIN = /^(\/usr|\/usr\/local|\/opt\/homebrew)?\/bin\/[^/]+$/;
const programOf = (word) => (SYSTEM_BIN.test(word) ? basename(word) : word);

// A tool call that only reads, as the argument values the loose rule looks for, or null for any other
// call. Flags, numbers and line ranges, and text that is only printed, are no argument value.
const SHAPING = new Set(['description', 'output_mode', 'type']);
const valued = (v) => typeof v === 'string' && v.trim() !== '' && !LINE_RANGE.test(v);
function readValues({ name, input }) {
  if (READ_TOOLS.has(name)) return Object.entries(input ?? {}).filter(([k, v]) => !SHAPING.has(k) && valued(v)).map(([, v]) => v);
  if (name !== 'Bash' || input?.run_in_background) return null;
  const commands = shellCommands(String(input?.command ?? ''), { strict: true });
  if (!commands?.length) return null;
  const values = [];
  for (const [program, ...args] of commands) {
    const p = programOf(program);
    if (!Object.hasOwn(PROGRAMS, p) || !PROGRAMS[p](args)) return null;
    if (p === 'echo' || p === 'printf') continue;
    const own = p === 'git' ? gitArgs(args).slice(1) : p === 'desk-env' ? args.slice(1) : args; // cut-ok: lists
    values.push(...operands(own).filter(valued));
  }
  return values;
}

// ---- whether the results before it give the call -------------------------------------------------
// Each place `value` is in `text`, as the index it starts at.
function* placesOf(text, value) {
  for (let i = text.indexOf(value); i >= 0; i = text.indexOf(value, i + 1)) yield i;
}
// Whether `value` is in `text` on its own, not inside a longer word.
const joined = (c) => c != null && /[\w-]/.test(c);
const holds = (text, value) => placesOf(text, value).some((i) =>
  !(joined(text[i - 1]) && joined(value[0])) && !(joined(text[i + value.length]) && joined(value.at(-1))));
// Whether `text` gives `command` whole: in quotes or brackets of its own, or with the line or the sentence
// ending with it and nothing before it piping, chaining or continuing into it. `git status --short` does
// not give `git status`.
const CLOSES = { '"': '"', "'": "'", '`': '`', ')': '(' };
const COMMAND_END = /[.,:]?[ \t]*(?:\r?\n|$)|[.,]\s/y;
function gives(text, command) {
  return placesOf(text, command).some((i) => {
    const end = i + command.length;
    if (text[end] in CLOSES) return text[i - 1] === CLOSES[text[end]];
    let before = i - 1;
    while (/\s/.test(text[before] ?? '')) before -= 1;
    COMMAND_END.lastIndex = end;
    return !(joined(text[i - 1]) && joined(command[0])) && !['|', '&', ';', '\\'].includes(text[before]) && COMMAND_END.test(text);
  });
}
// JSON without the whitespace between its tokens; a string's own is kept.
const squash = (s) => s.replace(/("(?:\\.|[^"\\\n])*")|\s+/g, '$1');
const exactly = ({ name, input }, texts) => {
  if (name === 'Bash') { const command = String(input?.command ?? '').trim(); return texts.some((t) => gives(t, command)); }
  const whole = squash(JSON.stringify(input ?? {}));
  return whole !== '{}' && texts.some((t) => squash(t).includes(whole));
};

const EXACT = 'exact', LOOSE = 'loose', EXACT_SHELL = 'exact after a command', LOOSE_SHELL = 'loose after a command';
const REASONS = {
  [EXACT_SHELL]: 'the result gives the exact call, but a command came before it',
  [LOOSE]: 'the result holds every argument value, but not the call',
  [LOOSE_SHELL]: 'the same, and a command came before it',
  open: 'its call only reads, but the result before it does not give it',
  writes: 'its call writes, uses the network or is not known to only read',
  failed: 'the call before it failed, was refused or wrote to stderr',
  several: 'it made several tool calls',
  none: 'it made no tool call',
  first: 'no tool result came before it',
};
const BOUND = [EXACT, EXACT_SHELL, LOOSE, LOOSE_SHELL];
// One turn's class: EXACT, or the REASONS key that rules it out.
function classOf(turn) {
  const before = turn.prev?.calls ?? [];
  if (!turn.calls.length) return 'none';
  if (turn.calls.length > 1) return 'several';
  if (!before.length) return 'first';
  if (before.some((c) => !c.result || c.result.failed)) return 'failed';
  const [call] = turn.calls;
  const values = readValues(call);
  if (!values) return 'writes';
  const texts = before.map((c) => c.result.text);
  const shell = before.some((c) => c.name === 'Bash');
  if (exactly(call, texts)) return shell ? EXACT_SHELL : EXACT;
  if (values.length && values.every((v) => texts.some((t) => holds(t, v)))) return shell ? LOOSE_SHELL : LOOSE;
  return 'open';
}

// ---- one log ---------------------------------------------------------------------------------------
// What one content block wrote, in characters, for sharing out a run's output tokens.
const CHARS_PER_TOKEN = 4;
const written = (c) => (c?.type === 'tool_use' ? JSON.stringify(c.input ?? {}) : c?.text ?? c?.thinking ?? '').length;

// A log's model turns in order, each with its class and its cost, and the cost its last result event
// recorded (null with none). claude -p writes one event per content block, each repeating its message's
// usage, whose output count is only an early snapshot. The run's output by model is exact in its last
// result event, a running total, so each turn before that event takes a share of it by how much it wrote.
// A turn after it, or in a log with none, is put at one token per CHARS_PER_TOKEN characters. A thinking
// block is logged with its text left out or only summed up: its size is claude's own running estimate, in
// the thinking_tokens events between the message and the worker's one before it.
//   -> { turns: [{ at, done, class, tool, sub, usd, write, covered }], recorded }, `at` and `done` in ms:
//      when the turn came, and when the last of its tool calls came back (`at` with none)
export function turnsIn(text) {
  const turns = new Map();
  const calls = new Map();
  const last = new Map();
  let result = null;
  let covered = 0;
  let thought = 0;
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('{"type":"stream_event"') || line.startsWith('{"type":"tool_progress"')) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const thread = d?.parent_tool_use_id ?? '';
    if (d?.type === 'result') { result = d; covered = turns.size; continue; }
    if (d?.type === 'system') {
      if (d.subtype === 'init') { last.clear(); thought = 0; }
      if (d.subtype === 'thinking_tokens') thought += Number(d.estimated_tokens_delta) || 0;
      continue;
    }
    if (d?.type === 'user') {
      const results = resultsIn(d);
      // Words from anything but a tool also decide what comes next.
      if (!results.length) last.delete(thread);
      const out = d.tool_use_result;
      // Claude Code reports a command that exited non-zero without failing (a grep with no match) in words.
      const bad = Boolean(out?.returnCodeInterpretation || out?.interrupted || String(out?.stderr ?? '').trim());
      for (const r of results) if (calls.has(r.id)) calls.get(r.id).result = { text: r.text, failed: r.failed || bad, at: Date.parse(d.timestamp) };
      continue;
    }
    const req = requestOf(d);
    if (!req) continue;
    const id = d.message.id ?? `line-${turns.size}`;
    let turn = turns.get(id);
    if (!turn) {
      turn = { req, sub: Boolean(thread), prev: last.get(thread) ?? null, calls: [], wrote: 0 };
      turns.set(id, turn);
      last.set(thread, turn);
    }
    turn.req.output = Math.max(turn.req.output, req.output);
    const size = thread ? 0 : thought;
    if (!thread) thought = 0;
    turn.wrote += size * CHARS_PER_TOKEN;
    for (const c of Array.isArray(d.message.content) ? d.message.content : []) {
      if (!(size && c?.type === 'thinking')) turn.wrote += written(c);
      if (c?.type !== 'tool_use' || calls.has(c.id)) continue;
      const call = { name: c.name, input: c.input, result: null };
      turn.calls.push(call);
      calls.set(c.id, call);
    }
  }
  const list = [...turns.values()].map((t, i) => ({ ...t, class: classOf(t), covered: i < covered }));
  const sumBy = (rows, key, n) => rows.reduce((m, r) => m.set(key(r), (m.get(key(r)) ?? 0) + n(r)), new Map());
  const wrote = sumBy(list.filter((t) => t.covered), (t) => modelFamily(t.req.model), (t) => t.wrote);
  const output = sumBy(Object.entries(result?.modelUsage ?? {}), ([m]) => modelFamily(m), ([, u]) => Number(u?.outputTokens) || 0);
  return {
    recorded: typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : null,
    turns: list.map((t) => {
      const family = modelFamily(t.req.model);
      const share = t.covered && output.has(family) && wrote.get(family) ? (output.get(family) * t.wrote) / wrote.get(family) : Math.max(t.req.output, t.wrote / CHARS_PER_TOKEN);
      const cost = requestUsd({ ...t.req, output: share });
      const done = t.calls.reduce((n, c) => Math.max(n, c.result?.at || 0), t.req.at);
      return { at: t.req.at, done, class: t.class, tool: t.calls[0]?.name ?? null, sub: t.sub, usd: cost?.total ?? null, write: cost?.write ?? 0, covered: t.covered };
    }),
  };
}

// ---- every log -------------------------------------------------------------------------------------
const tally = () => ({ turns: 0, usd: 0, write: 0 });
const add = (into, t) => { into.turns += 1; into.usd += t.usd ?? 0; into.write += t.write; };

// The worker logs under each state folder last written at or after `since`, counted.
export function reuseOpportunity({ states, since }) {
  const run = { logs: 0, unreadable: 0, empty: 0, all: tally(), bound: tally(), sub: 0, unpriced: 0, classes: {}, tools: {}, recorded: { logs: 0, usd: 0, priced: 0 } };
  for (const state of new Set(states)) {
    const dir = join(state, 'logs');
    let names = [];
    try { names = readdirSync(dir).filter((n) => WORKER_LOG.test(n)); } catch { run.unreadable += 1; continue; }
    for (const name of names) {
      let text;
      try {
        if (statSync(join(dir, name)).mtimeMs < since) continue;
        text = readLogFile(join(dir, name));
      } catch { run.unreadable += 1; continue; }
      run.logs += 1;
      const { turns, recorded } = turnsIn(text);
      if (!turns.length) run.empty += 1;
      for (const t of turns) {
        add(run.all, t);
        add(run.classes[t.class] ??= tally(), t);
        if (t.sub) run.sub += 1;
        if (t.usd == null) run.unpriced += 1;
        if (BOUND.includes(t.class)) { add(run.bound, t); add(run.tools[t.tool] ??= tally(), t); }
      }
      const paid = turns.filter((t) => t.covered);
      if (recorded != null && paid.length) {
        run.recorded.logs += 1;
        run.recorded.usd += recorded;
        run.recorded.priced += paid.reduce((s, t) => s + (t.usd ?? 0), 0);
      }
    }
  }
  return run;
}

const pct = (n, of) => (of > 0 ? `${((100 * n) / of).toFixed(2)}%` : 'n/a');

// The report of one run, for the terminal. Its eligible and not eligible rows add up to every turn.
export function renderReuse(run, { days }) {
  const of = (k) => run.classes[k] ?? tally();
  const row = (label, t) => [label, num(t.turns), pct(t.turns, run.all.turns), usd(t.usd), pct(t.usd, run.all.usd), pct(t.usd - t.write, run.all.usd)];
  const rows = [
    ['', 'turns', 'of turns', 'cost', 'of cost', 'of cost, less cache writes'],
    row('eligible: the result before it gives the exact call', of(EXACT)),
    ...Object.entries(REASONS).map(([k, why]) => row(`not eligible: ${why}`, of(k))),
    row('every model turn', run.all),
    row('upper bound: the result holds every argument value, a command before it or not', run.bound),
  ];
  const width = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const tools = Object.entries(run.tools).sort((a, b) => b[1].turns - a[1].turns).map(([t, n]) => `${t} ${num(n.turns)}`);
  return `${[
    `REUSE OPPORTUNITY: ${num(run.logs)} worker log(s) last written in the last ${days} day(s); ${num(run.unreadable)} log(s) or folder(s) unreadable, ${num(run.empty)} with no model turn`,
    `${num(run.all.turns)} model turn(s), ${num(run.sub)} of them a subagent's${run.unpriced ? `; ${num(run.unpriced)} on a model with no list price, counted at $0` : ''}`,
    '',
    ...rows.map((r) => `  ${r.map((c, i) => (i ? c.padStart(width[i]) : c.padEnd(width[i]))).join('  ')}`.trimEnd()),
    '',
    `Upper bound by tool: ${tools.join(', ') || 'none'}.`,
    'Claude Code logs a command\'s stderr as part of its output, so no log shows that a command wrote nothing there: a turn after one is never eligible, and is in the upper bound.',
    'Cost is at API list prices, each turn\'s output estimated from its share of what its run wrote; a subagent\'s thinking is not in the log and is left out of its share.',
    `Over the ${num(run.recorded.logs)} log(s) that recorded a cost, the turns it covers come to ${usd(run.recorded.priced)} and claude recorded ${usd(run.recorded.usd)}.`,
    'A skipped turn\'s cache writes would mostly fall to the next turn, so the last column is nearer to what skipping saves.',
    'No tool was run and no model was called.',
  ].join('\n')}\n`;
}
