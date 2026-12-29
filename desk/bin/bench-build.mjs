// Freezes merged PRs into bench tasks (bench.mjs's task set format), keeping only tasks whose hidden
// tests tell a right answer from a wrong one: they fail at the PR's base commit and pass at its merge.
//
//   node bench-build.mjs --set <file.json> --pr <owner/name>#<n> [--pr …] [--rewrite] [--timeout <seconds>]
//   node bench-build.mjs --set <file.json> --target <n> --repo <owner/name> [--pr …] [--rewrite] [--timeout <seconds>]
//
// A --pr may also be a PR URL. Each repo needs a desk config on this machine: its §2 Primary repo root
// holds the commits, its §4 Unit tests score the hidden tests, and its Jira holds the ticket the PR's
// title or branch names. For each PR the builder records the repo, base and merge commits, the ticket's
// key, size, summary and description as they read when the PR's first commit was authored (later
// edits are undone from the Jira changelog; comments are never read), and copies the PR's added or
// changed test files at the merge commit to <set dir>/<task id>/hidden/. Each validation's test output
// is kept under <set dir>/<task id>/validate/{base,merge}/. The task's added_checks names the checks
// the PR added or changed in those files (bench-checks.mjs), with why when it names none. Its
// `compared` holds the texts and field names those checks compare and the ticket does not give
// (bench-texts.mjs), and its `test_commands` the test commands a run may use: its prompt ends with both.
//
// --target <n> goes on from there: it adds --repo's merged PRs, newest first, until <n> of the set's
// tasks pass their own hidden tests, or says it ran out of PRs. Tasks the set already held are run
// again at their merge commit first, and one that fails now stays in the set without counting. A listed
// PR that GitHub, Jira or git could not be read for is not recorded, so a later build tries it again,
// and ERRORS_IN_A_ROW of those, with no PR settled between them, end the build. One whose ticket Jira
// does not have is dropped.
//
// A PR already in the set, kept or dropped, is left exactly as it is unless --rewrite is given, which
// builds the PRs named on this run again. The set file is written after each PR, and only when
// something in it changed.
import { readFileSync, writeFileSync, mkdirSync, existsSync, realpathSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { isMain } from './is-main.mjs';
import { FILE_SAFE } from './skill-eval.mjs';
import { deskEnv, loadBenchTasks, makeCheckout, readRepo, score, testCommands, testRuns } from './bench.mjs';
import { keyRegex, SIZE_LINE } from './ticket-lint.mjs';
import { SIZES } from './desk-q-eta.mjs';
import { failingChecks, findChecks, suiteCounts } from './bench-checks.mjs';
import { comparedTexts } from './bench-texts.mjs';
import { LANDED_FORMAT, landedOf, mergeMethodOf } from './merge-landed.mjs';

const USAGE = `usage: bench-build.mjs --set <file.json> --pr <owner/name>#<n> [--pr …] [--rewrite] [--timeout <seconds>]
       bench-build.mjs --set <file.json> --target <n> --repo <owner/name> [--pr …] [--rewrite] [--timeout <seconds>]`;
const SHA = /^[0-9a-f]{40}$/;
const TIMEOUT = 3600;
const ERRORS_IN_A_ROW = 5;

// argv -> options. Throws, naming the flag, on anything missing or malformed.
export function parseArgs(argv) {
  const o = { prs: [], rewrite: false, timeout: TIMEOUT, target: null, repo: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--rewrite') { o.rewrite = true; continue; }
    if (!['--set', '--pr', '--timeout', '--target', '--repo'].includes(a)) throw new Error(`unknown argument ${a}\n${USAGE}`);
    if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
    const v = argv[++i];
    if (a === '--pr') o.prs.push(parsePr(v));
    else o[a.slice(2)] = v;
  }
  if (!o.set) throw new Error(`refusing to start: --set is required\n${USAGE}`);
  if (!o.prs.length && o.target === null) throw new Error(`refusing to start: --pr is required, or a --target\n${USAGE}`);
  if ((o.target === null) !== (o.repo === null)) throw new Error(`refusing to start: --target and --repo go together: how many tasks, and whose merged PRs to add\n${USAGE}`);
  if (o.target !== null) {
    if (!/^\d+$/.test(o.target) || !(Number(o.target) > 0)) throw new Error(`--target must be a positive whole number, not ${o.target}`);
    if (!/^[^/\s#]+\/[^/\s#]+$/.test(o.repo)) throw new Error(`--repo ${o.repo}: want <owner>/<name>`);
    o.target = Number(o.target);
  }
  if (!/^\d+$/.test(String(o.timeout)) || !(Number(o.timeout) > 0)) throw new Error(`--timeout must be a positive number of seconds, not ${o.timeout}`);
  o.timeout = Number(o.timeout);
  return o;
}

// `owner/name#123` or a github.com PR URL -> { repo, pr }.
export function parsePr(text) {
  const m = /^([^/\s#]+\/[^/\s#]+)#(\d+)$/.exec(text) ?? /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)\/?$/.exec(text);
  if (!m) throw new Error(`--pr ${text}: want <owner>/<name>#<number> or a PR URL`);
  return { repo: m[1], pr: Number(m[2]) };
}

const IN_TEST_DIR = /(^|\/)(tests?|__tests__|specs?)\//;
const TEST_NAME = /(^|\/)(test_[^/]+|[^/]+[._-](test|spec)\.[A-Za-z0-9]+|[^/]+_test\.[A-Za-z0-9]+)$/;

// The PR's test files from its changed paths: `files` are hidden, `run` are the ones a test command
// is handed (named as tests); the rest of `files` are the fixtures and helpers beside them.
export function testFiles(paths) {
  const files = paths.filter((p) => TEST_NAME.test(p) || IN_TEST_DIR.test(p));
  return { files, run: files.filter((p) => TEST_NAME.test(p)) };
}

// The fields named, as they read at `cutoff`: each change made after it is undone, newest first.
// `current` maps field id to today's value; `histories` is Jira's changelog.
export function fieldsAt(current, histories, cutoff, ids) {
  const out = { ...current };
  const after = histories.filter((h) => Date.parse(h.created) > cutoff).sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
  for (const h of after) {
    for (const it of h.items ?? []) {
      const id = it.fieldId ?? it.field;
      if (ids.includes(id)) out[id] = it.fromString ?? '';
    }
  }
  return out;
}

// The size from the Size field's value, else a first description line `Size: M`; null when neither.
export function sizeOf(field, description) {
  const first = String(description ?? '').split('\n').find((l) => l.trim()) ?? '';
  return [field, SIZE_LINE.exec(first)?.[1]].map((v) => String(v ?? '').trim().toUpperCase()).find((s) => SIZES.includes(s)) ?? null;
}

// The task id: owner and name, so two owners' same-named repos never share a task directory. A
// GitHub owner holds no `_`, so `__` is never inside one.
export const taskId = ({ repo, pr }) => `${repo.replace('/', '__')}-${pr}`.replace(/[^A-Za-z0-9._-]/g, '-');

// Tasks per repo and per size.
export function counts(tasks) {
  const tally = (key) => tasks.reduce((m, t) => ({ ...m, [key(t)]: (m[key(t)] ?? 0) + 1 }), {});
  return { repo: tally((t) => t.repo), size: tally((t) => t.ticket.size ?? 'unsized') };
}

const run = (cmd, args, opts) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });

function ghPr({ repo, pr }) {
  const r = run('gh', ['pr', 'view', String(pr), '--repo', repo, '--json', 'number,title,headRefName,state,mergeCommit,files,commits']);
  if (r.status !== 0) throw new Error(`gh pr view failed: ${(r.stderr || '').trim()}`);
  return JSON.parse(r.stdout);
}

// The numbers of a repo's merged PRs, newest first, a longer list asked for only once the last is used up.
function* mergedPrs(repo) {
  for (let limit = 100, seen = 0; ; limit *= 2) {
    const r = run('gh', ['pr', 'list', '--repo', repo, '--state', 'merged', '--limit', String(limit), '--json', 'number']);
    if (r.status !== 0) throw new Error(`could not list the merged PRs of ${repo}: ${(r.stderr || '').trim()}`);
    const list = JSON.parse(r.stdout);
    yield* list.slice(seen).map((p) => p.number); // cut-ok: a list
    if (list.length < limit) return;
    seen = list.length;
  }
}

// One Jira read. An issue that is not there (a 404) drops the PR, since no later build would find it; any
// other failure may pass. Jira also answers 404 to a token it does not accept, so that is ruled out first.
function jira(repo, path) {
  const call = (p) => run('desk-jira', ['api', p], { cwd: repo.root, env: repo.env });
  const r = call(path);
  if (r.status === 0) return JSON.parse(r.stdout);
  const why = `desk-jira api ${path}: ${(r.stderr || r.stdout || '').trim()}`;
  if (/^HTTP 404 from /m.test(r.stderr ?? '') && call('api/2/myself').status === 0) fail(why);
  throw new Error(why);
}

const optional = (repo, id) => { try { return deskEnv(repo, 'get', id); } catch { return ''; } };

// The ticket as it read at `cutoff` (ms). -> { key, size, summary, description, as_of }
// A ticket created after the cutoff was all written after it, so it is a drop.
function ticketAt(repo, key, cutoff) {
  const size = optional(repo, 'jira-size-field');
  const sizeId = /^customfield_\d+$/.test(size) ? size : null;
  const fields = ['summary', 'description', ...(sizeId ? [sizeId] : [])];
  const issue = jira(repo, `api/2/issue/${key}?fields=${[...fields, 'created'].join(',')}&expand=changelog`);
  const created = Date.parse(issue.fields?.created ?? '');
  if (!Number.isFinite(created)) fail(`${key} gives no creation date to tell its text from what came after the PR`);
  if (created > cutoff) fail(`${key} was created after the PR's first commit, so all its text came after the work`);
  const histories = [...(issue.changelog?.histories ?? [])];
  while (histories.length < (issue.changelog?.total ?? 0)) {
    const page = jira(repo, `api/2/issue/${key}/changelog?startAt=${histories.length}&maxResults=100`);
    if (!page.values?.length) break;
    histories.push(...page.values);
  }
  const f = issue.fields ?? {};
  const current = { summary: f.summary ?? '', description: f.description ?? '', ...(sizeId ? { [sizeId]: f[sizeId]?.value ?? f[sizeId] ?? null } : {}) };
  const at = fieldsAt(current, histories, cutoff, fields);
  return { key, size: sizeOf(sizeId && at[sizeId], at.description), summary: at.summary, description: at.description, as_of: new Date(cutoff).toISOString() };
}

const git = (root, args, opts = {}) => run('git', ['-C', root, ...args], opts);

export function haveCommit(root, sha) {
  if (git(root, ['cat-file', '-e', `${sha}^{commit}`]).status === 0) return;
  const f = git(root, ['fetch', '-q', 'origin', sha]);
  if (f.status !== 0) throw new Error(`commit ${sha} is not in ${root} and could not be fetched: ${(f.stderr || '').trim()}`);
}

// Runs the hidden tests in a throwaway checkout at `commit`. -> score's { status, why? }
function validateAt(repo, task, commit, dir, timeout) {
  mkdirSync(dir, { recursive: true });
  const parent = mkdtempSync(join(realpathSync(tmpdir()), 'desk-bench-build-'));
  const wt = join(parent, 'checkout');
  try {
    makeCheckout(repo, { ...task, base: commit }, wt);
    return score(repo, task, wt, dir, timeout * 1000);
  } catch (e) {
    return { status: 'failed', why: e.message };
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

const fail = (why) => { throw Object.assign(new Error(why), { drop: true }); };

// Why the task's own merged fix does not pass its hidden tests on this computer, the failing check
// named, or null where it passes. The test output is kept in `dir`.
export function mergedFixFails(repo, task, dir) {
  try { haveCommit(repo.root, task.merge); } catch (e) { return `its merged fix cannot be checked: ${e.message}`; }
  const r = validateAt(repo, task, task.merge, dir, TIMEOUT);
  if (r.status === 'accepted') return null;
  if (r.status === 'failed') return `its merged fix cannot be checked: ${r.why}`;
  return `its merged fix fails its own hidden tests: ${failingChecks(readFileSync(join(dir, 'test-output.log'), 'utf8')) || r.why}`;
}

// What bench-checks.mjs and bench-texts.mjs read the PR's test changes from: the diff of the hidden files
// it runs between its base and merge commits. `hidden` holds the run files' merge versions.
export function testChanges(root, base, merge, runs, hidden) {
  const diff = git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', base, merge, '--', ...runs]);
  if (diff.status !== 0) fail(`cannot diff the hidden tests from the base to the merge commit: ${(diff.stderr || '').trim()}`);
  // Exit 1 is no match: no helper defined there.
  const defs = git(root, ['grep', '-h', '-e', 'FAIL', merge, '--', ...new Set(runs.map((f) => dirname(f)))]);
  const texts = Object.fromEntries(runs.map((f) => [f, readFileSync(join(hidden, f), 'utf8')]));
  return { diff: diff.stdout, defs: defs.status === 0 ? defs.stdout : '', texts };
}

// How many first-parent commits the PR put on the base branch. A merge commit or a squash is one. A
// rebase merge lands each of the PR's commits (merge-landed.mjs), so the merge commit is the last of
// them: read from its first parent, the base would already hold the rest of the PR.
function commitsLanded(root, merge, commits) {
  if (commits.length < 2) return 1;
  const r = git(root, ['log', '--first-parent', `--format=${LANDED_FORMAT}`, '-n', String(commits.length), merge]);
  return mergeMethodOf({ landed: landedOf(r.stdout), commits }) === 'rebase' ? commits.length : 1;
}

// One repo's desk facts, read once. Drops the PR where it has none.
function repoOf(name, repos) {
  if (!repos.has(name)) repos.set(name, (() => { try { return readRepo(name); } catch (e) { return e; } })());
  const repo = repos.get(name);
  if (repo instanceof Error) fail(repo.message);
  return repo;
}
// The regex source of its Jira ticket keys.
function keyPattern(repo) {
  const pattern = keyRegex((id) => optional(repo, id));
  if (!/^jira\b/i.test(optional(repo, 'tracker').trim()) || !pattern) fail(`${repo.name} has no Jira tracker to read the ticket from`);
  return pattern;
}

// One PR to a validated task, or a thrown reason it was dropped.
function freeze(want, setDir, opts, repos) {
  const repo = repoOf(want.repo, repos);
  const pr = ghPr(want);
  if (pr.state !== 'MERGED' || !SHA.test(pr.mergeCommit?.oid ?? '')) fail('the PR is not merged');
  const { files, run: runs } = testFiles((pr.files ?? []).filter((f) => f.changeType !== 'DELETED').map((f) => f.path));
  if (!runs.length) fail('the PR changed no test files, so it has no tests to hide');

  const pattern = keyPattern(repo);
  const key = new RegExp(pattern).exec(`${pr.title}\n${pr.headRefName}`)?.[0];
  if (!key) fail(`no ticket key matching ${pattern} in the PR's title or branch`);
  const first = Math.min(...(pr.commits ?? []).map((c) => Date.parse(c.authoredDate)).filter(Number.isFinite));
  if (!Number.isFinite(first)) fail('the PR has no commits to date the ticket text by');
  const ticket = ticketAt(repo, key, first);
  if (!ticket.description.trim() && !ticket.summary.trim()) fail(`${key} had no text when the PR's first commit was made`);

  // The base is the commit the merge applied the PR to, so the merge differs from it by the PR alone.
  // GitHub's baseRefOid can be older: work merged to the base branch after it would reach the hidden
  // tests without reaching the run.
  const merge = pr.mergeCommit.oid;
  haveCommit(repo.root, merge);
  const base = git(repo.root, ['rev-parse', '--verify', '--quiet', `${merge}~${commitsLanded(repo.root, merge, pr.commits ?? [])}`]).stdout?.trim();
  if (!SHA.test(base ?? '')) fail('the merge commit has no parent to start from');
  const id = taskId(want);
  if (!FILE_SAFE.test(id)) fail(`cannot make a task id from ${want.repo}#${want.pr}`);
  const taskDir = join(setDir, id);
  rmSync(taskDir, { recursive: true, force: true });
  const hidden = join(taskDir, 'hidden');
  for (const f of files) {
    const r = git(repo.root, ['show', `${merge}:${f}`], { encoding: 'buffer' });
    if (r.status !== 0) fail(`cannot read ${f} at the merge commit`);
    mkdirSync(dirname(join(hidden, f)), { recursive: true });
    writeFileSync(join(hidden, f), r.stdout);
  }
  const { orphans } = testRuns(repo.items, runs);
  if (orphans.length) fail(`no §4 Unit tests item covers ${orphans.join(', ')}`);

  const prompt = `${key}: ${ticket.summary}\n\n${ticket.description}`.trim();
  const changes = testChanges(repo.root, base, merge, runs, hidden);
  const task = { id, repo: want.repo, pr: want.pr, base, merge, ticket, prompt,
    test_commands: testCommands(repo), compared: comparedTexts(changes, prompt),
    hidden_tests: { dir: `${id}/hidden`, files, ...(runs.length < files.length ? { run: runs } : {}) },
    added_checks: findChecks(changes) };
  const abs = { ...task, hidden_tests: { ...task.hidden_tests, dir: hidden } };
  const atMerge = validateAt(repo, abs, merge, join(taskDir, 'validate', 'merge'), opts.timeout);
  if (atMerge.status !== 'accepted') {
    fail(atMerge.status === 'failed'
      ? `the hidden tests cannot run at the merge commit: ${atMerge.why}`
      : `the hidden tests fail at the merge commit (a missing service or credential reads the same): ${atMerge.why}`);
  }
  // How many checks each hidden suite runs when all pass: a run's suite that ran fewer stopped part way.
  task.added_checks.suites = suiteCounts(readFileSync(join(taskDir, 'validate', 'merge', 'test-output.log'), 'utf8'));
  const atBase = validateAt(repo, abs, base, join(taskDir, 'validate', 'base'), opts.timeout);
  if (atBase.status === 'accepted') fail('the hidden tests already pass at the base commit, so they cannot tell a right answer from a wrong one');
  if (atBase.status === 'failed') fail(`the hidden tests cannot run at the base commit: ${atBase.why}`);
  return task;
}

const same = (a) => (b) => a.repo === b.repo && a.pr === b.pr;

// Builds the set. -> { path, written, tasks, dropped, counts, target }, target null without --target:
//   { want, passing, failing: [{ task, why }], ranOut }
export function build(opts, log = () => {}) {
  const path = resolve(opts.set);
  const setDir = dirname(path);
  let prior = { tasks: [], dropped: [] };
  if (existsSync(path)) {
    try { prior = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new Error(`cannot read task set ${path}: ${e.message}`); }
  }
  const tasks = [...(prior.tasks ?? [])];
  const dropped = [...(prior.dropped ?? [])];
  const repos = new Map();
  let written = false;
  // Saved after every PR, so a build that is killed keeps each PR it finished.
  const save = () => {
    const text = `${JSON.stringify({ tasks, counts: counts(tasks), dropped }, null, 2)}\n`;
    if (existsSync(path) && readFileSync(path, 'utf8') === text) return;
    mkdirSync(setDir, { recursive: true });
    writeFileSync(path, text);
    written = true;
  };
  const frozen = new Set();
  // One PR into `tasks` or `dropped`. -> the error where it could not be read and `retry` leaves it out.
  const add = (want, retry = false) => {
    log(`freezing ${want.repo}#${want.pr}`);
    let unread = null;
    try {
      const task = freeze(want, setDir, opts, repos);
      tasks.push(task);
      frozen.add(task.id);
      log(`  frozen as ${task.id}`);
      if (task.compared.why) log(`  its prompt may lack texts its tests compare: ${task.compared.why}`);
    } catch (e) {
      if (retry && !e.drop) unread = e;
      else dropped.push({ repo: want.repo, pr: want.pr, why: e.message });
      log(`  ${unread ? 'skipped, to try again another time' : 'dropped'}: ${e.message}`);
    }
    save();
    return unread;
  };
  for (const want of opts.prs) {
    const t = tasks.findIndex(same(want)), d = dropped.findIndex(same(want));
    if (!opts.rewrite && t >= 0) { log(`kept ${tasks[t].id}: already frozen`); continue; }
    if (!opts.rewrite && d >= 0) { log(`kept ${want.repo}#${want.pr}: already dropped (${dropped[d].why})`); continue; }
    if (t >= 0) tasks.splice(t, 1);
    if (d >= 0) dropped.splice(d, 1);
    add(want);
  }
  save();
  const target = opts.target ? fill() : null;
  return { path, written, tasks, counts: counts(tasks), dropped, target };

  function fill() {
    // Told before any PR is listed: every one of them would be dropped for it.
    keyPattern(repoOf(opts.repo, repos));
    const failing = [];
    for (const task of tasks.length ? loadBenchTasks(path) : []) {
      if (frozen.has(task.id)) continue;
      log(`checking ${task.id}, already in the set, against its merged fix`);
      const why = mergedFixFails(repoOf(task.repo, repos), task, join(setDir, task.id, 'validate', 'merge'));
      if (why) { failing.push({ task: task.id, why }); log(`  not counted: ${why}`); }
    }
    const passing = () => tasks.length - failing.length;
    const result = (ranOut) => ({ want: opts.target, passing: passing(), failing, ranOut });
    if (passing() >= opts.target) return result(false);
    let errors = 0;
    for (const pr of mergedPrs(opts.repo)) {
      const want = { repo: opts.repo, pr };
      // One settled by an earlier build was readable, so the errors on either side of it are not in a row.
      if (tasks.some(same(want)) || dropped.some(same(want))) { errors = 0; continue; }
      const unread = add(want, true);
      errors = unread ? errors + 1 : 0;
      if (errors === ERRORS_IN_A_ROW) throw new Error(`stopped at ${passing()} of ${opts.target} task(s): ${errors} PRs in a row could not be read, the last with: ${unread.message}. The set keeps what was built; the same command goes on from there`);
      if (passing() >= opts.target) return result(false);
    }
    return result(true);
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    const r = build(parseArgs(process.argv.slice(2)), (m) => console.error(m));
    console.log(`${r.tasks.length} task(s) in ${r.path}${r.written ? '' : ' (unchanged, not rewritten)'}`);
    for (const [k, v] of Object.entries(r.counts.repo)) console.log(`  repo ${k}: ${v}`);
    for (const [k, v] of Object.entries(r.counts.size)) console.log(`  size ${k}: ${v}`);
    if (r.dropped.length) console.log(`dropped ${r.dropped.length}:`);
    for (const d of r.dropped) console.log(`  ${d.repo}#${d.pr}: ${d.why}`);
    if (r.target) {
      const { want, passing, failing, ranOut } = r.target;
      for (const f of failing) console.log(`not counted ${f.task}: ${f.why}`);
      console.log(`${ranOut ? 'Ran out of merged PRs: ' : ''}${passing} task(s) pass their own hidden tests, of the ${want} asked for`);
      if (ranOut) process.exitCode = 1;
    }
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
