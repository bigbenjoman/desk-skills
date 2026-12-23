// needs-you's items about the machine's Claude logins, for needs-you.mjs: a login yet to trust repos'
// checkouts (trustItems), and the subscriptions with no owner while an owner rule is set
// (loginOwnerItems). needs-you.mjs exports each builder as its own.
import {
  subscriptionsPath,
  untrustedByLogin,
} from './desk-env.mjs';
import {
  OWNER_COMMAND,
  ownerRule,
  unowned,
  unownedName,
} from './login-owners.mjs';
import {
  readSubscriptions,
  repoSubscription,
  untrustedRepos,
} from './logins.mjs';
import { andList } from './needs-you-contract.mjs';

// ---- a Claude login yet to trust repos' checkouts (desk-env untrustedByLogin): one item a login -------
// A cloud start on a login that has not answered a checkout's first-run prompts waits on them, so the
// pass runs those repos' cloud-eligible tickets on this computer instead. One item for the login names
// every repo it has still to trust, with the command for each. It is listed in a batch of its first
// repo, else the first; done records nothing: the first read that finds them all answered drops it.
export const TRUST = 'login-trust';
export function trustItems(batches, only = null) {
  const live = batches.filter((x) => !x.error && x.q);
  if (!live.length) return [];
  let untrusted;
  try { untrusted = untrustedByLogin({ repoSubscription, untrustedRepos }, readSubscriptions(subscriptionsPath())); } catch { return []; }
  return untrusted.flatMap(({ login, repos }) => {
    const mine = (b) => repos.some((x) => x.slug === b.slug);
    if (only && !only.some(mine)) return [];
    return [trustItem(live.find(mine) ?? live[0], login, repos)];
  });
}
// One login's item, in batch `r`, for the repos untrustedByLogin names (each { slug, fix }).
export const trustItem = (r, login, repos) => ({ r, dir: r.stateDir, t: { key: `${TRUST}:${login.name}` }, item: { kind: TRUST, repoLevel: true,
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
