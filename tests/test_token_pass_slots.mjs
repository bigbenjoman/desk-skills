// suite: a repo pinned to Token Pass, its slots (a ticket held in its start by its own provider or account leaves its slot to the next one)
// layer: L3
// budget: 150 DS-1274
// covers: desk/bin/pass/limit-chain-run.mjs desk/bin/pass/credit-waits.mjs
// Its fixture is token_pass_pin_setup.mjs.
import { TPFX } from './vercel-gateway.mjs';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CONFIG, FIX, GO_LOGIN, GO_MODEL, HANDOFF, LIVE, NEW, ONE, QF, REFUSE, RESUME, T, TP, TP_LOGIN, TP_MODEL, add, calls, credits, crowd, end, env, fallback,
  goKey, later, machineRows, on, out, pass, queue, setMachineRows, started, state, t, tpKey, world,
} from './token_pass_pin_setup.mjs';

// Tickets refused in their start give their slot back: a handoff and a fix try at their recorded provider's limit.
writeFileSync(REFUSE, GO_MODEL);
await later('active', { 'M-1': [GO_LOGIN, HANDOFF], 'M-2': [GO_LOGIN, FIX] }, () => { add('Y-1'); writeFileSync(QF, JSON.stringify({ ...queue(), ...ONE })); });
t('tickets refused at the limit of the provider they started on give back the one slot, which new work on the pin takes',
  [['M-1', 'M-2'].map((k) => queue().tickets[k].state), started('Y-1')], [['triaged', 'triaged'], ['running', 'tp']]);
rmSync(REFUSE);

// The last pass's why-idle line: whether it gave one, and whether that line names each of `keys` with a reason.
const idleLine = () => out.split('\n').find((l) => l.includes('why idle: ')) ?? '';
const report = { spawnedNone: () => idleLine() !== '' && !out.includes('no reason recorded'), reasons: (...keys) => keys.map((k) => new RegExp(`\\b${k}\\b[^;]*: `).test(idleLine())) };
// A session whose own provider alone refuses it: a resume, by its preflight or by a missing key, and a restart at
// Stage 3 for a changed Decision, known only once its start has a slot. One worker at once, over three passes.
{
  const oneSlot = (k) => { const q = queue(); for (const x of Object.values(q.tickets)) if (x.state === 'running') x.state = 'done'; writeFileSync(QF, JSON.stringify({ ...q, ...ONE, tickets: { ...q.tickets, ...(k ? { [k]: NEW(k) } : {}) } })); };
  const RESTART = { result: { pr: 9 }, decisions_seen: '2026-12-20T00:00:00.000Z' };
  const noted = () => { mkdirSync(join(state, 'tickets'), { recursive: true }); writeFileSync(join(state, 'tickets', 'M-1.md'), '# M-1\n\n## Decisions\n\n- 2026-12-26: use the new name\n'); };
  const LIMIT = /M-1: the usage limit was met this pass: /, KEY = /M-1: no login could start a new session: /;
  for (const [name, next, refuse, how, why] of [
    ['a resume its preflight refuses at the limit', RESUME, () => writeFileSync(REFUSE, GO_MODEL), 'resume', LIMIT],
    ['a resume with its key missing', RESUME, () => rmSync(goKey), 'resume', KEY],
    ['a restart at Stage 3 with its key missing', RESTART, () => rmSync(goKey), 'stage 3', KEY]]) {
    refuse();
    await later('active', { 'M-1': [GO_LOGIN, next] }, () => { oneSlot('Y-1'); noted(); });
    const seen = [started('Y-1')];
    oneSlot('Y-2');
    await pass();
    seen.push(started('Y-2'));
    t(`${name} on its own provider gives back the one slot, which new work on the pin takes, pass after pass`, [seen, queue().tickets['M-1'].state], [[['running', 'tp'], ['running', 'tp']], 'triaged']);
    oneSlot();
    await pass();
    t(`... and with nothing else to start, the pass says what held it`, [report.spawnedNone(), why.test(idleLine()) || idleLine()], [true, true]);
    rmSync(REFUSE, { force: true });
    writeFileSync(goKey, 'sk-go\n', { mode: 0o600 });
    await pass();
    t(`... and with that provider taking starts again, it goes on there`, [queue().tickets['M-1'].state, calls('M-1').at(-1)], ['running', `${how}|${GO_MODEL}|${goKey}`]);
  }
  writeFileSync(REFUSE, TP_MODEL);
  await later('active', { 'P-3': [TP_LOGIN, RESUME] }, () => oneSlot('Y-1'));
  t('a resume the pin itself refuses keeps its slot, as new work would meet the same limit', [queue().tickets['P-3'].state, calls('P-3').length, started('Y-1'), calls('Y-1')], ['triaged', 1, ['triaged', null], []]);
  rmSync(REFUSE);
}
// Tickets with a PR open and no stage to resume, which only their start finds to be the pin's work, while the pin is
// out of credit.
{
  const PR = [GO_LOGIN, { result: { pr: 9 } }];
  const crowded = async (keys, on) => {
    await later('exhausted', Object.fromEntries(keys.map((k) => [k, PR])), () => { fallback(on); add('Y-1'); writeFileSync(QF, JSON.stringify({ ...queue(), concurrency: keys.length })); });
    const seen = [started('Y-1')];
    { const q = queue(); q.tickets['Y-1'].state = 'done'; q.tickets['Y-2'] = NEW('Y-2'); writeFileSync(QF, JSON.stringify(q)); }
    await pass();
    return [...seen, started('Y-2'), keys.map((k) => [queue().tickets[k].state, calls(k)])];
  };
  for (const keys of [['M-1'], ['M-1', 'M-2']]) {
    t(`new work moved off the pin: ${keys.length} such ticket(s) in as many slots give them back to new work, pass after pass`, await crowded(keys, 'on'), [['running', 'plus'], ['running', 'plus'], keys.map(() => ['triaged', []])]);
  }
  t('with new work not moved, nothing starts', await crowded(['M-1'], 'off'), [['triaged', null], ['triaged', null], [['triaged', []]]]);
}
// The sync try of the PR next to merge, held in its start, with the computer in use: past the floor on new starts it
// takes the place of a waiting handoff, which has it back in the same pass.
{
  const subsWas = readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8'), head = '0000000000000000000000000000000000000009';
  Object.assign(env, { AUTOPILOT_PERSON_USE: 'on', AUTOPILOT_PERSON_IDLE: join(T, 'idle') });
  writeFileSync(env.AUTOPILOT_PERSON_IDLE, '1\n');
  const SYNC = { fix: { pr: 9, try: 0, of: 2, extra: true, kind: 'sync', head, base: 'main', format: true, what: 'ready PR behind main', behind: 'x' }, base_sync: { next: true, head, why: 'x' }, result: { pr: 9 } };
  const IN_USE = { 'person-use': 'on', 'person-use-floor': '1', 'memory-gb': '16', 'person-baseline-gb': '16', 'autopilot-concurrency': '3 / 3' };
  for (const how of ['the limit of the provider it started on', 'the account rule']) {
    const pool = how === 'the account rule';
    setMachineRows(Object.entries({ ...IN_USE, ...(pool ? { 'shared-accounts': 'go@x.io owner elsewhere' } : {}) }).map(([k, v]) => `| \`${k}\` | \`${v}\` | x |\n`).join(''));
    if (pool) writeFileSync(env.DESK_SUBSCRIPTIONS, subsWas.replace('| tp | - |', '| tp | tp@x.io |').replace('| plus | - |', '| plus | go@x.io |'));
    else writeFileSync(REFUSE, GO_MODEL);
    await crowd('active', 2, { 'L-1': [TP_LOGIN, { state: 'running', running_at: new Date().toISOString() }], 'M-1': [GO_LOGIN, SYNC], 'P-1': [TP_LOGIN, HANDOFF] }, {}, ['sid-L-1']);
    t(`the computer in use, a sync try held by ${how} leaves the handoff behind it the slot, in that pass`, [queue().tickets['M-1'].state, started('P-1')], ['triaged', ['running', 'tp']]);
    rmSync(REFUSE, { force: true });
    writeFileSync(env.DESK_SUBSCRIPTIONS, subsWas);
  }
  for (const k of ['AUTOPILOT_PERSON_USE', 'AUTOPILOT_PERSON_IDLE']) delete env[k];
  writeFileSync(LIVE, '[]');
  setMachineRows('');
}
// The accounts the subscriptions spend, some another computer's: a session there starts nothing here.
{
  const subsWas = readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8');
  writeFileSync(env.DESK_SUBSCRIPTIONS, subsWas.replace('| tp | - |', '| tp | tp@x.io |').replace('| plus | - |', '| plus | go@x.io |'));
  const owned = (...accounts) => setMachineRows(`| \`shared-accounts\` | \`${accounts.map((a) => `${a} owner elsewhere`).join(', ')}\` | x |\n`);
  const HELD = /the shared account rule holds every spawn on this computer: .* to elsewhere/;
  owned('tp@x.io');
  world('on', 'active');
  await pass();
  t('a pin on an account another computer owns starts nothing, its credit fine', [started('Y-1'), calls('Y-1'), HELD.test(out)], [['triaged', null], [], true]);
  world('on', 'exhausted');
  await pass();
  t('with that credit used up, new work moves to a provider whose account is free', [started('Y-1'), calls('Y-1')], [['running', 'plus'], on(GO_MODEL, goKey)]);
  owned('go@x.io');
  world('on', 'exhausted');
  await pass();
  t('and to none whose account another computer owns', [started('Y-1'), calls('Y-1'), HELD.test(out)], [['triaged', null], [], true]);
  await later('active', { 'M-1': [GO_LOGIN, HANDOFF], 'M-3': [GO_LOGIN, RESUME] }, () => { add('Y-1'); writeFileSync(QF, JSON.stringify({ ...queue(), ...ONE })); });
  t('a handoff and a resume on such an account wait on no slot, which new work on the pin takes', [['M-1', 'M-3'].map((k) => [queue().tickets[k].state, calls(k)]), started('Y-1')], [[['triaged', []], ['triaged', []]], ['running', 'tp']]);
  await later('active', { 'M-1': [GO_LOGIN, HANDOFF], 'M-2': [GO_LOGIN, FIX], 'M-3': [GO_LOGIN, RESUME] });
  t('with nothing else to start, the pass gives each of a handoff, a fix try and a resume held so its reason', [report.spawnedNone(), report.reasons('M-1', 'M-2', 'M-3')], [true, [true, true, true]]);
  owned('someone@x.io');
  writeFileSync(env.DESK_SUBSCRIPTIONS, subsWas);
  world('on', 'active');
  await pass();
  t('a pin whose account is not recorded is held, as desk cannot tell it from another computer\'s', [started('Y-1'), /the account new work starts on cannot be read/.test(out)], [['triaged', null], true]);
  setMachineRows('');
}

// A ticket waiting for credit whose last session has left a process running. A pass reads every process on this
// computer, so the session's id is this run's own: a suite beside it never takes the process for its ticket's.
{
  const sid = `sid-left-${process.pid}`;
  const left = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)', '--', '--session-id', sid], { stdio: 'ignore' });
  const waiter = () => [queue().tickets['S-1'].state, queue().tickets['S-1'].resume, calls('S-1')];
  await later('exhausted', { 'S-1': [TP_LOGIN, { ...RESUME, session_id: sid, usage_paused: { type: `credit:${TP}`, resets_at: Date.parse(TPFX.exhausted.token_pass.resets_at) / 1000 }, stage: '4' }] },
    () => { add('Y-1'); writeFileSync(QF, JSON.stringify({ ...queue(), concurrency: 1 })); });
  t('its credit used up, it waits on no slot, which new work takes', [waiter(), started('Y-1')], [['triaged', 'usage', []], ['running', 'plus']]);
  { const q = queue(); q.tickets['Y-1'].state = 'done'; q.tickets['Y-2'] = NEW('Y-2'); writeFileSync(QF, JSON.stringify(q)); }
  credits.pin = TPFX.active;
  await pass();
  t('the credit back, it still waits on no slot while that process runs, and new work starts', [waiter(), started('Y-2'), /S-1: WORKTREE IN USE . its last session may still write to its branch/.test(out)], [['triaged', 'usage', []], ['running', 'tp'], true]);
  { const q = queue(); q.tickets['Y-2'].state = 'done'; writeFileSync(QF, JSON.stringify(q)); }
  await pass();
  t('with nothing else to start, the pass gives its reason', [report.spawnedNone(), report.reasons('S-1')], [true, [true]]);
  await new Promise((done) => { left.on('exit', done); left.kill('SIGKILL'); });
  await pass();
  t('that process gone, it resumes in its own session', [started('S-1'), calls('S-1')], [['running', 'tp'], [`preflight|${TP_MODEL}|${tpKey}`, `resume|${TP_MODEL}|${tpKey}`]]);
}

// A red base's repair or an expedited ticket held in its start, by the limit of the provider it started on or by the
// account rule, keeps its extra slot: with every cap at 1, and with only the batch's own number at 1.
{
  const subsWas = readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8'), capsWas = readFileSync(CONFIG, 'utf8');
  const LIVE_ONE = { state: 'running', running_at: new Date().toISOString() };
  const HOLDS = { "its recorded provider's limit": () => writeFileSync(REFUSE, GO_MODEL),
    'the account rule': () => {
      writeFileSync(env.DESK_SUBSCRIPTIONS, subsWas.replace('| tp | - |', '| tp | tp@x.io |').replace('| plus | - |', '| plus | go@x.io |'));
      setMachineRows(`${machineRows}| \`shared-accounts\` | \`go@x.io owner elsewhere\` | x |\n`);
    } };
  for (const [caps, cap] of [['the machine and the repo capped at 1', 1], ['room on the machine and in the repo', 9]]) {
    for (const [held, hold] of Object.entries(HOLDS)) {
      for (const [name, mark] of [["a red base's repair", { admitted_by: 'base-red' }], ['an expedited handoff', { expedited: true }]]) {
        if (cap > 1 && mark.admitted_by) continue; // its slot is above every cap, whatever they are
        setMachineRows(`| \`autopilot-concurrency\` | \`${cap} / ${cap}\` | x |\n`);
        writeFileSync(CONFIG, capsWas.replace('`9 / 9` | `9 / 9`', `\`${cap} / ${cap}\` | \`${cap} / ${cap}\``));
        hold();
        await crowd('active', 1, { 'L-1': [TP_LOGIN, LIVE_ONE], 'S-1': [GO_LOGIN, { ...HANDOFF, ...mark }] }, Object.fromEntries(['N-1', 'N-2', 'N-3'].map((k) => [k, NEW(k)])), ['sid-L-1']);
        const running = () => Object.keys(queue().tickets).filter((k) => queue().tickets[k].state === 'running');
        const seen = [running()];
        for (let i = 0; i < 2; i++) {
          writeFileSync(LIVE, JSON.stringify(running().map((k) => ({ sessionId: queue().tickets[k].session_id, pid: 999999 }))));
          await pass();
          seen.push(running());
        }
        t(`${name} held in its start by ${held} gives its extra slot to no other ticket, over three passes with ${caps}`, [seen, queue().tickets['S-1'].state], [Array(3).fill(['L-1']), 'triaged']);
        if (mark.admitted_by) t('... and the report says what held the repair', /S-1: a red base's repair, its own slot was kept for it but it did not start this pass \((the usage limit was met|the shared account rule)/.test(out), true);
        rmSync(REFUSE, { force: true });
        writeFileSync(env.DESK_SUBSCRIPTIONS, subsWas);
      }
    }
  }
  writeFileSync(CONFIG, capsWas);
  writeFileSync(LIVE, '[]');
  setMachineRows('');
}

end();
