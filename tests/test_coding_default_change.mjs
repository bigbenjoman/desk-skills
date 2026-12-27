// suite: the coding default changing under a batch (tickets under way stay where they started; a start planned before the change waits for the next pass)
// layer: L3
// budget: 60 DS-2051
// covers: desk/bin/worker-policy.mjs desk/bin/pass/start-login.mjs desk/bin/pass/start-local.mjs desk/bin/pass/limit-chain-run.mjs
// The real pass.mjs and the real worker policy, on the fixture token_pass_pin_setup.mjs, its repo unpinned here.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FIX, GO_LOGIN, GO_MODEL, HANDOFF, RESUME, T, about, add, calls, deskHome, end, env, goKey, later, on, out, own, pass, queue, stub, t, world,
} from './token_pass_pin_setup.mjs';

const subs = (codes, { go = true } = {}) => `| Tool | Name | Folder | Rule |
|---|---|---|---|
| claude | default | ~/.claude | default |
${go ? `| opencode-go | plus | ${goKey} | ${codes === 'go' ? 'default' : 'unused'} |

## OpenCode Go

| Name | Account | Plan | Model |
|---|---|---|---|
| plus | - | Go Plus | ${GO_MODEL} |
` : ''}`;
const codesOn = (codes, opts) => writeFileSync(env.DESK_SUBSCRIPTIONS, subs(codes, opts));
// A subscriptions file put in place once, as the worktree is set up or as a preflight passes: both come after
// the pass has read the default and planned its starts.
const AT_SETUP = join(T, 'switch-at-setup'), AT_PREFLIGHT = join(T, 'switch-at-preflight');
const switching = (file) => `if [ -e "${file}" ]; then mv "${file}" "${env.DESK_SUBSCRIPTIONS}"; fi`;
const [setup, spawn] = ['setup-worktree.sh', 'spawn-worker.sh'].map((f) => join(deskHome, 'bin', f));
writeFileSync(setup, `${switching(AT_SETUP)}\n${readFileSync(setup, 'utf8')}`);
writeFileSync(spawn, readFileSync(spawn, 'utf8').replace('echo "[preflight] pass"', `${switching(AT_PREFLIGHT)}; echo "[preflight] pass"`));

const CLAUDE_LOGIN = own({});
const onClaude = (how) => [`preflight|opus|`, `${how}|opus|`];
const onGo = (how) => [`preflight|${GO_MODEL}|${goKey}`, `${how}|${GO_MODEL}|${goKey}`];
const row = (k) => { const x = queue().tickets[k]; return [x.state, x.login?.go?.name ?? x.login?.name ?? null]; };
const waits = (k) => { const x = queue().tickets[k]; return [x.state, x.park ?? null, x.failed ?? null, x.session_id ?? null, x.port ?? null, x.spawn_failed ?? null, x.login ?? null]; };
const READY = ['triaged', null, null, null, null, null, null];
const check = (name, got, want, k) => { t(name, got, want); if (JSON.stringify(got) !== JSON.stringify(want)) console.log(about(k).join('\n') || out); };

for (const [from, to, FIRST, NEXT, first] of [['claude', 'go', onClaude, onGo, 'opus'], ['go', 'claude', onGo, onClaude, GO_MODEL]]) {
  for (const [when, file, refusedAt] of [['before its preflight', AT_SETUP, []], ['after its preflight passed', AT_PREFLIGHT, FIRST('start').slice(0, 1)]]) {
    world('off', 'active');
    codesOn(from);
    writeFileSync(file, subs(to));
    await pass();
    check(`AC2 ${from} to ${to} ${when}: the planned start stays ready, no park and nothing failed`, [waits('Y-1'), calls('Y-1'), existsSync(file)], [READY, refusedAt, false], 'Y-1');
    t(`AC2 ${from} to ${to} ${when}: and the pass says why`, new RegExp(`Y-1: the subscription this repo codes on changed after this pass planned its start \\(Worker held: .*it asked for .*${first}.*\\); it stays ready`).test(out), true);
    await pass();
    check(`AC2 ${from} to ${to} ${when}: the next pass starts it on the new default`, [row('Y-1')[0], calls('Y-1').slice(refusedAt.length)], ['running', NEXT('start')], 'Y-1');
  }
}

// Every way a ticket's next session starts, once the default is the other subscription.
for (const [to, login, ON, name] of [['go', CLAUDE_LOGIN, onClaude, 'default'], ['claude', GO_LOGIN, onGo, 'plus']]) {
  codesOn(to);
  await later('active', { 'H-1': [login, HANDOFF], 'F-1': [login, FIX], 'R-1': [login, RESUME] }, () => add('N-1'));
  for (const [k, how] of [['H-1', 'stage 4b'], ['F-1', 'task'], ['R-1', 'resume']]) check(`AC1 the default ${to} now: ${how} of a ticket that started on ${name} stays there`, [row(k), calls(k)], [['running', name], ON(how)], k);
  check(`AC1 the default ${to} now: a new ticket starts on it`, [row('N-1')[0], calls('N-1')], ['running', to === 'go' ? on(GO_MODEL, goKey) : on('opus', '')], 'N-1');
}

// A switch in the middle of a pass whose handoffs were planned on the old default parks none of them.
codesOn('claude');
await later('active', { 'H-1': [CLAUDE_LOGIN, HANDOFF], 'H-2': [CLAUDE_LOGIN, HANDOFF] }, () => { writeFileSync(AT_PREFLIGHT, subs('go')); });
check('AC1 the default changed as two handoffs start: both start where their tickets did', ['H-1', 'H-2'].map((k) => [row(k), calls(k)]), Array(2).fill([['running', 'default'], onClaude('stage 4b')]), 'H-');

// A ticket with a PR that starts over at Stage 0 is new work on the default, and is put back as it was too.
const OVER = { result: { pr: 9 } };
const over = (k) => { const x = queue().tickets[k]; return [x.state, x.result?.pr ?? null, x.session_id, x.login?.name ?? null, x.login?.go ?? null, x.park ?? null, x.failed ?? null, x.spawn_failed ?? null]; };
codesOn('claude');
await later('active', { 'S-1': [CLAUDE_LOGIN, OVER] }, () => { writeFileSync(AT_PREFLIGHT, subs('go')); });
check('AC2 a start over at Stage 0 refused as the default changed is put back, not parked', [over('S-1'), calls('S-1')], [['triaged', 9, 'sid-S-1', 'default', null, null, null, null], onClaude('start').slice(0, 1)], 'S-1');
await pass();
check('AC2 and the next pass starts it over on the new default', [row('S-1'), calls('S-1').slice(1)], [['running', 'plus'], onGo('start')], 'S-1');
// Its old login signed out, it still starts there; a handoff of the same login waits, naming it.
const claude = join(stub, 'claude'), signedIn = readFileSync(claude, 'utf8');
await later('active', { 'S-2': [CLAUDE_LOGIN, OVER], 'H-3': [CLAUDE_LOGIN, HANDOFF] }, () => writeFileSync(claude, signedIn.replace('"loggedIn":true', '"loggedIn":false')));
check('a start over whose old login is signed out starts on the default', [row('S-2'), calls('S-2')], [['running', 'plus'], onGo('start')], 'S-2');
check('AC4 a handoff whose login is signed out waits, naming it', [queue().tickets['H-3'].state, calls('H-3'), /H-3: its next session runs on Claude default, where it started, which cannot start it: Claude default is signed out/.test(out)], ['triaged', [], true], 'H-3');
writeFileSync(claude, signedIn);

// The subscription a ticket started on, removed: its next session never moves to the default.
codesOn('claude', { go: false });
await later('active', { 'H-1': [GO_LOGIN, HANDOFF] });
check('AC4 a handoff whose subscription was removed starts nothing', [queue().tickets['H-1'].state, calls('H-1')], ['triaged', []], 'H-1');
check('AC4 and the reason names it', /H-1: its next session runs on #3 Go Plus, where it started, which cannot start it: #3 Go Plus is no longer one of this computer's subscriptions/.test(out), true, 'H-1');
codesOn('claude');
await pass();
check('AC4 back in the list, it starts there with nothing requeued', [row('H-1'), calls('H-1')], [['running', 'plus'], onGo('stage 4b')], 'H-1');

end();
