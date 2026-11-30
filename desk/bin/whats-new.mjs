// What's new: the behaviour settings of the registry (behaviours.mjs) shipped since this person last
// opened desk-q's What's new view, and the one-key opt-in that turns one on in this computer's machine
// profile. desk-q draws the view (desk-q-model.mjs whatsNewParts); /desk-update lists the same rows
// with `desk-q whats-new` and turns one on with `desk-q whats-new on <setting>`.
//
// The record is one file per computer, <desk home>/whats-new.json:
//   { "opened": "<YYYY-MM-DD the view was last opened>", "seen": { "<setting>": "<YYYY-MM-DD>" } }
// A setting is listed while it is not seen and shipped on or after the day the view was last opened
// (every setting, before it was ever opened). Opting in marks it seen.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BEHAVIOURS, behaviourOf } from './behaviours.mjs';
import { readFileSync } from 'node:fs';
import { deskHome, forgetMachineProfile, machineBehaviour, machineProfilePath } from './desk-env.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { localDay, profileValue, readProfile } from './machine.mjs';

export const whatsNewFile = () => join(deskHome(), 'whats-new.json');

// The record, with anything unreadable read as never opened and nothing seen. -> { opened, seen }
export function readSeen(file = whatsNewFile()) {
  let j = null;
  try { j = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none yet */ }
  const day = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s ?? '')) ? s : null);
  const seen = j?.seen && typeof j.seen === 'object' ? Object.fromEntries(Object.entries(j.seen).filter(([, d]) => day(d))) : {};
  return { opened: day(j?.opened), seen };
}
const writeSeen = (file, s) => writeJsonAtomic(file, { opened: s.opened, seen: s.seen });
// The view opened on `day`: the next open lists only what shipped since.
export const markOpened = (file = whatsNewFile(), day = localDay()) => writeSeen(file, { ...readSeen(file), opened: day });
export const markSeen = (file = whatsNewFile(), name, day = localDay()) => {
  const s = readSeen(file);
  writeSeen(file, { ...s, seen: { ...s.seen, [name]: day } });
};

// The registry rows to list, newest first: not seen, and shipped on or after `opened`.
export function newRows({ opened = null, seen = {} } = {}, rows = BEHAVIOURS) {
  return rows.filter((r) => !(r.name in seen) && (opened == null || r.shipped >= opened))
    .sort((a, b) => b.shipped.localeCompare(a.shipped) || a.name.localeCompare(b.name));
}

// Each listed row with its value on this computer (machineBehaviour): -> [{ ...row, value, source }]
export const withValues = (rows, valueOf = machineBehaviour) => rows.map((r) => { const v = valueOf(r.name); return { ...r, value: v.value, source: v.source }; });

// A row's detail, as enter shows it: what it does, where it is set, and what reads it here.
export function detailText(r) {
  const where = r.where === 'repo'
    ? 'A repo setting. o sets it in this computer\'s machine profile, for every repo whose config leaves it unset; a repo that sets it keeps its own value.'
    : 'A machine setting, in this computer\'s machine profile.';
  return `${r.name}, shipped ${r.shipped}: ${r.what}.\n${where} Here it reads ${r.value}, from ${r.source}.`;
}

const DESK_ENV = join(dirname(fileURLToPath(import.meta.url)), 'desk-env.mjs');
export const optInArgs = (name) => ['machine', 'set', `${name}=on`];

// What an opt-in's write did, read back from the profile it wrote: `r` is the desk-env machine set
// run ({ code, out, err }). On success the setting is marked seen. -> { ok, said }
export function optInResult(name, r, { profile = machineProfilePath(), file = whatsNewFile(), day = localDay() } = {}) {
  forgetMachineProfile();
  if (r.code !== 0) {
    const why = String(r.err || r.out || '').trim().split('\n').filter(Boolean).at(-1) ?? `desk-env exited ${r.code}`;
    return { ok: false, said: `Not turned on: ${why.replace(/^nothing written: /, '')}` };
  }
  const now = profileValue(readProfile(profile), name);
  if (now !== 'on') return { ok: false, said: `Not turned on: ${profile} reads ${name} as ${now ?? 'unset'} after the write.` };
  markSeen(file, name, day);
  const backup = /\(previous copy: ([^)]+)\)/.exec(String(r.out ?? ''))?.[1];
  return { ok: true, said: `✓ ${name} is on here. Saved in ${profile}${backup ? `, the previous copy kept as ${backup}` : ''}.` };
}

// `desk-q whats-new on <setting>`: the write, its read-back and the seen mark, in one call. -> { ok, said }
export function optIn(name, { day = localDay() } = {}) {
  const row = behaviourOf(name);
  if (!row) return { ok: false, said: `${name} is not a behaviour setting. Settings: ${BEHAVIOURS.map((b) => b.name).join(', ')}.` };
  if (machineBehaviour(name).value === 'on' && profileValue(readProfile(machineProfilePath()), name) === 'on') {
    markSeen(whatsNewFile(), name, day);
    return { ok: true, said: `${name} is already on here.` };
  }
  let r;
  try { r = { code: 0, out: execFileSync(process.execPath, [DESK_ENV, ...optInArgs(name)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), err: '' }; }
  catch (e) { r = { code: e.status ?? 1, out: String(e.stdout ?? ''), err: String(e.stderr ?? e.message) }; }
  return optInResult(name, r, { day });
}
