// suite: pane response cache, repo invalidation, ETags, expiry, memory cap and verification fuzz
// layer: L1
// covers: desk/bin/desk-ui-cache.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { PANE_RETRIES, PANE_TTL_MS, TICK_TTL_MS, makePaneCache, paneAnswer, sendPane } from '../desk/bin/desk-ui-cache.mjs';
import { REREAD_MS } from '../desk/bin/desk-q-model.mjs';

let now = 0, builds = 0;
const invalidations = [];
const cache = makePaneCache({ now: () => now, inv: (e) => invalidations.push(e) });
const answer = (value) => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(value)) });
const compute = () => { builds++; return answer(builds); };
const a = '/api/repos/desk-skills', b = '/api/repos/ai-agents';
await cache.read(a, 'desk-skills', compute);
const held = await cache.read(b, 'ai-agents', compute);
cache.invalidate('desk-skills');
assert.equal(await cache.read(b, 'ai-agents', compute), held);
assert.equal(builds, 2);
assert.deepEqual(invalidations, [{ key: a, ver: 1 }]);
await cache.read(a, 'desk-skills', compute);
assert.equal(builds, 3);
assert.equal(PANE_TTL_MS, REREAD_MS, 'held as long as desk-q holds its listing');
now = 5001;
await cache.read(b, 'ai-agents', compute);
assert.equal(builds, 3, 'a re-read past the 5 s tick with nothing written is a hit');
now = PANE_TTL_MS;
await cache.read(b, 'ai-agents', compute);
assert.equal(builds, 4, 'clock expiry recomputes');
await cache.read('/api/workers', null, compute, { keep: TICK_TTL_MS });
now += TICK_TTL_MS;
await cache.read('/api/workers', null, compute, { keep: TICK_TTL_MS });
assert.equal(builds, 6, 'a key on the 5 s tick is read again at the tick');
const none = makePaneCache({ ttl: 0 });
let uncached = 0;
await none.read(a, 'desk-skills', () => answer(++uncached));
await none.read(a, 'desk-skills', () => answer(++uncached));
assert.equal(uncached, 2, 'a ttl of 0 holds nothing');
now = +new Date(2026, 11, 18, 23, 59, 59);
await cache.read('/midnight', null, compute);
const beforeMidnight = builds;
now += 1000;
await cache.read('/midnight', null, compute);
assert.equal(builds, beforeMidnight + 1, 'Done today expires at local midnight');

const captured = await paneAnswer((res) => { res.writeHead(200, { 'Content-Length': 7 }); res.end('{"n":1}'); });
const tagged = await cache.read('/api/health', null, () => captured);
let status, headers, body;
const res = { writeHead(s, h) { status = s; headers = h; }, end(b) { body = b; } };
sendPane({ headers: { 'if-none-match': `"other", W/${tagged.etag}` } }, res, tagged);
assert.equal(status, 304);
assert.equal(body, undefined);
assert.equal(headers.ETag, tagged.etag);
assert.equal(headers['Content-Length'], undefined);
sendPane({ method: 'HEAD', headers: {} }, res, tagged);
assert.equal(status, 200);
assert.equal(body, undefined);
cache.invalidate('ai-agents');
assert(invalidations.some((e) => e.key === '/api/health'), 'aggregate panes depend on every repo');

const small = makePaneCache({ cap: 400 });
await small.read(a, 'desk-skills', () => answer(1));
await small.read(b, 'ai-agents', () => answer(2));
await small.read(a, 'desk-skills', () => { throw new Error('lost MRU'); });
await small.read('/api/health', null, () => answer(3));
assert(small.bytes <= 400);
await small.read(a, 'desk-skills', () => { throw new Error('evicted MRU'); });
let rebuilt = false;
await small.read(b, 'ai-agents', () => { rebuilt = true; return answer(4); });
assert(rebuilt, 'least recently used entry evicted');
await small.read('/huge', null, () => answer('x'.repeat(500)));
assert(small.bytes <= 400, 'oversized answer is not kept');

let release, calls = 0;
const racing = makePaneCache();
const first = racing.read(a, 'desk-skills', async () => {
  if (++calls === 1) await new Promise((r) => { release = r; });
  return answer(calls);
});
await Promise.resolve();
racing.invalidate('desk-skills');
release();
assert.equal((await first).body.toString(), '2', 'an invalidated in-flight read cannot repopulate stale state');
assert.equal(calls, 2);

// Writes landing faster than one compute: every compute is overtaken by an invalidation, as an aggregate
// pane's is while workers write. The GET still resolves, after PANE_RETRIES more computes, and its
// answer is not kept.
let overtaken = 0;
const busy = makePaneCache();
const storm = await busy.read('/api/health', null, async () => {
  overtaken += 1;
  await Promise.resolve();
  busy.invalidate('desk-skills');
  return answer(overtaken);
});
assert.equal(overtaken, PANE_RETRIES + 1, 'retries are bounded');
assert.equal(storm.body.toString(), String(PANE_RETRIES + 1), 'the last compute answers');
assert.equal(busy.size, 0, 'an overtaken answer is never kept');

// The same storm with a fresh GET arriving after each invalidation, as a window reading again on the
// inv does: the overtaken retry joins that GET's compute, and its count goes with it, so the first GET
// still resolves after PANE_RETRIES more computes rather than for as long as the GETs keep coming.
let crowdComputes = 0;
const crowd = makePaneCache();
const crowdGets = [];
const crowdGet = () => crowd.read('/api/decisions', null, async () => {
  const n = ++crowdComputes;
  await Promise.resolve();
  crowd.invalidate('desk-skills');
  if (n < 40) crowdGets.push(crowdGet());
  return answer(n);
});
const firstCrowd = await crowdGet();
const crowdAtFirst = crowdComputes;
// The GETs' computes overlap, so the answer is a later one than the third started, but not the last.
assert(Number(firstCrowd.body) <= 2 * (PANE_RETRIES + 1), `a retry joining a fresh GET keeps its bound (answered by compute ${firstCrowd.body})`);
assert(crowdAtFirst < 40, `the first GET resolves while the GETs keep coming (${crowdAtFirst} computes)`);
for (let i = 0; i < crowdGets.length; i++) await crowdGets[i]; // each GET may start another
assert.equal(crowd.size, 0, 'no overtaken answer in the crowd is kept');

// Real state files, deterministic random writes, aggregate and repo keys checked against fresh reads.
const dir = scratch('desk-ui-cache-');
const repos = ['desk-skills', 'ai-agents'];
for (const repo of repos) writeFileSync(join(dir, repo), '{"queue":0,"batch":0}');
const verified = makePaneCache({ verify: true, now: () => 0 });
const fresh = (repo) => answer(repo == null ? repos.map((r) => JSON.parse(readFileSync(join(dir, r)))) : JSON.parse(readFileSync(join(dir, repo))));
let seed = 1726;
for (let step = 0; step < 1000; step++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const repo = repos[(seed >>> 16) % 2], file = join(dir, repo);
  const state = JSON.parse(readFileSync(file));
  state[seed & 4 ? 'queue' : 'batch'] = step;
  writeFileSync(file, JSON.stringify(state));
  verified.invalidate(repo);
  for (const r of [...repos, null]) {
    const key = r == null ? '/api/repos' : `/api/repos/${r}`;
    await verified.read(key, r, () => fresh(r));
    await verified.read(key, r, () => fresh(r));
  }
}
assert.equal(verified.mismatches, 0);
const said = [];
const checked = makePaneCache({ verify: true, now: () => 0, onMismatch: (key) => said.push(key) });
await checked.read(a, 'desk-skills', () => answer('held'));
assert.equal((await checked.read(a, 'desk-skills', () => answer('wrong'))).body.toString(), '"wrong"', 'verify serves the fresh answer');
assert.equal(checked.mismatches, 1);
assert.deepEqual(said, [a]);
console.log('ok   repo isolation, ETags, expiry, LRU, racing writes, bounded retries, 1,000-step verification (0 mismatches)');
