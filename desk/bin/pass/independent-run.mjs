// The pass's side of independent-activity.mjs: the facts its rule reads for each ticket a usage limit
// holds, the one run it starts, and what a Stage 4b session is told of the answers. Every fact is a getter,
// so a ticket held for its stage costs no git, process or login read.
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codexCallLogin, reviewHold } from '../codex-login.mjs';
import { codexHome } from '../codex-usage.mjs';
import { isNone, parseCommandItem } from '../config-schema.mjs';
import * as E from '../desk-env.mjs';
import { writeJsonAtomic } from '../dir-lock.mjs';
import { ACTIVITIES, answerAt, briefedAt, decideActivity, frozenHead, refusedAt, runsLog, specFile } from '../independent-activity.mjs';
import { jsonlRows } from '../jsonl-rows.mjs';
import { authorsOf, launchEvidence } from '../model-router-evidence.mjs';
import { sessionOwner } from '../models-owner.mjs';
import { readModels } from '../models-store.mjs';
import { launchKind } from '../pass-decisions.mjs';
import { spawnRecords } from '../phase0-report.mjs';
import { revertFirstMode } from '../revert-first.mjs';
import { claimOn, readClaims, tokenOf } from '../run-claims.mjs';
import { nativeModel } from '../worker-policy.mjs';
import { lastWriterHeld } from '../worker-stop.mjs';
import { toHandoff, toResume } from './shared.mjs';
import { poolWhy } from './start-login.mjs';

const SELF = join(dirname(fileURLToPath(import.meta.url)), '..', 'independent-activity.mjs');
// What one review reserves of each window of its pool, in percent. No call reports what it spent, so all of
// it counts as spent until the pool is next read.
const REVIEW_PERCENT = 5;

const line = (e) => String(e?.message ?? e).split('\n')[0];
// The row's mode: off, shadow or on, and off wherever it is unset or cannot be read.
const mode = () => { try { return revertFirstMode(E.configValue('independent-activity'), 'off'); } catch { return 'off'; } };

// The maker of every model that worked on `t`, by the router's own reading of its starts and by what the
// queue records of Codex: `unknown` for a start whose model was not confirmed.
export function buildersOf(state, t) {
  const records = spawnRecords(state);
  const by = authorsOf(launchEvidence(state, t.key, records), records).map((a) => a ?? 'unknown');
  if (t.codex_built || t.login?.codex || t.checkpoint_from?.login?.codex) by.push('codex');
  return [...new Set(by)];
}

// The Codex subscription the repo's reviews run on, with its pool in this computer's Models snapshot, or why
// no review may start on it. A Claude or OpenCode Go reviewer is never a stand-in, and nothing falls to a
// paid route: a subscription at its limit waits.
//   -> { name, model, owner, revision, pool, debit } | { why }
export function reviewerNow({ pick, owner = sessionOwner().owner, models = readModels, model = null }) {
  if (pick.dead || pick.wait) return { why: pick.dead ?? pick.wait.why };
  if (pick.runner !== 'codex' || !pick.sub) return { why: "the repo's reviews subscription is not a listed Codex one" };
  const { name } = pick.sub;
  if (!model) return { why: `the model Codex login ${name} would review at could not be read` };
  if (!owner) return { why: 'no Models snapshot has one owner on this computer' };
  const m = models(owner);
  if (m.state !== 'current') return { why: `${owner}'s Models snapshot is ${m.state}` };
  const mine = (e) => e.subscription.kind === 'codex' && e.subscription.name === name;
  const routes = m.routes.filter((r) => r.harness === 'codex' && [r.path, r.model.release].includes(model) && r.entitlements.some(mine));
  if (!routes.length) return { why: `the Models snapshot gives Codex login ${name} no route to ${model}` };
  const entitlement = routes.filter((r) => !r.catalogue_held.length).flatMap((r) => r.entitlements).find((e) => mine(e) && !e.held.length);
  if (!entitlement) return { why: `${model} on Codex login ${name} is held: ${[...new Set(routes.flatMap((r) => [...r.catalogue_held, ...r.entitlements.filter(mine).flatMap((e) => e.held)]))].join(', ')}` };
  const pool = m.pools.find((p) => p.id === entitlement.pool_id);
  if (pool.windows.some((w) => w.unit !== 'percent')) return { why: `Codex login ${name}'s pool is not read in percent, so a review's share of it is not known` };
  return { name, model, owner, revision: String(m.rev), pool: pool.id, debit: Object.fromEntries(pool.windows.map((w) => [w.window, REVIEW_PERCENT])) };
}
// reviewerNow's answer for this repo, or why no review may start on its Codex login: what holds any review call
// there (codex-login.mjs reviewHold), or another computer owns the account it spends (start-login.mjs poolWhy).
function reviewer(ctx) {
  try {
    const pick = codexCallLogin({ slug: E.repoSlug() });
    if (pick.runner === 'codex') {
      const why = reviewHold(pick)?.why ?? (pick.sub ? poolWhy(ctx, { codex: { name: pick.sub.name, folder: pick.sub.dir } }) : null);
      if (why) return { why };
    }
    return reviewerNow({ pick, model: E.codexReview().finder.model ?? nativeModel(codexHome(pick.env), process.cwd()) });
  } catch (e) { return { why: line(e) }; }
}

// §4 Pre-push checks, where a snapshot can run them: it holds the tracked files alone, so a repo that installs waits.
function checks() {
  const row = (id) => { const v = E.configValues(id); return v?.length && !isNone(v) ? v : []; };
  try {
    if (row('install-cmd').length) return { why: 'its checks need §4 Install, which a snapshot does not run' };
    const items = row('pre-push-checks').map(parseCommandItem);
    return items.length ? { items } : { why: '§4 Pre-push checks is unset' };
  } catch (e) { return { why: line(e) }; }
}

function grantsNow() {
  const no = (id) => { try { const v = E.permission(id); return v === 'yes' ? null : `config §3 ${id} is "${v}"`; } catch (e) { return line(e); } };
  const workers = no('autopilot-workers');
  return { review: workers ?? no('codex-review'), checks: workers };
}

const once = (fn) => { let v, read = false; return () => { if (!read) { v = fn(); read = true; } return v; }; };
// The facts decideActivity reads of ticket `t`. `of` holds what every ticket of the pass shares.
function factsOf(ctx, t, of) {
  const head = once(() => frozenHead(t.worktree, t.branch));
  const each = (fn) => Object.fromEntries(ACTIVITIES.map((a) => [a, fn(a)]));
  // A fix try handed off partway is still a fix: its next session writes to the branch.
  const start = t.fix && !t.fix.finished ? 'fix' : launchKind({ resume: toResume(t), handoff: toHandoff(t) });
  return {
    mode: of.mode, hold: of.hold,
    ticket: { key: t.key, start, stage: t.handoff_stage ?? null, get built_by() { return buildersOf(ctx.state, t); } },
    get grants() { return of.grants(); },
    get room() { return of.room(); },
    get writer() { return lastWriterHeld(join(ctx.state, 'workers'), t.key, t.session_id ?? null, { bootMs: ctx.bootMs }); },
    get head() { return head(); },
    get claim() {
      try {
        const c = claimOn({ repo: of.repo, sha: head().sha, branch: t.branch }) ?? readClaims().claims.find((x) => x.read_only && x.state !== 'ended');
        return c ? `claim ${tokenOf(c)} (${c.ticket} ${c.activity}, ${c.state}) holds ${c.branch}` : null;
      } catch (e) { return line(e); }
    },
    get answered() { return each((a) => answerAt(ctx.state, t.key, a, head().sha) !== null); },
    get tries() { const runs = jsonlRows(runsLog(ctx.state, t.key)); return each((a) => runs.filter((r) => r.activity === a && r.head === head().sha).length); },
    get refused() { return each((a) => refusedAt(ctx.state, t.key, a, head().sha)); },
    get reviewer() { return of.reviewer(); },
    get commands() { return of.commands(); },
  };
}

const startRun = (ctx, spec) => {
  const file = specFile(ctx.state, spec.key, spec.activity);
  mkdirSync(dirname(file), { recursive: true });
  writeJsonAtomic(file, spec);
  const fd = openSync(join(dirname(file), 'runs.log'), 'a');
  try {
    const child = spawn(process.execPath, [SELF, 'run', file], { cwd: ctx.main, detached: true, stdio: ['ignore', fd, fd], env: process.env });
    child.on('error', () => { /* no claim was taken, so the next pass finds it due again */ });
    child.unref();
  } finally { closeSync(fd); }
};

// One pass's step over `tickets`, those it left waiting: starts the first activity due, or at `shadow` says
// it. `hold` is the usage limit on coding, `full()` whether this computer may start nothing more. `reads` and
// `start` stand in for the logins, config and process in tests. A step that fails says so, and never stops
// the pass. -> the pass's lines
export function independentStep(ctx, { tickets, hold, full, repo, repoDir }, { reads = {}, start = startRun } = {}) {
  const of = { mode: reads.mode?.() ?? mode(), hold, room: once(() => (full() ? 'this computer has no room for it this pass' : null)), repo, repoDir,
    grants: once(reads.grants ?? grantsNow), reviewer: once(reads.reviewer ?? (() => reviewer(ctx))), commands: once(reads.commands ?? checks) };
  if (of.mode === 'off' || !hold) return [];
  try { return startFirst(ctx, tickets, of, start); } catch (e) { return [`independent activity: not run (${line(e)})`]; }
}
function startFirst(ctx, tickets, of, start) {
  const held = [];
  for (const t of tickets) {
    const f = factsOf(ctx, t, of);
    for (const activity of ACTIVITIES) {
      const d = decideActivity(f, activity);
      if (d.state !== 'due') { held.push(d); continue; }
      const what = `${t.key}'s ${activity === 'review' ? `Codex review on ${of.reviewer().name}` : 'pre-push checks'} at ${d.head.slice(0, 9)}, while its coding session waits`;
      if (of.mode === 'shadow') return [`independent activity (shadow): would start ${what}`];
      const { pool = null, debit = {}, owner = null, revision = 'no-model' } = activity === 'review' ? of.reviewer() : {};
      start(ctx, { v: 1, key: t.key, activity, head: d.head, branch: t.branch, worktree: t.worktree, base: `origin/${ctx.DEFAULT_BRANCH}`, repo: of.repo, repo_dir: of.repoDir, state: ctx.state, session: E.uuid(),
        pool, debit, owner, revision, commands: activity === 'checks' ? of.commands().items : [] });
      return [`independent activity: started ${what}`];
    }
  }
  // A ticket at any other stage is the ordinary case, so only those at Stage 4b are named.
  const near = held.filter((d) => !['stage', 'resume', 'fix', 'answered'].includes(d.reason));
  return near.length ? [`independent activity: none started: ${near.map((d) => `${d.key} ${d.activity} (${d.why})`).join('; ')}`] : [];
}

// Why ticket `t`'s Stage 4b session waits, or null: an activity still runs on its branch, and its answer is
// that session's. One whose run is in doubt holds nothing here, as it cannot write.
export function independentWait(t, repo) {
  if (mode() !== 'on') return null;
  try {
    const c = readClaims().claims.find((x) => x.read_only && x.state === 'running' && Date.parse(x.expires_at) > Date.now() && x.repo === String(repo).toLowerCase() && x.branch === t.branch);
    return c ? `its independent ${c.activity} at ${c.head.slice(0, 9)} is still running` : null;
  } catch { return null; }
}

// Handoff briefing `data` for ticket `t` at `stage`, with the answers given at the commit its worktree is at.
// With the row not `on` none is read, so work already answered is reviewed as if it never was.
export function withAnswers(state, t, stage, data) {
  if (stage !== '4b' || mode() !== 'on') return data;
  const { seats, verification } = briefedAt(state, t.key, frozenHead(t.worktree, t.branch).sha);
  return { ...data, seats: [...(data.seats ?? []), ...seats], verification: [...data.verification, ...verification] };
}
