// Where new coding work goes while the Claude coding default is at its usage limit (DS-1724): the
// vendor fallback's setting (desk-env vendorFallback), each vendor of its order with the one
// subscription it would use (logins.mjs fallbackSubscription) and whether that one can take work now,
// and what the pass last did (fallback-state.mjs). desk-q view 6, desk-q-json and the Desk app read it.
//
// fallbackChain({ profile, subs, state, now }) ->
//   { on, order, problem, vendors: [{ vendor, label, usable, why, subscription }], state }
// `vendors` is in the order. A vendor is unusable, with `why`, when this computer has no subscription for
// it, its subscription cannot start work (an OpenCode Go row with no model or no key, a Codex login not
// signed in), its own usage reading is at a limit, or the pass's last run skipped it.
import { existsSync } from 'node:fs';
import * as E from './desk-env.mjs';
import * as L from './logins.mjs';
import { EMPTY, fallbackStatePath, readFallbackState } from './fallback-state.mjs';
import { goUsageBySubscription } from './go-usage.mjs';
import { codexReading } from './codex-usage.mjs';
import { resetText } from './usage-limit.mjs';

export const VENDOR_LABEL = Object.freeze({ go: L.KIND_LABEL[L.GO], codex: L.KIND_LABEL.codex });

// When a reading's windows at their limit lift, in epoch seconds: the latest such reset, or undefined
// with none at its limit (null where one is at its limit with no reset known).
function limitedUntil(reading) {
  const full = Object.values(reading ?? {}).filter((w) => w && typeof w === 'object' && w.limited);
  if (!full.length) return undefined;
  const at = full.map((w) => w.resetsAt).filter((s) => Number.isFinite(s));
  return at.length ? Math.max(...at) : null;
}
const atLimit = (until) => `it is at its usage limit${until ? ` until ${resetText(until)}` : ''}`;

// The usage readings desk already keeps, read here so a test can give its own.
const readings = {
  go: (sub, now) => goUsageBySubscription({ subs: [sub], now })[0]?.reading ?? null,
  codex: (sub, now) => codexReading(sub, now).until ?? undefined,
};

// Why `sub`, the vendor's subscription, cannot take new coding work now, or null.
function whyNot(vendor, sub, now, read) {
  if (!sub) return `no ${VENDOR_LABEL[vendor]} subscription on this computer`;
  if (vendor === 'go') {
    if (!sub.model) return `${L.subLabel(sub)} has no model chosen`;
    const k = L.readKey(sub.dir);
    if (k.why) return k.why;
    let until;
    try { until = limitedUntil(read.go(sub, now)); } catch { until = undefined; }
    return until === undefined ? null : atLimit(until);
  }
  if (!existsSync(L.codexAuthPath(sub))) return `${L.subLabel(sub)} is not signed in`;
  let until;
  try { until = read.codex(sub, now); } catch { until = undefined; }
  return until === undefined || (until != null && until * 1000 <= now) ? null : atLimit(until);
}

export function fallbackChain({ profile = E.vendorFallback(), subs = undefined, state = undefined, now = Date.now(), read = readings } = {}) {
  const s = subs ?? E.readSubs(L);
  const st = state ?? (() => { try { return readFallbackState(); } catch { return { ...EMPTY, skipped: [] }; } })();
  const vendors = profile.order.map((vendor) => {
    const sub = L.fallbackSubscription(s, vendor);
    const skipped = (st.skipped ?? []).find((x) => x?.vendor === vendor);
    const why = whyNot(vendor, sub, now, read) ?? (skipped?.why ? String(skipped.why) : null);
    return { vendor, label: VENDOR_LABEL[vendor], usable: !why, why, subscription: sub ? { n: sub.n, name: sub.name } : null };
  });
  return { on: profile.on, order: [...profile.order], problem: profile.problem ?? null, vendors, state: st };
}

// The pass writes its fallback state in each repo's state folder; a machine-wide reader (desk-q-json, the
// Desk app's server, which runs in no repo) takes the newest of the repos' `stateDirs`, else EMPTY.
export function newestFallbackState(stateDirs) {
  let best = null;
  for (const d of new Set(stateDirs.filter(Boolean))) {
    let s;
    try { s = readFallbackState(fallbackStatePath(d)); } catch { continue; }
    if (s.updated_at && (!best || Date.parse(s.updated_at) > Date.parse(best.updated_at))) best = s;
  }
  return best ?? { ...EMPTY, skipped: [] };
}
