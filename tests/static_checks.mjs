#!/usr/bin/env node
// The static stage: the deterministic checks that take seconds yet most often failed a pull request
// its review had passed, 8 to 12 minutes in, inside a test shard. CI runs them in the plan job, before
// any shard (.github/workflows/tests.yml), and they serve as a pre-push check (config §4 Pre-push
// checks). Each reads files only, and prints one line per problem naming the file:
//
//   imports  the modules in IMPORT_FILES keep the import shape of tests/import_shape.mjs
//   size     each skill core and worker contract stage file is within its byte cap (tests/skill_size.mjs)
//   split    each skill split keeps every heading, row and paragraph of the old file (tests/split_cases.mjs)
//   prose    the skills and agents make no code reference the prose baseline does not hold, and the
//            baseline holds no entry that matches none (tests/prose_check.mjs)
//   causes   the pass puts no waiting line on report.waiting or report.waits but through a cause on
//            desk/bin/pass/causes.mjs's list (DS-1192)
//   entry    no module under desk/bin/pass/ imports desk/bin/pass.mjs, which runs a whole pass when loaded
//   dead    no module nothing imports or runs, and no export only the suites use, but those the
//            dead-code baseline holds, and the baseline holds no entry that matches none (tests/dead_code.mjs)
//   dates    no suite that reads the real clock holds a timestamp still to come, less than five years
//            ahead, with no reason on its line (tests/fixture_dates.mjs, DS-1519)
//   cuts     no text in desk/bin is shortened with a bare slice, which can end in half an emoji
//            (tests/text_cuts.mjs)
//   mains    every desk/bin script decides whether it was run directly through desk/bin/is-main.mjs
//            (tests/main_guards.mjs)
//
// Outside CI it then runs the four checks CI's plan job makes of a pull request against its base
// (tests/base_checks.mjs), which CI runs as steps of their own; `--only base` runs those alone.
//
//   node tests/static_checks.mjs [--only <check>[,<check>...]] [--root <dir>]
//
// A problem line is `<check>: <file>[:<line>]: <problem>`, and each failing check ends with a line on
// how to fix it. Exit 1 on any problem, 2 on a usage error, 0 otherwise. --root reads the files of
// another tree (tests/test_static_checks.mjs runs each check on fixtures that way).
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { relativeImports } from '../desk/bin/import-closure.mjs';
import { deadCheck } from './dead_code.mjs';
import { datesCheck } from './fixture_dates.mjs';
import { fileProblems } from './import_shape.mjs';
import { mainsCheck } from './main_guards.mjs';
import { passSource } from './pass_source.mjs';
import {
  CORE_CAPS,
  UNSPLIT,
  coreCapProblems,
  loadSkills,
  loadStages,
  sizeProblems,
  stageSizeProblems,
} from './skill_size.mjs';
import { SPLITS } from './split_cases.mjs';
import { checkSplit } from './split_check.mjs';
import { cutsCheck } from './text_cuts.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- imports
export const IMPORT_FILES = ['desk/bin/pass.mjs', 'desk/bin/desk-q.mjs', 'desk/bin/desk-q-model.mjs', 'desk/bin/needs-you.mjs', 'desk/bin/digest.mjs', 'desk/bin/undraft.mjs'];
export const importsCheck = (root) => fileProblems(IMPORT_FILES, (f) => readFileSync(join(root, f), 'utf8'));

// ---- size: each core within the cap unless on UNSPLIT, also with its generated regions as the code
// renders them, each core CORE_CAPS names within its own, and each worker contract stage file within
// the cap.
export async function sizeCheck(root) {
  const skills = loadSkills(join(root, 'skills'));
  const { regenerate } = await import('./prose_facts.mjs');
  const plain = sizeProblems(skills, UNSPLIT);
  const rendered = sizeProblems(skills.map((s) => ({ ...s, core: regenerate(s.core).text })), UNSPLIT)
    .filter((p) => !plain.some((q) => q.split(' ')[0] === p.split(' ')[0]))
    .map((p) => `${p}, with its generated regions as the code renders them (node tests/prose_facts.mjs --write)`);
  return [...plain, ...rendered, ...coreCapProblems(skills, CORE_CAPS), ...stageSizeProblems(loadStages(join(root, 'skills')))]
    .map((p) => (p.startsWith('UNSPLIT') || p.startsWith('CORE_CAPS') ? `tests/skill_size.mjs: ${p}` : `skills/${p}`));
}

// ---- split: checkSplit on each case, its failed assertions as problems.
export function splitCheck(root, splits = SPLITS) {
  const out = [];
  for (const c of splits) {
    const dir = join(root, 'skills', c.skill), refs = join(dir, 'references');
    const core = readFileSync(join(dir, 'SKILL.md'), 'utf8');
    const refFiles = readdirSync(refs).filter((f) => f.endsWith('.md')).sort();
    // A split of a reference file (the worker contract) went into reference files only.
    const files = [...(c.fixture ? [] : ['SKILL.md']), ...c.files(core, refFiles)];
    const read = (f) => (f === 'SKILL.md' ? core : readFileSync(join(refs, f), 'utf8'));
    const before = readFileSync(join(root, `tests/fixtures/${c.fixture ?? `${c.skill}-before-split.md`}`), 'utf8');
    const t = (name, got, want) => {
      if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`skills/${c.skill}: ${name}: ${JSON.stringify(got)} (want ${JSON.stringify(want)}; the rest of the split's checks are in tests/${c.suite})`);
    };
    checkSplit({ t, label: c.label, before, files, read, headings: c.headings, minRows: c.minRows, rewritten: c.rewritten, depth: c.depth, shared: c.shared });
  }
  return out;
}

// ---- prose: the files' findings against the baseline (prose_check.mjs gate). The check's own lines
// name each file and line.
export async function proseCheck(root, { files, baseline } = {}) {
  const P = await import('./prose_check.mjs');
  const { markdownFiles } = await import('./command_shapes.mjs');
  const { DEFAULT_PATHS } = await import('./prose_scan.mjs');
  const paths = files ?? markdownFiles(DEFAULT_PATHS.map((p) => join(root, p)));
  const { fresh, stale } = P.gate(P.check(paths, { root }), baseline ?? P.readBaseline(join(root, 'tests/fixtures/prose_baseline.json')), files && paths.map((p) => relative(root, p)));
  return [...fresh.map(P.report), ...stale.map(P.staleReport)];
}

// ---- causes: src is the pass's source, as passSource gives it.
const hitsIn = (src, re) => Object.entries(src).flatMap(([f, s]) => s.split('\n').map((l, i) => [f, i + 1, l]).filter(([, , l]) => re.test(l)));
// A line put on either list other than by report.say: a push, by name or by a computed list, or the list
// taken into a name of its own (an alias or a destructure) where a push would not read as report's.
const BYPASS = /report\.(waiting|waits)\.(push|unshift|splice)\(|report\[[^\]]*'(waiting|waits)'[^\]]*\]\.(push|unshift|splice)\(|=\s*(?:s\.)?report\.(waiting|waits)\s*[;,)]|\{[^}]*\b(waiting|waits)\b[^}]*\}\s*=\s*(?:s\.)?report\b/;
const NAMED = /\b(?:sayWait|waitOn)\((?:[\w.?]+, )?'([a-z-]+)'/g;
// Fewer causes named than this means the scan has stopped reading the pass's waiting lines.
export const MIN_NAMED = 41;
export function causesProblems(src, causes) {
  const at = (f, n) => `desk/bin/${f}:${n}`;
  const named = hitsIn(src, /\b(?:sayWait|waitOn)\(/).flatMap(([f, n, l]) => [...l.matchAll(NAMED)].map((m) => [f, n, m[1]]));
  return [
    ...hitsIn(src, BYPASS).filter(([f]) => f !== 'pass/causes.mjs').map(([f, n]) => `${at(f, n)}: puts a line on report.waiting or report.waits other than by report.say`),
    ...hitsIn(src, /\bsay\((?:[^,()]+, )?'(waiting|waits)'/).map(([f, n]) => `${at(f, n)}: says a waiting line through the list-only say(), which names no cause`),
    ...hitsIn(src, /list: '(waiting|waits)'/).filter(([, , l]) => !/cause/.test(l)).map(([f, n]) => `${at(f, n)}: a waiting action written out by hand names no cause`),
    ...named.filter(([, , c]) => !Object.hasOwn(causes, c)).map(([f, n, c]) => `${at(f, n)}: names the cause '${c}', which is not on desk/bin/pass/causes.mjs's list`),
    ...(named.length < MIN_NAMED ? [`desk/bin/pass.mjs: the pass names ${named.length} causes where it says its waiting lines, fewer than ${MIN_NAMED}: the scan has stopped reading them`] : []),
  ];
}
async function causesCheck(root) {
  const { CAUSES } = await import('../desk/bin/pass/causes.mjs');
  return causesProblems(passSource(root), CAUSES);
}

// ---- entry: src is the pass's source, as passSource gives it.
export const entryProblems = (src) => Object.entries(src).filter(([f, text]) => relativeImports(f, text).includes('pass.mjs'))
  .map(([f]) => `desk/bin/${f}: imports desk/bin/pass.mjs`);

const CHECKS = {
  imports: { run: importsCheck, fix: 'Each named import of two or more names lists one name per line with a trailing comma, the names and the statements in code-point order of the module path: `node tests/import_order.mjs --fix <file>` rewrites a file into that shape.' },
  size: { run: sizeCheck, fix: 'Move text out of the core into a reference file the core names (tests/skill_size.mjs holds the caps).' },
  split: { run: splitCheck, fix: 'A split moves text word for word; a heading, row or paragraph a later ticket rewrote is listed under its skill in tests/split_cases.mjs.' },
  prose: { run: proseCheck, fix: 'Fix the reference, or keep it with "<!-- prose-ok: <reason> -->" (prose) or "# prose-ok: <reason>" (shell); delete a baseline entry that no longer matches: the baseline only shrinks.' },
  causes: { run: causesCheck, fix: 'Say a waiting line through report.say (sayWait) with a cause on desk/bin/pass/causes.mjs\'s list, which picks the list it goes on (DS-1192).' },
  entry: { run: (root) => entryProblems(passSource(root)), fix: 'Take what the module needs from pass.mjs off the pass context it is given (desk/bin/pass/ctx.mjs), or move it into a module both import.' },
  dates: { run: (root) => datesCheck(root), fix: 'Date the block\'s fixture from its own clock, or have it read the file\'s fixed NOW so the file reads no real clock; or keep the timestamp with "fixture-date-ok: <reason>" on its line, saying why no block reads it on the real clock (the daily fixture-expiry issue names it 30 days before it comes).' },
  cuts: { run: cutsCheck, fix: 'Shorten text with cutText or clipText of desk/bin/cut-text.mjs; where the line cuts a list, or text no record holds, say so with "cut-ok: <reason>" in a comment on it.' },
  mains: { run: mainsCheck, fix: 'Import isMain from desk/bin/is-main.mjs and test `isMain(import.meta.url, process.argv[1])`; where a script cannot import it, or the line uses the path for something else, say so with "main-ok: <reason>" on the line.' },
  dead: { run: deadCheck, fix: 'Delete the module or export, or give it a consumer outside the suites; delete a baseline entry that no longer matches: the baseline only shrinks.' },
};

// Every check named, run in order: [{ name, problems }]. A check that throws reports that as its problem.
async function runChecks(names = Object.keys(CHECKS), root = ROOT) {
  const out = [];
  for (const name of names) {
    let problems;
    try { problems = await CHECKS[name].run(root); } catch (e) { problems = [`the check could not run: ${e.message}`]; }
    out.push({ name, problems });
  }
  return out;
}

// Whether the checks against the base run (base_checks.mjs): asked for by name, or on a whole run of this
// checkout outside CI. They read git, so another tree (--root) gets them only by name.
export const wantsBase = (names, root, env = process.env) => (names ? names.includes('base') : !root && env.GITHUB_ACTIONS !== 'true' && env.CI !== 'true');

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  const args = process.argv.slice(2);
  const usage = (why) => { console.error(`static_checks.mjs: ${why}\nusage: node tests/static_checks.mjs [--only <check>[,<check>...]] [--root <dir>]; checks: ${Object.keys(CHECKS).join(', ')}, base`); process.exit(2); };
  let names = null, root = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--only' && args[i + 1]) names = args[++i].split(',');
    else if (args[i] === '--root' && args[i + 1]) root = args[++i];
    else usage(`unknown argument ${args[i]}`);
  }
  const withBase = wantsBase(names, root);
  names = names?.filter((n) => n !== 'base') ?? Object.keys(CHECKS);
  root ??= ROOT;
  const unknown = names.filter((n) => !Object.hasOwn(CHECKS, n));
  if (unknown.length) usage(`no check is named ${unknown.join(', ')}`);
  const t0 = Date.now();
  // Started first: most of its time is spent waiting on git and GitHub. A git failure in it fails the stage.
  const baseRun = withBase ? import('./base_checks.mjs').then((m) => m.baseChecks(root))
    .catch((e) => ({ said: 'base checks: could not run', results: [{ name: 'base', problems: [e.message], fix: 'Fix what git reports, then run them alone: node tests/static_checks.mjs --only base' }] })) : null;
  const results = await runChecks(names, root);
  if (baseRun) {
    const base = await baseRun;
    console.log(base.said);
    results.push(...base.results);
    names = [...names, ...base.results.map((r) => r.name)];
  }
  const failed = results.filter((r) => r.problems.length);
  // A check against the base says how to fix it in its own output, so its lines are no count of problems.
  const fixOf = (r) => r.fix ?? CHECKS[r.name]?.fix;
  for (const r of failed) {
    for (const p of r.problems) console.log(`${r.name}: ${p}`);
    if (fixOf(r)) console.log(`${r.name}: ${fixOf(r)}`);
  }
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(failed.length
    ? `static checks: ${failed.map((r) => (fixOf(r) ? `${r.name} (${r.problems.length})` : r.name)).join(', ')} failed, in ${secs}s`
    : `static checks: ${names.length ? `${names.join(', ')} passed` : 'none run'}, in ${secs}s`);
  process.exit(failed.length ? 1 : 0);
}
