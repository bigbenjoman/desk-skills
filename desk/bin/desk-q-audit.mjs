// desk-q audit's checks: what desk-q shows for one repo, held against the queue, the last pass's
// line in passes.jsonl and the session registry. desk-q.mjs auditInput renders every view and gathers
// what each check reads; the checks here are pure, so a test feeds them a fixture of its own.
//
//   counts      each header count (the Queue's counts line as shown, and the repo JSON's running,
//               ready, merging, waiting, needs_you, for_session) equals the rows the Queue shows under
//               that section, and each section's heading count equals its rows
//   workers     the workers shown running (local and cloud) equal the live worker sessions (the
//               registry's sessions of running tickets and the base conflict fix, and each running
//               ticket whose log was written in the last 2 minutes, as the pass reads it) plus the cloud
//               sessions in use, leaving out a ticket whose worker said it finished, which desk-q shows
//               finishing while its session exits; skipped when the registry cannot be read
//   pass-running  the audited batch's local workers shown running equal those its last pass's line names
//               (passes.jsonl `workers`, counted by the same rule: passWorkers), or its `running` on a
//               line from before that. Only the workers running as that pass ended count (ranAtPass): one
//               started since is left out, and one ended since still counts. Skipped for a line without
//               either field, and for a batch a pass (or queue.mjs stop) is under way on: its last line is
//               then older than the count shown (olderPasses)
//   ready-hold  every ready row's hold matches the hold the last pass recorded for that ticket
//               (passes.jsonl `held_by`); skipped for a line from before the field
//   finishing   no row reads finishing whose ticket has a fix try queued and not started
//   conflict    a PR in conflict with both conflict tries made and none in flight shows as needs you
//               (or stuck), its Queue row or its own screen naming a file the last pass read it in conflict on,
//               or saying the reason that pass recorded for naming none
//   cap         the last pass started no worker past the cap it recorded it ran under (`cap.effective`,
//               from the §3b cap it read as it started), and the cap shown, on the Queue's header and
//               on home's row, is not above that cap (where it ran under the config read now, else
//               config's), and says why where it is below it or differs from config
//   needs       home's needs-you count is one figure: the header's "◆ N tickets need you", the sum of the
//               table's NEEDS YOU cells (put-off counts beside them left out) and the key line's
//               "asks you about N" agree; the key line is skipped where home does not show it
//   width       no line of any view is wider than the terminal the audit renders at
//   render      every view renders, as text and as JSON
//   tools       the outside programs desk-q's keys run (the page opener for v, o and g, a clipboard
//               command for y) can run on this machine (desk-q-model.mjs keysBroken); a break names the keys
//
// auditViews(input) -> [{ invariant, text }], one per break, [] when clean. logBreaks, below, is what
// a pass does with them, and the one write here.
import { cutText } from './cut-text.mjs';
import { baseFixKey } from './desk-env.mjs';
import {
  withDirLock,
  writeJsonAtomic,
} from './dir-lock.mjs';
import {
  addFindings,
  findingEntry,
  parseFinding,
} from './findings-log.mjs';
import {
  STAGE_TAIL,
  endedNormally,
  logStage,
  tailText,
} from './harvest.mjs';
import { capExceeded } from './pass-metrics.mjs';
import {
  FRESH_LOG_MS,
  runningHere,
  runsInCloud,
} from './pass/shared.mjs';
import {
  readFileSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';

export const INVARIANTS = ['render', 'counts', 'workers', 'pass-running', 'ready-hold', 'finishing', 'conflict', 'cap', 'needs', 'width', 'tools'];
// The invariants whose break stops a desk-q key working, not only misreports something.
const STOPS_KEYS = new Set(['tools']);

// The Queue's sections, as repoParts heads them, and the repo JSON field that counts each.
export const SECTIONS = [['running', 'Running'], ['ready', 'Ready'], ['merging', 'Merging'], ['waiting', 'Waiting'],
  ['needs_you', 'Needs you'], ['for_session', 'For a session'], [null, 'For your information'], ['put_off', 'Put off'], [null, 'Behind what you put off']];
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
// collision, memory, lock, usage, slots, archive or other, `none` for a row with no hold. A hold on every
// spawn is read by the cause it names first, never by its detail's words: the machine budget's names the
// memory ceiling, yet the pass records it as slots, as it does the repo's shared cap. A worker count of 0
// is slots too: the batch has no slot to start in, which is how the pass records a ticket it leaves
// unspawned under that count, and a ready row the pass left out of its eligible tickets (one in a blocker
// cycle, one whose worker printed DONE) shows those words with nothing recorded. A fix try held on shared
// files that also waits on an archive names the files first, and reads as the collision the pass records.
export function shownHold(wait) {
  if (wait == null) return 'none';
  if (/^waits for you to archive cloud session /.test(wait)) return 'archive';
  // The pass leaves a ticket out of its candidates while its subscription has no credit, so it records no hold.
  if (/^waits for the .+ credit limit(, which resets |$)/.test(wait)) return 'none';
  if (/\(collides on |\(shared files\)/.test(wait)) return 'collision';
  if (/^workers set to 0$/.test(wait)) return 'slots';
  // The pass counts a ticket the test lock queue held under slots, as it would have started in one.
  if (/^held by the test lock queue\b/.test(wait)) return 'slots';
  const every = /^held with every spawn by (.*)/s.exec(wait);
  if (every) return /^memory\b/.test(every[1]) ? 'memory' : /^(the machine budget|the repo's shared cap)\b/.test(every[1]) ? 'slots' : 'other';
  if (/\bmemory\b/.test(wait)) return 'memory';
  if (/\b(test (lock|suite)|borrow lock)\b/.test(wait)) return 'lock';
  if (/\busage\b/.test(wait)) return 'usage';
  if (/^waits for (a worker|a machine slot|a cloud session) /.test(wait)) return 'slots';
  return 'other';
}

// The header's count of each Queue section, from the counts line as shown (desk-q countsLine), read up
// to its first bar, past which come the done count and the merge drivers' log lines: a state it leaves
// out counts 0. { 'Running': n, … }, keyed by SECTIONS' headings.
const HEADER_COUNTS = [
  ['Running', (t) => { const m = /(\d+) local · ☁ (\d+) cloud/.exec(t); return m ? Number(m[1]) + Number(m[2]) : num(/● (\d+) running/, t); }],
  ['Ready', (t) => num(/○ (\d+) ready/, t)],
  ['Merging', (t) => num(/▸ (\d+) merging/, t)],
  ['Waiting', (t) => num(/(\d+) waiting\b/, t)],
  ['Needs you', (t) => num(/◆ (\d+) tickets? needs? you/, t)],
  ['For a session', (t) => num(/(\d+) checks? for a session/, t)],
];
const num = (re, t) => Number(re.exec(t)?.[1] ?? 0);
export function headerCounts(text) {
  const t = String(text).split(' │ ')[0];
  return Object.fromEntries(HEADER_COUNTS.map(([name, f]) => [name, f(t)]));
}

// A running cloud ticket's session is in use until it is recorded abandoned: the pass watches one whose
// session id it could not record for its PR as well (pass.mjs startCloud).
const cloudInUse =(t) => !t?.cloud?.abandoned_at;

// Whether running ticket `t` holds a worker, the one test desk-q's screens and this audit share: a
// cloud session in use, or a local session the registry (`liveSids`, its live session ids) lists. A
// local ticket with no session recorded cannot be checked against the registry, so both sides count it
// as holding one. With the registry unread (`liveSids` null), a local ticket's answer is null: not known.
// One whose log was written in the last FRESH_LOG_MS (`fresh`) holds one whatever the registry lists, as
// the pass leaves it running (pass/advance.mjs): a worker the registry never listed, its spawn's pid
// never found, keeps writing its log while the pass counts it running. So does one paused at a usage
// limit (`usage_paused`): its session has exited, but the pass keeps it running, and counts it, until
// the limit lifts (pass/advance.mjs decideUsageLimit).
export const workerLive = (t, liveSids, fresh = false) => (runsInCloud(t) ? cloudInUse(t)
  : !t?.session_id || fresh || !!t.usage_paused || (liveSids ? liveSids.has(t.session_id) : null));
// Whether running ticket `t`'s worker has gone before a pass records it, by workerLive. `sids()` gives the
// registry's live session ids, read only for a ticket with a session to look up, so a build with none
// never runs claude. With the registry unread, a local ticket is never gone, nor is one whose log in
// `stateDir` is still being written (logFresh), which is read only once the registry says it has gone.
export const workerGone = (t, sids, stateDir = null) => t?.state === 'running'
  && workerLive(t, t.session_id ? sids() : null) === false && (runsInCloud(t) || !stateDir || !logFresh(stateDir, t.key));
// The keys of the local workers running in queue `q` as a pass ends, for its line's `workers`, by the rule
// desk-q shows one running by: no worker that said it finished or has gone, and the base conflict fix's.
// `readSids()` reads the session ids live now, at most once: a read from the pass's start lacks those it
// started.
export function passWorkers(q, stateDir, readSids) {
  let read;
  const sids = () => (read === undefined ? (read = readSids()) : read);
  const keys = Object.values(q.tickets ?? {}).filter((t) => runningHere(t)
    && logStage(join(stateDir, 'logs', `${t.key}.log`))?.done !== true && !workerGone(t, sids, stateDir)).map((t) => t.key);
  return q.base_fix?.running && baseFixLive(q, sids()) !== false ? [...keys, baseFixKey(q.base ?? 'base')] : keys;
}
// Whether ticket `t`, as desk-q reads it now, had a local worker running when the pass that wrote `line`
// ended, so a worker started or ended since never sets the count shown apart from that pass's. `running`
// and `finishing` are how its row shows, `done` whether its worker said it finished, and `loggedAt` when
// a finishing one's log was last written.
export function ranAtPass(t, line, { running = false, finishing = false, done = false, loggedAt = null } = {}) {
  const at = Date.parse(line?.at ?? ''), wrote = at + (Number(line?.duration_ms) || 0);
  const by = line?.workers ?? null;
  // Named: it runs still, or ended since, which its ticket's last write dates.
  if (by?.includes(t.key)) return runningHere(t) || Date.parse(t.updated_at ?? '') >= wrote;
  if (by && Date.parse(t.running_at ?? '') >= wrote) return false;
  // A line from before `workers` counted one that said it finished, or whose log was written as it ran.
  if (runningHere(t)) return running || (!by && finishing && (done || (loggedAt ?? -Infinity) >= at - FRESH_LOG_MS));
  // Not named by the line: a stop since, never of a cloud session, which held no local worker.
  return t.state === 'parked' && t.park?.kind === 'stopped' && !runsInCloud(t)
    && t.cloud?.abandoned_at !== t.park.since && Date.parse(t.park.since) >= wrote;
}
// When ticket `key`'s worker log in `stateDir` was last written, in ms, or null with no log.
export const logWrittenAt = (stateDir, key) => { try { return statSync(join(stateDir, 'logs', `${key}.log`)).mtimeMs; } catch { return null; } };
// Whether it was written in the last FRESH_LOG_MS and has not ended: workerLive's `fresh`. The pass
// leaves such a worker running whatever the registry lists, and harvests one whose log ended
// (pass/advance.mjs, its `killed` test). Read against the clock, as the registry is read live; the
// text only when fresh, and only its last STAGE_TAIL bytes, which hold its last turn.
export const logFresh = (stateDir, key, now = Date.now()) => {
  const at = logWrittenAt(stateDir, key);
  if (at == null || now - at >= FRESH_LOG_MS) return false;
  try { return !endedNormally(tailText(join(stateDir, 'logs', `${key}.log`), STAGE_TAIL)); } catch { return false; }
};
// Whether queue `q`'s base conflict fix holds a worker: it is running and the registry lists its
// session; null where one runs and the registry is unread.
export const baseFixLive = (q, liveSids) => (!q?.base_fix?.running ? false : liveSids ? liveSids.has(q.base_fix.running) : null);

// Home's three needs-you figures, from its plain lines (head, rows and foot, as desk-q overviewParts
// draws them): `header` the first line's count, `cells` each repo row's NEEDS YOU count, read up to the
// column's right-aligned heading with any "(+N put off)" left out, and `key` the key line's count, null
// where home shows no key line. -> { header, cells: [{ name, n }], key }, or null with no header line.
export function homeNeedsOf({ head, rows, foot }) {
  const top = head.find((l) => /^◆ (\d+ tickets? needs? you|nothing needs you)/.test(l));
  if (top == null) return null;
  const header = num(/^◆ (\d+) tickets? needs? you/, top);
  const cols = head.find((l) => l.includes(' NEEDS YOU'));
  const end = cols == null ? -1 : cols.indexOf(' NEEDS YOU') + ' NEEDS YOU'.length;
  const cells = end < 0 ? [] : rows.flatMap((l) => {
    const m = /^ {2}(\S+) /.exec(l), c = !l.includes('queue unreadable:') && /(\d+)(?: \(\+\d+ put off\))?$/.exec(l.slice(0, end));
    return m && c ? [{ name: m[1], n: Number(c[1]) }] : [];
  });
  const k = /asks you about (?:the (1) ticket|all (\d+))/.exec(foot.join(' '));
  return { header, cells, key: k ? Number(k[1] ?? k[2]) : null };
}

// The live sessions of a place's batches: each running ticket that holds a worker (workerLive) and
// each batch's base conflict fix that does (baseFixLive). A batch's `fresh` holds the keys of its
// running tickets whose log was written in the last FRESH_LOG_MS, and its `finished` those whose worker
// said it finished (its log's last marker, desk-q-model.mjs rowStage `done`): desk-q shows such a row
// finishing and counts no worker for it while its session exits, so neither does this.
export function liveWorkers(batches, liveSids) {
  let local = 0, cloud = 0;
  for (const b of batches) {
    for (const t of b.tickets ?? []) {
      if (t?.state !== 'running' || b.finished?.has(t.key) || !workerLive(t, liveSids, !!b.fresh?.has(t.key))) continue;
      if (runsInCloud(t)) cloud += 1; else local += 1;
    }
    if (baseFixLive(b, liveSids)) local += 1;
  }
  return { local, cloud };
}

const NAMED_HOLDS = ['memory', 'lock', 'usage', 'archive'];

// A screen's text with its line breaks and side bars as single spaces, so a reason wrapped over lines reads whole.
const unwrapped = (text) => String(text ?? '').replace(/[\s▌]+/g, ' ');

const checks = {
  render: (v) => (v.renders ?? []).map((r) => `${r.view} does not render: ${r.error}`),

  counts(v) {
    if (!v.queueRows) return [];
    const s = sectionsOf(v.queueRows);
    const out = [];
    for (const [name, sec] of Object.entries(s)) if (sec.n !== sec.rows) out.push(`${name} is headed ${sec.n} but shows ${sec.rows} row${sec.rows === 1 ? '' : 's'}`);
    if (v.countsLine != null) {
      for (const [name, n] of Object.entries(headerCounts(v.countsLine))) {
        const rows = s[name]?.rows ?? 0;
        if (n !== rows) out.push(`the header line shows ${n} ${name.toLowerCase()} but ${name} shows ${rows} row${rows === 1 ? '' : 's'}`);
      }
    }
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
    if (local !== live.local) out.push(`${local} local worker${local === 1 ? '' : 's'} shown running, but ${live.local} live worker${live.local === 1 ? '' : 's'} (in the registry, or writing its log)`);
    if (cloud !== live.cloud) out.push(`${cloud} cloud worker${cloud === 1 ? '' : 's'} shown running, but ${live.cloud} cloud session${live.cloud === 1 ? '' : 's'} in use`);
    return out;
  },

  // A pass runs the audit of its own batch straight after writing its line, so the queue it counted is
  // the one shown (auditInput passRunning).
  'pass-running': (v) => (v.passRunning ?? []).filter((b) => Number.isInteger(b.pass) && !b.older && b.shown !== b.pass)
    .map((b) => `${b.name} shows ${b.shown} local worker${b.shown === 1 ? '' : 's'} running, but its last pass counted ${b.pass} running`),

  'ready-hold': (v) => (v.ready ?? []).flatMap((x) => {
    if (!x.heldBy) return [];
    const shown = shownHold(x.wait), last = x.heldBy[x.key] ?? 'none';
    // The pass and the screen count slots apart (the pass its batch's own, the screen the machine's too,
    // and a slot frees between them), so slots and no hold match either way. A screen's worker count of
    // 0 ("workers set to 0", read as slots) so matches the pass's slots, or nothing recorded on a ready
    // row the pass left out of its eligible tickets. Anything else must name the same hold: a collision,
    // memory, lock or usage on one side only breaks, so does another spawn hold the pass kept that the
    // screen shows as no hold, and a hold the screen names that the pass held nothing on.
    const named = (h) => h === 'collision' || NAMED_HOLDS.includes(h);
    const breaks = ((named(last) || named(shown)) && last !== shown) || (last === 'other' && shown === 'none') || (last === 'none' && shown === 'other');
    return breaks ? [`${x.key} shows ${x.wait == null ? 'no hold' : `"${x.wait}"`}, but the last pass held it on ${last}`] : [];
  }),

  finishing: (v) => (v.finishing ?? []).filter((x) => x.fix && !x.fix.finished && !x.fix.started)
    .map((x) => `${x.key} shows finishing while its fix try is queued`),

  conflict: (v) => (v.spent ?? []).flatMap((x) => {
    const what = `${x.key}'s PR #${x.pr} is in conflict with no conflict tries left`;
    if (x.group !== 'needs') return [`${what}, but shows ${x.group}`];
    if (!x.files.length && !x.unlisted) return [`${what}, and no pass recorded its conflicting files to name`];
    if (!x.files.length) return unwrapped(x.row).toLowerCase().includes(unwrapped(x.unlisted).toLowerCase()) ? [] : [`${what}, but neither its row nor its screen says why its files are not listed (${x.unlisted})`];
    return x.files.some((f) => x.row?.includes(f)) ? [] : [`${what}, but neither its row nor its screen names its conflicting files (${x.files.join(', ')})`];
  }),

  // The pass is held to the cap it recorded, the one in force as it started (pass-metrics.mjs
  // effectiveCap), and each screen to showing that cap, with config's beside it where they differ, or
  // unknown where no pass recorded one.
  cap(v) {
    const p = v.passCap;
    const over = capExceeded(p) ? [`the last pass started ${p.started} worker(s) beside ${p.running} running, past the cap of ${p.effective} it ran under`] : [];
    const want = Number.isInteger(p?.effective) ? String(p.effective) : 'unknown';
    return [...over, ...(v.capLines ?? []).flatMap(({ view, line }) => {
      const m = /\bcap (\d+|unknown)( \(([^)]*)\))?/.exec(line);
      if (!m) return [`the cap is not on ${view}'s line: ${line}`];
      const shown = m[1];
      if (shown !== want) return [`${view} shows cap ${shown}, but ${want === 'unknown' ? 'no pass recorded one' : `the last pass ran under ${want}`}`];
      if (want !== 'unknown' && shown !== String(v.configCap) && !m[3]) return [`${view} shows cap ${shown} without why it differs from config's ${v.configCap}`];
      return [];
    })];
  },

  needs(v) {
    const h = v.homeNeeds;
    if (!h) return [];
    const sum = h.cells.reduce((a, c) => a + c.n, 0);
    if (sum === h.header && (h.key == null || h.key === h.header)) return [];
    const cells = h.cells.length ? ` (${h.cells.map((c) => `${c.name} ${c.n}`).join(', ')})` : '';
    return [`home's needs-you counts disagree: the header counts ${h.header}, the NEEDS YOU cells add up to ${sum}${cells}${h.key == null ? '' : `, the key line asks you about ${h.key}`}`];
  },

  width: (v) => (v.lines ?? []).filter((l) => l.text.length > v.width)
    .map((l) => `${l.view} has a line ${l.text.length} wide at ${v.width} columns: ${cutText(l.text, 60)}…`),

  tools: (v) => v.tools ?? [],
};

// What desk-q audit says of each batch whose last pass's figure is older than the count shown (a pass
// under way on it), in place of holding the two against each other.
export const olderPasses = (passRunning) => (passRunning ?? []).filter((b) => b.older && Number.isInteger(b.pass) && b.shown !== b.pass)
  .map((b) => `pass-running not checked for ${b.name}: a pass is under way, so its last pass's ${b.pass} running is older than the ${b.shown} shown`);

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

// What a pass's run of desk-q audit came to, from spawnSync's result `a`: { breaks } where it ran
// (none when clean), else { why } it did not. Node exits 1 on its own when a module fails to load, so
// an exit 1 that names no break did not run either.
export function auditOutcome(a, timeoutMs) {
  const breaks = a.status === 1 ? parseBreaks(a.stdout) : [];
  if (a.error) return { why: a.error.message };
  if (a.signal) return { why: `no answer within ${timeoutMs / 1000}s` };
  if ((a.status !== 0 && a.status !== 1) || (a.status === 1 && !breaks.length)) return { why: `exited ${a.status}: ${String(a.stderr ?? '').trim().split('\n').pop()}` };
  return { breaks };
}

// The line a pass prints for every audit outcome: promises.mjs reads any but "did not run" as the audit running.
export function auditLine(id, { why, breaks = [] }, log) {
  if (why) return `desk-q audit: did not run for ${id} (${why})`;
  if (!breaks.length) return `desk-q audit: ${id} clean`;
  try {
    const fresh = log(breaks);
    return `desk-q audit: ${breaks.length} break${breaks.length === 1 ? '' : 's'} in ${id}${fresh.length ? `, ${fresh.join(', ')} logged as a desk finding` : ', each logged as a desk finding already today'}`;
  } catch (e) { return `desk-q audit: ${breaks.length} break(s) in ${id} not logged as a desk finding (${String(e?.message ?? e).split('\n')[0]})`; }
}

// Logs each invariant `breaks` names as a desk finding in the findings log of the batch's state folder
// `findingsDir` (desk-findings.mjs, which files it against desk-skills), at most once per invariant
// per local day `day` (YYYY-MM-DD), kept in the repo's standing state folder `repoState` as
// audit-logged.json. The standing batch's pass and a named batch's share that file and run apart, so
// it is read, decided and written under its lock.
//   -> the invariants logged now
const loggedPath = (repoState) => join(repoState, 'audit-logged.json');
export function logBreaks(repoState, breaks, { repo, day, findingsDir, now = Date.now() }) {
  return withDirLock(`${loggedPath(repoState)}.lock`, () => {
    let logged = {};
    try { logged = JSON.parse(readFileSync(loggedPath(repoState), 'utf8')) ?? {}; } catch { /* none logged yet */ }
    const by = new Map();
    for (const b of breaks) by.set(b.invariant, [...(by.get(b.invariant) ?? []), b.text]);
    const fresh = [...by.keys()].filter((inv) => logged[inv] !== day);
    const at = new Date(now).toISOString();
    // parseFinding holds each to the log's limits, as it does a worker's DESK_FINDING. A break that stops
    // keys working is filed serious whatever the filing model calls it (desk-findings.mjs checkGroups).
    addFindings(fresh.map((inv) => ({ ...findingEntry({ source: 'desk-q-audit', at, finding: parseFinding(JSON.stringify({
      what: `desk-q audit found ${repo}'s ${inv} invariant broken${by.get(inv).length > 1 ? ` ${by.get(inv).length} times` : ''}`,
      evidence: by.get(inv),
      fix: `Make desk-q's views keep the ${inv} invariant (desk-q-audit.mjs names what it checks); desk-q audit ${repo} lists every break.`,
    })).finding }), ...(STOPS_KEYS.has(inv) ? { label: 'serious' } : {}) })), findingsDir);
    for (const inv of fresh) logged[inv] = day;
    if (fresh.length) writeJsonAtomic(loggedPath(repoState), logged);
    return fresh;
  });
}
