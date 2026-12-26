// Where new coding work goes while the Claude coding default is at its usage limit: the
// vendor fallback's setting (desk-env vendorFallback), each vendor of its order with the one
// subscription it would use (logins.mjs fallbackSubscription) and whether that one can take work now,
// and what the pass last did (fallback-state.mjs). desk-q view 6, desk-q-json and the Desk app read it.
//
// fallbackChain({ profile, subs, state, now }) ->
//   { on, order, problem, vendors: [{ vendor, label, usable, why, checked, subscription }], unused, state }
// `unused` is each vendor not in the order, [{ vendor, label, subscription }], its subscription picked as
// the order's are, so the Desk app names the row an unticked vendor would use.
// `checked` is false only for a Codex login no recent pass's walk reached: its `usable` is what the
// files show, and `why` its reason, or NOT_CHECKED where the files show none.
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
import { FALLBACK_VENDORS, isEndpointVendor, vendorKind } from './machine.mjs';
import { DEFAULT_PASS_INTERVAL_S } from './installed.mjs';

// Each vendor desk falls back to (machine.mjs FALLBACK_VENDORS) by its kind's label.
export const VENDOR_LABEL = Object.freeze(Object.fromEntries(FALLBACK_VENDORS.map((v) => [v, L.KIND_LABEL[vendorKind(v)]])));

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
// only when it walks the order to Codex: a walk that reached it either skipped it (state.skipped, with
// why) or chose it (state.active). Only such a state, within RECENT_PASSES passes, makes the entry
// `checked`. Otherwise the entry says what the files show (no auth.json: signed out; else usable unless
// at its own limit), with `checked: false` and NOT_CHECKED as its note.
const RECENT_PASSES = 2;
export const NOT_CHECKED = 'not checked yet: desk checks Codex sign-in when Claude is full';
const recent = (st, now) => { const at = Date.parse(st?.updated_at ?? ''); return Number.isFinite(at) && now - at <= RECENT_PASSES * DEFAULT_PASS_INTERVAL_S * 1000; };
function goGate(sub, now, read) {
  const k = L.readKey(sub.dir);
  if (k.why) return { why: `no key desk can use: ${k.why}`, kind: 'key', resetsAt: null };
  // Another endpoint provider has no windows desk reads: this snapshot reads files only, so its key file
  // is all it judges here. The pass's own walk (goStartGate) also holds a Token Pass row on its credit.
  if (sub.tool !== L.GO) return { why: null, kind: null, resetsAt: null };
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
function codexState(sub, now, read) {
  if (!existsSync(L.codexAuthPath(sub))) return { unusable: 'is signed out', until: null };
  let until;
  try { until = read.codex(sub, now); } catch { until = undefined; }
  return { unusable: null, until: until ?? null };
}

// The subscription a vendor's work would use, and how the chain names it ({ n, name } or null).
function pick(subs, vendor) {
  const sub = L.fallbackSubscription(subs, vendor);
  return { sub, subscription: sub ? { n: sub.n, name: sub.name } : null };
}

// `config` is a repo's parsed config, given only by a reader in that repo; the machine-wide readers give
// none, so their Go entry shows the row skip the pass recorded rather than one repo's row.
export function fallbackChain({ profile = E.vendorFallback(), subs = undefined, state = undefined, now = Date.now(), read = readings, config = null, goChecks = new Map() } = {}) {
  const goConfig = config?.exists ? config : null;
  const s = subs ?? E.readSubs(L);
  const st = state ?? (() => { try { return readFallbackState(); } catch { return { ...EMPTY, skipped: [] }; } })();
  const vendors = profile.order.map((vendor) => {
    const { sub, subscription } = pick(s, vendor);
    const skipped = (st.skipped ?? []).find((x) => x?.vendor === vendor);
    const live = vendor === 'go' && sub ? goChecks.get(sub.dir) : null;
    const r = { ...readings, ...read, ...(live ? { go: (s, at) => goUsageBySubscription({ subs: [s], checks: { [s.name]: live }, now: at })[0]?.reading } : {}) };
    const before = vendorSkip(vendor, sub, { goConfig, now });
    if (vendor === 'codex' && !before) {
      const walked = recent(st, now) && (!!skipped || st.active === 'codex');
      if (walked && skipped) return { vendor, label: VENDOR_LABEL[vendor], usable: false, why: String(skipped.why ?? ''), checked: true, subscription };
      const own = vendorSkip(vendor, sub, { codex: codexState(sub, now, r), now });
      if (walked) return { vendor, label: VENDOR_LABEL[vendor], usable: !own, why: own?.why ?? null, checked: true, subscription };
      return { vendor, label: VENDOR_LABEL[vendor], usable: !own, why: own?.why ?? NOT_CHECKED, checked: false, subscription };
    }
    const endpoint = isEndpointVendor(vendor);
    const rowSkip = endpoint && !goConfig && skipped?.kind === 'config' && skipped.why ? { why: String(skipped.why) } : null;
    const own = before ?? rowSkip ?? (endpoint ? vendorSkip(vendor, sub, { gate: goGate(sub, now, r), goConfig, now }) : null);
    const why = own?.why ?? (live?.state === 'accepted' && live.usage ? null : skipped?.why ? String(skipped.why) : null);
    return { vendor, label: VENDOR_LABEL[vendor], usable: !why, why, checked: true, subscription };
  });
  const unused = Object.keys(VENDOR_LABEL).filter((v) => !profile.order.includes(v))
    .map((vendor) => ({ vendor, label: VENDOR_LABEL[vendor], subscription: pick(s, vendor).subscription }));
  return { on: profile.on, order: [...profile.order], problem: profile.problem ?? null, vendors, unused, state: st };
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
