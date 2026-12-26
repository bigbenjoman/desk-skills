// One HTTP request that follows no redirect, ends at its deadline whatever the transport does, and reads
// no more of the answer than a byte limit. It makes no retry: that is the caller's to decide.

// Why a request gave no usable answer: `reason` is timeout, transport_error, redirect, http_refused or
// response_too_large; `http` the status and `headers` the answer's headers, where there was one.
export class FetchRefused extends Error {
  constructor(reason, res = null) { super(reason); this.reason = reason; this.http = res?.status || undefined; this.headers = res?.headers ?? null; }
}

// The response's body, read up to `maxBytes`.
async function boundedBody(res, maxBytes) {
  const tooLarge = () => new FetchRefused('response_too_large');
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  if (!res.body?.getReader) {
    const t = Buffer.from(await res.text());
    if (t.length > maxBytes) throw tooLarge();
    return t;
  }
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { reader.cancel().catch(() => {}); throw tooLarge(); }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}

// `init` is fetch's own. A 304 is an answer only with `conditional`, and a redirect otherwise. A 404 is one only with `absent`.
//   -> { status, headers, text }, text null for a 304 and the body's bytes with `raw`; throws FetchRefused
export async function boundedFetch(url, init, { timeoutMs, maxBytes, conditional = false, absent = false, raw = false, fetch = globalThis.fetch }) {
  const ctl = new AbortController();
  let timer;
  const expiry = new Promise((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(new FetchRefused('timeout')); }, timeoutMs); });
  const attempt = (async () => {
    const lost = () => new FetchRefused(ctl.signal.aborted ? 'timeout' : 'transport_error');
    let res;
    try { res = await fetch(url, { ...init, redirect: 'manual', signal: ctl.signal }); } catch { throw lost(); }
    if (conditional && res.status === 304) return { status: 304, headers: res.headers, text: null };
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) throw new FetchRefused('redirect', res);
    if (!res.ok && !(absent && res.status === 404)) throw new FetchRefused('http_refused', res);
    try { const body = await boundedBody(res, maxBytes); return { status: res.status, headers: res.headers, text: raw ? body : body.toString('utf8') }; } catch (e) { throw e instanceof FetchRefused ? e : lost(); }
  })();
  // Aborting once it is settled also drops the connection of an answer whose body was not read.
  try { return await Promise.race([attempt, expiry]); } finally { clearTimeout(timer); attempt.catch(() => {}); ctl.abort(); }
}
