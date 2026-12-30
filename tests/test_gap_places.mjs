// suite: the review a fix takes its gap places from: at the PR's head or carried to it, by each login whose verdict counts (gap-places.mjs)
// layer: L2
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { scratch } from './scratch.mjs';
import { carryIn, gapPlacesAt, gateRows, ticketCarryIn } from '../desk/bin/gap-places.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// A checkout whose origin holds a PR: the reviewed commit A, then a clean merge of the base (B), then a commit of the PR's own (C).
const T = scratch('gap-places-');
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const work = join(T, 'work'), origin = join(T, 'origin.git'), checkout = join(T, 'checkout');
const run = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (file, text) => { writeFileSync(join(work, file), text); run(work, 'add', '-A'); run(work, 'commit', '-q', '-m', file); return run(work, 'rev-parse', 'HEAD'); };
mkdirSync(work);
execFileSync('git', ['init', '-q', '--bare', origin], { env });
run(work, 'init', '-q', '-b', 'main');
run(work, 'remote', 'add', 'origin', origin);
commit('a.txt', 'base\n');
run(work, 'push', '-q', 'origin', 'main');
execFileSync('git', ['clone', '-q', '-b', 'main', origin, checkout], { env, stdio: 'ignore' });
run(work, 'checkout', '-q', '-b', 'pr');
const A = commit('b.txt', 'pr work\n');
run(work, 'checkout', '-q', 'main'); commit('c.txt', 'other\n');
run(work, 'checkout', '-q', 'pr'); run(work, 'merge', '-q', '--no-edit', 'main');
const B = run(work, 'rev-parse', 'HEAD');
const C = commit('b.txt', 'pr work, changed\n');
const headAt = (sha) => run(work, 'push', '-q', '-f', 'origin', 'main', `${sha}:refs/pull/7/head`);

const body = (sha, more = '') => `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${sha} p0=0 p1=0 p2=0 deferred=0 gaps=1 unrefuted=0 partial=0 vendor=codex round=1 -->\n${more}\n### Requirement gaps\n- AC1: "every call" — src/a.mjs:4 makes one`;
const by = (login, sha, more) => ({ author: { login }, authorAssociation: 'COLLABORATOR', body: body(sha, more) });
const view = (head, ...reviews) => ({ headRefOid: head, baseRefName: 'main', reviews });
const local = { key: 'T-1', result: { pr: 7 }, levers: { set: [] } };
const read = (tk, v, dir = checkout) => gapPlacesAt(tk, v, { logins: 'me', carry: ticketCarryIn(dir, tk, v) }).body;

const never = () => { throw new Error('git asked'); };
t('a review at the head is read with no git asked', gapPlacesAt(local, view(B, by('me', B)), { logins: 'me', carry: never }).body, body(B));
headAt(B);
t('DS-2056 AC2 one on the commit before a clean base merge is read, the head fetched for it', read(local, view(B, by('me', A))), body(A));
t('a PR not read has none', read(local, null), null);
t('nor one whose base is not known', read(local, { ...view(B, by('me', A)), baseRefName: undefined }), null);
t('nor one with no checkout to ask', [read(local, view(B, by('me', A)), null), read(local, view(B, by('me', A)), join(T, 'gone'))].join(), ',');
t('another login\'s review on a local ticket\'s PR is not desk\'s', read(local, view(B, by('session', A))), null);
headAt(C);
t('a review the PR\'s own commit moved past is not read', read(local, view(C, by('me', A))), null);

// The review-reuse lever on, from the ticket's pin or the repo's row: the review carries only by the files it rests on.
headAt(B);
const pinned = { ...local, levers: { set: ['review-reuse'] } };
const rests = (file) => `<!-- desk-review:rests-on v=1 files=${JSON.stringify([file])} -->`;
t('under review-reuse a review resting on files the base left alone is read', read(pinned, view(B, by('me', A, rests('b.txt')))), body(A, rests('b.txt')));
t('and one resting on a file the base moved is not', read(pinned, view(B, by('me', A, rests('c.txt')))), null);
const unpinned = { key: 'T-1', result: { pr: 7 } }, moved = view(B, by('me', A, rests('c.txt')));
const underRow = (on) => gapPlacesAt(unpinned, moved, { logins: 'me', carry: ticketCarryIn(checkout, unpinned, moved, () => ({ on })) }).body != null;
t('a ticket with no pin reads the row it is given', `${underRow([])} ${underRow(['review-reuse'])}`, 'true false');
t('a pin that cannot be read carries nothing', read({ ...local, levers: 'x' }, view(B, by('me', A))), null);
// The epic PR is no ticket's: its number, head and base are given, and the row's lever.
const epic = (from, more, on) => !!carryIn(checkout, { pr: 7, head: B, base: 'main', reuse: () => on })(from, body(from, more));
t('a PR with no ticket carries a verdict past a clean base merge, by the lever it is given', [epic(A, '', false), epic(A, rests('b.txt'), true), epic(A, rests('c.txt'), true)].join(), 'true,true,false');

// A cloud ticket's own PR: the login that opened it, and the one that posted the verdict at its cloud head.
const cloud = (more) => ({ ...local, location: 'cloud', cloud: { pr: 7, ...more } });
t('DS-2056 AC2 the PR opener\'s review counts on a cloud ticket', read(cloud({ opener: 'session' }), view(B, by('session', B))), body(B));
t('DS-2056 AC2 and so does whoever posted it at the cloud head', read(cloud({ head: B }), view(B, by('session', B))), body(B));
t('DS-2056 AC2 carried past a base merge too', read(cloud({ opener: 'session', head: A }), view(B, by('session', A))), body(A));
t('not on another PR of that ticket\'s', read({ ...cloud({ opener: 'session' }), result: { pr: 8 } }, view(B, by('session', B))), null);

// Another account's review at the head, where a red review gate has the pass work that one.
{
  const j = JSON.stringify, BOT = 'agent-pullbot', GATE = '🔐 Review gate';
  const clean = (login) => ({ ...by(login, B), body: body(B).replace('gaps=1', 'gaps=0').replace(/\n### Requirement gaps[^]*/, '') });
  const theirs = { ...by(BOT, B, 'theirs'), state: 'COMMENTED', commit: { oid: B } };
  const status = (errors = [], head = B) => ({ pr: 7, head, checks: [{ name: GATE, status: 'completed', conclusion: 'failure', runId: '9', errors }] });
  const COUNTED = '1 open requirement gap(s).';
  const gates = (kind, reviewers = null) => ({ required: [GATE], advisory: [], stateChecks: [{ name: GATE, kind, ...(kind === 'external' ? { login: BOT } : {}) }], reviewers });
  const of = (reviews, g, s = status([COUNTED])) => { const { t: _, ...r } = gapPlacesAt({ ...local, pr_status: s }, reviews && view(B, ...reviews), { logins: 'me', carry: () => false, gates: g }); return j(r); };
  const want = j({ body: theirs.body, by: BOT });
  t('DS-2056 AC2 the review a red gate counts is read, whoever posted it', of([clean('me'), theirs], gates('approval')), want);
  t('DS-2056 AC2 so is §4 Gate reviewers\', where a verdict check is red', of([clean('me'), theirs], gates('verdict', BOT), status()), want);
  t('DS-2056 AC2 and the outside reviewer\'s an external check reads', of([clean('me'), theirs], gates('external'), status()), want);
  t('an approval in words after it leaves the outside reviewer\'s gaps standing, as the pass reads them', of([clean('me'), theirs, { ...theirs, body: 'Approved.', state: 'APPROVED' }], gates('external'), status()), want);
  t('DS-2056 AC2 so is one a gate calls not clean in no count', of([clean('me'), theirs], gates('approval'), status([`The desk-review verdict at ${B.slice(0, 9)} is not clean: gaps=1.`])), want);
  t('DS-2056 AC2 ahead of desk\'s own, which the pass works after it', of([by('me', B), theirs], gates('approval')), want);
  t('a gate counting desk\'s own review reads that one, as desk\'s', of([by('me', B)], gates('approval')), j({ body: body(B) }));
  t('another account\'s with no gap leaves desk\'s', of([by('me', B), clean(BOT)], gates('verdict', BOT), status()), j({ body: body(B) }));
  const green = { ...status(), checks: [{ name: GATE, status: 'completed', conclusion: 'success', runId: '9' }] };
  t('one no red gate reads is not read', of([clean('me'), theirs], gates('approval'), green), j({ body: clean('me').body }));
  t('DS-2076 AC2 one an approval gate reads is, whatever its error line says', of([clean('me'), theirs], gates('approval'), status()), want);
  t('nor one §4 Gate reviewers does not name, whose gate then counts gaps nobody listed', of([clean('me'), theirs], gates('approval', 'other-bot')), j({ body: clean('me').body, missing: GATE }));
  t('nor any by a status read at another head, or for another PR', j([status([COUNTED], A), { ...status([COUNTED]), pr: 8 }].map((s) => of([clean('me'), theirs], gates('approval'), s))), j([1, 2].map(() => j({ body: clean('me').body }))));
  t('DS-2056 AC3 with the PR unread, a gate that counts gaps is named for the worker to read', of(null, gates('approval')), j({ body: null, missing: GATE }));
  const rows = { 'required-checks': ['tests'], 'state-checks': [`${GATE}: approval`] };
  t('the gates are read from the repo\'s rows', j(gateRows((id) => rows[id] ?? null, () => [BOT, 'x'])), j({ required: ['tests'], advisory: [], stateChecks: [{ name: GATE, kind: 'approval' }], reviewers: `${BOT},x` }));
  t('and a row that cannot be read is as unset', j(gateRows((id) => { if (id !== 'state-checks') throw new Error('bad'); return ['none']; }, () => { throw new Error('bad'); })), j({ required: [], advisory: [], stateChecks: [], reviewers: null }));
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
