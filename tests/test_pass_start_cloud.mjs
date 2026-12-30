// suite: pass start cloud: a ticket's cloud session start, a fix try sent to its session, and giving a session up
// layer: L2
import { ticketNeeds } from '../desk/bin/ticket-needs.mjs';
import {
  CLOUD_NO_ENV_FLAG,
  NO_OWN_ENV,
  cloudFixMsg,
  cloudPrompt,
  cloudSetupRows,
  readPending,
  relayFor,
  shotsRef,
} from '../desk/bin/cloud-worker.mjs';
import { launchEvidence, launchLines } from '../desk/bin/model-router-evidence.mjs';
import { tryLabel } from '../desk/bin/pass/fix-tries.mjs';
import { prUnreads } from '../desk/bin/pass/pr-unread.mjs';
import {
  abandonCloud,
  cloudFixHead,
  listForArchive,
  repoCloudGap,
  sendCloudFix,
  spawnCloud,
} from '../desk/bin/pass/start-cloud.mjs';
import { applySet } from '../desk/bin/queue-writer.mjs';
import { scratch } from './scratch.mjs';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
// Every time a write records, as the times differ from run to run.
const at = (x) => j(x).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, '<at>');

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cloud');
const T = scratch('desk-start-cloud-');
const MAIN = join(T, 'main');
mkdirSync(MAIN, { recursive: true });
const SESSION = 'session_01Vy49H7Z4T3CSgAhSxsuhqj';
const URL = `https://claude.ai/code/${SESSION}?from=cli&m=0`;

// The installed desk release, which each session is brought to.
const DESK = 'd'.repeat(40);
process.env.DESK_HOME = join(T, 'desk');
mkdirSync(process.env.DESK_HOME, { recursive: true });
const install = (commit) => writeFileSync(join(process.env.DESK_HOME, 'installed.json'), JSON.stringify({ commit, dirty: false, at: '2026-12-01T00:00:00.000Z', from: null }));
install(DESK);

// A fake claude first on PATH: it records each call's arguments and answers as the real CLI does, so no
// session is started and nothing is sent. FAKE_CLAUDE=refuse refuses a start, =gone says the session is gone,
// =envrefuse refuses the --environment it is given, and =old is a CLI whose --help lists no --environment.
// `--help` is answered, not recorded as a call.
const BIN = join(T, 'bin');
const CALLS = join(T, 'calls');
mkdirSync(BIN, { recursive: true });
writeFileSync(join(BIN, 'claude'), [
  '#!/bin/sh',
  'if [ "$1" = --help ]; then echo "Options:"; [ "$FAKE_CLAUDE" = old ] || echo "  --environment <environment_id>  Create a cloud session in this environment"; exit 0; fi',
  `n=$(ls "${CALLS}" | wc -l | tr -d ' ')`,
  `printf '%s\\0' "$@" > "${CALLS}/$((n + 1))"`,
  'case "$FAKE_CLAUDE" in',
  `  refuse) cat "${join(FIX, 'print-refused.txt')}" >&2; exit 1 ;;`,
  '  gone) echo "Error: session $4 not found" >&2; exit 1 ;;',
  '  envrefuse) echo "Error: environment env_01Widgets not found" >&2; exit 1 ;;',
  'esac',
  `if [ "$1" = -p ]; then cat "${join(FIX, 'send-json.json')}"; else cat "${join(FIX, 'created.txt')}"; fi`,
  '',
].join('\n'));
chmodSync(join(BIN, 'claude'), 0o755);
process.env.PATH = `${BIN}:${process.env.PATH}`;
// The calls the fake claude took since the last read, each as its argument list.
const calls = () => {
  mkdirSync(CALLS, { recursive: true });
  const files = readdirSync(CALLS).sort((a, b) => a - b);
  const got = files.map((f) => readFileSync(join(CALLS, f), 'utf8').split('\0').slice(0, -1));
  for (const f of files) rmSync(join(CALLS, f));
  return got;
};

let n = 0;
const stateDir = () => { const s = join(T, `state-${++n}`); mkdirSync(join(s, 'tickets'), { recursive: true }); return s; };

// The repo's own environment, as config §3b "Cloud environment" names it (DS-1480).
const OWN_ENV = { name: 'widgets', id: 'env_01Widgets', ids: ['env_01Widgets'], db: false, browser: false, services: [] };
const RULES = { author: { name: 'Ada Lovelace', email: 'ada@example.com' }, prTitle: 'type(scope): description', prBody: null, mergeMethod: 'squash', noAttribution: false };
// The context pass.mjs builds, with every process and queue write stubbed and recorded but the fake claude.
const cloudCtx = (state, extra = {}) => {
  const rec = { q: [], running: [], waits: [], late: [], acted: [] };
  const ctx = {
    state, dry: false, main: MAIN, DEFAULT_BRANCH: 'main', GH_REPO: 'acme/widgets', PASS_AT: '2026-12-01T00:00:00.000Z',
    E: {
      ticketKind: () => ({ kind: 'slug' }),
      cloudEnvironment: () => OWN_ENV,
      cloudEnvSharers: () => [],
      configValue: (k) => ({ 'pr-title': 'type(scope): description', 'merge-method': 'squash', 'ai-attribution': 'allowed' }[k] ?? null),
      configValues: (k) => (k === 'test-cmd' ? ['bash tests/run.sh'] : null),
      declaredValue: () => null,
      isNone: (v) => v === 'none' || (Array.isArray(v) && v.length === 1 && v[0] === 'none'),
      attributionForbidden: (v) => v === 'forbidden',
      gitAuthor: () => RULES.author,
      permission: () => 'yes',
      parseWorkerEffort: () => ({}),
    },
    report: { parked: [], spawned: [], advanced: [], stalled: [] },
    q: (...args) => { rec.q.push(args); return ''; },
    recordRunning: (key, sets, what) => { rec.running.push([key, sets, what]); return true; },
    shOut: (cmd, args) => (cmd === 'gh' ? { ok: true, out: j({ headRefOid: 'abc1234def' }) }
      : { ok: false, out: 'fatal: path \'.claude/settings.json\' does not exist in \'origin/main\'' }),
    sh: () => '',
    UNREADS: prUnreads(() => null),
    leverFor: () => null,
    competingFor: () => ({ theirs: [], own: [] }),
    handoffStart: (tk) => ({ stage: String(tk.handoff_stage), refused: null }),
    sayWait: (cause, line) => rec.waits.push([cause, line]),
    keepMergedPr: () => [],
    lateCloudPush: (...a) => rec.late.push(a),
    fixStarted: () => [],
    runningKeys: new Set(),
    cloudKeys: new Set(),
    reviewKeys: new Set(),
    actedOn: (tk) => rec.acted.push(tk.key),
    REPO_LOGIN: { name: 'main' },
    cloudLoginPast: () => null,
    cloudEnv: () => process.env,
    cloudOn: (c) => ` on login ${c.login.name}`,
    cloudEtaOf: () => null,
    cloudSpawned: 0,
    envOutage: () => false,
    ...extra,
  };
  return { ctx, rec };
};
const pick = { login: { name: 'main' }, email: 'ada@example.com', vars: {} };
calls();

// A cloud route without a qualified adapter cannot enter the running state.
{
  const state = stateDir();
  writeFileSync(join(state, 'tickets', 'K-1.md'), '# K-1\n\nAC1: it works\n');
  const { ctx, rec } = cloudCtx(state);
  spawnCloud(ctx, { key: 'K-1', branch: 'task/K-1-x' }, pick);
  t('DS-1856 a cloud ticket is parked before it is marked running', `${rec.running.length} ${ctx.report.parked.length} ${calls().length}`, '0 1 0');
  t('DS-1856 its park names the policy hold', rec.q.some(([verb, , flag, act, why]) => verb === 'park' && flag === '--act' && act === 'requeue' && why.includes('fixed non-Fable model cannot be verified')), true);
  t('DS-1856 no cloud slot or launch evidence was consumed', `${ctx.cloudSpawned} ${ctx.runningKeys.has('K-1')} ${launchLines(state, 'K-1').length}`, '0 false 0');
}

// A cloud start the CLI refuses records that outcome, still unobserved.
{
  const state = stateDir();
  writeFileSync(join(state, 'tickets', 'K-16.md'), '# K-16\n');
  const { ctx } = cloudCtx(state);
  process.env.FAKE_CLAUDE = 'refuse';
  spawnCloud(ctx, { key: 'K-16', branch: 'task/K-16-x' }, pick);
  delete process.env.FAKE_CLAUDE;
  calls();
  t('DS-1856 a policy hold consumes no launch attempt', launchLines(state, 'K-16').length, 0);
}

// AC2: a dry run records nothing and starts nothing, but counts the start.
{
  const { ctx, rec } = cloudCtx(stateDir(), { dry: true });
  writeFileSync(join(ctx.state, 'tickets', 'K-1.md'), '# K-1\n');
  spawnCloud(ctx, { key: 'K-1', branch: 'task/K-1-x' }, pick);
  t('AC2 a dry run writes nothing and calls no claude', `${rec.q.length} ${rec.running.length} ${calls().length}`, '0 0 0');
  t('AC2 and says so', j(ctx.report.spawned), j(['K-1 (dry run: no cloud session started)']));
  t('AC2 and counts it', ctx.cloudSpawned, 1);
}

// AC2: one placed in the cloud before the effort lever went on parks, starting nothing.
{
  const { ctx, rec } = cloudCtx(stateDir(), { leverFor: (name) => name === 'effort' });
  spawnCloud(ctx, { key: 'K-1', branch: 'task/K-1-x' }, pick);
  t('AC2 an effort-pinned ticket parks, to be requeued, with the merge-base\'s line', rec.q.length === 1 && j(rec.q[0].slice(0, 4)) === j(['park', 'K-1', '--act', 'requeue']) && rec.q[0][4].startsWith('cloud worker did not start — '), true);
  t('AC2 and starts nothing', `${rec.running.length} ${calls().length}`, '0 0');
}

// DS-1480: a session starts only in the repo's own environment. Without one, a first session goes back to
// wait for a local worker, placed here and saying why, and claude --cloud is never run.
// The reason such a ticket has where no local worker takes it that pass.
const handedBack = (key, why) => j({ [key]: `not started in the cloud, since ${why}, so it waits to start on this computer` });
const localPlace = (key, why) => j([['set', key, 'state=triaged', 'stage=null', 'location=auto', 'requeued_at=<at>', `start_place=${j({ where: 'local', why, at: '<at>' })}`]]);
{
  const { ctx, rec } = cloudCtx(stateDir(), { E: { ...cloudCtx('').ctx.E, cloudEnvironment: () => ({ ...OWN_ENV, id: null }) } });
  spawnCloud(ctx, { key: 'K-6', branch: 'task/K-6-x' }, pick);
  t('DS-1480 AC2 with no environment id the ticket is placed here, saying the repo has none of its own', at(rec.q), localPlace('K-6', NO_OWN_ENV));
  t('DS-1480 AC2 and no session is started, recorded running, parked or counted', `${calls().length} ${rec.running.length} ${ctx.report.parked.length} ${ctx.cloudSpawned}`, '0 0 0 0');
  t('DS-1480 AC2 the report says it runs here', ctx.report.advanced[0], `K-6: not started in the cloud: ${NO_OWN_ENV}. It runs on this computer instead`);
  t('DS-1965 AC2 being handed back is its reason for not starting', j(ctx.turnedBack ?? null), handedBack('K-6', NO_OWN_ENV));
  const dry = cloudCtx(stateDir(), { dry: true, E: ctx.E }).ctx;
  spawnCloud(dry, { key: 'K-6', branch: 'task/K-6-x' }, pick);
  t('DS-1965 AC2 in a dry run too', j(dry.turnedBack ?? null), handedBack('K-6', NO_OWN_ENV));
}
// A design no cloud session could read hands its ticket back past the policy hold, so this one start runs in
// a module instance of its own with that hold lifted, as do the DS-2124 handoffs below. It starts nothing.
const qualifiedUrl = new globalThis.URL('../desk/bin/pass/start-cloud.mjs?qualified', import.meta.url).href;
const policyUrl = new globalThis.URL('../desk/bin/worker-policy.mjs', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, next) {
  const found = next(specifier, context);
  return context.parentURL === qualifiedUrl && found.url === policyUrl ? { url: 'data:text/javascript,export const claudeHold=()=>null', shortCircuit: true } : found;
} });
const qualified = await import(qualifiedUrl);
hook.deregister();
{
  const { ctx, rec } = cloudCtx(stateDir());
  writeFileSync(join(ctx.state, 'tickets', 'K-17.md'), '# K-17\n\n## Design\nhttps://claude.ai/design/p/nowhere\n');
  process.env.DESK_DESIGN_DIR = 'docs/design';
  qualified.spawnCloud(ctx, { key: 'K-17', branch: 'task/K-17-x' }, pick);
  delete process.env.DESK_DESIGN_DIR;
  const why = 'no design ref or copy on main holds https://claude.ai/design/p/nowhere, which it links, so a cloud session could not read it';
  t('DS-1965 AC2 a ticket handed back over a design no cloud session could read is placed here', at(rec.q), localPlace('K-17', why));
  t('DS-1965 AC2 and that is its reason for not starting', j(ctx.turnedBack ?? null), handedBack('K-17', why));
  t('DS-1965 AC2 and it starts no session', `${calls().length} ${rec.running.length}`, '0 0');
}
{
  const { ctx, rec } = cloudCtx(stateDir());
  process.env.FAKE_CLAUDE = 'old';
  spawnCloud(ctx, { key: 'K-7', branch: 'task/K-7-x' }, pick);
  delete process.env.FAKE_CLAUDE;
  t('DS-1480 AC5 a CLI whose --help lists no --environment keeps the ticket here, saying it cannot name an environment', at(rec.q), localPlace('K-7', CLOUD_NO_ENV_FLAG));
  t('DS-1480 AC5 and starts no session', `${calls().length} ${rec.running.length}`, '0 0');
}
{
  const { ctx, rec } = cloudCtx(stateDir(), { E: { ...cloudCtx('').ctx.E, cloudEnvSharers: () => ['acme/api'] } });
  spawnCloud(ctx, { key: 'K-8', branch: 'task/K-8-x' }, pick);
  t('DS-1480 AC3 an environment another repo at cloud names too keeps the ticket here, naming that repo', at(rec.q),
    localPlace('K-8', 'cloud environment env_01Widgets is acme/api\'s too (config §3b "Cloud environment"), and each repo needs one of its own'));
  t('DS-1480 AC3 and starts no session', calls().length, 0);
}
{
  const asked = [];
  const { ctx, rec } = cloudCtx(stateDir(), { E: { ...cloudCtx('').ctx.E, cloudEnvironment: () => ({ ...OWN_ENV, ids: ['env_01Widgets', 'env_01Copy'] }), cloudEnvSharers: (ids) => { asked.push(ids); return ['acme/api']; } } });
  spawnCloud(ctx, { key: 'K-8', branch: 'task/K-8-x' }, pick);
  t('DS-1916 every id the row names is checked against the other repos, and named', `${j(asked)} ${rec.q[0].at(-1).includes('cloud environment env_01Widgets or env_01Copy is acme/api\'s too')}`, `${j([['env_01Widgets', 'env_01Copy']])} true`);
}
// Explicit environments do not qualify a blocked adapter or trigger a second route.
{
  const { ctx, rec } = cloudCtx(stateDir());
  process.env.FAKE_CLAUDE = 'envrefuse';
  spawnCloud(ctx, { key: 'K-9', branch: 'task/K-9-x' }, pick);
  spawnCloud(ctx, { key: 'K-10', branch: 'task/K-10-x' }, pick);
  delete process.env.FAKE_CLAUDE;
  t('DS-1856 both tickets wait without starting or dropping their environment', `${rec.running.length} ${ctx.report.parked.length} ${calls().length} ${ctx.cloudSpawned}`, '0 2 0 0');
}
// A handoff, or a fix try on its cloud PR, with no environment of its own stays local too: pinned here, not
// parked and never begun afresh, so a local worker carries it on from its pushed branch.
const pinnedHere = (key, why) => ['set', key, 'location=local', `start_place=${j({ where: 'local', why, at: '<at>' })}`];
{
  const { ctx, rec } = cloudCtx(stateDir(), { E: { ...cloudCtx('').ctx.E, cloudEnvironment: () => null } });
  mkdirSync(join(ctx.state, 'handoffs'), { recursive: true });
  writeFileSync(join(ctx.state, 'handoffs', 'K-11.json'), j({ ticket: 'K-11', criteria: ['AC1: it works'] }));
  spawnCloud(ctx, { key: 'K-11', branch: 'task/K-11-x', state: 'triaged', handoff: 'pending', handoff_stage: 7 }, pick, { handoff: true });
  t('DS-1480 AC2 a handoff with no environment id is pinned here, saying why, not parked', at(rec.q), j([pinnedHere('K-11', NO_OWN_ENV)]));
  t('DS-1965 AC2 and being handed back is its reason for not starting', j(ctx.turnedBack ?? null), handedBack('K-11', NO_OWN_ENV));
  t('DS-1480 AC2 and starts nothing or parks', `${calls().length} ${rec.running.length} ${ctx.report.parked.length}`, '0 0 0');
  t('DS-1480 AC2 the report says it runs here', ctx.report.advanced[0],
    `K-11: its handoff not started in the cloud: ${NO_OWN_ENV}. Pinned to this computer (queue.mjs set K-11 location=auto clears that), where a local worker carries it on`);
}
{
  const { ctx, rec } = cloudCtx(stateDir());
  process.env.FAKE_CLAUDE = 'old';
  spawnCloud(ctx, { key: 'K-13', branch: 'task/K-13-x', location: 'cloud', result: { pr: 5 }, fix: { kind: 'review', pr: 5, try: 1 } }, pick);
  delete process.env.FAKE_CLAUDE;
  t('DS-1480 AC5 a fix try on its cloud PR with a CLI that cannot name an environment is pinned here, not parked',
    `${at(rec.q) === j([pinnedHere('K-13', CLOUD_NO_ENV_FLAG)])} ${calls().length} ${ctx.report.parked.length}`, 'true 0 0');
  t('DS-1480 AC5 the report names the try and its PR', ctx.report.advanced[0].startsWith('K-13: its ') && ctx.report.advanced[0].includes(` on PR #5 not started in the cloud: ${CLOUD_NO_ENV_FLAG}. Pinned to this computer`), true);
}
// DS-2124: no cloud session, which cannot park, takes on a handoff another author's open PR names: a
// worker here does. One whose PRs could not be searched waits.
{
  const handed = (found) => {
    const { ctx, rec } = cloudCtx(stateDir(), { competingFor: () => found });
    mkdirSync(join(ctx.state, 'handoffs'), { recursive: true });
    writeFileSync(join(ctx.state, 'handoffs', 'K-14.json'), j({ ticket: 'K-14', criteria: ['AC1: it works'] }));
    qualified.spawnCloud(ctx, { key: 'K-14', branch: 'task/K-14-x', state: 'triaged', handoff: 'pending', handoff_stage: 7 }, pick, { handoff: true });
    return { ctx, rec };
  };
  const theirs = handed({ theirs: [{ number: 51, author: 'grace', head: 'x' }], own: [] });
  t('DS-2124 AC3 a handoff another author\'s PR names is pinned here, naming that PR', at(theirs.rec.q), j([pinnedHere('K-14', 'PR #51 by grace already names it')]));
  const failed = handed({ failed: 'HTTP 502' });
  t('DS-2124 AC6 one whose search failed waits for the next pass, not the person, its row untouched', j([failed.rec.q, failed.rec.waits.map(([cause, l]) => [cause, l.includes('(HTTP 502), which is not proof there is none')])]), j([[], [['rerun', true]]]));
  t('DS-2124 and neither starts or parks', `${calls().length} ${theirs.rec.running.length + failed.rec.running.length} ${theirs.ctx.report.parked.length + failed.ctx.report.parked.length}`, '0 0 0');
}
// A blocked handoff is not launched, requeued as fresh, or counted as an environment outage.
{
  const { ctx, rec } = cloudCtx(stateDir(), { envOutage: () => { throw new Error('a policy hold is not an environment outage'); } });
  writeFileSync(join(ctx.state, 'tickets', 'K-12.md'), '# K-12\n');
  mkdirSync(join(ctx.state, 'handoffs'), { recursive: true });
  writeFileSync(join(ctx.state, 'handoffs', 'K-12.json'), j({ ticket: 'K-12', criteria: ['AC1: it works'] }));
  const ticket = { key: 'K-12', branch: 'task/K-12-x', state: 'triaged', handoff: 'pending', handoff_stage: 7, pinned: 'login-trust:main' };
  spawnCloud(ctx, ticket, pick, { handoff: true });
  t('DS-1856 a held handoff is not marked running or called an outage', `${rec.running.length} ${ctx.report.parked.length} ${calls().length}`, '0 1 0');
  t('DS-1856 its existing handoff and ownership are retained', [ticket.handoff, ticket.pinned].join('|'), 'pending|login-trust:main');
}
// AC3: a fix try on a cloud PR, sent to its own session.
const cloudOf = (key) => ({ session: SESSION, url: URL, name: `widgets-ticket-${key}`, started: '2026-11-30T00:00:00.000Z', login: { name: 'main', email: 'ada@example.com', config_dir: null } });
const fix = { try: 1, of: 3, kind: 'review', pr: 12 };
{
  const { ctx, rec } = cloudCtx(stateDir());
  const tk = { key: 'K-2', branch: 'task/K-2-x', stage: 'cloud', result: { pr: 12 }, cloud: cloudOf('K-2'), fix };
  sendCloudFix(ctx, tk);
  t('DS-1856 a cloud fix waits on its existing session without state writes or inference', `${rec.running.length} ${rec.q.length} ${calls().length} ${rec.waits.length}`, '0 0 0 1');
  t('DS-1856 the policy wait does not abandon a live session', tk.cloud.abandoned_at ?? null, null);
}
// With no full commit installed, no session starts and none is sent a fix try, each saying why.
{
  install('release-2026-11');
  const why = 'the installed desk release (release-2026-11) is no full commit, so no cloud session can be brought to it (install desk from a git checkout)';
  const { ctx, rec } = cloudCtx(stateDir());
  spawnCloud(ctx, { key: 'K-15', branch: 'task/K-15-x' }, pick);
  t('DS-1586 AC3 the ticket is placed here, saying why', at(rec.q), localPlace('K-15', why));
  sendCloudFix(ctx, { key: 'K-2', branch: 'task/K-2-x', cloud: cloudOf('K-2'), fix });
  t('DS-1586 AC3 a fix try for a live session waits, saying why', rec.waits.length === 1 && rec.waits[0][1].includes(`was not sent to its cloud session ${URL}, since ${why}`), true);
  t('DS-1586 AC3 nothing is started, sent or recorded running', `${calls().length} ${rec.running.length}`, '0 0');
  t('DS-1586 AC3 the pass reads it as a gap for the whole repo', j(repoCloudGap({}, null)), j({ why }));
  t('DS-1586 AC3 after a subscription no cloud session runs on', repoCloudGap({ codex: { name: 'pro' } }, null)?.why, 'this repo codes on Codex pro, and no cloud session runs on Codex');
  install(DESK);
  t('DS-1586 AC3 a full commit installed is no gap', repoCloudGap({}, null), null);
}

// A policy refusal cannot count as proof that a session has ended.
{
  const { ctx, rec } = cloudCtx(stateDir());
  const tk = { key: 'K-4', branch: 'task/K-4-x', stage: 'cloud', result: { pr: 12 }, cloud: cloudOf('K-4'), fix };
  process.env.FAKE_CLAUDE = 'gone';
  sendCloudFix(ctx, tk);
  delete process.env.FAKE_CLAUDE;
  t('DS-1856 an unqualified send makes no request or archive record', `${calls().length} ${readPending(ctx.state).length} ${rec.q.length}`, '0 0 0');
  t('DS-1856 its next step is a policy wait, not a failed send retry', rec.waits[0]?.[0], 'step');
}

// A session on a login at its limit is sent nothing until that login's reset, and never given up on
// for a writer on another Claude login: the try stays queued for its own session.
{
  const { ctx, rec } = cloudCtx(stateDir(), { cloudLoginPast: () => 'login main is at the weekly usage limit' });
  sendCloudFix(ctx, { key: 'K-5', branch: 'task/K-5-x', cloud: cloudOf('K-5'), fix });
  t('AC1 a session past its share is not given up on: nothing is written', j(rec.q), '[]');
  t('AC1 and sends nothing', `${rec.running.length} ${calls().length}`, '0 0');
  t('AC1 said as waiting for the usage reset, naming its limit', j([rec.waits[0]?.[0], rec.waits[0]?.[1].includes('login main is at the weekly usage limit') && rec.waits[0]?.[1].endsWith('It stays queued for that session until the limit lifts')]), j(['usage-reset', true]));
}
// A session an older desk started on a Claude fallback login, not at a limit, is kept as any other
// is: it waits on the adapter's hold, not given up on for a new writer. tests/test_pass_spawns_cloud.sh,
// which lifts that hold, checks that the try is then sent on the session's own login.
{
  const { ctx, rec } = cloudCtx(stateDir());
  const c = { ...cloudOf('K-5'), login: { ...cloudOf('K-5').login, name: 'spare', config_dir: join(T, 'spare'), fallback: true } };
  sendCloudFix(ctx, { key: 'K-5', branch: 'task/K-5-x', cloud: c, fix });
  t('AC2 a session on a retired fallback is not given up on: nothing is written or sent', `${rec.q.length} ${rec.running.length} ${calls().length}`, '0 0 0');
  t('AC2 and its try waits for its own session', j(rec.waits.map(([cause, line]) => [cause, line.endsWith('its existing session is kept')])), j([['step', true]]));
}

// AC4: a cloud ticket given up on is marked abandoned and listed for the person to archive.
{
  const { ctx, rec } = cloudCtx(stateDir());
  const tk = { key: 'K-6', cloud: { ...cloudOf('K-6'), fix: { ...fix, head: 'abc', sent_at: '2026-11-30T00:00:00.000Z' } } };
  const said = abandonCloud(ctx, tk, null);
  t('AC4 its cloud record loses the try and gains when it was abandoned, as at the merge-base', at(rec.q),
    at([['set', 'K-6', `cloud=${j({ ...cloudOf('K-6'), abandoned_at: 'x' }).replace('"x"', '"2000-01-01T00:00:00.000Z"')}`]]));
  t('AC4 the ticket in hand carries it', at(tk.cloud), at({ ...cloudOf('K-6'), abandoned_at: '2000-01-01T00:00:00.000Z' }));
  t('AC4 it is archived: on needs-you\'s list', at(readPending(ctx.state)), at([{ key: 'K-6', session: SESSION, name: 'widgets-ticket-K-6', url: URL, at: '2000-01-01T00:00:00.000Z' }]));
  t('AC4 and the report says so', said, `its cloud session ${URL} is recorded abandoned, and needs-you asks you to archive it`);
  t('AC4 listing it again keeps one row', `${listForArchive(ctx, tk)} ${readPending(ctx.state).length}`, `its cloud session ${URL} is recorded abandoned, and needs-you asks you to archive it 1`);
  t('AC4 one with no URL recorded is marked but not listed', listForArchive(ctx, { key: 'K-7', cloud: { session: SESSION } }), `its cloud session ${SESSION} is recorded abandoned`);
  t('AC4 and sends nothing', calls().length, 0);
}

// DS-1942 AC3: the head read before a fix try goes out. A failure is noted though the PR's status answered
// in the same pass, and a head read ends it.
{
  const tk = { key: 'K-8', fix: { ...fix, pr: 12 } };
  const { ctx } = cloudCtx(stateDir(), { shOut: () => ({ ok: false, out: 'gh: x\nHTTP 502' }) });
  ctx.UNREADS.got({ key: 'K-8', pr: 12 });
  t('DS-1942 AC3 a failed head read is said to its caller and noted as unread', j([cloudFixHead(ctx, tk), [...ctx.UNREADS.notes]]),
    j([{ why: 'HTTP 502' }, [['K-8', { pr: 12, draft: false, hold: null, why: 'HTTP 502' }]]]));
  ctx.shOut = () => ({ ok: true, out: '{"headRefOid":"abc"}' });
  t('DS-1942 AC3 one that answers drops the note', j([cloudFixHead(ctx, tk), ctx.UNREADS.notes.size, ctx.UNREADS.read.has('12')]), j([{ head: 'abc' }, 0, true]));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
