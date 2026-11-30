// What every needs-you item says, so the person can answer it in one read: what is blocked, why it
// needs them, the recommendation, and what desk does if they are silent. One check (checkItem) runs
// wherever an item enters the needs-you list or the push list: needs-you.mjs ask refuses an item that
// fails it, naming each missing field; list and the supervisor's push list carry its contract.

// [field, the words naming it, the ask flag that sets it]
export const FIELDS = [
  ['blocked', 'what is blocked', '--blocked'],
  ['why_you', 'why it needs you', '--why'],
  ['recommendation', 'the recommendation', '--recommendation'],
  ['if_silent', 'what desk does if you are silent', '--if-silent'],
];
// The keys an ask keeps for its contract (asks.mjs): the four fields, and whether it is reversible.
export const CONTRACT_KEYS = [...FIELDS.map(([k]) => k), 'reversible'];
// The if-silent line of a reversible manual blocker that gives none: the work goes on without it.
export const BUILD_WITHOUT = 'build now without it, and wire it in when you answer';
// The if-silent line list gives an item that states none and is not reversible.
export const WAITS = 'it waits until you answer';

const val = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
export const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// "it does not say <each missing field, in words>", for `missing` field keys.
export const missingText = (missing) => `it does not say ${andList(FIELDS.filter(([k]) => missing.includes(k)).map(([, words]) => words))}`;

// -> { ok: true, contract } or { ok: false, missing: [field], line }, `line` naming each missing field
// in words and by the ask flag that sets it. `contract` is the four fields, whitespace folded, with a
// reversible blocker's missing if-silent line filled.
export function checkItem(item) {
  const contract = Object.fromEntries(FIELDS.map(([k]) => [k, val(item?.[k])]));
  if (!contract.if_silent && item?.reversible) contract.if_silent = BUILD_WITHOUT;
  const gone = FIELDS.filter(([k]) => !contract[k]);
  if (!gone.length) return { ok: true, contract };
  const missing = gone.map(([k]) => k);
  return { ok: false, contract, missing, line: `refused: ${missingText(missing)} (${andList(gone.map(([, , flag]) => flag))})` };
}

// A listed item's contract: its own fields where it has them, else what its line already says (its key
// and the tickets behind it, its need, its recommended action), and WAITS where it states no if-silent
// line and is not reversible. `missing` names what is still unsaid, the recommendation where no action
// is recommended; the item is listed all the same, as hiding it would leave its blocker unseen.
export function contractOf(i) {
  const key = i.ticket ?? i.t?.key ?? i.key ?? '';
  const rec = (i.actions ?? []).find((a) => a?.[1] != null);
  const behind = i.behind > 0 ? ` and ${i.behind} ticket${i.behind === 1 ? '' : 's'} waiting behind it` : '';
  const r = checkItem({
    blocked: val(i.blocked) || (key ? `${key}${behind}` : ''),
    why_you: val(i.why_you) || val(i.need),
    recommendation: val(i.recommendation) || (rec ? `${rec[0]}: ${val(rec[1])}` : ''),
    if_silent: val(i.if_silent) || (i.reversible ? '' : WAITS),
    reversible: !!i.reversible,
  });
  return { ...r.contract, missing: r.missing ?? [] };
}

// Listed items sharing one root (their batch and cause, causeOf), as one: in their order, the first of
// each root stands for the rest, with `dependants` naming every member's key, its own first, and
// `members` the items themselves. An item with no cause, or alone on its root, stands alone.
export function byRoot(items) {
  const groups = new Map(), out = [];
  for (const i of items) {
    const root = i.cause == null ? null : `${i.r?.word}\t${i.cause}`;
    if (root == null) { out.push(i); continue; }
    if (!groups.has(root)) { groups.set(root, []); out.push(root); }
    groups.get(root).push(i);
  }
  return out.map((x) => {
    if (typeof x !== 'string') return x;
    const members = groups.get(x);
    return members.length === 1 ? members[0] : { ...members[0], dependants: members.map((m) => m.t.key), members };
  });
}

// The ticket a push is about: its own `ticket`, else the last part of an `urgent:<slug>:<KEY>` key.
export function pushTicket(p) {
  if (p?.ticket) return p.ticket;
  const m = /^urgent:[^:]+:(.+)$/.exec(String(p?.key ?? ''));
  return m ? m[1] : null;
}

// The push list less what a live interactive session has claimed: a session working the ticket is
// already answering it. `claimedBy(ticket)` -> that session's id, or null. Each push kept carries its
// contract (contractOf, over its ticket and text). -> { push, left: [{ key, session }] }
export function pushList(pushes, claimedBy) {
  const push = [], left = [];
  for (const p of pushes) {
    const ticket = pushTicket(p);
    const session = ticket ? claimedBy(ticket) : null;
    if (session) { left.push({ key: p.key, session }); continue; }
    push.push({ ...p, contract: contractOf({ ...p, ticket: ticket ?? p.key, need: p.text }) });
  }
  return { push, left };
}
