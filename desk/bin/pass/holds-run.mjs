// What the held tickets and releases section does to start a blind audit or a shadow review, and to
// read the merge commit an audit reviews. Each takes the pass context (pass/ctx.mjs) first and reads
// the pass's state from it at the call, by its pass.mjs name (MAIN, STATE and BIN as its main, state
// and bin).
import { memLeases } from '../mem-lease.mjs';
import {
  LANDED_FORMAT,
  landedOf,
  mergeMethodOf,
} from '../merge-landed.mjs';
import { launchAttempt } from '../model-router-evidence.mjs';
import { ROUTE_HELD, heldStart } from './route-holds-run.mjs';
import {
  limitPreflight,
  preflight,
  preflightNote,
  reviewOf,
  reviewPick,
  reviewVars,
} from './start-login.mjs';
import {
  existsSync,
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// A sample of each quality-risk trial's merged PRs is reviewed again, blind, one at a time per repo:
// as worker audit.<TICKET> in a worktree detached at the merge commit, with every lever off.
// `what` names the review in the spawn line; `fetch`, a refspec fetched where `sha` is not here (a PR's head).
export async function spawnAudit(ctx, { key, item, sha, model, task, brief, what = `blind audit of PR #${item.pr} at ${sha.slice(0, 12)}`, fetch = null }) {
  const { E, main: MAIN, state: STATE, shOut, sh, logPreflight } = ctx;
  // On its own fixed model: never on a Go-coding repo's subscription model and key (reviewPick).
  const first = reviewPick(ctx);
  if (!first) return { wait: 'no login', why: 'this repo has no signed-in login to start on' };
  const wt = join(ctx.WORKTREES, key);
  if (!existsSync(wt)) {
    if (!shOut('git', ['-C', MAIN, 'cat-file', '-e', `${sha}^{commit}`]).ok) sh('git', ['-C', MAIN, 'fetch', '-q', 'origin', ...(fetch ? [fetch] : [])], { tolerant: true });
    const add = shOut('git', ['-C', MAIN, 'worktree', 'add', '--detach', wt, sha]);
    if (!add.ok) return { error: `git worktree add at ${sha.slice(0, 12)} failed: ${add.out.split('\n').pop()}` };
  }
  const baseEnv = { AUTOPILOT_BRANCH: '', AUTOPILOT_DATABASE: 'none', AUTOPILOT_MODEL: model === 'default' ? '' : model };
  // Its own briefing, with no sibling notes or triage: nothing in it may name the lever or the arm.
  mkdirSync(join(STATE, 'briefings'), { recursive: true });
  const briefPath = join(STATE, 'briefings', `${key}.md`);
  writeFileSync(briefPath, brief);
  // Its route evidence, as the spawn loop records a start's (model-router-evidence.mjs).
  const launch = launchAttempt(STATE, { key }, { kind: 'fresh', path: 'hold_release', configured: baseEnv.AUTOPILOT_MODEL, drawn: baseEnv.AUTOPILOT_MODEL, on: !ctx.dry });
  // On the login new work starts on: refused at the usage limit, it holds the batch as a ticket's start
  // does (limitPreflight), and the audit waits untried, naming the login that holds it.
  let checkedEnv;
  const limited = limitPreflight(ctx, key, first, (vars) => {
    checkedEnv = { ...baseEnv, ...reviewVars(vars) };
    return preflight(ctx, key, wt, checkedEnv);
  }, baseEnv.AUTOPILOT_MODEL);
  const { pre, wait } = limited;
  const pick = reviewOf(ctx, limited.pick);
  const workerEnv = { ...baseEnv, ...pick.vars, AUTOPILOT_MODEL: checkedEnv?.AUTOPILOT_MODEL };
  const ended = (outcome, session = null) => launch.end(outcome, { preflight: workerEnv.AUTOPILOT_MODEL, pre, pick, session, reservation: memLeases.get(key) });
  const preflight_usd = pre.cost.skipped ? null : pre.cost.usd;
  if (wait) { ended('usage_limit'); return { wait: limited.route ? 'route' : 'window_tight', why: wait, preflight_usd }; }
  // Its route held (route-holds-run.mjs), it waits untried, here and at its spawn.
  if (pre.failure && await heldStart(ctx, key, pre.failure, workerEnv, { on: pick })) { ended('preflight_failed'); logPreflight(key, pre.cost); return { wait: 'route', why: ROUTE_HELD, preflight_usd }; }
  if (pre.failure && ctx.envOutage(key, { pre })) { ended('preflight_failed'); logPreflight(key, pre.cost); return { wait: 'environment outage', why: 'claude cannot start on this computer (an environment outage)', preflight_usd }; }
  if (pre.failure) { ended('preflight_failed'); logPreflight(key, pre.cost); return { error: `preflight failed — ${pre.failure.split('\n')[0]}`, preflight_usd }; }
  const memWhy = ctx.memHeld(key);
  if (memWhy) { ended('memory_held'); logPreflight(key, pre.cost); return { wait: 'memory', why: memWhy, preflight_usd }; }
  const sid = E.uuid();
  const port = await ctx.freePort(null, key);
  E.rotateRound(key);
  logPreflight(key, pre.cost);
  const spawned = shOut('bash', [join(ctx.bin, 'spawn-worker.sh'), key, wt, sid, briefPath], {
    cwd: MAIN,
    env: { ...process.env, ...workerEnv, AUTOPILOT_PORT: String(port), AUTOPILOT_TASK: task, AUTOPILOT_ATTEMPT: launch.attempt },
  });
  const refused = ctx.spawnRefusal(spawned.out);
  ended(refused ? 'spawn_refused' : 'spawned', sid);
  if (refused && await heldStart(ctx, key, refused, workerEnv, { on: pick })) return { wait: 'route', why: ROUTE_HELD, preflight_usd };
  if (refused) return { error: refused, preflight_usd };
  ctx.leaseToWorker(key, port, spawned.out);
  // It takes a slot, as a ticket worker does, so a promotion check try later this pass counts it.
  ctx.attempts += 1;
  ctx.report.spawned.push(`${key} port=${port} model=${model}${pick.line} (${what}); ${preflightNote(pre.cost)}`);
  return { session: sid, worktree: wt, state: STATE, preflight_usd };
}
// The PR's merge commit, how many commits it had, and how it merged (merge-landed.mjs), so a rebase
// merge is audited whole and a squash in a rebase repo is not.
export function auditMergeCommit(ctx, item) {
  const { main: MAIN, shOut, sh } = ctx;
  const quiet = { tolerant: true, stdio: ['ignore', 'pipe', 'ignore'] };
  const raw = sh('gh', ['pr', 'view', String(item.pr), '--repo', ctx.GH_REPO, '--json', 'mergeCommit,commits'], quiet);
  let pr = null;
  try { pr = JSON.parse(raw); } catch { return null; }
  const sha = pr?.mergeCommit?.oid;
  if (!sha) return null;
  const commits = pr.commits ?? [];
  if (!shOut('git', ['-C', MAIN, 'cat-file', '-e', `${sha}^{commit}`]).ok) sh('git', ['-C', MAIN, 'fetch', '-q', 'origin'], quiet);
  const landed = landedOf(sh('git', ['-C', MAIN, 'log', '--first-parent', `-n${Math.max(1, commits.length)}`, `--format=${LANDED_FORMAT}`, sha], quiet));
  return { sha, commits: commits.length, method: mergeMethodOf({ landed, commits }) };
}
