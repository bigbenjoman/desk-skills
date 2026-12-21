// Each Claude account's owner (subscriptions.md's Owners table) and this computer's rule for which
// owners' subscriptions its repos may draw on (the machine profile's login-owners row): what desk-env
// subscription list, desk-q's Usage and needs-you show of them. No start picks a login by either.
import { clipText } from './cut-text.mjs';
import { machineValue } from './desk-env.mjs';
import {
  accountOf,
  numbered,
  ownerOf,
  ownerOfAccount,
} from './logins.mjs';
import {
  LOGIN_OWNERS_KEY,
  OWNERS,
  localDay,
  loginOwnersOf,
} from './machine.mjs';
import { andList } from './needs-you-contract.mjs';

// The rule `raw` as read at `now`: null where unset or off, { problem } where it does not read, else
// { owner, owners, until, ended, permitted }: before `until` every owner it pools is permitted; on or
// after it (this computer's day), only its own owner.
export function poolingOf(raw, now = Date.now()) {
  const r = loginOwnersOf(raw);
  if (!r || r.problem) return r;
  const ended = !!r.until && localDay(new Date(now)) >= r.until;
  return { ...r, ended, permitted: ended ? [r.owner] : r.owners };
}
// This computer's rule, from its machine profile.
export const ownerRule = (now = Date.now()) => poolingOf(machineValue(LOGIN_OWNERS_KEY), now);

// The Claude subscriptions with no owner, numbered, one per account (its first folder): a folder whose
// account cannot be read stands alone.
export function unowned(subs) {
  const seen = new Set();
  return numbered(subs).filter((s) => s.tool === 'claude' && !ownerOf(subs, s)).filter((s) => {
    const k = accountOf(s) ?? `${s.tool}:${s.dir}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// A YYYY-MM-DD day as "Mon 4 Jan 2027".
export function dayText(day) {
  const [y, m, d] = day.split('-').map(Number);
  return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]} ${y}`;
}

// What the rule says, in one line, or null with none: its problem, that pooling ended, or what it permits.
export function ruleLine(pool) {
  if (!pool) return null;
  if (pool.problem) return `${pool.problem}; no owner rule is read`;
  const own = `only on ${pool.owner} subscriptions, this computer's own`;
  if (pool.ended) return `Pooling ended on ${dayText(pool.until)}: this computer's repos may draw ${own}.`;
  if (pool.owners.length === 1) return `This computer's repos may draw ${own}.`;
  const all = `${andList(pool.owners)} subscriptions`;
  return pool.until ? `Pooled until ${dayText(pool.until)}: this computer's repos may draw on ${all}; from then, ${own}.`
    : `This computer's repos may draw on ${all}.`;
}

// ---- desk-q's Usage (desk-q-model.mjs) ---------------------------------------------------------------
// Its Claude rows `rows` each given `owner`, its account's (`emailOf` a row), so two folders on one
// account show one owner, and `ownerTag`, what its SUBSCRIPTION cell says: the owner or, with a rule set,
// that it has none. `subs` is the subscriptions file as read, null where it cannot be.
//   -> this computer's rule (poolingOf's), null with none or an unreadable profile
export function tagRows(rows, subs, emailOf, now = Date.now()) {
  let pool = null;
  try { pool = ownerRule(now); } catch { /* an unreadable profile: no rule */ }
  for (const x of rows) {
    const owner = subs ? ownerOfAccount(subs, emailOf(x)) : null;
    Object.assign(x, { owner, ownerTag: owner ?? (pool && !pool.problem ? 'no owner' : null) });
  }
  return pool;
}
// A row's SUBSCRIPTION cell `w` wide, as [text, colour] segments: its name `label`, then its ownerTag,
// which a long name is cut to make room for. `grey` colours an owner, `warn` the lack of one.
export function nameCell(x, label, w, grey, warn) {
  const tag = x.ownerTag ? ` · ${x.ownerTag}` : '';
  return [[clipText(String(label ?? ''), Math.max(1, w - 1 - tag.length)), null], ...(tag ? [[tag, x.owner ? grey : warn]] : [])];
}
// The rule's one note under the table, once its pooling has ended or while it does not read; else null.
export const usageNote = (pool, grey, warn) => (pool?.ended || pool?.problem
  ? { tag: 'owners', sgr: pool.problem ? warn : grey, text: [[ruleLine(pool), null]] } : null);

// How a Claude subscription with no owner is named: "#2 (ben@example.com)", or its folder's name.
export const unownedName = (s) => `#${s.n} (${accountOf(s) ?? s.name})`;
export const ownerCommand = (n = '<n>') => `desk-env subscription owner ${n} ${OWNERS.join('|')}`;
// The line naming the Claude subscriptions with no owner while a rule is set, or null.
export function unownedLine(pool, list) {
  if (!pool || pool.problem || !list.length) return null;
  return `No owner, so not permitted for pooling: ${list.map(unownedName).join(', ')}. Set each: ${ownerCommand()}.`;
}
