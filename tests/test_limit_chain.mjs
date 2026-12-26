// suite: pass limit chain: where new coding work goes while Claude is at its usage limit (DS-1724)
// layer: L1
// covers: desk/bin/pass/limit-chain.mjs desk/bin/pass/limit-chain-run.mjs desk/bin/fallback-state.mjs
import { TP_KIND } from './endpoint-test-row.mjs';
import { SLOW_STARTS, startSilent } from '../desk/bin/codex-holds.mjs';
import { forgetMachineProfile, parseConfigFile } from '../desk/bin/desk-env.mjs';
import {
  readFallbackState,
  writeFallbackState,
} from '../desk/bin/fallback-state.mjs';
import { GO } from '../desk/bin/logins.mjs';
import { vendorOrderOf } from '../desk/bin/machine.mjs';
import {
  chainAfter,
  chainBefore,
  chainTo,
  freeSince,
  laterStart,
  movedStart,
  offPinSub,
  spendMoveMarks,
  stageGate,
  stagePick,
} from '../desk/bin/pass/limit-chain-run.mjs';
import {
  chainApplies,
  chainTakes,
  decideChain,
  decidePinned,
  stageWait,
  walkChain,
} from '../desk/bin/pass/limit-chain.mjs';
import {
  chainPick,
  freshPick,
  goWaitWhy,
  limitPreflight,
  reviewPick,
  startPick,
  taskPick,
} from '../desk/bin/pass/start-login.mjs';
import { scratch } from './scratch.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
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
const tpRow = { tool: TP_KIND, name: 'tp1', dir: '/keys/tp1', folder: '~/test-logins/tp1', model: `${TP_KIND}/glm-5`, seq: 4 };
const subs = { logins: [claudeRow, codexRow], go: [goOff, goRow, tpRow], repos: [], coder: null };
const on = (order) => ({ on: true, order, problem: null });
const gate = (g) => async () => g;
const free = { why: null, kind: null, resetsAt: null };
const codexOk = () => ({ unusable: null, until: null });
// How Go stands once its 5-hour window has filled (go-usage.mjs goStanding).
const goFull = () => ({ why: '#3 Go is at its 5-hour limit until 14:00', window: 'five_hour', resetsAt: 1900000000, claude: null });
// `go` is OpenCode Go's gate, `tp` the test provider's: each endpoint provider brings its own.
const walk = (order, { go = free, tp = free, codex = codexOk, s = subs, endpointGate = null, goConfig = null } = {}) => walkChain({ fallback: on(order), subs: s,
  endpointGate: endpointGate ?? ((sub) => gate(sub.tool === TP_KIND ? tp : go)()), codexState: codex, goConfig, now: NOW });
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
  const other = await walk([TP_KIND, 'go'], { goConfig: config('`kimi-k2 eu zero-retention`') });
  t('DS-1819 another endpoint provider is held to its own §3 row, not OpenCode Go\'s', j([other.pick?.vendor, other.skipped[0]?.kind, other.skipped[0]?.code]), j(['go', 'config', 'not_permitted']));
}

// Any endpoint provider in the order, by its row's kind, each through its own start gate.
{
  const unset = await walk(vendorOrderOf(undefined).order, { tp: { why: 'should not be read', kind: 'key', resetsAt: null } });
  t('DS-1765 AC1 no order set walks OpenCode Go then Codex, as before', j([vendorOrderOf(undefined).order, unset.pick?.vendor, unset.skipped]), j([['go', 'codex'], 'go', []]));
  const unsetGoFull = await walk(vendorOrderOf(undefined).order, { go: { why: 'at its 5-hour limit until x', kind: 'limit', resetsAt: secs(1) } });
  t('DS-1765 AC1 and Codex next when Go is full, the provider row never tried', j([unsetGoFull.pick?.vendor, unsetGoFull.skipped.map((s) => s.vendor)]), j(['codex', ['go']]));
  const first = await walk([TP_KIND, 'go', 'codex']);
  t('DS-1765 AC2 a provider named first is taken, on its own row', j([first.pick?.vendor, first.pick?.sub.name, first.pick?.gate.sub.name]), j([TP_KIND, 'tp1', 'tp1']));
  const moved = decideChain({ applies: true, fallback: on([TP_KIND, 'go', 'codex']), claude, walk: first, prev: EMPTY_PREV, now: NOW });
  t('DS-1765 AC2 the fallback state records the work as moved to that provider', j([moved.chain?.vendor, moved.state.active]), j([TP_KIND, TP_KIND]));
  t('DS-1765 AC2 the switch names its subscription', /new coding work goes to #\d+ Test$/.test(moved.line), true);
  const back = decideChain({ applies: true, fallback: on([TP_KIND]), claude: null, walk: null, prev: moved.state, now: NOW });
  t('DS-1765 the return names the provider by its label', /workers already running on Test Provider finish their stage there$/.test(back.line), true);
  const refused = await walk([TP_KIND, 'go', 'codex'], { tp: { why: 'no key (the key file /keys/tp1 does not exist)', kind: 'key', resetsAt: null } });
  t('DS-1765 AC3 its gate refusing moves the work to the next vendor in the order', refused.pick?.vendor, 'go');
  const next = decideChain({ applies: true, fallback: on([TP_KIND, 'go', 'codex']), claude, walk: refused, prev: EMPTY_PREV, now: NOW });
  t('DS-1765 AC3 the fallback state names why the provider was skipped', j([next.state.active, next.state.skipped]), j(['go', [{ vendor: TP_KIND, why: '#5 Test has no key (the key file /keys/tp1 does not exist)' }]]));
  const toCodex = await walk([TP_KIND, 'codex'], { tp: { why: 'at its limit', kind: 'limit', resetsAt: secs(2) } });
  t('DS-1765 AC3 a provider at its limit is skipped to Codex, with when it is back', j([toCodex.pick?.vendor, toCodex.skipped[0].at]), j(['codex', new Date(secs(2) * 1000).toISOString()]));
  const noGate = await walk([TP_KIND, 'codex'], { endpointGate: (sub) => (sub.tool === TP_KIND ? null : free) });
  t('DS-1765 a provider with no start gate is skipped, never taken as Codex', j([noGate.pick?.vendor, noGate.skipped[0].vendor, /has no start gate/.test(noGate.skipped[0].why)]), j(['codex', TP_KIND, true]));
  const noRow = await walk([TP_KIND, 'go'], { s: { ...subs, go: [goRow] } });
  t('DS-1765 a provider with no row here is skipped as none on this computer', j([noRow.pick?.vendor, noRow.skipped[0].why]), j(['go', 'no Test Provider subscription on this computer']));
  const wrongModel = await walk([TP_KIND, 'go'], { s: { ...subs, go: [goRow, { ...tpRow, model: `${GO}/kimi-k2` }] } });
  t('DS-1765 a provider row with another provider\'s model is skipped', /not a Test Provider model/.test(wrongModel.skipped[0].why), true);
  t('DS-1765 the moves the order makes go to a provider, never Codex', j([chainTo({ walk: first }), chainTo({ walk: toCodex }), chainTo({ walk: null })]), j([{ vendor: TP_KIND, label: first.pick.label }, null, null]));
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
  const tpMove = { login_moved: { stage: '4', to: TP_KIND } };
  t('DS-1765 a paused move to a provider is taken by an endpoint provider, never Codex', j([chainTakes({ vendor: TP_KIND }, tpMove, { ...fresh, handoff: true }), chainTakes(goChain, tpMove, { ...fresh, handoff: true }), chainTakes(cxChain, tpMove, fresh)]), j([true, true, false]));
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
  const tpWalk = await walk([TP_KIND]);
  t('DS-1765 the walk picks a provider on its own row', tpWalk.pick?.sub?.name, 'tp1');
  t('DS-1856 the provider fallback cannot replace the configured coding subscription', chainPick(ctx, tpWalk.pick), null);
}

// DS-1926: a repo pinned to Token Pass moves its new coding work along the order while its credit is used up.
{
  const pinned = { tool: 'vercel-token-pass', name: 'tp', dir: '/keys/tp', folder: '~/keys/tp', model: 'vercel-token-pass/zai/glm-5.3', n: 7 };
  const spent = { sub: pinned, why: 'at its credit limit (Vercel Token Pass has $0.00 of credit left, under the $5.00 reserve, until it resets 2027-01-17)', kind: 'limit', spent: true, resetsAt: Date.parse('2027-01-17T00:00:00Z') / 1000 }; // fixture-date-ok: a Token Pass reset is only printed, never compared with a clock
  const open = { sub: pinned, why: null, kind: null, resetsAt: null };
  const w = await walk(['go', 'codex']);
  const go = decidePinned({ gate: spent, fallback: on(['go', 'codex']), walk: w, prev: null });
  t('AC3 its new work goes to the first vendor usable, and the record names it and the pin it left', j([go.chain?.vendor, go.pinned]), j(['go', { key_file: '/keys/tp', to: 'go' }]));
  t('AC7 the switch names the provider left, its reset date and the provider it went to', go.line, 'fallback: new coding work moves from #7 Token Pass, out of credit until 2027-01-17, to #3 Go');
  t('AC7 said once', decidePinned({ gate: spent, fallback: on(['go', 'codex']), walk: w, prev: go.pinned }).line, null);
  const next = decidePinned({ gate: spent, fallback: on(['go', 'codex']), walk: await walk(['go', 'codex'], { go: { why: 'at its monthly limit until x', kind: 'limit', resetsAt: secs(1) } }), prev: go.pinned });
  t('AC3 a vendor at its limit is passed over for the next, said with why', j([next.chain?.vendor, / to #\d+ Codex \(skipped: #3 Go is at its monthly limit until x\)$/.test(next.line)]), j(['codex', true]));
  const cannot = await walk(['go', 'codex'], { go: { why: 'config §3 opencode-go names no OpenCode Go model', kind: 'start', resetsAt: null } });
  t('AC3 a vendor whose worker could not start is passed over', j([cannot.pick?.vendor, cannot.skipped[0].why]), j(['codex', '#3 Go cannot start: config §3 opencode-go names no OpenCode Go model']));
  const full = decidePinned({ gate: spent, fallback: on(['go']), walk: await walk(['go'], { go: { why: 'at its monthly limit until x', kind: 'limit', resetsAt: secs(1) } }), prev: go.pinned });
  t('AC4 every provider at its limit: nothing moves, and why is kept for the wait', j([full.chain, full.pinned, full.stays]), j([null, null, 'no provider in the fallback order can take it (#3 Go is at its monthly limit until x)']));
  const off = decidePinned({ gate: spent, fallback: { on: false, order: ['go'], problem: null }, walk: null, prev: null });
  t('AC4 the fallback off: nothing moves', j([off.chain, off.pinned, off.line, off.stays]), j([null, null, null, 'the vendor fallback is off, so it moves to no other provider']));
  const back = decidePinned({ gate: open, fallback: on(['go']), walk: null, prev: go.pinned });
  t('AC5 credit available again: new work is back on Token Pass, a running worker finishing its stage', j([back.chain, back.pinned, back.line]), j([null, null, 'fallback: new coding work goes back to #7 Token Pass, which has credit again; tickets that started on OpenCode Go finish there']));
  const blind = decidePinned({ gate: { ...open, why: 'unreadable, so held as at its limit (x)', kind: 'limit' }, fallback: on(['go']), walk: w, prev: null });
  t('credit that cannot be read moves nothing', j([blind.chain, blind.stays]), j([null, 'only credit read as used up moves its work to another provider']));
  t('a reset date Vercel did not give is said as not known', /out of credit with no reset date known, to #3 Go$/.test(decidePinned({ gate: { ...spent, resetsAt: null }, fallback: on(['go']), walk: w, prev: null }).line), true);

  // AC6: only a Token Pass pin has the decision at all, whatever its gate says.
  const dir = scratch('chain-pin-');
  process.env.DESK_MACHINE = join(dir, 'machine.md');
  process.env.DESK_AUTOPILOT_STATE = dir;
  writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `vendor-fallback` | `on` | x |\n| `vendor-fallback-order` | `go` | x |\n');
  forgetMachineProfile();
  const before = (repoSub, repoGo) => chainBefore({ subs: { ...subs, go: [] }, repoSub, repoGo, repoLogin: null, holdLogin: () => null, lifted: () => true, checkLogin: () => ({ state: 'signed in' }), stored: null, pausedHere: false, reading: () => null });
  const tpPin = { source: 'row', login: null, go: pinned };
  const others = [[{ source: 'row', login: null, go: goRow }, { ...spent, sub: goRow }], [{ ...tpPin, source: 'default' }, spent], [{ source: 'row', login: null, go: null, codex: codexRow }, null],
    [{ source: 'row', login: claudeRow }, null], [claudeRepo, null]];
  t('AC6 a Go, Codex or Claude pin, or the coding default, takes no part', j(await Promise.all(others.map(async ([r, g]) => (await before(r, g)).pin))), j(others.map(() => null)));
  const mine = await before(tpPin, spent);
  t('AC3 a Token Pass pin does, its order walked', j([mine.pin.walk.pick, mine.pin.walk.skipped[0].vendor, mine.walk]), j([null, 'go', null]));
  t('AC5 with credit left no order is walked', (await before(tpPin, open)).pin.walk, null);
  // A Codex login the worker policy holds: codex-exec.mjs marks its folder, and refuses every call on it.
  const heldCodex = { ...codexRow, dir: join(dir, 'cx-held') };
  mkdirSync(heldCodex.dir);
  writeFileSync(join(heldCodex.dir, '.desk-model-mismatch'), 'x\n');
  writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `vendor-fallback` | `on` | x |\n| `vendor-fallback-order` | `codex` | x |\n');
  forgetMachineProfile();
  const configWas = process.env.DESK_CONFIG;
  process.env.DESK_CONFIG = join(dir, 'config.md');
  const allow = (codex, models = 'kimi-k2 eu zero-retention') => writeFileSync(process.env.DESK_CONFIG, `## 3. Permissions\n\n| Key | What | Recommended | Your setting |\n|---|---|---|---|\n| \`codex-review\` | x | \`yes\` | \`${codex}\` |\n| \`opencode-go\` | x | \`no\` | \`${models}\` |\n`);
  const pinOf = async (over) => (await chainBefore({ subs: { ...subs, logins: [claudeRow, heldCodex] }, repoSub: tpPin, repoGo: spent, repoLogin: null, holdLogin: () => null, lifted: () => true, checkLogin: () => ({ state: 'signed in' }), stored: null, pausedHere: false, reading: () => null, ...over })).pin;
  allow('no');
  const refusedWalk = (await pinOf()).walk;
  t('DS-1932 AC7 Codex is passed over where config §3 codex-review is no, said with why', j([refusedWalk.pick, / is not allowed here \(config §3 codex-review is no\)$/.test(refusedWalk.skipped[0].why)]), j([null, true]));
  allow('yes');
  const heldWalk = (await pinOf()).walk;
  t('AC3 a Codex login the worker policy holds is passed over, said with why', j([heldWalk.pick, / is held, as it ran a model desk did not ask for$/.test(heldWalk.skipped[0].why)]), j([null, true]));
  const slowCodex = { ...codexRow, dir: join(dir, 'cx-slow') };
  mkdirSync(slowCodex.dir);
  for (let i = 0; i < SLOW_STARTS; i++) startSilent(slowCodex.dir);
  const slowWalk = (await pinOf({ subs: { ...subs, logins: [claudeRow, slowCodex] } })).walk;
  t('AC3 so is one held after slow starts', j([slowWalk.pick, / is held until .* reported no model or provider as they started$/.test(slowWalk.skipped[0].why)]), j([null, true]));

  // The providers this repo's tickets started on, by their queue rows, while set up and allowed.
  const rows = [{ key: 'M', login: { go: { model: goRow.model } } }, { key: 'P', login: { go: { model: pinned.model } } }, { key: 'C', login: { codex: { name: 'cx' } } }, { key: 'N' }];
  const recordedOf = async (over) => Object.keys((await pinOf({ repoGo: open, tickets: rows, ...over })).recorded);
  t('DS-1932 AC4 with the credit back, a moved ticket\'s provider is read, and neither the pin nor Codex', j(await recordedOf()), j(['go']));
  t('DS-1932 AC4 not once it is no longer set up', j(await recordedOf({ subs: { ...subs, go: [], logins: [claudeRow] } })), '[]');
  allow('yes', 'glm-5.3 eu zero-retention');
  t('DS-1932 AC4 nor once config §3 no longer names its model', j(await recordedOf()), '[]');
  if (configWas == null) delete process.env.DESK_CONFIG; else process.env.DESK_CONFIG = configWas;

  // The record, which the worker policy reads: a move is made only once it is written.
  const path = join(dir, 'fallback-state.json');
  const run = (pin, dry) => { const ctx = {}, report = { advanced: [], stalled: [] }; const r = chainAfter({ ...mine, pin, prev: readFallbackState(path) }, { usageHold: null, dry, report, ctx }); return { ...r, ctx, report }; };
  const pin = { gate: spent, fallback: on(['go']), walk: w };
  const dry = run(pin, true);
  t('a dry run records and moves nothing, and says why', j([dry.moved, readFallbackState(path).pinned, dry.ctx.pinStays, dry.report.advanced]), j([null, null, 'its move to #3 Go was not recorded (dry run)', []]));
  const live = run(pin, false);
  t('AC3 a live pass records the move, says it, and leaves the Claude order out of it', j([live.moved?.vendor, live.chain, live.hold, readFallbackState(path).pinned, readFallbackState(path).active, live.report.advanced.length]), j(['go', null, null, { key_file: '/keys/tp', to: 'go' }, null, 1]));
  const over = run({ gate: open, fallback: on(['go']), walk: null }, false);
  t('AC5 and clears it once credit is back', j([over.moved, readFallbackState(path).pinned]), j([null, null]));
  process.env.DESK_AUTOPILOT_STATE = join(path, 'not-a-folder');
  const lost = chainAfter({ ...mine, pin }, { usageHold: null, dry: false, report: { advanced: [], stalled: [] }, ctx: {} });
  t('a record that cannot be written moves nothing', lost.moved, null);
  delete process.env.DESK_MACHINE;
  delete process.env.DESK_AUTOPILOT_STATE;
  forgetMachineProfile();

  // The start: that vendor's own pick, for new coding work alone.
  const waits = [];
  const ctx = { inherits: false, ownLogin: { tool: 'claude', name: 'own', dir: '/own', configDir: '/own' }, repoSub: tpPin, repoGo: spent, subs, health: {}, checkLogin: () => ({ state: 'signed in' }),
    personStall: () => {}, sayWait: (_c, l) => waits.push(l), codexReading: () => ({ until: null }), nativeModel: () => 'gpt-6.2-sol', noLoginWhy: null, pinStays: go.stays };
  const pick = movedStart(ctx, go.chain, { key: 'A-1', state: 'triaged' }, dir);
  t('AC3 a new ticket starts on that vendor\'s configured key and model', j(pick?.vars), j({ AUTOPILOT_MODEL: goRow.model, AUTOPILOT_GO_KEY: goRow.dir }));
  t('AC7 its start line names the provider left, the reset date and the provider it went to', pick?.line, ' on #3 Go (moved from #7 Token Pass, out of credit until 2027-01-17)');
  t('AC3 on Codex, that login and its own model', j(movedStart(ctx, next.chain, { key: 'A-1', state: 'triaged' }, dir)?.vars), j({ AUTOPILOT_MODEL: 'gpt-6.2-sol', AUTOPILOT_CODEX_HOME: '/cx', AUTOPILOT_CODEX_SUB: 'cx' }));
  const notNew = [{ handoff: 'pending', handoff_stage: '4b' }, { fix: { pr: 1 } }, { draft_pr: 3 }, { login_moved: { to: 'go' } }].map((x) => movedStart(ctx, go.chain, { key: 'A-2', state: 'triaged', ...x }, dir) ?? null);
  t('AC5 a handoff, a fix try, work on a PR and a paused worker\'s move are not new work', j(notNew), j([null, null, null, null]));
  t('with nothing moved the ticket starts as it would', movedStart(ctx, null, { key: 'A-1' }, dir), undefined);
  t('a moved start that resumes at a later stage after all waits for the pin', j([freshPick(ctx, pick, { stage: '4' }), freshPick(ctx, pick, { stage: null }) === pick]), j([null, true]));
  t('AC4 what waits names the reset date and why it stays', /: new work waits for #7 Token Pass, which is at its credit limit \(.*until it resets 2027-01-17\); only new coding work moves to #3 Go\./.test(waits[0] ?? ''), true);
  const late = { ...ctx, noLoginWhy: null, goStanding: goFull };
  const again = '; it moved there from #7 Token Pass, out of credit until 2027-01-17, and the next pass tries the fallback order again';
  const wait = goWaitWhy(late, pick) ?? '';
  t('AC4 a vendor filled mid-pass holds the start, naming the Token Pass reset date too', j([wait.endsWith(` new work waits, as #3 Go is at its 5-hour limit until 14:00${again}`), late.repoGo === spent]), j([true, true]));
  const codexStart = movedStart({ ...ctx, noLoginWhy: null }, next.chain, { key: 'A-1', state: 'triaged' }, dir);
  for (const p of [pick, codexStart]) {
    const r = limitPreflight({ ...ctx, noLoginWhy: null }, 'A-1', p, () => ({ failure: 'x', limit: true, limitWhy: 'full', cost: {} }));
    t(`AC4 so does a preflight refused at the limit of ${(p.go ?? p.codex).label}`, r.wait.endsWith(`whose preflight was refused at its usage limit (full)${again}`), true);
  }
  const fullNow = { ...ctx, noLoginWhy: null, codexReading: () => ({ until: Math.floor(Date.now() / 1000) + 3600 }) };
  t('AC4 and a Codex login full since the order was walked', j([movedStart(fullNow, next.chain, { key: 'A-1', state: 'triaged' }, dir), fullNow.noLoginWhy.endsWith(again)]), j([null, true]));
  const slowNow = { ...ctx, noLoginWhy: null };
  t('AC4 and one held after slow starts since then', j([movedStart(slowNow, { ...next.chain, sub: slowCodex }, { key: 'A-1', state: 'triaged' }, dir), slowNow.noLoginWhy.endsWith(again)]), j([null, true]));
  const met = limitPreflight({ ...ctx, noLoginWhy: null }, 'A-1', codexStart, () => ({ failure: 'x', limit: false, heldWhy: '#4 Codex is held until 14:00', cost: {} }));
  t('AC4 so does a preflight that meets that hold', met.wait?.endsWith(`new work waits: #4 Codex is held until 14:00${again}`), true);
}

// DS-1932: a later session of a ticket that moved runs where it started, and only that ticket waits for it.
{
  const pinned = { tool: 'vercel-token-pass', name: 'tp', dir: '/keys/tp', folder: '~/keys/tp', model: 'vercel-token-pass/zai/glm-5.3', n: 7 };
  const waits = [], stalls = [], held = [];
  const make = (over) => ({ inherits: false, ownLogin: { tool: 'claude', name: 'own', dir: '/own', configDir: '/own' }, repoSub: { source: 'row', login: null, go: pinned }, repoGo: { sub: pinned, why: null, kind: null, resetsAt: null },
    subs, health: {}, checkLogin: () => ({ state: 'signed in' }), personStall: (l) => stalls.push(l), sayWait: (_c, l) => waits.push(l), heldBy: (k) => held.push(k), noLoginWhy: null, loginHeld: null, pinStays: null, ...over });
  const pin = (gate) => ({ recorded: { go: { sub: { ...goRow, n: 3 }, why: null, kind: null, ...gate } } });
  const M = { key: 'M-1', state: 'triaged', login: { go: { model: goRow.model } }, handoff: 'pending', handoff_stage: '4b' };
  const dir = scratch('chain-later-');
  const of = (x, gate = {}) => laterStart(make(), pin(gate), x, dir);
  const pick = of(M);
  t('AC4 a handoff takes the key and model of where its ticket started', j([pick?.vars, pick?.line]), j([{ AUTOPILOT_MODEL: goRow.model, AUTOPILOT_GO_KEY: goRow.dir }, ' on #3 Go (where its ticket started)']));
  t('AC4 so does a fix try', of({ ...M, handoff: null, fix: { pr: 1 } })?.go?.name, 'go1');
  mkdirSync(join(dir, 'M-1'));
  t('AC4 so does one with a PR and its worktree kept, which may restart at Stage 3 for changed Decisions', j([of({ ...M, handoff: null, draft_pr: 9 })?.go?.name, of({ ...M, handoff: null, result: { pr: 9 } })?.go?.name, of({ ...M, key: 'M-2', handoff: null, draft_pr: 9 }) === undefined]), j(['go1', 'go1', true]));
  const PR = { ...M, handoff: null, draft_pr: 9 }, FULL = { why: 'at its monthly limit until x', kind: 'limit' };
  t('while that provider refuses a start, one with a PR is not held for it before its stage is known', of(PR, FULL), undefined);
  const settle = (gate, stage, from = startPick(make())) => stagePick(make(), pin(gate), PR, from, { stage, fixing: false });
  t('AC4 a restart at Stage 3 goes to where its ticket started, waiting there at its limit, and one at Stage 0 to the pin',
    j([settle({}, '3')?.go?.name, settle(FULL, '3'), settle(FULL, null)?.go?.name, settle({}, null, of(PR))?.go?.name]), j(['go1', null, 'tp', 'tp']));
  const gated = (stage, from = startPick(make())) => stageGate(make(), pin(FULL), PR, from, { stage, fixing: false })?.kind ?? null;
  t('such a wait at Stage 3 is that provider\'s alone; a refusal at Stage 0, or once its own pick is taken, is not', j([gated('3'), gated(null), gated('3', of(PR))]), j(['limit', null, null]));
  waits.length = 0; held.length = 0;
  t('AC4 new work, a ticket on the pin, one from Codex and one whose provider is gone do not',
    j([of({ ...M, handoff: null }), of({ ...M, login: { go: { model: pinned.model } } }), of({ ...M, login: { codex: { name: 'cx' } } }), laterStart(make(), { recorded: {} }, M, dir)].map((x) => x === undefined)), j([true, true, true, true]));
  t('a round sent back to Stage 0 is the pin\'s again', j([freshPick(make(), pick, { stage: null })?.go?.name, freshPick(make(), pick, { stage: '4' }) === pick, freshPick(make(), pick, { stage: null, fixing: true }) === pick]), j(['tp', true, true]));
  t('at that provider\'s limit it waits, naming it', j([of(M, { why: 'at its monthly limit until x', kind: 'limit' }), /M-1's next session waits for #3 Go, which is at its monthly limit until x/.test(waits[0]), held]), j([null, true, ['M-1']]));
  t('with its key refused the person is told', j([of(M, { why: 'key refused (x)', kind: 'key' }), /^M-1: its next session runs on #3 Go, where it started, which refuses its key: key refused/.test(stalls[0])]), j([null, true]));
  const late = make({ goStanding: goFull });
  const wait = goWaitWhy(late, pick);
  t('filled mid-pass, it holds that ticket alone: the pin and new work go on', j([/M-1's next session waits, as #3 Go is at its 5-hour limit until 14:00; its ticket started there and finishes there$/.test(wait), late.repoGo.why, late.noLoginWhy]), j([true, null, null]));
  const drawn = (x, moved = null, gate = {}) => { const s = offPinSub(make(), pin(gate), moved, x, dir); return s && [Object.keys(s)[0], Object.values(s)[0].name]; };
  t('DS-1762 the record\'s subscription for a ticket is where its next session runs: where it started, where it moved to, or the pin',
    j([drawn(M, null, FULL), drawn({ key: 'N-1' }, { vendor: 'go', sub: goRow }), drawn({ key: 'N-1' }, { vendor: 'codex', sub: codexRow }), drawn({ key: 'N-1' }), drawn({ key: 'N-1', handoff: 'pending' }, { vendor: 'go', sub: goRow })]),
    j([['go', 'go1'], ['go', 'go1'], ['codex', 'cx'], null, null]));
  t('and the hold is recorded on that provider, for the decision record', j(late.subscriptionHolds.map((h) => [h.vendor, h.login.name, h.type])), j([['go', 'go1', 'five_hour']]));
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
  spendMoveMarks(['A', 'B', 'C', 'D'], { A: { state: 'running', login_moved: { to: 'go' } }, B: { state: 'triaged', login_moved: { to: 'go' } }, C: { state: 'running' }, D: { state: 'running', login_moved: { to: TP_KIND } } }, (k, f) => sets.push(`${k} ${f}`));
  t('the move marker is spent only on a start that is running, a provider\'s too', j(sets), j(['A login_moved.to=null', 'D login_moved.to=null']));
}

// The fallback order's decision for the pass's decision record, each vendor skipped by one reason code.
{
  const since = new Date(NOW - 2 * HOUR * 1000).toISOString();
  const read = (hoursAgo) => ({ five_hour: null, seven_day: null, at: NOW - hoursAgo * HOUR * 1000, none: [] });
  const goFull = (claudeRead) => ({ why: 'at its 5-hour limit until x', kind: 'limit', resetsAt: secs(1), claude: claudeRead });
  const cxFull = (claudeRead) => () => ({ unusable: null, until: secs(3), claude: claudeRead });
  const recordOf = async (order, { go = free, codex = codexOk, s = subs, goConfig = null, from = since } = {}) => {
    const w = await walkChain({ fallback: on(order), subs: s, endpointGate: gate(go), codexState: codex, goConfig, since: from, now: NOW });
    return chainAfter({ applies: true, fallback: on(order), prev: EMPTY_PREV, still: null, walk: w }, { usageHold: claude, dry: true, report: { advanced: [], stalled: [] } }).record;
  };
  t('DS-1829 AC2 a vendor picked is the decision, with nothing skipped', j(await recordOf(['go', 'codex'])), j({ decision: 'go', skipped: [] }));
  t('DS-1829 AC2 a limit on a reading newer than the standing decision is limited, on one older stale_reading, and every vendor full is a hold',
    j(await recordOf(['go', 'codex'], { go: goFull(read(1)), codex: cxFull(read(3)) })), j({ decision: 'hold', skipped: [{ vendor: 'go', reason: 'limited' }, { vendor: 'codex', reason: 'stale_reading' }] }));
  t('DS-1829 AC2 with no decision standing, or no reading time, a limit is limited', j([(await recordOf(['codex'], { codex: cxFull(read(3)), from: null })).skipped, (await recordOf(['go'], { go: goFull(null) })).skipped]),
    j([[{ vendor: 'codex', reason: 'limited' }], [{ vendor: 'go', reason: 'limited' }]]));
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

// The machine profile's vendor order takes Token Pass by its kind.
t('DS-1767 AC7 a vendor order naming vercel-token-pass is accepted', j(vendorOrderOf('vercel-token-pass, go, codex')), j({ order: ['vercel-token-pass', 'go', 'codex'], problem: null }));

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
