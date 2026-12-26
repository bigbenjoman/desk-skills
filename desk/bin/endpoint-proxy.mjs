// Runs claude behind a local forwarding proxy that alone holds the provider's key, and on OpenCode Go
// records what each Messages response counted against its allowance:
//   node endpoint-proxy.mjs <key file> <allowance file | -> <model> <command> [args...]
// The command and every process it starts (the tools the model under test runs) never see the key:
// they get this proxy's address as ANTHROPIC_BASE_URL and a token made for this run only as
// ANTHROPIC_AUTH_TOKEN. A request carrying that token is sent on to the upstream (the ANTHROPIC_BASE_URL
// the proxy is started with) with the key in its place; any other is answered 401 and never sent.
// Requests and responses pass through otherwise unchanged apart from the host and the encoding asked
// for (identity, so the body can be read). Claude Code keeps no field of a response it does not know,
// and Go reports a request's allowance only in its response, so with an allowance file, after each
// POST to /v1/messages, the file is rewritten as a JSON list, one value per response in order: a 2xx
// response's `usage.opencode.allowance`, or null where it carries none, and { error: <status> } for an
// upstream error (responseValue). Nothing about a request (its headers, its key)
// is written anywhere. Sent SIGTERM (the caller's timeout), it ends the command's process group too.
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { creditUsedUp } from './token-pass-usage.mjs';

// The allowance a response body reports. Go puts it beside the usage the API already returns
// (opencode.ai/docs/console/api/inference, "Cost"): `usage.opencode.allowance` on a JSON body, and in
// a Messages stream on the `message_delta` event that carries the final usage (a recorded one is in
// tests/fixtures/opencode-go-responses.json). A stream's last event carrying one wins. Where `usage`
// carries none, an `opencode` beside it, on the body or its message, is read instead. undefined where
// none does.
const opencodeOf = (d) => d.usage?.opencode ?? d.message?.usage?.opencode ?? d.opencode ?? d.message?.opencode;
const own = (d) => (d && typeof d === 'object' ? opencodeOf(d)?.allowance : undefined);
export function bodyAllowance(text, contentType = '') {
  if (!/event-stream/i.test(contentType)) {
    try { return own(JSON.parse(text)); } catch { return undefined; }
  }
  let found;
  for (const line of String(text).split('\n')) {
    if (!line.startsWith('data:')) continue;
    try { const a = own(JSON.parse(line.slice(5))); if (a !== undefined) found = a; } catch { /* not JSON */ }
  }
  return found;
}

// The value a Messages response adds to the allowance file: a 2xx response's allowance, null where it
// carries none, and { error: <status> } for any other answer, so a run an upstream error cut short says
// so (bench-quota.mjs allowanceOf), with `credit: true` where it is Token Pass's credit used up
// (token-pass-usage.mjs creditUsedUp), which worker-endpoint.mjs reports as a limit.
export function responseValue(status, text, contentType) {
  if (status >= 200 && status < 300) return bodyAllowance(text, contentType) ?? null;
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON: no credit answer */ }
  return creditUsedUp(status, body) ? { error: status, credit: true } : { error: status };
}

const isMessages = (req) => req.method === 'POST' && /\/v1\/messages$/.test(new URL(req.url, 'http://x').pathname);

// The request's headers with the run's token swapped for the key, or null when it does not carry the token.
const same = (a, b) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export function withKey(headers, token, key) {
  const h = { ...headers };
  if (same(h.authorization, `Bearer ${token}`)) h.authorization = `Bearer ${key}`;
  else if (same(h['x-api-key'], token)) h['x-api-key'] = key;
  else return null;
  return h;
}

// Only the fixed endpoint model may cross the proxy, including any auxiliary token count.
export function fixedRequest(method, url, raw, model) {
  if (typeof model !== 'string' || !model || /fable/i.test(model)) return null;
  let path;
  try { path = new URL(url, 'http://x'); } catch { return null; }
  if (method !== 'POST' || path.origin !== 'http://x' || !url.startsWith('/') || url.startsWith('//') || !['/v1/messages', '/v1/messages/count_tokens'].includes(path.pathname)) return null;
  if ([...path.searchParams].some(([name, value]) => name !== 'beta' || value !== 'true')) return null;
  let body;
  try { body = JSON.parse(raw.toString('utf8')); } catch { return null; }
  if (!body || body.model !== model || body.mcp_servers || body.container) return null;
  if (body.tools && (!Array.isArray(body.tools) || body.tools.some((tool) => tool?.type && tool.type !== 'custom'))) return null;
  return Buffer.from(JSON.stringify(body));
}

function main([keyFile, file, model, command, ...args]) {
  if (!model || /fable/i.test(model) || !command) throw new Error('endpoint-proxy needs a fixed non-Fable model');
  const upstream = new URL(process.env.ANTHROPIC_BASE_URL);
  const base = upstream.pathname.replace(/\/$/, '');
  const key = readFileSync(keyFile, 'utf8').trim();
  const token = `desk-endpoint-${randomBytes(24).toString('hex')}`;
  const values = [];
  const save = () => { if (file !== '-') writeFileSync(file, `${JSON.stringify(values)}\n`); };
  save();
  const server = http.createServer(async (req, res) => {
    const keyed = withKey(req.headers, token, key);
    if (!keyed) {
      req.resume();
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'the endpoint proxy takes only its own run\'s token' } }));
      return;
    }
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 32 * 1024 * 1024) throw new Error('request too large');
        chunks.push(chunk);
      }
    } catch { res.writeHead(413).end(); return; }
    const body = !req.headers['content-encoding'] && fixedRequest(req.method, req.url, Buffer.concat(chunks), model);
    if (!body) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'model_not_granted', message: 'the endpoint proxy only forwards requests for its fixed model' } }));
      return;
    }
    const headers = { ...keyed, host: upstream.host, 'accept-encoding': 'identity', 'content-length': body.length };
    delete headers['transfer-encoding'];
    delete headers.connection;
    const send = (upstream.protocol === 'https:' ? https : http).request(
      { protocol: upstream.protocol, hostname: upstream.hostname, port: upstream.port || undefined, method: req.method, path: base + req.url, headers },
      (up) => {
        res.writeHead(up.statusCode, up.headers);
        const chunks = [];
        up.on('data', (c) => { chunks.push(c); res.write(c); });
        up.on('end', () => {
          res.end();
          if (!isMessages(req)) return;
          values.push(responseValue(up.statusCode, Buffer.concat(chunks).toString('utf8'), up.headers['content-type']));
          save();
        });
      });
    send.on('error', (e) => {
      if (isMessages(req)) { values.push({ error: 502 }); save(); }
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'proxy_error', message: `the endpoint proxy could not reach ${upstream.origin}: ${e.code ?? e.message}` } }));
    });
    send.end(body);
  });
  server.listen(0, '127.0.0.1', () => {
    const env = { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_AUTH_TOKEN: token };
    const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], detached: true, env });
    const end = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
    for (const [sig, n] of [['SIGTERM', 15], ['SIGINT', 2], ['SIGHUP', 1]]) process.on(sig, () => { end(); process.exit(128 + n); });
    child.on('error', (e) => { console.error(`could not run ${command}: ${e.message}`); process.exit(127); });
    child.on('close', (code) => process.exit(code ?? 137));
  });
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

if (isMain) main(process.argv.slice(2));
