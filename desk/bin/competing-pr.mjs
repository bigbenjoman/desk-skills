#!/usr/bin/env node
// Whether another author's open PR names a ticket. The pre-spawn checks look once, and one can open
// while the worker builds, so it is looked for again when a handoff's next session starts (pass.mjs
// competingFor) and by the worker immediately before its first push:
//   node competing-pr.mjs <TICKET>     run in the ticket's worktree
// Exit 0 no other author's PR (none, or only the ticket's own); 3 another author's, printing the park;
// 4 GitHub could not be searched, printing the park and what clears it; 2 usage. Never 0 on a failed read.
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { keyFamily, keyPattern, namedFirst, recordedPrs } from './batch-state.mjs';
import { bodyDelivers } from './closing-keywords.mjs';
import { SAFE_ID, ghRepo, readQueueOrNull, verdictLogins } from './desk-env.mjs';
import { deskOpened } from './gate.mjs';
import { CONFIRM_ENV } from './gh-confirm.mjs';
import { isMain } from './is-main.mjs';
import { NO_SECOND_PR, prNames, prsIn } from './recoveries.mjs';

export const COMPETING_EXIT = 3;
export const UNREAD_EXIT = 4;
const FIELDS = 'title,body,author,isCrossRepository';
// Above any repo's open PRs: gh pages only through those there are, and a list this long is refused as cut short.
const LIMIT = 10_000;
const RETRY_WAITS_S = (process.env.DESK_COMPETING_WAITS ?? '10,30').split(',').map(Number);
const RECHECK_MS = 30 * 60 * 1000;

// The PR numbers queue ticket `t` records as its own: its PRs, and one it took over (queue.mjs takeover).
export const ticketPrs = (t) => [...recordedPrs(t), ...(t?.took_over ? [Number(t.took_over)] : [])];

// The PRs of `prs` (open ones, each with its author) that are for ticket `key`, forks' included:
// { theirs, own }, each [{ number, author, head }]. A PR is for the first key of the family it names
// (namedFirst), so "DS-9: follows DS-3" is neither for DS-3; a key with no family takes any that names it.
// Another author's is also for each ticket its body delivers (bodyDelivers, as admission reads one in
// intake.mjs). Desk's own roll-up that lists the ticket only there is neither, as it carries what the
// ticket's own branch brings it.
// The ticket's own are those it records and desk's (gate.mjs deskOpened), a fork's branch never being its branch.
export function competing(prs, { key, branch = null, logins = null, recorded = [] }) {
  const out = { theirs: [], own: [] };
  const names = prNames(key), inBody = new RegExp(keyPattern(String(key)));
  const mine = (p) => recorded.includes(Number(p.number));
  const isFor = (p) => names(p) && (mine(p) || p.headRefName === branch || !keyFamily(String(key)) || namedFirst(key, p));
  for (const p of prs) {
    const own = mine(p) || deskOpened(p, p.isCrossRepository ? null : branch, logins);
    if (!isFor(p) && (own || !bodyDelivers(p.body, inBody))) continue;
    out[own ? 'own' : 'theirs'].push({ number: Number(p.number), author: p.author?.login || null, head: p.headRefName });
  }
  return out;
}

export const prWords = (prs) => prs.map((p) => `PR #${p.number} by ${p.author ?? 'an unknown author'}`).join(' and ');
// Why a push the pass would make for a ticket is not made, for another author's PRs `prs`.
export const heldBy = (prs) => `${prWords(prs)} already ${prs.length > 1 ? 'name' : 'names'} it, ${NO_SECOND_PR}`;
// How a park on PRs already open for the ticket ends: `keep`, what the person does to leave it to them, or
// the answer that has the next worker push beside `prs`, naming them. Leaving it to them drops the ticket
// from the batch: a worker sent back with that answer could only park again. queue.mjs drop refuses a
// worktree holding unpushed commits, and before a first push it always does.
const eitherWay = (keep, prs) => `${keep} (after discarding my unpushed commits), or answer "carry on beside ${prs}" for me to push my branch and open my own? Not reached: <each step left>`;
// What a worker does about desk's PRs `prs` for ticket `key` on a branch other than its own. One that holds
// the change is parked on, never finished on: a DONE there would have the pass park the ticket itself, as
// its PR is only one on its worker's branch (pass/shared.mjs notOwnPr).
export const ownElsewhere = (key, prs) => {
  const many = prs.length > 1, words = (p) => `PR #${p.number} (${p.head})`, named = prs.map(words).join(' and ');
  const holder = many ? { number: '<n>', head: '<its branch>' } : prs[0];
  return `${named} ${many ? 'are' : 'is'} open for ${key} under desk's own login, on a branch other than yours. Read the diff${many ? 's' : ''}. `
    + `If ${many ? 'one' : 'it'} already holds this ticket's change, do not push or open a PR. Unless an answer in your briefing says to carry on beside it, by number, park${many ? ', naming only the one that holds it,' : ''} with \`AUTOPILOT_PARK: ${key}'s change is already in ${words(holder)}, on another branch, ${NO_SECOND_PR}. `
    + `${eitherWay(`Keep PR #${holder.number} and take ${key} out of the batch`, `PR #${holder.number}`)}\`. `
    + `If ${many ? 'none' : 'it'} does${many ? '' : ' not'}, or that answer says to, carry on with your branch and name ${many ? 'those PRs' : 'that PR'} in your PR's body.`;
};

// The one line a failed read is quoted by.
export const readError = (e) => String(e?.stderr || e?.message || e).trim().split('\n').pop().slice(0, 200); // cut-ok: gh's error, not a title

// What the worker on `branch` does with a search's answer ({ theirs, own }, or { failed }): { code, lines }.
export function verdict(key, found, { branch = null, now = Date.now() } = {}) {
  if (found.failed != null) {
    return { code: UNREAD_EXIT, lines: [
      `unread: GitHub could not be searched for an open PR naming ${key} (${found.failed}). That is not proof there is none: do not push or open a PR. Park with:`,
      `AUTOPILOT_PARK: the open PRs naming ${key} are unread (${found.failed}), ${NO_SECOND_PR}. Not reached: <each step left>`,
      `AUTOPILOT_PARK_CLEARS_WHEN: after ${new Date(now + RECHECK_MS).toISOString()}`,
    ] };
  }
  if (found.theirs.length) {
    const many = found.theirs.length > 1, numbers = found.theirs.map((p) => `PR #${p.number}`).join(' and ');
    return { code: COMPETING_EXIT, lines: [
      `competing: ${prWords(found.theirs)} already ${many ? 'name' : 'names'} ${key}. Do not push or open a PR. Unless an answer in your briefing settles ${many ? 'each of them' : 'it'} by number, park with:`,
      `AUTOPILOT_PARK: ${key} already has ${prWords(found.theirs)} open, ${NO_SECOND_PR}. ${eitherWay(`Leave ${key} to ${numbers} and drop it`, numbers)}`,
    ] };
  }
  const here = found.own.find((p) => p.head === branch);
  if (here) return { code: 0, lines: [`own: PR #${here.number} is this ticket's own, on your branch: carry on with it`] };
  if (found.own.length) return { code: 0, lines: [`own: ${ownElsewhere(key, found.own)}`] };
  return { code: 0, lines: [`none: no open PR names ${key}: carry on`] };
}

// `list()` is every open PR, or a throw; `sleep(ms)` waits between tries.
export async function search(list, ticket, sleep = wait) {
  for (let i = 0; ; i++) {
    try { return competing(list(), ticket); } catch (e) {
      if (i >= RETRY_WAITS_S.length) return { failed: readError(e) };
    }
    await sleep(RETRY_WAITS_S[i] * 1000); // eslint-disable-line no-await-in-loop
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  const [key, ...extra] = process.argv.slice(2);
  if (!SAFE_ID.test(key ?? '') || extra.length) {
    console.error('usage: competing-pr.mjs <TICKET>');
    process.exit(2);
  }
  // A read before a write, so desk's gh wrapper sends it live.
  Object.assign(process.env, CONFIRM_ENV);
  const branch = execFileSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).trim();
  const found = await search(() => prsIn(ghRepo(), 'open', { fields: FIELDS, limit: LIMIT }),
    { key, branch, logins: verdictLogins(), recorded: ticketPrs(readQueueOrNull()?.tickets?.[key]) });
  const { code, lines } = verdict(key, found, { branch });
  console.log(lines.join('\n'));
  process.exitCode = code;
}
