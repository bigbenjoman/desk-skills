// suite: competing PR: another author's open PR naming a ticket, looked for again before its first push
// layer: L2
// covers: desk/bin/competing-pr.mjs desk/bin/recoveries.mjs desk/bin/closing-keywords.mjs
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { competing, prWords, search, ticketPrs, verdict } from '../desk/bin/competing-pr.mjs';
import { checkLine } from '../desk/bin/clears-when.mjs';
import { notOwnPr } from '../desk/bin/pass/shared.mjs';
import { noWorkerWork, personOnlyStep, sessionPark } from '../desk/bin/batch-state.mjs';
import { renderLastRound } from '../desk/bin/handoff.mjs';
import { pushPark } from '../desk/bin/recoveries.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const j = (x) => JSON.stringify(x);
const t = (name, got, want) => { const ok = j(got) === j(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };

const KEY = 'DS-50';
const BRANCH = 'fix/DS-50-thing';
const pr = (number, login, more = {}) => ({ number, title: `fix(x): ${KEY} the thing`, headRefName: `fix/${KEY}-theirs`, isCrossRepository: false, author: login === null ? null : { login, is_bot: false }, ...more });
const mine = (more = {}) => pr(60, 'ada', { headRefName: BRANCH, ...more });
const nums = (prs, o = {}) => { const r = competing(prs, { key: KEY, branch: BRANCH, logins: 'ada,ada-review', ...o }); return { theirs: r.theirs.map((p) => p.number), own: r.own.map((p) => p.number) }; };

// Whose PR each one is.
t('AC1 another author\'s PR on another branch is found', nums([pr(51, 'grace')]), { theirs: [51], own: [] });
t('AC1 one naming the ticket in its branch alone is found', nums([pr(51, 'grace', { title: 'tidy' })]), { theirs: [51], own: [] });
t('AC1 a fork\'s is found', nums([pr(51, 'grace', { isCrossRepository: true, headRefName: 'patch-1' })]), { theirs: [51], own: [] });
t('AC3 a teammate\'s on the ticket\'s own branch name is theirs', nums([pr(51, 'grace', { headRefName: BRANCH })]), { theirs: [51], own: [] });
t('AC3 a fork\'s on that branch name, by an app, is theirs', nums([pr(51, 'app/x', { headRefName: BRANCH, isCrossRepository: true, author: { login: 'app/x', is_bot: true } })]), { theirs: [51], own: [] });
t('AC4 the worker\'s own is own', nums([mine()]), { theirs: [], own: [60] });
t('AC4 desk\'s own login is own on any branch, whatever its case', nums([pr(61, 'Ada')]), { theirs: [], own: [61] });
t('AC4 an app\'s on the ticket\'s branch is own', nums([mine({ author: { login: 'app/claude', is_bot: true } })]), { theirs: [], own: [60] });
t('AC4 one with no author on the ticket\'s branch is own', nums([mine({ author: null })]), { theirs: [], own: [60] });
t('AC4 with no login of desk\'s known, the one on its branch is own and another is not', nums([mine(), pr(51, 'grace')], { logins: null }), { theirs: [51], own: [60] });
t('AC4 a PR the ticket records is own, whoever opened it', nums([pr(51, 'grace')], { recorded: [51] }), { theirs: [], own: [51] });
t('AC3 beside its own, another author\'s is still found', nums([mine(), pr(51, 'grace')]), { theirs: [51], own: [60] });
const mention = { title: 'fix(x): DS-60 follows DS-50', headRefName: 'fix/DS-60-x' };
t('a sibling ticket\'s PR that only mentions this one is neither its own nor a competing one', [nums([pr(62, 'ada', mention)]), nums([pr(62, 'grace', mention)])], [{ theirs: [], own: [] }, { theirs: [], own: [] }]);
t('nor is one titled for this ticket on a sibling\'s branch', nums([pr(62, 'grace', { headRefName: 'fix/DS-60-x' })]), { theirs: [], own: [] });
t('one naming this ticket first, and another after it, is for this one', nums([pr(51, 'grace', { headRefName: 'patch-1', title: 'fix: DS-50 and DS-60' })]), { theirs: [51], own: [] });
// One that names the ticket only in its body, on a line delivering it, as admission reads one (intake.mjs).
const rollUp = (body, login = 'grace', more = {}) => nums([pr(63, login, { title: 'feat: checkout', headRefName: 'epic/checkout', body, ...more })]);
t('AC3 another author\'s whose body alone delivers the ticket is found', ['Closes DS-50', '- [ ] DS-50 the thing', 'Fixes DS-49, and **DS-50**', '* [x] [DS-50](https://x.test/DS-50)'].map((b) => rollUp(b)), Array(4).fill({ theirs: [63], own: [] }));
t('AC3 so is one titled for another ticket', rollUp('Closes DS-50', 'grace', { title: 'fix: DS-60 x', headRefName: 'fix/DS-60-x' }), { theirs: [63], own: [] });
t('AC5 one whose body only cites it, or delivers a near-miss key, is not', ['Follows DS-50.', '- DS-50 is separate', '- [ ] Check the crash; see DS-50', 'Closes DS-501', '', null].map((b) => rollUp(b)), Array(6).fill({ theirs: [], own: [] }));
t('AC4 desk\'s own roll-up listing the ticket is neither its own nor a competing one', rollUp('- [ ] DS-50 the thing', 'ada'), { theirs: [], own: [] });
t('AC3 a GitHub-issue ticket another author\'s body closes is found', competing([pr(63, 'grace', { title: 'tidy', headRefName: 'tidy', body: 'Closes #12' })], { key: 'issue-12' }).theirs.length, 1);
t('a ticket whose key has no family takes any PR that names it', competing([pr(51, 'grace', { headRefName: 'fix/tidy-docs', title: 'tidy' })], { key: 'tidy-docs' }).theirs.length, 1);
t('AC5 a near-miss key is not the ticket', nums([pr(51, 'grace', { title: 'fix: DS-501 x', headRefName: 'fix/DS-501' }), pr(52, 'grace', { title: 'fix: ADS-50 x', headRefName: 'x' })]), { theirs: [], own: [] });
t('the PRs a ticket records are its results, its draft and one it took over', ticketPrs({ result: { pr: '7' }, draft_pr: 8, took_over: '9' }), [7, 8, 9]);
t('and a ticket not in the queue records none', ticketPrs(undefined), []);

// What the worker is told of each result.
const at = Date.parse('2026-12-30T12:00:00Z');
const theirs = verdict(KEY, competing([pr(51, 'grace')], { key: KEY }));
t('AC3 another author\'s PR exits 3', theirs.code, 3);
const parkOf = (v) => v.lines.find((l) => l.startsWith('AUTOPILOT_PARK: '))?.slice('AUTOPILOT_PARK: '.length);
t('AC3 its park names that PR by number and author', parkOf(theirs)?.startsWith(`${KEY} already has PR #51 by grace open`), true);
t('AC3 and it says not to push or open one', theirs.lines[0].includes('Do not push or open a PR.'), true);
const two = verdict(KEY, competing([pr(51, 'grace'), pr(52, null)], { key: KEY }));
t('AC3 two are both named', parkOf(two)?.includes('PR #51 by grace and PR #52 by an unknown author'), true);
t('AC4 only its own exits 0, with no park', [verdict(KEY, competing([mine()], { key: KEY, logins: 'ada' })).code, parkOf(verdict(KEY, { theirs: [], own: [{ number: 60, head: BRANCH }] })) ?? null], [0, null]);
t('AC5 none exits 0, with no park', [verdict(KEY, { theirs: [], own: [] }).code, parkOf(verdict(KEY, { theirs: [], own: [] })) ?? null], [0, null]);
const ownAt = (head) => verdict(KEY, { theirs: [], own: [{ number: 60, head }] }, { branch: BRANCH }).lines[0];
t('AC4 its own on its branch is carried on with', ownAt(BRANCH), `own: PR #60 is this ticket's own, on your branch: carry on with it`);
const inlinePark = (line) => /`AUTOPILOT_PARK: ([^`]+)`/.exec(line)?.[1];
const old = ownAt('fix/DS-50-old');
t('desk\'s PR on another branch is named, and parked on by number where it holds the change', [old.includes('PR #60 (fix/DS-50-old) is open for DS-50'), inlinePark(old)?.startsWith('DS-50\'s change is already in PR #60 (fix/DS-50-old), on another branch')], [true, true]);
t('and carried on past where it does not', old.includes('If it does not, or that answer says to, carry on with your branch'), true);
// The pass parks a ticket whose DONE is recorded on a PR from another branch, so no worker is sent there.
t('its worker is never told to finish on it', /AUTOPILOT_DONE|pr=/.test(old), false);
t('the pass would park a DONE on that PR', !!notOwnPr({ key: KEY, branch: BRANCH }, { pr: 60, branch: 'fix/DS-50-old', author: 'ada' }, 'ada'), true);
const olds = verdict(KEY, { theirs: [], own: [{ number: 60, head: 'x/DS-50-a' }, { number: 61, head: 'x/DS-50-b' }] }, { branch: BRANCH });
t('two of them are both named to its worker, which parks naming only the one that holds the change', [olds.code, olds.lines[0].includes('PR #60 (x/DS-50-a) and PR #61 (x/DS-50-b) are open for DS-50'),
  olds.lines[0].includes('naming only the one that holds it'), inlinePark(olds.lines[0])?.startsWith('DS-50\'s change is already in PR #<n> (<its branch>), on another branch'), /#6[01]/.test(inlinePark(olds.lines[0]))], [0, true, true, true, false]);
// Each park offers two answers, and neither sends back a worker that can only park again.
t('the park on desk\'s own PR offers keeping it, by dropping the ticket, or carrying on beside it', inlinePark(old)?.endsWith('Keep PR #60 and take DS-50 out of the batch (after discarding my unpushed commits), or answer "carry on beside PR #60" for me to push my branch and open my own? Not reached: <each step left>'), true);
t('the park on another author\'s offers leaving it to them the same way', [parkOf(theirs), parkOf(two)].map((q) => q.slice(q.indexOf('Leave'), q.indexOf(' for me'))),
  ['PR #51', 'PR #51 and PR #52'].map((n) => `Leave DS-50 to ${n} and drop it (after discarding my unpushed commits), or answer "carry on beside ${n}"`));
t('needs-you recommends dropping the ticket where desk\'s PR holds the change, and not where another author\'s may not', [inlinePark(old), inlinePark(olds.lines[0]), parkOf(theirs), parkOf(two)].map(noWorkerWork), [true, true, false, false]);
t('neither is read as a step only a person or a session takes', [inlinePark(old), parkOf(theirs)].map((q) => [personOnlyStep(q), sessionPark(q)]), [[null, false], [null, false]]);
const unread = verdict(KEY, { failed: 'HTTP 502' }, { now: at });
t('AC6 a failed search exits 4, saying it is no proof', [unread.code, unread.lines[0].includes('HTTP 502'), unread.lines[0].includes('not proof there is none')], [4, true, true]);
const clears = unread.lines.find((l) => l.startsWith('AUTOPILOT_PARK_CLEARS_WHEN: '))?.slice('AUTOPILOT_PARK_CLEARS_WHEN: '.length);
t('AC6 its park clears half an hour on', clears, 'after 2026-12-30T12:30:00.000Z');
t('AC6 on a condition a pass reads', checkLine(clears).ok, true);
t('no such park is a push the pass makes for the worker', [parkOf(theirs), parkOf(two), parkOf(unread), inlinePark(old), 'the push was refused, So No Second PR was started'].map((q) => pushPark(q)), [false, false, false, false, false]);
t('negative control: a refused push still is', pushPark('git push origin fix/DS-50 was refused'), true);
t('a PR with no author is worded so', prWords([{ number: 5, author: null }]), 'PR #5 by an unknown author');

// The retries.
{
  const slept = [];
  const sleep = async (ms) => { slept.push(ms); };
  let n = 0;
  const after = (fail, prs) => () => { if (n++ < fail) throw Object.assign(new Error('x'), { stderr: 'gh: first\nHTTP 502\n' }); return prs; };
  t('AC6 a read that fails twice and then answers is an answer', (await search(after(2, [pr(51, 'grace')]), { key: KEY }, sleep)).theirs.length, 1);
  t('and waited longer before the second retry', slept, [10_000, 30_000]);
  n = 0;
  t('AC6 one that fails three times is a failed search, never none', await search(after(9, []), { key: KEY }, sleep), { failed: 'HTTP 502' });
  t('after three tries', n, 3);
}

// The command, in a worktree on the ticket's branch, over a stub gh.
{
  const T = scratch('competing-pr-');
  const repo = join(T, 'repo'), stub = join(T, 'stub'), log = join(T, 'gh.log'), answer = join(T, 'prs.json');
  for (const d of [repo, stub, join(T, 'home')]) mkdirSync(d);
  execFileSync('git', ['init', '-q', '-b', BRANCH, repo]);
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git']);
  writeFileSync(join(stub, 'gh'), `#!/bin/sh\necho "$*" >> "${log}"\n[ -s "${answer}" ] || { echo "HTTP 502: Bad Gateway" >&2; exit 1; }\ncat "${answer}"\n`);
  chmodSync(join(stub, 'gh'), 0o755);
  const config = join(T, 'config.md'), queue = join(T, 'queue.json');
  writeFileSync(config, '## 1. People\n\n| Field | Value |\n|---|---|\n| GitHub handle | `ada` |\n');
  writeFileSync(queue, j({ version: 1, tickets: { [KEY]: { key: KEY, took_over: '51' } } }));
  const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'competing-pr.mjs');
  const run = (prs, args = [KEY], env = {}) => {
    writeFileSync(answer, prs ? j(prs) : '');
    writeFileSync(log, '');
    const r = spawnSync('node', [bin, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: join(T, 'home'), PATH: `${stub}:${process.env.PATH}`, DESK_CONFIG: config, DESK_QUEUE: join(T, 'none.json'), DESK_COMPETING_WAITS: '0,0', ...env } });
    return { code: r.status, out: r.stdout, err: r.stderr, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
  };
  const hit = run([pr(51, 'grace')]);
  t('AC2 the command finds a PR opened since the spawn, and exits 3', [hit.code, hit.out.includes('AUTOPILOT_PARK: DS-50 already has PR #51 by grace open')], [3, true]);
  t('AC2 it reads GitHub itself, every author\'s, once', [hit.calls.length, hit.calls[0]?.includes('pr list --repo acme/widgets --state open'), /--author|--search|--head/.test(hit.calls[0] ?? '')], [1, true, false]);
  t('AC4 its own PR exits 0', run([mine()]).code, 0);
  t('AC5 no PR exits 0', [run([]).code, run([]).out.trim()], [0, 'none: no open PR names DS-50: carry on']);
  const bad = run(null);
  t('AC6 a failed read exits 4 after three tries, naming the error', [bad.code, bad.calls.length, bad.out.includes('HTTP 502: Bad Gateway')], [4, 3, true]);
  const body = run([pr(63, 'grace', { title: 'feat: checkout', headRefName: 'epic/checkout', body: 'Closes DS-50' })]);
  t('AC2 AC3 it asks for each PR\'s body, and parks on one that delivers the ticket only there', [body.calls[0]?.includes('title,body,author'), body.code, body.out.includes('already has PR #63 by grace open')], [true, 3, true]);

  // Each answer to the park on desk's own PR, taken to its end: PR #60 is on fix/DS-50-old.
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const wt = join(T, 'wt'), held = join(T, 'state', 'queue.json');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', '--detach');
  git('worktree', 'add', '-q', wt, BRANCH);
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-C', wt, 'commit', '-q', '--allow-empty', '-m', 'feat: DS-50']);
  mkdirSync(dirname(held));
  writeFileSync(held, j({ version: 1, batch: 'b', tickets: { [KEY]: { key: KEY, type: 'Bug', lane: 'A', state: 'parked', branch: BRANCH, worktree: wt, park: { question: inlinePark(old) } } } }));
  const drop = () => { const r = spawnSync('node', [join(dirname(bin), 'queue.mjs'), 'drop', KEY], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: join(T, 'home'), PATH: `${stub}:${process.env.PATH}`, DESK_CONFIG: config, DESK_QUEUE: held, DESK_REPO_DIR: repo, DESK_REPO_ROOT: repo } }); return { code: r.status, out: r.stdout + r.stderr }; };
  const refused = drop();
  t('keep PR #60: the drop is refused while the unpushed commits are there, as the park says', [refused.code !== 0, refused.out.includes('commit(s) not pushed')], [true, true]);
  execFileSync('git', ['-C', wt, 'reset', '-q', '--hard', 'origin/main']);
  const dropped = drop();
  t('and once they are discarded the ticket leaves the batch, so nothing parks it again', [dropped.code, KEY in JSON.parse(readFileSync(held, 'utf8')).tickets, existsSync(wt)], [0, false, false]);

  const desks = pr(60, 'ada', { headRefName: 'fix/DS-50-old' });
  const brief = renderLastRound({ key: KEY, round: { stage: '7', question: inlinePark(old) }, answers: ['carry on beside PR #60'], branch: BRANCH, worktree: '/w', base: 'origin/main', commits: ['abc1234 feat: DS-50'], resumePath: '/r', competing: competing([desks], { key: KEY, branch: BRANCH, logins: 'ada' }) });
  t('carry on: the next worker is told that answer settles it, to push and to name PR #60', [brief.includes('carry on beside PR #60'), brief.includes('or that answer says to, carry on with your branch and name that PR in your PR\'s body'), brief.includes('open the draft PR')], [true, true, true]);
  git('checkout', '-q', '-B', BRANCH);
  const after = run([desks, pr(70, 'ada', { headRefName: BRANCH })]);
  t('and its own PR beside #60 is the ticket\'s, which the pass records done', [after.code, after.out.trim(), notOwnPr({ key: KEY, branch: BRANCH }, { pr: 70, branch: BRANCH, author: 'ada' }, 'ada')], [0, 'own: PR #70 is this ticket\'s own, on your branch: carry on with it', null]);
  t('a PR the queue says the ticket took over is its own', run([pr(51, 'grace')], [KEY], { DESK_QUEUE: queue }).code, 0);
  t('no ticket, or more than one, is a usage error', [run([], []).code, run([], [KEY, 'x']).code, run([], ['../x']).code], [2, 2, 2]);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
