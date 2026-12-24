// A machine-wide outage of the claude start: every preflight check failing at once while a probe start on
// this computer fails too, or a cloud start failing with the same error as a probe start (a mount returning
// EIO on managed-settings.json, say). It is the environment's, not the ticket's: the ticket is left as it was,
// queued or handed off, nothing more spawns, and each later pass makes one probe start, spawning again
// once it succeeds. The hold is the queue's env_hold:
//   { since, error, held: { <KEY>: <stage or null> }, ask: <needs-you ask id or null> }
// Past OUTAGE_TELL_MS it is one needs-you ask and one push, each naming the error line and when it began;
// the pass that finds the probe start succeeding again removes the ask.

import { HOLD } from '../worker-policy.mjs';

const OUTAGE_TELL_MS = 15 * 60e3;

// A preflight check line (spawn-worker.sh check/run_checks): `  W_IN   ?        FAIL (wanted OK)`,
// `  W_IN   OK       ok`, `  MODEL  FAIL     (…)`, its answer `?`, a word, or none. A `skipped` line is no check.
const CHECK_LINE = /^\s+[A-Z][A-Z0-9_-]*\s+(?:(\S+)\s+)?(ok|FAIL)\b/;

// Whether the preflight's output has check lines, every one failed and none answered (its answer `?`, or
// none): as when the claude start itself refused to run. A check that answered and failed on what it
// answered (`W_OUT  OK  FAIL (wanted BLOCKED)`) is the ticket's or the setup's, not the start's.
export function everyCheckFailed(out) {
  const checks = String(out ?? '').split('\n').map((l) => CHECK_LINE.exec(l)).filter(Boolean);
  return checks.length > 0 && checks.every((m) => m[2] === 'FAIL' && (m[1] == null || m[1] === '?'));
}

// The machine-level error a probe start names, or null where it does not read as an outage: it started,
// or it was turned away by the usage limit or the API (a login's, handled where those are).
function outageError(probe) {
  if (!probe || probe.ok || probe.limit || probe.refused || probe.policyRefused) return null;
  return String(probe.why ?? '').trim() || 'claude did not start';
}

// The line claude printed as a probe start exited with no answer (usage-probe.mjs probeAnswer), or null.
const probeLine = (probe) => /with no answer: (.+)$/.exec(outageError(probe) ?? '')?.[1].trim() || null;

// Whether a failed start is an environment outage. With `pre`, its preflight: every check failed at once
// (`pre.allFailed`) and `probe()`, a probe start made only then, fails too. Without, a start that failed
// outright with `said` (a cloud start's error), where many causes are the ticket's or the session's own:
// an outage only where the probe start fails printing a line that `said` holds or that holds it.
// A probe turned away by the usage limit or the API is never one.  -> the error line, or null for the
// ticket's own failure
export function outageOf({ pre = null, said = null, probe }) {
  if (pre) {
    if (!pre.allFailed) return null;
    const p = probe();
    return outageError(p) ? probeLine(p) ?? (String(pre.said ?? '').trim() || outageError(p)) : null;
  }
  const own = String(said ?? '').trim();
  if (!own) return null;
  const line = probeLine(probe());
  return line && (own.includes(line) || line.includes(own)) ? line : null;
}

// The hold with ticket `key` added at `stage` (its recorded handoff stage, or null for a start from its
// recorded state): the first record's start and error are kept.
export function holdWith(was, { key, stage = null, error, at }) {
  return {
    since: was?.since ?? at,
    error: was?.error ?? error,
    held: { ...(was?.held ?? {}), ...(key ? { [key]: stage } : {}) },
    ask: was?.ask ?? null,
  };
}

const keysOf = (hold) => Object.keys(hold?.held ?? {});

// The words naming the outage for the person: its error line and when it began.
export function outageText(slug, hold) {
  const keys = keysOf(hold);
  return `desk ${slug}: claude cannot start on this computer since ${hold.since} (${hold.error}), so no worker spawns; `
    + `${keys.length ? `${keys.join(', ')} ${keys.length === 1 ? 'is' : 'are'} held, not failed, and ` : ''}`
    + 'each pass probes a start and spawns again once one succeeds';
}

// Whether the outage is due to be told: held over OUTAGE_TELL_MS.
export const tellDue = (hold, now) => !!hold?.since && now - Date.parse(hold.since) > OUTAGE_TELL_MS;

// The one push for the outage: keyed by its start, so the supervisor sends it once.
export const outagePush = (slug, hold) => ({ key: `env-outage:${slug}:${hold.since}`, text: outageText(slug, hold) });

// The report line for the tickets the outage held, once a probe start succeeds again.
function liftedLine(hold) {
  const keys = keysOf(hold);
  const stages = keys.map((k) => (hold.held[k] ? `${k} (Stage ${hold.held[k]})` : k));
  return `environment: a probe start succeeded, so the outage held since ${hold.since} (${hold.error}) is over`
    + `${stages.length ? `; ${stages.join(', ')} spawn again from where ${stages.length === 1 ? 'it' : 'they'} stopped` : ''}`;
}

// What a pass does with a stored hold, given this pass's probe start: lift it, removing its needs-you ask
// (`ask`), or keep it, nothing spawning.  -> { lift, ask, line }
export function heldPass(hold, probe) {
  if (hold.error === HOLD && probe?.policyRefused) return { lift: true, ask: hold.ask ?? null, line: "environment: model-policy refusal was misclassified as a machine outage; each configured route now passes its own launch guard" };
  if (probe?.ok) return { lift: true, ask: hold.ask ?? null, line: liftedLine(hold) };
  return { lift: false, ask: null,
    line: `environment: claude cannot start on this computer since ${hold.since} (${outageError(probe) ?? probe?.why ?? hold.error}), so nothing spawns this pass; the next pass probes again` };
}
