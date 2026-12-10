// A promise in the guide or a skill keeps its flow registry row (desk/bin/promises.mjs FLOWS), DS-1466.
// Each row carries `quote`, words of the promise as its `source` file says them (whitespace aside), so:
//
//   added    a pull request that adds a sentence to docs/guide/*.md or skills/*/SKILL.md saying a flow
//            runs on its own (PROMISE: a timer, a tick or pass step, a daily or weekly job, an install,
//            a retry) fails unless a row's quote, or a NO_ROW entry's, is in that sentence
//   removed  a row whose quote is no longer in its source file fails: the promise went, so its row
//            goes with it (or, where the promise was reworded or moved, the row's quote and source follow)
//
// A sentence is new when the base holds no sentence with the same words in any of those files, so
// moving a promise between pages adds none. The "Promised flows" section that describes the registry
// itself is not read for promises.
//
//   node tests/promises_guard.mjs --base <ref>     # the head's added promises against <ref>, and its rows
//
// CI runs it for every pull request, against its base (HEAD^1 of the merge commit). Exit 1 on a
// problem, 2 on a usage error, 0 otherwise.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { FLOWS } from '../desk/bin/promises.mjs';
import { baseArg, fileAtRef } from './prose_baseline_guard.mjs';

// The files a new promise is looked for in.
export const inScope = (path) => /^docs\/guide\/[^/]+\.md$/.test(path) || /^skills\/[^/]+\/SKILL\.md$/.test(path);

// What says a flow happens on its own: a schedule, a tick or pass doing something, an install or
// session start doing it, a later pass retrying. A sentence that matches is a promise to be registered.
export const PROMISE = new RegExp([
  '\\bevery \\d+ (seconds?|minutes?|hours?|days?)\\b',
  '\\bevery (minute|hour|day|week|night|tick)\\b',
  '\\b(each|every|a|the) (supervisor )?(tick|pass)( \\w+)? (runs|checks|compares|keeps|merges|pushes|uploads|undrafts|archives|stops|starts|restarts|records|requeues|sends|files|fills|audits|rebuilds|reruns|moves|releases|retries|drops|opens|appends|builds|resumes)\\b',
  '\\b(the|a) (next|first|later) pass( after [^,.;]+)? (\\w+ )?(runs|retries|starts|spawns|uploads|requeues|resumes|tries)\\b',
  '\\b(once|twice) (a|per|each) (day|week|night|tick|pass)\\b',
  '\\bat most (once|every)\\b',
  '\\b(runs?|checked|checks|opens?|fires?) (daily|weekly|nightly|hourly)\\b',
  '\\b(the|a|each) (daily|weekly|nightly|hourly) (run|job|maintenance window|lane|check|release)\\b',
  '\\bautomatically\\b',
  '\\bat (login|logon|session start)\\b',
].join('|'), 'i');

// Promises deliberately left without a row, because what calls for them leaves no evidence the registry
// can tell apart (docs/guide/autopilot.md, Promised flows): { quote, why }. A sentence holding one of
// these quotes is not a new promise.
export const NO_ROW = Object.freeze([]);

export const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// A markdown file's sentences, whitespace collapsed: paragraphs and list items split at each sentence
// end, a table row at each cell. Code fences and the "Promised flows" section are left out.
export function sentences(text) {
  const units = [];
  let para = [], fence = false, skipDepth = 0;
  const flush = () => { if (para.length) units.push(para.join(' ')); para = []; };
  for (const line of String(text).split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { flush(); fence = !fence; continue; }
    if (fence) continue;
    const h = /^(#+)\s+(.*)$/.exec(line);
    if (h) {
      flush();
      if (skipDepth && h[1].length <= skipDepth) skipDepth = 0;
      if (/^promised flows\b/i.test(h[2].trim())) skipDepth = h[1].length;
      continue;
    }
    if (skipDepth) continue;
    if (!line.trim()) { flush(); continue; }
    if (/^\s*\|/.test(line)) { flush(); units.push(...line.split(/(?<!\\)\|/)); continue; }
    if (/^\s*([-*+]|\d+\.)\s/.test(line)) flush();
    para.push(line);
  }
  flush();
  return units.flatMap((u) => norm(u).split(/(?<=[.!?])\s+(?=[A-Z`*_(\[§"'])/)).map(norm).filter(Boolean);
}

// The sentences of `head` ({ path: text }) that say a flow runs on its own, that no sentence of `base`
// says in the same words, and that hold no quote: [{ file, sentence }].
export function addedPromises(base, head, quotes) {
  const seen = new Set(Object.values(base).flatMap(sentences));
  const qs = quotes.map(norm).filter(Boolean);
  return Object.entries(head).flatMap(([file, text]) => sentences(text)
    .filter((s) => !seen.has(s) && PROMISE.test(s) && !qs.some((q) => s.includes(q) || q.includes(s)))
    .map((sentence) => ({ file, sentence })));
}

// The rows whose quote is not in their source file, read by `read(path)` (null for a missing file).
export function lostRows(flows, read) {
  return flows.filter((f) => {
    const text = read(String(f.source ?? '').replace(/:\d+$/, ''));
    return text == null || !f.quote || !norm(text).includes(norm(f.quote));
  });
}

export const addedReport = (a) => `${a.file}: a new promise with no flow registry row: "${a.sentence}"`;
export const lostReport = (f) => `desk/bin/promises.mjs: row ${f.id}'s quote is no longer in ${String(f.source).replace(/:\d+$/, '')}: "${f.quote}"`;

// The in-scope files as they are at <ref>, and in the working tree under `root`: { path: text }.
function filesAtRef(ref) {
  let names = [];
  try { names = execFileSync('git', ['ls-tree', '-r', '--name-only', ref, '--', 'docs/guide', 'skills'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n'); } catch { /* no such ref: an empty base */ }
  return Object.fromEntries(names.filter(inScope).map((p) => [p, fileAtRef(ref, p)]));
}
function filesInTree(root) {
  const out = {};
  const guide = join(root, 'docs/guide');
  if (existsSync(guide)) for (const f of readdirSync(guide)) if (inScope(`docs/guide/${f}`)) out[`docs/guide/${f}`] = readFileSync(join(guide, f), 'utf8');
  const skills = join(root, 'skills');
  if (existsSync(skills)) for (const d of readdirSync(skills)) if (existsSync(join(skills, d, 'SKILL.md'))) out[`skills/${d}/SKILL.md`] = readFileSync(join(skills, d, 'SKILL.md'), 'utf8');
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ref = baseArg(process.argv.slice(2), 'promises_guard.mjs');
  const root = process.cwd();
  const added = addedPromises(filesAtRef(ref), filesInTree(root), [...FLOWS.map((f) => f.quote), ...NO_ROW.map((n) => n.quote)]);
  const lost = lostRows(FLOWS, (p) => { try { return readFileSync(join(root, p), 'utf8'); } catch { return null; } });
  for (const a of added) console.log(addedReport(a));
  for (const f of lost) console.log(lostReport(f));
  if (added.length) console.log('Add a row to FLOWS in desk/bin/promises.mjs for each new promise, its `quote` taken from the sentence; or, where what calls for it leaves no evidence the registry can tell apart, add the sentence\'s words to NO_ROW in tests/promises_guard.mjs with why.');
  if (lost.length) console.log('Remove the row of each promise the docs no longer make; where the promise was reworded or moved, point the row\'s quote and source at its new words.');
  if (!added.length && !lost.length) console.log(`every promise has its flow registry row (${FLOWS.length} rows)`);
  process.exit(added.length || lost.length ? 1 : 0);
}
