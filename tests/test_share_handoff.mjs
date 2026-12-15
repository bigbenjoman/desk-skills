// suite: the default login past its switch share sends each worker running on it the mid-stage handoff signal
// layer: L1
import { handoffSignalPath } from '../desk/bin/handoff.mjs';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import {
  decideShareHandoff,
  shareHandoffStep,
  shareOf,
  writeHandoffSignal,
} from '../desk/bin/pass/share-handoff-run.mjs';
import { scratch } from './scratch.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = JSON.stringify;

// Drives the decider, answering each action from `answers` by its type.
function drive(s, answers = {}) {
  const gen = decideShareHandoff(s);
  const actions = [];
  for (let r = gen.next(); !r.done;) {
    actions.push(r.value);
    const a = answers[r.value.type];
    r = gen.next(typeof a === 'function' ? a(r.value) : a);
  }
  return actions;
}
const share = { pct: 95, why: 'at 96% of the 5-hour limit, past the switch to the fallback at 95%', def: 'studia', fallback: 'gmail' };
const onDefault = (t) => t.login !== 'gmail';
const tickets = {
  A: { key: 'A', state: 'running', session_id: 's-a' },
  B: { key: 'B', state: 'running', session_id: 's-b', login: 'gmail' },
  C: { key: 'C', state: 'running', session_id: 's-c', usage_paused: { type: 'five_hour' } },
  D: { key: 'D', state: 'running', session_id: 's-d', fix: { try: 1, of: 2 } },
  E: { key: 'E', state: 'triaged', session_id: null },
  F: { key: 'F', state: 'running', session_id: 's-f', share_handoff: 's-f' },
};
const signalled = (acts) => acts.filter((a) => a.type === 'handoff-signal').map((a) => a.key);

const got = drive({ tickets, share, onDefault }, { 'handoff-signal': true });
t('AC2 a share reached with a worker running on the default sends it the handoff signal, for its session', j(got.filter((a) => a.type === 'handoff-signal').map((a) => [a.key, a.session])), j([['A', 's-a']]));
t('AC2 the signal says why', got[0].why, `default login studia is ${share.why}`);
t('AC2 it is recorded once per session, and the report says its next session starts on the fallback', j([got[1].fields, got[2].list, got[2].line.includes('its next session starts on fallback login gmail from its own briefing')]), j([['share_handoff=s-a'], 'advanced', true]));
t('AC2 none for a worker on the fallback, one paused at a limit, a fix try, a ticket not running, or one already signalled', j(signalled(got)), j(['A']));
t('AC2 only under 100: a switch at the limit sends no signal', signalled(drive({ tickets, share: { ...share, pct: 100 }, onDefault }, { 'handoff-signal': true })).length, 0);
t('AC2 with no share reached, nothing', drive({ tickets, share: null, onDefault }).length, 0);
const refused = drive({ tickets, share, onDefault }, { 'handoff-signal': false });
t('a signal not written records nothing', refused.filter((a) => a.type !== 'handoff-signal').length, 0);

// shareOf reads the share off the pass's logins: a login with no configDir is named `default`.
const full = { share: true, why: share.why };
const logins = { def: { name: 'studia', configDir: '/c/studia' }, fallback: { name: 'gmail', configDir: '/c/gmail' }, on: true, full, pct: 95 };
t('AC2 shareOf: on the fallback by the switch share, the share with both logins named', j(shareOf(logins)), j(share));
t('AC2 shareOf: a default with no config directory is named default', shareOf({ ...logins, def: { name: 'x' } }).def, 'default');
t('AC2 shareOf: not on the fallback, on it at a limit rather than the share, or no fallback login, null', j([shareOf({ ...logins, on: false }), shareOf({ ...logins, full: { why: 'x' } }), shareOf({ ...logins, fallback: null })]), j([null, null, null]));

// The step writes the file the hook reads, and the pass's set records it.
const state = scratch('share-handoff-');
const report = { advanced: [], failed: [] };
const sets = [];
runSteps(shareHandoffStep({ queue: () => ({ tickets }), logins, onDefault, stateDir: state, dry: false, report,
  handlers: { set: (a) => sets.push([a.key, ...a.fields]), report: (a) => report[a.list].push(a.line) } }));
const sig = JSON.parse(readFileSync(handoffSignalPath(state, 'A'), 'utf8'));
t('AC2 the step writes the signal beside the handoff briefings, naming the session and why', j([handoffSignalPath(state, 'A'), sig.session, sig.why]), j([join(state, 'handoff-signals', 'A.json'), 's-a', `default login studia is ${share.why}`]));
t('AC2 and records the session signalled', j(sets), j([['A', 'share_handoff=s-a']]));
const dry = { advanced: [], failed: [] };
runSteps(shareHandoffStep({ queue: () => ({ tickets: { G: { key: 'G', state: 'running', session_id: 's-g' } } }), logins, onDefault, stateDir: state, dry: true, report: dry, handlers: { set: () => { throw new Error('no set in a dry run'); }, report: () => {} } }));
t('a dry run writes nothing and says what it would do', j([dry.advanced.length, dry.advanced[0]?.includes('would be told to hand off')]), j([1, true]));
t('writeHandoffSignal returns the path it wrote', writeHandoffSignal(state, { key: 'H', session: 's-h', why: 'x' }), handoffSignalPath(state, 'H'));

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
