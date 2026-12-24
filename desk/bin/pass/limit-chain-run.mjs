// pass.mjs's side of the fallback order (pass/limit-chain.mjs): what it reads before the usage-limit
// step, what it decides and records after it, and which tickets the order takes. Kept here, not in
// pass.mjs, so pass.mjs does not grow.
import { codexReading } from '../codex-usage.mjs';
import * as E from '../desk-env.mjs';
import {
  readFallbackState,
  writeFallbackState,
} from '../fallback-state.mjs';
import { goStartGate } from '../go-usage.mjs';
import { resumedStage } from '../handoff.mjs';
import { fullWindow } from '../usage-pace.mjs';
import { readLoginUsage } from '../usage-probe.mjs';
import {
  chainApplies,
  chainRecord,
  chainTakes,
  decideChain,
  stageWait,
  walkChain,
} from './limit-chain.mjs';
import {
  sameLogin,
  toHandoff,
  toResume,
} from './shared.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export { chainTakes };
export { storedReading, withReading } from './hold-reading.mjs';
export { chainPick } from './start-login.mjs';

// Before the usage-limit step. The order is walked only where it could act this pass: the setting on,
// the repo coding on the Claude default, and a limit on its login stored (`stored`), met by a paused
// worker (`pausedHere`), or still standing by the last decision's record (`still`): once the paused
// workers that showed Claude's limit have moved to Go, nothing on its login shows it again, so its
// recorded reset carries it, and a reset not known holds until a probe succeeds (`lifted`). A reading
// of the login newer than the record that finds no window full lifts it too (`freeSince`): the
// recorded reset can be days out of date once the account's limit moved or was lifted early. The
// reading is usage-probe.mjs readLoginUsage's: the login's own probe output alone, no worker logs.
// A limit on another login holds nothing here: a record, or a stored hold, from before the repo's
// subscription changed is stale, and chainAfter writes the record lifted. `holdLogin(h, on)` is
// pass.mjs storedHoldLogin: the login `h.login_dir` names (undefined is the pass's own login), given
// as `on` where both are on one account.
//   -> { fallback, applies, prev, still, walk }
export async function chainBefore({ subs, repoSub, repoLogin, holdLogin, lifted, checkLogin, stored, pausedHere, reading = (login) => readLoginUsage({ login }) }) {
  const fallback = { ...E.vendorFallback(), on: false };
  const applies = chainApplies(repoSub);
  const read = readFallbackState();
  const here = (h) => sameLogin(repoLogin, holdLogin(h, repoLogin));
  const recorded = !!(read.active || read.hold);
  const stale = recorded && !here({ login_dir: read.claude_login });
  // A stale record's start time says nothing of this login.
  const prev = stale ? { ...read, since: null } : read;
  const back = prev.claude_back_at ? Math.floor(Date.parse(prev.claude_back_at) / 1000) : null;
  const resetsAt = Number.isFinite(back) ? back : null;
  const held = applies && recorded && !stale && !lifted({ resetsAt }, repoLogin);
  const judged = held ? reading(repoLogin) : null;
  const still = held && !freeSince(judged, prev.since)
    ? { type: 'unknown', resetsAt, preflight: null, login: repoLogin, reading: judged } : null;
  const walk = fallback.on && fallback.order.length && applies && ((stored && here(stored)) || pausedHere || still)
    ? await walkChain({ fallback, subs, goGate: (sub) => goStartGate(sub), codexState: (sub) => codexState(sub, checkLogin), goConfig: E.parseConfig(), since: prev.since })
    : null;
  return { fallback, applies, prev, still, walk };
}
// Reading `r` (usage-pace.mjs newestReading's) shows the login free since ISO time `since`: read after
// it, naming the 5-hour or 7-day window, with no window full.
export function freeSince(r, since, now = Date.now()) {
  const from = since ? Date.parse(since) : NaN;
  if (!r || r.at == null || !Number.isFinite(from) || r.at <= from) return false;
  if (!r.five_hour && !r.seven_day) return false;
  return fullWindow(r, now) == null;
}
// A Codex login's state for the walk: usable only signed in, and not at its own limit.
function codexState(sub, checkLogin) {
  const c = checkLogin(sub);
  const unusable = c?.state === 'signed in' ? null : c?.state === 'signed out' ? 'is signed out' : `could not be checked (${c?.why ?? 'no answer'})`;
  const { until, claude } = codexReading(sub);
  return { unusable, until, claude };
}

// After the usage-limit step: the decision (decideChain), recorded every pass for desk-q and the Desk
// app (fallback-state.mjs), each switch said in one line. `usageHold` is the batch's hold on the
// repo's Claude login (pass.mjs USAGE_HOLD). Claude's limit known only from the record holds the batch
// as a stored hold would (`hold`), so everything the order does not take still waits for Claude.
//   -> { chain: the vendor new coding work goes to, or null, hold: the usage hold to set, or null,
//        record: what the pass's decision record says of it (chainRecord), or null }
export function chainAfter(before, { usageHold, dry, report }) {
  const claude = usageHold ?? before.still;
  const d = decideChain({ applies: before.applies, fallback: before.fallback, claude, walk: before.walk, prev: before.prev });
  if (d.line) report.advanced.push(d.line);
  if (!dry) {
    try { writeFallbackState(d.state); } catch (e) { report.stalled.push(`fallback: its state was not recorded (${String(e?.message ?? e).split('\n')[0]})`); }
  }
  return { chain: d.chain, hold: !usageHold && before.still ? before.still : null, record: chainRecord({ applies: before.applies, claude, walk: before.walk, decision: d }) };
}

// What chainTakes reads of ticket `t`: whether it resumes, hands off, runs a fix try, has a PR open, or
// resumes at a later stage in its kept worktree under `worktrees`.
export const chainFacts = (t, worktrees) => ({ resume: toResume(t), handoff: toHandoff(t), fixing: !!(t.fix && !t.fix.finished),
  pr: t.result?.pr != null || t.draft_pr != null, later: existsSync(join(worktrees, t.key)) && resumedStage(t) != null });

// What of ticket `t`'s stage keeps it off the order (stageWait), for the pass's decision record: null where
// the order was not consulted or decided none (`record`, chainRecord's).
export const recordedWait = (t, { chain, record, worktrees }) => (!record || record.decision === 'none' ? null
  : stageWait(chain?.vendor ?? null, t, chainFacts(t, worktrees)));
// The subscription a fresh session of the repo draws on, as { vendor, login }: the OpenCode Go or Codex
// one it codes on, else the Claude login `login`.
export function repoPool(repoSub, login) {
  const vendor = repoSub?.go ? 'go' : repoSub?.codex ? 'codex' : 'claude';
  return { vendor, login: (repoSub?.[vendor] ?? login)?.name ?? null };
}

// The order's move marker (login_moved.to) is spent once the Go start it was for is running: a later
// handoff of that ticket waits for Claude. A start deferred or refused keeps it for the next pass.
export function spendGoMarks(keys, tickets, set) {
  for (const k of keys) if (tickets[k]?.state === 'running' && tickets[k].login_moved?.to === 'go') set(k, 'login_moved.to=null');
}
