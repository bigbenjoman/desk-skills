// The gate in front of one paid trial attempt (model-router-paid.mjs): a local proxy that alone holds the
// provider's key and sends a request on only when its bounded exposure fits what is left of the attempt's
// budget.
//   node trial-proxy.mjs <gate.json> <command> [args...]   (the provider's key on stdin)
// gate.json, written by the host for this attempt only:
//   {"base_url": "<the approval's fixed provider endpoint>", "model": "<the route's model>",
//    "prices": {"input_per_mtok", "output_per_mtok"}, "betas": [<granted anthropic-beta values>],
//    "budget_usd": <the attempt's limit>, "ledger": "<file>", "attempt_id": "<id>",
//    "allowance": <true where the provider reports each response's charge as usage.opencode.allowance>}
// The command and everything it starts get this proxy's address as ANTHROPIC_BASE_URL and a token made
// for this run as ANTHROPIC_AUTH_TOKEN, never the key. A request is sent on only when it carries that
// token, is a POST to /v1/messages with an unencoded body, names the route's model, sets an integer
// max_tokens and asks for nothing beyond text tokens (BODY_FIELDS, no server tool, no fetched content,
// no image or document the provider bills by pixel or page).
// Its exposure is the most it could cost: every byte of its body counted as an input token (a text token
// is never less than a byte) at the input price, which the approval gives as the worst-case input rate
// (cache writes and any long-context premium included), plus TOOL_PROMPT_TOKENS where it carries tools,
// plus max_tokens at the worst-case output price. It is refused when that is more than the budget less
// what earlier requests cost, an unsettled or unknown one counted at its exposure. Only the headers below
// and the key, in the one slot the token came in, go on with the body as checked to the fixed base URL;
// a redirect is never followed, and is answered 502.
//
// Each step is a line appended to the trial's ledger before anything else happens: `request` with its
// exposure before it is sent, `usage` with its cost (null where the response reports no usage, so the
// reservation stands), `refusal` with its type. Nothing about a request's content or key is written.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, fstatSync, fsyncSync, openSync, readFileSync, readSync, realpathSync, writeSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { bodyAllowance, withKey } from './endpoint-proxy.mjs';

// The input tokens the provider adds as its own system prompt to a request carrying tools: above the
// largest per-model figure Anthropic publishes (platform.claude.com, tool use, "Pricing").
export const TOOL_PROMPT_TOKENS = 1000;

// One ledger line, on disk before the step it records goes ahead. A last line a crash left without its
// newline is ended first, so this one is not glued onto it and lost with it.
export function appendRow(file, row) {
  const fd = openSync(file, 'a+');
  try {
    const { size } = fstatSync(fd);
    const last = Buffer.alloc(1);
    const torn = size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
    writeSync(fd, `${torn ? '\n' : ''}${JSON.stringify({ ...row, at: row.at ?? new Date().toISOString() })}\n`);
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

// The headers a Messages request needs; every other one the command sends stays here. anthropic-beta
// goes on with only the values the approval grants (gate.betas).
export const FORWARDED = Object.freeze(['content-type', 'accept', 'anthropic-version']);
// A request's top-level fields that can neither spend beyond its tokens nor reach anywhere: no MCP
// servers, containers, service tiers or other fields the bound does not cover.
export const BODY_FIELDS = Object.freeze(['model', 'messages', 'system', 'max_tokens', 'metadata', 'stop_sequences', 'stream',
  'temperature', 'top_k', 'top_p', 'tools', 'tool_choice', 'thinking']);
const MAX_BODY = 32 * 1024 * 1024;
const num = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const refused = (why) => ({ refusal: 'request_not_granted', why });

// Why a request body asks for more than its text tokens, or null: a field outside BODY_FIELDS, a server
// tool (one with a type other than custom), content the provider fetches (a url or file source, a
// file_id), or an image or base64 document, billed by pixel or page rather than by byte.
function bodyBeyond(d) {
  const extra = Object.keys(d).filter((k) => !BODY_FIELDS.includes(k));
  if (extra.length) return `it sets ${extra.join(', ')}`;
  if (d.tools !== undefined && !(Array.isArray(d.tools) && d.tools.every((t) => t && typeof t === 'object' && (t.type === undefined || t.type === 'custom')))) {
    return 'it names a server tool';
  }
  const stack = [d.messages, d.system];
  while (stack.length) {
    const v = stack.pop();
    if (Array.isArray(v)) { stack.push(...v); continue; }
    if (!v || typeof v !== 'object') continue;
    if (Object.hasOwn(v, 'file_id') || (v.source && typeof v.source === 'object' && !['base64', 'text', 'content'].includes(v.source.type))) return 'it names content the provider would fetch';
    if (v.type === 'image' || v.source?.type === 'base64') return 'it sends an image or a document, which the provider bills by pixel or page, not by byte';
    stack.push(...Object.values(v));
  }
  return null;
}

// The request checked and re-serialised, with the most it could cost.  -> { body, usd } | { refusal, why }
// What goes on is the parsed object written again, so the provider reads what was checked.
export function exposureOf(raw, gate) {
  let d;
  try { d = JSON.parse(raw.toString('utf8')); } catch { return { refusal: 'request_unbounded', why: 'the request body is not JSON' }; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { refusal: 'request_unbounded', why: 'the request body is not an object' };
  if (d.model !== gate.model) return { refusal: 'model_not_granted', why: `the request names model ${JSON.stringify(d.model)}, not the route's ${gate.model}` };
  if (!Number.isInteger(d.max_tokens) || d.max_tokens < 1) return { refusal: 'request_unbounded', why: 'the request sets no whole max_tokens, so its output has no bound' };
  const beyond = bodyBeyond(d);
  if (beyond) return refused(beyond);
  const body = Buffer.from(JSON.stringify(d));
  const input = body.length + (Array.isArray(d.tools) && d.tools.length ? TOOL_PROMPT_TOKENS : 0);
  return { body, usd: (input * gate.prices.input_per_mtok + d.max_tokens * gate.prices.output_per_mtok) / 1e6 };
}

// The anthropic-beta values the approval grants, of those the request asks for.  -> string | null
export function grantedBetas(header, granted = []) {
  const asked = String(header ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const kept = asked.filter((b) => granted.includes(b));
  return kept.length ? kept.join(',') : null;
}

// What a response's usage cost, and the model it names.  -> { usd: <n> | null, model: <string> | null }
// A JSON body carries `usage` and `model`; a Messages stream carries them on message_start and message_delta.
// Where the gate says the provider reports its charge as an allowance (OpenCode Go), that allowance is the
// cost, and a response without a readable one has an unknown cost.
export function usageOf(text, contentType, gate) {
  const seen = [];
  if (/event-stream/i.test(contentType ?? '')) {
    for (const line of String(text).split('\n')) {
      if (!line.startsWith('data:')) continue;
      try { seen.push(JSON.parse(line.slice(5))); } catch { /* not JSON */ }
    }
  } else {
    try { seen.push(JSON.parse(text)); } catch { /* not JSON */ }
  }
  const u = {};
  let model = null;
  let beyond = false;
  for (const d of seen) {
    const m = d?.message ?? d;
    if (typeof m?.model === 'string') model = m.model;
    for (const src of [m?.usage, d?.usage]) {
      if (!src || typeof src !== 'object') continue;
      for (const k of ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']) if (num(src[k])) u[k] = src[k];
      // A server tool's use is charged apart from tokens, so its cost is not known here.
      if (src.server_tool_use && typeof src.server_tool_use === 'object' && Object.values(src.server_tool_use).some((v) => typeof v === 'number' && v > 0)) beyond = true;
    }
  }
  if (gate.allowance) {
    const a = bodyAllowance(String(text), contentType ?? '');
    return { usd: !beyond && num(a) ? a : null, model };
  }
  if (beyond || !num(u.input_tokens) || !num(u.output_tokens)) return { usd: null, model };
  const input = u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  return { usd: (input * gate.prices.input_per_mtok + u.output_tokens * gate.prices.output_per_mtok) / 1e6, model };
}

function main([gateFile, command, ...args]) {
  const gate = JSON.parse(readFileSync(gateFile, 'utf8'));
  const upstream = new URL(gate.base_url);
  const base = upstream.pathname.replace(/\/$/, '');
  // The key comes on stdin, the bytes the host checked, never re-read from its file.
  const key = readFileSync(0, 'utf8').trim();
  if (!key) { console.error('the trial gate was given no key on stdin'); process.exit(2); }
  const token = `desk-trial-${randomBytes(24).toString('hex')}`;
  const note = (row) => appendRow(gate.ledger, { ...row, attempt_id: gate.attempt_id });
  // Each request's exposure until its usage settles it, then its cost; unknown stays at its exposure.
  const committed = new Map();
  let n = 0;
  const refuse = (res, status, refusal, why, request = null) => {
    try { note({ kind: 'refusal', refusal, why, ...(request ? { request } : {}) }); } catch { /* answered all the same */ }
    if (!res.headersSent) res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type: refusal, message: `the trial gate refused this request: ${why}` } }));
  };
  const server = http.createServer((req, res) => {
    const keyed = withKey(req.headers, token, key);
    if (!keyed) {
      req.resume();
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'the trial gate takes only its own run\'s token' } }));
      return;
    }
    const url = new URL(req.url, 'http://x');
    if (req.method !== 'POST' || url.pathname !== '/v1/messages') { req.resume(); refuse(res, 403, 'path_not_granted', `${req.method} ${url.pathname} is not a Messages request`); return; }
    if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') { req.resume(); refuse(res, 415, 'request_unbounded', 'an encoded body hides its size'); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= MAX_BODY) chunks.push(c); });
    req.on('end', () => {
      if (size > MAX_BODY) { refuse(res, 413, 'request_unbounded', `the request body is over ${MAX_BODY} bytes`); return; }
      const id = ++n;
      const e = exposureOf(Buffer.concat(chunks), gate);
      if (e.refusal) { refuse(res, 400, e.refusal, e.why, id); return; }
      const left = gate.budget_usd - [...committed.values()].reduce((a, b) => a + b, 0);
      if (e.usd > left + 1e-12) { refuse(res, 402, 'request_over_budget', `its exposure of ${e.usd.toFixed(6)} USD is more than the ${Math.max(0, left).toFixed(6)} USD left of the attempt's budget`, id); return; }
      try { note({ kind: 'request', request: id, exposure_usd: e.usd }); } catch (err) { refuse(res, 503, 'ledger_unwritable', `the trial ledger could not be written: ${err.code ?? err.message}`, id); return; }
      committed.set(id, e.usd);
      const body = e.body;
      // The key goes on in the one slot the token came in; whatever the command put in the other stays here.
      const slot = keyed.authorization === `Bearer ${key}` ? 'authorization' : 'x-api-key';
      const headers = { [slot]: keyed[slot], host: upstream.host, 'accept-encoding': 'identity', 'content-length': String(body.length) };
      for (const h of FORWARDED) if (req.headers[h] !== undefined) headers[h] = req.headers[h];
      const betas = grantedBetas(req.headers['anthropic-beta'], gate.betas);
      if (betas) headers['anthropic-beta'] = betas;
      const query = url.searchParams.get('beta') === 'true' ? '?beta=true' : '';
      const send = (upstream.protocol === 'https:' ? https : http).request(
        { protocol: upstream.protocol, hostname: upstream.hostname, port: upstream.port || undefined, method: 'POST', path: `${base}/v1/messages${query}`, headers },
        (up) => {
          if (up.statusCode >= 300 && up.statusCode < 400) {
            up.resume();
            note({ kind: 'usage', request: id, usd: null, model: null, status: up.statusCode });
            refuse(res, 502, 'redirect_refused', `the provider answered ${up.statusCode} with a redirect, which is never followed`, id);
            return;
          }
          res.writeHead(up.statusCode, up.headers);
          const got = [];
          up.on('data', (c) => { got.push(c); res.write(c); });
          up.on('end', () => {
            const u = usageOf(Buffer.concat(got).toString('utf8'), up.headers['content-type'], gate);
            if (u.usd !== null) committed.set(id, u.usd);
            note({ kind: 'usage', request: id, usd: u.usd, model: u.model, status: up.statusCode });
            res.end();
          });
        });
      send.on('error', (err) => {
        note({ kind: 'usage', request: id, usd: null, model: null, status: null, why: err.code ?? err.message });
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'proxy_error', message: `the trial gate could not reach ${upstream.origin}: ${err.code ?? err.message}` } }));
      });
      send.end(body);
    });
  });
  server.listen(0, '127.0.0.1', () => {
    const env = { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_AUTH_TOKEN: token };
    const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], detached: true, env });
    const end = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
    for (const [sig, code] of [['SIGTERM', 15], ['SIGINT', 2], ['SIGHUP', 1]]) process.on(sig, () => { end(); process.exit(128 + code); });
    child.on('error', (err) => { console.error(`could not run ${command}: ${err.message}`); process.exit(127); });
    child.on('close', (code) => process.exit(code ?? 137));
  });
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

if (isMain) main(process.argv.slice(2));
