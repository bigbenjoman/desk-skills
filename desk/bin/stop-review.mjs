#!/usr/bin/env node
// The stop review: why worker sessions stopped, one class count against the window before, read from
// the stop rows every ended session leaves in <state>/workers/<key>.stops.jsonl (stop-row.mjs). The
// check-in digest carries it on the first page of each week (digest.mjs), and the merge backfill gives
// every merged PR a merge log line, so no merge goes unattributed.
//
//   stop-review.mjs [--since <n>d|<n>h]
//       this repo's batches' stop classes in the last window (7d unless given) against the one before.
//   stop-review.mjs backfill [--repo <owner/name>] [--limit <n>] [--dry-run]
//       for each PR GitHub shows merged (the newest <n>, 1000 unless given) with no merge log line
//       naming its outcome (merge-log.mjs latest), writes a `merged` line from GitHub's merged_by:
//       `hand` where that login is §1 GitHub handle, else `other`, dated when GitHub merged it.
//       A PR with a line already gets no second one.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as E from './desk-env.mjs';
import { EXIT } from './batch-state.mjs';
import { weekStart } from './day-keys.mjs';
import { latest, logPath, readLog, record } from './merge-log.mjs';

// The classes a stop row carries (stop-row.mjs), in the order the review lists them.
export const CLASSES = ['done', 'parked', 'handoff', 'killed', 'failed'];
export const WEEK_MS = 7 * 86_400_000;

// Every stop row under state folder `state`, each with `ticket` from its file's name; a torn line or an
// unreadable file gives none.
export function readStopRows(state) {
  const dir = join(state, 'workers');
  let names;
  try { names = readdirSync(dir).filter((n) => n.endsWith('.stops.jsonl')); } catch { return []; }
  return names.flatMap((n) => {
    let text;
    try { text = readFileSync(join(dir, n), 'utf8'); } catch { return []; }
    const ticket = n.slice(0, -'.stops.jsonl'.length);
    return text.split('\n').flatMap((l) => { if (!l) return []; try { const v = JSON.parse(l); return v && typeof v === 'object' ? [{ ticket, ...v }] : []; } catch { return []; } });
  });
}

// `rows`' counts per class over [from, to) (ms), with `inferred` the rows whose class had no end marker
// to read from, and `total`.
export function classCounts(rows, from, to) {
  const c = Object.fromEntries(CLASSES.map((k) => [k, 0]));
  let total = 0; let inferred = 0;
  for (const r of rows) {
    const t = Date.parse(r.at);
    if (!(t >= from && t < to)) continue;
    total++;
    if (r.end_marker_inferred) inferred++;
    const k = String(r.class);
    c[k] = (c[k] ?? 0) + 1;
  }
  return { classes: c, total, inferred };
}

// The window of `span` ms ending at `now` against the one before it: { now, before } (classCounts), or
// null when neither holds a row.
export function compare(rows, { now = Date.now(), span = WEEK_MS } = {}) {
  const cur = classCounts(rows, now - span, now);
  const prev = classCounts(rows, now - 2 * span, now - span);
  return cur.total || prev.total ? { now: cur, before: prev } : null;
}

const delta = (a, b) => (a === b ? 'same' : `${a > b ? '+' : ''}${a - b}`);
// The review as lines, one per class either window holds (CLASSES first, then any other a row names),
// then the total and the stops whose class was inferred: `- parked: 4 (week before 2, +2)`.
export function reviewLines(cmp, { label = 'week before' } = {}) {
  if (!cmp) return [];
  const { now: a, before: b } = cmp;
  const keys = [...CLASSES, ...Object.keys({ ...a.classes, ...b.classes }).filter((k) => !CLASSES.includes(k))];
  const line = (name, x, y) => `- ${name}: ${x} (${label} ${y}, ${delta(x, y)})`;
  return [
    ...keys.filter((k) => a.classes[k] || b.classes[k]).map((k) => line(k, a.classes[k] ?? 0, b.classes[k] ?? 0)),
    line('all stops', a.total, b.total),
    ...(a.inferred || b.inferred ? [line('class inferred (no end marker)', a.inferred, b.inferred)] : []),
  ];
}

// The week a check-in slot ('YYYY-MM-DDTHH:MM', local) falls in, by its Monday's day key.
export const weekOf = (slotId) => weekStart(String(slotId).slice(0, 10));

// `--since` as ms: <n>d or <n>h; null for anything else.
export function parseSince(s) {
  const m = /^([1-9][0-9]*)([dh])$/.exec(String(s ?? ''));
  return m ? Number(m[1]) * (m[2] === 'd' ? 86_400_000 : 3_600_000) : null;
}

// ---- the merge backfill --------------------------------------------------
// The merger a backfilled line names: `hand` for the person's own login, `other` for anyone else or none.
export const backfillBy = (login, hand) => (login && hand && login.toLowerCase() === String(hand).toLowerCase() ? 'hand' : 'other');

// Writes a `merged` line for each of `prs` (GitHub's merged PRs: { number, headRefOid, mergedAt,
// mergedBy: { login } }) the merge log at `path` has no outcome for (latest), in repo `repo`, `hand` the
// person's GitHub login. `dryRun` writes nothing. -> the lines written (or that would be), oldest first.
export function backfill({ repo, prs, hand, path = logPath(), dryRun = false }) {
  const events = readLog(path);
  const seen = new Set();
  const out = [];
  for (const p of [...prs].sort((x, y) => Date.parse(x.mergedAt ?? 0) - Date.parse(y.mergedAt ?? 0))) {
    const pr = String(p.number);
    if (seen.has(pr) || latest(events, { repo, pr })) continue;
    seen.add(pr);
    const login = p.mergedBy?.login ? String(p.mergedBy.login) : null;
    const e = { repo, pr, sha: p.headRefOid ?? null, by: backfillBy(login, hand), event: 'merged', why: 'backfill',
      ...(login ? { mergedBy: login } : {}), now: Number.isFinite(Date.parse(p.mergedAt)) ? Date.parse(p.mergedAt) : Date.now() };
    out.push(dryRun ? { at: new Date(e.now).toISOString(), repo, pr, sha: e.sha, by: e.by, event: 'merged', ...(login ? { merged_by: login } : {}), why: 'backfill' } : record({ ...e, path }));
  }
  return out;
}

// GitHub's newest `limit` merged PRs in `repo`, as backfill takes them. Throws when gh cannot read them.
export function ghMergedPrs(repo, limit = 1000) {
  const r = spawnSync('gh', ['pr', 'list', '--repo', repo, '--state', 'merged', '--limit', String(limit), '--json', 'number,headRefOid,mergedAt,mergedBy'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || `gh exited ${r.status}`).trim());
  return JSON.parse(r.stdout);
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v ?? ''; };
  const dry = args.includes('--dry-run'); if (dry) args.splice(args.indexOf('--dry-run'), 1);
  const since = flag('--since'); const repoFlag = flag('--repo'); const limit = flag('--limit');
  const usage = 'usage: stop-review.mjs [--since <n>d|<n>h] | backfill [--repo <owner/name>] [--limit <n>] [--dry-run]';
  const die = (m) => { console.error(`stop-review: ${m}`); process.exit(EXIT.SHOW_PERSON); };
  const [cmd] = args;
  if (cmd === 'backfill' && args.length === 1) {
    let repo = repoFlag;
    if (!repo) { try { repo = E.ghRepo(); } catch (e) { die(`no --repo, and §0 GitHub repo could not be read (${e.message})`); } }
    if (limit != null && !/^[1-9][0-9]*$/.test(limit)) die(usage);
    let hand = null;
    try { hand = E.githubHandle(); } catch (e) { die(`§1 GitHub handle could not be read (${e.message}), so a merge by hand cannot be told from another`); }
    let prs;
    try { prs = ghMergedPrs(repo, limit ? Number(limit) : 1000); } catch (e) { die(`GitHub's merged PRs could not be read (${e.message})`); }
    const out = backfill({ repo, prs, hand, dryRun: dry });
    for (const e of out) console.log(`${dry ? 'would record' : 'recorded'} ${repo}#${e.pr} merged ${e.at.slice(0, 10)} by ${e.by}${e.merged_by ? ` (GitHub: ${e.merged_by})` : ''}`);
    console.log(`${out.length} of ${prs.length} merged PR(s) ${dry ? 'would be' : 'were'} backfilled; ${prs.length - out.length} already in the merge log`);
    process.exit(EXIT.GO_ON);
  }
  if (cmd != null) die(usage);
  const span = since == null ? WEEK_MS : parseSince(since);
  if (!span) die(usage);
  const slug = E.repoSlug();
  // Every batch of this repo: the standing one and each named one, as the digest lists them.
  const { repos } = await import('./digest.mjs');
  const list = repos({ self: { slug, batch: E.batchName(), state: E.stateDir(), queue: E.queueFile(), self: true } }).filter((r) => r.slug === slug && existsSync(r.state));
  const label = since == null ? 'week before' : `${since} before`;
  let any = false;
  for (const r of list) {
    const lines = reviewLines(compare(readStopRows(r.state), { span }), { label });
    if (!lines.length) continue;
    any = true;
    console.log(`${r.slug}${r.batch ? `, batch ${r.batch}` : ''}: stops in the last ${since ?? '7d'}`);
    for (const l of lines) console.log(l);
  }
  if (!any) console.log(`no stop rows in the last ${since ?? '7d'} or the ${since ?? '7d'} before`);
  process.exit(EXIT.GO_ON);
}
