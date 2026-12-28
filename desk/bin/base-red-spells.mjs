// A red base's spell, timed by phase, so a long one can be read without rebuilding it from the logs:
// when the driver first read it red (detected), when its repair worker first spawned, when its PR was
// first seen, when the repair merged, and when the base read green again. A batch's pass keeps the
// repair times on the batch's `base_red` record as `repairs_seen` while the spell lasts
// (pass/base-gate.mjs decideBaseRed, stampRepairs), and once the base reads green writes the spell as
// one line of <repo state>/base-red-spells.jsonl:
//   { branch, checks, detected, green, minutes, repairs: [{ key, spawned, pr, opened, merged }],
//     phases: [{ from, to, minutes }], longest: '<from> → <to>' | null,
//     holds?: [{ key, step: 'start' | 'merge', why, from, to, minutes }], pauses?: [{ from, to }],
//     paused_minutes?, green_by?: 'next red' }
// (`holds` is what held its repair from starting, or its repair's PR from merging, as each pass read it
// (pass/repair-holds.mjs repairHold), and `pauses` when the repair waited at its account's usage limit;
// both are kept on the record while the spell lasts, stampHolds and stampPauses, and left out where none was.)
// (`green_by` where no pass read the green before a new spell began: `green` is then that spell's start.)
// `opened` is when a pass first read the repair's PR on its row, so it is as late as one pass interval
// after the PR opened. A phase whose end was never reached (no repair spawned, a repair that never
// merged) is left out, and the next one runs from the last point that was. Every batch that held the
// red writes to the one repo file, so a spell is one line there. A spell is known by its branch and its
// `detected`, the driver's red `since`, which every batch copies from the one driver record and which
// stays the same for the whole spell (it is the spell's repair key): never by its times overlapping
// another line's. The driver keeps its `since` until it reads a green itself, so where only a pass read
// one (a pass reads the base too, and clears its batch's record, never the driver's), a red after it
// would carry the ended spell's `since`: a batch whose pass reads the base red itself then takes the latest
// green recorded since then as the spell's start (spellGreenAfter, the record's `spell_from`), and `detected` is that
// green, the same in every batch that reads the file. recordSpell keeps the fuller of two lines for one spell, reading and writing under the
// file's lock so two passes that end the same spell together leave one line and drop none. A batch
// whose pass missed a green, or a whole next spell, reads a later end than the spell had, so before the
// two are compared each line is cut back to the earliest end any batch read for that spell, and to the
// start of the branch's next recorded spell, whichever is earlier: no write order folds two spells into
// one line.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withDirLock, writeTextAtomic } from './dir-lock.mjs';
import { fmt } from './merge-stages.mjs';

export const spellsPath = (state) => join(state, 'base-red-spells.jsonl');

const ms = (iso) => Date.parse(iso ?? '');
const prOf = (row) => {
  const n = Number(row?.result?.pr ?? row?.draft_pr);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// The repair rows of the spell that began at `since`: the one the spell is on (`key`), and any admitted
// or merged since the spell began. An earlier spell's repair, merged before it, is not this one's. With
// `until` (a spell a new one replaced, ended at the new one's start), a row admitted or merged from then
// on is the new spell's, not this one's.
export function spellRepairs(rows, { since, key = null, until = null }) {
  const from = ms(since), to = until == null ? Infinity : ms(until);
  const inSpell = (x) => ms(x) >= from && ms(x) < to;
  return (Array.isArray(rows) ? rows : []).filter((r) => r?.key && (r.key === key || inSpell(r.added_at) || inSpell(r.merged_at)));
}

// `seen` (the record's `repairs_seen`, { <key>: { spawned, pr, opened, merged } }) brought up to date with
// `rows` as a pass at `at` reads them. A PR is `opened` at the first pass that reads it, and keeps that.
export function stampRepairs(seen, rows, at) {
  const out = { ...(seen ?? {}) };
  for (const r of rows) {
    const was = out[r.key] ?? {};
    const pr = prOf(r) ?? was.pr ?? null;
    out[r.key] = { spawned: r.spawned_at ?? was.spawned ?? null, pr, opened: was.opened ?? (pr != null ? at : null), merged: r.merged_at ?? was.merged ?? null };
  }
  return out;
}

const minutes = (from, to) => Math.round((ms(to) - ms(from)) / 6000) / 10;

// The most holds a record keeps: a driver's line can change each pass, so past it the shortest goes.
export const HOLDS_MAX = 20;
// The record's `holds` brought up to date with `hold` ({ key, step, why }, or null) as a pass at `at` reads
// it: the open one (`to` null) stands while it reads the same, else it ends at `at` and `hold` opens there.
export function stampHolds(holds, hold, at) {
  const was = holds ?? [];
  const open = was.find((h) => h.to == null);
  if (open && hold && ['key', 'step', 'why'].every((k) => open[k] === hold[k])) return was;
  const out = [...was.map((h) => (h.to == null ? { ...h, to: at } : h)), ...(hold ? [{ ...hold, from: at, to: null }] : [])];
  while (out.length > HOLDS_MAX) {
    const ended = out.filter((h) => h.to != null);
    out.splice(out.indexOf(ended.reduce((m, h) => (minutes(h.from, h.to) < minutes(m.from, m.to) ? h : m))), 1);
  }
  return out;
}

// The record's `pauses` brought up to date with `pause`, the usage limit the repair waits at as a pass at
// `at` reads it ({ since, until }, ISO or null each), or null. One opens at the limit's own start, no
// earlier than the spell's (`since`) or the last pause's end, and one gone by `at` ended when it reset.
export function stampPauses(pauses, pause, { at, since }) {
  const was = pauses ?? [];
  const open = was.find((p) => p.to == null);
  const latest = (...xs) => xs.filter((x) => Number.isFinite(ms(x))).sort((a, b) => ms(b) - ms(a))[0];
  if (!pause) return open ? was.map((p) => (p === open ? { from: p.from, to: ms(p.until) > ms(p.from) && ms(p.until) < ms(at) ? p.until : at } : p)) : was;
  const until = pause.until ?? null;
  if (open) return open.until === until ? was : was.map((p) => (p === open ? { ...p, until } : p));
  return [...was, { from: latest(Number.isFinite(ms(pause.since)) ? pause.since : at, since, was.at(-1)?.to), to: null, until }];
}

// `spans` as the spell's line keeps them, each ended at `end(span)`, the earliest of the times it gives.
const endedBy = (spans, end) => (spans ?? []).map((s) => ({ ...s, to: earliest([s.to, ...end(s)]) })).filter((s) => ms(s.to) > ms(s.from));
const earliest = (xs) => xs.filter((x) => Number.isFinite(ms(x))).sort((a, b) => ms(a) - ms(b))[0] ?? null;

// The spell's one line, from the batch's record `rec` (its `since`, `repairs_seen`, `holds` and `pauses`)
// once the base reads green at `green`. A hold ends no later than its repair's spawn or merge, which can
// fall between two passes. -> the line, or null where the record names no start.
export function spellLine(rec0, green) {
  // A record started after a green only a pass read starts there (`spell_from`), not at the driver's `since`.
  const rec = Number.isFinite(ms(rec0?.spell_from)) ? { ...rec0, since: rec0.spell_from } : rec0;
  if (!Number.isFinite(ms(rec?.since)) || !Number.isFinite(ms(green))) return null;
  const repairs = Object.entries(rec.repairs_seen ?? {}).map(([key, r]) => ({ key, ...r }))
    .sort((a, b) => (ms(a.spawned ?? a.opened) || Infinity) - (ms(b.spawned ?? b.opened) || Infinity));
  const merges = repairs.map((r) => r.merged).filter((x) => Number.isFinite(ms(x)));
  const points = [['detected', rec.since], ['repair spawned', earliest(repairs.map((r) => r.spawned))], ['PR opened', earliest(repairs.map((r) => r.opened))],
    ['repair merged', merges.sort((a, b) => ms(b) - ms(a))[0] ?? null], ['green', green]];
  // Each point present, not before the one kept last and not after the green: an earlier spell's repair
  // spawned before this spell began says nothing of this one's time to spawn, and a point after the green
  // (a spell a new one replaced, whose green is taken as that one's start) is the next spell's.
  const kept = [];
  for (const [name, at] of points) {
    if (!Number.isFinite(ms(at)) || (name !== 'green' && ms(at) > ms(green))) continue;
    if (!kept.length || ms(at) >= ms(kept[kept.length - 1][1])) kept.push([name, at]);
  }
  if (kept[kept.length - 1]?.[0] !== 'green') return null;
  const phases = kept.slice(1).map(([to, at], i) => ({ from: kept[i][0], to, minutes: minutes(kept[i][1], at) }));
  const top = phases.reduce((m, p) => (m == null || p.minutes > m.minutes ? p : m), null);
  const holds = endedBy(rec.holds, (h) => {
    const r = rec.repairs_seen?.[h.key], done = h.step === 'start' ? r?.spawned : r?.merged;
    return [green, ...(ms(done) > ms(h.from) ? [done] : [])];
  }).map(({ key, step, why, from, to }) => ({ key, step, why, from, to, minutes: minutes(from, to) }));
  const pauses = endedBy(rec.pauses, (p) => [green, ...(p.to == null && ms(p.until) > ms(p.from) ? [p.until] : [])]).map(({ from, to }) => ({ from, to }));
  return { branch: rec.branch ?? null, checks: rec.checks ?? (rec.check ? [rec.check] : []), detected: rec.since, green, minutes: minutes(rec.since, green),
    repairs, phases, longest: top ? `${top.from} → ${top.to}` : null, ...(holds.length ? { holds } : {}),
    ...(pauses.length ? { pauses, paused_minutes: Math.round(pauses.reduce((n, p) => n + minutes(p.from, p.to), 0) * 10) / 10 } : {}) };
}

// The spell in a line, for the pass's report. A line with `green_by: 'next red'` was ended by a new spell
// no pass saw the green before, so its green is the new spell's start, the latest it can have been.
// Its longest hold by the whole minute, the first of equals, so seconds between two never change the line.
const longestHold = (l) => (l.holds ?? []).reduce((m, h) => (m == null || Math.round(h.minutes) > Math.round(m.minutes) ? h : m), null);
const holdWords = (h) => (h ? `; longest hold, on its ${h.step === 'start' ? 'repair\'s start' : 'repair\'s merge'}, ${fmt(h.minutes)}: ${h.why}` : '');
export const spellWords = (l) => `${l.branch}: RED BASE spell over, red ${fmt(l.minutes)} from ${l.detected}: ${l.phases.map((p) => `${p.from} → ${p.to} ${fmt(p.minutes)}`).join(', ')}`
  + `${l.longest ? ` (longest: ${l.longest})` : ''}${holdWords(longestHold(l))}${l.paused_minutes ? `; ${fmt(l.paused_minutes)} of it at a usage limit` : ''}${l.green_by === 'next red' ? `; no pass read its green, so it is taken as the next spell's start, ${l.green}` : ''}`;

const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };
// Two lines are one spell where they share the branch and the driver's red `since` (`detected`).
const sameSpell = (a, b) => a?.branch === b.branch && Number.isFinite(ms(a.detected)) && ms(a.detected) === ms(b.detected);
// The fuller has more phases, then more minutes with a named hold, then more paused: a batch without the
// repair has none of its own.
const heldMinutes = (l) => (l.holds ?? []).reduce((n, h) => n + h.minutes, 0);
const fuller = (a, b) => a.phases.length - b.phases.length || heldMinutes(a) - heldMinutes(b) || (a.paused_minutes ?? 0) - (b.paused_minutes ?? 0);
// `l` rebuilt to end at `end` where it ran past it, without the repairs begun from then on, which are
// the next spell's: `end` is an earlier green another batch read for the same spell (`by` its
// `green_by`), or the start of the branch's next spell (`by` 'next red'), since a spell cannot outlast
// either. A batch whose pass missed that green, or that next spell, reads only a later one.
function clipTo(l, end, by) {
  if (!(ms(l.green) > ms(end))) return l;
  const own = (l.repairs ?? []).filter((r) => !(ms(r.spawned ?? r.opened) >= ms(end)));
  const line = spellLine({ since: l.detected, branch: l.branch, checks: l.checks, repairs_seen: Object.fromEntries(own.map(({ key, ...r }) => [key, r])), holds: l.holds, pauses: l.pauses }, end);
  return line ? (by ? { ...line, green_by: by } : line) : l;
}
// `l` cut back to the start of the next spell on its branch among `others`, where one began before its green.
function boundBy(l, others) {
  const next = earliest(others.filter((y) => y?.branch === l.branch && ms(y.detected) > ms(l.detected) && ms(y.detected) < ms(l.green)).map((y) => y.detected));
  return next ? clipTo(l, next, 'next red') : l;
}

// The latest green recorded in `state` on `branch` for a spell begun at or after the driver's red `since`,
// no later than `at`, or null: the red the driver reads now began after it, so a batch's new record starts
// there (decideBaseRed `spell_from`) rather than as a second line for a spell already ended. Unreadable is null.
export function spellGreenAfter(state, branch, since, at) {
  try {
    const p = spellsPath(state);
    if (!existsSync(p)) return null;
    const greens = readFileSync(p, 'utf8').split('\n').filter(Boolean).map(parse)
      .filter((l) => l?.branch === branch && ms(l.detected) >= ms(since) && ms(l.green) <= ms(at)).map((l) => l.green);
    return greens.sort((a, b) => ms(b) - ms(a))[0] ?? null;
  } catch { return null; }
}

// Writes the spell's line to `state` (the repo's state): added, or in place of another batch's line for
// the same spell where this one is fuller; else left as it is. Both are cut back first (clipTo,
// boundBy), and so is any other line of the branch the new spell's start falls inside.
// Every batch's pass writes this one file, so the read and the write are one step under its lock, and
// the file is replaced whole through a rename, so a reader that takes no lock never sees half of it.
// -> { ok, why, kept: 'added' | 'replaced' | 'already' | null }
export function recordSpell(state, line) {
  try {
    mkdirSync(state, { recursive: true });
    const p = spellsPath(state);
    return withDirLock(`${p}.lock`, () => {
      const lines = existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : [];
      const parsed = lines.map(parse);
      const i = parsed.findIndex((y) => sameSpell(y, line));
      const was = i >= 0 ? parsed[i] : null, others = parsed.filter((_, j) => j !== i);
      let mine = line, theirs = was;
      if (was) {
        // The spell ended at the earliest end either batch read for it.
        const [end, by] = ms(was.green) <= ms(line.green) ? [was.green, was.green_by] : [line.green, line.green_by];
        mine = clipTo(mine, end, by); theirs = clipTo(theirs, end, by);
      }
      mine = boundBy(mine, others); if (theirs) theirs = boundBy(theirs, others);
      const keep = was && fuller(mine, theirs) <= 0 ? theirs : mine;
      const out = [...lines];
      if (i < 0) out.push(JSON.stringify(keep)); else if (keep !== was) out[i] = JSON.stringify(keep);
      // A line of the branch this spell's start falls inside is the spell before, read by a batch that missed this one.
      parsed.forEach((y, j) => { const cut = j !== i && y ? boundBy(y, [keep]) : y; if (cut !== y) out[j] = JSON.stringify(cut); });
      if (out.length === lines.length && out.every((l, j) => l === lines[j])) return { ok: true, why: null, kept: 'already' };
      writeTextAtomic(p, `${out.join('\n')}\n`);
      return { ok: true, why: null, kept: i < 0 ? 'added' : 'replaced' };
    });
  } catch (e) { return { ok: false, why: String(e?.message ?? e).split('\n')[0], kept: null }; }
}
