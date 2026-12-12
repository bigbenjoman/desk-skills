// Taking a ticket makes it the person's: an unassigned ticket that /desk-admit admits, or that
// plan-batch seeds, is assigned to the person before it is placed, so it never reaches Done unowned and
// its tracker steps act on a ticket the person owns. A ticket assigned to anyone else is never touched:
// moving it is routing (§3 jira-route).
//   Jira key (§4 Ticket key pattern)   desk-jira assign <KEY> <§1 Jira account id, else whoami's>,
//                                      gated by §3 jira-assign-self
//   GitHub issue (issue-<n>)           gh issue edit <n> --add-assignee @me, gated by §3 gh-issue-edit
// Either way the assignee is read back, and a ticket that does not read back as the person's is said so.
// Any other kind (a ticket file, a work id) has no assignee and is left as it is.
import { spawnSync } from 'node:child_process';
import * as E from './desk-env.mjs';

const lastLine = (r) => `${r.stderr ?? ''}${r.stdout ?? ''}${r.error?.message ?? ''}`.trim().split('\n').pop() || `exited ${r.status ?? r.signal}`;
const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', env: process.env, maxBuffer: 64 << 20 });

// The §3 row that gates assigning ticket `key`, by its kind, or null for a kind with no assignee.
export function ownRow(key) {
  let k;
  try { k = E.ticketKind(key); } catch { return null; }
  if (!k.ok) return null;
  return k.kind === 'tracker' ? 'jira-assign-self' : k.kind === 'issue' ? 'gh-issue-edit' : null;
}

// The person, as the tracker names them: §1 Jira account id, else the signed-in Jira user's; for a
// GitHub issue, §1 GitHub handle. -> {id} or {why}.
function person(kind) {
  if (kind === 'issue') {
    try { return { id: E.githubHandle() }; } catch (e) { return { why: `the person's GitHub handle could not be read (${e.message})` }; }
  }
  let id = null;
  try { id = E.personOf(); } catch { /* no config row: ask Jira */ }
  if (id) return { id };
  const w = run('desk-jira', ['whoami']);
  const m = w.status === 0 && /accountId=(\S+)/.exec(w.stdout ?? '');
  return m ? { id: m[1] } : { why: `the person's Jira account id could not be read (§1 Jira account id is unset, and desk-jira whoami: ${lastLine(w)})` };
}

// The person's Jira account id: {id} or {why}.
export const jiraPerson = () => person('tracker');

const mine = (kind, a, id) => (kind === 'issue' ? String(a.id).toLowerCase() === String(id).toLowerCase() : a.id === id);

// Ticket `key`'s assignee as its tracker has it now: {kind, assignee: {id, name} | null} (for a GitHub
// issue, the first assignee that is the person, else the first), {kind: null} for a kind with no
// assignee, or {kind, why} when it cannot be read.
export function readAssignee(key, { me = null } = {}) {
  const k = E.ticketKind(key);
  if (!k.ok || !['tracker', 'issue'].includes(k.kind)) return { kind: null };
  if (k.kind === 'tracker') {
    const r = run('desk-jira', ['get', key, '--json']);
    if (r.status !== 0) return { kind: 'tracker', why: `desk-jira get ${key}: ${lastLine(r)}` };
    try {
      const a = JSON.parse(r.stdout)?.fields?.assignee;
      return { kind: 'tracker', assignee: a ? { id: a.accountId ?? null, name: a.displayName ?? a.accountId ?? 'someone' } : null };
    } catch (e) { return { kind: 'tracker', why: `desk-jira get ${key} printed no issue (${e.message})` }; }
  }
  let repo;
  try { repo = E.ghRepo(); } catch (e) { return { kind: 'issue', why: `the GitHub repo could not be read (${e.message})` }; }
  const n = key.slice('issue-'.length);
  const r = run('gh', ['issue', 'view', n, '--repo', repo, '--json', 'assignees']);
  if (r.status !== 0) return { kind: 'issue', why: `gh issue view ${n}: ${lastLine(r)}` };
  try {
    const logins = (JSON.parse(r.stdout)?.assignees ?? []).map((a) => a?.login).filter(Boolean).map((l) => ({ id: l, name: l }));
    return { kind: 'issue', assignee: (me && logins.find((a) => mine('issue', a, me))) || logins[0] || null };
  } catch (e) { return { kind: 'issue', why: `gh issue view ${n} printed no assignees (${e.message})` }; }
}

// Whether ticket `key` is assigned to the person now: {mine}, or {why} when that cannot be read. A kind
// with no assignee, or an unassigned ticket, is not theirs.
export function assignedToPerson(key) {
  const a = readAssignee(key);
  if (a.why) return { why: a.why };
  if (!a.kind || !a.assignee) return { mine: false };
  const who = person(a.kind);
  return who.why ? { why: who.why } : { mine: mine(a.kind, a.assignee, who.id) };
}

// Makes ticket `key` the person's, if no one has it. The caller checks the §3 row (ownRow) first.
// -> {line} with one of {assigned}, {already} (the person's already), {theirs} (someone else's: left
// as it is), {skip} (a kind with no assignee), or {why} when it was not assigned or did not read back.
export function ownTicket(key) {
  const before = readAssignee(key);
  if (!before.kind) return { skip: true, line: `${key} has no assignee to set` };
  if (before.why) return { why: `its assignee could not be read (${before.why})` };
  const who = person(before.kind);
  if (before.assignee) {
    if (who.id && mine(before.kind, before.assignee, who.id)) return { already: true, line: `${key} is already assigned to you (${before.assignee.name})` };
    return { theirs: before.assignee.name, line: `${key} is assigned to ${before.assignee.name}: left as it is (moving it is §3 jira-route)` };
  }
  if (who.why) return { why: who.why };
  let w;
  if (before.kind === 'tracker') w = run('desk-jira', ['assign', key, who.id]);
  else {
    let repo;
    try { repo = E.ghRepo(); } catch (e) { return { why: `the GitHub repo could not be read (${e.message})` }; }
    w = run('gh', ['issue', 'edit', key.slice('issue-'.length), '--repo', repo, '--add-assignee', '@me']);
  }
  const how = before.kind === 'tracker' ? 'desk-jira assign' : 'gh issue edit --add-assignee @me';
  if (w.status !== 0) return { why: `${how} failed (${lastLine(w)})` };
  const after = readAssignee(key, { me: who.id });
  if (after.why) return { why: `it was assigned, but its assignee could not be read back (${after.why})` };
  if (!after.assignee || !mine(before.kind, after.assignee, who.id)) {
    return { why: `${how} ran, but it reads back as ${after.assignee ? `assigned to ${after.assignee.name}` : 'unassigned'}: the assignment did not stick` };
  }
  return { assigned: true, line: `assigned ${key} to you (${after.assignee.name}), read back` };
}

// §3 `row` as this repo's config sets it; a config that cannot be read is a `no`, as an unset row is.
export function ownPerm(row) {
  try { return E.permission(row); } catch { return 'no'; }
}

// Whether §3 `row` is absent from this repo's config: read as `no`, and said by /desk-update (drift names
// it MISSING), so an admit says nothing of it per ticket.
export function rowUnset(row) {
  try { return E.permissionMissing(row); } catch { return true; }
}

// What to do with the unassigned tickets of one admit or seed, before any is placed. `tickets` is
// [{key, row, perm}] for each ticket found unassigned, or whose assignee could not be read (ownTicket
// reads it again); `answer` is the person's answer to the one question at `ask` ('yes', 'no' or null).
// -> {assign: Set of keys to own, unowned: [{key, row}] admitted unassigned at `no`, ask: [keys]
// to ask about once, when some row is `ask` and no answer was given}.
export function ownPlan(tickets, answer = null) {
  const assign = new Set();
  const unowned = [];
  const ask = [];
  for (const t of tickets) {
    const p = t.perm === 'ask' ? (answer ?? 'ask') : t.perm;
    if (p === 'yes') assign.add(t.key);
    else if (p === 'ask') ask.push(t.key);
    else unowned.push({ key: t.key, row: t.row });
  }
  return { assign, unowned, ask };
}

// The line for a ticket admitted unassigned at `no`: its tracker steps then run under §3 jira-others.
export const unownedLine = ({ key, row }) => `${key} is unassigned and config §3 ${row} is not "yes": admitted unassigned, so its tracker steps run under §3 jira-others`;
// The one question at `ask`, for every unassigned ticket of the call.
export const askLine = (keys, rows, rerun) => `${keys.join(' ')} ${keys.length === 1 ? 'is' : 'are'} unassigned and config §3 ${[...new Set(rows)].join(' / ')} is "ask": ask the person once whether to take ${keys.length === 1 ? 'it' : 'them'}, then ${rerun} --assign yes (assign ${keys.length === 1 ? 'it' : 'them'}) or --assign no (admit ${keys.length === 1 ? 'it' : 'them'} unassigned)`;
