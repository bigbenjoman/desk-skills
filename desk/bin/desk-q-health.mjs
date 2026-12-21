// desk-q's words for a failing health check holding new workers (DS-1800): the hold note's copy
// (healthCopy, from healthHeld's words) and the head lines above the table naming each check and its age
// (healthHead), from the checks a live batch's current record holds on (healthHolding). desk-q-model.mjs
// reads them as its Health namespace.
import {
  BOLD,
  LIVE_MS,
  WARN,
  andList,
  capital,
  clock,
  segLine,
  timeOf,
  wrapSegs,
} from './desk-q-model.mjs';
import { since } from './gate.mjs';
import {
  checkName,
  seenRecord as healthRecord,
} from './health.mjs';

const HEALTH_FIX = 'Run /desk-needs-you in a Claude session.';

// A health hold in words: the checks holding (from the hold's own words, else the batch's health
// record) and, from that record, since when the oldest has held, e.g. "the local database health check
// has held new workers since 14:02 (2h 10m)". With no record, only that one is failing.
export function healthHeld(h, r, now) {
  const named = /a failing health check \(([^)]+)\)/.exec(h?.detail ?? '')?.[1]?.split(/,\s*/).filter(Boolean);
  let rec = null;
  try { rec = r?.stateDir ? healthRecord(r.stateDir) : null; } catch { /* unread: no age */ }
  const ids = named?.length ? named : Array.isArray(rec?.holding) ? rec.holding : [];
  if (!ids.length) return 'a health check is failing';
  const at = Math.min(...ids.map((id) => timeOf(rec?.since?.[id]) ?? Infinity));
  const what = `the ${andList(ids.map(checkName))} health check${ids.length > 1 ? 's have' : ' has'}`;
  return Number.isFinite(at) ? `${what} held new workers since ${clock(at)} (${since(Math.max(0, now - at))})` : `${what} failed, holding new workers`;
}

// holdCopy's { what, grey, then } for a health hold. While its record is current, healthHead names the
// check and its age above the table, so the note only says one holds.
export const healthCopy = (h, r, now) => ({ what: healthHolding(r).length ? 'a failing health check holds new workers.' : `${healthHeld(h, r, now)}.`, grey: false, then: HEALTH_FIX });

// The checks a live batch's current health record has holding its spawns, by id. Every pass rewrites a
// failing record, so one LIVE_MS older than the batch's last pass is from before the checks went off.
function healthHolding(r) {
  if (!r.live || !r.stateDir) return [];
  let rec = null;
  try { rec = healthRecord(r.stateDir); } catch { /* unread: none known */ }
  if (!Array.isArray(rec?.holding) || (r.last ?? 0) - (timeOf(rec.at) ?? -Infinity) >= LIVE_MS) return [];
  return rec.holding.filter((id) => typeof id === 'string');
}

// The head lines naming each health hold and its age, above the table on Home, a repo's screen and the
// ships views, from the hold's first pass and whatever still merges: one per repo and set of checks,
// timed from the batch held longest. A head line is no note, so h never hides it. `named` leads each
// with its repo, as a screen of several needs. With a `width`, it wraps between words.
export function healthHead(batches, now, { width = null, named = true } = {}) {
  const held = new Map();
  for (const r of batches) {
    const ids = r.error ? [] : healthHolding(r);
    if (!ids.length) continue;
    const k = `${r.slug}\n${[...ids].sort().join()}`;
    held.set(k, [...(held.get(k) ?? []), r]);
  }
  const from = (r) => Math.min(...healthHolding(r).map((id) => timeOf(healthRecord(r.stateDir).since?.[id]) ?? Infinity));
  return [...held.values()].flatMap((g) => {
    const words = healthHeld(null, g.reduce((a, r) => (from(r) < from(a) ? r : a)), now);
    const segs = [[`${named ? `${g[0].name}: ${words}` : capital(words)}. `, WARN], [HEALTH_FIX, BOLD]];
    return (width == null ? [segs] : wrapSegs(segs, Math.max(12, width - 3))).map((l, i) => segLine([[i ? '   ' : ' ▲ ', WARN], ...l]));
  });
}
