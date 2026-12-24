// suite: pass limit chain: where new coding work goes while Claude is at its usage limit (DS-1724)
// layer: L1
// covers: desk/bin/pass/limit-chain.mjs desk/bin/pass/limit-chain-run.mjs desk/bin/fallback-state.mjs
import { forgetMachineProfile } from '../desk/bin/desk-env.mjs';
import {
  readFallbackState,
  writeFallbackState,
} from '../desk/bin/fallback-state.mjs';
import { GO } from '../desk/bin/logins.mjs';
import { parseConfigFile } from '../desk/bin/desk-env.mjs';
import {
  chainAfter,
  chainBefore,
  freeSince,
  spendGoMarks,
} from '../desk/bin/pass/limit-chain-run.mjs';
import {
  chainApplies,
  chainTakes,
  decideChain,
  stageWait,
  walkChain,
} from '../desk/bin/pass/limit-chain.mjs';
import {
  chainPick,
  reviewPick,
  startPick,
  taskPick,
} from '../desk/bin/pass/start-login.mjs';
import { scratch } from './scratch.mjs';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const HOUR = 3600;
const secs = (h) => Math.floor(NOW / 1000) + h * HOUR;
const claudeRow = { tool: 'claude', name: 'work', dir: '/work', configDir: '/work', folder: '~/.claude-work', rule: 'default', seq: 1 };
const goRow = { tool: GO, name: 'go1', dir: '/keys/go1', folder: '~/keys/go1', model: `${GO}/kimi-k2`, seq: 2, account: 'me@example.com' };
const goOff = { ...goRow, name: 'go0', dir: '/keys/go0', rule: 'off', seq: 0 };
const codexRow = { tool: 'codex', name: 'cx', dir: '/cx', configDir: '/cx', folder: '~/.codex', rule: 'default', seq: 3 };
const subs = { logins: [claudeRow, codexRow], go: [goOff, goRow], repos: [], coder: null };
const on = (order) => ({ on: true, order, problem: null });
const gate = (g) => async () => g;
const free = { why: null, kind: null, resetsAt: null };
const codexOk = () => ({ unusable: null, until: null });
const walk = (order, { go = free, codex = codexOk, s = subs, goConfig = null } = {}) => walkChain({ fallback: on(order), subs: s, goGate: gate(go), codexState: codex, goConfig, now: NOW });
const config = (cell) => {
  const file = join(scratch('limit-chain-config-'), 'config.md');
  writeFileSync(file, cell == null ? '# no §3\n' : `## 3. Permissions\n\n| Key | What | Recommended | Your setting |\n|---|---|---|---|\n| \`opencode-go\` | models | \`no\` | ${cell} |\n`);
  return parseConfigFile(file);
};
const claude = { type: 'five_hour', resetsAt: secs(2) };
const EMPTY_PREV = { active: null, since: null, claude_back_at: null, hold: null, skipped: [] };

// Which repos take part: only one coding on the Claude default.
const claudeRepo = { source: 'default', login: claudeRow, go: null, codex: null };
t('a repo on the Claude default takes part', chainApplies(claudeRepo), true);
t('AC pinned: a repo pinned to a Claude subscription is unchanged', chainApplies({ ...claudeRepo, source: 'row' }), false);
t('a repo pinned by DESK_SUBSCRIPTION is unchanged', chainApplies({ ...claudeRepo, source: 'DESK_SUBSCRIPTION' }), false);
t('a repo whose coding default is Go is unaffected', chainApplies({ source: 'default', login: null, go: goRow, codex: null }), false);
t('a repo whose coding default is Codex is unaffected', chainApplies({ source: 'default', login: null, go: null, codex: codexRow }), false);

// The walk: the order respected, first usable wins, each one skipped with why.
{
  const a = await walk(['go', 'codex']);
  t('AC1 go,codex takes Go first', a.pick?.vendor, 'go');
  t('AC1 on the first Go row not off', a.pick?.sub.name, 'go1');
  t('AC1 the Go pick carries a gate goPick reads', j([a.pick?.gate.why, a.pick?.gate.sub.name]), j([null, 'go1']));
  const b = await walk(['codex', 'go']);
  t('AC1 codex,go takes Codex first, on its default login', j([b.pick?.vendor, b.pick?.sub.name]), j(['codex', 'cx']));
  const c = await walk(['go', 'codex'], { go: { why: 'at its 5-hour limit until x', kind: 'limit', resetsAt: secs(1) } });
  t('AC2 a capped Go is skipped and Codex taken', c.pick?.vendor, 'codex');
  t('AC2 the skipped one says why, and when it is back', j([c.skipped[0].vendor, /is at its 5-hour limit/.test(c.skipped[0].why), c.skipped[0].at]), j(['go', true, new Date(secs(1) * 1000).toISOString()]));
  const d = await walk(['codex', 'go'], { codex: () => ({ unusable: 'is signed out', until: null }) });
  const d2 = await walk(['codex', 'go'], { codex: () => ({ unusable: 'could not be checked (could not run codex: ENOENT)', until: null }) });
  t('a Codex login that could not be checked is skipped, and Go taken', j([d2.pick?.vendor, /could not be checked/.test(d2.skipped[0].why)]), j(['go', true]));
  t('a signed-out Codex is skipped with why', j([d.pick?.vendor, /is signed out/.test(d.skipped[0].why)]), j(['go', true]));
  const e = await walk(['go'], { s: { ...subs, go: [goOff] } });
  t('no Go row usable is skipped as none here', j([e.pick, /no OpenCode Go subscription/.test(e.skipped[0].why)]), j([null, true]));
  const f = await walk(['go'], { s: { ...subs, go: [{ ...goRow, model: 'anthropic/claude' }] } });
  t('a Go row without a Go model is skipped', /not an OpenCode Go model/.test(f.skipped[0].why), true);
  const g = await walk(['go'], { go: { why: 'key refused (401)', kind: 'key', resetsAt: null } });
  t('a refused Go key is skipped with no time back', j([g.pick, g.skipped[0].at, /has key refused/.test(g.skipped[0].why)]), j([null, null, true]));
  const denied = await walk(['go', 'codex'], { goConfig: config('`no`') });
  t('DS-1819 AC1/AC4 opencode-go no skips usable Go, names the row, and takes Codex', j([denied.pick?.vendor, /config §3 opencode-go/.test(denied.skipped[0]?.why)]), j(['codex', true]));
  for (const [name, goConfig] of [['unset', config(null)], ['not naming the model', config('`other eu zero-retention`')]]) {
    const w = await walk(['go', 'codex'], { goConfig });
    t(`DS-1819 AC1 opencode-go ${name} skips Go and takes Codex`, j([w.pick?.vendor, /config §3 opencode-go/.test(w.skipped[0]?.why)]), j(['codex', true]));
  }
  const allowed = await walk(['go', 'codex'], { goConfig: config('`kimi-k2 eu zero-retention`') });
  t('DS-1819 AC1 a row naming the subscription model keeps Go eligible', allowed.pick?.vendor, 'go');
  const recorded = decideChain({ applies: true, fallback: on(['go', 'codex']), claude, walk: denied, prev: EMPTY_PREV, now: NOW });
  t('DS-1819 AC3 the recorded skip marks the row\'s, for the machine-wide view', j(recorded.state.skipped.map((s) => [s.vendor, s.kind ?? null])), j([['go', 'config']]));
}

// The decision.
{
  const w = await walk(['go', 'codex']);
  const off = decideChain({ applies: true, fallback: { on: false, order: ['go', 'codex'], problem: null }, claude, walk: w, prev: EMPTY_PREV, now: NOW });
  t('AC7 off means no change: nothing active, no line', j([off.chain, off.state.active, off.state.hold, off.line]), j([null, null, null, null]));
  const pinned = decideChain({ applies: false, fallback: on(['go']), claude, walk: w, prev: EMPTY_PREV, now: NOW });
  t('a pinned repo never engages', pinned.chain, null);
  const paced = decideChain({ applies: true, fallback: on(['go']), claude: null, walk: w, prev: EMPTY_PREV, now: NOW });
  t('pacing is not a limit: with no Claude hold nothing moves', j([paced.chain, paced.line]), j([null, null]));
  const go = decideChain({ applies: true, fallback: on(['go', 'codex']), claude, walk: w, prev: EMPTY_PREV, now: NOW });
  t('AC1 at a Claude limit new coding work goes to Go', j([go.chain?.vendor, go.state.active, go.state.since, go.state.claude_back_at]), j(['go', 'go', new Date(NOW).toISOString(), new Date(claude.resetsAt * 1000).toISOString()]));
  t('AC8 the switch is said in one line naming the vendor', /^fallback: Claude is at the 5-hour usage limit until .*: new coding work goes to #\d+ Go/.test(go.line), true);
  const again = decideChain({ applies: true, fallback: on(['go']), claude, walk: w, prev: { ...go.state }, now: NOW + 60_000 });
  t('AC8 no line while it stays, and since is kept', j([again.line, again.state.since]), j([null, go.state.since]));
  const back = decideChain({ applies: true, fallback: on(['go']), claude: null, walk: null, prev: go.state, now: NOW });
  t('AC6 back to Claude at its reset', j([back.chain, back.state.active, back.state.hold]), j([null, null, null]));
  t('AC6/AC8 the return is said, running workers finishing their stage', /^fallback: Claude's limit lifted: new coding work goes back to Claude; workers already running on OpenCode Go finish their stage there$/.test(back.line), true);
  const turnedOff = decideChain({ applies: true, fallback: { on: false, order: ['go'], problem: null }, claude, walk: null, prev: go.state, now: NOW });
  t('turning it off mid-limit returns to Claude, said so', /^fallback: the fallback is off: new coding work goes back to Claude/.test(turnedOff.line), true);

  const full = { pick: null, skipped: [{ vendor: 'go', why: 'go full', at: new Date(secs(1) * 1000).toISOString() }, { vendor: 'codex', why: 'cx full', at: new Date(secs(3) * 1000).toISOString() }] };
  const hold = decideChain({ applies: true, fallback: on(['go', 'codex']), claude, walk: full, prev: go.state, now: NOW });
  t('AC2 every vendor full: a hold, nothing active', j([hold.chain, hold.state.active]), j([null, null]));
  t('AC2 the hold lifts at the first reset among Claude and the chain', j(hold.state.hold), j({ first_back: { vendor: 'go', at: new Date(secs(1) * 1000).toISOString() } }));
  t('AC2 its skipped vendors are recorded without times', j(hold.state.skipped), j([{ vendor: 'go', why: 'go full' }, { vendor: 'codex', why: 'cx full' }]));
  t('AC8 the hold is said', /every vendor in the order is full .*first back go/.test(hold.line), true);
  const claudeFirst = decideChain({ applies: true, fallback: on(['go']), claude: { type: 'five_hour', resetsAt: secs(0.5) }, walk: full, prev: EMPTY_PREV, now: NOW });
  t('AC2 Claude back first is named first back', claudeFirst.state.hold.first_back.vendor, 'claude');
  const lifted = decideChain({ applies: true, fallback: on(['go', 'codex']), claude, walk: w, prev: hold.state, now: NOW + HOUR * 1000 });
  t('AC2 the hold lifts once a vendor is back', j([lifted.state.hold, lifted.chain?.vendor]), j([null, 'go']));
  const holdLifted = decideChain({ applies: true, fallback: on(['go']), claude: null, walk: null, prev: hold.state, now: NOW });
  t('AC2 a hold Claude lifts says new work is back on Claude', /goes back to Claude/.test(holdLifted.line), true);
}

// What the chain takes: new coding work only. Codex never takes a paused worker's move.
{
  const goChain = { vendor: 'go' };
  const cxChain = { vendor: 'codex' };
  const fresh = { resume: false, handoff: false, fixing: false, pr: false, later: false };
  t('a fresh ticket goes to the chain', chainTakes(goChain, {}, fresh), true);
  t('AC4 a resume waits for Claude', chainTakes(goChain, {}, { ...fresh, resume: true }), false);
  t('AC4 a fix try (Fable included) waits for Claude', chainTakes(goChain, {}, { ...fresh, fixing: true }), false);
  t('AC4 a handoff waits for Claude', chainTakes(goChain, {}, { ...fresh, handoff: true }), false);
  t('AC4 a round resumed at a later stage waits for Claude', chainTakes(goChain, {}, { ...fresh, later: true }), false);
  t('AC4 work on an open PR waits for Claude', chainTakes(goChain, {}, { ...fresh, pr: true }), false);
  t('AC5 a paused worker the order moved off Claude goes to Go, whatever stage', chainTakes(goChain, { login_moved: { stage: '4', to: 'go' } }, { ...fresh, handoff: true, later: true, pr: true }), true);
  t('AC5 Codex never for a paused move, even one with nothing handed on', chainTakes(cxChain, { login_moved: { stage: '4', to: 'go' } }, fresh), false);
  t('an older move between Claude logins gives Go no handoff', chainTakes(goChain, { login_moved: { stage: '4' } }, { ...fresh, handoff: true }), false);
  t('nothing is taken with no chain', chainTakes(null, {}, fresh), false);
  t('DS-1867 what of each kind keeps it off the order is named, by the rule that refused it', j([stageWait('go', {}, fresh), ...['resume', 'fixing', 'handoff', 'later', 'pr'].map((k) => stageWait('go', {}, { ...fresh, [k]: true })),
    stageWait('codex', { login_moved: { to: 'go' } }, fresh)]), j([null, 'resume', 'fix', 'handoff', 'later-stage', 'open-pr', 'go-only']));
}

// The pick: the vendor's own subscription, with its model and key; reviews and supervisor-side work
// stay on Claude.
{
  const own = { tool: 'claude', name: 'own', dir: '/own', configDir: '/own' };
  const stalls = [];
  const ctx = { inherits: false, ownLogin: own, repoSub: { login: claudeRow, email: null, source: 'default', from: 'x', fix: 'the row' }, subs, health: {},
    checkLogin: () => ({ state: 'signed in' }), personStall: (l) => stalls.push(l), sayWait: () => {}, codexReading: () => ({ until: null }), repoCheck: null, noLoginWhy: null };
  const w = await walk(['go']);
  const p = chainPick(ctx, w.pick);
  t('DS-1856 the Go fallback cannot replace the configured coding subscription', p, null);
  const c = chainPick(ctx, (await walk(['codex'])).pick);
  t('DS-1856 the Codex fallback cannot replace the configured coding subscription', c, null);
  t('AC4 a review on this repo stays on its Claude login', reviewPick(ctx)?.login.name, 'work');
  t('AC4 a task (commit, push) stays on its Claude login', taskPick(ctx)?.login.name, 'work');
  t('DS-1856 a Fable start is refused', startPick(ctx, { fixing: true, fable: true }), null);
}

// pass.mjs's side: the decision after the usage-limit step, and the marker spent on a real start.
{
  const w = await walk(['go']);
  const still = { type: 'unknown', resetsAt: secs(1), preflight: null, login: claudeRow };
  const before = { applies: true, fallback: on(['go']), prev: EMPTY_PREV, still, walk: w };
  const report = { advanced: [], stalled: [] };
  const a = chainAfter(before, { usageHold: null, dry: true, report });
  t('Claude held only by the record: the chain takes work and the hold is set from it', j([a.chain?.vendor, a.hold === still]), j(['go', true]));
  t('and the switch is said', report.advanced.length, 1);
  const b = chainAfter(before, { usageHold: claude, dry: true, report: { advanced: [], stalled: [] } });
  t('a hold already set is kept as it is', b.hold, null);
  const c = chainAfter({ ...before, still: null }, { usageHold: null, dry: true, report: { advanced: [], stalled: [] } });
  t('AC6 no Claude limit at all: back on Claude, nothing held', j([c.chain, c.hold]), j([null, null]));
  const sets = [];
  spendGoMarks(['A', 'B', 'C'], { A: { state: 'running', login_moved: { to: 'go' } }, B: { state: 'triaged', login_moved: { to: 'go' } }, C: { state: 'running' } }, (k, f) => sets.push(`${k} ${f}`));
  t('the Go move marker is spent only on a start that is running', j(sets), j(['A login_moved.to=null']));
}

// The fallback order's decision for the pass's decision record, each vendor skipped by one reason code.
{
  const since = new Date(NOW - 2 * HOUR * 1000).toISOString();
  const read = (hoursAgo) => ({ five_hour: null, seven_day: null, at: NOW - hoursAgo * HOUR * 1000, none: [] });
  const goFull = (claudeRead) => ({ why: 'at its 5-hour limit until x', kind: 'limit', resetsAt: secs(1), claude: claudeRead });
  const cxFull = (claudeRead) => () => ({ unusable: null, until: secs(3), claude: claudeRead });
  const recordOf = async (order, { go = free, codex = codexOk, s = subs, goConfig = null, from = since } = {}) => {
    const w = await walkChain({ fallback: on(order), subs: s, goGate: gate(go), codexState: codex, goConfig, since: from, now: NOW });
    return chainAfter({ applies: true, fallback: on(order), prev: EMPTY_PREV, still: null, walk: w }, { usageHold: claude, dry: true, report: { advanced: [], stalled: [] } }).record;
  };
  t('DS-1829 AC2 a vendor picked is the decision, with nothing skipped', j(await recordOf(['go', 'codex'])), j({ decision: 'go', skipped: [] }));
  t('DS-1829 AC2 a limit on a reading newer than the standing decision is limited, on one older stale_reading, and every vendor full is a hold',
    j(await recordOf(['go', 'codex'], { go: goFull(read(1)), codex: cxFull(read(3)) })), j({ decision: 'hold', skipped: [{ vendor: 'go', reason: 'limited', back_at: new Date(secs(1) * 1000).toISOString() }, { vendor: 'codex', reason: 'stale_reading', back_at: new Date(secs(3) * 1000).toISOString() }] }));
  t('DS-1829 AC2 with no decision standing, or no reading time, a limit is limited', j([(await recordOf(['codex'], { codex: cxFull(read(3)), from: null })).skipped, (await recordOf(['go'], { go: goFull(null) })).skipped]),
    j([[{ vendor: 'codex', reason: 'limited', back_at: new Date(secs(3) * 1000).toISOString() }], [{ vendor: 'go', reason: 'limited', back_at: new Date(secs(1) * 1000).toISOString() }]]));
  t('DS-1829 AC2 a §3 row that grants no Go model is not_permitted, and Codex is the decision', j(await recordOf(['go', 'codex'], { goConfig: config('`no`') })), j({ decision: 'codex', skipped: [{ vendor: 'go', reason: 'not_permitted' }] }));
  t('DS-1829 AC2 so is a subscription with no Go model', (await recordOf(['go'], { s: { ...subs, go: [{ ...goRow, model: null }] } })).skipped[0].reason, 'not_permitted');
  t('DS-1829 AC2 no subscription, a signed-out login and a refused key are no_subscription', j([(await recordOf(['go'], { s: { ...subs, go: [] } })), (await recordOf(['codex'], { codex: () => ({ unusable: 'is signed out', until: null }) })),
    (await recordOf(['go'], { go: { why: 'key refused (401)', kind: 'key', resetsAt: null } }))].map((r) => r.skipped[0].reason)), j(['no_subscription', 'no_subscription', 'no_subscription']));
  const unwalked = (more) => chainAfter({ applies: true, fallback: { ...on(['go']), on: false }, prev: EMPTY_PREV, still: null, walk: null, ...more }, { usageHold: claude, dry: true, report: { advanced: [], stalled: [] } }).record;
  t('DS-1829 AC2 the order off at a Claude limit decides none', j(unwalked({})), j({ decision: 'none', skipped: [] }));
  t('DS-1829 AC2 a repo that takes no part in the order consulted nothing', unwalked({ applies: false }), null);
  t('DS-1829 AC2 nor does a pass with no Claude limit', chainAfter({ applies: true, fallback: on(['go']), prev: EMPTY_PREV, still: null, walk: null }, { usageHold: null, dry: true, report: { advanced: [], stalled: [] } }).record, null);
}

// A recorded Claude reset is dropped once a newer reading finds the login free (the latched hold:
// a 7-day rejection recorded for Tue held every PR's work after the account read 48% used).
{
  const since = new Date(NOW - 24 * HOUR * 1000).toISOString();
  const free = { five_hour: { utilization: 0, resetsAt: secs(4) }, seven_day: { utilization: 0.48, resetsAt: secs(29) }, at: NOW - 60_000, none: [] };
  t('a reading after the record with no window full frees the login', freeSince(free, since, NOW), true);
  t('a reading from before the record does not', freeSince({ ...free, at: NOW - 48 * HOUR * 1000 }, since, NOW), false);
  t('a reading with a full window does not', freeSince({ ...free, seven_day: { utilization: 1, resetsAt: secs(90) } }, since, NOW), false);
  t('a reading naming neither window does not', freeSince({ five_hour: null, seven_day: null, at: NOW, none: [] }, since, NOW), false);
  t('no reading or no record time does not', j([freeSince(null, since, NOW), freeSince(free, null, NOW)]), j([false, false]));
}

// chainBefore keeps the recorded hold only while no reading since the record finds the login free.
{
  const dir = scratch('chain-before-');
  process.env.DESK_MACHINE = join(dir, 'machine.md');
  process.env.DESK_AUTOPILOT_STATE = dir;
  writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `vendor-fallback` | `on` | x |\n| `vendor-fallback-order` | `none` | x |\n');
  const since = new Date(NOW - 24 * HOUR * 1000).toISOString();
  writeFallbackState({ active: 'go', since, claude_back_at: new Date(secs(48) * 1000).toISOString(), hold: null, skipped: [] }, join(dir, 'fallback-state.json'), new Date(NOW));
  const free = { five_hour: { utilization: 0, resetsAt: secs(4) }, seven_day: { utilization: 0.48, resetsAt: secs(29) }, at: NOW - 60_000, none: [] };
  // A recorded folder names its login; a record with none is the pass's own, here the repo's.
  const holdLogin = (own) => ({ login_dir: d }) => (d === undefined ? own : { tool: 'claude', name: d.slice(1), dir: d, configDir: d });
  const before = (reading) => chainBefore({ subs, repoSub: { source: 'default', login: claudeRow }, repoLogin: claudeRow, holdLogin: holdLogin(claudeRow), lifted: () => false,
    checkLogin: () => ({ state: 'signed in' }), stored: false, pausedHere: false, reading });
  t('a newer reading finding the login free lifts the recorded hold', (await before(() => free)).still, null);
  t('an older reading keeps it', (await before(() => ({ ...free, at: Date.parse(since) - 60_000 }))).still?.type, 'unknown');
  t('no reading keeps it', (await before(() => null)).still?.type, 'unknown');
  const judged = { ...free, at: Date.parse(since) - 60_000 };
  t('DS-1829 AC1 the hold it keeps carries the reading it was judged on', (await before(() => judged)).still?.reading, judged);

  // The record names the login its limit is on. Once the repo's subscription is another login,
  // the record is stale: it holds nothing, starts no walk, and is written lifted.
  const path = join(dir, 'fallback-state.json');
  const login5 = { tool: 'claude', name: 'login-5', dir: '/login-5', configDir: '/login-5' };
  const login6 = { tool: 'claude', name: 'login-6', dir: '/login-6', configDir: '/login-6' };
  writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `vendor-fallback` | `on` | x |\n| `vendor-fallback-order` | `go` | x |\n');
  forgetMachineProfile();
  const noGo = { ...subs, go: [] };
  const record = (claudeLogin) => writeFallbackState({ active: 'codex', since, claude_back_at: new Date(Date.now() + HOUR * 1000).toISOString(), hold: null, skipped: [],
    ...(claudeLogin === undefined ? {} : { claude_login: claudeLogin }) }, path, new Date(NOW));
  const probed = [];
  const on6 = ({ stored = null, own = login6 } = {}) => chainBefore({ subs: noGo, repoSub: { source: 'default', login: login6 }, repoLogin: login6, holdLogin: holdLogin(own),
    lifted: (l, login) => { probed.push(login.name); return false; }, checkLogin: () => ({ state: 'signed in' }), stored, pausedHere: false, reading: () => null });
  const after = (b, dry) => { const report = { advanced: [], stalled: [] }; return { ...chainAfter(b, { usageHold: null, dry, report }), report }; };
  t('DS-1848 a limit the order holds is recorded with its login\'s folder', j([decideChain({ applies: true, fallback: on(['go']), claude: { ...claude, login: login5 }, walk: await walk(['go']), prev: EMPTY_PREV, now: NOW }).state.claude_login,
    decideChain({ applies: true, fallback: on(['go']), claude: { ...claude, login: { dir: '/home/.claude', configDir: null } }, walk: await walk(['go']), prev: EMPTY_PREV, now: NOW }).state.claude_login]), j(['/login-5', null]));
  record('/login-5');
  const stale = await on6();
  t('DS-1848 AC1 a limit recorded for login-5 does not stand once the default is login-6, and nothing is walked or probed', j([stale.still, stale.walk, probed]), j([null, null, []]));
  t('DS-1848 AC1 so the pass gets no hold from it', j(after(stale, true).hold), 'null');
  const lifts = after(stale, false);
  t('DS-1848 AC2 the record is written lifted, and new coding work goes to no vendor', j([readFallbackState(path).active, readFallbackState(path).claude_back_at, lifts.chain]), j([null, null, null]));
  t('DS-1848 AC2 and it is said', j(lifts.report.advanced), j(['fallback: Claude\'s limit lifted: new coding work goes back to Claude; workers already running on Codex finish their stage there']));
  const hold5 = { type: 'five_hour', resets_at: Math.floor(Date.now() / 1000) + HOUR, preflight: null, login_dir: '/login-5' };
  t('DS-1848 AC3 a stored hold on login-5 starts no walk', (await on6({ stored: hold5 })).walk, null);
  t('DS-1856 a hold on the configured default also starts no vendor walk', (await on6({ stored: { ...hold5, login_dir: '/login-6' } })).walk, null);
  record('/login-6');
  const real = await on6();
  t('DS-1848 AC5 a limit recorded for login-6, the default, still stands on it', j([real.still?.type, real.still?.login.name, real.prev.since]), j(['unknown', 'login-6', since]));
  t('DS-1848 AC5 and holds the batch as before', after(real, true).hold === real.still, true);
  record(undefined);
  t('DS-1848 a record from before logins were recorded is the pass\'s own login\'s: it stands where that is the default',
    j([(await on6()).still?.type ?? null, (await on6({ own: login5 })).still]), j(['unknown', null]));
  delete process.env.DESK_MACHINE;
  delete process.env.DESK_AUTOPILOT_STATE;
}

// The state file: written each pass, read back with its defaults.
{
  const dir = scratch('chain-');
  const path = join(dir, 'fallback-state.json');
  t('no file reads as nothing active', j(readFallbackState(path).active), 'null');
  writeFallbackState({ active: 'go', since: 'a', claude_back_at: 'b', hold: null, skipped: [{ vendor: 'codex', why: 'x' }] }, path, new Date(NOW));
  const r = readFallbackState(path);
  t('a written state reads back', j([r.active, r.since, r.skipped.length, r.updated_at]), j(['go', 'a', 1, new Date(NOW).toISOString()]));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
