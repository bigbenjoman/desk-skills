#!/usr/bin/env node
// Who merged what, at which head: one JSON line per event, machine-wide, in ~/.desk-autopilot/merges.jsonl
// (DESK_MERGE_LOG names another file). Every desk path that merges writes here, so a merger sees that
// another is already on the PR before it merges, and the person and desk-q can read who did.
//
//   merge-log.mjs claim <PR> <sha> --by <who> [--repo <owner/name>]
//       before merging: refused (exit 11, naming the other) when another merger claimed the PR in the
//       last CLAIM_MS, recorded it merged, or armed auto-merge not since disarmed; otherwise records the
//       claim (exit 0). An `armed` record is checked against GitHub at the claim: off there, it no
//       longer holds the PR, and is closed with a `disarmed` line.
//   merge-log.mjs record <PR> <sha> --by <who> --event merged|armed|disarmed|failed [--repo <owner/name>] [--why <text>]
//       after: what happened. `armed` is auto-merge armed, which GitHub merges later; whoever turns it
//       off records `disarmed`, which releases the PR.
//   merge-log.mjs record ... [--ticket <key>]
//       names the ticket the PR is for, as the merge driver does.
//   merge-log.mjs record ... --event merged
//       a `merged` line carries `merged_by`, the login GitHub names as the merger, read from GitHub. With
//       none named, `who` is `unknown`.
//   merge-log.mjs show [--repo <owner/name>] [--pr <n>]
//       the events, oldest first, one line each.
//   merge-log.mjs show --pr <n> --latest [--repo <owner/name>]
//       the PR's latest merged (else armed, not since disarmed or failed) event as one JSON line: its event, who,
//       head SHA, time and ticket. Nothing, exit 0, when the log has none or there is no log yet.
// The repo defaults to §0 GitHub repo. `who` names the merger and stays the same across its own retries:
// `merge-driver <slug>` for the driver, `session <id or name>` for a session, and on a `merged` line
// `github <login>` for a PR merged outside desk before its merger got to it, or `unknown` where GitHub
// names no merger.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isMain } from './is-main.mjs';
import { spawnSync } from 'node:child_process';
import * as E from './desk-env.mjs';
import { EXIT } from './batch-state.mjs';
import { lock, unlock } from './dir-lock.mjs';

// How long a claim holds the PR for its merger: long enough for one merge, short enough that a merger
// that died after claiming does not hold the PR for good.
export const CLAIM_MS = 10 * 60 * 1000;
export const EVENTS = ['claim', 'merged', 'armed', 'disarmed', 'failed'];
export const logPath = () => E.expandHome(process.env.DESK_MERGE_LOG ?? join(E.HOME, '.desk-autopilot', 'merges.jsonl'));

// Each parsed line of the log with its position from 0, oldest first; a torn line is skipped, never fatal.
function parsed(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').flatMap((l, line) => { if (!l) return []; try { return [{ v: JSON.parse(l), line }]; } catch { return []; } });
}
// Every event in the log, oldest first.
export function readLog(path = logPath()) {
  return parsed(path).map((p) => p.v);
}
// readLog's events, each with `line`: its line's position in the log, which an append never moves, so a
// reader folding the log keeps how far it has read. Throws when the log cannot be read.
export function readLogLines(path = logPath()) {
  return parsed(path).flatMap(({ v, line }) => (v && typeof v === 'object' ? [{ ...v, line }] : []));
}
const append = (e, path) => { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, `${JSON.stringify(e)}\n`); };
// Every read-check-append under one lock beside the log, so two mergers claiming at once cannot both
// find the PR free.
function locked(path, fn) {
  const dir = `${path}.lock.d`;
  mkdirSync(dirname(path), { recursive: true });
  lock(dir);
  try { return fn(); } finally { unlock(dir); }
}

// Another merger already on this PR, or null: one that recorded it merged, at any time; one whose last
// event on it is `armed` (auto-merge, until it is disarmed or failed: anyone who disarms it records
// `disarmed`); or one whose last event is a claim made within CLAIM_MS. The same merger's own events
// never block it.
// `notArmed`: GitHub shows the PR's auto-merge off, so no `armed` record holds it (claim reads it).
export function otherMerger(events, { repo, pr, by, now = Date.now(), notArmed = false }) {
  const mine = events.filter((e) => e.repo === repo && String(e.pr) === String(pr));
  const merged = [...mine].reverse().find((e) => e.event === 'merged');
  if (merged && merged.by !== by) return merged;
  // A disarm ends every armed auto-merge on the PR, whoever armed it: GitHub keeps one.
  const lastDisarm = mine.map((e) => e.event).lastIndexOf('disarmed');
  const last = new Map();
  mine.forEach((e, i) => last.set(e.by, { e, i }));
  for (const [who, { e, i }] of last) {
    if (who === by) continue;
    if (e.event === 'armed' && i > lastDisarm && !notArmed) return e;
    if (e.event === 'claim' && now - Date.parse(e.at) < CLAIM_MS) return e;
  }
  return null;
}
export const shortSha = (e) => String(e.sha ?? '?').slice(0, 12);
export const eventLine = (e) => `${e.at}  ${e.repo}#${e.pr}  ${e.event}  at ${shortSha(e)}  by ${e.by}${e.why ? `  (${e.why})` : ''}`;

// Whether GitHub shows the PR's auto-merge armed now: true, false, or null when it could not be read.
export function ghArmed(repo, pr) {
  const r = spawnSync('gh', ['pr', 'view', String(pr), '--repo', repo, '--json', 'autoMergeRequest'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout).autoMergeRequest != null; } catch { return null; }
}

export function claim({ repo, pr, sha, by, now = Date.now(), armedNow = ghArmed, path = logPath() }) {
  return locked(path, () => {
    const events = readLog(path);
    // An armed record is checked against GitHub, read now under the lock: auto-merge turned off
    // anywhere (GitHub's UI, GitHub itself, a disarm whose record was lost) releases it, and it is
    // closed in the log so it reads true from then on. Unreadable, the hold stands.
    let notArmed = false;
    const held = otherMerger(events, { repo, pr, by, now });
    if (held?.event === 'armed') {
      const armed = armedNow(repo, pr);
      if (armed === null) return { ok: false, why: `${repo}#${pr} has auto-merge armed by ${held.by} in the merge log (${held.at}, at ${String(held.sha ?? '?').slice(0, 12)}), and GitHub could not be read to check it is still on: not merging` };
      if (!armed) {
        append({ at: new Date(now).toISOString(), repo, pr: String(pr), sha, by, event: 'disarmed', why: 'GitHub shows auto-merge off' }, path);
        notArmed = true;
      }
    }
    const other = otherMerger(events, { repo, pr, by, now, notArmed });
    if (other) return { ok: false, why: `${repo}#${pr} is already ${other.event === 'claim' ? 'claimed' : other.event} by ${other.by} (${other.at}, at ${shortSha(other)}): not merging` };
    append({ at: new Date(now).toISOString(), repo, pr: String(pr), sha, by, event: 'claim' }, path);
    return { ok: true };
  });
}
// The merger of a PR someone outside desk merged, as GitHub names them: `github <login>`, else `unknown`.
export const outsideMerger = (login) => (login ? `github ${login}` : 'unknown');

// `mergedBy`, on a `merged` record: the login GitHub names as the PR's merger, kept as `merged_by`;
// null when GitHub names none, which makes the merger `unknown` rather than `by`; undefined when
// GitHub was not read, which records `by` as before. -> the entry written.
export function record({ repo, pr, sha, by, event, ticket = null, why = null, mergedBy, now = Date.now(), path = logPath() }) {
  const named = event === 'merged' && mergedBy !== undefined;
  const e = { at: new Date(now).toISOString(), repo, pr: String(pr), sha, by: named && !mergedBy ? 'unknown' : by, event,
    ...(named ? { merged_by: mergedBy || null } : {}), ...(ticket ? { ticket } : {}), ...(why ? { why } : {}) };
  locked(path, () => append(e, path));
  return e;
}

// Whether two commit SHAs name the same commit, either one a prefix of the other (seven characters at least).
export const sameHead = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a));

// The PR as GitHub has it: { merged, head, login }, `login` the merger it names (null for none), or
// null when it could not be read. `more` adds { state, draft, review, rollup, base } (its
// statusCheckRollup and baseRefName), for a read that confirms a merge (gh-confirm.mjs); with `more`,
// `auto` adds { auto }, whether an auto-merge is armed, for one that confirms a write, and `reviews`
// { reviews }, its reviews oldest first; `env` is the environment gh runs under.
export function ghMerged(repo, pr, { more = false, auto = false, reviews = false, env = process.env, run = spawnSync } = {}) {
  const fields = `state,headRefOid,mergedBy${more ? ',isDraft,reviewDecision,statusCheckRollup,baseRefName' : ''}${more && auto ? ',autoMergeRequest' : ''}${more && reviews ? ',reviews' : ''}`;
  const r = run('gh', ['pr', 'view', String(pr), '--repo', repo, '--json', fields], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, env });
  if (r?.status !== 0) return null;
  try {
    const v = JSON.parse(r.stdout);
    const g = { merged: v.state === 'MERGED', head: v.headRefOid ? String(v.headRefOid) : null, login: v.mergedBy?.login ? String(v.mergedBy.login) : null };
    return more ? { ...g, state: v.state ?? null, draft: !!v.isDraft, review: v.reviewDecision || 'NONE', rollup: Array.isArray(v.statusCheckRollup) ? v.statusCheckRollup : [], base: v.baseRefName ? String(v.baseRefName) : null,
      ...(auto ? { auto: v.autoMergeRequest != null } : {}), ...(reviews ? { reviews: v.reviews ?? [] } : {}) } : g;
  } catch { return null; }
}
// The login GitHub names as the PR's merger: a string, null when it names none, or undefined when it
// could not be read.
export const ghMergedBy = (repo, pr) => { const g = ghMerged(repo, pr); return g ? g.login : undefined; };

// A PR GitHub shows merged, `g` as a read gives it ({ head, login }): its merge log line at the head
// GitHub merged, `by` the merger (merge-log's `who`; outsideMerger(g.login) for a merge desk did not
// make). -> { who, at, moved, note }: the merger the line names (`unknown` where GitHub names none, as
// record writes it), the head recorded, whether GitHub merged another head than `sha`, and what to add
// to the line where it could not be written.
export function recordMerged({ repo, pr, sha, g, by = outsideMerger(g.login), ticket = null, path = logPath() }) {
  const at = g.head || sha;
  const who = g.login ? by : 'unknown';
  let note = '';
  try { record({ repo, pr, sha: at, by, event: 'merged', mergedBy: g.login ?? null, ticket, path }); } catch (err) { note = `; not written to the merge log (${err.message})`; }
  const moved = !!g.head && !sameHead(g.head, sha);
  return { who, at, moved, note };
}
// The line naming a head GitHub merged other than the one checked.
export const movedLine = (got, sha) => `at ${got.slice(0, 9)}, not the head checked, ${sha.slice(0, 9)}: something merged unchecked`; // cut-ok: a sha

// A PR GitHub already shows merged, before this merger merged it: someone else merged it, so the line
// names them (outsideMerger) at the head GitHub merged. `read(repo, pr)` is GitHub's PR, as ghMerged
// gives it (the merge lease hold passes its own read). -> null when GitHub shows it unmerged or could
// not be read, and nothing is written; else recordMerged's result with `line` the line to print.
export function recordOutside({ repo, pr, sha, ticket = null, read = ghMerged, path = logPath() }) {
  const g = read(repo, pr);
  if (!g?.merged) return null;
  const m = recordMerged({ repo, pr, sha, g, ticket, path });
  return { ...m, line: `already merged on GitHub by ${m.who}${m.moved ? ` ${movedLine(g.head, sha)}` : ''}${m.note}` };
}

// The PR's latest `merged` event, else its latest `armed` one not ended since, else null. A disarm ends
// it whoever armed it (GitHub keeps one auto-merge); a failure ends it when its armer records it, as
// otherMerger reads it. Claims and failures are not outcomes. GitHub names repos in any case, so the
// repo matches whatever its case.
export function latest(events, { repo, pr }) {
  const mine = events.filter((e) => E.sameRepo(e.repo, repo) && String(e.pr) === String(pr));
  const merged = mine.findLast((e) => e.event === 'merged');
  if (merged) return merged;
  const i = mine.findLastIndex((e) => e.event === 'armed');
  if (i < 0) return null;
  const ended = mine.slice(i + 1).some((e) => e.event === 'disarmed' || (e.event === 'failed' && e.by === mine[i].by));
  return ended ? null : mine[i];
}

// The auto-merge armed on a PR ({ repo, pr }) and not ended since, whether or not the PR has merged, else null.
export const armedOn = (events, at) => latest(events.filter((e) => e?.event !== 'merged'), at);
// Whether a PR merged at `head`, recorded as made by `by`, was merged by desk at the head desk checked. A name proves
// nothing: a hand merge is logged under several, and GitHub can merge a head pushed after the check. What does is `by`'s
// own claim on the PR, which every desk merger makes at the head it checked and closes with a `failed` line where it
// gives up, or the auto-merge desk armed there.
export function deskMerged(events, { repo, pr, by, head }) {
  const own = events.findLast((e) => ['claim', 'failed'].includes(e?.event) && e.by === by && E.sameRepo(e.repo, repo) && String(e.pr) === String(pr));
  return (own?.event === 'claim' && sameHead(own.sha, head)) || sameHead(armedOn(events, { repo, pr })?.sha, head);
}

const USAGE = 'usage: merge-log.mjs claim <PR> <sha> --by <who> | record <PR> <sha> --by <who> --event merged|armed|disarmed|failed [--ticket <key>] [--why <text>] | show [--pr <n>] | show --pr <n> --latest   [--repo <owner/name>]';
const die = (m) => { console.error(`merge-log: ${m}`); process.exit(EXIT.SHOW_PERSON); };
const checkMerge = ({ pr, sha, by }) => { if (!/^[1-9][0-9]*$/.test(pr ?? '') || !/^[0-9a-f]{7,40}$/.test(sha ?? '') || !by) die(USAGE); };
// What each subcommand runs, given the repo, its PR, its SHA and its flags.
export const SUBCOMMANDS = {
  claim({ repo, pr, sha, by }) {
    checkMerge({ pr, sha, by });
    const r = claim({ repo, pr, sha, by });
    if (!r.ok) die(r.why);
    console.log(`claimed ${repo}#${pr} at ${sha.slice(0, 12)} for ${by}`);
  },
  record({ repo, pr, sha, by, event, ticket, why }) {
    checkMerge({ pr, sha, by });
    if (!EVENTS.includes(event) || event === 'claim') die(USAGE);
    const mergedBy = event === 'merged' ? ghMergedBy(repo, pr) : undefined;
    const e = record({ repo, pr, sha, by, event, ticket, why, mergedBy });
    console.log(`recorded ${repo}#${pr} ${event} at ${sha.slice(0, 12)} by ${e.by}${e.merged_by ? ` (GitHub: ${e.merged_by})` : ''}`);
  },
  show({ repo, prFlag, latestFlag }) {
    if (latestFlag) {
      if (!/^[1-9][0-9]*$/.test(prFlag ?? '')) die(USAGE);
      const e = latest(readLog(), { repo, pr: prFlag });
      if (e) console.log(JSON.stringify(e));
    } else for (const e of readLog()) if (e.repo === repo && (prFlag == null || String(e.pr) === String(prFlag))) console.log(eventLine(e));
    process.exit(EXIT.GO_ON);
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const args = process.argv.slice(2);
  const flag = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v ?? ''; };
  const latestFlag = args.includes('--latest'); if (latestFlag) args.splice(args.indexOf('--latest'), 1);
  const repoFlag = flag('--repo'); const by = flag('--by'); const event = flag('--event'); const why = flag('--why'); const prFlag = flag('--pr'); const ticket = flag('--ticket');
  const [cmd, pr, sha] = args;
  let repo = repoFlag;
  if (!repo) { try { repo = E.ghRepo(); } catch (e) { die(`no --repo, and §0 GitHub repo could not be read (${e.message})`); } }
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) die(USAGE);
  SUBCOMMANDS[cmd]({ repo, pr, sha, by, event, ticket, why, prFlag, latestFlag });
}
