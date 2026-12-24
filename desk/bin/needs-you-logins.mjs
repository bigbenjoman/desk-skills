// The needs-you items for the machine's logins: a browser profile's GitHub sign-in that fails
// (signinItems), a Claude login yet to trust repos' checkouts (trustItems), and the subscriptions with
// no owner while an owner rule is set (loginOwnerItems). needs-you.mjs lists, counts and answers each.
import { resolve } from 'node:path';
import { deskHome, subscriptionsPath, untrustedByLogin } from './desk-env.mjs';
import { andList, timeOf } from './desk-q-model.mjs';
import { sessionFile } from './find-playwright.mjs';
import { browserSignins } from './health.mjs';
import { OWNER_COMMAND, ownerRule, unowned, unownedName } from './login-owners.mjs';
import { readSubscriptions, repoSubscription, untrustedRepos } from './logins.mjs';
import { one, readable } from './needs-you-shared.mjs';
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
  since: null } });
