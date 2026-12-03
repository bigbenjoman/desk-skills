// The Codex login a desk-codex call runs on: the repo's reviews subscription, its Repos table reviewer
// pin, else the reviews default, the Codex default (logins.mjs repoRole), or the one a review already
// started on (`held`). With no subscriptions file, or that subscription the Codex default of ~/.codex
// and no other Codex folder, the call keeps the caller's environment, unless the file sets every Codex
// login it lists off, when no call runs. Otherwise it runs on that subscription and only there: one at
// its limit, signed out or with its folder gone is never swapped for another, and `wait` says why the
// review waits. Off, a pin that names no subscription, or a kind desk cannot review on yet: no call
// runs, and `dead` says why.
import { benchGoKeyFile, subscriptionsPath } from './desk-env.mjs';
import { codexLogins, readCodexUsage } from './codex-usage.mjs';
import { KIND_LABEL, REVIEWS_ON, checkLogin, loginEnv, numbered, pinWord, planOf, readSubscriptions, repoRole, subLabel, withBenchGo } from './logins.mjs';

// A Codex window in a Claude reading's shape.
const asClaude =(w) => (w ? { utilization: w.used / 100, resetsAt: w.resetsAt } : null);

// When a reading's limit lifts, in epoch seconds: the latest reset of a window at its limit, or null
// with none at its limit. A window past its reset is already no reading (codex-usage.mjs).
export function benchedUntil(reading) {
  const out = ['five_hour', 'seven_day'].map((k) => reading?.[k]).filter((w) => w?.limited).map((w) => w.resetsAt);
  return out.length ? Math.max(...out) : null;
}

// A subscription by number, kind and plan, as a review's verdict names it: `#4 Codex Pro`. The plan is
// its folder's record (logins.mjs planOf), else the plan its newest usage reading logged.
export function reviewerLabel(sub, reading = null) {
  const raw = planOf(sub) ?? reading?.plan ?? null;
  const plan = raw && raw.replace(/(^|[_\s-]+)(\w)/g, (_, sep, c) => `${sep ? ' ' : ''}${c.toUpperCase()}`);
  return `#${sub.n} ${KIND_LABEL[sub.tool]} ${plan ?? '(plan unknown)'}`;
}

// -> { login, sub, label, env, dead, wait }: the login chosen (null when the caller's own is kept), the
// numbered subscription the call is on and its label (reviewerLabel; both null where none resolves), the
// environment the call runs in, and, when no call may run, why: `dead` where no review can run on it,
// `wait` ({ why, until: epoch seconds or null }) where the review waits for it.
//   slug: the repo whose review this is (its Repos table pin decides), null for the reviews default
//   held: { kind, name } of the subscription the review started on, which it keeps while listed
export function codexCallLogin({ env = process.env, slug = null, held = null, now = Date.now() } = {}) {
  // With no subscriptions file desk has one login per tool, whatever folders exist (logins.mjs), read
  // as desk-env subscription list reads it, so the numbers match.
  const subs = withBenchGo(readSubscriptions(subscriptionsPath()), benchGoKeyFile());
  const all = numbered(subs);
  const kept = held && all.find((s) => s.tool === held.kind && s.name === held.name);
  const role = kept ? { pinned: false, pin: null, sub: kept } : repoRole(subs, slug, 'reviews', all);
  const sub = role.sub;
  const named = (s) => ({ sub: s, label: s ? reviewerLabel(s, s.tool === 'codex' ? readCodexUsage({ login: s, now }) : null) : null });
  const keep = { login: null, env, dead: null, wait: null, ...named(sub) };
  if (!subs.exists) return keep;
  const who = kept ? `the subscription this review started on, ${subLabel(sub)}`
    : role.pinned ? `${slug}'s reviewer pin, ${sub ? subLabel(sub) : pinWord(role.pin)}` : `the Codex default, ${sub?.name}`;
  const dead = (why) => ({ ...keep, dead: `${who}, ${why}` });
  if (!sub) return dead(role.pinned ? 'names no subscription (desk-env subscription list)' : 'is not listed (desk-env subscription list)');
  if (!REVIEWS_ON.includes(sub.tool)) return dead(`is ${KIND_LABEL[sub.tool]}, and desk cannot review on ${KIND_LABEL[sub.tool]} yet`);
  // The default `logins list` shows (logins.mjs toolDefault). A file whose Codex rows are all off
  // picks an off one, and no call runs until a person names a default.
  if (sub.rule === 'off') return dead(`is off (${role.pinned || kept ? `desk-env logins set codex ${sub.name} unused` : 'desk-env logins default codex <name>'})`);
  // A default of ~/.codex with no other Codex folder found runs as a sole login always has, unchecked.
  if (!sub.configDir && codexLogins().every((l) => l.dir === sub.dir)) return keep;
  const { state, why } = checkLogin(sub, { env });
  if (state === 'error') return dead(`is not checked: ${why} (desk-env logins check)`);
  if (state !== 'signed in') return { ...keep, wait: { why: `${who}, is not signed in (desk-env logins check)`, until: null } };
  const until = codexReading(sub, now).until;
  if (until && until * 1000 > now) return { ...keep, wait: { why: `${who}, is at its limit until ${new Date(until * 1000).toISOString()}`, until } };
  return { ...keep, login: sub, env: loginEnv(sub, env) };
}

// A Codex login's newest reading and when its limit lifts. `claude` is the reading in a Claude reading's
// shape.   -> { login, reading, claude, until }
export function codexReading(login, now = Date.now()) {
  const reading = readCodexUsage({ login, now });
  return { login, reading, until: benchedUntil(reading),
    claude: { five_hour: asClaude(reading.five_hour), seven_day: asClaude(reading.seven_day), at: reading.at, none: reading.none } };
}
