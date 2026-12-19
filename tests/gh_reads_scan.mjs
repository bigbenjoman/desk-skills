// The direct GitHub read ratchet: every line of desk/bin/**/*.mjs, desk/bin/**/*.sh and
// skills/**/*.md that reads GitHub itself rather than through the mirror, counted per file against a
// committed baseline that only goes down. tests/test_gh_reads.mjs runs it.
//
// A read is `gh pr view|list|checks|status`, `gh run view|list`, `gh issue list`, or `gh api` that does
// not write (a method other than GET, --input, or fields without -X GET) or, for graphql, holds no
// mutation; spelled as a shell command (`gh pr view 12`) or as an argument list (`['pr', 'view', …]`,
// `['api', …]`, or a helper's `gh('pr', 'view', …)`). One line, one read. A .mjs file runs gh from an argument list, so in one the shell
// spelling counts only where a string opens with it; elsewhere it is a prompt or a message. A comment
// line in a script is not a read; a line in a skill is, as a skill's text is what a session runs. A
// line naming desk-jira, or calling a `jira(…)` helper that runs it, is that CLI's `api`, not gh's.
//
// The allowed homes, which read GitHub for everyone else, are not scanned: desk/bin/mirror/**,
// desk/bin/gh-confirm.mjs (the one live read before a write) and desk/bin/desk-gh.mjs.
//
//   node tests/gh_reads_scan.mjs --baseline     the counts as they stand, as the baseline file's JSON
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASELINE_PATH = 'tests/fixtures/gh_reads_baseline.json';
export const ALLOWED = [/^desk\/bin\/mirror\//, /^desk\/bin\/gh-confirm\.mjs$/, /^desk\/bin\/desk-gh\.mjs$/];
const SCANNED = [[/^desk\/bin\/.*\.mjs$/, 'mjs'], [/^desk\/bin\/.*\.sh$/, 'sh'], [/^skills\/.*\.md$/, 'skill']];

const Q = `['"\`]`;
const word = (w) => `${Q}${w}${Q}`;
const sepRe = String.raw`\s*,\s*`;
// Shell spelling: `gh pr view`, `gh api …`.
const CMD = String.raw`gh\s+(?:pr\s+(?:view|list|checks|status)|run\s+(?:view|list)|issue\s+list)(?![\w-])`;
const SHELL = new RegExp(String.raw`(?<![\w-])${CMD}`);
const SHELL_API = /(?<![\w-])gh\s+api(?![\w-])/;
// In a .mjs file gh runs from an argument list; a gh command in its text is a prompt, a message or an
// allow rule, unless a string opens with it (`execSync('gh pr view 12')`).
const STRING = new RegExp(String.raw`(?<!\\)${Q}${CMD}`);
const STRING_API = new RegExp(String.raw`(?<!\\)${Q}gh\s+api(?![\w-])`);
// Argument-list spelling: ['pr', 'view', …], ['api', …], or a helper's arguments, gh('pr', 'view', …).
const ARGS = new RegExp(String.raw`[[(]\s*(?:${word('pr')}${sepRe}(?:${word('view')}|${word('list')}|${word('checks')}|${word('status')})|${word('run')}${sepRe}(?:${word('view')}|${word('list')})|${word('issue')}${sepRe}${word('list')})`);
const ARGS_API = new RegExp(String.raw`[[(]\s*${word('api')}\s*[,\])]`);
// What makes a `gh api` line a write.
const METHOD = new RegExp(String.raw`(?:-X|--method)(?:\s+|=|${Q}\s*,\s*${Q}|\s*,\s*${Q})(?!GET\b)(POST|PATCH|PUT|DELETE)\b`, 'i');
const GET = new RegExp(String.raw`(?:-X|--method)(?:\s+|=|${Q}\s*,\s*${Q})GET\b`, 'i');
const FIELDS = new RegExp(String.raw`(?:^|[\s'"\`])(?:-f|-F|--field|--raw-field)(?=[\s'"\`=])`);
const INPUT = /--input\b/;
const GRAPHQL = /graphql/;
const COMMENT = { mjs: /^\s*(?:\/\/|\*|\/\*)/, sh: /^\s*#/, skill: null };

// Whether one line of a file of `kind` (mjs, sh or skill) reads GitHub directly.
export function isReadLine(line, kind = 'mjs') {
  if (COMMENT[kind]?.test(line)) return false;
  if (/desk-jira|(?<![\w.$])(?:run)?[jJ]ira\s*\(/.test(line)) return false;
  const [cmd, api] = kind === 'mjs' ? [STRING, STRING_API] : [SHELL, SHELL_API];
  if (cmd.test(line) || ARGS.test(line)) return true;
  if (!api.test(line) && !ARGS_API.test(line)) return false;
  if (METHOD.test(line) || INPUT.test(line)) return false;
  if (GRAPHQL.test(line)) return !/\bmutation\b/.test(line);
  return !(FIELDS.test(line) && !GET.test(line));
}

// The kind a repo path is scanned as, or null for one not scanned (an allowed home, another type).
export function kindOf(path) {
  if (ALLOWED.some((re) => re.test(path))) return null;
  return SCANNED.find(([re]) => re.test(path))?.[1] ?? null;
}

// { line, text } for each direct read in a file's text.
export function readsIn(text, kind) {
  return String(text).split('\n').flatMap((t, i) => (isReadLine(t, kind) ? [{ line: i + 1, text: t.trim() }] : []));
}

// Every scanned file under `root` with at least one read: { path: [{ line, text }] }.
export function scan(root) {
  const out = {};
  for (const top of ['desk/bin', 'skills']) {
    let names;
    try { names = readdirSync(join(root, top), { recursive: true, withFileTypes: true }); } catch { continue; }
    for (const d of names) {
      if (!d.isFile()) continue;
      const path = relative(root, join(d.parentPath ?? d.path, d.name)).split(sep).join('/');
      const kind = kindOf(path);
      if (!kind) continue;
      const reads = readsIn(readFileSync(join(root, path), 'utf8'), kind);
      if (reads.length) out[path] = reads;
    }
  }
  return out;
}

export const countsOf = (found) => Object.fromEntries(Object.entries(found).map(([p, r]) => [p, r.length]).sort(([a], [b]) => (a < b ? -1 : 1)));

// The ratchet's failures, one message each: a file with more reads than its baseline (a file the
// baseline does not name has 0), naming each read's line; one with fewer, asking for the baseline to
// come down to the new count.
export function ratchet(found, baseline) {
  const out = [];
  const lines = (p) => found[p].map((r) => `    ${p}:${r.line}: ${r.text}`);
  for (const p of Object.keys(found).sort()) {
    const n = found[p].length, was = baseline[p] ?? 0;
    if (n > was) {
      out.push([`${p}: ${n} direct GitHub read${n === 1 ? '' : 's'}, over its baseline of ${was} in ${BASELINE_PATH}.`
        + ` Read the GitHub mirror instead (mirror/reads.mjs), or a write's one confirming read through gh-confirm.mjs; the reads in the file:`, ...lines(p)].join('\n'));
    }
  }
  for (const p of Object.keys(baseline).sort()) {
    const n = found[p]?.length ?? 0;
    if (n < baseline[p]) out.push(`${p}: ${n} direct GitHub read${n === 1 ? '' : 's'}, under its baseline of ${baseline[p]}: lower it to ${n} in ${BASELINE_PATH}${n ? '' : ' (remove the entry)'}`);
  }
  return out;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain && process.argv[2] === '--baseline') {
  console.log(JSON.stringify(countsOf(scan(join(dirname(fileURLToPath(import.meta.url)), '..'))), null, 2));
}
