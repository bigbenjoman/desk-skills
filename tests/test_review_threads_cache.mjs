// suite: review-threads cache (a PR's threads are read again only when its head, updatedAt or unresolved count changed, DS-1398)
// layer: L2
// covers: desk/bin/review-threads.mjs
// cachedThreads as the pass calls it, and `review-threads.mjs fetch` as merge-driver.sh runs it, against a
// counting gh stub on PATH and a scratch cache directory.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { cachedThreads, dropThreads, threadsCachePath, threadsKey } from '../desk/bin/review-threads.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const REPO = 'acme/widgets';
const HEAD = 'a'.repeat(40);
const T0 = '2026-12-06T10:00:00Z', T1 = '2026-12-06T10:05:00Z';
const payload = (head, ...bodies) => JSON.stringify({ data: { repository: { pullRequest: { headRefOid: head, reviewDecision: null, reviews: { nodes: [] },
  reviewThreads: { nodes: bodies.map((body, i) => ({ id: `T${i}`, isResolved: false, path: 'a.txt', line: 1, comments: { nodes: [{ author: { login: 'someone' }, body }] } })) } } } } });

const dir = scratch('rt-cache-');
const cache = join(dir, 'cache');
// The live read the pass hands cachedThreads, counting its calls and answering with `now`.
let calls = 0, now = payload(HEAD, 'first comment');
const read = () => { calls++; return { ok: true, out: now }; };
const pass = (fp) => cachedThreads({ dir: cache, repo: REPO, n: 7, ...fp, read });
const texts = (r) => JSON.parse(r.out).data.repository.pullRequest.reviewThreads.nodes.map((x) => x.comments.nodes[0].body);

t('the key needs a head and updatedAt', [threadsKey({ head: HEAD }), threadsKey({ head: HEAD, updated: T0 }), threadsKey({ head: HEAD, updated: T0, unresolved: 2 })], [null, `${HEAD}@${T0}#-`, `${HEAD}@${T0}#2`]);

// AC1: an unchanged PR is answered from the disk cache with no GitHub call.
pass({ head: HEAD, updated: T0 });
const again = pass({ head: HEAD, updated: T0 });
t('DS-1398 AC1 an unchanged PR reads GitHub once', calls, 1);
t('DS-1398 AC1 and is answered from the cache', [again.ok, again.cached, texts(again)], [true, true, ['first comment']]);

// AC2: a new review comment moves updatedAt, and the next read goes to GitHub and sees it.
now = payload(HEAD, 'first comment', 'a new comment');
const moved = pass({ head: HEAD, updated: T1 });
t('DS-1398 AC2 a new comment (updatedAt moved) is read from GitHub', [calls, texts(moved)], [2, ['first comment', 'a new comment']]);
// The unresolved count, where the caller has it, keys the entry too.
pass({ head: HEAD, updated: T1, unresolved: 3 });
t('DS-1398 a changed unresolved count is read from GitHub', calls, 3);
// A new head is a new key; a payload for another head than the key's is never kept.
const NEW = 'b'.repeat(40);
pass({ head: NEW, updated: T1 });
pass({ head: NEW, updated: T1 });
t('DS-1398 a payload for another head is not kept under the key', calls, 5);
// No fingerprint: read every time, nothing written.
const before = calls;
pass({});
pass({ head: HEAD });
t('DS-1398 a caller with no head and updatedAt reads GitHub each time', calls - before, 2);
// A failed read is not kept.
const failing = cachedThreads({ dir: cache, repo: REPO, n: 8, head: HEAD, updated: T0, read: () => { calls++; return { ok: false, out: 'HTTP 502' }; } });
t('DS-1398 a failed read is answered as failed and not kept', [failing.ok, existsSync(threadsCachePath(cache, REPO, 8))], [false, false]);

// The merge driver's read: review-threads.mjs fetch with a counting gh stub first on PATH.
const bin = join(dir, 'bin');
const ghLog = join(dir, 'gh.log'), ghOut = join(dir, 'gh.out');
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bash
for x in "$@"; do case "$x" in query=*) ;; *) printf '%s ' "$x" ;; esac; done >> '${ghLog}'
echo >> '${ghLog}'
cat '${ghOut}'
`, { mode: 0o755 });
const ghCalls = () => (existsSync(ghLog) ? readFileSync(ghLog, 'utf8').split('\n').filter(Boolean).length : 0);
const fetch = (...args) => {
  const r = spawnSync('node', [new URL('../desk/bin/review-threads.mjs', import.meta.url).pathname, 'fetch', '--repo', REPO, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  return { status: r.status, out: r.stdout };
};

// AC3: the pass read #9's threads; the merge driver, at the same head and updatedAt, uses that answer.
now = payload(HEAD, 'read by the pass');
cachedThreads({ dir: cache, repo: REPO, n: 9, head: HEAD, updated: T0, read });
writeFileSync(ghOut, payload(HEAD, 'read by the driver'));
const shared = fetch('--pr', '9', '--cache-dir', cache, '--head', HEAD, '--updated', T0);
t('DS-1398 AC3 the merge driver uses the pass\'s cached answer', [ghCalls(), shared.status, texts(shared)], [0, 0, ['read by the pass']]);
// --cached-exit tells the driver a kept answer from a live one, so only a live read is shadow-compared.
const keptExit = fetch('--pr', '9', '--cache-dir', cache, '--head', HEAD, '--updated', T0, '--cached-exit', '3');
t('DS-1398 --cached-exit marks an answer from the cache', [ghCalls(), keptExit.status, texts(keptExit)], [0, 3, ['read by the pass']]);
// And the other way about: what the driver read, the pass reuses.
const liveExit = fetch('--pr', '10', '--cache-dir', cache, '--head', HEAD, '--updated', T0, '--cached-exit', '3');
t('DS-1398 --cached-exit leaves a live read at exit 0', liveExit.status, 0);
const c0 = calls;
const fromDriver = cachedThreads({ dir: cache, repo: REPO, n: 10, head: HEAD, updated: T0, read });
t('DS-1398 AC3 the pass uses the merge driver\'s cached answer', [ghCalls(), calls - c0, texts(fromDriver)], [1, 0, ['read by the driver']]);
t('DS-1398 the driver\'s gh read names the PR', readFileSync(ghLog, 'utf8').trim(), `api graphql -f owner=acme -f name=widgets -F n=10`);
// The driver with no fingerprint (a PR no list holds, or a list without updatedAt) reads GitHub.
fetch('--pr', '10', '--cache-dir', cache, '--head', '', '--updated', '');
t('DS-1398 the driver with no updatedAt reads GitHub', ghCalls(), 2);

// AC4: a missing or unreadable cache file is read from GitHub as today.
dropThreads(cache, REPO, 10);
t('DS-1398 desk\'s own reply or resolve drops the PR\'s file', existsSync(threadsCachePath(cache, REPO, 10)), false);
fetch('--pr', '10', '--cache-dir', cache, '--head', HEAD, '--updated', T0);
t('DS-1398 AC4 a missing cache file is read from GitHub', ghCalls(), 3);
writeFileSync(threadsCachePath(cache, REPO, 10), '{ not json');
const unreadable = fetch('--pr', '10', '--cache-dir', cache, '--head', HEAD, '--updated', T0);
t('DS-1398 AC4 an unreadable cache file is read from GitHub', [ghCalls(), unreadable.status, texts(unreadable)], [4, 0, ['read by the driver']]);
const dropCli = spawnSync('node', [new URL('../desk/bin/review-threads.mjs', import.meta.url).pathname, 'drop', '--repo', REPO, '--pr', '10', '--cache-dir', cache], { encoding: 'utf8' });
t('DS-1398 review-threads.mjs drop removes the PR\'s file', [dropCli.status, existsSync(threadsCachePath(cache, REPO, 10))], [0, false]);

console.log(fails ? `${fails} failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
