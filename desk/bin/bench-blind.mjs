// Blind scoring for a bench run: each task's diffs exported under random letters for a 1 to 5 score,
// and the scores joined back to the arms only once they are all in.
//
//   node bench-blind.mjs export --tasks <file.json> [--out <dir>] [--dest <dir>] [--rubric <file>]
//   node bench-blind.mjs judge  --tasks <file.json> [--out <dir>] [--dest <dir>]
//   node bench-blind.mjs join   --tasks <file.json> [--out <dir>] [--dest <dir>]
//
// <out> is bench.mjs's output folder (bench-out beside the task set by default), and its run.json
// says which runs to export. <dest> defaults to <out>/blind. export writes there:
//   sheets/<task>.md  the ticket text, the rubric and every arm's diff under a letter, letters drawn
//                     at random per task; an arm with no diff, or a failed run, shows as "no change produced"
//   scores.csv        task,letter,score with the score blank, one row per diff to score
//   key.json          letter -> arm per task. No sheet names it; open it only to join
// Names of models, arms and efforts in a diff are replaced with [redacted]. An arm name shorter than
// three characters is replaced only after "arm", since it would otherwise hit ordinary words.
// judge has ChatGPT score the sheets, never a Claude judge: each sheet alone, copied into an empty
// folder, goes to its own `codex exec --sandbox read-only` session, in a home without the person's
// skills or instructions (bench-arm3.mjs isolateHome), and its reply fills that sheet's
// rows of scores.csv. A reply that is not one task,letter,score line per letter to score is asked
// again once, then the sheet's rows are left blank and named. It first checks codex is installed
// (`codex --version`) and answers a call (`codex login status` proves nothing on a seat out of usage),
// and writes nothing when either fails, exit 3. It writes judge.json, which names the codex version
// for bench-report.mjs. Exit 1 when a sheet was left blank.
// join reads scores.csv through key.json, writes joined.json (each arm's scores) and lists
// each sheet left out for a missing, out-of-range or unknown score; none of a left-out sheet's
// scores count.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTasks } from './skill-eval.mjs';
import { readOnlyCall } from './codex-exec.mjs';
import { isolateHome } from './bench-arm3.mjs';
import { accountFor } from './bench-quota.mjs';
import { notComparable } from './bench-report.mjs';
import { CODEX_PROBE_PROMPT as PROBE_PROMPT } from './prompt-openings.mjs';

const HERE = dirname(realpathSync(fileURLToPath(import.meta.url)));
const USAGE = 'usage: bench-blind.mjs export|judge|join --tasks <file.json> [--out <dir>] [--dest <dir>] [--rubric <file>]';
export const PLACEHOLDER = '[redacted]';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LEVELS = 'low|medium|high|xhigh|max';
const FAMILY = /(?<![A-Za-z0-9])(?:claude[-_ ]?)?(?:opus|sonnet|haiku|fable)(?:[-_ ]?\d+(?:[.-]\d+)*)?(?![A-Za-z0-9])/gi;

// argv -> { cmd, tasks, out, dest, rubric }. Throws, naming the flag, on anything missing.
export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (!['export', 'judge', 'join'].includes(cmd)) throw new Error(USAGE);
  const names = { '--tasks': 'tasks', '--out': 'out', '--dest': 'dest', ...(cmd === 'export' ? { '--rubric': 'rubric' } : {}) };
  const o = { cmd };
  for (let i = 0; i < rest.length; i++) {
    const key = names[rest[i]];
    if (!key) throw new Error(`unknown argument ${rest[i]}\n${USAGE}`);
    if (i + 1 >= rest.length) throw new Error(`${rest[i]} needs a value`);
    o[key] = rest[++i];
  }
  if (!o.tasks) throw new Error(`--tasks is required\n${USAGE}`);
  o.out = resolve(o.out || join(dirname(resolve(o.tasks)), 'bench-out'));
  o.dest = resolve(o.dest || join(o.out, 'blind'));
  if (o.rubric) o.rubric = resolve(o.rubric);
  return o;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (s) => `(?<![A-Za-z0-9])${esc(s)}(?![A-Za-z0-9])`;

// A diff with every name that could tell its arm replaced: co-author trailers, model family names,
// and each arm's own name, model and effort. The arms' names go before the model families, so a
// family inside one (opus-high) cannot leave the rest of it showing.
export function scrub(text, arms) {
  let s = text.replace(/(co-authored-by:)[^\n]*/gi, `$1 ${PLACEHOLDER}`);
  const names = [...new Set(arms.flatMap((a) => [a.name, a.model]).filter((n) => n && n.length >= 3))]
    .sort((a, b) => b.length - a.length);
  for (const n of names) s = s.replace(new RegExp(word(n), 'gi'), PLACEHOLDER);
  for (const n of new Set(arms.map((a) => a.name).filter(Boolean))) s = s.replace(new RegExp(`(\\barm[-_ :]*)${esc(n)}(?![A-Za-z0-9])`, 'gi'), `$1${PLACEHOLDER}`);
  s = s.replace(FAMILY, PLACEHOLDER);
  const levels = [...new Set([...LEVELS.split('|'), ...arms.map((a) => a.effort).filter(Boolean)])].map(esc).join('|');
  return s.replace(new RegExp(`(\\beffort["']?\\s*[:=]?\\s*["']?)(?:${levels})(?![A-Za-z0-9])`, 'gi'), `$1${PLACEHOLDER}`)
    .replace(new RegExp(`(?<![A-Za-z0-9])(?:${levels})([-_ ]effort\\b)`, 'gi'), `${PLACEHOLDER}$1`);
}

// A fence longer than any run of backticks in the text, so a diff holding one cannot close it early.
const fence = (text) => '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((m) => m.length + 1)));
const block = (text, lang) => { const f = fence(text); return `${f}${lang}\n${text.replace(/\n?$/, '\n')}${f}`; };

function shuffle(items) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) { const j = randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const readJson = (file, what) => {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`cannot read ${what} ${file}: ${e.message}`); }
};

// What a sheet shows of each run: the run's diff, unless run.json's `blind` names another file, the
// word for it, its code fence's language and a rubric beside this script.
const DIFFS = { file: 'diff.patch', noun: 'change', lang: 'diff', rubric: 'bench-rubric.md' };

// Each run run.json lists, with its arm's settings from result.json and its diff, if it made one. A
// failed run (out of budget, timed out, never scored) keeps the diff it got to, but made no change.
function loadRuns(out) {
  const run = readJson(join(out, 'run.json'), 'the bench run');
  const kind = { ...DIFFS, ...run.blind };
  return { kind, tasks: (run.tasks ?? []).map((t) => ({
    task: t.task,
    runs: t.runs.map((r) => {
      const result = r.dir && existsSync(join(r.dir, 'result.json')) ? readJson(join(r.dir, 'result.json'), 'a run result') : {};
      // A void run (bench.mjs voidStored) ran without its arm's brief: like a failed one, it gets no sheet.
      const failed = ['failed', 'void'].includes(result.status ?? r.status) || notComparable(result) != null;
      const patch = !failed && r.dir && existsSync(join(r.dir, kind.file)) ? readFileSync(join(r.dir, kind.file), 'utf8') : '';
      return { arm: r.arm, at: result.at, model: result.model ?? null, effort: result.effort ?? null, diff: patch.trim() ? patch : null };
    }),
  })) };
}

function sheet(id, prompt, rubric, entries, { noun, lang }) {
  const Noun = `${noun[0].toUpperCase()}${noun.slice(1)}`;
  const parts = [`# ${id}`, '',
    `Score each ${noun} from 1 to 5 against the rubric, in its row of scores.csv. A ${noun} marked "no ${noun} produced" takes no score.`, '',
    '## Ticket', '', block(prompt, 'text'), '', '## Rubric', '', rubric.trim(), ''];
  for (const e of entries) parts.push(`## ${Noun} ${e.letter}`, '', e.diff ? block(e.diff, lang) : `No ${noun} produced.`, '');
  return parts.join('\n');
}

// Writes the sheets, the scores template and the key. -> { dest, sheets, rows }
export function exportBlind(o) {
  const tasks = new Map(readTasks(o.tasks, () => {}).map((t) => [t.id, t]));
  if (existsSync(join(o.dest, 'key.json'))) throw new Error(`an export is already at ${o.dest}: its scores would no longer match. Use another --dest`);
  const { kind, tasks: runs } = loadRuns(o.out);
  const rubricFile = o.rubric ?? join(HERE, kind.rubric);
  let rubric;
  try { rubric = readFileSync(rubricFile, 'utf8'); } catch (e) { throw new Error(`cannot read the rubric ${rubricFile}: ${e.message}`); }
  if (!rubric.trim()) throw new Error(`the rubric ${rubricFile} is empty`);
  const arms = runs.flatMap((t) => t.runs.map((r) => ({ name: r.arm, model: r.model, effort: r.effort })));
  mkdirSync(join(o.dest, 'sheets'), { recursive: true });
  const key = { tasks: {} };
  const rows = ['task,letter,score'];
  for (const t of runs) {
    const task = tasks.get(t.task);
    if (!task) throw new Error(`run.json has task ${t.task}, which ${o.tasks} does not`);
    if (t.runs.length > LETTERS.length) throw new Error(`task ${t.task} has more than ${LETTERS.length} arms`);
    const entries = shuffle(t.runs).map((r, i) => ({ ...r, letter: LETTERS[i], diff: r.diff && scrub(r.diff, arms) }));
    writeFileSync(join(o.dest, 'sheets', `${t.task}.md`), sheet(t.task, task.prompt, rubric, entries, kind));
    key.tasks[t.task] = Object.fromEntries(entries.map((e) => [e.letter, { arm: e.arm, at: e.at, model: e.model, effort: e.effort, change: !!e.diff }]));
    for (const e of entries) if (e.diff) rows.push(`${t.task},${e.letter},`);
  }
  writeFileSync(join(o.dest, 'scores.csv'), `${rows.join('\n')}\n`);
  writeFileSync(join(o.dest, 'key.json'), `${JSON.stringify(key, null, 2)}\n`);
  return { dest: o.dest, sheets: runs.length, rows: rows.length - 1 };
}

// The judge's codex calls: each ended at its timeout, its stdin closed, its final message read from a
// file (codex-exec.mjs).
export const JUDGE_TIMEOUT_S = 600;
const PROBE_TIMEOUT_S = 120;
const SHEET_FILE = 'sheet.md';
export const JUDGE_NAME = 'ChatGPT';

// Thrown when codex cannot judge at all: nothing is written, exit 3.
class CodexMissing extends Error {}

const lastLine = (s) => s.trim().split('\n').slice(-1)[0] || 'no error text';

// `codex --version` -> its version, e.g. "0.98.0" from "codex-cli 0.98.0". Throws CodexMissing.
export function codexVersion(env = process.env) {
  const r = spawnSync('codex', ['--version'], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error || r.status !== 0) throw new CodexMissing(`codex is not installed: \`codex --version\` failed (${r.error?.message ?? lastLine(`${r.stderr}${r.stdout}`)}), so no sheet was scored`);
  const v = r.stdout.trim().split(/\s+/).pop();
  if (!v) throw new CodexMissing('codex is not installed: `codex --version` printed nothing, so no sheet was scored');
  return v;
}

// One read-only codex session in a fresh, empty folder, removed afterwards: holding only what `files`
// gives it, it gives codex nothing to read but those, and never key.json. -> readOnlyCall's result
async function freshSession(files, prompt, timeout, env) {
  const cd = mkdtempSync(join(tmpdir(), 'bench-judge-'));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(cd, name), text);
    return await readOnlyCall({ prompt, cd, env, timeout });
  } finally { rmSync(cd, { recursive: true, force: true }); }
}

// codex answers a real call: signed in, with usage left. Throws CodexMissing.
export async function codexProbe(env = process.env) {
  const r = await freshSession({}, PROBE_PROMPT, PROBE_TIMEOUT_S, env);
  if (r.code === 0 && r.message.includes('CODEX_OK')) return;
  const why = r.error ? `it did not start: ${r.error}` : r.timedOut ? `it timed out after ${PROBE_TIMEOUT_S}s` : `it ${r.code ? `exited ${r.code}` : 'did not answer CODEX_OK'}: ${lastLine(r.tail)}`;
  throw new CodexMissing(`codex is not signed in, or its seat has no usage left: a test call failed (${why}), so no sheet was scored`);
}

export function judgePrompt(task, letters) {
  return [`Read ${SHEET_FILE} in the current folder, and nothing else. It is the blind scoring sheet for task ${task}.`,
    'Score each lettered entry on it from 1 to 5 against the rubric it gives, as a careful reviewer would.',
    `Reply with exactly ${letters.length} line(s) and no other text, each \`${task},<letter>,<score>\`, one for each of the letters ${letters.join(', ')}.`,
    'An entry the sheet marks as not produced takes no line. A score is one whole number from 1 to 5.'].join('\n');
}

// A reply for one sheet -> Map(letter -> score), or null when it is not exactly one task,letter,score
// line for each letter to score. A header line and a code fence around the lines are let through.
export function parseReply(text, task, letters) {
  const want = new Set(letters);
  const got = new Map();
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^`{3,}[\w-]*$/.test(line) || /^task\s*,\s*letter\s*,\s*score$/i.test(line)) continue;
    const parts = line.split(',').map((x) => x.trim());
    if (parts.length !== 3) return null;
    const [t, letter, score] = parts;
    if (t !== task || !want.has(letter) || got.has(letter) || !/^[1-5]$/.test(score)) return null;
    got.set(letter, score);
  }
  return got.size === want.size ? got : null;
}

// scores.csv's rows, in order, its header and blank lines dropped: [{ n, task, letter, score, ok }],
// `n` the line number and `ok` false for a line that is not task,letter,score.
function scoreRows(csv) {
  const rows = [];
  for (const [i, line] of csv.split(/\r?\n/).entries()) {
    if (!line.trim() || (i === 0 && /^\s*task\s*,/i.test(line))) continue;
    const [task, letter, score, ...extra] = line.split(',').map((x) => x.trim());
    rows.push({ n: i + 1, task, letter, score, ok: letter != null && !extra.length });
  }
  return rows;
}

// Scores every sheet with codex, one fresh session each, and writes scores.csv and judge.json.
// `say` is told of each sheet as it goes. -> { version, scored, left_blank: [{task, why}] }
export async function judgeBlind(o, { env = process.env, say = () => {}, timeout = JUDGE_TIMEOUT_S, now = () => new Date() } = {}) {
  const csvFile = join(o.dest, 'scores.csv');
  let csv;
  try { csv = readFileSync(csvFile, 'utf8'); } catch (e) { throw new Error(`cannot read the scores ${csvFile}: ${e.message}. Run bench-blind.mjs export first`); }
  const parsed = scoreRows(csv);
  const bad = parsed.find((r) => !r.ok);
  if (bad) throw new Error(`line ${bad.n} of ${csvFile} is not task,letter,score, so no sheet was scored: fix it or export again`);
  const rows = parsed.map((r) => [r.task, r.letter]);
  const order = [...new Set(rows.map(([task]) => task))];
  const sheets = new Map(order.map((task) => {
    const file = join(o.dest, 'sheets', `${task}.md`);
    try { return [task, readFileSync(file, 'utf8')]; } catch (e) { throw new Error(`cannot read the sheet ${file}: ${e.message}`); }
  }));
  const version = codexVersion(env);
  const scores = new Map();
  const leftBlank = [];
  const iso = isolateHome(accountFor('codex', env).login.dir, env);
  try {
    await codexProbe(iso.env);
    for (const task of order) {
      const letters = rows.filter(([t]) => t === task).map(([, l]) => l);
      let why = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        const r = await freshSession({ [SHEET_FILE]: sheets.get(task) }, judgePrompt(task, letters), timeout, iso.env);
        const got = r.code === 0 ? parseReply(r.message, task, letters) : null;
        if (got) { for (const [l, s] of got) scores.set(`${task},${l}`, s); why = null; break; }
        why = r.error ? `codex did not start: ${r.error}` : r.timedOut ? `codex timed out after ${timeout}s` : r.code ? `codex exited ${r.code}: ${lastLine(r.tail)}`
          : `the reply was not one ${task},<letter>,<score> line for each of ${letters.join(', ')}`;
      }
      if (why) { leftBlank.push({ task, why: `${why} (asked twice)` }); say(`left blank ${task}: ${why} (asked twice)`); }
      else say(`scored ${task}`);
    }
  } finally { iso.end(); }
  writeFileSync(csvFile, `${['task,letter,score', ...rows.map(([t, l]) => `${t},${l},${scores.get(`${t},${l}`) ?? ''}`)].join('\n')}\n`);
  const scored = order.filter((t) => !leftBlank.some((b) => b.task === t));
  writeFileSync(join(o.dest, 'judge.json'), `${JSON.stringify({ judge: JUDGE_NAME, tool: 'codex', version, sandbox: 'read-only', at: now().toISOString(), scored, left_blank: leftBlank }, null, 2)}\n`);
  return { version, scored, left_blank: leftBlank };
}

// key + the scores.csv text -> { arms: {name: {scores: [{task, score, at: the scored run's}]}},left_out: [{task, why}], no_change: [{task, arm}] }
export function joinScores(key, csv) {
  const given = new Map();
  const problems = new Map();
  const note = (task, why) => problems.set(task, [...(problems.get(task) ?? []), why]);
  for (const { n, task, letter, score, ok } of scoreRows(csv)) {
    if (!ok) { note(task || `line ${n}`, `line ${n} is not task,letter,score`); continue; }
    const sheetKey = Object.hasOwn(key.tasks, task) ? key.tasks[task] : null;
    if (!sheetKey) { note(task, `task ${task} is not in the export`); continue; }
    if (!(Object.hasOwn(sheetKey, letter) && sheetKey[letter].change)) { note(task, `letter ${letter} has no change to score`); continue; }
    const scores = given.get(task) ?? new Map();
    if (scores.has(letter)) note(task, `letter ${letter} is scored twice`);
    scores.set(letter, score ?? '');
    given.set(task, scores);
  }
  const arms = Object.create(null);
  const noChange = [];
  for (const sheetKey of Object.values(key.tasks)) for (const e of Object.values(sheetKey)) arms[e.arm] ??= { scores: [] };
  for (const [task, sheetKey] of Object.entries(key.tasks)) {
    for (const [letter, e] of Object.entries(sheetKey)) {
      if (!e.change) { noChange.push({ task, arm: e.arm }); continue; }
      const s = given.get(task)?.get(letter);
      if (!s) note(task, `letter ${letter} has no score`);
      else if (!/^[1-5]$/.test(s)) note(task, `letter ${letter}'s score ${s} is not a whole number from 1 to 5`);
    }
    if (problems.has(task)) continue;
    for (const [letter, e] of Object.entries(sheetKey)) if (e.change) arms[e.arm].scores.push({ task, score: Number(given.get(task).get(letter)), at: e.at });
  }
  return { arms, left_out: [...problems].map(([task, why]) => ({ task, why: why.join('; ') })), no_change: noChange };
}

export function joinBlind(o) {
  const key = readJson(join(o.dest, 'key.json'), 'the key');
  let csv;
  try { csv = readFileSync(join(o.dest, 'scores.csv'), 'utf8'); } catch (e) { throw new Error(`cannot read the scores ${join(o.dest, 'scores.csv')}: ${e.message}`); }
  const joined = joinScores(key, csv);
  const path = join(o.dest, 'joined.json');
  writeFileSync(path, `${JSON.stringify(joined, null, 2)}\n`);
  return { path, joined };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

if (isMain) {
  try {
    const o = parseArgs(process.argv.slice(2));
    if (o.cmd === 'export') {
      const r = exportBlind(o);
      console.log(`${r.sheets} sheet(s) in ${join(r.dest, 'sheets')}; score the ${r.rows} row(s) of ${join(r.dest, 'scores.csv')} with bench-blind.mjs judge`);
      console.log(`key: ${join(r.dest, 'key.json')} (do not open it until every score is in)`);
    } else if (o.cmd === 'judge') {
      const r = await judgeBlind(o, { say: (m) => console.log(m) });
      console.log(`scored blind by ${JUDGE_NAME} (codex ${r.version}): ${r.scored.length} sheet(s) scored, ${r.left_blank.length} left blank`);
      for (const b of r.left_blank) console.log(`left blank ${b.task}: ${b.why}`);
      console.log(`scores: ${join(o.dest, 'scores.csv')}; judge: ${join(o.dest, 'judge.json')}`);
      if (r.left_blank.length) process.exitCode = 1;
    } else {
      const { path, joined } = joinBlind(o);
      for (const [arm, a] of Object.entries(joined.arms)) console.log(`${arm}: ${a.scores.length} score(s)`);
      for (const l of joined.left_out) console.log(`left out ${l.task}: ${l.why}`);
      console.log(`joined: ${path}`);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(e instanceof CodexMissing ? 3 : 2);
  }
}
