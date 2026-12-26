// A local stand-in for Vercel's AI Gateway, answering each key as tests/fixtures/vercel-token-pass-credits.json
// records, so no suite's key check reaches Vercel. `keys` maps a case name to the key a file holds,
// `credits` a case to its credits answer (a case with none is a key Vercel refuses, 401), `standard` the
// cases that are standard AI Gateway keys (served any model, so their scope check succeeds and is billed),
// `served` the models a scoped key is served (any other is the recorded 403), and `usedUp` the cases whose
// credit runs out at the request itself: any model but the scope check's is the recorded credit-used-up 403.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { SCOPE_PROBE_MODEL } from '../desk/bin/token-pass-usage.mjs';

export const TPFX = JSON.parse(readFileSync(new URL('./fixtures/vercel-token-pass-credits.json', import.meta.url), 'utf8'));
// The day this team's credit resets: midnight UTC about 20 days from now, in place of the recorded date, as
// the pass compares it with the real clock. RESET_DAY and RESET_WORDS are that day as desk prints it.
const RESETS = new Date(new Date().setUTCHours(0, 0, 0, 0) + 20 * 24 * 60 * 60 * 1000);
for (const answer of ['active', 'remaining_null', 'exhausted', 'low']) TPFX[answer].token_pass.resets_at = RESETS.toISOString();
export const RESET_DAY = RESETS.toISOString().slice(0, 10);
export const RESET_WORDS = `${RESETS.getUTCDate()} ${RESETS.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' }).slice(0, 3)}`;
const REFUSED = { error: { message: 'Invalid API key', type: 'authentication_error' } };
const REPLY = { type: 'message', role: 'assistant', content: [{ type: 'text', text: '.' }] };

// The answer to one request.  -> [case name or undefined, status, body]
export function gatewayAnswer({ keys, credits, standard = [], served = [], usedUp = [] }) {
  return (method, path, auth, model) => {
    const name = Object.keys(keys).find((k) => auth === `Bearer ${keys[k]}`);
    if (!name || !credits[name]) return [name, 401, REFUSED];
    if (method === 'GET' && path === '/v1/credits') return [name, 200, credits[name]];
    if (method === 'POST' && path === '/v1/messages') {
      if (usedUp.includes(name) && model !== SCOPE_PROBE_MODEL) return [name, TPFX.credit_used_up.status, TPFX.credit_used_up.body];
      return standard.includes(name) || served.includes(model) ? [name, 200, REPLY] : [name, TPFX.scoped_probe.status, TPFX.scoped_probe.body];
    }
    return [name, 404, {}];
  };
}

// The stand-in listening on a free local port; `seen` is told each request's case, method and path.
//   -> { server, url }
export async function startGateway(opts, seen = () => {}) {
  const answer = gatewayAnswer(opts);
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let model = null;
      try { model = raw ? JSON.parse(raw).model ?? null : null; } catch { /* not JSON */ }
      const [name, status, body] = answer(req.method, req.url, req.headers.authorization, model);
      seen({ name, method: req.method, path: req.url });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}
