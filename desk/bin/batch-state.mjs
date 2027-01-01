// What a batch's queue says about itself, shared by pass.mjs and queue.mjs. Pure: takes the parsed
// queue, reads nothing. Also the exit-code contract every orchestration script shares, and the one
// place they read the queue and triage records, so a corrupt file refuses the same way in all four.
import {
  cleanMerge,
  isBaseMerge,
} from './base-merge.mjs';
import { heldFile } from './build-memo.mjs';
import {
  LOCK_KIND,
  describeCond,
  personClears,
  restating,
} from './clears-when.mjs';
import { ticketIssue } from './closing-keywords.mjs';
import { cutText } from './cut-text.mjs';
import { postMergeUnmade } from './harvest.mjs';
import {
  describeUntil,
  parseUntil,
} from './hold-until.mjs';
import {
  isRealDay,
  localDay,
} from './machine.mjs';
import {
  movedOut,
  readSettled,
  settleMoved,
  siblingQueues,
} from './moved-out.mjs';
import {
  listTail,
  parkClauses,
} from './park-words.mjs';
import { parsedFile } from './parse-cache.mjs';
import {
  PARK_KINDS,
  blockersOf,
} from './queue-states.mjs';
import {
  archivePath,
  attachArchive,
  keys as keysIn,
  mergedPrs,
  readArchive,
  readArchiveSeen,
} from './queue-store.mjs';
import { utc } from './utc.mjs';
import {
  existsSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';

// pass.mjs, plan-batch.mjs, queue.mjs and answer.mjs exit only with these, so the orchestrator branches
// on a number rather than on wording: go on; nothing to do yet, keep looping; show the person (an
// error, a refusal, a ticket that needs them, or a finished batch).
export const EXIT = Object.freeze({ GO_ON: 0, NOTHING_YET: 10, SHOW_PERSON: 11 });

// A refusal the person can act on: thrown where a predictable bad input is met, it reaches them as its
// message, never as a stack.
export class Refusal extends Error {}
export const describeCrash = (e) => (e instanceof Refusal ? e.message : e?.stack ?? String(e));

// The regex source that finds work id `k` in a PR's title or head branch: `issue-N` also as `#N`; any
// other id bounded so the slug after it (`fix/BUG-119-login`) matches and a longer id (`BUG-119-5`,
// `BUG-1190`) does not. merge-driver.sh and intake.mjs landedOn both match PRs with it.
export function keyPattern(k) {
  const n = ticketIssue(k);
  if (n != null) return `(^|[^A-Za-z0-9-])issue-${n}([^0-9]|$)|#${n}([^0-9]|$)`;
  return `(^|[^A-Za-z0-9-])${k.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}($|[^A-Za-z0-9-]|-[^0-9])`;
}

// The regex source that finds any id of `k`'s family (its letters and dash: DS-, T-) in a PR's title or
// head, or '' for an id with none: an issue-<n> key's family is issue-<n> and #<n>, which keyPattern
// counts as naming it too. merge-driver.sh prs and pass/merge-stall.mjs give a PR by name only to the id
// its first key of the family is (namedFirst), so a PR on fix/T-9 titled "follows T-1" is never T-1's.
export function keyFamily(k) {
  if (ticketIssue(k) != null) return '(?<![A-Za-z0-9-])issue-[0-9]+(?![0-9])|#[0-9]+(?![0-9])';
  if (!/^[A-Za-z][A-Za-z0-9_]*-[0-9]+$/.test(k)) return '';
  return `(?<![A-Za-z0-9-])${k.replace(/[0-9]+$/, '').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}[0-9]+(?![0-9])`;
}
// The PR numbers ticket `t` records: its result's, a cloud session's and a draft's.
export const recordedPrs = (t) => [t?.result?.pr, t?.cloud?.pr, t?.draft_pr].map(Number).filter((n) => Number.isInteger(n) && n > 0);
// Whether PR `p`'s first id of `key`'s family, in its head, else its title, is `key` (a #<n> read as
// issue-<n>).
export function namedFirst(key, p) {
  const fam = keyFamily(String(key));
  if (!fam) return false;
  const first = (s) => new RegExp(fam).exec(String(s ?? ''))?.[0] ?? null;
  return (first(p?.headRefName) ?? first(p?.title) ?? '').replace(/^#/, 'issue-') === key;
}

// A JSON state file read at the point of use: a missing, unreadable or corrupt one refuses with the
// action that fixes it, never a bare JSON.parse stack.
export function readJsonOrRefuse(path, action) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (e) { throw new Refusal(`${path} could not be read (${e.code ?? e.message}): ${action}`); }
  try { return JSON.parse(text); } catch (e) { throw new Refusal(`${path} is not valid JSON (${e.message}): ${action}`); }
}
// The paths this module builds under a batch's state folder, `<KEY>` standing for the ticket. Every
// one goes through statePath, which refuses a name not declared here.
export const STATE_PATHS = Object.freeze({
  triage: 'triage/<KEY>.json', parks: 'parks/<KEY>.json', answers: 'answers/<KEY>.txt',
  triageRules: 'triage/<KEY>.rules.json', triageCalls: 'triage/<KEY>.calls', triageAside: 'triage/<KEY>.earlier.json',
});
export function statePath(stateDir, name, key) {
  if (!Object.hasOwn(STATE_PATHS, name)) throw new Error(`not a declared state path: ${name}`);
  return join(stateDir, STATE_PATHS[name].split('<KEY>').join(key));
}
// The two every script reads: the batch queue and a ticket's triage record. A queue's archived tickets
// are found by key behind its live ones (queue-store.mjs attachArchive), and one a cut-off move left here as
// well as in its new batch is taken out (moved-out.mjs).
const readQueueWith = (path, archive) => attachArchive(settleMoved(path, readJsonOrRefuse(path,
  `restore it, or re-create ${path} (queue.mjs init <batch-name>, then re-seed it with plan-batch.mjs) — refusing to read it as an empty batch`)), path, archive);
export const readQueue = (path) => readQueueWith(path, readArchive);
// readQueue's answer, parsed again only once the queue or its archive changes (parse-cache.mjs), for a
// caller that only reads it: every caller shares the one object, so it must never be changed or written.
// `read` is a reader giving the same answer with its own refusal (desk-q's).
export function readQueueSeen(path, read = (p) => readQueueWith(p, readArchiveSeen)) {
  const files = [path, archivePath(path)];
  const q = parsedFile('queue', files, () => read(path));
  // A move cut off since that parse changed only the other batch's file.
  if (!movedOut(path, q?.tickets).length) return q;
  return parsedFile('queue less moved', [...files, ...siblingQueues(path)], () => settleMoved(path, read(path)));
}
export const readTriage = (stateDir, t) => readJsonOrRefuse(statePath(stateDir, 'triage', t), `re-run triage.sh ${t}`);
// readTriage's answer, parsed again only once the record changes (parse-cache.mjs): desk-q's and the wait
// graph's one reader, so both share the one answer. Throws as readTriage does; never change what it returns.
export const readTriageSeen = (stateDir, t) => parsedFile('triage record', statePath(stateDir, 'triage', t), () => readTriage(stateDir, t));
// A triage record's unknowns as text, each once, in its order.
export const unknownsOf = (unknowns) => [...new Set((Array.isArray(unknowns) ? unknowns : []).map((u) => String(u?.question ?? u ?? '').trim()).filter(Boolean))];
// Those of queue ticket `t` still open: less each one answer.mjs recorded answered (answered_questions).
export const openUnknowns = (unknowns, t) => {
  const done = new Set(Array.isArray(t?.answered_questions) ? t.answered_questions : []);
  return unknownsOf(unknowns).filter((u) => !done.has(u));
};

// Every question ticket `t` has open, each once: its triage record's `unknowns` not yet answered, then the ones
// plan-batch added when it seeded the queue entry (`plan_questions`).
export const openQuestionList = (unknowns, t) => [...new Set([...openUnknowns(unknowns, t), ...(Array.isArray(t?.plan_questions) ? t.plan_questions : [])]
  .map((s) => String(s).replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean))];

// The PR state the last pass recorded for a done ticket's PR (pr_status), or null when none was read.
// Nothing here calls GitHub.
export const prStatusOf = (t) => (t?.state === 'done' && t.result?.pr != null && t.pr_status?.pr === t.result.pr ? t.pr_status : null);
// The same, or for a ticket not done on a PR the status of its own open PR, kept while that PR needs a fix
// (stuck_pr, pass/stuck-prs.mjs); null for neither.
export const openStatusOf = (t) => (t?.state === 'done' && t.result?.pr != null ? prStatusOf(t) : t?.stuck_pr ?? null);

// An undraft record of the one rerun the pass gives a draft's red checks whose failed logs name no file its
// PR changes (fix-tries.mjs classedRerun): the `rerun`, its `wait` for the run's other jobs to finish first,
// or the `wait` while the rerun runs (fix-tries.mjs outsideRerunWait).
export const outsideRerunRecord = (u) => (u?.call === 'rerun' || (u?.call === 'wait' && /^checks/.test(u.why ?? ''))) && /names? no file this PR changes/.test(u.why ?? '');
// A done ticket whose open draft holds such a record: its PR is open but nothing is done with it until
// that rerun finishes, so the ticket waits on checks, which the queue table and desk-q both show as its state.
export const checksRerun = (t) => {
  const ps = prStatusOf(t);
  return ps?.state === 'OPEN' && ps.isDraft === true && outsideRerunRecord(t.undraft);
};

// The words for a pending handoff that full slots hold, `heldBy` naming what holds them: the pass report
// (pass/deadlines.mjs) and desk-q both say it in these words.
export const slotWaitWords = (heldBy) => `waiting for a slot (held by ${heldBy.join(', ')})`;
// What holds the slots a pending handoff waits for, as the last pass recorded on its handoff wait
// (pass/deadlines.mjs), or null where none holds it.
export const slotHeldBy = (t) => (t?.state === 'triaged' && t.handoff === 'pending' && t.waits?.handoff?.held_by?.length ? t.waits.handoff.held_by : null);
// The words for a pending handoff a running ticket's files hold back, `collision` being
// [{ file, with: [the tickets holding it] }]: the pass report and desk-q both say it in these words.
export const collisionWaitWords = (collision) => `held by collision on ${collision.map((c) => `${c.file} with ${c.with.join(', ')}`).join('; ')}`;
// The collision a pending handoff waits on, as the last pass recorded on its handoff wait, or null.
export const collisionHeldBy = (t) => (t?.state === 'triaged' && t.handoff === 'pending' && t.waits?.handoff?.collision?.length ? t.waits.handoff.collision : null);
// What a pending handoff waits on with nothing for the person to do, in those words: full slots or a
// collision, or null where neither holds it.
export const handoffWaitText = (t) => (slotHeldBy(t) ? slotWaitWords(slotHeldBy(t)) : collisionHeldBy(t) ? collisionWaitWords(collisionHeldBy(t)) : null);

// merged_at keeps only a ticket's first merge, so a live ticket requeued after it is not merged on it: only
// its current PR merging counts (merge-driver.sh release_chain, queue.mjs requeue's own holds). Whether t,
// merged once, has gone round again since: waiting for its next worker (triaged or running, held behind its
// own blockers at the requeue, or failed before a worker spawned); respawned, in any state (merged_pr, which
// its spawn keeps); or, respawned before merged_pr was kept, done on a PR its status reads OPEN after
// merged_at, or done on a PR other than the one its status names. A status read before merged_at is from
// before the driver merged it, so it counts at once. A parked ticket never requeued (one a stop holds
// included), or a done one never respawned, keeps the merge it records. Never for an archived ticket.
const through = (t) => t.state === 'done' && (t.result?.pr == null || prStatusOf(t)?.state === 'MERGED');
// Waiting for its next worker: queued or running, held behind its blockers (held_by: a stop holds behind
// none), or failed before a worker spawned (a requeue clears session_id, and only a spawn sets it).
export const awaitingWorker = (t) => ['triaged', 'running'].includes(t.state)
  || (t.state === 'parked' && String(t.park?.question ?? '').startsWith('held by orchestrator') && blockersOf(t).length > 0)
  || (t.state === 'failed' && t.spawn_failed === true && !t.session_id);
// The states of a ticket with work left and no worker on it.
export const RESTING = new Set(['queued', 'triaged', 'parked', 'failed']);
const openLater = (t) => prStatusOf(t)?.state === 'OPEN' && Date.parse(t.pr_status.at) > Date.parse(t.merged_at);
// Done on a PR other than the one its status names: that status is from an earlier round.
const otherRound = (t) => t.state === 'done' && t.result?.pr != null && t.pr_status?.pr != null && Number(t.pr_status.pr) !== Number(t.result.pr);
export const reworked = (t) => !!t?.merged_at && !through(t) && (awaitingWorker(t) || mergedPrs(t).length > 0 || openLater(t) || otherRound(t));

// A ticket shipped outside its worker, recorded done: the `queue.mjs` arguments pass.mjs and
// needs-you.mjs both write. Where the queue's PR status is that PR's, it is marked merged as well, or the
// done ticket would read as an unmerged PR until the next pass reads GitHub.
export const shippedSet = (t, how, pr = null, mergedAt = null) => ['set', t.key, 'state=done', 'park=null', 'handoff=null', 'handoff_stage=null', 'resume=null',
  `result.summary=shipped outside its worker: ${how}`, ...(pr == null ? [] : [`result.pr=${pr}`]),
  ...(pr != null && Number(t.pr_status?.pr) === Number(pr) ? ['pr_status.state=MERGED', ...(mergedAt ? [`pr_status.merged_at=${mergedAt}`] : [])] : [])];

// How a done record shipped on PR #pr of GitHub repo `repo` (owner/name), another repo's, says so in its summary
// (needs-you.mjs), and that PR, { pr, url }, read back from a summary holding it, else null. The queue keeps the
// PR's url only in pr_status, which the ticket ledger never records, so the summary is the ledger's one record
// that the PR was another repo's.
export const shippedElsewhere = (pr, repo) => `PR #${pr} merged in ${repo}`;
export function shippedElsewhereOf(summary) {
  const m = /\bPR #(\d+) merged in ([\w.-]+\/[\w.-]+)/.exec(typeof summary === 'string' ? summary : '');
  return m ? { pr: Number(m[1]), url: `https://github.com/${m[2]}/pull/${m[1]}` } : null;
}

// A parked ticket recorded done on PR #pr, its park cleared: the `queue.mjs set` fields the pass writes
// when it opens a refused worker's draft itself, and queue.mjs finish when the orchestrator finished the
// last step. draft_pr only while the PR is a draft.
export const doneOnPr = (pr, { draft = false, summary }) => ['state=done', 'park=null', 'handoff_stage=null', `result.pr=${pr}`,
  ...(draft ? [`draft_pr=${pr}`] : []), `result.summary=${summary}`];

// The PR a parked ticket recorded: the one it opened, else its draft. A PR that merged before the
// ticket was requeued for more work (merged_at) belongs to that earlier work, not to this park.
export const ownPr = (t) => { const earlier = t.merged_at ? Number(t.result?.pr) : NaN; return [t.result?.pr, t.draft_pr].find((n) => n != null && Number(n) !== earlier) ?? null; };
// The PRs of the queues' tickets not recorded merged or closed: each ticket's own PR, unless its kept
// status already has that PR merged or closed.
export function openTicketPrs(queues) {
  const out = new Set();
  for (const q of queues) {
    for (const t of Object.values(q?.tickets ?? {})) {
      const n = t ? Number(ownPr(t)) : NaN;
      if (!Number.isInteger(n) || n <= 0) continue;
      if (Number(t.pr_status?.pr) === n && ['MERGED', 'CLOSED'].includes(t.pr_status?.state)) continue;
      out.add(n);
    }
  }
  return [...out].sort((a, b) => a - b);
}
// Whether that PR is open, as far as its last read status says.
export const onOpenPr = (t) => ownPr(t) != null && !['CLOSED', 'MERGED'].includes(t.pr_status?.state);
// A parked ticket's own PR, when one merging leaves only its after-merge steps: none once a worker was
// sent back on it already (merged_tail), so a park of that worker's stays the person's.
export function mergedTailPr(t) {
  const pr = ownPr(t);
  return pr == null || Number(t.merged_tail) === Number(pr) ? null : Number(pr);
}
// The `queue.mjs` arguments that send it back for those steps alone, which pass.mjs and needs-you.mjs
// both run around their own `requeue`: `before` it (null when there is nothing to clear; a handoff
// stage would start it at that stage's work rather than the tail), on a `refused` requeue (the stage put
// back, and the PR marked so it is not tried again), and `after` it, which the briefing reads (pass.mjs
// writeBrief).
export function mergedTailSteps(t, pr, mergedAt = null) {
  const stage = t.handoff_stage != null ? [`handoff_stage=${t.handoff_stage}`] : [];
  const at = mergedAt ? ` at ${utc(mergedAt)}` : '';
  return {
    before: stage.length ? ['set', t.key, 'handoff_stage=null'] : null,
    refused: ['set', t.key, `merged_tail=${pr}`, ...stage],
    after: ['set', t.key, `merged_tail=${pr}`,
      `cleared=${JSON.stringify({ what: `PR #${pr} merged${at}, and ${t.key} is not done in Jira yet`, tail: { pr, merged_at: mergedAt } })}`],
  };
}

// Why a worktree holds work origin lacks, read with `git` (its arguments -> stdout, or null when the read
// fails): uncommitted tracked changes, or commits its branch has not pushed. -> the reason; null when it
// has neither; undefined when git cannot say. pass.mjs holds a worktree on it, and needs-you.mjs list
// drops that hold once it reads null.
export function gitHold(wt, git) {
  const diff = git(['diff', '--name-only', 'HEAD']);
  if (diff == null) return undefined;
  const dirty = diff.split('\n').filter(Boolean);
  if (dirty.length) return `its worktree ${wt} has uncommitted changes (${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? `, and ${dirty.length - 5} more` : ''})`;
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!branch || branch === 'HEAD') return undefined;
  const ahead = git(['rev-list', '--count', `origin/${branch}..HEAD`]);
  if (ahead == null) return undefined;
  return Number(ahead) > 0 ? `its branch ${branch} is ${ahead} commit(s) ahead of origin/${branch}, not pushed` : null;
}
// The commits a branch has not pushed, where each of its own (not on origin/<base>) is a clean merge of
// the base (base-merge.mjs isBaseMerge and cleanMerge: no hand resolution or edit). A worktree holding only
// these holds nothing origin lacks but what the base has, so dropping them (git reset --keep
// origin/<branch>) loses no work: the next sync try merges the current base again. Read with `git` as
// gitHold reads, origin's refs fetched first. -> the merges' shas ([] where every unpushed commit is
// already on the base), or null where any commit is the branch's own, or git cannot say.
export function baseMergesOnly(git, branch, base) {
  const out = git(['rev-list', '--parents', 'HEAD', `^origin/${branch}`, `^origin/${base}`]);
  if (out == null) return null;
  const run = (args) => { const o = git(args); return { ok: o != null, out: (o ?? '').trim() }; };
  const rows = out.split('\n').map((l) => l.trim().split(/\s+/)).filter((r) => r[0]);
  if (!rows.every((r) => isBaseMerge(r, `origin/${base}`, run) && cleanMerge(r, run))) return null;
  return rows.map((r) => r[0]);
}
// Origin's branch merged into the head (git merge --no-edit), where every commit origin has that the head
// lacks is either a merge whose remerge-diff is empty (git merged it with no hand resolution or edit) or
// in the head by its patch (git cherry), and the merge leaves the head's tree as it was, so it brings
// nothing back that the head dropped (a change its worker reverted, say). -> { head, shas }: the new head
// and the merges, or null with the head untouched: a merge with a resolution, a commit the head lacks, a
// git without --remerge-diff, a merge that stopped, or one that changed the tree. pass.mjs busyWorktree
// runs it on a worktree its last worker rebased.
export function mergeAutoMerges(git, branch, shas) {
  const cherry = git(['cherry', 'HEAD', `origin/${branch}`]);
  if (cherry == null || cherry.split('\n').some((l) => l.startsWith('+'))) return null;
  if (!shas.every((sha) => git(['show', '--remerge-diff', '--format=', sha]) === '')) return null;
  const was = git(['rev-parse', 'HEAD']);
  const tree = was && git(['rev-parse', 'HEAD^{tree}']);
  if (!tree) return null;
  if (git(['merge', '-q', '--no-edit', `origin/${branch}`]) == null) {
    git(['merge', '--abort']);
    return null;
  }
  const head = git(['rev-parse', 'HEAD']);
  if (head && git(['rev-parse', 'HEAD^{tree}']) === tree) return { head, shas };
  git(['reset', '-q', '--keep', was]);
  return null;
}
// A hold gitHold wrote: { wt } with the worktree its reason names (null where it names none), else null
// for a hold of another kind, such as another process working in the worktree.
const DIRTY_HOLD = /^its worktree (\S+) has uncommitted changes/;
const AHEAD_HOLD = /^its branch \S+ is \d+ commit\(s\) ahead of origin\//;
export const gitHeld = (why) => { const s = String(why ?? ''); return DIRTY_HOLD.test(s) ? { wt: DIRTY_HOLD.exec(s)[1] } : AHEAD_HOLD.test(s) ? { wt: null } : null; };

// A running batch as a ticket can be moved into it (queue.mjs transfer), and the batches `queue.mjs
// running` printed as those: { name, base, word }, the standing batch's name null and its word
// `standing`. needs-you's move action and the decider both offer these, in the one sentence moveOffer
// writes.
export const moveTarget = (b) => ({ name: b.name ?? null, base: b.base, word: b.name ?? 'standing' });
export const moveTargetsOf = (out) => JSON.parse(out).map(moveTarget);
export const targetsText = (ts) => (ts.length ? ts.map((b) => `${b.word} (on ${b.base})`).join(', ') : 'none');
export const moveOffer = (ts) => `move <batch> takes it out of this batch and queues it in another, its next worker on that base: ${targetsText(ts)}`;

// Ticket `key`'s park record, parsed, or null where it has none or it is half-written.
// Held while desk-q holds its reads (build-memo.mjs heldFile), and otherwise parsed once while the file
// is unchanged (parse-cache.mjs): read it, never change it.
function readPark(stateDir, key) {
  const p = statePath(stateDir, 'parks', key);
  return heldFile(['json', p], () => parsedFile('park', p, () => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } }));
}
// Ticket `key`'s park file as `file`, and as `rec` only where it is on `question`: a file on another
// question than the one parked on is an earlier round's, read as no file.
function currentPark(stateDir, key, question) {
  const file = readPark(stateDir, key);
  return { file, rec: file && String(file.question ?? '').trim() === String(question ?? '').trim() ? file : null };
}

// The patch a Codex worker parked on for the supervisor to publish (codex-worker.mjs `codex_patch`), or
// null: only from a park file on the question parked on.
export const codexPatchOf = (stateDir, key, question) => patchIn(currentPark(stateDir, key, question).rec);
// The same from a park file on any question: the publish step parks the ticket again on a question of its
// own, and its caller proves the patch is still the one that park is about (pass.mjs publishCodexPatch).
export const codexPatchUnder = (stateDir, key) => patchIn(readPark(stateDir, key));
function patchIn(rec) {
  const p = rec?.codex_patch;
  return p && typeof p === 'object' && typeof p.worktree === 'string' ? p : null;
}

// The question a worker parked on and nobody has answered yet, or null: its park file's `question`
// while no answer file sits beside it. A half-written park file is not an error.
export function openQuestion(stateDir, t) {
  const answer = statePath(stateDir, 'answers', t);
  if (heldFile(['exists', answer], () => existsSync(answer))) return null;
  return readPark(stateDir, t)?.question || null;
}

// A park whose question says it holds a write awaiting approval (the worker contract's wording for a
// write config §3 does not grant: a Jira comment, transition or edit, a PR body or review).
export const asksApproval = (question) => /\bawaiting (?:your )?approval\b/i.test(String(question ?? ''));
const APPROVE_FIELDS = ['kind', 'target', 'body'];
// The write ticket `key`'s park waits for the person to approve, from its park file's `approve`
// object: { approve: {kind, target, body}, missing: null }, the body kept verbatim. Where it has
// none and its question asks for an approval (or the object lacks a field), `approve` is null and
// `missing` names what the park file lacks, so the pass reports the park incomplete. Neither: both null.
// A file on another question than the one parked on is an earlier round's, read as no file. A PR
// number given as a number is its target as text.
export function parkApproval(stateDir, key, question) {
  const { file, rec } = currentPark(stateDir, key, question);
  const fileQ = String(file?.question ?? '').trim();
  const raw = rec?.approve && typeof rec.approve === 'object' ? rec.approve : null;
  const a = raw && typeof raw.target === 'number' ? { ...raw, target: String(raw.target) } : raw;
  const lacks = a ? APPROVE_FIELDS.filter((f) => typeof a[f] !== 'string' || !a[f].trim()) : APPROVE_FIELDS;
  if (a && !lacks.length) return { approve: { kind: a.kind.trim(), target: a.target.trim(), body: a.body }, missing: null };
  if (!a && !asksApproval(question)) return { approve: null, missing: null };
  return { approve: null, missing: a
    ? `its park file's approve object has no ${lacks.join(', ')}`
    : file?.approve && !rec
      ? `its park file is on another question ("${fileQ}") than the one parked on, so its approve is an earlier round's`
      : 'its park file carries no approve object ({"kind", "target", "body"}) holding the exact text to approve' };
}
// The write parked ticket `t` waits for the person to approve, as the Inbox and the ticket page show it:
// { kind, target, body }, the body verbatim; null where it waits on none.
export function approveOf(t) {
  const a = t?.state === 'parked' ? t.park?.approve : null;
  return a?.body ? { kind: String(a.kind ?? ''), target: String(a.target ?? ''), body: String(a.body) } : null;
}

// The fields a worker's park file declares: its question, the write it awaits approval of, the
// command or permission it lacked, where a human capability is what it parked on, and the config §4
// People role its step needs (route-step.mjs stepRole), where that is someone other than the person.
const PARK_FILE_FIELDS = Object.freeze({ question: null, approve: Object.freeze([...APPROVE_FIELDS]), lacks: null, needs_role: null });

// A park routed to another person (pass/route-steps.mjs) still waiting on their answer: it waits on them,
// not on the person. So does a ticket done on an open PR whose review gaps were routed (gap_step.routed,
// kept for that PR only). -> its park.routed or gap_step.routed ({to, role, at, ask}), or null.
export const routedOpen = (t) => {
  if (t?.state === 'parked') return t.park?.routed && !t.park.routed.answered ? t.park.routed : null;
  const g = t?.state === 'done' ? t.gap_step : null;
  return g?.routed && !g.routed.answered && g.pr != null && Number(g.pr) === Number(t.result?.pr)
    && t.pr_status?.state !== 'MERGED' && t.pr_status?.state !== 'CLOSED' ? g.routed : null;
};

// The §4 People role ticket `key`'s park file says its step needs (`needs_role`), or null: none given,
// or a file on another question than the one parked on.
export function parkNeedsRole(stateDir, key, question) {
  const v = currentPark(stateDir, key, question).rec?.needs_role;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

// The command or permission ticket `key`'s park file says its worker lacked, or null: none given, or a
// file on another question than the one parked on.
export function parkLacks(stateDir, key, question) {
  const v = currentPark(stateDir, key, question).rec?.lacks;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}
// What a park file holds that it does not declare, as the pass logs it, or null where it holds nothing
// else. It never refuses a park: a worker written before a field changed still parks.
export function validatePark(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  const extra = Object.keys(rec).filter((k) => !Object.hasOwn(PARK_FILE_FIELDS, k));
  const a = rec.approve;
  if (a && typeof a === 'object' && !Array.isArray(a)) extra.push(...Object.keys(a).filter((k) => !PARK_FILE_FIELDS.approve.includes(k)).map((k) => `approve.${k}`));
  return extra.length ? `its park file holds ${extra.length === 1 ? 'a field' : 'fields'} the park file does not declare: ${extra.join(', ')}` : null;
}
// validatePark on ticket `key`'s park file; null where it has none, it is half-written, or it is on
// another question than the one parked on.
export const parkFileFault = (stateDir, key, question) => validatePark(currentPark(stateDir, key, question).rec);

// The text a park awaits approval of, as both needs-you and the pass report relay it: its kind and
// target, then the body as JSON so its line breaks survive on one line.
export const approvalText = (ap) => `its exact text (${ap.kind}${ap.target ? ` on ${ap.target}` : ''}, as JSON): ${JSON.stringify(ap.body)}`;

// Why a failed ticket's worker stopped, never empty: the reason the pass recorded (`failed.why`), else
// a park the ticket kept, else that none was recorded.
export const failedWhy = (t) => String(t?.failed?.why ?? '').trim() || String(t?.park?.question ?? '').trim()
  || `no reason was recorded: read its worker log, logs/${t?.key ?? '<KEY>'}.log`;

// A crash is a refusal like any other: it exits SHOW_PERSON, never node's own 1. `report` prints it.
export function crashShowsPerson(report = (e) => console.error(describeCrash(e))) {
  const die = (e) => { try { report(e); } finally { process.exit(EXIT.SHOW_PERSON); } };
  process.on('uncaughtException', die);
  process.on('unhandledRejection', die);
}

// How long an idle batch with anything parked, failed or held outside goes without a pass
// (supervisor.mjs), and how long a pass goes without asking GitHub again whether a ticket's outside
// blockers landed (pass/parks.mjs decideOutsideHolds): a busy batch passes every tick.
export const IDLE_RECHECK_MS = Number(process.env.DESK_IDLE_RECHECK_MS) || 30 * 60 * 1000;

export const HELD_PREFIX = 'held by orchestrator';
// The question a hold on blockers `keys` parks with, `ends` saying what ends it.
export const blockedQuestion = (keys, ends = 'starts once their PRs merge') => `${HELD_PREFIX}: blocked by ${keys.join(', ')} — ${ends}`;
// A held ticket whose worker queue.mjs stop ended: held behind no blocker, so only the person starts it.
export const STOPPED_PREFIX = `${HELD_PREFIX}: stopped by queue.mjs stop`;
// A ticket held on a condition (queue.mjs hold --until): its question opens `held by orchestrator: held: <reason>`.
export const UNTIL_PREFIX = `${HELD_PREFIX}: held: `;
// A ticket the orchestrator holds back to free capacity for other work (queue.mjs hold --for). Not
// HELD_PREFIX, which failure-class.mjs reads as a wait on a blocker's merge.
export const CAPACITY_PREFIX = 'held for capacity';
// The park kinds the orchestrator holds a ticket on, rather than its own step: a blocker, a stop, a
// date, a condition, or capacity.
const HELD_KINDS = ['hold', 'stopped', 'date', 'until', 'capacity'];

// The kind of park `question` opens as: what a park recorded before parks carried their kind is read
// as, and what a new park whose writer names none is recorded as.
export function parkKindOf(question) {
  const q = String(question ?? '');
  if (q.startsWith(STOPPED_PREFIX)) return 'stopped';
  if (q.startsWith(CAPACITY_PREFIX)) return 'capacity';
  // A blocked-until label's hold (pass/parks.mjs), its date read or not (badLabelText).
  if (q.startsWith(`${HELD_PREFIX}: blocked until `) || q.startsWith(`${HELD_PREFIX}: its label `)) return 'date';
  if (q.startsWith(UNTIL_PREFIX)) return 'until';
  if (q.startsWith(HELD_PREFIX)) return 'hold';
  if (/^(?:a|the) person's step: /.test(q)) return 'person-step'; // a park already recorded may open with "the"
  return 'question';
}
// Ticket `t`'s park kind: the one its park records, else the one its question opens as.
export const parkKind = (t) => (PARK_KINDS.includes(t?.park?.kind) ? t.park.kind : parkKindOf(t?.park?.question));

export const stoppedHold = (t) => t?.state === 'parked' && !blockersOf(t).length && parkKind(t) === 'stopped';
// Held back by the orchestrator to free capacity for other work (queue.mjs hold --for): nothing in it is
// the person's, and queue.mjs release returns it to the state it was held from (park.from).
export const capacityHold = (t) => t?.state === 'parked' && parkKind(t) === 'capacity';
// A capacity hold's line wherever one is shown: who holds it, why and until when, and what releases it.
export const capacityText = (t) => {
  const behind = behindRelease(t);
  return `held by ${t.park?.holder || 'the orchestrator'} ${t.park?.until_release ? 'until released' : 'for capacity'}: ${t.park?.held_for || 'no reason recorded'} · released by queue.mjs release ${t.key}${behind.length ? `, then held behind ${behind.join(', ')}` : ''}`;
};
// The blockers a capacity hold laid at admission (queue-writer.mjs holdUntilRelease) keeps in its park until
// its release. They are not in held_by, so no step that lifts a hold once its blockers merge reads them.
export const behindRelease = (t) => (capacityHold(t) ? keysIn(t.park.held_by) : []);

// Parked on a hold, a stop or a date (a dependency chain, released by merge-driver.sh release_chain or by
// the one sanctioned manual release once every predecessor's PR has merged).
export const isHeld = (t) => t?.state === 'parked' && HELD_KINDS.includes(parkKind(t));

// Waiting behind the blockers in its held_by: held by the orchestrator, or parked at triage for its own
// reason (triagePark) with holds kept beside the park. Every reader that follows a chain of holds asks
// this, so a lane C or D, size, design or step park held behind a sibling reads as held to all of them.
export const holdsKept = (t) => isHeld(t) || (triagePark(t) && blockersOf(t).length > 0);

// Why ticket `t` stays as it is until a person, or the session that claimed it, lets it go, or null.
export const personHeld = (t) => (t.park?.claim?.session ? 'claimed by a session'
  : capacityHold(t) ? capacityText(t)
    : stoppedHold(t) ? String(t.park.question)
      : t.held_until ? `held until ${t.held_until}${t.held_reason ? ` (${t.held_reason})` : ''}` : null);

// An epic's container stories (expand-parent.mjs `containers`: { <story>: { subtasks, blocked_by } }) hand
// their Jira links to the subtasks that replaced them. A ticket's blockers are its own (`own`, its triage
// record's) plus the blocked_by of the container it is a subtask of, and a blocker that is a container
// stands for its subtasks (containerSubtasks).
export const inheritedBlockers = (key, own, containers) => {
  const box = Object.values(containers).find((c) => (c.subtasks ?? []).includes(key));
  return [...own, ...(box?.blocked_by ?? [])];
};
export const containerSubtasks = (containers, key) => containers[key]?.subtasks ?? [];

// A blocker outside the batch Done this long with its code merged only into another branch is raised to
// the person (pass/parks.mjs `unpromoted`, needs-you's unpromoted item).
export const UNPROMOTED_AFTER_MS = 24 * 3600_000;
// The blockers ticket `t` is still held behind outside its batch that the pass recorded as merged only
// into another branch, Done UNPROMOTED_AFTER_MS or more by `now`: [[key, {branch, pr, state, since, promote?}]].
export const unpromotedHolds = (t, now = Date.now()) => (holdsKept(t) ? Object.entries(t.unpromoted ?? {}) : [])
  .filter(([b, u]) => u?.branch && blockersOf(t).includes(b) && String(t.held_outside ?? '').split('|').includes(b)
    && now - Date.parse(u.since) >= UNPROMOTED_AFTER_MS);
// An unpromoted record's promotion PR state as words: "a draft", "open", "red with <checks> failing" or
// "in conflict with its base", naming the checks it fails (`failing`) where it fails any.
const failingWords = (u) => (u.failing?.length ? ` with ${u.failing.join(', ')} failing` : '');
export const promotionState = (u) => (u.state === 'draft' ? 'a draft' : u.state === 'conflicting' ? `in conflict with its base${failingWords(u)}`
  : u.state === 'red' ? `red${failingWords(u)}` : u.state);
// An unpromoted record's promotion PR: "no promotion PR", or "promotion PR #N, a draft" / ", open" / ", red" / ", in conflict…".
export const promotionWords = (u) => (u.pr == null ? 'no promotion PR' : `promotion PR #${u.pr}, ${promotionState(u)}`);

// The keys of `q`'s held tickets that wait behind `key`: held by it, or by a ticket held behind it. With
// `merges`, a ticket merge-ordered behind one of those (merge_order), started or not, waits too: a hold
// that puts `key` behind it would wait on a merge that waits on `key`, so the cycle checks pass it. A ticket
// held until its release waits behind the blockers that release puts back (behindRelease). With `anyState`,
// a ticket's blockers count whatever state it is in, not only while they hold it.
export function heldBehindOf(q, key, { merges = false, anyState = false } = {}) {
  const waits = (o) => [...(anyState || holdsKept(o) ? blockersOf(o) : []), ...behindRelease(o), ...(merges ? String(o.merge_order ?? '').split('|').filter(Boolean) : [])];
  const held = Object.values(q?.tickets ?? {}).filter((o) => o.key !== key && waits(o).length);
  const behind = new Set();
  for (let edge = new Set([key]); edge.size;) {
    const next = held.filter((o) => !behind.has(o.key) && waits(o).some((k) => edge.has(k))).map((o) => o.key);
    next.forEach((k) => behind.add(k));
    edge = new Set(next);
  }
  return behind;
}
// The keys of `tickets` held behind `key`, whatever state each is in, in their queue order: what a move of
// `key` alone would leave waiting on it (queue.mjs transfer).
export function chainBehind(tickets, key) {
  const behind = heldBehindOf({ tickets }, key, { anyState: true });
  return Object.keys(tickets).filter((k) => behind.has(k));
}

// The queues of every readable batch of a repo, by each one's queue, as a listing binds them
// (desk-q-model.mjs loadRepos): -> `batches`, each { slug, q, error }.
const repoQueues = new WeakMap();
export function bindRepoQueues(batches) {
  const bySlug = new Map();
  for (const b of batches) {
    if (b.error || !b.q) continue;
    if (!bySlug.has(b.slug)) bySlug.set(b.slug, []);
    bySlug.get(b.slug).push(b.q);
    repoQueues.set(b.q, bySlug.get(b.slug));
  }
  return batches;
}
// The keys of the held tickets that wait behind `key` in any batch of `q`'s repo, sorted, a chain that
// runs from one batch into another included. A queue no listing bound is read alone.
export const heldInRepo = (q, key) => [...heldBehindOf({ tickets: (repoQueues.get(q) ?? [q]).flatMap((o) => Object.values(o?.tickets ?? {})) }, key)].sort();

// A label that holds a ticket until a calendar day, read on this machine's local date.
const UNTIL_LABEL = /^blocked-until-(.*)$/i;
export { localDay };
// The YYYY-MM-DD day a blocked-until label names, or null when that is not a real day.
export function untilDay(label) {
  const m = UNTIL_LABEL.exec(String(label ?? '').trim());
  return m && isRealDay(m[1]) ? m[1] : null;
}
// The hold a ticket's labels ask for: { label, bad: true } for a blocked-until label whose date cannot
// be read (it wins), else { label, until } for the latest day one names, else null.
export function dateHoldOf(labels) {
  const own = (Array.isArray(labels) ? labels : []).map(String).filter((l) => UNTIL_LABEL.test(l.trim()));
  const bad = own.find((l) => !untilDay(l));
  if (bad) return { label: bad, bad: true };
  return own.map((l) => ({ label: l, until: untilDay(l) })).sort((a, b) => b.until.localeCompare(a.until))[0] ?? null;
}
// A ticket pass.mjs holds on its blocked-until label (held_label), as dateHoldOf reads it, or null. A
// ticket held behind blockers too waits on them first (queue.mjs hold clears held_label), and the pass
// reads its label again once they release it. A stopped ticket is held on no date: the held_label a
// release left behind stays, so its start is not held again on that label, but never starts it.
/** @type {(t: any) => { label: string, until?: string, bad?: boolean } | null} */
export const dateHeld = (t) => (isHeld(t) && !stoppedHold(t) && !capacityHold(t) && parkKind(t) !== 'until' && t.held_label && !blockersOf(t).length ? dateHoldOf([t.held_label]) : null);
// A ticket held on a condition (queue.mjs hold --until, hold-until.mjs) as { raw, reason, cond } or, for
// a condition desk cannot read, { raw, reason, bad: why }; else null. The pass releases it once its
// condition is met, so it waits on nobody.
export function untilHeld(t) {
  if (!isHeld(t) || parkKind(t) !== 'until' || blockersOf(t).length) return null;
  const raw = String(t.held_until ?? ''), reason = String(t.held_reason ?? '');
  const p = parseUntil(raw);
  return p.ok ? { raw, reason, cond: p.cond } : { raw, reason, bad: p.why };
}
// The words for an untilHeld hold `h` wherever one is shown: `held: <reason>`, then what releases it.
export const untilWords = (h) => (h.bad ? `held: ${h.reason}, on a condition desk cannot read (${h.bad}): let it start, or hold it again with queue.mjs hold --until`
  : `held: ${h.reason} · starts once ${describeUntil(h.cond)}`);
// Held behind blockers, with none left in its held_by and no other reason to hold it (not stopped, no
// date): nothing will ever release it but a release, so `set held_by=null` and the pass both release it.
export const bareHold = (t) => isHeld(t) && parkKind(t) === 'hold' && !blockersOf(t).length && !dateHeld(t);
// The words for a bare hold (bareHold) wherever one is shown.
export const bareHoldText = (key) => `held, no blocker: release with queue.mjs set ${key} state=triaged`;
// What the person is told about a blocked-until label whose date cannot be read.
export const badLabelText = (label) => `its label ${label} names no date desk can read (blocked-until-YYYY-MM-DD): fix the label and re-run triage.sh, or let it start`;

// A feature spine pass.mjs parked once its worker finished: 'approval' when its specs passed the check
// (the person approves or rejects them), 'specs' when they did not (the person sends it back with a
// note). Either way the person is deciding about the spine, so what is held behind it is waiting on
// that, not stuck.
export const SPINE_APPROVAL_PREFIX = 'spine awaiting approval';
export const SPINE_SPECS_PREFIX = 'spine specs incomplete';
export function spinePark(t) {
  if (t?.state !== 'parked') return null;
  const s = String(t.park?.question ?? '');
  return s.startsWith(SPINE_APPROVAL_PREFIX) ? 'approval' : s.startsWith(SPINE_SPECS_PREFIX) ? 'specs' : null;
}

// An epic admitted with no session (epic-plan.mjs), parked in its own feature batch until the person
// answers its drafted plan; its children are held behind it.
export const FEATURE_PLAN_PREFIX = 'feature plan awaiting your answer';
export const planPark = (t) => t?.state === 'parked' && String(t.park?.question ?? '').startsWith(FEATURE_PLAN_PREFIX);
// What a ticket joining feature batch `q` waits for, as plan-batch holds every child it seeds: its epic
// while that is parked on its drafted plan (epic-plan.mjs), and its spine until that is done.
export const spineHolds = (q, key) => [
  ...(q.batch && q.batch !== key && planPark(q.tickets?.[q.batch]) ? [q.batch] : []),
  ...(q.feature === true && q.spine && q.spine !== key && q.tickets?.[q.spine] && q.tickets[q.spine].state !== 'done' ? [q.spine] : []),
];

// A ticket left in a finished feature batch, parked by the archive check (batch.mjs archiveCheck) with
// any earlier park kept behind this prefix. Only the person moves or drops it: no requeue, recorded
// condition or recommended take may start it in the finished batch.
export const LEFT_PREFIX = 'left in batch ';
export const leftPark = (t) => t?.state === 'parked' && String(t.park?.question ?? '').startsWith(LEFT_PREFIX);

// A park waiting on the §4 Live reads it named (live-read.mjs), or on the §4 Host actions handler it
// asked for (host-actions.mjs), which a pass runs on the host and settles: it waits on the pass, not on
// the person. Unless the ask gate asks the person on it (park.gate, ask-gate.mjs routeOf): then it is
// theirs, and the pass runs neither the read nor the handler for it.
export const LIVE_READ = 'live-read';
export const HOST_ACTION = 'host-action';
export const passRuns = (kind) => kind === LIVE_READ || kind === HOST_ACTION;
export const waitingOnRead = (t) => t?.state === 'parked' && passRuns(t.park?.clears_when?.kind) && !t.park?.gate?.asked;

// Why a triage record's design is not one a worker can build from, or null when its Design section
// links at least one Claude Design canvas and each is saved on the batch's base or snapshotted
// (ticket-facts.mjs records `design`).
export function designGap(r) {
  if (r?.design_error) return `its design could not be read (${r.design_error})`;
  const d = r?.design;
  if (!d) return 'its design was never read: re-run triage';
  // Only its canvases: an unread spec or notes page parks on designPark, in any lane.
  const missing = (d.canvases ?? []).filter((c) => !c.saved && !c.snapshot).map((c) => c.url);
  if (missing.length) return `its canvas is not on ${d.ref}: save ${missing.join(', ')} there (desk-design save), or snapshot it`;
  if (!(d.canvases ?? []).length) return d.figma ? 'its only design is a Figma frame, which a worker cannot read' : 'it links no Claude Design canvas';
  return null;
}

// The Claude Design canvases, and other claude.ai artifacts, a triage record links that a worker cannot
// read: neither saved on the base nor snapshotted.
export function unreadCanvases(r) {
  return [...(r?.design?.canvases ?? []), ...(r?.design?.artifacts ?? [])].filter((c) => !c.saved && !c.snapshot).map((c) => c.url);
}

// triage-rules.mjs's exit for a ticket a rule settled, and its record beside the triage record. Here,
// not there, so intake.mjs reads them without importing triage-rules.mjs, which imports intake.mjs.
export const RULES_EXIT = 4;
export const rulesPath = (stateDir, key) => statePath(stateDir, 'triageRules', key);
// The model calls one triage.sh run of `key` counted, however it exited ($DESK_STATE/triage/<key>.calls),
// or null when it left none.
export const callsLeft = (stateDir, key) => {
  let n = NaN;
  try { n = Number.parseInt(readFileSync(statePath(stateDir, 'triageCalls', key), 'utf8').trim(), 10); } catch { /* none left */ }
  return Number.isInteger(n) && n >= 0 ? n : null;
};
// The model calls a triage made, as every count of them reads it: its record's model_calls, else the count
// it left (callsLeft), else 0 for a record written before calls were counted, and null with neither.
export const modelCallsOf = (rec, calls) => (Number.isInteger(rec?.model_calls) ? rec.model_calls
  : Number.isInteger(calls) ? calls : rec ? 0 : null);

// The blocking lint findings that keep a ticket from a worker (intake.mjs, and triage-rules.mjs before the
// model reads it). A canvas no worker can read is not a lint reason as well: the ticket is admitted
// parked on it (designPark), which names it.
export function lintBlocking(r) {
  const unread = unreadCanvases(r);
  return (Array.isArray(r?.lint) ? r.lint : []).filter((f) => f?.severity === 'blocking'
    && !(f.rule === 'design' && unread.some((u) => String(f.message ?? '').includes(u))));
}

// The park for a ticket in any lane whose design no worker can read, or null: a session that can read
// the artifact snapshots it, since a worker has no Artifact tool and would only park asking for it.
const DESIGN_PARK_PREFIX = 'design not snapshotted: ';
export function designPark(r) {
  const urls = unreadCanvases(r);
  return urls.length
    ? `${DESIGN_PARK_PREFIX}${urls.join(', ')}: snapshot it from a session that can read it (/desk-admit does), or have it shared with that subscription, then resume`
    : null;
}
// The artifact URLs a designPark question names, or null for any other park.
export function designParkUrls(question) {
  const q = String(question ?? '');
  return q.startsWith(DESIGN_PARK_PREFIX) ? q.slice(DESIGN_PARK_PREFIX.length).split(/:\s/)[0].split(/,\s*/).filter(Boolean) : null;
}

// The browser step a park's question names, 'read' or 'write', or null. A read (open a page and see
// what it says, or a design snapshot, a designPark) waits for the next interactive session, which has a
// browser, and is never pushed; a write (submit, click, post, change a setting) is asked per action, as
// any park is. It fails closed: once a browser is named, a write word anywhere in the question (its
// not-reached tail aside, when that is only a list of steps) makes it a write, and it is a read only
// when every request in it is one (readRequest): it opens with a read verb and embeds no request of its
// own, or it is a statement every word of which is in a closed vocabulary. So an unlisted verb
// anywhere ("refund it", "in Chrome refund it", "it needs refunding", "could you close it") makes it
// neither: a miss asks the person, where a false read would leave a write unasked.
const BROWSER = /\b(?:browser|chrome|chromium|claude[- ]in[- ]chrome|signed-in profile)\b/i;
const BROWSER_WRITE = /\b(?:submit\w*|click\w*|press\w*|tap\w*|(?:un)?tick(?:s|ed|ing)?|check(?:s|ed|ing)? (?:the |a |each )?(?:check)?box\w*|select\w*|post(?:s|ed|ing)?(?![-\w])|publish\w*|upload\w*|send\w*|sav(?:e|es|ed|ing)|creat\w*|delet\w*|remov\w*|archiv\w*|chang\w*|edit\w*|updat\w*|renam\w*|mov(?:e|es|ed|ing)|toggl\w*|enabl\w*|disabl\w*|turn(?:s|ed|ing)? (?:on|off)|set|sets|add(?:s|ed|ing)?|reset\w*|rotat\w*|regenerat\w*|generat\w*|register\w*|fill\w*|enter\w*|typ(?:e|es|ed|ing)|past(?:e|es|ed|ing)|approv\w*|accept\w*|confirm\w*|authori[sz]\w*|connect\w*|assign\w*|transfer\w*|shar(?:e|es|ed|ing)|merg\w*|install\w*|configur\w*|(?:log|sign)(?:s|ging)? (?:in|on|up)|buy\w*|pay\w*|cancel\w*|invit\w*|grant\w*|revok\w*|reply\w*|repl(?:ies|ied)|captur\w*)\b/i;
const BROWSER_READ = /\b(?:read\w*|view\w*|look\w*|see|seen|check\w*|inspect\w*|open\w*|screenshot\w*|snapshot\w*|cop(?:y|ies|ied)|find|found|verif\w*|show\w*|render\w*)\b/i;
// A request read whole, never by its first word alone. It is a read when it opens with a read verb
// (READ_VERB: each stem with only its own endings, so "countersign", "seed" and "checkout" are none,
// and no verb that is also a write, as "report it", "watch it", "list it" or "check the guest in"
// are; "open" only with a definite determiner, a possessive, a URL or a ticket key straight after it,
// as "open a pull request", "open two PRs" or "open draft pull requests" makes one) and
// what follows it is one object, never a second request: no person, modal, need, connective or -ing
// verb in it (EMBEDDED: "before refunding it", "for a refund", "where you refund it"), and its words
// read as a noun phrase (objectOnly: no token without a letter or digit, as a bare dash or "→" is, and
// no "&", bracket or arrow joining another action, no word
// followed straight by an object, as "refund it" or "void the charge" are). Every content word in
// that object is one OBJECT_WORD lists (what a page shows, never a secret), a ticket key, a URL or a
// number, and a word after "what" or "how" may also be one CLAUSE_WORD lists ("what it shows"), so an
// unlisted verb anywhere in it ("in Chrome refund $25", "Chrome↪refund") makes it no read. "copy" is
// none: a copy names a destination too many ways ("to", "as", "in Vercel"), and so is a screenshot,
// snapshot or render, which makes a file that goes somewhere ("in the Slack thread", "on the Jira
// ticket", "via Slack"), so asking for one is never a read. Or it is a statement, one of the whole
// shapes STATEMENTS lists ("No worker has a browser"), or a piece with no letter or digit.
// Anything else (a modal or pronoun head, a verb after a preposition) is no read.
const READ_VERB = /^(?:read(?:s|ing)?|view(?:s|ed|ing)?|look(?:s|ed|ing)?|see|seen|inspect(?:s|ed|ing)?|open(?:s|ed|ing)?|find|found|verif(?:y|ies|ied|ying)|show (?:me|us)|compar(?:e|es|ed|ing)|count(?:s|ed|ing)?|measur(?:e|es|ed|ing)|describ(?:e|es|ed|ing)|summari[sz](?:e|es|ed|ing)|brows(?:e|es|ed|ing)|visit(?:s|ed|ing)?|go(?:es)? to|navigat(?:e|es|ed|ing)|scroll(?:s|ed|ing)?|search(?:es|ed|ing)?|preview(?:s|ed|ing)?|examin(?:e|es|ed|ing)|say|tell (?:me|us|desk))\b/i;
const OPEN_DEFINITE = /^open\w*\s+(?:(?:the|this|that|these|those|its|their|his|her|my|our|it|them)\b|[\w-]+['’]s\b|https?:\/\/|[A-Z][A-Z0-9]+-\d+\b)/i;
const OPEN_NEW = (s) => /^open\w*\b/i.test(s) && !OPEN_DEFINITE.test(s);
const EMBEDDED = /\b(?:you|your|yourself|we|our|i|please|can|could|should|would|will|shall|must|may|might|need(?:s|ed|ing)?|let|ensure|make sure|want(?:s|ed)?|ought|kindly|for|before|after|while|until|unless|instead|once|when|whenever|where|because|during|into|onto|by|without|so)\b|\b(?!(?:thing|something|nothing|anything|everything|string|morning|evening|pricing|billing|listing|pending|heading|landing|meeting|ceiling)\b)\w+ing\b/i;
// A statement is one of an exact list of whole shapes, never a piece whose words merely come from a
// vocabulary: an open vocabulary kept letting a place through ("In desk using Chrome", "On the board in
// Chrome use"), which is where a later request writes. Each shape says only that the workers lack the
// browser, or which browser to use, and names no place, channel, mention, ticket key or URL.
const THE_BROWSER = String.raw`(?:(?:a|the|any)\s+)?(?:signed-in\s+)?(?:browser(?:\s+profile)?|chrome|chromium|claude[- ]in[- ]chrome|profile)`;
const THE_WORKERS = String.raw`(?:(?:the|a|an)\s+)?(?:(?:desk|autopilot|headless)\s+)?(?:worker|workers|session|sessions)`;
const STATEMENTS = [
  new RegExp(String.raw`^(?:no|not\s+one|none\s+of\s+the)\s+(?:(?:desk|autopilot|headless)\s+)?(?:worker|workers|session|sessions)\s+(?:has|have|can\s+use)\s+${THE_BROWSER}$`, 'i'),
  new RegExp(String.raw`^${THE_WORKERS}\s+(?:has|have|had)\s+no\s+(?:signed-in\s+)?(?:browser(?:\s+profile)?|chrome|chromium|profile)$`, 'i'),
  new RegExp(String.raw`^${THE_WORKERS}\s+(?:cannot|can't|can\s+not)\s+use\s+${THE_BROWSER}$`, 'i'),
  new RegExp(String.raw`^only\s+(?:an|the)\s+interactive\s+session\s+(?:has|can\s+use)\s+${THE_BROWSER}$`, 'i'),
  new RegExp(String.raw`^(?:use|using)\s+${THE_BROWSER}(?:\s+in\s+(?:chrome|chromium|the\s+browser))?$`, 'i'),
];
const statement = (s) => STATEMENTS.some((re) => re.test(s.trim().replace(/\s+/g, ' ')));
// A URL is one only in plain ASCII URL characters, so nothing glued on ("…/ch_1↪refund") rides in it.
const URL_TOKEN = /^https?:\/\/[A-Za-z0-9._~:/?#@=%-]+$/i;
// The words of a read's object, by kind: a determiner, an object pronoun, a word opening a question
// clause ("say what it shows"), and the function words that are neither content nor a second verb.
const DETERMINER = new Set(['the', 'a', 'an', 'this', 'that', 'these', 'those', 'its', 'their', 'his', 'her', 'my', 'your', 'our',
  'each', 'every', 'any', 'all', 'some', 'no', 'both']);
const PRONOUN = new Set(['it', 'them', 'him', 'me', 'us', 'they', 'he', 'she']);
const QUESTION = new Set(['what', 'which', 'who', 'whom', 'whose', 'how', 'whether', 'if', 'why']);
const FUNCTION = new Set(['in', 'on', 'at', 'of', 'from', 'with', 'via', 'inside', 'about', 'to', 'across', 'through', 'within',
  'is', 'are', 'was', 'were', 'be', 'been', 'has', 'have', 'had', 'do', 'does', 'did', 'not']);
const JOINT = /[—–&+()[\]{}|→⇒⟶➔➜]|->|=>|^[^\p{L}\p{N}]+$/u;
// The content words a read's object may hold: the services a browser read opens and the things their
// pages show, with the adjectives that pick one out. Never a secret, key, token or password (production
// credentials are the person's), nor a word that is also an action ("pull", "draft", "refund").
const OBJECT_WORD = new Set([
  'zendesk', 'stripe', 'github', 'jira', 'vercel', 'sentry', 'linear', 'figma', 'notion', 'google', 'drive', 'gmail',
  'intercom', 'hubspot', 'slack', 'confluence', 'datadog', 'posthog', 'supabase', 'cloudflare', 'shopify', 'chrome',
  'chromium', 'claude', 'ci', 'signed-in', 'profile', 'browser', 'design', 'designs', 'canvas', 'canvases', 'mockup', 'mockups',
  'ticket', 'tickets', 'page', 'pages', 'dashboard', 'dashboards', 'article', 'articles', 'board', 'boards', 'issue', 'issues',
  'charge', 'charges', 'invoice', 'invoices', 'payment', 'payments', 'customer', 'customers', 'user', 'users', 'account',
  'message', 'messages', 'conversation', 'conversations', 'thread', 'threads', 'comment', 'comments', 'email', 'emails',
  'error', 'errors', 'log', 'logs', 'report', 'reports', 'chart', 'charts', 'graph', 'graphs', 'screen', 'screens',
  'document', 'documents', 'doc', 'docs', 'spreadsheet', 'spreadsheets', 'sheet', 'sheets', 'row', 'rows', 'column',
  'columns', 'table', 'tables', 'status', 'order', 'orders', 'record', 'records', 'entry', 'entries', 'event', 'events',
  'detail', 'details', 'value', 'values', 'number', 'total', 'totals', 'field', 'fields', 'section', 'sections', 'view',
  'version', 'versions', 'help', 'centre', 'center', 'help-centre', 'help-center', 'site', 'website', 'app', 'preview',
  'deployment', 'deployments', 'run', 'runs', 'job', 'jobs', 'result', 'results', 'response', 'responses', 'question',
  'questions', 'answer', 'answers', 'text', 'title', 'description', 'summary', 'body', 'link', 'links', 'url', 'image',
  'images', 'screenshot', 'screenshots', 'snapshot', 'frame', 'frames', 'component', 'components', 'story', 'stories',
  'settings', 'usage', 'billing', 'pricing', 'listing', 'landing', 'heading', 'webhook', 'webhooks', 'endpoint', 'endpoints',
  'delivery', 'deliveries', 'attempt', 'attempts', 'last', 'latest', 'first', 'current', 'recent', 'new', 'old', 'duplicate',
  'same', 'staging', 'production', 'public', 'failed', 'today', 'yesterday', 'week', 'month']);
// Of those, the ones that are verbs too ("charge customers", "email users", "answer"): each may stand
// only as the head of its noun phrase, last before a function word or the end, never before a word it
// could act on. The browser's name ends its phrase the same way ("in Chrome answer").
const VERB_TOO = new Set(['charge', 'charges', 'issue', 'issues', 'order', 'orders', 'report', 'reports', 'log', 'logs', 'record',
  'records', 'comment', 'comments', 'message', 'messages', 'email', 'emails', 'answer', 'answers', 'question', 'questions',
  'run', 'runs', 'link', 'links', 'text', 'page', 'pages', 'invoice', 'invoices', 'attempt', 'attempts', 'document',
  'documents', 'design', 'designs', 'preview', 'screen', 'screens', 'table', 'tables', 'total', 'totals', 'value',
  'values', 'field', 'fields', 'view', 'chart', 'charts', 'graph', 'graphs', 'frame', 'frames', 'title', 'image', 'images',
  'board', 'boards', 'version', 'versions', 'detail', 'details', 'payment', 'payments', 'snapshot',
  'screenshot', 'screenshots', 'profile', 'chrome', 'chromium', 'browser']);
// The adjectives, which follow a determiner, a possessive or another adjective ("the duplicate charge"),
// never a noun ("the dashboard duplicate pages").
const ADJECTIVE = new Set(['last', 'latest', 'first', 'current', 'recent', 'new', 'old', 'duplicate', 'same', 'failed']);
// Words that may follow "what" or "how" in a read's object, as in "say what the customer asked".
const CLAUSE_WORD = new Set(['asked', 'asks', 'says', 'said', 'shows', 'showed', 'shown', 'contains', 'wrote', 'written', 'reads',
  'lists', 'listed', 'looks', 'like', 'means', 'meant']);
const LISTED = (w, raw) => OBJECT_WORD.has(w) || /^[A-Z][A-Z0-9]+-\d+$/.test(raw) || URL_TOKEN.test(raw) || /^#?\d+$/.test(w);
function objectOnly(rest) {
  const words = rest.trim().split(/\s+/).filter(Boolean);
  if (words.some((w) => JOINT.test(w))) return false;
  const raws = words.map((w) => w.replace(/^["'“‘]+|["'”’]+$/g, ''));
  const owns = raws.map((raw) => /['’]s$/i.test(raw));
  const bare = raws.map((raw) => raw.toLowerCase().replace(/['’]s$/, ''));
  const kinds = bare.map((w, i) => (DETERMINER.has(w) ? 'D' : PRONOUN.has(w) ? 'R' : QUESTION.has(w) ? 'W' : FUNCTION.has(w) ? 'F'
    : ADJECTIVE.has(w) ? 'A' : LISTED(w, raws[i]) ? 'C' : CLAUSE_WORD.has(w) ? 'V' : 'X'));
  let clause = false;
  return kinds.every((k, i) => {
    if (k === 'W') clause = true;
    if (k === 'X' || (k === 'V' && !clause)) return false;         // a word no object holds: "refund", "pull"
    const next = kinds[i + 1];
    const prev = kinds[i - 1];
    if ((k === 'C' || k === 'A') && (next === 'D' || next === 'R')) return false; // a verb and its object: "refund it"
    if (k === 'C' && VERB_TOO.has(bare[i]) && !owns[i] && next !== undefined && next !== 'F' && next !== 'W') return false;
    if (k === 'A' && i > 0 && prev !== 'D' && prev !== 'A' && !owns[i - 1]) return false;
    return !(k === 'R' && (next === 'C' || next === 'A' || next === 'V') && !clause); // "it needs …" outside "what it shows"
  });
}
// A piece with a letter or digit in any script that is no statement ("返金して") is no read.
// A read verb that writes something for someone ("say", "tell me", "show us", "describe", "summarise")
// answers here, so one naming a place ("tell us in Slack", "summarise it on the ticket") is a post
// there, and no read.
const REPORT_VERB = /^(?:say|tell (?:me|us|desk)|show (?:me|us)|describ(?:e|es|ed|ing)|summari[sz](?:e|es|ed|ing))\b/i;
const PLACE = /\b(?:in|on|at|of|from|with|via|inside|about|to|across|through|within|into|onto|over|under)\b/i;
// Any read verb sending its object somewhere ("find the invoice to the customer") writes it there, so a
// destination after the verb is no read. Only a moving verb ("navigate to", "scroll to") may open its
// object with "to", which names where the read happens. A URL is one token, so a "to" in its path
// ("/how-to-read") names no destination.
const DESTINATION = /\b(?:to|into|onto|towards?)\b/i;
const MOVING_TO = /^(?:navigat\w*|scroll\w*)$/i;
function sentTo(verb, rest) {
  const words = rest.split(/\s+/).filter((w) => w && !URL_TOKEN.test(w.replace(/[.,;:!?)]+$/, '')));
  if (MOVING_TO.test(verb) && /^to$/i.test(words[0] ?? '')) words.shift();
  return words.some((w) => DESTINATION.test(w));
}
const readRequest = (s) => {
  if (!READ_VERB.test(s)) return !/[\p{L}\p{N}]/u.test(s) || statement(s);
  const rest = s.replace(READ_VERB, '');
  return !OPEN_NEW(s) && !EMBEDDED.test(rest) && !sentTo(s.match(READ_VERB)[0], rest) && !(REPORT_VERB.test(s) && PLACE.test(rest)) && objectOnly(rest);
};
// A request ends at a stop or a conjunction in any case ("AND refund it"), and at "to" before anything
// but a determiner or pronoun ("in Chrome to look at", "to Void it"; not "go to the dashboard"). So
// "go to Stripe" is no read: a miss that asks the person.
const REQUESTS = /[,;:.!?](?:\s+|$)|\s+(?:and|then|or|but|so)\s+/i;
const TO_VERB = /\s+to\s+(?!(?:the|a|an|this|that|these|those|its|their|his|her|my|your|our|it|them|him|me|us|https?)\b)/i;
const FILLER = /^(?:(?:and|then|or|but|so|please|also|first|now|just|kindly)\s+)+/i;
// What follows a split "to" is a request of its own only when it opens with a read verb ("to look at
// …"): anything else is where the request before it sends its object ("to DS-1170"), so no read.
const toRead = (s) => READ_VERB.test(s.trim().replace(FILLER, '')) && readRequest(s.trim().replace(FILLER, ''));
// A statement only ever stands before the question's first read request ("No worker has a browser: read
// …"). Once a read verb has opened a request, at a piece's head or after "to" ("Use Chrome to read …"),
// every later piece opens with one too, so a piece after it that names the browser and a place
// (", on DS-1170 in Chrome") is where that read sends its object, and no read.
function allReads(asked) {
  let readSeen = false;
  return asked.split(REQUESTS).map((s) => s.split(TO_VERB)).every(([head, ...tos]) => {
    const first = head.trim().replace(FILLER, '');
    if (first && readSeen && !READ_VERB.test(first)) return false;
    if (first && !readRequest(first)) return false;
    if (!tos.every(toRead)) return false;
    if ((first && READ_VERB.test(first)) || tos.length) readSeen = true;
    return true;
  });
}
// A lane D park (lanePark's) whose design gap is a canvas not yet saved or snapshotted is a design
// snapshot too; one asking to confirm its lane is not.
const canvasGapPark = (q) => q.startsWith(laneParkHead('D', false)) && q.includes('its canvas is not on ');
// A park on a design no worker can read and a session can snapshot: a designPark, or such a lane D park.
export const designHold = (question) => {
  const q = String(question ?? '');
  return !!designParkUrls(q)?.length || canvasGapPark(q);
};
export function browserStep(question) {
  const q = String(question ?? '');
  if (designHold(q)) return 'read';
  if (!BROWSER.test(q)) return null;
  const asked = parkClauses(q).filter((c) => !listTail(c)).join(' ');
  if (BROWSER_WRITE.test(asked)) return 'write';
  return BROWSER_READ.test(asked) && allReads(asked) ? 'read' : null;
}
export const browserRead = (question) => browserStep(question) === 'read';

// Lane C always needs a person before code; lane D only while its design is not saved where a worker
// can read it.
export const needsPersonLane = (r) => r?.lane === 'C' || (r?.lane === 'D' && designGap(r) !== null);

// What a triage record found already exercising the ticket's targets (`existing_coverage`, each
// { path, target, covered, total }): only findings whose counts are whole with 0 < covered <= total,
// each with its `ratio` and its `share`, "<covered> of <total> <target>".
export const COVERED_SHARE = 0.5;
export function coverageOf(r) {
  const t = (s) => (typeof s === 'string' ? s.trim() : '');
  return (Array.isArray(r?.existing_coverage) ? r.existing_coverage : [])
    .filter((c) => c && t(c.path) && t(c.target) && Number.isInteger(c.covered) && Number.isInteger(c.total) && c.covered > 0 && c.covered <= c.total)
    .map((c) => ({ path: t(c.path), target: t(c.target), covered: c.covered, total: c.total, ratio: c.covered / c.total, share: `${c.covered} of ${c.total} ${t(c.target)}` }));
}
export const coverageLine = (c) => `${c.path}: ${c.share}`;
// The worker briefing's lines for what triage found already covering part of the ticket (pass.mjs
// triageBrief), or none with no finding.
export function coverageBrief(r) {
  const coverage = coverageOf(r);
  return coverage.length ? [
    '## Existing coverage',
    '',
    'Triage found code on the base already exercising what this ticket asks for:',
    ...coverage.map((c) => `- ${coverageLine(c)}`),
    '',
    'Extend what exists for the part not covered rather than adding a second harness beside it, and say in the PR which of these you extended.',
    '',
  ] : [];
}
// The finding covering the largest share of the ticket, where that share is at least COVERED_SHARE, or null.
// It carries the record's `delivered` (delivered.mjs deliveredOf) where merged PRs already meet every criterion.
export function mostlyCovered(r) {
  const over = coverageOf(r).filter((c) => c.ratio >= COVERED_SHARE).sort((a, b) => b.ratio - a.ratio)[0] ?? null;
  return over && r.delivered?.by?.length ? { ...over, delivered: r.delivered } : over;
}
// What admit refuses a mostly covered ticket with, and how the one needs-you question it asks starts.
export const coveredWhy = (c) => (c.delivered
  ? `already delivered by ${c.delivered.by.map((b) => `${b.ticket ? `${b.ticket} ` : ''}#${b.pr}: ${b.files.join(', ')}`).join('; ')}`
  : `already covered by ${c.path}: ${c.share}`);
export const isCoveredAsk = (key, text) => ['covered', 'delivered'].some((w) => String(text ?? '').startsWith(`${key} is already ${w}`));
export const COVERED_CHOICES = ['build', 'narrow', 'drop'];

// ---- one-off grants: a step the person approved in an answer to a park, carried to the next worker's
// settings for that one step and nothing wider. A park names the step its worker was refused:
//   - a force-push of the ticket's own branch may be granted once: answer.mjs records an approving
//     answer as the ticket's `grant`, and worker-settings.mjs allows one exact
//     `git push --force-with-lease=<branch>:<lease> origin <branch>`.
//   - a step worker settings never allow, whatever §3 or an answer says (aws, ssm, curl, wget,
//     `gh api`, a write under `.claude/`) is a session's: a requeue only parks it again (sessionPark).
const SHA = /^[0-9a-f]{40}$/;
// Each needs a word saying the worker could not do it, so a park mentioning the tool in passing is not caught.
// "needs" counts only right before the tool ("needs curl"): most questions say need somewhere.
// The CLI's name, a full path to it included, not a package scope or directory that holds it
// ("@aws-sdk/client-s3" is a dependency; "/opt/homebrew/bin/aws" is the CLI).
const NEVER = [['aws', /(?<![@\w-])aws\b(?![-/])/i], ['ssm', /(?<![@\w-])ssm\b(?![-/])/i], ['curl', /\bcurl\b/], ['wget', /\bwget\b/], ['gh api', /\bgh api\b/],
  ['.claude/ write', /(?:^|[^\w.])\.claude\//]];
const REFUSED = /\b(?:refus\w*|denied|den(?:y|ies)|not (?:allowed|granted|permitted)|blocked|can(?:not|'t) (?:run|use|reach|write|call))\b|\bneed(?:s|ed)? (?:the |to (?:run|use) )?(?:aws|ssm|curl|wget|gh api)\b/i;
const FORCE_PUSH = /\bforce[- ]?push\w*|\bforce-with-lease\b/i;

// The step a park's question says its worker was refused, { step, grantable }, or null. A step no
// worker is allowed wins over a grantable one: the worker cannot finish either way.
export function refusedStep(question) {
  const q = String(question ?? '');
  if (REFUSED.test(q)) for (const [step, re] of NEVER) if (re.test(q)) return { step, grantable: false };
  return FORCE_PUSH.test(q) ? { step: 'force-push', grantable: true } : null;
}
export const neverStep = (question) => { const s = refusedStep(question); return s && !s.grantable ? s.step : null; };

// The SHA a park on `branch` says a force-push may overwrite, from the exact
// `--force-with-lease=<branch>:<sha>` in its question and its inputs' `lease`, or null when it names
// none, or two that differ: a yes cannot say which it meant. A question naming none takes the inputs'
// SHA, which the person does not see (a re-park's comes from its clears-when, withLeaseInput): the
// grant is still only for this branch, and only while origin is at that SHA (grantPush).
export function namedLease(park, branch) {
  const named = String(park?.inputs?.lease ?? '').trim();
  const leases = new Set([...String(park?.question ?? '').matchAll(/--force-with-lease=([^\s:`'"]+):([0-9a-f]{40})(?![0-9a-f])/g)].filter((m) => m[1] === branch).map((m) => m[2]));
  if (SHA.test(named)) leases.add(named);
  return leases.size === 1 ? [...leases][0] : null;
}

// Whether a park's question asks for a force-push, clause by clause, rather than mentions one: the
// clause says the push is needed, refused or wants approving (there or in the next clause), or gives
// its flag, and does not set it aside ("merge rather than force-push", "it was refused, so I merged").
// §3's row name is not a mention of a push. A miss costs less than a false match: a miss is an ordinary
// park the person sees, and a false match sends the park's real question back unasked.
const PUSH_ASKED = new RegExp(String.raw`${REFUSED.source}|\b(?:approv\w*|allow|grant|permission|authori[sz]e|need(?:s|ed)?|requires?|ok(?:ay)? to|may i|can i|should i|could i|shall i|want me to|please)\b|--force-with-lease\b|^\s*force[- ]?push\b.*\?\s*$`, 'i');
const PUSH_SET_ASIDE = /\b(?:rather than|instead(?! of (?:merg|rebas))|without (?:\w+ )?force[- ]?push\w*|avoid\w*|no need|(?:do|does|did|will|would)(?:n't| not) need|(?:is|was|are|were)(?:n't| not) (?:needed|required)|no (?:\S+ )?force[- ]?push\w*|never|so i(?:'ve| have)? (?:merged|rebased|went|used|kept)|or (?:merg|rebas)\w*|(?:merg|rebas)\w* or)\b/i;
const APPROVE_NEXT = /^\s*(?:please\s+)?(?:approve|confirm)\b/i;
export function asksForcePush(question) {
  const q = String(question ?? '').replace(/\bgit-force-with-lease\b/gi, '');
  if (!refusedStep(q)?.grantable) return false;
  return q.split(/(?<=[.?!;])\s+|\n+/).some((c, i, all) => FORCE_PUSH.test(c) && !PUSH_SET_ASIDE.test(c) && (PUSH_ASKED.test(c) || APPROVE_NEXT.test(all[i + 1] ?? '')));
}

// A park that asks for a force-push without naming the SHA it would overwrite: no grant can come from it.
export const unnamedForcePush = (park, branch) => asksForcePush(park?.question) && namedLease(park, branch) === null;

// The briefing section for the worker after such a park was refused, or null for any other round.
export function leaseRefusedBrief(t) {
  const question = t?.lease_refused?.question;
  if (!question || question !== t.prev_park?.question) return null;
  return `## Your last park was refused\n\nIt asked for a force-push and named no lease SHA, so no grant can come from it: ${question}\n` +
    `If you still need that push, park again with the exact \`git push --force-with-lease=${t.branch}:<sha> origin ${t.branch}\` in the question and \`"lease": "<sha>"\` in AUTOPILOT_PARK_INPUTS, <sha> being what \`git rev-parse origin/${t.branch}\` prints. If you do not, carry on without asking.\n`;
}

// An answer approves the step it answers only when it is nothing but a yes ("yes", "approved", "Yes,
// force-push it"): "Sure, merge instead" opens with one and approves nothing. Anything else takes --approve.
const YES_WORD = String.raw`(?:yes|yep|y|approved?|ok(?:ay)?|go ahead|do it|push it|force[- ]?push(?: it)?|confirmed?|granted|sure|please)`;
const YES = new RegExp(String.raw`^\s*${YES_WORD}(?:[\s,.!:;-]+${YES_WORD})*[\s.!]*$`, 'i');
export const approves = (text) => YES.test(String(text ?? ''));
// An answer approving a step it names no grant for: a bare yes, or one opening with a yes that holds
// back, redirects or puts off nothing ("Approved, go ahead and build it", not "Yes, but merge instead").
const OPENS_YES = new RegExp(String.raw`^\s*${YES_WORD}\b`, 'i');
const HOLDS_BACK = /\b(?:no|not|never|instead|rather|skip\w*|without|but|wait|hold off|later|only)\b|n't\b/i;
export const approvesStep = (text) => approves(text) || (OPENS_YES.test(String(text ?? '')) && !HOLDS_BACK.test(String(text ?? '')));

// The step a park says its worker cannot run, where no grant covers it and the question alone does not
// already make it a session's (sessionPark): a refused script or command, a staging write, a credential
// no worker is given. Named by the refusing sentence's first code span, else the question's, else its
// first script, else that sentence; null for any other park. A grantable force-push is a grant's, and a
// plain push or draft PR the pass finishes itself (recoveries.mjs pushPark), so neither is one. Nor is
// a park that offers to go on without the step ("shall I leave it out?"): a yes there approves that.
// Only a question the worker puts as its own offer counts, so "it cannot pass without the image" does not.
const OFFER = /\b(?:(?:shall|should|can|could|may) (?:i|we)|(?:do you )?want me to)\b/i;
const WITHOUT_STEP = /\b(?:instead|without|skip\w*|leave (?:\S+ ){0,3}out|drop(?:ped|ping)? (?:it|the|that|this))\b/i;
const offersWithout = (q) => q.split(/(?<=[.?!;])\s+|\n+/).some((c) => /\?\s*$/.test(c) && OFFER.test(c) && WITHOUT_STEP.test(c));
const TO_WORKER = /\b(?:refus\w*|denied|not (?:allowed|granted|permitted|given)|never (?:allowed|given|granted)|can(?:not|'t) (?:run|use|reach|hold|write|call)|no (?:headless )?worker (?:can|may|could|is allowed|holds?|is given))\b/i;
const PUSH_STEP = /\b(?:git push|gh pr|push(?:ed|ing|es)?|(?:draft )?PR)\b/i;
const CODE = /`([^`\n]+)`/;
const SCRIPT = /[\w./-]+\.(?:sh|mjs|js|py|ts)\b/;
export function workerRefusedStep(question) {
  const q = String(question ?? '');
  if (refusedStep(q)?.grantable || sessionPark(q) || offersWithout(q)) return null;
  const said = q.split(/(?<=[.?!;])\s+|\n+/).find((c) => TO_WORKER.test(c));
  if (!said) return null;
  const step = (CODE.exec(said)?.[1] ?? CODE.exec(q)?.[1] ?? SCRIPT.exec(q)?.[0] ?? said).trim();
  return PUSH_STEP.test(step) ? null : cutText(step, 200);
}

// The grant an answer records on a parked ticket, { grant }, or { why } when it records none. The lease
// is the SHA the park names (namedLease), so the approval was of that one overwrite, and a grant is
// always pinned: only a pinned grant lets a pass make the push unattended (passLeaseGrant).
export function grantFor({ t, text, approve = false, now = new Date() }) {
  const step = refusedStep(t?.park?.question);
  if (t?.state !== 'parked' || !step) return { why: 'its park names no step a grant covers' };
  if (!step.grantable) return { why: `${step.step} is never a worker's, so only a session can do it` };
  if (!approve && !approves(text)) return { why: 'the answer approves nothing' };
  if (!approve && !asksForcePush(t.park.question)) return { why: 'its park only mentions a force-push, so a yes to it approves none (--approve says it does)' };
  const branch = String(t.branch ?? '').trim();
  if (!branch) return { why: 'the ticket records no branch to push' };
  const lease = namedLease(t.park, branch);
  if (!lease) return { why: `no lease SHA: the park names none, so requeue it for a worker to name the \`--force-with-lease=${branch}:<sha>\` it would overwrite` };
  return { grant: { step: step.step, branch, lease, at: now.toISOString(), pinned: true } };
}

// A park's inputs as the pass records them: a park whose clears-when is a lease push names the SHA it
// would overwrite in that condition, so its inputs carry it as `lease` where they name none. The
// condition is cleared to none when a pass may not make the push (pass.mjs pushParked), and the inputs
// keep the SHA, so a yes to the park is a pinned grant for that one overwrite. A lease the inputs
// already name is the worker's own and is kept.
export function withLeaseInput(inputs, cond) {
  const named = String(inputs?.lease ?? '').trim();
  if (named || cond?.kind !== 'push-ok' || !SHA.test(String(cond.lease ?? ''))) return inputs ?? {};
  return { ...(inputs ?? {}), lease: cond.lease };
}

// Whether a ticket's one-off grant lets a pass make a parked lease push (`c`, a push-ok condition with
// a lease) where config §3 git-force-with-lease is not yes: a pinned grant for that branch and that SHA.
export const passLeaseGrant = (grant, c) => grant?.step === 'force-push' && grant.pinned === true
  && SHA.test(String(grant.lease ?? '')) && grant.branch === c?.branch && grant.lease === c?.lease;

// The git arguments (after `git`) of the one push a grant allows on `branch`, or null. Spent once
// origin's branch (`remote`) has moved off the lease: git's own lease check then refuses the push, and
// the next worker's settings leave it out.
export function grantPush(grant, { branch, remote }) {
  if (grant?.step !== 'force-push' || grant.branch !== branch || !SHA.test(String(grant.lease ?? '')) || remote !== grant.lease) return null;
  return ` push --force-with-lease=${branch}:${grant.lease} origin ${branch}`;
}

// A park that puts its ticket in lane C, or lane D with its canvas not saved where a worker can read
// it, or that names a step no worker is ever allowed (neverStep): a requeue only parks it again.
// "not lane C" or "from lane C" rules the lane out.
const LANE_C = /(?<!\b(?:not|from|no longer|than) )\blane C\b/i;
const LANE_D = /(?<!\b(?:not|from|no longer|than) )\blane D\b/i;
const NO_CANVAS = /\bcanvas (?:is |was )?not (?:saved|on)\b|\bno saved canvas\b|\blinks no Claude Design canvas\b|\bonly (?:in|design is a) Figma\b/i;
export const sessionPark = (question) => LANE_C.test(question) || (LANE_D.test(question) && NO_CANVAS.test(question)) || neverStep(question) !== null;

// A park saying its ticket has no worker work left: it asks for the ticket to leave the queue, or says
// no worker has anything to do on it. A requeue only parks it again, so drop is its recommendation.
const NO_WORKER_WORK = /\bno (?:more |further )?worker work\b|\bnothing (?:left )?for (?:a |the |any )?worker\b|\b(?:take|drop|remove) (?:it|this(?: ticket)?|[A-Z][A-Z0-9]*-\d+) (?:off|out of|from) (?:the |its |this )?(?:autopilot )?(?:queue|batch)\b/i;
export const noWorkerWork = (question) => NO_WORKER_WORK.test(String(question ?? ''));
const DROP_DOES = 'drop takes it out of the batch and removes its clean worktree, and leaves Jira as it is';
// Why drop is the recommended answer to a park, or null where it is not: no worker work is left, or
// merged PRs already delivered the ticket (covered.mjs coveredPark).
export const dropAdvice = (question) => (noWorkerWork(question) ? `its worker says nothing is left for a worker to do, so sending it back would only stop it again: ${DROP_DOES}`
  : /^already delivered by /.test(String(question ?? '')) ? `merged PRs already delivered it, so a worker would only build it again: ${DROP_DOES}` : null);

// The step a park says only a person or another account takes ("No worker can run it", "only a person
// with org access can do this", "only agent-pullbot can post it"), as the sentence that says so, or
// null. A requeue with no answer since only parks it again, and no action on it is the recommendation.
// It needs a step taken ("can run it"), never a call made ("only you can decide"), and no product role
// ("only admins can delete invoices"): a question the worker acts on once answered is not one.
const PERSON_ONLY = /\bno (?:headless |autopilot )?worker (?:can|could|is able to|is allowed to) (?:run|clear|do|post|finish|merge|push)\b|\bonly (?:an? |the )?(?:person|human|you|someone|another (?:account|login|user|person)|[\w-]+bot|bot account)(?![\w-])(?:(?!\b(?:can|could|whether|if|i|we)\b)[^.?!;\n]){0,80}?\b(?:can|could) (?:run|post|grant|merge|push|trigger|dispatch|clear|do|install|sign|log in)\b/i;
export const personOnlyStep = (question) => String(question ?? '').split(/(?<=[.?!;])\s+|\n+/)
  .find((c) => PERSON_ONLY.test(c))?.replace(/\s+/g, ' ').trim() ?? null;

// A park claiming the worktree has no database of its own ("this worktree has no database of its own",
// "no per-ticket database", "can't run without a database"), which a pass checks against the container
// (pass/parks.mjs decideDbParks) before the decider or the person sees it. A bare "no database" is not
// one, nor a database word naming something else ("no database migrations", "without db changes").
const DB_WORD = String.raw`(?:database|db)(?![\w-])(?!\s+(?:changes?|migrations?|schemas?|tests?|quer(?:y|ies)|calls?|access|writes?|reads?|work|code)\b)`;
const NO_DB = new RegExp(String.raw`\bno (?:per-ticket|local|test) ${DB_WORD}|\bdatabase of (?:its|their|my|your) own\b|\b(?:worktree|it) (?:has|had) no (?:per-ticket |local |test )?${DB_WORD}|\bwithout (?:a |an |its own )(?:per-ticket |local |test )?${DB_WORD}`, 'i');
export const noDbPark = (question) => NO_DB.test(String(question ?? ''));

// The per-ticket databases setup-worktree.sh's `database=` value names (an app per database joins
// each app's with commas), or [] where any entry is not one: `none`, `shared`, `unknown` or a name
// Postgres would not take as given. worker-settings.mjs grants migrate and psql by the same answer.
const TICKET_DB = /^[a-z0-9_]{1,63}$/;
export const ticketDbs = (database) => {
  const names = String(database ?? '').split(',').map((d) => d.trim());
  return names.every((d) => TICKET_DB.test(d) && !['none', 'shared', 'unknown'].includes(d)) ? names : [];
};

// A queue ticket only an interactive session takes on: lane C, one parked at triage on its lane, or
// one whose worker parked it in lane C or a canvas-less lane D, or one whose park's step the person
// approved where no worker can run it (park.session_step, answer.mjs). Any other lane D park is requeued.
export const needsSession = (t) => t?.lane === 'C' || /^lane [CD]\b/.test(t?.park?.question ?? '') || sessionPark(String(t?.park?.question ?? '')) || !!t?.park?.session_step;

// Plan-first work: a lane C ticket parked at triage on its lane (lanePark's words), with nothing ahead
// of it, which only an interactive session takes on. A worker's own lane C park asks its own question,
// and one whose lane challenge could not read the code asks the person to confirm it, so neither is.
export const planFirst = (t) => t?.state === 'parked' && t.lane === 'C' && !isHeld(t) && !t.park?.session_step
  && !blockersOf(t).length && String(t.park?.question ?? '').startsWith(laneParkHead('C', false));
// The claim of the interactive session working a parked ticket in any lane (queue.mjs park --claimed-by),
// or null. That session works it, so nobody else is asked to; a pass drops the claim once the session
// has ended (pass.mjs). Once a pass finds uncommitted work behind it, the park's question says what to
// do, so the claim is no longer the news.
export const sessionClaim = (t) => (t?.state === 'parked' && !isHeld(t) && t.park?.claim?.session && !t.park.claim.dirty_at ? t.park.claim : null);
// The claim of the interactive session working a plan-first ticket, or null.
export const planFirstClaim = (t) => (planFirst(t) ? sessionClaim(t) : null);
// Whether unclaimed plan-first work has waited past `ms` since it parked, so the person hears of it.
export const planFirstDue = (t, ms, now = Date.now()) => planFirst(t) && !planFirstClaim(t)
  && now - (Date.parse(t.park?.since ?? '') || 0) > ms;
// The one item a batch's due plan-first tickets make, as needs-you lists it and the digest asks it: its
// lead words, and the not-now key it is put off under, which the same tickets in any order keep.
export const planFirstWaits = (keys) => `${keys.length} plan-first ticket${keys.length === 1 ? ' waits' : 's wait'} for a session`;
export const planFirstPutOff = (keys) => ({ ticket: 'plan-first', cause: 'waiting', subject: '', question: 'plan-first waiting', inputs: { waiting: [...keys].sort().join(', ') } });

// A park a pass settles without the person: its recorded clears-when is one a script reads, no step of
// the person's makes it hold, and a worker rather than a session takes the ticket on once it does. A
// claimed park is its session's (pass.mjs clearable never settles one), so it is not one. Nor is it the
// person's while its clears-when is unreadable: that waits on the decider to restate it, and becomes
// none (theirs) once the decider has seen it, or a pass finds no restate came in time (clears-when.mjs
// RESTATE_MS). The digest and needs-you leave it out, and desk-q shows it as waiting.
// Nor is one the ask gate asks the person on (park.gate, ask-gate.mjs routeOf): theirs, whatever it waits on.
export const settlesByScript = (t) => {
  const c = t?.park?.clears_when;
  return t?.state === 'parked' && !isHeld(t) && !t.park?.claim?.session && !!c?.kind && c.kind !== 'none' && !personClears(c, t.park.question) && !needsSession(t)
    && !t.park?.gate?.asked;
};

// A park that has waited longer than `ms` (claims.mjs clearsWhenMaxMs) on something no PR or CI run
// settles: those move on their own, but a file, a ticket or a commit may never come, so one a pass
// settles (settlesByScript) is the person's from then on, and every such park carries ageingText. One
// still to be restated is the decider's, and one with no time it parked is never aged.
const MOVES_ON_ITS_OWN = new Set(['pr-merged', 'pr-ready', 'pr-reviewed', 'checks-pass', 'run-completed']);
export const agedPark = (t, ms, now = Date.now()) => t?.state === 'parked' && !restating(t.park?.clears_when)
  && !MOVES_ON_ITS_OWN.has(t.park?.clears_when?.kind) && now - Date.parse(t.park?.since ?? '') > ms;
// A park settlesByScript, unless it has aged past `ms` (agedPark): what the digest, needs-you and desk-q
// leave to a pass.
export const leftToPass = (t, ms, now = Date.now()) => settlesByScript(t) && !agedPark(t, ms, now);
// agedPark's marker for the person: how long it has waited, and on what.
export const ageingText = (t, now = Date.now()) => {
  const c = t.park.clears_when;
  return `parked ${Math.floor((now - Date.parse(t.park.since)) / 3600e3)} h${c?.kind && c.kind !== 'none' ? `, still waiting on ${describeCond(c)}` : ''}`;
};

// A park a pass settles that waits on an Actions run, a PR's checks or a lock slot: those finish within
// minutes, and a slot is held for its request only for leases.mjs handoffMs, so an idle batch holding
// one is rechecked every RUN_RECHECK_MS (supervisor.mjs), not IDLE_RECHECK_MS.
const RUN_KINDS = new Set(['run-completed', 'checks-pass', LOCK_KIND]);
export const waitingOnRun = (t) => settlesByScript(t) && RUN_KINDS.has(t.park.clears_when.kind);
export const RUN_RECHECK_MS = Number(process.env.DESK_RUN_RECHECK_MS) || 2 * 60 * 1000;

// A parked lane C or D triage record whose lane challenge could not read the code (triage.sh's
// INCONCLUSIVE): one unchecked opinion, which the user confirms or re-lanes rather than reading as settled.
export const laneUnchecked = (r) => needsPersonLane(r) && r.lane_challenge?.verdict === 'INCONCLUSIVE';

// The park question for a lane C or D triage record that needs a person, or null for any other.
// plan-batch and queue.mjs admit both seed a ticket's park from it.
const laneParkHead = (lane, unchecked) => (unchecked ? `lane ${lane} UNCHECKED (` : `lane ${lane} — `);
export function lanePark(r) {
  if (!needsPersonLane(r)) return null;
  const reason = String(r.lane_reason ?? 'needs a person');
  const why = r.lane === 'D' ? `${designGap(r)}; ${reason}` : reason;
  return laneUnchecked(r)
    ? `${laneParkHead(r.lane, true)}challenge could not read the code): confirm lane ${r.lane} or re-lane — ${cutText(why, 120)}`
    : `${laneParkHead(r.lane, false)}${cutText(why, 160)}`;
}

// The park for a ticket sized L or XL, which is split rather than run whole, or null for any other size.
const OVERSIZED = ['L', 'XL'];
export const sizePark = (size) => {
  const s = String(size ?? '').toUpperCase();
  return OVERSIZED.includes(s) ? `size ${s} — split it before batching` : null;
};

// The first of `labels` that a labels row names (`stepLabels`, lowercased), or null.
export function stepLabel(labels, stepLabels = []) {
  const want = new Set((stepLabels ?? []).map((s) => String(s).trim().toLowerCase()).filter(Boolean));
  return want.size ? (Array.isArray(labels) ? labels : []).find((l) => want.has(String(l).trim().toLowerCase())) ?? null : null;
}

// The park for a ticket labelled as the person's own step, by §4 Person-step labels (`stepLabels`) or
// Person-input labels (`inputLabels`) on its triage record's `labels`, or null. It is admitted parked on
// it, beside lanePark and designPark, so no worker spawns and Needs you lists it.
const PERSON_STEP_PREFIX = "a person's step: ";
const INPUT_ROW = '(config §4 Person-input labels)';
export function labelPark(r, stepLabels = [], inputLabels = []) {
  const input = stepLabel(r?.labels, inputLabels);
  const l = input ?? stepLabel(r?.labels, stepLabels);
  return l ? `${PERSON_STEP_PREFIX}labelled ${l} ${input ? INPUT_ROW : '(config §4 Person-step labels)'}, so no worker can do it. Take the step, mark it Done in Jira, then drop it from the batch` : null;
}
export const personStepPark = (t) => t?.state === 'parked' && parkKind(t) === 'person-step';
// A ticket whose last triage did not finish: triage.sh set its record aside as <KEY>.earlier.json, and
// only a triage that finishes removes it. What that record says is unverified, so no worker starts on
// it: plan-batch parks the ticket on this, queue.mjs requeue refuses it whatever is answered, so
// needs-you offers no resume, and no pass starts it (pass/shared.mjs unverifiedStart).
export const triageAsidePath = (stateDir, key) => statePath(stateDir, 'triageAside', key);
export const triageUnfinished = (stateDir, key) => existsSync(triageAsidePath(stateDir, key));
const UNFINISHED_PREFIX = 'its last triage did not finish';
export const unfinishedParkText = (key) => `${UNFINISHED_PREFIX}, so its record is unverified: run triage.sh ${key}, then plan again`;
export const unfinishedPark = (t) => t?.state === 'parked' && String(t.park?.question ?? '').startsWith(UNFINISHED_PREFIX);
// A queue ticket parked at triage for its own reason (lanePark, designPark, sizePark, labelPark,
// unfinishedPark): a hold waits beside that park rather than replacing it, so no release sends it to a
// worker.
export const triagePark = (t) => {
  const q = String(t?.park?.question ?? '');
  return t?.state === 'parked' && (personStepPark(t) || unfinishedPark(t) || q.startsWith(DESIGN_PARK_PREFIX)
    || OVERSIZED.some((s) => q.startsWith(sizePark(s)))
    || ['C', 'D'].some((l) => q.startsWith(laneParkHead(l, true)) || q.startsWith(laneParkHead(l, false))));
};
// A person's step parked on a Person-input label: what it makes, the build reads, so a ticket it blocks
// is held behind it, never merged after it.
export const personInputPark = (t) => personStepPark(t) && String(t.park.question).includes(INPUT_ROW);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const squash = (s) => String(s ?? '').trim().replace(/\s+/g, ' ');
// Whether `text` holds `phrase` whole, not as part of a longer word or key.
const holdsWhole = (text, phrase) => !!phrase && new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRe(phrase)}(?![\\p{L}\\p{N}_]|-\\p{N})`, 'iu').test(text);

// How blocker `b` (a triage record's `blockers` entry) holds the ticket whose triage record is `rec`,
// when it is a step only the person takes: 'build' when it carries one of §4 Person-input labels
// (`inputLabels`), as its step produces something the build reads, which wins over everything below;
// 'merge' when it carries one of §4 Person-step labels (`stepLabels`), when one of `rec`'s ben_steps
// names its key or holds its whole summary, or when it is a Task whose summary says apply, confirm or
// sign off; otherwise null, an ordinary blocker. Labels come from ticket-facts.mjs.
const STEP_WORDS = /\b(appl(?:y|ies|ied)|confirm(?:s|ed)?|sign(?:s|ed)?[- ]?off)\b/i;
export function personStep(b, rec = null, stepLabels = [], inputLabels = []) {
  if (stepLabel(b?.labels, inputLabels)) return 'build';
  if (stepLabel(b?.labels, stepLabels)) return 'merge';
  const key = squash(b?.key);
  const summary = squash(b?.summary);
  const named = (Array.isArray(rec?.ben_steps) ? rec.ben_steps : [])
    .some((s) => [s?.step, s?.blocker].some((x) => holdsWhole(squash(x), key) || holdsWhole(squash(x), summary)));
  return named || (/^task$/i.test(squash(b?.type)) && STEP_WORDS.test(summary)) ? 'merge' : null;
}

// Triage's call on each open blocker (`blocker_needs`): the ticket needs it to build, needs it only to
// merge, or does not need it.
export const BLOCKER_CALLS = ['build', 'merge', 'none'];
// Triage's call on blocker `key` in triage record `rec`: {needs, why}, or null when none is recorded. A
// record written before the three calls holds a boolean: true is 'build', false is 'none'.
export function blockerCall(rec, key) {
  const n = rec?.blocker_needs?.[key];
  if (!n || typeof n !== 'object') return null;
  const needs = BLOCKER_CALLS.includes(n.needs) ? n.needs : n.needs === true ? 'build' : n.needs === false ? 'none' : null;
  return needs ? { needs, why: String(n.why ?? '').trim() || 'no reason given' } : null;
}
// The open blockers in triage record `rec`'s `blockers` (ticket-facts.mjs) that `blocker_needs` gives no
// call: triage.sh refuses a record with any.
export const uncalledBlockers = (rec) => (Array.isArray(rec?.blockers) ? rec.blockers : [])
  .filter((b) => b?.key && b.category !== 'done' && !blockerCall(rec, b.key)).map((b) => b.key);
// How open blocker `b`, in no batch, holds the ticket whose triage record is `rec`: {needs, by, why}, or
// null with neither a person's step (personStep) nor a triage call (blockerCall) to go on, which is
// asked. Where the step and the call point different ways, the one that holds more wins: 'build' (a full
// hold) over 'merge' (a merge-only gate) over 'none'. `by` is 'step' or 'triage', whichever decided it.
export function blockerHold(b, rec, stepLabels = [], inputLabels = []) {
  const step = personStep(b, rec, stepLabels, inputLabels);
  const call = blockerCall(rec, b?.key);
  if (call && BLOCKER_CALLS.indexOf(call.needs) < BLOCKER_CALLS.indexOf(step ?? 'none')) return { needs: call.needs, by: 'triage', why: call.why };
  if (step) return { needs: step, by: 'step', why: step === 'build' ? "a person's input step: the build reads what it makes" : "a person's step" };
  return call ? { needs: call.needs, by: 'triage', why: call.why } : null;
}
// Whether blocker `b` holds rec's ticket's merge on triage's call alone (blockerHold 'merge' by
// 'triage'): another ticket's code, no step of the person's, so it is lifted once Done and landed.
export const triageGate = (b, rec, stepLabels = [], inputLabels = []) => {
  const hold = b ? blockerHold(b, rec, stepLabels, inputLabels) : null;
  return hold?.needs === 'merge' && hold.by === 'triage';
};
// The call taken where triage found ticket `t` does not need blocker `k` (`status` in Jira, in no batch),
// logged as plan-batch and intake both log it.
export const startWithout = (t, k, status, why) => ({ question: `${t} is blocked by ${k} (${status}), which is not in this batch: start without it? Triage: ${why}`,
  options: [`start without ${k}`, `wait for ${k}`], chose: `start without ${k}`, category: 'engineering' });

// Where a held ticket's hold leads: the parked or failed tickets it waits on, an empty list when every
// predecessor is progressing (running, waiting to spawn, done with a PR that is open, itself held
// and going somewhere, or a blocker in no batch it was admitted behind, held_outside) or merged (done
// with a merged PR: the release is due), or null when one predecessor can never get there and nobody
// is already being asked about it (finished with no PR, a PR closed unmerged, never admitted, dropped
// or missing), and for a hold with no recorded blocker.
// A predecessor failed or parked for a reason of its own is already a question for the person, so the
// tickets behind it wait on that answer. `prState(n)` gives a PR's state when the caller looked it up
// ('OPEN' | 'MERGED' | 'CLOSED'); unknown counts as open.
function holdLeadsTo(q, t, prState, seen, memo = new Map()) {
  // `seen` is the current path only: a ticket on it again is a hold cycle (a hand-edited queue), which
  // can never release. Two paths meeting at one held ticket (a diamond) is normal and is followed.
  if (!holdsKept(t) || seen.has(t)) return null;
  // Held on its label, it starts on its day by itself, and a fixed label is only read by a pass, so
  // the batch is not settled while either waits. So does one held on a condition the pass reads.
  if (dateHeld(t) || untilHeld(t)) return [];
  // A ticket's answer is the same by whichever path the walk reaches it (one cut short by the path is
  // on a cycle, which answers null from anywhere), so it is read once per walk: a dense held_by graph
  // (each ticket naming every one before it) has exponentially many paths.
  if (memo.has(t)) return memo.get(t);
  seen.add(t);
  const preds = blockersOf(t);
  const outside = String(t.held_outside ?? '').split('|');
  let parks = preds.length > 0 ? [] : null;
  for (const p of preds) {
    const pt = q.tickets?.[p];
    if (!pt) { if (!outside.includes(p)) parks = null; }
    else if (['running', 'triaged'].includes(pt.state) || spinePark(pt)) continue;
    else if (pt.state === 'done') { if (!blockerThrough(pt, prState) && (pt.result?.pr == null || prState(pt.result.pr) === 'CLOSED')) parks = null; }
    // One held for capacity waits on its release, so what is held behind it waits there too, never stuck.
    else if (pt.state === 'failed' || (pt.state === 'parked' && !isHeld(pt)) || capacityHold(pt)) parks.push(p);
    else { const up = holdLeadsTo(q, pt, prState, seen, memo); parks = up && [...parks, ...up]; }
    if (!parks) break;
  }
  seen.delete(t);
  const out = parks && [...new Set(parks)];
  memo.set(t, out);
  return out;
}

// A held ticket is still going somewhere on its own: every predecessor progressing or merged.
export const waitingOnMerge = (q, t, prState = () => null) => holdLeadsTo(q, t, prState, new Set())?.length === 0;

// The parked or failed tickets a held ticket waits on, or null: it waits on their answer, and is not a
// question of its own. Null too when it waits on a merge or is stuck.
export function waitingOnPark(q, t, prState = () => null) {
  const parks = holdLeadsTo(q, t, prState, new Set());
  return parks?.length ? parks : null;
}

// The held tickets from `from` to `to` along held_by, both ends included, or null when `from` is not
// held behind `to`, directly or through other held tickets. Depth first, the first path found.
function holdPath(q, from, to, seen = new Set()) {
  if (!holdsKept(from) || seen.has(from.key)) return null;
  seen.add(from.key);
  const preds = blockersOf(from);
  if (preds.includes(to)) return [from.key, to];
  for (const p of preds) {
    const up = holdPath(q, q.tickets?.[p], to, seen);
    if (up) return [from.key, ...up];
  }
  return null;
}

// Each parked ticket waiting on "pr <n> merged" (this repo's PR) for its own reason, a hold being no
// such reason: the PR, the queue ticket whose PR it is (`owner`, another ticket, or null), and `path`
// when that owner is held behind the park, directly or through other holds: [owner, …, park]. Such a
// pair waits on each other and neither moves. `parked` says which parks to read.
export function prParkWaits(q, parked = () => true) {
  const out = [];
  for (const a of Object.values(q.tickets ?? {})) {
    const c = a.park?.clears_when;
    if (a.state !== 'parked' || isHeld(a) || c?.kind !== 'pr-merged' || c.repo || !Number.isInteger(Number(c.pr)) || !parked(a)) continue;
    const pr = Number(c.pr);
    const owner = Object.values(q.tickets).find((t) => t.key !== a.key && t.result?.pr != null && Number(t.result.pr) === pr) ?? null;
    out.push({ park: a.key, pr, owner: owner?.key ?? null, path: owner ? holdPath(q, owner, a.key) : null });
  }
  return out;
}

// The batch's worker count and whose it is. `concurrency_by: 'user'` marks a count the user set,
// and `concurrency_user` keeps their number while the ladder lowers `concurrency` on memory, so the
// orchestrator can return to it. Never above the §3b cap. `mem` ({ avail, start } in GiB: available
// memory and the ladder's line) says whether memory is what lowered it: with available memory at or
// above the line, the ladder lowers nothing, whatever the footprint ceiling reads.
export function batchConcurrency(q, { def, cap }, mem = null) {
  const raw = Number(q.concurrency ?? def);
  const n = Math.min(raw, cap);
  const user = q.concurrency_by === 'user' ? Number(q.concurrency_user ?? raw) : null;
  const capped = raw > cap ? `, capped at the §3b cap of ${cap}` : '';
  const why = user == null ? (raw === def ? `the §3b default${capped}` : `set by the ladder (§3b default ${def})${capped}`)
    : raw === user ? `set by the user${capped}`
      : raw < user ? (mem && mem.start > 0 && mem.avail >= mem.start
        ? `below the user's ${user}${capped}, though available memory is ${mem.avail.toFixed(1)}G, at or above the ladder's ${mem.start}G line, so memory did not lower it, and the footprint ceiling is no reason to: set it back to ${user}`
        : `lowered on memory from the user's ${user}${capped}${mem && mem.start > 0 ? ` (available memory ${mem.avail.toFixed(1)}G, under the ladder's ${mem.start}G line)` : ''}: raise back to ${user} once memory allows`)
        : `above the user's ${user}${capped}: the ladder keeps the user's number, so set it back to ${user}`;
  return { n, user, line: `workers: concurrency ${raw === n ? n : `${raw} → ${n}`}, ${why}` };
}

// Settled: nothing running, nothing left to spawn, nothing waiting on a merge to be released or on a
// live read, and no spine waiting on the person's approval. A done ticket's own PR may still be open.
export function batchSettled(q, prState) {
  return Object.values(q.tickets ?? {}).every((t) => ['done', 'parked', 'failed'].includes(t.state) && !waitingOnMerge(q, t, prState) && !spinePark(t) && !waitingOnRead(t));
}

// Idle: settled, and every done ticket's PR merged or closed, so the merge driver has nothing left.
// A done ticket with no PR is finished, as is one whose own status names its PR merged (another repo's
// PR, needs-you's elsewhereDone, which prStates never holds); a PR whose state is unknown counts as open. A merged ticket
// whose review's post-merge criteria the pass has not made follow-on steps yet is not: only a pass adds
// them, so the batch keeps getting passes until one has.
export function batchIdle(q, prState = () => null) {
  return batchSettled(q, prState) && Object.values(q.tickets ?? {})
    .every((t) => (t.state !== 'done' || t.result?.pr == null || prStatusOf(t)?.state === 'MERGED' || ['MERGED', 'CLOSED'].includes(prState(t.result.pr))) && !postMergeUnmade(t));
}

// An epic batch not in feature mode lands its base on the default branch through one epic PR (the
// queue's `promotion`), opened once every child has merged into the base. A ticket held behind the
// epic key itself waits on that PR, so it is not a child the PR waits for; nor is one parked until a
// commit already on the base is on the default branch (`promotion_wait`, pass/parks.mjs
// decidePromotionWaits: a sibling "Done and on main"), nor a deferred child not yet through. A hold on a
// sibling is no such wait: it is released once that sibling merges into the base.
export const epicBatch = (q) => q?.feature !== true && !!q?.epic && !!q?.base;
const waitsOnPromotion = (q, t) => blockersOf(t).includes(q.epic)
  || (t.state === 'parked' && t.promotion_wait != null && t.park?.clears_when?.kind === 'commit-on'
    && String(t.park.clears_when.sha) === String(t.promotion_wait));
export const epicChildren = (q) => Object.values(q.tickets ?? {}).filter((t) => !waitsOnPromotion(q, t) && !deferredChild(t));
// A child carrying the deferred label (`deferred`, recorded by pass/parks.mjs decideDeferred) and not
// through: it holds no epic PR, no new start of it is made here (pass/shared.mjs readyToStart), and the
// pass moves it to the standing batch where it can.
export const deferredChild = (t) => !!t?.deferred && !childDone(t);
// One the pass may move to the standing batch: not started, and not parked, as a move keeps no park.
export const deferredMovable = (t) => deferredChild(t) && ['queued', 'triaged'].includes(t.state) && !t.worktree && t.result?.pr == null;
// The children holding batch `q`'s epic PR, each with why: [{ key, why }]. `owner(t)` names who but the person
// a parked one waits on (desk-q-owner.mjs needsOwner), or null.
export function epicHolders(q, owner = () => null) {
  return epicChildren(q).filter((t) => !childDone(t)).map((t) => ({ key: t.key, why: holderWhy(q, t, owner) }));
}
function holderWhy(q, t, owner) {
  const b = blockersOf(t);
  if (t.state === 'done') return `PR #${t.result.pr} not merged into ${q.base}`;
  if (t.state === 'running') return 'running';
  if (t.state === 'failed') return 'failed';
  if (b.length) return `held behind ${b.join(', ')}`;
  if (t.state === 'parked') return isHeld(t) ? 'held' : `parked for ${owner(t) ?? 'you'}`;
  return 'not started';
}
export const epicHoldersText = (hs) => hs.map((h) => `${h.key} (${h.why})`).join(', ');
// A child is through once done and merged into the base, or done with no PR (nothing to merge).
export const childDone = (t) => t.state === 'done' && (!!t.merged_at || t.result?.pr == null);
// A ticket with no work left in its batch: done, with no PR still open as the queue records it. merged_at
// keeps a first merge through a rework, so it counts only for a ticket not gone round again since.
export const ticketFinished = (t) => t?.state === 'done'
  && (t.result?.pr == null || ['MERGED', 'CLOSED'].includes(prStatusOf(t)?.state) || (!!t.merged_at && !reworked(t)));
// A blocker is through, so nothing held behind it waits on it: done, with its merge recorded (merged_at)
// or its PR merged. `prState(n)` is the PR's state where the caller read it from GitHub, and null counts
// as not merged; without it, the last pass's pr_status is read and a PR it has not read counts as
// merged. Done with no PR and no merge is not through: whether its dependants start is the person's.
// One done by another's PR (done_by) has no result.pr of its own, and that PR's merge is its merged_at.
// With a PR of its own, merged_at is not read: it keeps only a ticket's first merge, so a requeued
// blocker whose new PR is open, closed unmerged or (where the caller reads GitHub) unread is not through
// on it: its dependants wait on the change that PR lands. A status naming its current PR merged is
// final, and is how a ticket done on another repo's PR is read (needs-you's elsewhereDone), never as
// this repo's PR of the same number.
export const blockerThrough = (t, prState = null) => {
  if (t?.state !== 'done') return false;
  const n = t.result?.pr;
  if (n == null) return !!t.merged_at;
  const kept = prStatusOf(t)?.state;
  if (kept === 'MERGED') return true;
  const s = prState ? prState(n) : kept;
  if (s === 'MERGED') return true;
  return !prState && !['OPEN', 'CLOSED'].includes(s);
};
// Whether ticket k of `tickets` has merged its current work: a merge recorded (merged_at), unless it is a
// live one gone round again since (reworked). An archived one (found through `tickets`' archive, not its
// own) never is reworked. A merge moves its ticket to Done in Jira and a requeue moves it back from
// nothing, so a reworked ticket is usually Done there: every reader asks this, whatever the tracker says.
export function mergedCurrent(tickets, k) {
  const o = tickets?.[k];
  return !!o?.merged_at && !(Object.hasOwn(tickets, k) && reworked(o));
}
// Whether blocker k of `tickets` is finished for laying holds, which nothing would release: its current
// work merged, or done with no PR and no merge (childDone's other half). A reader asking only whether it
// merged (a requeue's own holds, a route to another batch) keeps a ticket behind one done with no PR: whether
// its dependants start is the person's.
export function holdThrough(tickets, k) {
  const o = tickets?.[k];
  return !!o && (mergedCurrent(tickets, k) || (!o.merged_at && childDone(o)));
}
// The blockers among `keys` to hold ticket `key` behind, less `key` itself and those in `tickets` through
// for holds (holdThrough). -> { holds, cycles: those in
// `behind` (heldBehindOf), already waiting behind `key`, so not held, outside: the holds in no batch }.
export function holdsAmong(key, keys, tickets, behind) {
  const holds = []; const cycles = [];
  for (const k of new Set(keys)) {
    if (k === key || holdThrough(tickets, k)) continue;
    (behind.has(k) ? cycles : holds).push(k);
  }
  return { holds, cycles, outside: holds.filter((k) => !tickets[k]) };
}
// Due, so the base still has to land: every child through, at least one merged into the base since the
// last epic PR merged (`merged_at`, or `since` on the one opened after it).
export function epicDue(q) {
  if (!epicBatch(q)) return false;
  const kids = epicChildren(q);
  const last = q.promotion?.merged_at ?? q.promotion?.since ?? null;
  const merged = kids.filter((t) => t.merged_at);
  return kids.length > 0 && kids.every(childDone)
    && merged.some((t) => last == null || Date.parse(t.merged_at) > Date.parse(last));
}
// The holds a batch's children carried into its base (merge-driver.sh records each as `promotion_hold`
// on the ticket when it merges one past them), for the base's own merge into the default branch: one
// `<key> (#<pr>): <holds>` per child merged after `since` (the last promotion's merge), every one
// without it.
export const promotionHolds = (tickets, since = null) => (tickets ?? [])
  .filter((t) => t?.promotion_hold && t.merged_at && (since == null || Date.parse(t.merged_at) > Date.parse(since)))
  .map((t) => `${t.key}${t.result?.pr != null ? ` (#${t.result.pr})` : ''}: ${t.promotion_hold}`);

// Whether batch q's open promotion or epic PR (the queue's promotion) may merge as far as its children
// go: the one answer the merge driver's epic PR hold (merge-driver.sh epic_pr), its promotion owner
// (promotion-owner.mjs, the driver's disarm of an armed auto-merge included) and `gate.mjs may-arm`
// all read, so none of them can call a half-finished epic ready while another holds it.
//   A feature batch's promotion PR waits for every ticket to be through (childDone).
//   An epic batch's epic PR waits for every child to be through (epicChildren, holdThrough: a ticket
//   held behind the epic key is no child, and one requeued since its first merge is not through), and
//   is a person's to merge while its children carried §4 Merge holds into the base (promotionHolds).
// -> null where q has no open promotion or epic PR, else { pr, kind: 'promotion' | 'epic', base,
//    open: [child keys not through], carried: promotionHolds' lines, ready }
export function promotionReadiness(q) {
  const p = q?.promotion;
  if (p?.pr == null || p.merged_at) return null;
  if (q.feature === true) {
    const open = Object.entries(q.tickets ?? {}).filter(([, t]) => !childDone(t)).map(([k, t]) => t?.key ?? k);
    return { pr: p.pr, kind: 'promotion', base: q.base ?? null, open, carried: [], ready: open.length === 0 };
  }
  if (!epicBatch(q)) return null;
  const open = epicChildren(q).filter((t) => !holdThrough(q.tickets, t.key)).map((t) => t.key);
  const carried = promotionHolds(Object.values(q.tickets ?? {}), p.since ?? null);
  return { pr: p.pr, kind: 'epic', base: q.base, open, carried, ready: open.length === 0 && carried.length === 0 };
}
// Why promotionReadiness's PR is not ready, in words for a log line or may-arm's refusal.
export function unreadyWhy(r) {
  const why = [];
  if (r.open.length) {
    why.push(r.kind === 'epic' ? `child(ren) ${r.open.join(', ')} not yet closed out (merged into ${r.base}, or dropped from the batch)`
      : `child(ren) ${r.open.join(', ')} not yet merged into ${r.base}`);
  }
  if (r.carried.length) why.push(`its children carried §4 Merge holds into ${r.base}, so a person merges it`);
  return why.join('; ');
}
// The batch queue among `files` whose promotion or epic PR is #n and not ready -> unreadyWhy's words,
// naming the queue's epic, or null. A queue that cannot be read is skipped, as holding no batch.
export function promotionArmHold(n, files) {
  for (const f of new Set(files)) {
    let q;
    try { q = readSettled(f); } catch { continue; }
    const r = promotionReadiness(q);
    if (r && String(r.pr) === String(n) && !r.ready) return `#${n} is ${q.epic ? `${q.epic}'s` : 'its batch\'s'} ${r.kind} PR, and ${unreadyWhy(r)}`;
  }
  return null;
}
// When the first promotion PR recorded on `q.promotion` (since, merged_at, each merged[].merged_at) to
// merge after ticket `t` merged into the base took it to the default branch; null while none has.
export function promotedAt(q, t) {
  const own = Date.parse(t?.merged_at);
  const p = q?.promotion ?? {};
  const after = [p.since, p.merged_at, ...(p.merged ?? []).map((m) => m?.merged_at)]
    .filter(Boolean).map((x) => Date.parse(x)).filter((x) => x > own);
  return after.length ? new Date(Math.min(...after)).toISOString() : null;
}
// The promotion PR that took batch child `t` to the default branch: the first merged after it
// (promotedAt), as { pr, merged_at, merge_commit }, or null where the batch keeps no record of one. Its
// merge commit is the pass's or the merge driver's record of it, else list's refresh's
// (promotion_commits, by PR number, which no promotion PR opened since can take for its own).
export function promotionPr(q, t) {
  const own = Date.parse(t?.merged_at);
  const p = q?.promotion ?? {};
  const all = [...(p.merged ?? []), ...(p.merged_at ? [{ pr: p.pr, merged_at: p.merged_at, merge_commit: p.merge_commit }] : [])]
    .filter((m) => m?.pr != null && Date.parse(m.merged_at) > own).sort((a, b) => Date.parse(a.merged_at) - Date.parse(b.merged_at));
  const m = all[0];
  return m ? { pr: m.pr, merged_at: m.merged_at, merge_commit: m.merge_commit ?? q?.promotion_commits?.[String(m.pr)] ?? null } : null;
}
// A feature batch's `promotion.merged` with its recorded promotion PR's merge added, `at` its time and `oid`
// its commit, or null unread.
export const sliceMerged = (p, at, oid = null) => [...(p.merged ?? []), { pr: p.pr, slice: p.slice ?? 1, merged_at: at ?? null, ...(oid ? { merge_commit: oid } : {}) }];
// What the next epic PR's record carries from promotion `p`: the last merge as `since` and every merge
// so far in `merged`, kept through a retry whose record has neither `pr` nor `merged_at`.
export function epicCarry(p) {
  // Its merge commit kept beside it: it gates the children's production steps (needs-you.mjs gateHeld).
  const merged = [...(p?.merged ?? []), ...(p?.merged_at ? [{ pr: p.pr ?? null, merged_at: p.merged_at, ...(p.merge_commit ? { merge_commit: p.merge_commit } : {}) }] : [])];
  const since = p?.merged_at ?? p?.since ?? null;
  return { ...(since ? { since } : {}), ...(merged.length ? { merged } : {}) };
}
