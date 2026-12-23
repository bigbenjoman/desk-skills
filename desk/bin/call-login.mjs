// The Claude login a pass's own model call runs on: the decider, triage and its lane challenge, epic
// planning's headless calls, and the finders' and follow-steps' model calls. Each runs on the login the
// repo's new workers start on: its subscription (desk-env.mjs thisRepoSubscription). Never on another
// Claude login for its room: at its limit the call waits for that login's reset.
//
// With no subscriptions file and the repo following the default, or the subscription the caller's own
// login, the call keeps the caller's environment. At the subscription's usage limit (a batch of this
// repo holds on it) the decider waits for the next one; triage and epic planning still run on it. With
// the subscription naming an account no login here is signed in to, there is no login to run on: no
// call runs (`refuse` says why), and none falls back to the caller's login.
import { claudeHold } from './worker-policy.mjs';
import { readQueue } from './batch-state.mjs';
import { listBatches } from './batches.mjs';
import { loginOf } from './claude-logins.mjs';
import {
  queueFile,
  repoRoot,
  subscriptionsPath,
  thisRepoSubscription,
} from './desk-env.mjs';
import {
  claudeDefaultSubscription,
  loginEnv,
  readSubscriptions,
  repoSubscription,
} from './logins.mjs';
import {
  limitName,
  resetText,
} from './usage-limit.mjs';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The first usage limit among `queues` (queue objects) holding work on `login` whose reset has not
// passed at `now`, or null. A pass records a hold only for a limit on the repo's subscription, its
// login in `login_dir` (none: the pass's own, `own`), and keeps it until a probe finds the limit lifted.
// A hold on another login, left from before a repo's row changed, holds nothing, as pass.mjs reads it.
export function holdOn(queues, login, own, now) {
  for (const q of queues) {
    const h = q?.usage_hold;
    if (!h || (h.login_dir === undefined ? own : loginOf(h.login_dir)).dir !== login.dir) continue;
    if (h.resets_at == null || now < h.resets_at * 1000) return h;
  }
  return null;
}

// This repo's queues: the batch the environment pins, then the rest of its batches. A queue that cannot
// be read is null.
function repoQueues() {
  const batches = [];
  try { batches.push({ queue: queueFile() }); } catch { /* no pinned batch */ }
  try { batches.push(...listBatches().filter((b) => !batches.some((p) => resolve(p.queue) === resolve(b.queue)))); } catch { /* outside a repo there are none */ }
  return batches.map((b) => { try { return readQueue(b.queue); } catch { return null; } });
}

// The repo's subscription, or this computer's default where this repo's config cannot be read. A repo
// that codes on an OpenCode Go or Codex subscription has no Claude login of its own, so its calls, which
// run on Claude, take the Claude default.
function subscriptionOf(subs, env) {
  let sub;
  try { sub = thisRepoSubscription({ repoSubscription }, subs, env); } catch { sub = repoSubscription(subs, { value: env.DESK_SUBSCRIPTION, source: 'DESK_SUBSCRIPTION' }); }
  return sub.go || sub.codex ? claudeDefaultSubscription(subs) : sub;
}

// -> { sub, keeps }: the repo's subscription, and whether its new work keeps the caller's own login (no
// subscriptions file, and the repo following the default).
function repoWork(env) {
  const subs = readSubscriptions(subscriptionsPath());
  const sub = subscriptionOf(subs, env);
  return { sub, keeps: !subs.exists && sub.source === 'default' };
}

// The usage limit holding queue `q`'s batch on the login this repo's new work starts on (holdOn), or
// null: a hold naming another login, left from before the subscription changed, holds nothing.
export function batchHold(q, { env = process.env, now = Date.now() } = {}) {
  const { sub, keeps } = repoWork(env);
  const own = loginOf(env.CLAUDE_CONFIG_DIR);
  const login = keeps ? own : sub.login;
  return login ? holdOn([q], login, own, now) : null;
}

// -> { login, env, wait, refuse }: the login new work starts on (null when the call keeps the caller's
// environment), the environment the call runs in, why the decider waits (null when it starts), and why
// no call may run at all (null unless the subscription has no login here).
export function callLogin({ env = process.env, now = Date.now(), fixed = false } = {}) {
  const refuse = fixed ? null : claudeHold();
  if (fixed) {
    const subs = readSubscriptions(subscriptionsPath());
    const selected = thisRepoSubscription({ repoSubscription }, subs, {});
    if (selected.go || selected.codex || subs.errors.length) return { login: null, env, wait: claudeHold(), refuse: claudeHold() };
  }
  const { sub, keeps } = repoWork(fixed ? { ...env, DESK_SUBSCRIPTION: undefined } : env);
  if (keeps) return { login: null, env, wait: refuse, refuse };
  if (!sub.login) {
    const why = `the repo's subscription, ${sub.email}, is not signed in to any login here`;
    return { login: null, env, wait: why, refuse: why };
  }
  const own = loginOf(env.CLAUDE_CONFIG_DIR);
  const login = sub.login;
  const hold = holdOn(repoQueues(), login, own, now);
  const wait = hold ? `the repo's subscription, ${login.name}, is held on ${limitName(hold.type)}${hold.resets_at != null ? ` until ${resetText(hold.resets_at)}` : ''}` : null;
  if (refuse) return { login: null, env, wait: wait ?? refuse, refuse };
  if (login.dir === own.dir) return { login: null, env, wait, refuse: null };
  return { login, env: loginEnv(login, env), wait, refuse: null };
}

// For a call a usage limit stopped on the login of `env`: the login it ran on, as one clause. The call
// waits for that login's reset, never moving to another Claude login.
export function limitNote({ env = process.env } = {}) {
  return `on login ${loginOf(env.CLAUDE_CONFIG_DIR).name}`;
}

// ---- CLI ---------------------------------------------------------------------------------------
//   dir    for a shell caller: `keep` (run as the caller is), `default` (unset CLAUDE_CONFIG_DIR),
//          the config folder to point it at, or `none: <why>` when no call may run
const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  if (process.argv[2] !== 'dir') {
    console.error('usage: call-login.mjs dir');
    process.exit(2);
  }
  const c = callLogin({ fixed: process.argv[3] === '--fixed' });
  console.log(c.refuse ? `none: ${c.refuse}` : !c.login ? 'keep' : c.login.configDir ?? 'default');
}
