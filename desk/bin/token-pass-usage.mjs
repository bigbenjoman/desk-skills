// Vercel AI Gateway Token Pass: a subscription's credit as Vercel's credits read gives it, and the check
// that its key is a Token Pass-scoped one.
//
// The credits read is GET <gateway>/v1/credits with the key as a Bearer token. Its `token_pass` is the
// team's Token Pass credit, or null with no active Token Pass: `remaining` and `granted` are dollars
// (strings or numbers; `remaining` null while Vercel cannot read the balance), `resets_at` ISO 8601.
// tests/fixtures/vercel-token-pass-credits.json records the answers this reads.
//
// The scope check is one Messages request, max_tokens 1, for a model Token Pass does not serve: a
// Token Pass-scoped key is answered 403 `no_providers_available` and spends nothing, where a standard
// key's request succeeds, and that key is refused.
//
// DESK_TEST_VERCEL_GATEWAY_URL names another gateway (a test's), read only under a test HOME, so a
// key is never sent anywhere else.
//
// `node token-pass-usage.mjs credit <key file>` prints one key check, the scope check included, as one
// JSON line, so a synchronous caller (the bench guard) can wait on it in a child process.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fetchCode, readBearerKey } from './logins.mjs';
import { VERCEL_TOKEN_PASS, testHome } from './endpoint-subscriptions.mjs';

export const GATEWAY_URL = 'https://ai-gateway.vercel.sh';
export const SCOPE_PROBE_MODEL = 'anthropic/claude-haiku-4.5';
export const SCOPED_KEY_COMMAND = 'vercel ai-gateway api-keys create --token-pass';
// Why a key whose team has no active Token Pass is refused.
export const NO_TOKEN_PASS = 'the team has no active Token Pass';
const gateway = () => (testHome() && process.env.DESK_TEST_VERCEL_GATEWAY_URL) || GATEWAY_URL;

// A dollar amount from the answer: a non-negative number or numeric string; null where null or absent;
// undefined where it is anything else.
function dollars(v) {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : undefined;
  return typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : undefined;
}

// Vercel's credits answer, checked field by field.
//   -> { credit: { remaining, granted, resetsAt } } | { none: true } | { why }
// `remaining` and `granted` are dollars or null (not known); `resetsAt` epoch seconds or null.
export function parseCredits(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { why: 'its credits answer is not an object' };
  if (!Object.hasOwn(body, 'token_pass')) return { why: 'its credits answer has no token_pass' };
  const tp = body.token_pass;
  if (tp === null) return { none: true };
  if (typeof tp !== 'object' || Array.isArray(tp)) return { why: 'its credits answer\'s token_pass is not an object' };
  const remaining = dollars(tp.remaining), granted = dollars(tp.granted);
  if (remaining === undefined) return { why: 'its credits answer\'s token_pass.remaining is not dollars' };
  if (granted === undefined) return { why: 'its credits answer\'s token_pass.granted is not dollars' };
  let resetsAt = null;
  if (tp.resets_at != null) {
    const at = typeof tp.resets_at === 'string' ? Date.parse(tp.resets_at) : NaN;
    if (!Number.isFinite(at)) return { why: 'its credits answer\'s token_pass.resets_at is not a time' };
    resetsAt = Math.floor(at / 1000);
  }
  return { credit: { remaining, granted, resetsAt } };
}

const bodyOf = async (r) => { try { return typeof r.json === 'function' ? await r.json() : null; } catch { return null; } };
const reach = (e) => `Vercel could not be reached: ${fetchCode(e)}`;

// Whether Vercel takes subscription `sub`'s key, and its Token Pass credit; with `scope`, also whether
// the key is scoped to Token Pass (the scope check above), as adding one asks.
//   -> { state: 'accepted', credit, at } | { state: 'refused' | 'missing' | 'error', why, billed? }
export async function checkTokenPassKey(sub, { fetch = globalThis.fetch, url = gateway(), scope = false, timeoutMs = 15000 } = {}) {
  const k = readBearerKey(sub.dir, sub.folder ?? sub.dir);
  if (k.why) return { state: 'missing', why: k.why };
  const { key } = k;
  const auth = { Authorization: `Bearer ${key}` };
  let r;
  try { r = await fetch(`${url}/v1/credits`, { headers: auth, signal: AbortSignal.timeout(timeoutMs) }); } catch (e) { return { state: 'error', why: reach(e) }; }
  if (r.status === 401) return { state: 'refused', why: 'Vercel answered 401: the key is not valid' };
  if (!r.ok) return { state: 'error', why: `Vercel answered HTTP ${r.status} to the credits read` };
  const p = parseCredits(await bodyOf(r));
  if (p.why) return { state: 'error', why: p.why };
  if (p.none) return { state: 'refused', why: NO_TOKEN_PASS };
  const at = Date.now();
  if (!scope) return { state: 'accepted', credit: p.credit, at };
  let s;
  try {
    s = await fetch(`${url}/v1/messages`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: SCOPE_PROBE_MODEL, max_tokens: 1, messages: [{ role: 'user', content: '.' }] }), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) { return { state: 'error', why: reach(e) }; }
  if (s.status === 403 && (await bodyOf(s))?.error?.type === 'no_providers_available') return { state: 'accepted', credit: p.credit, at };
  // `billed`: Vercel served the scope check as an inference and charges for it, so asking again with the
  // same key costs money for the answer already given (desk-q's add panel waits for a new key instead).
  if (s.ok) return { state: 'refused', billed: true, why: `only a Token Pass-scoped key is accepted, and this is a standard AI Gateway key: create a scoped one with ${SCOPED_KEY_COMMAND}` };
  if (s.status === 401) return { state: 'refused', why: 'Vercel answered 401: the key is not valid' };
  return { state: 'error', why: `Vercel answered HTTP ${s.status} to the scope check, so whether the key is scoped to Token Pass is not known` };
}

// A credit as a line shows it: dollars left (of the grant, where known) and the reset day (UTC). A
// remaining Vercel could not read is unknown, never $0.
const usd = (n) => `$${n.toFixed(2)}`;
export function creditText(credit) {
  const left = credit.remaining == null ? 'credit unknown (Vercel cannot read the balance now)'
    : `${usd(credit.remaining)} left${credit.granted == null ? '' : ` of ${usd(credit.granted)}`}`;
  return credit.resetsAt == null ? left : `${left}, resets ${new Date(credit.resetsAt * 1000).toISOString().slice(0, 10)}`;
}
// A key check as a line shows it: its credit, or why there is none.
export const checkText = (c) => (c.state === 'accepted' ? creditText(c.credit) : `credit not read: ${c.why}`);

// A key check's credit as JSON gives it, dollars and the reset as ISO.
export const creditJson = (c) => (c.state === 'accepted'
  ? { remaining_usd: c.credit.remaining, granted_usd: c.credit.granted, resets_at: c.credit.resetsAt == null ? null : new Date(c.credit.resetsAt * 1000).toISOString(), why: null }
  : { remaining_usd: null, granted_usd: null, resets_at: null, why: c.why });

// The least credit, in dollars, a run on Token Pass may start with: about one worker pass at GLM 5.3
// list prices.
export const CREDIT_RESERVE_USD = 5;
// Why a run may not start on a key check's credit, or null: the credit could not be read, Vercel cannot
// read the balance, or less than `reserve` is left.
export function creditWhy(c, reserve = CREDIT_RESERVE_USD) {
  const L = VERCEL_TOKEN_PASS.label;
  if (c.state !== 'accepted') return `the ${L} credit cannot be read: ${c.why}`;
  const { remaining, resetsAt } = c.credit;
  if (remaining == null) return `the ${L} credit is unknown: Vercel cannot read the balance now`;
  if (remaining >= reserve) return null;
  const reset = resetsAt == null ? '' : `, until it resets ${new Date(resetsAt * 1000).toISOString().slice(0, 10)}`;
  return `${L} has ${usd(remaining)} of credit left, under the ${usd(reserve)} reserve${reset}`;
}

// The same for credit read as under the reserve alone: null where it could not be read.
export const creditSpentWhy = (c) => (c.state === 'accepted' && c.credit?.remaining != null ? creditWhy(c) : null);

// The start gate's reading of Token Pass subscription `sub`, as go-usage.mjs goStartGate returns it:
// its key refused or missing (`kind` 'key'), or its credit under the reserve or not readable ('limit'),
// held until the credit resets (`resetsAt`, epoch seconds, or null where not known). The key's scope is
// checked at every start, not only when it was added: the credits read cannot tell a standard key from
// a scoped one, and a key file rewritten since with a standard key would bill the team's AI Gateway
// balance. A scoped key's scope check spends nothing. `spent` is set only for credit read as under the
// reserve, never for credit that could not be read.
//   -> { why, kind, resetsAt, spent? }
export async function tokenPassGate(sub, { check = checkTokenPassKey } = {}) {
  const c = await check(sub, { scope: true });
  if (c.state === 'refused') return { why: `key refused (${c.why})`, kind: 'key', resetsAt: null };
  if (c.state === 'missing') return { why: `no key (${c.why})`, kind: 'key', resetsAt: null };
  const why = creditWhy(c);
  if (!why) return { why: null, kind: null, resetsAt: null };
  if (creditSpentWhy(c)) return { why: `at its credit limit (${why})`, kind: 'limit', resetsAt: c.credit.resetsAt, spent: true };
  return { why: `unreadable, so held as at its limit (${why})`, kind: 'limit', resetsAt: c.state === 'accepted' ? c.credit.resetsAt : null };
}

// Whether an AI Gateway answer is Token Pass's credit used up: a 403 `no_providers_available` whose
// message says so ("Your Vercel Token Pass credits are used up until your next billing cycle.",
// vercel.com/docs/ai-gateway/token-pass/models-and-routing, Errors). A scoped key's 403 for a model
// Token Pass does not serve has the same type and another message, and is not.
export const CREDIT_USED_UP = /Token Pass credits are used up/i;
export function creditUsedUp(status, body) {
  const e = body && typeof body === 'object' ? body.error : null;
  return status === 403 && e?.type === 'no_providers_available' && typeof e.message === 'string' && CREDIT_USED_UP.test(e.message);
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
// What each subcommand runs, given its key file.
export const SUBCOMMANDS = {
  credit: async (file) => console.log(JSON.stringify(await checkTokenPassKey({ dir: file }, { scope: true }))),
};
if (isMain) {
  const [cmd, file] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || !file) { console.error('usage: node token-pass-usage.mjs credit <key file>'); process.exit(2); }
  await SUBCOMMANDS[cmd](file);
}
