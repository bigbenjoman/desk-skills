// Where new coding work goes while the Claude coding default is at its usage limit: the
// vendor fallback's setting (desk-env vendorFallback), each vendor of its order with the one
// subscription it would use (logins.mjs fallbackSubscription) and whether that one can take work now,
// and what the pass last did (fallback-state.mjs). desk-q view 6, desk-q-json and the Desk app read it.
//
// fallbackChain({ profile, subs, state, now }) ->
//   { on, order, problem, vendors: [{ vendor, label, usable, why, checked, subscription }], state }
// `checked` is false only for a Codex login no recent pass has looked at: usable false, why
// 'checking sign-in'.
// `vendors` is in the order. A vendor is unusable, with `why`, when this computer has no subscription for
// it, the pass would skip it (pass/limit-chain.mjs vendorSkip, on what can be read without a network
// call), or the pass's last run skipped it.
import { existsSync } from 'node:fs';
import * as E from './desk-env.mjs';
import * as L from './logins.mjs';
import { EMPTY, fallbackStatePath, readFallbackState } from './fallback-state.mjs';
import { goFullWindow, goStartWhy, goUsageBySubscription, subscriptionLimit } from './go-usage.mjs';
import { codexReading } from './codex-usage.mjs';
import { vendorSkip } from './pass/limit-chain.mjs';
import { DEFAULT_PASS_INTERVAL_S } from './installed.mjs';

export const VENDOR_LABEL = Object.freeze({ go: L.KIND_LABEL[L.GO], codex: L.KIND_LABEL.codex });

// What the snapshot reads of each vendor's subscription, from files alone: it starts no process. A Go
// row's gate as the pass's start gate (go-usage.mjs goStartGate) gives it, its key read from its file
// rather than checked with OpenCode, and a model whose allowance cannot be read held too, as the worker
// refuses it (worker-endpoint.mjs subscriptionAccount); a Codex login's own limit. Read here so a test
// can give its own.
const readings = {
  go: (sub, now) => goUsageBySubscription({ subs: [sub], now })[0]?.reading ?? null,
  goLimit: (sub) => subscriptionLimit(sub),
  codex: (sub, now) => codexReading(sub, now).until ?? undefined,
};
// A Codex login's sign-in is the pass's to check (`codex login status`, pass/limit-chain-run.mjs), and
// it records a login it skipped in the fallback state. So with no auth.json the login is signed out;
// with one, it counts as checked while the pass's state is recent (within RECENT_PASSES passes) and does
// not skip it, and is not checked yet otherwise.
const RECENT_PASSES = 2;
function goGate(sub, now, read) {
  const k = L.readKey(sub.dir);
  if (k.why) return { why: `no key desk can use: ${k.why}`, kind: 'key', resetsAt: null };
  let limit;
  try { limit = read.goLimit(sub); } catch (e) { limit = { why: e.message }; }
  if (limit?.why) return { why: `no readable allowance (${limit.why})`, kind: 'key', resetsAt: null };
  let reading;
  try { reading = read.go(sub, now); } catch (e) { return { why: `no readable usage (${e.message})`, kind: 'key', resetsAt: null }; }
  if (!reading) return { why: null, kind: null, resetsAt: null };
  const why = goStartWhy(reading, now);
  const full = goFullWindow(reading, now);
  return { why, kind: why ? 'limit' : null, resetsAt: full ? reading[full].resetsAt : null };
}
function codexState(sub, now, read, st) {
  if (!existsSync(L.codexAuthPath(sub))) return { unusable: 'is signed out', until: null };
  let until;
  try { until = read.codex(sub, now); } catch { until = undefined; }
  if (until && until * 1000 > now) return { unusable: null, until };
  const at = Date.parse(st.updated_at ?? '');
  if (!Number.isFinite(at) || now - at > RECENT_PASSES * DEFAULT_PASS_INTERVAL_S * 1000) return { pending: true };
  return { unusable: null, until: until ?? null };
}

export function fallbackChain({ profile = E.vendorFallback(), subs = undefined, state = undefined, now = Date.now(), read = readings } = {}) {
  const s = subs ?? E.readSubs(L);
  const st = state ?? (() => { try { return readFallbackState(); } catch { return { ...EMPTY, skipped: [] }; } })();
  const vendors = profile.order.map((vendor) => {
    const sub = L.fallbackSubscription(s, vendor);
    const skipped = (st.skipped ?? []).find((x) => x?.vendor === vendor);
    const r = { ...readings, ...read };
    const subscription = sub ? { n: sub.n, name: sub.name } : null;
    const before = vendorSkip(vendor, sub, { now });
    const codex = !before && vendor === 'codex' && !skipped ? codexState(sub, now, r, st) : null;
    // A Codex login no recent pass has looked at is neither usable nor skipped: not checked.
    if (codex?.pending) return { vendor, label: VENDOR_LABEL[vendor], usable: false, why: 'checking sign-in', checked: false, subscription };
    const own = before ?? vendorSkip(vendor, sub, vendor === 'go' ? { gate: goGate(sub, now, r), now } : { codex, now });
    const why = own?.why ?? (skipped?.why ? String(skipped.why) : null);
    return { vendor, label: VENDOR_LABEL[vendor], usable: !why, why, checked: true, subscription };
  });
  return { on: profile.on, order: [...profile.order], problem: profile.problem ?? null, vendors, state: st };
}

// The pass writes its fallback state in each repo's state folder; a machine-wide reader (desk-q-json, the
// Desk app's server, which runs in no repo) takes the newest of the repos' `stateDirs` that is sending
// work along the order or holding for it, else the newest, else EMPTY: a batch the chain does not apply
// to records nothing active, and must not hide one that is.
export function newestFallbackState(stateDirs) {
  const all = [];
  for (const d of new Set(stateDirs.filter(Boolean))) {
    try { const s = readFallbackState(fallbackStatePath(d)); if (s.updated_at) all.push(s); } catch { /* unread: skipped */ }
  }
  const newest = (xs) => xs.reduce((a, b) => (!a || Date.parse(b.updated_at) > Date.parse(a.updated_at) ? b : a), null);
  return newest(all.filter((s) => s.active || s.hold)) ?? newest(all) ?? { ...EMPTY, skipped: [] };
}
