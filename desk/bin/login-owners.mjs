// Each Claude account's owner (subscriptions.md's Owners table) and this computer's rule for which
// owners' subscriptions its repos may draw on (the machine profile's login-owners row): what desk-env
// subscription list, desk-q's Usage and needs-you show of them. No start picks a login by either.
import { machineValue } from './desk-env.mjs';
import {
  accountOf,
  numbered,
  ownerOf,
} from './logins.mjs';
import {
  LOGIN_OWNERS_KEY,
  OWNERS,
  localDay,
  loginOwnersOf,
} from './machine.mjs';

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

// Whether a subscription owned by `owner` may be drawn on under rule `pool`: one with no owner never is.
export const permitted = (pool, owner) => !!pool && !pool.problem && !!owner && pool.permitted.includes(owner);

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
const andWords = (ws) => (ws.length > 1 ? `${ws.slice(0, -1).join(', ')} and ${ws.at(-1)}` : ws[0]);

// What the rule says, in one line, or null with none: its problem, that pooling ended, or what it permits.
export function ruleLine(pool) {
  if (!pool) return null;
  if (pool.problem) return `${pool.problem}; no owner rule is read`;
  const own = `only on ${pool.owner} subscriptions, this computer's own`;
  if (pool.ended) return `Pooling ended on ${dayText(pool.until)}: this computer's repos may draw ${own}.`;
  if (pool.owners.length === 1) return `This computer's repos may draw ${own}.`;
  const all = `${andWords(pool.owners)} subscriptions`;
  return pool.until ? `Pooled until ${dayText(pool.until)}: this computer's repos may draw on ${all}; from then, ${own}.`
    : `This computer's repos may draw on ${all}.`;
}

// How a Claude subscription with no owner is named: "#2 (ben@example.com)", or its folder's name.
export const unownedName = (s) => `#${s.n} (${accountOf(s) ?? s.name})`;
export const ownerCommand = (n = '<n>') => `desk-env subscription owner ${n} ${OWNERS.join('|')}`;
// The line naming the Claude subscriptions with no owner while a rule is set, or null.
export function unownedLine(pool, list) {
  if (!pool || pool.problem || !list.length) return null;
  return `No owner, so not permitted for pooling: ${list.map(unownedName).join(', ')}. Set each: ${ownerCommand()}.`;
}
