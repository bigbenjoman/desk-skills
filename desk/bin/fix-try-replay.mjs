// Which of the fix tries the inventory lists (fix-try-inventory.mjs) look avoidable, and what those cost a
// day by cause and repo, so the next fix goes to the biggest cause. A mark is a candidate saving, not proof:
// a clean replay never shows the fix would have been right.
//
//   node fix-try-replay.mjs [--days <n>]     (default 21)
//
// Each CI-red and conflict try is replayed against three rules, and its dollars (its start's and what carried
// it on) are counted once, under the first it matches:
//   base red            every check it was sent for had failed on its base too, by GitHub's check runs at the
//                       try's merge base: the head's with the base branch as it stood when the try was made,
//                       since the base today may hold the head itself. Split, as the inventory splits repairs,
//                       by whether that base is the repo's default branch
//   clean plain merge   a plain `git merge` of the conflict try's recorded base_sha into its head left nothing
//                       in conflict
//   repeat              an earlier try of the ticket was for the same failure at the same head: the same set
//                       of checks, or a conflict with the same base commit. A try withdrawn before a worker
//                       ran it is no earlier try
// A try the inventory calls unknown is never marked, and is counted apart. So is one whose base or commits
// could not be read, unless it is a repeat: it is named with why, never guessed.
// It reads only. The merges run in throwaway detached checkouts, removed after, with no hook run and nothing
// committed or pushed; a commit the repo's checkout lacks is fetched. The figures are the ledger's, so they
// stay on this computer.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calledJob, makeBaseReads, memo } from './base-reads.mjs';
import { repoDirs } from './desk-env.mjs';
import { runsState } from './failure-class.mjs';
import { sentFor } from './fix-tries.mjs';
import { parseArgs, plural, runInventory, usd } from './fix-try-inventory.mjs';
import { columns } from './machine.mjs';
import { localWorkflows } from './workflow-yaml.mjs';

const BASE_RED = Object.freeze({ main: 'base red (main)', feature: 'base red (feature branch)' });
const CLEAN = 'clean plain merge', REPEAT = 'repeat';
const CAUSES = [BASE_RED.main, BASE_RED.feature, CLEAN, REPEAT];
const TIMEOUT_MS = 300_000;

const sum = (xs) => xs.reduce((n, x) => n + x, 0);
const ms = (iso) => Date.parse(iso ?? '');

const GH = (args) => {
  const r = spawnSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: TIMEOUT_MS, maxBuffer: 256 << 20 });
  return { ok: r.status === 0, code: r.status, out: (r.status === 0 ? r.stdout : `${r.stdout ?? ''}${r.stderr ?? ''}`).trim() };
};

// What the rules read of one repo, each answer kept for the run: `root` is its checkout (null where none is
// configured), `repo` its owner/name.
function repoReads({ root, repo, gh }) {
  const kept = memo();
  const git = (args, cwd = root) => spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'rerere.enabled=false', ...args], { cwd, encoding: 'utf8', timeout: TIMEOUT_MS });
  // Fetched by its name alone, so no branch or tracking ref of the checkout moves.
  const held = (sha) => kept(`held:${sha}`, () => git(['cat-file', '-e', `${sha}^{commit}`]).status === 0 || git(['fetch', '-q', '--no-write-fetch-head', 'origin', sha]).status === 0);
  const tipOf = (base) => kept(`tip:${base}`, () => /^[0-9a-f]{40}/.exec(git(['ls-remote', 'origin', `refs/heads/${base}`]).stdout ?? '')?.[0] ?? null);
  // `base`'s own last commit by the time `at`, or null where its branch is not to be had.
  const tipAt = (base, at) => {
    const tip = root && tipOf(base);
    if (!tip || !held(tip)) return null;
    const r = git(['rev-list', '-1', '--first-parent', `--before=${at}`, tip]);
    return (r.status === 0 && r.stdout.trim()) || null;
  };
  // The base is read by its commit at the time, so a merge base is read per tip; a commit's check runs are
  // the same whichever tip they are asked for from.
  const readsAt = (tip) => kept(`reads:${tip}`, () => makeBaseReads({ gh, repo, branch: tip, workflows: () => localWorkflows(root),
    cached: (key, read) => kept(key.startsWith('check-runs:') ? key : `${tip}:${key}`, read) }));

  // Whether every one of `checks` had failed at the merge base of `head` and `base` as it stood at `at`.
  // -> { hit } or { unread: why }
  const baseRed = ({ head, checks, base, at }) => {
    const tip = tipAt(base, at), reads = tip && readsAt(tip), sha = reads?.mergeBaseOf(head);
    if (!sha) return { unread: 'the base at the time could not be read' };
    const states = checks.map((name) => {
      const own = reads.checkRunsAt(sha, name), job = own?.length ? null : calledJob(name, reads.callers());
      const runs = job ? reads.checkRunsAt(sha, job) : own;
      return runs == null ? 'unread' : runsState(runs) ?? 'none';
    });
    if (states.includes('pass')) return { hit: false };
    if (states.includes('unread')) return { unread: 'the base\'s check runs could not be read' };
    return states.includes('none') ? { unread: 'its check neither passed nor failed on the base' } : { hit: true };
  };

  // Whether a plain merge of `base_sha` into `head` leaves nothing in conflict. -> as baseRed
  const cleanMerge = ({ head, base_sha }) => kept(`merge:${base_sha}:${head}`, () => {
    if (!root || !held(head) || !held(base_sha)) return { unread: 'its commits could not be read' };
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'fix-try-replay-')), wt = join(dir, 'checkout');
    try {
      if (git(['worktree', 'add', '-q', '--detach', wt, head]).status !== 0) return { unread: 'its head could not be checked out' };
      if (git(['merge', '-q', '--no-commit', '--no-ff', base_sha], wt).status === 0) return { hit: true };
      return git(['ls-files', '--unmerged'], wt).stdout ? { hit: false } : { unread: 'the merge could not be run' };
    } finally {
      git(['worktree', 'remove', '--force', wt]);
      rmSync(dir, { recursive: true, force: true });
    }
  });
  return { baseRed, cleanMerge };
}

// What try `x` was for, so two tries for one failure read alike, or null where it recorded too little.
function failureOf(x) {
  const on = x.kind === 'conflict' ? x.base_sha : [...new Set(sentFor(x))].sort().join('\0');
  return x.head && on ? [x.kind, x.head, on].join('\0') : null;
}
const isRepeat = (x, tries) => !!failureOf(x) && tries.some((y) => !y.withdrawn && ms(y.at) < ms(x.at) && failureOf(y) === failureOf(x));

// Inventory row `r` with its marks: `marks` every rule it matches in CAUSES' order, the first the one its
// dollars count under, and `unread` why its rule could not be read, or null.
function marked(r, reads) {
  if (r.cause === 'unknown') return { ...r, marks: [], unread: null };
  const { x, tries, branch, base } = r.from;
  const got = x.kind === 'conflict' ? reads.cleanMerge(x) : reads.baseRed({ head: x.head, checks: sentFor(x), base, at: x.at });
  const cause = x.kind === 'conflict' ? CLEAN : base === branch ? BASE_RED.main : BASE_RED.feature;
  return { ...r, marks: [...(got.hit ? [cause] : []), ...(isRepeat(x, tries) ? [REPEAT] : [])], unread: got.unread ?? null };
}

// ---- what the terminal shows ---------------------------------------------------------------------
const cost = (rs) => sum(rs.map((r) => r.total));
const dollarsCell = (r) => (!r.started ? 'not started' : `${usd(r.total)}${r.lost ? ` (${r.lost} not recorded)` : ''}`);

function replayLines({ rows, from, to, days, undated, unread }) {
  const hits = rows.filter((r) => r.marks.length), unknown = rows.filter((r) => r.cause === 'unknown'), unseen = rows.filter((r) => r.unread && !r.marks.length);
  const out = [`Candidate avoidable fix tries, ${from} to ${to} (UTC): ${hits.length} of ${plural(rows.length, 'CI and conflict try', 'CI and conflict tries')}`,
    'A candidate is a possible saving, not proof: a clean replay does not show the fix would have been right.'];
  if (unread.length) out.push(`Could not read, so left out: ${unread.join(', ')}`);
  if (undated) out.push(`Left out, with no readable time: ${plural(undated, 'try', 'tries')}`);
  if (hits.length) {
    out.push('', ...columns(['Repo', 'Ticket', 'Try', 'Kind', 'At', 'Head', 'Candidate', 'Dollars'],
      hits.map((r) => [r.repo, r.ticket, r.try ?? '-', r.kind, r.at, r.head.slice(0, 12), r.marks.join(', also '), dollarsCell(r)]))); // cut-ok: a sha
  }
  const line = (name, rs) => [name, ...CAUSES.map((c) => usd(cost(rs.filter((r) => r.marks[0] === c)) / days)), usd(cost(rs) / days)];
  out.push('', `Candidate savings in dollars a day, over ${plural(days, 'day')}, by cause and repo (a try counts once, under its first cause):`, '',
    ...columns(['Repo', ...CAUSES, 'All causes'], [...[...new Set(hits.map((r) => r.repo))].map((repo) => line(repo, hits.filter((r) => r.repo === repo))), line('All repos', hits)]));
  const tries = (rs) => `${plural(rs.length, 'try', 'tries')}, ${usd(cost(rs))}`;
  out.push('', 'Not marked, and in no figure above:', `  unknown, a field missing from its record: ${tries(unknown)}`, `  not readable: ${tries(unseen)}`,
    ...[...new Set(unseen.map((r) => r.unread))].sort().map((why) => `    ${why}: ${unseen.filter((r) => r.unread === why).map((r) => `${r.repo} ${r.ticket} at ${r.at}`).join(', ')}`));
  return out;
}

// The inventory's tries over `days` days, marked. `o` is runInventory's own (its repos, ledger entries, clock
// and PR reads), `gh` runs gh as base-reads.mjs takes it, and `rootOf` gives a repo's checkout.
// -> { rows: [an inventory row with `marks` and `unread`], text }
export function runReplay({ days }, { gh = GH, rootOf = (slug) => repoDirs(slug).root, ...o } = {}) {
  const { inventory: v, unread } = runInventory({ days }, o), kept = memo();
  const rows = v.rows.filter((r) => r.from).map((r) => marked(r, kept(r.repo, () => repoReads({ root: rootOf(r.repo), repo: r.from.gh, gh }))));
  return { rows, text: `${replayLines({ rows, from: v.from, to: v.to, days, undated: v.undated, unread }).join('\n')}\n` };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  try {
    process.stdout.write(runReplay(parseArgs(process.argv.slice(2), 'fix-try-replay.mjs')).text);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
