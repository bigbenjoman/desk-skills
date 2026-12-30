// The login a desk-codex call runs on: the repo's reviews subscription, its Repos table reviewer pin,
// else the reviews default (logins.mjs repoRole), or the one a review already started on (`held`).
// With no subscriptions file, or that subscription the Codex default of ~/.codex and no other Codex
// folder, the call keeps the caller's environment, less an endpoint worker's own variables (codexOnly),
// unless the file sets every Codex login it lists off, when no call runs. Otherwise it runs on that subscription and only there: one at its limit,
// signed out, with its folder gone, a Claude login set off or, for OpenCode Go, with no key or model desk
// can use is never swapped for another, Codex included, and `wait` says why the review waits. A Codex login
// off, a pin that names no subscription (a Claude or Go one waits), or a kind desk cannot review on: no call runs, and `dead` says why. `runner` says what runs the call:
// `codex`, or `claude` for a Claude login and for an OpenCode Go subscription (claude on OpenCode's
// endpoint with that subscription's model and key, through worker-endpoint.mjs).
import { benchGoKeyFile, codexRecommended, codexReview, repoSlug, subscriptionsPath } from './desk-env.mjs';
import { readCatalog, roleModel } from './codex-catalog.mjs';
import { codexReviews, reviewerKind, reviewerUnread, shadowsAt } from './codex-seat.mjs';
import { slowHold, slowWhy } from './codex-holds.mjs';
import { codexHome, codexLogins, codexReading, readCodexUsage } from './codex-usage.mjs';
import { codexCliFault } from './host-eligibility.mjs';
import { GO, KIND_LABEL, REVIEWS_ON, SHORT_KIND, checkLogin, goModelCommand, isGoModel, loginEnv, loginUnusable, numbered, pinWord, planOf, readKey, readSubscriptions, repoRole, subLabel, titleCase, withBenchGo } from './logins.mjs';
import { goFullWindow, goReading, goStartWhy, readGoHold, subscriptionLimit } from './go-usage.mjs';
import { CLAUDE_REACH } from './bench-endpoint.mjs';
import { ledgerPath, readLedger } from './bench-quota.mjs';
import { stillWaiting } from './retry-wait.mjs';
import { fullWindow, newestReading } from './usage-pace.mjs';
import { loginProbeLog } from './usage-probe.mjs';
import { HOLD, isFixedEndpointModel, isFixedNativeModel, routeGuard } from './worker-policy.mjs';
import { claudeModel } from './claude-policy.mjs';

// codexReading lives in codex-usage.mjs (see the note there); kept importable here.
export { codexReading };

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
// null), from its key file, its kept hold (go-usage.mjs readGoHold) and its own windows on the ledger. A
// hold counts while its reset or its next read is ahead. After that the call starts, since the read that
// ends a hold is the one its start makes (worker-endpoint.mjs runWorker). `why` names `until` where there
// is one: a park's requeue is read from its words (review-wait.mjs).   -> { why, until } | null
export function goWait(sub, { ledger = ledgerPath(), now = Date.now() } = {}) {
  const k = readKey(sub.dir);
  if (k.why) return { why: `has no key desk can use: ${k.why}`, until: null };
  const kept = readGoHold(sub);
  const ahead = kept?.resetsAt * 1000 > now;
  const hold = ahead || (kept && stillWaiting(kept.tried_at, kept.retry_at, now)) ? kept : null;
  const reading = goReading({ sub, entries: readLedger(ledger), limit: subscriptionLimit(sub), hold, now });
  const why = goStartWhy(reading, now);
  if (!why) return null;
  const full = goFullWindow(reading, now);
  if (!full) return { why: `is ${why}`, until: null };
  if (hold && !ahead) {
    const until = Math.ceil(Date.parse(hold.retry_at) / 1000);
    return { why: `is ${why}; not read again until ${new Date(until * 1000).toISOString()}`, until };
  }
  const until = reading[full].resetsAt;
  return { why: `is at its limit until ${new Date(until * 1000).toISOString()}`, until };
}

// The caller's environment with nothing that could point claude at another account or endpoint (an
// endpoint worker's proxy and model overrides, a token, a cloud provider), so a Claude login's review
// call runs on that login alone.
const claudeOnly = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !CLAUDE_REACH.test(k)));

// The caller's environment for a Codex call: without what an endpoint worker's carries for its claude
// (bench-endpoint.mjs endpointEnv), which worker-policy.mjs refuses a Codex call for. An OPENAI_* or CODEX_*
// name stays, so that policy still refuses one that could change the model.
const ENDPOINT_ONLY = /^CLAUDE_CODE_(?:.*MODEL|DISABLE_(?:FILE_MENTIONS|NONESSENTIAL_TRAFFIC))$/;
const codexOnly = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !CLAUDE_REACH.test(k) && !ENDPOINT_ONLY.test(k)));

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
  const keep = { login: null, env: codexOnly(env), runner: 'codex', dead: null, wait: null, ...named(sub) };
  if (!subs.exists) return keep;
  const who = kept ? `the subscription this review started on, ${subLabel(sub)}`
    : role.pinned ? `${slug}'s reviewer pin, ${sub ? subLabel(sub) : pinWord(role.pin)}`
      : subs.reviewer ? `the reviews default, ${sub ? subLabel(sub) : pinWord(subs.reviewer)}` : `the Codex default, ${sub?.name}`;
  const dead = (why) => ({ ...keep, dead: `${who}, ${why}` });
  const kind = reviewerKind(role, subs);
  const wait = (why, until = null) => ({ ...keep, runner: kind === 'codex' ? 'codex' : 'claude', wait: { why: `${who}, ${why}`, until } });
  if (!sub) return (['claude', GO].includes(kind) ? wait : dead)(role.pinned || subs.reviewer ? 'names no subscription (desk-env subscription list)' : 'is not listed (desk-env subscription list)');
  if (!REVIEWS_ON.includes(sub.tool)) return dead(`is ${KIND_LABEL[sub.tool]}, and desk cannot review on ${KIND_LABEL[sub.tool]} yet`);
  if (sub.tool === GO) {
    if (!sub.model) return wait(`has no OpenCode Go model to review with (${goModelCommand(sub.n)})`);
    if (!isGoModel(sub.model)) return wait(`is set to review on ${sub.model}, which is not an OpenCode Go model (${goModelCommand(sub.n)})`);
    const w = goWait(sub, { now });
    return w ? wait(w.why, w.until) : { ...keep, env, runner: 'claude', login: sub };
  }
  // The default `logins list` shows (logins.mjs toolDefault). A file whose Codex rows are all off
  // picks an off one, and no call runs until a person names a default. An off Claude reviewer waits, as one
  // its pin no longer names does: with no reviewer to call, a worker's review falls to its own Claude login.
  if (sub.rule === 'off') return (sub.tool === 'codex' ? dead : wait)(`is off (${role.pinned || kept || sub.tool !== 'codex' ? `desk-env logins set ${sub.tool} ${sub.name} unused` : 'desk-env logins default codex <name>'})`);
  // A default of ~/.codex with no other Codex folder found runs as a sole login always has, unchecked.
  if (sub.tool === 'codex' && !sub.configDir && codexLogins().every((l) => l.dir === sub.dir)) return keep;
  const callEnv = sub.tool === 'codex' ? keep.env : claudeOnly(env);
  const check = checkLogin(sub, { env: callEnv });
  const { state, why } = check;
  // A Claude login that cannot be checked (claude not found, say) is one the review waits for: a
  // reviewer that is not Codex never falls to another, so nothing else could review it.
  if (state === 'error') return sub.tool === 'codex' ? dead(`is not checked: ${why} (desk-env logins check)`) : wait(`could not be checked: ${why} (desk-env logins check)`);
  if (state !== 'signed in') return wait('is not signed in (desk-env logins check)');
  // A Claude folder pinned to an account (multi-account mode) reviews only while it is signed in to
  // that account, by the rule a coding worker starts by: a diff is never sent through another account.
  const no = sub.tool === 'claude' ? loginUnusable(sub, check) : null;
  if (no) return wait(`is signed in to ${no.live} instead of ${sub.account} (sign it back in to ${sub.account}; desk-env logins check)`);
  const until = sub.tool === 'codex' ? codexReading(sub, now).until : claudeUntil(sub, now);
  if (until && until * 1000 > now) return wait(`is at its limit until ${new Date(until * 1000).toISOString()}`, until);
  return { ...keep, runner: sub.tool === 'codex' ? 'codex' : 'claude', login: sub, env: loginEnv(sub, callEnv) };
}

// Why a review sent to give PR head `head` its Codex seat (codex-seat.mjs seatMissing) would wait or end with
// none, or null: a shadow review of that head is still to be logged, the reviews login can take no call now
// (codexCallLogin, reviewHold), or its catalog lists no model the review can run at.
export function seatWait(head) {
  try { if (!codexReviews()) return null; } catch (e) { return reviewerUnread(e); }
  if (shadowsAt(head).some((i) => !['logged', 'failed'].includes(i.state) && !i.timed_out)) return "desk's local review of that head, beside its cloud one, is not logged yet";
  let pick, conf;
  try { pick = codexCallLogin({ slug: repoSlug() }); conf = codexReview(); } catch (e) { return `the reviews login or its models could not be read (${e.message})`; }
  const hold = reviewHold(pick);
  if (hold) return hold.why;
  const cat = readCatalog(pick.env);
  if (cat.unreadable) return `the reviews login's model catalog is unreadable (${cat.unreadable})`;
  const { model } = conf.finder;
  const { fault } = roleModel(cat, conf, 'finder', { verified: isFixedNativeModel, recommended: codexRecommended() });
  if (!fault) return null;
  return fault === 'unverified' ? `config §3b Codex review names ${model}, which desk cannot verify`
    : `the reviews login lists no model that can stand in for ${model} (it lists ${cat.models.join(', ')})`;
}

// The model a Claude login reviews at; its effort is the role's from config §3b Codex review.
export const CLAUDE_REVIEW_MODEL = 'opus';
// The model a Claude or Go reviewer is asked for, and whether desk can fix a call to it, never Fable.
export const askedModel = (pick) => (pick.sub.tool === GO ? pick.sub.model : CLAUDE_REVIEW_MODEL);
const fixedReviewModel = (pick) => (pick.sub.tool === GO ? isFixedEndpointModel(askedModel(pick)) : !!claudeModel(askedModel(pick)));

// Why no review call may start on `pick` (codexCallLogin's answer), or null, the first that holds: no login
// can take it (`dead`), this host's codex lacks a flag desk passes (`fault`), or the review waits (`wait`,
// `until` when it lifts, in epoch seconds, where known) for a Claude or Go reviewer's model desk cannot fix,
// for its subscription, for a Codex login that is blocked, or for a hold after slow starts to lift.
//   -> { kind: 'dead' | 'fault' | 'wait', why, until }
export function reviewHold(pick) {
  const held = (kind, why, until = null) => ({ kind, why, until });
  if (pick.dead) return held('dead', pick.dead);
  const fault = pick.runner === 'codex' ? codexCliFault({ env: pick.env }) : null;
  if (fault) return held('fault', fault.why);
  if (pick.runner === 'claude' && pick.sub && askedModel(pick) && !fixedReviewModel(pick)) return held('wait', `${pick.label}, is set to review on ${askedModel(pick)}: ${HOLD}`);
  if (pick.wait) return held('wait', pick.wait.why, pick.wait.until);
  if (pick.runner === 'claude') return null;
  if (!routeGuard(pick.env)) return held('wait', HOLD);
  const until = slowHold(codexHome(pick.env));
  return until ? held('wait', `this Codex login ${slowWhy(until)}`, until / 1000) : null;
}
