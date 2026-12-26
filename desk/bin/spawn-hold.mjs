// A timed hold on new local workers, one per computer, so another project on it gets the memory for a
// while: `desk-env hold <until>` sets it, and until then no repo's pass starts a local worker, resumes
// and base workers included. Workers already running carry on, and cloud sessions are not held. A hold
// always has an end: once it passes, the first pass to read the hold removes it and says it ended;
// `desk-env hold off` lifts it sooner. The record is spawn-hold.json in maintDir, beside the
// maintenance window's state: { until, set_at }, both ISO.
import { maintDir } from './maintenance.mjs';
import { parsedFile } from './parse-cache.mjs';
import {
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export const holdFile = (dir = maintDir()) => join(dir, 'spawn-hold.json');
const stamp = (d) => d.toISOString().replace(/\.\d+Z$/, 'Z');
const pad = (n) => String(n).padStart(2, '0');
// A time in this computer's own zone, as the person set it: `2026-12-14 14:30`.
export const localText = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

export const HOLD_USAGE = 'usage: desk-env hold <HH:MM | ISO time | +30m | +2h> | hold off | hold status';
const END_FORMS = 'give one as HH:MM (local), an ISO time, or a duration such as +30m or +2h';
const NO_END = `a hold needs an end time, so it never outlives what you meant: ${END_FORMS}`;

// The end of a hold from what the person typed, at `now`: `HH:MM` is the next such local time (today,
// else tomorrow), `+30m`, `+2h` or `+1h30m` a duration, anything else an ISO time with a date.
// -> { at: Date } | { bad }
export function parseUntil(raw, now = new Date()) {
  const text = String(raw ?? '').trim();
  if (!text) return { bad: NO_END };
  let at = null;
  const dur = /^\+?(?:(\d+)h)?(?:(\d+)m)?$/i.exec(text);
  const clock = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (dur && (dur[1] || dur[2])) at = new Date(now.getTime() + ((Number(dur[1] ?? 0) * 60) + Number(dur[2] ?? 0)) * 60000);
  else if (clock) {
    at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(clock[1]), Number(clock[2]));
    if (at <= now) at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, Number(clock[1]), Number(clock[2]));
  } else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text) && Number.isFinite(Date.parse(text))) at = new Date(Date.parse(text));
  if (!at) return { bad: `"${text}" is not an end time: ${END_FORMS}` };
  if (at <= now) return { bad: `${localText(at)} has already passed: give an end time in the future` };
  return { at };
}

// The hold as recorded, { until: Date, set_at }, whether or not it has ended; null with none, or with a
// record that names no end time, which holds nothing. Parsed once while the file is unchanged
// (parse-cache.mjs); each read takes its own copy.
export function readHold(dir = maintDir()) {
  const h = parsedFile('spawn hold', holdFile(dir), () => {
    let j;
    try { j = JSON.parse(readFileSync(holdFile(dir), 'utf8')); } catch { return null; }
    const until = Date.parse(j?.until ?? '');
    return Number.isFinite(until) ? { until, set_at: j.set_at ?? null } : null;
  });
  return h && { until: new Date(h.until), set_at: h.set_at };
}

// The hold in place at `now`, or null: what desk-q and the repo-stalled check read, changing nothing.
export function activeHold({ dir = maintDir(), now = new Date() } = {}) {
  const h = readHold(dir);
  return h && now < h.until ? h : null;
}

export function setHold(at, { dir = maintDir(), now = new Date() } = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(holdFile(dir), `${JSON.stringify({ until: stamp(at), set_at: stamp(now) }, null, 2)}\n`);
  return { until: at, set_at: stamp(now) };
}

// Removes the hold. -> whether there was one to remove.
export function liftHold(dir = maintDir()) {
  try { unlinkSync(holdFile(dir)); return true; } catch { return false; }
}

// The eligibility hold's words (pass/eligibility.mjs), which name its end as an ISO time desk-q reads back.
// holdEnd reads the GitHub budget hold's end too, which its words give as `until its reset at <ISO>`.
export const holdWhy = (h) => `a timed spawn hold holds every spawn on this computer until ${stamp(h.until)} (${localText(h.until)} local); lift it sooner with: desk-env hold off`;
export const holdEnd = (text) => ((m) => (m ? new Date(m[1]) : null))(/ until (?:its reset at )?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z)/.exec(String(text ?? '')));

// One pass's step: { hold: its words while it holds, else null; line: what the pass says, else null }.
// A hold past its end is removed, and only the pass that removed it says so; a dry run removes nothing.
export function holdStep({ dir = maintDir(), now = new Date(), dry = false } = {}) {
  const h = readHold(dir);
  if (!h) return { hold: null, line: null };
  if (now < h.until) return { hold: holdWhy(h), line: null };
  const ended = `spawn hold: ended at ${localText(h.until)} local (${stamp(h.until)}); local workers start again`;
  if (dry) return { hold: null, line: ended };
  return { hold: null, line: liftHold(dir) ? ended : null };
}

// `desk-env hold …`: -> { out, code }. `is` says whether a word is the one asked for (subcommands.mjs asker).
export function holdCli(args, { dir = maintDir(), now = new Date(), worker = process.env.DESK_AUTOPILOT_WORKER === '1', is = (w) => w === args[0] } = {}) {
  const [what, ...more] = args;
  if (more.length) return { out: HOLD_USAGE, code: 2 };
  if (is('status')) {
    const h = activeHold({ dir, now });
    return { out: h ? `held: no local worker starts on this computer until ${localText(h.until)} local (${stamp(h.until)})` : 'no spawn hold', code: 0 };
  }
  if (worker) return { out: `${`desk-env hold ${what ?? ''}`.trim()}: refused in an autopilot worker; a hold on the whole computer is the person's to set.`, code: 4 };
  if (is('off')) {
    return { out: liftHold(dir) ? 'spawn hold lifted: the next pass starts local workers as before' : 'no spawn hold to lift', code: 0 };
  }
  const p = parseUntil(what, now);
  if (p.bad) return { out: `refused: ${p.bad}`, code: 2 };
  setHold(p.at, { dir, now });
  return { out: `held: no pass starts a local worker on this computer until ${localText(p.at)} local (${stamp(p.at)}); workers already running carry on. Lift it sooner with: desk-env hold off`, code: 0 };
}
