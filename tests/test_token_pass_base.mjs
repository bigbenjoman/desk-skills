// suite: a repo pinned to Token Pass, its base fix (the worker that merges main into a feature branch, while the credit is used up)
// layer: L3
// budget: 150 DS-1274
// covers: desk/bin/pass/limit-chain-run.mjs desk/bin/pass/batch-base.mjs desk/bin/pass/start-basefix.mjs
// Its fixture is token_pass_pin_setup.mjs.
import { TPFX } from './vercel-gateway.mjs';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runningIn } from '../desk/bin/borrow.mjs';
import { endpointLimitLine } from '../desk/bin/usage-limit.mjs';
import {
  CONFIG, GO_LOGIN, GO_MODEL, LIVE, QF, RESET, T, TP, TP_LOGIN, TP_MODEL, add, beside, calls, claimT, claims, credits, end, env, fails, fallback,
  finish, goKey, on, out, pass, queue, repo, setMachineRows, started, state, stub, t, tpKey, world,
} from './token_pass_pin_setup.mjs';

const configWas = readFileSync(CONFIG, 'utf8'), SUBS = readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8');
const cx = join(T, 'cx');
mkdirSync(cx, { recursive: true });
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
