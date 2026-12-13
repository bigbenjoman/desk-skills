// What a gate's window leaves out, and what a gate row needs before it can be judged (gate-report.mjs,
// phase-gate.mjs). Read-only.
//
// Usage pauses: a repo's workers are usage-paused from the ledger event that sets a running ticket's
// `usage_paused` until the one that clears it or takes the ticket out of running; the repo's pauses are
// those spans merged. A window keeps its active time: from the local day its repo's ledger starts (the
// days before are unreadable) to its end, less the paused spans.
//
// Progress spells: each progress wait a ticket's ledger opens (pass/deadlines.mjs `progress`), from its
// first waiting event to its waited, or to a waiting event naming another stage or head, which replaces
// it. A spell's time is its wait's last `since`: a wait's start moves with progress until it is
// escalated, so it is the start a NOT PROGRESSING flag, one spell escalated, carries.
//
// Holds: how long each broker-granted test lock lease was held, from its grant line to the release,
// lapse or force-release line with the same id.
//
// A gate row's `requires`, { machine: { <row>: <value> }, levers: { <lever>: <word> }, config: { <id>:
// <value> } }, names what must be in force for the whole window before the gate is judged at all. A lever
// is read from the repo's lever log (its state at the window's start and every change in it, `pinned`
// for an override to on or for the repo's levers row naming it). The lock-order row is read from the
// lease log: a wait line's order_mode, a would-serve line (shadow) and a pass-over line
// (fifo-repair-bounded); lease-kinds' slot entry from a test lock wait line's slot_mode, leaving out the
// express and repair lanes', which take no lease whatever the kind. A row is in force only where the last line
// before the window records it and no line in the window records anything else: a row nothing records,
// or one whose window start nothing shows, is not, whatever it is set to today.
//
// A row's `window_rule` and `criteria` are read as the clauses below; one desk does not read is never
// guessed at: the window rule throws, and a criterion leaves the gate not yet measurable.
import * as E from './desk-env.mjs';
import { LOCK_OF } from './admit-ledger.mjs';
import { rangeWindow } from './cache-report.mjs';
import { leverStatesIn } from './levers-auto.mjs';
import { isStateChange } from './lever-log.mjs';
import { lockOrderMode, parseLeaseKinds } from './machine.mjs';

const DAY_MS = 86_400_000;
const unset = (v) => v == null || v === 'null';
const day = (ms) => E.localDay(ms);
// The local midnight that starts `ms`'s day.
export const dayStartOf = (ms) => rangeWindow('day', `${day(ms)}..${day(ms)}`).from;

// ---- usage pauses ------------------------------------------------------------------------------
// The ledger events that take a ticket out of running, and so end its pause and its progress wait.
const ENDS = new Set(['finished', 'parked', 'failed', 'requeued']);

// `spans` [{ from, to }] (ms, `to` exclusive) sorted and merged where they touch or overlap.
export function mergeSpans(spans) {
  const out = [];
  for (const s of [...spans].filter((x) => x.to > x.from).sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && s.from <= last.to) last.to = Math.max(last.to, s.to);
    else out.push({ from: s.from, to: s.to });
  }
  return out;
}

// The spans a repo's ledger `events` (oldest first) show its workers usage-paused, merged; one still
// open runs to Infinity.
export function pausesIn(events) {
  const open = new Map(), spans = [];
  const close = (key, at) => { if (open.has(key)) { spans.push({ from: open.get(key), to: at }); open.delete(key); } };
  for (const ev of events) {
    const at = Date.parse(ev.at);
    if (!Number.isFinite(at)) continue;
    const f = ev.type === 'legacy_set' ? ev.data?.fields ?? {} : null;
    if (f && 'usage_paused' in f) {
      if (unset(f.usage_paused)) close(ev.key, at);
      else if (!open.has(ev.key)) open.set(ev.key, at);
    } else if ((f && f.state != null && f.state !== 'running') || ENDS.has(ev.type)) close(ev.key, at);
  }
  for (const from of open.values()) spans.push({ from, to: Infinity });
  return mergeSpans(spans);
}

export const pausedAt = (at, spans = []) => spans.some((s) => at >= s.from && at < s.to);
const overlap = (a, b, s) => Math.max(0, Math.min(b, s.to) - Math.max(a, s.from));

// Window `w`'s active time for one repo whose ledger starts at `from` (ms) with `pauses`: { from, ms,
// pausedMs }, `from` the start of the readable part.
export function activeOf(w, { from = null, pauses = [] } = {}) {
  const start = from == null ? w.from : Math.max(w.from, dayStartOf(from));
  if (!(w.to > start)) return { from: start, ms: 0, pausedMs: 0 };
  const pausedMs = pauses.reduce((n, s) => n + overlap(start, w.to, s), 0);
  return { from: start, ms: w.to - start - pausedMs, pausedMs };
}

// The time at which `ms` of active time has passed since `from`, with `pauses`; null while a pause it
// reaches is still open.
export function activeUntil(from, ms, pauses = []) {
  let t = from, left = ms;
  for (const s of mergeSpans(pauses)) {
    if (s.to <= t) continue;
    if (s.from >= t + left) break;
    left -= Math.max(0, s.from - t);
    if (s.to === Infinity) return null;
    t = s.to;
  }
  return t + left;
}

// ---- progress spells -----------------------------------------------------------------------------
// Each progress spell in a repo's ledger `events` (oldest first): [{ key, at }], `at` its wait's last since.
const spellId = (d) => JSON.stringify([d.stage ?? null, d.head ?? null, d.pushed ?? null]);
export function progressSpells(events) {
  const open = new Map(), out = [];
  for (const ev of events) {
    if (ev.type === 'waiting' && ev.data?.on === 'progress') {
      const id = spellId(ev.data), at = Date.parse(ev.data.since ?? ev.at);
      const cur = open.get(ev.key);
      if (cur?.id === id) { if (Number.isFinite(at)) cur.spell.at = at; continue; }
      open.delete(ev.key);
      if (!Number.isFinite(at)) continue;
      const spell = { key: ev.key, at };
      out.push(spell);
      open.set(ev.key, { id, spell });
    } else if ((ev.type === 'waited' && ev.data?.on === 'progress') || ENDS.has(ev.type)) open.delete(ev.key);
  }
  return out;
}

// ---- holds and what the lease log records of the modes ------------------------------------------
// Each test lock lease in the lease log's parsed lines that was granted and then let go: [{ at, hold_s,
// grant }], `grant` its grant line.
export function holdsIn(lines) {
  const grants = new Map(), out = [];
  for (const e of lines) {
    if (e?.kind !== 'slot' || !e.id || LOCK_OF[e.key] !== 'test') continue;
    if (e.event === 'grant') grants.set(e.id, e);
    else if (['release', 'lapse', 'force-release'].includes(e.event) && grants.has(e.id)) {
      const g = grants.get(e.id);
      grants.delete(e.id);
      const from = Date.parse(g.at), to = Date.parse(e.at);
      if (Number.isFinite(from) && to >= from) out.push({ at: from, hold_s: (to - from) / 1000, grant: g });
    }
  }
  return out;
}

// The lanes outside a pool (the light lock's express lane, the test lock's repair lane): a grant there
// takes no lease, so its line says nothing of the slot kind.
const LANES = new Set(['express', 'repair']);
// What one parsed lease log line records of a row `requires` can name: [{ key, at, value, source }].
export function modesSeen(e) {
  const at = Date.parse(e?.at);
  if (!Number.isFinite(at) || e?.kind !== 'slot') return [];
  if (e.event === 'would-serve') return [{ key: 'lock-order', at, value: 'shadow', source: 'would-serve' }];
  if (e.event === 'pass-over') return [{ key: 'lock-order', at, value: 'fifo-repair-bounded', source: 'pass-over' }];
  if (!Number.isFinite(e.wait_s)) return [];
  const slot = typeof e.slot_mode === 'string' && LOCK_OF[e.key] === 'test' && !LANES.has(e.lane);
  return [...(typeof e.order_mode === 'string' ? [{ key: 'lock-order', at, value: e.order_mode, source: 'wait' }] : []),
    ...(slot ? [{ key: 'lease-kinds slot', at, value: e.slot_mode, source: 'wait' }] : [])];
}

// ---- requires ----------------------------------------------------------------------------------------
const SECTIONS = ['machine', 'levers', 'config'];
// A gate row's `requires` as one entry per thing it names: [{ section, key, row, want }], lease-kinds split
// into one entry per kind. A section desk does not read is an entry with `unknown`.
export function requirements(requires) {
  const out = [];
  for (const [section, rows] of Object.entries(requires ?? {})) {
    for (const [row, want] of Object.entries(rows ?? {})) {
      if (!SECTIONS.includes(section)) out.push({ section, key: row, row, want: String(want), unknown: true });
      else if (section === 'machine' && row === 'lease-kinds') {
        for (const [kind, mode] of Object.entries(parseLeaseKinds(want).modes)) out.push({ section, key: `lease-kinds ${kind}`, row, want: mode });
      } else out.push({ section, key: row, row, want: String(want) });
    }
  }
  return out;
}

// A lever's state as `requires` words it: `pinned` for an override to on, `pinned <value>` for any other.
const leverWord = (st) => (!st ? 'off' : st.state === 'overridden' ? (st.value === 'on' ? 'pinned' : `pinned ${st.value}`) : st.state);
// Lever `name`'s word after the lever log's `events` (oldest first): `pinned` while the last levers row
// they record names it, as admission pins it whatever the log's own state for it; else that state.
function leverWordAfter(events, name) {
  const row = events.filter((e) => e.kind === 'row_change').at(-1);
  if (row && E.rowStates([String(row.after ?? 'none')])[name] === 'pinned') return 'pinned';
  return leverWord(leverStatesIn(events)[name]);
}
// Lever `name`'s words over window `w` from the lever log's `events`: [{ at, word }], the first its state
// as the window starts.
export function leverTimeline(events, name, w) {
  const sorted = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const before = sorted.filter((e) => Date.parse(e.at) < w.from);
  const out = [{ at: w.from, word: leverWordAfter(before, name) }];
  sorted.forEach((e, i) => {
    const at = Date.parse(e.at);
    if (at < w.from || at >= w.to || !(isStateChange(e, name) || e.kind === 'row_change')) return;
    const word = leverWordAfter(sorted.slice(0, i + 1), name);
    if (word !== out.at(-1).word) out.push({ at, word });
  });
  return out;
}

// Today's value of a machine or config row an entry names, or null.
export function valueNow(r, env = E) {
  try {
    if (r.section === 'machine') {
      const v = env.machineValue(r.row);
      if (r.row === 'lock-order') return lockOrderMode(v);
      if (r.row === 'lease-kinds') return parseLeaseKinds(v).modes[r.key.split(' ')[1]] ?? null;
      return v == null ? null : String(v);
    }
    if (r.section === 'config') { const v = env.configValue(r.row); return v == null ? null : String(Array.isArray(v) ? v[0] : v); }
  } catch { /* unreadable: null */ }
  return null;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const spanText = (xs) => (day(xs[0].at) === day(xs.at(-1).at) ? day(xs[0].at) : `${day(xs[0].at)}..${day(xs.at(-1).at)}`);

// Whether window `w` ran with every entry of `reqs` in force: { met, lines }, one line per entry, saying
// what records it. `seen` is modesSeen's records, `levers` the lever log's events (null where unread),
// `now(entry)` today's value, which is only said: it shows nothing about the window.
export function requiresCheck(reqs, w, { seen = [], levers = null, now = valueNow } = {}) {
  const lines = [];
  let met = true;
  for (const r of reqs) {
    const name = `${r.section} ${r.key}`;
    const miss = (why) => { met = false; lines.push(`${name} was not ${r.want} for the whole window: ${why}`); };
    if (r.unknown) { miss(`desk reads no history of ${r.section} rows`); continue; }
    if (r.section === 'levers') {
      if (!levers) { miss('the lever log was not read'); continue; }
      const off = leverTimeline(levers, r.key, w).filter((x) => x.word !== r.want);
      if (off.length) miss(off.map((x) => `${x.word} from ${new Date(x.at).toISOString()}`).join(', '));
      else lines.push(`${name}: ${r.want} for the whole window, by the lever log`);
      continue;
    }
    const recs = seen.filter((x) => x.key === r.key).sort((a, b) => a.at - b.at);
    const inside = recs.filter((x) => x.at >= w.from && x.at < w.to);
    const wrong = inside.filter((x) => x.value !== r.want);
    if (wrong.length) {
      const groups = new Map();
      for (const x of wrong) { const k = `${x.source}\0${x.value}`; groups.set(k, [...(groups.get(k) ?? []), x]); }
      miss([...groups.values()].map((xs) => `${plural(xs.length, `${xs[0].source} line`)} ${spanText(xs)} record ${xs[0].value}`).join('; '));
      continue;
    }
    const before = recs.filter((x) => x.at < w.from).at(-1);
    const iso = (ms) => new Date(ms).toISOString();
    if (!before) {
      const cur = now(r);
      miss(inside.length ? `no line before the window records it, so nothing shows it from ${iso(w.from)} to the first line in the window (${iso(inside[0].at)})`
        : `nothing records it before or over the window (it is ${cur ?? 'unset'} now, which shows nothing about the window)`);
      continue;
    }
    if (before.value !== r.want) { miss(`the last line before the window (${iso(before.at)}) records ${before.value}`); continue; }
    lines.push(`${name}: ${r.want} on the last line before the window (${iso(before.at)})${inside.length ? ` and on all ${plural(inside.length, 'line')} that record it in the window` : ', and no line in the window records it otherwise'}`);
  }
  return { met, lines };
}

// ---- window_rule -------------------------------------------------------------------------------------
// Its clauses, `;` apart: "starts at the later of the last measured ticket's install and the first worker
// start after the <day> usage pause", "usage-paused intervals excluded", "extends until the window holds
// <n> active days". The install is the first of desk's installs recorded at or after the last measured
// merge (release-watch.mjs releases.jsonl), leaving out one made while a release was pinned: an install
// otherwise moves to main's head, so it carries the merge.
const CLAUSES = [
  [/^starts at the later of the last measured ticket's install and the first worker start after the (\d{4}-\d\d-\d\d) usage pause$/, (m, r) => { r.pauseDay = m[1]; r.afterInstall = true; }],
  [/^usage-paused intervals excluded$/, (m, r) => { r.excludePauses = true; }],
  [/^extends until the window holds (\d+) active days?$/, (m, r) => { r.activeDays = Number(m[1]); }],
];
export function windowRule(text) {
  if (text == null) return null;
  const r = { pauseDay: null, afterInstall: false, excludePauses: false, activeDays: null };
  for (const clause of String(text).split(';').map((s) => s.trim()).filter(Boolean)) {
    const hit = CLAUSES.find(([re]) => re.test(clause));
    if (!hit) throw new Error(`window_rule clause "${clause}" is not one desk reads`);
    hit[1](hit[0].exec(clause), r);
  }
  return r;
}

// The window a rule gives from the last measured merge `last`, the repo's `pauses`, its worker starts
// `spawns` and desk's `installs` (ms): { from, to } (`to` null while a pause it reaches is open), or
// { unstarted: why }.
export function ruleWindow(rule, last, { pauses = [], spawns = [], installs = [] } = {}, windowDays = 7) {
  let from = last;
  if (rule.afterInstall) {
    const install = installs.filter((t) => t >= last).sort((a, b) => a - b)[0];
    if (install == null) return { unstarted: 'no install of desk is recorded since the last measured merge' };
    from = install;
  }
  if (rule.pauseDay) {
    const d = rangeWindow('day', `${rule.pauseDay}..${rule.pauseDay}`);
    const pause = mergeSpans(pauses).find((s) => s.to > d.from && s.from < d.to);
    if (pause?.to === Infinity) return { unstarted: `the ${rule.pauseDay} usage pause has not ended` };
    const after = pause ? pause.to : d.from;
    const start = spawns.filter((t) => t >= after).sort((a, b) => a - b)[0];
    if (start == null) return { unstarted: `no worker has started since the ${rule.pauseDay} usage pause` };
    from = Math.max(from, start);
  }
  const ms = (rule.activeDays ?? windowDays) * DAY_MS;
  return { from, to: rule.excludePauses ? activeUntil(from, ms, pauses) : from + ms };
}

// ---- criteria ----------------------------------------------------------------------------------------
// What a lock-wait-false-stalls row's criteria ask beyond gate 0 to 1's defaults: { minWaits: { repair?,
// standing? }, boundedOnly, perSpells, cut, hold: { maxUp, from, to } | null, unknown: [criteria desk
// does not measure] }.
const CRITERIA = [
  [/^repair lock wait p90 under one pass cycle(.*)$/, (m, r) => {
    const n = /at least (\d+) repair waits/.exec(m[1]);
    if (n) r.minWaits.repair = Number(n[1]);
    if (/bounded-order lines only/.test(m[1])) r.boundedOnly = true;
  }],
  [/^standing lock wait p90 not worse than the baseline(.*)$/, (m, r) => { const n = /at least (\d+) standing waits/.exec(m[1]); if (n) r.minWaits.standing = Number(n[1]); }],
  [/^false NOT PROGRESSING (?:hand-backs|flags)( per 100 progress spells)? down at least (\d+)% on the baseline\b/, (m, r) => { r.perSpells = !!m[1]; r.cut = Number(m[2]) / 100; }],
  [/^standing test-run hold p50 up at most (\d+)% on (\d{4}-\d\d-\d\d)\.\.(\d{4}-\d\d-\d\d)$/, (m, r) => { r.hold = { maxUp: Number(m[1]) / 100, from: m[2], to: m[3] }; }],
];
export function criteriaRules(criteria = []) {
  const r = { minWaits: {}, boundedOnly: false, perSpells: false, cut: null, hold: null, unknown: [] };
  for (const c of criteria ?? []) {
    const text = String(c).trim();
    const hit = CRITERIA.find(([re]) => re.test(text));
    if (hit) hit[1](hit[0].exec(text), r);
    else r.unknown.push(text);
  }
  return r;
}
