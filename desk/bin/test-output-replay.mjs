// How much of what a worker started at Stage 4b reads is test and build output, and how much less it
// would read with each treatment of test-output.mjs. Runs nothing a log names: it reads saved worker
// logs, ranks the test and build commands by the bytes the model was shown, and puts the recorded output
// through each filter.
//
//   node test-output-replay.mjs --sample <file.json> [--sessions 20] [--logs <dir>]…
//
// The sample is fixed: the first run writes the newest --sessions finished start-4b sessions to the
// --sample file, each with the hash of its part of the log, and every later run reads those and no
// others. One whose log is gone or no longer matches its hash is named and left out. The logs read are
// every --logs directory, by default every batch's of the repo.
//
// Shown bytes are a command's own result plus every later read of its output. Claude Code moves a long
// command to the background and gives the model a file name instead of the output, so a Read, Grep, tail or
// desk-wait naming that file (or one the command wrote its output to) is the command's output too.
// Subagents' calls count, since their model reads them. A command run beside another that prints cannot
// be split, so its bytes are totalled but not ranked.
//
// A treatment covers a result when its filter reads it and the command ran by itself: the hook leaves
// any other command alone. What a log holds may already be cut (a tail, Claude Code's own limit), so the
// bytes after a treatment are an estimate from the output shown, not from the whole run.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allBatches } from './batches.mjs';
import { repoSlug } from './desk-env.mjs';
import { readLogFile } from './harvest.mjs';
import { DENIED, resultsIn } from './log-tool-calls.mjs';
import { WORKER_LOG } from './worker-cost.mjs';
import { COMPACT, FORMS, RTK, classify, closingLine, findRtk, openingLine, treat } from './test-output.mjs';

const USAGE = 'usage: test-output-replay.mjs --sample <file.json> [--sessions 20] [--logs <dir>]…';
const STAGE = '4b';

export function parseArgs(argv, batchLogs = () => allBatches(repoSlug()).map((b) => join(b.state, 'logs'))) {
  const o = { sample: null, sessions: 20, logs: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!['--sample', '--sessions', '--logs'].includes(a)) throw new Error(`unknown argument ${a}\n${USAGE}`);
    if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
    const v = argv[++i];
    if (a === '--logs') o.logs.push(v);
    else if (a === '--sample') o.sample = resolve(v);
    else if (/^\d+$/.test(v) && Number(v) > 0) o.sessions = Number(v);
    else throw new Error(`--sessions must be a positive whole number, not ${v}`);
  }
  if (!o.sample) throw new Error(`--sample is required: the file that fixes which sessions are read\n${USAGE}`);
  if (!o.logs.length) o.logs = batchLogs();
  return o;
}

// ---- the sample ----------------------------------------------------------------------------------
// A log's finished sessions that started at Stage 4b, each from its desk_spawn line to the next.
// -> [{ session, at, sha256, text }]
export function stageSessions(text) {
  const out = [];
  let cur = null;
  for (const line of text.split('\n')) {
    if (line.includes('"desk_spawn"')) {
      let d = null;
      try { d = JSON.parse(line); } catch { /* part of a worker's own text */ }
      if (d?.type === 'desk_spawn') {
        cur = String(d.stage) === STAGE ? { session: d.session ?? null, at: d.at ?? null, lines: [] } : null;
        if (cur) out.push(cur);
      }
    }
    cur?.lines.push(line);
  }
  const ended = (l) => { try { return l.includes('"type":"result"') && JSON.parse(l).type === 'result'; } catch { return false; } };
  return out.filter((s) => s.at && s.lines.some(ended))
    .map(({ session, at, lines }) => { const t = lines.join('\n').trimEnd(); return { session, at, sha256: createHash('sha256').update(t).digest('hex'), text: t }; });
}

// Every such session in the folders' worker logs, or only in the logs of the tickets in `only`.
function* sessionsIn(dirs, only = null) {
  for (const dir of dirs) {
    let names;
    try { names = readdirSync(dir).sort(); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
    for (const name of names) {
      const ticket = WORKER_LOG.exec(name)?.[1];
      if (!ticket || (only && !only.has(ticket))) continue;
      for (const s of stageSessions(readLogFile(join(dir, name)))) yield { ticket, ...s };
    }
  }
}

// The sample's sessions, choosing and saving them where the file does not exist yet.
// -> { sessions: [{ ticket, session, at, text }], missing: [{ ticket, at, why }], made }
export function loadSample({ sample, sessions: count, logs }) {
  const made = !existsSync(sample);
  if (made) {
    // Each session's text is dropped as it is read: a repo's logs together are larger than Node's heap.
    const chosen = Array.from(sessionsIn(logs), ({ text, ...s }) => s).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, count); // cut-ok: a list
    if (!chosen.length) throw new Error(`no finished session that started at Stage ${STAGE} in ${logs.join(', ')}`);
    mkdirSync(dirname(sample), { recursive: true });
    writeFileSync(sample, `${JSON.stringify({ stage: STAGE, sessions: chosen }, null, 2)}\n`);
  }
  let wanted;
  try { wanted = JSON.parse(readFileSync(sample, 'utf8')).sessions; } catch (e) { throw new Error(`cannot read the sample ${sample}: ${e.message}`); }
  if (!Array.isArray(wanted) || !wanted.length) throw new Error(`the sample ${sample} lists no sessions`);
  const id = (s) => `${s.ticket} ${s.session} ${s.at}`;
  const found = new Map();
  const ids = new Set(wanted.map(id));
  for (const s of sessionsIn(logs, new Set(wanted.map((w) => w.ticket)))) if (ids.has(id(s))) found.set(id(s), s);
  const sessions = [], missing = [];
  for (const w of wanted) {
    const s = found.get(id(w));
    if (s?.sha256 === w.sha256) sessions.push(s);
    else missing.push({ ticket: w.ticket, at: w.at, why: s ? 'its log has changed since the sample was made' : 'it is not in the logs read' });
  }
  return { sessions, missing, made };
}

// ---- what the model was shown --------------------------------------------------------------------
const OUTPUT_FILE = /(?:Output is being written to|Full output saved to): (\S+?)\.?(?=\s|$)/g;
const READ_LINE = /^\s*\d+[\t→]/;
// A read of an output file as the output itself: no line numbers, no desk-wait status line.
const readBack = (tool, text) => (tool === 'Read' ? text.split('\n').map((l) => l.replace(READ_LINE, '')).join('\n') : text.replace(/^done \S+\n/, ''));

// One session's log -> { shown, commands }: the bytes of every tool result, and each test or build
// command with what the model was shown of it: classify's fields plus
// results: [{ bytes, text, exit, later }], `later` a read of its output after the command's own result.
export function testOutput(text) {
  const calls = new Map();
  const files = new Map();
  const commands = [];
  let shown = 0;
  for (const line of text.split('\n')) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type === 'assistant') {
      for (const c of d.message?.content ?? []) {
        if (c?.type !== 'tool_use' || calls.has(c.id)) continue;
        const test = c.name === 'Bash' ? classify(c.input?.command) : null;
        if (test) { calls.set(c.id, { own: { ...test, results: [] } }); continue; }
        const said = String(c.input?.command ?? c.input?.file_path ?? c.input?.path ?? '');
        const file = [...files.keys()].find((f) => said.includes(f));
        calls.set(c.id, { of: file ? files.get(file) : null, tool: c.name });
      }
      continue;
    }
    for (const { id, failed, text: body } of resultsIn(d)) {
      const bytes = Buffer.byteLength(body);
      shown += bytes;
      const call = calls.get(id);
      if (!call || call.done) continue;
      call.done = true;
      if (call.of) { call.of.results.push({ bytes, text: readBack(call.tool, body), exit: null, later: true }); continue; }
      if (!call.own || (failed && DENIED.test(body))) continue;
      const exit = failed ? /^Exit code (\d+)\n?/.exec(body) : null;
      const background = /^Command running in background\b/.test(body);
      call.own.results.push({ bytes, text: exit ? body.slice(exit[0].length) : body, exit: background ? null : exit ? Number(exit[1]) : failed ? null : 0, later: false });
      commands.push(call.own);
      // A short name written in a redirect would match any later command that holds it.
      for (const f of [...call.own.files, ...[...body.matchAll(OUTPUT_FILE)].map((m) => m[1])]) if (f.length >= 8) files.set(f, call.own);
    }
  }
  return { shown, commands };
}

// ---- the replay ----------------------------------------------------------------------------------
// What the wrapper adds to each command it runs, with a log path as long as a bench run's.
const NOTES = (r) => Buffer.byteLength(`${openingLine(`/private/tmp/desk-bench-XXXXXX/test-logs/${'0'.repeat(19)}.log`)}\n${closingLine({ ...r, rawLines: 1000 })}\n`);

// One command under one treatment. -> { covered, after, why: Map of reason -> bytes not covered }
function replayOne(c, treatment) {
  const out = { covered: 0, after: 0, why: new Map() };
  const miss = (why, bytes) => { out.after += bytes; out.why.set(why, (out.why.get(why) ?? 0) + bytes); };
  const skip = FORMS[c.form] ?? (treatment === RTK && !c.rtk ? 'rtk has no filter for the command' : null);
  let noted = false;
  for (const r of c.results) {
    if (skip) { miss(skip, r.bytes); continue; }
    const t = treat({ treatment, output: r.text, exit: r.exit, filter: c.rtk });
    if (!noted && !/^Command running in background\b/.test(r.text)) { out.after += NOTES({ exit: r.exit, ...t }); noted = true; }
    if (t.fallback) miss(/^exit \d/.test(t.fallback) ? 'failed with no failure recognised in what was shown' : t.fallback, r.bytes);
    else { out.covered += r.bytes; out.after += Buffer.byteLength(t.shown); }
  }
  return out;
}

const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);

// The sessions' logs -> the report's figures. `rtk` is findRtk's answer.
//   { sessions, shown, bytes, mixed: { runs, bytes }, rows: [{ label, kind, runs, bytes, later, compact, rtk }], compact, rtk, rtkSupported }
// with each treatment { covered, after, why }, or null for an rtk that is not there.
export function replay(texts, rtk) {
  const read = texts.map(testOutput);
  const all = read.flatMap((r) => r.commands);
  const bytesOf = (c) => sum(c.results, (r) => r.bytes);
  const ranked = all.filter((c) => c.form !== 'mixed');
  const mixed = all.filter((c) => c.form === 'mixed');
  const total = (list, treatment) => {
    const t = { covered: 0, after: 0, why: new Map() };
    for (const c of list) {
      const one = replayOne(c, treatment);
      t.covered += one.covered;
      t.after += one.after;
      for (const [why, b] of one.why) t.why.set(why, (t.why.get(why) ?? 0) + b);
    }
    return t;
  };
  const by = new Map();
  for (const c of ranked) by.set(c.label, [...(by.get(c.label) ?? []), c]);
  const figures = (list) => ({ bytes: sum(list, bytesOf), compact: total(list, COMPACT), rtk: rtk.version ? total(list, RTK) : null });
  const rows = [...by].map(([label, list]) => ({ label, kind: list[0].kind, runs: list.length, later: sum(list, (c) => sum(c.results.filter((r) => r.later), (r) => r.bytes)), ...figures(list) }))
    .sort((a, b) => b.bytes - a.bytes || a.label.localeCompare(b.label));
  return { sessions: texts.length, shown: sum(read, (r) => r.shown), mixed: { runs: mixed.length, bytes: sum(mixed, bytesOf) }, rows, ...figures(ranked),
    rtkSupported: sum(ranked.filter((c) => c.rtk), bytesOf) };
}

const kb = (b) => `${(b / 1024).toFixed(1)} KiB`;
const pct = (n, of) => (of ? `${(100 * n / of).toFixed(1)}%` : '—');

export function render(r, { sample, rtk, missing = [], made = false }) {
  const cells = (x) => [x.compact, x.rtk].flatMap((t) => (t ? [pct(t.covered, x.bytes), kb(t.after)] : ['unavailable', '—']));
  const head = ['rank', 'command', 'kind', 'runs', 'bytes shown', 'share', 'read back later', 'compact covers', 'after compact', 'rtk covers', 'after rtk'];
  const out = [`TEST AND BUILD OUTPUT IN START-4B SESSIONS — ${r.sessions} session(s), the sample ${made ? 'saved to' : 'in'} ${sample}`,
    `All tool results: ${kb(r.shown)}. Test and build commands: ${kb(r.bytes + r.mixed.bytes)} (${pct(r.bytes + r.mixed.bytes, r.shown)}).`, '',
    `| ${head.join(' | ')} |`, `|${head.map(() => '---|').join('')}`];
  r.rows.forEach((x, i) => out.push(`| ${[i + 1, x.label, x.kind, x.runs, kb(x.bytes), pct(x.bytes, r.bytes), kb(x.later), ...cells(x)].join(' | ')} |`));
  out.push(`| ${['', 'all ranked', '', sum(r.rows, (x) => x.runs), kb(r.bytes), pct(r.bytes, r.bytes), kb(sum(r.rows, (x) => x.later)), ...cells(r)].join(' | ')} |`, '');
  if (r.mixed.runs) out.push(`Not ranked: ${r.mixed.runs} command(s) that ran a test or build beside other commands, ${kb(r.mixed.bytes)}, since their output cannot be split.`);
  for (const [name, t] of [[COMPACT, r.compact], [RTK, r.rtk]]) {
    if (t) out.push(`${name} does not cover: ${[...t.why].sort((a, b) => b[1] - a[1]).map(([why, b]) => `${why} ${pct(b, r.bytes)}`).join(' · ') || 'nothing'}.`);
  }
  out.push(rtk.version ? `rtk ${rtk.version}, through rtk pipe.`
    : `rtk: unavailable (${rtk.why}), so nothing was measured for it. The commands its pipe filters name hold ${pct(r.rtkSupported, r.bytes)} of the ranked bytes.`);
  for (const m of missing) out.push(`Left out of the sample: ${m.ticket} (started ${m.at}): ${m.why}.`);
  out.push('Bytes after a treatment are estimated from the output each log shows, which may already be cut.');
  return out.join('\n');
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

if (isMain) {
  try {
    const o = parseArgs(process.argv.slice(2));
    const { sessions, missing, made } = loadSample(o);
    const rtk = findRtk();
    console.log(render(replay(sessions.map((s) => s.text), rtk), { sample: o.sample, rtk, missing, made }));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
