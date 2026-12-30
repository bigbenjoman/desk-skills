// A promise in the guide or a skill keeps its flow registry row (desk/bin/promises.mjs FLOWS), DS-1466.
// Each row's `source` is `<doc> "<phrase>"`, a phrase of the promise as that doc says it (whitespace
// aside, sourceParts), so:
//
//   added    a pull request that adds a sentence to docs/guide/*.md or skills/*/SKILL.md saying a flow
//            runs on its own (PROMISE: a timer, a tick or pass step, a daily or weekly job, an install,
//            a retry) fails unless a row's phrase, or a NO_ROW entry's quote, is in that sentence; a
//            phrase registers the clauses it is in, so a promise added in another clause still fails
//   removed  a row whose phrase is no longer in its doc fails: the promise went, so its row goes with
//            it (or, where the promise was reworded or moved, the row's source follows it)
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
import { FLOWS, sourceParts } from '../desk/bin/promises.mjs';
import { baseArg, fileAtRef, problemLine } from './prose_baseline_guard.mjs';

// The files a new promise is looked for in.
export const inScope = (path) => /^docs\/guide\/[^/]+\.md$/.test(path) || /^skills\/[^/]+\/SKILL\.md$/.test(path);

// Who runs a flow on their own, and what they do: an actor followed, in the same clause, by one of
// these verbs ("the merge driver reruns completed red runs", "a pass that finds … rebuilds it").
const ACTOR = '(merge driver|driver|pass|`?pass\\.mjs`?|tick|supervisor|auto-release|release watch|watchdog|`?record`? job|trip|[\\w-]+\\.yml`?)';
const DOES = '(runs|reruns|merges|moves|undrafts|uploads|pushes|archives|records|rewrites|reloads|restarts|opens|comments|pins|installs|skips|disarms|resolves|requeues|resumes|rebuilds|compares|files|fills|audits|stands behind|retries|releases|spawns|starts|stops|syncs|drops|builds|sends|sets|holds|keeps)';

// What says a flow happens on its own: a schedule, an actor above doing something, a later pass
// retrying, something done to a ticket or batch on its own. A sentence that matches is a promise to be
// registered. Every registered promise's sentence matches (tests/test_promises_guard.mjs).
export const PROMISE = new RegExp([
  `\\b(the|a|an|each|every|its) ${ACTOR}('s)?\\b[^.;|]{0,80}?\\b${DOES}\\b`,
  `(^|[\\s(/\`])${ACTOR} ${DOES}\\b`,
  '\\b(is|are) (archived|checked|moved|resumed|requeued|rebuilt|undrafted|retried|released|restarted|reloaded)\\b',
  '\\b(reloads|restarts|reruns|undrafts|requeues|rebuilds) (each|every|it|them|the|a)\\b',
  '\\bkeeps [^.;|]{0,40}\\brunning\\b',
  '\\b\\w+ing\\b[^.;|]{0,40}\\bevery (pass|tick)\\b',
  '\\brun once (at|per)\\b',
  '\\bonce (a|each) [^.;|]{0,40}\\b(has passed|passes)\\b',
  '\\b(stays open|waits until|before it spawns|graduates?)\\b',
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
// can tell apart (docs/guide/autopilot.md, Promised flows): { quote, why }. A clause holding one of
// these quotes is not a new promise.
export const NO_ROW = Object.freeze([
  { quote: 'resume it: a capacity hold is released, a park requeued',
    why: "desk-q's `u` key (DS-1501): the person presses it, so nothing runs on its own and there is no flow to watch" },
  { quote: 'a batch that has work again first (a ticket running or waiting to run, a ticket PR open) loses that stop, and the repo\'s driver covers it again',
    why: 'a stop left standing beside unmerged PRs reads the same as a finished batch whose queue has yet to record them merged; only the archive check, which asks GitHub, tells the two apart (tests/test_batch.mjs covers the lift)' },
  { quote: 'the auto-release re-runs the shards that did not pass, once, as soon as no other macOS run, on any branch, is queued or running',
    why: 'the log line a timed-out shard leaves here reads the same when another computer re-ran it or a newer run settled it; one never re-run is caught by the ci-main-red flow, which calls main red 3 hours on (tests/test_release.sh covers the re-run)' },
  { quote: 'When the auto-release starts the lane itself, it names the newest commit on main whose Linux run passed',
    why: 'the wait on macOS that calls for it reads the same in the log whether or not a lane run passed without a pass this desk can count; a lane never started leaves nothing installed, which the release stall finding raises (tests/test_release.sh covers the start)' },
  { quote: 'How each finished triage ended and the listings of old log folders are kept the same way',
    why: 'a screen that read a file again and one that answered from what was kept show the same thing and log nothing, so there is no flow to watch (tests/test_seen_disk.mjs covers both reads)' },
  { quote: 'an old log folder is checked in full again after 10 minutes',
    why: 'as the entry above: the check shows and logs nothing (tests/test_seen_disk.mjs covers it)' },
  { quote: 'the pass sends the head for review again once a Codex model can run, at most twice, and then it is yours',
    why: 'the try it sends is logged as any other review try is, so the log cannot tell one that never went out from a head with no such review (tests/test_codex_seat.mjs covers the send, the wait and the limit)' },
]);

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

const JOINER = '(?:and|or|then|but|so|plus|while|which|as well as)';
const SUBORDINATE = '(?:that|when|whenever|where|if|unless|before|after|until|because|once(?! (?:a|per|each|every|at) ))';
const BREAK = new RegExp(`[,;:—]\\s+|\\s+(?=\\()|(?<=\\))\\s+|\\s+(?=(?:${JOINER}|${SUBORDINATE})\\s)`, 'gi');
const WHEN = '(?:every (?:\\d+ )?\\w+|(?:once|twice) (?:a|per|each) \\w+|daily|weekly|nightly|hourly|automatically|at (?:login|logon|session start))';
// A clause that only says when: part of the promise beside it, not one of its own.
const SCHEDULE = new RegExp(`^(${JOINER} )?${WHEN}[.!?]?$`, 'i');
const SCHEDULED = new RegExp(`\\b${WHEN}`, 'i');
const SUBJECT = new RegExp(`\\b(?:the|a|an|each|every|its) ${ACTOR}`, 'i');
const VERB_FIRST = new RegExp(`^((${JOINER}|${SUBORDINATE}) )?((then|also|\\w+ly) )*${DOES}\\b`, 'i');
// An item of a list ("deleting stale worktrees"), a promise where the list's one schedule covers a registered item.
const LIST_ITEM = new RegExp(`^(${JOINER} )?((such as|including) )?(\\w+ly )*\\w+ing\\b`, 'i');

// A sentence's clauses, as [start, end) offsets.
function clauses(s) {
  const out = [];
  let from = 0;
  for (const m of [...s.matchAll(BREAK), { index: s.length, 0: '' }]) {
    if (m.index > from) out.push({ start: from, end: m.index });
    from = m.index + m[0].length;
  }
  const when = (c) => SCHEDULE.test(s.slice(c.start, c.end));
  return out.reduce((all, c) => {
    const last = all.at(-1);
    if (last && (when(c) || when(last))) last.end = c.end; else all.push({ ...c });
    return all;
  }, []);
}
const clauseKey = (text) => text.replace(new RegExp(`^[(\\s]*(${JOINER}\\s+)?`, 'i'), '').replace(/[).!?\s]+$/, '').toLowerCase();

// Each run of neighbouring clauses in `s` that reads as a promise, where no clause of it holds any of a
// quote in `held` or is in `known` (clauseKey's of the base).
function unheldPromises(s, held, known) {
  const spans = [];
  for (const q of held) for (let i = s.indexOf(q); i >= 0; i = s.indexOf(q, i + 1)) spans.push([i, i + q.length]);
  const cs = clauses(s).map((c) => ({ ...c, text: s.slice(c.start, c.end), held: spans.some(([a, b]) => a < c.end && c.start < b) }));
  const list = SCHEDULED.test(s) && cs.some((c) => c.held && LIST_ITEM.test(c.text));
  const runs = [];
  let run = null;
  for (const c of cs) {
    const { text } = c;
    if (c.held || known.has(clauseKey(text))) { run = null; continue; }
    if (!run) runs.push(run = { start: c.start, end: c.end, carried: false });
    run.end = c.end;
    run.carried ||= (VERB_FIRST.test(text) && SUBJECT.test(s.slice(0, c.start))) || (list && LIST_ITEM.test(text));
  }
  return runs.map((r) => ({ text: s.slice(r.start, r.end), carried: r.carried })).filter((r) => r.carried || PROMISE.test(r.text)).map((r) => r.text);
}

// The sentences of `head` ({ path: text }) that say a flow runs on its own and that no sentence of
// `base` says in the same words: whole where one holds none of `quotes` (the rows' phrases and NO_ROW's
// quotes), else its clauses that no quote reaches: [{ file, sentence }].
export function addedPromises(base, head, quotes) {
  const before = Object.values(base).flatMap(sentences);
  const seen = new Set(before);
  const known = new Set(before.flatMap((s) => clauses(s).map((c) => clauseKey(s.slice(c.start, c.end)))));
  const qs = quotes.map(norm).filter(Boolean);
  return Object.entries(head).flatMap(([file, text]) => sentences(text)
    .filter((s) => !seen.has(s) && PROMISE.test(s) && !qs.some((q) => q.includes(s)))
    .flatMap((s) => {
      const held = qs.filter((q) => s.includes(q));
      return held.length ? unheldPromises(s, held, known) : [s];
    })
    .map((sentence) => ({ file, sentence })));
}

// The rows whose phrase is not in their doc, read by `read(path)` (null for a missing file), or whose
// source cites no `<doc> "<phrase>"`.
export function lostRows(flows, read) {
  return flows.filter((f) => {
    const s = sourceParts(f.source);
    const text = s && read(s.doc);
    return text == null || !norm(text).includes(norm(s.phrase));
  });
}

// Each row's phrase, the words a sentence holding it is registered by. sentences() reads a table row
// cell by cell, so a phrase quoted across cells (`| `key` | the driver skips …`) registers by its
// longest cell.
export const rowPhrases = (flows) => flows.map((f) => {
  const phrase = sourceParts(f.source)?.phrase;
  return phrase && phrase.split(/(?<!\\)\|/).map(norm).reduce((a, b) => (b.length > a.length ? b : a), '');
});

export const addedReport = (a) => `${a.file}: a new promise with no flow registry row: "${a.sentence}"`;
export const lostReport = (f) => `desk/bin/promises.mjs: row ${f.id}'s source is no longer in its doc: ${f.source}`;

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
  const added = addedPromises(filesAtRef(ref), filesInTree(root), [...rowPhrases(FLOWS), ...NO_ROW.map((n) => n.quote)]);
  const lost = lostRows(FLOWS, (p) => { try { return readFileSync(join(root, p), 'utf8'); } catch { return null; } });
  for (const a of added) console.log(problemLine(a.file, addedReport(a)));
  for (const f of lost) console.log(problemLine('desk/bin/promises.mjs', lostReport(f)));
  if (added.length) console.log('Add a row to FLOWS in desk/bin/promises.mjs for each new promise, its `source` quoting a phrase of the words shown; or, where what calls for it leaves no evidence the registry can tell apart, add the sentence\'s words to NO_ROW in tests/promises_guard.mjs with why.');
  if (lost.length) console.log('Remove the row of each promise the docs no longer make; where the promise was reworded or moved, point the row\'s source at its new words.');
  if (!added.length && !lost.length) console.log(`every promise has its flow registry row (${FLOWS.length} rows)`);
  process.exit(added.length || lost.length ? 1 : 0);
}
