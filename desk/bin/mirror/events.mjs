// The GitHub mirror's relay hints. With the machine profile's github-relay-queue row set to this
// computer's SQS queue URL, the daemon (mirror.mjs) long-polls that queue through the aws CLI, as the
// github-relay-profile row's AWS profile (the CLI's default chain where unset), whose credential_process
// is aws_signing_helper. Each message is one hint, as the relay publishes it (an SNS envelope's Message,
// or the hint itself with raw delivery):
//   { delivery, event, action, repo: 'owner/name', installation, prs: [<n>], head_sha, check, conclusion,
//     ref, after, default_branch, merged, merge_commit, at }
// and { event: 'heartbeat', at } every 5 minutes. A hint carries no body or comment text.
//
// What a hint asks of the mirror, applied idempotently (a reconcile fixes any drift):
//   pull_request closed                 mark the PR closed, or merged, from the hint: no GitHub read
//   pull_request, any other action      read that PR again in full
//   pull_request_review[_comment|_thread]  read that PR's review decision, latest reviews and threads
//   issue_comment on a PR               mark that PR's conversation comments dirty, then read them again
//   issues                              list the repo's open ci-main-red issues again
//   check_run, check_suite, status      read the head's check rollup for its PRs, CHECK_SETTLE_MS after
//                                       the first hint for that head, so a burst is one or two reads
//                                       (every read of a part of a PR reads its merge state too)
//   push to the default branch          record the repo's base tip from the hint: no GitHub read
//   anything else                       nothing
//
// The mode: `events` while a heartbeat came in the last HEARTBEAT_QUIET_MS and the last queue read
// answered, else `polling`, the mirror's minute cycle as with no relay. In events mode a cycle reads
// only what no hint tells (mirror.mjs recheck): a check started again, which moves a PR's count of checks
// in each state, a merge state GitHub worked out late, and one a move of the base changed. Every repo is
// reconciled (a snapshot) each RECONCILE_MS, counting the stored PRs it found changed, which are the
// changes the events missed. A queue read that answers after one that failed has every repo reconciled
// before its hints are handled. A PR whose hinted read did not happen (below the reserve, a closed bucket, a
// failed read or write) is not counted current, nor kept as stored by a snapshot, until a snapshot, a
// request or a hint reads it whole. The rest are counted current at each events cycle, and again as each
// queue read between cycles answers, as of the last recheck or HINT_LAG_MS before the last queue read
// began, whichever is earlier, so a change whose hint is still on its way is never read as already seen.
import { execFile } from 'node:child_process';
import * as E from '../desk-env.mjs';
import { RELAY_PROFILE_KEY, RELAY_QUEUE_KEY } from '../machine.mjs';

export const HEARTBEAT_QUIET_MS = 12 * 60 * 1000;
// How long a hint may take from GitHub to the queue.
export const HINT_LAG_MS = 30 * 1000;
export const RECONCILE_MS = 10 * 60 * 1000;
export const CHECK_SETTLE_MS = 5 * 1000;
// A queue read waits this long for a message (SQS's longest long poll).
export const RECEIVE_WAIT_S = 20;
// After a queue read fails, the next waits this long.
export const RETRY_MS = 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const iso = (ms) => new Date(ms).toISOString();

// The relay queue this computer reads, from the machine profile: { url, region, profile }, or null where
// the queue row is unset or off.
export function relayOf(url = E.machineValue(RELAY_QUEUE_KEY), profile = E.machineValue(RELAY_PROFILE_KEY)) {
  const u = String(url ?? '').trim();
  if (!u || u === 'off') return null;
  const region = /^https:\/\/sqs\.([a-z0-9-]+)\.amazonaws\.com\//.exec(u)?.[1] ?? null;
  return { url: u, region, profile: String(profile ?? '').trim() || null };
}
const awsTail = (relay) => [...(relay.region ? ['--region', relay.region] : []), ...(relay.profile ? ['--profile', relay.profile] : []), '--output', 'json'];
export const receiveArgs = (relay) => ['sqs', 'receive-message', '--queue-url', relay.url, '--max-number-of-messages', '10',
  '--wait-time-seconds', String(RECEIVE_WAIT_S), ...awsTail(relay)];
export const deleteArgs = (relay, handles) => ['sqs', 'delete-message-batch', '--queue-url', relay.url,
  '--entries', JSON.stringify(handles.map((h, i) => ({ Id: String(i), ReceiptHandle: h }))), ...awsTail(relay)];

// The aws CLI, asynchronously, so the daemon serves requests while a long poll waits. -> { status, stdout, stderr }
const execAws = (args) => new Promise((resolve) => {
  execFile('aws', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: (RECEIVE_WAIT_S + 40) * 1000 }, (err, stdout, stderr) => {
    resolve({ status: err ? (Number.isInteger(err.code) ? err.code : 1) : 0, stdout: stdout ?? '', stderr: String(stderr || err?.message || '').trim() });
  });
});

// A message body as a hint, or null: the hint itself, or an SNS envelope's Message.
export function hintOf(body) {
  let j = null;
  try { j = JSON.parse(body); } catch { return null; }
  if (j?.Type === 'Notification' && typeof j.Message === 'string') { try { j = JSON.parse(j.Message); } catch { return null; } }
  return j && typeof j === 'object' && typeof j.event === 'string' ? j : null;
}

// One read of the queue: up to 10 messages, each deleted once read, as a hint is applied idempotently
// and a reconcile covers one lost to a crash. `exec` runs the aws CLI with its arguments.
//   -> { ok: true, hints, unread } | { ok: false, error }; `unread` counts messages that were no hint
export async function readQueue(relay, { exec = execAws } = {}) {
  const r = await exec(receiveArgs(relay));
  if (r.status !== 0) return { ok: false, error: r.stderr || `aws exited ${r.status}` };
  let msgs = [];
  try { msgs = r.stdout.trim() ? JSON.parse(r.stdout).Messages ?? [] : []; } catch { return { ok: false, error: 'aws sqs receive-message printed no JSON' }; }
  const hints = msgs.map((m) => hintOf(m.Body)).filter(Boolean);
  const handles = msgs.map((m) => m.ReceiptHandle).filter(Boolean);
  if (handles.length) {
    const d = await exec(deleteArgs(relay, handles));
    if (d.status !== 0) return { ok: true, hints, unread: msgs.length - hints.length, deleteError: d.stderr || `aws exited ${d.status}` };
  }
  return { ok: true, hints, unread: msgs.length - hints.length };
}

const REVIEW_EVENTS = new Set(['pull_request_review', 'pull_request_review_comment', 'pull_request_review_thread']);
const CHECK_EVENTS = new Set(['check_run', 'check_suite', 'status']);
// What a hint asks for: 'heartbeat', 'closed', 'pr', 'reviews', 'comments', 'issues', 'checks' or 'push', or null for nothing.
export function kindOf(h) {
  if (h.event === 'heartbeat') return 'heartbeat';
  if (h.event === 'pull_request') return h.action === 'closed' ? 'closed' : 'pr';
  if (REVIEW_EVENTS.has(h.event)) return 'reviews';
  if (h.event === 'issue_comment') return 'comments';
  if (h.event === 'issues') return 'issues';
  if (CHECK_EVENTS.has(h.event)) return h.head_sha ? 'checks' : null;
  if (h.event === 'push') return h.ref && h.after ? 'push' : null;
  return null;
}

// The relay state the daemon keeps between turns.
// `unread` holds, by repo, when each PR's hinted read did not happen: { all: <ms> | null, prs: Map(<n> -> <ms>) },
// `all` for every PR of a repo whose hint work failed. `reconcile_due` holds the slugs a reconnect left to
// reconcile: their pending work waits (dueWork, nextDue) until each is. `rechecked` is the last events cycle's
// recheck, { at: <ms>, left: recheckRepos' answer, marked: <ms> }, `marked` the time it last marked the stored
// PRs current as of (mirror.mjs relayTurn), or null with none that still holds.
export const newState = () => ({ rechecked: null, heartbeat_at: null, mode: 'polling', since: null, why: 'no relay heartbeat yet',
  queue: { ok: null, down_since: null, error: null, retry_at: 0, read_at: null }, reconcile_at: null, reconcile_due: new Set(),
  pending: new Map(), unread: new Map(), reconciles: [], hints: 0 });

const prsOf = (h) => (Array.isArray(h.prs) ? h.prs : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
const timeOf = (h, now) => { const t = Date.parse(h.at ?? ''); return Number.isFinite(t) && t <= now ? t : now; };

// Takes a queue read (readQueue's, with `began`, when it was started, where known) into `st` at `now`:
// the queue's state, each heartbeat, and each hint for a repo in `repos` ([{ slug, ghRepo }]) as
// pending work. `defaultBranch(slug)` names a repo's default branch where its push hint does not. A read
// that answers after one that failed has every repo reconciled first (reconcile_due), its hints held.
export function take(st, read, { now, repos, defaultBranch = () => null, log = () => {} }) {
  if (!read.ok) {
    if (st.queue.ok !== false) log(`the relay queue could not be read: ${read.error}; it is read again in ${RETRY_MS / 1000}s`);
    st.queue = { ok: false, down_since: st.queue.down_since ?? iso(now), error: read.error, retry_at: now + RETRY_MS };
    return;
  }
  if (st.queue.ok === false) {
    log(`the relay queue answers again (unread since ${st.queue.down_since}), so every repo is reconciled before its hints are handled`);
    st.reconcile_due = new Set(repos.map((r) => r.slug));
  }
  st.queue = { ok: true, down_since: null, error: null, retry_at: 0, read_at: Math.min(read.began ?? now, now) };
  if (read.unread) log(`${read.unread} relay message${read.unread === 1 ? ' was' : 's were'} no hint, and dropped`);
  if (read.deleteError) log(`the relay messages read could not be deleted (${read.deleteError}), so they may come again`);
  const bySlug = new Map(repos.map((r) => [r.ghRepo.toLowerCase(), r.slug]));
  for (const h of read.hints ?? []) {
    const kind = kindOf(h);
    if (kind === 'heartbeat') { st.heartbeat_at = Math.max(st.heartbeat_at ?? 0, timeOf(h, now)); continue; }
    const slug = bySlug.get(String(h.repo ?? '').toLowerCase());
    if (!kind || !slug) continue;
    st.hints++;
    const at = timeOf(h, now);
    if (kind === 'push') {
      const branch = h.default_branch ?? defaultBranch(slug);
      if (!branch || h.ref !== `refs/heads/${branch}`) continue;
      const was = st.pending.get(`push:${slug}`);
      if (!was || was.at <= at) st.pending.set(`push:${slug}`, { kind, slug, due: now, ref: h.ref, sha: h.after, at });
    } else if (kind === 'issues') {
      st.pending.set(`issues:${slug}`, { kind, slug, due: now, at });
    } else if (kind === 'checks') {
      const key = `checks:${slug}@${h.head_sha}`, was = st.pending.get(key);
      if (was) for (const n of prsOf(h)) was.numbers.add(n);
      else st.pending.set(key, { kind, slug, sha: h.head_sha, numbers: new Set(prsOf(h)), due: now + CHECK_SETTLE_MS });
    } else {
      for (const number of prsOf(h)) {
        const key = `${kind}:${slug}#${number}`;
        st.pending.set(key, { kind, slug, number, due: now, at, ...(kind === 'closed' ? { merged: h.merged === true, merge_commit: h.merge_commit ?? null } : {}) });
      }
    }
  }
}

// Asks for PR `number` of `slug` to be read whole at `now`, as a pull_request hint does, unless work for
// it is already pending.
export function owe(st, slug, number, now) {
  if (!pendingFor(st, slug, number)) st.pending.set(`pr:${slug}#${Number(number)}`, { kind: 'pr', slug, number: Number(number), due: now, at: now });
}

// The pending work due at `now` for a repo no reconcile is owed, taken out of `st`, by repo: { <slug>: { closed: [{ number, merged,
// merge_commit, at }], push: { ref, sha, at } | null, pr: [n], reviews: [n], comments: [n], issues: bool,
// checks: [{ sha, numbers }] } }, or null when nothing is due.
export function dueWork(st, now) {
  const out = {};
  for (const [key, w] of st.pending) {
    if (w.due > now || st.reconcile_due.has(w.slug)) continue;
    st.pending.delete(key);
    const r = (out[w.slug] ??= { closed: [], push: null, pr: [], reviews: [], comments: [], issues: false, checks: [] });
    if (w.kind === 'closed') r.closed.push({ number: w.number, merged: w.merged, merge_commit: w.merge_commit, at: iso(w.at) });
    else if (w.kind === 'push') r.push = { ref: w.ref, sha: w.sha, at: iso(w.at) };
    else if (w.kind === 'issues') r.issues = true;
    else if (w.kind === 'checks') r.checks.push({ sha: w.sha, numbers: [...w.numbers] });
    else r[w.kind].push(w.number);
  }
  return Object.keys(out).length ? out : null;
}
// When the next pending work falls due (ms), or Infinity with none; work held for a reconcile waits for a cycle.
export const nextDue = (st) => Math.min(...[...st.pending.values()].filter((w) => !st.reconcile_due.has(w.slug)).map((w) => w.due));
// Whether PR `number` of `slug` has work pending: a check hint naming it, or any other hint for it.
export const pendingFor = (st, slug, number) => [...st.pending.values()].some((w) => w.slug === slug
  && (w.number === Number(number) || w.numbers?.has(Number(number))));

// Takes applyHints' `unread` into `st` at `now`: each PR whose hinted read did not happen (null: every PR
// of the repo) is marked unread as of `now`. A part read clears no mark: only a whole read does (unreadFor).
export function noteReads(st, { unread = {} } = {}, now = Date.now()) {
  for (const [slug, ns] of Object.entries(unread)) {
    const u = st.unread.get(slug) ?? { all: null, prs: new Map() };
    if (ns === null) u.all = now; else for (const n of ns) u.prs.set(Number(n), now);
    st.unread.set(slug, u);
  }
}
// Whether the stored copy `p` of PR `number` of `slug` is still unread: marked, and read whole (full_at)
// by nothing since, whether a snapshot, a request or a hint read it.
export function unreadFor(st, slug, number, p) {
  const u = st.unread.get(slug);
  const mark = Math.max(u?.prs.get(Number(number)) ?? -Infinity, u?.all ?? -Infinity);
  return mark > -Infinity && !(Date.parse(p?.full_at ?? '') > mark);
}
// Drops the marks of `slug` its stored PRs `prs` ({ <n>: copy }) no longer need: a PR gone from the open
// set, or read whole since its mark.
export function pruneUnread(st, slug, prs = {}) {
  const u = st.unread.get(slug);
  if (!u) return;
  for (const n of [...u.prs.keys()]) if (!prs[n] || Date.parse(prs[n].full_at ?? '') > u.prs.get(n)) u.prs.delete(n);
  if (u.all != null && Object.values(prs).every((p) => Date.parse(p.full_at ?? '') > u.all)) u.all = null;
  if (u.all == null && !u.prs.size) st.unread.delete(slug);
}
// The time an events cycle counts the stored PRs current as of, at `now`: HINT_LAG_MS before the last
// queue read that answered began.
export const currentAt = (st, now) => Math.min(now, (st.queue.read_at ?? now) - HINT_LAG_MS);

// The mode at `now` and why, logging a change: { mode, why }.
export function tickMode(st, now, log = () => {}) {
  const quiet = st.heartbeat_at == null ? null : now - st.heartbeat_at;
  const why = st.queue.ok === false ? `the relay queue could not be read since ${st.queue.down_since}: ${st.queue.error}`
    : st.heartbeat_at == null ? 'no relay heartbeat yet'
      : quiet > HEARTBEAT_QUIET_MS ? `no relay heartbeat for ${Math.round(quiet / 60000)} minutes (the last at ${iso(st.heartbeat_at)})`
        : null;
  const mode = why ? 'polling' : 'events';
  if (mode !== st.mode) {
    log(mode === 'events' ? 'the relay beats, so the mirror reads GitHub on its hints, reconciling every 10 minutes'
      : `${why}, so the mirror polls GitHub every minute until the relay beats again`);
    st.since = iso(now);
  }
  st.mode = mode;
  st.why = why;
  return { mode, why };
}

// Records a reconcile at `now` that found `changed` stored PRs changed: the repos `done` (slugs; every
// repo where null) were reconciled, and where `whole`, every repo was read, so the RECONCILE_MS clock restarts.
export function noteReconcile(st, now, changed, done = null, whole = true) {
  if (whole) st.reconcile_at = now;
  if (done) for (const slug of done) st.reconcile_due.delete(slug); else st.reconcile_due.clear();
  st.reconciles = [...st.reconciles.filter(([t]) => now - t < HOUR_MS), [now, changed]];
}

// The state as mirror.json keeps it, for status and health.
export const summary = (st, now) => {
  const hour = st.reconciles.filter(([t]) => now - t < HOUR_MS);
  return { mode: st.mode, since: st.since, why: st.why, heartbeat_at: st.heartbeat_at == null ? null : iso(st.heartbeat_at),
    queue_error: st.queue.ok === false ? st.queue.error : null, reconcile_at: st.reconcile_at == null ? null : iso(st.reconcile_at),
    reconciles_last_hour: hour.length, missed_last_hour: hour.reduce((s, [, n]) => s + n, 0), hints: st.hints };
};
