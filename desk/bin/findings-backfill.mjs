#!/usr/bin/env node
// Recovers the review rounds the findings log (findings.mjs) is missing, across every batch of this
// repo: each round a ticket's run record flags findings_missing or findings_unreadable, and every round
// of a merged ticket with no findings file. A round is read from the first of these that still holds it:
//   1. the ticket's saved worker logs: the line its own verdict.mjs call printed
//   2. its review results files, <state>/reviews/<KEY>/desk-review-results-<run>.json
//   3. the verdict marker in those logs, else the one §1's handle (or the §4 Review account) posted on
//      the PR, at that head and round: the marker's counts alone (findings.mjs verdictLine)
// A line it writes has "backfilled": true. A flag no line settles by itself (a Stage 4b that named no
// head, or a round whose line names another reviewer) also gets a findings_recovered record naming its
// rounds (findings.mjs openGaps). A round nothing holds is printed as unrecoverable and stays missing.
// Append only, and safe to run again: a second run on the same state writes nothing.
//
//   node findings-backfill.mjs        this repo's batches, archived ones included
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as E from './desk-env.mjs';
import { allBatches } from './batches.mjs';
import { readQueue } from './batch-state.mjs';
import { findingsPath, flaggedRound, lineKey, noteKey, openGaps, parseFindings, readJsonl, reviewRounds, runsPath, verdictLine } from './findings.mjs';
import { loginIn } from './gate.mjs';
import { readLogFile } from './harvest.mjs';
import { everyTicket } from './queue-store.mjs';
import { parseVerdict } from './undraft.mjs';
import { logRound, workerLogs } from './worker-cost.mjs';

// desk-review's own count of a results file, from this checkout's skills beside desk/bin, else the
// installed skills. With neither, no results file is read.
const VERDICT = [join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills'), E.skillsDir()]
  .map((d) => join(d, 'desk-review', 'bin', 'verdict.mjs')).find((f) => existsSync(f));
const { findingsLine } = VERDICT ? await import(pathToFileURL(VERDICT).href) : {};

const sameHead = (a, b) => String(a).startsWith(String(b)) || String(b).startsWith(String(a));
const at = (want) => (x) => x.round === want.round && sameHead(x.head, want.head);
const sameCounts = (a, b) => ['p0', 'p1', 'p2'].every((k) => Number(a[k]) === Number(b[k]));

// Each of ticket `key`'s worker logs, oldest first: its review rounds (reviewRounds), the session that
// wrote it and whether session `run` did.
function readLogs(state, key) {
  return workerLogs(state, key).sort((a, b) => logRound(a) - logRound(b)).flatMap((f) => {
    let text;
    try { text = readLogFile(f); } catch { return []; }
    return [{ ...reviewRounds(text), run: /"session_id":"([^"]+)"/.exec(text)?.[1] ?? null, ranBy: (run) => !!run && text.includes(`"session_id":"${run}"`) }];
  });
}

// Each results file kept for ticket `key` that verdict.mjs can count: { head, round, as(reviewer) },
// `as` giving its findings line. One of an unfinished round, which verdict.mjs refuses, is left out.
function readResults(state, key) {
  const dir = join(state, 'reviews', key);
  let names = [];
  try { names = readdirSync(dir).filter((n) => /^desk-review-results-.*\.json$/.test(n)).sort(); } catch { return []; }
  return names.flatMap((n) => {
    try {
      const r = JSON.parse(readFileSync(join(dir, n), 'utf8'));
      const as = (reviewer) => parseFindings(findingsLine(r, reviewer).replace(/^AUTOPILOT_FINDINGS: /, '')).line;
      const { head, round, p0, p1 } = as('self');
      return [{ head, round, blocking: p0 + p1, as }];
    } catch { return []; }
  }).sort((a, b) => b.blocking - a.blocking); // two files for one round: the one that found more
}

// Recovers ticket `key`'s missing rounds in one batch's `state`. `merged`: whether it merged; `posted()`
// gives the verdict markers the handle posted on its PR, each parseVerdict's, or null where they could
// not be read; it is called only when no local record holds a round.
//   -> { written: [line], settled: n, unrecoverable: [{ ticket, round, head, why }] }
export function backfillTicket({ state, key, merged = false, posted = () => [], now = new Date().toISOString() }) {
  const notes = readJsonl(runsPath(state, key));
  const recorded = readJsonl(findingsPath(state, key));
  const noFile = merged && !existsSync(findingsPath(state, key));
  if (!noFile && !openGaps(notes, recorded).length) return { written: [], settled: 0, unrecoverable: [] };

  const logs = readLogs(state, key);
  const results = readResults(state, key);
  let onPr;
  const markers = () => (onPr === undefined ? (onPr = posted()?.map((v) => ({ ...v, head: v.sha, round: Number(v.round) })) ?? null) : onPr) ?? [];

  const written = [];
  const add = (line, run) => {
    if (recorded.some((l) => !l.from && lineKey(l) === lineKey(line))) return;
    const l = { ticket: key, ...line, run, at: now, backfilled: true };
    written.push(l);
    recorded.push(l);
  };
  // The line of round `want` ({head, round}, with `reviewer` where known), `log` the one it was flagged
  // from: one already recorded or printed, else read from the results, else from a marker; or null.
  const recover = (want, log) => {
    const lines = [...recorded.filter((l) => !l.from), ...logs.flatMap((x) => x.lines)].filter(at(want));
    const own = lines.find((l) => !want.reviewer || l.reviewer === want.reviewer);
    if (own) return own;
    const marker = [log, ...logs].flatMap((x) => x?.verdicts ?? []).find(at(want));
    // Another reviewer's line at that head and round is the same round only where the counts agree: a
    // self-review and a PR review can both run round 1 at one head.
    const same = marker && lines.find((l) => sameCounts(l, marker));
    if (same) return same;
    const reviewer = want.reviewer ?? marker?.by ?? 'pr';
    const kept = results.find((r) => at(want)(r) && (!marker || sameCounts(r.as(reviewer), marker)));
    if (kept) return kept.as(reviewer);
    const v = marker ?? markers().find(at(want));
    return v ? verdictLine(v, reviewer) : null;
  };

  // A merged ticket with no findings file: every round its logs show and each more its results files
  // hold, else the markers on its PR. `fresh` are the gaps those logs show that no run record notes yet.
  const fresh = [];
  if (noFile) {
    for (const log of logs) {
      for (const l of log.lines) add(l, log.run);
      const found = [...log.missing.map((m) => ({ findings_missing: m })), ...log.unreadable.map((u) => ({ findings_unreadable: u }))];
      fresh.push(...found.map((f) => ({ at: now, ticket: key, run: log.run, ...f }))
        .filter((n) => !notes.some((x) => log.ranBy(x.run) && noteKey(x) === noteKey({ ...n, run: x.run }))));
    }
    // A round a run record or a log's verdict already names is left to its gap below, which may name its
    // reviewer.
    const named = [...notes.map(flaggedRound), ...logs.flatMap((l) => l.verdicts)].filter((x) => x?.head);
    for (const r of results) if (![...recorded, ...named].some(at(r))) add(r.as('self'), null);
    if (!recorded.length && !named.length) for (const v of markers()) { const l = verdictLine(v, 'pr'); if (l && !recorded.some(at(l))) add(l, null); }
  }

  const settled = [];
  const lost = []; // the fresh gaps nothing settled
  const unrecoverable = [];
  const why = () => (onPr === null ? 'no local verdict record, and its PR\'s reviews could not be read' : 'no verdict record left');
  for (const n of openGaps([...notes, ...fresh], recorded)) {
    const flag = n.findings_missing ?? n.findings_unreadable;
    const want = flaggedRound(n);
    const log = logs.find((l) => l.ranBy(n.run)) ?? null;
    const rounds = want.head ? [want] : log?.stages[(flag.stage ?? 0) - 1] ?? [];
    const raw = n.findings_unreadable ? parseFindings(flag.raw) : null;
    const got = rounds.map((r) => ({ r, line: raw?.ok ? raw.line : recover(r, log) }));
    for (const { line } of got) if (line) add(line, n.run ?? null);
    for (const { r, line } of got) if (!line) unrecoverable.push({ ticket: key, round: r.round, head: r.head, why: why() });
    if (!rounds.length) unrecoverable.push({ ticket: key, round: null, head: null, why: `${flag.stage ? `Stage 4b ${flag.stage} of` : 'an unreadable line in'} run ${n.run ?? 'unknown'}: ${log ? 'its log shows no round' : 'its log is gone'}` });
    const whole = rounds.length > 0 && got.every((g) => g.line);
    if (fresh.includes(n)) { if (!whole) lost.push(n); }
    else if (whole && openGaps([n], recorded).length) {
      settled.push({ at: now, ticket: key, run: n.run ?? null, findings_recovered: { flag, rounds: got.map(({ line: { head, round, reviewer } }) => ({ head, round, reviewer })) } });
    }
  }
  if (noFile && !recorded.length && !unrecoverable.length) unrecoverable.push({ ticket: key, round: null, head: null, why: `merged with no findings file: ${why()}` });

  const append = (path, list) => { if (list.length) { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, list.map((l) => `${JSON.stringify(l)}\n`).join('')); } };
  // The gaps found here keep a ticket whose other rounds were recovered from reading as complete; with none
  // recovered it still has no findings file, which says as much. The notes go first: a run stopped between
  // the two leaves the gaps, never a file that reads as whole.
  append(runsPath(state, key), [...(written.length ? lost : []), ...settled]);
  append(findingsPath(state, key), written);
  return { written, settled: settled.length, unrecoverable };
}

// Every ticket of `batches` (batches.mjs) with a gap to recover, through backfillTicket.
// `postedOn(ticket)` gives a queue ticket's posted markers, as backfillTicket's `posted` does.
//   -> { written, settled, unrecoverable: [{ batch, ticket, round, head, why }] }
export function backfill(batches, postedOn = () => [], now = new Date().toISOString()) {
  const sum = { written: 0, settled: 0, unrecoverable: [] };
  for (const b of batches) {
    let tickets = {};
    try { tickets = everyTicket(readQueue(b.queue)); } catch { /* no queue: the run records alone */ }
    let noted = [];
    try { noted = readdirSync(join(b.state, 'workers')).filter((f) => f.endsWith('.runs.jsonl')).map((f) => f.slice(0, -'.runs.jsonl'.length)); } catch { /* no worker ran */ }
    for (const key of new Set([...Object.keys(tickets).filter((k) => tickets[k]?.merged_at), ...noted])) {
      const t = tickets[key];
      const r = backfillTicket({ state: b.state, key, merged: !!t?.merged_at, posted: () => (t ? postedOn(t) : []), now });
      sum.written += r.written.length;
      sum.settled += r.settled;
      sum.unrecoverable.push(...r.unrecoverable.map((u) => ({ batch: b.name ?? null, ...u })));
    }
  }
  return sum;
}

// The verdict markers `logins` posted on queue ticket `t`'s PR, oldest first; null where gh could not read it.
export function postedVerdicts(t, { repo, logins, gh = (args) => spawnSync('gh', args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 << 20 }) }) {
  const pr = t.pr_status?.pr ?? t.result?.pr;
  if (pr == null || !logins) return [];
  const r = gh(['pr', 'view', ...(t.pr_status?.url ? [t.pr_status.url] : [String(pr), '--repo', repo]), '--json', 'reviews']);
  try {
    return JSON.parse(r.stdout).reviews.filter((x) => loginIn(x.author?.login, logins)).map((x) => parseVerdict(x.body)).filter(Boolean);
  } catch { return null; }
}

export const report = ({ written, settled, unrecoverable }) => [
  ...unrecoverable.map((u) => `unrecoverable: ${u.batch ? `${u.batch} ` : ''}${u.ticket} round ${u.round ?? 'unknown'} head ${u.head ?? 'unknown'}: ${u.why}`),
  `findings backfill: ${written} round(s) recovered, ${settled} flag(s) matched to their rounds, ${unrecoverable.length} unrecoverable and still missing`,
].join('\n');

const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  if (process.argv.length > 2) { console.error('usage: findings-backfill.mjs'); process.exit(2); }
  try {
    const repo = E.ghRepo(), logins = E.verdictLogins();
    console.log(report(backfill(allBatches(E.repoSlug()), (t) => postedVerdicts(t, { repo, logins }))));
  } catch (e) {
    console.error(`findings-backfill: ${e.message}`);
    process.exit(1);
  }
}
