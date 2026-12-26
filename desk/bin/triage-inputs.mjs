#!/usr/bin/env node
// What a ticket's triage reads, hashed: its text, comments, labels, Size, links, web links, parent and assignee,
// plus the answers and calls already recorded for it. triage.sh keeps the hash on the record (`inputs_hash`) and
// runs no model pass while it is unchanged; plan-batch reads it again from the live ticket before it
// parks or asks about one, and triages that ticket again first when it differs.
//
//   triage-inputs.mjs hash <TICKET> [--state <dir>]       the hash now; exit 1, saying why, when unread
//   triage-inputs.mjs both <TICKET> [--state <dir>]       the hash's line (empty when unread), then what is
//                                                         already settled for it, as triage's prompt binds it
//
// Where the text comes from follows triage.sh: a tracker key from desk-jira, `issue-<n>` from gh, and
// any other id from its ticket file under <state>/tickets/.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stateDir, ticketKind, ghRepo } from './desk-env.mjs';
import { inputsHash } from './not-now.mjs';
import { collectAnswers, capBriefing } from './briefing.mjs';
import { readDecisions } from './digest.mjs';
import { ticketCalls } from './decisions.mjs';
import { sizeFieldOf } from './desk-q-eta.mjs';

// Bumped when the set of inputs changes, so every record hashed the old way is triaged once more.
const VERSION = 2;
const lastLine = (e) => String(e?.stderr ?? e?.message ?? e ?? '').trim().split('\n').pop();

// What is already settled for `key`: the person's answers in its briefing and the calls logged for it.
// `own: false` leaves out the calls admission logged from triage's own record (source `triage`) unless
// someone overrode one: they are triage's output, so hashing them would make every admission a change.
function recordedFor(key, state = stateDir(), { own = true } = {}) {
  const brief = join(state, 'briefings', `${key}.md`);
  const answers = existsSync(brief) ? collectAnswers(readFileSync(brief, 'utf8')) : '';
  const { taken: all, checks } = ticketCalls(readDecisions(state), key);
  const taken = own ? all : all.filter((d) => d.source !== 'triage' || d.was !== undefined);
  const calls = [
    ...taken.map((d) => `- ${d.question}: took "${d.chose}"${d.was !== undefined ? `, overriding "${d.was}"${d.by ? ` (${d.by})` : ''}` : ''} (${d.category})`),
    ...checks.map((c) => `- ${c.question}: checked ${c.checked}, which showed ${c.showed}`),
  ];
  const out = [answers, calls.length ? `Calls already taken or checked for ${key}:\n${[...new Set(calls)].join('\n')}` : ''].filter(Boolean).join('\n\n');
  return out ? capBriefing(out, 12000) : '';
}

const text = (v) => String((v && typeof v === 'object' ? v.value ?? v.name : v) ?? '').trim();
const jiraRead = (args) => JSON.parse(execFileSync('desk-jira', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }));
// The issue, and its web links: `desk-jira get` prints them for triage from their own endpoint, so an
// unreadable list leaves the inputs unread rather than reading as none.
const jiraGet = (key) => ({ ...jiraRead(['get', key, '--json']), remotelinks: jiraRead(['api', `api/2/issue/${key}/remotelink`]) });
const ghIssue = (n, repo) => {
  const r = spawnSync('gh', ['issue', 'view', n, '--repo', repo, '--json', 'title,body,labels,comments,assignees'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(lastLine(r) || 'gh issue view failed');
  return JSON.parse(r.stdout);
};

// A Jira issue's inputs: what a person editing the ticket changes, never its status or rank. The
// assignee is one, since triage records it and plan-batch decides from it whose the ticket is.
function jiraInputs(issue) {
  const f = issue?.fields ?? {};
  const sizeField = sizeFieldOf(issue);
  return {
    assignee: text(f.assignee?.displayName),
    summary: text(f.summary),
    description: String(f.description ?? ''),
    comments: (f.comment?.comments ?? []).map((c) => String(c?.body ?? '')),
    labels: (Array.isArray(f.labels) ? f.labels.map(String) : []).sort(),
    size: sizeField ? text(f[sizeField]) : '',
    links: (Array.isArray(f.issuelinks) ? f.issuelinks : [])
      .map((l) => `${l?.type?.name ?? '?'} ${l?.inwardIssue ? 'inward' : 'outward'} ${(l?.inwardIssue ?? l?.outwardIssue)?.key ?? '?'}`).sort(),
    parent: f.parent?.key ?? '',
    webLinks: (Array.isArray(issue?.remotelinks) ? issue.remotelinks : [])
      .map((l) => `${text(l?.object?.title)} ${text(l?.object?.url)} ${text(l?.relationship)}`).sort(),
  };
}

// A GitHub issue's inputs, as `gh issue view --json title,body,labels,comments,assignees` gives them.
function issueInputs(i) {
  return {
    assignees: (Array.isArray(i?.assignees) ? i.assignees : []).map((a) => String(a?.login ?? '')).sort(),
    summary: text(i?.title),
    description: String(i?.body ?? ''),
    comments: (Array.isArray(i?.comments) ? i.comments : []).map((c) => String(c?.body ?? '')),
    labels: (Array.isArray(i?.labels) ? i.labels : []).map((l) => text(l)).sort(),
  };
}

// {ticket}, `key`'s inputs as its ticket gives them now, or {why} when it could not be read.
function liveTicket(key, state) {
  const kind = ticketKind(key);
  if (!kind.ok) return { why: kind.error ?? `${key} is not a ticket id` };
  try {
    if (kind.kind === 'tracker') return { ticket: jiraInputs(jiraGet(key)) };
    if (kind.kind === 'issue') return { ticket: issueInputs(ghIssue(key.replace(/^issue-/, ''), ghRepo())) };
    const file = join(state, 'tickets', `${key}.md`);
    if (!existsSync(file)) return { why: `no ticket file at ${file}` };
    return { ticket: { text: readFileSync(file, 'utf8') } };
  } catch (e) { return { why: lastLine(e) || 'the ticket could not be read' }; }
}

// {text}, the words of `key`'s ticket alone: its summary and description, or its ticket file whole. Never
// its comments, labels or links. {why} when it could not be read.
export function ticketText(key) {
  const { ticket, why } = liveTicket(key, stateDir());
  return why ? { why } : { text: ticket.text ?? `${ticket.summary}\n\n${ticket.description}` };
}

// {hash} for `key`'s inputs as they are now, or {why} when the ticket could not be read.
function liveHash(key, { state = stateDir() } = {}) {
  const { ticket, why } = liveTicket(key, state);
  if (why) return { why };
  const flat = Object.fromEntries(Object.entries(ticket).map(([k, v]) => [`ticket:${k}`, v]));
  return { hash: inputsHash({ v: VERSION, ...flat, recorded: recordedFor(key, state, { own: false }) }) };
}

// Whether triage record `rec` was triaged on inputs other than `key`'s now: {changed: true} when they
// differ or the record has no hash (triaged before inputs were hashed), {changed: false} when they
// match, and {changed: false, why} when the live ticket could not be read.
export function liveChange(rec, key, opts = {}) {
  const now = liveHash(key, opts);
  if (now.why) return { changed: false, why: `the live ticket could not be read (${now.why})` };
  return { changed: now.hash !== rec?.inputs_hash, hash: now.hash };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

// What each subcommand runs, given its ticket and the state directory.
export const SUBCOMMANDS = {
  hash(key, state) {
    const h = liveHash(key, { state });
    if (h.why) { console.error(`${key}: inputs not read: ${h.why}`); process.exit(1); }
    console.log(h.hash);
  },
  // The hash first (empty when unread), then what is recorded, each read as its own command would.
  both(key, state) {
    let h = ''; try { h = liveHash(key, { state }).hash ?? ''; } catch { h = ''; }
    let r = ''; try { r = recordedFor(key, state); } catch { r = ''; }
    process.stdout.write(`${h}\n${r}`);
  },
};
if (isMain) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--state');
  const state = at >= 0 ? args[at + 1] : stateDir();
  const [cmd, key] = at >= 0 ? args.filter((a, i) => i !== at && i !== at + 1) : args;
  if (!key || !Object.hasOwn(SUBCOMMANDS, cmd)) {
    console.error('usage: triage-inputs.mjs hash|both <TICKET> [--state <dir>]');
    process.exit(2);
  }
  SUBCOMMANDS[cmd](key, state);
}
