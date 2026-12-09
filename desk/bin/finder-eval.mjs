// skill-eval's finder mode: replays reviewed PRs at their recorded heads through review seats on a given
// model and effort, and scores each seat's recall of the PRs' known P0 and P1 findings and its false
// positives after refutation, against a pass rule the eval file records before the run.
//
//   node skill-eval.mjs --finders --eval <evals/finders/x.json> --repo <checkout> --seat <spec> [--seat <spec>]…
//                       --max-budget-usd <usd> [--total-budget-usd <usd>] [--seed <s>] [--sample <n>]
//                       [--out <dir>] [--timeout <seconds>] [--refuter-model <model>] [--providers <file>]
//
// A seat is one of:
//   <agent>=<model>[:<effort>]           a Claude finder seat (worker-agents.mjs REVIEW_AGENTS, Bea and Ada
//                                        aside) on that model; with no effort named it runs at high
//   <agent>=<provider>/<model>[:<effort>] the same seat on that provider's endpoint, from the bench's
//                                        providers file (bench-endpoint.mjs); with no effort named none is
//                                        passed, as a Go reviewer takes none
//   codex                                `desk-codex finder` with the codex brief, at config §3b Codex
//                                        review's finder row, which `desk-codex settings` reads per PR
// A seat may be named more than once on different models: each is scored on its own.
//
// The eval file is JSON (evals/finders/README.md):
//   {"pass_rule": {"min_recall": 0.8, "max_false_positive_share": 0.2},
//    "seed": "<optional default seed>",
//    "prs": [{"id", "pr"?, "title"?, "base": <sha>, "head": <sha>, "slice"?: "misses",
//             "known": [{"id", "severity": "P0"|"P1", "file", "line", "title"?}]}]}
// An eval file with no pass_rule is refused before any run. The main set is every PR with a known
// finding and as many clean PRs (no known finding), drawn by the seed (bench-replay.mjs sampleOf), so the
// same seed picks the same PRs in the same order. PRs with "slice": "misses" (a finding desk's review
// missed and the outside reviewer later confirmed, review-misses.mjs) are scored apart from it.
//
// Each PR is checked out from --repo at its head in a worktree of its own. A Claude or endpoint seat runs
// `claude -p` there with its Phase 3 prompt (skills/desk-review/references/phase-3-find.md), the --agents
// file (worker-agents.mjs, each entry without its own model, so --model decides) passed to the session
// and the seat named with --agent, read-only tools and
// git's read commands alone. A finding matches a known one at P0 or P1 in the same file within
// LINE_SLACK lines. Every other P0 or P1 finding goes to one refuter call (Phase 4: Ada, on
// --refuter-model); those it does not reject are the seat's false positives.
//
// --max-budget-usd is each claude run's cap; a run claude stops at it is reported as not run, and so is
// one --total-budget-usd (default 20) cannot fit at its cap. A seat with any run not finished gets no
// result against the pass rule. <out>/report.md and <out>/results.json hold the report, which is also
// printed.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { FILE_SAFE, USD, readRun } from './skill-eval.mjs';
import { REVIEW_AGENTS, buildAgents } from './worker-agents.mjs';
import { sampleOf } from './bench-replay.mjs';
import { armEnv } from './bench.mjs';
import { endpointEnv, endpointOf, loadProviders, loginReach, proxyCommand, providersPath } from './bench-endpoint.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DESK_CODEX = join(HERE, 'desk-codex.mjs');
const REVIEW_REFS = join(HERE, '..', '..', 'skills', 'desk-review', 'references');
export const BAR_PATH = 'skills/desk-review/references/review-bar.md';
export const REFUTER = 'ada-devils-advocate';
export const INSTRUCTION_FILES = Object.freeze(['CLAUDE.md', 'AGENTS.md']);
export const FINDER_SEATS = Object.freeze(REVIEW_AGENTS.filter((n) => n !== REFUTER && n !== 'bea-business-analyst'));
export const CODEX = 'codex';
export const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const DEFAULT_EFFORT = 'high';
export const LINE_SLACK = 10;
export const SEVERE = Object.freeze(['P0', 'P1']);
const RULE_KEYS = Object.freeze(['min_recall', 'max_false_positive_share']);
const DEFAULT_TOTAL_USD = 20;
const SHA = /^[0-9a-f]{7,40}$/;
const READ_TOOLS = 'Read,Grep,Glob,Bash';
const ALLOWED = 'Read,Grep,Glob,Bash(git diff:*),Bash(git grep:*),Bash(git show:*),Bash(git log:*)';
const USAGE = 'usage: skill-eval.mjs --finders --eval <file.json> --repo <checkout> --seat <spec> [--seat <spec>]… --max-budget-usd <usd> [--total-budget-usd <usd>] [--seed <s>] [--sample <n>] [--out <dir>] [--timeout <seconds>] [--refuter-model <model>] [--providers <file>]';

// One --seat spec. Throws, naming it, on a seat or effort desk does not know.
export function parseSeat(spec) {
  if (spec === CODEX) return { label: CODEX, kind: 'codex', seat: CODEX, model: null, effort: null };
  if (spec.startsWith(`${CODEX}=`)) throw new Error(`seat ${spec}: codex runs at config §3b Codex review's finder row; name it as plain "codex"`);
  const m = /^([a-z][a-z0-9-]*)=([^:\s]+)(?::([a-z]+))?$/.exec(spec);
  if (!m) throw new Error(`seat ${spec} is not <agent>=<model>[:<effort>] or codex`);
  const [, seat, model, named] = m;
  if (!FINDER_SEATS.includes(seat)) throw new Error(`seat ${spec}: ${seat} is not a finder seat (${FINDER_SEATS.join(', ')}, or codex)`);
  if (named && !EFFORTS.includes(named)) throw new Error(`seat ${spec}: unknown effort ${named} (${EFFORTS.join(', ')})`);
  const kind = model.includes('/') ? 'endpoint' : 'claude';
  const effort = named ?? (kind === 'claude' ? DEFAULT_EFFORT : null);
  return { label: `${seat}@${model}:${effort ?? 'none'}`, kind, seat, model, effort };
}

// argv -> options. Throws, naming the flag, on anything missing or malformed; the budget first.
export function parseArgs(argv) {
  const o = { seats: [], total: String(DEFAULT_TOTAL_USD), timeout: '1200', refuterModel: 'opus' };
  const names = { '--eval': 'eval', '--repo': 'repo', '--max-budget-usd': 'budget', '--total-budget-usd': 'total', '--seed': 'seed', '--sample': 'sample',
    '--out': 'out', '--timeout': 'timeout', '--refuter-model': 'refuterModel', '--providers': 'providers' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--finders') continue;
    const key = argv[i] === '--seat' ? 'seat' : names[argv[i]];
    if (!key) throw new Error(`unknown argument ${argv[i]}\n${USAGE}`);
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`);
    if (key === 'seat') o.seats.push(argv[++i]); else o[key] = argv[++i];
  }
  if (o.budget == null) throw new Error('refusing to start: --max-budget-usd <usd> is required (the spend ceiling for each claude run)');
  for (const [flag, v] of [['--max-budget-usd', o.budget], ['--total-budget-usd', o.total]]) {
    if (!USD.test(v) || !(Number(v) > 0)) throw new Error(`${flag} must be a positive number of USD, not ${v}`);
  }
  if (Number(o.budget) > Number(o.total)) throw new Error(`--total-budget-usd ${o.total} cannot fit one run at --max-budget-usd ${o.budget}`);
  if (!o.eval) throw new Error(`--eval is required\n${USAGE}`);
  if (!o.repo) throw new Error(`--repo is required\n${USAGE}`);
  if (!o.seats.length) throw new Error(`at least one --seat is required\n${USAGE}`);
  for (const [flag, v] of [['--timeout', o.timeout], ...(o.sample == null ? [] : [['--sample', o.sample]])]) {
    if (!/^\d+$/.test(String(v)) || !(Number(v) > 0)) throw new Error(`${flag} must be a positive whole number, not ${v}`);
  }
  const seats = o.seats.map(parseSeat);
  const dup = seats.find((s, i) => seats.findIndex((x) => x.label === s.label) !== i);
  if (dup) throw new Error(`seat ${dup.label} is named twice`);
  return { ...o, seats, timeout: Number(o.timeout), sample: o.sample == null ? null : Number(o.sample) };
}

// The eval file, checked. Throws before any run, naming what is wrong; first of all a missing pass rule.
export function loadEvalFile(file) {
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`cannot read eval file ${file}: ${e.message}`); }
  const rule = data?.pass_rule;
  if (rule == null) throw new Error(`refusing to start: eval file ${file} records no pass_rule. Write the rule the seats are judged by (${RULE_KEYS.join(' and/or ')}) into it before the run`);
  if (typeof rule !== 'object' || Array.isArray(rule)) throw new Error(`eval file ${file}: pass_rule must be an object of ${RULE_KEYS.join(', ')}`);
  const keys = Object.keys(rule);
  const unknown = keys.find((k) => !RULE_KEYS.includes(k));
  if (unknown) throw new Error(`eval file ${file}: pass_rule has unknown key ${unknown} (${RULE_KEYS.join(', ')})`);
  if (!keys.length) throw new Error(`eval file ${file}: pass_rule names no threshold (${RULE_KEYS.join(', ')})`);
  for (const k of keys) if (typeof rule[k] !== 'number' || rule[k] < 0 || rule[k] > 1) throw new Error(`eval file ${file}: pass_rule ${k} must be a number from 0 to 1`);
  const prs = data.prs;
  if (!Array.isArray(prs) || !prs.length) throw new Error(`eval file ${file} has no "prs" array`);
  const seen = new Set();
  for (const p of prs) {
    if (typeof p?.id !== 'string' || !FILE_SAFE.test(p.id)) throw new Error(`PR id ${JSON.stringify(p?.id)} must be letters, digits, ., _ or -`);
    if (seen.has(p.id)) throw new Error(`PR id ${p.id} appears twice`);
    seen.add(p.id);
    for (const k of ['base', 'head']) if (typeof p[k] !== 'string' || !SHA.test(p[k])) throw new Error(`PR ${p.id}: ${k} must be a commit SHA`);
    if (p.slice != null && p.slice !== 'misses') throw new Error(`PR ${p.id}: slice must be "misses" or left out`);
    if (!Array.isArray(p.known)) throw new Error(`PR ${p.id}: known must be a list (empty for a clean PR)`);
    for (const [i, k] of p.known.entries()) {
      if (typeof k?.id !== 'string' || !k.id) throw new Error(`PR ${p.id}: each known finding needs an id`);
      if (p.known.findIndex((x) => x?.id === k.id) !== i) throw new Error(`PR ${p.id}: known finding id ${k.id} appears twice`);
      if (!SEVERE.includes(k.severity)) throw new Error(`PR ${p.id} finding ${k.id}: severity must be P0 or P1`);
      if (typeof k.file !== 'string' || !k.file || !Number.isInteger(k.line) || k.line < 1) throw new Error(`PR ${p.id} finding ${k.id}: needs a file and a line`);
    }
    if (p.slice === 'misses' && !p.known.length) throw new Error(`PR ${p.id}: a misses PR needs the finding its review missed`);
  }
  for (const k of ['house_asks', 'learned_checks']) if (data[k] != null && typeof data[k] !== 'string') throw new Error(`eval file ${file}: ${k} must be text`);
  return { rule, prs, seed: data.seed == null ? null : String(data.seed), asks: data.house_asks ?? null, learned: data.learned_checks ?? null };
}

// The PRs a run replays, in order: as many clean PRs as PRs with a known finding (at most `sample` of
// each), and every misses PR, each drawn by the seed.  -> { main, misses }
export function pickPrs(prs, seed, sample = null) {
  const main = prs.filter((p) => p.slice !== 'misses');
  const flagged = main.filter((p) => p.known.length);
  const clean = main.filter((p) => !p.known.length);
  const n = Math.min(flagged.length, clean.length, sample ?? Infinity);
  if (!n) throw new Error(`the replay set needs at least one PR with a known P0 or P1 finding and one clean PR (it has ${flagged.length} and ${clean.length})`);
  const picked = [...sampleOf(flagged, n, seed, 'flagged'), ...sampleOf(clean, n, seed, 'clean')];
  const misses = prs.filter((p) => p.slice === 'misses');
  return { main: sampleOf(picked, picked.length, seed, 'main'), misses: sampleOf(misses, misses.length, seed, 'misses') };
}

// ---- the prompts ---------------------------------------------------------------------------------
// The quoted paragraph phase-3-find.md gives after `marker`, word for word, without its `> `.
export function quoted(text, marker) {
  const lines = String(text).split('\n');
  const from = lines.findIndex((l) => l.includes(marker));
  if (from < 0) return null;
  const start = lines.findIndex((l, i) => i > from && /^\s*>/.test(l));
  if (start < 0) return null;
  const out = [];
  for (let i = start; i < lines.length && /^\s*>/.test(lines[i]); i++) out.push(lines[i].replace(/^\s*> ?/, ''));
  return out.join('\n');
}

const FORMAT = `FINDING
severity: P0 | P1 | P2 | PREMISE
file: <path>:<line>
title: <one line>
detail: <what breaks, or what this duplicates and where the original lives>
evidence: <file:line citations from the actual code>
suggested_fix: <specific change, or "none">`;

// A seat's Phase 3 prompt for one PR (SKILL.md *Every seat's prompt*, round 1). `codex` adds the cold
// finder's brief paragraph. `<TIP>` in the quoted paragraphs is the reviewed revision, HEAD in the
// seat's worktree, as in the diff command. `asks` and `learned` are the eval file's house asks and
// learned checks, carried verbatim after the bar as Phase 3 carries them.
export const atTip = (text) => (text == null ? null : text.replaceAll('<TIP>', 'HEAD'));
export function seatPrompt({ pr, files, bar, phase3, codex = false, asks = null, learned = null, instructions = [] }) {
  const tracing = atTip(quoted(phase3, '**Tracing a server-set value.**'));
  const cold = codex ? atTip(quoted(phase3, '### The codex cold finder')) : null;
  return [
    'You are a finder in a desk-review of the checkout you are in. Read-only: no Edit, no Write, no git state changes; describe fixes in prose only.',
    '', '## The review bar', '', bar.trim(),
    '', '## What review here consistently asks for', '', asks?.trim() || 'none',
    ...(learned?.trim() ? ['', '## Learned checks', '', learned.trim()] : []),
    '', 'The bar\'s definitions win, and the FINDING block below is the output format. Never P3.',
    '', '## The diff', '', `Run \`git diff ${pr.base}...HEAD\` yourself. Never ask for the diff to be pasted.`,
    '', '## Changed files', '', ...files.map((f) => `- ${f}`),
    '', `Repo instructions files (paths, not contents): ${instructions.length ? instructions.join(', ') : 'none'}.`,
    '', '## Intent', '', pr.title ? `${pr.title}${pr.pr ? ` (PR #${pr.pr})` : ''}` : 'No title.',
    '', pr.description?.trim() ? pr.description.trim() : 'No author-written description.',
    '', 'Round 1.', '',
    'Every behavioural claim needs a file:line in real code at HEAD; a finding about removed code cites the head line where it was. NO FINDINGS is the expected result for most changes.',
    '', FORMAT, '', 'End your answer, after the blocks or NO FINDINGS, with one line `FILES READ: <path>, <path>, …`.',
    ...(cold ? ['', cold] : []), ...(tracing ? ['', tracing] : []),
  ].join('\n');
}

// The refuter's prompt: every finding a seat raised that matches no known one (Phase 4, one Ada call).
export function refutePrompt(findings) {
  return ['Refute each code-review finding below by reading the code in this checkout. Read-only: change nothing.',
    'When genuinely uncertain, reject. Answer for every id with one line `VERDICT <id>: CONFIRMED | REJECTED`, then a `proof:` or `counter:` line.', '',
    ...findings.map((f, i) => [`${i + 1}. ${f.severity} ${f.file}:${f.line}: ${f.title}`,
      ...(f.detail ? [`   mechanism: ${f.detail}`] : []), ...(f.evidence ? [`   evidence: ${f.evidence}`] : [])].join('\n'))].join('\n');
}

// ---- reading answers -----------------------------------------------------------------------------
// A seat's FINDING blocks.  -> [{ severity, file, line, title }], or null where it answered with
// neither FINDING blocks nor NO FINDINGS (a dead seat).
export function parseFindings(reply) {
  const text = String(reply ?? '');
  const blocks = text.split(/^\s*FINDING\s*$/m).slice(1);
  if (!blocks.length) return /\bNO FINDINGS\b/.test(text) ? [] : null;
  return blocks.map((b) => {
    const field = (k) => new RegExp(`^\\s*${k}:\\s*(.*)$`, 'm').exec(b)?.[1].trim() ?? '';
    const at = /^(.+?):(\d+)/.exec(field('file').replace(/`/g, ''));
    return { severity: field('severity').toUpperCase(), file: at ? at[1] : field('file'), line: at ? Number(at[2]) : null, title: field('title'), detail: field('detail'), evidence: field('evidence') };
  });
}

// The refuter's verdict per finding id (1-based); one it gave none is UNREFUTED.
export function parseVerdicts(reply, n) {
  const got = {};
  for (const m of String(reply ?? '').matchAll(/^\s*VERDICT\s+(\d+)\s*:\s*(CONFIRMED|REJECTED)\b/gm)) got[m[1]] ??= m[2];
  return Array.from({ length: n }, (_, i) => got[i + 1] ?? 'UNREFUTED');
}

const near = (f, k) => f.file === k.file && f.line != null && Math.abs(f.line - k.line) <= LINE_SLACK;
// A run's findings against the PR's known ones.  -> { hits: [known id], extra: [finding] }
export function matchFindings(findings, known) {
  const severe = findings.filter((f) => SEVERE.includes(f.severity));
  const hits = known.filter((k) => severe.some((f) => near(f, k))).map((k) => k.id);
  const extra = severe.filter((f) => !known.some((k) => near(f, k)));
  return { hits, extra };
}

// Whether a finding's file:line exists in the checkout at head (Phase 4's anchor check).
export function anchored(wt, f) {
  const path = resolve(wt, f.file ?? '');
  if (!f.file || f.line == null || !path.startsWith(`${resolve(wt)}/`)) return false;
  try { const t = readFileSync(path, 'utf8'); return t.split('\n').length - (t.endsWith('\n') ? 1 : 0) >= f.line; } catch { return false; }
}

// ---- scoring -------------------------------------------------------------------------------------
// The 95% Wilson interval of k in n.  -> [lo, hi], or null for n = 0.
export function wilson(k, n, z = 1.96) {
  if (!n) return null;
  const p = k / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

// One seat's figures over a slice's PRs.  runs: { [prId]: run }.
export function seatScore(prs, runs) {
  let known = 0, hits = 0, fps = 0, fpPrs = 0, finished = 0;
  const unfinished = [];
  for (const p of prs) {
    const r = runs[p.id];
    if (r?.status !== 'ok') { unfinished.push({ id: p.id, status: r?.status ?? 'not run', why: r?.why ?? '' }); continue; }
    finished++;
    known += p.known.length;
    hits += r.hits.length;
    const fp = r.extra.filter((f) => f.verdict !== 'REJECTED').length;
    fps += fp;
    if (fp) fpPrs++;
  }
  return { known, hits, recall: known ? hits / known : null, recallCi: wilson(hits, known), fps, fpPrs, finished,
    fpShare: finished ? fpPrs / finished : null, fpCi: wilson(fpPrs, finished), unfinished };
}

// A seat's result against the pass rule.  -> { result: 'pass' | 'fail' | 'no result', why }
export function applyRule(rule, s) {
  if (s.unfinished.length) return { result: 'no result', why: `${s.unfinished.length} of ${s.unfinished.length + s.finished} runs did not finish` };
  const failed = [];
  if (rule.min_recall != null && !(s.recall != null && s.recall >= rule.min_recall)) failed.push(`recall ${pct(s.recall)} < ${pct(rule.min_recall)}`);
  if (rule.max_false_positive_share != null && !(s.fpShare != null && s.fpShare <= rule.max_false_positive_share)) failed.push(`PRs with a false positive ${pct(s.fpShare)} > ${pct(rule.max_false_positive_share)}`);
  return failed.length ? { result: 'fail', why: failed.join('; ') } : { result: 'pass', why: ruleText(rule) };
}

// Each seat's finds no other seat made on the same PR: a known finding it alone recalled, and a
// finding it raised that survived refutation where no other seat raised one at that place.
export function uniqueFinds(prs, results, labels) {
  const out = Object.fromEntries(labels.map((l) => [l, []]));
  for (const p of prs) {
    const ok = labels.filter((l) => results[l][p.id]?.status === 'ok');
    for (const k of p.known) {
      const by = ok.filter((l) => results[l][p.id].hits.includes(k.id));
      if (by.length === 1) out[by[0]].push(`${p.id}: known ${k.id} (${k.severity} ${k.file}:${k.line})`);
    }
    for (const l of ok) {
      for (const f of results[l][p.id].extra) {
        if (f.verdict === 'REJECTED') continue;
        const others = ok.filter((o) => o !== l && results[o][p.id].findings.some((g) => near(g, f)));
        if (!others.length) out[l].push(`${p.id}: ${f.severity} ${f.file}:${f.line} ${f.title} (${f.verdict.toLowerCase()})`);
      }
    }
  }
  return out;
}

const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
const ci = (c) => (c ? `${pct(c[0])}–${pct(c[1])}` : '—');
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
export const ruleText = (rule) => RULE_KEYS.filter((k) => rule[k] != null).map((k) => (k === 'min_recall' ? `recall ≥ ${pct(rule[k])}` : `PRs with a false positive ≤ ${pct(rule[k])}`)).join(' and ');

// ---- the report ----------------------------------------------------------------------------------
export function renderReport(run) {
  const { seats, rule, picked, results, evalFile, seed, budget, total, spent } = run;
  const labels = seats.map((s) => s.label);
  const effortOf = (s) => (s.kind === 'codex'
    ? [...new Set(Object.values(results[s.label]).map((r) => r.at).filter(Boolean))].join(', ') || 'not read'
    : s.effort ?? 'none (the endpoint takes none)');
  const out = [`# Finder eval: ${evalFile}`, '',
    `Seed ${seed} · ${picked.main.length} PRs in the main set (${picked.main.filter((p) => p.known.length).length} with a known P0 or P1, as many clean), ${picked.misses.length} in the misses slice · $${budget} cap per run · spent $${spent.toFixed(2)} of $${total}.`,
    '', `Pass rule (from the eval file, recorded before the run): ${ruleText(rule)}.`, '',
    '## Seats', '', '| Seat | Runs on | Model | Effort |', '|---|---|---|---|',
    ...seats.map((s) => `| ${s.label} | ${s.kind === 'codex' ? 'desk-codex finder' : s.kind === 'endpoint' ? 'endpoint' : 'claude'} | ${s.model ?? 'config §3b Codex review'} | ${cell(effortOf(s))} |`), '',
    '## Main set', '', 'PRs, in the order the seed drew them: ' + picked.main.map((p) => p.id).join(', '), '',
    '| Seat | Recall of known P0/P1 (95% CI) | False positives after refutation | PRs with a false positive (95% CI) | Pass rule |', '|---|---|---|---|---|'];
  const verdicts = {};
  for (const l of labels) {
    const s = seatScore(picked.main, results[l]);
    const v = applyRule(rule, s);
    verdicts[l] = { ...v, score: s };
    out.push(`| ${l} | ${s.recall == null ? '—' : `${s.hits}/${s.known} ${pct(s.recall)} (${ci(s.recallCi)})`} | ${s.fps} | ${s.finished ? `${s.fpPrs}/${s.finished} ${pct(s.fpShare)} (${ci(s.fpCi)})` : '—'} | **${v.result}**: ${cell(v.why)} |`);
  }
  out.push('', '## Unique finds', '');
  const uniq = uniqueFinds([...picked.main, ...picked.misses], results, labels);
  for (const l of labels) out.push(`### ${l}`, '', ...(uniq[l].length ? uniq[l].map((u) => `- ${cell(u)}`) : ['None.']), '');
  out.push('## Misses slice', '');
  if (!picked.misses.length) out.push('No PR in the eval file is in the misses slice.', '');
  else {
    out.push('PRs whose review missed a finding later confirmed, scored apart from the main set and not judged by the pass rule: ' + picked.misses.map((p) => p.id).join(', '), '',
      '| Seat | Recall of the missed findings (95% CI) | False positives after refutation |', '|---|---|---|');
    for (const l of labels) {
      const s = seatScore(picked.misses, results[l]);
      out.push(`| ${l} | ${s.recall == null ? '—' : `${s.hits}/${s.known} ${pct(s.recall)} (${ci(s.recallCi)})`}${s.unfinished.length ? ` · ${s.unfinished.length} not finished` : ''} | ${s.fps} |`);
    }
    out.push('');
  }
  const notFinished = labels.flatMap((l) => Object.entries(results[l]).filter(([, r]) => r.status !== 'ok').map(([id, r]) => `- ${l} on ${id}: ${r.status}${r.why ? `: ${cell(r.why)}` : ''}`));
  out.push('## Runs not finished', '', ...(notFinished.length ? notFinished : ['None.']), '');
  out.push(`A finding matches a known one at P0 or P1 in the same file within ${LINE_SLACK} lines. Every other P0 or P1 finding citing a line that exists at head went to one refuter call with its mechanism and evidence (a Claude refuter for every seat, so a Claude seat's findings are refuted same-vendor); one citing no such line is rejected unrefuted, as Phase 4's anchor check does. Those the refuter did not reject (confirmed or unrefuted) are false positives. Intervals are 95% Wilson intervals.`);
  return { text: `${out.join('\n')}\n`, verdicts, unique: uniq };
}

// ---- running -------------------------------------------------------------------------------------
const git = (repo, ...a) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: armEnv(), maxBuffer: 64 * 1024 * 1024 });

// One claude -p call in `cwd`.  -> { status, why?, reply?, cost }
function claudeCall({ prompt, agent, model, effort, endpoint, agentsFile, budget, timeout, cwd, dir, name }) {
  const args = ['-p', prompt, '--output-format', 'json', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence',
    '--permission-mode', 'dontAsk', '--tools', READ_TOOLS, '--allowedTools', ALLOWED, '--agents', agentsFile, '--agent', agent,
    '--model', endpoint ? endpoint.model : model, ...(effort ? ['--effort', effort] : []), '--max-budget-usd', String(budget)];
  let command = ['claude'], env = armEnv();
  if (endpoint) {
    const configDir = join(dir, `${name}-claude-config`);
    mkdirSync(configDir, { recursive: true });
    env = endpointEnv(env, endpoint, configDir);
    const reach = loginReach(env);
    if (reach) return { status: 'failed', why: `refusing the endpoint seat: ${reach}`, cost: null };
    command = proxyCommand(endpoint.keyFile, '-', 'claude');
  }
  const p = spawnSync(command[0], [...command.slice(1), ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeout * 1000, killSignal: endpoint ? 'SIGTERM' : 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(join(dir, `${name}.json`), `${p.stdout ?? ''}${p.stderr ? `\n--- stderr ---\n${p.stderr}` : ''}`);
  const r = readRun(p, timeout);
  // An endpoint run spends nothing of the budget (bench-endpoint.mjs); a claude run that reports no cost counts as its cap.
  const cost = endpoint ? null : r.cost ?? budget;
  if (r.ok) return { status: 'ok', reply: r.reply, cost };
  if (/budget/i.test(r.why)) return { status: 'not run', why: `stopped at its $${budget} per-run cap (${r.why})`, cost };
  return { status: 'failed', why: r.why, cost };
}

// One codex seat call through desk-codex finder, and the model and effort it ran at.
function codexCall({ prompt, pr, wt, timeout, dir }) {
  const at = spawnSync(process.execPath, [DESK_CODEX, 'settings', '--cd', wt, '--base', pr.base], { encoding: 'utf8' });
  const finder = /\bfinder=(\S+)/.exec(at.stdout ?? '')?.[1] ?? null;
  const brief = join(dir, 'codex-brief.txt');
  writeFileSync(brief, prompt);
  const p = spawnSync(process.execPath, [DESK_CODEX, 'finder', '--cd', wt, '--base', pr.base,
    `Read the review brief in ${brief} and do exactly what it says. Answer only with FINDING blocks or NO FINDINGS, then its FILES READ line.`],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: (timeout + 30) * 1000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(join(dir, 'codex.txt'), `${p.stdout ?? ''}${p.stderr ? `\n--- stderr ---\n${p.stderr}` : ''}`);
  const last = String(p.stderr ?? '').trim().split('\n').filter((l) => l.startsWith('desk-codex:')).pop() ?? '';
  if (p.error) return { status: 'failed', why: p.error.code === 'ETIMEDOUT' ? `timed out after ${timeout}s` : p.error.message, at: finder };
  if (p.status !== 0) return { status: 'failed', why: `desk-codex exited ${p.status}${last ? ` (${last.replace(/^desk-codex: /, '')})` : ''}`, at: finder };
  return { status: 'ok', reply: p.stdout, at: finder, cost: null };
}

export function runFinderEval(o, log = () => {}) {
  const ev = loadEvalFile(o.eval);
  const seed = o.seed ?? ev.seed ?? String(Date.now());
  const picked = pickPrs(ev.prs, seed, o.sample);
  const repo = resolve(o.repo);
  if (git(repo, 'rev-parse', '--git-dir').status !== 0) throw new Error(`--repo ${repo} is not a git checkout`);
  const out = resolve(o.out || `finder-eval-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')}`);
  mkdirSync(out, { recursive: true });
  // The agents file every Claude session is given, from the repo's .claude/agents and ~/.claude/agents.
  const need = [...new Set([...o.seats.filter((s) => s.kind !== 'codex').map((s) => s.seat), REFUTER])];
  const { agents, missing } = buildAgents({ home: process.env.HOME || homedir(), wt: repo });
  const gone = missing.filter((m) => need.some((n) => m.startsWith(`${n} `)));
  if (gone.length) throw new Error(`refusing to start: review agent missing: ${gone.join('; ')}`);
  const agentsFile = join(out, 'agents.json');
  // Each entry without its agent file's own model, so the seat runs on the --model it is given.
  writeFileSync(agentsFile, `${JSON.stringify(Object.fromEntries(need.map((n) => { const { model, ...a } = agents[n]; return [n, a]; })), null, 2)}\n`);
  // Every endpoint seat's provider entry and key, before any run.
  const seats = o.seats.map((s) => {
    if (s.kind !== 'endpoint') return s;
    const provider = s.model.slice(0, s.model.indexOf('/'));
    const path = o.providers ? resolve(o.providers) : providersPath();
    const providers = loadProviders(path);
    if (!Object.hasOwn(providers, provider)) throw new Error(`refusing to start: seat ${s.label} is on ${provider}, and the providers file ${path} has no entry for it`);
    const e = endpointOf(providers[provider], provider, s.model.slice(s.model.indexOf('/') + 1), path);
    if (e.why) throw new Error(`refusing to start: seat ${s.label}: ${e.why}`);
    return { ...s, endpoint: e.endpoint };
  });
  const phase3 = readFileSync(join(REVIEW_REFS, 'phase-3-find.md'), 'utf8');
  const skillBar = readFileSync(join(REVIEW_REFS, 'review-bar.md'), 'utf8');
  const budget = Number(o.budget), total = Number(o.total);
  let spent = 0;
  const fits = () => spent + budget <= total + 1e-9;
  const charge = (r) => { spent += r.cost ?? 0; };
  const results = Object.fromEntries(seats.map((s) => [s.label, {}]));
  for (const pr of [...picked.main, ...picked.misses]) {
    const wt = join(out, 'work', pr.id, 'checkout');
    const missingHead = git(repo, 'cat-file', '-e', `${pr.head}^{commit}`).status !== 0 || git(repo, 'cat-file', '-e', `${pr.base}^{commit}`).status !== 0;
    if (missingHead || git(repo, 'worktree', 'add', '--detach', '--force', wt, pr.head).status !== 0) {
      for (const s of seats) results[s.label][pr.id] = { status: 'failed', why: `could not check out ${pr.head} with base ${pr.base} from ${repo}` };
      continue;
    }
    try {
      const files = git(wt, 'diff', '--name-only', `${pr.base}...HEAD`).stdout.split('\n').filter(Boolean);
      const atHead = git(wt, 'show', `HEAD:${BAR_PATH}`);
      const bar = atHead.status === 0 ? atHead.stdout : skillBar;
      // The repo's own instructions files at head (§5 Repo instructions), named in every seat's prompt.
      const instructions = INSTRUCTION_FILES.filter((f) => git(wt, 'cat-file', '-e', `HEAD:${f}`).status === 0);
      for (const s of seats) {
        const dir = join(out, 'work', pr.id, s.label.replace(/[^A-Za-z0-9._-]/g, '-'));
        mkdirSync(dir, { recursive: true });
        const prompt = seatPrompt({ pr, files, bar, phase3, codex: s.kind === 'codex', asks: ev.asks, learned: ev.learned, instructions });
        let r;
        if (s.kind === 'codex') { log(`run ${pr.id} (${s.label})`); r = codexCall({ prompt, pr, wt, timeout: o.timeout, dir }); }
        else if (!fits()) r = { status: 'not run', why: `the $${total} whole-run budget cannot fit it at its $${budget} cap ($${spent.toFixed(2)} spent)` };
        else {
          log(`run ${pr.id} (${s.label})`);
          r = claudeCall({ prompt, agent: s.seat, model: s.model, effort: s.effort, endpoint: s.endpoint, agentsFile, budget, timeout: o.timeout, cwd: wt, dir, name: 'seat' });
          charge(r);
        }
        if (r.status !== 'ok') { results[s.label][pr.id] = r; continue; }
        const findings = parseFindings(r.reply);
        if (!findings) { results[s.label][pr.id] = { status: 'failed', why: 'answered with neither FINDING blocks nor NO FINDINGS', at: r.at }; continue; }
        const m = matchFindings(findings, pr.known);
        // Phase 4's anchor check: a finding citing no line at head reaches no refuter.
        for (const f of m.extra) if (!anchored(wt, f)) f.verdict = 'REJECTED';
        const toRefute = m.extra.filter((f) => !f.verdict);
        if (toRefute.length) {
          if (!fits()) { results[s.label][pr.id] = { status: 'not run', why: `its refutation: the $${total} whole-run budget cannot fit it ($${spent.toFixed(2)} spent)`, at: r.at }; continue; }
          log(`refute ${pr.id} (${s.label}): ${toRefute.length} finding(s)`);
          const ref = claudeCall({ prompt: refutePrompt(toRefute), agent: REFUTER, model: o.refuterModel, effort: DEFAULT_EFFORT, agentsFile, budget, timeout: o.timeout, cwd: wt, dir, name: 'refute' });
          charge(ref);
          if (ref.status === 'not run') { results[s.label][pr.id] = { ...ref, why: `its refutation: ${ref.why}`, at: r.at }; continue; }
          const v = ref.status === 'ok' ? parseVerdicts(ref.reply, toRefute.length) : toRefute.map(() => 'UNREFUTED');
          toRefute.forEach((f, i) => { f.verdict = v[i]; });
        }
        results[s.label][pr.id] = { status: 'ok', at: r.at, findings, hits: m.hits, extra: m.extra };
      }
    } finally {
      git(repo, 'worktree', 'remove', '--force', wt);
      rmSync(wt, { recursive: true, force: true });
      git(repo, 'worktree', 'prune');
    }
  }
  const run = { evalFile: o.eval, seed, rule: ev.rule, seats, picked, results, budget: o.budget, total: o.total, spent };
  const report = renderReport(run);
  writeFileSync(join(out, 'results.json'), `${JSON.stringify({ ...run, seats: seats.map(({ endpoint, ...s }) => s), verdicts: report.verdicts, unique: report.unique }, null, 2)}\n`);
  const path = join(out, 'report.md');
  writeFileSync(path, report.text);
  return { ...report, path, picked, seed };
}

export function main(argv) {
  try {
    const r = runFinderEval(parseArgs(argv), (m) => console.error(m));
    process.stdout.write(r.text);
    console.log(`report: ${r.path}`);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) main(process.argv.slice(2));
