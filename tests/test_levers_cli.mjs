// suite: levers cli (levers decide and levers undo: Ben's own call on a lever, and the undo of a lever change)
// layer: L2
// budget: 35 DS-1858 (29 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
// covers: desk/bin/levers.mjs desk/bin/levers-auto.mjs desk/bin/lever-changes.mjs desk/bin/lever-log.mjs desk/bin/levers-trips.mjs
// `levers.mjs` runs as a subprocess on a scratch HOME and desk config root holding two repos; admission
// (assignPin), each lever's state (leverStatesIn) and the needs-you items (the levers view) read the
// lever log it writes through the same readers the pass uses.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('levers-cli-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
const CONFIG = join(T, 'config');
Object.assign(process.env, { HOME: join(T, 'home'), DESK_CONFIG_ROOT: CONFIG, DESK_HOME: join(T, 'deskhome'), DESK_MACHINE: join(T, 'none.md'), GIT_CONFIG_NOSYSTEM: '1' });

const AA = 'sophos-education__ai-agents';
const DS = 'bigbenjoman__desk-skills';
for (const [slug, gh] of [[AA, 'sophos-education/ai-agents'], [DS, 'bigbenjoman/desk-skills']]) {
  mkdirSync(join(CONFIG, 'repos', slug), { recursive: true });
  writeFileSync(join(CONFIG, 'repos', slug, 'config.md'), `# desk config

## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`${gh}\` |
| Default branch | \`main\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | \`auto\` |
`);
}

const { assignPin, exposureOf, leverStatesIn } = await import('../desk/bin/levers-auto.mjs');
const { read, logFile } = await import('../desk/bin/lever-log.mjs');
const { REGISTRY } = await import('../desk/bin/lever-registry.mjs');
const { recordLeverDecision } = await import('../desk/bin/lever-changes.mjs');
const { buildView, autopilotRoot } = await import('../desk/bin/levers-view.mjs');
const { onArm } = await import('../desk/bin/levers-trips.mjs');

const state = (slug) => join(process.env.HOME, '.desk-autopilot', slug);
const decisions = (slug) => (existsSync(join(state(slug), 'decisions.jsonl')) ? readFileSync(join(state(slug), 'decisions.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const raw = (slug) => (existsSync(logFile(slug)) ? readFileSync(logFile(slug), 'utf8') : '');
const events = (slug) => read(slug).events;
const levers = (...args) => spawnSync('node', [join(BIN, 'levers.mjs'), ...args], { encoding: 'utf8' });
const reset = (slug) => rmSync(state(slug), { recursive: true, force: true });
const at = (daysAgo) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
const line = (e) => `${JSON.stringify({ v: 1, repo: AA, ...e })}\n`;
const ev = { eval_id: 'evl_x', evidence_file: 'levers-evidence/evl_x.jsonl' };

// codex paused in ai-agents after two turn-offs: reverted, back on trial, then frozen with its
// needs-you item.
function paused(lever = 'codex') {
  reset(AA);
  mkdirSync(state(AA), { recursive: true });
  writeFileSync(logFile(AA), [
    line({ id: 'e1', at: at(20), kind: 'transition', lever, from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_ci_reds', reason: 'CI reds rose', ...ev }),
    line({ id: 'e2', at: at(15), kind: 'transition', lever, from: 'reverted', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'try again' }),
    line({ id: 'e3', at: at(2), kind: 'transition', lever, from: 'trial', to: 'frozen', actor: 'levers-auto', reason_code: 'frozen_second_revert', reason: 'second revert', ...ev }),
    line({ id: 'e4', at: at(2), kind: 'needs_you', lever, actor: 'levers-auto', reason_code: 'frozen_second_revert', reason: `${lever} is frozen in ai-agents after its second revert`, ...ev }),
  ].join(''));
}
const ALL_AUTO = Object.fromEntries(Object.keys(REGISTRY).map((n) => [n, 'auto']));
const admit = (key, registry = REGISTRY) => assignPin(key, { slug: AA, states: ALL_AUTO, frozen: false, values: { 'worker-location': 'local' }, random: () => 0.1, registry }).pin;
const codexItems = () => buildView({ root: autopilotRoot(), configRoot: CONFIG }).panels.waiting.items.filter((i) => i.kind === 'lever' && i.repo === 'ai-agents' && i.lever === 'codex').length;

// ---- AC1 to AC4: levers decide ai-agents codex off -----------------------------------------------------
paused();
t('AC4 before: needs-you lists the paused lever', codexItems(), 1);
const before = events(AA).length;
const r1 = levers('decide', 'ai-agents', 'codex', 'off');
const o1 = events(AA).slice(before);
const e1 = o1[0] ?? {};
t('AC1 exactly one event is appended', o1.length, 1);
t('AC1 an override by ben to off on codex, reason ben_override', [e1.kind, e1.actor, e1.to, e1.lever, e1.reason_code], ['override', 'ben', 'off', 'codex', 'ben_override']);
t('AC1 it carries a decision id', /^[0-9a-f]{16}$/.test(e1.decision_id ?? ''), true);
const d1 = decisions(AA);
t('AC1 one decisions.jsonl line with that id', [d1.length, d1[0]?.id], [1, e1.decision_id]);
t('AC1 the decision names its lever, so the digest and needs-you leave it to the Levers section', d1[0]?.lever, 'codex');
t('AC2 exits 0', r1.status, 0);
{
  const n = events(AA).length;
  const rL = levers('decide', 'ai-agents', 'ledger', 'trial');
  t('levers decide refuses a trial of the ledger, which is never trialled, and logs nothing (DS-893)', [rL.status !== 0, /ledger is not trialled/.test(rL.stderr), events(AA).length], [true, true, n]);
}
t('AC2 its line', r1.stdout.trim(), `levers decide: override recorded in ai-agents/levers.jsonl (codex → off, actor ben, decision ${e1.decision_id}) · decision logged in decisions.jsonl`);
const s3 = leverStatesIn(events(AA)).codex;
t('AC3 the lever reads overridden off', [s3.state, s3.value], ['overridden', 'off']);
t('AC4 needs-you no longer lists it', codexItems(), 0);
// codex, paused, is out of the set with no arm before the call too, so the pin is shown on wrappers,
// a lever on trial: it draws an arm, and once set off by levers decide it is out of the set with no arm.
t('AC3 wrappers on trial draws an arm before the call', Object.hasOwn(admit('AA-2').arms, 'wrappers'), true);
levers('decide', 'ai-agents', 'wrappers', 'off');
const p3w = admit('AA-3');
t('AC3 set off by levers decide, wrappers is pinned off on the next ticket, with no arm', [p3w.set.includes('wrappers'), Object.hasOwn(p3w.arms, 'wrappers'), leverStatesIn(events(AA)).wrappers.state], [false, false, 'overridden']);
levers('undo', 'ai-agents', 'wrappers');

// ---- AC11: undo Ben's own call ------------------------------------------------------------------------
const r11 = levers('undo', 'ai-agents', 'codex');
const o11 = events(AA).filter((e) => e.kind === 'override').at(-1);
t('AC11 exits 0', r11.status, 0);
t('AC11 an override naming the undone decision puts codex back to paused (frozen)', [o11.actor, o11.to, o11.undoes], ['ben', 'frozen', e1.decision_id]);
t('AC11 the lever reads frozen again', leverStatesIn(events(AA)).codex.state, 'frozen');
t('AC11 its needs-you item is listed again', codexItems(), 1);
t('AC11 it prints the lever, the repo and the state it is back in', r11.stdout.trim(), `Put codex back to frozen in ai-agents, undoing your decision ${e1.decision_id}. Its needs-you item is listed again.`);
t('AC11 the undo is logged with its own id', decisions(AA).at(-1).id, o11.decision_id);

// Undo back to a plain state is that state, not a call by hand: codex, on its initial trial before
// Ben's call, reads on that trial again, unpinned, as it did.
reset(AA);
const rOff = levers('decide', 'ai-agents', 'codex', 'off');
t('undo to a plain state: the call pins codex off', [rOff.status, leverStatesIn(events(AA)).codex.state], [0, 'overridden']);
const rBack = levers('undo', 'ai-agents', 'codex');
const oBack = events(AA).at(-1);
t('undo to a plain state: the override goes back to its initial trial with no value, and the lever reads that trial as it did', [rBack.status, oBack.to, Object.hasOwn(oBack, 'value'), leverStatesIn(events(AA)).codex], [0, 'trial', false, { state: 'trial', at: null, id: null }]);

// DS-1633: an effort override from when it had two arms (written raw, as the log refuses one now), by
// levers decide (`to: off, value: off`) or by the digest (`to: overridden, value: off`), then a value set
// with levers decide: levers undo restores the legacy override, read back as the same arm.
for (const [label, e] of [['levers decide', { to: 'off', value: 'off' }], ['the digest', { to: 'overridden', value: 'off' }]]) {
  reset(AA);
  mkdirSync(state(AA), { recursive: true });
  writeFileSync(logFile(AA), line({ id: 'ef1', at: at(5), kind: 'override', lever: 'effort', actor: 'ben', reason_code: 'ben_override', reason: 'legacy', ...e }));
  const was = leverStatesIn(events(AA)).effort;
  const rSet = levers('decide', 'ai-agents', 'effort', 'low');
  const rUndo = levers('undo', 'ai-agents', 'effort');
  const back = leverStatesIn(events(AA)).effort;
  t(`DS-1633 a legacy effort off override by ${label}: read as legacy off, and levers undo after a value restores it`,
    [was.legacy, rSet.status, rUndo.status, rUndo.stderr.trim(), back.state, back.legacy ?? null, back.value ?? null, back.id], ['off', 0, 0, '', 'overridden', 'off', null, 'ef1']);
  t(`DS-1633 so, after that undo (${label}), an S ticket runs with effort off`, admit('AA-EF1').set.includes('effort'), false);
}

// Undo back to a trial keeps the trial: the next ticket draws under the trial id it had before the call.
reset(AA);
const tidBefore = admit('AA-20').trial_ids.wrappers;
levers('decide', 'ai-agents', 'wrappers', 'off');
levers('undo', 'ai-agents', 'wrappers');
t('undo back to trial: the next ticket draws under the same trial id', [leverStatesIn(events(AA)).wrappers.state, admit('AA-21').trial_ids.wrappers], ['trial', tidBefore]);

// Undo back to an adopt keeps its holdback start.
reset(AA);
mkdirSync(state(AA), { recursive: true });
const adAt = at(3);
writeFileSync(logFile(AA), line({ id: 'ad1', at: adAt, kind: 'transition', lever: 'wrappers', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'every adopt condition held', ...ev }));
levers('decide', 'ai-agents', 'wrappers', 'off');
levers('undo', 'ai-agents', 'wrappers');
const sAd = leverStatesIn(events(AA)).wrappers;
t('undo back to adopted: the holdback runs from the adopt, not the undo', [sAd.state, sAd.at, sAd.id], ['adopted', adAt, 'ad1']);
const pinnedBefore = { levers: { set: ['wrappers'], arms: {}, at: at(2) } };
t('undo back to adopted: a ticket pinned on before the call still counts toward its trips', onArm(pinnedBefore, 'wrappers', sAd, AA, events(AA)), true);

// Undo back to a kept quality-risk lever keeps its pair trial, and the pair's recorded verdict with it.
{
  const { pairTrial, qualityTrials } = await import('../desk/bin/levers-auto.mjs');
  reset(AA);
  mkdirSync(state(AA), { recursive: true });
  writeFileSync(logFile(AA), [
    line({ id: 'kc', at: at(10), kind: 'transition', lever: 'codex', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'every adopt condition held', ...ev }),
    line({ id: 'kr', at: at(9), kind: 'transition', lever: 'review-reuse', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'every adopt condition held', ...ev }),
  ].join(''));
  const pair = () => pairTrial({ slug: AA, events: events(AA), states: ALL_AUTO, values: null });
  const p0 = pair();
  writeFileSync(logFile(AA), raw(AA) + line({ id: 'pv', at: at(5), kind: 'pair', trial_id: p0.id, from: 'trial', to: 'reverted', actor: 'levers-audit', reason_code: 'audit_p0', reason: 'a blind audit found a P0' }));
  t('kept pair: the audit reverted the pair', pair().state, 'reverted');
  levers('decide', 'ai-agents', 'codex', 'off');
  levers('undo', 'ai-agents', 'codex');
  const p1 = pair();
  t('undo back to a kept pair: the pair keeps its trial id and its reverted verdict, so no ticket draws it again', [leverStatesIn(events(AA)).codex.state, p1.id, p1.state, qualityTrials({ slug: AA, events: events(AA), states: ALL_AUTO, values: null }).some((q) => q.key === p1.key)], ['adopted', p0.id, 'reverted', false]);

  // A blind audit P0 on the pair's on arm recorded while codex was off: the undo that restores the pair
  // trial reverts it at once, before any ticket can be drawn into it again.
  const { auditFile } = await import('../desk/bin/levers-audit.mjs');
  writeFileSync(logFile(AA), raw(AA).split('\n').filter((l) => l && JSON.parse(l).kind !== 'pair' && !JSON.parse(l).decision_id).map((l) => `${l}\n`).join(''));
  t('a fresh kept pair is on trial', pair().state, 'trial');
  levers('decide', 'ai-agents', 'codex', 'off');
  // Audits of trial `id`: each [ticket, arm, P0s].
  const audited = (id, list) => writeFileSync(auditFile(AA), list.map(([ticket, arm, p0], i) => `${JSON.stringify({ v: 1, at: at(0), repo: AA, ticket, pr: i + 1, merge_commit: 'a'.repeat(40), lever: 'codex', arm, trial_id: id, p0, p1: 0, p2: 0 })}\n`).join(''));
  const TWO_UP = [['AA-5', 'off', 0], ['AA-6', 'off', 0], ['AA-8', 'on', 1], ['AA-9', 'on', 1]];
  audited(p0.id, TWO_UP);
  const rP = levers('undo', 'ai-agents', 'codex');
  t('undo back to a pair with a P0 recorded while it was off: the pair trial is reverted in the same call, and it says so', [rP.status, pair().id, pair().state, / so that trial is reverted now\.$/.test(rP.stdout.trim())], [0, p0.id, 'reverted', true]);

  // One P0 recorded while the lever was off, under the margin: the undo restores the trial at its first
  // share, with one item naming the bug, and a second undo of a later call adds nothing for the same P0.
  reset(AA);
  const tid = `${AA}/codex/initial`;
  levers('decide', 'ai-agents', 'codex', 'off');
  audited(tid, [['AA-5', 'off', 0], ['AA-8', 'on', 1]]);
  const rH = levers('undo', 'ai-agents', 'codex');
  const held = () => events(AA).filter((e) => e.reason_code === 'audit_p0_held');
  t('DS-2067 AC5 undo back to a trial one P0 up: it is on trial at its first share, one item names the P0, and it says so',
    [rH.status, leverStatesIn(events(AA)).codex.state, held().map((e) => [e.kind, e.to ?? null, e.ticket]), / so that trial is at its smallest share now\.$/.test(rH.stdout.trim())],
    [0, 'trial', [['ramp', 0.1, 'AA-8'], ['needs_you', null, 'AA-8']], true]);
  levers('decide', 'ai-agents', 'codex', 'off');
  levers('undo', 'ai-agents', 'codex');
  t('DS-2067 AC5 undone again, the item is listed once more and no second one is raised', [held().filter((e) => e.kind === 'ramp').length, held().filter((e) => e.kind === 'needs_you' && !e.relisted_from).length, buildView({ root: autopilotRoot(), configRoot: CONFIG }).panels.waiting.items.filter((x) => x.lever === 'codex' && x.reason_code === 'audit_p0_held').length], [1, 1, 1]);

  // The same for a lever on trial alone: the undo that restores its trial trips it in the same write.
  reset(AA);
  levers('decide', 'ai-agents', 'codex', 'off');
  audited(tid, TWO_UP);
  const rT = levers('undo', 'ai-agents', 'codex');
  const tripped = events(AA).filter((e) => e.kind === 'trip');
  t('undo back to a trial with a P0 recorded while it was off: the trial is tripped in the same call, and the trip is logged', [rT.status, leverStatesIn(events(AA)).codex.state, tripped.map((e) => [e.from, e.to, e.trip]), decisions(AA).some((d) => d.lever_event != null && d.lever_event === tripped[0]?.id)], [0, 'reverted', [['trial', 'reverted', 'audit-p0']], true]);
  // That undo, its decision line lost: a re-run looks past the trip its replay wrote, and finishes it.
  const nT = events(AA).length;
  const undoT = events(AA).filter((e) => e.kind === 'override').at(-1).decision_id;
  writeFileSync(join(state(AA), 'decisions.jsonl'), `${JSON.stringify(decisions(AA)[0])}\n`);
  const rTRe = levers('undo', 'ai-agents', 'codex');
  t('an undo re-run after a lost decision line, with a replayed trip in its write, finishes it and logs the trip', [rTRe.status, events(AA).length, decisions(AA).some((d) => d.id === undoT), decisions(AA).some((d) => d.lever_event === tripped[0]?.id), leverStatesIn(events(AA)).codex.state], [0, nT, true, true, 'reverted']);
  // An undo whose decision line was lost, with a trip a pass wrote after it: a re-run still finishes it.
  reset(AA);
  levers('decide', 'ai-agents', 'codex', 'off');
  levers('undo', 'ai-agents', 'codex');
  const undoP = events(AA).filter((e) => e.kind === 'override').at(-1).decision_id;
  writeFileSync(join(state(AA), 'decisions.jsonl'), `${JSON.stringify(decisions(AA)[0])}\n`);
  writeFileSync(logFile(AA), raw(AA) + line({ id: 'tp', at: new Date(Date.now() + 1000).toISOString(), kind: 'trip', lever: 'codex', from: 'trial', to: 'reverted', actor: 'trip', reason_code: 'post_merge_revert', reason: 'reverted', trip: 'post-merge-revert', ticket: 'AA-7', evidence_file: 'post-merge.jsonl', evidence_line: 1 }));
  const nP = events(AA).length;
  const rPRe = levers('undo', 'ai-agents', 'codex');
  t('an undo re-run after a lost decision line, with a pass trip after it, finishes it and writes nothing', [rPRe.status, events(AA).length, decisions(AA).some((d) => d.id === undoP), leverStatesIn(events(AA)).codex.state], [0, nP, true, 'reverted']);
  // The same lost line, then desk adopts the lever: the re-run undoes the adopt, the latest change.
  writeFileSync(logFile(AA), raw(AA) + line({ id: 'ra', at: new Date(Date.now() + 2000).toISOString(), kind: 'transition', lever: 'codex', from: 'reverted', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'every adopt condition held', ...ev }));
  writeFileSync(join(state(AA), 'decisions.jsonl'), `${JSON.stringify(decisions(AA)[0])}\n`);
  const rAd = levers('undo', 'ai-agents', 'codex');
  const oAd = events(AA).at(-1);
  t('an undo re-run with desk\'s adopt after a lost decision line turns the adopt off', [rAd.status, oAd.kind, oAd.undoes_event, leverStatesIn(events(AA)).codex.state, rAd.stdout.trim()], [0, 'override', 'ra', 'overridden', 'Turned off codex in ai-agents. It stays off until you set it back.']);
  t('a trial with no such P0 is restored as it was', (() => { reset(AA); levers('decide', 'ai-agents', 'codex', 'off'); levers('undo', 'ai-agents', 'codex'); return [leverStatesIn(events(AA)).codex.state, events(AA).some((e) => e.kind === 'trip')]; })(), ['trial', false]);
}

// A run that wrote its override but stopped before its decision line is finished by running it again.
reset(AA);
levers('decide', 'ai-agents', 'wrappers', 'off');
const n1 = events(AA).length;
rmSync(join(state(AA), 'decisions.jsonl'));
const rRe = levers('decide', 'ai-agents', 'wrappers', 'off');
t('a decide re-run after a lost decision line writes no second override and logs the first', [rRe.status, events(AA).length, decisions(AA).map((d) => d.id)], [0, n1, [events(AA).at(-1).decision_id]]);
levers('undo', 'ai-agents', 'wrappers');
const n2 = events(AA).length;
const undoId = events(AA).filter((e) => e.kind === 'override').at(-1).decision_id;
writeFileSync(join(state(AA), 'decisions.jsonl'), `${JSON.stringify(decisions(AA)[0])}\n`);
const rReU = levers('undo', 'ai-agents', 'wrappers');
t('an undo re-run after a lost decision line finishes it, and does not undo the undo', [rReU.status, events(AA).length, decisions(AA).at(-1).id, leverStatesIn(events(AA)).wrappers.state], [0, n2, undoId, 'trial']);

// ---- AC5: trial, on a quality-risk lever and a low-risk one ----------------------------------------------
paused();
const r5c = levers('decide', 'ai-agents', 'codex', 'trial');
const e5c = events(AA).at(-1);
t('AC5 codex: exits 0, and the override records to trial', [r5c.status, e5c.kind, e5c.to, e5c.lever], [0, 'override', 'trial', 'codex']);
const p5c = admit('AA-4');
t('AC5 codex: the next ticket admitted is assigned a codex arm under the new trial, as any lever on trial is', [['on', 'off'].includes(p5c.arms.codex), p5c.trial_ids.codex], [true, `${AA}/codex/${e5c.id}`]);
paused('wrappers');
const r5 = levers('decide', 'ai-agents', 'wrappers', 'trial');
const e5 = events(AA).at(-1);
t('AC5 exits 0, and the override records to trial', [r5.status, e5.kind, e5.to, e5.lever], [0, 'override', 'trial', 'wrappers']);
t('AC5 the lever reads on trial', leverStatesIn(events(AA)).wrappers.state, 'trial');
const p5 = admit('AA-5');
t('AC5 the next ticket admitted draws a wrappers arm under the new trial', [['on', 'off'].includes(p5.arms.wrappers), p5.trial_ids.wrappers], [true, `${AA}/wrappers/${e5.id}`]);

// ---- DS-1329: trial --share starts a quality-risk trial at a step of its ramp ----------------------------
paused();
const rS = levers('decide', 'ai-agents', 'codex', 'trial', '--share', '50%');
const [oS, rampS] = events(AA).slice(-2);
const tidS = `${AA}/codex/${oS.id}`;
t('DS-1329 --share 50%: exits 0, an override to trial then one ramp by ben to 0.5 for the new trial id', [rS.status, oS.kind, oS.to, rampS.kind, rampS.lever, rampS.actor, rampS.to, rampS.trial_id], [0, 'override', 'trial', 'ramp', 'codex', 'ben', 0.5, tidS]);
t('DS-1329 the trial reads at 0.5, the ramp\'s last step, and the next ticket draws under that trial', [exposureOf(events(AA), { key: 'codex', id: tidS }, REGISTRY.codex.ramp).share, exposureOf(events(AA), { key: 'codex', id: tidS }, REGISTRY.codex.ramp).step, admit('AA-30').trial_ids.codex], [0.5, 2, tidS]);
t('DS-1329 its decision line names the share', [decisions(AA).at(-1).id, decisions(AA).at(-1).share], [oS.decision_id, 0.5]);
paused();
levers('decide', 'ai-agents', 'codex', 'trial', '--share=0.25');
t('DS-1329 --share=0.25 is read the same way', events(AA).at(-1).to, 0.25);
paused();
const sS = [raw(AA), decisions(AA).length];
const refusedS = [['wrappers', 'trial', '--share', '0.5'], ['codex', 'off', '--share', '0.5'], ['codex', 'trial', '--share', '0.4'], ['codex', 'trial', '--share']].map((a) => levers('decide', 'ai-agents', ...a).status);
t('DS-1329 a low-risk lever, a choice other than trial, a share off the ramp, or no value exits 2 and writes nothing', [refusedS, raw(AA), decisions(AA).length], [[2, 2, 2, 2], ...sS]);

// ---- AC6 to AC8: refusals that write nothing --------------------------------------------------------------
paused();
const snap = () => [raw(AA), decisions(AA).length];
const s0 = snap();
const r6 = levers('decide', 'ai-agents', 'nosuch', 'off');
t('AC6 an undeclared lever exits 2 and writes nothing', [r6.status, snap()], [2, s0]);
t('AC6 it names the declared levers', r6.stderr.includes(`declared: ${Object.keys(REGISTRY).join(', ')}`), true);
const r7 = levers('decide', 'nosuch', 'codex', 'off');
t('AC7 an unconfigured repo exits 2 and writes nothing', [r7.status, snap()], [2, s0]);
t('AC7 it names the configured repos', r7.stderr.includes(`configured: desk-skills (${DS}), ai-agents (${AA})`), true);
const r8 = levers('decide', 'ai-agents', 'codex', 'maybe');
t('AC8 another choice exits 2 and writes nothing', [r8.status, snap()], [2, s0]);
t('AC8 it names the two choices', r8.stderr.includes('off or trial'), true);

// ---- AC9: the name desk-q shows, or the slug ---------------------------------------------------------------
const strip = ({ v, id, at: _at, decision_id: _d, reason, ...rest }) => rest;
const stripD = ({ id, at: _at, ...rest }) => rest;
paused();
levers('decide', 'ai-agents', 'codex', 'off');
const byName = [logFile(AA), strip(events(AA).at(-1)), stripD(decisions(AA).at(-1))];
paused();
levers('decide', AA, 'codex', 'off');
const bySlug = [logFile(AA), strip(events(AA).at(-1)), stripD(decisions(AA).at(-1))];
t('AC9 the name and the slug append the same events to the same files', bySlug, byName);

// ---- AC10: undo desk's own adopt -----------------------------------------------------------------------------
reset(DS);
mkdirSync(state(DS), { recursive: true });
const adopt = { v: 1, id: 'a1', at: at(3), repo: DS, kind: 'transition', lever: 'wrappers', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'every adopt condition held', ...ev };
writeFileSync(logFile(DS), `${JSON.stringify(adopt)}\n`);
const [adoptCall] = recordLeverDecision([adopt], { slug: DS, state: state(DS) });
const r10 = levers('undo', 'desk-skills', 'wrappers');
const e10 = events(DS).at(-1);
t('AC10 exits 0', r10.status, 0);
t('AC10 an override by ben turns wrappers off, reason ben_override, with a decision id', [e10.kind, e10.actor, e10.to, e10.lever, e10.reason_code, /^[0-9a-f]{16}$/.test(e10.decision_id ?? '')], ['override', 'ben', 'off', 'wrappers', 'ben_override', true]);
const d10 = decisions(DS).at(-1);
t('AC10 one decisions.jsonl line with that id, overriding desk\'s adopt call', [d10.id, d10.override_of], [e10.decision_id, adoptCall.id]);
t('AC10 the lever reads overridden off', [leverStatesIn(events(DS)).wrappers.state, leverStatesIn(events(DS)).wrappers.value], ['overridden', 'off']);
t('AC10 its line', r10.stdout.trim(), 'Turned off wrappers in desk-skills. It stays off until you set it back.');

// ---- AC12: nothing to undo -----------------------------------------------------------------------------------
reset(DS);
const r12 = levers('undo', 'desk-skills', 'wrappers');
t('AC12 exits 0 and writes nothing', [r12.status, raw(DS), decisions(DS).length], [0, '', 0]);
t('AC12 its line', r12.stdout.trim(), "wrappers has never been adopted in desk-skills, so there's nothing to undo.");

// Undoing a settled adopt overrides the adopt call desk logged against the adopt, as undoing the adopt does.
reset(DS);
mkdirSync(state(DS), { recursive: true });
const settle = { ...adopt, id: 'a2', at: at(1), from: 'adopted', to: 'settled', reason_code: 'holdback_ended', reason: 'holdback ended' };
writeFileSync(logFile(DS), [adopt, settle].map((e) => `${JSON.stringify(e)}\n`).join(''));
const [settledCall] = recordLeverDecision([adopt], { slug: DS, state: state(DS) });
const rSet = levers('undo', 'desk-skills', 'wrappers');
t('undo of a settled adopt overrides the adopt call', [rSet.status, decisions(DS).at(-1).override_of], [0, settledCall.id]);

// A lever the repo's Phase 0 levers row does not leave to auto is refused, writing nothing: admission
// never reads the lever log for it.
const ROW = 'acme__pinned';
mkdirSync(join(CONFIG, 'repos', ROW), { recursive: true });
writeFileSync(join(CONFIG, 'repos', ROW, 'config.md'), '# desk config\n\n## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/pinned` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `auto wrappers` |\n');
const rPin = levers('decide', 'pinned', 'wrappers', 'off');
t('a lever the row names is refused, exit 2, writing nothing', [rPin.status, raw(ROW), rPin.stderr.includes('named in pinned\'s Phase 0 levers row')], [2, '', true]);
writeFileSync(join(CONFIG, 'repos', ROW, 'config.md'), '# desk config\n\n## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/pinned` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `none` |\n');
const rNone = levers('undo', 'pinned', 'wrappers');
t('a repo whose row is not auto is refused, exit 2, writing nothing', [rNone.status, raw(ROW), rNone.stderr.includes('is not auto')], [2, '', true]);
rmSync(join(CONFIG, 'repos', ROW), { recursive: true, force: true });

const ru = levers('decide', 'ai-agents', 'codex');
t('usage: a missing choice exits 2', ru.status, 2);

// Ben's call on an ended pair trial, `levers decide <repo> <a+b> off|trial`.
{
  const { pairTrial } = await import('../desk/bin/levers-auto.mjs');
  const pt = (slug) => pairTrial({ slug, events: events(slug), states: ALL_AUTO, values: null });
  const KEY = 'codex+review-reuse';
  const ended = (gest) => {
    reset(DS);
    mkdirSync(state(DS), { recursive: true });
    writeFileSync(logFile(DS), [
      { id: 'k1', at: at(60), kind: 'override', lever: 'codex', from: 'trial', to: 'adopted', actor: 'ben', reason_code: 'ben_override', reason: 'kept' },
      { id: 'k2', at: at(40), kind: 'override', lever: 'review-reuse', from: 'trial', to: 'settled', actor: 'ben', reason_code: 'ben_override', reason: 'kept' },
    ].map((e) => `${JSON.stringify({ v: 1, repo: DS, ...e })}\n`).join(''));
    const p = pt(DS);
    writeFileSync(logFile(DS), `${readFileSync(logFile(DS), 'utf8')}${JSON.stringify({ v: 1, repo: DS, id: 'p1', at: at(3), kind: 'pair', levers: p.levers, pair: KEY, trial_id: p.id, from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_review_p0_p1', reason: 'worse', ...ev,
      guardrails: [{ name: 'review-p0-p1', est: gest, p_worse: 0.97, status: 'breached' }] })}\n`);
    writeFileSync(logFile(DS), `${readFileSync(logFile(DS), 'utf8')}${JSON.stringify({ v: 1, repo: DS, id: 'n1', at: at(2), kind: 'needs_you', pair: KEY, levers: p.levers, trial_id: p.id, actor: 'levers-auto', reason_code: 'pair_revert_no_figure', revert_id: 'p1', reason: 'Leave the pair ended, or test it again?', ...ev })}\n`);
    return p;
  };
  const pairItems = () => buildView({ root: autopilotRoot(), configRoot: CONFIG }).panels.waiting.items.filter((i) => i.kind === 'lever' && i.pair === KEY);
  const p0 = ended(null);
  t('DS-1084 the pair item is listed with both choices and their commands', pairItems().map((i) => i.choices.map((c) => c.command)), [[`levers decide desk-skills ${KEY} off`, `levers decide desk-skills ${KEY} trial`]]);
  const r = levers('decide', 'desk-skills', KEY, 'trial');
  const e = events(DS).at(-1);
  t('DS-1084 AC2 levers decide <repo> <pair> trial writes one ben pair event to trial naming the trial it restarts', [r.status, e.kind, e.actor, e.to, e.restarts, e.pair], [0, 'pair', 'ben', 'trial', p0.id, KEY]);
  t('DS-1084 AC2 the pair trial runs again under a new trial id', [pt(DS).state, pt(DS).id], ['trial', `${p0.id}/${e.id}`]);
  t('DS-1084 its decision line is logged', [decisions(DS).at(-1).id, decisions(DS).at(-1).chose, decisions(DS).at(-1).lever], [e.decision_id, 'trial', KEY]);
  t('DS-1084 and the needs-you item is spent', pairItems().length, 0);
  const rAgain = levers('decide', 'desk-skills', KEY, 'trial');
  t('DS-1084 a pair already on trial is refused, exit 2, writing nothing', [rAgain.status, /is trial, not ended/.test(rAgain.stderr), events(DS).at(-1).id], [2, true, e.id]);

  const p1 = ended(null);
  const rOff = levers('decide', 'desk-skills', KEY, 'off');
  const eo = events(DS).at(-1);
  t('DS-1084 off leaves it ended, keeping its trial id, and spends the item', [rOff.status, eo.to, eo.trial_id, pt(DS).state, pt(DS).id, pairItems().length], [0, 'reverted', p1.id, 'reverted', p1.id, 0]);
  const rBad = levers('decide', 'desk-skills', 'review-reuse+codex', 'trial');
  t('DS-1084 a pair key not in sorted order is refused, exit 2', [rBad.status, rBad.stderr.includes(KEY)], [2, true]);
  const rWrong = levers('decide', 'desk-skills', 'codex+wrappers', 'trial');
  t('DS-1084 a pair the repo is not running is refused, exit 2', [rWrong.status, /not running a pair trial of codex with wrappers/.test(rWrong.stderr)], [2, true]);

  // A lever turned off moves the pair off the ended trial: its item is hidden, not spent, so the undo that
  // puts the pair back under the same id lists it again.
  const p2 = ended(null);
  levers('decide', 'desk-skills', 'codex', 'off');
  t('DS-1084 a pair lever turned off hides the pair item', [pt(DS)?.id ?? null, pairItems().length], [null, 0]);
  levers('undo', 'desk-skills', 'codex');
  t('DS-1084 undone, the pair is back under the same id, still ended, and its item is listed again', [pt(DS).id, pt(DS).state, pairItems().length], [p2.id, 'reverted', 1]);

  // Another lever kept ahead of one moves the repo's pair to a new one: the old pair's item, which levers
  // decide would refuse, is hidden.
  const OLD = 'effort+review-reuse';
  reset(DS);
  mkdirSync(state(DS), { recursive: true });
  writeFileSync(logFile(DS), [
    { id: 'k1', at: at(60), kind: 'override', lever: 'review-reuse', from: 'trial', to: 'adopted', actor: 'ben', reason_code: 'ben_override', reason: 'kept' },
    { id: 'k2', at: at(40), kind: 'override', lever: 'effort', from: 'trial', to: 'adopted', actor: 'ben', reason_code: 'ben_override', reason: 'kept' },
  ].map((e) => `${JSON.stringify({ v: 1, repo: DS, ...e })}\n`).join(''));
  const po = pt(DS);
  writeFileSync(logFile(DS), `${readFileSync(logFile(DS), 'utf8')}${[
    { id: 'p1', at: at(3), kind: 'pair', levers: po.levers, pair: OLD, trial_id: po.id, from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_review_p0_p1', reason: 'worse', ...ev, guardrails: [{ name: 'review-p0-p1', est: null, p_worse: 0.97, status: 'breached' }] },
    { id: 'n1', at: at(2), kind: 'needs_you', pair: OLD, levers: po.levers, trial_id: po.id, actor: 'levers-auto', reason_code: 'pair_revert_no_figure', revert_id: 'p1', reason: 'Leave the pair ended, or test it again?', ...ev },
  ].map((e) => `${JSON.stringify({ v: 1, repo: DS, ...e })}\n`).join('')}`);
  const oldItems = () => buildView({ root: autopilotRoot(), configRoot: CONFIG }).panels.waiting.items.filter((i) => i.kind === 'lever' && i.pair === OLD);
  t('DS-1084 the old pair\'s item is listed while it is the repo\'s pair', [po.key, oldItems().length], [OLD, 1]);
  writeFileSync(logFile(DS), `${readFileSync(logFile(DS), 'utf8')}${JSON.stringify({ v: 1, repo: DS, id: 'k3', at: at(1), kind: 'override', lever: 'codex', from: 'trial', to: 'adopted', actor: 'ben', reason_code: 'ben_override', reason: 'kept' })}\n`);
  t('DS-1084 once codex is kept ahead of effort, the pair is codex with review-reuse and the old item is hidden', [pt(DS).key, oldItems().length], [KEY, 0]);
  reset(DS);
}

// A lever with more than two arms: on its arm on any value but the baseline, and counted per value.
{
  const { ENTRIES, loadRegistry } = await import('../desk/bin/lever-registry.mjs');
  const { summaryLine } = await import('../desk/bin/lever-changes.mjs');
  const VR = loadRegistry({ ...ENTRIES, wrappers: { ...ENTRIES.wrappers, values: ['one-at-a-time', 'batched', 'mixed'], baseline: 'one-at-a-time' } });
  const trial = { state: 'trial', at: null, id: null };
  const tid = `${DS}/wrappers/initial`;
  const pinOn = (arm) => ({ key: 'V-1', levers: { set: [], arms: { wrappers: arm }, trial_ids: { wrappers: tid }, at: at(1) } });
  t('valued: a ticket on a value other than the baseline is on the lever\'s arm', ['batched', 'mixed', 'one-at-a-time', 'on'].map((a) => onArm(pinOn(a), 'wrappers', trial, DS, [], VR)), [true, true, false, false]);
  const assigns = ['batched', 'batched', 'mixed', 'one-at-a-time', 'one-at-a-time'].map((a, i) => ({ kind: 'assign', ticket: `V-${i}`, arms: { wrappers: a }, trial_ids: { wrappers: tid } }));
  const sl = summaryLine({ slug: DS, states: { wrappers: 'auto' }, events: assigns, registry: VR });
  t('valued: the summary line counts its smallest value', sl, 'levers: wrappers trial 1/30');
  const kept = [{ kind: 'transition', lever: 'wrappers', from: 'trial', to: 'settled', value: 'batched', at: at(60), id: 'e1', actor: 'levers-auto', reason_code: 'holdback_ended', reason: 'x' }];
  t('valued: a kept lever shows its value', summaryLine({ slug: DS, states: { wrappers: 'auto' }, events: kept, registry: VR }), 'levers: wrappers settled batched');

  // Decisions and overrides take the lever's values, never on or off.
  const { leverDecision, overrideEvent } = await import('../desk/bin/lever-changes.mjs');
  const { decide: decideBy, undo: undoBy } = await import('../desk/bin/levers.mjs');
  const adoptV = { id: 'av1', repo: DS, at: at(5), kind: 'transition', lever: 'wrappers', from: 'trial', to: 'adopted', value: 'batched', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'every adopt condition held', ...ev };
  const dAdopt = leverDecision(adoptV, { slug: DS, registry: VR });
  t('valued: an adopt is logged as the value chosen, the baseline and the other values the choices', [dAdopt.chose, dAdopt.options], ['batched', ['batched', 'one-at-a-time', 'mixed']]);
  t('valued: a revert is logged as the baseline', leverDecision({ ...adoptV, to: 'reverted', value: undefined }, { slug: DS, registry: VR }).chose, 'one-at-a-time');
  t('valued: an override to on or off is refused, naming its values', /more than two arms.*\(one-at-a-time, batched, mixed\), not "off"/.test(overrideEvent(dAdopt, 'off', [], { registry: VR }).why), true);
  const ov = overrideEvent(dAdopt, 'mixed', [adoptV], { registry: VR }).event;
  t('valued: an override to a value sets it', [ov.to, ov.value], ['overridden', 'mixed']);
  let refusedOff = '';
  try { decideBy({ repo: 'desk-skills', lever: 'wrappers', choice: 'off', configRoot: CONFIG, registry: VR }); } catch (e) { refusedOff = e.message; }
  t('valued: levers decide refuses off for it', /one of its values or trial \(one-at-a-time, batched, mixed, trial\), not "off"/.test(refusedOff), true);
  // Adopted on a value, set to another by hand, then undone: back to adopted on its value.
  reset(DS);
  mkdirSync(state(DS), { recursive: true });
  writeFileSync(logFile(DS), `${JSON.stringify({ v: 1, ...adoptV })}\n`);
  const dv = decideBy({ repo: 'desk-skills', lever: 'wrappers', choice: 'mixed', configRoot: CONFIG, registry: VR });
  t('valued: levers decide sets the value, logging it with the values as the choices', [dv.event.to, dv.event.value, dv.entry.chose, dv.entry.options], ['overridden', 'mixed', 'mixed', ['mixed', 'one-at-a-time', 'batched', 'trial']]);
  t('valued: set to a value, it reads overridden to it', leverStatesIn(events(DS), VR).wrappers, { state: 'overridden', at: dv.event.at, id: dv.event.id, value: 'mixed' });
  const uv = undoBy({ repo: 'desk-skills', lever: 'wrappers', configRoot: CONFIG, registry: VR });
  t('valued: the undo puts back the adopt with its value', [uv.event.to, uv.event.value], ['adopted', 'batched']);
  const back = leverStatesIn(events(DS), VR).wrappers;
  t('valued: and the lever reads adopted on that value again', [back.state, back.value, back.id], ['adopted', 'batched', 'av1']);
  const after = assignPin('V-9', { slug: DS, size: 'S', states: { ...Object.fromEntries(Object.keys(VR).map((n) => [n, 'off'])), wrappers: 'auto' }, now: new Date(), registry: VR, values: { 'worker-location': 'local' } }).pin;
  t('valued: the next ticket runs the adopted value, or the baseline on its holdback', after.values.wrappers, after.arms.wrappers === 'holdback' ? 'one-at-a-time' : 'batched');
  // Undoing desk's adopt puts it back on its baseline, by hand.
  reset(DS);
  mkdirSync(state(DS), { recursive: true });
  writeFileSync(logFile(DS), `${JSON.stringify({ v: 1, ...adoptV })}\n`);
  const ub = undoBy({ repo: 'desk-skills', lever: 'wrappers', configRoot: CONFIG, registry: VR });
  t('valued: undoing desk\'s adopt sets the baseline, never off', [ub.event.to, ub.event.value, ub.entry.chose], ['overridden', 'one-at-a-time', 'one-at-a-time']);
  reset(DS);
}

// ---- DS-1637 AC4: levers clear lets a worker-model arm stopped for harm draw again, and logs it ----------------
{
  const { armStops } = await import('../desk/bin/levers-auto.mjs');
  const WM = 'worker-model';
  const stopped = { id: 's1', at: at(2), kind: 'arm_stop', lever: WM, arm: 'sonnet', actor: 'levers-auto', reason_code: 'arm_stopped_for_harm', reason: 'sonnet stopped for harm', state_id: null, trial_id: `${AA}/${WM}/initial`, guardrail: 'ci-reds', ...ev };
  reset(AA);
  mkdirSync(state(AA), { recursive: true });
  writeFileSync(logFile(AA), line(stopped));
  const n = events(AA).length;
  const r = levers('clear', 'ai-agents', WM, 'sonnet');
  const added = events(AA).slice(n);
  t('DS-1637 AC4 exits 0 and appends one arm_clear by ben, naming the stop it clears', [r.status, added.map((e) => [e.kind, e.lever, e.arm, e.actor, e.reason_code, e.clears, e.state_id, e.trial_id])],
    [0, [['arm_clear', WM, 'sonnet', 'ben', 'arm_cleared', 's1', null, `${AA}/${WM}/initial`]]]);
  t('DS-1637 AC4 the arm is no longer stopped', armStops(events(AA), WM, leverStatesIn(events(AA))).has('sonnet'), false);
  t('DS-1637 AC4 its line says so', r.stdout.trim().startsWith(`levers clear: arm_clear recorded in ai-agents/levers.jsonl (${WM} sonnet draws again, actor ben)`), true);
  const again = levers('clear', 'ai-agents', WM, 'sonnet');
  t('DS-1637 clearing an arm not stopped is refused, writing nothing', [again.status, /sonnet arm is not stopped in ai-agents/.test(again.stderr), events(AA).length], [2, true, n + 1]);
  const base = levers('clear', 'ai-agents', WM, 'config');
  t('DS-1637 the baseline is not an arm to clear', [base.status, /not "config"/.test(base.stderr)], [2, true]);
  const other = levers('clear', 'ai-agents', 'codex', 'on');
  t('DS-1637 a lever that does not stop arms alone is refused', [other.status, /codex does not stop an arm alone; only worker-model does/.test(other.stderr)], [2, true]);
  t('DS-1637 the usage names the clear', levers('clear', 'ai-agents', WM).stderr.includes('levers clear <repo> <lever> <arm>'), true);
  reset(AA);
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
