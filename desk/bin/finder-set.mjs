#!/usr/bin/env node
// Builds a finder eval file (finder-eval.mjs, evals/finders/README.md) from this repo's merged PRs, the
// reviews desk posted on them and the review rounds desk kept.
//
//   node finder-set.mjs --out <evals/finders/x.json> [--prs <n>]     (default: the 200 newest merged PRs)
//
// Run it in the checkout the eval will use: every commit it records is one that checkout holds, in full. It
// reads GitHub, git and this computer's autopilot state, and writes only --out.
//
//   flagged  a review round of the PR's ticket, self-reviews included, that raised a P0 or P1 its refuter
//            confirmed: one entry a round, at the commit it reviewed. Each bug names in `found_by` every
//            reviewer that raised it as a P0 or P1, a merged duplicate included, and the model that ran on.
//            The round's results file (findings-backfill.mjs keptResults) gives the reviewer, and the model
//            where it has one; else the findings log's line for that round does (findings.mjs), else the
//            ticket's worker logs (seat-usage.mjs).
//   clean    a PR no round and no posted review found a P0 or P1 on, at its first posted review that
//            finished: as many as there are flagged PRs
//   misses   a PR in review-misses.jsonl, at the head whose clean verdict was wrong, with each missed finding
//            whose text gives a P0 or P1 and a file:line that head holds
// The known list is what desk confirmed then, never every bug there was. A bug whose record does not say which
// reviewer raised it, or on which model, is left out and counted in `left_out_bugs`: a posted review alone
// never says.
//
// The base is where the head left the branch it merged into, as that branch stood just before the merge. A PR
// whose commits or findings cannot be placed is left out, and named with why in the output and in the file's
// `left_out`. A PR's description is its body's first paragraph: what follows describes the PR as merged, its
// known findings fixed and its reviews clean.
import { spawnSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { keyPattern } from './batch-state.mjs';
import { stateFolders } from './batches.mjs';
import { FINDER_SEATS, MIN_PAIRS, git as gitIn, ownPrs, roleOf } from './finder-eval.mjs';
import { keptResults } from './findings-backfill.mjs';
import { roundRows } from './findings.mjs';
import { firstAt, reviewFindings } from './fix-tries.mjs';
import { loginIn } from './gate.mjs';
import { readLogFile } from './harvest.mjs';
import { readMisses } from './review-misses.mjs';
import { verdictModule } from './review-verdict.mjs';
import { seatUsage } from './seat-usage.mjs';
import { parseVerdict } from './undraft.mjs';
import { workerLogs } from './worker-cost.mjs';

const { raisedBugs, reviewerOf } = verdictModule;
const USAGE = 'usage: finder-set.mjs --out <file.json> [--prs <n>]';
const PASS_RULE = { min_recall: 0.8, max_false_positive_share: 0.2 };
const NO_REVIEWER = 'its review does not say which reviewer raised it';
const NO_MODEL = 'its review does not say which model the reviewer that raised it ran on';

function parseArgs(argv) {
  const o = { out: null, prs: '200' };
  for (let i = 0; i < argv.length; i += 2) {
    if (!['--out', '--prs'].includes(argv[i])) throw new Error(`unknown argument ${argv[i]}\n${USAGE}`);
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`);
    o[argv[i].slice(2)] = argv[i + 1];
  }
  if (!o.out) throw new Error(`--out is required\n${USAGE}`);
  if (!/^[1-9]\d*$/.test(o.prs)) throw new Error(`--prs must be a positive whole number, not ${o.prs}`);
  return o;
}

// The full base and head of PR `p` reviewed at `sha`. Throws, saying which, where one is not in the checkout.
function commitsOf(p, sha, git) {
  const full = (ref, what) => {
    const r = git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
    if (r.status !== 0) throw new Error(`${what} ${ref} is not in this checkout`);
    return r.stdout.trim();
  };
  const head = full(sha, 'its reviewed commit');
  const merge = full(p.mergeCommit?.oid, 'its merge commit');
  const base = git('merge-base', `${merge}^1`, head).stdout.trim();
  if (!base || base === head) throw new Error(`its reviewed commit ${head} has no change of its own against the branch it merged into`);
  return { base, head };
}

// The first file:line `text` names, as { file, line }, or null where `head` holds no such line.
function placeOf(text, head, git) {
  const m = /^(?:\.\/)?(.+):(\d+)$/.exec(firstAt(text) ?? '');
  if (!m) return null;
  const file = m[1], line = Number(m[2]);
  const blob = git('cat-file', 'blob', `${head}:${file}`);
  return blob.status === 0 && line >= 1 && line <= blob.stdout.replace(/\n$/, '').split('\n').length ? { file, line } : null;
}

// The P0s and P1s of one round's results file its refuter did not reject (verdict.mjs raisedBugs).
// `modelOf(role)` is the model a Claude seat ran on where the file does not say, or null.
//   -> [{ severity, where, title, confirmed, by: [{ reviewer, model }] }], `model` null where neither says
function bugsOf({ seats, findings }, modelOf) {
  const finder = (role) => {
    const seat = (Array.isArray(seats) ? seats : []).find((s) => s?.role === role);
    if (!seat) return [];
    return [{ reviewer: reviewerOf(role), model: seat.model ?? (seat.vendor === 'claude' ? modelOf(role) : seat.vendor ?? null) }];
  };
  return raisedBugs(findings).filter((b) => b.result !== 'REJECTED').map(({ finding: { where, title }, severity, result, by }) => (
    { severity, where: String(where ?? ''), title: tidy(title ?? ''), confirmed: result === 'CONFIRMED', by: by.flatMap((f) => finder(String(f.seat ?? ''))) }));
}

const tidy = (s) => String(s).replace(/\s+/g, ' ').trim();

// What the reviews posted at one commit (`bodies`) say of the `severity` finding at `where`, without its severity,
// place and markup; '' where they say nothing, or list more than one there.
function claimOf(bodies, severity, where) {
  const at = firstAt(where);
  const claims = bodies.map((body) => reviewFindings(body, [severity]).filter((f) => firstAt(f.text) === at)).find((l) => l.length) ?? [];
  if (!at || claims.length !== 1) return '';
  const [{ text, claim }] = claims, bare = (s) => tidy(s.replace(/^(?:-\d+)?`?[\s*:·—-]*/, '').replace(/\*\*/g, ''));
  return bare(text.slice(text.indexOf(at) + at.length)) || bare(claim ?? ''); // cut-ok: the text after its place
}

// Whether PR `p`'s branch names ticket `key`.
const isOf = (key) => { const named = new RegExp(keyPattern(key)); return (p) => named.test(p.headRefName ?? ''); };

// Every review round kept in `states` for a ticket with a PR in `prs`, oldest first within a ticket.
//   -> [{ key, run, sha, pr, bugs }], `pr` the one the round named, `bugs` the P0s and P1s it left standing
function keptRounds(states, prs) {
  const rounds = states.flatMap((state) => {
    let keys = [];
    try { keys = readdirSync(join(state, 'reviews')).filter((key) => prs.some(isOf(key))); } catch { /* no review was kept there */ }
    return keys.flatMap((key) => {
      const rows = roundRows(state, key);
      let logs = null; // read only for a round whose line names no model
      const logged = (run, role) => {
        logs ??= workerLogs(state, key).flatMap((f) => { try { return [seatUsage(readLogFile(f))]; } catch { return []; } });
        return logs.map((use) => use.get(run)?.get(role)?.model).find(Boolean) ?? null;
      };
      return keptResults(state, key).filter(({ results: r }) => /^[0-9a-f]{40}$/.test(r?.sha) && Array.isArray(r.findings))
        .sort((a, b) => a.results.round - b.results.round)
        .map(({ run: name, results: r }) => {
          // A copy posted again with its gaps accepted or listed anew is the round it was copied from.
          const run = name.replace(/-(?:accepted|relisted)$/, '');
          const row = rows.find((l) => l.review_run === run);
          const modelOf = (role) => row?.seats?.find((s) => s.role === role)?.model ?? logged(run, role);
          return { key, run, sha: r.sha, pr: row?.fingerprint?.inputs.pr ?? null, bugs: bugsOf(r, modelOf) };
        });
    });
  });
  const ids = rounds.map((r) => `${r.key} ${r.run}`);
  return rounds.filter((_, i) => ids.indexOf(ids[i]) === i);
}

// The merged PR of `prs` a round reviewed, or null: the one it named, else the one whose branch holds its
// ticket's key, and of several the one whose own commits hold the reviewed one.
function prOf(round, prs, git) {
  if (round.pr != null) return prs.find((p) => p.number === Number(round.pr)) ?? null;
  const named = prs.filter(isOf(round.key));
  const holds = (at) => git('merge-base', '--is-ancestor', round.sha, at).status === 0;
  if (named.length < 2) return named[0] ?? null;
  const own = named.filter((p) => holds(p.mergeCommit?.oid) && !holds(`${p.mergeCommit?.oid}^1`));
  return own.length === 1 ? own[0] : null;
}

const intro = (body) => String(body ?? '').replace(/<!--[\s\S]*?-->/g, '').split(/^#{1,6}\s/m)[0].trim().split(/\r?\n\s*\n/)[0];
const entry = (p, commits, known, more = {}) => ({ id: `pr-${p.number}`, pr: p.number, title: p.title, description: intro(p.body), ...commits, ...more, known });
const severe = (v) => Number(v.p0) + Number(v.p1);

// PR `p`'s entries from its `rounds`, one a round with a bug that can be listed; `leave(bugs, why)` is told of
// the rest. The first is `pr-<n>`, and each later one adds its round's id. `posted` are its reviews, { verdict, body }.
function entriesOf(p, rounds, posted, git, leave) {
  const entries = [];
  for (const r of rounds.filter((x) => x.bugs.length)) {
    let at;
    try { at = commitsOf(p, r.sha, git); } catch (e) { leave(r.bugs.length, e.message); continue; }
    const known = [];
    for (const bug of r.bugs) {
      const { severity, where, confirmed, by } = bug;
      const found_by = by.filter((f, i) => f.model && by.findIndex((x) => x.reviewer === f.reviewer && x.model === f.model) === i);
      const place = placeOf(where, at.head, git);
      // A results file need not title a finding; the review posted from it says what it is.
      const alone = r.bugs.filter((b) => b.severity === severity && b.where === where).length === 1;
      const title = bug.title || (alone ? claimOf(posted.filter((x) => x.verdict.sha === r.sha).map((x) => x.body), severity, where) : '');
      if (!confirmed) leave(1, 'its review left it unrefuted');
      else if (!found_by.length) leave(1, by.length ? NO_MODEL : NO_REVIEWER);
      else if (!place) leave(1, `its review's finding at ${where || 'no place'} is at no line of ${at.head}`);
      else if (!title) leave(1, `its review does not say what its finding at ${where} is`);
      else known.push({ id: `k${known.length + 1}`, severity, ...place, title, found_by });
    }
    if (known.length) entries.push({ ...entry(p, at, known), ...(entries.length ? { id: `pr-${p.number}-${r.run}` } : {}) });
  }
  return entries;
}

// The eval file's PRs from merged PRs `prs` (gh's JSON, newest first), review-misses entries `misses` and the
// kept `rounds` (keptRounds).
//   -> { prs: [entry], leftOut: [{ pr, why, bugs? }] }, `bugs` how many that reason left out of a flagged PR
function buildSet(prs, misses, rounds, { git, logins }) {
  const flagged = [], candidates = [], clean = [], missed = [], leftOut = [];
  const missing = misses.filter((e) => e.misses?.length);
  const tried = (list, pr, make) => { try { list.push(make()); return null; } catch (e) { return { pr, why: e.message }; } };
  const roundsOf = Map.groupBy(rounds.filter((r) => r.bugs.length), (r) => prOf(r, prs, git)?.number);
  // A round that named no PR, of a ticket with several, may be any of theirs.
  const unplaced = (roundsOf.get(undefined) ?? []).filter((r) => r.pr == null);
  for (const p of prs) {
    const mine = roundsOf.get(p.number) ?? [], maybe = unplaced.filter((r) => isOf(r.key)(p));
    const posted = p.reviews.filter((r) => loginIn(r.author?.login, logins)).map((r) => ({ verdict: parseVerdict(r.body), body: r.body })).filter((r) => r.verdict);
    const verdicts = posted.map((r) => r.verdict);
    const found = verdicts.filter((v) => severe(v) > 0);
    const done = verdicts.find((v) => v.partial === '0' && v.unrefuted === '0');
    if (!found.length && !mine.length && !maybe.length) { if (done && !missing.some((e) => Number(e.pr) === p.number)) candidates.push([p, done]); continue; }
    const left = new Map();
    const leave = (bugs, why) => left.set(why, (left.get(why) ?? 0) + bugs);
    flagged.push(...entriesOf(p, mine, posted, git, leave));
    // Counted once, under the newest of the ticket's PRs.
    for (const r of maybe) if (prs.find(isOf(r.key)) === p) leave(r.bugs.length, `${r.key} has several merged PRs, and its review's commit ${r.sha} is not in exactly one of them`);
    // A posted review whose round was not kept, once however often it was posted.
    const unkept = Map.groupBy(found.filter((v) => !mine.some((r) => r.sha === v.sha)), (v) => v.sha);
    for (const posts of unkept.values()) leave(Math.max(...posts.map(severe)), NO_REVIEWER);
    for (const [why, bugs] of left) leftOut.push({ pr: p.number, bugs, why });
  }
  const wanted = new Set(flagged.map((e) => e.pr)).size;
  for (const [p, verdict] of candidates) {
    if (clean.length === wanted) break;
    const why = tried(clean, p.number, () => entry(p, commitsOf(p, verdict.sha, git), []));
    if (why) leftOut.push(why);
  }
  for (const e of missing) {
    const why = tried(missed, Number(e.pr), () => {
      const p = prs.find((x) => x.number === Number(e.pr));
      if (!p) throw new Error('its review missed a finding, and it is not among the merged PRs read');
      const at = commitsOf(p, e.misses[0].head, git);
      const known = e.misses.filter((m) => m.head === e.misses[0].head).flatMap((m) => {
        const severity = /\bP[01]\b/.exec(m.text)?.[0], place = severity && placeOf(m.text, at.head, git);
        return place ? [{ severity, ...place, title: m.text.replace(/\s+/g, ' ').trim() }] : [];
      }).map((k, i) => ({ id: `m${i + 1}`, ...k }));
      if (!known.length) throw new Error('none of the findings its review missed gives a P0 or P1 and a line at its head');
      return { ...entry(p, at, known, { slice: 'misses' }), id: `pr-${p.number}-miss` };
    });
    if (why) leftOut.push(why);
  }
  return { prs: [...flagged, ...clean, ...missed], leftOut };
}

// How many bugs were left out because their record does not say who raised them, by reason.
const unattributed = (leftOut) => Object.fromEntries([NO_REVIEWER, NO_MODEL].map((why) => [why, leftOut.filter((l) => l.why === why).reduce((n, l) => n + l.bugs, 0)]));

// The eval file's text, one PR a line, so a rebuilt set diffs by PR.
const render = ({ prs, leftOut }, seed) => {
  const rows = (list) => (list.length ? `[\n${list.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]` : '[]');
  return `{\n  "pass_rule": ${JSON.stringify(PASS_RULE)},\n  "seed": ${JSON.stringify(seed)},\n  "left_out_bugs": ${JSON.stringify(unattributed(leftOut))},\n  "left_out": ${rows(leftOut)},\n  "prs": ${rows(prs)}\n}\n`;
};

function main(argv) {
  const o = parseArgs(argv);
  if (!raisedBugs) throw new Error('desk-review\'s verdict.mjs, which reads a round\'s findings, is missing or out of date: run /desk-update');
  const repo = E.ghRepo(), logins = E.verdictLogins();
  if (!logins) throw new Error('config §1 GitHub handle is not set, so no review can be told to be desk\'s');
  const r = spawnSync('gh', ['pr', 'list', '--repo', repo, '--state', 'merged', '--limit', o.prs, '--json', 'number,title,body,headRefName,mergeCommit,reviews'], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`could not read ${repo}'s merged PRs: ${r.error?.message ?? r.stderr.trim()}`);
  const state = E.repoStateOf(E.stateDir());
  const prs = JSON.parse(r.stdout);
  const set = buildSet(prs, readMisses(state), keptRounds(stateFolders(state), prs), { git: (...a) => gitIn(process.cwd(), ...a), logins });
  for (const l of set.leftOut) console.log(`left out: #${l.pr}: ${l.bugs > 1 ? `${l.bugs} bugs: ` : ''}${l.why}`);
  for (const [why, bugs] of Object.entries(unattributed(set.leftOut))) console.log(`bugs left out: ${bugs}: ${why}`);
  const n = (f) => new Set(set.prs.filter(f).map((p) => p.pr)).size;
  const flagged = n((p) => p.known.length && !p.slice), clean = n((p) => !p.known.length);
  if (!flagged || !clean) throw new Error(`nothing written: a set needs a PR with a known P0 or P1 and a clean one (found ${flagged} and ${clean})`);
  writeFileSync(o.out, render(set, basename(o.out, '.json')));
  for (const seat of FINDER_SEATS) console.log(`${roleOf(seat)}: ${ownPrs(set.prs, seat).length} PRs with a bug it found on Opus (--compare-models needs ${MIN_PAIRS})`);
  console.log(`${o.out}: ${flagged} PRs with a known P0 or P1, ${clean} clean, ${n((p) => p.slice)} in the misses slice, ${new Set(set.leftOut.map((l) => l.pr)).size} with something left out`);
}

if (isMain(import.meta.url, process.argv[1])) {
  try { main(process.argv.slice(2)); } catch (e) {
    console.error(`finder-set: ${e.message}`);
    process.exit(2);
  }
}
