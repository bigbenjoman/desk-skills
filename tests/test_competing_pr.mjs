// suite: competing PR: another author's open PR naming a ticket, looked for again before its first push
// layer: L2
// covers: desk/bin/competing-pr.mjs desk/bin/recoveries.mjs
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { competing, prWords, search, ticketPrs, verdict } from '../desk/bin/competing-pr.mjs';
import { checkLine } from '../desk/bin/clears-when.mjs';
import { notOwnPr } from '../desk/bin/pass/shared.mjs';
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
t('and carried on past where it does not', old.includes('If it does not, carry on with your branch'), true);
// The pass parks a ticket whose DONE is recorded on a PR from another branch, so no worker is sent there.
t('its worker is never told to finish on it', /AUTOPILOT_DONE|pr=/.test(old), false);
t('the pass would park a DONE on that PR', !!notOwnPr({ key: KEY, branch: BRANCH }, { pr: 60, branch: 'fix/DS-50-old', author: 'ada' }, 'ada'), true);
const olds = verdict(KEY, { theirs: [], own: [{ number: 60, head: 'x/DS-50-a' }, { number: 61, head: 'x/DS-50-b' }] }, { branch: BRANCH });
t('two of them are both named in the park', [olds.code, inlinePark(olds.lines[0])?.includes('PR #60 (x/DS-50-a) and PR #61 (x/DS-50-b)')], [0, true]);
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
  t('a PR the queue says the ticket took over is its own', run([pr(51, 'grace')], [KEY], { DESK_QUEUE: queue }).code, 0);
  t('no ticket, or more than one, is a usage error', [run([], []).code, run([], [KEY, 'x']).code, run([], ['../x']).code], [2, 2, 2]);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
