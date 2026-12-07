// Settle verbs: mechanical fixes the pass makes itself, each behind preconditions code checks, each
// logged with how to undo it. The reconcile step (pass/reconcile.mjs) gathers each verb's reads and calls
// it; a verb starts no process and reads nothing itself. No settle verb is a command a decider is given.
//
// A verb is { id, preconditions(state) -> { ok, why }, act(state) -> the settle action's fields,
// undo(state) -> the command that undoes it }. `why` names the first precondition that failed.
//
// Config §3b has one row per verb (its id): off, shadow or on, unset off. At shadow the verb changes
// nothing and logs one would-do line. A PR close is also under config §3 pr-close-superseded: at yes
// the PR is closed, at ask the person is given one item for it and it stays open, at no it is left. A
// mirrored link is under config §3 jira-edit the same way.
import { DESK_PR_FENCE } from './ticketless-prs.mjs';
import { loginIn } from '../gate.mjs';
import { mergedPrs, recordedPr } from '../queue-store.mjs';
import { HELD_PREFIX, keyPattern } from '../batch-state.mjs';
import { repoOfPr } from './pr-status.mjs';
import { blockersFact } from '../desk-q-eta.mjs';
import { projectOf } from '../link-requests.mjs';
import { fixesFor } from '../base-format.mjs';

export const RELEASE_LANDED = 'settle-release-landed';
export const CLOSE_SUPERSEDED = 'settle-close-superseded';
export const LINK_MIRROR = 'settle-link-mirror';
export const BASE_FORMAT = 'settle-base-format';
export const SETTLE_ROWS = Object.freeze([RELEASE_LANDED, CLOSE_SUPERSEDED, LINK_MIRROR, BASE_FORMAT]);
// The §3 row a PR close is asked under.
export const CLOSE_GRANT = 'pr-close-superseded';
// The §3 row a mirrored link is made or removed under.
export const LINK_GRANT = 'jira-edit';

const MODES = ['off', 'shadow', 'on'];
// Each verb's mode, from `read(rowId)`: unset or unknown is off.
export function settleModes(read) {
  return Object.fromEntries(SETTLE_ROWS.map((r) => {
    const v = String(read(r) ?? '').trim().toLowerCase();
    return [r, MODES.includes(v) ? v : 'off'];
  }));
}

// What a verb remembers it did, so the same verb on the same target at the same head runs once.
export const ranId = (verb, target, head) => `${verb}|${target}|${head ?? ''}`;

const ok = { ok: true, why: null };
const no = (why) => ({ ok: false, why });

// A held ticket whose every blocker has landed on its base is released.
//   state: { key, blockers: [{ key, landed }], outside, base }, `landed` true, false or null where it was not
//   read, `outside` the blockers held in no batch (held_outside), which queue.mjs hold refuses
export const releaseLanded = Object.freeze({
  id: RELEASE_LANDED,
  preconditions(s) {
    if (!s.blockers?.length) return no(`${s.key} is held behind no blocker`);
    const unmet = s.blockers.find((b) => b.landed !== true);
    if (unmet) return no(`${unmet.key} has not landed on ${s.base}${unmet.landed == null ? ' (not read)' : ''}`);
    return ok;
  },
  act: () => ({ verb: 'release' }),
  undo: (s) => {
    const by = s.blockers.map((b) => b.key);
    if (!s.outside?.length) return `queue.mjs hold ${s.key} ${by.join(' ')}`;
    return `queue.mjs set ${s.key} state=parked "held_by=${by.join('|')}" "held_outside=${s.outside.join('|')}" park.kind=hold "park.question=${HELD_PREFIX}: blocked by ${by.join(', ')}"`;
  },
});

// An open desk PR of a ticket whose work another PR for the same ticket has merged is closed unmerged.
//   state: { pr: { number, body, author, baseRefName, createdAt }, ticket, by: { pr, state, mergedAt } (the
//   superseding PR as read now; state null where unread), handle (desk's logins, comma-joined), base, repo }
export const closeSuperseded = Object.freeze({
  id: CLOSE_SUPERSEDED,
  preconditions(s) {
    const n = s.pr.number;
    if (!String(s.pr.body ?? '').includes(DESK_PR_FENCE)) return no(`PR #${n} carries no desk fence, so a person may have opened it`);
    const author = s.pr.author?.login ?? null;
    if (!author || !loginIn(author, s.handle)) return no(`PR #${n} was opened by ${author ?? 'an unread account'}, not by desk's account`);
    if (s.pr.baseRefName !== s.base) return no(`PR #${n} is into ${s.pr.baseRefName}, not ${s.base}`);
    if (s.by.state !== 'MERGED') return no(`PR #${s.by.pr}, which would supersede it, has not merged (${s.by.state ? `it is ${s.by.state.toLowerCase()}` : 'it could not be read'})`);
    const opened = Date.parse(s.pr.createdAt ?? ''), merged = Date.parse(s.by.mergedAt ?? '');
    if (!Number.isFinite(opened) || !Number.isFinite(merged)) return no(`when PR #${n} opened or PR #${s.by.pr} merged could not be read`);
    if (opened >= merged) return no(`PR #${n} was opened after PR #${s.by.pr} merged, so it is later work`);
    if (s.ticket.state === 'running') return no(`a worker is running on ${s.ticket.key}`);
    if (s.ticket.fix && !s.ticket.fix.finished && Number(s.ticket.fix.pr) === Number(n)) return no(`a fix try on PR #${n} is still to run`);
    return ok;
  },
  act: (s) => ({
    verb: 'close', pr: s.pr.number,
    comment: `desk is closing this PR unmerged: PR #${s.by.pr} for ${s.ticket.key} merged${s.by.mergedAt ? ` at ${s.by.mergedAt}` : ''} and supersedes it.`
      + ` To reopen it: \`${closeSuperseded.undo(s)}\`, or the Reopen button below.\n(${s.ticket.key}/desk-autopilot ${CLOSE_SUPERSEDED})`,
  }),
  undo: (s) => `gh pr reopen ${s.pr.number}${s.repo ? ` --repo ${s.repo}` : ''}`,
});

// A ticket's dependency written as a line of its description, mirrored as the Blocks link autopilot reads.
// Only a line reading exactly "Blocked by <KEY>" counts, any case, one key, an optional leading bullet.
const BLOCKED_BY_LINE = /^\s*(?:[-*•]+\s+)?blocked by\s+([A-Za-z][A-Za-z0-9_]*-[0-9]+)\s*$/i;
// The keys `text`'s "Blocked by <KEY>" lines name, uppercased, once each, in order.
export function blockedByLines(text) {
  const keys = String(text ?? '').split(/\r?\n/).map((l) => BLOCKED_BY_LINE.exec(l.replace(/\\-/g, '-'))?.[1]?.toUpperCase()).filter(Boolean);
  return [...new Set(keys)];
}
// What the link mirror reads of an issue, from `desk-jira get <KEY> --json`: its description and the keys
// it is blocked by, as the rest of desk reads them.
export const issueOf = (raw) => ({
  exists: true,
  description: String(raw?.fields?.description ?? ''),
  blockedBy: blockersFact(raw).map((b) => b.key),
});
// The desk-jira arguments that make and remove the link "key is blocked by other".
export const linkArgs = (key, other) => ['link', key, 'blocked-by', other];
export const unlinkArgs = (key, other) => ['unlink', key, other, 'Blocks'];
const command = (args) => `desk-jira ${args.join(' ')}`;

// A "Blocked by <KEY>" line with no Blocks link to KEY gets one; a link the mirror made whose line has gone
// is removed. A link a person made is never the mirror's: it is neither recorded nor removed.
//   state: { key, other, line (the line is in key's description), linked (key is blocked by other in Jira),
//   mirrored (the mirror made that link), exists (other read as an issue: true, false, or null unread),
//   cycle (the chain other -> ... -> key a link would close, or null), walked (the cycle check finished) }
export const linkMirror = Object.freeze({
  id: LINK_MIRROR,
  preconditions(s) {
    if (!s.line) {
      if (!s.mirrored) return no(`the Blocks link from ${s.other} was not made by desk`);
      if (!s.linked) return no(`${s.key} is no longer blocked by ${s.other}`);
      return ok;
    }
    if (s.linked) return no(`${s.key} is already blocked by ${s.other}`);
    if (projectOf(s.other) !== projectOf(s.key)) return no(`${s.other} is in another project than ${s.key}`);
    if (s.exists === false) return no(`${s.other} does not exist`);
    if (s.exists !== true) return no(`${s.other} could not be read`);
    if (s.cycle) return { ok: false, why: `linking it would make a cycle: ${s.cycle.join(' is blocked by ')}`, cycle: s.cycle };
    if (!s.walked) return no(`whether linking ${s.other} makes a cycle could not be read`);
    return ok;
  },
  act: (s) => (s.line ? { verb: 'link', other: s.other } : { verb: 'unlink', other: s.other }),
  command: (s) => command((s.line ? linkArgs : unlinkArgs)(s.key, s.other)),
  undo: (s) => command((s.line ? unlinkArgs : linkArgs)(s.key, s.other)),
});
// How often one ticket's description and links are read again, and how many issues one cycle check reads.
export const MIRROR_EVERY_MS = 15 * 60 * 1000;
export const MIRROR_WALK_MAX = 30;

// A batch base red only on checks a format or codegen run fixes has those commands run on it, and what
// they change pushed as a fast-forward (base-format.mjs runBaseFormat), once per red spell.
//   state: { branch, sha (the base's tip as read now), batchBase (the batch's base, or null), checks (the
//   red checks read now, [{ name, jobs? }]), fresh (they were read now, not only kept from the driver's
//   record), fixChecks (parseFixChecks of §4 "Checks a format or codegen run fixes"), commands ({ format,
//   codegen }: each row's [{ dir, cmd }]), push ({ ok, key, perm }, basePushGrant), fixRunning (a base fix
//   try's worker is live in the base worktree), gateRunning (the base gate is running there), ran (what an
//   earlier pass did in this red spell, a shadow record left out, or null) }
const ROW_NAME = { format: '§4 Format', codegen: '§4 Codegen' };
// What the verb's record of this red spell (`rec`, base-format.mjs readRuns, or null) means at `redHead`, the
// commits the red checks failed on now: { ran (the record, a shadow one left out, as preconditions' ran),
// hold (it pushed, and the red is still on the commits it was red on: the runs of its commit are to come),
// after (it pushed, and the base is red on a later commit: still red after the push, so the repair goes on),
// logged (a shadow line was logged in this spell already) }. A hold lasts FORMAT_HOLD_MS from the push (`at`)
// to `now`: a run of its commit cancelled or never started leaves the red on the old commits for good, so
// past it (or with no readable `at`) the push counts as after, and the repair goes on.
export const FORMAT_HOLD_MS = 3 * 60 * 60 * 1000;
export function formatSpell(rec, redHead, now = Date.now()) {
  if (!rec || rec.outcome === 'shadow') return { ran: null, hold: false, after: false, logged: !!rec };
  const pushed = rec.outcome === 'pushed';
  const age = now - Date.parse(rec.at);
  const hold = pushed && rec.redHead === redHead && age >= 0 && age < FORMAT_HOLD_MS;
  return { ran: rec, hold, after: pushed && !hold, logged: false };
}
export const baseFormat = Object.freeze({
  id: BASE_FORMAT,
  preconditions(s) {
    if (!s.batchBase || s.branch !== s.batchBase) return no(`${s.branch} is not a batch's base`);
    if (!s.fresh) return no(`${s.branch}'s checks could not be read now, so which are red is not known`);
    if (s.fixChecks?.errors?.length) return no(`config §4 "Checks a format or codegen run fixes" does not parse: ${s.fixChecks.errors.join(', ')}`);
    const { fixes, unmapped } = fixesFor(s.checks, s.fixChecks?.checks);
    if (unmapped.length) return no(`${unmapped.map((n) => `"${n}"`).join(', ')} ${unmapped.length === 1 ? 'is' : 'are'} red, and no format or codegen run fixes ${unmapped.length === 1 ? 'it' : 'them'}`);
    if (!fixes.length) return no('no red check is named');
    const unset = fixes.find((f) => !s.commands?.[f]?.length);
    if (unset) return no(`${ROW_NAME[unset]} is not set, so nothing fixes ${unset === 'format' ? 'the formatting' : 'the generated files'}`);
    if (!s.push?.ok) return no(`config §3 ${s.push?.key ?? 'batch-base-push'} is "${s.push?.perm ?? 'unset'}", so desk may not push the base`);
    if (s.fixRunning) return no(`a base fix try is running in ${s.branch}'s worktree`);
    if (s.gateRunning) return no(`the base gate is running in ${s.branch}'s worktree`);
    if (s.ran) return no(`it ran in this red spell already, at ${String(s.ran.sha ?? s.sha).slice(0, 12)} (${s.ran.outcome})`);
    return ok;
  },
  act(s) {
    const { fixes } = fixesFor(s.checks, s.fixChecks.checks);
    return { verb: 'base-format', fixes, items: fixes.flatMap((fix) => s.commands[fix].map((c) => ({ fix, ...c }))) };
  },
  undo: (s, commit) => `git revert --no-edit ${commit}, then git push origin HEAD:refs/heads/${s.branch}`,
});

// The ticket of `tickets` whose PR `p` (in `repo`, §0 GitHub repo) is, by its head branch or a PR it
// recorded, never by a title that names a key (another ticket's PR may); null where none is, or more than
// one is. A recorded number its PR status names in another repo is that repo's PR, not `p`.
export function prTicket(p, tickets, repo) {
  const n = Number(p.number);
  const here = repoOfPr(`https://github.com/${repo}/pull/`);
  const recorded = (t, x) => { const r = recordedPr(t, x); return !r.url || repoOfPr(r.url) === here; };
  const own = tickets.filter((t) => (t.branch && t.branch === p.headRefName)
    || [t.result?.pr, t.draft_pr, t.pr_status?.pr].some((x) => x != null && Number(x) === n && recorded(t, x))
    || new RegExp(keyPattern(String(t.key))).test(String(p.headRefName ?? '')));
  return own.length === 1 ? own[0] : null;
}

// The PR in `repo` (§0 GitHub repo) that may supersede open PR `n` of ticket `t`, whose merge the caller
// reads: the PR it was recorded done by, else its own PR (result.pr, as a replacement shipped outside its
// worker is recorded) where its PR status names it in this repo, else its latest kept merge, where that is
// another PR. A merge kept with another repo's url is that repo's PR, whose number here is some other PR,
// so it is never one. Null where none is.
export function supersedingPr(t, n, repo) {
  const here = repoOfPr(`https://github.com/${repo}/pull/`);
  const current = t?.result?.pr != null ? recordedPr(t, t.result.pr) : null;
  const kept = mergedPrs(t).filter((m) => !m.url || repoOfPr(m.url) === here).map((m) => m.pr).reverse();
  const own = [t?.done_by?.pr, current?.url && repoOfPr(current.url) === here ? current.pr : null, ...kept]
    .filter((x) => x != null && Number(x) !== Number(n));
  return own.length ? Number(own[0]) : null;
}
