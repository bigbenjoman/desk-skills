// The unblock pass's answer to two open PRs that both rewrite one generated file, or raise one version
// counter: whichever merges second conflicts, or takes a number that is used, so tickets that touch the file
// go through one at a time. Desk files one ticket for the repo to renumber or regenerate it at merge time,
// once for each file.
//
//   counterTickets({ slug, mine, past, now, dir, root, globs, file }) -> { records, todo }, as unblock-acts.mjs
//                             has them. `globs`: §4 Generated files' (unblock-generated.mjs generatedGlobs)
//   collisions(root, prs, globs) -> [{ file, base, kind: 'generated' | 'counter', names, prs: [number] }] of the
//                             open PRs `prs` ([{ number, head, base }]), those into one base read against each other
//
// Read from the PRs the passes last saw (pass/pr-lists.mjs) and the batches record, and from git in the main
// checkout `root`: GitHub is not asked, so a head that was never fetched is left out. What was found is kept
// in <repo state>/unblock-counters.json ({ print, found }) until a head, a base or the globs change.
//
// A file is generated where §4 Generated files names it, .gitattributes marks it linguist-generated, its path
// says so, or its first lines do. A lockfile is not taken for one: its package manager settles a conflict in it. A version counter is a
// line `<a name holding version, revision or counter>: <number>` whose number both PRs change, or the number
// alone in a file so named.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { prStatusOf } from './batch-state.mjs';
import { highestFilable, priorityOf } from './candidates.mjs';
import * as E from './desk-env.mjs';
import { ghIssueCreate, ghRun } from './desk-findings.mjs';
import { jiraProjects } from './design-refs.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { globToRegExp } from './gate.mjs';
import { issueTitled } from './gh-confirm.mjs';
import { jiraSearch } from './jira-search.mjs';
import { withBodyFile } from './jira-writer.mjs';
import { andList } from './needs-you-contract.mjs';
import { listsPath } from './pass/pr-lists.mjs';
import { openCache } from './read-cache.mjs';
import { isLockfile } from './test-scope.mjs';
import { lastLine } from './ticket-fill.mjs';
import { entry as ledgerEntry, print as inputsOf } from './unblock-entry.mjs';
import { triesOf } from './unblock-ledger.mjs';

const LIMIT_MS = 60 * 1000;
const git = (root, ...args) => { const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: LIMIT_MS, maxBuffer: 256 << 20 }); return r.status === 0 ? r.stdout : null; };

const GENERATED_PATH = /(?:^|\/)(?:__generated__|generated)\/|\.(?:generated|gen)\.[^/]+$/i;
const GENERATED_HEAD = /@generated\b|\bauto-?generated\b|\b(?:is|was) generated (?:by|from)\b|\bdo not edit\b/i;
const HEAD_LINES = 5;
function isGenerated(root, ref, file, named) {
  if (GENERATED_PATH.test(file) || named.some((re) => re.test(file))) return true;
  // A git too old for --source reads the checkout's own .gitattributes.
  const attr = git(root, 'check-attr', `--source=${ref}`, 'linguist-generated', '--', file) ?? git(root, 'check-attr', 'linguist-generated', '--', file) ?? '';
  if (/: linguist-generated: (?:set|true)\s*$/.test(attr)) return true;
  if (/: linguist-generated: (?:unset|false)\s*$/.test(attr)) return false;
  return (git(root, 'show', `${ref}:${file}`) ?? '').split('\n').slice(0, HEAD_LINES).some((l) => GENERATED_HEAD.test(l)); // cut-ok: a list of lines
}

const COUNTER = /^([\w.$"'[\] -]*(?:version|revision|counter)[\w.$"'\]-]*)\s*(?::\s*[a-z][\w.<>[\]| ]*=|[:=]+)\s*["'`]?v?(\d+(?:\.\d+)*)["'`]?\s*[,;]?\s*(?:(?:#|\/\/).*)?$/i;
const counterOf = (line) => { const m = COUNTER.exec(line.trim()); return m && { name: m[1].replace(/["']/g, '').trim(), n: m[2] }; };
// A file such as VERSION that holds only the number. A dotfile (.python-version) pins a tool instead.
const COUNTER_FILE = /^(?!\.).*(?:version|revision|counter)/i;
const bareOf = (line, file) => { const m = COUNTER_FILE.test(file) && /^v?(\d+(?:\.\d+)*)$/.exec(line.trim()); return m ? { name: file, n: m[1] } : null; };
// The version counters a `git diff` of the file at `path` changes the number of, by name.
export function changedCounters(diff, path = '') {
  const was = new Map(), now = new Map(), file = basename(path);
  for (const l of String(diff ?? '').split('\n')) {
    if (/^(?:---|\+\+\+) /.test(l) || !/^[-+]/.test(l)) continue;
    const line = l.replace(/^[-+]/, ''), c = counterOf(line) ?? bareOf(line, file);
    if (c) (l.startsWith('-') ? was : now).set(c.name, c.n);
  }
  return [...now].filter(([name, n]) => was.has(name) && was.get(name) !== n).map(([name]) => name);
}

export function collisions(root, prs, globs = []) {
  const out = [], named = globs.map(globToRegExp);
  for (const base of new Set(prs.map((p) => p.base))) {
    const ref = `origin/${base}`, touched = new Map();
    for (const p of prs.filter((x) => x.base === base)) {
      for (const f of (git(root, 'diff', '--name-only', '-z', `${ref}...${p.head}`) ?? '').split('\0').filter(Boolean)) touched.set(f, [...(touched.get(f) ?? []), p]);
    }
    for (const [file, by] of touched) {
      if (by.length < 2 || isLockfile(file)) continue;
      if (isGenerated(root, ref, file, named)) { out.push({ file, base, kind: 'generated', names: [], prs: by.map((p) => p.number) }); continue; }
      const raised = by.map((p) => ({ p, names: changedCounters(git(root, 'diff', '-U0', `${ref}...${p.head}`, '--', file), file) }));
      const shared = [...new Set(raised.flatMap((r) => r.names))].filter((n) => raised.filter((r) => r.names.includes(n)).length > 1);
      if (shared.length) out.push({ file, base, kind: 'counter', names: shared, prs: raised.filter((r) => r.names.some((n) => shared.includes(n))).map((r) => r.p.number) });
    }
  }
  return out;
}

// The repo's open PRs as the passes last listed them, with the batches' own, less any a batch knows has closed.
function openPrs({ mine, dir, repo, now }) {
  const kept = openCache(listsPath(join(dir, 'cache'), repo), { now }).get('open')?.prs ?? [];
  const recorded = mine.flatMap((b) => Object.values(b.q?.tickets ?? {})).map(prStatusOf).filter(Boolean);
  const prs = new Map(kept.filter((p) => !p.isCrossRepository).map((p) => [Number(p.number), { number: Number(p.number), head: p.headRefOid, base: p.baseRefName }]));
  for (const s of recorded) { if (s.state === 'OPEN') prs.set(Number(s.pr), { number: Number(s.pr), head: s.head, base: s.base }); else prs.delete(Number(s.pr)); }
  return [...prs.values()].filter((p) => /^[0-9a-f]{40}$/.test(p.head ?? '') && p.base).sort((a, b) => a.number - b.number);
}

function found({ prs, dir, root, globs }) {
  const file = join(dir, 'unblock-counters.json');
  const have = prs.filter((p) => git(root, 'cat-file', '-e', `${p.head}^{commit}`) != null);
  const print = inputsOf(have, [...new Set(have.map((p) => p.base))].map((b) => git(root, 'rev-parse', `origin/${b}`)), globs);
  try { const k = JSON.parse(readFileSync(file, 'utf8')); if (k?.print === print && Array.isArray(k.found)) return k.found; } catch { /* none kept yet */ }
  const at = collisions(root, have, globs);
  writeJsonAtomic(file, { print, found: at });
  return at;
}

// ---- the ticket --------------------------------------------------------------------------------

const list = (c) => andList(c.prs.map((n) => `#${n}`));
export const summaryOf = (c) => (c.kind === 'generated' ? `Regenerate ${c.file} at merge time` : `Renumber the version in ${c.file} at merge time`);
export function bodyOf(c, day) {
  const gen = c.kind === 'generated', what = gen ? 'the generated file' : `the version counter (${c.names.join(', ')})`;
  return [
    `_Context: filed by desk's unblock pass, which found ${list(c)} open together and changing the same ${gen ? 'generated file' : 'version counter'}._`,
    '',
    '## Outcome',
    `Tickets that change \`${c.file}\` can be built and merged side by side. Today each pull request writes ${what} on its own branch, so the second to merge conflicts with the first or repeats its number.`,
    '',
    '## Acceptance criteria',
    ...(gen ? [
      '1. AC1: Given two branches cut from the same base that each change what the generated file is built from, when the second merges after the first, then it merges with no conflict in that file.',
      '2. AC2: Given that second merge, when the file is read on the base, then it matches a fresh generation from the merged sources.',
    ] : [
      '1. AC1: Given two branches cut from the same base that each raise the version counter, when the second merges after the first, then it merges with no conflict on the counter.',
      '2. AC2: Given that second merge, when the counter is read on the base, then its number is higher than the first merge left it.',
    ]),
    '',
    '## Verification',
    '* Unit: a spec that merges two such branches in a scratch repo and reads the file.',
    '* Manual: none.',
    '',
    '## Design',
    'No UI.',
    '',
    '## Out of scope',
    `* The content of ${list(c)}.`,
    '',
    '## Decisions',
    `* ${day} desk: filed once for this file, which ${list(c)} change on their way into ${c.base}.`,
    '',
    '## Build on',
    `* \`${c.file}\`, and ${gen ? 'the script that generates it' : 'whatever raises its number now'}.`,
    '',
  ].join('\n');
}

const row = (slug, id) => { try { return String(E.repoConfigValue(slug, id) ?? '').trim(); } catch { return ''; } };
// Files the ticket for collision `c` under the repo's own §3 row: -> what it did, or a throw saying why not.
function fileTicket(slug, c, now) {
  const summary = summaryOf(c), body = bodyOf(c, new Date(now).toISOString().slice(0, 10)); // cut-ok: a date
  const onJira = /^jira\b/i.test(row(slug, 'tracker')), id = onJira ? 'jira-create' : 'gh-issue-create';
  const grant = E.repoPermission(slug, id);
  if (grant !== 'yes') throw new Error(`nothing filed: config §3 ${E.permissionKey(id)} is "${grant}"`);
  // The ledger is cut to its newest lines, and a create can land and still fail, so the tracker is asked
  // whether this file has its ticket already.
  const unread = (why) => new Error(`whether it has a ticket already could not be read (${why})`);
  if (!onJira) {
    const repo = row(slug, 'gh-repo');
    let same;
    try { same = issueTitled(repo, summary, (args, env) => ghRun(args, undefined, env)); } catch (e) { throw unread(e.message); }
    if (same) return `${same.url} already asks for it`;
    const made = ghIssueCreate(ghRun, repo, summary, body);
    if (!made.ok) throw new Error(`gh issue create failed (${made.err})`);
    return `filed ${made.url} for ${list(c)}`;
  }
  const [project] = jiraProjects(row(slug, 'jira-project'));
  if (!project) throw new Error('nothing filed: config §4 Jira project is unset');
  // The phrase keeps the file's name as it is written: Jira finds no `script.yml` for the words "script yml".
  const had = jiraSearch({ partial: true }, `project = ${project} AND summary ~ ${JSON.stringify(`"${summary.replace(/["\\]/g, ' ')}"`)} ORDER BY created DESC`, 50, ['summary']);
  if (!had.ok) throw unread(had.why);
  const same = had.issues.find((i) => i.fields?.summary === summary);
  if (same) return `${same.key} already asks for it`;
  const { field, names } = priorityOf(E.repoConfigValues(slug, 'jira-priority'));
  const priority = highestFilable(names, E.userOnlyPriorities(slug), 1);
  const sized = E.jiraSized(body, 'S', row(slug, 'jira-size-field'));
  const r = withBodyFile(sized.body, (at) => spawnSync('desk-jira', ['create', 'Task', summary, at, ...sized.args, ...(priority ? [`${field}=${priority}`] : [])], { encoding: 'utf8', timeout: LIMIT_MS, maxBuffer: 64 << 20 }));
  // A key printed means the ticket exists, though what desk-jira does after may have failed.
  const key = E.createdJiraKey(r.stdout);
  if (!key) throw new Error(`desk-jira create failed (${lastLine(r)})`);
  return `filed ${key} for ${list(c)}`;
}

export function counterTickets({ slug, mine, past, now, dir, root, globs = [], file = fileTicket }) {
  const prs = root ? openPrs({ mine, dir, repo: row(slug, 'gh-repo'), now }) : [];
  if (prs.length < 2) return { records: [], todo: [] };
  const byFile = new Map(found({ prs, dir, root, globs }).map((c) => [c.file, c]));
  const todo = [...byFile.values()].flatMap((c) => {
    const id = `counter:${slug}:${c.file}`, tries = triesOf(past, id, now);
    if (tries == null || past.some((e) => e.root === id && e.result === 'cleared')) return [];
    return [{
      entries: [ledgerEntry({ root: id, kind: 'counter', key: c.file, action: `file a ticket to ${c.kind === 'generated' ? 'regenerate' : 'renumber'} ${c.file} at merge time, which ${list(c)} change`, inputs: inputsOf('counter', c.file, tries) })],
      run: (es) => { const detail = file(slug, c, now); return es.map((e) => ({ ...e, result: 'cleared', detail })); },
    }];
  });
  return { records: [], todo };
}
