#!/usr/bin/env node
// The gateway-broker host action's call (host-actions.mjs): one chat completion through the AI Gateway
// with the repo's test key, made by desk on this computer for a worker that never holds the key. The
// worker's request names the model, max_tokens, why (purpose), the cents to reserve and an input file
// committed at its head; the pass checks those, reserves the cents, reads the input from the head's git
// objects and only then runs this with the key in AI_GATEWAY_API_KEY and the reservation id in
// DESK_SPEND_RESERVATION.
//
//   gateway-broker.mjs --model <id> --max-tokens <n> --cents <n> --input <file>
//     -> exit 0, printing { model, max_tokens, input, response, cents } as JSON: the gateway's response
//        whole, which the pass saves as the ticket's fixture for its tests to replay. Otherwise exit 1
//        with why on stderr.
//
// Before the call the model's price is read from the gateway's public model list, and the call is
// refused unless the reserved cents cover its worst case: every input byte a token, and every
// max_tokens output token. After it the reservation is settled at the tokens the response reports at
// that price, or at its full size where they cannot be read, so the ledger never counts less than was
// spent. A call refused before it is made settles at nothing.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cutText } from './cut-text.mjs';
import { settle as ledgerSettle, upToUnit } from './desk-spend.mjs';

export const GATEWAY_URL = 'https://ai-gateway.vercel.sh/v1';
const TIMEOUT_MS = 120000;
// The request fields an input file may set beside its messages. The broker sets model and max_tokens
// itself, and never streams or asks for several choices.
export const INPUT_FIELDS = Object.freeze(['messages', 'temperature', 'top_p', 'stop', 'seed', 'response_format', 'tools', 'tool_choice']);
const ROLES = new Set(['system', 'developer', 'user', 'assistant', 'tool']);

// Input file text checked: -> { input } or { error }. A JSON object with a non-empty messages array,
// each content a string or text parts only (an image's tokens cannot be bounded from its size), and no
// field outside INPUT_FIELDS.
export function readInput(text) {
  let o;
  try { o = JSON.parse(text); } catch (e) { return { error: `the input file is not JSON (${e.message})` }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { error: 'the input file is not a JSON object' };
  const extra = Object.keys(o).filter((k) => !INPUT_FIELDS.includes(k));
  if (extra.length) return { error: `the input file sets ${extra.join(', ')}, which the broker does not take (it takes ${INPUT_FIELDS.join(', ')})` };
  if (!Array.isArray(o.messages) || !o.messages.length) return { error: 'the input file has no messages' };
  for (const [i, m] of o.messages.entries()) {
    if (!m || typeof m !== 'object' || !ROLES.has(m.role)) return { error: `input message ${i} has no role of ${[...ROLES].join(', ')}` };
    const c = m.content;
    const text = typeof c === 'string' || c == null || (Array.isArray(c) && c.every((p) => p?.type === 'text' && typeof p.text === 'string'));
    if (!text) return { error: `input message ${i} has content other than text` };
  }
  return { input: o };
}

// Dollars a token as the model list writes it (a decimal string), or null.
const perToken = (v) => {
  const n = typeof v === 'string' && /^\d+(\.\d+)?(e-?\d+)?$/i.test(v.trim()) ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};

// Model `model`'s per-token prices from a GET /models body: -> { input, output } in dollars, or { error }.
// Tiered prices start far past what a call within a per-call limit can reach, so the base ones are used.
export function modelPrice(body, model) {
  if (!Array.isArray(body?.data)) return { error: 'the gateway model list has no data' };
  const m = body.data.find((x) => x?.id === model);
  if (!m) return { error: `the gateway lists no model ${model}` };
  const input = perToken(m.pricing?.input);
  const output = perToken(m.pricing?.output);
  if (input == null || output == null) return { error: `the gateway lists no input and output price for ${model}` };
  return { input, output };
}

// A GET /models body as a source's catalogue rows (models-catalogue.mjs): each model's id as listed and its
// base prices, whole millionths of a dollar per million tokens. A price the list leaves out is null, and one
// it writes in a form that cannot be read is NaN, which the catalogue sets aside.  -> [row], or null
export const PRICE_FIELDS = { input: 'input', output: 'output', cache_read: 'input_cache_read', cache_write: 'input_cache_write' };
export function catalogueRows(body) {
  if (!Array.isArray(body?.data)) return null;
  const micros = (v) => {
    if (v == null) return null;
    const n = perToken(v), m = n == null ? NaN : Math.round(n * 1e12);
    return m === 0 && n > 0 ? NaN : m;
  };
  return body.data.map((m) => {
    const prices = Object.fromEntries(Object.entries(PRICE_FIELDS).map(([ours, theirs]) => [ours, micros(m?.pricing?.[theirs])]));
    const row = { path: m?.id, currency: Object.values(prices).some((p) => p !== null) ? 'USD' : null, ...prices };
    return { ...row, missing: Object.fromEntries(['currency', ...Object.keys(prices)].filter((f) => row[f] === null).map((f) => [f, 'not_published'])) };
  });
}

// The most a call can cost, in cents: every UTF-8 byte of the request's input a token (a byte-level
// tokeniser emits no more tokens than bytes, where a CJK or emoji character can be several), and
// max_tokens out.
export const worstCents = (price, inputBytes, maxTokens) => upToUnit((inputBytes * price.input + maxTokens * price.output) * 100);

// What a response's usage costs, in cents, or null where it reports no token counts.
export function usageCents(body, price) {
  const u = body?.usage;
  const n = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
  const prompt = n(u?.prompt_tokens);
  const completion = n(u?.completion_tokens);
  if (prompt == null || completion == null) return null;
  return upToUnit((prompt * price.input + completion * price.output) * 100);
}

async function getJson(fetch, url, init, what) {
  let res;
  try { res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }); } catch (e) { return { error: `${what} could not be reached: ${e?.cause?.code ?? e?.name ?? 'error'}`, sent: true }; }
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) return { error: `${what} answered HTTP ${res.status}${body?.error?.message ? `: ${cutText(String(body.error.message), 200)}` : ''}`, status: res.status };
  if (body == null) return { error: `${what} answered with no JSON` };
  return { body };
}

// One brokered call. `settle(id, cents)` records the reservation's cost (desk-spend.mjs settle).
// -> { code, out, err }.
export async function broker({ model, maxTokens, cents, input, inputText, key, reservation, url = GATEWAY_URL, fetch = globalThis.fetch, settle }) {
  const fail = (why, settleAt = 0) => {
    // A call that was never made costs nothing; one that may have been is left counting at its size.
    const s = settleAt == null ? null : settle(reservation, settleAt);
    return { code: 1, out: '', err: `gateway-broker: ${why}${s?.error ? ` (and its reservation could not be settled: ${s.error})` : ''}\n` };
  };
  if (!key) return fail('it was given no AI_GATEWAY_API_KEY');
  const models = await getJson(fetch, `${url}/models`, { method: 'GET' }, 'the gateway model list');
  if (models.error) return fail(`${models.error}, so the call's price is unknown and it was not made`);
  const price = modelPrice(models.body, model);
  if (price.error) return fail(`${price.error}, so the call was not made`);
  const inputBytes = Buffer.byteLength(inputText, 'utf8');
  const worst = worstCents(price, inputBytes, maxTokens);
  if (worst > cents) return fail(`the call could cost up to ${worst} cents (${inputBytes} input bytes and ${maxTokens} output tokens at ${model}'s price), over the ${cents} reserved, so it was not made: ask again reserving at least ${Math.ceil(worst)} cents, or with fewer max_tokens`);
  const call = await getJson(fetch, `${url}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ...input, model, max_tokens: maxTokens, stream: false }),
  }, 'the gateway');
  // A request the gateway turned away (HTTP 4xx) ran no model; anything else may have, so it counts.
  if (call.error) return fail(call.error, call.status >= 400 && call.status < 500 ? 0 : null);
  const used = usageCents(call.body, price);
  const spent = used ?? cents;
  const s = settle(reservation, spent);
  const out = `${JSON.stringify({ model, max_tokens: maxTokens, input, response: call.body, cents: spent })}\n`;
  const notes = [used == null ? `gateway-broker: the response reports no token usage, so its reservation is settled at the full ${cents} cents` : '',
    s?.error ? `gateway-broker: its reservation could not be settled (${s.error}), so it counts at its reserved size` : '',
    s?.frozen ? `gateway-broker: it cost ${spent} cents, over its reservation's limit, so the repo's spend is frozen for today` : ''].filter(Boolean);
  return { code: 0, out, err: notes.map((l) => `${l}\n`).join('') };
}

// The CLI, with argv after the script and env as given; `deps` lets a test give its own fetch and settle.
export async function main(argv, env = process.env, deps = {}) {
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? null : null; };
  const whole = (v) => (/^\d+$/.test(String(v ?? '')) ? Number(v) : NaN);
  const model = opt('--model');
  const maxTokens = whole(opt('--max-tokens'));
  const cents = whole(opt('--cents'));
  const file = opt('--input');
  const reservation = env.DESK_SPEND_RESERVATION;
  // A settle that throws (the ledger's lock timing out, a failed write) reads as one that returned an
  // error, so a paid call's response is still printed and its reservation counts at its reserved size.
  const settleOnce = deps.settle ?? ((id, c) => ledgerSettle({ id, cents: c }));
  const settle = (id, c) => { try { return settleOnce(id, c); } catch (e) { return { error: e?.message ?? String(e) }; } };
  if (!model || !(maxTokens >= 1) || !(cents >= 1) || !file || !reservation) {
    return { code: 2, out: '', err: 'usage: gateway-broker.mjs --model <id> --max-tokens <n> --cents <n> --input <file>, with DESK_SPEND_RESERVATION set\n' };
  }
  let inputText;
  try { inputText = readFileSync(file, 'utf8'); } catch (e) { settle(reservation, 0); return { code: 1, out: '', err: `gateway-broker: the input file could not be read: ${e.code ?? e.message}\n` }; }
  const r = readInput(inputText);
  if (r.error) { settle(reservation, 0); return { code: 1, out: '', err: `gateway-broker: ${r.error}\n` }; }
  return broker({ model, maxTokens, cents, input: r.input, inputText, key: env.AI_GATEWAY_API_KEY, reservation, fetch: deps.fetch, settle });
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  main(process.argv.slice(2)).then(
    (r) => { process.stdout.write(r.out); process.stderr.write(r.err); process.exitCode = r.code; },
    (e) => { process.stderr.write(`gateway-broker: ${e?.message ?? e}\n`); process.exitCode = 1; },
  );
}
