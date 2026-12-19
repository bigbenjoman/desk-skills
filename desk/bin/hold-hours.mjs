// What the local Trends page shows beside cost per ticket, for the tickets that shipped (merged) in the
// last WINDOW_DAYS: each one's hours held by a usage cause, the person's minutes per park and per
// escape, and the Codex and OpenCode Go allowance each used. These stay on this computer: only the local
// Levers writers render them (tests/test_levers_page.mjs holds any render meant for sharing to leaving them out).
//
//   hold hours   each shipped ticket's stuck intervals (stuck-time.mjs) under the five usage causes the
//                pass records (USAGE_CAUSES), from its admission to its merge, overlapping intervals of
//                one cause counted once; `usage`, recorded before the causes were split, on a row of its own
//   park         an ask (ask-ledger.mjs) the person answered: its first presentation, else its raising,
//                to its answer
//   escape       a step a session handed the person about the ticket (needs-you.mjs ask, asks.json, its
//                `until` naming it) that the person answered: its asking to its answer
//   allowance    each Codex or OpenCode Go subscription's 7-day reading on the usage ledger's lines
//                (usage-ledger.mjs), as the rise since that subscription's previous line, counted to the
//                line's ticket; a fall is a reset, the new reading being the use. A subscription's first
//                line has nothing to rise from, so its ticket's use of it is unknown, never 0.
// A figure with nothing behind it is null with the reason, which a card draws as "No data".
import { join } from 'node:path';
import { GO } from './logins.mjs';
import { OPENCODE_GO } from './endpoint-subscriptions.mjs';
import { USAGE_CAUSES, readCounted, unionMs } from './stuck-time.mjs';

export const WINDOW_DAYS = 30;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const ms = (iso) => Date.parse(iso ?? '');
const round = (v, dp = 1) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** dp) / 10 ** dp);

export const UNSPLIT = 'usage';
export const HOLD_CAUSES = Object.freeze([
  { cause: USAGE_CAUSES.login, label: 'Login usage limit' },
  { cause: USAGE_CAUSES.model, label: 'Model usage limit' },
  { cause: USAGE_CAUSES.pacing, label: 'Usage pacing' },
  { cause: USAGE_CAUSES.both, label: 'Both logins past the switch share' },
  { cause: USAGE_CAUSES.escalation, label: 'Escalation waiting on usage' },
]);
export const ALLOWANCE = Object.freeze([{ vendor: 'codex', label: 'Codex' }, { vendor: GO, label: OPENCODE_GO.label }]);
export const NO_SHIPPED = 'no ticket shipped in the window';
export const NO_HOLDS = 'no shipped ticket held by it in the window';
export const NO_PARKS = 'no park of a shipped ticket answered by you in the window';
export const NO_LEDGER = 'the ledger lever is off, so no park’s answer is recorded';
export const NO_ESCAPES = 'no step of a shipped ticket handed to you and answered in the window';
export const NO_ALLOWANCE = 'no shipped ticket used it in the window';
export const NO_READING = 'shipped tickets used it, none with an earlier reading to measure from';

// The tickets of `tickets` (queue entries, batches.mjs repoTickets) that merged in [from, to], once each
// by key, the latest merge kept.   -> [{ key, added_at, merged_at }]
export function shippedIn(tickets, { from, to }) {
  const out = new Map();
  for (const t of tickets ?? []) {
    const m = ms(t?.merged_at);
    if (!t?.key || !(m >= from && m <= to)) continue;
    if (!out.has(t.key) || ms(out.get(t.key).merged_at) < m) out.set(t.key, { key: t.key, added_at: t.added_at ?? null, merged_at: t.merged_at });
  }
  return [...out.values()];
}

// Each shipped ticket's hours under each usage cause, from its admission (or the start of time, with
// none recorded) to its merge.   -> [{ key, merged_at, hours: { <cause>: h } }], a cause it never sat
// in left out
export function ticketHolds(intervals, shipped, now) {
  const keep = new Set([...HOLD_CAUSES.map((c) => c.cause), UNSPLIT]);
  const byKey = new Map();
  for (const e of intervals ?? []) {
    if (!keep.has(e?.cause)) continue;
    if (!byKey.has(e.key)) byKey.set(e.key, []);
    byKey.get(e.key).push(e);
  }
  return shipped.map((s) => {
    const from = Number.isFinite(ms(s.added_at)) ? ms(s.added_at) : -Infinity, to = ms(s.merged_at);
    const spans = new Map();
    for (const e of byKey.get(s.key) ?? []) {
      const a = Math.max(ms(e.start), from), b = Math.min(e.end == null ? now : ms(e.end), to, now);
      if (!(b > a)) continue;
      if (!spans.has(e.cause)) spans.set(e.cause, []);
      spans.get(e.cause).push([a, b]);
    }
    return { key: s.key, merged_at: s.merged_at, hours: Object.fromEntries([...spans].map(([c, sp]) => [c, round(unionMs(sp) / HOUR_MS)])) };
  });
}

// The minutes of each item answered by the person: [{ key, opened, answered }] -> [{ key, minutes }].
const minutesOf = (items) => items.map((i) => ({ key: i.key, minutes: (ms(i.answered) - ms(i.opened)) / 60_000 }))
  .filter((i) => Number.isFinite(i.minutes) && i.minutes >= 0);

// The parks of the shipped tickets the person answered, from the ask ledger's asks (ask-ledger.mjs
// readAsks).   -> [{ key, opened, answered }]
export function parksOf(asks, keys) {
  return (asks ?? []).filter((a) => keys.has(a.key) && a.answered?.by === 'person' && a.answered.at)
    .map((a) => ({ key: a.key, opened: [...(a.presented ?? [])].map((p) => p.at).filter((x) => Number.isFinite(ms(x))).sort()[0] ?? a.raised_at ?? a.since, answered: a.answered.at }));
}

// The steps a session handed the person (asks.json's answered asks) about the shipped tickets, each once
// per ticket it names.   -> [{ key, opened, answered }]
export function escapesOf(answered, keys) {
  return (answered ?? []).filter((a) => a.by === 'person' && a.answered_at && Array.isArray(a.until))
    .flatMap((a) => [...new Set(a.until)].filter((k) => keys.has(k)).map((key) => ({ key, opened: a.at, answered: a.answered_at })));
}

// One figure of the person's minutes: how many items, over how many tickets, their minutes in all and
// each one's on average, or null with `why`.
function minutesFigure(items, why) {
  const m = minutesOf(items);
  if (!m.length) return { n: 0, tickets: 0, minutes: null, per_item: null, reason: why };
  const total = m.reduce((n, i) => n + i.minutes, 0);
  return { n: m.length, tickets: new Set(m.map((i) => i.key)).size, minutes: round(total), per_item: round(total / m.length) };
}

// Each usage-ledger line's use of each Codex and OpenCode Go subscription: the rise in its 7-day reading
// since that subscription's previous line, by its reading's time.   -> [{ repo, ticket, vendor, name, points }],
// `points` null for a subscription's first line
export function allowanceUse(lines) {
  const reads = [];
  for (const l of lines ?? []) {
    for (const { vendor } of ALLOWANCE) {
      for (const r of l?.allowance?.[vendor] ?? []) {
        if (!Number.isFinite(r?.seven_day)) continue;
        reads.push({ repo: l.repo, ticket: l.ticket, vendor, name: r.name ?? null, used: r.seven_day, at: ms(r.at ?? l.ended_at ?? l.at) });
      }
    }
  }
  const last = new Map();
  return reads.filter((r) => Number.isFinite(r.at)).sort((a, b) => a.at - b.at).map((r) => {
    const k = `${r.vendor}\0${r.name}`;
    const prev = last.get(k);
    last.set(k, r.used);
    return { repo: r.repo, ticket: r.ticket, vendor: r.vendor, name: r.name, points: prev == null ? null : round(r.used >= prev ? r.used - prev : r.used) };
  });
}

// The allowance the shipped tickets used of each vendor's subscriptions: the tickets that used it, its
// 7-day points in all and per ticket over those measured, and `unknown` the tickets with a line it has
// no earlier reading for. `shipped` is [{ slug, key }]: a ledger line's `repo` is the repo's slug.
export function allowanceFigures(uses, shipped) {
  const mine = new Set(shipped.map((s) => `${s.slug}\0${s.key}`));
  return Object.fromEntries(ALLOWANCE.map(({ vendor, label }) => {
    const per = new Map();
    for (const u of uses) {
      if (u.vendor !== vendor || !mine.has(`${u.repo}\0${u.ticket}`)) continue;
      const k = `${u.repo}\0${u.ticket}`;
      const was = per.get(k) ?? { points: 0, unknown: false };
      per.set(k, u.points == null ? { ...was, unknown: true } : { ...was, points: was.points + u.points });
    }
    const known = [...per.values()].filter((x) => !x.unknown);
    const total = known.reduce((n, x) => n + x.points, 0);
    const base = { label, tickets: per.size, measured: known.length, unknown: per.size - known.length };
    if (!known.length) return [vendor, { ...base, points: null, per_ticket: null, reason: per.size ? NO_READING : NO_ALLOWANCE }];
    return [vendor, { ...base, points: round(total), per_ticket: round(total / known.length) }];
  }));
}

// The figures for `repos` ([{ slug, name, tickets, asks, answered, ledger }]: each repo's queue tickets, its ask
// ledger's asks, its asks.json answered asks and whether its ledger lever, which records the asks, is on) with the stuck intervals `intervals(slug)` and the usage
// ledger's `lines`, over the WINDOW_DAYS before `now`. Every ticket key is its repo's.
export function holdFigures({ repos, intervals, lines = [], now = Date.now() }) {
  const from = now - WINDOW_DAYS * DAY_MS;
  const shipped = repos.flatMap((r) => shippedIn(r.tickets, { from, to: now }).map((s) => ({ ...s, repo: r.name, slug: r.slug })));
  const rows = repos.flatMap((r) => ticketHolds(intervals(r.slug), shipped.filter((s) => s.slug === r.slug), now).map((x) => ({ repo: r.name, ...x })));
  const causeRow = ({ cause, label }) => {
    const held = rows.filter((x) => x.hours[cause] > 0);
    const hours = round(held.reduce((n, x) => n + x.hours[cause], 0));
    return held.length ? { cause, label, tickets: held.length, hours, per_ticket: round(hours / shipped.length) }
      : { cause, label, tickets: 0, hours: null, per_ticket: null, reason: shipped.length ? NO_HOLDS : NO_SHIPPED };
  };
  const unsplit = causeRow({ cause: UNSPLIT, label: 'Usage, cause not recorded' });
  const keysOf = (r) => new Set(shipped.filter((s) => s.slug === r.slug).map((s) => s.key));
  const parks = repos.flatMap((r) => parksOf(r.asks, keysOf(r)).map((p) => ({ ...p, key: `${r.slug}\0${p.key}` })));
  const escapes = repos.flatMap((r) => escapesOf(r.answered, keysOf(r)).map((p) => ({ ...p, key: `${r.slug}\0${p.key}` })));
  const tickets = rows.map((x) => ({ repo: x.repo, key: x.key, merged_at: x.merged_at, hours: x.hours, total: round(Object.values(x.hours).reduce((n, h) => n + h, 0)) }))
    .filter((x) => x.total > 0).sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
  return {
    window_days: WINDOW_DAYS, from: new Date(from).toISOString(), to: new Date(now).toISOString(), shipped: shipped.length,
    causes: HOLD_CAUSES.map(causeRow), ...(unsplit.tickets ? { unsplit } : {}), tickets,
    person: { parks: minutesFigure(parks, !shipped.length ? NO_SHIPPED : repos.some((r) => r.ledger !== false) ? NO_PARKS : NO_LEDGER), escapes: minutesFigure(escapes, shipped.length ? NO_ESCAPES : NO_SHIPPED) },
    allowance: shipped.length ? allowanceFigures(allowanceUse(lines), shipped)
      : Object.fromEntries(ALLOWANCE.map(({ vendor, label }) => [vendor, { label, tickets: 0, measured: 0, unknown: 0, points: null, per_ticket: null, reason: NO_SHIPPED }])),
  };
}

// The stuck intervals of repo `slug` under the autopilot state `root`.
export const repoIntervals = (root) => (slug) => readCounted(join(root, slug));
