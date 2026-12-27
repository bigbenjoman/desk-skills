// The endpoint subscriptions: kinds of subscription that are an API key desk sends to a provider's
// endpoint, rather than a Claude or Codex login. One row per kind:
//   kind      the Tool cell of its subscriptions.md rows, and the provider a model id names before its
//             first slash (`opencode-go/kimi-k3.1-pro`)
//   label     its name in full, as lists and messages give it
//   short     its name where a worker's start is reported (`#6 Go Plus`)
//   keys      the folder under the desk config root holding one key file per subscription, <name>.key
//   endpoint  the base URL of its Anthropic-compatible endpoint: a worker on one of its subscriptions
//             runs there (worker-endpoint.mjs workerEndpoint), unless the providers file has an entry
//             for the kind, whose base_url a bench run and such a worker take instead
//   models    the models its subscriptions may code with, as the provider names them, where it serves a
//             fixed list; absent where desk reads the list from the provider (OpenCode Go's model list)
//   contexts  the window in tokens of each of those models the provider gives one for. Only Models data's routes
//             take it: a worker's own window is model-windows.mjs's
//   efforts   the efforts each of those models takes, where the provider names them, for the same routes
//
// DESK_TEST_ENDPOINT_SUBSCRIPTIONS, a JSON array of rows, adds rows after these, read only under a test
// HOME. This module imports only node:os, so any module may read the table.
import { userInfo } from 'node:os';

export const OPENCODE_GO = Object.freeze({ kind: 'opencode-go', label: 'OpenCode Go', short: 'Go', keys: 'opencode-logins', endpoint: 'https://opencode.ai/inference/go/anthropic' });
// Vercel AI Gateway Token Pass: a Token Pass-scoped AI Gateway key, whose credit Vercel reports
// (token-pass-usage.mjs). Its models are Token Pass's featured ones, their windows and efforts each one's
// `context_window` and `reasoning_options` in AI Gateway's model list (ai-gateway.vercel.sh/v1/models).
export const VERCEL_TOKEN_PASS = Object.freeze({ kind: 'vercel-token-pass', label: 'Vercel Token Pass', short: 'Token Pass', keys: 'vercel-token-pass-logins',
  endpoint: 'https://ai-gateway.vercel.sh/claude-code', models: Object.freeze(['zai/glm-5.3', 'zai/glm-5.3-flash', 'moonshotai/kimi-k3', 'moonshotai/kimi-k3.1-pro']),
  contexts: Object.freeze({ 'zai/glm-5.3': 1_000_000, 'zai/glm-5.3-flash': 1_000_000, 'moonshotai/kimi-k3': 1_000_000, 'moonshotai/kimi-k3.1-pro': 1_000_000 }),
  efforts: Object.freeze({ 'zai/glm-5.3': ['low', 'high', 'max'], 'zai/glm-5.3-flash': ['none', 'low', 'medium', 'high'], 'moonshotai/kimi-k3': ['low', 'high', 'max'], 'moonshotai/kimi-k3.1-pro': ['low', 'high', 'max'] }) });
export const ENDPOINT_SUBSCRIPTIONS = Object.freeze([OPENCODE_GO, VERCEL_TOKEN_PASS]);

const KIND = /^[a-z0-9][a-z0-9-]*$/;
// Whether this process runs under a test's scratch HOME, where test-only overrides are read.
export const testHome = () => !!process.env.HOME && process.env.HOME !== userInfo().homedir;
const testRows = () => {
  const raw = testHome() ? process.env.DESK_TEST_ENDPOINT_SUBSCRIPTIONS : null;
  if (!raw) return [];
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows)) return [];
  const seen = new Set(['claude', 'codex', ...ENDPOINT_SUBSCRIPTIONS.map((r) => r.kind)]);
  return rows.filter((r) => {
    if (!KIND.test(r?.kind ?? '') || !r.label || !r.short || !r.keys || seen.has(r.kind)) return false;
    seen.add(r.kind);
    return true;
  }).map((r) => Object.freeze({ kind: r.kind, label: r.label, short: r.short, keys: r.keys, endpoint: r.endpoint ?? null,
    ...(Array.isArray(r.models) ? { models: Object.freeze(r.models.filter((m) => typeof m === 'string' && m)) } : {}),
    ...(r.contexts ? { contexts: Object.freeze({ ...r.contexts }) } : {}), ...(r.efforts ? { efforts: Object.freeze({ ...r.efforts }) } : {}) }));
};
// Every row, the test rows included, read once.
export const ENDPOINTS = Object.freeze([...ENDPOINT_SUBSCRIPTIONS, ...testRows()]);
export const ENDPOINT_KINDS = Object.freeze(ENDPOINTS.map((r) => r.kind));
export const endpointRow = (kind) => ENDPOINTS.find((r) => r.kind === kind) ?? null;
export const isEndpointKind = (kind) => ENDPOINT_KINDS.includes(kind);

// A model id split at its first slash: the provider it spends (lower case) and the model sent to that
// provider, the rest of the id, slashes and all. One with no slash names no provider.
//   test-provider/zai/glm-5.3 -> { provider: 'test-provider', model: 'zai/glm-5.3' }
export function splitModel(id) {
  const s = typeof id === 'string' ? id : '';
  const slash = s.indexOf('/');
  return slash > 0 ? { provider: s.slice(0, slash).toLowerCase(), model: s.slice(slash + 1) } : { provider: null, model: s }; // cut-ok: to a slash's position
}
// Whether model id `id` is one endpoint subscription kind `kind` serves: its key goes to no other provider.
export const servesModel = (kind, id) => splitModel(id).provider === kind;
// Model id `id` as kind `kind`'s endpoint is sent it: without its `<kind>/` where it names that kind, else as given.
export const withoutProvider = (kind, id) => (servesModel(kind, String(id ?? '')) ? splitModel(String(id)).model : String(id ?? ''));
// A subscription's PLAN cell: its plan led by kind `kind`'s short name ("Go", "Go Plus"), unless the plan
// already leads with that name as a whole word, in any case; the short name alone with no plan recorded.
export function planLabel(kind, plan) {
  const short = endpointRow(kind)?.short ?? kind;
  if (!plan) return short;
  const p = String(plan);
  const led = p.slice(0, short.length).toLowerCase() === short.toLowerCase() && !/\w/.test(p.charAt(short.length)); // cut-ok: the short name's length
  return led ? p : `${short} ${p}`;
}
