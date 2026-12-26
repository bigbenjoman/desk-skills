// What a test or build command shows the model, two ways: `compact` (this module's own filter) and `rtk`
// (RTK's `rtk pipe`, https://github.com/rtk-ai/rtk). Either way the command runs once, its whole output
// goes to a log file, and its exit status is the one returned. Only a bench arm turns this on
// (bench-test-output.mjs); test-output-replay.mjs measures the same filters over saved worker logs.
//
//   node test-output.mjs hook <config.json>             a PreToolUse hook: its event on stdin
//   node test-output.mjs run <config.json> '<command>'  what the hook turns a command into
//
// The config is { treatment, logDir, shim, allow, deny }: the arm's own permission rules are in it
// because the hook answers for the command it rewrites, and must let nothing run that they would not.
//
// `compact` takes lines out and never rewrites one. A runner it knows (RUNNERS) has a summary line that
// must be there and a list of routine lines (a passing test, a timing); every other line is kept word
// for word. Output with no known summary, and a failed command whose kept lines show no failure, go to
// the model unchanged, recorded as a fallback with the reason. So does output `rtk` fails on or hands
// back as it was. Every run, and every test or build command the hook left alone, is a line in
// <logDir>/runs.jsonl.
import { RUN_SH } from './bench-checks.mjs';
import { cutText } from './cut-text.mjs';
import { shellParts } from './shell-parts.mjs';
import {
  spawn,
  spawnSync,
} from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const COMPACT = 'compact';
export const RTK = 'rtk';
export const RUNS_FILE = 'runs.jsonl';

// ---- which commands are tests or builds ----------------------------------------------------------
const LOCK = /^(?:\S*\/)?with-lock\.sh\s+[\w-]+\s+(?:--(?:timeout|tz|cwd)\s+\S+\s+)*(?:--\s+)?/;
const ENV = /^(?:env\s+)?(?:[A-Za-z_]\w*=\S*\s+)+|^(?:time|nice|timeout\s+\S+)\s+/;
const VIA = /^(?:(?:npx|bunx|uvx|(?:pnpm|yarn|npm)(?:\s+exec)?|uv\s+run|poetry\s+run|python3?\s+-m)\s+(?:--\s+)?|(?:\S*\/)?node_modules\/\.bin\/)/;
const SCRIPT = /^(npm|pnpm|yarn|bun)(?:\s+-\S+(?:[= ]\S+)?)*\s+(?:run\s+)?((test|build|typecheck|type-check|tsc|lint)(?::[\w:-]+)?)(?=\s|$)/;
const KIND = { build: 'build', typecheck: 'typecheck', 'type-check': 'typecheck', tsc: 'typecheck', lint: 'lint' };
// One suite file run by itself.
const ONE_SUITE = /^(?:\/bin\/)?(node|bash|sh|python3?)\s+(?:-\S+\s+)*(?:\S*\/)?(?:test_[\w.-]+|[\w.-]+[._](?:test|spec)\.\w+)(?=\s|$)/;
// [what the command starts with, its label, kind, the `rtk pipe` filter for its output]
const TOOLS = [
  [/^(?:\/bin\/)?(?:ba)?sh\s+(?:\S*\/)?tests\/run\.sh\b/, 'tests/run.sh', 'test'],
  [/^(?:\/bin\/)?(?:ba)?sh\s+(?:\S*\/)?tests\/related\.sh\b/, 'tests/related.sh', 'test'],
  [/^(?:\/bin\/)?(?:ba)?sh\s+(?:\S*\/)?pre-push\.sh\b/, 'pre-push checks', 'test'],
  [/^node\s+(?:\S*\/)?tests\/static_checks\.mjs\b/, 'tests/static_checks.mjs', 'test'],
  [/^vitest\b/, 'vitest', 'test', 'vitest'],
  [/^jest\b/, 'jest', 'test'],
  [/^playwright\s+test\b/, 'playwright test', 'test'],
  [/^pytest\b/, 'pytest', 'test', 'pytest'],
  [/^node\s+(?:-\S+\s+)*--test\b/, 'node --test', 'test'],
  [/^cargo\s+test\b/, 'cargo test', 'test', 'cargo-test'],
  [/^cargo\s+(?:build|check|clippy)\b/, 'cargo build', 'build'],
  [/^go\s+test\b/, 'go test', 'test', 'go-test'],
  [/^go\s+(?:build|vet)\b/, 'go build', 'build', 'go-build'],
  [/^ctest\b/, 'ctest', 'test', 'ctest'],
  [/^(?:vue-)?tsc\b/, 'tsc', 'typecheck', 'tsc'],
  [/^mypy\b/, 'mypy', 'typecheck', 'mypy'],
  [/^ruff\s+check\b/, 'ruff check', 'lint', 'ruff-check'],
  [/^(?:eslint|biome|oxlint)\b/, 'eslint, biome or oxlint', 'lint'],
  [/^(?:next|vite)\s+build\b/, 'next or vite build', 'build'],
  [/^turbo\s+(?:run\s+)?(?:test|build|typecheck|lint)\b/, 'turbo', 'build'],
  [/^make\s+(?:\S+\s+)*(?:test|build|check|lint)\b/, 'make', 'build'],
];

// One part of a command as a test or build. -> { label, kind, rtk } | null
export function testPart(text) {
  let s = text.trim();
  for (let was = null; was !== s;) { was = s; s = s.replace(ENV, '').replace(LOCK, ''); }
  const script = SCRIPT.exec(s);
  if (script) return { label: `${script[1]} ${script[2]}`, kind: KIND[script[3]] ?? 'test', rtk: null };
  for (let was = null; was !== s;) { was = s; s = s.replace(VIA, ''); }
  const tool = TOOLS.find(([re]) => re.test(s));
  if (tool) return { label: tool[1], kind: tool[2], rtk: tool[3] ?? null };
  const one = ONE_SUITE.exec(s);
  return one ? { label: `${one[1]} <one suite>`, kind: 'test', rtk: null } : null;
}

const SILENT = /^(?:cd|export|set|unset|true|:|echo|printf|sleep|wait|mkdir)\b/;
const TO_FILE = />{1,2}(?:&\s*(?!\d+(?:\s|$))|\s*(?!&))(\S+)/g;
// All a `plain` command may hold: words, spaces, file patterns, and whole quoted strings bash reads nothing
// in. The hook lets a command run on this reading, so it names what is safe and refuses the rest: a `$`, a
// backtick or a backslash anywhere but in single quotes, a brace, a comment, a line break, an operator.
const SIMPLE = /^(?:[\w \t./:=,+@%~^*?[\]-]|'[^'\r\n]*'|"[^"$`\\\r\n]*")*$/;
const bare = (command) => String(command).trim().replace(/\s+2>&1$/, '');
// Every form but `plain`, and why a treatment does not apply to it.
export const FORMS = Object.freeze({
  piped: 'piped, or redirected to or from a file',
  beside: 'run beside other commands',
  mixed: 'run beside other commands',
  scripted: 'written with more than plain words and simple quotes',
});
// A whole command, when a part of it is a test or build. -> { label, kind, rtk, form, files } | null
//   form: `plain` (that part alone, all its output shown), `piped` (its output cut by the rest of a
//     pipe, or any redirection but `2>&1`), `beside` (with parts that print nothing of note), `mixed`
//     (with other commands' output, or a second test) or `scripted` (not SIMPLE). A treatment applies to
//     `plain` alone.
//   files: the files its output was sent to.
export function classify(command) {
  const { parts } = shellParts(command);
  const at = parts.findIndex((p) => testPart(p.text));
  if (at < 0) return null;
  const hit = testPart(parts[at].text);
  let last = at;
  while (parts[last + 1]?.op === '|') last += 1;
  const piece = parts.slice(at, last + 1);
  const files = piece.flatMap((p) => [...[...p.text.matchAll(TO_FILE)].map((m) => m[1]), ...(/^tee\s/.test(p.text) ? p.text.split(/\s+/).slice(1).filter((w) => !w.startsWith('-')) : [])])
    .map((f) => f.replace(/^["']|["']$/g, '')).filter((f) => f !== '/dev/null');
  const rest = [...parts.slice(0, at), ...parts.slice(last + 1)]; // cut-ok: a list
  const form = parts[at].op === '|' || rest.some((p) => !SILENT.test(p.text)) ? 'mixed'
    : last > at || parts[at].redirects ? 'piped'
    : rest.length ? 'beside' : SIMPLE.test(bare(command)) ? 'plain' : 'scripted';
  return { ...hit, form, files };
}

// ---- the compact filter --------------------------------------------------------------------------
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
// A line that names a failure, in any runner's words.
const FAILURE = /(?:^|[\s:[(])(?:FAIL(?:ED)?\b|not ok\b|[\w.]*(?:Error|Exception)\b|error(?:\[\w+\])?:|error TS\d+|fatal:|panicked\b|unbound variable|syntax error|too many arguments|bad substitution|command not found)|^\s*[✗✕×●]\s/;
const isFailure = (line) => FAILURE.test(line) || RUN_SH.failed.test(line);
// A passing test whose name holds such words.
const PASSING = /^\s*(?:ok\b|[✓√✔]|PASS\b)/;
const failureLines = (text) => String(text).replace(ANSI, '').split('\n').filter((l) => isFailure(l) && !PASSING.test(l));

// `trailer` lines close the last `heading`ed section, so a section with nothing kept loses its heading.
// `tally` lines are kept, but only count, time or divide what other lines say, so a filter that leaves
// one out has lost no diagnostic.
const RUNNERS = [
  { name: 'tests/run.sh', summary: /^(?:all passed: \d+ checks|FAILURES above \(\d+ checks passed\))$/m,
    heading: RUN_SH.heading, trailer: RUN_SH.trailer,
    routine: [/^(?:ok|took|cpu): [\d.]+(?: s)?$/, /checks passed$/, /^ok\b/, /^done \S+ \d+s$/, /^bash \d/, /^up to \d+ suites at once$/,
      /^with-lock\.sh: waiting /, /^related: (?:scope |running |taking a test slot|a (?:small|large) run)/] },
  { name: 'vitest or jest', summary: /^\s*(?:Test Files|Tests:?|Test Suites:)\s+.*\b(?:passed|failed|skipped|total)\b/m,
    tally: /^\s*(?:Test Files|Tests:?|Test Suites:|Snapshots:?|Time:|Start at|Duration|Ran all)\s|^\s*❯ \S+ \(\d+ tests?\b|^[\s⎯]*Failed (?:Tests|Suites) \d+[\s⎯]*$/,
    routine: [/^\s*[✓√✔]\s/, /^\s*PASS\s/, /^\s*RUN\s+v[\d.]+/] },
  { name: 'pytest', summary: /^(?:=+ )?.*\b\d+ (?:passed|failed|errors?)\b.* in [\d.]+s/m,
    tally: /^[=_]+ .* [=_]+$|^\S+\.py [.\w]+\s*(?:\[\s*\d+%\])?$/,
    routine: [/^\S+\.py [.sxX]+\s*(?:\[\s*\d+%\])?$/, /^\S+::\S.* (?:PASSED|SKIPPED|XFAIL)\b/, /^(?:platform|rootdir|configfile|plugins|cachedir|collecting|collected)\b/] },
  { name: 'one desk suite', summary: /^ok +\S.*: /m, routine: [/^ok +\S/] },
];

// The most the model is shown of one command: under the 30,000 characters Claude Code cuts a result at.
export const SHOWN_MAX = 24_000;

// The lines kept, cut to SHOWN_MAX: past it, room goes to each line naming a failure, then to the others
// from the top until one does not fit. Each is shown once, in its place in the output, and the last line
// says where in the log the first one missing is. Where the failures alone do not fit, each longer than an
// equal share of the room is cut to that share, so one long line hides no other's name.
function withinMax(kept) {
  const size = (ls) => ls.reduce((n, l) => n + l.text.length + 1, 0);
  if (size(kept) <= SHOWN_MAX) return kept.map((l) => l.text);
  const shown = new Map(), seen = new Set();
  let room = SHOWN_MAX - 200;
  const take = (l, text = l.text) => { if (text.length + 1 > room) return false; room -= text.length + 1; shown.set(l, text); return true; };
  const failures = kept.filter((l) => isFailure(l.plain) && !seen.has(l.plain) && seen.add(l.plain));
  const share = size(failures) <= room ? Infinity : Math.max(120, Math.floor(room / failures.length) - 1);
  for (const l of failures) take(l, l.text.length <= share ? l.text : `${cutText(l.text, share - 45)} … (cut: line ${l.n} of the full log)`);
  const missing = kept.find((l) => !shown.has(l) && !take(l));
  const out = kept.filter((l) => shown.has(l)).map((l) => shown.get(l));
  if (missing) out.push(`… ${kept.length - out.length} more line(s) were kept but do not fit: read the full log from line ${missing.n}`);
  return out;
}

// A known runner's output less its routine lines. -> { runner, kept: [{ text, plain, n }], left } (how
// many lines were left out) | { why } when no runner is known for it.
function keptLines(raw) {
  if (!raw.trim()) return { why: 'no output' };
  const lines = raw.replace(/\n$/, '').split('\n').map((text, i) => ({ text, plain: text.replace(ANSI, '').replace(/\r$/, ''), n: i + 1 }));
  const plain = lines.map((l) => l.plain).join('\n');
  const runner = RUNNERS.find((r) => r.summary.test(plain));
  if (!runner) return { why: 'output not recognised' };
  let heading = null, blanks = [], gap = false, left = 0;
  const kept = [];
  for (const l of lines) {
    if (!l.plain.trim()) { blanks.push(l); continue; }
    if (runner.heading?.test(l.plain)) { if (heading) left += 1; heading = l; blanks = []; gap = true; continue; }
    if (runner.routine.some((re) => re.test(l.plain))) { left += 1; blanks = []; gap = true; continue; }
    if (runner.trailer?.test(l.plain) && heading) { heading = null; left += 1; }
    if (heading) { kept.push(heading); heading = null; gap = false; }
    if (!gap) kept.push(...blanks);
    kept.push(l);
    blanks = []; gap = false;
  }
  return { runner, kept, left };
}

// Output -> { text, runner, left } | { why } when it is for the model to read unchanged. `exit` null
// means it is not known.
export function compact(output, exit = null) {
  const { why, runner, kept, left } = keptLines(String(output));
  if (why) return { why };
  if (exit && !kept.some((l) => isFailure(l.plain))) return { why: `exit ${exit}, but no failure recognised in the output` };
  return { text: withinMax(kept).join('\n'), runner: runner.name, left };
}

// What a failed command's output says of its failures. -> { known, lines }: a known runner's every kept
// line that is no tally, so an assertion's detail and its place in the source count; with no runner known,
// only the lines that name a failure, which cannot show that nothing else was lost.
function diagnosticsOf(raw) {
  const { runner, kept } = keptLines(raw);
  return runner ? { known: true, lines: kept.map((l) => l.plain).filter((l) => /[\p{L}\p{N}]/u.test(l) && !runner.tally?.test(l)) } : { known: false, lines: failureLines(raw) };
}

// ---- rtk -----------------------------------------------------------------------------------------
// No telemetry, and no copy of the output in RTK's own store: the log here is the full copy.
const rtkEnv = (env) => ({ ...env, RTK_TELEMETRY_DISABLED: '1', RTK_RECALL: '0' });
const rtkCall = (args, input, env) => spawnSync('rtk', args, { input, env: rtkEnv(env), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 60_000 });

// The rtk on PATH. -> { version } | { why }. Another tool is also named rtk, so it must have `pipe`.
export function findRtk(env = process.env) {
  const v = rtkCall(['--version'], '', env);
  if (v.error) return { why: v.error.code === 'ENOENT' ? 'rtk is not on PATH' : `rtk could not be run: ${v.error.message}` };
  const version = /\d+\.\d+\S*/.exec(v.stdout)?.[0];
  if (v.status !== 0 || !version) return { why: 'the rtk on PATH gives no version' };
  const probe = rtkCall(['pipe', '--passthrough'], 'probe\n', env);
  return probe.status === 0 && probe.stdout.trim() === 'probe' ? { version } : { why: `the rtk on PATH (${version}) has no working pipe command` };
}

function rtkFilter(output, filter, env) {
  if (!String(output).trim()) return { why: 'no output' };
  if (!filter) return { why: 'rtk has no filter for this command' };
  const r = rtkCall(['pipe', '--filter', filter], output, env);
  if (r.error || r.status !== 0) return { why: `rtk pipe --filter ${filter} failed: ${r.error?.message ?? `exit ${r.status}`}` };
  if (!r.stdout.trim()) return { why: `rtk pipe --filter ${filter} printed nothing` };
  if (r.stdout.trim() === String(output).trim()) return { why: `rtk pipe --filter ${filter} gave the output back unchanged` };
  return { text: r.stdout.replace(/\n$/, ''), runner: `rtk ${filter}` };
}

// ---- one command's output, treated ---------------------------------------------------------------
const squash = (s) => s.replace(ANSI, '').replace(/\s+/g, ' ').trim();

// -> { shown, whole, runner, fallback, lost, checked }: what the model reads, whether that is all of it,
// the reason it is the output unchanged (or null), and for a command that failed, how many of its
// diagnostic lines are not in it word for word, each as a line of its own and as often as it was printed,
// and whether that count can be relied on (diagnosticsOf).
export function treat({ treatment, output, exit = null, filter = null, env = process.env }) {
  const raw = String(output);
  const r = treatment === RTK ? rtkFilter(raw, filter, env) : compact(raw, exit);
  const whole = raw.replace(/\n$/, '');
  const shown = r.why || r.text.length >= whole.length ? whole : r.text;
  const out = { shown, whole: shown === whole, runner: r.runner ?? null, fallback: r.why ?? null, lost: 0, checked: true };
  if (exit === 0 || out.whole) return out;
  const has = new Map();
  for (const l of shown.split('\n').map(squash)) has.set(l, (has.get(l) ?? 0) + 1);
  const { known, lines } = diagnosticsOf(raw);
  const lost = lines.map(squash).filter((l) => { const n = has.get(l) ?? 0; has.set(l, n - 1); return n < 1; }).length;
  return { ...out, lost, checked: known };
}

export const openingLine = (log) => `[test-output] running once; full output in ${log}`;
export const closingLine = ({ exit, fallback, runner, whole, rawLines, lost }) =>
  `[test-output] exit ${exit ?? 'unknown'} · ${fallback ? `output shown unchanged: ${fallback}` : whole ? 'output shown whole: nothing to leave out'
    : `shortened (${runner}) from ${rawLines} line(s)${lost ? `; ${lost} diagnostic line(s) only in the full log` : ''}`}`;

// ---- the hook and the run ------------------------------------------------------------------------
const record = (config, line) => appendFileSync(join(config.logDir, RUNS_FILE), `${JSON.stringify({ at: new Date().toISOString(), treatment: config.treatment, ...line })}\n`);
const shq = (s) => `'${s.replace(/'/g, "'\\''")}'`;

// The wrapper refused to run its command: the start of its result, as Claude Code gives it.
export const REFUSED = /^Exit code 126\n\[test-output\] not run: /;

// Whether one of the settings' `Bash(…)` rules names this command: `Bash(x:*)` and `Bash(x *)` are x and
// anything after it, any other `*` is anything.
export function ruleNames(rules, command) {
  return rules.some((rule) => {
    const body = /^Bash\(([\s\S]*)\)$/.exec(rule)?.[1];
    if (body == null) return false;
    const [, head, tail] = /^([\s\S]*?)(:\*| \*)?$/.exec(body);
    const re = head.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*');
    return new RegExp(`^${re}${tail ? '(?:\\s[\\s\\S]*)?' : ''}$`).test(command);
  });
}

// Why a test or build command is not for the wrapper, or null: it is not run by itself, rtk cannot read
// it, or the arm's own rules do not allow it.
function leaveWhy(config, command, c) {
  const text = bare(command);
  return c.form !== 'plain' ? `the command is ${FORMS[c.form]}`
    : config.treatment === RTK && !c.rtk ? 'rtk has no filter for this command'
    : !ruleNames(config.allow, text) || ruleNames(config.deny, text) ? 'the arm\'s settings do not allow it' : null;
}

// What the hook makes of a command, and the command back from it. Claude Code checks its permission rules
// against the rewritten form, so an arm's settings allow the shim.
const wrapped = (shim, command) => `${shq(shim)} ${shq(command)}`;
export const SHIM = 'run-test';
export function unwrapped(command) {
  const m = new RegExp(`^'[^']*/${SHIM}' '([\\s\\S]*)'$`).exec(command);
  return m ? m[1].replaceAll("'\\''", "'") : command;
}

// A PreToolUse event -> the hook's answer, or null to leave the call as it is.
export function hookAnswer(config, event) {
  const command = event?.tool_input?.command;
  const c = event?.tool_name === 'Bash' && typeof command === 'string' ? classify(command) : null;
  if (!c) return null;
  const why = leaveWhy(config, command, c);
  if (why) { record(config, { command, label: c.label, left_alone: why }); return null; }
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: `a ${config.treatment} bench arm's test output`,
    updatedInput: { ...event.tool_input, command: wrapped(config.shim, command) } } };
}

// Runs the command once with all its output in a log, prints the treated result, and resolves to its
// exit status (128 and the signal's number for one a signal ended). With no log to write to, the command
// still runs, its output shown as it comes. The arm may call this itself, so a command the hook would not
// have sent here is refused (126): the wrapper gives an arm nothing its own rules do not.
async function runTreated(config, command) {
  const print = (s) => process.stdout.write(`${s}\n`);
  const c = classify(command);
  const refused = c ? leaveWhy(config, command, c) : 'it is not a test or build command';
  if (refused) { print(`[test-output] not run: ${refused}. Run it without this wrapper.`); return 126; }
  const log = join(config.logDir, `${Date.now()}-${process.pid}.log`);
  let fd = null;
  try { mkdirSync(config.logDir, { recursive: true }); fd = openSync(log, 'wx'); } catch (e) { print(`[test-output] output not shortened: no log could be written (${e.message})`); }
  if (fd != null) print(openingLine(log));
  const began = Date.now();
  const child = spawn('bash', ['-c', command], { stdio: fd == null ? 'inherit' : ['ignore', fd, fd] });
  const pass = (s) => child.kill(s);
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, pass);
  const exit = await new Promise((done) => {
    child.on('error', () => done(127));
    child.on('close', (code, signal) => done(code ?? 128 + (constants.signals[signal] ?? 0)));
  });
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.off(s, pass);
  if (fd == null) return exit;
  closeSync(fd);
  const output = readFileSync(log, 'utf8');
  const r = treat({ treatment: config.treatment, output, exit, filter: c.rtk });
  const rawLines = output.replace(/\n$/, '').split('\n').length;
  if (r.shown) print(r.shown);
  print(closingLine({ exit, rawLines, ...r }));
  record(config, { command, label: c.label, exit, log, ms: Date.now() - began, raw_bytes: Buffer.byteLength(output), shown_bytes: Buffer.byteLength(r.shown),
    runner: r.runner, fallback: r.fallback, lost: r.lost, checked: r.checked });
  return exit;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

const usage = () => { console.error("usage: test-output.mjs hook <config.json> | run <config.json> '<command>'"); process.exitCode = 2; };
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  hook(file) {
    if (!file) return usage();
    // A hook that fails leaves the command as the model wrote it.
    try {
      const answer = hookAnswer(JSON.parse(readFileSync(file, 'utf8')), JSON.parse(readFileSync(0, 'utf8')));
      if (answer) console.log(JSON.stringify(answer));
    } catch (e) { console.error(`test-output hook: ${e.message}`); }
  },
  async run(file, command) {
    if (!file || !command) return usage();
    process.exitCode = await runTreated(JSON.parse(readFileSync(file, 'utf8')), command);
  },
};
if (isMain) {
  const [mode, ...args] = process.argv.slice(2);
  await (Object.hasOwn(SUBCOMMANDS, mode) ? SUBCOMMANDS[mode] : usage)(...args);
}
