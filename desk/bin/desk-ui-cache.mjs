// Serialized pane answers, bounded by bytes and invalidated by repo rather than individual reads.
import { createHash } from 'node:crypto';
import { cached } from './desk-ui-timing.mjs';

// `verify` compares a held answer with a fresh one; tests use a fixed clock while fuzzing state writes.
export function makePaneCache({ cap = 50 * 1024 * 1024, ttl = 5000, now = Date.now, inv = () => {}, verify = false } = {}) {
  const entries = new Map();
  const pending = new Map();
  let bytes = 0, ver = 0;
  function drop(key, announce = false) {
    const e = entries.get(key);
    if (e) { bytes -= e.size; entries.delete(key); }
    if (announce) inv({ key, ver: ++ver });
  }
  function invalidate(repo = null) {
    for (const [key, e] of entries) if (repo == null || e.repo == null || e.repo === repo) drop(key, true);
    for (const [key, e] of pending) if (repo == null || e.repo == null || e.repo === repo) {
      pending.delete(key);
      inv({ key, ver: ++ver });
    }
  }
  const same = (a, b) => a.status === b.status && a.body.equals(b.body);
  async function read(key, repo, compute) {
    let e = entries.get(key);
    if (e && e.expires <= now()) { drop(key); e = null; }
    if (e) {
      entries.delete(key); entries.set(key, e);
      if (verify && !same(e.answer, await compute())) throw new Error(`Pane cache mismatch: ${key}`);
      cached(true);
      return e.answer;
    }
    cached(false);
    if (pending.has(key)) return pending.get(key).promise;
    const token = { repo };
    token.promise = Promise.resolve().then(compute).then((answer) => {
      if (pending.get(key) !== token) return read(key, repo, compute);
      if (answer.status === 200) {
        answer.etag = `"${createHash('sha256').update(answer.body).digest('hex')}"`;
        const size = answer.body.length + Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(answer.headers)) + 128;
        if (size <= cap) {
          while (bytes + size > cap && entries.size) drop(entries.keys().next().value, true);
          const at = now(), midnight = new Date(at);
          midnight.setHours(24, 0, 0, 0);
          entries.set(key, { repo, answer, size, expires: Math.min(at + ttl, +midnight) });
          bytes += size;
        }
      }
      return answer;
    }).finally(() => { if (pending.get(key) === token) pending.delete(key); });
    pending.set(key, token);
    return token.promise;
  }
  return { read, invalidate, get bytes() { return bytes; }, get size() { return entries.size; } };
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
