// Whose each subscription on this computer is, for the Usage & costs reads (desk-ui.mjs, desk-ui-events.mjs).
// The subscriptions file lists every login here and names no owner. An owner's Models snapshot
// (models-store.mjs) does, by the subscriptions it entitles its routes to, so a subscription another owner's
// snapshot names, and the one this computer reads for (models-owner.mjs sessionOwner) does not, is
// restricted: its number and kind are said, and nothing else of it. Logins of one account are judged together,
// as they spend one allowance. One no snapshot names is not restricted, as a login just added is in none yet.
// Where another owner's snapshot cannot be read, whose the rest are cannot be told, so every one the session's
// own snapshot does not name is restricted.
import * as E from './desk-env.mjs';
import { numbered, readSubscriptions, subscriptionPools } from './logins.mjs';
import { othersHere, sessionOwner } from './models-owner.mjs';
import { readModels } from './models-store.mjs';

const keyOf = (kind, name) => `${kind} ${name}`;
export const RESTRICTED_LABEL = { claude: 'Claude', codex: 'Codex', 'opencode-go': 'OpenCode Go' };
export const RESTRICTED_WHY = 'belongs to another owner, so Desk shows none of its figures and changes nothing on it here.';

// The subscriptions `owner`'s snapshot names, as `<kind> <name>`, or null where it cannot be read.
function namedBy(owner, subs, now) {
  try {
    const s = readModels(owner, { subs, now });
    return s.state === 'unreadable' ? null : new Set(s.pools.flatMap((p) => p.subscriptions));
  } catch { return null; }
}

// Each listed subscription's allowance and whether it is another owner's.
//   -> { restricted(kind, name), pool(kind, name): the number of the first login on its account }
export function subscriptionOwners({ subs = readSubscriptions(E.subscriptionsPath()), now = Date.now() } = {}) {
  const pools = subscriptionPools(subs);
  const { owner } = sessionOwner();
  const others = othersHere();
  const shut = new Set();
  if (!others || others.length) {
    const mine = (owner && namedBy(owner, subs, now)) || new Set();
    const theirs = (others ?? []).map((o) => namedBy(o, subs, now));
    const untold = !others || theirs.includes(null);
    for (const { kind, names } of pools) {
      const keys = names.map((n) => keyOf(kind, n));
      if (keys.some((k) => mine.has(k))) continue;
      if (untold || theirs.some((t) => keys.some((k) => t.has(k)))) keys.forEach((k) => shut.add(k));
    }
  }
  const at = new Map(numbered(subs).map((s) => [keyOf(s.tool, s.name), s.n]));
  const first = new Map(pools.flatMap(({ kind, names }) => names.map((n) => [keyOf(kind, n), Math.min(...names.map((x) => at.get(keyOf(kind, x))))])));
  return { restricted: (kind, name) => shut.has(keyOf(kind, name)), pool: (kind, name) => first.get(keyOf(kind, name)) ?? null };
}

// A subscription row (GET /api/subscriptions) as another owner's reads: its number, its kind and which
// role it is the default of, every other field empty.
export const restrictedRow = (s) => ({ n: s.n, kind: s.kind, name: null, account: null, plan: null, model: null, coding: s.coding === 'default' ? 'default' : null, reviews: s.reviews === 'default' ? 'default' : null,
  coding_repos: [], reviews_repos: [], restricted: true, reading: null, workers: null, limit: null, unusable: null, plan_label: RESTRICTED_LABEL[s.kind] ?? s.kind, model_label: 'n/a', pool: s.n });

// The snapshot's `subscriptions` (desk-q-json subscriptionsJson) without another owner's: their rows, and
// the account each repo or wait on one names.
export function ownOnly(json, owners) {
  const own = (kind) => json[kind].filter((s) => !owners.restricted(kind, s.name));
  const claude = own('claude'), codex = own('codex');
  if (claude.length === json.claude.length && codex.length === json.codex.length) return json;
  const shut = (name) => name != null && owners.restricted('claude', name);
  return { ...json, claude, codex, default_email: claude.some((s) => s.is_default && !s.off) ? json.default_email : null,
    repos: json.repos.map((r) => (shut(r.on) ? { ...r, email: null, on: null } : r)), waiting: json.waiting.filter((w) => !shut(w.name)) };
}
