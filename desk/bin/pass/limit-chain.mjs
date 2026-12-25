// Where new coding work goes while the repo's Claude subscription is at a real usage limit (DS-1724):
// the vendors of the machine profile's fallback order in turn (desk-env vendorFallback), one
// subscription each (logins.mjs fallbackSubscription), the first one usable taking it. Only a repo
// that codes on the Claude default takes part, or, by a decision of its own (decidePinned), one pinned to
// Token Pass: one pinned to another subscription, or whose coding default is OpenCode Go or Codex, is
// unchanged. Usage pacing is not a limit, so it never starts the chain.
// pass.mjs walks the order, decides, records the decision (fallback-state.mjs) and says each switch.
// A vendor is codex or an endpoint provider (machine.mjs vendorKind), each provider through its own
// start gate.
import { endpointModelWhy } from '../desk-env.mjs';
import { servesModel } from '../endpoint-subscriptions.mjs';
import { KIND_LABEL, aKind, fallbackSubscription, subTitle } from '../logins.mjs';
import { isEndpointVendor, vendorKind } from '../machine.mjs';
import { limitName, resetText } from '../usage-limit.mjs';

const vendorLabel = (vendor) => KIND_LABEL[vendorKind(vendor)] ?? vendor;

// The repo takes part in the chain: it codes on the Claude default (desk-env thisRepoSubscription,
// source 'default'), with a Claude login to code on.
export const chainApplies = (repoSub) => !!repoSub && repoSub.source === 'default' && !repoSub.go && !repoSub.codex && !!repoSub.login;

const iso = (secs) => (secs == null ? null : new Date(secs * 1000).toISOString());

// The order walked: the first vendor usable now, with what made each before it unusable.
//   fallback   desk-env vendorFallback(): { on, order, problem }
//   subs       the subscriptions file as read
//   endpointGate(sub) -> the start gate of that endpoint provider's row (go-usage.mjs goStartGate, which
//                    reads each kind its own way): { why, kind, resetsAt }, or null where it has none
//   codexState(sub) -> { unusable: why it cannot start | null, until: epoch seconds | null } for that Codex login
//                      (each with `claude`, the reading it was judged on, where it has one)
//   goConfig  the repo's parsed config, whose §3 row for each endpoint provider is judged; null for a
//             machine-wide reader with no repo config, or where `endpointGate` judges that row itself
//   since     when the decision now standing was recorded (ISO), or null
// -> { pick: { vendor, sub, label, gate? } | null, skipped: [{ vendor, why, at, code }] } where `at` (ISO or
// null) is when a vendor at its own limit is back, and `code` one of SKIP_REASONS. An endpoint provider
// with no start gate is skipped, never treated as Codex.
export async function walkChain({ fallback, subs, endpointGate, codexState, goConfig = null, since = null, now = Date.now() }) {
  const skipped = [];
  for (const vendor of fallback?.order ?? []) {
    const sub = fallbackSubscription(subs, vendor);
    const before = vendorSkip(vendor, sub, { goConfig, now });
    if (before) { skipped.push({ vendor, ...before }); continue; }
    const endpoint = isEndpointVendor(vendor);
    // eslint-disable-next-line no-await-in-loop
    const gate = endpoint ? (await endpointGate?.(sub)) ?? null : null;
    if (endpoint && !gate) { skipped.push({ vendor, why: `${subTitle(sub)} has no start gate desk can read`, at: null, code: 'no_subscription' }); continue; }
    const s = vendorSkip(vendor, sub, { gate, codex: endpoint ? null : codexState(sub) ?? {}, goConfig, since, now });
    if (s) { skipped.push({ vendor, ...s }); continue; }
    const label = subTitle(sub);
    return { pick: endpoint ? { vendor, sub, label, gate: { ...gate, sub, why: null, kind: null } } : { vendor, sub, label }, skipped };
  }
  return { pick: null, skipped };
}
// Why `vendor`'s subscription `sub` (fallbackSubscription's) cannot take new coding work, from what was
// read of it, or null: the walk's one rule, which desk-q and the Desk app's chain (fallback-chain.mjs)
// read too. With neither `gate` (an endpoint provider's { why, kind, resetsAt }) nor `codex` (codexState's
// { unusable, until }) nor the repo's parsed `goConfig` it judges only what needs no reading.
// A machine-wide reader passes no goConfig and surfaces the pass's recorded skip instead, which a
// row's skip marks `kind: 'config'`. `code` is the skip's one of SKIP_REASONS, for the pass's decision
// record: a limit judged on a reading no newer than `since`, the decision now standing, is
// `stale_reading`, by the test that keeps a recorded hold (limit-chain-run.mjs freeSince).
// -> { why, at, code, kind? } | null
export const SKIP_REASONS = ['not_permitted', 'no_subscription', 'limited', 'stale_reading'];
export function vendorSkip(vendor, sub, { gate = null, codex = null, goConfig = null, since = null, now = Date.now() } = {}) {
  const kind = vendorKind(vendor);
  if (!kind) return { why: `${vendor} is not a vendor desk falls back to`, at: null, code: 'no_subscription' };
  if (!sub) return { why: `no ${KIND_LABEL[kind]} subscription on this computer`, at: null, code: 'no_subscription' };
  const label = subTitle(sub);
  const atLimit = (reading) => (reading?.at != null && since && reading.at <= Date.parse(since) ? 'stale_reading' : 'limited');
  if (kind !== 'codex') {
    if (!servesModel(kind, sub.model)) return { why: `${label} has ${sub.model ? `${sub.model}, not ${aKind(kind)} model` : 'no model chosen'}`, at: null, code: 'not_permitted' };
    const row = goConfig ? endpointModelWhy(kind, sub.model, goConfig) : null;
    if (row) return { why: row, at: null, code: 'not_permitted', kind: 'config' };
    if (gate?.why && gate.kind === 'start') return { why: `${label} cannot start: ${gate.why}`, at: null, code: 'not_permitted' };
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
// vendor in it full, else `none` (Claude), and each vendor passed over with its code. Null where the order
// was not consulted: the repo takes no part in it, or no limit is on its Claude login.
//   decision  decideChain's result; the rest as decideChain takes them
export function chainRecord({ applies, claude, walk, decision }) {
  if (!walk && !(applies && claude)) return null;
  return { decision: decision.chain?.vendor ?? (decision.state.hold ? 'hold' : 'none'), skipped: (walk?.skipped ?? []).map(({ vendor, code }) => ({ vendor, reason: code })) };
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
  else if (!active && !hold && (was || prev?.hold)) line = `fallback: ${claude ? 'the fallback is off' : 'Claude\'s limit lifted'}: new coding work goes back to Claude${was ? `; workers already running on ${vendorLabel(was)} finish their stage there` : ''}`;
  return { state, chain: pick, line };
}

// The decision for a repo pinned to Token Pass (worker-policy.mjs pinnedToTokenPass), which takes no part
// in the Claude order above: with its credit read as used up and the fallback on, its new coding work
// goes to the first vendor usable, until the credit is back.
//   gate       the pin's own start gate (go-usage.mjs goStartGate): { sub, why, spent, resetsAt }
//   fallback   desk-env vendorFallback()
//   walk       walkChain's result, or null where it was not walked
//   baseWalk   the same walk without Codex, for a worker on the batch base, which commits and pushes
//   prev       the record's `pinned` (fallback-state.mjs)
// -> { pinned: what to record, or null, chain: walk.pick with `from`, what a start line says it left, or
//      null, base: the same for a worker on the batch base, line: what a switch says, or null, stays: why
//      work that waits is not moved }
export function decidePinned({ gate, fallback, walk, baseWalk = walk, prev }) {
  const left = subTitle(gate.sub);
  const pick = gate.spent && fallback.on ? walk?.pick ?? null : null;
  const basePick = pick && isEndpointVendor(baseWalk?.pick?.vendor) ? baseWalk.pick : null;
  const was = prev?.key_file === gate.sub.dir ? prev.to : null;
  const skipped = (walk?.skipped ?? []).map((s) => s.why).join('; ');
  const from = `${left}, out of credit ${gate.resetsAt == null ? 'with no reset date known' : `until ${iso(gate.resetsAt).slice(0, 10)}`}`; // cut-ok: an ISO time's date
  const stays = !gate.spent ? 'only credit read as used up moves its work to another provider'
    : !fallback.on ? 'the vendor fallback is off, so it moves to no other provider'
    : pick ? `only new coding work moves to ${pick.label}`
    : skipped ? `no provider in the fallback order can take it (${skipped})` : 'the fallback order names no provider';
  let line = null;
  if (pick && pick.vendor !== was) line = `fallback: new coding work moves from ${from}, to ${pick.label}${skipped ? ` (skipped: ${skipped})` : ''}`;
  else if (!pick && was) line = `fallback: new coding work ${gate.why ? 'waits for' : 'goes back to'} ${left}${gate.why ? `: ${stays}` : ', which has credit again'}; ${isEndpointVendor(was) ? `tickets that started on ${vendorLabel(was)} finish there` : `workers already running on ${vendorLabel(was)} finish their stage there`}`;
  return { pinned: pick ? { key_file: gate.sub.dir, to: pick.vendor, ...(basePick && basePick !== pick ? { base_to: basePick.vendor } : {}) } : null, chain: pick && { ...pick, from }, base: basePick && { ...basePick, from }, line, stays };
}

// A ticket whose next start the chain takes, while it is active: new coding work only. A resume, a fix
// try (a Fable escalation's and a cloud one included), a handoff and a round that resumes at a
// later stage, or work on a PR already open, wait for Claude, except a worker the chain moved off
// Claude while paused (`login_moved.to`, the endpoint provider it moved to), which any endpoint provider
// takes, as each runs it in Claude Code on its endpoint: a Codex worker only builds from scratch.
//   is   { resume, handoff, fixing, pr, later }: what pass.mjs read of the ticket
export const chainTakes = (chain, t, is) => !!chain && stageWait(chain.vendor, t, is) == null;
// What of ticket `t`'s next start keeps it off `vendor`, one of STAGE_WAITS, or null where the order could
// take it: chainTakes's rule, which the decision record names. `go-only`: only an endpoint provider takes it.
export const STAGE_WAITS = ['resume', 'fix', 'go-only', 'handoff', 'later-stage', 'open-pr'];
export function stageWait(vendor, t, is) {
  if (is.resume) return 'resume';
  if (is.fixing) return 'fix';
  if (t?.login_moved?.to) return isEndpointVendor(vendor) ? null : 'go-only';
  return is.handoff ? 'handoff' : is.later ? 'later-stage' : is.pr ? 'open-pr' : null;
}
