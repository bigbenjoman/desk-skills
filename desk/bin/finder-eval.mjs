// skill-eval's finder mode: replays reviewed PRs at their recorded heads through review seats on a given
// model and effort, and scores each seat's recall of the PRs' known P0 and P1 findings and its false
// positives after refutation, against a pass rule the eval file records before the run.
//
//   node skill-eval.mjs --finders --eval <evals/finders/x.json> --repo <checkout> --seat <spec> [--seat <spec>]…
//                       --max-budget-usd <usd> [--total-budget-usd <usd>] [--seed <s>] [--sample <n>]
//                       [--out <dir>] [--timeout <seconds>] [--refuter-model <model>|codex] [--providers <file>]
//                       [--compare-reading | --compare-models [--last-run <results.json>] [--pair-usd <usd>]]
//
// A seat is one of:
//   <agent>=<model>[:<effort>]           a Claude finder seat (worker-agents.mjs REVIEW_AGENTS, Bea and Ada
//                                        aside, or simplicity) on that model; with no effort named it runs
//                                        at high
//   <agent>=<provider>/<model>[:<effort>] the same seat on that provider's endpoint, from the bench's
//                                        providers file (bench-endpoint.mjs); with no effort named none is
//                                        passed, as a Go reviewer takes none
//   codex                                `desk-codex finder` with the codex brief, at config §3b Codex
//                                        review's finder row, which `desk-codex settings` reads per PR
// `simplicity` has no agent file: its instructions are the installed desk-kiss SKILL.md, whose Phases 2-5 its
// brief tells it to run (skills/desk-review/references/phase-2-route.md, *The simplicity finder*).
// A seat may be named more than once on different models: each is scored on its own.
// A Claude seat and the refuter run on Opus, Sonnet or Haiku, by family or by any version of one, which
// runs that family's newest model (claude-policy.mjs fixedClaude); any other model, and Fable on an
// endpoint, is refused before any run. A run on another family's model has failed, and the report gives
// the model each Claude seat ran on. An endpoint seat is held (worker-policy.mjs claudeHold), so its
// runs fail unstarted.
//
// The eval file is JSON (evals/finders/README.md):
//   {"pass_rule": {"min_recall": 0.8, "max_false_positive_share": 0.2},
//    "seed": "<optional default seed>",
//    "prs": [{"id", "pr"?, "title"?, "base": <sha>, "head": <sha>, "slice"?: "misses",
//             "known": [{"id", "severity": "P0"|"P1", "file", "line", "title": "<what the bug is>",
//                        "found_by"?: [{"reviewer": "<role>", "model"}]}]}]}
// An eval file with no pass_rule is refused before any run. The main set is every PR with a known
// finding, at the first of its entries that has one, and as many clean PRs (no known finding; all of them when there are fewer), at most --sample
// of each, drawn by the seed (bench-replay.mjs sampleOf); the report names the rest. The same seed picks the same PRs in the same order. PRs with "slice": "misses" (a finding desk's review
// missed and the outside reviewer later confirmed, review-misses.mjs) are scored apart from it.
//
// Each PR is checked out from --repo at its head in a worktree of its own. A Claude or endpoint seat runs
// `claude -p` there with its Phase 3 prompt (skills/desk-review/references/phase-3-find.md), the --agents
// file (worker-agents.mjs, each entry without its own model, so --model decides) passed to the session
// and the seat named with --agent, read-only tools and
// git's read commands alone. Every P0 or P1 finding goes to one refuter call (Phase 4: Ada, on
// --refuter-model), asked once more for any it left unanswered. Beside a finding in a known bug's file within
// LINE_SLACK lines of it, the refuter is shown that bug and says whether the two are the same: a known bug is
// recalled by a finding it confirms as the same bug. Any other finding it confirms is a false positive.
// With --refuter-model codex, Codex refutes in Ada's place, one finding a call, through the call a live
// round makes (`codex-exec.mjs review`, on Codex alone); a probe it does not answer refuses the run.
//
// --max-budget-usd is each claude run's cap; a run claude stops at it is reported as not run, and so is
// one --total-budget-usd (default 20) cannot fit at its cap. Only metered claude runs (Claude seats and
// a Claude refuter) are budgeted: an endpoint or codex seat spends none of it, so it still runs once the
// budget is spent (a finding it raises still needs the refuter). A seat with any run not finished gets no
// result against the pass rule.
//
// --compare-reading runs each seat, Claude seats alone, twice on every PR: `current`, the live prompt, and
// `shorter`, the same prompt with READ_LESS after it. The seed draws which goes first on each PR, since the
// second can read the first's prompt cache. A pair starts only while both its runs fit the budget, and a pair with
// either run not finished is left out of the comparison and counted. The live prompt never holds READ_LESS.
//
// --compare-models runs each seat, named on opus, on Opus and on Sonnet in the same pairs, the same in all else.
// A seat's pairs are the PRs holding a known bug its own reviewer found on Opus (`found_by`, ownPrs), and clean
// ones; it replays no misses PR. Each seat passes or not alone: it passes where Opus confirmed one of those bugs in
// MIN_PAIRS finished pairs or more and Sonnet missed no known bug Opus confirmed. The report gives the model version, effort and instructions of each.
// It starts only where it can reach a verdict (verdictFault): each seat has MIN_PAIRS such PRs in the --repo checkout,
// and the whole-run budget fits MIN_PAIRS pairs of each at what a pair last cost. That is read from --last-run's
// results.json, else from the newest one a `levers replay` event of the --repo repo names; for a seat with neither,
// --pair-usd is the person's estimate. The budget goes to those MIN_PAIRS pairs first, then to the seat's other
// PRs, then to the clean ones.
//
// <out>/report.md and <out>/results.json hold the report, which is also printed.
import { claudeHold } from './worker-policy.mjs';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { FILE_SAFE, USD, claudeArgs, needModel, readFamilyRun, readRun } from './skill-eval.mjs';
import { reviewBar, reviewParts, seatBrief, tracingRule } from './bench-arm2.mjs';
import { filesRead, parseFindings } from './seat-answer.mjs';
import { REVIEW_AGENTS, REVIEW_ROLES, buildAgents, parseAgent } from './worker-agents.mjs';
import { claudeModel } from './claude-policy.mjs';
import { read as readLevers } from './lever-log.mjs';
import { sampleOf } from './bench-replay.mjs';
import { armEnv, armOrder, fixedCall } from './bench.mjs';
import { endpointEnv, endpointOf, loadProviders, loginReach, proxyCommand, providersPath } from './bench-endpoint.mjs';
import { EFFORTS, childRepoEnv, ownerRepoFromUrl, skillsDir, slugOf } from './desk-env.mjs';
import { credentialDenies } from './worker-endpoint.mjs';
import { splitModel } from './endpoint-subscriptions.mjs';
import { plural } from './page-words.mjs';
import { wilson } from './quantile.mjs';
import { lastResult, resultTokens } from './worker-cost.mjs';
import { CODEX_PROBE_PROMPT } from './prompt-openings.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DESK_CODEX = join(HERE, 'desk-codex.mjs');
const CODEX_EXEC = join(HERE, 'codex-exec.mjs');
// desk-review's own files: this checkout's, beside desk/bin, else the installed skill's.
const reviewDir = () => [join(HERE, '..', '..', 'skills'), skillsDir()].map((d) => join(d, 'desk-review')).find((d) => existsSync(join(d, 'SKILL.md'))) ?? join(skillsDir(), 'desk-review');
export const REFUTER = 'ada-devils-advocate';
export const INSTRUCTION_FILES = Object.freeze(['CLAUDE.md', 'AGENTS.md']);
const SIMPLICITY = 'simplicity';
export const FINDER_SEATS = Object.freeze([...REVIEW_AGENTS.filter((n) => n !== REFUTER && n !== 'bea-business-analyst'), SIMPLICITY]);
export const CODEX = 'codex';
export const DEFAULT_EFFORT = 'high';
export const LINE_SLACK = 10;
export const SEVERE = Object.freeze(['P0', 'P1']);
// The one paragraph the shorter version of a seat's prompt adds.
const READ_LESS = 'Read the diff and the changed files; open another file only to prove or disprove a specific claim. The rule above on a value an API or server state sets still holds: read where that value is set.';
export const MIN_PAIRS = 20;
const MODELS = '--compare-models';
const RULE_KEYS = Object.freeze(['min_recall', 'max_false_positive_share']);
const DEFAULT_TOTAL_USD = 20;
const SHA = /^[0-9a-f]{7,40}$/;
const READ_TOOLS = 'Read,Grep,Glob,Bash';
const ALLOWED = 'Read,Grep,Glob,Bash(git diff:*),Bash(git grep:*),Bash(git show:*),Bash(git log:*)';
const USAGE = 'usage: skill-eval.mjs --finders --eval <file.json> --repo <checkout> --seat <spec> [--seat <spec>]… --max-budget-usd <usd> [--total-budget-usd <usd>] [--seed <s>] [--sample <n>] [--out <dir>] [--timeout <seconds>] [--refuter-model <model>|codex] [--providers <file>] [--compare-reading | --compare-models [--last-run <results.json>] [--pair-usd <usd>]]';

// One --seat spec. Throws, naming it, on a seat or effort desk does not know.
export function parseSeat(spec) {
  if (spec === CODEX) return { label: CODEX, kind: 'codex', seat: CODEX, model: null, effort: null };
  if (spec.startsWith(`${CODEX}=`)) throw new Error(`seat ${spec}: codex runs at config §3b Codex review's finder row; name it as plain "codex"`);
  const m = /^([a-z][a-z0-9-]*)=([^:\s]+)(?::([a-z]+))?$/.exec(spec);
  if (!m) throw new Error(`seat ${spec} is not <agent>=<model>[:<effort>] or codex`);
  const [, seat, model, named] = m;
  if (!FINDER_SEATS.includes(seat)) throw new Error(`seat ${spec}: ${seat} is not a finder seat (${FINDER_SEATS.join(', ')}, or codex)`);
  if (named && !EFFORTS.includes(named)) throw new Error(`seat ${spec}: unknown effort ${named} (${EFFORTS.join(', ')})`);
  if (model.startsWith('/')) throw new Error(`seat ${spec}: ${model} names no provider before its slash (<provider>/<model>)`);
  const kind = splitModel(model).provider ? 'endpoint' : 'claude';
  const effort = named ?? (kind === 'claude' ? DEFAULT_EFFORT : null);
  return { label: `${seat}@${model}:${effort ?? 'none'}`, kind, seat, model, effort };
}

// Each comparison's second run of a seat, which `pairOf` ties to the first.
const COMPARE = Object.freeze({
  '--compare-reading': (s) => ({ ...s, label: `${s.label} (shorter)`, pairOf: s.label, shorter: true }),
  [MODELS]: (s) => {
    if (s.model !== 'opus') throw new Error(`${MODELS} runs each seat on Opus and on Sonnet: name it ${s.seat}=opus, not ${s.label}`);
    return { ...s, model: 'sonnet', label: `${s.seat}@sonnet:${s.effort}`, pairOf: s.label };
  },
});

// argv -> options. Throws, naming the flag, on anything missing or malformed; the budget first.
export function parseArgs(argv) {
  const o = { seats: [], total: String(DEFAULT_TOTAL_USD), timeout: '1200', refuterModel: 'opus' };
  const names = { '--eval': 'eval', '--repo': 'repo', '--max-budget-usd': 'budget', '--total-budget-usd': 'total', '--seed': 'seed', '--sample': 'sample',
    '--out': 'out', '--timeout': 'timeout', '--refuter-model': 'refuterModel', '--providers': 'providers', '--last-run': 'lastRun', '--pair-usd': 'pairUsd' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--finders') continue;
    if (Object.hasOwn(COMPARE, argv[i])) {
      if (o.compare && o.compare !== argv[i]) throw new Error(`${o.compare} and ${argv[i]} cannot run together`);
      o.compare = argv[i];
      continue;
    }
    const key = argv[i] === '--seat' ? 'seat' : names[argv[i]];
    if (!key) throw new Error(`unknown argument ${argv[i]}\n${USAGE}`);
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`);
    if (key === 'seat') o.seats.push(argv[++i]); else o[key] = argv[++i];
  }
  if (o.budget == null) throw new Error('refusing to start: --max-budget-usd <usd> is required (the spend ceiling for each claude run)');
  for (const [flag, v] of [['--max-budget-usd', o.budget], ['--total-budget-usd', o.total], ...(o.pairUsd == null ? [] : [['--pair-usd', o.pairUsd]])]) {
    if (!USD.test(v) || !(Number(v) > 0)) throw new Error(`${flag} must be a positive number of USD, not ${v}`);
  }
  // A model comparison's cap is checked with the least it could cost (verdictFault).
  if (o.compare !== MODELS && Number(o.budget) > Number(o.total)) throw new Error(`--total-budget-usd ${o.total} cannot fit one run at --max-budget-usd ${o.budget}`);
  if (!o.eval) throw new Error(`--eval is required\n${USAGE}`);
  if (!o.repo) throw new Error(`--repo is required\n${USAGE}`);
  if (!o.seats.length) throw new Error(`at least one --seat is required\n${USAGE}`);
  for (const [flag, v] of [['--timeout', o.timeout], ...(o.sample == null ? [] : [['--sample', o.sample]])]) {
    if (!/^\d+$/.test(String(v)) || !(Number(v) > 0)) throw new Error(`${flag} must be a positive whole number, not ${v}`);
  }
  for (const [flag, v] of [['--last-run', o.lastRun], ['--pair-usd', o.pairUsd]]) if (v != null && o.compare !== MODELS) throw new Error(`${flag} is for ${MODELS} alone`);
  if (o.compare === MODELS && o.sample != null && Number(o.sample) < MIN_PAIRS) throw new Error(`--sample ${o.sample} is too few for ${MODELS}: a reviewer needs ${MIN_PAIRS} PRs holding a bug it found`);
  const seats = o.seats.map(parseSeat);
  const dup = seats.find((s, i) => seats.findIndex((x) => x.label === s.label) !== i);
  if (dup) throw new Error(`seat ${dup.label} is named twice`);
  if (o.compare) {
    const other = seats.find((s) => s.kind !== 'claude');
    if (other) throw new Error(`${o.compare} takes Claude seats alone, not ${other.label}`);
    if (o.compare !== MODELS && 2 * Number(o.budget) > Number(o.total)) throw new Error(`--total-budget-usd ${o.total} cannot fit one pair: ${o.compare} runs each seat twice at up to --max-budget-usd ${o.budget}`);
  }
  return { ...o, seats: o.compare ? seats.flatMap((s) => [s, COMPARE[o.compare](s)]) : seats, timeout: Number(o.timeout), sample: o.sample == null ? null : Number(o.sample) };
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
      if (typeof k.title !== 'string' || !k.title.trim()) throw new Error(`PR ${p.id} finding ${k.id}: needs a title saying what the bug is, which the refuter compares a finding with`);
      if (k.found_by != null && !(Array.isArray(k.found_by) && k.found_by.every((f) => [f?.reviewer, f?.model].every((v) => typeof v === 'string' && v)))) throw new Error(`PR ${p.id} finding ${k.id}: found_by must list each reviewer that found it as {reviewer, model}`);
    }
    if (p.slice === 'misses' && !p.known.length) throw new Error(`PR ${p.id}: a misses PR needs the finding its review missed`);
  }
  for (const k of ['house_asks', 'learned_checks']) if (data[k] != null && typeof data[k] !== 'string') throw new Error(`eval file ${file}: ${k} must be text`);
  return { rule, prs, seed: data.seed == null ? null : String(data.seed), asks: data.house_asks ?? null, learned: data.learned_checks ?? null };
}

// The first of `prs` for each PR: a set can hold one PR at the commit of each review that found a bug in it.
const oncePerPr = (prs) => prs.filter((p, i) => p.pr == null || prs.findIndex((x) => x.pr === p.pr) === i);

// The PRs a run replays, in order: every PR with a known finding and as many clean PRs (at most `sample`
// of each), and every misses PR, each drawn by the seed. `leftOut` is the rest of the main set.
// -> { main, misses, leftOut }
export function pickPrs(prs, seed, sample = null) {
  const main = prs.filter((p) => p.slice !== 'misses');
  const flagged = oncePerPr(main.filter((p) => p.known.length));
  const clean = main.filter((p) => !p.known.length);
  if (!flagged.length || !clean.length) throw new Error(`the replay set needs at least one PR with a known P0 or P1 finding and one clean PR (it has ${flagged.length} and ${clean.length})`);
  const n = Math.min(flagged.length, sample ?? Infinity);
  const picked = [...sampleOf(flagged, n, seed, 'flagged'), ...sampleOf(clean, Math.min(n, clean.length), seed, 'clean')];
  const misses = prs.filter((p) => p.slice === 'misses');
  const ids = new Set(picked.map((p) => p.id));
  return { main: sampleOf(picked, picked.length, seed, 'main'), misses: sampleOf(misses, misses.length, seed, 'misses'), leftOut: main.filter((p) => !ids.has(p.id)) };
}

// ---- a model comparison's PRs and cost -----------------------------------------------------------
// The role a seat's findings are kept under in a review.
export const roleOf = (seat) => REVIEW_ROLES[seat] ?? seat;
// Whether `seat`'s reviewer, running on Opus, found known bug `k`.
const foundBy = (seat) => (k) => (k.found_by ?? []).some((f) => f.reviewer === roleOf(seat) && claudeModel(f.model) === 'opus');
// The main set's PRs holding a bug `seat`'s reviewer found on Opus, each once.
export const ownPrs = (prs, seat) => oncePerPr(prs.filter((p) => p.slice !== 'misses' && p.known.some(foundBy(seat))));

// The PRs a model comparison replays for `names` (seat names), and the order it runs them in: MIN_PAIRS of each
// seat's own (ownPrs), then the rest of them, then as many clean PRs as the seat with most has, for every seat.
// Each list, at most `sample` long, is drawn by the seed.
// -> { main, misses: [], leftOut, plan: [{ pr, names: [seat] }] }
export function pickOwn(prs, names, seed, sample = null) {
  const draw = (list, n, type) => sampleOf(list, Math.min(n, list.length, sample ?? Infinity), seed, type);
  const own = names.map((name) => ({ name, prs: draw(ownPrs(prs, name), Infinity, `own:${name}`) }));
  const clean = draw(prs.filter((p) => p.slice !== 'misses' && !p.known.length), Math.max(...own.map((o) => o.prs.length)), 'clean');
  const turns = (lists) => {
    const all = [...new Set(lists.flatMap((l) => l.prs))];
    return sampleOf(all, all.length, seed, 'main').map((pr) => ({ pr, names: lists.filter((l) => l.prs.includes(pr)).map((l) => l.name) }));
  };
  const plan = [
    ...turns(own.map((o) => ({ ...o, prs: o.prs.slice(0, MIN_PAIRS) }))), // cut-ok: a list
    ...turns(own.map((o) => ({ ...o, prs: o.prs.slice(MIN_PAIRS) }))),
    ...turns(names.map((name) => ({ name, prs: clean }))),
  ];
  const main = [...new Set(plan.map((t) => t.pr))];
  return { main, misses: [], leftOut: prs.filter((p) => !main.includes(p)), plan };
}

// What a finished pair of `seat` cost in a comparison's results.json, or null where it holds none. The refuter's
// share is left out where this run's refuter, Codex, is not metered. Where this run's is, a run Codex refuted
// gives no cost: its refuter's is not recorded.
function pairCostIn(data, seat, byCodex) {
  const m = data?.compare === MODELS && Array.isArray(data.models) ? data.models.find((x) => x?.seat === seat) : null;
  if (!(m?.pairs > 0) || (!byCodex && [m.opus, m.sonnet].some((s) => s?.refuterCost == null))) return null;
  const usd = [m.opus, m.sonnet].reduce((n, s) => n + Number(s?.cost) + (byCodex ? 0 : Number(s.refuterCost)), 0) / m.pairs;
  return usd > 0 && Number.isFinite(usd) ? usd : null;
}

// What a pair of `seat` last cost, and where that was read, or null with none recorded.  -> { usd, from } | null
function lastPairCost(seat, { lastRun, repo, byCodex }) {
  const fromFile = (file) => { const usd = pairCostIn(JSON.parse(readFileSync(file, 'utf8')), seat, byCodex); return usd == null ? null : { usd, from: file }; };
  if (lastRun) {
    try { const got = fromFile(lastRun); if (got) return got; } catch (e) { throw new Error(`cannot read --last-run ${lastRun}: ${e.message}`); }
  }
  const owner = ownerRepoFromUrl(git(repo, 'remote', 'get-url', 'origin').stdout.trim());
  const files = owner ? readLevers(slugOf(owner), { kinds: ['replay'] }).events.filter((e) => e.reviewer === roleOf(seat)).map((e) => e.evidence_file) : [];
  // A results file since deleted says nothing, so the one recorded before it stands.
  for (const file of files.reverse()) { try { const got = fromFile(file); if (got) return got; } catch { /* gone */ } }
  return null;
}

const money = (n) => `$${n.toFixed(2)}`;

// Why a model comparison of `names` cannot reach a verdict, or null. `prs` are the eval file's and `held` whether
// the checkout holds one's commits.
function verdictFault(names, prs, held, { repo, byCodex, budget, total, lastRun, pairUsd }, log) {
  const short = names.flatMap((name) => {
    const has = ownPrs(prs.filter(held), name).length, gone = ownPrs(prs, name).length - has;
    return has >= MIN_PAIRS ? [] : [`${name} has ${plural(has, 'PR')} holding a bug it found on Opus${gone ? ` (and ${gone} more whose commits this checkout does not hold)` : ''} and needs ${MIN_PAIRS}: ${MIN_PAIRS - has} more`];
  });
  if (short.length) return short.join('; ');
  const costs = names.map((name) => ({ name, ...(lastPairCost(name, { lastRun, repo, byCodex }) ?? (pairUsd == null ? { usd: null } : { usd: Number(pairUsd), from: 'the --pair-usd estimate' })) }));
  const unknown = costs.filter((c) => c.usd == null).map((c) => c.name);
  if (unknown.length) return `the cost of a pair is unknown for ${unknown.join(' and ')}, as no recorded comparison of it gives one${byCodex ? '' : ' with a Claude refuter'}: give an estimate with --pair-usd <usd>, or a past run's file with --last-run <results.json>`;
  const least = costs.reduce((n, c) => n + MIN_PAIRS * c.usd, 0);
  // The last pair starts only while both its runs fit at their cap, and its refuter's call only while one more does.
  const cap = least + Math.max(budget, 2 * budget - Math.min(...costs.map((c) => c.usd)));
  const each = costs.map((c) => `${c.name} ${MIN_PAIRS} at ${money(c.usd)}, from ${c.from}`).join('; ');
  if (total + 1e-9 >= cap) { log(`a verdict costs at least ${money(least)}: ${each}`); return null; }
  return `--total-budget-usd ${total} is too small for a verdict: ${MIN_PAIRS} pairs of each reviewer cost at least ${money(least)} (${each}), and the cap must be at least ${money(Math.ceil(cap * 100 - 1e-6) / 100)}, as a run starts only while its ${money(budget)} cap still fits`;
}

// ---- the prompts ---------------------------------------------------------------------------------
// A seat's Phase 3 prompt for one PR: bench-arm2.mjs seatBrief, with Phase 3's head-line rule and its
// server-set value paragraph. Only the codex seat is given the cold finder's task, and only the simplicity
// seat its own. `asks` and `learned` are the eval file's house asks and learned checks. `shorter` adds
// READ_LESS and changes nothing else.
function seatPrompt({ pr, files, bar, parts, tracing, seat, asks, learned, instructions, shorter }) {
  return seatBrief({ bar, asks: asks?.trim(), learned: learned?.trim(), files, instructions: instructions.join('\n'), parts,
    diff: `git diff ${pr.base}...HEAD`,
    intent: `${pr.title ? `${pr.title}${pr.pr ? ` (PR #${pr.pr})` : ''}` : 'No title.'}\n\n${pr.description?.trim() || 'No author-written description.'}`,
    task: seat === CODEX ? parts.argue : seat === SIMPLICITY ? simplicityTask(pr) : null,
    rules: ['Every `file:` is a line at HEAD. A finding about removed code cites the head line where it was.', tracing, ...(shorter ? [READ_LESS] : [])] });
}

// What the simplicity finder does with desk-kiss, as Phase 2 tells it.
const simplicityTask = (pr) => `Run Phases 2-5 of the desk-kiss skill in your instructions, and no other phase. \`RANGE\` is \`${pr.base}...HEAD\` and \`TIP\` is \`HEAD\`, so skip its Phase 1 and its config step. No tracker or PR can be read here: take the intent from *Intent* above and the range's commits. The bar above is its review bar. Report the survivors as \`FINDING\` blocks at the bar's severities, and leave out its \`commentary\` band, near misses and held the line.`;

const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

// The simplicity seat's agents-file entry, from the installed desk-kiss.  -> { entry, version }
function simplicityAgent() {
  const file = join(skillsDir(), 'desk-kiss', 'SKILL.md');
  if (!existsSync(file)) throw new Error(`refusing to start: the ${SIMPLICITY} seat needs desk-kiss, which is not installed (${file})`);
  const text = readFileSync(file, 'utf8');
  return { entry: { description: 'Asks whether a change should be smaller.', prompt: `You are a code reviewer asking one question: should this change be smaller? The desk-kiss skill follows; your task says which of its phases to run.\n\n${parseAgent(text)?.prompt ?? text}` },
    version: `desk-kiss ${digest(text)}` };
}

// The version of a Claude seat's instructions, given the agents file's entries (worker-agents.mjs buildAgents).
export const seatVersion = (seat, agents) => (seat === SIMPLICITY ? simplicityAgent().version : digest(agents[seat].prompt));

// The refuter's prompt: every P0 and P1 a seat raised (Phase 4, one Ada call), each with the known bugs
// `beside` it to compare it with.
export function refutePrompt(findings) {
  return ['Refute each code-review finding below by reading the code in this checkout. Read-only: change nothing.',
    'When genuinely uncertain, reject. Answer for every id with one line `VERDICT <id>: CONFIRMED | REJECTED`, then a `proof:` or `counter:` line.',
    ...(findings.some((f) => f.beside.length) ? ['Where known bugs are listed under a finding, also answer one line `SAME <id>: <letter> | NONE`: the known bug the finding describes. It is the same bug only where both name the same fault in the code, not merely a place near it; when uncertain, NONE. Reach the verdict from the code alone: a known bug nearby is no evidence for a finding.'] : []), '',
    ...findings.map((f, i) => [`${i + 1}. ${f.severity} ${f.file}:${f.line}: ${f.title}`,
      ...(f.detail ? [`   mechanism: ${f.detail}`] : []), ...(f.evidence ? [`   evidence: ${f.evidence}`] : []),
      ...f.beside.map((k, j) => `   known bug ${letter(j)}: ${k.file}:${k.line}: ${k.title}`)].join('\n'))].join('\n');
}
const letter = (i) => String.fromCharCode(65 + i);

// ---- reading answers -----------------------------------------------------------------------------
// A seat's FINDING blocks are read by seat-answer.mjs parseFindings, the one parser of that format.

// The refuter's `<word> <id>: <answer>` lines per finding id (1-based), bold, backticked, quoted, a list item or
// a heading read like a bare line; null for an id it gave none.
const answers = (word, answer) => {
  const line = new RegExp(`^[ \\t>#|*_\`+-]*(?:\\d+[.)][ \\t]+)?[*_\`]*${word}[ \\t*_\`]+(\\d+)[ \\t*_\`]*:[ \\t*_\`]*(${answer})\\b`, 'gim');
  return (reply, n) => {
    const got = {};
    for (const m of String(reply ?? '').matchAll(line)) got[m[1]] ??= m[2].toUpperCase();
    return Array.from({ length: n }, (_, i) => got[i + 1] ?? null);
  };
};
export const parseVerdicts = answers('VERDICT', 'CONFIRMED|REJECTED');
const parseSame = answers('SAME', '[A-Z]|NONE');

const near = (f, k) => f.file === k.file && f.line != null && Math.abs(f.line - k.line) <= LINE_SLACK;

// Whether the refuter has said all a finding needs: a verdict and, for one it confirmed beside a known bug,
// whether it is that bug (`same`, a known id, or null for none; undefined while unanswered).
const settled = (f) => f.verdict === 'REJECTED' || (f.verdict === 'CONFIRMED' && (!f.beside.length || f.same !== undefined));

// The refuter's reply, put on the findings it was asked about.
function readRefuter(reply, findings) {
  const verdicts = parseVerdicts(reply, findings.length), same = parseSame(reply, findings.length);
  findings.forEach((f, i) => {
    f.verdict = verdicts[i];
    f.same = same[i] === 'NONE' ? null : f.beside.find((_, j) => letter(j) === same[i])?.id;
  });
}

// A run's settled P0s and P1s against the PR's known bugs.  -> { hits: [known id], extra: [finding] }
function matchFindings(severe, known) {
  const hit = (f) => f.verdict === 'CONFIRMED' && f.same != null;
  return { hits: known.filter((k) => severe.some((f) => hit(f) && f.same === k.id)).map((k) => k.id), extra: severe.filter((f) => !hit(f)) };
}

// Whether a finding's file:line exists in the checkout at head (Phase 4's anchor check).
export function anchored(wt, f) {
  const path = resolve(wt, f.file ?? '');
  if (!f.file || f.line == null || !path.startsWith(`${resolve(wt)}/`)) return false;
  try { const t = readFileSync(path, 'utf8'); return t.split('\n').length - (t.endsWith('\n') ? 1 : 0) >= f.line; } catch { return false; }
}

// ---- scoring -------------------------------------------------------------------------------------
// The main set's PRs a finished `run` gave the seat `label`: in a model comparison, not every one.
export const givenPrs = (run, label) => (run.compare === MODELS ? run.picked.main.filter((p) => run.results[label]?.[p.id]) : run.picked.main);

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

// A comparison's pairs, a seat's first and second run (COMPARE); none without one.
const pairsOf = (seats) => seats.filter((s) => s.pairOf).map((s) => [seats.find((c) => c.label === s.pairOf), s]);

// One pair over the PRs both its seats finished, of those it was given: those PRs, how many were left out, and each
// seat's figures there. A figure some run does not report (cache writes, a Codex refuter's cost) is null.
function pairFigures(pair, all, results) {
  const prs = all.filter((p) => pair.some((s) => results[s.label][p.id]));
  const done = prs.filter((p) => pair.every((s) => results[s.label][p.id]?.status === 'ok'));
  const sides = pair.map((s) => {
    const runs = done.map((p) => results[s.label][p.id]), score = seatScore(done, results[s.label]);
    const sum = (f) => runs.reduce((n, r) => n + f(r), 0);
    const told = (key) => (runs.some((r) => r[key] == null) ? null : sum((r) => r[key]));
    return { found: score.hits, refuted: sum((r) => r.extra.length) - score.fps, confirmed: score.fps,
      cacheWrites: told('cacheWrites'), cost: sum((r) => r.cost), refuterCost: told('refuterCost') };
  });
  return { done, unfinished: prs.length - done.length, known: seatScore(done, results[pair[0].label]).known, sides };
}

// What a finished run's own FILES READ line (seat-answer.mjs filesRead) says of `file`.
const readOf = (run, file) => (run.read?.files.includes(file) ? 'read' : run.read?.exact ? 'not read' : 'unknown');

// One pair's figures over the PRs both versions finished, and each known finding the shorter one missed.
function readingFigures([current, shorter], prs, results) {
  const at = (s, p) => results[s.label][p.id];
  const { done, unfinished, known, sides } = pairFigures([current, shorter], prs, results);
  return { seat: current.label, pairs: done.length, flagged: done.filter((p) => p.known.length).length, unfinished,
    known, current: sides[0], shorter: sides[1],
    missed: done.flatMap((p) => p.known.filter((k) => !at(shorter, p).hits.includes(k.id))
      .map((k) => ({ pr: p.id, ...k, read: readOf(at(shorter, p), k.file), currentFound: at(current, p).hits.includes(k.id) }))) };
}

function readingSection(figures) {
  const READ = { read: 'it read the file', 'not read': 'it did not read the file', unknown: 'whether it read the file is unknown' };
  return ['## Reading comparison', '',
    'Each seat ran twice on each PR, the same but for one paragraph the shorter version adds:', '', `> ${READ_LESS}`, '',
    'The seed drew which version went first on each PR. This compares the two and claims no saving.', '',
    ...figures.flatMap((f) => [`### ${f.seat}`, '',
      `${plural(f.pairs, 'finished pair')}, ${f.flagged} with a known P0 or P1. ${plural(f.unfinished, 'unfinished pair')} left out of the comparison.`, '',
      ...(f.pairs < MIN_PAIRS ? [`**Too few to judge**: ${plural(f.pairs, 'finished pair')}, and a seat needs ${MIN_PAIRS}.`, ''] : []),
      '| Version | Known P0/P1 found | Refuted findings | New confirmed findings | Cache writes (tokens) | Cost | Refuter cost |', '|---|---|---|---|---|---|---|',
      ...['current', 'shorter'].map((v) => `| ${v} | ${f[v].found}/${f.known} | ${f[v].refuted} | ${f[v].confirmed} | ${f[v].cacheWrites ?? 'not reported'} | $${f[v].cost.toFixed(2)} | ${refuterUsd(f[v])} |`), '',
      'Known P0s and P1s the shorter version missed:', '',
      ...(f.missed.length ? f.missed.map((k) => `- ${k.pr}: ${k.id} (${k.severity} ${k.file}:${k.line}): ${READ[k.read]}; the current version ${k.currentFound ? 'found it' : 'missed it too'}`) : ['None.']), '']),
    'Findings are P0s and P1s. Cache writes and cost are the finder\'s own run. Whether a file was read is the finder\'s own account, its FILES READ line, and is unknown where it gives none or names more than single files.', ''];
}

// The models a seat's runs reported under `key`: `ran`, its own, or `refuterRan`, its refuter's.
const ranOn = (runs, key = 'ran') => [...new Set(Object.values(runs).map((r) => r[key]).filter(Boolean))].join(', ') || 'not reported';

// One reviewer's figures on Opus and on Sonnet over the PRs both finished, each known bug Sonnet alone missed,
// and whether it passed. `judged` is the finished pairs in which Opus confirmed a bug that reviewer had found.
function modelFigures([opus, sonnet], prs, results) {
  const { done, unfinished, known, sides } = pairFigures([opus, sonnet], prs, results);
  const hits = (s, p) => results[s.label][p.id].hits;
  const judged = done.filter((p) => p.known.some((k) => foundBy(opus.seat)(k) && hits(opus, p).includes(k.id))).length;
  const missed = done.flatMap((p) => p.known.filter((k) => hits(opus, p).includes(k.id) && !hits(sonnet, p).includes(k.id)).map((k) => ({ pr: p.id, ...k })));
  const why = [...(judged < MIN_PAIRS ? [`too few to judge: Opus confirmed a bug the reviewer had found in ${plural(judged, 'finished pair')}, and a reviewer needs ${MIN_PAIRS}`] : []),
    ...(missed.length ? [`Sonnet alone missed ${plural(missed.length, 'known bug')}`] : [])];
  return { seat: opus.seat, effort: opus.effort, version: opus.version, refuter: ranOn([opus, sonnet].flatMap((s) => Object.values(results[s.label])), 'refuterRan'),
    pairs: done.length, unfinished, known, judged, missed, passed: !why.length, why,
    opus: { ran: ranOn(results[opus.label]), ...sides[0] }, sonnet: { ran: ranOn(results[sonnet.label]), ...sides[1] } };
}

function modelsSection(figures) {
  return ['## Model comparison', '',
    `Each reviewer ran once on Opus and once on Sonnet on each PR holding a P0 or P1 it had itself found on Opus in a past review, and on clean PRs, with the same brief, instructions, effort and refuter; the seed drew which went first. A reviewer passes where Opus confirmed a bug it had found in at least ${MIN_PAIRS} finished pairs and Sonnet missed no known P0 or P1 that Opus confirmed. Each is judged alone, and not by the pass rule above.`, '',
    ...figures.flatMap((f) => [`### ${f.seat}: ${f.passed ? 'passed' : 'not passed'}`, '',
      ...(f.why.length ? [`Not passed: ${f.why.join('; ')}.`, ''] : []),
      `${plural(f.pairs, 'finished pair')}, ${f.judged} in which Opus confirmed a bug the reviewer had found. ${plural(f.unfinished, 'unfinished pair')} left out of the comparison.`, '',
      `Effort ${f.effort} · instructions ${f.version} · refuter ${f.refuter}.`, '',
      '| Model | Known P0/P1 confirmed | New confirmed findings | Rejected findings | Cost | Refuter cost |', '|---|---|---|---|---|---|',
      ...['opus', 'sonnet'].map((m) => `| ${cell(f[m].ran)} | ${f[m].found}/${f.known} | ${f[m].confirmed} | ${f[m].refuted} | $${f[m].cost.toFixed(2)} | ${refuterUsd(f[m])} |`), '',
      'Known P0s and P1s Opus confirmed and Sonnet missed:', '',
      ...(f.missed.length ? f.missed.map((k) => `- ${k.pr}: ${k.id} (${k.severity} ${k.file}:${k.line}): ${cell(k.title)}`) : ['None.']), ''])];
}

const refuterUsd = ({ refuterCost }) => (refuterCost == null ? 'not metered' : `$${refuterCost.toFixed(2)}`);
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
  const flagged = (prs) => prs.filter((p) => p.known.length);
  const clean = (prs) => prs.filter((p) => !p.known.length);
  const leftOut = [['with a known finding', flagged(picked.leftOut)], ['clean', clean(picked.leftOut)]].filter(([, l]) => l.length).map(([what, l]) => `${what}: ${l.map((p) => p.id).join(', ')}`);
  const out = [`# Finder eval: ${evalFile}`, '',
    `Seed ${seed} · ${picked.main.length} PRs in the main set (${flagged(picked.main).length} with a known P0 or P1, ${clean(picked.main).length} clean), ${picked.misses.length} in the misses slice · $${budget} cap per run · spent $${spent.toFixed(2)} of $${total}.`,
    '', `Pass rule (from the eval file, recorded before the run): ${ruleText(rule)}.`, '',
    '## Seats', '', '| Seat | Runs on | Model | Effort | Model that ran |', '|---|---|---|---|---|',
    ...seats.map((s) => `| ${s.label} | ${s.kind === 'codex' ? 'desk-codex finder' : s.kind === 'endpoint' ? 'endpoint' : 'claude'} | ${s.model ?? 'config §3b Codex review'} | ${cell(effortOf(s))} | ${cell(ranOn(results[s.label]))} |`), '',
    '## Main set', '', 'PRs, in the order the seed drew them: ' + picked.main.map((p) => p.id).join(', '), '',
    ...(leftOut.length ? [`Left out of the main set: ${leftOut.join('; ')}.`, ''] : []),
    '| Seat | Recall of known P0/P1 (95% CI) | False positives after refutation | PRs with a false positive (95% CI) | Pass rule |', '|---|---|---|---|---|'];
  const verdicts = {};
  for (const l of labels) {
    const s = seatScore(givenPrs(run, l), results[l]);
    const v = applyRule(rule, s);
    verdicts[l] = { ...v, score: s };
    out.push(`| ${l} | ${s.recall == null ? '—' : `${s.hits}/${s.known} ${pct(s.recall)} (${ci(s.recallCi)})`} | ${s.fps} | ${s.finished ? `${s.fpPrs}/${s.finished} ${pct(s.fpShare)} (${ci(s.fpCi)})` : '—'} | **${v.result}**: ${cell(v.why)} |`);
  }
  out.push('', '## Unique finds', '');
  const uniq = uniqueFinds([...picked.main, ...picked.misses], results, labels);
  for (const l of labels) out.push(`### ${l}`, '', ...(uniq[l].length ? uniq[l].map((u) => `- ${cell(u)}`) : ['None.']), '');
  out.push('## Misses slice', '');
  if (!picked.misses.length) out.push(run.compare === MODELS ? 'A model comparison replays none of it.' : 'No PR in the eval file is in the misses slice.', '');
  else {
    out.push('PRs whose review missed a finding later confirmed, scored apart from the main set and not judged by the pass rule: ' + picked.misses.map((p) => p.id).join(', '), '',
      '| Seat | Recall of the missed findings (95% CI) | False positives after refutation |', '|---|---|---|');
    for (const l of labels) {
      const s = seatScore(picked.misses, results[l]);
      out.push(`| ${l} | ${s.recall == null ? '—' : `${s.hits}/${s.known} ${pct(s.recall)} (${ci(s.recallCi)})`}${s.unfinished.length ? ` · ${s.unfinished.length} not finished` : ''} | ${s.fps} |`);
    }
    out.push('');
  }
  const compared = (flag, figures) => (run.compare === flag ? pairsOf(seats).map((pair) => figures(pair, [...picked.main, ...picked.misses], results)) : []);
  const reading = compared('--compare-reading', readingFigures), models = compared(MODELS, modelFigures);
  if (reading.length) out.push(...readingSection(reading));
  if (models.length) out.push(...modelsSection(models));
  const notFinished = labels.flatMap((l) => Object.entries(results[l]).filter(([, r]) => r.status !== 'ok').map(([id, r]) => `- ${l} on ${id}: ${r.status}${r.why ? `: ${cell(r.why)}` : ''}`));
  out.push('## Runs not finished', '', ...(notFinished.length ? notFinished : ['None.']), '');
  out.push(`Every P0 or P1 finding citing a line that exists at head went to the refuter with its mechanism and evidence (${run.refuter === CODEX ? 'Codex for every seat, one finding a call, so a codex' : 'one call to a Claude refuter for every seat, so a Claude'} seat's findings are refuted same-vendor); one citing no such line is rejected unrefuted, as Phase 4's anchor check does. A known bug is found by a finding in the same file within ${LINE_SLACK} lines of it that the refuter confirmed and called the same bug. Any other finding it confirmed is a false positive; a run whose refuter left a finding unanswered, asked twice, is not finished. Intervals are 95% Wilson intervals.`);
  return { text: `${out.join('\n')}\n`, verdicts, unique: uniq, reading, models };
}

// ---- running -------------------------------------------------------------------------------------
export const git = (repo, ...a) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', env: armEnv(), maxBuffer: 64 * 1024 * 1024 });

// The settings every claude session runs with.
const credentialSettings = (seats) => ({ permissions: { deny: credentialDenies(seats.filter((s) => s.endpoint).map((s) => s.endpoint.keyFile)) } });

// The tokens a claude result wrote to the prompt cache, or null where it reports none.
function cacheWritesOf(stdout) {
  const r = lastResult(stdout);
  const told = [r?.usage?.cache_creation_input_tokens, ...Object.values(r?.modelUsage ?? {}).map((m) => m.cacheCreationInputTokens)].some((n) => n != null);
  return told ? resultTokens(r).cacheWrite : null;
}

// One claude -p call in `cwd`.  -> { status, why?, reply?, cost, cacheWrites?, ran? }, `ran` the model a Claude login's call reported
function claudeCall({ prompt, agent, model, effort, endpoint, agentsFile, settingsFile, budget, timeout, cwd, dir, name }) {
  if (endpoint && claudeHold()) return { status: 'failed', why: claudeHold(), cost: null };
  const args = claudeArgs({ prompt, arm: 'base', budget, model: endpoint ? endpoint.model : model, effort,
    extra: ['--no-session-persistence', '--settings', settingsFile, '--tools', READ_TOOLS, '--allowedTools', ALLOWED, '--agents', agentsFile, '--agent', agent] });
  let command = ['claude'], env = armEnv(), call = null;
  if (!endpoint) call = fixedCall(args, env, join(dir, `${name}-settings.json`));
  else {
    const configDir = join(dir, `${name}-claude-config`);
    mkdirSync(configDir, { recursive: true });
    env = endpointEnv(env, endpoint, configDir);
    const reach = loginReach(env);
    if (reach) return { status: 'failed', why: `refusing the endpoint seat: ${reach}`, cost: null };
    command = proxyCommand(endpoint.keyFile, '-', 'claude', endpoint.model);
  }
  const p = spawnSync(command[0], [...command.slice(1), ...(call?.args ?? args)], { cwd, env: call?.env ?? env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: timeout * 1000, killSignal: endpoint ? 'SIGTERM' : 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(join(dir, `${name}.json`), `${p.stdout ?? ''}${p.stderr ? `\n--- stderr ---\n${p.stderr}` : ''}`);
  const r = call ? readFamilyRun(p, timeout, call.model) : readRun(p, timeout);
  const ran = r.model;
  // An endpoint run spends nothing of the budget (bench-endpoint.mjs); a claude run that reports no cost counts as its cap.
  const cost = endpoint ? null : r.cost ?? budget;
  if (r.ok) return { status: 'ok', reply: r.reply, cost, cacheWrites: cacheWritesOf(p.stdout), ran };
  if (/budget/i.test(r.why)) return { status: 'not run', why: `stopped at its $${budget} per-run cap (${r.why})`, cost, ran };
  return { status: 'failed', why: r.why, cost, ran };
}

// One call of a desk Codex CLI, its output kept in `file`. It runs on the config of `repo`, whose code it sends
// to Codex, wherever the eval was started.  -> { status, why?, reply?, said, cost }, `said` its own stderr lines
function codexRun([script, ...args], { repo, timeout, file }) {
  const tool = basename(script, '.mjs');
  const p = spawnSync(process.execPath, [script, ...args], { env: childRepoEnv(repo), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: (timeout + 30) * 1000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(file, `${p.stdout ?? ''}${p.stderr ? `\n--- stderr ---\n${p.stderr}` : ''}`);
  const said = String(p.stderr ?? '').split('\n').filter((l) => l.startsWith(`${tool}: `)).map((l) => l.slice(tool.length + 2));
  if (p.error) return { status: 'failed', why: p.error.code === 'ETIMEDOUT' ? `timed out after ${timeout}s` : p.error.message, said, cost: null };
  if (p.status !== 0) return { status: 'failed', why: `${tool} exited ${p.status}${said.length ? ` (${said.at(-1)})` : ''}`, said, cost: null };
  return { status: 'ok', reply: p.stdout, said, cost: null };
}

// One Codex refuter call, as a live round makes it with the codex lever off. `ran` names Codex first, which
// is what a live round's refuter is matched on (light-reviewers.mjs lightRound), then the model it reported.
function codexRefute({ prompt, repo, wt, timeout, dir, name }) {
  const { said, ...r } = codexRun([CODEX_EXEC, 'review', '--cd', wt, '--codex-only', prompt], { repo, timeout, file: join(dir, `${name}.txt`) });
  const model = said.map((l) => /^ran (\S+(?: at \S+)?)$/.exec(l)?.[1]).find(Boolean);
  return { ...r, ran: `${CODEX} (${model ?? 'model not reported'})` };
}

// One codex seat call through desk-codex finder, and the model and effort it ran at.
function codexCall({ prompt, pr, repo, wt, timeout, dir }) {
  const at = spawnSync(process.execPath, [DESK_CODEX, 'settings', '--cd', wt, '--base', pr.base], { env: childRepoEnv(repo), encoding: 'utf8' });
  const finder = /\bfinder=(\S+)/.exec(at.stdout ?? '')?.[1] ?? null;
  const brief = join(dir, 'codex-brief.txt');
  writeFileSync(brief, prompt);
  const { said, ...r } = codexRun([DESK_CODEX, 'finder', '--cd', wt, '--base', pr.base,
    `Read the review brief in ${brief} and do exactly what it says. Answer only with FINDING blocks or NO FINDINGS, then its FILES READ line.`], { repo, timeout, file: join(dir, 'codex.txt') });
  return { ...r, at: finder };
}

export function runFinderEval(o, log = () => {}) {
  const ev = loadEvalFile(o.eval);
  for (const s of o.seats) needModel(`seat ${s.label}: ${s.model}`, s.model, { claude: s.kind === 'claude' });
  const byCodex = o.refuterModel === CODEX;
  if (!byCodex) needModel(`--refuter-model ${o.refuterModel}`, o.refuterModel);
  const seed = o.seed ?? ev.seed ?? String(Date.now());
  const repo = resolve(o.repo);
  if (git(repo, 'rev-parse', '--git-dir').status !== 0) throw new Error(`--repo ${repo} is not a git checkout`);
  const hasCommits = (p) => ['base', 'head'].every((k) => git(repo, 'cat-file', '-e', `${p[k]}^{commit}`).status === 0);
  const names = o.compare === MODELS ? [...new Set(o.seats.map((s) => s.seat))] : null;
  const fault = names && verdictFault(names, ev.prs, hasCommits, { repo, byCodex, budget: Number(o.budget), total: Number(o.total), lastRun: o.lastRun && resolve(o.lastRun), pairUsd: o.pairUsd }, log);
  if (fault) throw new Error(`refusing to start: ${fault}`);
  const { plan: own, ...picked } = names ? pickOwn(ev.prs.filter(hasCommits), names, seed, o.sample) : pickPrs(ev.prs, seed, o.sample);
  const plan = own ?? [...picked.main, ...picked.misses].map((pr) => ({ pr, names: null }));
  const out = resolve(o.out || `finder-eval-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '')}`);
  mkdirSync(out, { recursive: true });
  // The agents file every Claude session is given, from the repo's .claude/agents and ~/.claude/agents.
  const need = [...new Set([...o.seats.filter((s) => s.kind !== 'codex').map((s) => s.seat), ...(byCodex ? [] : [REFUTER])])];
  const { agents, missing } = buildAgents({ home: process.env.HOME || homedir(), wt: repo });
  const gone = missing.filter((m) => need.some((n) => m.startsWith(`${n} `)));
  if (gone.length) throw new Error(`refusing to start: review agent missing: ${gone.join('; ')}`);
  const simplicity = need.includes(SIMPLICITY) ? simplicityAgent() : null;
  if (simplicity) agents[SIMPLICITY] = simplicity.entry;
  const agentsFile = join(out, 'agents.json');
  // Each entry without its agent file's own model, so the seat runs on the --model it is given.
  writeFileSync(agentsFile,`${JSON.stringify(Object.fromEntries(need.map((n) => { const { model, ...a } = agents[n]; return [n, a]; })), null, 2)}\n`);
  // Each seat's instructions by version, and every endpoint seat's provider entry and key, before any run.
  const seats = o.seats.map((seat) => {
    if (seat.kind === 'codex') return seat;
    const s = { ...seat, version: seatVersion(seat.seat, agents) };
    if (s.kind !== 'endpoint') return s;
    const { provider, model } = splitModel(s.model);
    const path = o.providers ? resolve(o.providers) : providersPath();
    const providers = loadProviders(path);
    if (!Object.hasOwn(providers, provider)) throw new Error(`refusing to start: seat ${s.label} is on ${provider}, and the providers file ${path} has no entry for it`);
    const e = endpointOf(providers[provider], provider, model, path);
    if (e.why) throw new Error(`refusing to start: seat ${s.label}: ${e.why}`);
    return { ...s, endpoint: e.endpoint };
  });
  // With no Codex to refute, every paid finder run would be left unfinished.
  if (byCodex) {
    const p = codexRefute({ prompt: CODEX_PROBE_PROMPT, repo, wt: repo, timeout: o.timeout, dir: out, name: 'refuter-probe' });
    if (p.status !== 'ok' || !p.reply.includes('CODEX_OK')) throw new Error(`refusing to start: the Codex refuter did not answer its probe: ${p.why ?? 'it answered without CODEX_OK'}`);
  }
  const settingsFile = join(out, 'settings.json');
  writeFileSync(settingsFile, `${JSON.stringify(credentialSettings(seats), null, 2)}\n`);
  const skill = reviewDir();
  const parts = reviewParts(skill), tracing = tracingRule(skill, 'HEAD');
  const deskRepo = { name: repo, root: repo, env: armEnv() };
  const budget = Number(o.budget), total = Number(o.total);
  let spent = 0;
  const fits = (runs = 1) => spent + runs * budget <= total + 1e-9;
  const charge = (r) => { spent += r.cost ?? 0; };
  const results = Object.fromEntries(seats.map((s) => [s.label, {}]));
  for (const { pr, names } of plan) {
    const given = names ? seats.filter((s) => names.includes(s.seat)) : seats;
    const wt = join(out, 'work', pr.id, 'checkout');
    if (!hasCommits(pr) || git(repo, 'worktree', 'add', '--detach', '--force', wt, pr.head).status !== 0) {
      for (const s of given) results[s.label][pr.id] = { status: 'failed', why: `could not check out ${pr.head} with base ${pr.base} from ${repo}` };
      continue;
    }
    try {
      const files = git(wt, 'diff', '--name-only', `${pr.base}...HEAD`).stdout.split('\n').filter(Boolean);
      const bar = reviewBar(deskRepo, wt, parts);
      // The repo's own instructions files at head (§5 Repo instructions), named in every seat's prompt.
      const instructions = INSTRUCTION_FILES.filter((f) => git(wt, 'cat-file', '-e', `HEAD:${f}`).status === 0);
      // Each seat's turn, with the other half of its pair where that ran before it.
      const pairs = pairsOf(given).map((pair) => armOrder(pair, seed, `${pr.id}:${pair[0].label}`));
      const turns = pairs.length ? pairs.flatMap(([a, b]) => [[a], [b, a]]) : given.map((s) => [s]);
      for (const [s, before] of turns) {
        if (before && results[before.label][pr.id].status !== 'ok') { results[s.label][pr.id] = { status: 'not run', why: `the other half of its pair, ${before.label}, did not finish` }; continue; }
        const dir = join(out, 'work', pr.id, s.label.replace(/[^A-Za-z0-9._-]/g, '-'));
        mkdirSync(dir, { recursive: true });
        const prompt = seatPrompt({ pr, files, bar, parts, tracing, seat: s.seat, asks: ev.asks, learned: ev.learned, instructions, shorter: s.shorter });
        let r;
        if (s.kind === 'codex') { log(`run ${pr.id} (${s.label})`); r = codexCall({ prompt, pr, repo, wt, timeout: o.timeout, dir }); }
        // Only a metered (claude) seat is budgeted: an endpoint run spends nothing, so a spent budget never stops it.
        else if (!s.endpoint && !fits(pairs.length && !before ? 2 : 1)) r = { status: 'not run', why: `the $${total} whole-run budget cannot fit ${pairs.length && !before ? 'its pair' : 'it'} at its $${budget} cap ($${spent.toFixed(2)} spent)` };
        else {
          log(`run ${pr.id} (${s.label})`);
          r = claudeCall({ prompt, agent: s.seat, model: s.model, effort: s.effort, endpoint: s.endpoint, agentsFile, settingsFile, budget, timeout: o.timeout, cwd: wt, dir, name: 'seat' });
          charge(r);
        }
        if (r.status !== 'ok') { results[s.label][pr.id] = r; continue; }
        const findings = parseFindings(r.reply ?? '', wt)?.findings.map((f) => ({ ...f, severity: f.severity?.trim().toUpperCase() ?? null })) ?? null;
        if (!findings) { results[s.label][pr.id] = { status: 'failed', why: 'answered with neither FINDING blocks nor NO FINDINGS', at: r.at, ran: r.ran }; continue; }
        const severe = findings.filter((f) => SEVERE.includes(f.severity));
        // Phase 4's anchor check: a finding citing no line at head reaches no refuter.
        for (const f of severe) { f.beside = pr.known.filter((k) => near(f, k)); if (!anchored(wt, f)) f.verdict = 'REJECTED'; }
        // A refuter that did not finish, or that twice left a finding unanswered, leaves the run unfinished.
        let stop = null, refuterCost = byCodex ? null : 0, refuterRan = null;
        for (const name of ['refute', 'refute-again']) {
          const open = severe.filter((f) => !settled(f));
          if (!open.length || stop) break;
          if (!byCodex && !fits()) { stop = { status: 'not run', why: `the $${total} whole-run budget cannot fit it ($${spent.toFixed(2)} spent)` }; break; }
          log(`${name} ${pr.id} (${s.label}): ${open.length} finding(s)`);
          // Codex is asked about one finding a call, as a live round asks it, and spends none of the budget.
          for (const [i, asked] of (byCodex ? open.map((f) => [f]) : [open]).entries()) {
            const prompt = refutePrompt(asked);
            const ref = byCodex ? codexRefute({ prompt, repo, wt, timeout: o.timeout, dir, name: `${name}-${i + 1}` })
              : claudeCall({ prompt, agent: REFUTER, model: o.refuterModel, effort: DEFAULT_EFFORT, agentsFile, settingsFile, budget, timeout: o.timeout, cwd: wt, dir, name });
            charge(ref);
            if (!byCodex) refuterCost += ref.cost;
            refuterRan = ref.ran;
            if (ref.status !== 'ok') { stop = ref; break; }
            readRefuter(ref.reply, asked);
          }
        }
        const silent = severe.filter((f) => !settled(f)).length;
        if (!stop && silent) stop = { status: 'failed', why: `it left ${silent} finding(s) unanswered, asked twice` };
        if (stop) { results[s.label][pr.id] = { ...stop, why: `its refutation: ${stop.why}`, at: r.at, ran: r.ran }; continue; }
        const m = matchFindings(severe, pr.known);
        results[s.label][pr.id] = { status: 'ok', at: r.at, ran: r.ran, refuterRan, findings, hits: m.hits, extra: m.extra, read: filesRead(r.reply, wt), cost: r.cost, cacheWrites: r.cacheWrites ?? null, refuterCost };
      }
    } finally {
      git(repo, 'worktree', 'remove', '--force', wt);
      rmSync(wt, { recursive: true, force: true });
      git(repo, 'worktree', 'prune');
    }
  }
  const run = { evalFile: o.eval, seed, rule: ev.rule, compare: o.compare ?? null, refuter: o.refuterModel, seats, picked, results, budget: o.budget, total: o.total, spent };
  const report = renderReport(run);
  writeFileSync(join(out, 'results.json'), `${JSON.stringify({ ...run, seats: seats.map(({ endpoint, ...s }) => s), verdicts: report.verdicts, unique: report.unique, ...(report.reading.length ? { reading: report.reading } : {}), ...(report.models.length ? { models: report.models } : {}) }, null, 2)}\n`);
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

if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
