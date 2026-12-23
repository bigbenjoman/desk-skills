// Serialized pane answers, bounded by bytes and invalidated by repo rather than individual reads.
import { createHash } from 'node:crypto';
import { cached } from './desk-ui-timing.mjs';

// How long an answer is held with nothing written: the ages and stalls a pane shows move with the clock,
// which no watcher sees, so each is read again at most this old, as desk-q's open screen rereads its
// listing (desk-q-model.mjs REREAD_MS). What else the clock moves is invalidated where it moves: a
// batch's liveness and a check-in passing on the feed's tick or in any rebuild that carries them
// (desk-ui-events.mjs livenessMoved, clockMoved), the
// memory warning, logins and probes on the feed's changed(), and Done today at local midnight.
export const PANE_TTL_MS = 30 * 1000;
// A pane that asks git about refs or worktrees, ps, or a file outside the watched state roots is a
// short-lived key on the feed's 5 s tick instead (desk-ui-events.mjs TICK_MS); fixed-SHA answers come
// from the git-answer cache (git-answers.mjs), which outlives it.
export const TICK_TTL_MS = 5 * 1000;
// How many times a read whose compute an invalidation overtook computes again. Past it the last answer
// is served without being kept, so writes landing faster than one compute never hold a GET open.
export const PANE_RETRIES = 2;

// `verify` computes a fresh answer beside each held one, counts each that differs (`mismatches`) and
// serves the fresh one; tests use a fixed clock while fuzzing state writes.
export function makePaneCache({ cap = 50 * 1024 * 1024, ttl = PANE_TTL_MS, now = Date.now, inv = () => {}, verify = false,
  onMismatch = (key) => console.error(`desk-ui: pane cache mismatch: ${key}`) } = {}) {
  const entries = new Map();
  const pending = new Map();
  let bytes = 0, ver = 0, mismatches = 0;
  // How many invalidations each repo has had (`all` for those of every repo, `any` for every one): a
  // preload's answer (offer) is kept only where none that covers it landed while it computed.
  const stamps = new Map();
  let all = 0, any = 0;
  function drop(key, announce = false) {
    const e = entries.get(key);
    if (e) { bytes -= e.size; entries.delete(key); }
    if (announce) inv({ key, ver: ++ver });
  }
  function invalidate(repo = null) {
    any += 1;
    if (repo == null) all += 1;
    else stamps.set(repo, (stamps.get(repo) ?? 0) + 1);
    for (const [key, e] of entries) if (repo == null || e.repo == null || e.repo === repo) drop(key, true);
    for (const [key, e] of pending) if (repo == null || e.repo == null || e.repo === repo) {
      pending.delete(key);
      inv({ key, ver: ++ver });
    }
  }
  // An answer stamped with the instant it was read (a `generated_at`, a checked-at) keeps that stamp
  // truthfully while held, so verify reads each answer's own instant as the same in both.
  const unstamped = (answer, at) => answer.body.toString().replaceAll(new Date(at).toISOString(), '<read>');
  const same = (a, aAt, b, bAt) => a.status === b.status && (a.body.equals(b.body) || unstamped(a, aAt) === unstamped(b, bAt));
  // `keep` is how long this key is held with nothing written, never past the cache's `ttl` (so a `ttl` of
  // 0 holds nothing, for a suite testing a view rather than the cache).
  async function read(key, repo, compute, { keep = ttl } = {}, tries = 0) {
    let e = entries.get(key);
    if (e && e.expires <= now()) { drop(key); e = null; }
    if (e) {
      entries.delete(key); entries.set(key, e);
      if (verify) {
        const at = now(), fresh = await compute();
        if (!same(e.answer, e.at, fresh, at)) { mismatches += 1; onMismatch(key, e.answer, fresh); cached(false); return fresh; }
      }
      cached(true);
      return e.answer;
    }
    cached(false);
    // A retry joining a fresh GET's compute brings its count with it, so the joined read retries only as
    // often as the retry had left: otherwise each new GET between invalidations restarts the count, and
    // the first GET waits for as long as writes and reads keep coming.
    if (pending.has(key)) { const p = pending.get(key); p.tries = Math.max(p.tries, tries); return p.promise; }
    const token = { repo, tries }, at = now(); // the clock the compute reads, which its expiry runs from
    token.promise = Promise.resolve().then(compute).then((answer) => {
      // Invalidated while it computed: this answer may predate the write, so it is never kept, and is
      // computed again only PANE_RETRIES times; the window hears the inv and reads again regardless.
      if (pending.get(key) !== token) return token.tries < PANE_RETRIES ? read(key, repo, compute, { keep }, token.tries + 1) : answer;
      keepAnswer(key, repo, answer, at, keep);
      return answer;
    }).finally(() => { if (pending.get(key) === token) pending.delete(key); });
    pending.set(key, token);
    return token.promise;
  }
  function keepAnswer(key, repo, answer, at, keep) {
    if (answer.status !== 200) return;
    answer.etag = `"${createHash('sha256').update(answer.body).digest('hex')}"`;
    const size = answer.body.length + Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(answer.headers)) + 128;
    if (size > cap) return;
    drop(key);
    while (bytes + size > cap && entries.size) drop(entries.keys().next().value, true);
    const midnight = new Date(at);
    midnight.setHours(24, 0, 0, 0);
    entries.set(key, { repo, answer, size, at, expires: Math.min(at + Math.min(keep, ttl), +midnight) });
    bytes += size;
  }
  // A preload's read of `key` (desk-ui-preload.mjs): the answer held or already being computed, else
  // `compute`'s, which no other read joins, so a window's own read of the key never waits on a preload's
  // low-priority compute. It is kept as read's is, only where no invalidation covering `repo` landed
  // while it computed and no read has kept a newer answer since.
  async function offer(key, repo, compute, { keep = ttl } = {}) {
    const e = entries.get(key);
    if (e && e.expires > now()) { cached(true); return e.answer; }
    if (pending.has(key)) return pending.get(key).promise;
    cached(false);
    const at = now(), was = { all, any, own: repo == null ? null : stamps.get(repo) ?? 0 };
    const answer = await compute();
    const moved = all !== was.all || (repo == null ? any !== was.any : (stamps.get(repo) ?? 0) !== was.own);
    if (!moved && !(entries.get(key)?.at > at)) keepAnswer(key, repo, answer, at, keep);
    return answer;
  }
  return { read, offer, invalidate, get bytes() { return bytes; }, get size() { return entries.size; }, get mismatches() { return mismatches; } };
}

// Capture the existing route's serialized response so a hit avoids both the route and JSON work.
export async function paneAnswer(read) {
  let answer;
  await read({
    writeHead(status, headers) { answer = { status, headers }; },
    end(body) { answer.body = Buffer.isBuffer(body) ? body : Buffer.from(body ?? ''); },
  });
  return answer;
}

export function sendPane(req, res, answer) {
  const headers = { ...answer.headers, ...(answer.etag && { ETag: answer.etag }) };
  const tags = String(req.headers['if-none-match'] ?? '').split(',').map((s) => s.trim().replace(/^W\//, ''));
  if (answer.etag && (tags.includes(answer.etag) || tags.includes('*'))) {
    delete headers['Content-Length'];
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(answer.status, headers);
  res.end(req.method === 'HEAD' ? undefined : answer.body);
}
