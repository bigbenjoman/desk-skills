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
//   goConfig  the repo's parsed config; null only for a machine-wide reader with no repo config
// -> { pick: { vendor, sub, label, gate? } | null, skipped: [{ vendor, why, at }] } where `at` (ISO or
// null) is when a vendor at its own limit is back.
export async function walkChain({ fallback, subs, goGate, codexState, goConfig = null, now = Date.now() }) {
  const skipped = [];
  for (const vendor of fallback?.order ?? []) {
    const sub = fallbackSubscription(subs, vendor);
    const before = vendorSkip(vendor, sub, { goConfig, now });
    if (before) { skipped.push({ vendor, ...before }); continue; }
    // eslint-disable-next-line no-await-in-loop
    const gate = vendor === 'go' ? await goGate(sub) : null;
    const s = vendorSkip(vendor, sub, { gate, codex: vendor === 'codex' ? codexState(sub) ?? {} : null, goConfig, now });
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
// row's skip marks `kind: 'config'`. -> { why, at, kind? } | null
export function vendorSkip(vendor, sub, { gate = null, codex = null, goConfig = null, now = Date.now() } = {}) {
  if (!sub) return { why: `no ${vendor === 'go' ? 'OpenCode Go' : 'Codex'} subscription on this computer`, at: null };
  const label = subTitle(sub);
  if (vendor === 'go') {
    if (!isGoModel(sub.model)) return { why: `${label} has ${sub.model ? `${sub.model}, not an OpenCode Go model` : 'no model chosen'}`, at: null };
    const row = goConfig ? goModelWhy(sub.model, goConfig) : null;
    if (row) return { why: row, at: null, kind: 'config' };
    if (gate?.why) return { why: `${label} ${gate.kind === 'limit' ? 'is ' : 'has '}${gate.why}`, at: gate.kind === 'limit' ? iso(gate.resetsAt ?? null) : null };
    return null;
  }
  if (codex?.unusable) return { why: `${label} ${codex.unusable}`, at: null };
  if (codex?.until && codex.until * 1000 > now) return { why: `${label} is at its usage limit until ${resetText(codex.until)}`, at: iso(codex.until) };
  return null;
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
export function chainTakes(chain, t, is) {
  if (!chain || is.resume || is.fixing) return false;
  if (t?.login_moved?.to === 'go') return chain.vendor === 'go';
  return !is.handoff && !is.later && !is.pr;
}
