// What stops desk's calls on a Codex login, kept as two files in the login's own folder:
//
//   .desk-model-mismatch   a call reported another model or provider. Every call is refused until a person
//                          removes the file (worker-policy.mjs routeGuard writes and reads it).
//   .desk-slow-starts      { count, at, until, slug }: the calls in a row that reported none as they
//                          started, `at` when the hold began and `until` when it lifts, in epoch ms. It says
//                          nothing about the model, so it lifts by itself: from SLOW_STARTS in a row the login
//                          is held for SLOW_HOLD_MS, then one call is let through. That call reporting its
//                          model removes the file; reporting none holds the login again.
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withDirLock } from './dir-lock.mjs';

// How long a call has to report its model and provider, however busy the computer is.
export const START_LIMIT_MS = 60_000;
export const SLOW_STARTS = 3;
export const SLOW_HOLD_MS = 10 * 60_000;
// Past its start limit, how long the one call let through keeps others out while its result is recorded.
const TRIAL_GRACE_MS = 10_000;

export const mismatchFile = (home) => join(home, '.desk-model-mismatch');
export const slowFile = (home) => join(home, '.desk-slow-starts');

export const SILENT = 'codex reported no model or provider as it started, so the call was ended and nothing it wrote is used';
export const slowWhy = (until) => `is held until ${new Date(until).toISOString()}: its last calls, ${SLOW_STARTS} or more in a row, reported no model or provider as they started`;

function readSlow(home) {
  try {
    const s = JSON.parse(readFileSync(slowFile(home), 'utf8'));
    return Number.isInteger(s?.count) && s.count > 0 ? { at: null, until: 0, slug: null, ...s } : null;
  } catch { return null; }
}
// A folder that cannot be written keeps no count: the call that failed has failed all the same.
const locked = (home, fn) => { try { return withDirLock(`${slowFile(home)}.lock`, fn); } catch { return null; } };
const write = (home, s) => writeFileSync(slowFile(home), `${JSON.stringify(s)}\n`, { mode: 0o600 });

// When the login's slow-start hold lifts (epoch ms), or null with none now. Reads only.
export function slowHold(home, now = Date.now()) {
  const s = readSlow(home);
  return s && s.count >= SLOW_STARTS && s.until > now ? s.until : null;
}

// Asks to start a call: null when it may, else when the hold lifts. Once a hold has lapsed, the first to
// ask is the one call let through, and the rest stay held until it has had time to report.
export function takeStart(home, { now = Date.now(), limit = START_LIMIT_MS } = {}) {
  if (!readSlow(home)) return null;
  return locked(home, () => {
    const s = readSlow(home);
    if (!s || s.count < SLOW_STARTS) return null;
    if (s.until > now) return s.until;
    write(home, { ...s, until: now + limit + TRIAL_GRACE_MS });
    return null;
  });
}

// A call reported no model or provider: one more in a row.
export const startSilent = (home, { now = Date.now(), slug = null } = {}) => locked(home, () => {
  const was = readSlow(home);
  const count = (was?.count ?? 0) + 1;
  const held = count >= SLOW_STARTS;
  write(home, { count, at: held ? was?.at ?? now : null, until: held ? now + SLOW_HOLD_MS : 0, slug: slug ?? was?.slug ?? null });
});

// A call reported the model and provider asked for: the run of silent ones is over.
export const startReported = (home) => { if (readSlow(home)) locked(home, () => rmSync(slowFile(home), { force: true })); };

// What stops the login now, for the person: a wrong-model block, else a run of slow starts long enough to
// hold it, listed until a call reports its model though the hold itself has lapsed.
//   -> { kind: 'mismatch', reason, slug, at, file } | { kind: 'slow', count, until, slug, at, file } | null
export function loginStop(home) {
  const file = mismatchFile(home);
  try {
    const at = statSync(file).mtimeMs;
    let lines = [];
    try { lines = readFileSync(file, 'utf8').split('\n'); } catch { /* unreadable, and a block all the same */ }
    return { kind: 'mismatch', reason: lines[1]?.trim() || 'no reason recorded', slug: lines[2]?.trim() || null, at, file };
  } catch { /* no block */ }
  const s = readSlow(home);
  return s && s.count >= SLOW_STARTS ? { kind: 'slow', count: s.count, until: s.until, slug: s.slug, at: s.at, file: slowFile(home) } : null;
}
