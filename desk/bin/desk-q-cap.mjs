// The worker caps desk-q reads: the one its screens and audit show, which is the last pass's, and the
// one a person using this computer sets, for the forecast.
import { machineValue } from './desk-env.mjs';
import { modeHolds, personUseRows, storedCap } from './person-use.mjs';

// The cap the batch's own last pass recorded (pass-metrics.mjs effectiveCap), or null.
export const recordedCap = (r) => (Number.isInteger(r.passLine?.cap?.effective) ? r.passLine.cap : null);

// Gives every batch its repo's cap: the last that any of the repo's batches recorded, or null.
export function setRepoCaps(all) {
  const passedAt = (r) => { const t = Date.parse(r.passLine.at ?? ''); return Number.isFinite(t) ? t : -Infinity; };
  const capped = new Map();
  for (const r of all) if (recordedCap(r) && !(capped.has(r.slug) && passedAt(capped.get(r.slug)) >= passedAt(r))) capped.set(r.slug, r);
  for (const r of all) r.repoCap = capped.has(r.slug) ? recordedCap(capped.get(r.slug)) : null;
}

// The cap the Queue, home and the audit all show: a named batch's own, or for a repo the last its
// passes recorded, as home and the Queue merge different batches into a repo's row. Null with none.
export const passCap = (r) => (r.batch ? recordedCap(r) : r.repoCap ?? null);

// The local cap the pass applies to a stored person-use mode, with person-use-floor read now (storedCap).
export const personCap = (p) => storedCap(p, (k) => machineValue(k));

// The person is using this computer (person-use.mjs), as the last pass of any of the repo's batches
// recorded it, or null. Only where this machine's profile has `person-use` on: a batch whose pass has
// not run since the row went off still holds its old record. A lifted mode (past person-use-max-h)
// holds no cap.
export const personMode = (r) => (personUseRows((k) => machineValue(k)).on ? (r.batches ?? [r]).map((b) => b.q?.person_use).find((x) => modeHolds(x).floor) ?? null : null);
