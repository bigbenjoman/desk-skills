// suite: levers auto (each admitted ticket's trial arms, by blocked randomisation, recorded on its pin)
// layer: L2
// budget: 130 DS-1858 (107 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
// covers: desk/bin/levers-auto.mjs desk/bin/lever-log.mjs desk/bin/lever-registry.mjs desk/bin/lever-pin.mjs desk/bin/queue.mjs desk/bin/seeded-random.mjs
// covers: desk/bin/bench-gate.mjs
// assignPin draws against a repo's lever log in a scratch HOME with a seeded random source; queue.mjs
// admit and add and `levers-auto.mjs assign` run as subprocesses on a scratch queue and repo.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'desk', 'bin');
const T = scratch('levers-auto-');
for (const d of ['home', 'repo', 'deskhome', 'state']) mkdirSync(join(T, d), { recursive: true });
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];

const config = (name, row) => {
  const p = join(T, `${name}.md`);
  writeFileSync(p, `## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`${join(T, 'repo')}\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | ${row} |
| Worker location | \`local\` | \`local\` |

## 4. Toolchain
| Field | Value |
|---|---|
| Tracker | \`none\` |
| Ticket key pattern | \`none\` |
| Other work id patterns | \`none\` |
| Package manager | \`none\` |
| Command prefix | \`none\` |
| Install | \`none\` |
| Unit tests | \`bash tests/run.sh\` |
`);
  return p;
};
// The quality-risk levers are enrolled by name (DS-1454 AC10): `auto` alone draws none of them.
const AUTO = config('auto', '`auto` `trial:codex` `trial:review-reuse` `trial:effort` `trial:finder-model` `trial:worker-model` `trial:rereview-seats` `trial:command-chaining` `trial:meter`');
const AUTO_ONLY = config('auto-only', '`auto`');
const ROW = config('row', '`preflight`');
Object.assign(process.env, {
  HOME: join(T, 'home'), DESK_CONFIG: AUTO, DESK_HOME: join(T, 'deskhome'), DESK_REPO_OVERRIDE: 'acme/widgets',
  DESK_MACHINE: join(T, 'none.md'), GIT_CONFIG_NOSYSTEM: '1',
});

const { assignPin, codingWhy, leverStatesIn } = await import('../desk/bin/levers-auto.mjs');
const { seededRandom } = await import('../desk/bin/seeded-random.mjs');
const { append, read, logFile } = await import('../desk/bin/lever-log.mjs');
const { REGISTRY, ENTRIES, loadRegistry, preconditions, armOn } = await import('../desk/bin/lever-registry.mjs');
const { leverRow, LEVERS } = await import('../desk/bin/desk-env.mjs');
// Each lever's state for a levers row, as desk-env's leverStates gives it for the config's row.
const rowStates = (row) => { const r = leverRow([row]); return Object.fromEntries(LEVERS.map((n) => [n, r.on.includes(n) ? 'pinned' : r.auto ? 'auto' : 'off'])); };
const ROW_STATES = rowStates('preflight');
const AUTO_PIN_STATES = rowStates('auto preflight');

// The on/off low-risk levers on trial that this config lets draw (question handling needs the ledger
// named), and the valued ones it lets draw, each checked on its own below.
const TRIAL = Object.keys(REGISTRY).filter((n) => REGISTRY[n].layer === 'low-risk' && REGISTRY[n].trialled && !REGISTRY[n].values && preconditions(n).eligible);
const VALUED = Object.keys(REGISTRY).filter((n) => REGISTRY[n].layer === 'low-risk' && REGISTRY[n].trialled && REGISTRY[n].values && preconditions(n).eligible);
// The exclusive ones: text-model, drawn apart from them, is checked on its own (DS-1551), and AUTO does not enrol it.
const QUALITY = Object.keys(REGISTRY).filter((n) => REGISTRY[n].layer === 'quality-risk' && n !== 'text-model');
const NOW = new Date('2026-11-16T10:00:00Z');
const daysAgo = (d) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const admitMany = (slug, n, { size = 'S', seed = 7, frozen = null, prefix = 'K' } = {}) => {
  const random = seededRandom(seed);
  return Array.from({ length: n }, (_, i) => assignPin(`${prefix}-${i + 1}`, { slug, size, random, frozen, now: NOW }));
};
const share = (pins, pred) => pins.filter((r) => pred(r.pin)).length / pins.length;
const byHand = (slug, lever, to, at) => append(slug, { kind: 'override', lever, to, actor: 'ben', reason_code: 'ben_override', reason: `set ${lever} ${to} by hand`, at });

t('no state recorded: every trialled lever is on trial, whatever its layer',
  Object.fromEntries(Object.entries(leverStatesIn([])).map(([n, s]) => [n, s.state])),
  Object.fromEntries(Object.keys(REGISTRY).map((n) => [n, REGISTRY[n].trialled ? 'trial' : 'off'])));
t('a trial recorded for a lever the registry does not trial (the ledger) reads as off (DS-893)',
  leverStatesIn([{ id: 'x1', at: '2026-11-01T00:00:00Z', kind: 'override', lever: 'ledger', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'try it' }]).ledger.state, 'off');

// ---- AC1: blocks of four per size keep each arm at exactly two ----------------------------------
{
  const random = seededRandom(11);
  const pins = [];
  for (let i = 0; i < 8; i++) {
    pins.push(assignPin(`S-${i + 1}`, { slug: 'ac1', size: 'S', random, now: NOW }).pin);
    if (i % 3 === 0) assignPin(`M-${i + 1}`, { slug: 'ac1', size: 'm', random, now: NOW });
  }
  for (const [label, block] of [['first', pins.slice(0, 4)], ['second', pins.slice(4)]]) {
    for (const lever of ['wrappers', 'memory']) t(`AC1 ${label} block of four S tickets: ${lever} is on for exactly two`, block.filter((p) => p.set.includes(lever)).length, 2);
    t(`AC1 ${label} block: every trial lever's arms are two on, two off`, TRIAL.every((l) => block.filter((p) => p.arms[l] === 'on').length === 2 && block.filter((p) => p.arms[l] === 'off').length === 2), true);
    t(`AC1 ${label} block: its four tickets share one block id`, new Set(block.map((p) => p.block)).size, 1);
  }
  t('AC1 the two S blocks are different blocks', pins[0].block !== pins[4].block, true);
  t('AC1 M tickets fill blocks of their own', read('ac1', { kinds: ['assign'] }).events.filter((e) => e.size === 'M').map((e) => e.block), ['ac1/M/1', 'ac1/M/1', 'ac1/M/1']);
  const unsized = assignPin('U-1', { slug: 'ac1', size: null, random, now: NOW }).pin;
  t('AC1 a ticket with no size gets a block of its own', unsized.block, 'ac1/unsized/U-1');
}

// ---- a lever with more than two arms: one value per ticket, balanced in each block ---------------------
{
  const VALUES = ['one-at-a-time', 'batched', 'mixed'];
  const reg = loadRegistry({ ...ENTRIES, wrappers: { ...ENTRIES.wrappers, values: VALUES, baseline: 'one-at-a-time' } });
  const random = seededRandom(13);
  const pins = Array.from({ length: 24 }, (_, i) => assignPin(`V-${i + 1}`, { slug: 'valued', size: 'S', random, now: NOW, registry: reg }).pin);
  t('a valued lever: each ticket\'s pin holds one of its values as its arm', pins.every((p) => VALUES.includes(p.arms.wrappers)), true);
  t('a valued lever: the pin\'s values carry the same value for the worker', pins.every((p) => p.values?.wrappers === p.arms.wrappers), true);
  t('a valued lever is in the set on any value but its baseline', pins.every((p) => p.set.includes('wrappers') === (p.arms.wrappers !== 'one-at-a-time')), true);
  const blocks = [...new Set(pins.map((p) => p.block))];
  t('a valued lever of three values makes blocks of twelve', blocks.map((b) => pins.filter((p) => p.block === b).length), [12, 12]);
  for (const b of blocks) {
    const inBlock = pins.filter((p) => p.block === b);
    t(`block ${b}: each value drawn four times`, VALUES.map((v) => inBlock.filter((p) => p.arms.wrappers === v).length), [4, 4, 4]);
    t(`block ${b}: an on/off lever beside it stays balanced`, ['on', 'off'].map((a) => inBlock.filter((p) => p.arms.memory === a).length), [6, 6]);
  }
  const e = read('valued', { kinds: ['assign'] }).events[0];
  t('the assign event records the values', e.values, pins[0].values);
  // Adopted on a value: the holdback runs the baseline, the adopted arm the value; settled, every ticket the value.
  append('valued-kept', { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'adopted', value: 'batched', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'test', eval_id: 'evl_x', evidence_file: 'levers-evidence/evl_x.jsonl', at: daysAgo(3) });
  t('an adopt on a value is read back with it', leverStatesIn(read('valued-kept').events, reg).wrappers.value, 'batched');
  const held = Array.from({ length: 200 }, (_, i) => assignPin(`H-${i}`, { slug: 'valued-kept', size: 'S', random: seededRandom(i), now: NOW, registry: reg }).pin);
  t('in its holdback: the adopted arm runs the adopted value, the holdback the baseline',
    held.every((p) => p.values.wrappers === (p.arms.wrappers === 'adopted' ? 'batched' : 'one-at-a-time')) && held.some((p) => p.arms.wrappers === 'holdback'), true);
  append('valued-kept', { kind: 'transition', lever: 'wrappers', from: 'adopted', to: 'settled', actor: 'levers-auto', reason_code: 'holdback_ended', reason: 'test', eval_id: 'evl_y', evidence_file: 'levers-evidence/evl_y.jsonl', at: daysAgo(1) });
  const settled = assignPin('S-1', { slug: 'valued-kept', size: 'S', random: seededRandom(1), now: NOW, registry: reg }).pin;
  t('settled, by an event naming no value: the ticket runs the adopted value with no arm', [settled.values.wrappers, settled.arms.wrappers ?? null, settled.set.includes('wrappers')], ['batched', null, true]);
  // An on/off history, then the lever gains values: the first valued block starts empty and balances.
  const before = Array.from({ length: 2 }, (_, i) => assignPin(`G-${i}`, { slug: 'valued-grow', size: 'S', random, now: NOW }).pin);
  const grown = Array.from({ length: 12 }, (_, i) => assignPin(`GV-${i}`, { slug: 'valued-grow', size: 'S', random, now: NOW, registry: reg }).pin);
  t('values added mid-block: the valued tickets start a block of their own', [before[0].block, [...new Set(grown.map((p) => p.block))]], ['valued-grow/S/1', ['valued-grow/S/2']]);
  t('values added mid-block: that first block balances its values', VALUES.map((v) => grown.filter((p) => p.arms.wrappers === v).length), [4, 4, 4]);
  // Set by hand to a value: the ticket runs it, in the set only off its baseline.
  const setTo = (slug, value) => { append(slug, { kind: 'override', lever: 'wrappers', to: 'overridden', value, actor: 'ben', reason_code: 'ben_override', reason: 'by hand', at: daysAgo(1) }, { registry: reg }); return assignPin('X-1', { slug, size: 'S', random: seededRandom(1), now: NOW, registry: reg }).pin; };
  const mixed = setTo('valued-set', 'mixed');
  t('set by hand to a value: the ticket runs it, with no arm, in the set', [mixed.values.wrappers, mixed.arms.wrappers ?? null, mixed.set.includes('wrappers')], ['mixed', null, true]);
  const baseSet = setTo('valued-set-base', 'one-at-a-time');
  t('set by hand to its baseline: the ticket runs it, out of the set', [baseSet.values.wrappers, baseSet.set.includes('wrappers')], ['one-at-a-time', false]);
  // Declared but never trialled or set here: off, so the pin names no value for it at all.
  const untried = loadRegistry({ ...ENTRIES, wrappers: { ...ENTRIES.wrappers, values: VALUES, baseline: 'one-at-a-time', trialled: false } });
  const offPin = assignPin('O-1', { slug: 'valued-off', size: 'S', random: seededRandom(1), now: NOW, registry: untried }).pin;
  t('a valued lever off in its repo: the pin carries no value for it', [offPin.values?.wrappers ?? null, offPin.set.includes('wrappers')], [null, false]);
  append('valued-off', { kind: 'override', lever: 'wrappers', to: 'overridden', value: 'one-at-a-time', actor: 'ben', reason_code: 'ben_override', reason: 'by hand', at: daysAgo(1) }, { registry: untried });
  t('set by hand to its baseline there: the pin names the baseline', assignPin('O-2', { slug: 'valued-off', size: 'S', random: seededRandom(1), now: NOW, registry: untried }).pin.values?.wrappers ?? null, 'one-at-a-time');
  let refusedLog = '';
  try { append('valued-set', { kind: 'override', lever: 'wrappers', to: 'overridden', value: 'on', actor: 'ben', reason_code: 'ben_override', reason: 'by hand', at: daysAgo(0) }, { registry: reg }); } catch (err) { refusedLog = err.message; }
  t('the lever log refuses an on/off override of a valued lever', /needs "value", one of wrappers's values/.test(refusedLog), true);
  // Kept with no value recorded: the draw is refused, with one needs-you item, never the baseline.
  byHand('valued-novalue', 'wrappers', 'adopted', daysAgo(40));
  const nv = assignPin('NV-1', { slug: 'valued-novalue', size: 'S', random: seededRandom(1), now: NOW, registry: reg });
  assignPin('NV-2', { slug: 'valued-novalue', size: 'S', random: seededRandom(2), now: NOW, registry: reg });
  const items = read('valued-novalue').events.filter((x) => x.kind === 'needs_you');
  t('kept with no value: not assigned, and the warning names the lever', [nv.assigned, /wrappers is adopted with no value of its own recorded/.test(nv.warning)], [false, true]);
  t('kept with no value: one needs-you item naming the lever', items.map((x) => [x.lever, x.reason_code]), [['wrappers', 'value_missing']]);
  t('kept with no value: the fallback pin does not carry the lever', nv.pin.set.includes('wrappers'), false);
  // The row names no value, so it cannot pin a valued lever.
  const pinnedRow = { ...rowStates('auto'), wrappers: 'pinned' };
  const rp = assignPin('RP-1', { slug: 'valued-row', size: 'S', states: pinnedRow, random: seededRandom(1), now: NOW, registry: reg });
  t('a row pin of a valued lever is refused, with a warning', [rp.pin.set.includes('wrappers'), rp.pin.arms.wrappers ?? null, /names wrappers, which has more than two arms/.test(rp.warning ?? '')], [false, null, true]);
  const rpOff = assignPin('RP-2', { slug: 'valued-row-off', size: 'S', states: { ...rowStates('preflight'), wrappers: 'pinned' }, now: NOW, registry: reg });
  t('and in a repo with no auto', [rpOff.pin.set, /names wrappers/.test(rpOff.warning ?? '')], [['preflight'], true]);
  // DS-1633: effort declares row_set, so a row naming it still pins it, with no value, at any size, and
  // the worker reads §3b Worker effort as before.
  const efRow = assignPin('EFR-1', { slug: 'effort-row', size: 'M', states: { ...rowStates('auto'), effort: 'pinned' }, random: seededRandom(1), now: NOW });
  const efRowOff = assignPin('EFR-2', { slug: 'effort-row-off', size: 'M', states: { ...rowStates('preflight'), effort: 'pinned' }, now: NOW });
  t('DS-1633 a row pin of effort puts it in the set with no value, an M ticket too, unwarned',
    [efRow.pin.set.includes('effort'), efRow.pin.values?.effort ?? null, /names effort/.test(efRow.warning ?? ''), efRowOff.pin.set.includes('effort'), /names effort/.test(efRowOff.warning ?? '')], [true, null, false, true, false]);
  // An effort decision logged while it had two arms (the log refuses one now, so written raw) is read as
  // its on/off arm with no value: set by hand `off` it is off and `on` set; adopted, its holdback draw
  // runs as any kept lever's, `adopted` set and `holdback` off. The draw of every other lever goes on.
  const legacyEffort = (slug, e, n = 1) => {
    mkdirSync(dirname(logFile(slug)), { recursive: true });
    appendFileSync(logFile(slug), `${JSON.stringify({ lever: 'effort', actor: 'ben', reason_code: 'ben_override', reason: 'legacy', at: daysAgo(5), ...e })}\n`);
    return Array.from({ length: n }, (_, i) => assignPin(`EFL-${i + 1}`, { slug, size: 'S', random: seededRandom(i + 1), now: NOW }));
  };
  const unharmed = (r) => [r.assigned, r.warning ?? null, r.pin.values?.effort ?? null, Object.keys(r.pin.arms).some((k) => k !== 'effort')];
  for (const [slug, label, e, inSet] of [
    ['effort-legacy-off', 'an off override', { kind: 'override', to: 'off', value: 'off' }, false],
    ['effort-legacy-on', 'an on override', { kind: 'override', to: 'on', value: 'on' }, true],
    // The digest's override (lever-changes.mjs overrideEvent) wrote `to: overridden` with the arm as value.
    ['effort-legacy-digest-off', 'digest override to off', { kind: 'override', to: 'overridden', value: 'off' }, false],
    ['effort-legacy-digest-on', 'digest override to on', { kind: 'override', to: 'overridden', value: 'on' }, true],
  ]) {
    const [r] = legacyEffort(slug, e);
    t(`DS-1633 a legacy effort ${label}: assigned, unwarned, no effort value, other levers drawn; effort ${inSet ? 'set' : 'off'} with no arm`,
      [...unharmed(r), r.pin.set.includes('effort'), r.pin.arms.effort ?? null], [true, null, null, true, inSet, null]);
  }
  const adopted = legacyEffort('effort-legacy-adopt', { kind: 'transition', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions' }, 20);
  t('DS-1633 a legacy effort adopt naming no value: every ticket assigned, unwarned, no effort value, other levers drawn',
    adopted.every((r) => JSON.stringify(unharmed(r)) === JSON.stringify([true, null, null, true])), true);
  t('DS-1633 a legacy effort adopt naming no value: both holdback arms drawn, effort set on `adopted` alone',
    [['adopted', 'holdback'].every((a) => adopted.some((r) => r.pin.arms.effort === a)), adopted.every((r) => r.pin.set.includes('effort') === (r.pin.arms.effort === 'adopted'))], [true, true]);
  // A valued lever declared but not on trial here leaves the repo's on/off blocks and draws as they were.
  const drawsIn = (slug, later) => {
    byHand(slug, 'wrappers', 'reverted', daysAgo(1));
    const r = seededRandom(21);
    const pins = Array.from({ length: 10 }, (_, i) => assignPin(`B-${i}`, { slug, size: 'S', random: r, now: NOW, registry: i < 4 ? REGISTRY : later }).pin);
    return pins.map((p) => ({ block: p.block, arms: p.arms, set: p.set }));
  };
  const withInactive = drawsIn('valued-inactive', reg);
  t('a valued lever off here: the on/off blocks stay four, the complete one never reopened', withInactive.map((p) => p.block), [...Array(4).fill('valued-inactive/S/1'), ...Array(4).fill('valued-inactive/S/2'), ...Array(2).fill('valued-inactive/S/3')]);
  t('a valued lever off here: the on/off draws are those of a registry without it', JSON.stringify(withInactive.map(({ arms, set }) => ({ arms, set }))), JSON.stringify(drawsIn('valued-inactive-plain', REGISTRY).map(({ arms, set }) => ({ arms, set }))));
  byHand('valued-off', 'wrappers', 'reverted', daysAgo(1));
  // A key of its own: O-1 was admitted in this repo above, and a key admitted again keeps its draw (DS-1454).
  const off = assignPin('O-3', { slug: 'valued-off', size: 'S', random: seededRandom(1), now: NOW, registry: reg }).pin;
  t('reverted: the ticket runs the baseline with no arm', [off.values.wrappers, off.arms.wrappers ?? null, off.set.includes('wrappers')], ['one-at-a-time', null, false]);
}

// ---- AC2: the levers are drawn independently ---------------------------------------------------
{
  const pins = admitMany('ac2', 1000, { seed: 2026 });
  const both = share(pins, (p) => p.set.includes('wrappers') && p.set.includes('memory'));
  t(`AC2 with a fixed seed, both wrappers and memory on for 20-30% of 1,000 tickets (${both})`, both >= 0.2 && both <= 0.3, true);
  t('AC2 each is on for exactly half', [share(pins, (p) => p.set.includes('wrappers')), share(pins, (p) => p.set.includes('memory'))], [0.5, 0.5]);
  const again = admitMany('ac2-again', 20, { seed: 2026 }).map((r) => r.pin.arms);
  t('AC2 the same seed draws the same arms', JSON.stringify(again) === JSON.stringify(pins.slice(0, 20).map((r) => r.pin.arms)), true);
}

// ---- AC3 and AC11: the pin and its assign event ------------------------------------------------
{
  const { pin, assigned } = assignPin('P-1', { slug: 'ac3', size: 'M', random: seededRandom(3), now: NOW });
  t('AC3 assigned', assigned, true);
  t('AC3 the pin holds the set, the arms, the trial ids, the values, the fingerprints, the block and the time', Object.keys(pin), ['set', 'arms', 'trial_ids', 'values', 'fp', 'block', 'at']);
  // A quality-risk lever on trial too: with nothing else in flight the cap leaves it the off arm. While
  // the codex trial runs, no worker model lever is drawn at all (DS-1454 AC3).
  // P-1 is sized M, so the effort lever (XS and S only, DS-1633 AC5) draws no arm of it either.
  const onTrial = [...TRIAL, ...VALUED, ...QUALITY.filter((l) => l !== 'worker-model' && l !== 'effort')].sort();
  t('AC3 an arm per lever on trial', Object.keys(pin.arms).sort(), onTrial);
  t('AC3 a trial id per lever on trial', Object.keys(pin.trial_ids).sort(), onTrial);
  t('AC3 a quality-risk lever is drawn off while it would be the only ticket in flight, a model lever on its baseline', QUALITY.map((l) => pin.arms[l] ?? null), QUALITY.map((l) => (['worker-model', 'effort'].includes(l) ? null : REGISTRY[l].baseline ?? 'off')));
  t('DS-1633 AC5 an M ticket carries no effort arm, value or set entry', [pin.arms.effort ?? null, pin.values?.effort ?? null, pin.set.includes('effort')], [null, null, false]);
  t('AC3 the trial id names the repo, the lever and the trial', pin.trial_ids.wrappers, 'ac3/wrappers/initial');
  t('AC3 a fingerprint entry per registry lever', Object.keys(pin.fp).sort(), Object.keys(REGISTRY).sort());
  t('AC3 the time it was pinned', pin.at, NOW.toISOString());
  t('AC3 the set is the levers drawn on, a valued one on any value but its baseline', pin.set,
    Object.keys(REGISTRY).filter((l) => (VALUED.includes(l) ? pin.arms[l] !== REGISTRY[l].baseline : TRIAL.includes(l) && pin.arms[l] === 'on')));
  const events = read('ac3').events;
  t('AC11 one assign event', events.map((e) => e.kind), ['assign']);
  const e = events[0];
  t('AC11 it holds the ticket, its arms, its trial ids and its block id', [e.ticket, e.arms, e.trial_ids, e.block], ['P-1', pin.arms, pin.trial_ids, pin.block]);
  t('AC11 it is in the repo\'s lever log', logFile('ac3'), join(T, 'home', '.desk-autopilot', 'ac3', 'levers.jsonl'));
}

// Question handling is on trial: where the ledger is on, each ticket draws one of its values, balanced
// in blocks of twelve; where it is off, none.
{
  const ledgerOn = { 'worker-location': 'local', ledger: 'on' };
  const random = seededRandom(31);
  const pins = Array.from({ length: 12 }, (_, i) => assignPin(`QH-${i + 1}`, { slug: 'qh-trial', size: 'S', random, now: NOW, values: ledgerOn }).pin);
  t('question handling, ledger on: every ticket draws a value as its arm, with a trial id', pins.every((p) => REGISTRY['question-handling'].values.includes(p.arms['question-handling']) && p.trial_ids['question-handling'] === 'qh-trial/question-handling/initial'), true);
  t('question handling, ledger on: a block of twelve draws each value four times', REGISTRY['question-handling'].values.map((v) => pins.filter((p) => p.arms['question-handling'] === v).length), [4, 4, 4]);
  const off = assignPin('QH-off', { slug: 'qh-off', size: 'S', random, now: NOW, values: { 'worker-location': 'local', ledger: 'off' } }).pin;
  t('question handling, ledger off: no arm and no value', [off.arms['question-handling'] ?? null, off.values?.['question-handling'] ?? null], [null, null]);
}

// The handoff threshold is on trial where workers run locally: each ticket draws one of config, 20, 30
// and 45, balanced in blocks of four, and its pin and assign record name the value; a cloud repo none.
{
  const random = seededRandom(37);
  const local = { 'worker-location': 'local', ledger: 'off' };
  const pins = Array.from({ length: 8 }, (_, i) => assignPin(`HT-${i + 1}`, { slug: 'ht-trial', size: 'S', random, now: NOW, values: local }).pin);
  const vals = REGISTRY['handoff-threshold'].values;
  t('handoff threshold: its values are config, 20, 30 and 45, config the baseline', [vals, REGISTRY['handoff-threshold'].baseline], [['config', '20', '30', '45'], 'config']);
  t('handoff threshold: every ticket draws a value as its arm, with a trial id', pins.every((p) => vals.includes(p.arms['handoff-threshold']) && p.trial_ids['handoff-threshold'] === 'ht-trial/handoff-threshold/initial'), true);
  t('handoff threshold: each block of four draws each value once', vals.map((v) => pins.filter((p) => p.arms['handoff-threshold'] === v).length), [2, 2, 2, 2]);
  t('handoff threshold: the pin names the value its workers run on', pins.every((p) => p.values?.['handoff-threshold'] === p.arms['handoff-threshold']), true);
  const assigns = read('ht-trial').events.filter((e) => e.kind === 'assign');
  t('AC1 each ticket\'s assign record names the threshold it drew', assigns.map((e) => e.values?.['handoff-threshold']), pins.map((p) => p.arms['handoff-threshold']));
  const cloud = assignPin('HT-cloud', { slug: 'ht-cloud', size: 'S', random, now: NOW, values: { 'worker-location': 'cloud', ledger: 'off' } }).pin;
  t('handoff threshold, cloud workers: no arm and no value', [cloud.arms['handoff-threshold'] ?? null, cloud.values?.['handoff-threshold'] ?? null], [null, null]);
  // DS-1456 AC10: at `cloud local=<n>%` only a ticket that runs here draws it.
  const share = { 'worker-location': 'cloud', 'local-share': 25, ledger: 'off' };
  const here = Array.from({ length: 4 }, (_, i) => assignPin(`HS-${i + 1}`, { slug: 'ht-share', size: 'S', random, now: NOW, values: share, runs: 'local' }).pin);
  t('DS-1456 AC10 at a local share, a ticket that runs here draws the threshold', here.every((p) => vals.includes(p.arms['handoff-threshold'])), true);
  const away = assignPin('HS-cloud', { slug: 'ht-share', size: 'S', random, now: NOW, values: share, runs: 'cloud' }).pin;
  t('DS-1456 AC10 a ticket in the cloud share draws none', [away.arms['handoff-threshold'] ?? null, away.values?.['handoff-threshold'] ?? null], [null, null]);
  const why = read('ht-share').events.filter((e) => e.kind === 'assign' && e.ticket === 'HS-cloud').map((e) => e.reason)[0] ?? '';
  t('DS-1456 AC10 and its assign record says it runs in the cloud share', /handoff-threshold[^;]* drew none: runs in the cloud share/.test(why), true);
  const unplaced = assignPin('HS-none', { slug: 'ht-share', size: 'S', random, now: NOW, values: share }).pin;
  t('DS-1456 a ticket not yet placed draws as one in the cloud share', unplaced.arms['handoff-threshold'] ?? null, null);
  const hereWhy = read('ht-share').events.filter((e) => e.kind === 'assign' && e.ticket === 'HS-1').map((e) => e.reason)[0] ?? '';
  t('DS-1456 a ticket that runs here says nothing of the cloud share', hereWhy.includes('cloud share'), false);
}

// ---- AC4: holdback after an adopt --------------------------------------------------------------
{
  byHand('ac4', 'wrappers', 'adopted', daysAgo(7));
  const pins = admitMany('ac4', 1000, { seed: 44 });
  const held = share(pins, (p) => p.arms.wrappers === 'holdback');
  t(`AC4 inside the holdback, 7-13% of 1,000 tickets have wrappers off as holdback (${held})`, held >= 0.07 && held <= 0.13, true);
  t('AC4 every holdback ticket has it off, every other has it on', pins.every((r) => r.pin.set.includes('wrappers') === (r.pin.arms.wrappers === 'adopted')), true);
  byHand('ac4-late', 'wrappers', 'adopted', daysAgo(29));
  const late = assignPin('L-1', { slug: 'ac4-late', size: 'S', random: seededRandom(1), now: NOW }).pin;
  t('AC4 past its four weeks it is on with no arm', [late.set.includes('wrappers'), late.arms.wrappers ?? null], [true, null]);
}

// ---- AC5: reverted and frozen levers are off ---------------------------------------------------
{
  byHand('ac5', 'memory', 'reverted', daysAgo(2));
  byHand('ac5', 'preflight', 'frozen', daysAgo(1));
  const pins = admitMany('ac5', 8, { seed: 5 });
  t('AC5 a reverted lever is off on every ticket, with no arm', pins.every((r) => !r.pin.set.includes('memory') && r.pin.arms.memory == null), true);
  t('AC5 a frozen lever is off on every ticket, with no arm', pins.every((r) => !r.pin.set.includes('preflight') && r.pin.arms.preflight == null), true);
  t('AC5 the others are still drawn', pins.every((r) => ['on', 'off'].includes(r.pin.arms.wrappers)), true);
}

// ---- AC6: a repo with no auto pins its row -----------------------------------------------------
{
  const r = assignPin('R-1', { slug: 'ac6', size: 'S', states: ROW_STATES, random: seededRandom(6), now: NOW });
  t('AC6 the pin is the row\'s set and the time, with no arm', r.pin, { set: ['preflight'], at: NOW.toISOString() });
  t('AC6 nothing is written to the lever log', existsSync(logFile('ac6')), false);
}

// ---- AC7: the machine-wide freeze -------------------------------------------------------------
{
  byHand('ac7', 'wrappers', 'adopted', daysAgo(3));
  byHand('ac7', 'memory', 'settled', daysAgo(90));
  const pins = admitMany('ac7', 20, { seed: 7, frozen: { at: daysAgo(0), reason: 'test' } });
  t('AC7 frozen: the pin holds the repo\'s adopted set', [...new Set(pins.map((r) => [...r.pin.set].sort().join(' ')))], ['memory wrappers']);
  t('AC7 frozen: no trial arm and no block', pins.every((r) => !Object.keys(r.pin.arms).length && r.pin.block == null), true);
  const named = assignPin('F-1', { slug: 'ac7', size: 'S', states: AUTO_PIN_STATES, random: seededRandom(1), frozen: { at: daysAgo(0) }, now: NOW }).pin;
  t('AC7 frozen: a lever the row names stays on', [...named.set].sort(), ['memory', 'preflight', 'wrappers']);
}

// ---- DS-646: the quality-risk layer, exclusive, ramped and capped ----------------------------------
{
  const quality = (pin) => QUALITY.filter((l) => pin.set.includes(l));
  const LOCAL = { 'worker-location': 'local' };
  // Ten tickets in flight carrying none, so the 30% cap leaves room for the one admitted.
  const IDLE = Array.from({ length: 10 }, () => ({ set: [], arms: {} }));
  const admitQ = (slug, n, { seed = 46, inFlight = IDLE, merged = [], values = LOCAL, prefix = 'Q', random = seededRandom(seed) } = {}) =>
    Array.from({ length: n }, (_, i) => assignPin(`${prefix}-${i + 1}`, { slug, size: 'S', random, now: NOW, inFlight, merged, values }).pin);
  // Only `levers` of the quality-risk layer left on trial in `slug`: the others are set off by hand.
  const only = (slug, ...levers) => { for (const l of QUALITY) if (!levers.includes(l)) byHand(slug, l, 'off', daysAgo(2)); };
  t('the registry marks every quality-risk lever trialled', QUALITY.every((l) => REGISTRY[l].trialled === true), true);
  t('with no state recorded a quality-risk lever is on trial, so desk begins it', QUALITY.map((l) => leverStatesIn([])[l].state), QUALITY.map(() => 'trial'));

  // AC1: two on trial, at most one per ticket.
  only('q1', 'codex', 'review-reuse');
  const p1 = admitQ('q1', 300);
  t('AC1 codex and review-reuse on trial: no ticket carries both', p1.every((p) => !(p.set.includes('codex') && p.set.includes('review-reuse'))), true);
  t('AC1 each is carried by some tickets', ['codex', 'review-reuse'].every((l) => p1.some((p) => p.set.includes(l))), true);
  t('AC1 a ticket on one trial has no arm in the other; one on neither is off in both', p1.every((p) => {
    const a = [p.arms.codex ?? null, p.arms['review-reuse'] ?? null];
    return ['on,', ',on', 'off,off'].includes(a.join(','));
  }), true);
  t('AC1 a carried quality-risk lever is the ticket\'s arm `on`', p1.every((p) => quality(p).every((l) => p.arms[l] === 'on')), true);
  t('AC1 the quality-risk arms keep the low-risk block', p1.every((p) => typeof p.block === 'string'), true);

  // AC2 and AC11: 10%, then 25% after 15 clean tickets, then 50% after 15 more. A carrier counts once
  // it has merged: every ticket here has.
  const MERGED = { has: () => true };
  only('q2', 'codex');
  const random = seededRandom(2);
  let i = 0;
  const admitOne = () => assignPin(`R-${++i}`, { slug: 'q2', size: 'S', random, now: NOW, inFlight: IDLE, merged: MERGED, values: LOCAL }).pin;
  const ramps = () => read('q2', { kinds: ['ramp'] }).events;
  let on = 0;
  while (on < 15 && i < 2000) if (admitOne().set.includes('codex')) on++;
  const before = i;
  t('AC2 at the first share, about 10% carry it', before > 80 && before < 300, true);
  t('AC2 no step while only 15 tickets have carried it', ramps().length, 0);
  const sixteenth = admitOne();
  t('AC11 the next admission appends one ramp event, the share before and after', ramps().map((e) => [e.lever, e.from, e.to, e.reason_code, e.trial_id]), [['codex', 0.1, 0.25, 'ramp_clean', 'q2/codex/initial']]);
  t('AC11 the ramp event names the ticket it was written for', ramps()[0].ticket, `R-${i}`);
  on = sixteenth.set.includes('codex') ? 1 : 0;
  const stepAt = i;
  while (on < 15 && i < 4000) if (admitOne().set.includes('codex')) on++;
  t('AC2 at 25%, 15 more carriers take far fewer tickets', i - stepAt < before, true);
  admitOne();
  t('AC2 after 15 more clean tickets the share is 50%', ramps().map((e) => [e.from, e.to]), [[0.1, 0.25], [0.25, 0.5]]);
  const later = Array.from({ length: 400 }, admitOne);
  const half = later.filter((p) => p.set.includes('codex')).length / later.length;
  t(`AC2 at 50%, about half carry it (${half})`, half > 0.4 && half < 0.6, true);
  t('AC2 the share stops at the ramp\'s last step', ramps().length, 2);

  // A carrier that has not merged yet has not had every hard trip's chance to fire: no step.
  only('q2u', 'codex');
  const ru = seededRandom(2);
  let ku = 0;
  let nu = 0;
  while (nu < 30 && ku < 4000) if (assignPin(`U-${++ku}`, { slug: 'q2u', size: 'S', random: ru, now: NOW, inFlight: IDLE, merged: [], values: LOCAL }).pin.set.includes('codex')) nu++;
  t('AC2 30 carriers admitted, none merged: still no step', read('q2u', { kinds: ['ramp'] }).events.length, 0);

  // AC3: a hard trip in its first 15 tickets: no step. The same draws as AC2's, which stepped at the
  // admission after its 15th carrier; here the 15th carrier trips.
  only('q3', 'codex');
  const r3 = seededRandom(2);
  let n3 = 0;
  let k3 = 0;
  while (n3 < 15 && k3 < 2000) if (assignPin(`T-${++k3}`, { slug: 'q3', size: 'S', random: r3, now: NOW, inFlight: IDLE, merged: MERGED, values: LOCAL }).pin.set.includes('codex')) n3++;
  t('AC3 its 15 carriers admitted with no step yet', [n3, read('q3', { kinds: ['ramp'] }).events.length], [15, 0]);
  append('q3', { kind: 'trip', lever: 'codex', from: 'trial', to: 'reverted', actor: 'trip', reason_code: 'post_merge_revert', reason: 'reverted', ticket: `T-${k3}`, evidence_file: '/x/post-merge.jsonl', evidence_line: 1, trip: 'post-merge-revert', at: NOW.toISOString() });
  const after = Array.from({ length: 300 }, (_, j) => assignPin(`T2-${j}`, { slug: 'q3', size: 'S', random: r3, now: NOW, inFlight: IDLE, merged: MERGED, values: LOCAL }).pin);
  t('AC3 a trip in its first 15 tickets: no ramp event', read('q3', { kinds: ['ramp'] }).events.length, 0);
  t('AC3 and the tripped lever reaches no more tickets', after.every((p) => !p.set.includes('codex') && p.arms.codex == null), true);

  // DS-1327: a trip held for Ben's call leaves the trial running, so its share holds until he answers.
  only('q3h', 'codex');
  const r3h = seededRandom(2);
  let n3h = 0;
  let k3h = 0;
  while (n3h < 15 && k3h < 2000) if (assignPin(`H-${++k3h}`, { slug: 'q3h', size: 'S', random: r3h, now: NOW, inFlight: IDLE, merged: MERGED, values: LOCAL }).pin.set.includes('codex')) n3h++;
  append('q3h', { kind: 'needs_you', lever: 'codex', actor: 'trip', reason_code: 'trip_held', reason: 'held', ticket: `H-${k3h}`, trip: 'post-merge-revert', from_id: leverStatesIn(read('q3h').events).codex.id, evidence_file: '/x/post-merge.jsonl', evidence_line: 1, at: NOW.toISOString() });
  Array.from({ length: 50 }, (_, j) => assignPin(`H2-${j}`, { slug: 'q3h', size: 'S', random: r3h, now: NOW, inFlight: IDLE, merged: MERGED, values: LOCAL }));
  t('DS-1327 a held trip in its first 15 tickets: no ramp event while it waits', [n3h, read('q3h', { kinds: ['ramp'] }).events.length], [15, 0]);
  // An audited P0 short of turning the lever off puts the trial back at its first share, and the
  // ramp counts its 15 tickets from there: the 15 it already had do not raise it.
  only('q3p', 'codex');
  const r3p = seededRandom(2);
  let n3p = 0;
  let k3p = 0;
  const admitP = () => assignPin(`P-${++k3p}`, { slug: 'q3p', size: 'S', random: r3p, now: NOW, inFlight: IDLE, merged: MERGED, values: LOCAL }).pin;
  while (n3p < 15 && k3p < 2000) if (admitP().set.includes('codex')) n3p++;
  append('q3p', { kind: 'ramp', lever: 'codex', actor: 'audit', reason_code: 'audit_p0_held', reason: 'a P0', from: 0.1, to: 0.1, trial_id: 'q3p/codex/initial', ticket: `P-${k3p}`, at: NOW.toISOString() });
  let m3p = 0;
  while (m3p < 15 && k3p < 4000) if (admitP().set.includes('codex')) m3p++;
  const stepsP = () => read('q3p', { kinds: ['ramp'] }).events.filter((e) => e.reason_code === 'ramp_clean').map((e) => [e.from, e.to]);
  const heldP = stepsP().length;
  admitP();
  t('DS-2067 AC1 after an audited P0 the trial takes 15 more clean tickets to step', [m3p, heldP, stepsP()], [15, 0, [[0.1, 0.25]]]);
  // A pair trial's breach held for want of an upper bound is asked while the trial runs; an end no longer counting, once it has ended.
  const { pairAsked } = await import('../desk/bin/levers-auto.mjs');
  const heldAsk = { trial_id: 'p/1', reason_code: 'revert_held_no_bound' };
  const voidedAsk = { trial_id: 'p/1', reason_code: 'pair_revert_no_figure' };
  t('DS-1327 a held pair breach is asked while its trial runs, and not once another trial replaces it', [pairAsked(heldAsk, { id: 'p/1', state: 'trial' }), pairAsked(heldAsk, { id: 'p/2', state: 'trial' })], [true, false]);
  t('DS-1327 a voided pair end is asked only once its trial has ended', [pairAsked(voidedAsk, { id: 'p/1', state: 'trial' }), pairAsked(voidedAsk, { id: 'p/1', state: 'reverted' })], [false, true]);

  // AC4: 30% of the repo's tickets in flight already carry an unproven one.
  only('q4', 'codex');
  const flight = (carrying, of = 10) => Array.from({ length: of }, (_, j) => ({ set: [], arms: j < carrying ? { codex: 'on' } : { codex: 'off' }, at: NOW.toISOString() }));
  const full = admitQ('q4', 100, { inFlight: flight(3), prefix: 'F' });
  t('AC4 at 30% in flight, a ticket carries no quality-risk lever', full.every((p) => quality(p).length === 0), true);
  t('AC4 and is the off arm', full.every((p) => p.arms.codex === 'off'), true);
  only('q4b', 'codex');
  const room = admitQ('q4b', 100, { inFlight: flight(2), prefix: 'H' });
  t('AC4 below 30% with this ticket counted (3 of 11), some tickets carry it', room.some((p) => p.set.includes('codex')), true);
  const over = admitQ('q4b', 100, { inFlight: flight(2, 7), prefix: 'O' });
  t('AC4 2 of 7 in flight carry one: this ticket would make 3 of 8, over 30%, so none carries it', over.every((p) => quality(p).length === 0), true);
  t('AC4 alone in flight, a ticket would be 100%: none carries it', admitQ('q4b', 50, { inFlight: [], prefix: 'E' }).every((p) => quality(p).length === 0), true);
  const { ticketsOf } = await import('../desk/bin/levers-auto.mjs');
  t('AC4 a repo with no batch has none in flight and none merged', [ticketsOf('q4-none').inFlight, [...ticketsOf('q4-none').merged]], [[], []]);

  // AC2 against a real queue: a pass archives each ticket once its PR merges, and an archived carrier
  // still counts toward the step.
  {
    const { batchPaths } = await import('../desk/bin/desk-env.mjs');
    const { archivePath } = await import('../desk/bin/queue-store.mjs');
    const qf = batchPaths('q2a').queue;
    mkdirSync(dirname(qf), { recursive: true });
    writeFileSync(qf, JSON.stringify({ version: 1, batch: null, concurrency: 1, tickets: {} }));
    only('q2a', 'codex');
    const ra = seededRandom(2);
    const carriers = [];
    let ka = 0;
    while (carriers.length < 15 && ka < 2000) {
      const key = `A-${++ka}`;
      if (assignPin(key, { slug: 'q2a', size: 'S', random: ra, now: NOW, inFlight: IDLE, values: LOCAL }).pin.set.includes('codex')) carriers.push(key);
    }
    assignPin(`A-${++ka}`, { slug: 'q2a', size: 'S', random: ra, now: NOW, inFlight: IDLE, values: LOCAL });
    t('AC2 real queue: 15 carriers, none merged yet: no step', read('q2a', { kinds: ['ramp'] }).events.length, 0);
    writeFileSync(archivePath(qf), JSON.stringify({ tickets: Object.fromEntries(carriers.map((k) => [k, { key: k, state: 'done', merged_at: NOW.toISOString(), pr_status: { pr: 1 } }])) }));
    assignPin(`A-${++ka}`, { slug: 'q2a', size: 'S', random: ra, now: NOW, inFlight: IDLE, values: LOCAL });
    t('AC2 real queue: the 15 merged and archived carriers step the share', read('q2a', { kinds: ['ramp'] }).events.map((e) => [e.from, e.to]), [[0.1, 0.25]]);
    t('AC4 real queue: an archived merged ticket is not in flight', ticketsOf('q2a').inFlight.length, 0);
  }

  // AC4 against a real queue: a carrier whose PR closed unmerged is archived, as is every ticket of an
  // archived batch; neither is in flight, so neither counts toward the cap.
  {
    const { batchPaths, BATCHES_DIR } = await import('../desk/bin/desk-env.mjs');
    const { archivePath } = await import('../desk/bin/queue-store.mjs');
    const qf = batchPaths('q4a').queue;
    mkdirSync(dirname(qf), { recursive: true });
    const carrier = { state: 'running', levers: { set: ['codex'], arms: { codex: 'on' }, trial_ids: {} } };
    writeFileSync(qf, JSON.stringify({ version: 1, batch: null, concurrency: 1, tickets: { 'L-1': { key: 'L-1', ...carrier } } }));
    writeFileSync(archivePath(qf), JSON.stringify({ tickets: { 'C-1': { key: 'C-1', ...carrier, state: 'done', pr_status: { pr: 2, state: 'CLOSED' }, archived_at: NOW.toISOString() } } }));
    const done = join(dirname(qf), BATCHES_DIR, '.done', 'DS-1');
    mkdirSync(done, { recursive: true });
    writeFileSync(join(done, 'queue.json'), JSON.stringify({ version: 1, batch: 'DS-1', concurrency: 1, tickets: { 'B-1': { key: 'B-1', ...carrier } } }));
    t('AC4 real queue: only the live carrier is in flight, not an archived closed one or an archived batch\'s', ticketsOf('q4a').inFlight.length, 1);
    t('AC4 real queue: every pinned ticket is saved, archived ones and archived batches\' included', [...ticketsOf('q4a').saved].sort(), ['B-1', 'C-1', 'L-1']);
  }

  // AC4 across batches: each batch saves its pin under its own queue lock after the draw, so a draw the
  // lever log holds and no queue has saved yet counts as in flight, for PENDING_MS.
  {
    const { batchPaths } = await import('../desk/bin/desk-env.mjs');
    const { PENDING_MS, pendingPins } = await import('../desk/bin/levers-auto.mjs');
    const qf = batchPaths('q4p').queue;
    mkdirSync(dirname(qf), { recursive: true });
    // Two saved tickets carrying none: a third admitted alone would be 1 of 3, over 30%, so three idle.
    const idle = Object.fromEntries(['S-1', 'S-2', 'S-3'].map((k) => [k, { key: k, state: 'running', levers: { set: [], arms: { codex: 'off' }, trial_ids: {} } }]));
    writeFileSync(qf, JSON.stringify({ version: 1, batch: null, concurrency: 1, tickets: idle }));
    only('q4p', 'codex');
    // A carrier another batch drew a minute ago and has not saved: 1 + this one of 5 is 40%, over the cap.
    append('q4p', { kind: 'assign', actor: 'levers-auto', reason_code: 'assigned_at_admission', reason: 'drew', at: new Date(NOW.getTime() - 60_000).toISOString(), ticket: 'P-1', size: 'S', block: null, arms: { codex: 'on' }, trial_ids: {}, set: ['codex'] });
    const always = () => 0;
    const held = assignPin('P-2', { slug: 'q4p', size: 'S', random: always, now: NOW, values: LOCAL }).pin;
    t('AC4 an unsaved draw on the arm counts toward the cap: the next ticket is the off arm', [held.arms.codex, held.set.includes('codex')], ['off', false]);
    const later = new Date(NOW.getTime() + PENDING_MS);
    const freed = assignPin('P-3', { slug: 'q4p', size: 'S', random: always, now: later, values: LOCAL }).pin;
    t('AC4 a draw never saved stops counting once PENDING_MS has passed', freed.arms.codex, 'on');
    const ev = (ticket, at, arms = { codex: 'on' }) => ({ kind: 'assign', ticket, at: new Date(at).toISOString(), arms });
    const T0 = NOW.getTime();
    t('pendingPins: the latest unsaved, unmerged draw of each other ticket in the window, or stamped after now', pendingPins([
      ev('A', T0 - 1000, { codex: 'off' }), ev('A', T0 - 500), ev('B', T0 - 1000), ev('C', T0 - 1000), ev('D', T0 - 1000), ev('K', T0 - 1000), ev('E', T0 - PENDING_MS), ev('F', T0 + 1000, { codex: 'off' }),
    ], { saved: new Set(['B']), merged: new Set(['C']), key: 'K', now: T0 }), [{ arms: { codex: 'on' } }, { arms: { codex: 'on' } }, { arms: { codex: 'off' } }]);
    // An admission that started later took the lock first: its draw is stamped after this one's `now`.
    const qr = batchPaths('q4r').queue;
    mkdirSync(dirname(qr), { recursive: true });
    writeFileSync(qr, JSON.stringify({ version: 1, batch: null, concurrency: 1, tickets: idle }));
    only('q4r', 'codex');
    append('q4r', { kind: 'assign', actor: 'levers-auto', reason_code: 'assigned_at_admission', reason: 'drew', at: new Date(NOW.getTime() + 5_000).toISOString(), ticket: 'P-4', size: 'S', block: null, arms: { codex: 'on' }, trial_ids: {}, set: ['codex'] });
    const raced = assignPin('P-5', { slug: 'q4r', size: 'S', random: always, now: NOW, values: LOCAL }).pin;
    t('AC4 an unsaved draw stamped after this admission\'s own time still counts toward the cap', [raced.arms.codex, raced.set.includes('codex')], ['off', false]);
  }

  // AC5: effort is never trialled where Worker location is not local.
  only('q5', 'effort');
  const cloud = admitQ('q5', 150, { values: { 'worker-location': 'cloud' }, prefix: 'C' });
  t('AC5 Worker location cloud: no ticket on an effort trial', cloud.every((p) => !p.set.includes('effort') && p.arms.effort == null), true);
  const local = admitQ('q5', 150, { prefix: 'L' });
  t('AC5 Worker location local: effort is drawn, low against medium', local.some((p) => p.set.includes('effort')) && local.every((p) => ['medium', 'low'].includes(p.arms.effort)), true);
  t('DS-1633 AC1 the low arm is in the set and carries its value, the medium arm carries medium and is not', local.every((p) => p.values.effort === p.arms.effort && p.set.includes('effort') === (p.arms.effort === 'low')), true);

  // finder-model and worker-model are drawn beside the other quality-risk trials, each a model against
  // `config`, the row's; finder-model never where §3b Worker models' finder= already names one of them.
  const fm = admitQ('ds1000', 300, { prefix: 'FM' });
  const fmEvents = read('ds1000', { kinds: ['assign'] }).events;
  // Exclusive: a ticket drawn on for one quality-risk trial has no arm in the others (AC1 above).
  // worker-model is not drawn here: the codex trial runs (DS-1454 AC3); it is drawn below where codex is off.
  const QR = ['codex', 'review-reuse', 'effort', 'finder-model', 'rereview-seats', 'command-chaining', 'meter'];
  const isOn = (l, a) => armOn(REGISTRY[l], a);
  const offArm = (l) => (REGISTRY[l].values ? REGISTRY[l].baseline : 'off');
  const onOther = (e) => QR.some((l) => l !== 'finder-model' && isOn(l, e.arms[l]));
  const onNone = (e) => QR.every((l) => !isOn(l, e.arms[l]));
  const onFm = fmEvents.filter((e) => isOn('finder-model', e.arms['finder-model']));
  t('DS-1036 an assign event drawn on for none carries every quality-risk arm off, a model lever\'s on config', fmEvents.filter(onNone).every((e) => QR.every((l) => e.arms[l] === offArm(l))), true);
  t('DS-1000 AC5 and a trial id for it', fmEvents.filter((e) => !onOther(e)).every((e) => e.trial_ids['finder-model'] === 'ds1000/finder-model/initial'), true);
  t('DS-1000 AC5 one drawn on for finder-model has no arm in the others', onFm.every((e) => QR.filter((l) => l !== 'finder-model').every((l) => e.arms[l] == null)), true);
  t('DS-1000 AC5 one drawn on for another trial carries no finder-model arm', fmEvents.filter(onOther).every((e) => e.arms['finder-model'] == null), true);
  t('DS-1000 AC5 all three kinds were drawn', [fmEvents.some(onNone), onFm.length > 0, fmEvents.some(onOther)], [true, true, true]);
  t('DS-1036 AC3 drawn on, finder-model carries sonnet or haiku, and both are drawn', [...new Set(onFm.map((e) => e.arms['finder-model']))].sort(), ['haiku', 'sonnet']);
  t('DS-1036 AC3 its pin\'s value is the model it drew, config where it drew none', fm.every((p) => p.values?.['finder-model'] === (isOn('finder-model', p.arms['finder-model']) ? p.arms['finder-model'] : 'config')), true);
  t('DS-1000 AC5 some tickets draw it on, and carry no other quality-risk lever', fm.some((p) => p.set.includes('finder-model')) && fm.filter((p) => p.set.includes('finder-model')).every((p) => quality(p).join() === 'finder-model'), true);
  t('DS-1454 AC3 with codex on trial, no ticket draws a worker-model arm, and each assign event names the codex trial', [fm.every((p) => p.arms['worker-model'] == null && !p.set.includes('worker-model')), fmEvents.every((e) => e.barred?.['worker-model'] === 'ds1000/codex/initial' && /worker-model drew none: the codex trial ds1000\/codex\/initial is open/.test(e.reason))], [true, true]);
  only('ds1000-wm', 'review-reuse', 'effort', 'worker-model');
  const wm = admitQ('ds1000-wm', 300, { prefix: 'WM' });
  const onWm = read('ds1000-wm', { kinds: ['assign'] }).events.filter((e) => isOn('worker-model', e.arms['worker-model']));
  t('DS-1036 AC2 drawn on for worker-model, the assign event names sonnet, the model it drew, in its arms and values', onWm.length > 0 && onWm.every((e) => e.arms['worker-model'] === 'sonnet' && e.values['worker-model'] === 'sonnet' && e.set.includes('worker-model')), true);
  t('DS-1036 AC2 and carries no other quality-risk lever', wm.filter((p) => p.set.includes('worker-model')).every((p) => quality(p).join() === 'worker-model'), true);
  // DS-1633: the effort lever's arms run on one model, so a ticket drawn onto another worker model carries
  // no effort arm, trial id or value, not even the medium baseline; one on the worker-model baseline may.
  const movedWm = wm.filter((p) => p.set.includes('worker-model'));
  t('DS-1633 a ticket on a tried worker model carries no effort arm, trial id or value', movedWm.length > 0 && movedWm.every((p) => p.arms.effort == null && p.trial_ids.effort == null && p.values.effort == null && !p.set.includes('effort')), true);
  t('DS-1633 tickets on the worker-model baseline still draw both effort arms', [...new Set(wm.filter((p) => !p.set.includes('worker-model')).map((p) => p.arms.effort).filter(Boolean))].sort(), ['low', 'medium']);
  only('ds1000-same', 'finder-model');
  const same = admitQ('ds1000-same', 150, { values: { ...LOCAL, 'worker-finder-model': 'sonnet' }, prefix: 'FS' });
  t('DS-1036 finder= already sonnet, one of its models: no ticket on a finder-model trial', same.every((p) => !p.set.includes('finder-model') && p.arms['finder-model'] == null), true);
  only('ds1000-opus', 'finder-model');
  const opus = admitQ('ds1000-opus', 150, { values: { ...LOCAL, 'worker-finder-model': 'opus' }, prefix: 'FH' });
  t('DS-1036 finder=opus: finder-model is drawn, each arm one of its values', opus.some((p) => p.set.includes('finder-model')) && opus.every((p) => REGISTRY['finder-model'].values.includes(p.arms['finder-model'])), true);
  // finder-model's events from when it had two arms (on meant sonnet) replay with a value, so the
  // draw has one to run on rather than refusing.
  const legacy = (e) => leverStatesIn([{ id: 'l1', at: '2026-11-01T00:00:00Z', lever: 'finder-model', actor: 'ben', reason_code: 'ben_override', reason: 'x', ...e }])['finder-model'];
  t('DS-1036 an old finder-model override to on reads as overridden to sonnet', legacy({ kind: 'override', to: 'on', value: 'on' }), { state: 'overridden', at: '2026-11-01T00:00:00Z', id: 'l1', value: 'sonnet' });
  t('DS-1036 one to off reads as overridden to its baseline', legacy({ kind: 'override', to: 'off', value: 'off' }).value, 'config');
  t('DS-1036 an old adopt with no value reads as kept on sonnet', [legacy({ kind: 'transition', to: 'adopted' }).state, legacy({ kind: 'transition', to: 'adopted' }).value].join(), 'adopted,sonnet');

  // AC9: two kept alone: the next tickets are drawn into a trial of the pair.
  only('q9', 'codex', 'review-reuse');
  byHand('q9', 'codex', 'adopted', daysAgo(60));
  byHand('q9', 'review-reuse', 'settled', daysAgo(40));
  const PAIR = 'codex+review-reuse';
  const p9 = admitQ('q9', 200, { prefix: 'P' });
  t('AC9 every ticket is on an arm of the pair trial', p9.every((p) => ['on', 'off'].includes(p.arms[PAIR])), true);
  t('AC9 the pair trial id names both kept states', /^q9\/codex\+review-reuse\/.+\+.+$/.test(p9[0].trial_ids[PAIR]), true);
  t('AC9 the on arm carries both', p9.filter((p) => p.arms[PAIR] === 'on').every((p) => quality(p).join() === 'codex,review-reuse'), true);
  t('AC9 the off arm carries the kept set alone: one of the two', p9.filter((p) => p.arms[PAIR] === 'off').every((p) => quality(p).length === 1), true);
  t('AC9 both arms are drawn', ['on', 'off'].every((a) => p9.some((p) => p.arms[PAIR] === a)), true);
  append('q9', { kind: 'pair', levers: ['codex', 'review-reuse'], from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'pair adopted', trial_id: p9[0].trial_ids[PAIR], at: NOW.toISOString() });
  const proven = admitQ('q9', 20, { prefix: 'PP' });
  t('AC10 once the pair is adopted, every ticket carries both, with no arm', proven.every((p) => quality(p).join() === 'codex,review-reuse' && p.arms[PAIR] == null), true);
  // The second adopted three days ago, still in its holdback: the pair trial starts at once, and a ticket
  // off the pair trial draws that lever's holdback arm against the lever kept before it.
  only('q9h', 'codex', 'review-reuse');
  byHand('q9h', 'codex', 'adopted', daysAgo(60));
  byHand('q9h', 'review-reuse', 'adopted', daysAgo(3));
  const held = admitQ('q9h', 400, { prefix: 'HB' });
  t('AC9 the pair trial starts while one of them is in its holdback', ['on', 'off'].every((a) => held.some((p) => p.arms[PAIR] === a)), true);
  const offPair = held.filter((p) => p.arms[PAIR] === 'off');
  t('holdback with two kept: every ticket off the pair trial draws the newer lever\'s holdback arm', offPair.every((p) => ['holdback', 'adopted'].includes(p.arms['review-reuse'])), true);
  t('holdback with two kept: `adopted` carries the newer lever alone, `holdback` the one kept before it', offPair.every((p) => quality(p).join() === (p.arms['review-reuse'] === 'adopted' ? 'review-reuse' : 'codex')), true);
  t('holdback with two kept: both arms are drawn', ['holdback', 'adopted'].every((a) => offPair.some((p) => p.arms['review-reuse'] === a)), true);

  // Frozen: kept levers only, no quality-risk arm, whether a trial is running or a holdback.
  const frozenIn = (slug) => Array.from({ length: 20 }, (_, j) => assignPin(`Z-${j}`, { slug, size: 'S', random: seededRandom(j), now: NOW, frozen: { at: NOW.toISOString() }, inFlight: IDLE, values: LOCAL }).pin);
  t('frozen: with codex and review-reuse on trial, no quality-risk arm and none carried', frozenIn('q1').every((p) => !Object.keys(p.arms).length && quality(p).length === 0), true);
  t('frozen: in a holdback, no holdback arm, one kept lever carried', frozenIn('q9h').every((p) => !Object.keys(p.arms).length && quality(p).length === 1), true);
}

// ---- AC9: a lever log that cannot be read ------------------------------------------------------
{
  append('ac9', { kind: 'override', lever: 'memory', to: 'reverted', actor: 'ben', reason_code: 'ben_override', reason: 'off', at: daysAgo(2) });
  appendFileSync(logFile('ac9'), '{ torn\n');
  const a = assignPin('B-1', { slug: 'ac9', size: 'S', states: AUTO_PIN_STATES, random: seededRandom(9), now: NOW });
  const b = assignPin('B-2', { slug: 'ac9', size: 'S', states: AUTO_PIN_STATES, random: seededRandom(9), now: NOW });
  t('AC9 the pin is the row\'s named levers alone', [a.pin, a.assigned], [{ set: ['preflight'], at: NOW.toISOString() }, false]);
  t('AC9 it says why', /ac9 cannot be assigned trial arms \(line 2 of its lever log does not parse\)/.test(a.warning), true);
  const items = read('ac9', { kinds: ['needs_you'] }).events;
  t('AC9 one needs-you item, however many tickets are admitted', [items.length, b.pin.set], [1, ['preflight']]);
  t('AC9 the item says the repo cannot be assigned', [items[0].reason_code, /^ac9 cannot be assigned trial arms/.test(items[0].reason)], ['state_unreadable', true]);
  t('AC9 no assign event is written', read('ac9', { kinds: ['assign'] }).events.length, 0);
  mkdirSync(logFile('ac9-dir'), { recursive: true });
  const c = assignPin('D-1', { slug: 'ac9-dir', size: 'S', random: seededRandom(9), now: NOW });
  t('AC9 a log that cannot be opened: the row\'s set, saying so', [c.pin.set, c.assigned, /ac9-dir cannot be assigned/.test(c.warning)], [[], false, true]);
  // The needs-you item for a log that cannot be read as far as the assignment's own item is the levers
  // view's (tests/test_levers_view.mjs, "unassignable").
}

// ---- AC10 and admission: queue.mjs and the CLI -------------------------------------------------
{
  const QUEUE = join(T, 'queue.json');
  const STATE = join(T, 'state');
  spawnSync('git', ['-C', join(T, 'repo'), 'init', '-q', '-b', 'main']);
  const env = { ...process.env, DESK_QUEUE: QUEUE, DESK_STATE: STATE, DESK_AUTOPILOT_STATE: STATE };
  const node = (args, extra = {}) => spawnSync('node', args, { cwd: join(T, 'repo'), env: { ...env, ...extra }, encoding: 'utf8' });
  const queue = () => JSON.parse(readFileSync(QUEUE, 'utf8'));
  writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: 'b', concurrency: 1, tickets: {} }));
  mkdirSync(join(STATE, 'triage'), { recursive: true });
  writeFileSync(join(STATE, 'triage', 'Q-1.json'), JSON.stringify({ ticket: 'Q-1', type: 'Story', lane: 'A', size: 'S', files_in_scope: ['src/q1.js'], unknowns: [], blockers: [] }));
  let r = node([join(BIN, 'queue.mjs'), 'admit', 'Q-1', '--by', 'intake']);
  t('admit in an auto repo succeeds', r.status, 0);
  const pin = queue().tickets['Q-1']?.levers;
  const DRAWN = [...TRIAL, ...VALUED, ...QUALITY.filter((l) => l !== 'worker-model')];
  t('admit pins the ticket with its trial arms', Object.keys(pin?.arms ?? {}).sort(), DRAWN.sort());
  t('admit: the block is the repo\'s, by triage size', pin?.block, 'acme__widgets/S/1');
  const logged = read('acme__widgets', { kinds: ['assign'] }).events;
  t('admit writes the assign event', logged.map((e) => [e.ticket, e.block]), [['Q-1', 'acme__widgets/S/1']]);
  r = node([join(BIN, 'queue.mjs'), 'add', 'Q-2', 'Story', 'A']);
  t('add pins a ticket with no triage size in a block of its own', queue().tickets['Q-2']?.levers?.block, 'acme__widgets/unsized/Q-2');
  r = node([join(BIN, 'levers-auto.mjs'), 'assign', 'Q-1']);
  t('AC10 assign on a pinned ticket leaves its pin unchanged', [r.status, JSON.stringify(queue().tickets['Q-1'].levers) === JSON.stringify(pin), /already pinned; unchanged/.test(r.stdout)], [0, true, true]);
  t('AC10 and writes no second assign event', read('acme__widgets', { kinds: ['assign'] }).events.filter((e) => e.ticket === 'Q-1').length, 1);
  const q = queue();
  q.tickets['Q-3'] = { key: 'Q-3', state: 'queued' };
  writeFileSync(QUEUE, JSON.stringify(q));
  r = node([join(BIN, 'levers-auto.mjs'), 'assign', 'Q-3']);
  // Q-3 has no triage size, so the effort lever (XS and S only) draws no arm of it.
  t('assign pins a queued ticket that has none', [r.status, Object.keys(queue().tickets['Q-3']?.levers?.arms ?? {}).sort()], [0, DRAWN.filter((l) => l !== 'effort').sort()]);
  r = node([join(BIN, 'levers-auto.mjs'), 'assign', 'Q-9']);
  t('assign on a ticket not in the queue fails, naming it', [r.status, /no such ticket in the queue: Q-9/.test(r.stderr)], [1, true]);
  r = node([join(BIN, 'queue.mjs'), 'add', 'Q-4', 'Story', 'A'], { DESK_CONFIG: ROW });
  t('add in a repo with no auto pins the row', queue().tickets['Q-4']?.levers?.set, ['preflight']);

  // DS-1454 AC8: a lever held for harm rolls back the tickets in flight on its arm at their next start
  // (spawn-worker.sh runs `levers-auto.mjs rollback` before it reads the pin); AC9: any other hold does not.
  // admit draws from the system's random source, so with three trial levers one draw in eight has none
  // on (and one in eight none off): Q-1 is set on its first trial lever and off its second, so the cases
  // below are always met.
  const [onLever, offLever] = TRIAL;
  {
    const q1 = queue();
    const lv = q1.tickets['Q-1'].levers;
    lv.arms = { ...lv.arms, [onLever]: 'on', [offLever]: 'off' };
    lv.set = [...new Set([...(lv.set ?? []).filter((l) => l !== offLever), onLever])];
    writeFileSync(QUEUE, JSON.stringify(q1));
  }
  const drawn = queue().tickets['Q-1'].levers;
  append('acme__widgets', { kind: 'needs_you', lever: onLever, actor: 'levers-evaluate', reason_code: 'trip_held', reason: 'held for your call', state_id: null, at: NOW.toISOString() });
  r = node([join(BIN, 'levers-auto.mjs'), 'rollback', 'Q-1']);
  t('DS-1454 AC9 a trip held for Ben\'s call leaves the pin unchanged', [r.status, JSON.stringify(queue().tickets['Q-1'].levers) === JSON.stringify(drawn), r.stdout], [0, true, '']);
  append('acme__widgets', { kind: 'needs_you', lever: onLever, actor: 'levers-evaluate', reason_code: 'held_for_harm', reason: 'held for harm', guardrail: 'ci-reds', state_id: null, at: NOW.toISOString() });
  append('acme__widgets', { kind: 'needs_you', lever: offLever, actor: 'levers-evaluate', reason_code: 'held_for_harm', reason: 'held for harm', guardrail: 'ci-reds', state_id: null, at: NOW.toISOString() });
  r = node([join(BIN, 'levers-auto.mjs'), 'rollback', 'Q-1']);
  const rolled = queue().tickets['Q-1'].levers;
  t('DS-1454 AC8 held for harm: the next start runs the ticket off the lever, its draw kept', [r.status, rolled.set.includes(onLever), rolled.arms[onLever]], [0, false, 'on']);
  t('DS-1454 AC8 the rollback is recorded on the ticket, and said', [rolled.rollbacks?.[onLever]?.arm, rolled.rollbacks?.[onLever]?.to, rolled.rollbacks?.[onLever]?.reason_code, rolled.rollbacks?.[onLever]?.guardrail, r.stdout.includes(`Q-1 rolled back off ${onLever}: on -> off`)], ['on', 'off', 'held_for_harm', 'ci-reds', true]);
  t('DS-1454 AC8 a ticket on the held lever\'s off arm is not rolled back', rolled.rollbacks?.[offLever] ?? null, null);
  r = node([join(BIN, 'levers-auto.mjs'), 'rollback', 'Q-1']);
  t('DS-1454 AC8 a later start leaves the rolled-back pin as it is', [r.status, JSON.stringify(queue().tickets['Q-1'].levers) === JSON.stringify(rolled), r.stdout], [0, true, '']);
  t('DS-1454 lever-pin env reads the rolled-back set', node([join(BIN, 'lever-pin.mjs'), 'env', 'Q-1']).stdout.trim().split(' ').includes(onLever), false);
}

// ---- DS-1038: an endpoint model is drawn only once its bench row passes ---------------------------
{
  const { benchStanding, endpointGate, isEndpointModel } = await import('../desk/bin/bench-gate.mjs');
  const EP = 'opencode-go/kimi-k3.1-pro';
  const wm = REGISTRY['worker-model'];
  // Loaded as the registry loads, so the endpoint value passes its value check.
  const withValues = (values) => loadRegistry({ ...ENTRIES, 'worker-model': { ...ENTRIES['worker-model'], values } });
  const reg = withValues([...new Set([...wm.values, EP])]);
  const only = withValues([wm.baseline, EP]);
  const LOCAL = { 'worker-location': 'local' };
  const IDLE = Array.from({ length: 10 }, () => ({ set: [], arms: {} }));
  const wmOnly = (slug) => { for (const l of QUALITY) if (l !== 'worker-model') byHand(slug, l, 'off', daysAgo(2)); };
  const admit = (slug, n, r, gate, seed = 46) => { const random = seededRandom(seed); return Array.from({ length: n }, (_, i) => assignPin(`${slug}-${i + 1}`, { slug, size: 'S', random, now: NOW, inFlight: IDLE, merged: [], values: LOCAL, registry: r, gate })); };
  // A results line as bench-report.mjs writes it: the baseline arm on Claude and the endpoint arm.
  const line = (ep, base = { pass_rate: 0.5, gbp_per_task: 2 }, extra = {}) => ({ at: daysAgo(1), report: '/bench/report.md', plans: PLANS, baseline: 'opus',
    arms: [{ arm: 'opus', model: 'opus', ran: ['t1', 't2'], ...base }, { arm: 'go-kimi', model: EP, ran: ['t2', 't1'], ...ep }], ...extra });
  // The plan table gives the model a $12 monthly limit; the fixture's recorded allowance is one
  // response's spend, and one such run in the last 5 hours puts the window past a 10-point cap.
  const PLANS = join(T, 'plans.json');
  writeFileSync(PLANS, JSON.stringify({ plans: [{ provider: 'opencode-go', plan: 'go', price: 10, currency: 'USD', read: '2026-11-10', url: 'https://opencode.ai/docs/console/go',
    windows: [{ name: 'monthly', hours: 720, size: 12, unit: 'usd' }, { name: 'weekly', hours: 168, size: 100, unit: 'weekly points' }], serves: [{ model: EP }] }] }));
  const allowance = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'opencode-go-responses.json'), 'utf8')).good.usage.opencode.allowance;
  const EMPTY = join(T, 'ledger-empty.jsonl');
  const SPENT = join(T, 'ledger-spent.jsonl');
  writeFileSync(EMPTY, '');
  writeFileSync(SPENT, `${JSON.stringify({ id: 'r1', account: `opencode-go:${EP}`, model: EP, allowance, at: NOW.toISOString(), ended: NOW.toISOString() })}\n`);
  const settings = { cap: 10, reserve: 25 };
  const gateOf = (rows, ledger = EMPTY) => endpointGate({ rows, ledger, settings, now: NOW.getTime() });
  const passing = [line({ pass_rate: 0.6, gbp_per_task: 1.5 })];

  t('DS-1038 a provider/model off Claude and Codex is an endpoint model; a Claude or Codex one is not', [EP, 'sonnet', 'gpt-6.1-sol', 'config'].map(isEndpointModel), [true, false, false, false]);
  t('DS-1038 no bench report has run it: not passed', benchStanding(EP, []).why, `no bench report has run ${EP}`);
  t('DS-1038 £ per accepted task above the baseline arm\'s: not passed', benchStanding(EP, [line({ pass_rate: 0.6, gbp_per_task: 2.5 })]).why, 'its £ per accepted task, £2.50, is more than the baseline arm opus\'s £2.00');
  t('DS-1038 pass rate below the baseline arm\'s: not passed', benchStanding(EP, [line({ pass_rate: 0.4, gbp_per_task: 1 })]).why, 'its pass rate, 40%, is below the baseline arm opus\'s 50%');
  t('DS-1038 a price not measured: not passed, naming the report\'s figure', benchStanding(EP, [line({ pass_rate: 0.6, gbp_per_task: null, per_task: 'not measured: no accepted run' })]).why, 'its £ per accepted task reads not measured: no accepted run');
  t('DS-1038 a report with no baseline arm: not passed, and why', benchStanding(EP, [line({ pass_rate: 0.6, gbp_per_task: 1 }, undefined, { baseline: null, baseline_why: 'it has no arm on Claude' })]).why, 'its bench report /bench/report.md has no baseline arm: it has no arm on Claude');
  // A line written before several arms on Claude got a baseline: opus and pack-4b on Claude, go-kimi off it.
  const kimi = { arm: 'go-kimi', model: EP, vendor: 'opencode-go', ran: ['t2', 't1'], pass_rate: 0.6, gbp_per_task: 1.5 };
  const onClaude = (arm, x) => ({ arm, model: 'opus', vendor: 'claude', ran: ['t1', 't2'], ...x });
  const twoClaude = (x = {}) => ({ at: daysAgo(1), report: '/bench/report.md', plans: PLANS, baseline: null, baseline_why: 'it has 2 arms on Claude (opus, pack-4b), so no one baseline arm',
    arms: [onClaude('opus', { pass_rate: 0.5, gbp_per_task: 2 }), onClaude('pack-4b', { pass_rate: 0.9, gbp_per_task: 1 }), kimi], ...x });
  const old = benchStanding(EP, [twoClaude()]);
  t('DS-1343 a line with two arms on Claude and no baseline: judged against opus, and passed', [old.base?.arm, old.passed].join(' | '), 'opus | true');
  t('DS-1343 a line naming its baseline among two arms on Claude: judged against that arm', benchStanding(EP, [twoClaude({ baseline: 'pack-4b', baseline_why: 'named by --baseline-arm' })]).why,
    'its £ per accepted task, £1.50, is more than the baseline arm pack-4b\'s £1.00');
  t('DS-1343 a line with no arm on Claude and no baseline: still not passed, and why', benchStanding(EP, [twoClaude({ baseline_why: undefined, arms: [kimi] })]).why,
    'its bench report /bench/report.md has no baseline arm: it has no arm on Claude');
  t('DS-1038 no worse on £ and pass rate: passed', benchStanding(EP, passing).passed, true);
  t('DS-1038 not the same tasks as the baseline arm: not passed', benchStanding(EP, [line({ pass_rate: 1, gbp_per_task: 1, ran: ['t1'] })]).why, 'it and the baseline arm opus did not run the same tasks in /bench/report.md');
  t('DS-1038 the newest report that ran it stands: a later fail undoes an earlier pass', benchStanding(EP, [...passing, { ...line({ pass_rate: 0.1, gbp_per_task: 1 }), at: daysAgo(0) }]).passed, false);
  // Both arms accepted 1 and rejected 1; the endpoint arm's third run timed out, so it passed 1 of 3.
  const counted = (failed) => ({ accepted: 1, rejected: 1, failed, pass_rate: 0.5 });
  t('DS-1200 a failed run counts against the pass rate, so a timeout cannot match the baseline\'s',
    benchStanding(EP, [line({ ...counted(1), gbp_per_task: 1 }, { ...counted(0), gbp_per_task: 2 })]).why, 'its pass rate, 33%, is below the baseline arm opus\'s 50%');

  // AC1: no passing row, so no ticket draws it; sonnet is still drawn, and with no other value every
  // ticket is on the baseline.
  wmOnly('ds1038-wait', reg);
  const waitPins = admit('ds1038-wait', 200, reg, gateOf([])).map((r) => r.pin);
  t('DS-1038 AC1 with no passing bench row, no ticket draws the endpoint model', waitPins.some((p) => p.arms['worker-model'] === EP || p.values?.['worker-model'] === EP), false);
  t('DS-1038 AC1 the lever\'s other model is still drawn', waitPins.some((p) => p.arms['worker-model'] === 'sonnet'), true);
  wmOnly('ds1038-only', only);
  const onlyPins = admit('ds1038-only', 100, only, gateOf([line({ pass_rate: 0.6, gbp_per_task: 9 })])).map((r) => r.pin);
  t('DS-1038 AC1 its only other value waiting: every ticket on the baseline with no arm, none carrying the lever', onlyPins.every((p) => p.arms['worker-model'] == null && p.values['worker-model'] === 'config' && !p.set.includes('worker-model')), true);

  // AC2: a passing row, and room in the allowance: it is drawn like any other value.
  wmOnly('ds1038-pass', reg);
  const passPins = admit('ds1038-pass', 200, reg, gateOf(passing)).map((r) => r.pin);
  const onEp = passPins.filter((p) => p.arms['worker-model'] === EP);
  t('DS-1038 AC2 with a passing row, tickets draw it, carrying it and running on it', onEp.length > 0 && onEp.every((p) => p.set.includes('worker-model') && p.values['worker-model'] === EP), true);
  t('DS-1038 AC2 and sonnet beside it', passPins.some((p) => p.arms['worker-model'] === 'sonnet'), true);

  // AC4: passed, but the allowance guard says the window is spent: the arm is held, so no ticket draws
  // it, and each assign record says why.
  wmOnly('ds1038-spent', reg);
  const spent = admit('ds1038-spent', 200, reg, gateOf(passing, SPENT));
  t('DS-1038 AC4 the window spent: no ticket runs on the endpoint model', spent.some((r) => r.pin.values?.['worker-model'] === EP || r.pin.set.includes('worker-model') && r.pin.arms['worker-model'] === EP), false);
  const spentEvents = read('ds1038-spent', { kinds: ['assign'] }).events;
  t('DS-1038 AC4 the other arms are still drawn, and nothing falls back', [spentEvents.some((e) => e.arms['worker-model'] === 'sonnet'), spentEvents.some((e) => e.fallbacks)], [true, false]);
  t('DS-1038 AC4 its assign record names the model held and why', [spentEvents.every((e) => e.held?.['worker-model']?.values?.join() === EP),
    /worker-model draws no ticket on opencode-go\/kimi-k3\.1-pro here: the bench has used 12\.5% of OpenCode Go model opencode-go\/kimi-k3\.1-pro's 5-hour allowance/.test(spentEvents[0]?.reason ?? '')], [true, true]);

  // DS-1200 AC3: passed, but its key file is missing: the baseline instead, and the assign record says why.
  const KEY_WHY = 'the key file /keys/go.key does not exist: write the provider\'s key into it, then chmod 600 /keys/go.key';
  const keyGate = endpointGate({ rows: passing, ledger: EMPTY, settings, now: NOW.getTime(), endpointWhy: (v) => (v === EP ? KEY_WHY : null) });
  t('DS-1200 AC3 a passed model whose key file is missing is refused by the gate, naming why', keyGate(EP), { kind: 'endpoint', why: KEY_WHY });
  wmOnly('ds1200-key', reg);
  admit('ds1200-key', 100, reg, keyGate);
  t('DS-1200 AC3 no ticket is drawn on it, so none falls back from it', read('ds1200-key', { kinds: ['assign'] }).events.some((e) => e.arms['worker-model'] === EP || e.fallbacks), false);

  // DS-1634 AC3: what cannot run here is named on every draw of the trial, whatever the ticket drew.
  const keyEvents = read('ds1200-key', { kinds: ['assign'] }).events;
  t('DS-1634 AC3 no ticket is on an arm whose provider has no key here, and every draw records why',
    [keyEvents.some((e) => e.arms['worker-model'] === EP), keyEvents.every((e) => e.undrawn?.['worker-model']?.[EP] === KEY_WHY && e.reason.includes(KEY_WHY))], [false, true]);
  wmOnly('ds1634-wait', reg);
  admit('ds1634-wait', 1, reg, endpointGate({ rows: [], ledger: EMPTY, settings, now: NOW.getTime(), endpointWhy: () => KEY_WHY }));
  const waits = read('ds1634-wait', { kinds: ['assign'] }).events[0];
  t('DS-1634 AC3 a model neither benched nor with a key names both', waits.undrawn, { 'worker-model': { [EP]: `${KEY_WHY}; waiting on the bench: no bench report has run ${EP}` } });
  t('DS-1634 AC3 and its reason says it cannot be drawn', waits.reason.endsWith(`; worker-model cannot be drawn on ${EP} here: ${KEY_WHY}; waiting on the bench: no bench report has run ${EP}`), true);
  t('DS-1634 a spent allowance comes back, so it is no standing refusal', read('ds1038-spent', { kinds: ['assign'] }).events.some((e) => e.undrawn), false);
  t('DS-1634 every value able to run: the draw records none', read('ds1038-pass', { kinds: ['assign'] }).events.some((e) => e.undrawn), false);
  // A repo that codes on a subscription starts every worker on that subscription's own model.
  const onSub = (sub) => (v) => codingWhy(v, () => sub);
  const go = { codex: null, go: { tool: 'opencode-go', name: 'go-1', model: EP } };
  wmOnly('ds1634-go', reg);
  const goPins = Array.from({ length: 100 }, (_, i) => assignPin(`ds1634-go-${i + 1}`, { slug: 'ds1634-go', size: 'S', random: seededRandom(i + 1), now: NOW, inFlight: IDLE, merged: [], values: LOCAL, registry: reg, gate: gateOf(passing), coding: onSub(go) }).pin);
  t('DS-1634 AC3 a repo coding on OpenCode Go draws that subscription\'s model and never sonnet', [goPins.some((p) => p.arms['worker-model'] === EP), goPins.some((p) => p.arms['worker-model'] === 'sonnet')], [true, false]);
  t('DS-1634 AC3 and its draw names the subscription', /^this repo codes on its .+ subscription go-1, which starts no worker on sonnet$/.test(read('ds1634-go', { kinds: ['assign'] }).events[0].undrawn['worker-model'].sonnet), true);
  const gone = { codex: null, go: null, login: null, email: 'ben@example.test', source: 'unknown email' };
  t('DS-1634 AC3 a Claude account with no login here refuses sonnet, naming it, and no endpoint model', [codingWhy('sonnet', () => gone), codingWhy(EP, () => gone), codingWhy('sonnet', () => ({ ...gone, login: { name: 'own' }, source: 'row' }))],
    ['this repo\'s Claude subscription ben@example.test has no login on this computer that may start sonnet', null, null]);
  t('DS-1634 a Codex subscription starts neither, a Claude login or an unreadable list refuses nothing',
    [['sonnet', EP].every((v) => codingWhy(v, () => ({ codex: { tool: 'codex', name: 'cx' }, go: null }))), codingWhy('sonnet', () => ({ codex: null, go: null })), codingWhy('sonnet', () => { throw new Error('unreadable'); })], [true, null, null]);

  // A bench arm spelled in capitals spends the ledger under its own spelling, and the gate reads that.
  const CAPS = 'OpenCode-Go/Kimi-K3.1-Pro';
  const SPENT_CAPS = join(T, 'ledger-spent-caps.jsonl');
  writeFileSync(SPENT_CAPS, `${JSON.stringify({ id: 'r1', account: `opencode-go:${CAPS}`, model: CAPS, allowance, at: NOW.toISOString(), ended: NOW.toISOString() })}\n`);
  const capsRow = [line({ pass_rate: 0.6, gbp_per_task: 1.5, model: CAPS })];
  t('DS-1038 AC4 a bench arm spelled in capitals: its spent window still refuses the lever value', endpointGate({ rows: capsRow, ledger: SPENT_CAPS, settings, now: NOW.getTime() })(EP)?.kind, 'allowance');

  // Kept on it beside another kept lever, with the window spent: the pair trial's on arm would carry it,
  // so every ticket is on the pair's off arm and none runs on it.
  for (const l of QUALITY) if (!['codex', 'worker-model'].includes(l)) byHand('ds1038-pair', l, 'off', daysAgo(2));
  byHand('ds1038-pair', 'codex', 'adopted', daysAgo(60));
  append('ds1038-pair', { kind: 'override', lever: 'worker-model', to: 'settled', value: EP, actor: 'ben', reason_code: 'ben_override', reason: 'kept by hand', at: daysAgo(40) }, { registry: reg });
  const pairRuns = admit('ds1038-pair', 200, reg, gateOf(passing, SPENT));
  const pairArm = (p) => Object.entries(p.arms).find(([k]) => k.includes('+'))?.[1];
  t('DS-1038 AC4 a pair trial with a kept lever the gate refuses: every ticket on its off arm', pairRuns.every((r) => pairArm(r.pin) === 'off'), true);
  t('DS-1038 AC4 and no ticket runs on the endpoint model, each saying why', [pairRuns.some((r) => r.pin.values?.['worker-model'] === EP || r.pin.set.includes('worker-model')),
    read('ds1038-pair', { kinds: ['assign'] }).events.every((e) => e.fallbacks?.['worker-model']?.value === EP)], [false, true]);

  // Set by hand to it before it passed: the baseline, with why.
  wmOnly('ds1038-hand', reg);
  append('ds1038-hand', { kind: 'override', lever: 'worker-model', to: 'overridden', value: EP, actor: 'ben', reason_code: 'ben_override', reason: 'by hand', at: daysAgo(1) }, { registry: reg });
  const hand = assignPin('ds1038-hand-1', { slug: 'ds1038-hand', size: 'S', random: seededRandom(1), now: NOW, inFlight: IDLE, merged: [], values: LOCAL, registry: reg, gate: gateOf([]) });
  const handEvent = read('ds1038-hand', { kinds: ['assign'] }).events.at(-1);
  t('DS-1038 set by hand to it with no passing row: on the baseline, not carried', [hand.pin.values['worker-model'], hand.pin.set.includes('worker-model')], ['config', false]);
  t('DS-1038 and the assign record says it waits on the bench', handEvent.reason.endsWith(`; worker-model runs on config instead of ${EP}: waiting on the bench: no bench report has run ${EP}`), true);

  // DS-1635: a ticket that enters the worker-model trial draws the arm with the fewest tickets of its size
  // band on this machine, among those this machine can run and that are not held, config included.
  const { balancedArm } = await import('../desk/bin/levers-auto.mjs');
  const { hostname } = await import('node:os');
  const WM = 'worker-model';
  const mixed = (slug, sizes, gate, seed = 61) => { const random = seededRandom(seed); return sizes.map((size, i) => assignPin(`${slug}-${i + 1}`, { slug, size, random, now: NOW, inFlight: IDLE, merged: [], values: LOCAL, registry: reg, gate })); };
  const countsBy = (events, size, arms) => arms.map((a) => events.filter((e) => e.size === size && e.arms[WM] === a).length);
  const spread = (ns) => Math.max(...ns) - Math.min(...ns);
  // Another machine's draws in the same log, all on sonnet, are not this machine's to balance.
  const B1 = 'ds1635-balance';
  wmOnly(B1, reg);
  for (let i = 0; i < 5; i++) append(B1, { kind: 'assign', actor: 'levers-auto', reason_code: 'assigned_at_admission', reason: 'drawn elsewhere', at: daysAgo(1), ticket: `OTHER-${i}`, size: 'S', machine: 'other-box', block: null, arms: { [WM]: 'sonnet' }, trial_ids: { [WM]: `${B1}/${WM}/initial` }, set: [WM] });
  mixed(B1, Array.from({ length: 400 }, (_, i) => (i % 2 ? 'XS' : 'S')), gateOf(passing));
  const mine = read(B1, { kinds: ['assign'] }).events.filter((e) => e.machine === hostname());
  const ARMS3 = ['config', 'sonnet', EP];
  const [xs, s] = [countsBy(mine, 'XS', ARMS3), countsBy(mine, 'S', ARMS3)];
  t('DS-1635 AC4 XS and S tickets enter the trial on this machine, every eligible arm drawn', [xs, s].map((ns) => ns.every((n) => n > 0)), [true, true]);
  t('DS-1635 AC4 within each size band the arms\' counts differ by at most one', [spread(xs), spread(s)].every((d) => d <= 1), true);
  t('DS-1635 AC4 another machine\'s draws are left out of this one\'s balance', spread(countsBy(read(B1, { kinds: ['assign'] }).events, 'S', ARMS3)) > 1, true);
  const out = mine.filter((e) => e.arms[WM] == null);
  t('DS-1635 a ticket that does not enter draws no arm, and runs on config, not carrying the lever', [out.length > 0, out.every((e) => e.values[WM] === 'config' && !e.set.includes(WM) && e.trial_ids[WM] == null)], [true, true]);
  t('DS-1635 one that enters on config carries the lever no more than an off arm does', mine.filter((e) => e.arms[WM] === 'config').every((e) => e.values[WM] === 'config' && !e.set.includes(WM)), true);

  // AC5: the endpoint arm held on this machine (its allowance spent): config and sonnet stay balanced.
  const B2 = 'ds1635-held';
  wmOnly(B2, reg);
  mixed(B2, Array.from({ length: 300 }, () => 'S'), gateOf(passing, SPENT));
  const held = read(B2, { kinds: ['assign'] }).events;
  const two = countsBy(held, 'S', ['config', 'sonnet']);
  t('DS-1635 AC5 the held arm gets no draws', held.some((e) => e.arms[WM] === EP), false);
  t('DS-1635 AC5 the remaining arms are balanced among themselves', [two.every((n) => n > 0), spread(two) <= 1], [true, true]);

  // A finder-model adopted lately, in its holdback: a ticket that enters on config keeps that arm, so config
  // keeps drawing and the arms stay balanced, and like every other arm it carries no finder model of its own.
  const B4 = 'ds1635-finder-holdback';
  for (const l of QUALITY) if (!['worker-model', 'finder-model'].includes(l)) byHand(B4, l, 'off', daysAgo(2));
  append(B4, { kind: 'override', lever: 'finder-model', to: 'adopted', value: 'haiku', actor: 'ben', reason_code: 'ben_override', reason: 'adopted by hand', at: daysAgo(1) }, { registry: reg });
  mixed(B4, Array.from({ length: 300 }, () => 'S'), gateOf(passing));
  const fh = read(B4, { kinds: ['assign'] }).events;
  const fhCounts = countsBy(fh, 'S', ARMS3);
  t('DS-1635 AC4 with a finder holdback running, config entrants keep their arm and every arm stays balanced', [fhCounts.every((n) => n > 0), spread(fhCounts) <= 1], [true, true]);
  t('DS-1635 and no entrant, on any arm, carries finder-model: neither its arm nor its adopted value', ARMS3.map((a) => fh.filter((e) => e.arms[WM] === a).every((e) => e.arms['finder-model'] == null && !e.set.includes('finder-model'))), [true, true, true]);
  t('DS-1635 a ticket outside the trial still draws the finder holdback', fh.some((e) => e.arms[WM] == null && ['holdback', 'adopted'].includes(e.arms['finder-model'])), true);

  // AC6: a ticket sized M or larger stays on config.
  const B3 = 'ds1635-large';
  wmOnly(B3, reg);
  const large = mixed(B3, Array.from({ length: 200 }, (_, i) => ['M', 'L', 'XL'][i % 3]), gateOf(passing)).map((r) => r.pin);
  t('DS-1635 AC6 an M, L or XL ticket draws no worker-model arm and runs on config', large.every((p) => p.arms[WM] == null && p.values[WM] === 'config' && !p.set.includes(WM)), true);

  // The rule itself: the least drawn arm, one of the fewest at random; another band, machine or trial is not counted.
  const ev = (arm, o = {}) => ({ kind: 'assign', size: 'S', machine: 'm1', trial_ids: { [WM]: 'x/initial' }, arms: { [WM]: arm }, ...o });
  const pick = (events, random = () => 0) => balancedArm(events, { lever: WM, trial: 'x/initial', size: 'S', machine: 'm1', eligible: ARMS3, random });
  t('DS-1635 balancedArm takes the arm drawn fewest times', pick([ev('config'), ev('sonnet')]), EP);
  t('DS-1635 balancedArm counts no other band, machine or trial, nor an event from before balancing that names no machine',
    pick([ev('config', { size: 'XS' }), ev('config', { machine: 'm2' }), ev('config', { trial_ids: { [WM]: 'y/initial' } }), ev('config', { machine: undefined }), ev('config', { machine: undefined }), ev('sonnet'), ev(EP)]), 'config');
  t('DS-1635 balancedArm breaks a tie at random among the fewest', pick([ev('config')], () => 0.99), EP);

  // DS-1637: an arm stopped for harm alone is never drawn while the other eligible arms are, until Ben
  // clears it; a ticket in flight on it rolls back to the baseline.
  const { rollbackPin } = await import('../desk/bin/levers-auto.mjs');
  const stop = (slug, arm, at = daysAgo(1)) => append(slug, { kind: 'arm_stop', lever: WM, arm, actor: 'levers-auto', reason_code: 'arm_stopped_for_harm', reason: `${arm} stopped`, state_id: null, guardrail: 'ci-reds', at }, { registry: reg });
  const unstop = (slug, arm, at) => append(slug, { kind: 'arm_clear', lever: WM, arm, actor: 'ben', reason_code: 'arm_cleared', reason: `${arm} cleared`, state_id: null, at }, { registry: reg });
  const S1 = 'ds1637-stopped';
  wmOnly(S1, reg);
  stop(S1, 'sonnet');
  mixed(S1, Array.from({ length: 300 }, () => 'S'), gateOf(passing));
  const st = read(S1, { kinds: ['assign'] }).events;
  const left = countsBy(st, 'S', ['config', EP]);
  t('DS-1637 AC2 the stopped arm is never drawn', st.some((e) => e.arms[WM] === 'sonnet' || e.values?.[WM] === 'sonnet'), false);
  t('DS-1637 AC2 the other eligible arms are, balanced among themselves', [left.every((n) => n > 0), spread(left) <= 1], [true, true]);
  t('DS-1637 AC2 each draw names the stopped arm as held, and why', [st.every((e) => e.held?.[WM]?.values?.join() === 'sonnet'), /worker-model draws no ticket on sonnet: it is stopped for harm until you clear it/.test(st[0]?.reason ?? '')], [true, true]);
  const S2 = 'ds1637-all';
  wmOnly(S2, reg);
  stop(S2, 'sonnet');
  stop(S2, EP);
  const allPins = mixed(S2, Array.from({ length: 50 }, () => 'S'), gateOf(passing)).map((r) => r.pin);
  t('DS-1637 every arm but the baseline stopped: no ticket draws an arm, each runs on config', allPins.every((p) => p.arms[WM] == null && p.values[WM] === 'config' && !p.set.includes(WM)), true);
  const S3 = 'ds1637-cleared';
  wmOnly(S3, reg);
  stop(S3, 'sonnet', daysAgo(2));
  unstop(S3, 'sonnet', daysAgo(1));
  mixed(S3, Array.from({ length: 60 }, () => 'S'), gateOf(passing));
  t('DS-1637 AC4 once cleared, the arm is drawn again', read(S3, { kinds: ['assign'] }).events.some((e) => e.arms[WM] === 'sonnet'), true);
  const S4 = 'ds1637-restopped';
  wmOnly(S4, reg);
  stop(S4, 'sonnet', daysAgo(3));
  unstop(S4, 'sonnet', daysAgo(2));
  stop(S4, 'sonnet', daysAgo(1));
  mixed(S4, Array.from({ length: 60 }, () => 'S'), gateOf(passing));
  t('DS-1637 a stop after a clear stops the arm again', read(S4, { kinds: ['assign'] }).events.some((e) => e.arms[WM] === 'sonnet'), false);

  // In flight: a ticket on the stopped arm starts on config, recorded on its pin; one on another arm, or one
  // whose arm Ben cleared, is left as it is.
  const flight = (arm) => ({ set: [WM], arms: { [WM]: arm }, trial_ids: { [WM]: `${S1}/${WM}/initial` }, values: { [WM]: arm }, fp: {}, block: null, at: daysAgo(3) });
  const s1events = read(S1).events;
  const back = rollbackPin(flight('sonnet'), { slug: S1, events: s1events, registry: reg, now: NOW });
  t('DS-1637 a ticket in flight on the stopped arm rolls back to the baseline, its draw kept', [back?.values[WM], back?.set, back?.arms[WM], back?.rollbacks[WM].reason_code, back?.rollbacks[WM].guardrail], ['config', [], 'sonnet', 'arm_stopped_for_harm', 'ci-reds']);
  t('DS-1637 one on an arm still drawing is left as it is', rollbackPin(flight(EP), { slug: S1, events: s1events, registry: reg, now: NOW }), null);
  t('DS-1637 one on an arm Ben cleared is left as it is', rollbackPin({ ...flight('sonnet'), trial_ids: { [WM]: `${S3}/${WM}/initial` } }, { slug: S3, events: read(S3).events, registry: reg, now: NOW }), null);
}

// ---- DS-1441: the preflight lever's haiku value is drawn only once the lever has an evaluation on
// record in the repo; until then its tickets draw config or fingerprint, and the assign record says why.
{
  const local = { 'worker-location': 'local', ledger: 'off' };
  const pins = (slug, n, seed) => { const random = seededRandom(seed); return Array.from({ length: n }, (_, i) => assignPin(`${slug}-${i + 1}`, { slug, size: 'S', random, now: NOW, values: local }).pin); };
  const before = pins('pf-new', 8, 41);
  t('DS-1441 AC5 with no evaluation on record, no ticket is drawn haiku', before.some((p) => p.arms.preflight === 'haiku' || p.values?.preflight === 'haiku'), false);
  t('DS-1441 AC5 each draws config or fingerprint, two of each in a block of four', ['config', 'fingerprint'].map((v) => before.filter((p) => p.arms.preflight === v).length), [4, 4]);
  t('DS-1441 AC5 fingerprint is in the set, config is not', before.every((p) => p.set.includes('preflight') === (p.arms.preflight === 'fingerprint') && p.values.preflight === p.arms.preflight), true);
  const firstAssign = read('pf-new', { kinds: ['assign'] }).events[0];
  t('DS-1441 AC5 the assign record names the held value and why', [firstAssign.held?.preflight?.values, firstAssign.reason.includes('; haiku is not drawn until preflight has an evaluation on record in this repo')], [['haiku'], true]);
  // Rows that only say why it was not weighed are no evaluation.
  const stateOf = (slug) => dirname(logFile(slug));
  const evals = (slug, rows) => { mkdirSync(stateOf(slug), { recursive: true }); appendFileSync(join(stateOf(slug), 'lever-evals.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join('')); };
  evals('pf-unweighed', [{ lever: 'preflight', reason_code: 'not_evaluated', decision: 'hold' }, { lever: 'memory', reason_code: 'below_min_sample', decision: 'hold' }]);
  t('DS-1441 AC5 a not_evaluated row, or another lever\'s, is no evaluation', pins('pf-unweighed', 8, 43).some((p) => p.arms.preflight === 'haiku'), false);
  evals('pf-weighed', [{ lever: 'preflight', reason_code: 'below_min_sample', decision: 'hold' }]);
  const after = pins('pf-weighed', 12, 47);
  t('DS-1441 with an evaluation on record, haiku is drawn: each value four times in a block of twelve', ['config', 'fingerprint', 'haiku'].map((v) => after.filter((p) => p.arms.preflight === v).length), [4, 4, 4]);
  t('DS-1441 a ticket drawn on haiku carries preflight=haiku and the lever on', after.filter((p) => p.arms.preflight === 'haiku').every((p) => p.values.preflight === 'haiku' && p.set.includes('preflight')), true);
  t('DS-1441 and its assign records hold nothing back', read('pf-weighed', { kinds: ['assign'] }).events.some((e) => e.held), false);
  // A levers row naming preflight pins it on fingerprint, beside auto or alone.
  const autoPinned = assignPin('PF-ROW-1', { slug: 'pf-row', size: 'S', random: seededRandom(5), now: NOW, values: local, states: AUTO_PIN_STATES });
  t('DS-1441 a row naming preflight beside auto pins it on fingerprint, with no warning', [autoPinned.pin.set.includes('preflight'), autoPinned.pin.values?.preflight, autoPinned.pin.arms.preflight ?? null, autoPinned.warning], [true, 'fingerprint', null, null]);
  const rowOnly = assignPin('PF-ROW-2', { slug: 'pf-row', size: 'S', now: NOW, values: local, states: ROW_STATES });
  t('DS-1441 a row naming it alone keeps it in the set, with no warning', [rowOnly.pin.set.includes('preflight'), rowOnly.warning], [true, null]);
  // A log event from when it had two arms reads as its on arm's value.
  append('pf-legacy', { kind: 'transition', lever: 'preflight', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'test', eval_id: 'evl_pf', evidence_file: 'levers-evidence/evl_pf.jsonl', at: daysAgo(60) });
  t('DS-1441 an adopt from when it had two arms is kept on fingerprint', leverStatesIn(read('pf-legacy').events).preflight.value, 'fingerprint');
  const legacy = assignPin('PF-LEG-1', { slug: 'pf-legacy', size: 'S', random: seededRandom(3), now: NOW, values: local });
  t('DS-1441 so its tickets run on fingerprint, not a refused draw', [legacy.assigned, legacy.pin.values?.preflight, legacy.pin.set.includes('preflight')], [true, 'fingerprint', true]);
}

// ---- DS-1454: draw rules -----------------------------------------------------------------------------
{
  const LOCAL = { 'worker-location': 'local' };
  const IDLE = Array.from({ length: 10 }, () => ({ set: [], arms: {} }));
  const only = (slug, ...levers) => { for (const l of QUALITY) if (!levers.includes(l)) byHand(slug, l, 'off', daysAgo(2)); };
  const admit = (slug, n, { prefix, size = 'S', inFlight = IDLE, registry = REGISTRY, random = seededRandom(54), merged = [], frozen = null }) =>
    Array.from({ length: n }, (_, i) => assignPin(`${prefix}-${i + 1}`, { slug, size, random, now: NOW, inFlight, merged, values: LOCAL, registry, frozen }).pin);
  const keys = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}-${i + 1}`);

  // AC1: the instrument rule. With finder-model and worker-model both on trial, no ticket carries an arm
  // of each, whichever it was drawn on, and each kind's off arm is still drawn.
  only('i1', 'finder-model', 'worker-model');
  const i1 = admit('i1', 400, { prefix: 'I' });
  const has = (p, l) => p.arms[l] != null;
  t('AC1 no ticket carries a finder-model arm beside a worker-model arm', i1.filter((p) => has(p, 'finder-model') && has(p, 'worker-model')).length, 0);
  t('AC1 each lever is drawn on, and off, on some tickets', ['finder-model', 'worker-model'].map((l) => [i1.some((p) => armOn(REGISTRY[l], p.arms[l])), i1.some((p) => p.arms[l] === 'config')]), [[true, true], [true, true]]);

  // AC3: with codex on trial beside worker-model, no ticket draws a worker-model arm, and the reason says why.
  only('i3', 'codex', 'worker-model');
  const i3 = admit('i3', 100, { prefix: 'C' });
  const i3e = read('i3', { kinds: ['assign'] }).events;
  t('AC3 codex on trial: no worker-model arm is drawn', i3.some((p) => has(p, 'worker-model') || p.set.includes('worker-model')), false);
  t('AC3 the reason names the codex trial', i3e.every((e) => e.reason.includes('worker-model drew none: the codex trial i3/codex/initial is open')), true);
  t('AC3 codex itself is still drawn', i3.some((p) => p.set.includes('codex')), true);

  // AC4: a lever declaring the factorial layer draws beside an exclusive quality-risk arm, both recorded,
  // under the factorial layer's own in-flight cap.
  const fac = loadRegistry({ ...ENTRIES, memory: { ...ENTRIES.memory, layer: 'factorial' } });
  only('f4', 'codex');
  const f4 = admit('f4', 300, { prefix: 'F', registry: fac });
  const both = f4.filter((p) => p.set.includes('codex') && p.set.includes('memory'));
  t('AC4 a ticket carrying the codex arm can draw the factorial arm too', both.length > 0, true);
  t('AC4 both arms are recorded on the pin and the assign event', [both.every((p) => p.arms.codex === 'on' && p.arms.memory === 'on' && p.trial_ids.memory === 'f4/memory/initial'),
    read('f4', { kinds: ['assign'] }).events.every((e) => ['on', 'off'].includes(e.arms.memory))], [true, true]);
  const fShare = f4.filter((p) => p.arms.memory === 'on').length / f4.length;
  t(`AC4 drawn on for about half of the tickets, independently of codex (${fShare})`, fShare > 0.4 && fShare < 0.6, true);
  const factorialFull = Array.from({ length: 10 }, (_, i) => ({ set: [], arms: i < 3 ? { memory: 'on' } : {} }));
  const f4full = admit('f4', 100, { prefix: 'FF', registry: fac, inFlight: factorialFull });
  t('AC4 3 of 10 in flight carry the factorial lever: its own cap draws it on for none', f4full.some((p) => p.arms.memory === 'on'), false);
  t('AC4 that cap leaves the quality-risk layer drawing', f4full.some((p) => p.set.includes('codex')), true);
  const qualityFull = Array.from({ length: 10 }, (_, i) => ({ set: [], arms: i < 3 ? { codex: 'on' } : {} }));
  const f4q = admit('f4', 100, { prefix: 'FQ', registry: fac, inFlight: qualityFull });
  t('AC4 the quality-risk cap full: none carries codex, the factorial lever is still drawn', [f4q.some((p) => p.set.includes('codex')), f4q.some((p) => p.arms.memory === 'on')], [false, true]);

  // AC5: a band-scoped lever with a fixed share: only tickets in its band draw it, at that share, under the cap.
  const band = loadRegistry({ ...ENTRIES, 'review-reuse': { ...ENTRIES['review-reuse'], bands: ['S'], share: 0.25 } });
  only('b5', 'review-reuse');
  const b5s = admit('b5', 400, { prefix: 'BS', registry: band });
  const b5m = admit('b5', 100, { prefix: 'BM', size: 'M', registry: band });
  const b5u = admit('b5', 50, { prefix: 'BU', size: null, registry: band });
  const b5share = b5s.filter((p) => p.set.includes('review-reuse')).length / b5s.length;
  t(`AC5 tickets in its band draw it at its share (${b5share})`, b5share > 0.18 && b5share < 0.32 && b5s.every((p) => ['on', 'off'].includes(p.arms['review-reuse'])), true);
  t('AC5 tickets outside its band draw no arm of it', [...b5m, ...b5u].some((p) => p.arms['review-reuse'] != null || p.set.includes('review-reuse')), false);
  const b5full = admit('b5', 100, { prefix: 'BF', registry: band, inFlight: qualityFull });
  t('AC5 the in-flight cap still applies', b5full.some((p) => p.set.includes('review-reuse')), false);
  // With every band ticket merged, its carriers are past step_after: a lever with no fixed share ramps there.
  admit('b5', 1, { prefix: 'BX', registry: band, merged: keys('BS', 400) });
  t('AC5 a fixed share does not ramp, its carriers merged past step_after', read('b5').events.some((e) => e.kind === 'ramp'), false);
  only('b5r', 'review-reuse');
  admit('b5r', 300, { prefix: 'R' });
  admit('b5r', 1, { prefix: 'RX', merged: keys('R', 300) });
  t('AC5 the same lever with no fixed share ramps there', read('b5r').events.some((e) => e.kind === 'ramp'), true);

  // A lever held for harm draws no ticket on from the hold until Ben answers it, so no ticket admitted
  // after the hold carries its arm and then rolls back off it.
  only('h8', 'codex');
  t('a lever on trial is drawn on before a hold for harm', admit('h8', 40, { prefix: 'HB' }).some((p) => p.set.includes('codex')), true);
  append('h8', { kind: 'needs_you', lever: 'codex', actor: 'levers-evaluate', reason_code: 'held_for_harm', reason: 'held for harm', guardrail: 'ci-reds', state_id: null, at: NOW.toISOString() });
  t('held for harm: no ticket admitted after the hold draws it', admit('h8', 60, { prefix: 'HA' }).some((p) => p.arms.codex != null || p.set.includes('codex')), false);
  append('h8', { kind: 'override', lever: 'codex', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'keep testing codex', at: NOW.toISOString() });
  t('Ben answers the hold, keeping it on trial: it is drawn on again', admit('h8', 60, { prefix: 'HK' }).some((p) => p.set.includes('codex')), true);
  const facH = loadRegistry({ ...ENTRIES, memory: { ...ENTRIES.memory, layer: 'factorial' } });
  only('h8f');
  append('h8f', { kind: 'needs_you', lever: 'memory', actor: 'levers-evaluate', reason_code: 'held_for_harm', reason: 'held for harm', guardrail: 'ci-reds', state_id: null, at: NOW.toISOString() });
  const hold = (slug, lever, stateId = null) => append(slug, { kind: 'needs_you', lever, actor: 'levers-evaluate', reason_code: 'held_for_harm', reason: 'held for harm', guardrail: 'ci-reds', state_id: stateId, at: NOW.toISOString() });
  const LOW = TRIAL[0];
  t(`a low-risk lever on trial (${LOW}) is drawn before a hold for harm`, admit('h8l', 20, { prefix: 'LB' }).some((p) => p.arms[LOW] != null), true);
  hold('h8l', LOW);
  t(`a low-risk lever held for harm draws no arm after the hold`, admit('h8l', 30, { prefix: 'LA' }).some((p) => p.arms[LOW] != null || p.set.includes(LOW)), false);
  byHand('h8a', LOW, 'adopted', daysAgo(1));
  t('an adopted lever in its holdback draws its adopted arm before a hold for harm', admit('h8a', 40, { prefix: 'AB' }).some((p) => p.arms[LOW] === 'adopted'), true);
  hold('h8a', LOW, read('h8a').events.find((e) => e.kind === 'override' && e.lever === LOW).id);
  t('held for harm in its holdback: every ticket after the hold draws the holdback arm', admit('h8a', 40, { prefix: 'AA' }).every((p) => p.arms[LOW] === 'holdback' && !p.set.includes(LOW)), true);
  only('h8q', 'codex');
  byHand('h8q', 'codex', 'adopted', daysAgo(1));
  t('a quality-risk lever adopted in its holdback draws its adopted arm before a hold', admit('h8q', 60, { prefix: 'QB' }).some((p) => p.arms.codex === 'adopted'), true);
  hold('h8q', 'codex', read('h8q').events.filter((e) => e.kind === 'override' && e.lever === 'codex').at(-1).id);
  t('held for harm in its holdback: no quality-risk ticket after the hold carries it', admit('h8q', 60, { prefix: 'QA' }).every((p) => p.arms.codex === 'holdback' && !p.set.includes('codex')), true);
  // Past its holdback, a kept lever is carried with no arm: one held for harm is carried by none.
  byHand('h8p', LOW, 'adopted', daysAgo(40));
  t('a lever adopted past its holdback is carried by every ticket before a hold', admit('h8p', 20, { prefix: 'PB' }).every((p) => p.set.includes(LOW) && p.arms[LOW] == null), true);
  hold('h8p', LOW, read('h8p').events.find((e) => e.kind === 'override' && e.lever === LOW).id);
  t('held for harm past its holdback: no ticket after the hold carries it', admit('h8p', 20, { prefix: 'PA' }).some((p) => p.set.includes(LOW)), false);
  t('and under a freeze neither', admit('h8p', 10, { prefix: 'PF', frozen: true }).some((p) => p.set.includes(LOW)), false);
  only('h8k', 'codex');
  byHand('h8k', 'codex', 'adopted', daysAgo(40));
  t('a quality-risk lever kept past its holdback is carried before a hold', admit('h8k', 20, { prefix: 'KB' }).every((p) => p.set.includes('codex')), true);
  hold('h8k', 'codex', read('h8k').events.filter((e) => e.kind === 'override' && e.lever === 'codex').at(-1).id);
  t('held for harm past its holdback: no quality-risk ticket after the hold carries it', admit('h8k', 20, { prefix: 'KA' }).some((p) => p.set.includes('codex')), false);
  only('h8two', 'codex', 'review-reuse');
  byHand('h8two', 'codex', 'adopted', daysAgo(1));
  byHand('h8two', 'review-reuse', 'adopted', daysAgo(1));
  hold('h8two', 'review-reuse', read('h8two').events.filter((e) => e.kind === 'override' && e.lever === 'review-reuse').at(-1).id);
  t('two kept in holdback, the second held for harm: no ticket carries it', admit('h8two', 60, { prefix: 'TW' }).some((p) => p.set.includes('review-reuse')), false);
  t('a factorial lever held for harm is drawn off for every ticket', admit('h8f', 60, { prefix: 'HF', registry: facH }).every((p) => p.arms.memory === 'off'), true);

  // AC10: a row reading `auto` alone enrols no quality-risk lever; naming trial:<lever> enrols it.
  const { leverStates } = await import('../desk/bin/desk-env.mjs');
  process.env.DESK_CONFIG = AUTO_ONLY;
  t('AC10 read from the config: `auto` alone enrols none', leverStates({}).trial, []);
  const a10 = admit('a10', 100, { prefix: 'A' });
  t('AC10 with `auto` alone no ticket draws or carries a quality-risk arm', a10.some((p) => QUALITY.some((l) => p.arms[l] != null || p.set.includes(l))), false);
  t('AC10 the low-risk levers are still drawn', a10.every((p) => TRIAL.every((l) => ['on', 'off'].includes(p.arms[l]))), true);
  process.env.DESK_CONFIG = config('auto-codex', '`auto` `trial:codex`');
  t('AC10 a row naming trial:codex enrols codex alone', leverStates({}).trial, ['codex']);
  const a10c = admit('a10', 100, { prefix: 'AC' });
  t('AC10 and only codex is drawn', [a10c.some((p) => p.set.includes('codex')), a10c.some((p) => QUALITY.some((l) => l !== 'codex' && p.arms[l] != null))], [true, false]);
  t('AC10 trial: without auto enrols nothing and pins nothing', [leverRow(['trial:codex']).trial, leverRow(['trial:codex']).on, leverRow(['auto trial:nope']).unknown], [[], [], ['nope']]);
  process.env.DESK_CONFIG = AUTO;

  // AC11: a key admitted again keeps the arms it drew, and no second assign event is written.
  const first = assignPin('RA-1', { slug: 'r11', size: 'S', random: seededRandom(1), now: NOW, inFlight: IDLE, values: LOCAL }).pin;
  const again = assignPin('RA-1', { slug: 'r11', size: 'S', random: seededRandom(999), now: NOW, inFlight: IDLE, values: LOCAL }).pin;
  t('AC11 admitted again, a ticket keeps the arms, trial ids and set it drew', [again.arms, again.trial_ids, again.set], [first.arms, first.trial_ids, first.set]);
  t('AC11 and no second assign event is written', read('r11', { kinds: ['assign'] }).events.filter((e) => e.ticket === 'RA-1').length, 1);
  byHand('r11', 'wrappers', 'reverted', daysAgo(0));
  const after = assignPin('RA-1', { slug: 'r11', size: 'S', random: seededRandom(5), now: NOW, inFlight: IDLE, values: LOCAL }).pin;
  t('AC11 a trial it drew under has ended since: it is drawn again', [after.arms.wrappers ?? null, read('r11', { kinds: ['assign'] }).events.filter((e) => e.ticket === 'RA-1').length], [null, 2]);
}

// ---- DS-1550: a valued lever's trial drawn on the arms its row names ---------------------------------
{
  const { trialArms } = await import('../desk/bin/lever-registry.mjs');
  const FM = 'finder-model';
  const IDLE = Array.from({ length: 10 }, () => ({ set: [], arms: {} }));
  const LOCAL = { 'worker-location': 'local' };
  const STATES = rowStates('auto');
  const row = (r) => leverRow([r]);
  const admitArms = (slug, n, arms, { values = LOCAL, prefix = 'S', trial = [FM], runs = null, seed = 46 } = {}) => {
    const random = seededRandom(seed);
    return Array.from({ length: n }, (_, i) => assignPin(`${prefix}-${i + 1}`, { slug, size: 'S', random, now: NOW, inFlight: IDLE, values, states: STATES, trial, arms, runs }));
  };
  t('the row keeps trial:<lever>=<arms> whole, beside other names split on commas', [leverRow(['progress-budget', 'auto', 'trial:finder-model=sonnet']).arms, row('auto,trial:finder-model=sonnet,haiku,memory').arms, row('auto,trial:finder-model=sonnet,haiku,memory').on, row('auto trial:finder-model=sonnet').trial, row('auto,trial:finder-model=sonnet,haiku,memory').unknown],
    [{ [FM]: ['sonnet'] }, { [FM]: ['sonnet', 'haiku'] }, ['memory'], [FM], []]);
  t('without auto a row\'s trial arms are nothing', row('trial:finder-model=sonnet').arms, {});

  // AC1: trial:finder-model=sonnet draws config or sonnet, never haiku, under its own trial id.
  const sub = admitArms('fm-sub', 200, { [FM]: ['sonnet'] });
  const drew = [...new Set(sub.map((r) => r.pin.arms[FM]))].sort();
  t('AC1 a subset trial draws config or sonnet only, and both', drew, ['config', 'sonnet']);
  t('AC1 its trial id names the arms it draws', [...new Set(sub.map((r) => r.pin.trial_ids[FM]))], ['fm-sub/finder-model/initial=sonnet']);
  t('AC1 the pin runs on the value drawn', sub.every((r) => r.pin.values[FM] === r.pin.arms[FM]), true);
  const { trialId, trialIdArms } = await import('../desk/bin/levers-auto.mjs');
  t('AC4 a trial id gives back the arms it names, an endpoint model\'s slash and all, or null for none',
    [trialIdArms(trialId('a__b', 'worker-model', { id: 'e1' }, ['opencode-go/kimi-k3.1-pro'])), trialIdArms(trialId('a__b', FM, { id: 'e1' }, ['sonnet', 'haiku'])), trialIdArms(trialId('a__b', FM, { id: 'e1' }))],
    [['opencode-go/kimi-k3.1-pro'], ['sonnet', 'haiku'], null]);
  // AC2: naming every value draws as today.
  const all = admitArms('fm-all', 200, { [FM]: ['sonnet', 'haiku'] });
  t('AC2 trial:finder-model=sonnet,haiku draws as today, under the trial id it always had', [[...new Set(all.map((r) => r.pin.arms[FM]))].sort(), [...new Set(all.map((r) => r.pin.trial_ids[FM]))]], [['config', 'haiku', 'sonnet'], ['fm-all/finder-model/initial']]);
  // AC3: a value the lever does not have is refused, naming the lever and its values, and it reads off.
  const opus = trialArms({ states: STATES, trial: [FM], arms: { [FM]: ['opus'] } });
  t('AC3 trial:finder-model=opus is refused naming the lever and its values', /^trial:finder-model=opus names opus, not one of finder-model's values \(sonnet, haiku, sonnet-light, beside its baseline config\); finder-model reads as off$/.test(opus.refused[FM] ?? ''), true);
  t('AC3 and the lever reads as off, enrolled in no trial', [opus.states[FM], opus.trial, opus.arms], ['off', [], {}]);
  const refused = admitArms('fm-opus', 20, { [FM]: ['opus'] });
  t('AC3 no ticket draws an arm of it, and the admission warns', [refused.some((r) => r.pin.arms[FM] != null || r.pin.values?.[FM] != null), /finder-model's values/.test(refused[0].warning ?? '')], [false, true]);
  t('AC3 arms named for an on/off lever are refused too', /codex has none, only on and off/.test(trialArms({ arms: { codex: ['on'] } }).refused.codex ?? ''), true);
  t('AC3 naming only the baseline is refused', /no value of finder-model's but its baseline/.test(trialArms({ arms: { [FM]: ['config'] } }).refused[FM] ?? ''), true);
  // AC6: the same form for every valued trialled lever.
  const subsets = { 'worker-model': ['sonnet'], 'rereview-seats': ['narrow'], 'question-handling': ['mixed'], preflight: ['fingerprint'], 'handoff-threshold': ['20'], 'start-text': ['diet'] };
  const each = trialArms({ arms: subsets });
  t('AC6 the form works for every valued trialled lever (start-text has one value beside its baseline, so it draws as today)', [each.refused, each.arms], [{}, { ...subsets, 'start-text': undefined }].map((x) => JSON.parse(JSON.stringify(x))));
  // A low-risk valued lever draws its baseline and the arms named, each equally often in a block.
  const ht = admitArms('ht-sub', 8, { 'handoff-threshold': ['20'] }, { values: { 'worker-location': 'local', ledger: 'off' }, trial: [] });
  t('AC6 trial:handoff-threshold=20 draws config and 20 alone, four each in two blocks', ['config', '20', '30', '45'].map((v) => ht.filter((r) => r.pin.arms['handoff-threshold'] === v).length), [4, 4, 0, 0]);
  t('AC6 under a trial id naming its arm', [...new Set(ht.map((r) => r.pin.trial_ids['handoff-threshold']))], ['ht-sub/handoff-threshold/initial=20']);
  // A changed arm set is a new trial: a key admitted again draws again.
  const first = admitArms('fm-re', 1, { [FM]: ['sonnet'] }, { prefix: 'RE' })[0].pin;
  const again = admitArms('fm-re', 1, {}, { prefix: 'RE', seed: 3 })[0].pin;
  t('a ticket admitted again after its trial\'s arm set changed draws again under the new trial id', [first.trial_ids[FM], again.trial_ids[FM], read('fm-re', { kinds: ['assign'] }).events.length], ['fm-re/finder-model/initial=sonnet', 'fm-re/finder-model/initial', 2]);

  // DS-2064: sonnet-light draws only after a passed replay and Ben's approval, and beside no other review trial.
  {
    const LIGHT = { [FM]: ['sonnet-light'] };
    const at = (min) => new Date(NOW.getTime() - 3_600_000 + min * 60_000).toISOString();
    const replay = (slug, reviewer, passed, min) => append(slug, { kind: 'replay', lever: FM, value: 'sonnet-light', actor: 'ben', reason_code: 'replay_recorded', reason: 'x', reviewer, passed, instructions: 'v1', effort: 'medium', refuter: 'claude-opus-5-6', evidence_file: '/r.json', at: at(min) });
    const approve = (slug, min) => append(slug, { kind: 'approval', lever: FM, value: 'sonnet-light', actor: 'ben', reason_code: 'ben_approved', reason: 'x', at: at(min) });
    const drew = (slug, o = {}) => {
      const pins = admitArms(slug, 60, LIGHT, { prefix: `L${o.trial ? 'T' : ''}`, ...o }).map((r) => r.pin);
      return [pins.some((p) => p.arms[FM] === 'sonnet-light'), read(slug, { kinds: ['assign'] }).events.at(-1).undrawn?.[FM]?.['sonnet-light'] ?? null];
    };
    t('DS-2064 AC3 with no replay it draws no ticket and says why', drew('light-none'), [false, 'sonnet-light is refused (simplicity: no replay is recorded; tests: no replay is recorded)']);
    replay('light-failed', 'tests', false, 1); approve('light-failed', 2);
    t('DS-2064 AC3 nor with a replay that did not pass, approved or not', drew('light-failed'), [false, 'sonnet-light is refused (simplicity: no replay is recorded; tests: its last replay did not pass)']);
    replay('light-unapproved', 'tests', true, 1);
    t('DS-2064 AC3 nor with a passed replay Ben has not approved', drew('light-unapproved'), [false, 'sonnet-light is refused (simplicity: no replay is recorded; tests: Ben has not approved it)']);
    replay('light-ok', 'tests', true, 1); approve('light-ok', 2);
    t('DS-2064 AC3 with both it draws', drew('light-ok'), [true, null]);
    replay('light-beside', 'tests', true, 1); approve('light-beside', 2);
    t('DS-2064 AC7 beside another live review trial it is refused, naming it', drew('light-beside', { trial: [FM, 'rereview-seats'] }), [false, 'sonnet-light is refused (the rereview-seats trial is live, and only one review trial runs at a time)']);
    t('DS-2064 a bare trial still draws sonnet and haiku alone, approved or not', (() => { replay('light-bare', 'tests', true, 1); approve('light-bare', 2); return [...new Set(admitArms('light-bare', 100, {}).map((r) => r.pin.arms[FM]))].sort(); })(), ['config', 'haiku', 'sonnet']);
    let refusedBy = null;
    try { append('light-none', { kind: 'approval', lever: FM, value: 'sonnet-light', actor: 'levers-auto', reason_code: 'ben_approved', reason: 'x' }); } catch (e) { refusedBy = e.message; }
    t('DS-2064 AC3 only Ben approves', refusedBy, "lever-log: an approval is ben's own, not levers-auto's");
  }

  // AC7: a ticket whose review runs in the cloud draws no finder-model arm, and its pin says why.
  const share = { 'worker-location': 'cloud', 'local-share': 25 };
  const away = admitArms('fm-cloud', 1, {}, { values: share, runs: 'cloud', prefix: 'CL' })[0].pin;
  t('AC7 a ticket in the cloud share draws no finder-model arm, its pin saying its review runs in the cloud', [away.arms[FM] ?? null, away.values?.[FM] ?? null, away.drew_none?.[FM]], [null, null, 'review runs in the cloud']);
  const awayWhy = read('fm-cloud', { kinds: ['assign'] }).events.at(-1);
  t('AC7 its assign event keeps the same', awayWhy.drew_none?.[FM], 'review runs in the cloud');
  const cloud = admitArms('fm-allcloud', 1, {}, { values: { 'worker-location': 'cloud' }, prefix: 'AC' })[0].pin;
  t('AC7 so does one in a repo whose workers all run in the cloud', [cloud.arms[FM] ?? null, cloud.drew_none?.[FM]], [null, 'review runs in the cloud']);
  const here = admitArms('fm-cloud', 40, {}, { values: share, runs: 'local', prefix: 'LO' });
  t('AC7 one that runs here draws it, and says nothing of the cloud', [here.some((r) => armOn(REGISTRY[FM], r.pin.arms[FM])), here.some((r) => r.pin.drew_none)], [true, false]);
}

// ---- DS-1551: text-model, a model lever of one start, drawn apart from the exclusive levers --------------
{
  const TM = 'text-model';
  const WM = 'worker-model';
  const IDLE = Array.from({ length: 10 }, () => ({ set: [], arms: {} }));
  const STATES = rowStates('auto');
  const admitTm = (slug, n, { trial = [TM], inFlight = IDLE, values = { 'worker-location': 'local' }, runs = null, registry = REGISTRY, prefix = 'T', seed = 46 } = {}) => {
    const random = seededRandom(seed);
    return Array.from({ length: n }, (_, i) => assignPin(`${prefix}-${i + 1}`, { slug, size: 'S', random, now: NOW, inFlight, values, states: STATES, trial, runs, registry }).pin);
  };
  const on = (p, l) => armOn(REGISTRY[l], p.arms[l]);

  const a = admitTm('tm-1', 200);
  t('AC1 a row enrolling it draws config or sonnet, and both', [...new Set(a.map((p) => p.arms[TM]))].sort(), ['config', 'sonnet']);
  t('AC1 the pin runs on the value drawn, and carries it on sonnet alone', a.every((p) => p.values[TM] === p.arms[TM] && p.set.includes(TM) === (p.arms[TM] === 'sonnet')), true);
  t('AC4 auto alone draws no arm of it', admitTm('tm-2', 100, { trial: [] }).some((p) => p.arms[TM] != null), false);

  const b = admitTm('tm-3', 600, { trial: [TM, WM, 'review-reuse'] });
  t('AC4 a ticket may draw it on beside worker-model, and beside another lever', [WM, 'review-reuse'].map((l) => b.some((p) => on(p, TM) && on(p, l) && p.set.includes(TM) && p.set.includes(l))), [true, true]);
  t('AC4 every ticket draws an arm of it, whichever other lever it carries', b.every((p) => p.arms[TM] != null), true);
  t('AC4 the others stay exclusive of each other', b.some((p) => on(p, WM) && on(p, 'review-reuse')), false);
  // Enrolling it leaves what the other levers draw first as it was.
  t('AC4 a ticket\'s other arms are drawn before it', admitTm('tm-3b', 1, { trial: [TM, WM, 'review-reuse'] })[0].arms[WM], admitTm('tm-3c', 1, { trial: [WM, 'review-reuse'] })[0].arms[WM]);

  const other = loadRegistry({ ...ENTRIES, codex: { ...ENTRIES[TM] } });
  const c = admitTm('tm-4', 600, { trial: [TM, 'codex'], registry: other });
  t('AC4 two model levers on the same start never share a ticket', [c.some((p) => armOn(other[TM], p.arms[TM]) && armOn(other.codex, p.arms.codex)), c.some((p) => armOn(other.codex, p.arms.codex)), c.some((p) => armOn(other[TM], p.arms[TM]))], [false, true, true]);

  const full = Array.from({ length: 10 }, (_, i) => ({ set: [], arms: i < 3 ? { [TM]: 'sonnet' } : {} }));
  t('it counts under the quality-risk cap, as any other', admitTm('tm-5', 100, { trial: [TM, WM], inFlight: full }).some((p) => on(p, TM) || on(p, WM)), false);

  // Kept beside another kept lever, both are carried, and neither makes a pair trial.
  for (const l of [TM, 'codex']) append('tm-6', { kind: 'override', lever: l, to: 'settled', ...(l === TM ? { value: 'sonnet' } : {}), actor: 'ben', reason_code: 'ben_override', reason: 'kept', at: daysAgo(40) });
  const k = admitTm('tm-6', 20, { trial: [] });
  t('AC4 kept beside another kept lever, every ticket carries both, with no pair trial', k.every((p) => p.set.includes(TM) && p.set.includes('codex') && p.values[TM] === 'sonnet' && !Object.keys(p.arms).some((x) => x.includes('+'))), true);

  const share = { 'worker-location': 'cloud', 'local-share': 25 };
  const away = admitTm('tm-7', 1, { values: share, runs: 'cloud' })[0];
  t('AC6 a ticket in the cloud draws no arm of it, its pin saying its Stage 7 runs there', [away.arms[TM] ?? null, away.values?.[TM] ?? null, away.drew_none?.[TM]], [null, null, 'Stage 7 runs in the cloud']);
  t('AC6 so does one in a repo whose workers all run there', admitTm('tm-8', 1, { values: { 'worker-location': 'cloud' } })[0].drew_none?.[TM], 'Stage 7 runs in the cloud');
  t('AC6 one that runs here draws it', admitTm('tm-9', 40, { values: share, runs: 'local' }).some((p) => on(p, TM)), true);
}

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
