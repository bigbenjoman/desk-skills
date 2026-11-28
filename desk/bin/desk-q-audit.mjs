// desk-q audit's checks (#1748): what desk-q shows for one repo, held against the queue, the last pass's
// line in passes.jsonl and the session registry. desk-q.mjs auditInput renders every view and gathers
// what each check reads; the checks here are pure, so a test feeds them a fixture of its own.
//
//   counts      each header count (repo JSON's running, ready, merging, waiting, needs_you,
//               after_merge) equals the rows the Queue shows under that section, and each section's
//               heading count equals its rows
//   workers     the workers shown running (local and cloud) equal the live worker sessions (the
//               registry's sessions of running tickets and the base conflict fix) plus the cloud
//               sessions in use; skipped when the registry cannot be read
//   ready-hold  every ready row's hold matches the hold the last pass recorded for that ticket
//               (passes.jsonl `held_by`); skipped for a line from before the field
//   finishing   no row reads finishing whose ticket has a fix try queued and not started
//   cap         the cap shown equals the cap the last pass ran under (its `cap.effective`, else
//               config's), and says why where that differs from config
//   width       no line of any view is wider than the terminal the audit renders at
//   render      every view renders, as text and as JSON
//
// auditViews(input) -> [{ invariant, text }], one per break, [] when clean. logBreaks, below, is what
// a pass does with them, and the one write here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addAsk } from './asks.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { cloudSessionLive, runsInCloud } from './pass/shared.mjs';

export const INVARIANTS = ['render', 'counts', 'workers', 'ready-hold', 'finishing', 'cap', 'width'];

// The Queue's sections, as repoParts heads them, and the repo JSON field that counts each.
export const SECTIONS = [['running', 'Running'], ['ready', 'Ready'], ['merging', 'Merging'], ['waiting', 'Waiting'],
  ['needs_you', 'Needs you'], ['after_merge', 'Checks after merge'], [null, 'Put off']];
const HEADING = new RegExp(`^  (${SECTIONS.map(([, n]) => n).join('|')}) · (\\d+)$`);

// The Queue's rows (plain text, in order) as { name: { n, rows } }: each heading's count and the rows
// under it, up to the next heading.
export function sectionsOf(rows) {
  const out = {};
  let cur = null;
  for (const text of rows) {
    const m = HEADING.exec(text);
    if (m) { cur = out[m[1]] = { n: Number(m[2]), rows: 0 }; continue; }
    if (cur) cur.rows += 1;
  }
  return out;
}

// The hold a ready row's wait words (desk-q startWait) name, as pass-metrics.mjs heldBy's reasons:
// collision, slots or other, `none` for a row with no hold.
export function shownHold(wait) {
  if (wait == null) return 'none';
  if (/\(collides on |\(shared files\)/.test(wait)) return 'collision';
  if (/^waits for (a worker|a machine slot|a cloud session) /.test(wait)) return 'slots';
  return 'other';
}

// The live sessions of a place's batches: each running ticket on this computer whose session the
// registry holds, each batch's running base conflict fix it holds, and each running ticket in a cloud
// session that is in use (pass/shared.mjs runsInCloud, cloudSessionLive).
export function liveWorkers(batches, liveSids) {
  let local = 0, cloud = 0;
  for (const b of batches) {
    for (const t of b.tickets ?? []) {
      if (t?.state !== 'running') continue;
      if (runsInCloud(t)) { if (cloudSessionLive(t)) cloud += 1; } else if (t.session_id && liveSids.has(t.session_id)) local += 1;
    }
    if (b.base_fix?.running && liveSids.has(b.base_fix.running)) local += 1;
  }
  return { local, cloud };
}

const SPAWN_HOLDS = ['memory', 'lock', 'usage', 'other'];

const checks = {
  render: (v) => (v.renders ?? []).map((r) => `${r.view} does not render: ${r.error}`),

  counts(v) {
    if (!v.queueRows) return [];
    const s = sectionsOf(v.queueRows);
    const out = [];
    for (const [name, sec] of Object.entries(s)) if (sec.n !== sec.rows) out.push(`${name} is headed ${sec.n} but shows ${sec.rows} row${sec.rows === 1 ? '' : 's'}`);
    const repo = v.repoJson?.repo;
    if (repo && !repo.error) {
      for (const [field, name] of SECTIONS) {
        if (!field || typeof repo[field] !== 'number') continue;
        const rows = s[name]?.rows ?? 0;
        if (repo[field] !== rows) out.push(`the header counts ${repo[field]} ${field.replace('_', ' ')} but ${name} shows ${rows} row${rows === 1 ? '' : 's'}`);
      }
    }
    return out;
  },

  workers(v) {
    if (!v.workers || !v.liveSids) return [];
    const live = liveWorkers(v.batches ?? [], v.liveSids);
    const { local, cloud } = v.workers;
    const out = [];
    if (local !== live.local) out.push(`${local} local worker${local === 1 ? '' : 's'} shown running, but ${live.local} live worker session${live.local === 1 ? '' : 's'} in the registry`);
    if (cloud !== live.cloud) out.push(`${cloud} cloud worker${cloud === 1 ? '' : 's'} shown running, but ${live.cloud} cloud session${live.cloud === 1 ? '' : 's'} in use`);
    return out;
  },

  'ready-hold': (v) => (v.ready ?? []).flatMap((x) => {
    if (!x.heldBy) return [];
    const shown = shownHold(x.wait), last = x.heldBy[x.key] ?? 'none';
    // The pass and the screen count slots apart (the pass its batch's own, the screen the machine's too,
    // and a slot frees between them), so a slot hold matches either way: a collision shown on one side
    // only breaks, and so does a spawn hold the pass kept that the screen shows as no hold at all.
    const breaks = (last === 'collision') !== (shown === 'collision') || (shown === 'none' && SPAWN_HOLDS.includes(last));
    return breaks ? [`${x.key} shows ${x.wait == null ? 'no hold' : `"${x.wait}"`}, but the last pass held it on ${last}`] : [];
  }),

  finishing: (v) => (v.finishing ?? []).filter((x) => x.fix && !x.fix.finished && !x.fix.started)
    .map((x) => `${x.key} shows finishing while its fix try is queued`),

  cap(v) {
    if (v.capLine == null) return [];
    const m = /· cap (\d+)( \(([^)]*)\))?/.exec(v.capLine);
    if (!m) return [`the cap is not on the header line: ${v.capLine}`];
    const shown = Number(m[1]), want = Number.isInteger(v.passCap?.effective) ? v.passCap.effective : v.configCap;
    if (shown !== want) return [`the cap shows ${shown}, but the last pass ran under ${want}`];
    if (want !== v.configCap && !m[3]) return [`the cap shows ${shown} without why it differs from config's ${v.configCap}`];
    return [];
  },

  width: (v) => (v.lines ?? []).filter((l) => l.text.length > v.width)
    .map((l) => `${l.view} has a line ${l.text.length} wide at ${v.width} columns: ${l.text.slice(0, 60)}…`),
};

export function auditViews(v) {
  return INVARIANTS.flatMap((invariant) => checks[invariant](v).map((text) => ({ invariant, text })));
}

// ---- each pass's audit (pass.mjs) --------------------------------------------------------------
// desk-q audit's output as breaks, [{ invariant, text }]: each "<invariant>: <text>" line it printed.
export function parseBreaks(out) {
  return String(out ?? '').split('\n').flatMap((l) => {
    const m = /^([a-z-]+): (.+)$/.exec(l);
    return m && INVARIANTS.includes(m[1]) ? [{ invariant: m[1], text: m[2] }] : [];
  });
}

// Logs each invariant `breaks` names as a needs-you ask of kind desk-bug in the repo's standing state
// folder `repoState`, at most once per invariant per local day `day` (YYYY-MM-DD), kept in
// <repoState>/audit-logged.json. Until the findings log (#1592) lands, that ask is the desk finding.
//   -> the invariants logged now
const loggedPath = (repoState) => join(repoState, 'audit-logged.json');
export function logBreaks(repoState, breaks, { repo, day, now = Date.now() }) {
  let logged = {};
  try { logged = JSON.parse(readFileSync(loggedPath(repoState), 'utf8')) ?? {}; } catch { /* none logged yet */ }
  const by = new Map();
  for (const b of breaks) by.set(b.invariant, [...(by.get(b.invariant) ?? []), b.text]);
  const fresh = [...by.keys()].filter((inv) => logged[inv] !== day);
  for (const inv of fresh) {
    const texts = by.get(inv);
    addAsk(repoState, `desk bug: desk-q audit found ${repo}'s ${inv} invariant broken: ${texts[0]}${texts.length > 1 ? ` (and ${texts.length - 1} more)` : ''}. `
      + `Run desk-q audit ${repo} for every break, and raise it against desk-skills.`, now, { kind: 'desk-bug', invariant: inv });
    logged[inv] = day;
  }
  if (fresh.length) writeJsonAtomic(loggedPath(repoState), logged);
  return fresh;
}
