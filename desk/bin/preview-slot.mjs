// The preview-build slot a pass, or a process it starts, takes before a push of `branch` (desk-env
// previewSlotArgs), labelled with the branch's open PR as `openPr(branch)` reads it, or the branch
// before one exists (desk-env previewLabel), as push-retry.mjs and rerun.sh label it, by default
// waiting for none: a pass never blocks on a build. -> { wait } naming why the push waits, else
// { id, renewed, expires } of the lease taken (`renewed`: the PR's unit was already held, for a build
// that may still run), or {} where there is nothing to take (a dry run, no §4 Vercel team, the lease
// kind off), or { failed: <leases.mjs exit> } where it could not ask (a lease store it cannot read,
// where leases.mjs says to go on without it). A push that
// fails starts no build, so freePreviewSlot gives back a unit it placed, unless another taker renewed
// it since, and keeps one it only renewed.
import { realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { leaseCli, kindMode } from './leases.mjs';

// What leases.mjs reads of the machine's config, for every lease call desk makes.
export const LEASE_ENV = { machineValue: E.machineValue, testLockSlots: E.testLockSlots, lightLockSlots: E.lightLockSlots, psRows: E.psRows };
const leaseQuiet = (args) => leaseCli(args, { env: LEASE_ENV, out: () => {}, err: () => {} });

// Whether a push takes a preview-build unit at all: a §4 Vercel team, and the lease kind not off.
// Off, nothing is taken, so nothing (not even the label's PR) is looked up.
const previewOn = () => !!E.previewSlotArgs('', 0) && kindMode('preview-build', LEASE_ENV).mode !== 'off';

// The PR GitHub has open from `branch`, as its number, or null: the one lookup every preview-build
// label comes from (the pass, the base gate, push-retry.mjs and merge-driver.sh through the CLI
// below), so a branch's builds share one unit. The pass reads a worker's draft PR with it too. `run(cmd, args)` -> what the command printed, or null where it failed; the
// pass passes its own, which records the read.
const ghRun = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
export function branchOpenPr(repo, branch, run = ghRun) {
  const n = String(run('gh', ['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'number', '-q', '.[0].number']) ?? '').trim();
  return /^\d+$/.test(n) ? n : null;
}
export const openPrLookup = (repo, run = ghRun) => (branch) => branchOpenPr(repo, branch, run);

// The ownerless preview-build units of the §4 Vercel team.
const teamUnits = () => {
  const team = E.previewTeam();
  return team ? leases().filter((l) => l.kind === 'preview-build' && l.key === team && l.owner === null) : [];
};
// A unit `branch`'s builds already hold, under its open PR's label or the branch's own (one taken before
// the PR opened): reclaimed as it stands, not counted as another holder. -> { id, renewed, expires } or null.
function heldUnit(repo, branch, pr) {
  const labels = [...(pr ? [E.previewLabel(repo, { pr })] : []), E.previewLabel(repo, { branch })];
  const units = teamUnits();
  const held = labels.map((label) => units.find((l) => l.label === label)).find(Boolean);
  return held ? { id: held.id, renewed: true, expires: held.expires } : null;
}

// A PR's state as gh reports it (OPEN, CLOSED or MERGED), or null unread.
export const prStateLookup = (run = ghRun) => (repo, n) => String(run('gh', ['pr', 'view', String(n), '--repo', repo, '--json', 'state', '--jq', '.state']) ?? '').trim() || null;
// The same for a caller that asks every pass: the PR's state as `kept(repo, n)` has it from an earlier read
// (null where that throws), and `live(repo, n)` (prStateLookup) only where that says it closed, since its
// unit is released on the answer and a closed PR may have been reopened. A merged one stays merged.
export const keptStateLookup = (kept, live) => (repo, n) => {
  let s = null;
  try { s = kept(repo, n) ?? null; } catch { /* unread: its unit stays */ }
  return s === 'CLOSED' ? live(repo, n) : s;
};
// The ownerless units whose label names a PR (`<repo>#<n>`) that is no longer open, released: the PR
// merged or closed, so nothing waits on its preview build, and its unit is not counted as a holder.
// `prState(repo, n)` -> the PR's state (prStateLookup, keptStateLookup); only
// CLOSED and MERGED release, and an unread state or a branch's label keeps its unit. Released only where
// the unit was not renewed since it was read (--if-expires). -> how many were released.
export function reclaimClosedUnits({ prState = prStateLookup(),units = teamUnits() } = {}) {
  let freed = 0;
  for (const l of units) {
    const m = /^(.+)#(\d+)$/.exec(String(l.label ?? ''));
    if (!m || !['CLOSED', 'MERGED'].includes(prState(m[1], m[2]))) continue;
    leaseQuiet(['release', l.id, '--if-expires', l.expires]);
    freed += 1;
  }
  return freed;
}

// `wait`: the seconds to wait for a build in flight, for a caller in the background that may (the
// base gate); 0 otherwise. `front`: the caller has waited past its bound, so a refusal claims the next
// free unit (leases.mjs --front). `reclaim`: a unit the branch already holds under its other label is
// taken as it stands, and on a refusal the units of PRs no longer open are released and the take tried
// once more (reclaimClosedUnits).
// `prState`: how that reads a PR's state (prStateLookup), for a caller that keeps its own PR reads.
export function takePreviewSlot(branch, { repo, openPr = () => null, dry = false, wait = 0, front = false, reclaim = false, prState = prStateLookup() }) {
  if (dry || !previewOn()) return {};
  const raw = openPr(branch);
  const pr = /^\d+$/.test(String(raw ?? '')) ? String(raw) : null;
  const own = reclaim ? heldUnit(repo, branch, pr) : null;
  if (own) return own;
  const args = [...E.previewSlotArgs(E.previewLabel(repo, { pr, branch }), wait), ...(front ? ['--front'] : [])];
  const take = () => {
    const said = [];
    return { said, code: leaseCli(args, { env: LEASE_ENV, out: (s) => said.push(s), err: (s) => said.push(s) }) };
  };
  let { said, code } = take();
  if ((code === 3 || code === 75) && reclaim && reclaimClosedUnits({ prState }) > 0) ({ said, code } = take());
  if (code === 3 || code === 75) return { wait: `waits on the preview build for ${args[2]}: ${String(said.at(-1) ?? 'refused').replace(/^refused: /, '').split('\n')[0]}` };
  if (code !== 0) return { failed: code };
  const id = said.find((l) => /^L-\w+$/.test(l));
  const expires = id ? leases().find((l) => l.id === id)?.expires : undefined;
  return { id, renewed: said.some((l) => /^renewed /.test(l)), expires };
}

const leases = () => {
  const listed = [];
  leaseCli(['list', '--json'], { env: LEASE_ENV, out: (s) => listed.push(s), err: () => {} });
  return listed.flatMap((l) => l.split('\n')).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
};

export function freePreviewSlot(slot) {
  if (slot?.id && !slot.renewed) leaseQuiet(['release', slot.id, ...(slot.expires ? ['--if-expires', slot.expires] : [])]);
}

// A push that went through renews its slot from now, for its build: the push itself may have taken
// minutes. `pr`, once the pass has opened the PR, puts its number on a unit taken for the branch.
export function keepPreviewSlot(slot, { repo, pr = null }) {
  const team = slot?.id && E.previewTeam();
  if (team) leaseQuiet(['renew', slot.id, 'preview-build', team, '--ttl', String(E.PREVIEW_TTL_S), '--no-owner', ...(pr != null ? ['--label', E.previewLabel(repo, { pr })] : [])]);
}

// The `slot` a base sync of `base` takes (base-sync.mjs syncBase): one unit for the push and the
// build it starts. It reclaims (takePreviewSlot `reclaim`), and `opts.front` claims the next free unit.
export const baseSyncSlot = (base, opts) => ({
  take: () => takePreviewSlot(base, { ...opts, reclaim: true }),
  give: freePreviewSlot,
  keep: (unit) => keepPreviewSlot(unit, opts),
});

// For a shell caller, merge-driver.sh before it merges a PR into a batch base: the base's unit, labelled
// as the base sync's is, `<repo>#<pr>` with the base's PR open (branchOpenPr, looked up only where a
// unit is taken), else `<repo>@<branch>`. A unit already held under either label (a build of the base in
// flight, `@<branch>` where it started before the PR opened) is joined as it stands, not renewed, so a
// merge that is refused leaves that build's expiry where it was; keep renews it, under the PR's label.
//   take <repo> <branch>        prints the slot as JSON, with the `pr` its label names; exit 0 to go
//                               ahead, 3 to wait for a later loop, or leases.mjs's exit where it could
//                               not ask
//   free '<slot json>'          gives back a unit taken for a step that started no build
//   keep '<slot json>' <repo>   renews one taken for a step that started a build, for that build, under
//                               the label of the slot's `pr`
const slotOf = (s) => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch { return null; } };
const usage = () => { console.error("usage: preview-slot.mjs take <repo> <branch> | free '<slot json>' | keep '<slot json>' <repo>"); return 2; };
export const SUBCOMMANDS = {
  take(repo, branch) {
    if (!repo || !branch) return usage();
    if (!previewOn()) { console.log('{}'); return 0; }
    const pr = branchOpenPr(repo, branch);
    const taken = heldUnit(repo, branch, pr) ?? takePreviewSlot(branch, { repo, openPr: () => pr });
    console.log(JSON.stringify(taken.id && pr ? { ...taken, pr } : taken));
    return taken.wait ? 3 : taken.failed ?? 0;
  },
  free(json) {
    const slot = slotOf(json);
    if (!slot) return usage();
    freePreviewSlot(slot);
    return 0;
  },
  keep(json, repo) {
    const slot = slotOf(json);
    if (!slot || !repo) return usage();
    keepPreviewSlot(slot, { repo, pr: /^\d+$/.test(String(slot.pr ?? '')) ? String(slot.pr) : null });
    return 0;
  },
};

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  const [cmd, ...args] = process.argv.slice(2);
  process.exit((Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(...args));
}
