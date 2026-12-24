// Where new coding work goes while the repo's Claude subscription is at a real usage limit (DS-1724):
// the vendors of the machine profile's fallback order in turn (desk-env vendorFallback), one
// subscription each (logins.mjs fallbackSubscription), the first one usable taking it. Only a repo
// that codes on the Claude default takes part: one pinned to a subscription, or whose coding default is
// OpenCode Go or Codex, is unchanged. Usage pacing is not a limit, so it never starts the chain.
// pass.mjs walks the order, decides, records the decision (fallback-state.mjs) and says each switch.
import { goModelWhy } from '../desk-env.mjs';
import { fallbackSubscription, isGoModel, subTitle } from '../logins.mjs';
import { limitName, resetText } from '../usage-limit.mjs';

// The repo takes part in the chain: it codes on the Claude default (desk-env thisRepoSubscription,
// source 'default'), with a Claude login to code on.
export const chainApplies = (repoSub) => !!repoSub && repoSub.source === 'default' && !repoSub.go && !repoSub.codex && !!repoSub.login;

const iso = (secs) => (secs == null ? null : new Date(secs * 1000).toISOString());

// The order walked: the first vendor usable now, with what made each before it unusable.
//   fallback   desk-env vendorFallback(): { on, order, problem }
//   subs       the subscriptions file as read
//   goGate(sub)     -> go-usage.mjs goStartGate's { why, kind, resetsAt } for that Go row
//   codexState(sub) -> { unusable: why it cannot start | null, until: epoch seconds | null } for that Codex login
//                      (each with `claude`, the reading it was judged on)
//   goConfig  the repo's parsed config; null only for a machine-wide reader with no repo config
//   since     when the decision now standing was recorded (ISO), or null
// -> { pick: { vendor, sub, label, gate? } | null, skipped: [{ vendor, why, at, code }] } where `at` (ISO or
// null) is when a vendor at its own limit is back, and `code` one of SKIP_REASONS.
export async function walkChain({ fallback, subs, goGate, codexState, goConfig = null, since = null, now = Date.now() }) {
  const skipped = [];
  for (const vendor of fallback?.order ?? []) {
    const sub = fallbackSubscription(subs, vendor);
    const before = vendorSkip(vendor, sub, { goConfig, now });
    if (before) { skipped.push({ vendor, ...before }); continue; }
    // eslint-disable-next-line no-await-in-loop
    const gate = vendor === 'go' ? await goGate(sub) : null;
    const s = vendorSkip(vendor, sub, { gate, codex: vendor === 'codex' ? codexState(sub) ?? {} : null, goConfig, since, now });
    if (s) { skipped.push({ vendor, ...s }); continue; }
    const label = subTitle(sub);
    return { pick: vendor === 'go' ? { vendor, sub, label, gate: { ...gate, sub, why: null, kind: null } } : { vendor, sub, label }, skipped };
  }
  return { pick: null, skipped };
}
// Why `vendor`'s subscription `sub` (fallbackSubscription's) cannot take new coding work, from what was
// read of it, or null: the walk's one rule, which desk-q and the Desk app's chain (fallback-chain.mjs)
// read too. With neither `gate` (goStartGate's { why, kind, resetsAt }) nor `codex` (codexState's
// { unusable, until }) nor the repo's parsed `goConfig` it judges only what needs no reading.
// A machine-wide reader passes no goConfig and surfaces the pass's recorded skip instead, which a
// row's skip marks `kind: 'config'`. `code` is the skip's one of SKIP_REASONS, for the pass's decision
// record: a limit judged on a reading no newer than `since`, the decision now standing, is
// `stale_reading`, by the test that keeps a recorded hold (limit-chain-run.mjs freeSince).
// -> { why, at, code, kind? } | null
export const SKIP_REASONS = ['not_permitted', 'no_subscription', 'limited', 'stale_reading'];
export function vendorSkip(vendor, sub, { gate = null, codex = null, goConfig = null, since = null, now = Date.now() } = {}) {
  if (!sub) return { why: `no ${vendor === 'go' ? 'OpenCode Go' : 'Codex'} subscription on this computer`, at: null, code: 'no_subscription' };
  const label = subTitle(sub);
  const atLimit = (reading) => (reading?.at != null && since && reading.at <= Date.parse(since) ? 'stale_reading' : 'limited');
  if (vendor === 'go') {
    if (!isGoModel(sub.model)) return { why: `${label} has ${sub.model ? `${sub.model}, not an OpenCode Go model` : 'no model chosen'}`, at: null, code: 'not_permitted' };
    const row = goConfig ? goModelWhy(sub.model, goConfig) : null;
    if (row) return { why: row, at: null, code: 'not_permitted', kind: 'config' };
    // A key refused or missing is a subscription that cannot be used here, as a signed-out login is.
    if (gate?.why && gate.kind !== 'limit') return { why: `${label} has ${gate.why}`, at: null, code: 'no_subscription' };
    if (gate?.why) return { why: `${label} is ${gate.why}`, at: iso(gate.resetsAt ?? null), code: atLimit(gate.claude) };
    return null;
  }
  if (codex?.unusable) return { why: `${label} ${codex.unusable}`, at: null, code: 'no_subscription' };
  if (codex?.until && codex.until * 1000 > now) return { why: `${label} is at its usage limit until ${resetText(codex.until)}`, at: iso(codex.until), code: atLimit(codex.claude) };
  return null;
}

// What the pass's decision record says of the order: the vendor new coding work goes to, `hold` with every
// vendor in it full, else `none` (Claude), and each vendor passed over with its code and, at a limit of its
// own, when it is back (`back_at`). Null where the order was not consulted: the repo takes no part in it,
// or no limit is on its Claude login.
//   decision  decideChain's result; the rest as decideChain takes them
export function chainRecord({ applies, claude, walk, decision }) {
  if (!walk && !(applies && claude)) return null;
  return { decision: decision.chain?.vendor ?? (decision.state.hold ? 'hold' : 'none'), skipped: (walk?.skipped ?? []).map(({ vendor, code, at }) => ({ vendor, reason: code, ...(at ? { back_at: at } : {}) })) };
}

// This pass's decision, as fallback-state.mjs records it, and the line a switch says (null when
// nothing switched).
//   applies    chainApplies(repoSub)
//   fallback   desk-env vendorFallback()
//   claude     the batch's hold on the repo's Claude login (pass.mjs USAGE_HOLD: { type, resetsAt, login }),
//              or null when Claude is not at its limit
//   walk       walkChain's result, or null where it was not walked
//   prev       fallback-state.mjs readFallbackState()
// -> { state: { active, since, claude_back_at, claude_login?, hold, skipped }, chain: walk.pick | null, line }
// `claude_login` is the folder of the login the limit is on (null: the default folder), recorded while
// the order is engaged and the hold names its login.
export function decideChain({ applies, fallback, claude, walk, prev, now = Date.now() }) {
  const at = new Date(now).toISOString();
  const claudeBack = claude ? iso(claude.resetsAt ?? null) : null;
  const engaged = applies && !!fallback?.on && !!claude && (fallback.order?.length ?? 0) > 0 && !!walk;
  const skipped = engaged ? walk.skipped.map(({ vendor, why, kind }) => (kind === 'config' ? { vendor, why, kind } : { vendor, why })) : [];
  const pick = engaged ? walk.pick : null;
  const active = pick?.vendor ?? null;
  // Every vendor in the order full: the existing usage hold stands, and lifts at the first reset among
  // Claude and the vendors (a vendor with no reset known is not counted).
  let hold = null;
  if (engaged && !pick) {
    const backs = [{ vendor: 'claude', at: claudeBack }, ...walk.skipped.map((s) => ({ vendor: s.vendor, at: s.at }))].filter((b) => b.at);
    const first = backs.sort((a, b) => a.at.localeCompare(b.at))[0] ?? { vendor: 'claude', at: null };
    hold = { first_back: first };
  }
  const since = active ? (prev?.active === active && prev.since ? prev.since : at) : hold ? (prev?.hold && prev.since ? prev.since : at) : null;
  const state = { active, since, claude_back_at: engaged ? claudeBack : null, ...(engaged && claude.login ? { claude_login: claude.login.configDir ?? null } : {}), hold, skipped };
  const was = prev?.active ?? null;
  const skippedText = skipped.length ? ` (skipped: ${skipped.map((s) => s.why).join('; ')})` : '';
  const claudeText = `Claude is at ${limitName(claude?.type)}${claudeBack ? ` until ${resetText(claude.resetsAt)}` : ''}`;
  let line = null;
  if (active && active !== was) line = `fallback: ${claudeText}: new coding work goes to ${pick.label}${skippedText}`;
  else if (hold && (was || !prev?.hold)) line = `fallback: ${claudeText} and every vendor in the order is full${skippedText}: new work waits, first back ${hold.first_back.vendor}${hold.first_back.at ? ` at ${resetText(Date.parse(hold.first_back.at) / 1000)}` : ''}`;
  else if (!active && !hold && (was || prev?.hold)) line = `fallback: ${claude ? 'the fallback is off' : 'Claude\'s limit lifted'}: new coding work goes back to Claude${was ? `; workers already running on ${was === 'go' ? 'OpenCode Go' : 'Codex'} finish their stage there` : ''}`;
  return { state, chain: pick, line };
}

// A ticket whose next start the chain takes, while it is active: new coding work only. A resume, a fix
// try (a Fable escalation's and a cloud one included), a handoff and a round that resumes at a
// later stage, or work on a PR already open, wait for Claude, except a worker the chain moved off
// Claude while paused (`login_moved.to` 'go'), which only OpenCode Go takes: a Codex worker only builds
// from scratch.
//   is   { resume, handoff, fixing, pr, later }: what pass.mjs read of the ticket
export const chainTakes = (chain, t, is) => !!chain && stageWait(chain.vendor, t, is) == null;
// What of ticket `t`'s next start keeps it off `vendor` (null: any vendor in the order), one of
// STAGE_WAITS, or null where the order could take it: chainTakes's rule, which the decision record names.
export const STAGE_WAITS = ['resume', 'fix', 'go-only', 'handoff', 'later-stage', 'open-pr'];
export function stageWait(vendor, t, is) {
  if (is.resume) return 'resume';
  if (is.fixing) return 'fix';
  if (t?.login_moved?.to === 'go') return vendor && vendor !== 'go' ? 'go-only' : null;
  return is.handoff ? 'handoff' : is.later ? 'later-stage' : is.pr ? 'open-pr' : null;
}
