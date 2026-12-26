// suite: a repo pinned to Token Pass (its workers start there, and new work moves along the fallback order while its credit is used up)
// layer: L3
// budget: 150 DS-1956 (80 CPU s here; no CI runs yet)
// covers: desk/bin/pass/limit-chain-run.mjs desk/bin/worker-policy.mjs desk/bin/pass/batch-base.mjs desk/bin/pass/start-basefix.mjs
// Its fixture is token_pass_pin_setup.mjs.
import { RESET_DAY, TPFX } from './vercel-gateway.mjs';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runningIn } from '../desk/bin/borrow.mjs';
import { endpointLimitLine } from '../desk/bin/usage-limit.mjs';
import {
  BIN, CONFIG, CX_LOGIN, FIX, GO_LOGIN, GO_MODEL, HANDOFF, LIVE, NEW, ONE, PAUSED, QF, REFUSE, RESET, RESUME, T, TP, TP_LOGIN, TP_MODEL, about, add,
  calls, credits, crowd, deskHome, end, env, fails, fallback, goKey, later, on, out, own, pass, queue, repo, runningNow, setMachineRows, standard,
  started, state, stayed, stub, t, tpKey, went, world,
} from './token_pass_pin_setup.mjs';

world('on', 'active');
await pass();
t('AC1 with credit left the ticket starts on Token Pass, past the real worker policy', [started('Y-1'), calls('Y-1')], [['running', 'tp'], on(TP_MODEL, tpKey)]);

for (const [answer, why] of [['exhausted', 'used up'], ['low', 'below the start minimum']]) {
  world('on', answer);
  await pass();
  t(`AC3 credit ${why}: it starts on the next provider's configured key and model, past the real worker policy`, [started('Y-1'), calls('Y-1')], [['running', 'plus'], on(GO_MODEL, goKey)]);
}
// The report's line holding `text`, from there on.
const said = (text) => out.split('\n').map((l) => (l.includes(text) ? l.slice(l.indexOf(text)) : null)).find(Boolean) ?? null;
t('AC7 its start line names the provider it left, the reset date and the provider it went to', said(' on #')?.split(';')[0] ?? out, ` on #3 Go Plus (moved from #2 Token Pass, out of credit until ${RESET_DAY})`);

credits.pin = TPFX.active;
add('Y-2');
await pass();
t('AC5 credit available again: the next new ticket starts on Token Pass', [started('Y-2'), calls('Y-2')], [['running', 'tp'], on(TP_MODEL, tpKey)]);
t('AC5 and the worker already running on the other provider is left there', [started('Y-1'), calls('Y-1').length], [['running', 'plus'], 2]);
t('AC5 the return is said', /fallback: new coding work goes back to #\d+ Token Pass, which has credit again; tickets that started on OpenCode Go finish there/.test(out), true);

world('off', 'exhausted');
await pass();
t('AC4 the fallback off: nothing starts', [started('Y-1'), calls('Y-1')], [['triaged', null], []]);
t('AC4 and the report names the Token Pass reset date', new RegExp(`new work waits for #\\d+ Token Pass, which is at its credit limit \\(.*until it resets ${RESET_DAY}\\); the vendor fallback is off`).test(out), true);

world('on', 'exhausted');
rmSync(goKey);
await pass();
t('AC4 no provider in the order usable: nothing starts, and the report names the reset date and why', [started('Y-1'), calls('Y-1'), out.includes(`until it resets ${RESET_DAY}); no provider in the fallback order can take it (#3 Go Plus has no key`) || said('new work waits')], [['triaged', null], [], true]);

world('on', 'remaining_null');
await pass();
t('credit that cannot be read moves nothing', [started('Y-1'), calls('Y-1'), /only credit read as used up moves its work to another provider/.test(out)], [['triaged', null], [], true]);

// Later sessions of tickets an earlier one left.
writeFileSync(goKey, 'sk-go\n', { mode: 0o600 });
// The credit is back, so no move is recorded. X-1 ran on a model its subscription no longer codes with.
await later('active', { 'P-1': [TP_LOGIN, HANDOFF], 'P-2': [TP_LOGIN, FIX], 'P-3': [TP_LOGIN, RESUME], 'M-1': [GO_LOGIN, HANDOFF], 'M-2': [GO_LOGIN, FIX], 'M-3': [GO_LOGIN, RESUME],
  'C-1': [CX_LOGIN, HANDOFF], 'X-1': [own({ go: { ...TP_LOGIN.go, model: `${TP}/zai/glm-5.2` } }), RESUME] });
went('P-1', 'stage 4b', TP_MODEL, tpKey, 'AC1 a handoff of a ticket on the pin starts on its key and model');
went('P-2', 'task', TP_MODEL, tpKey, 'AC2 so does a fix try');
went('P-3', 'resume', TP_MODEL, tpKey, 'AC3 and a resume');
went('M-1', 'stage 4b', GO_MODEL, goKey, 'AC4 a handoff of a ticket that moved starts where the ticket did');
went('M-2', 'task', GO_MODEL, goKey, 'AC4 so does its fix try');
went('M-3', 'resume', GO_MODEL, goKey, 'AC4 and its resume');
went('C-1', 'stage 4b', TP_MODEL, tpKey, 'a ticket that moved to Codex hands off to the pin');
stayed('X-1', 'parked', /X-1: .* its session was not started: Worker held: .*glm-5\.2/, 'AC9 a resume the start check refuses parks with the reason, not failed');

await later('exhausted', { 'P-1': [TP_LOGIN, HANDOFF], 'P-3': [TP_LOGIN, RESUME], 'M-1': [GO_LOGIN, HANDOFF], 'C-1': [CX_LOGIN, HANDOFF] });
went('M-1', 'stage 4b', GO_MODEL, goKey, 'a ticket that moved carries on there while the credit is out');
stayed('P-1', 'triaged', /new work waits for #\d+ Token Pass, which is at its credit limit/, 'one on the pin waits for its credit, saying so');
stayed('C-1', 'triaged', /new work waits for #\d+ Token Pass, which is at its credit limit/, 'so does one that moved to Codex');
stayed('P-3', 'triaged', /P-3: its session runs on #2 Token Pass .* is at its credit limit/, 'and a resume');
const decided = () => JSON.parse(readFileSync(join(state, 'pass-decisions.jsonl'), 'utf8').trim().split('\n').at(-1));
const rowOf = (k) => { const r = decided().candidates.find((c) => c.key === k); return r && [r.verdict, r.reason, r.vendor ?? r.pool?.vendor, r.login ?? r.pool?.login]; };
t('DS-1762 the decision record holds each ticket waiting for credit on Token Pass, and the one that moved on the provider it runs on', [['P-1', 'P-3', 'C-1', 'M-1'].map(rowOf), decided().usage?.vendor, decided().usage?.window, Date.parse(decided().usage?.resets_at)],
  [[...Array(3).fill(['held', 'usage', TP, 'tp']), ['started', 'started', 'go', 'plus']], TP, 'monthly', Date.parse(TPFX.exhausted.token_pass.resets_at)]);
// The provider each one started on refuses its next session at its own limit, so the pass starts nothing.
await later('active', { 'M-1': [GO_LOGIN, HANDOFF], 'M-2': [GO_LOGIN, FIX] }, () => writeFileSync(REFUSE, ''));
rmSync(REFUSE);
t('a later session refused at its provider\'s limit is the why-idle line\'s usage limit, by ticket, and no finding',
  [['M-1', 'M-2'].map((k) => queue().tickets[k].state), /why idle: 2 eligible ticket\(s\) spawned nothing — .*M-1: the usage limit was met this pass: its next session waits/.test(out), out.includes('no reason recorded')],
  [['triaged', 'triaged'], true, false]);

standard.push('pin');
await later('active', { 'P-1': [TP_LOGIN, HANDOFF], 'P-2': [TP_LOGIN, FIX], 'P-3': [TP_LOGIN, RESUME] });
for (const [k, what] of [['P-1', 'a handoff'], ['P-2', 'a fix try'], ['P-3', 'a resume']]) {
  stayed(k, 'triaged', k === 'P-3' ? /P-3: its session runs on .*only a Token Pass-scoped key is accepted/ : /codes on #\d+ Token Pass, which has .*only a Token Pass-scoped key is accepted.*so nothing new starts for/,
    `AC6 ${what} never starts on a key not scoped to Token Pass, and waits with the reason`);
}
t('DS-1762 a refused key is recorded as a sign-in to put right, not a limit', [['P-1', 'P-2', 'P-3'].map(rowOf), decided().usage ?? null], [Array(3).fill(['held', 'no-login', TP, 'tp']), null]);
standard.length = 0;

// Workers that met the used-up credit, as their logs hold it once worker-endpoint.mjs has ended the run:
// claude's own 403 result, then the endpoint's limit line. One worker at once.
const stopped = async (more, live = []) => {
  await later('exhausted', {}, () => {
    const q = queue();
    const wt = join(T, 'wt', 'S-1');
    if (!existsSync(wt)) spawnSync('git', ['-C', repo, 'worktree', 'add', '-q', '-b', 'fix/S-1', wt], { env });
    q.tickets['S-1'] = { ...NEW('S-1'), state: 'running', lane: 'A', worktree: wt, session_id: 'sid-S-1', model: TP_MODEL, login: TP_LOGIN, log_bytes: 0, stage: '4' };
    for (const k of more) q.tickets[k] = NEW(k);
    writeFileSync(QF, JSON.stringify({ ...q, ...ONE }));
    writeFileSync(join(state, 'logs', 'S-1.log'), `${JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: 403, session_id: 'sid-S-1', result: 'API Error: 403' })}\n${endpointLimitLine(TP, RESET)}\n`);
    writeFileSync(LIVE, JSON.stringify(live.map((sessionId) => ({ sessionId, pid: 999999 }))));
  });
  writeFileSync(LIVE, '[]');
};
const finish = (k) => { const q = queue(); q.tickets[k].state = 'done'; writeFileSync(QF, JSON.stringify(q)); };
const waiting = () => { const s = queue().tickets['S-1']; return [s.state, s.resume, s.usage_paused, runningIn({ tickets: { 'S-1': s } })]; };
const WAITS = ['triaged', 'usage', { type: `credit:${TP}`, resets_at: RESET }, 0];

await stopped(['Y-1']);
t('DS-1956 AC1 one slot, held by a worker that exited at its used-up credit: the new ticket starts on the next provider in that pass', [started('Y-1'), calls('Y-1')], [['running', 'plus'], on(GO_MODEL, goKey)]);
t('DS-1956 AC2 the stopped ticket waits to resume, on no slot, and nothing of it starts', [waiting(), calls('S-1')], [WAITS, []]);
finish('Y-1');
add('Y-2');
await pass();
t('DS-1956 AC1 a pass later its waiting resume, read first, leaves the one slot to the next new ticket', [started('Y-2'), waiting(), calls('S-1')], [['running', 'plus'], WAITS, []]);
finish('Y-2');
credits.pin = TPFX.active;
await pass();
t('DS-1956 AC2 the credit back, before the reset it recorded: it resumes on the subscription it started on', [started('S-1'), calls('S-1')], [['running', 'tp'], [`preflight|${TP_MODEL}|${tpKey}`, `resume|${TP_MODEL}|${tpKey}`]]);

await stopped(['Y-1'], ['sid-S-1']);
t('DS-1956 AC3 a worker whose session still runs keeps its slot, paused', [queue().tickets['S-1'].state, queue().tickets['S-1'].usage_paused?.type, started('Y-1'), calls('Y-1')], ['running', `credit:${TP}`, ['triaged', null], []]);

writeFileSync(REFUSE, '');
await later('active', { 'P-3': [TP_LOGIN, RESUME] });
t('DS-1956 AC5 credit that runs out by a resume\'s preflight: it waits, not failed', [queue().tickets['P-3'].state, queue().tickets['P-3'].resume, calls('P-3').length], ['triaged', 'usage', 1]);
world('on', 'active');
await pass();
t('DS-1956 AC5 nor is a new ticket, which waits with no session', [started('Y-1')[0], queue().tickets['Y-1'].session_id ?? null, calls('Y-1').length, /preflight was refused at its usage limit/.test(out)], ['triaged', null, 1, true]);
rmSync(REFUSE);
// Tickets out of Token Pass credit are asked about before any ticket is a candidate, so none takes what
// another could use.
for (const [name, mark] of [["a red base's repair", { admitted_by: 'base-red' }], ['an expedited ticket', { expedited: true }]]) {
  const others = Object.fromEntries(['N-1', 'N-2', 'N-3'].map((k) => [k, NEW(k)]));
  await crowd('exhausted', 1, { 'L-1': [GO_LOGIN, { state: 'running', running_at: new Date().toISOString() }], 'S-1': [TP_LOGIN, { ...PAUSED, ...mark }] }, others, ['sid-L-1']);
  const counts = [runningNow()];
  for (let i = 0; i < 2; i++) { await pass(); counts.push(runningNow()); }
  t(`DS-1956 AC1 ${name} waiting for credit gives its extra slot to no other ticket, over three passes`, [counts, queue().tickets['S-1'].state, calls('S-1')], [[1, 1, 1], 'triaged', []]);
  credits.pin = TPFX.active;
  await pass();
  t(`DS-1956 AC2 ${name}, its credit back before the reset on its row, starts in that extra slot, and nothing else does`, [started('S-1'), runningNow()], [['running', 'tp'], 2]);
  if (queue().tickets['S-1'].state !== 'running') console.log(out);
  writeFileSync(LIVE, '[]');
}

const SS = ['S-1', 'S-2', 'S-3', 'S-4'];
const lockWas = env.DESK_TEST_LOCK_SLOTS;
Object.assign(env, { DESK_TEST_LOCK_SLOTS: '1', AUTOPILOT_LOCK_QUEUE: 'on' }); // tests/run.sh turns the gate off
for (const [name, next] of [['resumes at Stage 4', PAUSED], ['handoffs to Stage 4b', HANDOFF], ['fix tries', FIX]]) {
  await crowd('exhausted', 9, { ...Object.fromEntries(SS.map((k) => [k, [TP_LOGIN, next]])), 'M-3': [GO_LOGIN, { resume: 'pending', resume_why: 'reboot or crash', stage: '4' }] });
  t(`DS-1956 four ${name} waiting for credit take no test lock room: a killed worker on another provider resumes`, [started('M-3'), SS.map((k) => queue().tickets[k].state)], [['running', 'plus'], Array(4).fill('triaged')]);
  if (queue().tickets['M-3'].state !== 'running') console.log(about('M-3').join('\n'));
}
env.AUTOPILOT_LOCK_QUEUE = 'off';
if (lockWas == null) delete env.DESK_TEST_LOCK_SLOTS; else env.DESK_TEST_LOCK_SLOTS = lockWas;

const record = (k) => { mkdirSync(join(state, 'triage'), { recursive: true }); writeFileSync(join(state, 'triage', `${k}.json`), JSON.stringify({ key: k, files_in_scope: ['src/one.ts'] })); };
// Whether the queue held a slot claim at any time while `run`'s pass ran: the pass clears its own as it ends.
const claims = async (run) => {
  let seen = false;
  const watch = setInterval(() => { try { seen ||= !!queue().slot_claim; } catch { /* between writes */ } }, 3);
  await run();
  clearInterval(watch);
  return seen;
};
setMachineRows('| `autopilot-concurrency` | `9 / 9` | x |\n');
let claimed = await claims(() => crowd('exhausted', 9, { 'P-1': [TP_LOGIN, HANDOFF] }));
t('DS-1956 AC2 with only a ticket waiting for credit, a pass claims no slot', [claimed, queue().tickets['P-1'].usage_paused], [false, PAUSED.usage_paused]);
claimed = await claims(() => crowd('exhausted', 9, { 'S-1': [TP_LOGIN, PAUSED] }));
t('DS-1956 AC2 nor for a resume waiting for it', [claimed, queue().tickets['S-1'].state], [false, 'triaged']);
// One place on the file, so a waiter that took it would hold the other ticket back.
const configWas = readFileSync(CONFIG, 'utf8');
writeFileSync(CONFIG, `${configWas.trimEnd()}\n| Per-file collision budget | \`2\` | \`2; serial: src/one.ts\` |\n`);
claimed = await claims(() => later('exhausted', { 'P-1': [TP_LOGIN, HANDOFF] }, () => { add('Y-1'); for (const k of ['P-1', 'Y-1']) record(k); }));
t('DS-1956 a handoff waiting for credit holds its files against no new ticket, whose start is claimed', [started('Y-1'), queue().tickets['P-1'].state, claimed], [['running', 'plus'], 'triaged', true]);
if (queue().tickets['Y-1'].state !== 'running') console.log(about('Y-1').join('\n'));
setMachineRows('');
await later('exhausted', { 'S-1': [TP_LOGIN, { ...FIX, placed: true }], 'M-1': [GO_LOGIN, HANDOFF] }, () => { for (const k of ['S-1', 'M-1']) record(k); });
t('DS-1956 a placed fix try waiting for credit goes first for its files over no handoff', [queue().tickets['S-1'].state, started('M-1')], ['triaged', ['running', 'plus']]);
writeFileSync(CONFIG, configWas);

await later('active', { 'C-2': [own({}), { state: 'running', stage: '4', model: 'opus' }] }, () => {
  add('Y-1');
  writeFileSync(QF, JSON.stringify({ ...queue(), ...ONE }));
  const reset = Math.floor(Date.now() / 1000) + 3600;
  writeFileSync(join(state, 'logs', 'C-2.log'), `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: reset } })}\n${JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429, result: 'limit' })}\n`);
});
t('DS-1956 AC6 a worker that exited at a Claude limit stays running, paused, in its slot', [queue().tickets['C-2'].state, queue().tickets['C-2'].usage_paused?.type, queue().tickets['C-2'].resume ?? null, started('Y-1')[0]], ['running', 'five_hour', null, 'triaged']);

// What another repo and a sibling batch, each wanting 3 workers on a machine and a repo of 3, may start beside
// this batch by the real counts of its queue: the slots it is ready to fill, and the slots left to each.
const beside = () => JSON.parse(spawnSync('node', ['--input-type=module', '-e', `import { borrowPlan, otherBatches, repoBudget } from ${JSON.stringify(join(BIN, 'borrow.mjs'))};
const others = otherBatches({ self: '/none' }), last = new Date().toISOString();
const plan = borrowPlan({ on: true, share: 3, cap: 9, running: 0, wanted: 3, others, machine: 3, slug: 'acme__other', last });
console.log(JSON.stringify([others[0].live, others[0].ready, plan.slots, repoBudget({ batch: 'sibling', running: 0, wanted: 3, last, cap: 3, batches: others }).room]));`], { env, encoding: 'utf8' }).stdout);
const NEW3 = ['Y-1', 'Y-2', 'Y-3'];
const three = (answer, more = {}, top = {}) => { world('on', answer); writeFileSync(QF, JSON.stringify({ ...queue(), ...top, tickets: Object.fromEntries(NEW3.map((k) => [k, { ...NEW(k), ...more }])) })); };
const marks = () => NEW3.map((k) => queue().tickets[k].usage_paused ?? null);
const SPENT_MARK = { type: `credit:${TP}`, resets_at: RESET };
const FREE = [true, 0, 3, 3];
const claimT = (name, got, want) => { const was = fails; t(`DS-1762 ${name}`, got, want); if (fails > was) console.log(out); };

three('exhausted');
fallback('off');
for (const n of ['first', 'second']) {
  await pass();
  claimT(`three new tickets out of credit with the fallback off claim no slot of another repo or a sibling batch, ${n} pass`, [beside(), marks()], [FREE, Array(3).fill(SPENT_MARK)]);
}
writeFileSync(QF, JSON.stringify({ ...queue(), ...ONE }));
credits.pin = TPFX.active;
await pass();
claimT('the credit back before that reset: one starts, and the other two claim their slots again in that pass', [NEW3.filter((k) => queue().tickets[k].state === 'running').length, marks(), beside()[1]], [1, Array(3).fill(null), 2]);

three('exhausted');
credits.pin = { ...TPFX.exhausted, token_pass: { ...TPFX.exhausted.token_pass, resets_at: null } };
fallback('off');
await pass();
claimT('nor with a spent credit that names no reset', [beside(), marks()], [FREE, Array(3).fill({ ...SPENT_MARK, resets_at: null })]);

three('exhausted');
rmSync(goKey);
await pass();
claimT('nor with the fallback on and no provider it may use', beside(), FREE);
writeFileSync(goKey, 'sk-go\n', { mode: 0o600 });
three('exhausted', {}, ONE);
await pass();
claimT('once a provider can take them, one starts there and the other two keep their claim', [NEW3.filter((k) => queue().tickets[k].login?.go?.name === 'plus').length, marks(), beside()[1]], [1, Array(3).fill(null), 2]);

three('exhausted', { login: GO_LOGIN }, ONE);
rmSync(goKey);
await pass();
claimT('three that once ran on the other provider, its key gone, claim none', [beside(), marks()], [FREE, Array(3).fill(SPENT_MARK)]);
writeFileSync(goKey, 'sk-go\n', { mode: 0o600 });
await pass();
claimT('and with its key back one starts and the other two claim their slots again', [marks(), beside()[1]], [Array(3).fill(null), 2]);

three('exhausted', { result: { pr: 9 } });
await pass();
claimT('nor do three with a PR and no stage to resume, which no other provider takes', [beside(), NEW3.map((k) => calls(k).length)], [FREE, [0, 0, 0]]);

three('exhausted');
fallback('off');
env.DESK_PASS_LIMIT_MS = '1';
await pass();
claimT('nor in a pass whose loop stopped before it reached one', [beside(), marks()], [FREE, Array(3).fill(SPENT_MARK)]);
delete env.DESK_PASS_LIMIT_MS;

// Started on the other provider, its PR open and no stage to resume: only its start shows it is new work,
// which is the pin's.
await later('exhausted', { 'M-1': [GO_LOGIN, { result: { pr: 9 } }] });
claimT('nor does one the spawn loop finds is the pin\'s work', [beside(), queue().tickets['M-1'].state, queue().tickets['M-1'].usage_paused], [FREE, 'triaged', SPENT_MARK]);
env.DESK_PASS_LIMIT_MS = '1';
await pass();
claimT('nor in a later pass that stops before it', beside(), FREE);
delete env.DESK_PASS_LIMIT_MS;

// The pass credit is back in reads the mark it cleared: a higher priority still holds the file it shares.
const plainConfig = readFileSync(CONFIG, 'utf8');
world('on', 'active');
writeFileSync(CONFIG, `${readFileSync(CONFIG, 'utf8').trimEnd()}\n| Queue order: priority | \`soft\` | \`soft\` |\n`);
const setup = join(deskHome, 'bin', 'setup-worktree.sh'), plainSetup = readFileSync(setup, 'utf8');
writeFileSync(setup, 'if [ "$2" = Y-1 ]; then echo "fatal: setup refused" >&2; exit 1; fi; mkdir -p "$WT_DIR/$2"; echo "[setup-worktree] worktree=$WT_DIR/$2"; echo "[setup-worktree] branch=$3"\n');
writeFileSync(QF, JSON.stringify({ ...queue(), concurrency: 2, tickets: Object.fromEntries(['Y-1', 'Y-2'].map((k) => [k, { ...NEW(k), usage_paused: SPENT_MARK }])) }));
mkdirSync(join(state, 'triage'), { recursive: true });
for (const [k, priority] of [['Y-1', 'Highest'], ['Y-2', 'Low']]) writeFileSync(join(state, 'triage', `${k}.json`), JSON.stringify({ key: k, priority, files_in_scope: ['src/one.ts'] }));
await pass();
claimT('with the credit back, a ticket sharing a file waits for the higher priority that did not start', queue().tickets['Y-2'].state, 'triaged');
for (const k of ['Y-1', 'Y-2']) rmSync(join(state, 'triage', `${k}.json`));
writeFileSync(setup, plainSetup);
writeFileSync(CONFIG, plainConfig);

// A supervised standing batch on Jira with a slot free and nothing to start asks for candidates.
const asked = () => JSON.parse(readFileSync(join(state, 'passes.jsonl'), 'utf8').trim().split('\n').at(-1)).free_slot;
writeFileSync(CONFIG, `${configWas.trimEnd()}\n\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | \`jira\` |\n`);
const free = [];
for (const set of ['off', 'on']) { three('exhausted', { result: { pr: 9 } }, { supervised: true }); fallback(set); await pass(); free.push(asked()); }
claimT('a free slot asks for new tickets only while a provider could take one', free, [false, true]);
writeFileSync(CONFIG, configWas);

writeFileSync(CONFIG, `${configWas.trimEnd()}\n| Requeue an unstarted handoff | \`off\` | \`on\` |\n`);
await later('exhausted', { 'P-1': [TP_LOGIN, { ...HANDOFF, waits: { handoff: { since: '2026-12-20T00:00:00.000Z', deadline: '2026-12-20T00:30:00.000Z', escalate_to: 'requeue', stage: '4b' } } }] });
claimT('a handoff out of credit past its deadline is not requeued as one that nothing holds', [/requeued from Stage 4b/.test(out), queue().tickets['P-1'].waits?.handoff?.requeued ?? null], [false, null]);
writeFileSync(CONFIG, configWas);

await crowd('active', 1, { 'L-1': [TP_LOGIN, { state: 'running', running_at: new Date().toISOString() }], 'S-1': [TP_LOGIN, PAUSED] }, {}, ['sid-L-1']);
claimT('a resume whose credit is back before its reset, with its batch full, claims its slot again', [queue().tickets['S-1'].state, queue().tickets['S-1'].usage_paused?.type, beside()[1]], ['triaged', `credit:${TP}`, 1]);
writeFileSync(LIVE, '[]');

const SUBS = readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8');
const cx = join(T, 'cx');
mkdirSync(cx, { recursive: true });
world('on', 'exhausted');
fallback('on', 'codex');
writeFileSync(env.DESK_SUBSCRIPTIONS, SUBS.replace('\n\n## Vercel', `\n| codex | cx | ${cx} | default |\n\n## Vercel`));
await pass();
t('DS-1932 AC7 codex-review not yes: Codex is passed over, and the pass says why', [started('Y-1'), calls('Y-1'), /no provider in the fallback order can take it \(#\d+ Codex.* is not allowed here \(config §3 codex-review is no\)\)/.test(out)], [['triaged', null], [], true]);
writeFileSync(env.DESK_SUBSCRIPTIONS, SUBS);

// The worker that merges main into a feature branch (a base fix), out of Token Pass credit. The
// batch's base conflicts with main; the base fix's worktree holds a finished merge it had not pushed.
const git = (...a) => spawnSync('git', a, { env, encoding: 'utf8' }).stdout.trim();
const commit = (dir, text) => { writeFileSync(join(dir, 'f.txt'), `${text}\n`); git('-C', dir, 'add', 'f.txt'); git('-C', dir, 'commit', '-qm', text); };
const BKEY = 'base-feat-base', BWT = join(T, 'wt', BKEY), origin = join(T, 'origin.git');
git('init', '-q', '--bare', origin);
git('-C', repo, 'remote', 'add', 'origin', origin);
commit(repo, 'first');
git('-C', repo, 'checkout', '-qb', 'feat/base');
commit(repo, 'base');
git('-C', repo, 'checkout', '-q', 'main');
commit(repo, 'main');
git('-C', repo, 'push', '-q', 'origin', 'main', 'feat/base');
const HEADS = { head: git('-C', repo, 'rev-parse', 'feat/base'), source: git('-C', repo, 'rev-parse', 'main') };
git('-C', repo, 'branch', '-qD', 'feat/base');
git('-C', repo, 'fetch', '-q', 'origin');
git('-C', repo, 'worktree', 'add', '-q', '--detach', BWT, 'origin/feat/base');
const row = (k, v) => `| \`${k}\` | x | \`${v}\` | \`${v}\` |`;
writeFileSync(CONFIG, configWas.replace('| `opencode-go` |', `${['pr-conflict-unreviewed', 'batch-base-push', 'codex-review'].map((k) => row(k, 'yes')).join('\n')}\n| \`opencode-go\` |`));
// A Codex login a ticket's worker can start on.
writeFileSync(join(stub, 'codex'), '#!/bin/sh\necho "Logged in using ChatGPT"\n');
chmodSync(join(stub, 'codex'), 0o755);
writeFileSync(join(cx, 'auth.json'), '{"auth_mode":"chatgpt"}');
writeFileSync(join(cx, 'config.toml'), 'model = "gpt-6.2-sol"\n');
writeFileSync(join(cx, 'models_cache.json'), '{"models":[{"slug":"gpt-6.2-sol"}]}');
const SPENT = `${JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: 403, session_id: 'sid-b', result: 'API Error: 403' })}\n${endpointLimitLine(TP, RESET)}\n`;
const RUNNING = { tries: [{ try: 1, ...HEADS, files: ['f.txt'], at: '2026-12-20T00:00:00.000Z', session: 'sid-b' }], running: 'sid-b', port: 47990, log_bytes: 0, idle_passes: 0, model: TP_MODEL, go: TP_LOGIN.go };
const base = async (answer, { order = 'go', on: set = 'on', feature = true, fix = RUNNING, log = SPENT, live = [], keep = false, number = 1 } = {}) => {
  world(set, answer);
  fallback(set, order);
  git('-C', repo, 'push', '-qf', 'origin', `${HEADS.head}:refs/heads/feat/base`);
  git('-C', BWT, 'reset', '-q', '--hard', HEADS.head);
  if (keep) { git('-C', BWT, 'merge', '-q', HEADS.source); commit(BWT, 'both'); }
  writeFileSync(QF, JSON.stringify({ ...queue(), concurrency: number, base: 'feat/base', feature, ...(fix ? { base_fix: fix } : {}) }));
  if (fix) writeFileSync(join(state, 'logs', `${BKEY}.log`), log);
  writeFileSync(LIVE, JSON.stringify(live.map((sessionId) => ({ sessionId, pid: 999999 }))));
  await pass();
};
const bf = () => queue().base_fix;
const onGo = (how) => [`preflight|${GO_MODEL}|${goKey}`, `${how}|${GO_MODEL}|${goKey}`];
const onTp = (how) => [`preflight|${TP_MODEL}|${tpKey}`, `${how}|${TP_MODEL}|${tpKey}`];
const baseT = (name, got, want) => { const was = fails; t(`DS-1959 ${name}`, got, want); if (fails > was) console.log(`${JSON.stringify(bf())}\n${out}`); };

await base('exhausted', { keep: true });
const merged = bf().tries[0].kept?.sha;
baseT('AC1 a base fix that exited at its used-up credit ends unspent, and the next try starts on the next provider in that pass',
  [bf().tries.map((x) => [x.try, x.usage_moved ?? false]), bf().go?.name, calls(BKEY)], [[[1, true], [1, false]], 'plus', onGo('task')]);
baseT('AC1 it keeps the merge it had not pushed, and the next try starts from it', [!!merged, bf().tries[1]?.from?.sha === merged], [true, true]);
baseT('AC1 the new ticket waits for the base', started('Y-1'), ['triaged', null]);
git('-C', BWT, 'push', '-q', 'origin', 'HEAD:refs/heads/feat/base');
writeFileSync(join(state, 'logs', `${BKEY}.log`), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'AUTOPILOT_DONE: pr=none jira=none' }] } })}\n`);
await pass();
baseT('AC1 and starts once the conflict is settled', [started('Y-1'), bf()?.running ?? null], [['running', 'plus'], null]);

for (const [number, state_] of [[1, 'triaged'], [2, 'running']]) {
  await base('exhausted', { feature: false, number });
  baseT(`AC1 outside feature mode with a batch number of ${number}, the next try has one slot and the stopped one none`, [bf().go?.name, started('Y-1')[0], runningIn(queue(), null, { claim: false })], ['plus', state_, number]);
}

await base('exhausted', { fix: null });
baseT('AC2 a conflict first met with the credit used up: its first try starts on the next provider', [bf()?.tries.map((x) => x.try), bf()?.go?.name, calls(BKEY)], [[1], 'plus', onGo('task')]);
// With a machine cap the slots are counted under the lock, where a pass that wants one claims it. The first
// pass meets the conflict; the second knows of it as it counts.
setMachineRows('| `autopilot-concurrency` | `9 / 9` | x |\n');
await base('exhausted', { fix: null, on: 'off' });
finish('Y-1'); // a new ticket claims a slot of its own
const claim = await claims(async () => { await pass(); });
baseT('AC2 with no provider to take it, it waits with its reset, spends no try and claims no slot', [bf()?.tries, bf()?.start?.failed, bf()?.start?.usage_paused, calls(BKEY), claim], [[], 0, { type: `credit:${TP}`, resets_at: RESET }, [], false]);
credits.pin = TPFX.active;
setMachineRows('');
fallback('off');
await pass();
baseT('AC2 and starts on Token Pass once the credit is back', [bf()?.tries.length, bf()?.go?.name, calls(BKEY)], [1, 'tp', onTp('task')]);

writeFileSync(env.DESK_SUBSCRIPTIONS, SUBS.replace('\n\n## Vercel', `\n| codex | cx | ${cx} | default |\n\n## Vercel`));
await base('exhausted', { order: 'codex,go' });
baseT('AC4 Codex next in the order is passed over for the provider after it', [bf().tries.length, bf().go?.name, calls(BKEY)], [2, 'plus', onGo('task')]);
// Outside feature mode a ticket may start past the conflict, so the one slot shows who holds it.
await base('exhausted', { order: 'codex', feature: false, keep: true });
baseT('AC3 AC4 with only Codex to move to, the base fix waits in its session on no slot, and the new ticket takes the batch\'s one',
  [bf().running, bf().tries.length, bf().usage_paused, calls(BKEY), queue().tickets['Y-1'].state, runningIn({ base_fix: bf() })], ['sid-b', 1, { type: `credit:${TP}`, resets_at: RESET }, [], 'running', 0]);
writeFileSync(LIVE, JSON.stringify([{ sessionId: queue().tickets['Y-1'].session_id, pid: 999999 }]));
credits.pin = TPFX.active;
await pass();
baseT('AC3 the credit back with the slot taken: it waits for the slot', [bf().running, calls(BKEY), runningIn(queue(), null, { claim: false })], ['sid-b', [], 1]);
claimT('and claims it, before its recorded reset', beside()[1], 1);
writeFileSync(LIVE, '[]');
finish('Y-1');
add('Y-2');
await pass();
baseT('AC3 and with the slot free it goes on in its own session, before its recorded reset, ahead of a new ticket',
  [bf().running, bf().tries.length, bf().usage_paused, calls(BKEY), queue().tickets['Y-2'].state], ['sid-b', 1, null, onTp('resume'), 'triaged']);
await base('exhausted', { on: 'off', feature: false });
fallback('on', 'go');
await pass();
baseT('AC1 one that waited with no provider moves on the first pass that has one', [bf().tries.length, bf().go?.name, calls(BKEY)], [2, 'plus', onGo('task')]);

await base('exhausted', { order: 'codex', feature: false, live: ['sid-b'] });
baseT('AC5 one whose session still runs keeps its slot', [bf().running, bf().usage_paused, runningIn({ base_fix: bf() }), calls(BKEY), started('Y-1')[0]], ['sid-b', true, 1, [], 'triaged']);
// With a machine cap of 1 the stopped try is still in the count of the pass that finds it, and in no later one.
setMachineRows('| `autopilot-concurrency` | `1 / 1` | x |\n');
await base('exhausted', { order: 'codex', feature: false });
await pass();
baseT('AC3 the one worker of a machine cap of 1 is the new ticket, not the base fix that waits', [bf().running, queue().tickets['Y-1'].state, calls(BKEY)], ['sid-b', 'running', []]);
// Borrowing gives a batch of 1 no second worker beside the base fix that resumes.
setMachineRows('| `autopilot-concurrency` | `9 / 9` | x |\n');
const baseConfig = readFileSync(CONFIG, 'utf8');
writeFileSync(CONFIG, `${baseConfig.trimEnd()}\n| Borrow idle workers | \`off\` | \`on\` |\n`);
await base('exhausted', { on: 'off', feature: false });
credits.pin = TPFX.active;
add('Y-2');
await pass();
baseT('AC3 a base fix that resumes is the one worker of a batch of 1, which borrows no slot beside it', [bf().usage_paused, calls(BKEY), ['Y-1', 'Y-2'].map((k) => queue().tickets[k].state)], [null, onTp('resume'), ['triaged', 'triaged']]);
setMachineRows('');
writeFileSync(CONFIG, baseConfig);

// The maintenance window stops a try and marks it to resume, live or already gone at its credit: `log` holds
// the limit only for the second.
const WINDOW = { ...RUNNING, resume: 'maintenance' };
for (const [how, log] of [['a live try', ''], ['a try gone at its credit, not yet marked', SPENT]]) {
  await base('exhausted', { fix: WINDOW, log, keep: true });
  baseT(`the window stopped ${how}, the credit gone: it ends unspent and the next try starts from its merge on the next provider`,
    [bf().tries.map((x) => x.usage_moved ?? false), bf().tries[1]?.from?.sha === bf().tries[0].kept?.sha, bf().resume ?? null, bf().go?.name, calls(BKEY)], [[true, false], true, null, 'plus', onGo('task')]);
  await base('exhausted', { fix: WINDOW, log, order: 'codex', feature: false });
  baseT(`the window stopped ${how}, with only Codex to move to: it waits on no slot, which the new ticket takes`,
    [bf().running, bf().resume, bf().usage_paused, calls(BKEY), queue().tickets['Y-1'].state, runningIn({ base_fix: bf() })], ['sid-b', 'maintenance', { type: `credit:${TP}`, resets_at: RESET }, [], 'running', 0]);
  writeFileSync(LIVE, JSON.stringify([{ sessionId: queue().tickets['Y-1'].session_id, pid: 999999 }]));
  credits.pin = TPFX.active;
  await pass();
  baseT(`the window stopped ${how}, the credit back with the slot taken: it waits for the slot`, [bf().running, calls(BKEY)], ['sid-b', []]);
  writeFileSync(LIVE, '[]');
  finish('Y-1');
  add('Y-2');
  await pass();
  baseT(`the window stopped ${how}: with the slot free it goes on in its own session, ahead of a new ticket`,
    [bf().running, bf().tries.length, bf().usage_paused, bf().resume, calls(BKEY), queue().tickets['Y-2'].state], ['sid-b', 1, null, null, onTp('resume'), 'triaged']);
}
await base('active', { fix: WINDOW, log: '' });
baseT('one the window stopped, its credit fine, resumes at once in the slot it kept', [bf().running, bf().resume, calls(BKEY)], ['sid-b', null, onTp('resume')]);
await base('active', { fix: { ...RUNNING, model: GO_MODEL, go: GO_LOGIN.go, resume: 'maintenance' }, log: '' });
baseT('a base fix that moved resumes where it runs', [bf().running, bf().tries.length, calls(BKEY)], ['sid-b', 1, onGo('resume')]);

end();
