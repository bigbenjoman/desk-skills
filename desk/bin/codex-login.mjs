// The login a desk-codex call runs on: the repo's reviews subscription, its Repos table reviewer pin,
// else the reviews default (logins.mjs repoRole), or the one a review already started on (`held`).
// With no subscriptions file, or that subscription the Codex default of ~/.codex and no other Codex
// folder, the call keeps the caller's environment, unless the file sets every Codex login it lists
// off, when no call runs. Otherwise it runs on that subscription and only there: one at its limit,
// signed out, with its folder gone or, for OpenCode Go, with no key desk can use is never swapped for
// another, Codex included, and `wait` says why the review waits. Off, a pin that names no subscription,
// or a kind desk cannot review on: no call runs, and `dead` says why. `runner` says what runs the call:
// `codex`, or `claude` for a Claude login and for an OpenCode Go subscription (claude on OpenCode's
// endpoint with that subscription's model and key, through worker-endpoint.mjs).
import { benchGoKeyFile, subscriptionsPath } from './desk-env.mjs';
import { codexLogins, readCodexUsage } from './codex-usage.mjs';
import { GO, KIND_LABEL, REVIEWS_ON, SHORT_KIND, checkLogin, isGoModel, loginEnv, numbered, pinWord, planOf, readKey, readSubscriptions, repoRole, subLabel, titleCase, withBenchGo } from './logins.mjs';
import { goFullWindow, goReading, goStartWhy, subscriptionLimit } from './go-usage.mjs';
import { CLAUDE_REACH } from './bench-endpoint.mjs';
import { ledgerPath, readLedger } from './bench-quota.mjs';
import { fullWindow, newestReading } from './usage-pace.mjs';
import { loginProbeLog } from './usage-probe.mjs';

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
// A plan that starts with the kind's own word (`Claude Max`, `Go Plus`) loses it: `#2 Claude Max`,
// `#7 OpenCode Go Plus`.
export function reviewerLabel(sub, reading = null) {
  const raw = planOf(sub) ?? reading?.plan ?? null;
  const titled = raw && titleCase(raw);
  const word = SHORT_KIND[sub.tool];
  const plan = titled && titled.startsWith(`${word} `) ? titled.slice(word.length + 1) : titled;
  return `#${sub.n} ${KIND_LABEL[sub.tool]} ${plan ?? '(plan unknown)'}`;
}

// A Claude login's newest reading (its worker logs and its own usage probe's output) and when the
// window at its limit lifts, in epoch seconds, or null, as with no reading to read.
export function claudeUntil(login, now = Date.now()) {
  let full = null;
  try { full = fullWindow(newestReading({ files: [loginProbeLog(undefined, login)], login, now }), now); } catch { /* no reading */ }
  return full ? full.resetsAt : null;
}

// Why an OpenCode Go subscription can take no review call now, and when that lifts (epoch seconds, or
// null), from its key file and its own windows on the ledger.   -> { why, until } | null
export function goWait(sub, { ledger = ledgerPath(), now = Date.now() } = {}) {
  const k = readKey(sub.dir);
  if (k.why) return { why: `has no key desk can use: ${k.why}`, until: null };
  const reading = goReading({ sub, entries: readLedger(ledger), limit: subscriptionLimit(sub), now });
  const why = goStartWhy(reading, now);
  if (!why) return null;
  const full = goFullWindow(reading, now);
  const until = full ? reading[full].resetsAt : null;
  return { why: until ? `is at its limit until ${new Date(until * 1000).toISOString()}` : `is ${why}`, until };
}

// The caller's environment with nothing that could point claude at another account or endpoint (an
// endpoint worker's proxy and model overrides, a token, a cloud provider), so a Claude login's review
// call runs on that login alone.
const claudeOnly = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !CLAUDE_REACH.test(k)));

// -> { login, sub, label, env, runner, dead, wait }: the login chosen (null when the caller's own is
// kept), the numbered subscription the call is on and its label (reviewerLabel; both null where none
// resolves), the environment the call runs in, what runs it (`codex` or `claude`), and, when no call may
// run, why: `dead` where no review can run on it, `wait` ({ why, until: epoch seconds or null }) where
// the review waits for it.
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
  const keep = { login: null, env, runner: 'codex', dead: null, wait: null, ...named(sub) };
  if (!subs.exists) return keep;
  const who = kept ? `the subscription this review started on, ${subLabel(sub)}`
    : role.pinned ? `${slug}'s reviewer pin, ${sub ? subLabel(sub) : pinWord(role.pin)}`
      : subs.reviewer ? `the reviews default, ${sub ? subLabel(sub) : pinWord(subs.reviewer)}` : `the Codex default, ${sub?.name}`;
  const dead = (why) => ({ ...keep, dead: `${who}, ${why}` });
  const wait = (why, until = null) => ({ ...keep, runner: sub.tool === 'codex' ? 'codex' : 'claude', wait: { why: `${who}, ${why}`, until } });
  if (!sub) return dead(role.pinned || subs.reviewer ? 'names no subscription (desk-env subscription list)' : 'is not listed (desk-env subscription list)');
  if (!REVIEWS_ON.includes(sub.tool)) return dead(`is ${KIND_LABEL[sub.tool]}, and desk cannot review on ${KIND_LABEL[sub.tool]} yet`);
  if (sub.tool === GO) {
    if (!isGoModel(sub.model)) return dead(`has no OpenCode Go model to review with (desk-env subscription model ${sub.n} <model>)`);
    const w = goWait(sub, { now });
    return w ? wait(w.why, w.until) : { ...keep, runner: 'claude', login: sub };
  }
  // The default `logins list` shows (logins.mjs toolDefault). A file whose Codex rows are all off
  // picks an off one, and no call runs until a person names a default.
  if (sub.rule === 'off') return dead(`is off (${role.pinned || kept || sub.tool !== 'codex' ? `desk-env logins set ${sub.tool} ${sub.name} unused` : 'desk-env logins default codex <name>'})`);
  // A default of ~/.codex with no other Codex folder found runs as a sole login always has, unchecked.
  if (sub.tool === 'codex' && !sub.configDir && codexLogins().every((l) => l.dir === sub.dir)) return keep;
  const callEnv = sub.tool === 'codex' ? env : claudeOnly(env);
  const { state, why, email } = checkLogin(sub, { env: callEnv });
  // A Claude login that cannot be checked (claude not found, say) is one the review waits for: a
  // reviewer that is not Codex never falls to another, so nothing else could review it.
  if (state === 'error') return sub.tool === 'codex' ? dead(`is not checked: ${why} (desk-env logins check)`) : wait(`could not be checked: ${why} (desk-env logins check)`);
  if (state !== 'signed in') return wait('is not signed in (desk-env logins check)');
  // A Claude folder pinned to an account (multi-account mode) reviews only while it is signed in to
  // that account, as a coding worker starts only then (fallback-login.mjs loginUnusable): a diff is never
  // sent through another account. An email the check could not read is no other account.
  const live = sub.tool === 'claude' && typeof email === 'string' ? email.toLowerCase() : null;
  if (sub.account && live && live !== sub.account) return wait(`is signed in to ${live} instead of ${sub.account} (sign it back in to ${sub.account}; desk-env logins check)`);
  const until = sub.tool === 'codex' ? codexReading(sub, now).until : claudeUntil(sub, now);
  if (until && until * 1000 > now) return wait(`is at its limit until ${new Date(until * 1000).toISOString()}`, until);
  return { ...keep, runner: sub.tool === 'codex' ? 'codex' : 'claude', login: sub, env: loginEnv(sub, callEnv) };
}

// A Codex login's newest reading and when its limit lifts. `claude` is the reading in a Claude reading's
// shape.   -> { login, reading, claude, until }
export function codexReading(login, now = Date.now()) {
  const reading = readCodexUsage({ login, now });
  return { login, reading, until: benchedUntil(reading),
    claude: { five_hour: asClaude(reading.five_hour), seven_day: asClaude(reading.seven_day), at: reading.at, none: reading.none } };
}
