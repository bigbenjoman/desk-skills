// The needs-you items for the machine's logins: a browser profile's GitHub sign-in that fails, a Claude
// login yet to trust repos' checkouts, the subscriptions with no owner while an owner rule is set, a Codex
// login desk's calls are stopped on, a repo whose coding login cannot run triage, one whose paired admission
// checks Codex does not answer, and a route no worker can start on. needs-you.mjs lists, counts and answers each.
import { resolve } from 'node:path';
import { notCollecting, silentWhy } from './admission-model.mjs';
import { SLOW_HOLD_MS, SLOW_STARTS, loginStop } from './codex-holds.mjs';
import { readFallback, readRefusal } from './codex-refusals.mjs';
import { codexLogins } from './codex-usage.mjs';
import { deskHome, shortName, subscriptionsPath, untrustedByLogin } from './desk-env.mjs';
import { andList, clock, timeOf } from './desk-q-model.mjs';
import { sessionFile } from './find-playwright.mjs';
import { browserSignins } from './health.mjs';
import { codexCliFault } from './host-eligibility.mjs';
import { OWNER_COMMAND, ownerRule, unowned, unownedName } from './login-owners.mjs';
import { readSubscriptions, repoSubscription, shellWord, untrustedRepos } from './logins.mjs';
import { finite, one, readable, standingDir } from './needs-you-shared.mjs';
import { ROUTE_CHECK_MS, readRouteHolds, stillWaits } from './route-holds.mjs';
import { holdText, readTriageHold } from './triage-hold.mjs';
import { SIGNIN_CMD, readUploadQueue, waitingPrs } from './upload-queue.mjs';
import { findDisplay } from './x-display.mjs';

// ---- the machine's browser sign-ins (health.mjs browserSignins): one item a login, whatever waits ---
// While a browser profile's GitHub login fails, no repo's screenshot upload with it runs, so it is one
// item for the machine, not one per repo or PR, naming the sign-in command and the uploads that wait.
// It is shown in the batch whose pass tells it, else a batch of its repo, else where `home` says
// (needs-you.mjs loginHome); desk-q counts it in its repo's row. It is put off for the machine, in desk's
// home, whichever batch lists it. done records nothing: the next pass that finds the login passing drops it.
export const SIGNIN = 'browser-signin';
export function signinItems(batches, home = () => null) {
  const live = batches.filter(readable);
  let jobs = null;
  return browserSignins().flatMap((s) => {
    const mine = (b) => b.slug === s.slug;
    const r = live.find((b) => s.state && resolve(b.stateDir) === resolve(s.state)) ?? live.find(mine) ?? home(mine);
    if (!r) return [];
    if (!jobs) { try { jobs = readUploadQueue().jobs; } catch { jobs = []; /* named as none waiting */ } }
    const display = findDisplay({ background: true });
    const prs = waitingPrs(jobs.filter((j) => !s.file || !j.profile || sessionFile(j.profile) === s.file));
    return [{ r, dir: deskHome(), t: { key: `${SIGNIN}:${s.id}` }, item: { kind: SIGNIN, repoLevel: true,
      need: `the browser profile's saved GitHub login is not signed in (${one(s.why)}), so no repo's screenshot upload with it runs; workers still start. ${display.ok ? `Sign it in, in a terminal on this machine's screen: ${SIGNIN_CMD}` : `The sign-in window has no X display (${display.why}), so first ${display.fix}`}`,
      note: prs.length ? `Waiting in the upload queue: ${andList(prs)}.` : 'No upload waits on it yet.',
      actions: [['done', 'once it is signed in, the next pass finds the login passing, drops this item and uploads what waits'], ['not-now']],
      doneSays: 'noted: the next pass checks the login again; once it passes this item goes and the upload queue resumes.',
      since: timeOf(s.at) } }];
  });
}

// ---- a Claude login yet to trust repos' checkouts (desk-env untrustedByLogin): one item a login -------
// A cloud start on a login that has not answered a checkout's first-run prompts waits on them, so the
// pass runs those repos' cloud-eligible tickets on this computer instead. One item for the login names
// every repo it has still to trust, with the command for each. It is listed in a batch of one of those
// repos, else where `home` says (needs-you.mjs loginHome), and put off for the machine, in desk's home,
// whichever batch lists it. done records nothing: the first read that finds them all answered drops it.
export const TRUST = 'login-trust';
export function trustItems(batches, home = () => null) {
  const live = batches.filter(readable);
  let untrusted;
  try { untrusted = untrustedByLogin({ repoSubscription, untrustedRepos }, readSubscriptions(subscriptionsPath())); } catch { return []; }
  return untrusted.flatMap(({ login, repos }) => {
    const mine = (b) => repos.some((x) => x.slug === b.slug);
    const r = live.find(mine) ?? home(mine);
    return r ? [trustItem(r, login, repos)] : [];
  });
}
// One login's item, in batch `r`, for the repos untrustedByLogin names (each { slug, fix }).
export const trustItem = (r, login, repos) => ({ r, dir: deskHome(), t: { key: `${TRUST}:${login.name}` }, item: { kind: TRUST, repoLevel: true,
  need: `claude ${login.name} has not trusted ${andList(repos.map((x) => x.slug))}, so a cloud start there would wait on a first-run prompt; until then their cloud-eligible tickets run on this computer. Run this once in a terminal for each: ${repos.map((x) => `${x.slug}: ${x.fix}`).join('; ')}`,
  actions: [['done', 'once each is answered, the next read finds the checkouts trusted and drops this item; while any is not, it stays'], ['not-now']],
  doneSays: 'noted: the next read checks the login\'s answers again; once every checkout is trusted this item goes and cloud starts resume; done records nothing.',
  since: null } });

// ---- Claude subscriptions with no owner while an owner rule is set (login-owners.mjs): one item -----
// A subscription with no owner is never permitted for pooling, so one item names every one, with the
// command that sets it. It is the machine's: needs-you.mjs lists and counts it under the machine's home
// row, which `home` finds, and puts it off in `dir`, desk's home. Finding that row can read every repo,
// so it is found only when a subscription has no owner. done records nothing: the first read that finds
// each with an owner, or no rule set, drops it.
export const OWNER_UNSET = 'login-owner';
export function loginOwnerItems(home, dir, now = Date.now()) {
  let list;
  try {
    const pool = ownerRule(now);
    if (!pool || pool.problem) return [];
    list = unowned(readSubscriptions(subscriptionsPath()));
  } catch { return []; }
  const r = list.length ? home() : null;
  return r ? [loginOwnerItem(r, list, dir)] : [];
}
// The item, under row `r` and put off in `dir`, for the Claude subscriptions `list` (login-owners.mjs
// unowned's) with no owner.
export const loginOwnerItem = (r, list, dir = r.stateDir) => ({ r, dir, t: { key: OWNER_UNSET }, item: { kind: OWNER_UNSET, repoLevel: true,
  need: `${andList(list.map(unownedName))} ${list.length === 1 ? 'has' : 'have'} no owner, so this computer's login-owners rule ${list.length === 1 ? 'does not permit it' : 'permits none of them'} for pooling. Only you know whose each account is: run ${OWNER_COMMAND} for each`,
  actions: [['done', 'once each has an owner, the next read finds it and drops this item; while any has none, it stays'], ['not-now']],
  doneSays: 'noted: the next read checks the owners again; once every Claude subscription has one this item goes; done records nothing.',
  since: null } });

// ---- a Codex login desk's calls are stopped on (codex-holds.mjs loginStop): one item a login ----------
// Blocked, by a call that reported another model or provider, until a person removes the file the command
// names; or held after slow starts, which lifts by itself and stays one item until a call reports its
// model. It is listed in a batch of the repo whose call stopped the login, else where `home` says
// (needs-you.mjs loginHome), and put off for the machine, in desk's home. done records nothing: the first
// read that finds the login's file gone drops it. Put off as the one block or run of slow starts it is: a
// login held again in the same run stays put off, and a later block or run is listed again.
export const CODEX_STOP = 'codex-stop';
export function codexStopItems(batches, home = () => null) {
  const live = batches.filter(readable);
  const fault = codexCliFault({ recorded: true });
  const found = (b) => b.slug === fault.slug;
  const host = fault && (live.find(found) ?? home(found));
  const cli = host ? [codexCliItem(host, fault)] : [];
  let logins;
  try { logins = codexLogins(); } catch { return cli; }
  return cli.concat(logins.flatMap((login) => {
    const stop = loginStop(login.dir);
    if (!stop) return [];
    const mine = (b) => b.slug === stop.slug;
    const r = live.find(mine) ?? home(mine);
    return r ? [codexStopItem(r, login, stop)] : [];
  }));
}
// This host's codex CLI lacks a flag desk passes (host-eligibility.mjs codexCliFault): one item for the
// machine, whatever its logins, listed as a login's is. Put off for that version and flag, so an upgrade that still lacks one is
// listed again. The first read that finds every flag accepted drops it.
export function codexCliItem(r, fault) {
  const done = 'once codex is upgraded, the next read finds every flag accepted and drops this item; until then it stays';
  return { r, dir: deskHome(), t: { key: `${CODEX_STOP}:host-cli` }, item: { kind: CODEX_STOP, repoLevel: true,
    need: `this computer's ${one(fault.version)} does not accept ${fault.flags}, which desk passes on its codex calls, so no review here runs Codex and each is same-vendor. Upgrade it, in a terminal: ${fault.upgrade}`,
    putOffNeed: `${fault.version} lacks ${fault.flags}`,
    actions: [['done', done], ['not-now']],
    doneSays: `noted: ${done}; done records nothing.`,
    since: timeOf(fault.at) } };
}
// ---- a repo whose reviews' Codex calls desk's own policy refuses (codex-refusals.mjs): one item a repo --
// Its PRs are reviewed without Codex until a review's call passes the policy, which drops it, so done
// records nothing. Put off as the one cause it is: another cause is listed again. With no refusal, a repo whose
// reviews run a model in place of one the login does not serve is listed for its config row to be set.
export function codexRefusedItems(batches) {
  return eachRepo(batches).flatMap((r) => {
    const rec = readRefusal(standingDir(r));
    const fell = rec ? null : readFallback(standingDir(r));
    return rec ? [codexRefusedItem(r, rec)] : fell ? [codexFallbackItem(r, fell)] : [];
  });
}
// One of each repo's batches, its standing one where it is listed.
function eachRepo(batches) {
  const repos = new Map();
  for (const b of batches.filter(readable)) if (!repos.has(b.slug) || b.batch == null) repos.set(b.slug, b);
  return [...repos.values()];
}
// ---- a repo whose coding subscription cannot run triage (triage-hold.mjs): one item a repo -------------
// No ticket there is triaged or admitted until a triage runs, which drops the item, so done records
// nothing. Put off as the one cause it is.
export const TRIAGE_ROUTE = 'triage-route';
export function triageRouteItems(batches) {
  return eachRepo(batches).flatMap((r) => { const h = readTriageHold(standingDir(r)); return h ? [triageRouteItem(r, h)] : []; });
}
// The item, in batch `r`, for the hold readTriageHold gave.
export function triageRouteItem(r, hold) {
  const done = 'the next triage that runs there drops this item; until one does, it stays';
  return { r, dir: standingDir(r), t: { key: `${TRIAGE_ROUTE}:repo` }, item: { kind: TRIAGE_ROUTE, repoLevel: true,
    need: `${one(holdText(hold))}. No ticket of ${r.slug} is triaged or admitted until it can. ${one(hold.fix)}`,
    putOffNeed: `${hold.route}: ${one(hold.why)}`,
    actions: [['done', done], ['not-now']],
    doneSays: `noted: ${done}; done records nothing.`,
    since: timeOf(hold.at) } };
}
// ---- a repo whose paired admission checks Codex does not answer (admission-model.mjs): one item a repo ---
// Tickets are still admitted, on the configured model's answer, so nothing else says it. The next check
// Codex answers drops the item, and so does setting the lever back, so done records nothing. Put off as the
// one run of unanswered checks it is.
export const ADMISSION_PAIRS = 'admission-pairs';
export function admissionPairItems(batches) {
  return eachRepo(batches).flatMap((r) => { const s = notCollecting(r.slug); return s ? [admissionPairItem(r, s)] : []; });
}
// The item, in batch `r`, for the run notCollecting gave.
export function admissionPairItem(r, { slug, n, since, last }) {
  const done = 'the next paired check Codex answers drops this item, and so does setting the lever back; until then it stays';
  return { r, dir: standingDir(r), t: { key: `${ADMISSION_PAIRS}:repo` }, item: { kind: ADMISSION_PAIRS, repoLevel: true,
    need: `the comparison of Codex with the usual model on ${slug}'s admission checks is not collecting: Codex gave no verdict on the last ${n} checks. Tickets are still admitted on the usual model's answer. The latest, ${last.ticket} ${last.kind}: ${silentWhy(last)}. Put that right, or stop the comparison: node ~/.claude/desk/bin/levers.mjs decide ${shortName(slug)} admission-model config`,
    putOffNeed: `no Codex verdict since ${since}`,
    actions: [['done', done], ['not-now']],
    doneSays: `noted: ${done}; done records nothing.`,
    since: timeOf(since) } };
}
// ---- a route no worker of a repo can start on (route-holds.mjs): one item a route, whatever its batches --
// It names the reason and each ticket that waits, with its batch, and goes with the hold, which a pass lifts
// once the route's check passes, so done records nothing. Put off as the one reason it is.
export const ROUTE_HOLD = 'route-hold';
export function routeHoldItems(batches) {
  return eachRepo(batches).flatMap((r) => Object.entries(readRouteHolds(standingDir(r))).flatMap(([id, h]) => {
    // A ticket its batch shows started, parked or gone since is not named; one of a batch not listed here is.
    const queueOf = (name) => batches.find((b) => readable(b) && b.slug === r.slug && (b.batch ?? null) === name)?.q;
    const waiting = Object.entries(h.tickets).filter(([key, w]) => { const q = queueOf(w.batch ?? null); return w.extra || !q || stillWaits(q, key); });
    return waiting.length ? [routeHoldItem(r, id, h, waiting)] : [];
  }));
}
// The item, in batch `r`, for hold `h` and the tickets `waiting` for it, each [key, { batch }].
export function routeHoldItem(r, id, h, waiting) {
  const done = `desk checks the route every ${ROUTE_CHECK_MS / 60_000} minutes, and the first check that passes drops this item and lets its tickets start; until one does, it stays`;
  const named = waiting.map(([key, w]) => `${key} (${w.batch ? `batch ${w.batch}` : 'the standing batch'})`);
  return { r, dir: standingDir(r), t: { key: `${ROUTE_HOLD}:${id}` }, item: { kind: ROUTE_HOLD, repoLevel: true,
    need: `${one(h.label)} can start no worker: ${one(h.reason)}. ${andList(named)} ${named.length === 1 ? 'waits' : 'wait'} for it, ready to run, and desk never moves them to another model or login. Put right that subscription, its model, that model's config §3 row or the Worker models row`,
    putOffNeed: `${id}: ${one(h.reason)}`,
    actions: [['done', done], ['not-now']],
    doneSays: `noted: ${done}; done records nothing.`,
    since: timeOf(h.since) } };
}
// The item, in batch `r`, for the refusal readRefusal gave.
export function codexRefusedItem(r, rec) {
  const done = "the first review whose Codex call passes desk's policy drops this item; until one does, it stays";
  return { r, dir: standingDir(r), t: { key: `${CODEX_STOP}:policy` }, item: { kind: CODEX_STOP, repoLevel: true,
    need: `desk's own policy refuses the Codex call of ${r.slug}'s reviews, so no PR there is read by Codex. This is a desk fault, not a finding on any PR: ${one(rec.text)}. ${rec.fix ? `${one(rec.fix)}; if it is not yours, file` : 'File'} it as a bug in desk with that line`,
    putOffNeed: `${rec.policy}: ${one(rec.why)}`,
    actions: [['done', done], ['not-now']],
    doneSays: `noted: ${done}; done records nothing.`,
    since: timeOf(rec.at) } };
}
// The item, in batch `r`, for the fallback readFallback gave.
export function codexFallbackItem(r, { at, subs, models }) {
  const done = 'the first review that runs on the models the row names drops this item; until one does, it stays';
  const swaps = Object.entries(subs).map(([from, to]) => `${one(to)} in place of ${one(from)}`);
  return { r, dir: standingDir(r), t: { key: `${CODEX_STOP}:model` }, item: { kind: CODEX_STOP, repoLevel: true,
    need: `${r.slug}'s reviews run Codex on ${andList(swaps)}, which their login does not serve. Reviews and merges go on. Set config §3b Codex review to a model the login's catalog lists (${models.map(one).join(', ')}), or to default`,
    putOffNeed: swaps.join('; '),
    actions: [['done', done], ['not-now']],
    doneSays: `noted: ${done}; done records nothing.`,
    since: timeOf(at) } };
}
// One login's item, in batch `r`, for what loginStop says stops it.
export function codexStopItem(r, login, stop) {
  const rm = `rm ${shellWord(stop.file)}`;
  const words = stop.kind === 'mismatch'
    ? { need: `codex ${login.name} is blocked (${one(stop.reason)}): desk could not match the model or provider a call on it reported to the one asked for, so it refuses every Codex call on that login, reviews' included, until you clear it. This is a desk fault, not a finding on any PR. Check the login's Codex settings, then run: ${rm}`,
      done: 'once the file is removed, the next read finds the login clear and drops this item; until then it stays' }
    : { need: `codex ${login.name} is held: its last calls, ${SLOW_STARTS} or more in a row, reported no model or provider as they started, so desk holds that login for ${SLOW_HOLD_MS / 60_000} minutes at a time and then tries one call. This is a desk fault, not a finding on any PR. A busy computer does this and it clears by itself; if it stays, check that codex starts in a terminal. To lift it now, run: ${rm}`,
      note: `${stop.count} calls in a row so far; the next is tried from ${clock(stop.until)}.`,
      done: 'the first call that reports its model drops this item; until one does, it stays' };
  return { r, dir: deskHome(), t: { key: `${CODEX_STOP}:${login.name}` }, item: { kind: CODEX_STOP, repoLevel: true,
    need: words.need, putOffNeed: `${stop.kind} since ${new Date(stop.at).toISOString()}`, ...(words.note ? { note: words.note } : {}),
    actions: [['done', words.done], ['not-now']],
    doneSays: `noted: ${words.done}; done records nothing.`,
    since: finite(stop.at) } };
}
