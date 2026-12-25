// The unblock pass's ledger as its readers take it: <repo state>/unblock-ledger.jsonl, which
// unblock-pass.mjs writes and says the lines of. A line with a `result` is something desk did about a root.
//
//   ledgerLines(file)              -> every line that parses, oldest first
//   lineKey(line)                  -> its key: a line is not written twice, nor a repair made twice, under one
//   clearedRoots(lines, { now })   -> the roots desk cleared in the last CLEARED_DAYS, newest first, as the
//                                     unblock map lists them: { id, kind, key, label, batch, action, who,
//                                     desk_may_act, frees, freed, detail, at }, `frees` how many tickets it
//                                     freed and `freed` which: { startable, closes }
//   cappedToday(lines, now)        -> { at, cap } where the repo's review and fix tries for the UTC day are used
//                                     up and more are due (unblock-tries.mjs), else null
//   utcDay(when)                   -> its UTC day, as yyyy-mm-dd
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { jsonEvents } from './jsonl-rows.mjs';

export const CLEARED_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export const ledgerFile = (repoState) => join(repoState, 'unblock-ledger.jsonl');
// What makes two lines the same root in the same case.
export const lineKey = (e) => `${e.root}\n${e.inputs}`;

export function ledgerLines(file) {
  let raw = '';
  try { raw = readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return jsonEvents(raw);
}

export const utcDay = (when) => new Date(when).toISOString().slice(0, 10); // cut-ok: a date

// A try sent since the last `capped` line had a higher cap to go out under.
export function cappedToday(lines, now = Date.now()) {
  const last = lines.findLast((e) => e.result === 'sent' || e.result === 'capped');
  return last?.result === 'capped' && utcDay(last.at) === utcDay(now) ? { at: last.at, cap: last.cap } : null;
}

export function clearedRoots(lines, { now = Date.now() } = {}) {
  return lines.filter((e) => e.result === 'cleared' && now - Date.parse(e.at) < CLEARED_DAYS * DAY_MS).map((e) => {
    const freed = { startable: e.frees?.startable ?? [], closes: e.frees?.closes ?? [] };
    return { id: e.root, kind: e.kind, key: e.key, label: e.key, batch: e.batch ?? null, action: e.action, who: e.who, desk_may_act: e.desk_may_act,
      frees: new Set([...freed.startable, ...freed.closes]).size, freed, detail: e.detail ?? null, at: e.at };
  }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
