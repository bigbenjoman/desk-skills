#!/usr/bin/env node
// The shadow trial of cloud-posted verdicts (issue-1557): before a verdict a cloud session posted
// replaces desk's local review, the first SHADOW_LIMIT cloud PRs whose verdict the pass takes at their
// head (pass/shared.mjs cloudHead, undraft.mjs verdictReadAt `cloud`) are also reviewed here, at that
// same head, in the background. Nothing waits on it: the PR goes on as part 3 lets it.
//
// Each enrolled PR is an item in <repo state>/shadow-review.json, keyed `<ticket>#<pr>`, holding the
// cloud review's findings as its posted body lists them. One shadow review runs at a time per repo,
// spawned by the pass as worker `shadow.<TICKET>` (a worker kind that posts nothing, as a blind audit's:
// desk-env.mjs ticketKind, worker-settings.mjs) in a worktree detached at the head. It runs desk-review
// over the PR's change and writes the review body it would have posted to the file its task names.
//
// When it ends, the pass logs both reviews' findings side by side: in the item, and as one
// `shadow_review` event in the ticket ledger (ticket-ledger.mjs). A local finding the cloud one missed
// is one no cloud finding cites in the same file within LINE_NEAR lines (missedBy). Where the local
// review found a P0 or P1 the cloud one missed and the PR is still open at that head, the pass posts the
// local review on the PR (review-post.mjs): it is then the latest desk-format verdict at the head, and
// not clean, so the merge driver holds the PR (REVIEW_HOLD) and the pass sends its findings to a fix try,
// until a new head has a clean verdict. Once SHADOW_LIMIT items are logged the pass prints the summary
// once: what the local review found that the cloud one missed, by severity (summaryLines).
//
//   node shadow-review.mjs summary [<repo slug>]   prints the summary so far, whatever the count
//
//   import { enroll, wanted, runShadows, summaryLines, shadowsRunning } from './shadow-review.mjs'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { batchPaths, expandHome, repoSlug } from './desk-env.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';
import { parseVerdict } from './undraft.mjs';
import { reviewFindings } from './fix-tries.mjs';

export const SHADOW_LIMIT = 10;
// Two findings in one file this many lines apart or fewer are the same finding.
export const LINE_NEAR = 3;
export const SEVERITIES = ['P0', 'P1', 'P2'];
// A spawn that fails this many times is left failed, and its place goes to the next cloud PR.
export const SPAWN_TRIES = 3;
// A recording a crashed pass left part way is claimed again after this long.
const RECORDING_MS = 600_000;

export const shadowFile = (slug) => join(batchPaths(slug).state, 'shadow-review.json');
export const shadowKey = (ticket) => `shadow.${ticket}`;
const itemId = (ticket, pr) => `${ticket}#${Number(pr)}`;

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

// Whether ticket `ticket`'s PR `pr` is one the trial still takes: not enrolled already, and fewer than
// SHADOW_LIMIT PRs enrolled whose review has not failed for good. Read without the lock, so the pass
// asks GitHub for nothing it would not enroll; enroll asks again under it.
export function wanted(file, ticket, pr) {
  if (!ticket || pr == null) return false;
  const q = load(file);
  return !q.items[itemId(ticket, pr)] && Object.values(q.items).filter((i) => i.state !== 'failed').length < SHADOW_LIMIT;
}

// Enrolls ticket `ticket`'s cloud PR `pr`, its verdict taken at `head` from the cloud review `body`
// (the posted desk-review the pass read there), to be reviewed locally at that head against `base`
// (the PR's base branch, or null where the read had none). -> the item, or null where the trial does
// not take it (wanted) or the body has no verdict at the head.
export function enroll(file, { ticket, pr, head, base = null, body, now = Date.now() }) {
  const cloud = reviewSide(body, head);
  if (!cloud || !wanted(file, ticket, pr)) return null;
  return withFile(file, (q) => {
    const id = itemId(ticket, pr);
    if (q.items[id] || Object.values(q.items).filter((i) => i.state !== 'failed').length >= SHADOW_LIMIT) return null;
    q.items[id] = { ticket, pr: Number(pr), head, base, key: shadowKey(ticket), state: 'queued', queued_at: new Date(now).toISOString(), tries: 0, cloud };
    return { ...q.items[id] };
  });
}

// How many of the repo's shadow reviews are running or claimed for recording, for the pass's worker counts.
// With `state`, only those whose worker was spawned into that batch state folder (as levers-audit's
// auditsIn), for the per-batch person-use floor.
export const shadowsRunning = (slug, state = null) => {
  const here = state == null ? null : resolve(expandHome(state));
  return Object.values(load(shadowFile(slug)).items).filter((i) => (i.state === 'running' || i.state === 'recording')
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
    `PR #${pr} in ${repo} (${ticket}) was reviewed by its cloud session at ${head}. It is one of the first ${SHADOW_LIMIT} cloud PRs reviewed here as well, at the same head, so the two reviews can be compared.`,
    'Review it as you would any PR, at that commit, with the review your config names. The cloud review is left out of this briefing on purpose.', '',
  ].join('\n');
}

// The PR comment the pass posts beneath the local review it posts as a hold.
export function holdNote(item, held) {
  return [
    '', '### Shadow review', '',
    `desk's local review of this head found ${held.length} P0/P1 the review posted from the cloud session did not (shadow trial of cloud verdicts, ${item.ticket}); `
      + 'desk holds the merge until a new head has a clean review:',
    // Each line opens with its file, not its severity, so no reader counts the finding twice (fix-tries.mjs reviewFindings).
    ...held.map((f) => `- ${f.at ?? '(no file:line)'} (${f.sev})`), '',
  ].join('\n');
}

// One pass's shadow reviews for repo `slug`: records each that ended, then starts the oldest queued
// one where none runs. Every effect outside this module is a dependency, so a stub stands in for each
// in tests:
//   spawn({ key, item, task, brief, out }) -> { session, worktree, state } | { error } | { wait, why }
//   ended(item) -> { at } | null           body(item) -> the local review body, or null
//   prHead(pr) -> { state, head } | null   post(item, body) -> { ok, why? }
//   ledger(item, record) -> true once written (or with no ledger), false to try again next pass
//   cleanup(item)                          room() -> why no worker may start now, or null
//   outFile(item) -> where the worker writes its body
//   -> { logged: [item], held: [item], started: [item], failed: [text], summary: [line] | null, line }
export async function runShadows({ slug, repo = slug, now = Date.now(), spawn, ended, body, prHead, post, ledger, cleanup = () => {}, room = () => null, outFile }) {
  const file = shadowFile(slug);
  const out = { logged: [], held: [], started: [], failed: [], summary: null, line: null };
  if (!existsSync(file)) return out;
  const iso = new Date(now).toISOString();
  const ending = withFile(file, (q) => Object.values(q.items).flatMap((i) => {
    const stale = i.state === 'recording' && !(now - Date.parse(i.recording_at) < RECORDING_MS);
    const e = stale ? i.ended : i.state === 'running' ? ended(i) : null;
    if (!e) return [];
    Object.assign(i, { state: 'recording', recording_at: iso, ended: e });
    return [{ ...i }];
  }));
  for (const item of ending) {
    try {
      const text = body(item);
      const local = text ? reviewSide(text, item.head) : null;
      const missed = local ? missedBy(local, item.cloud) : [];
      const record = { cloud: item.cloud, local, missed };
      if (!ledger(item, record)) {
        withFile(file, (q) => { const i = q.items[itemId(item.ticket, item.pr)]; if (i) i.state = 'running'; });
        out.failed.push(`${item.ticket} shadow review waits to be logged: the ticket ledger has not named its batch yet`);
        continue;
      }
      const held = blocking(missed);
      let hold = null;
      if (held.length) {
        const pr = prHead(item.pr);
        if (pr?.state !== 'OPEN' || pr.head !== item.head) hold = { posted: false, why: pr ? (pr.state !== 'OPEN' ? `PR #${item.pr} is ${String(pr.state).toLowerCase()}` : `PR #${item.pr} moved to ${String(pr.head).slice(0, 12)}`) : `PR #${item.pr} could not be read` };
        else {
          const r = post(item, `${text.trimEnd()}\n${holdNote(item, held)}`);
          hold = r?.ok ? { posted: true } : { posted: false, why: r?.why ?? 'the review could not be posted' };
        }
      }
      try { cleanup(item); } catch { /* a worktree left behind is not the review's result */ }
      const done = withFile(file, (q) => {
        const i = q.items[itemId(item.ticket, item.pr)];
        if (!i) return null;
        Object.assign(i, { state: 'logged', logged_at: iso, local, missed, ...(hold ? { hold } : {}) });
        return { ...i };
      });
      if (done) { out.logged.push(done); if (hold?.posted) out.held.push(done); }
    } catch (err) {
      out.failed.push(`${item.ticket} shadow review not logged, a later pass finishes it: ${String(err?.message ?? err).split('\n')[0]}`);
    }
  }

  const next = withFile(file, (q) => {
    const items = Object.values(q.items);
    if (items.some((i) => i.state === 'running' || i.state === 'recording')) return null;
    const due = items.filter((i) => i.state === 'queued').sort((a, b) => Date.parse(a.queued_at) - Date.parse(b.queued_at))[0];
    if (!due || room()) return null;
    return { ...due };
  });
  if (next) {
    const outPath = outFile(next);
    let s;
    try { s = await spawn({ key: next.key, item: next, out: outPath, task: shadowTask({ pr: next.pr, head: next.head, base: next.base, repo, out: outPath }), brief: shadowBrief({ ticket: next.ticket, pr: next.pr, head: next.head, repo }) }); } catch (e) { s = { error: e?.message ?? String(e) }; }
    withFile(file, (q) => {
      const i = q.items[itemId(next.ticket, next.pr)];
      if (!i) return;
      if (s?.wait) { out.failed.push(`${next.ticket} shadow review waits: ${s.why ?? s.wait}`); return; }
      if (!s || s.error || !s.session) {
        i.tries = (i.tries ?? 0) + 1;
        i.error = String(s?.error ?? 'the spawn returned no session').slice(0, 300);
        if (i.tries >= SPAWN_TRIES) i.state = 'failed';
        out.failed.push(`${next.ticket} shadow review not started (try ${i.tries} of ${SPAWN_TRIES}): ${i.error}`);
        return;
      }
      Object.assign(i, { state: 'running', session: s.session, worktree: s.worktree ?? null, state_dir: s.state ?? null, out: outPath, started_at: iso });
      out.started.push({ ...i });
    });
  }

  // The summary, once, the pass after the SHADOW_LIMIT-th review is logged.
  out.summary = withFile(file, (q) => {
    const logged = Object.values(q.items).filter((i) => i.state === 'logged');
    if (q.summary_at || logged.length < SHADOW_LIMIT) return null;
    q.summary_at = iso;
    return summaryLines(logged);
  });
  const parts = [
    ...out.logged.map((i) => `${i.ticket} PR #${i.pr} logged (${i.local ? `the cloud review missed ${i.missed.length}` : 'no local review body'}${i.hold ? (i.hold.posted ? '; merge held' : `; not held: ${i.hold.why}`) : ''})`),
    ...out.started.map((i) => `${i.ticket} PR #${i.pr} local review started at ${String(i.head).slice(0, 12)}`),
    ...out.failed,
  ];
  out.line = parts.length ? `shadow reviews: ${parts.join(', ')}` : null;
  return out;
}

// The trial's summary from its logged items: the findings the local review had that the cloud one
// missed, by severity, then each of them by PR.
export function summaryLines(items) {
  const logged = (items ?? []).filter((i) => i.state === 'logged');
  const missed = logged.flatMap((i) => (i.missed ?? []).map((f) => ({ ...f, ticket: i.ticket, pr: i.pr })));
  const by = Object.fromEntries(SEVERITIES.map((s) => [s, missed.filter((f) => f.sev === s)]));
  const noBody = logged.filter((i) => !i.local).length;
  return [
    `shadow trial of cloud verdicts: ${logged.length} PR(s) reviewed locally at the cloud verdict's head${noBody ? ` (${noBody} with no local review body)` : ''}`,
    `findings the local review had that the cloud review missed: ${SEVERITIES.map((s) => `${s} ${by[s].length}`).join(', ')}`,
    ...SEVERITIES.flatMap((s) => by[s].map((f) => `  ${s} ${f.ticket} PR #${f.pr}: ${f.text}`)),
    'Whether to keep cloud-posted verdicts is the person\'s call.',
  ];
}

const isMain = (() => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const [cmd, slug] = process.argv.slice(2);
  if (cmd !== 'summary') { console.error('usage: shadow-review.mjs summary [<repo slug>]'); process.exit(2); }
  console.log(summaryLines(Object.values(load(shadowFile(slug || repoSlug())).items)).join('\n'));
}
