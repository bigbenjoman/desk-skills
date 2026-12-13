// A red base's spell, timed by phase, so a long one can be read without rebuilding it from the logs:
// when the driver first read it red (detected), when its repair worker first spawned, when its PR was
// first seen, when the repair merged, and when the base read green again. A batch's pass keeps the
// repair times on the batch's `base_red` record as `repairs_seen` while the spell lasts
// (pass/base-gate.mjs decideBaseRed, stampRepairs), and once the base reads green writes the spell as
// one line of <repo state>/base-red-spells.jsonl:
//   { branch, checks, detected, green, minutes, repairs: [{ key, spawned, pr, opened, merged }],
//     phases: [{ from, to, minutes }], longest: '<from> → <to>' | null, green_by?: 'next red' }
// (`green_by` where no pass read the green before a new spell began: `green` is then that spell's start.)
// `opened` is when a pass first read the repair's PR on its row, so it is as late as one pass interval
// after the PR opened. A phase whose end was never reached (no repair spawned, a repair that never
// merged) is left out, and the next one runs from the last point that was. Every batch that held the
// red writes to the one repo file, so a spell is one line there: recordSpell keeps the fuller of two
// lines for one branch whose red times overlap, reading and writing under the file's lock so two
// passes that end the same spell together leave one line and drop none. A line running past another
// batch's `green_by: 'next red'` end for the same spell is cut back to it first, so a batch whose pass
// missed the next spell cannot fold two spells into one line.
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
const earliest = (xs) => xs.filter((x) => Number.isFinite(ms(x))).sort((a, b) => ms(a) - ms(b))[0] ?? null;

// The spell's one line, from the batch's record `rec` (its `since` and `repairs_seen`) once the base
// reads green at `green`. -> the line, or null where the record names no start.
export function spellLine(rec, green) {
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
  return { branch: rec.branch ?? null, checks: rec.checks ?? (rec.check ? [rec.check] : []), detected: rec.since, green, minutes: minutes(rec.since, green),
    repairs, phases, longest: top ? `${top.from} → ${top.to}` : null };
}

// The spell in a line, for the pass's report. A line with `green_by: 'next red'` was ended by a new spell
// no pass saw the green before, so its green is the new spell's start, the latest it can have been.
export const spellWords = (l) => `${l.branch}: RED BASE spell over, red ${fmt(l.minutes)} from ${l.detected}: ${l.phases.map((p) => `${p.from} → ${p.to} ${fmt(p.minutes)}`).join(', ')}`
  + `${l.longest ? ` (longest: ${l.longest})` : ''}${l.green_by === 'next red' ? `; no pass read its green, so it is taken as the next spell's start, ${l.green}` : ''}`;

const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };
// Two lines are one spell where their red times overlap. A green taken from the next spell's start
// (`green_by: 'next red'`) is exclusive: that spell begins there, so one starting at it is the next.
const startsBy = (x, y) => (y.green_by === 'next red' ? ms(x.detected) < ms(y.green) : ms(x.detected) <= ms(y.green));
const sameSpell = (a, b) => a?.branch === b.branch && startsBy(a, b) && startsBy(b, a);
const fuller = (a, b) => a.phases.length - b.phases.length || ms(b.detected) - ms(a.detected);
// `l` ended at `end`, where another batch read a new spell begin there (its line's `green_by: 'next red'`)
// and `l`'s batch, whose pass missed that spell, read its green only later: the spell cannot have lasted
// past the next one's start, so its line is rebuilt to end there, without the next spell's repairs.
function clipTo(l, end) {
  if (!(ms(l.green) > ms(end))) return l;
  const own = (l.repairs ?? []).filter((r) => !(ms(r.spawned ?? r.opened) >= ms(end)));
  const line = spellLine({ since: l.detected, branch: l.branch, checks: l.checks, repairs_seen: Object.fromEntries(own.map(({ key, ...r }) => [key, r])) }, end);
  return line ? { ...line, green_by: 'next red' } : l;
}

// Writes the spell's line to `state` (the repo's state): added, or in place of another batch's line for
// the same spell where this one has more phases (or, as many, an earlier start); else left as it is.
// Every batch's pass writes this one file, so the read and the write are one step under its lock, and
// the file is replaced whole through a rename, so a reader that takes no lock never sees half of it.
// -> { ok, why, kept: 'added' | 'replaced' | 'already' | null }
export function recordSpell(state, line) {
  try {
    mkdirSync(state, { recursive: true });
    const p = spellsPath(state);
    return withDirLock(`${p}.lock`, () => {
      const lines = existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : [];
      // The same spell's line: by its start where one shares it (a line from a batch that missed the next
      // spell also overlaps that spell's line), else the first that overlaps.
      const hits = lines.map((l, j) => [parse(l), j]).filter(([y]) => sameSpell(y, line));
      const [was, i] = hits.find(([y]) => ms(y.detected) === ms(line.detected)) ?? hits[0] ?? [null, -1];
      let mine = line, theirs = was;
      if (was?.green_by === 'next red' && line.green_by !== 'next red') mine = clipTo(line, was.green);
      else if (line.green_by === 'next red' && was && was.green_by !== 'next red') theirs = clipTo(was, line.green);
      const keep = i >= 0 && fuller(mine, theirs) <= 0 ? theirs : mine;
      if (keep === was) return { ok: true, why: null, kept: 'already' };
      if (i < 0) lines.push(JSON.stringify(keep)); else lines[i] = JSON.stringify(keep);
      writeTextAtomic(p, `${lines.join('\n')}\n`);
      return { ok: true, why: null, kept: i < 0 ? 'added' : 'replaced' };
    });
  } catch (e) { return { ok: false, why: String(e?.message ?? e).split('\n')[0], kept: null }; }
}
