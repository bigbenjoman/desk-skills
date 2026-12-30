#!/usr/bin/env node
// Whether another author's open PR names a ticket. The pre-spawn checks look once, and one can open
// while the worker builds, so it is looked for again when a handoff's next session starts (pass.mjs
// competingFor) and by the worker immediately before its first push:
//   node competing-pr.mjs <TICKET>     run in the ticket's worktree
// Exit 0 no other author's PR (none, or only the ticket's own); 3 another author's, printing the park;
// 4 GitHub could not be searched, printing the park and what clears it; 2 usage. Never 0 on a failed read.
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { recordedPrs } from './batch-state.mjs';
import { SAFE_ID, ghRepo, readQueueOrNull, verdictLogins } from './desk-env.mjs';
import { loginIn } from './gate.mjs';
import { CONFIRM_ENV } from './gh-confirm.mjs';
import { isMain } from './is-main.mjs';
import { NO_SECOND_PR, prNames, prsNaming } from './recoveries.mjs';

export const COMPETING_EXIT = 3;
export const UNREAD_EXIT = 4;
const FIELDS = 'title,author,isCrossRepository';
// Above any repo's open PRs: gh pages only through those there are, and a list this long is refused as cut short.
const LIMIT = 10_000;
const RETRY_WAITS_S = (process.env.DESK_COMPETING_WAITS ?? '10,30').split(',').map(Number);
const RECHECK_MS = 30 * 60 * 1000;

// Is PR `p` the ticket's own? One the ticket records, one opened by desk's own logins, or one from its
// branch that an app opened or whose author cannot be compared. A person's on the same branch name is theirs.
const isOwn = (p, { branch, logins, recorded }) => {
  const login = p.author?.login;
  return recorded.includes(Number(p.number)) || loginIn(login, logins)
    || (!!branch && p.headRefName === branch && !p.isCrossRepository && (p.author?.is_bot === true || !login || !logins));
};

// The PR numbers queue ticket `t` records as its own: its PRs, and one it took over (queue.mjs takeover).
export const ticketPrs = (t) => [...recordedPrs(t), ...(t?.took_over ? [Number(t.took_over)] : [])];

// The PRs of `prs` (open ones, each with its author) that name `key`, forks' included:
// { theirs, own }, each [{ number, author, head }].
export function competing(prs, { key, branch = null, logins = null, recorded = [] }) {
  const out = { theirs: [], own: [] };
  for (const p of prs.filter(prNames(key))) out[isOwn(p, { branch, logins, recorded }) ? 'own' : 'theirs'].push({ number: Number(p.number), author: p.author?.login || null, head: p.headRefName });
  return out;
}

export const prWords = (prs) => prs.map((p) => `PR #${p.number} by ${p.author ?? 'an unknown author'}`).join(' and ');

// The one line a failed read is quoted by.
export const readError = (e) => String(e?.stderr || e?.message || e).trim().split('\n').pop().slice(0, 200); // cut-ok: gh's error, not a title

// What the worker does with a search's answer ({ theirs, own }, or { failed }): { code, lines }.
export function verdict(key, found, now = Date.now()) {
  if (found.failed != null) {
    return { code: UNREAD_EXIT, lines: [
      `unread: GitHub could not be searched for an open PR naming ${key} (${found.failed}). That is not proof there is none: do not push or open a PR. Park with:`,
      `AUTOPILOT_PARK: the open PRs naming ${key} are unread (${found.failed}), ${NO_SECOND_PR}. Not reached: <each step left>`,
      `AUTOPILOT_PARK_CLEARS_WHEN: after ${new Date(now + RECHECK_MS).toISOString()}`,
    ] };
  }
  if (found.theirs.length) {
    const many = found.theirs.length > 1;
    return { code: COMPETING_EXIT, lines: [
      `competing: ${prWords(found.theirs)} already ${many ? 'name' : 'names'} ${key}. Do not push or open a PR. Unless an answer in your briefing settles ${many ? 'each of them' : 'it'} by number, park with:`,
      `AUTOPILOT_PARK: ${key} already has ${prWords(found.theirs)} open, ${NO_SECOND_PR}. Should ${many ? 'one of those' : 'that PR'} keep the ticket, or should I carry on with mine? Not reached: <each step left>`,
    ] };
  }
  if (found.own.length) return { code: 0, lines: [`own: ${found.own.map((p) => `PR #${p.number} (${p.head})`).join(' and ')} is this ticket's own: carry on`] };
  return { code: 0, lines: [`none: no open PR names ${key}: carry on`] };
}

// `list()` is the open PRs naming the ticket, or a throw; `sleep(ms)` waits between tries.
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
  const found = await search(() => prsNaming(ghRepo(), 'open', key, { fields: FIELDS, inTitle: true, limit: LIMIT }),
    { key, branch, logins: verdictLogins(), recorded: ticketPrs(readQueueOrNull()?.tickets?.[key]) });
  const { code, lines } = verdict(key, found);
  console.log(lines.join('\n'));
  process.exitCode = code;
}
