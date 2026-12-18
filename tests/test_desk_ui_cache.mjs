// suite: pane response cache, repo invalidation, ETags, expiry, memory cap and verification fuzz
// layer: L1
// covers: desk/bin/desk-ui-cache.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { makePaneCache, paneAnswer, sendPane } from '../desk/bin/desk-ui-cache.mjs';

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
now = 5000;
await cache.read(b, 'ai-agents', compute);
assert.equal(builds, 4, 'clock expiry recomputes');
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
await assert.rejects(() => verified.read(a, 'desk-skills', () => answer('wrong')), /mismatch/);
console.log('all passed: repo isolation, ETags, expiry, LRU, racing writes, 1,000-step verification (0 mismatches)');
