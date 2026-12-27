#!/usr/bin/env node
// What a later review round would have missed had it read only the fixes around a clean merge of the base,
// where it read the whole branch: per repo, each past round whose range was the whole branch, replayed.
// Live reviews do not use it: review-range.mjs alone picks their range.
//
//   node review-range-replay.mjs [--days <n>]     (default 21)
//
// A round's records are read from its ticket's worker logs: its results JSON (desk-review-results-<run>.json
// as the worker wrote and edited it) and the review-range.mjs call that gave its range, which names the head
// reviewed before. They match only exactly: the results by reviewed commit, round, review id where the line
// has one, and P0 and P1 counts; the call by the range it printed. A round or finding that does not match is
// counted apart, with why, and is in no other figure.
//
// A matched round is one of two:
//   fix spans      only fixes and clean merges of the base since the previous head: each unbroken run of fixes
//                  is a span, listed in order beside the whole-branch range the round read. Each confirmed P0
//                  or P1 on a line no span's diff shows (its context lines included) is listed as outside
//   whole branch   the spans cannot stand for the change: the previous round was partial, a commit is
//                  missing, the branch was rebased, a merge resolved a conflict or changed files of its own,
//                  or a file was changed by both a fix and the base
// Nothing outside the spans is never proof the shorter range is safe: a finding's line does not show what a
// finder read elsewhere to raise it. It reads only: a commit the checkout lacks is fetched by its SHA, and no
// checkout, ref or branch moves.
import { spawnSync } from 'node:child_process';
import { basename, posix } from 'node:path';
import { isMain } from './is-main.mjs';
import { cleanMerge, isBaseMerge } from './base-merge.mjs';
import { allBatches } from './batches.mjs';
import { DAY_MS } from './day-keys.mjs';
import { configuredRepos, repoDirs } from './desk-env.mjs';
import { classify, recordedRounds } from './duplicate-rounds.mjs';
import { readLogFile } from './harvest.mjs';
import { outcomes } from './log-tool-calls.mjs';
import { columns } from './machine.mjs';
import { verdictModule } from './review-verdict.mjs';

const { tally, savedRound } = verdictModule;

const DAYS = 21;
const CAVEAT = 'Finding nothing outside the spans does not show the shorter range is safe: a finding\'s line does not show what its finder read in other files.';
const short = (sha) => sha.slice(0, 7); // cut-ok: a sha
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---- the history ---------------------------------------------------------------------------------
// Git in checkout `cwd`: `git(args)` is { ok, out }, `trimmed` the same with `out` trimmed, as base-merge.mjs
// takes it, and `must` the output as git gave it, which throws `what` and git's own message where it failed.
function gitIn(cwd) {
  const git = (args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return { ok: !r.error && r.status === 0, out: r.stdout ?? '', err: r.error?.message ?? r.stderr.trim() };
  };
  const must = (args, what) => {
    const r = git(args);
    if (!r.ok) throw new Error(`${what}: ${r.err}`);
    return r.out;
  };
  const trimmed = (args) => { const r = git(args); return { ...r, out: r.out.trim() }; };
  return { git, trimmed, must };
}
// The fix spans between `previous`, the head reviewed before, and `head`: { spans: [{ from, to, commits,
// files }], spanned } in order, `spanned` every file they change, or { whole: why } where the round needs
// the whole branch. `since` is the merge base the round read from. It stands for the base as it was then,
// which holds every base commit the branch has merged, so a base that has moved on changes nothing.
export function fixSpans({ previous, head, since, base = 'the base', partial = false, cwd, fetch = true }) {
  if (partial) return { whole: `the previous round at ${short(previous)} was partial` };
  const { git, trimmed, must } = gitIn(cwd);
  const held = (sha) => git(['cat-file', '-e', `${sha}^{commit}`]).ok;
  for (const sha of [previous, head, since]) {
    if (!held(sha) && fetch) git(['fetch', '-q', '--no-write-fetch-head', 'origin', sha]);
    if (!held(sha)) return { whole: `the commit ${short(sha)} cannot be found` };
  }
  const changed = (from, to) => must(['diff', '--name-only', '--no-renames', '-z', from, to], 'cannot list the changed files').split('\0').filter(Boolean);
  try {
    if (!git(['merge-base', '--is-ancestor', previous, head]).ok) return { whole: `the branch was rebased since ${short(previous)}` };
    const chain = must(['rev-list', '--first-parent', '--reverse', '--parents', `${previous}..${head}`], 'cannot list commits').split('\n').filter(Boolean).map((l) => l.split(' '));
    const spans = [];
    const byBase = new Set();
    let open = null;
    for (const line of chain) {
      const [sha, first, second] = line;
      if (line.length === 2) {
        if (!open) spans.push(open = { from: first, to: sha, commits: 0 });
        Object.assign(open, { to: sha, commits: open.commits + 1 });
        continue;
      }
      open = null;
      if (!isBaseMerge(line, since, trimmed)) return { whole: `${short(sha)} merges something other than ${base}` };
      if (!cleanMerge(line, trimmed)) return { whole: `the base merge ${short(sha)} resolved conflicts or changed files of its own` };
      // What the base changed, and what the merge changed on the branch: git carries a base edit of a file
      // the branch renamed to its new name, which only the second lists.
      for (const f of changed(must(['merge-base', first, second], 'cannot find a merge base').trim(), second)) byBase.add(f);
      for (const f of changed(first, sha)) byBase.add(f);
    }
    for (const s of spans) s.files = changed(s.from, s.to);
    const spanned = new Set(spans.flatMap((s) => s.files));
    const both = [...spanned].filter((f) => byBase.has(f)).sort();
    if (both.length) return { whole: `${both[0]}${both.length > 1 ? ` and ${both.length - 1} more` : ''} changed in both a fix and ${base}` };
    return { spans, spanned };
  } catch (e) {
    return { whole: `git could not read its history: ${e.message}` };
  }
}

// Where a finding's `where` lies: 'inside' a span or 'outside' them all, or null where it names no file and
// line that exist at `head`. No base merge touched a file the spans change, so that file's diff from a span's
// start to the head holds fixes alone, on the head's line numbers.
export function placeOf(where, { spans, spanned }, { head, cwd }) {
  const m = /^([^\s:]+):(\d+)(?:-(\d+))?$/.exec(String(where ?? '').trim());
  if (!m) return null;
  const { git, must } = gitIn(cwd);
  const file = posix.normalize(m[1]), first = Number(m[2]), last = Number(m[3] ?? m[2]);
  const blob = git(['cat-file', 'blob', `${head}:${file}`]);
  const lines = blob.ok ? blob.out.split('\n').length - (blob.out.endsWith('\n') ? 1 : 0) : 0;
  if (first < 1 || last < first || last > lines) return null;
  if (!spanned.has(file)) return 'outside';
  const shown = (from) => [...must(['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '-U3', from, head, '--', file], 'cannot read a diff')
    .matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)].some(([, at, n = '1']) => first < Number(at) + Number(n) && last >= Number(at));
  return spans.some((s) => shown(s.from)) ? 'inside' : 'outside';
}

// ---- the records ---------------------------------------------------------------------------------
const RESULTS = /^desk-review-results-([A-Za-z0-9-]+)\.json$/;
const RANGE_CALL = /review-range\.mjs["']?\s+([0-9a-f]{40})\b([^\n;&|]*)/;
const parsed = (text) => { try { return JSON.parse(text); } catch { return null; } };

// What a ticket's worker logs, oldest first, hold of its rounds: `results`, Map review id -> its results file
// as last written, null where that cannot be told (an edit of a file, or of text, no log shows), and `calls`,
// each review-range.mjs call that printed a range as { previous, base, partial, since, kind, why }.
export function reviewRecords(texts) {
  const files = new Map(), calls = [];
  for (const text of texts) {
    if (!text.includes('desk-review-results-') && !text.includes('review-range.mjs')) continue;
    for (const { tool, input, error, body } of outcomes(text)) {
      if (!input) continue;
      if (tool === 'Bash') { // one that errored may be a later command of the same line: a printed range stands
        const m = RANGE_CALL.exec(String(input.command ?? ''));
        const range = m && String(body ?? '').split('\n').map((l) => (l.startsWith('{') ? parsed(l) : null)).find((d) => d?.since && d.kind && d.why);
        if (range) calls.push({ previous: m[1], base: /--base[ =](\S+)/.exec(m[2])?.[1], partial: /(^|\s)--partial\b/.test(m[2]), since: range.since, kind: range.kind, why: range.why.trim() });
        continue;
      }
      const run = RESULTS.exec(basename(String(input.file_path ?? '')))?.[1];
      if (!run || error) continue;
      if (tool === 'Write') files.set(run, String(input.content ?? ''));
      else if (tool === 'Edit' || tool === 'MultiEdit') files.set(run, (input.edits ?? [input]).reduce(edited, files.get(run) ?? null));
    }
  }
  return { results: new Map([...files].map(([run, text]) => [run, text == null ? null : parsed(text)])), calls };
}
function edited(text, { old_string: was, new_string: now, replace_all: all }) {
  if (text == null || !was || !text.includes(was)) return null;
  return all ? text.split(was).join(now) : text.replace(was, () => now);
}

// Recorded round `row` in its ticket's `records`: { results, call } matched exactly, { other: true } for one
// that did not read the whole branch, or { unmatched: why }.
export function matchRound(row, { results, calls }) {
  const found = [...results].filter(([run, r]) => r?.sha === row.head && r.round === row.round && (!row.review_run || row.review_run === run));
  if (!found.length) return { unmatched: 'its results are in no worker log' };
  if (found.length > 1) return { unmatched: 'more than one results file is of its commit and round' };
  const [run, r] = found[0];
  let counts;
  try { counts = tally(savedRound(r)); } catch { return { unmatched: 'its results cannot be counted' }; }
  if (counts.n.p0 !== row.p0 || counts.n.p1 !== row.p1) return { unmatched: 'its results give other counts than its recorded line' };
  if (counts.targeted) return { other: true };
  if (!counts.range) return { unmatched: 'its results name no range' };
  if (counts.range.kind !== 'whole') return { other: true };
  const call = calls.filter((c) => c.kind === 'whole' && c.since === r.since && c.why === counts.range.why);
  if (!call.length) return { unmatched: 'the call that gave its range is in no worker log' };
  if (new Set(call.map((c) => c.previous)).size > 1) return { unmatched: 'calls from different heads gave its range' };
  // What the verdict counted, so neither a shadow seat's finding nor a merged duplicate is listed, less any no refuter confirmed.
  const id = (f) => JSON.stringify([f.id ?? null, f.where ? String(f.where) : null, f.severity]);
  const standing = new Set(counts.checks.map(id));
  const blocking = r.findings.filter((f) => (f.severity === 'P0' || f.severity === 'P1') && standing.has(id(f)));
  return { run, results: r, call: call[0], confirmed: blocking.filter((f) => f.result !== 'UNREFUTED'), unrefuted: blocking.filter((f) => f.result === 'UNREFUTED').length };
}

// ---- the replay ----------------------------------------------------------------------------------
// One repo's rounds from round 2 recorded since `since` (epoch ms), over its `batches`, `root` its checkout:
// { spans, whole, other, unmatched, unplaced, unrefuted }: the rounds replayed, those that need the whole
// branch, how many read less than it, why each unmatched round is so, and how many confirmed P0s and P1s
// name no line at their head or were never refuted.
export function replayRepo({ name, root, batches, since, fetch = true }) {
  const out = { spans: [], whole: [], other: 0, unmatched: [], unplaced: 0, unrefuted: 0 };
  for (const [ticket, { rows, logs }] of recordedRounds(batches)) {
    const mine = classify(rows).filter((r) => r.at >= since && r.round > 1);
    if (!mine.length) continue;
    const records = reviewRecords(logs(since).flatMap((f) => { try { return [readLogFile(f)]; } catch { return []; } }));
    // A self-review posted on its PR is recorded under both reviewers, and a verdict given again for an
    // accepted gap under a copy of its results: each is one round.
    const seen = new Set();
    const again = (run, row) => { const id = `${row.head}|${row.round}|${(run ?? '').replace(/-accepted$/, '')}`; return seen.has(id) || !seen.add(id); };
    for (const row of mine) {
      if (again(row.review_run, row)) continue;
      if (row.carried) { out.other += 1; continue; }
      const m = matchRound(row, records);
      if (!row.review_run && m.run && again(m.run, row)) continue;
      if (m.other) { out.other += 1; continue; }
      if (m.unmatched || !root) { out.unmatched.push(m.unmatched ?? 'its repo has no checkout here'); continue; }
      const head = row.head, { previous, base, partial } = m.call;
      const at = { repo: name, ticket, round: row.round, head, previous, since: m.results.since };
      const got = fixSpans({ previous, head, since: at.since, base, partial, cwd: root, fetch });
      if (got.whole) { out.whole.push({ ...at, why: got.whole }); continue; }
      const placed = m.confirmed.map((f) => ({ ...f, place: placeOf(f.where, got, { head, cwd: root }) }));
      out.unplaced += placed.filter((f) => !f.place).length;
      out.unrefuted += m.unrefuted;
      out.spans.push({ ...at, spans: got.spans, confirmed: placed.filter((f) => f.place).length, outside: placed.filter((f) => f.place === 'outside') });
    }
  }
  return out;
}

// The report, for the terminal. `repos`: replayRepo's answers.
export function replayText({ repos, days, now }) {
  const all = (k) => repos.flatMap((r) => r[k]);
  const sum = (k) => repos.reduce((n, r) => n + r[k], 0);
  const day = (ms) => new Date(ms).toISOString().slice(0, 10); // cut-ok: a day
  const spans = all('spans'), whole = all('whole'), unmatched = all('unmatched');
  const outside = spans.flatMap((r) => r.outside), confirmed = spans.reduce((n, r) => n + r.confirmed, 0);
  const out = [`Later review rounds that read the whole branch, ${day(now - days * DAY_MS)} to ${day(now)} (UTC): ${spans.length + whole.length}`,
    CAVEAT, '',
    `Fix spans: ${plural(spans.length, 'round')}, with ${outside.length} of ${plural(confirmed, 'confirmed P0 or P1', 'confirmed P0s and P1s')} outside them`];
  for (const r of spans) {
    out.push('', `  ${r.repo} ${r.ticket} round ${r.round}`,
      `    whole branch, as read: ${short(r.since)}..${short(r.head)}`,
      ...r.spans.map((s, i) => `    fix span ${i + 1}: ${short(s.from)}..${short(s.to)} (${plural(s.commits, 'commit')})`),
      ...r.outside.map((f) => `    outside: ${f.severity} ${f.where} (${f.seat}${f.id ? `, ${f.id}` : ''})`));
    if (!r.outside.length) out.push(`    outside: none of its ${plural(r.confirmed, 'confirmed P0 or P1', 'confirmed P0s and P1s')}`);
  }
  out.push('', `Need the whole branch: ${plural(whole.length, 'round')}`);
  if (whole.length) out.push('', ...columns(['  Repo', 'Ticket', 'Round', 'Head', 'Why'], whole.map((r) => [`  ${r.repo}`, r.ticket, r.round, short(r.head), r.why])));
  out.push('', 'Not matched exactly, and in no figure above:', `  rounds: ${unmatched.length}`,
    ...[...new Set(unmatched)].sort().map((why) => `    ${why}: ${unmatched.filter((w) => w === why).length}`),
    `  confirmed P0s and P1s that name no line at their head: ${sum('unplaced')}`);
  if (sum('unrefuted')) out.push('', `Left out, as no refuter confirmed them: ${plural(sum('unrefuted'), 'P0 or P1', 'P0s and P1s')}`);
  out.push('', `Rounds from round 2 that read less than the whole branch, so not replayed: ${sum('other')}`);
  return out.join('\n');
}

if (isMain(import.meta.url, process.argv[1])) {
  const args = process.argv.slice(2);
  const days = args.length ? Number(args[1]) : DAYS;
  if ((args.length && (args[0] !== '--days' || args.length !== 2)) || !(days > 0)) {
    console.error('usage: review-range-replay.mjs [--days <n>]');
    process.exit(2);
  }
  if (!tally) {
    console.error('review-range-replay.mjs: desk-review\'s verdict.mjs could not be loaded: run install.sh');
    process.exit(1);
  }
  const now = Date.now();
  const repos = configuredRepos().map((r) => replayRepo({ name: r.ghRepo, root: repoDirs(r.slug).root, batches: allBatches(r.slug), since: now - days * DAY_MS }));
  console.log(replayText({ repos, days, now }));
}
