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
import { readQueue } from './batch-state.mjs';
import { listBatches } from './batches.mjs';
import { loginOf } from './claude-logins.mjs';
import {
  fallbackAt,
  machineValue,
  queueFile,
  repoRoot,
  subscriptionsPath,
  thisRepoSubscription,
} from './desk-env.mjs';
import {
  defaultFull,
  fallbackUnusable,
  limitSwitch,
  liveEmail,
  pacedFor,
  switchAtFor,
} from './fallback-login.mjs';
import {
  checkLogin,
  claudeDefaultSubscription,
  loginEnv,
  readSubscriptions,
  repoSubscription,
  untrustedRepos,
} from './logins.mjs';
import { FULL_UNTIL_KEY } from './machine.mjs';
import {
  limitName,
  resetText,
} from './usage-limit.mjs';
import {
  newestReading,
  usageDir,
  usagePace,
} from './usage-pace.mjs';
import { loginProbeLog } from './usage-probe.mjs';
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

// The switch to fallback login `fb` a pass of this repo recorded (a queue's login_fallback, written by
// fallback-login.mjs fallbackCall) that still stands at `now`, or null: one whose limit resets later,
// or one for a limit whose reset was unread, which the pass holds until a probe finds it lifted
// (pass.mjs FALLBACK). A pacing switch (type 'pace', no reset time) stands for nothing here: the pass
// clears it only on the batch it runs, so one may be left on an idle batch, and newWorkLogin judges
// the default's pacing afresh instead.
export function switchOn(queues, fb, now) {
  for (const q of queues) {
    const r = q?.login_fallback;
    if (r?.login !== fb.name) continue;
    if (r.resets_at != null ? now < r.resets_at * 1000 : !!r.type && r.type !== 'pace') return r;
  }
  return null;
}

// Where the repo's new workers start, as pass.mjs decides it (fallback-login.mjs): `sub`'s login, or
// its fallback login while new work runs there. Read only: no probe runs and nothing is recorded.
// A switch a pass recorded (switchOn) holds the default full, and the fallback is still judged, as the
// pass judges it each time. With none, the default is full (defaultFull) when a
// limit holds it (`limit`, one just met on it, or a queue's usage_hold) or its newest reading is past
// config §3b "Switch to the fallback login at %" or its pacing headroom; then the fallback takes the
// work unless fallback-login.mjs fallbackUnusable, the rule pass.mjs fallbackUsable reads too, says it
// cannot: the first-run prompts it reads for this repo's checkout (repoRoot), where one is configured.
//   -> { login, fallback: true when it is the fallback, why: why the fallback, or why not, or null }
export function newWorkLogin(sub, { queues = [], own, limit = null, now = Date.now() } = {}) {
  const def = sub.login;
  const fb = sub.source === 'default' && def ? sub.fallback ?? null : null;
  if (!fb || fb.dir === def.dir) return { login: def, fallback: false, why: null };
  let sw = { pct: 100, fullUntil: null };
  try { sw = switchAtFor(fallbackAt(), def, machineValue(FULL_UNTIL_KEY), now); } catch { /* unread: the window full */ }
  const at = sw.pct;
  // A recorded switch holds the default full until its limit resets, as the pass reads it; one made at
  // the switch share holds nothing, the share judged afresh. The fallback is still judged afresh below,
  // so one now past the switch share itself takes no new work.
  const rec = ((r) => (limitSwitch(r) ? r : null))(switchOn(queues, fb, now));
  let full;
  if (rec) full = { full: true, why: rec.why ?? 'full', limit: { type: rec.type ?? 'unknown', resetsAt: rec.resets_at ?? null } };
  else {
    const held = limit && limit.login?.dir === def.dir ? { type: limit.type ?? 'unknown', resetsAt: limit.resetsAt ?? null } : null;
    const stored = held ? null : holdOn(queues, def, own, now);
    const hold = held ?? (stored ? { type: stored.type ?? 'unknown', resetsAt: stored.resets_at ?? null } : null);
    const reading = newestReading({ files: [loginProbeLog(usageDir(), def)], login: def, now });
    let pace = null;
    try { pace = pacedFor(usagePace({ usage: reading.seven_day, now }), sw); } catch { /* unread: no pacing */ }
    full = defaultFull({ hold, reading, pace, at, now });
  }
  if (!full.full) return { login: def, fallback: false, why: null };
  const no = fallbackUnusable({ fallback: fb, check: checkLogin(fb), full, at, now,
    defEmail: () => def.account ?? liveEmail(checkLogin(def)),
    untrusted: () => { try { return untrustedRepos(fb, [{ checkout: repoRoot() }])[0] ?? null; } catch { return null; } },
    reading: () => newestReading({ files: [loginProbeLog(usageDir(), fb)], login: fb, now }) });
  return no ? { login: def, fallback: false, why: `default login ${def.name} is ${full.why}, and fallback login ${fb.name} ${no}` }
    : { login: fb, fallback: true, why: `default login ${def.name} is ${full.why}` };
}

// The repo's subscription, or this computer's default where this repo's config cannot be read. A repo
// that codes on an OpenCode Go or Codex subscription has no Claude login of its own, so its calls, which
// run on Claude, take the Claude default.
function subscriptionOf(subs, env) {
  let sub;
  try { sub = thisRepoSubscription({ repoSubscription }, subs, env); } catch { sub = repoSubscription(subs, { value: env.DESK_SUBSCRIPTION, source: 'DESK_SUBSCRIPTION' }); }
  return sub.go || sub.codex ? claudeDefaultSubscription(subs) : sub;
}

// -> { login, env, wait, refuse, pick }: the login new work starts on (newWorkLogin; null when the call
// keeps the caller's environment), the environment the call runs in, why the decider waits (null when
// it starts), why no call may run at all (null unless the subscription has no login here), and
// newWorkLogin's answer (null where no subscription is read). `limit` is a usage limit just met,
// { login, type, resetsAt }, read as holding that login.
export function callLogin({ env = process.env, now = Date.now(), limit = null } = {}) {
  const subs = readSubscriptions(subscriptionsPath());
  const sub = subscriptionOf(subs, env);
  if (!subs.exists && sub.source === 'default') return { login: null, env, wait: null, refuse: null, pick: null };
  if (!sub.login) {
    const why = `the repo's subscription, ${sub.email}, is not signed in to any login here`;
    return { login: null, env, wait: why, refuse: why, pick: null };
  }
  const own = loginOf(env.CLAUDE_CONFIG_DIR);
  const queues = repoQueues();
  const pick = newWorkLogin(sub, { queues, own, limit, now });
  const login = pick.login;
  const hold = holdOn(queues, login, own, now);
  const whose = pick.fallback ? `the fallback login new work runs on, ${login.name},` : `the repo's subscription, ${login.name},`;
  const wait = hold ? `${whose} is held on ${limitName(hold.type)}${hold.resets_at != null ? ` until ${resetText(hold.resets_at)}` : ''}` : null;
  if (login.dir === own.dir) return { login: null, env, wait, refuse: null, pick };
  return { login, env: loginEnv(login, env), wait, refuse: null, pick };
}

// For a call a usage limit stopped on the login of `env` (`type`, `resetsAt`): the login it ran on and
// the one the fallback rule picks now that limit holds it, as one clause.
export function limitNote({ env = process.env, type = 'unknown', resetsAt = null, now = Date.now() } = {}) {
  const ran = loginOf(env.CLAUDE_CONFIG_DIR);
  let c;
  try { c = callLogin({ env, now, limit: { login: ran, type, resetsAt } }); } catch { c = null; }
  const pick = c?.pick ?? null;
  if (!pick) return `on login ${ran.name}`;
  if (pick.login.dir === ran.dir) return `on login ${ran.name}, the login the fallback rule picks${pick.why ? ` (${pick.why})` : ''}`;
  return `on login ${ran.name}; the fallback rule now picks ${pick.fallback ? 'fallback ' : ''}login ${pick.login.name}${pick.why ? `, as ${pick.why}` : ''}`;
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
  const c = callLogin();
  console.log(c.refuse ? `none: ${c.refuse}` : !c.login ? 'keep' : c.login.configDir ?? 'default');
}
