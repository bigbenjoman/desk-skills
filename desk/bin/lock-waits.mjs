// The test lock's waits, kept past the lease log's rotation (leases.mjs rotateLog), for a gate whose window
// is longer than the log's two files hold (gate-report.mjs).
//
//   <dir>/lock-waits/<YYYY-MM-DD>.jsonl   that UTC day's wait lines, as the lease log wrote them
//   <dir>/lock-waits/spans.json           [{ from, to }] in ms: the times the log was kept whole over, so a
//                                         day with no wait in it is told from a day whose waits were lost
//
// Both are kept KEEP_DAYS days. Each rotation keeps both of the log's files, so a rotation by an older
// release, which keeps nothing, loses waits only where two of them follow one another.
import { readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { LOCK_OF } from './admit-ledger.mjs';
import { writeJsonAtomic, writeTextAtomic } from './dir-lock.mjs';

const DAY_MS = 86_400_000;
export const KEEP_DAYS = 90;
export const waitsDir = (dir) => join(dir, 'lock-waits');
const spansFile = (dir) => join(waitsDir(dir), 'spans.json');
const DAY_FILE = /^\d{4}-\d\d-\d\d\.jsonl$/;

// Whether parsed lease log line `e` is a run of the test lock ending its wait: granted, or given up.
export const isTestWait = (e) => e?.kind === 'slot' && ['grant', 'gave-up'].includes(e.event) && LOCK_OF[e.key] === 'test'
  && Number.isFinite(Date.parse(e.at)) && Number.isFinite(e.wait_s) && e.wait_s >= 0;

const read = (file) => { try { return readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };
const parse = (line) => { try { return JSON.parse(line); } catch { return null; } };
const timeOf = (line) => Date.parse(parse(line)?.at ?? '');

// The log files' wait lines, [{ day, line }], and the span from the first line dated in them to the last,
// null with none.
function scan(texts) {
  const lines = texts.map((text) => text.split('\n').filter(Boolean));
  const waits = lines.flat().filter((l) => l.includes('"wait_s"')).flatMap((line) => {
    const e = parse(line);
    return isTestWait(e) ? [{ day: new Date(e.at).toISOString().slice(0, 10), line }] : [];
  });
  const dated = (l) => Number.isFinite(timeOf(l));
  const from = lines.map((ls) => timeOf(ls.find(dated) ?? '')).filter(Number.isFinite);
  const to = lines.map((ls) => timeOf(ls.findLast(dated) ?? '')).filter(Number.isFinite);
  return { waits, span: from.length ? { from: Math.min(...from), to: Math.max(...to) } : null };
}

const readSpans = (dir) => {
  const spans = parse(read(spansFile(dir)));
  return Array.isArray(spans) ? spans.filter((s) => Number.isFinite(s?.from) && Number.isFinite(s?.to)) : [];
};
// How far apart two spans may be and still follow one another: a kept span ends as the log rotates, and the
// process that rotates it writes the next log's first line straight after. A log lost between two holds far more.
const JOIN_MS = 60_000;
// `spans` in order, joined where they touch, overlap or follow one another.
function joined(spans) {
  const out = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && s.from <= last.to + JOIN_MS) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}

// Keeps the waits the log files `files` hold, before a rotation at `now` replaces one of them, under the
// store lock, so they are whole up to `now` however long ago their last line was. A line already kept
// is not kept again, so a rotation cut short is made again whole; the spans are written last. Throws where
// a file cannot be read or written, so the caller does not rotate.
export function keepWaits(dir, files, now = Date.now()) {
  const { waits, span } = scan(files.map(read));
  if (!span) return;
  const oldest = new Date(now - KEEP_DAYS * DAY_MS).toISOString().slice(0, 10);
  const days = Map.groupBy(waits.filter((w) => w.day >= oldest), (w) => w.day);
  for (const [day, ws] of days) {
    const file = join(waitsDir(dir), `${day}.jsonl`);
    const had = read(file);
    const kept = new Set(had.split('\n'));
    const fresh = ws.filter((w) => !kept.has(w.line));
    if (fresh.length) writeTextAtomic(file, `${had}${fresh.map((w) => `${w.line}\n`).join('')}`);
  }
  const start = Date.parse(oldest);
  const spans = joined([...readSpans(dir), { from: span.from, to: Math.max(span.to, now) }]).filter((s) => s.to > start).map((s) => ({ from: Math.max(s.from, start), to: s.to }));
  writeJsonAtomic(spansFile(dir), spans);
  for (const f of readdirSync(waitsDir(dir))) {
    if (DAY_FILE.test(f) && f < `${oldest}.jsonl`) try { unlinkSync(join(waitsDir(dir), f)); } catch { /* gone, or tried again next time */ }
  }
}

// Every wait kept and in the log files `files`, the live one first: { text, spans }, `text` their lines and
// `spans` the times they are whole over, the last open-ended as the live log is still written. The live log
// is read first and the kept days last, the way a rotation moves a line, so one made meanwhile loses none;
// a line met twice is taken once.
export function keptWaits(dir, files) {
  const { waits, span } = scan(files.map(read));
  let names = [];
  try { names = readdirSync(waitsDir(dir)).filter((f) => DAY_FILE.test(f)).sort(); } catch { /* none kept yet */ }
  const kept = names.flatMap((f) => read(join(waitsDir(dir), f)).split('\n').filter(Boolean));
  return { text: [...new Set([...kept, ...waits.map((w) => w.line)])].join('\n'),
    spans: joined([...readSpans(dir), ...(span ? [{ from: span.from, to: Infinity }] : [])]) };
}
