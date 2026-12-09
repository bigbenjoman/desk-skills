// suite: pass start cloud: a ticket's cloud session start, a fix try sent to its session, and giving a session up
// layer: L2
import {
  cloudFixMsg,
  cloudPrompt,
  readPending,
  relayFor,
  shotsRef,
} from '../desk/bin/cloud-worker.mjs';
import { tryLabel } from '../desk/bin/pass/fix-tries.mjs';
import {
  abandonCloud,
  listForArchive,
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

// A fake claude first on PATH: it records each call's arguments and answers as the real CLI does, so no
// session is started and nothing is sent. FAKE_CLAUDE=refuse refuses a start, =gone says the session is gone.
const BIN = join(T, 'bin');
const CALLS = join(T, 'calls');
mkdirSync(BIN, { recursive: true });
writeFileSync(join(BIN, 'claude'), [
  '#!/bin/sh',
  `n=$(ls "${CALLS}" | wc -l | tr -d ' ')`,
  `printf '%s\\0' "$@" > "${CALLS}/$((n + 1))"`,
  'case "$FAKE_CLAUDE" in',
  `  refuse) cat "${join(FIX, 'print-refused.txt')}" >&2; exit 1 ;;`,
  '  gone) echo "Error: session $4 not found" >&2; exit 1 ;;',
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

const RULES = { author: { name: 'Ada Lovelace', email: 'ada@example.com' }, prTitle: 'type(scope): description', prBody: null, mergeMethod: 'squash', noAttribution: false };
// The context pass.mjs builds, with every process and queue write stubbed and recorded but the fake claude.
const cloudCtx = (state, extra = {}) => {
  const rec = { q: [], running: [], waits: [], late: [], acted: [] };
  const ctx = {
    state, dry: false, main: MAIN, DEFAULT_BRANCH: 'main', GH_REPO: 'acme/widgets', PASS_AT: '2026-12-01T00:00:00.000Z',
    E: {
      ticketKind: () => ({ kind: 'slug' }),
      cloudEnvironment: () => null,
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
    leverFor: () => null,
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
    fallbackCloudFailed: null,
    envOutage: () => false,
    ...extra,
  };
  return { ctx, rec };
};
const pick = { login: { name: 'main' }, email: 'ada@example.com', vars: {} };
calls();

// AC2: a cloud-able ticket starts one cloud session, with the merge-base's queue writes and request.
{
  const state = stateDir();
  writeFileSync(join(state, 'tickets', 'K-1.md'), '# K-1\n\nAC1: it works\n');
  const { ctx, rec } = cloudCtx(state);
  delete process.env.FAKE_CLAUDE;
  spawnCloud(ctx, { key: 'K-1', branch: 'task/K-1-x' }, pick);
  t('AC2 nothing parked or waiting', `${ctx.report.parked.length} ${rec.waits.length}`, '0 0');
  t('AC2 it is recorded running in the cloud before the session starts, as at the merge-base', at(rec.running),
    j([['K-1', ['stage=cloud', 'location=cloud', 'cloud={"started":"<at>"}', 'session_id=null', 'port=null', 'result=null', 'draft_pr=null', 'spawn_failed=null',
      'images_uploaded=null', 'images_reported=null', 'images_dir=null'], 'no cloud session was started']]));
  t('AC2 then its session and the time it spawned, as at the merge-base', at(rec.q), j([
    ['set', 'K-1', `cloud={"session":"${SESSION}","url":"${URL}","name":"widgets-ticket-K-1","started":"<at>","login":{"name":"main","email":"ada@example.com","config_dir":null}}`],
    ['set', 'K-1', 'spawned_at=<at>'],
  ]));
  const started = JSON.parse(rec.running[0][1][2].slice('cloud='.length)).started;
  const prompt = cloudPrompt({ key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'task/K-1-x', text: '# K-1\n\nAC1: it works\n', tests: ['bash tests/run.sh'], rules: RULES,
    review: null, env: null, needs: null, setup: null, shots: shotsRef('task/K-1-x', started), handoff: null });
  const started1 = calls();
  t('AC2 one session request: the ticket\'s prompt, named, in Auto, and no follow-up sent', j(started1),
    j([['--cloud', prompt, '--name', 'widgets-ticket-K-1', '--permission-mode', 'auto']]));
  t('DS-1444 AC6 a pass at Worker location cloud starts no smoke session: no smoke prompt, probe ref, --model or --effort',
    started1.flat().some((a) => a.includes('Smoke-test this cloud environment') || a.includes('refs/desk-usage/') || a === '--model' || a === '--effort'), false);
  t('AC2 the report line is the merge-base\'s', j(ctx.report.spawned), j([`K-1 in a cloud session on ada@example.com (login main): ${URL}`]));
  t('AC2 it counts as a cloud session started, running in the cloud', `${ctx.cloudSpawned} ${ctx.runningKeys.has('K-1')} ${ctx.cloudKeys.has('K-1')} ${rec.acted}`, '1 true true K-1');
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
  t('AC2 an effort-pinned ticket parks with the merge-base\'s line', rec.q.length === 1 && rec.q[0][0] === 'park' && rec.q[0][2].startsWith('cloud worker did not start — '), true);
  t('AC2 and starts nothing', `${rec.running.length} ${calls().length}`, '0 0');
}

// AC2: a first session the fallback login could not start goes back to wait for a local worker, and every
// cloud-able ticket after it this pass runs here (the context's fallbackCloudFailed).
{
  const { ctx, rec } = cloudCtx(stateDir());
  writeFileSync(join(ctx.state, 'tickets', 'K-3.md'), '# K-3\n');
  process.env.FAKE_CLAUDE = 'refuse';
  spawnCloud(ctx, { key: 'K-3', branch: 'task/K-3-x' }, { login: { name: 'spare' }, email: null, vars: {}, fallback: true });
  delete process.env.FAKE_CLAUDE;
  t('AC2 a failed fallback start puts cloud back and requeues it here, as at the merge-base', at(rec.q), j([
    ['set', 'K-3', 'cloud=null'],
    ['set', 'K-3', 'state=triaged', 'stage=null', 'location=auto', 'requeued_at=<at>', 'start_place={"where":"local","why":"the fallback login spare could not start a cloud session","at":"<at>"}'],
  ]));
  t('AC2 and the context records why for the rest of the pass', ctx.fallbackCloudFailed?.why.startsWith('a cloud start on claude spare failed ('), true);
  t('AC2 it is not parked or counted', `${ctx.report.parked.length} ${ctx.cloudSpawned}`, '0 0');
  calls();
}

// DS-1427 AC4: a cloud start that fails on an environment outage (pass.mjs envOutage) is not parked as a question:
// the ticket is put back as it was read, so the pass a probe start succeeds starts it again.
{
  const { ctx, rec } = cloudCtx(stateDir(), { envOutage: (key, o) => { rec.asked = [key, o.stage]; return true; } });
  writeFileSync(join(ctx.state, 'tickets', 'K-4.md'), '# K-4\n');
  process.env.FAKE_CLAUDE = 'refuse';
  const k4 = { key: 'K-4', branch: 'task/K-4-x', state: 'triaged', pinned: 'login-trust:main' };
  spawnCloud(ctx, k4, pick);
  delete process.env.FAKE_CLAUDE;
  t('DS-1427 AC4 the outage is asked about for the ticket', j(rec.asked), j(['K-4', null]));
  t('DS-1427 AC4 it is not parked', ctx.report.parked.length, 0);
  t('DS-1427 AC4 its running fields are put back as they were', at(rec.q.at(-1)), j(['set', 'K-4', 'state=triaged', 'stage=null', 'location=auto', 'cloud=null', 'session_id=null', 'port=null',
    'result=null', 'draft_pr=null', 'spawn_failed=null', 'images_uploaded=null', 'images_reported=null', 'images_dir=null', 'progress_at=null',
    'progress_sha=null', 'output_at=null', 'pinned=login-trust:main']));
  // The queue writer takes the put-back after the running write (a ticket with no location stored once
  // left one at location=null, which it refuses whole, so the ticket stayed running).
  const running = rec.running.find(([key]) => key === 'K-4')[1];
  const written = { ...k4 };
  applySet(written, ['state=running', ...running, 'progress_at=null', 'progress_sha=null', 'output_at=null']);
  applySet(written, rec.q.at(-1).slice(2));
  t('DS-1427 AC4 the queue writer takes it: back to triaged, unplaced, its pin kept', j([written.state, written.location ?? null, written.cloud, written.pinned]), j(['triaged', null, null, 'login-trust:main']));
  t('DS-1427 AC4 and it is not counted as started', ctx.cloudSpawned, 0);
  calls();
}
// DS-1427 AC4: a handoff's cloud start held so keeps its handoff and names its stage.
{
  const handoff = { at: '2026-12-08T14:00:00.000Z', stage: '7' };
  const { ctx, rec } = cloudCtx(stateDir(), { envOutage: (key, o) => { rec.asked = [key, o.stage]; return true; } });
  writeFileSync(join(ctx.state, 'tickets', 'K-5.md'), '# K-5\n');
  mkdirSync(join(ctx.state, 'handoffs'), { recursive: true });
  writeFileSync(join(ctx.state, 'handoffs', 'K-5.json'), j({ ticket: 'K-5', criteria: ['AC1: it works'] }));
  process.env.FAKE_CLAUDE = 'refuse';
  spawnCloud(ctx, { key: 'K-5', branch: 'task/K-5-x', state: 'triaged', handoff_stage: 7, handoff }, pick, { handoff: true });
  delete process.env.FAKE_CLAUDE;
  t('DS-1427 AC4 a handoff held names its stage', j(rec.asked), j(['K-5', '7']));
  t('DS-1427 AC4 and keeps its handoff', rec.q.at(-1).includes(`handoff=${j(handoff)}`), true);
  t('DS-1427 AC4 and is not parked', ctx.report.parked.length, 0);
  calls();
}

// AC3: a fix try on a cloud PR, sent to its own session.
const cloudOf = (key) => ({ session: SESSION, url: URL, name: `widgets-ticket-${key}`, started: '2026-11-30T00:00:00.000Z', login: { name: 'main', email: 'ada@example.com', config_dir: null } });
const fix = { try: 1, of: 3, kind: 'review', pr: 12 };
{
  const { ctx, rec } = cloudCtx(stateDir());
  const tk = { key: 'K-2', branch: 'task/K-2-x', stage: 'cloud', result: { pr: 12 }, cloud: cloudOf('K-2'), fix };
  sendCloudFix(ctx, tk);
  t('AC3 nothing waits', j(rec.waits), '[]');
  t('AC3 the try is recorded running, out to its session at the PR\'s head, as at the merge-base', at(rec.running), at([['K-2', [
    'stage=cloud', `cloud=${j({ ...cloudOf('K-2'), fix: { try: 1, of: 3, kind: 'review', pr: 12, head: 'abc1234def', sent_at: 'x' }, relayed: { at: 'x', answers: [], notes: [] } }).replace(/"x"/g, '"2000-01-01T00:00:00.000Z"')}`,
    'session_id=null', 'port=null', 'result=null', 'spawn_failed=null'], `its ${tryLabel(fix)} was not sent to cloud session ${URL}`]]));
  t('AC3 and no other queue write', j(rec.q), '[]');
  const sentAt = JSON.parse(rec.running[0][1][1].slice('cloud='.length)).fix.sent_at;
  const relay = relayFor({ brief: '', notesTxt: '', key: 'K-2', relayed: null, now: sentAt });
  t('AC3 one follow-up to the session, the try\'s message', j(calls()),
    j([['-p', cloudFixMsg({ pr: 12, branch: 'task/K-2-x', fix, rules: RULES, relay, lease: null, claim: null }), '--cloud', SESSION, '--output-format', 'json']]));
  t('AC3 the report line is the merge-base\'s', j(ctx.report.spawned), j([`K-2: ${tryLabel(fix)} on PR #12 sent to its cloud session ${URL} on login main`]));
  t('AC3 it counts as running in the cloud', `${ctx.runningKeys.has('K-2')} ${ctx.cloudKeys.has('K-2')} ${rec.acted}`, 'true true K-2');
}

// AC3: a send that says the session has ended records it abandoned and puts the try back in the queue.
{
  const { ctx, rec } = cloudCtx(stateDir());
  const tk = { key: 'K-4', branch: 'task/K-4-x', stage: 'cloud', result: { pr: 12 }, cloud: cloudOf('K-4'), fix };
  process.env.FAKE_CLAUDE = 'gone';
  sendCloudFix(ctx, tk);
  delete process.env.FAKE_CLAUDE;
  const why = `Error: session ${SESSION} not found (exit 1)`;
  t('AC3 a gone session is recorded abandoned at the PR\'s head, the try queued as it was, as at the merge-base', at(rec.q), at([
    ['set', 'K-4', `cloud=${j({ ...cloudOf('K-4'), abandoned_at: 'x', send_error: why, abandoned_head: 'abc1234def', abandoned_after_send: true }).replace('"x"', '"2000-01-01T00:00:00.000Z"')}`,
      'state=triaged', 'stage=cloud', 'result={"pr":12}'],
  ]));
  t('AC3 and put on needs-you\'s archive list', j(readPending(ctx.state).map((d) => d.session)), j([SESSION]));
  t('AC3 said as a re-run', rec.waits.length === 1 && rec.waits[0][0] === 'rerun' && rec.waits[0][1].includes('is recorded abandoned, and needs-you asks you to archive it'), true);
  t('AC3 one send was tried', calls().length, 1);
}

// AC3: a session on a login past its switch share is sent nothing and given up on.
{
  const { ctx, rec } = cloudCtx(stateDir(), { cloudLoginPast: () => 'login main is past its switch share' });
  sendCloudFix(ctx, { key: 'K-5', branch: 'task/K-5-x', cloud: cloudOf('K-5'), fix });
  t('AC3 a session past its share is recorded abandoned with no send error, as at the merge-base', at(rec.q),
    at([['set', 'K-5', `cloud=${j({ ...cloudOf('K-5'), abandoned_at: 'x' }).replace('"x"', '"2000-01-01T00:00:00.000Z"')}`]]));
  t('AC3 and sends nothing', `${rec.running.length} ${calls().length}`, '0 0');
  t('AC3 said as a step', rec.waits[0]?.[0], 'step');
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

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
