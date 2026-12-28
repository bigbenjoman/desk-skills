// What's new: the behaviour settings of the registry (behaviours.mjs) shipped since this person last
// opened desk-q's What's new view, and the one key that switches any setting on or off in this computer's
// machine profile or in one repo's config. desk-q draws the view (desk-q-model.mjs whatsNewParts), every
// setting listed below what is new; /desk-update lists the new rows
// with `desk-q whats-new` and turns one on with `desk-q whats-new on <setting>`.
//
// The record is one file per computer, <desk home>/whats-new.json:
//   { "opened": "<YYYY-MM-DD the view was last opened>", "known": ["<setting>", …], "seen": { "<setting>": "<YYYY-MM-DD>" } }
// `known` is every registry setting there was when the view was last opened. A setting is listed while it
// is neither seen nor known (every unseen setting, before the view was ever opened), so one an update
// brings later is listed whatever day it shipped. Opting in marks it seen.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BEHAVIOURS, behaviourOf } from './behaviours.mjs';
import { readFileSync } from 'node:fs';
import { CONFIG_ROWS, configuredRepos, deskHome, forgetMachineProfile, machineBehaviour, machineProfilePath, repoBehaviours } from './desk-env.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { localDay, profileValue, readProfile } from './machine.mjs';

export const whatsNewFile = () => join(deskHome(), 'whats-new.json');

// The record, with anything unreadable read as never opened and nothing seen. -> { opened, known, seen }
// `known` is null where no open recorded it.
export function readSeen(file = whatsNewFile()) {
  let j = null;
  try { j = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none yet */ }
  const day = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s ?? '')) ? s : null);
  const seen = j?.seen && typeof j.seen === 'object' ? Object.fromEntries(Object.entries(j.seen).filter(([, d]) => day(d))) : {};
  const known = Array.isArray(j?.known) ? j.known.filter((n) => typeof n === 'string') : null;
  return { opened: day(j?.opened), known, seen };
}
const writeSeen = (file, s) => writeJsonAtomic(file, { opened: s.opened, ...(s.known ? { known: s.known } : {}), seen: s.seen });
// The view opened on `day` with the registry `rows`: the next open lists only settings not among them.
export const markOpened = (file = whatsNewFile(), day = localDay(), rows = BEHAVIOURS) => {
  const s = readSeen(file);
  writeSeen(file, { ...s, opened: day, known: [...new Set([...(s.known ?? []), ...rows.map((r) => r.name)])] });
};
export const markSeen = (file = whatsNewFile(), name, day = localDay()) => {
  const s = readSeen(file);
  writeSeen(file, { ...s, seen: { ...s.seen, [name]: day } });
};

// The registry rows to list, newest first: neither seen nor known when the view was last opened.
export function newRows({ known = null, seen = {} } = {}, rows = BEHAVIOURS) {
  const was = new Set(known ?? []);
  return rows.filter((r) => !(r.name in seen) && !was.has(r.name))
    .sort((a, b) => b.shipped.localeCompare(a.shipped) || a.name.localeCompare(b.name));
}

// Where `name` already reads on from this computer's machine profile, marks it seen and says so; else
// null, and the write is still to do. desk-q's o key and `desk-q whats-new on` both ask this first.
export function alreadyOn(name, { file = whatsNewFile(), day = localDay() } = {}) {
  if (machineBehaviour(name).value !== 'on' || profileValue(readProfile(machineProfilePath()), name) !== 'on') return null;
  markSeen(file, name, day);
  return `${name} is already on here.`;
}

// Where a value comes from, in the words the tab uses.
const SOURCE_WORDS = { 'machine config': 'machine profile' };
const sourceWords = (s) => SOURCE_WORDS[s] ?? s;
const repoName = (x) => String(x.ghRepo ?? x.slug).split('/').pop();
// A repo setting's row in a repo's desk config, as `§<section> <row>`, or null for a machine setting.
export const configRowOf = (name) => { const c = CONFIG_ROWS[name]; return c ? `§${c.section} ${c.row}` : null; };

// What HERE reads for a setting: `v` is its machine value, `per` each configured repo's (repoBehaviours)
// for a repo setting, else null. Repos that agree are named once, and all of them as "all repos".
// -> { value, source, here }, value 'mixed' where the repos differ.
export function hereOf(v, per) {
  if (!per?.length) return { value: v.value, source: v.source, here: `${v.value} (${sourceWords(v.source)})` };
  const groups = [];
  for (const p of per) {
    const g = groups.find((x) => x.value === p.value && x.source === p.source);
    if (g) g.repos.push(repoName(p)); else groups.push({ value: p.value, source: p.source, repos: [repoName(p)] });
  }
  const where = (g) => (groups.length === 1 && per.length > 1 ? 'all repos' : g.repos.join(', '));
  const here = groups.map((g) => `${g.value} in ${where(g)} (${sourceWords(g.source)})`).join('; ');
  const values = new Set(groups.map((g) => g.value));
  return { value: values.size === 1 ? groups[0].value : 'mixed', source: groups.length === 1 ? groups[0].source : 'repo by repo', here };
}

// Each listed row with its value here: a machine setting's from this computer's machine profile, a repo
// setting's from each configured repo, as `desk-env diff` run there reads it. `machine` is its value from
// the machine profile alone, which o on its row switches; `repos` each repo whose config sets it.
// -> [{ ...row, value, source, here, configRow, machine: { value, source }, repos: [{ slug, repo, value }] }]
export const withValues = (rows, valueOf = machineBehaviour, reposOf = repoBehaviours) => rows.map((r) => {
  const per = r.where === 'repo' ? reposOf(r.name) : null;
  const v = valueOf(r.name);
  const repos = (per ?? []).filter((p) => p.source === 'repo config').map((p) => ({ slug: p.slug, repo: repoName(p), value: p.value }));
  return { ...r, ...hereOf(v, per), configRow: r.where === 'repo' ? configRowOf(r.name) : null, machine: { value: v.value, source: v.source }, repos };
});

// A row's detail, as enter shows it: what it does, where it is set, and what reads it here.
export function detailText(r) {
  const where = r.where === 'repo'
    ? `A repo setting. o sets it in this computer's machine profile, for every repo whose config leaves it unset; a repo that sets it keeps its own value, on a row of its own under the setting, where o sets it in that repo's config. To set it in one repo, edit ${r.configRow ?? 'its row'} in that repo's desk config, or run desk-env repo set <repo> ${r.name}=on|off.`
    : 'A machine setting, in this computer\'s machine profile.';
  return `${r.name}, shipped ${r.shipped}: ${r.what}.\n${where} Here it reads ${r.here ?? `${r.value}, from ${r.source}`}.`;
}

const DESK_ENV = join(dirname(fileURLToPath(import.meta.url)), 'desk-env-cli.mjs');
// The desk-env run that sets `name` to `want`: in this computer's machine profile, or with `slug` in
// that repo's config.
export const switchArgs = (name, want, slug = null) => (slug ? ['repo', 'set', slug, `${name}=${want}`] : ['machine', 'set', `${name}=${want}`]);
export const optInArgs = (name) => switchArgs(name, 'on');
// What o sets the selected row to: the opposite of its value in the machine profile, or with `repo`
// (one of withValues' `repos`) in that repo's config.
export const switchTo = (setting, repo = null) => ((repo ? repo.value : setting.machine?.value ?? setting.value) === 'on' ? 'off' : 'on');

// What a switch's write did, read back from the file it wrote: `r` is the desk-env run ({ code, out,
// err }), `slug` the repo whose config it set, null for the machine profile. On success the setting is
// marked seen. -> { ok, said }
export function switchResult(name, want, r, { slug = null, profile = machineProfilePath(), file = whatsNewFile(), day = localDay() } = {}) {
  forgetMachineProfile();
  if (r.code !== 0) {
    const why = String(r.err || r.out || '').trim().split('\n').filter(Boolean).at(-1) ?? `desk-env exited ${r.code}`;
    return { ok: false, said: `Not turned ${want}: ${why.replace(/^nothing written: /, '').replace(/^desk-env repo set: /, '')}` };
  }
  const wrote = /^wrote (.+?)(?: \(previous copy: [^)]+\))?$/m.exec(String(r.out ?? ''))?.[1];
  const backup = /\(previous copy: ([^)]+)\)/.exec(String(r.out ?? ''))?.[1];
  const kept = backup ? `, the previous copy kept as ${backup}` : '';
  if (slug) {
    const [x] = repoBehaviours(name, configuredRepos(undefined, { tolerant: true }).filter((p) => p.slug === slug));
    const there = x ? repoName(x) : slug;
    if (x?.value !== want || x.source !== 'repo config') return { ok: false, said: `Not turned ${want}: ${there}'s config reads ${name} as ${x?.value ?? 'unset'} after the write.` };
    markSeen(file, name, day);
    return { ok: true, said: `✓ ${name} is ${want} in ${there}. Saved in ${wrote ?? `${there}'s config`}${kept}.` };
  }
  const now = profileValue(readProfile(profile), name);
  if (now !== want) return { ok: false, said: `Not turned ${want}: ${profile} reads ${name} as ${now ?? 'unset'} after the write.` };
  markSeen(file, name, day);
  return { ok: true, said: `✓ ${name} is ${want} here. Saved in ${profile}${kept}.` };
}
// What an opt-in's write did: switchResult for on, in the machine profile.
export const optInResult = (name, r, opts = {}) => switchResult(name, 'on', r, { ...opts, slug: null });

// `desk-q whats-new on <setting>`: the write, its read-back and the seen mark, in one call. -> { ok, said }
export function optIn(name, { day = localDay() } = {}) {
  const row = behaviourOf(name);
  if (!row) return { ok: false, said: `${name} is not a behaviour setting. Settings: ${BEHAVIOURS.map((b) => b.name).join(', ')}.` };
  const on = alreadyOn(name, { day });
  if (on) return { ok: true, said: on };
  let r;
  try { r = { code: 0, out: execFileSync(process.execPath, [DESK_ENV, ...optInArgs(name)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), err: '' }; }
  catch (e) { r = { code: e.status ?? 1, out: String(e.stdout ?? ''), err: String(e.stderr ?? e.message) }; }
  return optInResult(name, r, { day });
}
