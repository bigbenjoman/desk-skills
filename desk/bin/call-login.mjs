// The Claude login a pass's own model call runs on: the decider, triage and its lane challenge, epic
// planning's headless calls, and the finders' and follow-steps' model calls. Each runs on the login the
// repo's new workers start on: its subscription (desk-env.mjs thisRepoSubscription), or, for a repo
// following the default, the fallback login while the fallback rule has moved new work there
// (fallback-login.mjs, newWorkLogin below). Never on another login for its room.
//
// With no subscriptions file and the repo following the default, or the subscription the caller's own
// login, the call keeps the caller's environment. At the subscription's usage limit (a batch of this
// repo holds on it) the decider waits for the next one; triage and epic planning still run on it. With
// the subscription naming an account no login here is signed in to, there is no login to run on: no
// call runs (`refuse` says why), and none falls back to the caller's login.
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fallbackAt, queueFile, subscriptionsPath, thisRepoSubscription } from './desk-env.mjs';
import { readQueue } from './batch-state.mjs';
import { listBatches } from './batches.mjs';
import { loginOf } from './claude-logins.mjs';
import { checkLogin, loginEnv, readSubscriptions, repoSubscription } from './logins.mjs';
import { limitName, resetText } from './usage-limit.mjs';
import { defaultFull, fallbackPast } from './fallback-login.mjs';
import { newestReading, usageDir, usagePace } from './usage-pace.mjs';
import { loginProbeLog } from './usage-probe.mjs';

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

// The switch to fallback login `fb` a pass of this repo recorded (a queue's login_fallback, written by
// fallback-login.mjs fallbackCall) whose limit has not reset at `now`, or null. A pass clears it once
// the default has room again, so while it stands the repo's new workers start on the fallback.
export function switchOn(queues, fb, now) {
  for (const q of queues) {
    const r = q?.login_fallback;
    if (r?.login === fb.name && !(r.resets_at != null && now >= r.resets_at * 1000)) return r;
  }
  return null;
}

// Where the repo's new workers start, as pass.mjs decides it (fallback-login.mjs): `sub`'s login, or
// its fallback login while new work runs there. Read only: no probe runs and nothing is recorded.
// A switch a pass recorded stands (switchOn). With none, the default is full (defaultFull) when a
// limit holds it (`limit`, one just met on it, or a queue's usage_hold) or its newest reading is past
// config §3b "Switch to the fallback login at %" or its pacing headroom; then the fallback takes the
// work unless it is signed out, signed in to another account than its own or to the default's, or
// itself past the switch share (pass.mjs fallbackUsable).
//   -> { login, fallback: true when it is the fallback, why: why the fallback, or why not, or null }
export function newWorkLogin(sub, { queues = [], own, limit = null, now = Date.now(), check = checkLogin } = {}) {
  const def = sub.login;
  const fb = sub.source === 'default' && def ? sub.fallback ?? null : null;
  if (!fb || fb.dir === def.dir) return { login: def, fallback: false, why: null };
  const rec = switchOn(queues, fb, now);
  if (rec) return { login: fb, fallback: true, why: `default login ${def.name} is ${rec.why ?? 'full'}` };
  let at = 100;
  try { at = fallbackAt().pct; } catch { /* unread: the window full */ }
  const held = limit && limit.login?.dir === def.dir ? { type: limit.type ?? 'unknown', resetsAt: limit.resetsAt ?? null } : null;
  const stored = held ? null : holdOn(queues, def, own, now);
  const hold = held ?? (stored ? { type: stored.type ?? 'unknown', resetsAt: stored.resets_at ?? null } : null);
  const reading = newestReading({ files: [loginProbeLog(usageDir(), def)], login: def, now });
  let pace = null;
  try { pace = usagePace({ usage: reading.seven_day, now }); } catch { /* unread: no pacing */ }
  const full = defaultFull({ hold, reading, pace, at, now });
  if (!full.full) return { login: def, fallback: false, why: null };
  const c = check(fb);
  const live = c.state === 'signed in' ? c.email?.toLowerCase() ?? null : null;
  const defLive = def.account ?? (() => { const d = check(def); return d.state === 'signed in' ? d.email?.toLowerCase() ?? null : null; })();
  const no = c.state === 'signed out' ? 'is signed out'
    : fb.account && live && live !== fb.account ? `is signed in to ${live} instead of ${fb.account}`
      : live && live === defLive ? `is signed in to ${live}, the default's own account, so it shares the default's limits`
        : fallbackPast({ reading: newestReading({ files: [loginProbeLog(usageDir(), fb)], login: fb, now }), at, now });
  return no ? { login: def, fallback: false, why: `default login ${def.name} is ${full.why}, and fallback login ${fb.name} ${no}` }
    : { login: fb, fallback: true, why: `default login ${def.name} is ${full.why}` };
}

// The repo's subscription, or this computer's default where this repo's config cannot be read.
function subscriptionOf(subs, env) {
  try { return thisRepoSubscription({ repoSubscription }, subs, env); } catch { return repoSubscription(subs, { value: env.DESK_SUBSCRIPTION, source: 'DESK_SUBSCRIPTION' }); }
}

// -> { login, env, wait, refuse, pick }: the login new work starts on (newWorkLogin; null when the call
// keeps the caller's environment), the environment the call runs in, why the decider waits (null when
// it starts), why no call may run at all (null unless the subscription has no login here), and
// newWorkLogin's answer (null where no subscription is read). `limit` is a usage limit just met,
// { login, type, resetsAt }, read as holding that login.
export function callLogin({ env = process.env, now = Date.now(), limit = null, check = checkLogin } = {}) {
  const subs = readSubscriptions(subscriptionsPath());
  const sub = subscriptionOf(subs, env);
  if (!subs.exists && sub.source === 'default') return { login: null, env, wait: null, refuse: null, pick: null };
  if (!sub.login) {
    const why = `the repo's subscription, ${sub.email}, is not signed in to any login here`;
    return { login: null, env, wait: why, refuse: why, pick: null };
  }
  const own = loginOf(env.CLAUDE_CONFIG_DIR);
  const queues = repoQueues();
  const pick = newWorkLogin(sub, { queues, own, limit, now, check });
  const login = pick.login;
  const hold = holdOn(queues, login, own, now);
  const whose = pick.fallback ? `the fallback login new work runs on, ${login.name},` : `the repo's subscription, ${login.name},`;
  const wait = hold ? `${whose} is held on ${limitName(hold.type)}${hold.resets_at != null ? ` until ${resetText(hold.resets_at)}` : ''}` : null;
  if (login.dir === own.dir) return { login: null, env, wait, refuse: null, pick };
  return { login, env: loginEnv(login, env), wait, refuse: null, pick };
}

// For a call a usage limit stopped on the login of `env` (`type`, `resetsAt`): the login it ran on and
// the one the fallback rule picks now that limit holds it, as one clause.
export function limitNote({ env = process.env, type = 'unknown', resetsAt = null, now = Date.now(), check = checkLogin } = {}) {
  const ran = loginOf(env.CLAUDE_CONFIG_DIR);
  let c;
  try { c = callLogin({ env, now, limit: { login: ran, type, resetsAt }, check }); } catch { c = null; }
  const pick = c?.pick ?? null;
  if (!pick) return `on login ${ran.name}`;
  if (pick.login.dir === ran.dir) return `on login ${ran.name}, the login the fallback rule picks${pick.why ? ` (${pick.why})` : ''}`;
  return `on login ${ran.name}; the fallback rule now picks ${pick.fallback ? 'fallback ' : ''}login ${pick.login.name}${pick.why ? `, as ${pick.why}` : ''}`;
}

// ---- CLI ---------------------------------------------------------------------------------------
//   dir    for a shell caller: `keep` (run as the caller is), `default` (unset CLAUDE_CONFIG_DIR),
//          the config folder to point it at, or `none: <why>` when no call may run
//   limit-note <type> [resetsAt]   limitNote's clause for a call this shell's login stopped at a limit
const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  if (process.argv[2] === 'limit-note') {
    const r = Number(process.argv[4]);
    console.log(limitNote({ type: process.argv[3] || 'unknown', resetsAt: Number.isFinite(r) && r > 0 ? r : null }));
    process.exit(0);
  }
  if (process.argv[2] !== 'dir') {
    console.error('usage: call-login.mjs dir | limit-note <type> [resetsAt]');
    process.exit(2);
  }
  const c = callLogin();
  console.log(c.refuse ? `none: ${c.refuse}` : !c.login ? 'keep' : c.login.configDir ?? 'default');
}
