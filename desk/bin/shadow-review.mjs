#!/usr/bin/env node
// The shadow review of cloud-posted verdicts (issue-1557, issue-1981): every cloud PR whose verdict the
// pass takes at its head (pass/shared.mjs cloudHead, undraft.mjs verdictReadAt `cloud`) is also reviewed
// here, at that same head, in the background, so it gets the cross-vendor review a local PR gets. Not
// one whose cloud verdict is cross-vendor already (its marker's vendor=codex-cross), nor any where §3b
// "Shadow review of cloud PRs" is `off` (shadowOn). The first SHADOW_LIMIT logged make the trial whose
// summary the pass prints once; the reviews go on past it.
//
// Each enrolled PR is an item in <repo state>/shadow-review.json, keyed `<ticket>#<pr>`, holding the
// cloud review's findings as its posted body lists them. One shadow review runs at a time per repo,
// spawned by the pass as worker `shadow.<TICKET>` (a worker kind that posts nothing, as a blind audit's:
// desk-env.mjs ticketKind, worker-settings.mjs) in a worktree detached at the head. It runs desk-review
// over the PR's change and writes the review body it would have posted to the file its task names.
//
// When it ends, the pass logs both reviews' findings side by side, as one `shadow_review` event in the
// ticket ledger (ticket-ledger.mjs), and in the item. A local finding the cloud one missed is one no
// cloud finding cites in the same file within LINE_NEAR lines (missedBy). The ledger's events are the
// trial's record: the count of PRs taken and the summary are read back from it (trialFromLedger), and
// shadow-review.json is only the pass's working copy, read for them only where the ledger lever is off.
//
// The merge driver holds an enrolled PR from the moment it is queued until its review is logged
// (heldBy, `shadow-review.mjs held <pr>`), before it reads any verdict or outside review. Where the
// local review found a P0 or P1 the cloud one missed, the hold stays: the pass posts the local review on
// the PR (review-post.mjs), retrying on each pass until it posts, so a fix try takes its findings; each
// later head of the PR is reviewed locally again (round 2 on), and only a local review at a later head
// with no P0 or P1 lifts it (a `shadow_hold` event, outcome `lifted`). A clean cloud verdict alone does
// not. A PR that merges with its missed P0/P1 not held is logged as a missed hold (outcome `missed`).
// Where the PR merged before its review was logged, the P0s and P1s that review found are filed once as a
// follow-up in the repo's tracker under its create grant, naming each finding's file:line and linking
// the merged PR by its full URL; with no grant they go to the person once, as a needs-you item (followUp).
// The pass lists a held PR as held, never as READY TO MERGE (heldLabel).
// Once SHADOW_LIMIT PRs are logged the pass prints the summary once: what the local review found that
// the cloud one missed, by severity, and any missed hold (summaryLines).
//
//   node shadow-review.mjs summary [<repo slug>]   prints the summary so far, whatever the count
//   node shadow-review.mjs held <pr> [<repo slug>] prints why the merge is held and exits 0; 1 when not
//                                                   held, 2 when the file cannot be read
//   node shadow-review.mjs file [<repo slug>]      prints where the repo's shadow-review.json is
//
//   import { enroll, wanted, runShadows, summaryLines, shadowsRunning, trialFromLedger } from './shadow-review.mjs'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { cutText } from './cut-text.mjs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { batchPaths, expandHome, repoSlug } from './desk-env.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';
import { fold as ledgerFold } from './ticket-ledger.mjs';
import { ledgerOn } from './queue-ledger.mjs';
import { parseVerdict } from './undraft.mjs';
import { reviewFindings } from './fix-tries.mjs';

// The trial's size: its summary is printed once this many PRs are logged. Enrollment is not capped.
export const SHADOW_LIMIT = 10;
// §3b "Shadow review of cloud PRs": `on` (unset, or anything but `off`) or `off`.
export const shadowOn = (value) => String(value ?? '').trim().toLowerCase() !== 'off';
// Two findings in one file this many lines apart or fewer are the same finding.
export const LINE_NEAR = 3;
export const SEVERITIES = ['P0', 'P1', 'P2'];
// A spawn that fails this many times is left failed, and its place goes to the next cloud PR.
export const SPAWN_TRIES = 3;
// A recording a crashed pass left part way is claimed again after this long.
const RECORDING_MS = 600_000;
// A start a crashed pass left part way is claimed again after this long, as levers-audit's.
const STARTING_MS = 3_600_000;

export const shadowFile = (slug) => join(batchPaths(slug).state, 'shadow-review.json');
export const shadowKey = (ticket) => `shadow.${ticket}`;
// The repo's ticket ledger folder (the standing queue's, as queue-ledger.mjs ledgerTarget names it).
export const ledgerDir = (slug) => dirname(batchPaths(slug).queue);
const itemId = (ticket, pr) => `${ticket}#${Number(pr)}`;
// A review whose worker is running, being recorded, or part way through a start no crashed pass has
// left past its retry window: one is busy per repo.
const startingNow = (i, now) => i.state === 'starting' && now - Date.parse(i.starting_at) < STARTING_MS;
const busy = (i, now) => i.state === 'running' || i.state === 'recording' || startingNow(i, now);
// A round 1 review not logged yet, whatever its state but failed for good: the merge waits on it.
const pending = (i) => !i.first && i.state !== 'failed' && i.state !== 'logged';

function load(file) {
  try {
    const q = JSON.parse(readFileSync(file, 'utf8'));
    return { v: 1, items: q?.items ?? {}, summary_at: q?.summary_at ?? null };
  } catch { return { v: 1, items: {}, summary_at: null }; }
}
// Runs `fn(file's contents)` under its lock and writes it back.
function withFile(file, fn) {
  mkdirSync(dirname(file), { recursive: true });
  return withDirLock(`${file}.lock`, () => {
    const q = load(file);
    const r = fn(q);
    writeJsonAtomic(file, q);
    return r;
  }, { waitMs: 10_000, pollMs: 20 });
}

// The `path:line` a finding's text cites first, as { path, line } (line null for a bare path), or null.
export function citeOf(text) {
  const s = String(text ?? '');
  const m = /([\w./-]+):(\d+)/.exec(s);
  if (m) return { path: m[1], line: Number(m[2]) };
  const p = /(?:^|[\s`(])((?:[\w.-]+\/)+[\w.-]+\.[\w-]+)/.exec(s);
  return p ? { path: p[1], line: null } : null;
}
// What a posted desk-review body says at `head`: its counts and its findings, each { sev, text, at },
// `at` the `path:line` it cites. Null where the body carries no verdict, or one at another commit.
export function reviewSide(body, head) {
  const v = parseVerdict(body);
  if (!v || !head || !String(head).startsWith(v.sha)) return null;
  const findings = reviewFindings(body, SEVERITIES).map((f) => {
    const c = citeOf(f.text);
    return { sev: f.sev, text: f.text.replace(/^[-*]\s+/, ''), at: c ? (c.line != null ? `${c.path}:${c.line}` : c.path) : null };
  });
  return { p0: Number(v.p0) || 0, p1: Number(v.p1) || 0, p2: Number(v.p2) || 0, findings };
}

// The local findings the cloud review missed: those no cloud finding cites in the same file within
// LINE_NEAR lines (a finding citing a file with no line matches any finding in that file). A local
// finding citing nothing can match none, so it counts as missed.
export function missedBy(local, cloud) {
  const near = (a, b) => {
    const x = citeOf(a), y = citeOf(b);
    if (!x || !y || x.path !== y.path) return false;
    return x.line == null || y.line == null || Math.abs(x.line - y.line) <= LINE_NEAR;
  };
  return (local?.findings ?? []).filter((f) => !(cloud?.findings ?? []).some((c) => f.at && c.at && near(f.at, c.at)));
}
// The P0s and P1s among `missed`: the findings that hold the PR.
export const blocking = (missed) => (missed ?? []).filter((f) => f.sev === 'P0' || f.sev === 'P1');

const short = (sha) => String(sha ?? '').slice(0, 12);
const byAt = (a, b) => String(a.at ?? '').localeCompare(String(b.at ?? ''));

// The trial as the ticket ledger in `repoDir` has it, its record: { reviews, holds, from: 'ledger' }.
// `reviews` holds each PR's round 1 review once, { ticket, pr, head_sha, cloud, local, missed, at };
// `holds` each hold's outcome, { ticket, pr, head_sha, outcome, at }.
export function trialFromLedger(repoDir) {
  const st = ledgerFold(repoDir);
  const reviews = [];
  const holds = [];
  for (const [ticket, t] of Object.entries(st?.tickets ?? {})) {
    const seen = new Set();
    for (const r of [...(t.shadow_reviews ?? [])].sort(byAt)) {
      if ((r.round ?? 1) !== 1 || seen.has(r.pr)) continue;
      seen.add(r.pr);
      reviews.push({ ticket, ...r });
    }
    for (const h of t.shadow_holds ?? []) holds.push({ ticket, ...h });
  }
  return { reviews: reviews.sort(byAt), holds: holds.sort(byAt), from: 'ledger' };
}
// The trial for repo `slug`: from its ticket ledger (in `repoDir`, the standing queue's folder unless
// given) with the ledger lever on, else from shadow-review.json. The summary and the cloud cap's
// findings signal (cloud-cap.mjs) read it.
export const readTrial = (slug, repoDir = ledgerDir(slug)) => (ledgerOn() ? trialFromLedger(repoDir) : trialFromCache(load(shadowFile(slug))));
// The same from shadow-review.json, for a repo whose ledger lever is off (nothing is logged there then).
export function trialFromCache(q) {
  const items = Object.values(q?.items ?? {});
  return {
    reviews: items.filter((i) => i.first).map((i) => ({ ticket: i.ticket, pr: i.pr, head_sha: i.first.head, cloud: i.cloud, local: i.first.local, missed: i.first.missed ?? [], at: i.first.logged_at })).sort(byAt),
    holds: items.flatMap((i) => (i.outcomes ?? []).map((o) => ({ ticket: i.ticket, pr: i.pr, ...o }))).sort(byAt),
    from: 'cache',
  };
}

// The PRs the trial has taken: those its record logged, and those enrolled whose round 1 review is not
// logged yet (no event names them until it is), but not one whose review failed for good.
const taken = (q, trial) => new Set([
  ...(trial?.reviews ?? []).map((r) => itemId(r.ticket, r.pr)),
  ...Object.values(q.items).filter(pending).map((i) => itemId(i.ticket, i.pr)),
]);

// Whether ticket `ticket`'s PR `pr` is one to review still: not taken already. `trial` is the record
// (trialFromLedger), or null to read it from the file. Read without the lock, so the pass asks GitHub
// for nothing it would not enroll; enroll asks again under it.
export function wanted(file, ticket, pr, trial = null) {
  if (!ticket || pr == null) return false;
  const q = load(file);
  const t = taken(q, trial ?? trialFromCache(q));
  return !q.items[itemId(ticket, pr)] && !t.has(itemId(ticket, pr));
}

// Enrolls ticket `ticket`'s cloud PR `pr`, its verdict taken at `head` from the cloud review `body`
// (the posted desk-review the pass read there), to be reviewed locally at that head against `base`
// (the PR's base branch, or null where the read had none). -> the item, or null where it is taken
// already (wanted), the body has no verdict at the head, or that verdict is cross-vendor already.
export function enroll(file, { ticket, pr, head, base = null, body, trial = null, now = Date.now() }) {
  const cloud = reviewSide(body, head);
  if (!cloud || crossVendor(body) || !wanted(file, ticket, pr, trial)) return null;
  return withFile(file, (q) => {
    const id = itemId(ticket, pr);
    const t = taken(q, trial ?? trialFromCache(q));
    if (q.items[id] || t.has(id)) return null;
    q.items[id] = { ticket, pr: Number(pr), head, base, key: shadowKey(ticket), state: 'queued', round: 1, queued_at: new Date(now).toISOString(), tries: 0, cloud };
    return { ...q.items[id] };
  });
}

// Whether a desk-review body's verdict is cross-vendor (codex read the diff cold and refuted across vendors).
export const crossVendor = (body) => parseVerdict(body)?.vendor === 'codex-cross';

// What holds PR `pr`'s merge: { kind: 'review', item } while its round 1 review is not logged (and has
// not timed out unstarted), { kind: 'finding', item } while a missed P0/P1 is not fixed, or null.
function holding(items, pr) {
  for (const i of Object.values(items ?? {})) {
    if (Number(i.pr) !== Number(pr)) continue;
    if (pending(i) && !i.timed_out) return { kind: 'review', item: i };
    if (i.hold?.active) return { kind: 'finding', item: i };
  }
  return null;
}

// What the pass prints beside PR `pr` in place of READY TO MERGE, or null where nothing holds it.
export function heldLabel(items, pr) {
  const h = holding(items, pr);
  return !h ? null : h.kind === 'review' ? 'held by shadow review (not logged yet)'
    : 'held by shadow review (a P0/P1 the cloud review missed is not fixed yet)';
}
// The items of repo `slug`'s shadow-review.json ({} where there is none or it cannot be read).
export const shadowItems = (slug) => load(shadowFile(slug)).items;

// Why the merge of PR `pr` is held by the trial, or null: its round 1 review is not logged yet (and has
// not waited past twice the hold limit unstarted: timed_out), or a logged review found a P0/P1 the
// cloud one missed and no local review at a later head is clean yet.
export function heldBy(items, pr) {
  const h = holding(items, pr);
  if (!h) return null;
  const i = h.item;
  if (h.kind === 'review') return `its shadow review (${i.ticket}: desk's local review beside its cloud verdict at ${short(i.head)}) is not logged yet`;
  const list = (i.hold.findings ?? []).map((f) => `${f.at ?? '(no file:line)'} ${f.sev}`).join(', ');
  const now = i.state !== 'logged' ? `; the local review at ${short(i.head)} is under way` : '';
  return `desk's local review at ${short(i.hold.head)} found a P0/P1 the cloud review missed${list ? ` (${list})` : ''}, and no local review at a later head is clean yet${now}`;
}

// The review runShadows starts next: the oldest queued, or claimed `starting` by a crashed pass, where
// none is busy. -> the item, or null
export function nextDue(items, now = Date.now()) {
  const list = Object.values(items ?? {});
  if (list.some((i) => busy(i, now))) return null;
  return list.filter((i) => i.state === 'queued' || i.state === 'starting').sort((a, b) => Date.parse(a.queued_at) - Date.parse(b.queued_at))[0] ?? null;
}

// The review that takes a free local slot ahead of a new ticket this pass (DS-1240, spawn-order.mjs
// shadowFirstSlots): the one runShadows starts next, where it holds its PR's merge (heldBy) and that PR
// is still open. `prState(pr)` is GitHub's state for it (OPEN, MERGED or CLOSED), or null where it
// cannot be read: the merge driver holds it all the same, so an unread PR counts as held. A review
// holding no merge (its PR merged or closed under it) waits for a slot the tickets leave, as before.
// -> the item, or null
export function shadowAhead(items, { now = Date.now(), prState = () => null } = {}) {
  const due = nextDue(items, now);
  if (!due || !heldBy(items, due.pr)) return null;
  const st = prState(due.pr);
  return st === 'MERGED' || st === 'CLOSED' ? null : due;
}

// How many of the repo's shadow reviews are running, claimed for recording, or part way through
// starting, for the pass's worker counts. With `state`, only those whose worker was spawned into that
// batch state folder (as levers-audit's auditsIn), for the per-batch person-use floor.
export const shadowsRunning = (slug, state = null, now = Date.now()) => {
  const here = state == null ? null : resolve(expandHome(state));
  return Object.values(load(shadowFile(slug)).items).filter((i) => busy(i, now)
    && (here == null || (typeof i.state_dir === 'string' && resolve(expandHome(i.state_dir)) === here))).length;
};

// The prompt the shadow worker starts with (spawn-worker.sh's AUTOPILOT_TASK).
export function shadowTask({ pr, head, base, repo, out }) {
  const range = base ? `origin/${base}...${head}` : `the PR's base branch (gh pr view ${pr} --json baseRefName names it)...${head}`;
  return 'Follow the autopilot worker contract in your system prompt exactly. Your ticket is $TICKET: ' +
    `a local review of PR #${pr} in ${repo} at its head ${head}, beside the review its cloud session posted there. ` +
    `Your worktree $WT is checked out at that commit, detached. Your task is that one review and nothing else: run the review desk-env review-cmd prints over ${range}, the PR's change, as round 1, and fix nothing. ` +
    `When it ends, write the review body desk-review would post, its verdict lines from verdict.mjs on the results file first and then every finding under its severity heading with its file:line, to ${out}, ` +
    'and print its findings line with verdict.mjs --findings <results> --reviewer pr. ' +
    'Post nothing anywhere: no PR review or comment, no Jira ticket, comment or transition, and no commit or push. ' +
    `End with AUTOPILOT_DONE: pr=${pr} jira=none.`;
}
export function shadowBrief({ ticket, pr, head, repo }) {
  return [
    `## Local review of PR #${pr}`, '',
    `PR #${pr} in ${repo} (${ticket}) was reviewed by its cloud session at ${head}. Every cloud PR is reviewed here as well, at the same head, so it gets the cross-vendor review a local PR gets.`,
    'Review it as you would any PR, at that commit, with the review your config names. The cloud review is left out of this briefing on purpose.', '',
  ].join('\n');
}

// The merged PR's full URL (a Jira-tracked repo cannot read `#<pr>` as a link).
export const prUrl = (repo, pr) => `https://github.com/${repo}/pull/${Number(pr)}`;
// What a follow-up for PR `item.pr`, merged at `head` before its shadow review was logged, says of the
// P0/P1 `findings` that review found: { title, body } for the tracker, and `ask` for needs-you where
// there is no create grant. The body is a Bug in the desk ticket template (desk-jira's
// ticket-template.md), so desk-jira's lint passes it once it is linked to `item.ticket`; the findings'
// own words sit in a code block, where lint reads nothing. Each finding is named by its file:line.
export function followUpText(item, findings, { repo, head }) {
  const url = prUrl(repo, item.pr);
  const at = (f) => f.at ?? '(no file:line)';
  const first = findings[0];
  const list = findings.map((f) => `- ${at(f)} (${f.sev})${f.text ? `: ${f.text}` : ''}`);
  return {
    title: `Shadow review: ${first.sev} at ${at(first)}${findings.length > 1 ? ` and ${findings.length - 1} more` : ''}, found after PR #${item.pr} merged`,
    body: [
      '## Problem',
      `PR ${url} (${item.ticket}) merged at ${short(head)} before desk's shadow review of its cloud verdict was logged. That local review, at ${short(item.head)}, found ${findings.length} P0/P1 the cloud review missed, now on the base branch.`, '',
      '## Where seen',
      `local · desk's shadow review of ${url} at ${short(item.head)}`, '',
      '## Steps to reproduce',
      `1. Check out the base branch at or after ${short(head)}.`,
      `2. Read the code each finding below cites.`, '',
      '**Expected:** none of the findings holds.',
      '**Actual:** each finding below holds.', '',
      '## Diagnosis',
      `Read at ${short(item.head)}, the merged PR's head. The findings, as desk's local review wrote them:`, '',
      '```', ...list, '```', '',
      '## Acceptance criteria',
      ...findings.map((f, n) => `${n + 1}. AC${n + 1}: Given the base branch with ${url} merged, when the code at ${at(f)} runs, then the ${f.sev} finding the shadow review reported there no longer holds, and a test fails without the fix.`), '',
      '## Verification',
      '* Unit: a test for each finding, failing before the fix.',
      '* Manual: none.', '',
      '## Design',
      'No UI.', '',
      '## Out of scope',
      '* None.', '',
      '## Decisions',
      '* None.', '',
      '## Build on',
      `* Merged PR: ${url}`,
    ].join('\n'),
    ask: `PR ${url} (${item.ticket}) merged before its shadow review was logged, and that review found ${findings.map((f) => `${f.sev} at ${at(f)}`).join(', ')}: file a follow-up to fix it`,
  };
}

// A follow-up the tracker refused this many times goes to the person instead, and is not tried again.
export const FOLLOWUP_TRIES = 2;

// runShadows' followUp from the repo's tracker: `grant` is its §3 create row's value (jira-create, or
// gh-issue-create where GitHub issues are the tracker) and `row` that row's name. Only `yes` files, through
// `create(title, body)` -> { ok, ref } | { ok: false, why }; at any other value no one is here to answer,
// so the finding goes to the person through `ask(text)` (asks.mjs addAsk, which keeps one of each text).
// With `refused` (the tracker's last refusal, once it has refused FOLLOWUP_TRIES times) it goes to the
// person too, naming the refusal. `link(ref, item)`, once filed, links it to the merged PR's ticket
// (-> { ok: false, err } where it could not; anything else is linked or nothing to link).
export const followUpVia = ({ grant, row, create, ask, link = () => {} }) => (item, { title, body, ask: text }, { refused = null } = {}) => {
  if (refused) { ask(`${text} (desk tried to file it ${FOLLOWUP_TRIES} times and the tracker refused it: ${refused})`); return { ok: true, asked: true }; }
  if (grant !== 'yes') { ask(`${text} (config §3 ${row} is "${grant}", so desk did not file it)`); return { ok: true, asked: true }; }
  const r = create(title, body);
  if (!r?.ok || !r.ref) return r;
  // The follow-up is filed either way; a link left unmade goes on needs-you, so the person can add it.
  let l;
  try { l = link(r.ref, item); } catch (e) { l = { ok: false, err: String(e?.message ?? e) }; }
  if (!l || l.ok !== false) return r;
  const unlinked = String(l.err ?? l.why ?? 'the link was refused').split('\n')[0];
  ask(`Shadow-review follow-up ${r.ref} is filed but not linked to ${item.ticket}, the merged PR's ticket (${unlinked}): link it ${r.ref} blocked by ${item.ticket}`);
  return { ...r, unlinked };
};

// The text a tracker ticket carries, for alreadyFiled: a string as it is, and an Atlassian document
// (Jira's v3 description) as its text and link targets, one per line.
export function docText(doc) {
  if (doc == null) return '';
  if (typeof doc === 'string') return doc;
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (typeof n.text === 'string') out.push(n.text);
    for (const m of n.marks ?? []) if (typeof m?.attrs?.href === 'string') out.push(m.attrs.href);
    if (typeof n.attrs?.url === 'string') out.push(n.attrs.url);
    for (const c of n.content ?? []) walk(c);
    if (n.type === 'paragraph' || n.type === 'listItem' || n.type === 'codeBlock' || n.type === 'heading') out.push('\n');
  };
  walk(doc);
  return out.join(' ');
}

// The ticket among `tickets` ([{ key, text }], open or recently filed) that already files `findings` of
// merged PR `item.pr`: its text names that PR (its full URL or `PR #<pr>`) and cites the file:line of
// one of them, within LINE_NEAR lines. The file is the finding's own path, or a path ending in it with
// a directory in it, never a bare file name: a ticket that only names the file is not filing the
// finding. -> its key, or null
export function alreadyFiled(tickets, item, findings, { repo }) {
  const pr = Number(item.pr);
  const at = new RegExp(`github\\.com/${String(repo).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/pull/${pr}\\b|\\bPR #${pr}\\b`);
  const samePath = (x, c) => x === c || (x.includes('/') && (x.endsWith(`/${c}`) || c.endsWith(`/${x}`)));
  const cites = (s) => {
    const seen = [...s.matchAll(/([\w./-]+\.[\w-]+):(\d+)/g)].map((m) => ({ path: m[1], line: Number(m[2]) }));
    return findings.some((f) => {
      const c = citeOf(f.at);
      return c && c.line != null && seen.some((x) => samePath(x.path, c.path) && Math.abs(x.line - c.line) <= LINE_NEAR);
    });
  };
  for (const t of tickets ?? []) {
    const text = docText(t.text);
    if (at.test(text) && cites(text)) return t.key;
  }
  return null;
}

// §3b "Shadow review hold limit" (minutes): how long a PR held for its round 1 shadow review waits for
// that review to start before it takes the very next free slot; at twice it the hold lifts. Unset,
// blank or unreadable is 30; 0 never limits.
export const SHADOW_HOLD_LIMIT_MIN = 30;
export function shadowHoldLimit(raw) {
  const s = String(raw ?? '').trim();
  if (!s || /^todo$/i.test(s)) return { minutes: SHADOW_HOLD_LIMIT_MIN, bad: null };
  const n = Number(s);
  if (Number.isFinite(n) && n >= 0) return { minutes: n, bad: null };
  return { minutes: SHADOW_HOLD_LIMIT_MIN, bad: `config §3b "Shadow review hold limit" is "${s}": want a number of minutes, or 0 for no limit; read as ${SHADOW_HOLD_LIMIT_MIN}` };
}
// Whether `item`, a round 1 review holding its PR, has waited past `limitMs` without starting: queued,
// or left `starting` by a pass that crashed part way, past its retry window.
export const overdue = (item, limitMs, now = Date.now()) => !!item && limitMs > 0 && !item.first
  && (item.state === 'queued' || (item.state === 'starting' && !startingNow(item, now)))
  && now - Date.parse(item.queued_at) >= limitMs;
// How PR `pr` is held, for desk-q: { kind: 'review' (round 1 not logged) | 'finding' (a missed P0/P1), since }
// or null where nothing holds it.
export function holdOf(items, pr) {
  const h = holding(items, pr);
  return !h ? null : { kind: h.kind, since: (h.kind === 'review' ? h.item.queued_at : h.item.hold.since) ?? null };
}

// The PR comment the pass posts beneath the local review it posts as a hold.
export function holdNote(item, held) {
  const what = (item.round ?? 1) > 1
    ? `desk's local review of this head still finds ${held.length} P0/P1 (shadow trial of cloud verdicts, ${item.ticket}); `
    : `desk's local review of this head found ${held.length} P0/P1 the review posted from the cloud session did not (shadow trial of cloud verdicts, ${item.ticket}); `;
  return [
    '', '### Shadow review', '',
    `${what}desk holds the merge until its local review of a later head finds no P0 or P1, whatever the cloud review says there:`,
    // Each line opens with its file, not its severity, so no reader counts the finding twice (fix-tries.mjs reviewFindings).
    ...held.map((f) => `- ${f.at ?? '(no file:line)'} (${f.sev})`), '',
  ].join('\n');
}

const SPAWNED = ['session', 'worktree', 'state_dir', 'out', 'started_at', 'ended', 'recording_at', 'starting_at', 'error'];
// A review that cannot run again for good: round 1's place goes to the next cloud PR; a later round
// leaves the hold standing, until the PR's head moves again or the person merges it.
function giveUp(i, why) {
  i.error = cutText(String(why), 300);
  if ((i.round ?? 1) > 1) { i.state = 'logged'; if (i.hold) i.hold.stuck = i.head; } else i.state = 'failed';
}

// One pass's shadow reviews for repo `slug`: records each that ended, keeps each hold (posts it where
// its post failed, queues a later head's local review, notes a merge or close), then starts the oldest
// queued review where none is busy. Every effect outside this module is a dependency, so a stub stands
// in for each in tests:
//   spawn({ key, item, task, brief, out }) -> { session, worktree, state } | { error } | { wait, why }
//   ended(item) -> { at } | null           body(item) -> the local review body, or null
//   prHead(pr) -> { state, head } | null   post(item, body) -> { ok, why? }
//   ledger(item, record) -> true once written (or with no ledger), false to try again next pass
//   ledgerHold(item, outcome, head) -> as ledger, for a hold's outcome (`lifted` or `missed`)
//   readLedger() -> the trial's record (trialFromLedger), or null with no ledger (the file stands in)
//   cleanup(item)                          room() -> why no worker may start now, or null
//   outFile(item) -> where the worker writes its body
//   followUp(item, { title, body, ask }, { refused }) -> { ok, ref } once filed in the tracker, { ok, asked: true }
//     once put on needs-you (no create grant, or `refused` given), { ok: false, why } to try again next
//     pass, up to FOLLOWUP_TRIES; omitted, none is filed
//   filed(item, findings) -> the key of a ticket that files them already (alreadyFiled), or null
//   holdLimitMs: §3b "Shadow review hold limit"; a round 1 review unstarted for twice it lifts its hold
//   -> { logged: [item], held: [item], started: [item], failed: [text], summary: [line] | null, line }
export async function runShadows({ slug, repo = slug, now = Date.now(), spawn, ended, body, prHead, post, ledger, ledgerHold = () => true, readLedger = () => null, cleanup = () => {}, room = () => null, outFile, followUp = null, filed = null, holdLimitMs = 0 }) {
  const file = shadowFile(slug);
  const out = { logged: [], held: [], started: [], failed: [], notes: [], summary: null, line: null };
  if (!existsSync(file)) return out;
  const iso = new Date(now).toISOString();
  const idOf = (i) => itemId(i.ticket, i.pr);
  // A hold's outcome, to the ledger; one it cannot take yet waits on the item for a later pass.
  const logOutcome = (item, outcome, head) => { let ok = false; try { ok = ledgerHold(item, outcome, head) !== false; } catch { ok = false; } return ok ? null : { outcome, head }; };

  const ending = withFile(file, (q) => Object.values(q.items).flatMap((i) => {
    const stale = i.state === 'recording' && !(now - Date.parse(i.recording_at) < RECORDING_MS);
    const e = stale ? i.ended : i.state === 'running' ? ended(i) : null;
    if (!e) return [];
    Object.assign(i, { state: 'recording', recording_at: iso, ended: e });
    return [{ ...i }];
  }));
  for (const item of ending) {
    try {
      const round = item.round ?? 1;
      const text = body(item);
      const local = text ? reviewSide(text, item.head) : null;
      if (round > 1 && !local) {
        // A later head's review with no body says nothing of the finding: it runs again, up to SPAWN_TRIES.
        try { cleanup(item); } catch { /* a worktree left behind is not the review's result */ }
        withFile(file, (q) => {
          const i = q.items[idOf(item)];
          if (!i) return;
          i.tries = (i.tries ?? 0) + 1;
          if (i.tries >= SPAWN_TRIES) giveUp(i, `no local review body at ${short(i.head)}`);
          else { for (const k of SPAWNED) delete i[k]; i.state = 'queued'; }
        });
        out.failed.push(`${item.ticket} PR #${item.pr} local review at ${short(item.head)} wrote no review body; its hold stands`);
        continue;
      }
      const missed = round === 1 ? (local ? missedBy(local, item.cloud) : []) : blocking(local.findings);
      const record = { round, cloud: round === 1 ? item.cloud : null, local, missed };
      if (!ledger(item, record)) {
        withFile(file, (q) => { const i = q.items[idOf(item)]; if (i) i.state = 'running'; });
        out.failed.push(`${item.ticket} shadow review waits to be logged: the ticket ledger has not named its batch yet`);
        continue;
      }
      const held = blocking(missed);
      const clean = round > 1 && !held.length && !local.p0 && !local.p1;
      let hold = item.hold ?? null;
      let outcome = null;
      if (held.length || (round > 1 && !clean)) {
        const pr = prHead(item.pr);
        const h = { active: true, posted: false, head: item.head, findings: held.map((f) => ({ sev: f.sev, at: f.at })), since: item.hold?.since ?? iso };
        if (pr?.state === 'MERGED') {
          // Its P0s and P1s go to the tracker as one follow-up (filed below, and on later passes until it is).
          const followup = held.length ? { state: 'due', head: pr.head, findings: held.map((f) => ({ sev: f.sev, at: f.at, text: f.text })) } : null;
          hold = { ...h, active: false, missed: true, why: `PR #${item.pr} merged at ${short(pr.head)} before its shadow review was logged`, ...(followup ? { followup } : {}) };
          outcome = { outcome: 'missed', head: pr.head };
        }
        else if (pr?.state === 'CLOSED') hold = { ...h, active: false, why: `PR #${item.pr} is closed` };
        else if (!pr) hold = { ...h, why: `PR #${item.pr} could not be read; the review is posted on a later pass` };
        else if (pr.head !== item.head) hold = { ...h, why: `PR #${item.pr} moved to ${short(pr.head)}; that head is reviewed locally next` };
        else {
          const r = post(item, `${text.trimEnd()}\n${holdNote(item, held)}`);
          hold = r?.ok ? { ...h, posted: true } : { ...h, why: `${r?.why ?? 'the review could not be posted'}; posted again on a later pass` };
        }
      } else if (clean) {
        hold = { ...(item.hold ?? {}), active: false, lifted: { head: item.head, at: iso } };
        outcome = { outcome: 'lifted', head: item.head };
      }
      if (hold && outcome) { const u = logOutcome(item, outcome.outcome, outcome.head); if (u) hold.unlogged = u; }
      try { cleanup(item); } catch { /* a worktree left behind is not the review's result */ }
      const done = withFile(file, (q) => {
        const i = q.items[idOf(item)];
        if (!i) return null;
        Object.assign(i, { state: 'logged', logged_at: iso, local, missed, round, tries: 0, ...(hold ? { hold } : {}) });
        if (round === 1) i.first = { head: item.head, local, missed, logged_at: iso };
        if (outcome) (i.outcomes ??= []).push({ outcome: outcome.outcome, head_sha: outcome.head, at: iso });
        return { ...i };
      });
      if (done) { out.logged.push(done); if (hold?.active && hold.posted) out.held.push(done); }
    } catch (err) {
      out.failed.push(`${item.ticket} shadow review not logged, a later pass finishes it: ${String(err?.message ?? err).split('\n')[0]}`);
    }
  }

  // Each standing hold: its outcome logged where the ledger could not take it, a merge (a missed hold)
  // or close noted, a later head queued for a local review, and a post that failed tried again.
  for (const item of Object.values(load(file).items).filter((i) => i.state === 'logged' && (i.hold?.active || i.hold?.unlogged))) {
    try {
      const same = (i) => i && i.state === 'logged' && i.hold?.active && i.hold.head === item.hold.head;
      if (item.hold.unlogged && !logOutcome(item, item.hold.unlogged.outcome, item.hold.unlogged.head)) {
        withFile(file, (q) => { const i = q.items[idOf(item)]; if (i?.hold) delete i.hold.unlogged; });
      }
      if (!item.hold.active) continue;
      const pr = prHead(item.pr);
      if (!pr) continue;
      if (pr.state === 'MERGED') {
        const u = logOutcome(item, 'missed', pr.head);
        withFile(file, (q) => {
          const i = q.items[idOf(item)];
          if (!same(i)) return;
          Object.assign(i.hold, { active: false, missed: true, why: `PR #${item.pr} merged at ${short(pr.head)} with its P0/P1 not fixed`, ...(u ? { unlogged: u } : {}) });
          (i.outcomes ??= []).push({ outcome: 'missed', head_sha: pr.head, at: iso });
        });
        out.notes.push(`${item.ticket} PR #${item.pr} merged under its shadow hold: a missed hold`);
      } else if (pr.state === 'CLOSED') {
        withFile(file, (q) => { const i = q.items[idOf(item)]; if (same(i)) Object.assign(i.hold, { active: false, why: `PR #${item.pr} is closed` }); });
      } else if (pr.head && pr.head !== item.hold.head && pr.head !== item.hold.stuck) {
        const r = withFile(file, (q) => {
          const i = q.items[idOf(item)];
          if (!same(i)) return null;
          for (const k of SPAWNED) delete i[k];
          Object.assign(i, { state: 'queued', round: (i.round ?? 1) + 1, head: pr.head, queued_at: iso, tries: 0 });
          return { ...i };
        });
        if (r) out.notes.push(`${item.ticket} PR #${item.pr} moved to ${short(pr.head)} under its shadow hold: queued for a local review there`);
      } else if (pr.head === item.hold.head && !item.hold.posted) {
        // Claimed under the lock first, so a sibling batch's pass does not post it as well.
        const claim = withFile(file, (q) => {
          const i = q.items[idOf(item)];
          if (!same(i) || i.hold.posted || now - Date.parse(i.hold.posting_at ?? 0) < RECORDING_MS) return null;
          i.hold.posting_at = iso;
          return { ...i };
        });
        if (!claim) continue;
        const text = body(claim);
        const held = (claim.hold.findings ?? []);
        const r = text ? post(claim, `${text.trimEnd()}\n${holdNote(claim, held)}`) : { ok: false, why: 'its review body could not be read' };
        withFile(file, (q) => {
          const i = q.items[idOf(item)];
          if (!same(i)) return;
          delete i.hold.posting_at;
          if (r?.ok) { i.hold.posted = true; delete i.hold.why; out.held.push({ ...i }); }
          else i.hold.why = `${r?.why ?? 'the review could not be posted'}; posted again on a later pass`;
        });
      }
    } catch (err) {
      out.failed.push(`${item.ticket} shadow hold not kept this pass: ${String(err?.message ?? err).split('\n')[0]}`);
    }
  }

  // Each follow-up due for a PR merged before its review was logged: filed in the tracker, or put on
  // needs-you, once. Claimed under the lock first, so a sibling batch's pass does not file it as well.
  if (followUp) {
    for (const item of Object.values(load(file).items).filter((i) => i.hold?.followup?.state === 'due')) {
      try {
        const claim = withFile(file, (q) => {
          const i = q.items[idOf(item)];
          const f = i?.hold?.followup;
          if (f?.state !== 'due' || now - Date.parse(f.filing_at ?? 0) < RECORDING_MS) return null;
          f.filing_at = iso;
          return { ...i };
        });
        if (!claim) continue;
        const fu = claim.hold.followup;
        const text = followUpText(claim, fu.findings, { repo, head: fu.head });
        const why = (x) => String(x?.why ?? 'the follow-up could not be filed').split('\n')[0];
        let existing = null;
        try { existing = filed ? filed(claim, fu.findings) : null; } catch { existing = null; }
        let r;
        if (existing) r = { ok: true, ref: existing, existing: true };
        else {
          try { r = followUp(claim, text); } catch (e) { r = { ok: false, why: String(e?.message ?? e).split('\n')[0] }; }
          // Refused again at its last try: it goes to the person with the refusal, and is not tried again.
          if (!r?.ok && (fu.tries ?? 0) + 1 >= FOLLOWUP_TRIES) {
            let a = null;
            try { a = followUp(claim, text, { refused: why(r) }); } catch { a = null; }
            if (a?.ok) r = { ...a, refused: why(r) };
          }
        }
        withFile(file, (q) => {
          const f = q.items[idOf(item)]?.hold?.followup;
          if (!f || f.state !== 'due') return;
          delete f.filing_at;
          if (r?.ok && r.asked) Object.assign(f, { state: 'asked', at: iso, ...(r.refused ? { refused: cutText(r.refused, 300) } : {}) });
          else if (r?.ok) Object.assign(f, { state: 'filed', ref: r.ref ?? null, at: iso, ...(r.existing ? { existing: true } : {}), ...(r.unlinked ? { unlinked: cutText(r.unlinked, 300) } : {}) });
          else Object.assign(f, { tries: (f.tries ?? 0) + 1, why: cutText(why(r), 300) });
          if (f.state !== 'due') delete f.why;
        });
        out.notes.push(!r?.ok ? `${item.ticket} PR #${item.pr} follow-up not filed yet, tried again next pass: ${why(r)}`
          : r.refused ? `${item.ticket} PR #${item.pr} merged before its shadow review was logged: the tracker refused its follow-up ${FOLLOWUP_TRIES} times, so its P0/P1 is on needs-you (${r.refused})`
            : r.existing ? `${item.ticket} PR #${item.pr} merged before its shadow review was logged: its P0/P1 is filed already as ${r.ref}, recorded as its follow-up`
              : `${item.ticket} PR #${item.pr} merged before its shadow review was logged: ${r.asked ? 'its P0/P1 is on needs-you (no create grant)' : `follow-up ${r.ref ? `${r.ref} ` : ''}filed${r.unlinked ? `, not linked to ${item.ticket} (${r.unlinked}): on needs-you to link` : ''}`}`);
      } catch (err) {
        out.failed.push(`${item.ticket} PR #${item.pr} follow-up not filed this pass: ${String(err?.message ?? err).split('\n')[0]}`);
      }
    }
  }

  // A round 1 review still unstarted at twice the hold limit lifts its PR's hold (outcome `timed_out`),
  // so the PR merges on its own verdict; the review stays queued and runs when it can. An outcome the
  // ledger could not take is logged on a later pass.
  if (holdLimitMs > 0) {
    const lifted = withFile(file, (q) => Object.values(q.items).filter((i) => pending(i) && !i.timed_out && overdue(i, 2 * holdLimitMs, now)).map((i) => {
      i.timed_out = { at: iso, head: i.head, unlogged: true };
      (i.outcomes ??= []).push({ outcome: 'timed_out', head_sha: i.head, at: iso });
      return { ...i };
    }));
    for (const i of lifted) out.notes.push(`${i.ticket} PR #${i.pr} waited ${Math.round((2 * holdLimitMs) / 60_000)} min for its shadow review to start: its merge hold is lifted (timed_out)`);
  }
  for (const item of Object.values(load(file).items).filter((i) => i.timed_out?.unlogged)) {
    if (logOutcome(item, 'timed_out', item.timed_out.head)) continue;
    withFile(file, (q) => { const i = q.items[idOf(item)]; if (i?.timed_out) delete i.timed_out.unlogged; });
  }

  // The oldest queued review starts where none is busy. It is claimed `starting` under the lock, so a
  // sibling batch's pass on the same repo neither picks it nor starts another while it spawns.
  const next = withFile(file, (q) => {
    const due = nextDue(q.items, now);
    if (!due || room()) return null;
    Object.assign(due, { state: 'starting', starting_at: iso });
    return { ...due };
  });
  if (next) {
    const outPath = outFile(next);
    let s;
    try { s = await spawn({ key: next.key, item: next, out: outPath, task: shadowTask({ pr: next.pr, head: next.head, base: next.base, repo, out: outPath }), brief: shadowBrief({ ticket: next.ticket, pr: next.pr, head: next.head, repo }) }); } catch (e) { s = { error: e?.message ?? String(e) }; }
    withFile(file, (q) => {
      const i = q.items[idOf(next)];
      if (!i || i.state !== 'starting' || i.starting_at !== next.starting_at) return;
      if (s?.wait) { i.state = 'queued'; delete i.starting_at; out.failed.push(`${next.ticket} shadow review waits: ${s.why ?? s.wait}`); return; }
      if (!s || s.error || !s.session) {
        i.tries = (i.tries ?? 0) + 1;
        const why = cutText(String(s?.error ?? 'the spawn returned no session'), 300);
        if (i.tries >= SPAWN_TRIES) giveUp(i, why); else { i.state = 'queued'; i.error = why; delete i.starting_at; }
        out.failed.push(`${next.ticket} shadow review not started (try ${i.tries} of ${SPAWN_TRIES}): ${why}`);
        return;
      }
      delete i.starting_at;
      Object.assign(i, { state: 'running', session: s.session, worktree: s.worktree ?? null, state_dir: s.state ?? null, out: outPath, started_at: iso });
      out.started.push({ ...i });
    });
  }

  // The summary, once, the pass after the record has SHADOW_LIMIT PRs logged.
  try {
    const trial = readLedger() ?? trialFromCache(load(file));
    out.summary = withFile(file, (q) => {
      if (q.summary_at || trial.reviews.length < SHADOW_LIMIT) return null;
      q.summary_at = iso;
      return summaryLines(trial);
    });
  } catch (err) {
    out.failed.push(`shadow trial summary not read this pass: ${String(err?.message ?? err).split('\n')[0]}`);
  }
  const loggedText = (i) => ((i.round ?? 1) > 1
    ? `${i.ticket} PR #${i.pr} reviewed locally again at ${short(i.head)} (${i.hold?.lifted ? 'clean: merge hold lifted' : i.hold?.active ? `still ${i.missed.length} P0/P1; merge held` : `not held: ${i.hold?.why}`})`
    : `${i.ticket} PR #${i.pr} logged (${i.local ? `the cloud review missed ${i.missed.length}` : 'no local review body'}${i.hold ? (i.hold.active ? (i.hold.posted ? '; merge held' : `; merge held, review not posted: ${i.hold.why}`) : `; not held: ${i.hold.why}`) : ''})`);
  const parts = [
    ...out.logged.map(loggedText),
    ...out.notes,
    ...out.started.map((i) => `${i.ticket} PR #${i.pr} local review started at ${short(i.head)}`),
    ...out.failed,
  ];
  out.line = parts.length ? `shadow reviews: ${parts.join(', ')}` : null;
  return out;
}

// The trial's summary from its record (trialFromLedger): the findings the local review had that the
// cloud one missed, by severity, then each of them by PR, then the merges held and any missed hold.
export function summaryLines(trial) {
  const reviews = trial?.reviews ?? [];
  const holds = trial?.holds ?? [];
  const missed = reviews.flatMap((r) => (r.missed ?? []).map((f) => ({ ...f, ticket: r.ticket, pr: r.pr })));
  const by = Object.fromEntries(SEVERITIES.map((s) => [s, missed.filter((f) => f.sev === s)]));
  const noBody = reviews.filter((r) => !r.local).length;
  const heldPrs = reviews.filter((r) => blocking(r.missed).length).length;
  const lifted = holds.filter((h) => h.outcome === 'lifted');
  const missedHolds = holds.filter((h) => h.outcome === 'missed');
  return [
    `shadow trial of cloud verdicts: ${reviews.length} PR(s) reviewed locally at the cloud verdict's head${noBody ? ` (${noBody} with no local review body)` : ''}${trial?.from === 'cache' ? ', read from shadow-review.json: the ticket ledger is off' : ''}`,
    `findings the local review had that the cloud review missed: ${SEVERITIES.map((s) => `${s} ${by[s].length}`).join(', ')}`,
    ...SEVERITIES.flatMap((s) => by[s].map((f) => `  ${s} ${f.ticket} PR #${f.pr}: ${f.text}`)),
    `merges held for a missed P0/P1: ${heldPrs} PR(s), ${lifted.length} lifted by a clean local review at a later head; missed holds (merged with it not held): ${missedHolds.length}`,
    ...missedHolds.map((h) => `  missed hold ${h.ticket} PR #${h.pr} merged at ${short(h.head_sha)}`),
    'Whether to keep cloud-posted verdicts is the person\'s call.',
  ];
}

const isMain = (() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
const usage = () => { console.error('usage: shadow-review.mjs summary [<repo slug>] | held <pr> [<repo slug>] | file [<repo slug>]'); process.exit(2); };
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  summary(slug) { console.log(summaryLines(readTrial(slug || repoSlug())).join('\n')); },
  held(pr, slug) {
    if (!/^\d+$/.test(String(pr ?? ''))) usage();
    const f = shadowFile(slug || repoSlug());
    if (!existsSync(f)) process.exit(1);
    let q;
    try { q = JSON.parse(readFileSync(f, 'utf8')); } catch { console.log(`${f} could not be read`); process.exit(2); }
    const why = heldBy(q?.items, pr);
    if (!why) process.exit(1);
    console.log(why);
  },
  file(slug) { console.log(shadowFile(slug || repoSlug())); },
};
if (isMain) {
  const [cmd, ...args] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(...args);
}
