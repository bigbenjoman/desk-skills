// suite: pass undraft effects: what the undraft step does once pass/undraft.mjs has decided, against a fake context
// layer: L1
import { prUnreads } from '../desk/bin/pass/pr-unread.mjs';
import * as UNDRAFT_RUN_MOD from '../desk/bin/pass/undraft-run.mjs';
import { runnerFile } from '../desk/bin/run-lists.mjs';
import { scratch } from './scratch.mjs';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { actCodes, coded } from './act_codes.mjs';

const {
  cancelStuck,
  checkRunnerWait,
  forgetTries,
  markGateHold,
  outageRerunRun,
  readOutageHold,
  rerunBuilt,
  rerunDraft,
  saveUndraft,
  startCheckBuild,
  startEvidence,
  updateBranch,
} = coded(UNDRAFT_RUN_MOD);
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('desk-pass-undraft-run-');
const AT = '2026-12-08T12:00:00.000Z';
const HEAD = 'a'.repeat(40);

// The context pass.mjs builds, as far as pass/undraft-run.mjs reads it: every queue write, command,
// preview-slot move and wait line goes to a list the test reads, and no process starts.
const fakeCtx = ({ dry = false, sh = () => ({ ok: true, out: '' }), perm = 'yes', slot = {}, skip = null, lost = null } = {}) => {
  const log = { q: [], sh: [], slots: [], waits: [], taken: [], wrote: [] };
  const ctx = {
    state: T, dry, bin: '/desk/bin', GH_REPO: 'o/r', PASS_AT: AT, DRIVER_DIR: join(T, 'merge-driver'), OUTAGE_FILE: join(T, 'outage-hold.json'),
    UNREADS: prUnreads(() => null),
    out: [], report: { say: () => {} }, facts: { confirm: (write, n, seen, unread) => { if (lost) unread(lost); return lost ?? skip; }, wrote: (n) => { log.wrote.push(n); } },
    health: { reviewer: { key: 'reviewer-check', why: 'the reviewer cannot be read', kind: 'unread' } },
    E: { classPerm: () => perm, classKey: () => 'standing-ci-rerun' },
    triageRec(key) { try { return JSON.parse(readFileSync(join(this.state, 'triage', `${key}.json`), 'utf8')); } catch { return null; } },
    q: (...args) => { log.q.push(args); return ''; },
    shOut: (cmd, args, opts) => { log.sh.push([cmd, ...args, ...(opts?.env?.RERUN_PERM ? [`RERUN_PERM=${opts.env.RERUN_PERM}`] : [])]); return sh(cmd, args); },
    previewSlot: (tk, branch) => { log.slots.push(['take', branch]); return slot; },
    keepSlot: (s, pr) => { log.slots.push(['keep', pr]); },
    freeSlot: () => { log.slots.push(['free']); },
    sayWait: (cause, line) => { log.waits.push([cause, line]); },
    takenRerun: (what, o) => { log.taken.push([what, o]); },
  };
  return { ctx, log };
};
const ticket = (fields = {}) => ({ key: 'K-1', state: 'done', branch: 'task/K-1', result: { pr: 701 }, ...fields });

// AC5: a green draft's one moved effect is its gate-hold action with on false (pass/undraft.mjs): a hold
// it carried is cleared with one queue write and no command, and with none nothing is written or run.
// Its gh pr ready and its comment are pass.mjs's readyPr and comment handlers, which did not move.
{
  const { ctx, log } = fakeCtx();
  const green = ticket({ gate_hold: { item: 'reviewer-check', head: HEAD } });
  markGateHold(ctx, green, { pr: 701, head: HEAD }, false);
  t('AC5 a green draft with a hold clears it in one queue write and runs nothing', j([log.q, log.sh, log.waits, green.gate_hold]), j([[['set', 'K-1', 'gate_hold=null']], [], [], null]));
  const none = fakeCtx();
  markGateHold(none.ctx, ticket(), { pr: 701, head: HEAD }, false);
  t('AC5 a green draft with no hold writes and runs nothing', j([none.log.q, none.log.sh, none.log.waits]), j([[], [], []]));
}

// The undraft record the evidence-failures step saves: one queue write of the record, stamped with the
// pass's time; the same record again writes nothing.
{
  const { ctx, log } = fakeCtx();
  const rec = { call: 'person', why: 'its evidence run failed', pr: 701, sha: HEAD };
  saveUndraft(ctx, ticket(), rec);
  t('a new undraft record is one queue write', j(log.q), j([['set', 'K-1', `undraft=${JSON.stringify({ ...rec, at: AT })}`]]));
  const again = fakeCtx();
  saveUndraft(again.ctx, ticket({ undraft: { ...rec, at: '2026-12-07T00:00:00.000Z' } }), rec);
  t('the record it already holds is not written again', j(again.log.q), j([]));
  const dry = fakeCtx({ dry: true });
  saveUndraft(dry.ctx, ticket(), rec);
  t('a dry run writes nothing', j(dry.log.q), j([]));
}

// The repair call's branch update, for a draft GitHub has given no mergeability answer past its limit:
// one gh pr update-branch, under the branch's preview-build unit, kept on success and freed on a
// refusal; a unit another build holds starts nothing.
{
  const { ctx, log } = fakeCtx();
  const r = updateBranch(ctx, ticket(), 701, 'task/K-1');
  t('the update is gh pr update-branch on the PR', j(log.sh), j([['gh', 'pr', 'update-branch', '701', '--repo', 'o/r']]));
  t('its preview-build unit is taken, then kept for the PR', j(log.slots), j([['take', 'task/K-1'], ['keep', 701]]));
  t('and gh\'s answer is returned', r.ok, true);
  const refused = fakeCtx({ sh: () => ({ ok: false, out: 'refused' }) });
  updateBranch(refused.ctx, ticket(), 701, 'task/K-1');
  t('a refused update frees the unit', j(refused.log.slots), j([['take', 'task/K-1'], ['free']]));
  const held = fakeCtx({ slot: { wait: 'waits for #700\'s build' } });
  t('a unit another build holds is waited on, with no gh call', j([updateBranch(held.ctx, ticket(), 701, 'task/K-1'), held.log.sh]), j([{ wait: 'waits for #700\'s build' }, []]));
  const moved = fakeCtx({ skip: 'its head moved' });
  t('DS-1267 AC3 a confirming read that contradicts it skips the update as a wait, and frees the unit', j([updateBranch(moved.ctx, ticket(), 701, 'task/K-1', HEAD), moved.log.sh, moved.log.slots]), j([{ wait: 'was skipped after its live read: its head moved' }, [], [['take', 'task/K-1'], ['free']]]));
  const failed = fakeCtx({ lost: 'HTTP 502' });
  updateBranch(failed.ctx, ticket(), 701, 'task/K-1', HEAD);
  t('DS-1961 AC4 a confirming read that fails is noted with its reason, and AC8 a moved head is not', j([failed, moved].map(({ ctx: c }) => [...c.UNREADS.notes].map(([key, x]) => [key, x.pr, x.why]))), j([[['K-1', 701, 'HTTP 502']], []]));
}

// The review gate's hold: recorded at the head once, the stuck record dropped, and said as a wait line;
// lifted, the hold is cleared.
{
  const { ctx, log } = fakeCtx();
  const tk = ticket({ stuck: { why: 'x' } });
  markGateHold(ctx, tk, { pr: 701, head: HEAD }, true);
  const hold = JSON.parse(log.q[0][2].slice('gate_hold='.length));
  t('the hold names the reviewer check and the head', j([log.q[0][1], hold.item, hold.head, hold.why]), j(['K-1', 'reviewer-check', HEAD, 'the reviewer cannot be read']));
  t('the stuck record is dropped', j(log.q[1]), j(['set', 'K-1', 'stuck=null']));
  t('one GATE wait line', log.waits.length === 1 && log.waits[0][1].startsWith('K-1: GATE — PR #701 is red only on its review gate'), true);
  const off = fakeCtx();
  const was = ticket({ gate_hold: { item: 'reviewer-check' } });
  markGateHold(off.ctx, was, { pr: 701, head: HEAD }, false);
  t('lifted, the hold is cleared', j([off.log.q, was.gate_hold]), j([[['set', 'K-1', 'gate_hold=null']], null]));
}

// An outage's rerun: gh run rerun --failed under the preview-build unit, logged as a taken rerun; not
// granted, nothing runs.
{
  const { ctx, log } = fakeCtx();
  const r = outageRerunRun(ctx, { run: 99, pr: 701, key: 'K-1', name: 'deploy', branch: 'task/K-1' });
  t('the outage rerun is gh run rerun --failed', j([r, log.sh]), j([{ ok: true }, [['gh', 'run', 'rerun', '99', '--repo', 'o/r', '--failed']]]));
  t('it is logged as taken', log.taken[0][0], 'reran run 99 on PR #701 for "deploy"');
  const no = fakeCtx({ perm: 'ask' });
  t('not granted, nothing runs', j([outageRerunRun(no.ctx, { run: 99, pr: 701 }), no.log.sh]), j([{ ok: false, why: 'config §3 standing-ci-rerun is "ask"' }, []]));
  writeFileSync(ctx.OUTAGE_FILE, '{"deploy":{"since":"x"}}');
  t('the outage hold is read from its file', j(readOutageHold(ctx)), j({ deploy: { since: 'x' } }));
  writeFileSync(ctx.OUTAGE_FILE, '[1]');
  t('a hold that is not an object reads as none', j(readOutageHold(ctx)), j({}));
}

// A draft's cancelled runs go to the merge driver's rerun.sh, with the ci-rerun grant; a stuck run is
// cancelled and recorded at its head.
{
  const { ctx, log } = fakeCtx({ sh: () => ({ ok: true, out: 'reran 5' }) });
  rerunDraft(ctx, ticket(), 701, HEAD, { gate: { failedRuns: [5] }, why: 'run 5 was cancelled' });
  t('the rerun is rerun.sh with the driver dir, repo, PR and head', j(log.sh), j([['bash', '/desk/bin/rerun.sh', ctx.DRIVER_DIR, 'o/r', '701', HEAD, 'RERUN_PERM=yes']]));
  t('and its line says what it did', ctx.out[0], 'undraft: PR #701 (K-1) stays draft: run 5 was cancelled (reran 5)');
  const c = fakeCtx();
  const rec = cancelStuck(c.ctx, ticket(), 701, HEAD, { runs: ['7'], checks: ['tests'], why: 'tests pending past its limit' }, { call: 'cancel' });
  t('the stuck run is cancelled', j(c.log.sh), j([['gh', 'run', 'cancel', '7', '--repo', 'o/r']]));
  t('the check is recorded at its head', readFileSync(join(c.ctx.DRIVER_DIR, `cancels-701-${HEAD}`), 'utf8'), 'tests\n');
  t('and the record is returned as it was', j(rec), j({ call: 'cancel' }));
  t('DS-1267 AC5 a rerun and a cancel are told to the mirror', j([log.wrote, c.log.wrote]), j([[701], [701]]));
  const no = fakeCtx({ sh: () => ({ ok: false, out: 'refused' }) });
  cancelStuck(no.ctx, ticket(), 701, HEAD, { runs: ['7'], checks: ['tests'], why: 'w' }, {});
  t('DS-1267 AC5 a refused cancel is not', j(no.log.wrote), j([]));
}

// DS-2012: a check's job read against the repo's runners, and the tries spent while one was offline dropped.
{
  const read = (labels, status, runners) => {
    const { ctx, log } = fakeCtx({ sh: (cmd, args) => (args[1].includes('/actions/jobs/') ? { ok: true, out: JSON.stringify({ status, labels, created_at: AT, runner_name: '' }) } : runners) });
    ctx.E.cacheDir = () => scratch('undraft-offline-wait-');
    ctx.cached = (_key, get) => get();
    return { wait: checkRunnerWait(ctx, { jobId: '78' }), calls: log.sh.length };
  };
  const runners = (status) => ({ ok: true, out: JSON.stringify({ runners: [{ name: 'vera-1', status, labels: [{ name: 'self-hosted' }, { name: 'VERA' }] }] }) });
  const vera = { labels: 'self-hosted, vera', since: AT };
  t('DS-2012 a cancelled job no online runner takes is offline', j(read(['self-hosted', 'vera'], 'completed', runners('offline')).wait), j({ ...vera, offline: true, registered: true, ran: false }));
  t('DS-2012 one whose runner is back is not', j(read(['self-hosted', 'vera'], 'completed', runners('online')).wait), j({ ...vera, offline: false, registered: true, ran: false }));
  {
    // Kept while it was queued, the job is read again once its check has ended.
    let n = 0;
    const { ctx } = fakeCtx({ sh: (cmd, args) => (args[1].includes('/actions/jobs/') ? { ok: true, out: JSON.stringify({ status: n++ ? 'completed' : 'queued', labels: ['self-hosted', 'vera'], created_at: AT, runner_name: n > 1 ? 'vera-1' : '' }) } : runners('offline')) });
    const dir = scratch('undraft-offline-wait-');
    ctx.E.cacheDir = () => dir;
    ctx.cached = (_key, get) => get();
    checkRunnerWait(ctx, { jobId: '78', status: 'queued' });
    t('DS-2012 a job kept from before its check ended is read again', j([checkRunnerWait(ctx, { jobId: '78', status: 'completed' })?.ran, n]), j([true, 2]));
  }
  t('DS-2012 runners that cannot be read say nothing', read(['self-hosted', 'vera'], 'completed', { ok: false, out: 'HTTP 403' }).wait, null);
  {
    // The runner list refused, the health check's record of the runners it found missing answers.
    const file = runnerFile(T), refused = { ok: false, out: 'gh: Not Found (HTTP 404)' };
    const rec = (minutes) => writeFileSync(file, JSON.stringify({ ok: false, pauses: false, offline_at: new Date(Date.now() - minutes * 60000).toISOString(), offline: [{ labels: 'self-hosted, vera', required: false, names: [], since: AT, jobs: [] }] }));
    rec(1);
    t('DS-2117 AC2 with the runner list refused, a job on a runner health found offline waits on it', j(read(['self-hosted', 'VERA'], 'queued', refused).wait), j({ ...vera, offline: true, registered: true, ran: false }));
    t('DS-2117 AC2 one on another runner does not', read(['self-hosted', 'mac'], 'queued', refused).wait, null);
    t('DS-2117 a runner list that reads outranks that record', read(['self-hosted', 'vera'], 'queued', runners('online')).wait.offline, false);
    rec(31);
    t('DS-2117 a record over 30 minutes old says nothing', read(['self-hosted', 'vera'], 'queued', refused).wait, null);
    rmSync(file);
  }
  t('DS-2012 a GitHub-hosted job reads no runners', j(read(['ubuntu-latest'], 'completed', runners('offline'))), j({ wait: null, calls: 1 }));
  const { ctx } = fakeCtx();
  const file = (kind) => join(ctx.DRIVER_DIR, `${kind}-702-${HEAD}`);
  mkdirSync(ctx.DRIVER_DIR, { recursive: true });
  writeFileSync(file('reruns'), 'VERA\ntests\nVERA\n');
  writeFileSync(file('cancels'), 'VERA\n');
  forgetTries(ctx, 702, HEAD, ['VERA']);
  t('DS-2012 only that check\'s tries are dropped, a file not there left so', j([readFileSync(file('reruns'), 'utf8'), readFileSync(file('cancels'), 'utf8'), ctx.out]), j(['tests\n', '', []]));
}

// DS-1861: each DRAFT line for a step that could not start is the person's on their ticket, and another's,
// by name, on one its triage record gives someone else.
{
  const state = scratch('desk-draft-owner-');
  for (const d of ['triage', 'builds']) mkdirSync(join(state, d), { recursive: true });
  process.env.DESK_CONFIG_ROOT = join(state, 'config');
  mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'o__r'), { recursive: true });
  writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'o__r', 'config.md'), '## 1. Who you are\n\n| Field | Value |\n|---|---|\n| Jira display name | `Avery Dev` |\n');
  const causeOf = (assignee, start) => {
    writeFileSync(join(state, 'triage', 'K-1.json'), JSON.stringify({ assignee }));
    const { ctx, log } = fakeCtx({ sh: () => ({ ok: false, out: 'refused' }) });
    Object.assign(ctx, { state, BUILD_DIR: join(state, 'builds'), READ_DIR: join(state, 'reads'), EVIDENCE_DIR: join(state, 'evidence'), REPO_DEFAULT: 'main', readCheckout: { ok: false, why: 'no origin' }, READ_BRANCH: 'main' });
    ctx.E.repoSlug = () => 'o__r';
    start(ctx);
    return log.waits.map(([cause]) => cause);
  };
  const theirs = [{ cause: 'others-step', who: 'Chris Anthony' }];
  for (const [what, start] of [
    ['check build that could not start', (ctx) => startCheckBuild(ctx, ticket(), 701, HEAD, { command: 'make image', checks: ['image'], why: 'w' }, {})],
    ['evidence workflow that could not start', (ctx) => startEvidence(ctx, ticket(), 701, HEAD, { workflow: 'evidence.yml', why: 'w' }, {})],
    ['re-run that was refused', (ctx) => rerunBuilt(ctx, ticket(), 701, HEAD, { runs: ['7'], checks: ['image'], why: 'w' }, {})],
  ]) t(`DS-1861 AC2 a ${what} is the person's on their ticket, and its assignee's on another's`, j([causeOf('Avery Dev', start), causeOf('Chris Anthony', start)]), j([['step'], theirs]));
}

{
  const { asked, uncoded } = actCodes();
  t('every call above that puts a PR to the person carries an act code the unblock map knows', JSON.stringify([asked > 0, uncoded]), JSON.stringify([true, []]));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
