// suite: pass start local: a worker's briefing, a killed worker's resume and a session after a handoff
// layer: L2
// First, so the fixture endpoint subscription kind is in the table before any desk module reads it.
import { TP_KIND } from './endpoint-test-row.mjs';
import { newCheckpoint } from '../desk/bin/checkpoint.mjs';
import { heldAgain, takeoverOf } from '../desk/bin/codex-attempt.mjs';
import { memLeases } from '../desk/bin/mem-lease.mjs';
import { launchLines } from '../desk/bin/model-router-evidence.mjs';
import {
  preflightFailed,
  resumeKilled,
  setUpWorktree,
  spawnFailed,
  spawnHandoff,
  startFromCheckpoint,
  writeBrief,
} from '../desk/bin/pass/start-local.mjs';
import { resumeRefusal } from '../desk/bin/pass/shared.mjs';
import { writerHold } from '../desk/bin/pass/talk-holds.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { scratch } from './scratch.mjs';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  join,
  resolve,
} from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('desk-start-local-');
let n = 0;
// A fresh state directory and worktree for each case.
const dirs = () => {
  n++;
  const state = join(T, `state-${n}`);
  const wt = join(T, `wt-${n}`);
  mkdirSync(state, { recursive: true });
  mkdirSync(wt, { recursive: true });
  return { state, wt };
};
// The context pass.mjs builds, with what the briefing reads given.
const briefCtx = (state, extra = {}) => ({
  state,
  ownedBrief: () => '## Owned\n',
  reviewRun: () => null,
  baselineBrief: () => '',
  triageBrief: () => '## Triage\n',
  sayWait: () => {},
  ...extra,
});
const head = (state, key) => [
  `Answer file to wait on: ${join(state, 'answers', `${key}.txt`)}`,
  `Screenshot directory (print it as AUTOPILOT_IMAGES once it holds your screenshots; captured none, print nothing): ${join(state, 'images', key)}/`,
];
const answersPart = '## Answer from the user\n\nUse the blue one.\n';
const binding = `These questions were put to the user before you started. Their answers are binding — do not re-ask them.\n\n${answersPart}`;
// Answers kept from an earlier briefing come back through collectAnswers, without their last newline.
const bindingKept = binding.trimEnd();
const notesPart ='## What sibling workers in this batch have found\n\n- helper X lives in lib/x.mjs\n';
const seed = (state, key) => {
  mkdirSync(join(state, 'answers'), { recursive: true });
  writeFileSync(join(state, 'answers', `${key}.txt`), 'Use the blue one.\n');
  writeFileSync(join(state, 'batch-notes.md'), '- helper X lives in lib/x.mjs\n');
};

// AC2: a triaged ticket's briefing, as the merge-base composed it.
{
  const { state, wt } = dirs();
  seed(state, 'DS-1');
  const path = writeBrief(briefCtx(state), { key: 'DS-1' }, wt);
  t('AC2 the briefing is written under briefings/', path, join(state, 'briefings', 'DS-1.md'));
  t('AC2 its text is the merge-base\'s', readFileSync(path, 'utf8'),
    [...head(state, 'DS-1'), '## Owned\n', '## Triage\n', binding, notesPart].join('\n'));
  // A respawn keeps the answers already in the briefing, once, and not the rest of it.
  writeFileSync(join(state, 'answers', 'DS-1.txt'), 'A later answer.\n');
  writeBrief(briefCtx(state), { key: 'DS-1' }, wt);
  t('AC2 a respawn keeps the briefing\'s answers once', readFileSync(path, 'utf8'),
    [...head(state, 'DS-1'), '## Owned\n', '## Triage\n', bindingKept, notesPart].join('\n'));
}

// AC2: a session after a handoff gets the handoff briefing, and no sibling notes unless asked for.
{
  const { state, wt } = dirs();
  seed(state, 'DS-2');
  const path = writeBrief(briefCtx(state), { key: 'DS-2' }, wt, '## Handoff: this session starts at Stage 4b\n');
  t('AC2 a handoff briefing has the handoff before the answers and no notes', readFileSync(path, 'utf8'),
    [...head(state, 'DS-2'), '## Handoff: this session starts at Stage 4b\n', '## Owned\n', '## Triage\n', binding].join('\n'));
  writeBrief(briefCtx(state), { key: 'DS-2' }, wt, '## Last round\n', { notes: true });
  t('AC2 a resumed round keeps the notes', readFileSync(path, 'utf8'),
    [...head(state, 'DS-2'), '## Last round\n', '## Owned\n', '## Triage\n', bindingKept, notesPart].join('\n'));
}

// AC2: a ticket whose own PR merged while it was parked runs only the steps after the merge.
{
  const { state, wt } = dirs();
  const tk = { key: 'DS-3', prev_park: { question: 'Merge it?' }, cleared: { what: 'PR #12 merged', tail: { pr: 12 } } };
  const path = writeBrief(briefCtx(state), tk, wt);
  const tail = '## Your PR has merged: run only the steps after the merge\n\nThe last round parked on: Merge it?\n' +
    'A pass found PR #12 merged. Its code is on the base already, so this round does not push, rebase, merge any branch, open or edit a PR, or change code, ' +
    'whatever the last round or its park left undone before the merge. ' +
    'Run only the steps left after a merge: desk-ticket Stage 8 (the Jira comment, then the move to §4 Done state where config §3 jira-close-own-merged is yes, else to §4 Review state) and Stage 9, ' +
    'then end with AUTOPILOT_DONE: pr=12 jira=<its status>. A step config §3 does not grant parks naming that step, as it would at Stage 8.\n';
  t('AC2 a merged ticket\'s briefing holds the after-merge steps', readFileSync(path, 'utf8'),
    [...head(state, 'DS-3'), '## Owned\n', '## Triage\n', tail].join('\n'));
  const cleared = { key: 'DS-4', cleared: { what: 'run 7 completed' } };
  writeBrief(briefCtx(state), cleared, wt);
  t('AC2 a cleared park says what cleared it', readFileSync(join(state, 'briefings', 'DS-4.md'), 'utf8'),
    [...head(state, 'DS-4'), '## Owned\n', '## Triage\n', '## What cleared your last park\n\nA pass found it settled: run 7 completed. Carry on from that result, and do not ask for it again.\n'].join('\n'));
  const lockResume = { key: 'DS-5', prev_park: { question: 'Which colour?' }, cleared: { what: 'a test lock slot free for its request' }, lock_resume: { pool: 'test', at: '2026-11-18T12:00:00.000Z' } };
  writeBrief(briefCtx(state), lockResume, wt);
  const lockText = readFileSync(join(state, 'briefings', 'DS-5.md'), 'utf8');
  t('DS-1149 AC2 a lock resume is told to run its test command again first, not pointed at its older park',
    j([lockText.includes('Your last session ended waiting for the test lock, not on a question'), lockText.includes('Run that test command again as your next step'), lockText.includes('Which colour?')]),
    j([true, true, false]));
}

// DS-1615 AC1: a ticket admitted with a person's step holding only its merge is told to build through to its PR.
{
  const { state, wt } = dirs();
  const path = writeBrief(briefCtx(state), { key: 'DS-5', state: 'triaged', merge_after: 'SV-9' }, wt);
  const gate = '## Your merge is held, not your build\n\nSV-9 holds only this ticket\'s merge: the merge driver holds your PR until it is Done. ' +
    'Build, verify and open your PR now, as for any ticket. Never park because SV-9 is not done yet: that leaves the change unbuilt until it closes.\n';
  t('DS-1615 AC1 the briefing says the gate holds the merge, not the build', readFileSync(path, 'utf8'),
    [...head(state, 'DS-5'), '## Owned\n', '## Triage\n', gate].join('\n'));
  const two = readFileSync(writeBrief(briefCtx(state), { key: 'DS-6', merge_after: 'SV-9|SV-10' }, wt), 'utf8');
  t('DS-1615 AC1 two gates are named together', two.includes('SV-9, SV-10 hold only this ticket\'s merge: the merge driver holds your PR until they are Done.'), true);
  t('DS-1615 AC1 a ticket with no merge gate gets no such section', readFileSync(writeBrief(briefCtx(state), { key: 'DS-7' }, wt), 'utf8').includes('Your merge is held'), false);
}

// Config §3b "Shared cause in a second repair" decides whether a second repair's briefing asks for it.
{
  const { state, wt } = dirs();
  const at = (n, line) => ({ try: n, of: 4, pr: 9, kind: 'review', head: `${n}`.repeat(40), at: `2026-12-20T1${n}:00:00Z`, findings: [{ sev: 'P1', text: `src/pay.ts:${line} skips a held order` }] });
  const fix = at(2, 80);
  const asks = (row) => readFileSync(writeBrief(briefCtx(state, { E: { configValue: (id) => (id === 'fix-shared-cause' ? row : null) } }), { key: 'DS-8', fix, fix_tries: [at(1, 12), fix] }, wt), 'utf8').includes('The last repair was in the same file');
  t('DS-2057 AC1, AC6 the briefing asks for the shared cause unless the row is off', j(['on', null, 'off'].map(asks)), j([true, true, false]));
}

// The context a spawn reads, with every process and queue write stubbed and recorded.
const spawnCtx = (state, extra = {}) => {
  const rec = { q: [], running: [], spawns: [], leases: [], logged: [], failed: [], waits: [] };
  const ctx = {
    ...briefCtx(state),
    dry: false, bin: '/release/bin', main: '/main', inherits: true, ownLogin: null, health: {},
    DEFAULT_BRANCH: 'main', GH_REPO: 'o/r',
    E: { configValue: (k) => (k === 'dev-port' ? '3200' : null), ticketKind: () => ({ kind: 'jira' }), uuid: () => 'sid-new', rotateRound: () => {} },
    RESUME: { limit: 2 },
    models: { finder: null, text: null, standard: 'sonnet', high: 'opus', deep: 'opus' },
    report: { parked: [], paused: [], spawned: [], stalled: [] },
    q: (...args) => { rec.q.push(args); return true; },
    recordRunning: (key, sets) => { rec.running.push([key, sets]); return true; },
    // No Desk conversation holds the worktree: the record runs as it would with no hold (pass.mjs recordUnlessTalk).
    recordUnlessTalk: (key, wt, record) => record(),
    shOut: (cmd, args, opts) => {
      rec.spawns.push({ cmd, args, env: opts?.env ?? {} });
      return args.includes('preflight') ? { ok: true, out: '[preflight] pass\n[preflight] cost=0.01 turns=1' } : { ok: true, out: '[spawn] ticket=ok' };
    },
    freePort: async () => 3238,
    memHeld: (key) => { memLeases.set(key, 'lease-local'); return null; },
    logPreflight: (key, cost) => { rec.logged.push([key, cost]); return 0; },
    leaseToWorker: (key, port) => rec.leases.push([key, port]),
    markFailed: (key, why) => rec.failed.push([key, why]),
    sayWait: (cause, line) => rec.waits.push([cause, line]),
    spawnRefusal: () => null,
    resumeRefusal: () => null,
    rebootReady: () => ({ why: null }),
    fixStarted: () => [],
    runningKeys: new Set(),
    reviewKeys: new Set(),
    actedOn: () => {},
    handoffMemHeld: new Map(),
    handoffStart: (tk) => ({ stage: String(tk.handoff_stage), refused: null }),
    handoffPr: () => 31,
    competingFor: () => ({ theirs: [], own: [] }),
    tierFor: () => 'deep',
    startModel: (tk, base) => base,
    textModel: () => null,
    preflightStart: () => ({ failure: null, cost: { usd: 0.01, turns: 1, skipped: false }, limit: false, fellBack: null, finderFellBack: null }),
    conflictHandle: null,
    envOutage: () => false,
    // The route's own check passes, so a refused start is the ticket's (test_route_holds.mjs holds one).
    routeCheck: async () => null,
    ...extra,
  };
  return { ctx, rec };
};

// AC3: a killed worker whose session can resume, resumed in its own session, starting no real process.
{
  const { state, wt } = dirs();
  const loginDir = join(T, 'login');
  mkdirSync(loginDir, { recursive: true });
  const { ctx, rec } = spawnCtx(state, { loginDirOf: () => loginDir, ownLogin: { dir: resolve(loginDir), configDir: loginDir } });
  const tk = { key: 'DS-5', worktree: wt, branch: 'task/DS-5-x', session_id: 'sid-old', model: 'opus', resume: 'killed', resume_why: 'reboot or crash', resumes: 0 };
  await resumeKilled(ctx, tk);
  t('AC3 nothing failed', j(rec.failed), '[]');
  t('AC3 its running row is recorded as at the merge-base', j(rec.running),
    j([['DS-5', ['resume=null', 'usage_paused=null', 'model=opus', 'resumes=1', 'port=3238', 'idle_passes=0', 'preflight_fallback=null', 'log_bytes=0', `resumed_as=${j({ resume: 'killed', resumes: 0, log_bytes: 0 })}`]]]));
  t('AC3 no other queue write', j(rec.q), '[]');
  t('AC3 a preflight then the resume, both through the stubbed shOut', j(rec.spawns.map((s) => s.args.slice(1))),
    j([['DS-5', wt, 'preflight'], ['DS-5', wt, 'sid-old']]));
  t('AC3 the resume runs spawn-worker.sh from the release', rec.spawns[1].args[0], '/release/bin/spawn-worker.sh');
  t('AC3 its resume prompt names its port and the user\'s', rec.spawns[1].env.AUTOPILOT_RESUME.includes('Your dev-server port is 3238 — never use 3200.'), true);
  t('AC3 its port is leased to it', j(rec.leases), j([['DS-5', 3238]]));
  t('AC3 the report line is the merge-base\'s', j(ctx.report.spawned),
    j(['DS-5 resumed after it was killed (1 of 2) — reboot or crash; session sid-old port=3238; preflight $0.01, 1 turn(s)']));
  t('AC3 it counts as running', ctx.runningKeys.has('DS-5'), true);

  // A router trial control's session, whose ledger names the effort it started at.
  const out = join(T, 'pilot');
  mkdirSync(join(out, 'paid'), { recursive: true });
  writeFileSync(join(out, 'paid', 'ledger.jsonl'), `${j({ kind: 'control', ticket: 'DS-5', session: 'sid-old', effort: 'xhigh' })}\n`);
  rec.spawns.length = 0;
  for (const session_id of ['sid-old', 'sid-other']) await resumeKilled({ ...ctx, pilotOut: out }, { ...tk, session_id }); // eslint-disable-line no-await-in-loop
  t('a router trial control resumes at the effort it started at, and no other session does', j(rec.spawns.map(({ env }) => [env.AUTOPILOT_ROUTER_TRIAL ?? null, env.AUTOPILOT_EFFORT ?? null])),
    j([['control', 'xhigh'], ['control', 'xhigh'], [null, null], [null, null]]));
}

// DS-2104: an approved lane C ticket's worker carries its own cap at every start here, and a debugging
// brief; a resume after a budget stop gets that resume's own allowance.
{
  const approved_lane_c = { by: 'ben', at: '2026-12-29T00:00:00Z', line: '2026-12-29 Ben: Approved to run in the batch as lane C.' };
  const caps = async (start, tk) => {
    const { state, wt } = dirs();
    const loginDir = join(T, 'login');
    mkdirSync(loginDir, { recursive: true });
    mkdirSync(join(state, 'handoffs'), { recursive: true });
    writeFileSync(join(state, 'handoffs', 'DS-40.json'), j({ ticket: 'DS-40', criteria: ['AC1: it works'], lane: 'B', verification: ['suite passed'] }));
    const { ctx, rec } = spawnCtx(state, { loginDirOf: () => loginDir, ownLogin: { dir: resolve(loginDir), configDir: loginDir } });
    // AUTOPILOT_BUDGET_USD set where this suite runs is not the ticket's.
    const was = process.env.AUTOPILOT_BUDGET_USD;
    delete process.env.AUTOPILOT_BUDGET_USD;
    await start(ctx, { key: 'DS-40', worktree: wt, branch: 'fix/DS-40', ...tk });
    if (was !== undefined) process.env.AUTOPILOT_BUDGET_USD = was;
    return rec.spawns.filter((s) => !s.args.includes('preflight')).map((s) => s.env.AUTOPILOT_BUDGET_USD ?? null);
  };
  const killed = { session_id: 'sid-old', model: 'opus', resume: 'killed', resumes: 0 };
  const handoff = (ctx, tk) => spawnHandoff(ctx, { ...tk, handoff_stage: '4b' }, { vars: {}, row: 'login=null', line: '', login: { name: 'own' } });
  t('DS-2104 AC3 a killed approved lane C worker resumes with its 40 USD cap', j(await caps(resumeKilled, { ...killed, approved_lane_c })), j(['40']));
  t('DS-2104 AC3 one its cap stopped resumes with that resume\'s $5 alone', j(await caps(resumeKilled, { ...killed, resume: 'budget', approved_lane_c })), j(['5']));
  t('DS-2104 AC3 its session after a handoff has the cap', j(await caps(handoff, { approved_lane_c })), j(['40']));
  t('DS-2104 AC3 any other ticket\'s starts name no cap, so the configured one holds', j([await caps(resumeKilled, killed), await caps(handoff, {})]), j([[null], [null]]));
  const { state, wt } = dirs();
  const briefOf = (tk) => readFileSync(writeBrief(briefCtx(state), { key: 'DS-41', ...tk }, wt), 'utf8').includes('## This is an approved lane C ticket: find the cause before you fix it');
  t('DS-2104 AC2 only an approved lane C ticket\'s briefing is the debugging one', j([briefOf({ approved_lane_c }), briefOf({})]), j([true, false]));
}

// Each way a resume ends logs its preflight as a resume's, so the log of the session it carries on is
// never moved aside (worker-cost.mjs logPreflight).
for (const [what, out, extra] of [
  ['that starts', null, {}],
  ['held for memory', null, { memHeld: () => 'memory is short' }],
  ['whose preflight fails', '[preflight] cost=0.01 turns=1\n  W_IN   ?        FAIL (wanted OK)', {}],
  ['refused at the usage limit', '[preflight] cost=0.01 turns=1\n[preflight] usage-limit: weekly', { onRepoLogin: () => false }],
]) {
  const { state, wt } = dirs();
  const loginDir = join(T, 'login');
  const how = [];
  const { ctx } = spawnCtx(state, { loginDirOf: () => loginDir, ownLogin: { dir: resolve(loginDir), configDir: loginDir },
    logPreflight: (key, cost, opts) => { how.push([key, opts]); return 0; }, ...extra });
  const shOut = ctx.shOut;
  if (out) ctx.shOut = (cmd, args, opts) => (args.includes('preflight') ? { ok: false, out } : shOut(cmd, args, opts));
  await resumeKilled(ctx, { key: 'DS-9', worktree: wt, branch: 'fix/DS-9', session_id: 'sid-9', model: 'opus', resume: 'killed', resumes: 0 });
  t(`a resume ${what} logs its preflight as a resume's`, j(how), j([['DS-9', { resume: true }]]));
}

// A session paused on Fable resumes on Opus without changing its session or login.
{
  const { state, wt } = dirs();
  const loginDir = join(T, 'login');
  const { ctx, rec } = spawnCtx(state, { inherits: false, checkLogin: () => ({ state: 'signed in' }), loginDirOf: () => loginDir, ownLogin: { dir: '/own', configDir: '/own' } });
  await resumeKilled(ctx, { key: 'DS-1856', worktree: wt, branch: 'fix/DS-1856', session_id: 'sid-fable', model: 'claude-fable-5-2', resume: 'usage', resumes: 0 });
  t('DS-1856 AC4 both the preflight and resumed worker use Opus', j(rec.spawns.map((s) => s.env.AUTOPILOT_MODEL)), j(['opus', 'opus']));
  t('DS-1856 AC6 the login and session stay the same', j([rec.spawns[1].env.AUTOPILOT_LOGIN_DIR, rec.spawns[1].args.at(-1)]), j([loginDir, 'sid-fable']));
  t('DS-1856 AC4 the recorded model is Opus', rec.running[0][1].includes('model=opus'), true);
}

// DS-1277 AC4: a worker that started on an OpenCode Go subscription resumes on it, its key file and
// model from its row, though the repo now codes on the Claude default.
{
  const { state, wt } = dirs();
  const U = join(T, 'usage-ds1277');
  mkdirSync(join(U, 'keys'), { recursive: true });
  const EP = 'opencode-go/kimi-k3.1-pro';
  const keyFile = join(U, 'keys', 'plus.key');
  writeFileSync(keyFile, 'k-plus\n');
  chmodSync(keyFile, 0o600);
  writeFileSync(join(U, 'bench-providers.json'), j({ providers: { 'opencode-go': { base_url: 'https://opencode.ai/inference/go/anthropic', key_file: 'keys/plus.key' } } }));
  const plans = join(U, 'plans.json');
  writeFileSync(plans, j({ plans: [{ provider: 'OpenCode', plan: 'Go', price: 10, currency: 'USD', read: '2026-11-20', url: 'https://opencode.ai/docs/console/go',
    windows: [{ name: 'monthly', hours: 720, size: 60, unit: 'usd' }], serves: [{ model: EP }] }] }));
  writeFileSync(join(U, 'bench-results.jsonl'), `${j({ at: new Date().toISOString(), report: '/bench/report.md', plans, arms: [{ arm: 'go-kimi', model: EP }] })}\n`);
  const subsFile = join(U, 'subscriptions.md');
  writeFileSync(subsFile, ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', `| \`opencode-go\` | \`plus\` | \`${keyFile}\` | \`unused\` |`, '',
    '| Name | Account | Plan | Model |', '|---|---|---|---|', `| \`plus\` | \`-\` | \`Go Plus\` | \`${EP}\` |`, ''].join('\n'));
  // The repo's config §3 opencode-go row names the model (DS-1452), so its content may go to it.
  const configFile = join(U, 'config.md');
  writeFileSync(configFile, '## 3. Permissions\n\n| Key | What | Recommended | Your setting |\n|---|---|---|---|\n| `opencode-go` | models | `no` | `kimi-k3.1-pro eu zero-retention` |\n');
  const was = { usage: process.env.DESK_USAGE_DIR, subs: process.env.DESK_SUBSCRIPTIONS, config: process.env.DESK_CONFIG };
  Object.assign(process.env, { DESK_USAGE_DIR: U, DESK_SUBSCRIPTIONS: subsFile, DESK_CONFIG: configFile });
  const portFile = join(U, 'go-port');
  const meter = spawn(process.execPath, [fileURLToPath(new URL('./go-usage-fixture.mjs', import.meta.url)), portFile,
    fileURLToPath(new URL('./fixtures/opencode-go-usage.json', import.meta.url))], { stdio: 'inherit' });
  const meterExit = once(meter, 'exit');
  const savedMeter = process.env.DESK_OPENCODE_USAGE_URL;
  try {
    for (let i = 0; i < 100 && !existsSync(portFile); i++) await new Promise((r) => setTimeout(r, 50));
    process.env.DESK_OPENCODE_USAGE_URL = `http://127.0.0.1:${readFileSync(portFile, 'utf8')}/v1/usage`;
    const loginDir = join(T, 'login-ds1277');
    mkdirSync(loginDir, { recursive: true });
    const { ctx, rec } = spawnCtx(state, { loginDirOf: () => loginDir, ownLogin: { dir: resolve(loginDir), configDir: loginDir } });
    const go = { n: 1, name: 'plus', key_file: keyFile, model: EP, label: '#1 Go Plus' };
    await resumeKilled(ctx, { key: 'DS-8', worktree: wt, branch: 'feat/DS-8-x', session_id: 'sid-go', model: EP, resume: 'killed', resume_why: 'reboot or crash', resumes: 0,
      login: { name: 'own', config_dir: loginDir, email: null, go } });
    t('DS-1277 AC4 nothing waits or fails', j([rec.waits, rec.failed]), '[[],[]]');
    t('DS-1277 AC4 the resume runs on the subscription it started on: its key file and model', j(rec.spawns.map((s) => [s.args.at(-1), s.env.AUTOPILOT_GO_KEY, s.env.AUTOPILOT_MODEL])),
      j([['preflight', keyFile, EP], ['sid-go', keyFile, EP]]));
    t('DS-1277 AC4 its report line names the subscription', ctx.report.spawned[0]?.includes('session sid-go port=3238 on #1 Go Plus;'), true);
    unlinkSync(keyFile);
    ctx.goStanding = () => ({ why: '#1 Go Plus is no key (missing)', window: null, resetsAt: null, claude: null });
    ctx.heldBy = () => { throw new Error('a missing key must not record an intentional hold'); };
    await resumeKilled(ctx, { key: 'DS-8', worktree: wt, branch: 'feat/DS-8-x', session_id: 'sid-go', model: EP, resume: 'killed', resumes: 0,
      login: { name: 'own', config_dir: loginDir, email: null, go } });
    t('DS-1855 a missing resume key waits without an intentional hold', j([ctx.loginHeld ?? null, ctx.subscriptionHolds?.[0] ?? null]), j([null, null]));
  } finally {
    if (meter.exitCode == null) meter.kill();
    await meterExit;
    if (savedMeter == null) delete process.env.DESK_OPENCODE_USAGE_URL; else process.env.DESK_OPENCODE_USAGE_URL = savedMeter;
  }
  for (const [k, v] of [['DESK_USAGE_DIR', was.usage], ['DESK_SUBSCRIPTIONS', was.subs], ['DESK_CONFIG', was.config]]) if (v == null) delete process.env[k]; else process.env[k] = v;
}

// A worker that started on a subscription of another kind in the endpoint subscription table
// resumes on it the same way, with no providers file entry for its kind and no bench result: the
// table row's endpoint, the repo's §3 row named by the kind.
{
  const { state, wt } = dirs();
  const U = join(T, 'usage-ds1764');
  mkdirSync(join(U, 'keys'), { recursive: true });
  const TP = `${TP_KIND}/glm-5.3`;
  const keyFile = join(U, 'keys', 'tp.key');
  writeFileSync(keyFile, 'k-tp\n');
  chmodSync(keyFile, 0o600);
  writeFileSync(join(U, 'bench-providers.json'), j({ providers: {} }));
  const subsFile = join(U, 'subscriptions.md');
  writeFileSync(subsFile, ['| Tool | Name | Folder | Rule |', '|---|---|---|---|', `| \`${TP_KIND}\` | \`tp\` | \`${keyFile}\` | \`unused\` |`, '',
    '| Name | Account | Plan | Model |', '|---|---|---|---|', `| \`tp\` | \`-\` | \`-\` | \`${TP}\` |`, ''].join('\n'));
  const configFile = join(U, 'config.md');
  writeFileSync(configFile, `## 3. Permissions\n\n| Key | What | Recommended | Your setting |\n|---|---|---|---|\n| \`${TP_KIND}\` | models | \`no\` | \`glm-5.3 eu zero-retention\` |\n`);
  const was = { usage: process.env.DESK_USAGE_DIR, subs: process.env.DESK_SUBSCRIPTIONS, config: process.env.DESK_CONFIG };
  Object.assign(process.env, { DESK_USAGE_DIR: U, DESK_SUBSCRIPTIONS: subsFile, DESK_CONFIG: configFile });
  const loginDir = join(T, 'login-ds1764');
  mkdirSync(loginDir, { recursive: true });
  const { ctx, rec } = spawnCtx(state, { loginDirOf: () => loginDir, ownLogin: { dir: resolve(loginDir), configDir: loginDir } });
  const go = { n: 1, name: 'tp', key_file: keyFile, model: TP, label: '#1 Test' };
  await resumeKilled(ctx, { key: 'DS-9', worktree: wt, branch: 'feat/DS-9-x', session_id: 'sid-tp', model: TP, resume: 'killed', resume_why: 'reboot or crash', resumes: 0,
    login: { name: 'own', config_dir: loginDir, email: null, go } });
  t('DS-1764 AC2 a fixture provider resume neither waits nor fails', j([rec.waits, rec.failed]), '[[],[]]');
  t('DS-1764 AC2 it runs on its subscription\'s key file and model', j(rec.spawns.map((s) => [s.args.at(-1), s.env.AUTOPILOT_GO_KEY, s.env.AUTOPILOT_MODEL])),
    j([['preflight', keyFile, TP], ['sid-tp', keyFile, TP]]));
  for (const [k, v] of [['DESK_USAGE_DIR', was.usage], ['DESK_SUBSCRIPTIONS', was.subs], ['DESK_CONFIG', was.config]]) if (v == null) delete process.env[k]; else process.env[k] = v;
}

// DS-1751: a Go session whose endpoint refuses its resume waits; where its subscription is at its own limit
// that wait is a hold set on purpose, recorded with the ticket. A ticket an accidental no-login stopped
// is not among them, and a refusal that is not the subscription's limit records no hold.
{
  const { passCtx } = await import('../desk/bin/pass/ctx.mjs');
  const { holdUsage } = await import('../desk/bin/pass/hold-reading.mjs');
  const EP = 'opencode-go/kimi-k3.1-pro';
  const go = { n: 1, name: 'plus', key_file: join(T, 'no-such.key'), model: EP, label: '#1 Go Plus' };
  const run = async (full, before = (c) => c) => {
    const { state, wt } = dirs();
    const loginDir = join(T, `login-ds1751-${n}`);
    mkdirSync(loginDir, { recursive: true });
    const p = passCtx({ env: {}, state, writer: () => ({}), run: () => null, flushLines: () => [] });
    const { ctx, rec } = spawnCtx(state, { loginDirOf: () => loginDir, ownLogin: { dir: resolve(loginDir), configDir: loginDir },
      goStanding: () => full && { why: full, window: 'monthly', resetsAt: 1900000000, claude: { five_hour: null, seven_day: null, at: Date.now(), none: [], others: { monthly: { utilization: 1, resetsAt: 1900000000 } } } }, noLoginWhy: null, loginHeld: null, loginRefused: [], heldKeys: [], heldBy: p.heldBy, loginHeldRec: p.loginHeldRec });
    before(ctx);
    await resumeKilled(ctx, { key: 'DS-20', worktree: wt, branch: 'feat/DS-20-x', session_id: 'sid-go', model: EP, resume: 'killed', resume_why: 'reboot or crash', resumes: 0,
      login: { name: 'own', config_dir: loginDir, email: null, go } });
    return { ctx, rec };
  };
  const held = await run('#1 Go Plus is at its monthly limit');
  t('DS-1751 the resume waits and starts nothing', j([held.rec.waits.length, held.rec.spawns.length]), j([1, 0]));
  t('DS-1751 AC1 a Go resume at its limit is among the tickets the hold refused', j(held.ctx.loginHeldRec()?.tickets), j(['DS-20']));
  const { login: heldOn, vendor, window, pct } = holdUsage(held.ctx.subscriptionHolds[0]);
  t('DS-1829 AC1 and the decision record names that subscription, its window and percent', j([heldOn, vendor, window, pct]), j(['plus', 'go', 'monthly', 100]));
  const accident = await run('#1 Go Plus is at its monthly limit', (c) => { c.noLoginWhy = 'o/r: signed out of work'; c.loginRefused.push('ABC-9'); });
  t('DS-1751 AC3 a ticket an accidental no-login stopped is left out', j(accident.ctx.loginHeldRec()?.tickets), j(['DS-20']));
  const refused = await run(null);
  t('DS-1751 AC3 a refusal that is not the subscription\'s limit records no hold', j([refused.rec.waits.length, refused.ctx.loginHeldRec()]), j([1, null]));
}

// AC3: a killed worker whose worktree has gone is marked failed and nothing starts.
{
  const { state } = dirs();
  const { ctx, rec } = spawnCtx(state, { loginDirOf: () => null });
  await resumeKilled(ctx, { key: 'DS-6', worktree: join(T, 'gone'), resume: 'killed' });
  t('AC3 a gone worktree fails the resume', j(rec.failed), j([['DS-6', `killed before it finished, and could not be resumed: its worktree ${join(T, 'gone')} is gone. Requeue it for a fresh worker with queue.mjs requeue DS-6`]]));
  t('AC3 and starts nothing', rec.spawns.length, 0);
}

// A killed worker that is not resumed parks with the act code of what the person does about it.
{
  const { state, wt } = dirs();
  const loginDir = join(T, 'login-park');
  mkdirSync(loginDir, { recursive: true });
  const parkOf = async (extra) => {
    const { ctx, rec } = spawnCtx(state, { loginDirOf: () => loginDir, ownLogin: { dir: join(T, 'other'), configDir: null }, ...extra });
    await resumeKilled(ctx, { key: 'DS-7', worktree: wt, branch: 'fix/DS-7', session_id: 'sid-7', model: 'opus', resume: 'killed', resumes: 2 });
    return rec.q.filter(([verb]) => verb === 'park').map((a) => a.slice(1, 4));
  };
  t('one resumed as often as allowed parks to be requeued', j(await parkOf({ resumeRefusal: (tk, why) => resumeRefusal({ row: 'Resume a killed worker (times)', limit: 2, bad: null }, tk, why) })), j([['DS-7', '--act', 'requeue']]));
  t('one whose login is signed out parks to be signed in', j(await parkOf({ checkLogin: () => ({ state: 'signed out' }) })), j([['DS-7', '--act', 'signin']]));
}

// AC4: a ticket handed off, started in a fresh session at the stage it named.
{
  const { state, wt } = dirs();
  mkdirSync(join(state, 'handoffs'), { recursive: true });
  writeFileSync(join(state, 'handoffs', 'DS-7.json'), j({ ticket: 'DS-7', criteria: ['AC1: it works'], lane: 'A', verification: ['suite passed'] }));
  writeFileSync(join(state, 'batch-notes.md'), '- a note\n');
  const { ctx, rec } = spawnCtx(state);
  const tk = { key: 'DS-7', worktree: wt, branch: 'task/DS-7-x', handoff_stage: '4b' };
  const pick = { vars: { AUTOPILOT_LOGIN_DIR: '/spare' }, row: 'login=null', line: ' login=spare', login: { name: 'spare' } };
  await spawnHandoff(ctx, tk, pick);
  t('AC4 nothing failed or parked', `${rec.failed.length} ${ctx.report.parked.length}`, '0 0');
  t('AC4 its running row is recorded as at the merge-base, with its handoff used by that session', j(rec.running).replace(/(\\"at\\":\\")[^\\]+/, '$1<at>'), j([['DS-7', ['session_id=sid-new', 'stage=4b', 'port=3238', 'log_bytes=0', 'idle_passes=0',
    'handoff=null', 'last_round=null', 'cleared=null', 'spawn_failed=null', 'model_tier=deep', 'model=opus', 'model_fallback=null', 'finder_fallback=null', 'preflight_fallback=null', 'login=null', 'resume=null', 'resume_why=null',
    'resumes=null', 'resume_limits=null', 'budget_resumed=null', 'usage_paused=null', 'reboot_stops=null', 'reboot_stop_at=null',
    `handoff_used=${j({ stage: '4b', session: 'sid-new', at: '<at>' })}`, 'handoff_retry=null']]]));
  t('AC4 no other queue write', j(rec.q), '[]');
  t('AC4 one spawn, of the new session, with its briefing', j(rec.spawns.map((s) => s.args.slice(1))), j([['DS-7', wt, 'sid-new', join(state, 'briefings', 'DS-7.md')]]));
  t('AC4 it starts at the stage handed to', rec.spawns[0].env.AUTOPILOT_START_STAGE, '4b');
  t('AC4 on the picked login', rec.spawns[0].env.AUTOPILOT_LOGIN_DIR, '/spare');
  const brief = readFileSync(join(state, 'briefings', 'DS-7.md'), 'utf8');
  t('AC4 its briefing holds the handoff', brief.includes('## Handoff: this session starts at Stage 4b'), true);
  t('AC4 and no sibling notes', brief.includes('## What sibling workers'), false);
  t('AC4 the report line is the merge-base\'s', j(ctx.report.spawned),
    j(['DS-7 fresh session from Stage 4b (handed off) port=3238 model=opus login=spare; preflight $0.01, 1 turn(s)']));
  t('AC4 it counts as running', ctx.runningKeys.has('DS-7'), true);
  const lines = launchLines(state, 'DS-7');
  t('DS-1831 AC1 a handoff start records one launch line, naming the handoff path', j(lines.map((l) => [l.path, l.kind, l.outcome, l.session, l.routes, l.fallback])),
    j([['handoff', 'resumed', 'spawned', 'sid-new', { configured: 'opus', drawn: 'opus', preflight: 'opus' }, 'none']]));
  t('DS-1874 its launch line names the memory lease reserved for it', lines[0]?.reservation, 'lease-local');
  t('DS-1831 AC1 and the worker is given its attempt', rec.spawns[0].env.AUTOPILOT_ATTEMPT, lines[0]?.attempt);
}

// DS-2124: a session starting at Stage 4b or 7 is briefed on a fresh search for another author's open PR.
{
  const start = async (stage, found, extra = {}) => {
    const { state, wt } = dirs();
    mkdirSync(join(state, 'handoffs'), { recursive: true });
    writeFileSync(join(state, 'handoffs', 'DS-50.json'), j({ ticket: 'DS-50', criteria: ['AC1: it works'] }));
    let asked = 0;
    const { ctx, rec } = spawnCtx(state, { handoffPr: () => null, competingFor: () => { asked += 1; return found; }, ...extra });
    await spawnHandoff(ctx, { key: 'DS-50', worktree: wt, branch: 'fix/DS-50', handoff_stage: stage }, { vars: {}, row: 'login=null', line: '', login: { name: 'own' } });
    return { asked, spawned: rec.spawns.length, brief: readFileSync(join(state, 'briefings', 'DS-50.md'), 'utf8') };
  };
  const theirs = { theirs: [{ number: 51, author: 'grace', head: 'fix/DS-50-b' }], own: [] };
  for (const stage of ['4b', '7']) {
    const r = await start(stage, theirs); // eslint-disable-line no-await-in-loop
    t(`DS-2124 AC1/AC3 a Stage ${stage} session is told of another author's PR by number, and not to push`, j([r.asked, r.spawned, r.brief.includes('PR #51 by grace is open and names DS-50. Do not push, and do not open a PR.')]), '[1,1,true]');
  }
  const failed = await start('7', { failed: 'HTTP 502' });
  t('DS-2124 AC6 a failed search is briefed as one', failed.brief.includes('could not search the open PRs for DS-50 (HTTP 502). That is not proof there is none.'), true);
  t('DS-2124 a session at another stage searches nothing', (await start('5', theirs)).asked, 0);
}

// A review that ran while the ticket waited is in its Stage 4b briefing at that commit only, and its
// session waits while one still runs.
{
  const { state, wt } = dirs();
  const git = (...a) => execFileSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'task/DS-21-x');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  const was = { DESK_CONFIG: process.env.DESK_CONFIG, DESK_LEASE_DIR: process.env.DESK_LEASE_DIR };
  Object.assign(process.env, { DESK_CONFIG: join(state, 'config.md'), DESK_LEASE_DIR: join(state, 'machine') });
  writeFileSync(join(state, 'config.md'), '## 3b. Limits\n| Field | Value |\n|---|---|\n| Independent activity during a hold | `on` |\n');
  for (const d of ['handoffs', 'independent', 'machine/claims']) mkdirSync(join(state, d), { recursive: true });
  writeFileSync(join(state, 'handoffs', 'DS-21.json'), j({ ticket: 'DS-21', criteria: ['AC1: it works'] }));
  const head = git('rev-parse', 'HEAD');
  writeFileSync(join(state, 'independent', 'DS-21.review.json'), j({ v: 1, key: 'DS-21', activity: 'review', head, answer: 'NO FINDINGS' }));
  const start = async () => {
    const { ctx, rec } = spawnCtx(state);
    await spawnHandoff(ctx, { key: 'DS-21', worktree: wt, branch: 'task/DS-21-x', handoff_stage: '4b' }, { vars: {}, row: 'login=null', line: '', login: { name: 'own' } });
    return { rec, seat: rec.spawns.length ? readFileSync(join(state, 'briefings', 'DS-21.md'), 'utf8').includes(`codex: ran at ${head}`) : null };
  };
  const claims = (list) => writeFileSync(join(state, 'machine', 'claims', 'claims.json'), j({ v: 1, epoch: 1, claims: list }));
  const live = { id: 'C-1', epoch: 1, repo: 'o/r', repo_dir: state, branch: 'task/DS-21-x', ticket: 'DS-21', activity: 'review', head, pr: null, session: 's', worktree: wt, runs: 'x', pool: null, debit: {}, slots: { process: 1, test: 0 },
    read_only: true, state: 'running', owner: { pid: 1, start: 'x' }, expires_at: new Date(Date.now() + 60_000).toISOString() };
  claims([live]);
  const held = await start();
  t('DS-1869 its session waits while a review of its branch runs', j([held.rec.spawns.length, held.rec.waits[0]?.[1].includes('is still running')]), '[0,true]');
  claims([]);
  t('DS-1869 its briefing has the review of its commit', (await start()).seat, true);
  git('commit', '-q', '--allow-empty', '-m', 'two');
  t('DS-1869 AC2 and not once the head has moved', (await start()).seat, false);
  for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}

// A handoff the usage-limit fallback order started on another vendor says so on its line.
{
  const { state, wt } = dirs();
  mkdirSync(join(state, 'handoffs'), { recursive: true });
  writeFileSync(join(state, 'handoffs', 'DS-17.json'), j({ ticket: 'DS-17', criteria: ['AC1: it works'] }));
  const { ctx } = spawnCtx(state);
  await spawnHandoff(ctx, { key: 'DS-17', worktree: wt, branch: 'task/DS-17-x', handoff_stage: '4b' }, { vars: {}, row: 'login=null', line: '', login: { name: 'own' }, chain: true, codex: { label: 'Codex' } });
  t('DS-1831 AC2 its fallback names Claude and the usage limit', j(launchLines(state, 'DS-17').map((l) => l.fallback)), j([{ from: 'claude', reason: 'usage_limit' }]));
}

// DS-1551: a Stage 7 start on the text-model lever runs on its model and effort, against the row's text
// model as its fallback; every other start, and a ticket with no arm, is as before.
{
  const loginDir = join(T, 'login-ds1551');
  mkdirSync(loginDir, { recursive: true });
  const asked = [];
  const extra = {
    models: { finder: null, text: 'haiku', standard: 'sonnet', high: 'opus', deep: 'opus' },
    textModel: (tk, tierBase) => (tk.arm ? { env: { AUTOPILOT_MODEL: tk.arm, AUTOPILOT_EFFORT: 'high' }, base: 'haiku', text: tk.arm } : null),
    preflightStart: (tk, wt, env, base, text) => { asked.push([tk.handoff_stage, base, text ?? null]); return { failure: null, cost: { usd: 0.01, turns: 1, skipped: false }, limit: false, fellBack: null, finderFellBack: null }; },
    loginDirOf: () => loginDir, ownLogin: { dir: resolve(loginDir), configDir: loginDir },
  };
  let textStep;
  const start = async (stage, arm) => {
    const { state, wt } = dirs();
    mkdirSync(join(state, 'handoffs'), { recursive: true });
    writeFileSync(join(state, 'handoffs', 'DS-11.json'), j({ ticket: 'DS-11', criteria: ['AC1: it works'] }));
    const { ctx, rec } = spawnCtx(state, extra);
    await spawnHandoff(ctx, { key: 'DS-11', worktree: wt, branch: 'task/DS-11-x', handoff_stage: stage, arm }, { vars: {}, row: 'login=null', line: '', login: { name: 'own' } });
    const { env } = rec.spawns.at(-1);
    textStep = env.AUTOPILOT_TEXT_STEP ?? null;
    return `${env.AUTOPILOT_MODEL} ${env.AUTOPILOT_EFFORT ?? '-'}`;
  };
  t('DS-1551 AC1 its Stage 7 start runs on the drawn model at high effort', await start('7', 'sonnet'), 'sonnet high');
  t('DS-1551 AC1 its Stage 4b start is unchanged', await start('4b', 'sonnet'), 'opus -');
  t('DS-1551 AC1 a ticket with no arm starts Stage 7 on the row\'s text model', await start('7', null), 'haiku -');
  t('DS-1551 AC2 the preflight is given the row\'s model to fall back to, and the drawn one', j(asked), j([['7', 'haiku', 'sonnet'], ['4b', 'opus', null], ['7', 'haiku', null]]));
  const steps = [];
  for (const [stage, arm] of [['7', 'sonnet'], ['7', null], ['4b', 'sonnet']]) { await start(stage, arm); steps.push(textStep); }
  extra.models.text = null;
  await start('7', null);
  t('DS-1634 only a Stage 7 start on the text model says so', j([...steps, textStep]), j(['1', '1', null, null]));
  extra.models.text = 'haiku';
  const resume = async (o) => {
    const { state, wt } = dirs();
    const { ctx, rec } = spawnCtx(state, extra);
    await resumeKilled(ctx, { key: 'DS-12', worktree: wt, branch: 'task/DS-12-x', session_id: 'sid-old', model: 'sonnet', resume: 'killed', resume_why: 'reboot or crash', resumes: 0, stage: '7/9', arm: 'sonnet', ...o });
    return rec.spawns.at(-1).env.AUTOPILOT_EFFORT ?? '-';
  };
  t('DS-1551 a killed Stage 7 session on the drawn model resumes at its effort, and no other does', [await resume({}), await resume({ stage: '4/9' }), await resume({ model: 'haiku', model_fallback: 'sonnet' }), await resume({ arm: null }), await resume({ fix: { try: 1 } })].join(' '), 'high - - - -');
}

// AC4: a handoff start pass.mjs refuses (handoffStart) parks with its reason, starting nothing.
{
  const { state, wt } = dirs();
  const why = 'handed off to "2", which no session starts at, so no session was spawned';
  const { ctx, rec } = spawnCtx(state, { handoffStart: (tk) => ({ stage: String(tk.handoff_stage), refused: why }) });
  await spawnHandoff(ctx, { key: 'DS-8', worktree: wt, handoff_stage: '2' }, { vars: {}, row: 'login=null', line: '' });
  t('AC4 a refused start parks, to be requeued', j(rec.q), j([['set', 'DS-8', 'handoff=null'], ['park', 'DS-8', '--act', 'requeue', why]]));
  t('AC4 and its report line', j(ctx.report.parked), j([`DS-8: ${why}`]));
  t('AC4 and starts nothing', rec.spawns.length, 0);
}

// DS-749: a kept worktree a skill works in (or one opened in Terminal is on its way to) is not set up:
// setup is held under the claim lock by userHold, as by conversationHold, and setup-worktree.sh never runs.
{
  const { state } = dirs();
  const WORKTREES = join(T, 'worktrees-749');
  mkdirSync(join(WORKTREES, 'DS-9'), { recursive: true });
  const rec = { setup: [], holds: [], asked: [] };
  const why = `its worktree ${join(WORKTREES, 'DS-9')} is held: /desk-ticket DS-9 was opened in Terminal, whose shell has not reached the worktree yet`;
  const ctx = {
    state, bin: '/release/bin', main: '/main', E: { HOME: join(T, 'home-749') }, SETUP_FETCH_S: '30', WORKTREES,
    claimCause: () => 'step', conversationHold: () => null,
    userHold: (wt, opts) => { rec.asked.push([wt, opts?.fresh === true]); return why; },
    holdForTalk: (key, talk, cause) => rec.holds.push([key, talk, cause]),
    lastLine: (s) => s, lateTips: () => {}, q: () => true, report: { recovered: [] }, setupTimes: new Map(),
    shOut: (cmd, args) => { rec.setup.push([cmd, ...args]); return { ok: false, out: '' }; },
  };
  const r = setUpWorktree(ctx, { key: 'DS-9', branch: 'feat/DS-9-x' });
  t('DS-749 setup asks userHold with the process list read afresh', j(rec.asked), j([[join(WORKTREES, 'DS-9'), true]]));
  t('DS-749 a worktree a skill holds is not set up', j([r.held, rec.setup]), j([why, []]));
  t('DS-749 and the ticket waits for the next pass', j(rec.holds), j([['DS-9', why, 'step']]));
}

// DS-1427 AC1/AC3: a preflight that fails on an environment outage (pass.mjs envOutage) leaves the handoff and
// the resume as they stand, so the pass a probe start succeeds spawns them again; any other failure fails as before.
{
  const allFail = { failure: '  W_IN   ?        FAIL (wanted OK)', cost: { usd: null, turns: null, skipped: false }, limit: false, allFailed: true };
  for (const outage of [true, false]) {
    const { state, wt } = dirs();
    mkdirSync(join(state, 'handoffs'), { recursive: true });
    writeFileSync(join(state, 'handoffs', 'DS-9.json'), j({ ticket: 'DS-9', criteria: ['AC1: it works'] }));
    const asked = [];
    const { ctx, rec } = spawnCtx(state, { preflightStart: () => allFail, envOutage: (key, o) => { asked.push([key, o.stage]); return outage; } });
    await spawnHandoff(ctx, { key: 'DS-9', worktree: wt, branch: 'task/DS-9-x', handoff_stage: '4b' }, { vars: {}, row: 'login=null', line: '', login: { name: 'own' } });
    const w = outage ? 'DS-1427 AC1 on an outage' : 'DS-1427 AC1 on no outage';
    t(`${w} the handoff asks whether it is one, at its handoff stage`, j(asked), j([['DS-9', '4b']]));
    t(`${w} the handoff is ${outage ? 'held, not failed' : 'failed as before'}`, rec.failed.length, outage ? 0 : 1);
    t(`${w} nothing is written to the queue or started for it`, `${rec.q.length} ${rec.running.length} ${rec.spawns.length}`, '0 0 0');
    t(`${w} its launch line records the refused preflight`, j(launchLines(state, 'DS-9').map((l) => [l.path, l.outcome])), j([['handoff', 'preflight_failed']]));
  }
  const loginDir = join(T, 'login-ds1427');
  mkdirSync(loginDir, { recursive: true });
  for (const outage of [true, false]) {
    const { state, wt } = dirs();
    const { ctx, rec } = spawnCtx(state, { loginDirOf: () => loginDir, ownLogin: { dir: resolve(loginDir), configDir: loginDir }, envOutage: () => outage,
      shOut: (cmd, args) => { rec.spawns.push(args); return { ok: true, out: '[preflight] DS-10\n  W_IN   ?        FAIL (wanted OK)\n  DENY   ?        FAIL (wanted BLOCKED)\n' }; } });
    await resumeKilled(ctx, { key: 'DS-10', worktree: wt, branch: 'task/DS-10-x', session_id: 'sid-old', model: 'opus', resume: 'killed', resume_why: 'reboot or crash', resumes: 0, stage: '7' });
    const w = outage ? 'DS-1427 AC1 on an outage' : 'DS-1427 AC1 on no outage';
    t(`${w} a resume is ${outage ? 'held with its resume kept' : 'failed as before'}`, `${rec.failed.length} ${rec.q.length}`, outage ? '0 0' : '1 0');
    t(`${w} only its preflight ran`, rec.spawns.length, 1);
  }
}

// A resume whose last session is not known to have ended starts nothing and writes nothing, so
// its branch stays held; one whose processes are all gone resumes in its own session as before.
{
  const loginDir = join(T, 'login-ds1870');
  mkdirSync(loginDir, { recursive: true });
  const proc = (pid, ppid, pgid, args) => ({ pid, ppid, pgid, stat: 'S', tty: null, args });
  const run = async (rows, extra = {}) => {
    const { state, wt } = dirs();
    mkdirSync(join(state, 'workers'));
    writeFileSync(join(state, 'workers', 'DS-30.pid'), '4100 sid-30\n');
    const { ctx, rec } = spawnCtx(state, { loginDirOf: () => loginDir, ownLogin: { dir: resolve(loginDir), configDir: loginDir }, processRows: rows, ...extra });
    await resumeKilled(ctx, { key: 'DS-30', worktree: wt, branch: 'feat/DS-30-x', session_id: 'sid-30', model: 'opus', resume: 'pending', resume_why: 'reboot or crash', resumes: 0 });
    return { rec, said: rec.waits.map((w) => w.join(': ')).join(' ') };
  };
  for (const [what, rows, says] of [
    ['a child left in its process group', () => [proc(4180, 1, 4100, 'node build.mjs')], 'pid 4180 is left in process group 4100'],
    ['a process still running its session', () => [proc(4100, 1, 4100, 'bash -c x desk-worker claude --session-id sid-30')], 'pid 4100 still runs session sid-30'],
    ['a process table that cannot be read', () => { throw new Error('ps could not be read'); }, 'the process table could not be read'],
  ]) {
    const { rec, said } = await run(rows);
    t(`DS-1870 AC1 ${what}: no start and no queue write`, j([rec.spawns, rec.running, rec.q, rec.failed]), '[[],[],[],[]]');
    t(`DS-1870 AC1 ${what}: the wait says so, and that the branch stays held`, j([said.startsWith('step: DS-30'), said.includes(says), said.includes('Its branch feat/DS-30-x stays held')]), j([true, true, true]));
  }
  const gone = await run(() => [proc(9, 1, 9, 'node other.mjs')]);
  t('DS-1870 a session whose processes are gone resumes in its own session', j(gone.rec.spawns.map((s) => s.args.at(-1))), j(['preflight', 'sid-30']));
  const rebooted = await run(() => [proc(4100, 1, 4100, 'node other.mjs')], { bootMs: Date.now() + 60_000 });
  t('DS-1870 a group recorded before a restart does not hold the resume', rebooted.rec.spawns.length, 2);
}

// Any new session on the branch (a handoff, a review try in its place, a requeued round) waits
// on the pass's worktree hold while the last session is not known to have ended. So does a resume, which that
// session's own exit record does not free; a checkpoint's new session is checked as it starts.
{
  const { state } = dirs();
  mkdirSync(join(state, 'workers'));
  writeFileSync(join(state, 'workers', 'DS-31.pid'), '4100 sid-31\n');
  const rows = () => [{ pid: 4180, ppid: 1, pgid: 4100, args: 'node build.mjs' }];
  const hold = (over = {}, read = rows) => writerHold({ key: 'DS-31', branch: 'feat/DS-31-x', session_id: 'sid-31', ...over }, { state, bootMs: null, rows: read });
  const why = 'its last session may still write to its branch feat/DS-31-x: pid 4180 is left in process group 4100, which session sid-31 ran in';
  t('DS-1870 AC1 a handoff, a review try and a ticket whose session was cleared are all held', j([{ handoff: 'pending' }, { fix: { kind: 'rereview', pr: 3 } }, { session_id: null }, { location: 'cloud', session_id: null }].map((o) => hold(o))), j([why, why, why, why]));
  t('DS-1870 a ticket with no process left is not held, waiting to resume or not', j([hold({}, () => []), hold({ resume: 'pending' }, () => [])]), j([null, null]));
  writeFileSync(join(state, 'workers', 'DS-31.exit.json'), j({ session: 'sid-31', code: 1 }));
  t('a killed worker\'s resume is held before it takes a slot, though its session\'s exit is on record', j([hold({ resume: 'pending' }), hold()]), j([why, null]));
  t('one with a checkpoint is not', hold({ resume: 'pending', login: { codex: { name: 'pro' } }, checkpoint: { session: 'sid-31' } }), null);
}

// A new session from an interrupted writer's approved checkpoint. A synthetic one: a scratch
// repo, a stubbed process table and a stubbed spawn, so no worker and no provider is reached.
{
  const HOUR = 3_600_000;
  const iso = (ms) => new Date(Date.now() + ms).toISOString();
  const pick = { vars: { AUTOPILOT_LOGIN_DIR: '/own' }, row: 'login=null', line: ' login=own', login: { name: 'own' } };
  const git = (wt, ...args) => execFileSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  const commit = (wt, file, text) => { writeFileSync(join(wt, file), text); git(wt, 'add', file); git(wt, 'commit', '-q', '-m', 'SECRET-SUBJECT'); return git(wt, 'rev-parse', 'HEAD'); };
  const setup = (over = {}, approved = {}) => {
    const { state, wt } = dirs();
    git(wt, 'init', '-q', '-b', 'feat/DS-40-x');
    const base = commit(wt, 'a.txt', 'one\n');
    const cpHead = commit(wt, 'b.txt', 'one\ntwo\n');
    for (const d of ['workers', 'handoffs', 'resume', 'logs', 'parks']) mkdirSync(join(state, d));
    writeFileSync(join(state, 'workers', 'DS-40.pid'), '4200 sid-gone\n');
    // What the interrupted session left, none of which may reach the new one.
    writeFileSync(join(state, 'handoffs', 'DS-40.json'), j({ ticket: 'DS-40', criteria: ['SECRET-HANDOFF'] }));
    writeFileSync(join(state, 'resume', 'DS-40.json'), j({ note: 'SECRET-RESUME' }));
    writeFileSync(join(state, 'logs', 'DS-40.log'), 'SECRET-LOG\n');
    seed(state, 'DS-40');
    const checkpoint = { session: 'sid-gone', branch: 'feat/DS-40-x', head: cpHead, base, stage: '3', tests: '12 of 12 suites pass',
      approved: { by: 'owner', to: 'own', at: iso(-HOUR), expires_at: iso(HOUR), ...approved }, ...over };
    const tk = { key: 'DS-40', worktree: wt, branch: 'feat/DS-40-x', session_id: 'sid-gone', state: 'triaged', prev_park: { question: 'SECRET-PARK' }, cleared: { what: 'SECRET-CLEARED' },
      login: { name: 'codex', codex: { n: 4, name: 'pro' } }, checkpoint };
    const queue = { tickets: { 'DS-40': structuredClone(tk) } };
    const { ctx, rec } = spawnCtx(state, { processRows: () => [], worktreeUsers: () => [] });
    Object.assign(ctx.E, { configValue: (k) => ({ 'dev-port': '3200', 'github-handle': 'owner' }[k] ?? null), readQueueOrNull: () => queue });
    // As pass.mjs recordRunning writes it: the row is the new session's, its checkpoint spent.
    const record = ctx.recordRunning;
    ctx.recordRunning = (key, sets) => { Object.assign(queue.tickets[key], { state: 'running', session_id: 'sid-new', checkpoint: null }); return record(key, sets); };
    return { state, wt, base, cpHead, tk, queue, ctx, rec };
  };

  const s = setup();
  t('a checkpoint start says how it ended', await startFromCheckpoint(s.ctx, s.tk, pick), 'spawned');
  t('DS-1870 AC2 one new session starts, under its own id', j(s.rec.spawns.map((x) => x.args.slice(1))), j([['DS-40', s.wt, 'sid-new', join(s.state, 'briefings', 'DS-40.md')]]));
  t('DS-1870 AC2 it starts at the approved stage and resumes no session', j([s.rec.spawns[0].env.AUTOPILOT_START_STAGE, s.rec.spawns[0].env.AUTOPILOT_RESUME ?? null]), j(['3', null]));
  t('DS-1870 AC2 the write that records it running spends the checkpoint', s.rec.running.length === 1 && s.rec.running[0][1].includes('checkpoint=null') && s.rec.running[0][1].includes('session_id=sid-new'), true);
  const brief = readFileSync(join(s.state, 'briefings', 'DS-40.md'), 'utf8');
  t('DS-1870 AC2 its briefing is the checkpoint, desk\'s own sections and the owner\'s answers, and nothing else', brief, [...head(s.state, 'DS-40'),
    ['## Checkpoint: this session starts at Stage 3', '',
      `An earlier session on this ticket was interrupted and cannot be resumed. owner approved handing you its committed work, and nothing else of that session. You are the only writer on branch feat/DS-40-x, in worktree ${s.wt}, at commit ${s.cpHead}.`, '',
      `Read its change with \`git diff ${s.base}..${s.cpHead}\`. Never open that session's log, transcript, resume file or handoff: take the ticket, this change and the test summary as all that is known, and check the change yourself before you build on it.`, '',
      'Files it changes:', '', '- b.txt (+2 -0)', '', 'Tests, as approved: 12 of 12 suites pass', ''].join('\n'),
    '## Owned\n', '## Triage\n', binding].join('\n'));
  t('DS-1870 AC2 no text of the interrupted session reaches it', /SECRET|sid-gone/.test(brief + j(s.rec.spawns[0].args)), false);
  t('DS-1870 AC2 that session\'s handoff and resume file are moved aside', j(['handoffs', 'resume'].map((d) => [existsSync(join(s.state, d, 'DS-40.json')), existsSync(join(s.state, d, 'DS-40.json.old'))])), j([[false, true], [false, true]]));
  t('DS-1870 AC2 its launch line names the checkpoint path', j(launchLines(s.state, 'DS-40').map((l) => [l.path, l.outcome, l.session])), j([['checkpoint', 'spawned', 'sid-new']]));
  t('a spent checkpoint says no session was recorded', await startFromCheckpoint(s.ctx, s.tk, pick), 'not_recorded');
  t('DS-1870 AC2 a second try finds it spent: still one session, and the running ticket is not parked', j([s.rec.spawns.length, s.rec.q.length, s.rec.waits.at(-1)?.[0]]), j([1, 0, 'rerun']));

  // The checkpoint the person's approval writes (needs-you-checkpoint.mjs) starts one session as this does.
  const made = setup();
  git(made.wt, 'branch', 'main', made.base);
  made.tk.checkpoint = newCheckpoint(made.tk, { base: 'main', by: 'owner', to: 'own' });
  made.queue.tickets['DS-40'].checkpoint = structuredClone(made.tk.checkpoint);
  t('DS-1970 AC1 an approved checkpoint starts one new session', j([await startFromCheckpoint(made.ctx, made.tk, pick), made.rec.spawns.length, made.tk.checkpoint.base === made.base]), j(['spawned', 1, true]));

  const shared = setup();
  Object.assign(shared.ctx, { poolHeld: () => 'another computer owns it', heldBy: () => {} });
  t('a checkpoint start on an account another computer owns waits, its checkpoint kept, with its reason for the why-idle line',
    j([await startFromCheckpoint(shared.ctx, shared.tk, pick), shared.rec.spawns.length, shared.rec.q, shared.ctx.turnedBack]), j(['pool_held', 0, [], { 'DS-40': 'another computer owns it' }]));

  // Every way a checkpoint does not hold: the ticket parks, spent, and no session starts anywhere.
  const parks = async (what, says, { over, approved, edit = () => {}, to = pick } = {}) => {
    const c = setup(over, approved);
    edit(c);
    t(`a checkpoint start refused on ${what} says it parked`, await startFromCheckpoint(c.ctx, c.tk, to), 'parked');
    const parked = c.rec.q.find((a) => a[0] === 'park');
    t(`DS-1870 AC3 ${what}: parked, its checkpoint spent, nothing started`, j([c.rec.spawns.length, c.rec.running.length, c.rec.q[0], parked?.[1]]), j([0, 0, ['set', 'DS-40', 'checkpoint=null', 'resume=null'], 'DS-40']));
    t(`DS-1870 AC3 ${what}: the park says why`, parked?.[2]?.includes(says) ? says : parked?.[2], says);
    return c;
  };
  await parks('a commit since the approval', 'not the approved', { edit: (c) => commit(c.wt, 'c.txt', 'late\n') });
  await parks('an expired approval', 'its approval expired at', { approved: { at: iso(-2 * HOUR), expires_at: iso(-HOUR) } });
  await parks('an approval longer than a day', 'runs longer than 24 hours', { approved: { expires_at: iso(48 * HOUR) } });
  await parks('no approval', 'the owner has not approved it', { over: { approved: null } });
  await parks('an approval by someone else', 'the owner has not approved it', { approved: { by: 'someone' } });
  await parks('another recipient', 'it is approved for own, not spare', { to: { ...pick, login: { name: 'spare' } } });
  await parks('a Codex recipient', 'a Codex worker starts only a build from Stage 0', { to: { ...pick, codex: { name: 'own' } } });
  await parks('a checkpoint of another session', 'is of session sid-other', { over: { session: 'sid-other' } });
  await parks('a checkpoint of another branch', 'is of branch feat/other', { over: { branch: 'feat/other' } });
  await parks('a worktree on another branch', 'is on other, not its branch', { edit: (c) => git(c.wt, 'checkout', '-q', '-b', 'other') });
  await parks('uncommitted work', 'holds 1 uncommitted file', { edit: (c) => writeFileSync(join(c.wt, 'new.txt'), 'x') });
  await parks('no test summary', 'has no test summary', { over: { tests: ' ' } });
  await parks('an unfinished fix try', 'an unfinished fix try', { edit: (c) => { c.tk.fix = { try: 1 }; } });
  await parks('a process left in its group', 'is left in process group 4200', { edit: (c) => { c.ctx.processRows = () => [{ pid: 4201, ppid: 1, pgid: 4200, args: 'node x' }]; } });
  await parks('a process working in its worktree', 'pid 77 works in its worktree', { edit: (c) => { c.ctx.worktreeUsers = () => [{ pid: 77 }]; } });
  await parks('worktree users that cannot be read', 'could not be read', { edit: (c) => { c.ctx.worktreeUsers = () => null; } });
  await parks('no record of its process group', 'no record names the process group', { edit: (c) => unlinkSync(join(c.state, 'workers', 'DS-40.pid')) });
  const late = await parks('a commit landing during the preflight', 'not the approved', { edit: (c) => { const pre = c.ctx.preflightStart; c.ctx.preflightStart = (...a) => { commit(c.wt, 'late.txt', 'x'); return pre(...a); }; } });
  t('DS-1870 AC3 its launch line records that no session was', j(launchLines(late.state, 'DS-40').map((l) => l.outcome)), j(['not_recorded']));
  t('DS-1870 AC3 the interrupted session\'s files stay for inspection', existsSync(join(late.state, 'resume', 'DS-40.json')), true);
  // The files desk leaves untracked (untracked.mjs) are not unsaved work.
  const own = setup();
  mkdirSync(join(own.wt, '.claude'));
  writeFileSync(join(own.wt, '.claude', 'desk-ticket-DS-40.json'), '{}');
  await startFromCheckpoint(own.ctx, own.tk, pick);
  t('DS-1870 desk\'s own untracked files do not refuse it', own.rec.spawns.length, 1);
  // A start that fails, before or after it was recorded running, leaves the interrupted build held and parked.
  const fields = (sets) => Object.fromEntries(sets.map((f) => { const [, k, v] = /^([^=]+)=(.*)$/s.exec(f); try { return [k, JSON.parse(v)]; } catch { return [k, v]; } }));
  const { writer, ...from } = fields(own.rec.running[0][1]).checkpoint_from;
  t('DS-1870 AC3 the running record names the build it took over, and keeps its pid record', j([from, writer.pid, writer.session, writer.at > 0]), j([{ by: 'sid-new', session: 'sid-gone', login: own.tk.login, approved: own.tk.checkpoint.approved }, 4200, 'sid-gone', true]));
  // The new session's wrapper writes over the pid file, then claude refuses to start: the build is held
  // again as pass/advance.mjs holds it, and a second approval starts one session, twice over.
  const refusedOnce = async (edit = () => {}) => {
    const c = setup();
    const refuse = async (n) => {
      await startFromCheckpoint(c.ctx, c.tk, pick);
      const row = Object.assign(c.queue.tickets['DS-40'], fields(c.rec.running[n][1]));
      writeFileSync(join(c.state, 'workers', 'DS-40.pid'), `${4300 + n} sid-new\n`);
      Object.assign(row, fields(heldAgain(takeoverOf(row))), { state: 'triaged', checkpoint: structuredClone(own.tk.checkpoint) });
      Object.assign(row.checkpoint, { head: c.cpHead, base: c.base });
      c.tk = structuredClone(row);
    };
    await refuse(0);
    edit(c);
    return { c, refuse };
  };
  const again = await refusedOnce();
  await again.refuse(1);
  await startFromCheckpoint(again.c.ctx, again.c.tk, pick);
  t('DS-1870 AC3 after a refused start each new approval starts one session', j([again.c.rec.spawns.length, again.c.rec.q.filter((a) => a[0] === 'park')]), j([3, []]));
  for (const [what, says, edit] of [
    ['a process left in the refused session\'s group', 'is left in process group 4300', (c) => { c.ctx.processRows = () => [{ pid: 4301, ppid: 1, pgid: 4300, args: 'node x' }]; }],
    ['a process left in the interrupted session\'s group', 'is left in process group 4200', (c) => { c.ctx.processRows = () => [{ pid: 4201, ppid: 1, pgid: 4200, args: 'node x' }]; }],
    ['a kept record of another session', 'no record names the process group', (c) => { c.tk.checkpoint_from.writer.session = 'sid-x'; }],
  ]) {
    const { c } = await refusedOnce(edit);
    await startFromCheckpoint(c.ctx, c.tk, pick);
    t(`DS-1870 AC1 after a refused start, ${what} still refuses a new approval`, j([c.rec.spawns.length, c.rec.q.find((a) => a[0] === 'park')?.[2].includes(says)]), j([1, true]));
  }
  for (const [what, extra] of [
    ['a refused spawn', { spawnRefusal: () => 'no room' }],
    ['a failed preflight', { envOutage: () => false, preflightStart: () => ({ failure: 'FAIL x', cost: { usd: 0, turns: 0, skipped: false }, limit: false }) }],
  ]) {
    const c = setup();
    Object.assign(c.ctx, extra);
    await startFromCheckpoint(c.ctx, c.tk, pick);
    t(`DS-1870 AC3 ${what} parks, its interrupted build held again, never failed or triaged`, j([c.rec.q[0], c.rec.q[1]?.slice(0, 2), c.rec.failed]),
      j([['set', 'DS-40', 'session_id=sid-gone', `login=${j(c.tk.login)}`, 'checkpoint=null', 'handoff=null', 'resume=null', 'port=null'], ['park', 'DS-40'], []]));
  }
}

// DS-1932 AC9: a later session refused before any worker ran, by the start check or by its endpoint, at its
// preflight or its spawn, parks with the reason, the stage it was at kept for a requeue.
for (const [by, HOLD] of [['the start check', 'Worker held: a fixed non-Fable model cannot be verified; it asked for opencode-go/x with the key file /k'],
  ['its endpoint', 'worker-endpoint: opencode-go/x: config §3 opencode-go does not name x (it names y), so no repo content may be sent to it']]) {
  const loginDir = join(T, 'login-ds1932');
  mkdirSync(loginDir, { recursive: true });
  const never = { envOutage: () => { throw new Error('a refusal is no outage'); } };
  const stageKept = (f) => { if (!f.startsWith('last_round=')) return f; const r = JSON.parse(f.slice('last_round='.length)); return ['last_round', r.stage, r.question.includes(HOLD)]; };
  const said = (rec) => rec.q.map((a) => (a[0] === 'park' ? [...a.slice(0, 4), a[4].includes(`: ${HOLD}. Put right`)] : a.map(stageKept)));
  for (const at of ['preflight', 'spawn']) {
    const { state, wt } = dirs();
    mkdirSync(join(state, 'handoffs'), { recursive: true });
    writeFileSync(join(state, 'handoffs', 'DS-30.json'), j({ ticket: 'DS-30', criteria: ['AC1: it works'] }));
    const extra = at === 'preflight' ? { ...never, preflightStart: () => ({ failure: `FAIL: ${HOLD}\npreflight cost unknown`, cost: { usd: null, turns: null, skipped: false }, limit: false }) }
      : { spawnRefusal: () => `spawn refused — FAIL: ${HOLD} FAIL: DS-30 runs on the endpoint model x — refusing to spawn` };
    const { ctx, rec } = spawnCtx(state, extra);
    await spawnHandoff(ctx, { key: 'DS-30', worktree: wt, branch: 'task/DS-30-x', handoff_stage: '4b' }, { vars: {}, row: 'login=null', line: '', login: { name: 'own' } });
    t(`DS-1932 AC9 a handoff refused by ${by} at its ${at} parks, its stage kept`, j([rec.failed, said(rec), ctx.report.parked.length]),
      j([[], [['set', 'DS-30', 'handoff=null', 'session_id=null', 'port=null', 'spawn_failed=true', ['last_round', '4b', true]], ['park', 'DS-30', '--kind', 'failure', true]], 1]));
    const d = dirs();
    const r = spawnCtx(d.state, { ...(at === 'preflight' ? never : { spawnRefusal: extra.spawnRefusal }), loginDirOf: () => loginDir, ownLogin: { dir: resolve(loginDir), configDir: loginDir } });
    const { shOut } = r.ctx;
    if (at === 'preflight') r.ctx.shOut = (cmd, args, opts) => (args.includes('preflight') ? { ok: false, out: `FAIL: ${HOLD}` } : shOut(cmd, args, opts));
    await resumeKilled(r.ctx, { key: 'DS-31', worktree: d.wt, branch: 'fix/DS-31', session_id: 'sid-31', model: 'opus', resume: 'usage', resumes: 0, stage: '5/9' });
    t(`DS-1932 AC9 so does a resume refused by ${by} at its ${at}`, j([r.rec.failed, said(r.rec)]), j([[], [['set', 'DS-31', 'resume=null', 'port=null', 'spawn_failed=true', ['last_round', '5/9', true]], ['park', 'DS-31', '--kind', 'failure', true]]]));
  }
  // The spawn loop's own starts: a fix try or a round resumed at a later stage parks, new work fails.
  const loop = (extra = {}) => { const sets = []; const { ctx, rec } = spawnCtx(dirs().state, { markFailed: (key, why, o) => sets.push([key, why, o.sets]), ...extra }); return { ctx, rec, sets }; };
  const pre = { failure: `FAIL: ${HOLD}`, cost: { usd: null, turns: null, skipped: false } };
  const a = loop(never);
  t(`DS-1932 AC9 a fix try refused by ${by} at its preflight parks and the loop goes on`, j([await preflightFailed(a.ctx, 'DS-32', pre, { later: true }), a.sets, said(a.rec), a.rec.logged.length]),
    j(['preflight_failed',[], [['set', 'DS-32', 'spawn_failed=true'], ['park', 'DS-32', '--kind', 'failure', true]], 1]));
  const b = loop();
  t(`DS-1932 AC9 a new start refused by ${by} at its preflight fails`, j([await preflightFailed(b.ctx, 'DS-33',{ ...pre, haikuFallback: 'x' }, { later: false }), b.sets.map(([key, why, sets]) => [key, why === `preflight failed, not spawned —\n${pre.failure}`, sets]), b.rec.q]),
    j(['preflight_failed', [['DS-33', true, ['spawn_failed=true', 'preflight_fallback=haiku']]], []]));
  const refused = `spawn refused — FAIL: ${HOLD}`;
  const c = loop();
  await spawnFailed(c.ctx, { key: 'DS-34' }, refused, { later: true, stage: null, tried: true });
  t(`DS-1932 AC9 a fix try refused by ${by} at its spawn parks, its try unspent`, j([c.sets, said(c.rec)]),
    j([[], [['set', 'DS-34', 'session_id=null', 'port=null', 'spawn_failed=true', 'fix.started=null'], ['park', 'DS-34', '--kind', 'failure', true]]]));
  const d = loop();
  await spawnFailed(d.ctx, { key: 'DS-35' }, refused, { later: true, stage: '5', tried: false });
  t(`DS-1932 AC9 a resumed round refused by ${by} at its spawn keeps its stage`, j([d.sets, said(d.rec)]),
    j([[], [['set', 'DS-35', 'session_id=null', 'port=null', 'spawn_failed=true', ['last_round', '5', true]], ['park', 'DS-35', '--kind', 'failure', true]]]));
  const e = loop();
  await spawnFailed(e.ctx, { key: 'DS-36' }, refused, { later: false, stage: null, tried: false });
  t(`DS-1932 AC9 a new start refused by ${by} at its spawn fails`, j([e.sets.map(([key, why, sets]) => [key, why === refused, sets]), e.rec.q]), j([[['DS-36', true, ['session_id=null', 'port=null', 'spawn_failed=true']]], []]));
}
// The key refused between the pass's check and the preflight: the endpoint refuses the preflight's own claude
// (worker-endpoint.mjs runWorker), which spawn-worker.sh quotes on its MODEL line.
{
  const why = 'worker-endpoint: refusing to start DS-38 on opencode-go/x: key_unusable: #3 Go Plus: key refused (OpenCode answered 401)';
  const { ctx, rec } = spawnCtx(dirs().state, { envOutage: () => { throw new Error('a refusal is no outage'); } });
  const stopped = await preflightFailed(ctx, 'DS-38', { failure: `  MODEL  FAIL     (no check answered on --model opencode-go/x — config §3b Worker models names "opencode-go/x"; the CLI said: ${why})\npreflight cost unknown`, cost: {} }, { later: true });
  t('DS-1932 AC9 a later session whose preflight the endpoint refused parks with the reason', j([stopped, rec.failed.length, rec.q.map((a) => a[0]), rec.q[1]?.[4].includes(`: ${why}. Put right`)]), j(['preflight_failed', 0, ['set', 'park'], true]));
}
// Any other failed preflight of a later session is an outage, which stops the loop, or fails it.
for (const outage of [true, false]) {
  const { ctx, rec } = spawnCtx(dirs().state, { envOutage: () => outage });
  t(`DS-1932 a later session's preflight that fails ${outage ? 'on an outage stops the loop' : 'otherwise fails it'}`,
    j([await preflightFailed(ctx, 'DS-37', { failure: 'FAIL (wanted OK)', cost: {} }, { later: true }), rec.failed.length, rec.q.length]), j([outage ? 'env_outage' : 'preflight_failed', outage ? 0 : 1, 0]));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
