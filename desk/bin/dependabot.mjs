// The Dependabot PRs the merge driver may merge, by §4 Dependabot merge (`none`, `patch` or `minor`;
// `minor` admits patch bumps too). A PR's bump level is read from its title's one "from X to Y", each a
// plain version of one to three numeric parts. A title with none, or with more than one (a grouped
// update), a range, a tag or a pre-release, a version that goes down or stays the same, or a change in
// the first part is `major`, and `major` is never admitted. Under 0.x each part counts one level up, as
// a caret range reads it: a change in the second part is major and in the third minor; under 0.0.x any
// change is major.
// A patch or minor PR open for over UNTENDED_MS is admitted whatever that row says where §3b "Unblock:
// untended Dependabot PRs" is on (untendedMode).
// Where merging into §0 Default branch deploys production, the merge is the person's one tap: an ask in
// the standing batch's asks.json (asks.mjs) with the choice merge or leave, which never applies itself.
//
//   bumpLevel(title)        -> 'patch' | 'minor' | 'major'
//   admits(row, level)      whether the row lets the driver merge a bump of that level
//   isDependabot(login)     whether a PR's author, as gh or GitHub's API names it, is Dependabot
//   untended({ title, createdAt }, now)   whether the PR is a patch or minor bump open for over UNTENDED_MS
//   untendedMode(read)      off, shadow or on, from `read(rowId)`: the lower of §3b "Auto-unblock" (unset is
//                           off) and the rule's own row (unset is shadow, as `on` merges past §4's row)
//   admitted({ row, mode, title, createdAt }, now)   whether the driver tries the PR: `yes` by the row or an
//                           `on` mode, `shadow` where only an `on` mode would, else `no`
//
// CLI (merge-driver.sh):
//   node dependabot.mjs untended       prints this repo's untendedMode
//   node dependabot.mjs list <row> [<untended mode>]   stdin: gh pr list's JSON (number, title, isDraft,
//                                      createdAt); one line per PR, `<n>\t<level>\t<admitted>\t<isDraft>`
//   node dependabot.mjs admits <row> <title> [<untended mode> <created at>]   prints the level; exit 0 when
//                                      the row, or the mode, admits it, else 1
//   node dependabot.mjs tap <state dir> <n> <title> <level> <base> <prod row> [<ask id>]
//                                      with no id, raises the ask (or finds it, by its text); prints
//                                      `<id>\t<merge | leave | open | closed>`: closed is an ask no longer
//                                      open that records no choice (the person said done)
//   node dependabot.mjs drop <state dir> <ask id>   removes the ask while it is still open
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { addAsk, answerOf, readAsks, removeAsk } from './asks.mjs';
import { configValue } from './desk-env.mjs';
import { checkItem } from './needs-you-contract.mjs';
import { modesUnder } from './reconcile-modes.mjs';

const ROWS = { none: [], patch: ['patch'], minor: ['patch', 'minor'] };
const VERSION = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/;
const FROM_TO = /\bfrom\s+(\S+)\s+to\s+(\S+)/gi;

const parts = (v) => {
  const m = VERSION.exec(v);
  return m ? [1, 2, 3].map((i) => Number(m[i] ?? 0)) : null;
};

export function bumpLevel(title) {
  const pairs = [...String(title ?? '').matchAll(FROM_TO)];
  if (pairs.length !== 1) return 'major';
  const [a, b] = [parts(pairs[0][1]), parts(pairs[0][2])];
  if (!a || !b) return 'major';
  const at = a.findIndex((x, i) => x !== b[i]);
  if (at < 0 || b[at] < a[at]) return 'major';
  // The first non-zero part of the old version is the one a caret range holds fixed.
  const fixed = a[0] > 0 ? 0 : a[1] > 0 ? 1 : 2;
  if (at <= fixed) return 'major';
  return at - fixed === 1 ? 'minor' : 'patch';
}

export const admits = (row, level) => (ROWS[String(row ?? '').trim().toLowerCase()] ?? []).includes(level);
export const isDependabot = (login) => /^(app\/)?dependabot(\[bot\])?$/i.test(login ?? '');

const UNTENDED_MS = 7 * 24 * 60 * 60 * 1000;
const UNTENDED_ROW = 'unblock-dependabot';
export const untended = ({ title, createdAt }, now = Date.now()) => bumpLevel(title) !== 'major' && now - Date.parse(createdAt ?? '') > UNTENDED_MS;
export const untendedMode = (read) => modesUnder(read, 'auto-unblock', [UNTENDED_ROW], 'shadow')[UNTENDED_ROW];
export function admitted({ row, mode = 'off', title, createdAt }, now = Date.now()) {
  if (admits(row, bumpLevel(title))) return 'yes';
  if (mode === 'off' || !untended({ title, createdAt }, now)) return 'no';
  return mode === 'on' ? 'yes' : 'shadow';
}

const one = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// The person's tap for PR #n: { id, state }, raising the ask where `id` is null.
export function tap(stateDir, { n, title, level, base, prod, id = null, now = Date.now() }) {
  if (id != null) {
    if (readAsks(stateDir).some((a) => a.id === id)) return { id, state: 'open' };
    const a = answerOf(stateDir, id);
    return { id, state: a?.chose === 'merge' ? 'merge' : a?.chose === 'leave' ? 'leave' : 'closed' };
  }
  const checked = checkItem({
    blocked: `Dependabot PR #${n}`,
    why_you: `merging it into ${base} deploys production (§4 Main deploys production is ${prod || 'unset'}), so desk merges a Dependabot PR there only once you choose merge`,
    recommendation: `merge: it is a ${level} bump, green and clean-reviewed at its head`,
    if_silent: `the merge driver holds PR #${n} unmerged`,
  });
  const text = `Merge Dependabot PR #${n} ("${one(title)}"), a ${level} bump, into ${base}: it is green and clean-reviewed at its head, and merging it deploys production`;
  const choice = { options: ['merge', 'leave'], recommended: 'merge', never_default: 'merging it deploys production, so only you choose it' };
  const r = addAsk(stateDir, text, now, { choice, contract: checked.contract });
  return { id: r.id, state: 'open' };
}

export function dropOpen(stateDir, id) {
  return readAsks(stateDir).some((a) => a.id === id) && removeAsk(stateDir, id);
}

// What each subcommand runs, given its arguments, and how many of them it takes. -> exit code
export const SUBCOMMANDS = {
  untended: { takes: [0], run() {
    console.log(untendedMode((id) => configValue(id)));
    return 0;
  } },
  list: { takes: [1, 2], run(row, mode) {
    let prs = [];
    try { prs = JSON.parse(readFileSync(0, 'utf8')); } catch { return 1; }
    for (const p of prs) console.log([p.number, bumpLevel(p.title), admitted({ row, mode, ...p }), p.isDraft === true].join('\t'));
    return 0;
  } },
  admits: { takes: [2, 4], run(row, title, mode, createdAt) {
    console.log(bumpLevel(title));
    return admitted({ row, mode, title, createdAt }) === 'yes' ? 0 : 1;
  } },
  tap: { takes: [6, 7], run(stateDir, n, title, level, base, prod, id) {
    const r = tap(stateDir, { n, title, level, base, prod, id: id ? Number(id) : null });
    console.log(`${r.id}\t${r.state}`);
    return 0;
  } },
  drop: { takes: [2], run(stateDir, id) {
    dropOpen(stateDir, Number(id));
    return 0;
  } },
};

function main([cmd, ...rest]) {
  if (Object.hasOwn(SUBCOMMANDS, cmd) && SUBCOMMANDS[cmd].takes.includes(rest.length)) return SUBCOMMANDS[cmd].run(...rest);
  console.error('usage: dependabot.mjs untended | list <row> [<untended mode>] | admits <row> <title> [<untended mode> <created at>] | tap <state dir> <n> <title> <level> <base> <prod row> [<ask id>] | drop <state dir> <ask id>');
  return 2;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) process.exitCode = main(process.argv.slice(2));
