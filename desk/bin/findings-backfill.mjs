#!/usr/bin/env node
// Recovers the review rounds the findings log (findings.mjs) is missing, across every batch of this
// repo: each round a ticket's run record flags findings_missing or findings_unreadable, and every round
// of a merged ticket with no findings file. A round is read from the first of these that still holds it:
//   1. the ticket's saved worker logs: the line its own verdict.mjs call printed
//   2. its review results files, <state>/reviews/<KEY>/desk-review-results-<run>.json
//   3. the verdict marker in those logs, else the counts its flag kept, else the marker §1's handle (or the
//      §4 Review account) posted on a PR of its, at that head and round: the counts alone (findings.mjs verdictLine)
// A merged ticket with no findings file also gets each round only its PRs' markers show, those of its earlier
// merges included, and where one of those PRs cannot be read nothing at all: a file holding some of its
// rounds would read as whole.
// A line it writes has "backfilled": true. A flag no line settles by itself (a Stage 4b that named no
// head, or a round whose line names another reviewer) also gets a findings_recovered record naming its
// rounds (findings.mjs openGaps). A round nothing holds is printed as unrecoverable and stays missing.
// Append only, and safe to run again: a second run on the same state writes nothing.
//
//   node findings-backfill.mjs        this repo's batches, archived ones included
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { allBatches } from './batches.mjs';
import { readQueue } from './batch-state.mjs';
import { findingsPath, flaggedRound, isTargeted, lineKey, noteKey, openGaps, parseFindings, readJsonl, reviewRounds, roundKey, roundRows, runsPath, sameCounts, verdictLine } from './findings.mjs';
import { loginIn } from './gate.mjs';
import { readLogFile } from './harvest.mjs';
import { repoOfPr } from './pass/pr-status.mjs';
import { everyTicket, mergedPrs, recordedPr } from './queue-store.mjs';
import { verdictModule } from './review-verdict.mjs';
import { parseVerdict } from './undraft.mjs';
import { logRound, workerLogs } from './worker-cost.mjs';

// desk-review's own count of a results file. Without it, no results file is read.
const { findingsLine } = verdictModule;

const sameHead = (a, b) => String(a).startsWith(String(b)) || String(b).startsWith(String(a));
const at = (want) => (x) => x.round === want.round && sameHead(x.head, want.head);
const blocking = (x) => Number(x.p0) + Number(x.p1);
// The one of `list` that found most, which stands for a round whose records disagree, or null.
const worst = (list) => [...list].sort((a, b) => blocking(b) - blocking(a))[0] ?? null;

// Each of ticket `key`'s worker logs, oldest first: its review rounds (reviewRounds), the session that
// wrote it and whether session `run` did.
function readLogs(state, key) {
  return workerLogs(state, key).sort((a, b) => logRound(a) - logRound(b)).flatMap((f) => {
    let text;
    try { text = readLogFile(f); } catch { return []; }
    return [{ ...reviewRounds(text), run: /"session_id":"([^"]+)"/.exec(text)?.[1] ?? null, ranBy: (run) => !!run && text.includes(`"session_id":"${run}"`) }];
  });
}

// Each results file kept for ticket `key` that verdict.mjs can count: { head, round, p0, p1, as(reviewer) },
// `as` giving its findings line. One of an unfinished round, which verdict.mjs refuses, is left out.
function readResults(state, key) {
  const dir = join(state, 'reviews', key);
  let names = [];
  try { names = readdirSync(dir).filter((n) => /^desk-review-results-.*\.json$/.test(n)).sort(); } catch { return []; }
  return names.flatMap((n) => {
    try {
      const r = JSON.parse(readFileSync(join(dir, n), 'utf8'));
      const run = /^desk-review-results-(.*)\.json$/.exec(n)[1]; // the review's id, as verdict.mjs reads it
      const as = (reviewer) => parseFindings(findingsLine(r, reviewer, { run }).replace(/^AUTOPILOT_FINDINGS: /, '')).line;
      const { head, round, p0, p1 } = as('self');
      return [{ head, round, p0, p1, as }];
    } catch { return []; }
  }).sort((a, b) => blocking(b) - blocking(a)); // two files for one round: the one that found more
}

// Recovers ticket `key`'s missing rounds in one batch's `state`. `merged`: whether it merged; `posted()`
// gives the verdict markers the handle posted on its PRs (postedVerdicts), or null where they could not be
// read; it is called for a merged ticket with no findings file, and for a flagged round whose counts
// neither its flag nor a log gives.
//   -> { written: [line], settled: n, unrecoverable: [{ ticket, round, head, why }] }
export function backfillTicket({ state, key, merged = false, posted = () => [], now = new Date().toISOString() }) {
  const notes = readJsonl(runsPath(state, key));
  const recorded = readJsonl(findingsPath(state, key));
  const noFile = merged && !existsSync(findingsPath(state, key));
  if (!noFile && !openGaps(notes, recorded).length) return { written: [], settled: 0, unrecoverable: [] };

  let onPr;
  const markers = () => (onPr === undefined ? (onPr = posted()?.map((v) => ({ ...v, head: v.sha, round: Number(v.round) })) ?? null) : onPr) ?? [];
  if (noFile && !markers().length && onPr === null) {
    return { written: [], settled: 0, unrecoverable: [{ ticket: key, round: null, head: null, why: 'merged with no findings file, and a PR\'s reviews could not be read: nothing written, run this again' }] };
  }
  const logs = readLogs(state, key);
  const results = readResults(state, key);

  const written = [];
  const repeats = []; // rounds of another review_run at a recorded line's reviewer, head and round, as recordFindings notes them
  const held = new Set(roundRows(state, key).map(roundKey));
  const add = (line, run) => {
    const known = held.has(roundKey(line));
    held.add(roundKey(line));
    if (recorded.some((l) => !l.from && lineKey(l) === lineKey(line))) {
      if (line.review_run && !known) repeats.push({ at: now, ticket: key, run, round_repeat: line });
      return;
    }
    const l = { ticket: key, ...line, run, at: now, backfilled: true };
    written.push(l);
    recorded.push(l);
  };
  // `line` as it can be recorded: under its own reviewer, else, where another review of that head and round
  // with other counts is recorded under that name, under the other's; null where both are taken.
  const place = (line) => line && ([line.reviewer, 'pr', 'self'].map((reviewer) => ({ ...line, reviewer }))
    .find((l) => !recorded.some((x) => !x.from && lineKey(x) === lineKey(l) && !sameCounts(x, l))) ?? null);
  // The line of round `want` ({head, round}, with `reviewer` where known), `log` the one it was flagged
  // from and `counts` its verdict's where they are known: one already recorded or printed, else read
  // from the results, else from a marker; or null.
  const recover = (want, log, counts) => {
    const fits = (x) => at(want)(x) && (!counts || sameCounts(x, counts));
    const lines = [...recorded.filter((l) => !l.from), ...logs.flatMap((x) => x.lines)].filter(fits);
    const own = lines.find((l) => !want.reviewer || l.reviewer === want.reviewer);
    if (own) return place(own);
    const marker = [log, ...logs].flatMap((x) => x?.verdicts ?? []).find(fits) ?? (counts ? { ...want, ...counts } : null);
    const reviewer = want.reviewer ?? marker?.by ?? 'pr';
    // Another reviewer's line at that head and round is the same round only where the counts agree: a
    // self-review and a PR review can both run round 1 at one head.
    const same = (v) => lines.find((l) => sameCounts(l, v));
    if (marker && same(marker)) return place(same(marker));
    const kept = results.find((r) => at(want)(r) && (!marker || sameCounts(r, marker)));
    const v = marker ?? worst(markers().filter(at(want)));
    // With no counts to check it by, a results file may be another review's at that head and round: it
    // stands only once the PRs are read, and only where no marker there found more.
    if (!marker && onPr === null) return null;
    if (kept && !(v && blocking(v) > blocking(kept))) return place(same(kept) ?? kept.as(reviewer));
    return v ? place(same(v) ?? verdictLine(v, reviewer)) : null;
  };
  // The verdict of round `r`, flagged from `log` with no counts: in the first log that shows one, its
  // `reviewer`'s, else the one that found most. Undefined with none.
  const loggedVerdict = (r, log, reviewer) => {
    const seen = [log, ...logs].map((x) => (x?.verdicts ?? []).filter(at(r))).find((x) => x.length) ?? [];
    return seen.find((v) => v.by === reviewer) ?? worst(seen) ?? undefined;
  };

  // A merged ticket with no findings file gets every round its logs show first. `fresh` are the gaps those
  // logs show that no run record notes yet.
  const fresh = [];
  if (noFile) {
    for (const log of logs) {
      for (const l of log.lines) add(l, log.run);
      const found = [...log.missing, ...log.unreadable.map((u) => ({ findings_unreadable: u }))];
      // A note with no verdict counts, written before they were kept, is the same gap as one with them.
      fresh.push(...found.map((f) => ({ at: now, ticket: key, run: log.run, ...f }))
        .filter((n) => !notes.some((x) => log.ranBy(x.run) && noteKey(x) === noteKey({ ...n, run: x.run, verdict: x.verdict && n.verdict }))));
    }
  }

  const settled = [];
  const lost = []; // the fresh gaps nothing settled
  const unrecoverable = [];
  const why = () => (onPr === null ? 'no local record of its counts, and a PR\'s reviews could not be read' : 'no verdict record left');
  for (const n of openGaps([...notes, ...fresh], recorded)) {
    const flag = n.findings_missing ?? n.findings_unreadable;
    const want = flaggedRound(n);
    const log = logs.find((l) => l.ranBy(n.run)) ?? null;
    const rounds = want.head ? [want] : log?.stages[(flag.stage ?? 0) - 1] ?? [];
    const raw = n.findings_unreadable ? parseFindings(flag.raw) : null;
    const got = rounds.map((r) => {
      const line = raw?.ok ? place(raw.line) : recover(r, log, n.verdict ?? loggedVerdict(r, log, want.reviewer));
      if (line) add(line, n.run ?? null);
      return { r, line };
    });
    for (const { r, line } of got) if (!line) unrecoverable.push({ ticket: key, round: r.round, head: r.head, why: why() });
    if (!rounds.length) unrecoverable.push({ ticket: key, round: null, head: null, why: `${flag.stage ? `Stage 4b ${flag.stage} of` : 'an unreadable line in'} run ${n.run ?? 'unknown'}: ${log ? 'its log shows no round' : 'its log is gone'}` });
    const whole = rounds.length > 0 && got.every((g) => g.line);
    if (fresh.includes(n)) { if (!whole) lost.push(n); }
    else if (whole && openGaps([n], recorded).length) {
      settled.push({ at: now, ticket: key, run: n.run ?? null, ...(n.verdict ? { verdict: n.verdict } : {}), findings_recovered: { flag, rounds: got.map(({ line: { head, round, reviewer } }) => ({ head, round, reviewer })) } });
    }
  }
  // Then each more round its results files hold, and each more the markers on its PRs show. One with other
  // counts is another review at that head and round: every one posted is kept, and of two results files only
  // one that found more than what is known, since a draft's can stay beside it.
  if (noFile) {
    const held = (r, by) => recorded.some((x) => at(r)(x) && by(x, r));
    for (const r of results) if (!held(r, (x) => blocking(x) >= blocking(r))) { const l = place(r.as('self')); if (l) add(l, null); }
    for (const v of markers()) if (!held(v, sameCounts)) { const l = place(verdictLine(v, 'pr')); if (l) add(l, null); }
  }
  if (noFile && !recorded.length && !unrecoverable.length) unrecoverable.push({ ticket: key, round: null, head: null, why: `merged with no findings file: ${why()}` });

  const append = (path, list) => { if (list.length) { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, list.map((l) => `${JSON.stringify(l)}\n`).join('')); } };
  // The gaps found here keep a ticket whose other rounds were recovered from reading as complete; with none
  // recovered it still has no findings file, which says as much. The notes go first: a run stopped between
  // the two leaves the gaps, never a file that reads as whole.
  append(runsPath(state, key), [...(written.length ? lost : []), ...settled, ...repeats]);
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

// Queue ticket `t`'s own PRs, each once as { pr, url }: those kept from earlier merges (mergedPrs), the one
// it shipped on (shipped_pr), its recorded merge's and its current one. A number with no url is left out
// where one with a url has it, but a kept or shipped one is `repo`'s, so only a url in `repo` stands for it:
// its PR status may still name another repo's PR of that number. The PR of another ticket that did this
// one's work (done_by) is left out too.
function ticketPrs(t, repo) {
  const here = repoOfPr(`https://github.com/${repo}/pull/`);
  const own = (n) => n != null && Number(n) !== Number(t.done_by?.pr ?? NaN);
  const local = [...mergedPrs(t), ...[t.shipped_pr].filter(own).map((n) => ({ pr: Number(n), url: null }))];
  const all = [...local, ...[t.merge?.pr, t.result?.pr, t.pr_status?.pr].filter(own).map((n) => recordedPr(t, n))];
  const named = (x, i) => all.some((y) => y.url && y.pr === x.pr && (i >= local.length || repoOfPr(y.url) === here));
  return all.filter((x, i) => (x.url || !named(x, i)) && all.findIndex((y) => y.pr === x.pr && y.url === x.url) === i);
}

// The verdict markers `logins` posted on queue ticket `t`'s PRs, oldest first on each: parseVerdict's, with
// carried true on a targeted review's. Null where gh could not read one of those PRs.
export function postedVerdicts(t, { repo, logins, gh = (args) => spawnSync('gh', args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 << 20 }) }) {
  if (!logins) return [];
  const out = [];
  for (const { pr, url } of ticketPrs(t, repo)) {
    const r = gh(['pr', 'view', ...(url ? [url] : [String(pr), '--repo', repo]), '--json', 'reviews']);
    try {
      for (const x of JSON.parse(r.stdout).reviews) {
        const v = loginIn(x.author?.login, logins) ? parseVerdict(x.body) : null;
        if (v) out.push({ ...v, carried: isTargeted(x.body) });
      }
    } catch { return null; }
  }
  return out;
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
