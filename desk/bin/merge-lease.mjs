#!/usr/bin/env node
// The merge driver's hold around one merge: the merge lease for the repo and base (leases.mjs, the
// `merge` kind), with the ticket ledger read inside it, so two desk paths never both read "not merged
// yet" and both act on one PR. The lease is held only for one check, merge and record, never for the
// driver's life, and with the kind on the driver bounds the merge call (desk_timeout) so the hold is too.
//
//   merge-lease.mjs take <PR> <head sha> --repo <owner/name> --base <base> --by <merger> (--pid <owner pid> | --owner claude)
//                        [--ttl <seconds>] [--wait <seconds>]
//       takes the lease for --ttl (default 120: the driver passes its merge bound plus the claim's and
//       the records' margin) and waits for it up to --wait (default twice the TTL). Prints one JSON line: { lease, owner, mode, unreadable, lines }. `lease` is the lease id to release
//       after the record (null where none was taken; release it with leases.mjs release <lease> --pid <owner>),
//       `owner` the pid that owns it (--owner claude: the nearest Claude Code session above the caller, so
//       a session's lease outlives the command that took it), `unreadable` whether the lease store could
//       not be read, `lines` what to log. While it waits, says on stderr who holds the lease. The ledger
//       is that of the queue $DESK_QUEUE names, else desk-env's queue for this repo.
//       Exit 0 merge, 3 the ledger already records a merge or an armed auto-merge at this head, or a run's
//       claim (run-claims.mjs) still holds the PR or its head, 4 the lease store, the claims or the ledger
//       are unreadable with the kind on, 75 gave up waiting, 2 usage.
//
// By the kind's mode (desk-env lease mode merge):
//   off     nothing is taken and neither the claims nor the ledger is read: the merge goes as before.
//   shadow  the lease is taken as shadow takes any; a ledger record that on would refuse is logged to
//           the lease log as a would-refuse naming the earlier path, a claim that on would refuse is said,
//           and the merge goes. A store that cannot be read lets the merge go without the lease.
//   on      a claim or a ledger record refuses the merge; a store, claims or ledger that cannot be read
//           refuse it too, because a double merge cannot be undone.
// The ledger is read only with the ledger lever on (desk-env levers ledger).
//
//   merge-lease.mjs prod <class> --repo <owner/name> --by <who> --approved [--ttl <seconds>] [--wait <seconds>] -- <command> [args…]
//       runs one production action (a standing.mjs production class: prod-deploy, prod-migration) holding
//       the prod lease for the repo (leases.mjs, the `prod` kind), always on whatever the machine profile
//       says, renewed every half TTL (default 600) while it runs and released when it ends. Config §3
//       standing-<class> of the repo --repo names (its own config, not this checkout's; none refuses)
//       must be `ask` (unset is ask), and --approved says the person approved this run:
//       `no`, a refused `yes`, no --approved, or an autopilot worker (DESK_AUTOPILOT_WORKER=1) runs nothing.
//       Exit: the command's own code; 3 refused or the lease held (after --wait, default 0); 4 the lease
//       store unreadable; 2 usage.
import { existsSync, realpathSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EXIT_GAVE_UP, EXIT_OK, EXIT_REFUSED, EXIT_UNREADABLE, EXIT_USAGE, LeaseStoreError, LeaseUsageError, RESET_COMMAND, acquire, kindMode, leaseDir, logEvent, ownerClaude, release, renew } from './leases.mjs';
import { sameHead } from './merge-log.mjs';
import { ClaimStoreError, claimOn, tokenOf } from './run-claims.mjs';
import { PROD_CLASSES } from './standing.mjs';
import { fold } from './ticket-ledger.mjs';
import { ledgerOn, ledgerTarget } from './queue-ledger.mjs';

// The lease's TTL where --ttl is not given. A holder that hangs lapses at twice its TTL, so the
// default wait, twice the TTL, outlasts it.
const HOLD_S = 120;

export const mergeKey = (repo, base) => `${repo}@${base}`;

// The ledger's record of PR `pr` merged or armed for auto-merge at head `sha`, from folded state
// `state`: { event: 'merged' | 'armed', by, key, head_sha }, or null.
function ledgerRecord(state, pr, sha) {
  for (const t of Object.values(state?.tickets ?? {})) {
    if (t.merge && Number(t.merge.pr) === Number(pr) && sameHead(t.merge.head_sha, sha)) return { event: 'merged', by: t.merge.by, key: t.key, head_sha: t.merge.head_sha };
    if (t.automerge && Number(t.automerge.pr) === Number(pr) && sameHead(t.automerge.head_sha, sha)) return { event: 'armed', by: t.automerge.by, key: t.key, head_sha: t.automerge.head_sha };
  }
  return null;
}
const recordText = (r) => `the ticket ledger records it ${r.event === 'merged' ? 'merged' : 'armed for auto-merge'} by ${r.by} at ${String(r.head_sha).slice(0, 9)}${r.key ? ` (${r.key})` : ''}`;

// One hold's start: the lease, then inside it the check that no run's claim still holds the PR's branch
// (run-claims.mjs claimOn), and the ledger check. `env` is desk-env's exports; `ledger` whether the ledger
// lever is on; `readLedger()` the folded ledger; `branch` the PR's, where the caller knows it. -> { code,
// lease, mode, unreadable, lines }; a refused or failed take has released any lease it took.
export function take({ pr, sha, repo, base, branch = null, by, pid, ttl, wait, env, dir = leaseDir(), ledger, readLedger, onWait }) {
  const key = mergeKey(repo, base);
  const { mode } = kindMode('merge', env);
  let unreadable = false;
  const out = (code, lease, lines) => ({ code, lease, mode, unreadable, lines });
  if (mode === 'off') return out(EXIT_OK, null, []);
  const lines = [];
  let lease = null;
  try {
    const r = acquire({ kind: 'merge', key, units: 1, ttl, label: `${by} #${pr}`, pid, wait }, { env, dir, onWait });
    // Busy with no wait is a give-up, not a refusal: 3 is the ledger's, which the driver backs off on.
    if (r.code !== EXIT_OK) return out(r.code === EXIT_REFUSED ? EXIT_GAVE_UP : r.code, null, [`the merge lease for ${key}: ${r.why}`]);
    lease = r.lease?.id ?? null;
    if (r.why) lines.push(`the merge lease for ${key}: ${r.why}`);
  } catch (e) {
    if (!(e instanceof LeaseStoreError)) throw e;
    unreadable = true;
    if (mode === 'on') return out(EXIT_UNREADABLE, null, [`merges wait for the lease store: ${e.message}; a person moves it aside with ${RESET_COMMAND}`]);
    lines.push(`leases were unreadable (${e.message}): merging without the merge lease`);
  }
  const free = () => { try { if (lease) release(lease, pid, { env, dir }); } catch { /* it lapses at its TTL */ } };
  let writer = null;
  try { writer = claimOn({ repo, pr, sha, branch }, { dir }); } catch (e) {
    if (!(e instanceof ClaimStoreError)) throw e;
    if (mode === 'on') { free(); return out(EXIT_UNREADABLE, null, [...lines, `${e.message}: not merging`]); }
    lines.push(`${e.message}: merging as before`);
  }
  if (writer) {
    const why = `claim ${tokenOf(writer)} (${writer.ticket} ${writer.activity}, ${writer.state}) still holds ${writer.branch}`;
    if (mode === 'on') { free(); return out(EXIT_REFUSED, null, [...lines, `NOT merged: ${why}`]); }
    lines.push(`shadow: ${why}, which on would refuse; merging as before`);
  }
  if (!ledger) return out(EXIT_OK, lease, [...lines, 'the ledger lever is off: no ledger check']);
  let rec;
  try { rec = ledgerRecord(readLedger(), pr, sha); } catch (e) {
    if (mode === 'on') { free(); return out(EXIT_UNREADABLE, null, [...lines, `the ticket ledger could not be read (${e.message}): not merging`]); }
    return out(EXIT_OK, lease, [...lines, `the ticket ledger could not be read (${e.message}): merging as before`]);
  }
  if (!rec) return out(EXIT_OK, lease, lines);
  if (mode === 'on') { free(); return out(EXIT_REFUSED, null, [...lines, `NOT merged: ${recordText(rec)}`]); }
  const why = recordText(rec);
  logEvent({ event: 'would-refuse', kind: 'merge', key, units: 1, owner: { pid }, label: `${by} #${pr}`, holders: [{ label: rec.by, ledger: rec.event }], why }, { dir });
  return out(EXIT_OK, lease, [...lines, `shadow: ${why}, which on would refuse; merging as before`]);
}

// A production action's start: whether it may run, then the prod lease, always on.
// `answer` is the class's standing answer (desk-env standingAnswer). -> { code, lease, why }.
const PROD_TTL_S = 600;
export function prodTake({ cls, answer, approved, worker, repo, by, pid, ttl, wait, env, dir = leaseDir() }) {
  if (!PROD_CLASSES.includes(cls)) throw new LeaseUsageError(`prod takes a production class (${PROD_CLASSES.join(', ')}), not "${cls ?? ''}"`);
  if (worker) return { code: EXIT_REFUSED, lease: null, why: 'an autopilot worker never runs a production action: a person runs it' };
  if (answer.answer !== 'ask') return { code: EXIT_REFUSED, lease: null, why: `${answer.why}, so no ${cls} runs` };
  if (!approved) return { code: EXIT_REFUSED, lease: null, why: `${answer.why}: pass --approved once the person has approved this ${cls}` };
  const r = acquire({ kind: 'prod', key: repo, units: 1, ttl, label: `${by} ${cls}`, pid, wait }, { env, dir, mode: 'on' });
  return { code: r.code, lease: r.lease?.id ?? null, why: r.why ?? `holding the prod lease for ${repo}` };
}

// The class's standing answer for the repo --repo names (`owner/name`), from that repo's own config,
// never the config of the checkout the command runs in. A repo with no desk config answers no.
// `env` is desk-env's exports; `root` its config root. -> as desk-env standingAnswer.
export function prodAnswer(cls, repo, env, root = env.deskConfigRoot()) {
  const slug = env.slugOf(String(repo));
  const path = join(root, 'repos', slug, 'config.md');
  if (!existsSync(path)) return { answer: 'no', by: 'missing', why: `${repo} has no desk config (${path})` };
  return env.repoStandingAnswer(slug, cls, root);
}

const USAGE = 'usage: merge-lease.mjs take <PR> <head sha> --repo <owner/name> --base <base> --by <merger> (--pid <owner pid> | --owner claude) [--ttl <seconds>] [--wait <seconds>]\n'
  + '       merge-lease.mjs prod <class> --repo <owner/name> --by <who> --approved [--ttl <seconds>] [--wait <seconds>] -- <command> [args…]';

// prod: the command runs only once the lease is held, and the lease is released however it ends.
async function prodCli(rest) {
  const dash = rest.indexOf('--');
  if (dash < 0 || dash === rest.length - 1) throw new LeaseUsageError('prod takes the command to run after --');
  const cmd = rest.slice(dash + 1);
  let pos, opt;
  try { ({ positionals: pos, values: opt } = parseArgs({ args: rest.slice(0, dash), options: { ...OPTIONS, approved: { type: 'boolean' } }, allowPositionals: true, strict: true })); } // cut-ok: a list of arguments
  catch (e) { throw new LeaseUsageError(e.message); }
  if (pos.length !== 1) throw new LeaseUsageError('prod takes one production class');
  for (const f of ['repo', 'by']) if (!opt[f]) throw new LeaseUsageError(`prod needs --${f}`);
  const ttl = opt.ttl == null ? PROD_TTL_S : whole(opt.ttl, '--ttl');
  if (!ttl) throw new LeaseUsageError('--ttl is 1 second or more');
  const env = await import('./desk-env.mjs');
  const pid = process.pid;
  let r;
  try {
    r = prodTake({ cls: pos[0], answer: prodAnswer(pos[0], opt.repo, env), approved: !!opt.approved, worker: process.env.DESK_AUTOPILOT_WORKER === '1',
      repo: opt.repo, by: opt.by, pid, ttl, wait: opt.wait == null ? 0 : whole(opt.wait, '--wait'), env });
  } catch (e) {
    if (e instanceof LeaseStoreError) { console.error(`merge-lease: the lease store could not be read (${e.message}): no production action runs without the prod lease; a person moves it aside with ${RESET_COMMAND}`); return EXIT_UNREADABLE; }
    throw e;
  }
  if (r.code !== EXIT_OK || !r.lease) { console.error(`merge-lease: NOT run: ${r.why}`); return r.code === EXIT_OK ? EXIT_REFUSED : r.code; }
  console.error(`merge-lease: ${pos[0]} runs holding the prod lease for ${opt.repo} (${r.lease})`);
  const req = { kind: 'prod', key: opt.repo, units: 1, ttl, label: `${opt.by} ${pos[0]}`, pid };
  // A renewal that fails is said each time: the action is never cut off mid-way, but whoever watches it knows
  // the lease may lapse under it.
  const keep = setInterval(() => {
    let why = null;
    try { const k = renew(r.lease, req, { env }); if (k?.code != null && k.code !== EXIT_OK) why = k.why ?? `exit ${k.code}`; } catch (e) { why = e.message; }
    if (why) console.error(`merge-lease: the prod lease ${r.lease} was not renewed (${why}); it lapses at its TTL while ${pos[0]} still runs`);
  }, (ttl * 1000) / 2);
  // The lease's owner is this process, so a stop sent to it reaches the action too: the lease is never
  // released, nor swept as its owner gone, while the action runs on.
  const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  const code = await new Promise((done) => {
    // Its own process group, so a stop reaches every process the action started, not only a wrapper shell.
    const child = spawn(cmd[0], cmd.slice(1), { stdio: 'inherit', detached: true });
    for (const s of SIGNALS) process.on(s, () => { try { process.kill(-child.pid, s); } catch { /* already gone */ } });
    child.on('error', (e) => { console.error(`merge-lease: ${cmd[0]} could not start: ${e.message}`); done(127); });
    child.on('exit', (c, sig) => done(c ?? (sig ? 128 : 1)));
  });
  for (const s of SIGNALS) process.removeAllListeners(s);
  clearInterval(keep);
  try { release(r.lease, pid, { env }); } catch { /* it lapses at its TTL */ }
  return code;
}
const OPTIONS = Object.fromEntries(['repo', 'base', 'by', 'pid', 'owner', 'ttl', 'wait'].map((k) => [k, { type: 'string' }]));

const whole = (v, what) => { if (!/^\d+$/.test(String(v ?? ''))) throw new LeaseUsageError(`${what} is a whole number, not "${v ?? ''}"`); return Number(v); };

// The lease's owner: --pid, or with --owner claude the Claude Code session above the caller.
function ownerPid(opt, env) {
  if (opt.pid != null && opt.owner != null) throw new LeaseUsageError('name one owner, not --pid and --owner');
  return opt.owner == null ? whole(opt.pid, '--pid') : ownerClaude(opt.owner, env);
}

// The folded ledger of the queue $DESK_QUEUE names, else this repo's queue as desk-env finds it.
export const repoLedger = (env) => () => fold(ledgerTarget(env.queueFile()).repoDir);

async function cli(argv) {
  const [sub, ...rest] = argv;
  try {
    if (sub === 'prod') return await prodCli(rest);
    if (sub !== 'take') throw new LeaseUsageError(sub ? `unknown command "${sub}"` : 'which command?');
    let pos, opt;
    try { ({ positionals: pos, values: opt } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true, strict: true })); }
    catch (e) { throw new LeaseUsageError(e.message); }
    if (pos.length !== 2) throw new LeaseUsageError('take takes a PR number and its head SHA');
    for (const f of ['repo', 'base', 'by']) if (!opt[f]) throw new LeaseUsageError(`take needs --${f}`);
    const pr = whole(pos[0], 'the PR');
    const ttl = opt.ttl == null ? HOLD_S : whole(opt.ttl, '--ttl');
    if (!ttl) throw new LeaseUsageError('--ttl is 1 second or more');
    const env = await import('./desk-env.mjs');
    const pid = ownerPid(opt, env);
    const key = mergeKey(opt.repo, opt.base);
    const onWait = (why) => console.error(`${new Date().toISOString().slice(11, 19)}Z #${pr} waiting for the merge lease on ${key}: ${why}`);
    const r = take({ pr, sha: pos[1], repo: opt.repo, base: opt.base, by: opt.by, pid, ttl,
      wait: opt.wait == null ? 2 * ttl : whole(opt.wait, '--wait'), env, ledger: ledgerOn(), onWait, readLedger: repoLedger(env) });
    // One log line each: a JSON parse error's message spans lines.
    const lines = r.lines.map((l) => l.replace(/\s*\n\s*/g, ' '));
    console.log(JSON.stringify({ lease: r.lease, owner: pid, mode: r.mode, unreadable: r.unreadable, lines }));
    return r.code;
  } catch (e) {
    if (e instanceof LeaseUsageError) { console.error(`merge-lease: ${e.message}`); console.error(USAGE); return EXIT_USAGE; }
    throw e;
  }
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) process.exit(await cli(process.argv.slice(2)));
