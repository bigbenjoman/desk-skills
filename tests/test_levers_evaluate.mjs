// suite: levers evaluate (the daily adopt, revert, settle or hold of each lever on trial, per repo)
// layer: L2
// budget: 35 DS-1858 (27 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
// covers-file: tests/levers_evaluate.covers
// evaluate() runs on synthetic per-ticket rows, findings files and post-merge files in a scratch HOME,
// with a fixed clock, so its seeded bootstrap draws the same numbers every run.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const T = scratch('levers-evaluate-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'none.md') });
mkdirSync(join(T, 'home'), { recursive: true });

const { evaluate, evaluateDue, decide, handoffReport } = await import('../desk/bin/levers-evaluate.mjs');
const { append, read, logFile } = await import('../desk/bin/lever-log.mjs');
const { assignPin } = await import('../desk/bin/levers-auto.mjs');
const { reasonWording, DECISION_RULE, REGISTRY } = await import('../desk/bin/lever-registry.mjs');
const { seededRandom } = await import('../desk/bin/seeded-random.mjs');
const { LEVERS } = await import('../desk/bin/desk-env.mjs');
const { tFit, costRatio } = await import('../desk/bin/lever-stats.mjs');
const { refresh: refreshLevers } = await import('../desk/bin/levers-refresh.mjs');

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-02T08:00:00.000Z');
const at = (days, from = NOW) => new Date(from + days * DAY).toISOString();
const AUTO = Object.fromEntries(LEVERS.map((n) => [n, 'auto']));
const FP = { preflight: 'fpP', wrappers: 'fpW', memory: 'fpM', 'failure-class': 'fpF', codex: null, 'review-reuse': null, effort: null };
const stateOf = (slug) => join(T, 'home', '.desk-autopilot', slug);
const jsonl = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const evalsOf = (slug) => jsonl(join(stateOf(slug), 'lever-evals.jsonl'));
const eventsOf = (slug, kind) => read(slug).events.filter((e) => !kind || e.kind === kind);

// One ticket's per-ticket row (phase0-report perTicket) on `arm` of the wrappers trial `tid`.
let seq = 0;
const jitter = seededRandom(7);
// `usd` give or take 2%.
const around = (usd) => usd * (1 + 0.04 * (jitter() - 0.5));
function row(slug, arm, tid, o = {}) {
  seq += 1;
  return {
    slug, batch: null, key: `T-${seq}`, type: 'Story', size: seq % 2 ? 'S' : 'M', admitted_at: at(-20), merged_at: at(-14), state: 'done',
    cost: around(10), cost_complete: true, preflight_cost: 0.1, starts: 1, fix_tries: 0, parks: 0, parks_by_class: {},
    denials: 1, ci_reds: 0, start_records: [{ at: at(-19), desk_commit: `${seq % 2 ? 'a' : 'b'}`.repeat(40), claude_version: '2.4.1', lever_fp: null, system_bytes: 1000, prompt_bytes: 100 }],
    pin: { set: arm === 'on' || arm === 'adopted' ? ['wrappers'] : [], arms: { wrappers: arm }, trial_ids: { wrappers: tid }, fp: null }, pin_mismatch: false, ...o,
  };
}
// `n` rows per arm; `on(i)` and `off(i)` give each row's overrides.
const arms = (slug, tid, n, on = () => ({}), off = () => ({}), names = ['on', 'off']) => [
  ...Array.from({ length: n }, (_, i) => row(slug, names[0], tid, on(i))),
  ...Array.from({ length: n }, (_, i) => row(slug, names[1], tid, off(i))),
];
// Denials per start down 60% and cost down 10% on the lever's arm, everything else equal.
const better = { on: (i) => ({ denials: i % 5 < 2 ? 1 : 0, cost: around(9) }), off: () => ({ denials: 1 }) };

// A repo's state folder with a findings file for every merged row (bar `noFindings`) and a scanned
// post-merge.jsonl, as evaluate() is handed it.
// `codex`: the codex seat's figures each round records (findings.mjs `codex`), for a trial the codex lever is in.
function repo(slug, rows, { noFindings = [], postMerge = true, codex = null } = {}) {
  const state = stateOf(slug);
  mkdirSync(join(state, 'workers'), { recursive: true });
  for (const r of rows) {
    if (r.merged_at && !noFindings.includes(r.key)) writeFileSync(join(state, 'workers', `${r.key}.findings.jsonl`), `${JSON.stringify({ ticket: r.key, round: 1, reviewer: 'self', p0: 0, p1: 0, p2: 0, fixed: 0, ...(codex ? { codex } : {}) })}\n`);
  }
  if (postMerge) writeFileSync(join(state, 'post-merge.jsonl'), `${JSON.stringify({ kind: 'scan', at: at(-1), complete: true })}\n`);
  return { slug, name: slug.split('__')[1], state, states: AUTO, rows, batches: [{ name: null, state }] };
}
const run = (repos, now = NOW, fingerprints = FP) => evaluate({ repos, now, tz: 'UTC', root: join(T, `pooled-${seq}`), frozen: false, fingerprints });
const wrappersRow = (slug) => evalsOf(slug).filter((e) => e.lever === 'wrappers').at(-1);
const initial = (slug) => `${slug}/wrappers/initial`;
const transitionOf = (slug, lever = 'wrappers') => eventsOf(slug, 'transition').filter((e) => e.lever === lever);

// ---- the fit itself ----------------------------------------------------------------------------------
const xs = [...Array(20).keys()];
const fit = tFit(xs.map((x) => (x === 19 ? 400 : x + ((x % 3) - 1) * 0.2)), xs.map((x) => [1, x]));
t('the Student-t fit is not dragged by one runaway value (slope near 1)', Math.abs(fit[1] - 1) < 0.5, true);
const doubled = [...Array(20)].map((_, i) => ({ on: i % 2 === 0, cost: (i % 2 === 0 ? 20 : 10) * (1 + (i % 3) * 0.01), repo: 'a', size: 'S' }));
t('the cost ratio reads the arm\'s coefficient on log cost', Math.abs(costRatio(doubled) - 2) < 0.05, true);

// ---- AC1, AC8, AC11, AC13, AC14, AC16: an adopt -----------------------------------------------------------
const A1 = 'acme__adopts';
const a1rows = [
  ...arms(A1, initial(A1), 30, better.on, better.off),
  row(A1, 'on', initial(A1), { pin_mismatch: true }),
  row(A1, 'off', initial(A1), { cost_complete: false }),
  row(A1, 'on', initial(A1), { cost_complete: false }),
];
run([repo(A1, a1rows)]);
const a1 = wrappersRow(A1);
t('AC1 wrappers is adopted', [a1.decision, a1.state, a1.reason_code], ['adopt', 'adopted', 'adopt_all_conditions']);
t('AC1 the mechanism is down about 60% with its interval clear of 25%', [Math.round(a1.mechanism.est * 100), a1.mechanism.hi90 < -0.25, a1.mechanism.p_benefit >= 0.9], [-60, true, true]);
t('AC1 the cost ratio\'s upper bound is under 1.00', a1.cost.hi90 < 1, true);
t('AC1 every guardrail is within its margin', a1.guardrails.map((g) => g.status), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
const a1t = transitionOf(A1);
t('AC1 one transition line, trial to adopted, with a 10% holdback', a1t.map((e) => [e.from, e.to, e.holdback?.share]), [['trial', 'adopted', 0.1]]);
t('AC16 it is a transition event with its reason code', [a1t[0].kind, a1t[0].reason_code, a1t[0].actor], ['transition', 'adopt_all_conditions', 'levers-auto']);
t('AC8 the pin mismatch and incomplete costs are left out and counted', [a1t[0].n.on, a1t[0].n.off, a1t[0].n.excluded], [30, 30, { pin_mismatch: 1, 'cloud usage missing': 0, 'ran in the cloud': 0, cost_incomplete: 2, fp_reset: 0 }]);
const e = a1t[0];
t('AC11 the line holds n per arm, both estimates with 90% intervals, each guardrail, the commit range, the fingerprint and the reason',
  [e.n.on != null && e.n.off != null, ['est', 'lo90', 'hi90'].every((k) => Number.isFinite(e.mechanism[k])), ['ratio', 'lo90', 'hi90'].every((k) => Number.isFinite(e.cost[k])),
    e.guardrails.map((g) => g.name), e.desk_commit_range, e.lever_fp, typeof e.reason === 'string' && e.reason.length > 20],
  [true, true, true, ['acceptance', 'fix-tries-parks', 'ci-reds', 'review-p0-p1', 'post-merge', 'parked-hours'], ['a'.repeat(12), 'b'.repeat(12)], 'fpW', true]);
const ev = jsonl(join(stateOf(A1), a1.evidence_file));
t('AC14 the evidence file holds every row the evaluation read, with the excluded ones marked', [ev.length, ev.filter((x) => x.excluded).map((x) => x.excluded).sort()], [63, ['cost_incomplete', 'cost_incomplete', 'pin_mismatch']]);
t('AC14 the row holds the evidence file\'s sha256', a1.evidence_sha256, createHash('sha256').update(readFileSync(join(stateOf(A1), a1.evidence_file))).digest('hex'));
t('AC14 the transition cites the same evaluation and file', [e.eval_id, e.evidence_file, e.evidence_sha256], [a1.eval_id, a1.evidence_file, a1.evidence_sha256]);
const a1all = evalsOf(A1);
t('AC13 every trialled lever gets one row, holds included', a1all.map((x) => x.lever).sort(), ['codex', 'command-chaining', 'effort', 'failure-class', 'finder-model', 'handoff-threshold', 'memory', 'meter', 'preflight', 'question-handling', 'rereview-seats', 'review-reuse', 'start-text', 'text-model', 'worker-model', 'wrappers']);
t('AC13 a quality-risk lever with no state recorded is on trial and weighed', a1all.filter((x) => x.layer === 'quality-risk').map((x) => [x.state, x.reason_code]), [['trial', 'below_min_sample'], ['trial', 'below_min_sample'], ['trial', 'below_min_sample'], ['trial', 'below_min_sample'], ['trial', 'below_min_sample'], ['trial', 'below_min_sample'], ['trial', 'below_min_sample'], ['trial', 'below_min_sample'], ['trial', 'below_min_sample']]);
const pre = a1all.find((x) => x.lever === 'preflight');
t('AC13 a hold carries its reason code and what would change it next', [pre.decision, pre.reason_code, pre.next.needs], ['hold', 'below_min_sample', '30 more merged tickets in the smaller arm']);
t('AC13 the row is in the view\'s schema', ['v', 'eval_id', 'at', 'repo', 'lever', 'layer', 'state', 'arm_share_7d', 'n', 'min_n', 'max_n', 'mechanism', 'cost', 'guardrails', 'decision', 'reason_code', 'next', 'evidence_file', 'evidence_sha256', 'lever_fp', 'claude_versions', 'inputs_age_s'].filter((k) => !(k in a1)), []);
run([repo(A1, a1rows)]);
t('a second evaluation the same day writes nothing more', evalsOf(A1).length, a1all.length);

// ---- DS-1327: a trip held for Ben's call keeps a trial that would adopt where it is ----------------------------
{
  const TH = 'acme__tripheld';
  const thRepo = repo(TH, arms(TH, initial(TH), 30, better.on, better.off));
  append(TH, { kind: 'needs_you', lever: 'wrappers', actor: 'levers-auto', reason_code: 'trip_held', at: at(-1), ticket: 'K-1', trip: 'codex-dead-seats', from_id: null, evidence_file: '/x/worker.log', evidence_line: 1, reason: 'held for your call' });
  run([thRepo]);
  const th = wrappersRow(TH);
  t('DS-1327 AC2 evidence that would adopt holds while a held trip is open, and the ask stays unspent',
    [th.decision, th.reason_code, th.state, transitionOf(TH).length, eventsOf(TH, 'needs_you').filter((x) => x.reason_code === 'trip_held').length], ['hold', 'trip_held', 'trial', 0, 1]);
}

{
  // The held trip lands after evaluate read the log and before it writes the adopt (the holdback share is
  // read just before that write): the write itself refuses, and Ben's ask stays open.
  const TL = 'acme__triplate';
  const tlRepo = repo(TL, arms(TL, initial(TL), 30, better.on, better.off));
  const wrappers = REGISTRY.wrappers;
  let landed = false;
  const late = { ...wrappers, ramp: { ...wrappers.ramp, get holdback() {
    if (!landed) { landed = true; append(TL, { kind: 'needs_you', lever: 'wrappers', actor: 'levers-auto', reason_code: 'trip_held', at: at(-0.5), ticket: 'K-2', trip: 'codex-dead-seats', from_id: null, evidence_file: '/x/late.log', evidence_line: 2, reason: 'held for your call' }); }
    return wrappers.ramp.holdback;
  } } };
  evaluate({ repos: [tlRepo], now: NOW, tz: 'UTC', root: join(T, `pooled-${++seq}`), frozen: false, fingerprints: FP, registry: { ...REGISTRY, wrappers: late } });
  const tl = wrappersRow(TL);
  t('DS-1327 AC2 a trip held while an adopt is being written stops the adopt, and the ask stays unspent',
    [landed, tl.decision, tl.reason_code, transitionOf(TL).length, eventsOf(TL, 'needs_you').filter((x) => x.reason_code === 'trip_held').length], [true, 'hold', 'trip_held', 0, 1]);
}

// ---- a signal whose sequential test crosses holds the lever for harm, and asks Ben once ---------------------------
{
  // CI reds on the lever's arm against one on the off arm: a ratio over a near-empty denominator, whose test crosses.
  const NB = 'acme__nobound';
  const nbRows = arms(NB, initial(NB), 25, (i) => ({ ...better.on(i), ci_reds: i % 2 ? 3 : 2 }), (i) => ({ denials: 1, ci_reds: i === 0 ? 1 : 0 }));
  const nbRepo = repo(NB, nbRows);
  run([nbRepo]);
  const nb = wrappersRow(NB);
  const nbItems = () => eventsOf(NB, 'needs_you').filter((x) => x.reason_code === 'held_for_harm');
  const ci = nb.guardrails.find((g) => g.name === 'ci-reds');
  t('a crossed sequential test holds the lever where it is, for harm', [nb.decision, nb.reason_code, nb.state, transitionOf(NB).length], ['hold', 'held_for_harm', 'trial', 0]);
  t('the guardrail carries its statistic over its boundary, and reads breached', [ci.sprt?.crossed, ci.sprt?.statistic >= ci.sprt?.boundary, ci.status], [true, true, 'breached']);
  t('one needs-you item names the guardrail', nbItems().map((x) => [x.lever, x.guardrail, x.state_id ?? null]), [['wrappers', 'ci-reds', null]]);
  run([nbRepo], NOW + DAY);
  t('a repeat evaluation asks nothing more', [transitionOf(NB).length, nbItems().length], [0, 1]);
}

// ---- AC2: a crossed test holds before the minimum sample ---------------------------------------------------------
const A2 = 'acme__breach';
run([repo(A2, arms(A2, initial(A2), 12, (i) => ({ ...better.on(i), parks: 7, parks_by_class: { 'agent mistake': 6 + (i % 3) } }), (i) => ({ denials: 1, parks: 1, parks_by_class: { 'agent mistake': i % 3 } })))]);
const a2 = wrappersRow(A2);
t('AC2 the parks guardrail is breached at 12 per arm', a2.guardrails.find((g) => g.name === 'fix-tries-parks').status, 'breached');
t('AC2 the lever holds for harm before the minimum sample', [a2.decision, a2.state, a2.reason_code, transitionOf(A2).length], ['hold', 'trial', 'held_for_harm', 0]);
const A2q = 'acme__quota';
run([repo(A2q, arms(A2q, initial(A2q), 12, (i) => ({ ...better.on(i), parks_by_class: { quota: 4 } }), () => ({ denials: 1 })))]);
t('AC2 parks for quota do not count against the guardrail', wrappersRow(A2q).decision, 'hold');

// ---- parked hours per ticket: a lever that otherwise adopts is held when its tickets sit stuck longer ----------
// Each row's hours come from the repo's stuck-intervals.jsonl (stuck-time.mjs), as a pass records them.
const stuckRepo = (slug, onHours, offHours) => {
  const rows = arms(slug, initial(slug), 30, better.on, better.off);
  const r = repo(slug, rows);
  writeFileSync(join(stateOf(slug), 'stuck-intervals.jsonl'), rows.map((x, i) => JSON.stringify({ key: x.key, batch: null, cause: 'park: question',
    start: at(-15), end: new Date(Date.parse(at(-15)) + ((x.pin.arms.wrappers === 'on' ? onHours : offHours) + (i % 3)) * 3600_000).toISOString(), recorded: at(-14) })).join('\n'));
  return r;
};
const PH = 'acme__parked';
run([stuckRepo(PH, 12, 2)]);
const ph = wrappersRow(PH);
t('parked hours per ticket six times higher on the lever\'s arm is a breached guardrail', ph.guardrails.find((g) => g.name === 'parked-hours')?.status, 'breached');
t('and it keeps the lever from adopting: it holds for harm, naming the guardrail', [ph.decision, ph.reason_code, /parked hours per ticket/.test(ph.reason)], ['hold', 'held_for_harm', true]);
const PHok = 'acme__parked-even';
run([stuckRepo(PHok, 2, 2)]);
t('the same lever with parked hours even across the arms adopts', [wrappersRow(PHok).guardrails.find((g) => g.name === 'parked-hours')?.status, wrappersRow(PHok).decision], ['ok', 'adopt']);
// Tickets of an archived batch (batches.mjs archivedBatches: named "<folder> (archived)", its state under
// batches/.done/) are read by the name the pass recorded them under, in the repo's own record: the
// identity its first pass wrote in its folder (stuck-batch.json), which an archive carries with it, or,
// with none, its folder's name less the time a second archive of one name adds.
const { archivedBatches } = await import('../desk/bin/batches.mjs');
const archivedRun = (slug, folder, queue, identity = null) => {
  const r = stuckRepo(slug, 12, 2);
  const qroot = join(T, 'queues', slug);
  mkdirSync(join(qroot, 'batches', '.done', folder), { recursive: true });
  writeFileSync(join(qroot, 'batches', '.done', folder, 'queue.json'), JSON.stringify(queue));
  mkdirSync(join(stateOf(slug), 'batches', '.done', folder, 'workers'), { recursive: true });
  if (identity) writeFileSync(join(stateOf(slug), 'batches', '.done', folder, 'stuck-batch.json'), JSON.stringify(identity));
  const done = archivedBatches({ queueRoot: qroot, stateRoot: stateOf(slug) });
  for (const x of r.rows) {
    x.batch = done[0].name;
    if (x.merged_at) writeFileSync(join(done[0].state, 'workers', `${x.key}.findings.jsonl`), `${JSON.stringify({ ticket: x.key, round: 1, reviewer: 'self', p0: 0, p1: 0, p2: 0, fixed: 0 })}\n`);
  }
  writeFileSync(join(done[0].state, 'post-merge.jsonl'), `${JSON.stringify({ kind: 'scan', at: at(-1), complete: true })}\n`);
  const recorded = readFileSync(join(stateOf(slug), 'stuck-intervals.jsonl'), 'utf8').split('\n').map((l) => JSON.stringify({ ...JSON.parse(l), batch: identity?.name ?? 'F-1', created: identity?.created ?? null }));
  writeFileSync(join(stateOf(slug), 'stuck-intervals.jsonl'), recorded.join('\n'));
  run([{ ...r, batches: [{ name: null, state: stateOf(slug) }, ...done] }]);
  return [wrappersRow(slug).guardrails.find((g) => g.name === 'parked-hours')?.status, wrappersRow(slug).reason_code];
};
t('an archived batch\'s tickets carry their parked hours: the lever that raised them holds', archivedRun('acme__parked-archived', 'F-1', { batch: 'F-1', tickets: {} }), ['breached', 'held_for_harm']);
t('so do those of a second batch of that name, archived beside the first under a folder with its time', archivedRun('acme__parked-rearchived', 'F-1.2026-10-30T11-00-00-000Z', { batch: 'F-1', tickets: {} }, { name: 'F-1', created: at(-25) }), ['breached', 'held_for_harm']);
t('and those of a batch moved into its slot from the standing one, whose queue keeps the standing name', archivedRun('acme__parked-moved', 'E-1', { batch: '2026-11-01T10:00', epic: 'E-1', tickets: {} }, { name: 'E-1', created: at(-25) }), ['breached', 'held_for_harm']);
t('with no identity written, a second archive goes by its folder less the time', archivedRun('acme__parked-rearchived-unnamed', 'F-1.2026-10-30T11-00-00-000Z', { batch: 'OLD', tickets: {} }), ['breached', 'held_for_harm']);

// Two batches of one name, each holding the same ticket: each row counts only its own batch's hours,
// though the earlier row's admission comes before the later batch's intervals.
{
  const { withOutcomes } = await import('../desk/bin/levers-evaluate.mjs');
  const slug = 'acme__parked-twice';
  const qroot = join(T, 'queues', slug);
  const folders = ['F-1', 'F-1.2026-10-30T11-00-00-000Z'];
  const created = [at(-30), at(-15)];
  folders.forEach((f, i) => {
    mkdirSync(join(qroot, 'batches', '.done', f), { recursive: true });
    writeFileSync(join(qroot, 'batches', '.done', f, 'queue.json'), '{"batch":"F-1","tickets":{}}');
    mkdirSync(join(stateOf(slug), 'batches', '.done', f), { recursive: true });
    writeFileSync(join(stateOf(slug), 'batches', '.done', f, 'stuck-batch.json'), JSON.stringify({ name: 'F-1', created: created[i] }));
  });
  const span = (c, from, h) => JSON.stringify({ key: 'T-x', batch: 'F-1', created: c, cause: 'park: question', start: at(from), end: new Date(Date.parse(at(from)) + h * 3600_000).toISOString(), recorded: at(from) });
  writeFileSync(join(stateOf(slug), 'stuck-intervals.jsonl'), [span(created[0], -29, 3), span(created[1], -14, 10)].join('\n'));
  const done = archivedBatches({ queueRoot: qroot, stateRoot: stateOf(slug) });
  const rows = done.map((b, i) => ({ key: 'T-x', batch: b.name, admitted_at: created[i], merged_at: null, state: 'parked' }));
  t('a ticket in two batches of one name counts, in each, only that batch\'s parked hours', withOutcomes(rows, done, NOW).rows.map((r) => r.parked_hours), [3, 10]);
}
// A ticket admitted again carries none of its earlier stay's hours.
{
  const PR = 'acme__parked-readmitted';
  const r = stuckRepo(PR, 2, 2);
  appendFileSync(join(stateOf(PR), 'stuck-intervals.jsonl'), `\n${r.rows.filter((x) => x.pin.arms.wrappers === 'on').map((x) => JSON.stringify({ key: x.key, batch: null, cause: 'usage', start: at(-40), end: at(-30), recorded: at(-30) })).join('\n')}`);
  run([r]);
  t('hours from before a ticket\'s admission do not count against its arm', [wrappersRow(PR).guardrails.find((g) => g.name === 'parked-hours')?.status, wrappersRow(PR).decision], ['ok', 'adopt']);
}
// A record that cannot be read leaves the guardrail without data, so nothing adopts on it.
{
  const PU = 'acme__parked-unreadable';
  const r = repo(PU, arms(PU, initial(PU), 30, better.on, better.off));
  mkdirSync(join(stateOf(PU), 'stuck-intervals.jsonl'));
  run([r]);
  t('a stuck record that cannot be read gives no parked hours, and the lever does not adopt', [wrappersRow(PU).guardrails.find((g) => g.name === 'parked-hours')?.status, wrappersRow(PU).decision], ['no_data', 'hold']);
}

// ---- AC3: at most one change every 7 days ----------------------------------------------------------------------
const A3 = 'acme__cooldown';
append(A3, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_ci_reds', reason: 'an earlier revert', eval_id: 'evl_x', evidence_file: 'levers-evidence/evl_x.jsonl', at: at(-3) });
const a3repo = repo(A3, arms(A3, initial(A3), 30, better.on, better.off));
run([a3repo]);
t('AC3 three days after a revert, evidence that meets every adopt condition changes nothing', [wrappersRow(A3).decision, wrappersRow(A3).reason_code, wrappersRow(A3).state, wrappersRow(A3).next.earliest_change], ['hold', 'change_cooldown', 'reverted', '2026-12-06']);
run([a3repo], NOW + 3 * DAY);
t('AC3 six days after, still nothing', wrappersRow(A3).reason_code, 'change_cooldown');
run([a3repo], NOW + 4 * DAY);
t('AC3 the first evaluation 7 days after the revert adopts it', [wrappersRow(A3).decision, transitionOf(A3).map((x) => `${x.from}>${x.to}`)], ['adopt', ['trial>reverted', 'reverted>adopted']]);

// ---- AC4: the minimum sample -------------------------------------------------------------------------------------------
const A4 = 'acme__twentynine';
run([repo(A4, arms(A4, initial(A4), 29, better.on, better.off))]);
t('AC4 29 tickets per arm stay on trial', [wrappersRow(A4).decision, wrappersRow(A4).state, wrappersRow(A4).reason_code, transitionOf(A4).length], ['hold', 'trial', 'below_min_sample', 0]);

// Cost and the sample read merged tickets only: one parked before it ever started costs $0 so far, and
// one still running has no outcome.
const unstarted = { merged_at: null, state: 'parked', starts: 0, cost: 0, start_records: [] };
const A4m = 'acme__unstarted';
run([repo(A4m, [
  ...arms(A4m, initial(A4m), 30, better.on, better.off),
  ...Array.from({ length: 30 }, () => row(A4m, 'on', initial(A4m), unstarted)),
  row(A4m, 'on', initial(A4m), { merged_at: null, state: 'running' }),
])]);
const a4m = wrappersRow(A4m);
t('the sample counts merged tickets per arm, with every outcome beside it', [a4m.n.on, a4m.n.off, a4m.n.outcomes], [30, 30, { on: 60, off: 30 }]);
t('tickets parked before starting do not read as a saving', [Math.abs(a4m.cost.ratio - 0.9) < 0.05, Math.abs(a4m.cost.usd_per_admitted.on - 9) < 0.5], [true, true]);
const A4h = 'acme__fewmerged';
run([repo(A4h, [...arms(A4h, initial(A4h), 29, better.on, better.off), ...Array.from({ length: 20 }, (_, i) => row(A4h, i % 2 ? 'on' : 'off', initial(A4h), unstarted))])]);
t('an arm with fewer merged tickets than the minimum holds, however many parked', [wrappersRow(A4h).decision, wrappersRow(A4h).reason_code, wrappersRow(A4h).reason, reasonWording(wrappersRow(A4h).reason_code)],
  ['hold', 'below_min_sample', '29 of 30 merged tickets in the smaller arm', 'too few tickets on an arm to decide']);
// The 83 counted rows of this repo's wrappers evidence file for 2026-12-02, as [on, cost, merged, size]:
// 38 never started. Weighed on all of them the on arm read 28% cheaper.
{
  const { costEstimate } = await import('../desk/bin/levers-evaluate.mjs');
  const REC = [[0,12.41,1,'S'],[0,7.83,1,'S'],[1,14.17,1,'M'],[1,12.39,1,'S'],[1,25.95,1,'M'],[1,32.93,1,'M'],[1,18.68,1,'S'],[0,15.44,1,'S'],[0,27.09,1,'S'],[1,21.19,0,'S'],[0,1.4,0,'M'],[1,3.44,0,'S'],[0,29.08,1,'M'],[0,44.5,0,'S'],[1,25.88,0,'M'],[1,0.29,0,'S'],[0,44.47,0,'M'],[0,57,0,'M'],[0,12.47,0,'M'],[0,22.26,0,'S'],[0,23.88,1,'S'],[1,19.49,1,'M'],[1,17.14,1,'S'],[0,22.3,1,'M'],[1,27.46,1,'M'],[1,17.65,1,'S'],[1,31.93,0,'M'],[1,0,0,'S'],[1,0,0,'M'],[1,25.48,1,'M'],[0,0,0,'S'],[1,0,1,'S'],[1,1.12,0,'S'],[0,5.17,0,'S'],[1,0.69,1,'S'],[1,0,0,'M'],[1,0,0,'S'],[0,0,0,'M'],[0,0,0,'S'],[0,0,0,'S'],[0,21.33,0,'M'],[1,0,0,'M'],[1,19.47,0,'M'],[0,0,0,'S'],[1,0,0,'S'],[0,0,0,'S'],[1,0,0,'M'],[1,17.91,0,'M'],[0,0,0,'S'],[1,19.06,0,'S'],[1,0,0,'M'],[1,0,0,'S'],[0,0,0,'M'],[0,0,0,'M'],[1,0,0,'S'],[0,0,0,'S'],[0,0,0,'S'],[0,0,0,'S'],[1,0,0,'S'],[0,0,0,'M'],[0,0,0,'M'],[1,0,0,'S'],[0,0,0,'S'],[1,0,0,'S'],[0,0,0,'S'],[1,0,0,'M'],[1,0,0,'M'],[0,11.86,0,'S'],[1,10.2,0,'S'],[0,9.1,0,'S'],[1,0,0,'S'],[1,0,0,'M'],[1,0,0,'M'],[0,0,0,'M'],[1,0,0,'S'],[0,10.1,0,'S'],[1,10.63,0,'S'],[1,0,0,'M'],[1,11.93,0,'S'],[0,18.45,0,'XS'],[0,9.83,0,'S'],[1,5.3,1,'S'],[0,4.84,0,'S']];
  const AR = 'acme__recorded';
  const recRows = REC.map(([on, cost, m, size]) => row(AR, on ? 'on' : 'off', initial(AR), { cost, size, merged_at: m ? at(-14) : null, state: m ? 'done' : 'parked' }));
  const allRead = costEstimate(recRows.map((r) => ({ ...r, on: r.pin.arms.wrappers === 'on' })), { seed: 's', scope: 'repo' });
  run([repo(AR, recRows)]);
  const ar = wrappersRow(AR);
  t('AC3 the recorded rows read 28% cheaper when every one is weighed', Math.round((1 - allRead.ratio) * 100), 28);
  t('AC3 re-run, wrappers counts 13 vs 7 merged tickets and holds on the minimum sample', [ar.n.on, ar.n.off, ar.n.outcomes, ar.decision, ar.reason],
    [13, 7, { on: 45, off: 38 }, 'hold', '7 of 30 merged tickets in the smaller arm']);
  t('AC3 and its cost is the merged-only figure, no longer 28% cheaper', [ar.cost.usd_per_admitted, Math.round((1 - ar.cost.ratio) * 100) !== 28], [{ on: 16.7177, off: 19.7186 }, true]);
}
{
  const { mechanismEstimate } = await import('../desk/bin/levers-evaluate.mjs');
  const ticket = (on, cost, merged_at) => ({ slug: 'acme__ht', on, cost, merged_at });
  const flat = [true, false].flatMap((on) => Array.from({ length: 30 }, (_, i) => ticket(on, 10 + (i % 2), at(-1))));
  const parked = Array.from({ length: 10 }, () => ticket(true, 0, null));
  const ht = mechanismEstimate([...flat, ...parked], 'handoff-threshold', { seed: 's', scope: 'repo' });
  t('a dollars-per-ticket mechanism reads merged tickets only, so parked ones are no saving', [ht.est, ht.p_benefit], [0, 0]);
}
{
  const breachedAt = (n) => decide({ state: 'trial', n, minN: 30, maxN: 150, now: NOW, holdbackWeeks: 4, mechanism: null, cost: null,
    guardrails: [{ name: 'acceptance', status: 'breached', p_worse: 0.95, est: -0.2, margin: -0.05, lo90: -0.3, hi90: -0.1,
      sprt: { kind: 'sprt', rule: 'sprt', statistic: 3.4, boundary: 3.0, crossed: true, at: 'K-9' } }] });
  const r = breachedAt({ on: 5, off: 20, outcomes: { on: 20, off: 20 } });
  t('a hold for harm counts and cites every ticket with an outcome, not the merged sample', [r.decision, r.reason_code, / \(20 vs 20 tickets with an outcome\)$/.test(r.reason)], ['hold', 'held_for_harm', true]);
  const short = decide({ state: 'trial', n: { on: 5, off: 20, outcomes: { on: 20, off: 20 } }, minN: 30, maxN: 150, now: NOW, holdbackWeeks: 4, mechanism: null, cost: null,
    guardrails: [{ name: 'acceptance', status: 'breached', p_worse: 0.95, est: -0.2, margin: -0.05, lo90: -0.3, hi90: -0.1, sprt: { rule: 'sprt', statistic: 1.2, boundary: 3.0, crossed: false } }] });
  t('a guardrail past its margin whose test has not crossed does not revert or hold for harm', [short.decision, short.reason_code === 'held_for_harm'], ['hold', false]);
}

// ---- DS-1453: the sequential stop rule, per signal ---------------------------------------------------------------------
{
  const { guardrailEstimates, nonConverged, costEstimate: costOf } = await import('../desk/bin/levers-evaluate.mjs');
  const { ENTRIES, loadRegistry, LeverRegistryError } = await import('../desk/bin/lever-registry.mjs');
  let k = 0;
  const u = (on, o = {}) => ({ slug: 'acme__seq', key: `S-${++k}`, on, admitted_at: at(-20), merged_at: at(-10 + k / 1000), state: 'done', size: 'XS', cost: 10,
    fix_tries: 0, ci_reds: 0, parks_by_class: {}, ...o });
  const many = (n, on, f = () => ({})) => Array.from({ length: n }, (_, i) => u(on, f(i)));
  const signal = (gs, name) => gs.find((g) => g.name === name);
  const decideOn = (guardrails) => decide({ state: 'trial', n: { on: 40, off: 40 }, minN: 30, maxN: 150, now: NOW, holdbackWeeks: 4, mechanism: null, cost: null, guardrails });
  const WORKER = { model: 'worker' };
  const FINDER = { model: 'finder' };

  t('AC4 non-converged: more than two model-sensitive tries, an application-defect park, a stuck worker, or a spent budget',
    [{ model_tries: 3 }, { model_tries: 2, fix_tries: 5 }, { parks_by_class: { 'application defect': 1 } }, { stuck: true }, { budget_spent: true }, {}].map(nonConverged),
    [true, false, true, true, true, false]);

  // AC4: a band whose control has no non-converged ticket in 120 holds at the routed arm's second.
  const nz = guardrailEstimates([...many(120, false), ...many(6, true, (i) => (i % 2 ? { stuck: true } : {}))], { seed: 's', minN: 30, lever: WORKER });
  const nzBand = signal(nz, 'non-convergence-XS');
  t('AC4 near-zero control: the second non-converged routed ticket crosses, on the count rule', [nzBand?.sprt.rule, nzBand?.sprt.statistic, nzBand?.sprt.boundary, nzBand?.sprt.crossed, nzBand?.status], ['count', 2, 2, true, 'breached']);
  const nzd = decideOn(nz);
  t('AC4 and it holds the lever for harm', [nzd.decision, nzd.reason_code, /non-converged tickets per ticket in band XS reads worse.*its 2 non-converged tickets reached 2/.test(nzd.reason)], ['hold', 'held_for_harm', true]);
  const nz1 = signal(guardrailEstimates([...many(120, false), ...many(6, true, (i) => (i === 1 ? { stuck: true } : {}))], { seed: 's', minN: 30, lever: WORKER }), 'non-convergence-XS');
  t('AC4 one non-converged routed ticket does not', [nz1.sprt.rule, nz1.sprt.crossed], ['count', false]);

  // AC5: a band whose control has non-converged tickets is tested against it, on the sequential test.
  const ncOff = (i) => (i % 10 === 0 ? { model_tries: 3 } : {});
  const sp = signal(guardrailEstimates([...many(100, false, ncOff), ...many(100, true, (i) => (i % 2 ? { model_tries: 4 } : {}))], { seed: 's', minN: 30, lever: WORKER }), 'non-convergence-XS');
  t('AC5 control with non-converged tickets: the band is tested on the sequential test and crosses', [sp.sprt.rule, sp.sprt.crossed, sp.sprt.statistic >= sp.sprt.boundary], ['sprt', true, true]);
  const spEven = signal(guardrailEstimates([...many(100, false, ncOff), ...many(100, true, ncOff)], { seed: 's', minN: 30, lever: WORKER }), 'non-convergence-XS');
  t('AC5 at the control\'s own rate it does not cross', [spEven.sprt.rule, spEven.sprt.crossed, spEven.status], ['sprt', false, 'ok']);
  t('a lever that does not route the worker model has no band signal', nz.length > 0 && guardrailEstimates(many(10, false).concat(many(10, true)), { seed: 's', minN: 30 }).some((g) => g.name.startsWith('non-convergence')), false);

  // AC6: a Stage 7 lever is weighed on its redo rate, and holds when it crosses.
  const S7 = loadRegistry({ ...ENTRIES, wrappers: { ...ENTRIES.wrappers, stage: 7 } });
  t('AC6 a Stage 7 lever carries the redo guardrail; another lever does not', [Object.hasOwn(S7.wrappers.guardrails, 'redo'), Object.hasOwn(REGISTRY.wrappers.guardrails, 'redo')], [true, false]);
  let stageError = null;
  try { loadRegistry({ ...ENTRIES, wrappers: { ...ENTRIES.wrappers, stage: 12 } }); } catch (e) { stageError = e instanceof LeverRegistryError; }
  t('a stage outside 0 to 9 is refused', stageError, true);
  const names = Object.keys(S7.wrappers.guardrails);
  const redo = guardrailEstimates([...many(60, false, (i) => ({ stage7_redos: i % 4 === 0 ? 1 : 0 })), ...many(60, true, (i) => ({ stage7_redos: 1 + (i % 2) }))], { seed: 's', minN: 30, names, lever: S7.wrappers });
  const rd = signal(redo, 'redo');
  t('AC6 a redo rate past its boundary crosses', [rd?.sprt.crossed, rd?.status], [true, 'breached']);
  t('AC6 and the lever holds for harm, naming the redo metric', [decideOn(redo).reason_code, /Stage 7 redos per ticket reads worse/.test(decideOn(redo).reason)], ['held_for_harm', true]);

  // AC7: a finder lever is judged on its shadow sample; its review P0/P1 guardrail does not apply.
  const fRows = (missed) => [...many(40, false, () => ({ review_p0_p1: 2 })), ...many(40, true, (i) => ({ review_p0_p1: 0, shadow_confirmed: 2, shadow_missed: missed(i) }))];
  const fm = guardrailEstimates(fRows((i) => (i % 2 ? 1 : 0)), { seed: 's', minN: 30, lever: FINDER });
  t('AC7 a finder lever\'s review P0/P1 guardrail reads not applicable', [signal(fm, 'review-p0-p1')?.status, signal(fm, 'review-p0-p1')?.est], ['not_applicable', null]);
  t('AC7 its missed confirmed findings cross the binomial boundary', [signal(fm, 'shadow-misses')?.sprt.crossed, signal(fm, 'shadow-misses')?.status], [true, 'breached']);
  t('AC7 and the lever holds for harm', [decideOn(fm).decision, decideOn(fm).reason_code], ['hold', 'held_for_harm']);
  // DS-1438 AC9: rereview-seats is judged on its shadow sample as a finder lever is, the misses counted for the Levers page.
  const rr = guardrailEstimates(fRows((i) => (i % 2 ? 1 : 0)), { seed: 's', minN: 30, lever: REGISTRY['rereview-seats'] });
  t('DS-1438 AC9 rereview-seats: the arm\'s misses cross the boundary, with their count, and review P0/P1 is set aside',
    [signal(rr, 'shadow-misses')?.status, signal(rr, 'shadow-misses')?.missed, signal(rr, 'shadow-misses')?.confirmed, signal(rr, 'review-p0-p1')?.status], ['breached', 20, 80, 'not_applicable']);
  // AC8: fewer findings on the finder arm, and no shadow misses past the boundary: the arm scores no better for it.
  const fc = guardrailEstimates(fRows((i) => (i % 20 === 0 ? 1 : 0)), { seed: 's', minN: 30, lever: FINDER });
  t('AC8 fewer findings on a finder arm with few shadow misses: no estimate scores the arm on its findings, and the shadow sample has not crossed',
    [signal(fc, 'review-p0-p1')?.est, signal(fc, 'review-p0-p1')?.status, signal(fc, 'shadow-misses')?.sprt.crossed, signal(fc, 'shadow-misses')?.status], [null, 'not_applicable', false, 'ok']);
  t('AC8 the same rows on a lever that is not a finder do read its findings', [signal(guardrailEstimates(fRows(() => 0), { seed: 's', minN: 30 }), 'review-p0-p1')?.est, signal(guardrailEstimates(fRows(() => 0), { seed: 's', minN: 30 }), 'shadow-misses')], [0, undefined]);
  // A finder arm with no shadow sample recorded keeps its review P0/P1 guardrail, so it is never left unguarded.
  const noShadow = guardrailEstimates([...many(40, false, () => ({ review_p0_p1: 1 })), ...many(40, true, () => ({ review_p0_p1: 3 }))], { seed: 's', minN: 30, lever: FINDER });
  t('a finder lever with no shadow sample keeps its review P0/P1 guardrail, and it can hold', [signal(noShadow, 'review-p0-p1')?.status, signal(noShadow, 'review-p0-p1')?.sprt.crossed, signal(noShadow, 'shadow-misses')], ['breached', true, undefined]);
  // A pair trial weighs each of its two levers' own signals.
  const inPair = guardrailEstimates(fRows((i) => (i % 2 ? 1 : 0)), { seed: 's', minN: 30, lever: [{ model: null }, FINDER] });
  t('AC7 a pair trial with a finder lever is judged on its shadow sample, its review P0/P1 guardrail not applicable',
    [signal(inPair, 'review-p0-p1')?.status, signal(inPair, 'shadow-misses')?.sprt.crossed], ['not_applicable', true]);
  t('AC4 a pair trial with the worker model lever weighs each band', signal(guardrailEstimates([...many(120, false), ...many(6, true, (i) => (i % 2 ? { stuck: true } : {}))], { seed: 's', minN: 30, lever: [{ model: null }, WORKER] }), 'non-convergence-XS')?.sprt.crossed, true);
  // Each family's 5% is split across its members: six shared guardrails, and here two bands.
  const { stopBoundary } = await import('../desk/bin/levers-evaluate.mjs');
  const twoBands = [...many(10, false), ...many(10, true), ...many(10, false, () => ({ size: 'S' })), ...many(10, true, () => ({ size: 'S' }))];
  const sb = stopBoundary(twoBands, { lever: WORKER });
  t('AC1 a worker model lever\'s six guardrails share 5%, and its two bands another 5%',
    [Math.round(6 * Math.exp(-sb.shared) * 1e6) / 1e6, Math.round(2 * Math.exp(-sb.own) * 1e6) / 1e6], [0.05, 0.05]);
  t('AC6 review-reuse acts at Stage 7 and carries the redo guardrail', [REGISTRY['review-reuse'].stage, Object.hasOwn(REGISTRY['review-reuse'].guardrails, 'redo')], [7, true]);

  // AC9: arms that differ only in band mix, and in the week each ticket came in, cost the same.
  const bandCost = { XS: 4, S: 10, M: 25, L: 60 };
  const jit = seededRandom(11);
  const mixRow = (on, size, week) => ({ slug: 'acme__mix', on, size, admitted_at: at(-7 * week - 1), cost: bandCost[size] * (1 + week * 0.2) * (1 + 0.1 * (jit() - 0.5)) });
  const mixRows = [
    ...Array.from({ length: 40 }, (_, i) => mixRow(true, i < 30 ? 'XS' : ['S', 'M', 'L'][i % 3], i % 2)),
    ...Array.from({ length: 40 }, (_, i) => mixRow(false, i < 30 ? 'L' : ['XS', 'S', 'M'][i % 3], (i + 1) % 2)),
  ];
  const mc = costOf(mixRows, { seed: 'mix', scope: 'repo' });
  const raw = mc.usd_per_admitted.on / mc.usd_per_admitted.off;
  t('AC9 arms that differ only in band mix: the raw means differ, the cost ratio is 1 within its interval', [raw < 0.5, Math.abs(mc.ratio - 1) < 0.05, mc.lo90 <= 1 && mc.hi90 >= 1], [true, true, true]);
}

// ---- AC5: the maximum sample -------------------------------------------------------------------------------------------
const A5 = 'acme__maximum';
run([repo(A5, arms(A5, initial(A5), 150, () => ({ denials: 1 }), () => ({ denials: 1 })))]);
t('AC5 150 per arm with no benefit reverts', [wrappersRow(A5).decision, wrappersRow(A5).reason_code, reasonWording(wrappersRow(A5).reason_code)], ['revert', 'no_benefit_max_sample', 'no benefit at maximum sample']);

// ---- AC6: estimates pool, guardrails are per repo ------------------------------------------------------------------------------
const A6a = 'acme__pooled';
const A6b = 'acme__harmed';
run([
  repo(A6a, arms(A6a, initial(A6a), 30, better.on, better.off)),
  repo(A6b, arms(A6b, initial(A6b), 30, (i) => ({ ...better.on(i), ...(i % 2 ? { merged_at: null } : {}) }), better.off)),
]);
t('AC6 the pooled sample counts both repos\' merged tickets', wrappersRow(A6a).n.pooled_on, 45);
t('AC6 the other repo adopts', wrappersRow(A6a).decision, 'adopt');
t('AC6 the repo whose acceptance drops in the lever arm holds for harm', [wrappersRow(A6b).decision, wrappersRow(A6b).reason_code, wrappersRow(A6b).guardrails.find((g) => g.name === 'acceptance')?.sprt?.crossed], ['hold', 'held_for_harm', true]);

// A ticket requeued after merging has no outcome until its current round finishes; one merged and never
// requeued still counts.
const A6c = 'acme__reworked';
run([repo(A6c, arms(A6c, initial(A6c), 30, (i) => ({ ...better.on(i), ...(i % 2 ? { reworked: true } : {}) }), better.off))]);
t('a ticket requeued after merging is left out of the arm; the rest still count', wrappersRow(A6c).n.pooled_on, 15);

// ---- AC7: a second revert freezes ---------------------------------------------------------------------------------------------
const A7 = 'acme__twice';
append(A7, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_ci_reds', reason: 'the first revert', eval_id: 'evl_y', evidence_file: 'levers-evidence/evl_y.jsonl', at: at(-40) });
const back = append(A7, { kind: 'override', lever: 'wrappers', from: 'reverted', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'put back on trial', at: at(-20) });
run([repo(A7, arms(A7, `${A7}/wrappers/${back.id}`, 150, () => ({ denials: 1 }), () => ({ denials: 1 })))]);
t('AC7 the second revert freezes the lever in that repo', [wrappersRow(A7).state, transitionOf(A7).map((x) => x.to)], ['frozen', ['reverted', 'frozen']]);
const ny = eventsOf(A7, 'needs_you');
t('AC7 one needs-you item names the lever and the repo', [ny.length, ny[0]?.lever, /wrappers is frozen in twice/.test(ny[0]?.reason ?? '')], [1, 'wrappers', true]);

// ---- AC9: a change to the lever's own code restarts the count ----------------------------------------------------------------------
const A9 = 'acme__fingerprint';
const withFp = (fp) => (o) => ({ ...o, start_records: [{ at: at(-19), desk_commit: 'c'.repeat(40), claude_version: '2.4.1', lever_fp: { wrappers: fp } }] });
const a9rows = [
  ...arms(A9, initial(A9), 30, (i) => withFp('old')(better.on(i)), () => withFp('old')(better.off())),
  ...arms(A9, initial(A9), 5, (i) => withFp('new')(better.on(i)), () => withFp('new')(better.off())),
];
mkdirSync(stateOf(A9), { recursive: true });
writeFileSync(join(stateOf(A9), 'lever-evals.jsonl'), `${JSON.stringify({ v: 1, eval_id: 'evl_old', at: at(-1), repo: A9, lever: 'wrappers', lever_fp: 'old', decision: 'hold' })}\n`);
run([repo(A9, a9rows)], NOW, { ...FP, wrappers: 'new' });
const a9 = wrappersRow(A9);
t('AC9 evidence from before the change is dropped and the count restarts', [a9.n.on, a9.n.off, a9.n.excluded.fp_reset, a9.decision, a9.reason_code], [5, 5, 60, 'hold', 'below_min_sample']);
const fpr = eventsOf(A9, 'fp_reset');
t('AC16 the fingerprint reset is one fp_reset event with its reason code', [fpr.length, fpr[0]?.reason_code, fpr[0]?.from_fp, fpr[0]?.to_fp], [1, 'fp_reset', 'old', 'new']);

// ---- AC10: the holdback ends -----------------------------------------------------------------------------------------------------------
const A10 = 'acme__settles';
const adopted = append(A10, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'adopted', eval_id: 'evl_z', evidence_file: 'levers-evidence/evl_z.jsonl', at: at(-29) });
run([repo(A10, arms(A10, `${A10}/wrappers/${adopted.id}`, 12, () => ({}), () => ({}), ['adopted', 'holdback']))]);
t('AC10 four weeks into its holdback with no breach, it settles', [wrappersRow(A10).decision, wrappersRow(A10).state, wrappersRow(A10).reason_code], ['settle', 'settled', 'holdback_ended']);
const pin = assignPin('NEW-1', { size: 'S', slug: A10, states: AUTO, frozen: false, random: seededRandom(3), now: new Date(NOW), values: { 'worker-location': 'local' } }).pin;
t('AC10 a new ticket gets wrappers on with no holdback arm', [pin.set.includes('wrappers'), pin.arms.wrappers ?? null], [true, null]);
const A10b = 'acme__holding';
const recent = append(A10b, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'adopted', eval_id: 'evl_w', evidence_file: 'levers-evidence/evl_w.jsonl', at: at(-10) });
run([repo(A10b, arms(A10b, `${A10b}/wrappers/${recent.id}`, 12, () => ({}), () => ({}), ['adopted', 'holdback']))]);
t('AC13 a held-back lever gets its row, held while the holdback runs', [wrappersRow(A10b).state, wrappersRow(A10b).decision, wrappersRow(A10b).reason_code], ['adopted', 'hold', 'holdback_running']);

// ---- AC12: a missing outcome file adopts nothing --------------------------------------------------------------------------------------------
const A12 = 'acme__incomplete';
const a12rows = arms(A12, initial(A12), 30, better.on, better.off);
const a12 = repo(A12, a12rows, { noFindings: [a12rows[0].key] });
run([a12]);
t('AC12 a missing findings file adopts nothing and says why', [wrappersRow(A12).decision, wrappersRow(A12).reason_code, wrappersRow(A12).missing], ['hold', 'evidence_incomplete', [join(stateOf(A12), 'workers', `${a12rows[0].key}.findings.jsonl`)]]);
t('AC16 it is recorded as one evidence_incomplete event', eventsOf(A12, 'evidence_incomplete').filter((x) => x.lever === 'wrappers').map((x) => [x.reason_code, x.missing.length]), [['evidence_incomplete', 1]]);
run([a12], NOW + DAY);
t('AC16 the same missing file is not recorded again the next day', eventsOf(A12, 'evidence_incomplete').filter((x) => x.lever === 'wrappers').length, 1);
const A12b = 'acme__nopostmerge';
run([repo(A12b, arms(A12b, initial(A12b), 30, better.on, better.off), { postMerge: false })]);
t('AC12 a missing post-merge.jsonl adopts nothing', [wrappersRow(A12b).decision, wrappersRow(A12b).missing], ['hold', [join(stateOf(A12b), 'post-merge.jsonl')]]);
// A reason names a file under the state folder by its path there, never the folder's absolute path.
const a12event = eventsOf(A12, 'evidence_incomplete').find((x) => x.lever === 'wrappers');
t('an evidence_incomplete event names the missing file under the state folder', [a12event.reason.includes(stateOf(A12)), a12event.reason.endsWith(`: workers/${a12rows[0].key}.findings.jsonl`)], [false, true]);
t('the evaluation rows name no absolute path either', [...evalsOf(A12), ...evalsOf(A12b)].filter((x) => x.reason.includes(join(T, 'home'))).map((x) => x.reason), []);
t('the row names the missing file by the same short path', wrappersRow(A12b).reason.endsWith(': post-merge.jsonl'), true);
const A12d = 'acme__unreadablelog';
const a12d = repo(A12d, []);
symlinkSync(logFile(A12d), logFile(A12d));
run([a12d]);
const a12dRows = evalsOf(A12d).filter((x) => x.reason_code === 'state_unreadable');
t('a lever log that cannot be read is named by its file name', [a12dRows.length > 0, a12dRows.filter((x) => x.reason.includes(stateOf(A12d))).length, a12dRows[0]?.reason], [true, 0, 'its lever log, levers.jsonl, cannot be read (ELOOP)']);

// ---- AC15: once a day across every repo, under the machine-wide lock --------------------------------------------------------------------
const configRoot = join(T, 'config');
const conf = (slug, gh) => {
  mkdirSync(join(configRoot, 'repos', slug), { recursive: true });
  writeFileSync(join(configRoot, 'repos', slug, 'config.md'), `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`${gh}\` |\n| Default branch | \`main\` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | \`none\` | \`auto\` |\n`);
};
['one', 'two', 'three', 'four'].forEach((n) => conf(`acme__${n}`, `acme/${n}`));
const fixtures = {};
for (const n of ['one', 'two', 'three', 'four']) { const s = `acme__${n}`; fixtures[s] = repo(s, arms(s, initial(s), 8, better.on, better.off)); }
let reads = 0;
const rowsFor = ({ slug }) => { reads += 1; return { rows: fixtures[slug].rows, batches: fixtures[slug].batches }; };
const lockDir = join(T, 'home', '.desk-autopilot', 'levers', 'evaluate.lock.d');
mkdirSync(lockDir, { recursive: true });
writeFileSync(join(lockDir, 'pid'), `${process.ppid}\n`);
t('AC15 a pass that finds the lock held does nothing', [evaluateDue({ now: NOW, configRoot, tz: 'UTC', rowsFor }).status, reads], ['busy', 0]);
rmSync(lockDir, { recursive: true, force: true });
const first = evaluateDue({ now: NOW, configRoot, tz: 'UTC', rowsFor });
const passes = [first.status, ...[1, 2, 3].map(() => evaluateDue({ now: NOW + 60_000, configRoot, tz: 'UTC', rowsFor }).status)];
t('AC15 the first of four passes evaluates; the rest find today done', passes, ['ran', 'not_due', 'not_due', 'not_due']);
const pooled = jsonl(join(T, 'home', '.desk-autopilot', 'levers', 'pooled-evals.jsonl'));
t('AC15 the pooled estimates are written once that day, across the four repos', [pooled.filter((p) => p.lever === 'wrappers').length, pooled.find((p) => p.lever === 'wrappers')?.n, pooled.find((p) => p.lever === null)?.repos.length], [1, { on: 32, off: 32, outcomes: { on: 32, off: 32 } }, 4]);
t('AC15 every repo got its rows from that one run', ['one', 'two', 'three', 'four'].map((n) => evalsOf(`acme__${n}`).filter((x) => x.lever === 'wrappers').length), [1, 1, 1, 1]);
const unenrolledQ = evalsOf('acme__one').filter((x) => x.layer === 'quality-risk');
t('DS-1454 AC10 the daily run reads each row\'s trial: items: `auto` alone weighs no quality-risk lever', [unenrolledQ.length > 0, unenrolledQ.every((x) => x.reason_code === 'not_evaluated' && x.reason.includes('its levers row does not name trial:'))], [true, true]);
t('AC15 its line names what it did', /^levers evaluate: 64 lever row\(s\) across 4 repo\(s\); no change$/.test(first.line), true);
t('AC15 the next day it runs again', evaluateDue({ now: NOW + DAY, configRoot, tz: 'UTC', rowsFor }).status, 'ran');

// ---- review findings: each guarded -------------------------------------------------------------------------------------------------------------------
run([repo(A10, [])], NOW + DAY);
t('a settled lever still gets its daily row, so the board does not read it stale', [wrappersRow(A10).state, wrappersRow(A10).decision, wrappersRow(A10).reason_code], ['settled', 'hold', 'not_evaluated']);
const settledRows = evalsOf(A10).filter((x) => x.lever === 'wrappers');
t('that row keeps the evidence the lever was last weighed on', [wrappersRow(A10).n, wrappersRow(A10).cost, wrappersRow(A10).evidence_from], [settledRows.at(-2).n, settledRows.at(-2).cost, settledRows.at(-2).eval_id]);
const A10c = 'acme__smallholdback';
const early = append(A10c, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'adopted', eval_id: 'evl_v', evidence_file: 'levers-evidence/evl_v.jsonl', at: at(-29) });
run([repo(A10c, [
  ...Array.from({ length: 20 }, () => row(A10c, 'adopted', `${A10c}/wrappers/${early.id}`, { merged_at: null })),
  ...Array.from({ length: 5 }, () => row(A10c, 'holdback', `${A10c}/wrappers/${early.id}`)),
])]);
t('a breach on a holdback arm too small to revert on does not settle the lever', [wrappersRow(A10c).decision, wrappersRow(A10c).state, wrappersRow(A10c).reason_code], ['hold', 'adopted', 'holdback_running']);
const { costEstimate } = await import('../desk/bin/levers-evaluate.mjs');
const mix = [
  ...Array.from({ length: 5 }, (_, i) => ({ slug: 'a', on: true, cost: 10 * (1 + i * 0.01), size: 'S' })), ...Array.from({ length: 25 }, (_, i) => ({ slug: 'a', on: false, cost: 10 * (1 + (i % 5) * 0.01), size: 'S' })),
  ...Array.from({ length: 25 }, (_, i) => ({ slug: 'b', on: true, cost: 100 * (1 + (i % 5) * 0.01), size: 'S' })), ...Array.from({ length: 5 }, (_, i) => ({ slug: 'b', on: false, cost: 100 * (1 + i * 0.01), size: 'S' })),
];
t('the pooled cost fit adjusts for the repo each row came from', Math.abs(costEstimate(mix, { seed: 'x', scope: 'pooled' }).ratio - 1) < 0.05, true);
const A12c = 'acme__scanfailed';
const a12c = repo(A12c, arms(A12c, initial(A12c), 30, better.on, better.off));
writeFileSync(join(stateOf(A12c), 'post-merge.jsonl'), `${JSON.stringify({ kind: 'scan', at: at(-1), complete: false, why: 'gh run list failed' })}\n`);
run([a12c]);
t('a post-merge watch whose latest scan failed adopts nothing', [wrappersRow(A12c).decision, wrappersRow(A12c).reason_code], ['hold', 'evidence_incomplete']);
const { failedRuns } = await import('../desk/bin/phase0-report.mjs');
let ghCalls = 0;
const listed = failedRuns({ repo: 'acme/x', since: NOW, jobs: false, gh: () => { ghCalls += 1; return { status: 0, stdout: JSON.stringify([{ databaseId: 1, headBranch: 'b1' }, { databaseId: 2, headBranch: 'b2' }]) }; } });
t('red CI for the evaluation is one list call, no per-run view', [ghCalls, listed.runs.map((r) => r.branch)], [1, ['b1', 'b2']]);
{
  // A round the recorder noted missing stays a gap until a line at its head and round is recorded, and
  // is read whether or not the ticket has a findings file at all.
  const { withOutcomes } = await import('../desk/bin/levers-evaluate.mjs');
  const st = join(T, 'gaps-state');
  mkdirSync(join(st, 'workers'), { recursive: true });
  writeFileSync(join(st, 'post-merge.jsonl'), `${JSON.stringify({ kind: 'scan', at: at(-1), complete: true })}\n`);
  const H1 = 'a'.repeat(40);
  const H2 = 'b'.repeat(40);
  const put = (key, findings, notes) => {
    if (findings) writeFileSync(join(st, 'workers', `${key}.findings.jsonl`), findings.map((l) => `${JSON.stringify({ ticket: key, ...l })}\n`).join(''));
    writeFileSync(join(st, 'workers', `${key}.runs.jsonl`), notes.map((n) => `${JSON.stringify({ ticket: key, ...n })}\n`).join(''));
  };
  const line = (head, round, reviewer = 'self', extra = {}) => ({ round, reviewer, head, p0: 0, p1: 0, p2: 0, fixed: 0, carried: false, ...extra });
  put('G-1', [line(H1.slice(0, 12), 1)], [{ findings_missing: { head: H2, round: 1 } }]);
  put('G-2', [line(H2.slice(0, 12), 1, 'pr')], [{ findings_missing: { head: H2, round: 1 } }]);
  put('G-3', null, [{ findings_missing: { head: H2, round: 1 } }]);
  put('G-4', [line(H2, 1, 'pr', { from: H1, carried: true })], [{ findings_missing: { head: H2, round: 1 } }]);
  put('G-5', null, []);
  const rows = ['G-1', 'G-2', 'G-3', 'G-4', 'G-5'].map((key) => ({ key, batch: 'gaps', state: 'parked', merged_at: null }));
  const got = withOutcomes(rows, [{ name: 'gaps', state: st }]).rows.map((r) => r.review_p0_p1);
  t('a lost PR round is not cleared by a self-review line at the same round number, only by one at its head', got.slice(0, 2), [null, 0]);
  t('a parked ticket whose only round was lost, with no findings file, is a gap, not clean', got[2], null);
  t('a carried line does not clear a lost round', got[3], null);
  t('a parked ticket with no rounds and no notes counts none', got[4], 0);
  // DS-1438 AC9: each round that ran seats in shadow adds what they confirmed and what of it the arm missed.
  put('S-1', [line(H1, 1, 'self', { shadow_confirmed: 1, shadow_missed: 1 }), line(H2, 2, 'pr', { shadow_confirmed: 2, shadow_missed: 0 }), line(H2, 2, 'pr', { from: H1, carried: true, shadow_confirmed: 5, shadow_missed: 5 })], []);
  put('S-2', [line(H1, 1)], []);
  const sh = withOutcomes(['S-1', 'S-2'].map((key) => ({ key, batch: 'gaps', state: 'parked', merged_at: null })), [{ name: 'gaps', state: st }]).rows;
  t('DS-1438 AC9 a ticket\'s shadow rounds sum, a carried line left out; one with none carries no shadow figures',
    sh.map((r) => [r.shadow_confirmed, r.shadow_missed]), [[3, 1], [undefined, undefined]]);

  // DS-1451: the codex seat's figures, summed over the rounds that printed them; none printed is no figure.
  const seatOf = (o) => ({ codex: o });
  put('X-1', [line(H1, 1, 'self', seatOf({ runs: 1, p0_p1: 1, unique: 1, confirmed: 3 })), line(H2, 1, 'pr', seatOf({ runs: 1, p0_p1: 0, unique: 1, confirmed: 1 })),
    line(H2, 2, 'pr', { from: H1, carried: true, ...seatOf({ runs: 1, p0_p1: 5, unique: 5, confirmed: 5 }) })], []);
  put('X-2', [line(H1, 1)], []);
  const x = withOutcomes(['X-1', 'X-2'].map((key) => ({ key, batch: 'gaps', state: 'parked', merged_at: null })), [{ name: 'gaps', state: st }]).rows
    .map((r) => [r.codex_runs, r.codex_p0_p1, r.codex_unique, r.codex_confirmed]);
  t('DS-1451 AC1 a ticket\'s codex runs, confirmed P0 and P1, unique and confirmed findings are its rounds\' sums, a carried line left out', x[0], [2, 1, 2, 4]);
  t('DS-1451 AC1 a ticket whose rounds printed none has no codex figure, never 0', x[1], [null, null, null, null]);
}
{
  // DS-1451 AC1: the codex lever's own guardrails read the on arm's rate over the off arm's, worse below 0.8.
  const { guardrailEstimates, GUARDS } = await import('../desk/bin/levers-evaluate.mjs');
  const cRow = (on, runs, p0p1, unique, confirmed) => ({ slug: 'acme__c', on, codex_runs: runs, codex_p0_p1: p0p1, codex_unique: unique, codex_confirmed: confirmed });
  const arm = (on, n, f) => Array.from({ length: n }, (_, i) => cRow(on, ...f(i)));
  const names = ['codex-p0-p1', 'codex-unique-share'];
  t('DS-1451 AC1 both are floors at 0.8', names.map((k) => [GUARDS[k].kind, GUARDS[k].below, GUARDS[k].margin]), [['ratio', true, 0.8], ['ratio', true, 0.8]]);
  const same = [...arm(true, 45, (i) => [2, i % 2, 1, 4]), ...arm(false, 45, (i) => [2, i % 2, 1, 4])];
  const ok = guardrailEstimates(same, { seed: 's', minN: 40, names });
  t('DS-1451 AC1 an on arm finding as much as the off arm reads within the limit', ok.map((g) => [g.name, g.est, g.status]), [['codex-p0-p1', 1, 'ok'], ['codex-unique-share', 1, 'ok']]);
  const fewer = [...arm(true, 45, () => [2, 0, 0, 4]), ...arm(false, 45, () => [2, 2, 2, 4])];
  const bad = guardrailEstimates(fewer, { seed: 's', minN: 40, names });
  t('DS-1451 AC1 an on arm whose Codex seat finds and alone finds far less is breached', bad.map((g) => [g.name, g.est, g.status]), [['codex-p0-p1', 0, 'breached'], ['codex-unique-share', 0, 'breached']]);
  const more = [...arm(true, 45, () => [2, 2, 2, 4]), ...arm(false, 45, (i) => [2, i % 2, i % 2, 4])];
  t('DS-1451 AC1 one finding more is never worse', guardrailEstimates(more, { seed: 's', minN: 40, names }).map((g) => g.status), ['ok', 'ok']);
  t('DS-1451 a ticket with no codex figure is left out, not read as 0', guardrailEstimates([...same, ...arm(true, 10, () => [null, null, null, null])], { seed: 's', minN: 40, names }).map((g) => g.est), [1, 1]);
  // The sequential test counts each rate over its denominator, as the estimate does: half the on arm's
  // tickets with every codex seat dead (no runs, nothing confirmed), the rest finding as much per run and
  // alone as the off arm, is no harm, though the on arm finds half as much per ticket.
  const dead = [...arm(true, 90, (i) => (i % 2 ? [2, 2, 1, 2] : [0, 0, 0, 0])), ...arm(false, 90, () => [2, 2, 2, 4])];
  t('DS-1451 dead seats on the on arm never cross either guardrail\'s sequential test while its rates hold', guardrailEstimates(dead, { seed: 's', minN: 40, names }).map((g) => [g.name, g.est, g.status, g.sprt?.crossed]),
    [['codex-p0-p1', 1, 'ok', false], ['codex-unique-share', 1, 'ok', false]]);
}
{
  // A red main its workflow has since gone green on is not counted against the ticket.
  const { withOutcomes } = await import('../desk/bin/levers-evaluate.mjs');
  const st = join(T, 'recovered-state');
  mkdirSync(st, { recursive: true });
  const rec = (kind, ticket, id) => ({ kind, ticket, pr: 1, merged_at: at(-3), run: { id }, ...(kind === 'red_recovered' ? { green: { id: id + 1 } } : {}), at: at(-2) });
  writeFileSync(join(st, 'post-merge.jsonl'), [rec('red_main', 'R-1', 10), rec('red_recovered', 'R-1', 10), rec('red_main', 'R-1', 20), rec('red_recovered', 'R-2', 30),
    { kind: 'scan', at: at(-1), complete: true }].map((l) => `${JSON.stringify(l)}\n`).join(''));
  const rows = ['R-1', 'R-2'].map((key) => ({ key, batch: 'rec', state: 'done', merged_at: null }));
  t('a red main later recovered, or recorded recovered, does not count; one not recovered does', withOutcomes(rows, [{ name: 'rec', state: st }]).rows.map((r) => r.post_merge), [1, 0]);
}
{
  // A finished, merged ticket moves to the queue's archive (queue-store.mjs archiveDone): it is still evidence.
  const { repoRows } = await import('../desk/bin/levers-evaluate.mjs');
  const dir = join(T, 'archived-batch');
  mkdirSync(dir, { recursive: true });
  const queue = join(dir, 'queue.json');
  writeFileSync(queue, JSON.stringify({ tickets: {} }));
  const added = new Date(NOW - 3 * DAY).toISOString();
  writeFileSync(join(dir, 'queue.archive.json'), JSON.stringify({ tickets: { 'Z-1': {
    key: 'Z-1', state: 'done', added_at: added, merged_at: new Date(NOW - 2 * DAY).toISOString(), result: { pr: 7 }, branch: 'feat/Z-1',
    levers: { set: ['wrappers'], arms: { wrappers: 'on' }, trial_ids: { wrappers: 'acme__arch/wrappers/initial' }, fp: {}, block: null, at: added },
  } } }));
  const gh = () => ({ status: 0, stdout: JSON.stringify([{ databaseId: 1, headBranch: 'feat/Z-1' }, { databaseId: 2, headBranch: 'other' }]) });
  const got = repoRows({ slug: 'acme__arch', ghRepo: 'acme/arch', now: NOW, batches: [{ name: 'b', queue, state: join(dir, 'state') }], gh });
  t('an archived ticket is an evidence row, its red CI matched by its branch', got.rows.map((r) => [r.key, r.ci_reds]), [['Z-1', 1]]);
}

// ---- DS-644: each adopt or revert is a decision, listed on the digest and overridden from it ----------------------------------------------------
{
  const { checkin, override, leverChanges, DEFAULT_TIMES } = await import('../desk/bin/digest.mjs');
  const { applyTrips } = await import('../desk/bin/levers-trips.mjs');
  const { leverStatesIn } = await import('../desk/bin/levers-auto.mjs');
  const HOUR = 3_600_000;
  const BIN = new URL('../desk/bin', import.meta.url).pathname;
  const decisionsOf = (slug) => jsonl(join(stateOf(slug), 'decisions.jsonl')).filter((d) => d.lever && !d.override_of);
  const entry = (slug) => {
    const queue = join(T, 'q', slug, 'queue.json');
    mkdirSync(join(T, 'q', slug), { recursive: true });
    writeFileSync(queue, JSON.stringify({ batch: 'b', tickets: {} }));
    return { slug, batch: null, state: stateOf(slug), queue };
  };
  const TRIPS = 'acme__trips';
  mkdirSync(stateOf(TRIPS), { recursive: true });
  const list = [entry(A1), entry(A5), entry(TRIPS)];
  const dir = join(T, 'digest');
  const dig = (h) => checkin({ times: DEFAULT_TIMES, now: new Date(NOW + h * HOUR), dir, list, bin: BIN, self: A1, promote: () => null, checkJira: () => null });
  const leversOf = (page) => { const s = page.indexOf('## Levers\n'); return s < 0 ? null : page.slice(s, page.indexOf('\n## ', s + 1) < 0 ? undefined : page.indexOf('\n## ', s + 1)).trim().split('\n'); };

  const [d1] = decisionsOf(A1);
  t('DS-644 AC3 the adopt is one engineering decision in the repo\'s decisions log', decisionsOf(A1).map((d) => [d.lever, d.category, d.chose, d.lever_event]), [['wrappers', 'engineering', 'on', a1t[0].id]]);
  const [d2] = decisionsOf(A5);
  t('DS-644 AC3 a revert is one too, with off chosen', decisionsOf(A5).map((d) => [d.lever, d.category, d.chose]), [['wrappers', 'engineering', 'off']]);

  const r1 = await dig(12);
  const p1 = readFileSync(r1.page, 'utf8');
  const l1 = leversOf(p1);
  const adoptLine = l1?.find((l) => l.startsWith('- [ ] adopted wrappers in adopts'));
  t('DS-644 AC1 the Levers line names the lever, the repo, the mechanism and cost changes with their intervals, the tickets per arm and the guardrails',
    /^- \[ \] adopted wrappers in adopts: permission denials per start -\d+% \(90%: -\d+% to -\d+%\), cost per ticket [+-]?\d+% \([+-]?\d+% to [+-]?\d+%\), 30 vs 30 tickets, no guardrail moved · id `[0-9a-f]{16}` · override: `node \S+digest\.mjs override acme__adopts [0-9a-f]{16} off`$/.test(adoptLine ?? ''), true);
  t('DS-644 AC1 it carries the decision\'s id', adoptLine?.includes(`id \`${d1.id}\``), true);
  t('DS-644 AC1 and raises no needs-you item', [eventsOf(A1, 'needs_you').length, p1.includes('### Questions'), p1.includes('### Decisions taken')], [0, false, false]);
  t('DS-644 AC11 the section\'s last line opens the Levers page', l1?.at(-1), `open: file://${join(T, 'home', '.desk-autopilot', 'levers', 'index.html')}`);
  t('DS-644 AC11 and the digest builds the page it links', existsSync(join(T, 'home', '.desk-autopilot', 'levers', 'index.html')), true);
  t('DS-644 a push for lever changes alone counts their repos', /lever change\(s\) across 2 repo\(s\)/.test(r1.push?.text ?? ''), true);
  t('DS-644 the revert is listed with its reason', l1?.some((l) => l.startsWith('- [ ] reverted wrappers in maximum (no benefit at maximum sample): ')), true);

  t('DS-644 AC2 no lever change since the last digest, no Levers section', leversOf(readFileSync((await dig(36)).page, 'utf8')), null);

  // A hard trip in another repo, and the adopt overridden off and the revert on.
  applyTrips({ slug: TRIPS, trips: [{ lever: 'wrappers', trip: 'audit-p0', ticket: 'T-900', file: join(stateOf(TRIPS), 'post-merge.jsonl'), line: 3, why: 'its PR #9 was reverted after merging', defect: 'a P0', from: 'trial' }], now: NOW + 40 * HOUR });
  t('DS-644 AC3 a trip is a decision too, naming its ticket', decisionsOf(TRIPS).map((d) => [d.lever, d.category, d.chose, d.ticket]), [['wrappers', 'engineering', 'off', 'T-900']]);
  t('DS-644 an override takes only on or off', [override({ slug: A1, id: d1.id, choice: 'maybe', dir, list }).ok, eventsOf(A1, 'override').length], [false, 0]);
  const o1 = override({ slug: A1, id: d1.id, choice: 'off', dir, list, now: new Date(NOW + 41 * HOUR) });
  t('DS-644 AC12 overriding the adopt off appends one override event, actor ben, with the decision id', [o1.ok, eventsOf(A1, 'override').map((e) => [e.actor, e.decision_id, e.to, e.value])], [true, [['ben', d1.id, 'overridden', 'off']]]);
  t('DS-644 AC4 the lever\'s state reads overridden', leverStatesIn(read(A1).events).wrappers.state, 'overridden');
  const values = { 'worker-location': 'local' };
  const n1 = assignPin('NEXT-1', { slug: A1, size: 'S', states: AUTO, frozen: false, random: seededRandom(1), now: new Date(NOW + 42 * HOUR), values });
  t('DS-644 AC4 the next ticket admitted there has it pinned off, with no arm', [n1.assigned, n1.pin.set.includes('wrappers'), Object.hasOwn(n1.pin.arms, 'wrappers')], [true, false, false]);
  t('DS-644 the same decision cannot be overridden twice', override({ slug: A1, id: d1.id, choice: 'on', dir, list }).ok, false);
  t('DS-644 AC8 overriding the revert on', override({ slug: A5, id: d2.id, choice: 'on', dir, list, now: new Date(NOW + 41 * HOUR) }).ok, true);
  const n2 = assignPin('NEXT-2', { slug: A5, size: 'S', states: AUTO, frozen: false, random: seededRandom(2), now: new Date(NOW + 42 * HOUR), values });
  t('DS-644 AC8 the next ticket admitted there has it pinned on and its state reads overridden', [n2.pin.set.includes('wrappers'), Object.hasOwn(n2.pin.arms, 'wrappers'), leverStatesIn(read(A5).events).wrappers.state], [true, false, 'overridden']);

  const page3 = (await dig(60)).page;
  const l3 = leversOf(readFileSync(page3, 'utf8'));
  t('DS-644 AC9 a hard-trip revert names the trip and the ticket',
    l3?.find((l) => l.includes('in trips')), `- [ ] reverted wrappers in trips on a hard trip, audit-p0 on T-900: its PR #9 was reverted after merging (${join(stateOf(TRIPS), 'post-merge.jsonl')}:3) · id \`${decisionsOf(TRIPS)[0].id}\` · override: \`node ${join(BIN, 'digest.mjs')} override ${TRIPS} ${decisionsOf(TRIPS)[0].id} on\``);
  t('DS-644 each override is listed too', l3?.filter((l) => l.startsWith('- overridden ')), [`- overridden wrappers off in adopts by ben (decision \`${d1.id}\`)`, `- overridden wrappers on in maximum by ben (decision \`${d2.id}\`)`]);

  // A lever log with an unreadable line is one admission would not read, so it takes no override.
  const tripLog = logFile(TRIPS);
  const tripBody = readFileSync(tripLog, 'utf8');
  writeFileSync(tripLog, `${tripBody}not an event\n`);
  const [dt] = decisionsOf(TRIPS);
  const refused = override({ slug: TRIPS, id: dt.id, choice: 'on', dir, list, now: new Date(NOW + 61 * HOUR) });
  t('DS-644 an override is refused while the lever log has an unreadable line', [refused.ok, /unreadable line/.test(refused.why ?? ''), eventsOf(TRIPS, 'override').length], [false, true, 0]);
  writeFileSync(tripLog, tripBody);
  const o3 = override({ slug: TRIPS, id: dt.id, choice: 'on', dir, list, now: new Date(NOW + 61 * HOUR) });
  const p3 = readFileSync(page3, 'utf8');
  t('DS-644 the override ticks the lever\'s line on the latest digest and takes its command off', [o3.ok, o3.marked, leversOf(p3)?.some((l) => l.startsWith('- [x] reverted wrappers in trips') && !l.includes('override: ') && l.includes('overridden to **on**'))], [true, true, true]);

  // An adopt that lands in the log after a digest passed its time, with no decision written for it.
  append(TRIPS, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'every adopt condition held', eval_id: 'late', evidence_file: 'late.json', at: new Date(NOW + 59.5 * HOUR).toISOString() });
  // A failed build a supervisor's refresh recorded moments ago: the digest's own refresh skips it on
  // unchanged inputs, and the digest still says the page could not be rebuilt.
  refreshLevers();
  const buildFile = join(T, 'home', '.desk-autopilot', 'levers', 'build.json');
  const goodBuild = readFileSync(buildFile, 'utf8');
  writeFileSync(buildFile, JSON.stringify({ ...JSON.parse(goodBuild), attempted_at: new Date().toISOString(), failed: { at: new Date().toISOString(), error: { file: null, line: null, message: 'x' }, where: 'adopts lever-evals.jsonl line 3' } }));
  const l4 = leversOf(readFileSync((await dig(84)).page, 'utf8'));
  t('DS-654 a build failure a recent refresh recorded is still named in the digest',
    l4?.some((l) => l.includes('the Levers page could not be rebuilt, so it may be out of date: adopts lever-evals.jsonl line 3')), true);
  writeFileSync(buildFile, goodBuild);
  const late = decisionsOf(TRIPS).find((d) => d.chose === 'on');
  t('DS-644 an event that landed after the last digest passed its time is listed by the next, with its decision recorded then',
    [!!late, l4?.some((l) => l.startsWith('- [ ] adopted wrappers in trips') && l.includes(`id \`${late?.id}\``))], [true, true]);
  t('DS-644 and only once', leversOf(readFileSync((await dig(108)).page, 'utf8')), null);

  // An override whose run stopped after its lever log event and before its decision log entry.
  const decFile = join(stateOf(TRIPS), 'decisions.jsonl');
  const decBody = readFileSync(decFile, 'utf8');
  const lost = decBody.split('\n').filter((l) => !l.includes(`"override_of":"${dt.id}"`)).join('\n');
  writeFileSync(decFile, lost);
  const again = override({ slug: TRIPS, id: dt.id, choice: 'on', dir, list, now: new Date(NOW + 120 * HOUR) });
  t('DS-644 a retried override finishes its decision entry and writes no second override event',
    [again.ok, eventsOf(TRIPS, 'override').length, again.entry?.at === eventsOf(TRIPS, 'override')[0]?.at], [true, 1, true]);
  writeFileSync(decFile, lost);
  const flip = override({ slug: TRIPS, id: dt.id, choice: 'off', dir, list, now: new Date(NOW + 121 * HOUR) });
  t('DS-644 and one to the other value is refused', [flip.ok, /already overridden on/.test(flip.why ?? ''), eventsOf(TRIPS, 'override').length], [false, true, 1]);
  writeFileSync(decFile, decBody);

  // A trip stamped after the override's own time, written to the log first: the override still holds.
  const RACE = 'acme__race';
  mkdirSync(stateOf(RACE), { recursive: true });
  applyTrips({ slug: RACE, trips: [{ lever: 'wrappers', trip: 'audit-p0', ticket: 'T-901', file: join(stateOf(RACE), 'post-merge.jsonl'), line: 1, why: 'reverted', defect: 'a P0', from: 'trial' }], now: NOW + 100 * HOUR });
  const [dr] = decisionsOf(RACE);
  const raced = override({ slug: RACE, id: dr.id, choice: 'on', dir, list: [...list, entry(RACE)], now: new Date(NOW + 99 * HOUR) });
  t('DS-644 an override written after a later-stamped trip is not replayed before it',
    [raced.ok, leverStatesIn(read(RACE).events).wrappers.state, leverStatesIn(read(RACE).events).wrappers.value], [true, 'overridden', 'on']);
  t('DS-644 a first override is not superseded', raced.superseded, false);
  // Its decision entry lost, then the lever set the other way by another decision: the retry says so.
  const raceDec = join(stateOf(RACE), 'decisions.jsonl');
  append(RACE, { kind: 'override', lever: 'wrappers', actor: 'ben', reason_code: 'ben_override', reason: 'set off by hand', from: 'overridden', to: 'overridden', value: 'off', decision_id: 'other', at: new Date(NOW + 101 * HOUR).toISOString() });
  writeFileSync(raceDec, readFileSync(raceDec, 'utf8').split('\n').filter((l) => !l.includes(`"override_of":"${dr.id}"`)).join('\n'));
  const stale = override({ slug: RACE, id: dr.id, choice: 'on', dir, list: [...list, entry(RACE)], now: new Date(NOW + 102 * HOUR) });
  t('DS-644 a retried override another change has since replaced says it is superseded, writing no event',
    [stale.ok, stale.superseded, eventsOf(RACE, 'override').length, leverStatesIn(read(RACE).events).wrappers.value], [true, true, 2, 'off']);

  // A repo with only named batches lists no standing entry until its decision log exists.
  const NAMED = 'acme__named';
  append(NAMED, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'every adopt condition held', eval_id: 'named', evidence_file: 'named.json', at: new Date(NOW + 130 * HOUR).toISOString() });
  const named = leverChanges({ list: [{ slug: NAMED, batch: 'b1', state: join(stateOf(NAMED), 'batches', 'b1'), queue: join(T, 'q', NAMED, 'queue.json') }], now: new Date(NOW + 131 * HOUR) });
  t('DS-644 a lever change in a repo with only named batches records its decision in the repo\'s own log and lists its command',
    [named.changes.length, /override: `node \S+ override acme__named [0-9a-f]{16} off`$/.test(named.changes[0]?.line ?? ''), decisionsOf(NAMED).length], [1, true, 1]);

  run([repo(A1, a1rows)], NOW + 2 * DAY);
  t('DS-644 AC5 an overridden lever is not evaluated, so evidence that would adopt it leaves it overridden', [wrappersRow(A1).state, wrappersRow(A1).reason_code, transitionOf(A1).length, leverStatesIn(read(A1).events).wrappers.state], ['overridden', 'not_evaluated', 1, 'overridden']);
}

// ---- the rule itself ------------------------------------------------------------------------------------------------------------------------------
t('the rule: no cost interval (a singular fit) does not adopt', decide({ ...{ state: 'trial', n: { on: 40, off: 40 }, minN: 30, maxN: 150, now: NOW, holdbackWeeks: 4 }, mechanism: { metric: 'm', min_benefit: -0.25, est: -0.6, p_benefit: 1 }, cost: { ratio: null, lo90: null, hi90: null }, guardrails: [{ status: 'ok' }] }).reason_code, 'adopt_conditions_unmet');
const ok = { status: 'ok' };
const good = { mechanism: { metric: 'm', min_benefit: -0.25, est: -0.6, lo90: -0.7, hi90: -0.5, p_benefit: 1 }, cost: { ratio: 0.95, lo90: 0.9, hi90: 0.99 }, time: { ratio: 0.97, lo90: 0.9, hi90: 1.03, hours: { on: 5.8, off: 6 }, n: { on: 40, off: 40 } }, guardrails: [ok, ok] };
const base = { state: 'trial', n: { on: 40, off: 40 }, minN: 30, maxN: 150, now: NOW, holdbackWeeks: 4 };
// DS-1070 AC7: kept only if cheaper and no slower.
{
  const cheaper = { ...good, cost: { ratio: 0.9, lo90: 0.85, hi90: 0.95 } };
  const timedN = { on: 40, off: 40 };
  const slower = decide({ ...base, ...cheaper, time: { ratio: 1.2, lo90: 1.1, hi90: 1.31, hours: { on: 7.2, off: 6 }, n: timedN } });
  t('DS-1070 AC7 a cheaper lever that is slower is held, never kept', [slower.decision, slower.reason_code], ['hold', 'adopt_conditions_unmet']);
  t('DS-1070 AC7 and its reason names time', slower.reason, 'time per ticket ratio 1.20× (90%: 1.10× to 1.31×; median 7.2h on, 6.0h off) does not rule out 1.05× slower');
  t('DS-1070 AC7 a time interval reaching 1.05 holds too', decide({ ...base, ...cheaper, time: { ratio: 1, lo90: 0.9, hi90: 1.05, n: timedN } }).decision, 'hold');
  const fewTimed = decide({ ...base, ...cheaper, time: { ...cheaper.time, ratio: 1, lo90: 1, hi90: 1, n: { on: 1, off: 1 } } });
  t('DS-1070 AC7 too few timed tickets on a side holds, as too few tickets does', [fewTimed.decision, /time per ticket has 1 of 30 timed tickets in the smaller arm/.test(fewTimed.reason)], ['hold', true]);
  t('DS-1070 AC7 with no time recorded nothing is kept', /time per ticket is not recorded/.test(decide({ ...base, ...cheaper, time: null }).reason), true);
  const kept = decide({ ...base, ...cheaper });
  t('DS-1070 AC7 cheaper and no slower is kept, its reason naming time', [kept.decision, /time per ticket ratio 0\.97× \(0\.90× to 1\.03×\) under 1\.05×/.test(kept.reason)], ['adopt', true]);
  const { timeEstimate } = await import('../desk/bin/levers-evaluate.mjs');
  const h = (on, hours, o = {}) => ({ slug: 's', on, merged_at: at(0), start_records: [{ at: at(-hours / 24) }], ...o });
  const te = timeEstimate([h(true, 4), h(true, 6), h(true, 8), h(false, 8), h(false, 10), h(false, 12), h(true, 1, { start_records: [{}] }), h(false, 1, { reworked: true }), h(false, 1, { merged_at: null })], { seed: 'x', scope: 'repo' });
  t('DS-1070 AC5 each side\'s median hours, from first start to merge', te.hours, { on: 6, off: 10 });
  t('DS-1070 AC5 the ratio of the medians', te.ratio, 0.6);
  t('DS-1070 AC5 a ticket with no start, no merge or reworked is left out and counted', te.n, { on: 3, off: 3, excluded: { no_start: 1, reworked: 1, not_merged: 1 } });
  t('DS-1070 AC7 the row carries the time margin', [te.margin, DECISION_RULE.time_ratio_max], [1.05, 1.05]);
}
// A lever adopts on cost only with its ratio's upper bound below 1.00.
{
  const costing = (hi90) => decide({ ...base, ...good, cost: { ratio: 0.95, lo90: 0.9, hi90 } });
  t('DS-1621 AC1 an upper bound of 0.99 adopts', costing(0.99).decision, 'adopt');
  const even = costing(1);
  t('DS-1621 AC2 an upper bound of exactly 1.00 does not adopt, and its line says why', [even.decision, even.reason_code, even.reason], ['hold', 'adopt_conditions_unmet', 'cost ratio 0.95× (90%: 0.90× to 1.00×) does not rule out 1.00×']);
  t('DS-1621 AC3 an upper bound of 1.02 does not adopt', [costing(1.02).decision, costing(1.02).reason_code], ['hold', 'adopt_conditions_unmet']);
}
t('the rule: a guardrail only watching does not adopt', decide({ ...base, ...good, guardrails: [ok, { status: 'watching' }] }).reason_code, 'adopt_conditions_unmet');
t('the rule: a lever with no registered minimum never adopts', decide({ ...base, ...good, mechanism: { ...good.mechanism, min_benefit: null, p_benefit: null } }).reason_code, 'adopt_conditions_unmet');
t('the rule: a breach below the revert floor holds', decide({ ...base, ...good, n: { on: DECISION_RULE.revert_min_per_arm - 1, off: 20 }, guardrails: [{ name: 'acceptance', status: 'breached', p_worse: 1 }] }).reason_code, 'below_min_sample');
{
  // DS-1453: a guardrail past its margin holds for harm only once its sequential test crosses, bounded or not.
  const n40 = { on: 20, off: 23 };
  const ciReds = (hi90, crossed) => ({ name: 'ci-reds', est: 5.75, lo90: 2.1, hi90, margin: 1.25, p_worse: 0.95, status: 'breached', sprt: { rule: 'sprt', statistic: crossed ? 5.2 : 2.2, boundary: 4.79, crossed } });
  const loose = decide({ ...base, ...good, n: n40, guardrails: [ciReds(null, true)] });
  t('a crossed test with no upper bound on the estimate holds for harm, naming the guardrail', [loose.decision, loose.to ?? null, loose.reason_code, /red CI runs|CI|5\.2/i.test(loose.reason)], ['hold', null, 'held_for_harm', true]);
  const firm = decide({ ...base, ...good, n: n40, guardrails: [ciReds(9.4, false)] });
  t('a guardrail past its margin whose test has not crossed neither reverts nor adopts', [firm.decision, firm.to ?? null, firm.reason_code === 'held_for_harm'], ['hold', null, false]);
  // A valued lever's lead value is the one held for harm, ahead of another value's adopt, so Ben is asked.
  const { leadValue } = await import('../desk/bin/levers-evaluate.mjs');
  const adopting = { d: { decision: 'adopt', reason_code: 'adopt_all_conditions' }, mechanism: { est: 0.5 } };
  t('a value held for harm leads over another value\'s adopt', leadValue({ a: adopting, b: { d: loose, mechanism: { est: 0.9 } } }), 'b');
  t('and over a value merely holding', leadValue({ a: { d: firm, mechanism: { est: 0.1 } }, b: { d: loose, mechanism: { est: 0.8 } } }), 'b');
}
t('the rule: frozen trials hold', decide({ ...base, ...good, frozen: true }).reason_code, 'freeze');

// ---- DS-646: the quality-risk layer adopts on audit evidence, and a pair of kept levers is tried together ----------------
{
  const { ENTRIES, loadRegistry } = await import('../desk/bin/lever-registry.mjs');
  const { pairTrial } = await import('../desk/bin/levers-auto.mjs');
  // review-reuse with a minimum set, so its evidence can meet every adopt condition.
  const QR = loadRegistry({ ...ENTRIES, 'review-reuse': { ...ENTRIES['review-reuse'], mechanism: { ...ENTRIES['review-reuse'].mechanism, minimum: 0.3, minimum_set: true } } });
  const byHand = (slug, lever, to, when) => append(slug, { kind: 'override', lever, to, actor: 'ben', reason_code: 'ben_override', reason: `${lever} ${to} by hand`, at: when });
  // review-reuse acts at Stage 7, so its rows carry the Stage 7 redos phase0-report counts on every ticket.
  const qrow = (slug, key, arm, tid, o = {}) => row(slug, arm, tid, { cost: around(arm === 'on' ? 9 : 10), review_rounds: arm === 'on' ? 1 : 3, stage7_redos: 0, pin: { set: arm === 'on' ? key.split('+') : [], arms: { [key]: arm }, trial_ids: { [key]: tid }, fp: null }, ...o });
  const qarms = (slug, key, tid, n) => [...Array.from({ length: n }, () => qrow(slug, key, 'on', tid)), ...Array.from({ length: n }, () => qrow(slug, key, 'off', tid))];
  const evalQ = (repos) => evaluate({ repos, now: NOW, tz: 'UTC', root: join(T, `pooled-q-${++seq}`), frozen: false, fingerprints: FP, registry: QR });
  const rowOf = (slug, lever) => evalsOf(slug).filter((x) => x.lever === lever).at(-1);
  const audit = (slug, tid, o = {}) => writeFileSync(join(stateOf(slug), 'audit.jsonl'), `${JSON.stringify({ v: 1, at: at(-2), repo: slug, ticket: 'T-a', trial_id: tid, reviewer: 'audit', p0: 0, p1: 0, usd: 4.2, ...o })}\n`);
  const queued = (slug, tid, state) => writeFileSync(join(stateOf(slug), 'audit-queue.json'), JSON.stringify({ v: 1, trials: {}, items: { 'T-q': { ticket: 'T-q', trial_id: tid, lever: 'review-reuse', state } } }));

  // AC6: 40 per arm meeting every condition, no audit recorded from the repo: stays on trial.
  const Q6 = 'acme__q6';
  const tr6 = byHand(Q6, 'review-reuse', 'trial', at(-30));
  const tid6 = `${Q6}/review-reuse/${tr6.id}`;
  evalQ([repo(Q6, qarms(Q6, 'review-reuse', tid6, 40))]);
  const q6 = rowOf(Q6, 'review-reuse');
  t('AC6 no audit recorded in the repo: it stays on trial', [q6.decision, q6.state, q6.reason_code, transitionOf(Q6, 'review-reuse').length], ['hold', 'trial', 'audit_missing', 0]);
  t('AC6 the mechanism, cost and guardrails alone would adopt it', [q6.mechanism.p_benefit >= 0.9, q6.cost.hi90 < 1, q6.guardrails.every((g) => g.status === 'ok')], [true, true, true]);
  t('AC6 the row carries the audit counts and says what it needs', [q6.audits, /no blind audit/.test(q6.reason)], [{ recorded: 0, pending: 0 }, true]);
  const Q6b = 'acme__q6b';
  const tr6b = byHand(Q6b, 'review-reuse', 'trial', at(-30));
  const tid6b = `${Q6b}/review-reuse/${tr6b.id}`;
  const r6b = repo(Q6b, qarms(Q6b, 'review-reuse', tid6b, 40));
  audit(Q6b, `${Q6}/review-reuse/other`);
  evalQ([r6b]);
  t('AC6 an audit of another trial is not this one\'s evidence', rowOf(Q6b, 'review-reuse').reason_code, 'audit_missing');
  const Q6c = 'acme__q6c';
  const tr6c = byHand(Q6c, 'review-reuse', 'trial', at(-30));
  const tid6c = `${Q6c}/review-reuse/${tr6c.id}`;
  const r6c = repo(Q6c, qarms(Q6c, 'review-reuse', tid6c, 40));
  audit(Q6c, tid6c, { p0: null, p1: null, findings_missing: true });
  evalQ([r6c]);
  t('AC6 an audit that ended with no findings line measured nothing: it stays on trial', [rowOf(Q6c, 'review-reuse').reason_code, rowOf(Q6c, 'review-reuse').audits.recorded], ['audit_missing', 0]);

  // AC7: audits due and deferred hold the adopt until they are recorded.
  const Q7 = 'acme__q7';
  const tr7 = byHand(Q7, 'review-reuse', 'trial', at(-30));
  const tid7 = `${Q7}/review-reuse/${tr7.id}`;
  const r7 = repo(Q7, qarms(Q7, 'review-reuse', tid7, 40));
  audit(Q7, tid7);
  queued(Q7, tid7, 'deferred');
  evalQ([r7]);
  const q7 = rowOf(Q7, 'review-reuse');
  t('AC7 an audit due and deferred: no adopt', [q7.decision, q7.state, q7.reason_code, q7.audits], ['hold', 'trial', 'audits_pending', { recorded: 1, pending: 1 }]);
  t('AC7 the next change names the audits', /due audit/.test(q7.next.needs), true);
  const Q7c = 'acme__q7c';
  const tr7c = byHand(Q7c, 'review-reuse', 'trial', at(-30));
  const tid7c = `${Q7c}/review-reuse/${tr7c.id}`;
  const r7c = repo(Q7c, qarms(Q7c, 'review-reuse', tid7c, 40));
  audit(Q7c, tid7c);
  queued(Q7c, tid7c, 'failed');
  evalQ([r7c]);
  t('AC7 an audit whose spawn failed for good is not waited on', [rowOf(Q7c, 'review-reuse').decision, rowOf(Q7c, 'review-reuse').audits], ['adopt', { recorded: 1, pending: 0 }]);
  const Q7b = 'acme__q7b';
  const tr7b = byHand(Q7b, 'review-reuse', 'trial', at(-30));
  const tid7b = `${Q7b}/review-reuse/${tr7b.id}`;
  const r7b = repo(Q7b, qarms(Q7b, 'review-reuse', tid7b, 40));
  audit(Q7b, tid7b);
  evalQ([r7b]);
  t('AC7 with the audits recorded and none due, the quality-risk lever adopts', [rowOf(Q7b, 'review-reuse').decision, transitionOf(Q7b, 'review-reuse').map((e) => [e.from, e.to])], ['adopt', [['trial', 'adopted']]]);

  // A trial whose audited P0s lead by the margin that turns it off, its sides not evenly audited yet, is
  // held where it would adopt; one P0 up, it still adopts.
  const auditRowsOf = (slug, tid, list) => writeFileSync(join(stateOf(slug), 'audit.jsonl'), list.map(([ticket, arm, p0]) => `${JSON.stringify({ v: 1, at: at(-2), repo: slug, ticket, arm, trial_id: tid, reviewer: 'audit', p0, p1: 0, usd: 4.2 })}\n`).join(''));
  const TWO_UP = [['T-a', 'off', 0], ['T-b', 'on', 1], ['T-c', 'on', 1]];
  const onP0s = (slug, list) => {
    const tid = `${slug}/review-reuse/${byHand(slug, 'review-reuse', 'trial', at(-30)).id}`;
    const r = repo(slug, qarms(slug, 'review-reuse', tid, 40));
    auditRowsOf(slug, tid, list);
    evalQ([r]);
    return rowOf(slug, 'review-reuse');
  };
  const p2 = onP0s('acme__p0two', TWO_UP);
  t('DS-2067 a trial two audited P0s up is not adopted while its sides are uneven', [p2.decision, p2.state, p2.reason_code, transitionOf('acme__p0two', 'review-reuse').length], ['hold', 'trial', 'audit_p0_held', 0]);
  // The second P0 is recorded after evaluate read the audits and before it writes the adopt, as above.
  const PL = 'acme__p0late';
  const tidL = `${PL}/review-reuse/${byHand(PL, 'review-reuse', 'trial', at(-30)).id}`;
  const rL = repo(PL, qarms(PL, 'review-reuse', tidL, 40));
  auditRowsOf(PL, tidL, TWO_UP.slice(0, 2));
  const reuse = QR['review-reuse'];
  const lateP0 = { ...reuse, ramp: { ...reuse.ramp, get holdback() { auditRowsOf(PL, tidL, TWO_UP); return reuse.ramp.holdback; } } };
  evaluate({ repos: [rL], now: NOW, tz: 'UTC', root: join(T, `pooled-q-${++seq}`), frozen: false, fingerprints: FP, registry: { ...QR, 'review-reuse': lateP0 } });
  t('DS-2067 a second P0 recorded while the adopt is being written stops it', [rowOf(PL, 'review-reuse').decision, rowOf(PL, 'review-reuse').reason_code, transitionOf(PL, 'review-reuse').length], ['hold', 'audit_p0_held', 0]);
  t('DS-2067 one audited P0 up it still adopts',onP0s('acme__p0one', TWO_UP.slice(0, 2)).decision, 'adopt');

  // A quality-risk lever reverted from its trial is weighed under the same audit gate, on the trial its
  // tickets drew under; one a blind audit's P0 reverted never adopts again.
  const revertedFrom = (slug, reasonCode, kind = 'transition') => {
    const tr = byHand(slug, 'review-reuse', 'trial', at(-60));
    const tid = `${slug}/review-reuse/${tr.id}`;
    append(slug, { kind, lever: 'review-reuse', from: 'trial', to: 'reverted', actor: kind === 'trip' ? 'audit' : 'levers-auto', reason_code: reasonCode, reason: 'reverted', at: at(-20),
      ...(kind === 'trip' ? { ticket: 'T-p0', trip: 'audit-p0', evidence_file: '/x/audit.jsonl', evidence_line: 1 } : { eval_id: 'evl_r', evidence_file: 'levers-evidence/evl_r.jsonl' }) });
    return { tid, r: repo(slug, qarms(slug, 'review-reuse', tid, 40)) };
  };
  const QR1 = 'acme__qr1';
  const r1 = revertedFrom(QR1, 'max_sample_no_adopt');
  evalQ([r1.r]);
  t('reverted quality-risk lever, no audit recorded: it does not adopt', [rowOf(QR1, 'review-reuse').decision, rowOf(QR1, 'review-reuse').reason_code, rowOf(QR1, 'review-reuse').audits], ['hold', 'audit_missing', { recorded: 0, pending: 0 }]);
  const QR2 = 'acme__qr2';
  const r2 = revertedFrom(QR2, 'max_sample_no_adopt');
  audit(QR2, r2.tid);
  evalQ([r2.r]);
  t('reverted quality-risk lever, its trial audited: it adopts', [rowOf(QR2, 'review-reuse').decision, transitionOf(QR2, 'review-reuse').map((e) => [e.from, e.to]).at(-1)], ['adopt', ['reverted', 'adopted']]);
  const QR3 = 'acme__qr3';
  const r3 = revertedFrom(QR3, 'audit_p0', 'trip');
  audit(QR3, r3.tid);
  evalQ([r3.r]);
  t('reverted by a blind audit\'s P0: it never adopts again', [rowOf(QR3, 'review-reuse').decision, /blind audit found a P0/.test(rowOf(QR3, 'review-reuse').reason)], ['hold', true]);

  // AC12: arm_share_7d is the share of the repo's last 7 days of admitted tickets that carried it.
  const assign = (slug, key, set, when) => append(slug, { kind: 'assign', actor: 'levers-auto', reason_code: 'assigned_at_admission', reason: `${key} drew`, ticket: key, set, arms: {}, trial_ids: {}, at: when });
  for (let i = 0; i < 10; i++) assign(Q6b, `A-${i}`, i < 3 ? ['review-reuse'] : ['memory'], at(-1));
  assign(Q6b, 'A-old', ['review-reuse'], at(-9));
  const Q12 = 'acme__q12';
  const tr12 = byHand(Q12, 'review-reuse', 'trial', at(-30));
  for (let i = 0; i < 10; i++) assign(Q12, `A-${i}`, i < 3 ? ['review-reuse'] : ['memory'], at(-1));
  assign(Q12, 'A-old', ['review-reuse'], at(-9));
  evalQ([repo(Q12, qarms(Q12, 'review-reuse', `${Q12}/review-reuse/${tr12.id}`, 10))]);
  t('AC12 the row holds arm_share_7d: 3 of the 10 tickets admitted in the last 7 days carried it', rowOf(Q12, 'review-reuse').arm_share_7d, 0.3);

  // AC10: the pair trial of two kept alone, 40 per arm meeting the rule with audit evidence: the pair becomes the default.
  const Q10 = 'acme__q10';
  byHand(Q10, 'codex', 'adopted', at(-60));
  byHand(Q10, 'review-reuse', 'settled', at(-40));
  const pt = pairTrial({ slug: Q10, events: read(Q10).events, states: AUTO, values: null, registry: QR, now: NOW });
  t('AC10 the repo runs a pair trial of the two', [pt?.key, pt?.state], ['codex+review-reuse', 'trial']);
  // codex guards its seat's findings (DS-1451), so the pair's rounds record its seat's figures, alike on both arms.
  const seat = { codex: { runs: 1, p0_p1: 1, unique: 1, confirmed: 2 } };
  const r10 = repo(Q10, qarms(Q10, pt.key, pt.id, 40), seat);
  evalQ([r10]);
  const q10a = rowOf(Q10, pt.key);
  t('AC10 no audit of the pair yet: it holds', [q10a.decision, q10a.reason_code, eventsOf(Q10, 'pair').length], ['hold', 'audit_missing', 0]);
  const Q10b = 'acme__q10b';
  byHand(Q10b, 'codex', 'adopted', at(-60));
  byHand(Q10b, 'review-reuse', 'settled', at(-40));
  const ptb = pairTrial({ slug: Q10b, events: read(Q10b).events, states: AUTO, values: null, registry: QR, now: NOW });
  const Q10c = 'acme__q10c';
  byHand(Q10c, 'codex', 'adopted', at(-60));
  byHand(Q10c, 'review-reuse', 'settled', at(-40));
  const ptc = pairTrial({ slug: Q10c, events: read(Q10c).events, states: AUTO, values: null, registry: QR, now: NOW });
  const r10c = repo(Q10c, qarms(Q10c, ptc.key, ptc.id, 40), seat);
  auditRowsOf(Q10c, ptc.id, TWO_UP);
  evalQ([r10c]);
  t('DS-2067 nor is a pair trial two audited P0s up', [rowOf(Q10c, ptc.key).decision, rowOf(Q10c, ptc.key).reason_code, eventsOf(Q10c, 'pair').length], ['hold', 'audit_p0_held', 0]);
  const r10b = repo(Q10b, qarms(Q10b, ptb.key, ptb.id, 40), seat);
  audit(Q10b, ptb.id);
  evalQ([r10b]);
  const q10 = rowOf(Q10b, ptb.key);
  t('AC10 with audit evidence the pair is adopted', [q10.decision, q10.state, q10.reason_code, q10.pair], ['adopt', 'adopted', 'adopt_all_conditions', ['codex', 'review-reuse']]);
  const pe = eventsOf(Q10b, 'pair');
  t('AC10 one pair event, trial to adopted, citing the evaluation', pe.map((e) => [e.levers, e.from, e.to, e.trial_id, e.eval_id === q10.eval_id]), [[['codex', 'review-reuse'], 'trial', 'adopted', ptb.id, true]]);
  t('AC10 the pair is the repo\'s default from then on', pairTrial({ slug: Q10b, events: read(Q10b).events, states: AUTO, values: null, registry: QR, now: NOW }).state, 'adopted');
  const pin = assignPin('N-1', { slug: Q10b, size: 'S', states: AUTO, random: seededRandom(1), now: new Date(NOW), inFlight: [], values: { 'worker-location': 'local' }, registry: QR }).pin;
  t('AC10 the next ticket carries both, with no pair arm', [['codex', 'review-reuse'].every((l) => pin.set.includes(l)), pin.arms[ptb.key] ?? null], [true, null]);
  t('AC10 a pair adopt needs no mechanism of its own', decide({ ...base, ...good, mechanism: null, pair: true, audits: { recorded: 1, pending: 0 } }).decision, 'adopt');
  const { leverChanges: pairChanges } = await import('../desk/bin/digest.mjs');
  const pairLines = pairChanges({ list: [{ slug: Q10b, state: stateOf(Q10b) }], now: new Date(NOW + 3_600_000) }).changes.map((c) => c.line);
  t('AC10 the digest lists the pair adopt as the repo\'s new default', pairLines.some((l) => l.startsWith('adopted codex with review-reuse together in q10b, now its default')), true);

  // A pair trial ended on a guardrail with no estimate is put to Ben, and his "test it again"
  // runs the trial again under a new trial id.
  const { GUARDRAILS: GR } = await import('../desk/bin/lever-registry.mjs');
  const { spendsNeedsYou } = await import('../desk/bin/lever-log.mjs');
  const pairEnd = (slug, ptx, est) => append(slug, { kind: 'pair', levers: ptx.levers, pair: ptx.key, trial_id: ptx.id, from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_review_p0_p1',
    reason: 'review P0 and P1 findings per ticket worse than its margin with 97% probability', eval_id: 'evl_p', evidence_file: 'levers-evidence/evl_p.jsonl', at: at(-3),
    guardrails: [{ name: 'acceptance', est: 0.1, p_worse: 0.05, status: 'ok' }, { name: 'review-p0-p1', scope: 'repo', est, lo90: null, hi90: null, margin: 1.25, p_worse: 0.9725, status: 'breached' }] });
  const kept2 = (slug) => { byHand(slug, 'codex', 'adopted', at(-60)); byHand(slug, 'review-reuse', 'settled', at(-40)); return pairTrial({ slug, events: read(slug).events, states: AUTO, values: null, registry: QR, now: NOW }); };
  const pairAsks = (slug) => eventsOf(slug, 'needs_you').filter((x) => x.reason_code === 'pair_revert_no_figure');
  const P1 = 'acme__pairvoid';
  const pt1 = kept2(P1);
  const end1 = pairEnd(P1, pt1, null);
  t('the pair trial reads ended before', pairTrial({ slug: P1, events: read(P1).events, states: AUTO, values: null, registry: QR, now: NOW }).state, 'reverted');
  evalQ([repo(P1, [])]);
  const ask = pairAsks(P1)[0];
  t('DS-1084 AC1 the void pair end raises one needs-you item on the pair, naming it', [pairAsks(P1).length, ask?.pair, ask?.levers, ask?.revert_id, ask?.lever ?? null], [1, pt1.key, pt1.levers, end1.id, null]);
  t('DS-1084 AC1 it names the check, says why the end no longer counts, and asks leave ended or test again',
    [ask?.reason.includes(GR['review-p0-p1'].metric), /had no figure/.test(ask?.reason), /no longer counts/.test(ask?.reason), /Leave the pair ended, or test it again\?$/.test(ask?.reason), /null/.test(ask?.reason)], [true, true, true, true, false]);
  evaluate({ repos: [repo(P1, [])], now: NOW + DAY, tz: 'UTC', root: join(T, `pooled-q-${++seq}`), frozen: false, fingerprints: FP, registry: QR });
  t('DS-1084 AC1 it is raised once per end', pairAsks(P1).length, 1);

  const P2 = 'acme__pairfigured';
  pairEnd(P2, kept2(P2), 1.6);
  evalQ([repo(P2, [])]);
  t('DS-1084 a pair end on a guardrail with an estimate raises nothing', pairAsks(P2).length, 0);
  const P3 = 'acme__pairmoved';
  pairEnd(P3, kept2(P3), null);
  byHand(P3, 'codex', 'off', at(-1));
  evalQ([repo(P3, [])]);
  t('DS-1084 a void pair end whose lever has changed since raises nothing', pairAsks(P3).length, 0);
  // Another lever kept ahead of one moves the repo's pair on: the old pair's end is not put to Ben, since
  // levers decide would refuse its pair.
  const P5 = 'acme__pairpassed';
  byHand(P5, 'review-reuse', 'adopted', at(-60));
  byHand(P5, 'effort', 'adopted', at(-50));
  const pt5 = pairTrial({ slug: P5, events: read(P5).events, states: AUTO, values: null, registry: QR, now: NOW });
  pairEnd(P5, pt5, null);
  byHand(P5, 'codex', 'adopted', at(-1));
  evalQ([repo(P5, [])]);
  t('DS-1084 a void end of a pair another lever has since moved ahead of raises nothing',
    [pt5.key, pairTrial({ slug: P5, events: read(P5).events, states: AUTO, values: null, registry: QR, now: NOW }).key, pairAsks(P5).length], ['effort+review-reuse', 'codex+review-reuse', 0]);
  // Settling an adopted lever keeps it kept: the pair stays ended under the same id, so it is still asked.
  const P4 = 'acme__pairsettled';
  const pt4 = kept2(P4);
  pairEnd(P4, pt4, null);
  const settle = byHand(P4, 'codex', 'settled', at(-1));
  const pt4b = pairTrial({ slug: P4, events: read(P4).events, states: AUTO, values: null, registry: QR, now: NOW });
  t('DS-1084 settling a kept lever leaves the pair ended under the same id', [pt4b.state, pt4b.id], ['reverted', pt4.id]);
  t('DS-1084 so it does not spend a pair item', spendsNeedsYou({ pair: pt4.key, levers: pt4.levers }, settle ?? read(P4).events.at(-1)), false);
  evalQ([repo(P4, [])]);
  t('DS-1084 a void pair end whose lever was only settled since is still put to Ben', pairAsks(P4).length, 1);
  append(P4, { kind: 'pair', levers: pt4.levers, pair: pt4.key, trial_id: pt4.id, from: 'reverted', to: 'reverted', actor: 'ben', reason_code: 'ben_override', reason: 'left ended by hand', at: at(1), decision_id: 'd4' });
  const left = pairChanges({ list: [{ slug: P4, state: stateOf(P4) }], now: new Date(NOW + 2 * DAY) }).changes.map((c) => c.line);
  t('DS-1084 the digest words Ben\'s off as leaving the trial ended, not as a new end', left.includes('left the trial of codex with review-reuse together ended in pairsettled, by ben (decision `d4`)'), true);

  // AC2: Ben's "test it again", a pair event to trial naming the trial it restarts.
  const again = append(P1, { kind: 'pair', levers: pt1.levers, pair: pt1.key, restarts: pt1.id, from: 'reverted', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'tested again by hand', at: at(1), decision_id: 'd1' });
  const pt2 = pairTrial({ slug: P1, events: read(P1).events, states: AUTO, values: null, registry: QR, now: NOW });
  t('DS-1084 AC2 after Ben tests it again, the pair trial runs under a new trial id', [pt2.state, pt2.id !== pt1.id, pt2.id], ['trial', true, `${pt1.id}/${again.id}`]);
  t('DS-1084 AC2 his call spends the needs-you item', spendsNeedsYou(ask, again), true);
  evaluate({ repos: [repo(P1, qarms(P1, pt2.key, pt2.id, 5))], now: NOW + 2 * DAY, tz: 'UTC', root: join(T, `pooled-q-${++seq}`), frozen: false, fingerprints: FP, registry: QR });
  const again1 = evalsOf(P1).filter((x) => x.lever === pt2.key).at(-1);
  t('DS-1084 AC2 the next evaluation weighs the pair trial again under the new id', [again1?.state, again1?.trial_id, again1?.n.on, again1?.n.off], ['trial', pt2.id, 5, 5]);
  t('DS-1084 AC2 and raises no second item for the old end', pairAsks(P1).length, 1);
  const pin2 = assignPin('N-2', { slug: P1, size: 'S', states: AUTO, random: () => 0, now: new Date(NOW), inFlight: [], values: { 'worker-location': 'local' }, registry: QR }).pin;
  t('DS-1084 AC2 a ticket admitted now draws the pair under the new id', pin2.trial_ids[pt2.key], pt2.id);
  const restarted = pairChanges({ list: [{ slug: P1, state: stateOf(P1) }], now: new Date(NOW + 2 * DAY) }).changes.map((c) => c.line);
  t('DS-1084 the digest words Ben\'s call as the trial started again', restarted.some((l) => l === 'started the trial of codex with review-reuse together again in pairvoid, by ben (decision `d1`)'), true);
}

// ---- a lever with more than two arms: each value weighed against the baseline ------------------------------
{
  const { ENTRIES, loadRegistry } = await import('../desk/bin/lever-registry.mjs');
  const { leverStatesIn } = await import('../desk/bin/levers-auto.mjs');
  const VR = loadRegistry({ ...ENTRIES, wrappers: { ...ENTRIES.wrappers, values: ['one-at-a-time', 'batched', 'mixed'], baseline: 'one-at-a-time' } });
  const evalV = (repos) => evaluate({ repos, now: NOW, tz: 'UTC', root: join(T, `pooled-v-${++seq}`), frozen: false, fingerprints: FP, registry: VR });
  // `n` rows on each value; `o[value](i)` gives each row's overrides.
  const valueRows = (slug, n, o = {}) => ['one-at-a-time', 'batched', 'mixed'].flatMap((v) => Array.from({ length: n }, (_, i) => row(slug, v, initial(slug), o[v]?.(i) ?? {})));
  const V1 = 'acme__valued';
  evalV([repo(V1, valueRows(V1, 30, { batched: better.on }))]);
  const v1 = wrappersRow(V1);
  t('valued: each value is reported against the baseline', Object.keys(v1.values), ['batched', 'mixed']);
  t('valued: each value carries its metric, cost and guardrails', Object.values(v1.values).every((x) => x.mechanism && x.cost && x.guardrails.length === 6 && x.n.on === 30 && x.n.off === 30), true);
  t('valued: the value that beat the baseline adopts, the other holds', [v1.values.batched.decision, v1.values.mixed.decision], ['adopt', 'hold']);
  t('valued: the lever adopts that value', [v1.decision, v1.state, v1.value, v1.baseline], ['adopt', 'adopted', 'batched', 'one-at-a-time']);
  t('valued: the row\'s figures are that value\'s against the baseline', [v1.n.on, v1.n.off, v1.mechanism.est === v1.values.batched.mechanism.est], [30, 30, true]);
  const v1t = transitionOf(V1);
  t('valued: one transition to adopted, carrying the value', v1t.map((e) => [e.from, e.to, e.value]), [['trial', 'adopted', 'batched']]);
  t('valued: the lever\'s state is read back with its adopted value', leverStatesIn(read(V1).events, VR).wrappers.value, 'batched');
  const V2 = 'acme__valued-none';
  evalV([repo(V2, valueRows(V2, 30))]);
  const v2 = wrappersRow(V2);
  t('valued: no value beats the baseline, so it holds on the baseline', [v2.decision, v2.state, v2.reason_code, transitionOf(V2).length], ['hold', 'trial', 'adopt_conditions_unmet', 0]);
  t('valued: and the hold names the value and the baseline', /^(batched|mixed) against one-at-a-time: /.test(v2.reason), true);
  const V3 = 'acme__valued-breach';
  const parks = (i) => ({ parks: 7, parks_by_class: { 'agent mistake': 6 + (i % 3) } });
  const calm = (i) => ({ parks: 1, parks_by_class: { 'agent mistake': i % 3 } });
  evalV([repo(V3, valueRows(V3, 12, { 'one-at-a-time': calm, batched: calm, mixed: parks }))]);
  const v3 = wrappersRow(V3);
  t('valued: a crossed test on one value holds the lever for harm, naming that value', [v3.decision, v3.state, v3.value, v3.reason_code], ['hold', 'trial', 'mixed', 'held_for_harm']);
  t('valued: and moves it nowhere', transitionOf(V3).length, 0);
  // A value held for harm holds the lever, though another value would adopt.
  const V4 = 'acme__valued-breach-adopt';
  evalV([repo(V4, valueRows(V4, 30, { 'one-at-a-time': calm, batched: (i) => ({ ...better.on(i), ...calm(i) }), mixed: parks }))]);
  const v4 = wrappersRow(V4);
  t('valued: one value adopts while another is held for harm, and the hold wins',
    [v4.values.batched.decision, v4.values.mixed.reason_code, v4.decision, v4.state, v4.value, transitionOf(V4).length], ['adopt', 'held_for_harm', 'hold', 'trial', 'mixed', 0]);
  // Two values weighed at once: each must clear 1 - 0.1 / 2.
  t('valued: with two values beside the baseline, each needs 95%', v1.p_required, 0.95);
  const near = { ...good, mechanism: { ...good.mechanism, p_benefit: 0.92 } };
  t('valued: a benefit that clears 90% but not 95% does not adopt', [decide({ ...base, ...near }).decision, decide({ ...base, ...near, probability: 0.95 }).decision], ['adopt', 'hold']);
  t('valued: and the hold says what each value needs', /under the 95% each of its values needs/.test(decide({ ...base, ...near, probability: 0.95 }).reason), true);
}

// ---- question handling: weighed on asking tickets, by ask dollars, with interruptions guarded --------------
{
  const { recordAsks } = await import('../desk/bin/ask-ledger.mjs');
  const { queueDifference } = await import('../desk/bin/queue-ledger.mjs');
  const QH = 'question-handling';
  const VALUES = ['batched', 'one-at-a-time', 'mixed'];
  const SINCE = at(-15);
  const qrow = (slug, arm, o = {}) => row(slug, arm, null, { cost: around(arm === 'one-at-a-time' ? 9 : 10), pin: { set: arm === 'batched' ? [] : [QH], arms: { [QH]: arm }, trial_ids: { [QH]: `${slug}/${QH}/initial` }, fp: null }, ...o });
  // One repo: `n` asking tickets per value, each asking `count` times (once by default), plus two that
  // asked nothing; `ask[value](i)` gives each ask's figures: { raise, act } dollars, `push` and `digest`
  // presentations (a digest listing carrying `share` of its push, as digest.mjs writes it: 1 unless given,
  // 0 when `silent`),
  // `by` its answerer, `complete` false for an unread raise.
  const qrepo = (slug, n, ask) => {
    const rows = VALUES.flatMap((v) => [...Array.from({ length: n }, () => qrow(slug, v)), qrow(slug, v), qrow(slug, v)]);
    const asking = VALUES.flatMap((v, k) => rows.filter((r) => r.pin.arms[QH] === v).slice(0, n).map((r, i) => ({ r, v, f: ask[v](i) })));
    const queue = join(T, 'queues', slug, 'queue.json');
    mkdirSync(join(T, 'queues', slug), { recursive: true });
    writeFileSync(queue, JSON.stringify({ version: 1, batch: 'b', tickets: Object.fromEntries(rows.map((r) => [r.key, { key: r.key, state: 'done', lane: 'A' }])) }));
    queueDifference(queue, { seed: true });
    const tok = (key, since, of, source, usd, complete = true) => ({ step: 'tokens', key, since, of, source, input: Math.round(usd * 1000), output: 10, cache_read: 0, cache_write: 0, usd, complete });
    recordAsks(queue, asking.flatMap(({ r, f }) => Array.from({ length: f.count ?? 1 }, (_, j) => new Date(Date.parse(SINCE) + j * 60_000).toISOString()).flatMap((since) => [
      { step: 'raised', key: r.key, since, kind: 'question', question: 'which?' },
      ...(f.push ? [{ step: 'presented', key: r.key, since, via: 'push', ref: `ask:${r.key}`, notification: `ask:${r.key}` }] : []),
      ...(f.digest ? [{ step: 'presented', key: r.key, since, via: 'digest', ref: `page-${r.key}-${since}`, notification: f.silent ? null : 'digest:slot', share: f.silent ? 0 : f.share === undefined ? 1 : f.share }] : []),
      { step: 'answered', key: r.key, since, by: f.by ?? 'decider', at: new Date(Date.parse(since) + f.latency * 1000) },
      { step: 'acted', key: r.key, since, round: 2 },
      tok(r.key, since, 'raise', 'log', f.raise, f.complete ?? true), tok(r.key, since, 'act', 'log', f.act),
      // The person answering from a shell spent nothing, as ask-ledger.mjs measure records it.
      ...(f.by === 'person' ? [tok(r.key, since, 'present', 'shell', 0)] : []),
    ])), { on: true, now: new Date(Date.parse(SINCE) + 3_600_000) });
    return { ...repo(slug, rows), batches: [{ name: null, state: stateOf(slug), queue }] };
  };
  const qhRow = (slug) => evalsOf(slug).filter((e) => e.lever === QH).at(-1);
  const wiggle = (i) => 0.01 * (i % 3);
  const dear = (i) => ({ raise: 0.4 + wiggle(i), act: 0.6, digest: 1, latency: 3600 * (1 + (i % 2)) });
  const cheap = (i) => ({ raise: 0.2 + wiggle(i), act: 0.3, push: 1, latency: 600, by: i % 3 ? 'person' : 'default' });
  const interruptions = (row, v) => row.values[v].guardrails.find((g) => g.name === 'interruptions');
  const QA1 = 'acme__qh-adopts';
  // Each one-at-a-time ask is pushed, and the digest lists it later too.
  run([qrepo(QA1, 30, { batched: dear, 'one-at-a-time': (i) => ({ ...cheap(i), digest: 1 }), mixed: dear })]);
  const q1 = qhRow(QA1);
  t('question handling: only the tickets that raised an ask are weighed', [q1.values['one-at-a-time'].n.on, q1.values['one-at-a-time'].n.off], [30, 30]);
  t('question handling: the metric is ask dollars per asking ticket', [q1.values['one-at-a-time'].mechanism.metric, Math.round(q1.values['one-at-a-time'].mechanism.est * 100)], ['ask dollars per asking ticket', -49]);
  t('question handling: interruptions per ticket are guarded beside the shared guardrails', q1.values['one-at-a-time'].guardrails.map((g) => g.name), ['acceptance', 'fix-tries-parks', 'ci-reds', 'review-p0-p1', 'post-merge', 'parked-hours', 'interruptions']);
  t('question handling: a pushed ask the digest later lists counts one interruption, as batched\'s one digest push does', interruptions(q1, 'one-at-a-time').est, 1);
  t('question handling: the arm 50% cheaper with as many interruptions is adopted', [q1.decision, q1.state, q1.value], ['adopt', 'adopted', 'one-at-a-time']);
  const rep = q1.ask_report;
  t('the report: one entry per arm', Object.keys(rep), ['batched', 'mixed', 'one-at-a-time']);
  t('the report: tokens and dollars per ticket by step', [rep.batched.steps.raise.usd_per_ticket, rep.batched.steps.act.usd_per_ticket, rep.batched.steps.present.usd_per_ticket, rep['one-at-a-time'].steps.act.tokens_per_ticket], [0.41, 0.6, 0, 310]);
  t('the report: pushes and digests per ticket', [rep.batched.pushes_per_ticket, rep.batched.digests_per_ticket, rep['one-at-a-time'].pushes_per_ticket, rep['one-at-a-time'].digests_per_ticket], [0, 1, 1, 1]);
  t('the report: the share of asks defaulted', [rep.batched.defaulted_share, rep['one-at-a-time'].defaulted_share], [0, 0.3333]);
  t('the report: the median answer latency', [rep.batched.median_latency_s, rep['one-at-a-time'].median_latency_s], [5400, 600]);
  // Three pushed asks a ticket where batched's one ask has a digest push of its own: the guardrail's test crosses.
  const QA2 = 'acme__qh-noisy';
  run([qrepo(QA2, 30, { batched: dear, 'one-at-a-time': (i) => ({ ...cheap(i), count: 3 }), mixed: dear })]);
  const q2 = qhRow(QA2);
  t('question handling: an arm with three times batched\'s interruptions holds the lever for harm', [q2.decision, q2.state, q2.reason_code], ['hold', 'trial', 'held_for_harm']);
  t('question handling: and the hold says which guardrail', /^one-at-a-time against batched: interruptions per ticket \(each push, and each digest push shared among the asks it listed\) reads worse on the lever's arm/.test(q2.reason), true);
  // A digest listing counts the share of its push it was written with, and one sent with no push none.
  const QA4 = 'acme__qh-shared';
  run([qrepo(QA4, 30, { batched: (i) => ({ ...dear(i), share: 0.5 }), 'one-at-a-time': cheap, mixed: (i) => ({ ...dear(i), ...(i % 2 === 0 ? { silent: true, push: 1 } : { share: null }) }) })]);
  const q4 = qhRow(QA4);
  t('question handling: a digest listing counts the share of its push it was written with', interruptions(q4, 'one-at-a-time').est, 2);
  t('question handling: a listing with no push sent, or written with no share, counts none; a push counts one', interruptions(q4, 'mixed').est, 1);
  // An ask whose raise could not be read: its ticket stays an asking ticket but leaves the dollars.
  const QA3 = 'acme__qh-unread';
  run([qrepo(QA3, 30, { batched: (i) => ({ ...dear(i), complete: i >= 5 }), 'one-at-a-time': cheap, mixed: dear })]);
  const r3 = qhRow(QA3).ask_report.batched;
  t('question handling: a step read incomplete leaves the ticket out of that step and the dollars, never as 0', [r3.tickets, r3.steps.raise.tickets, r3.steps.act.tickets, r3.steps.raise.usd_per_ticket], [30, 25, 30, 0.4104]);
  t('question handling: and the mechanism weighs only the tickets whose asks cost is whole', Math.round(qhRow(QA3).values['one-at-a-time'].mechanism.est * 100), -50);
  t('question handling: only those count toward the sample, so 25 priced of 30 asking tickets is below the minimum', [qhRow(QA3).values['one-at-a-time'].n.off, qhRow(QA3).values['one-at-a-time'].decision, qhRow(QA3).values['one-at-a-time'].reason_code], [25, 'hold', 'below_min_sample']);
}

// ---- DS-1037 AC5: the handoff threshold's per-value report on its evaluation line ----------------------
{
  const HT = 'handoff-threshold';
  const hrow = (slug, v, cost, handoffs) => row(slug, v, null, { cost, handoffs, pin: { set: v === 'config' ? [] : [HT], arms: { [HT]: v }, trial_ids: { [HT]: `${slug}/${HT}/initial` }, fp: null } });
  const HS = 'acme__ht-report';
  const rows = ['config', '20', '30', '45'].flatMap((v, k) => Array.from({ length: 4 }, (_, i) => hrow(HS, v, 10 - k + (i % 2) * 0.5, k + (i % 2))));
  const parkedAt20 = Array.from({ length: 4 }, () => ({ ...hrow(HS, '20', 0, 0), merged_at: null, state: 'parked' }));
  run([repo(HS, [...rows, ...parkedAt20])]);
  const line = evalsOf(HS).filter((e) => e.lever === HT).at(-1);
  const rep = line?.handoff_report ?? {};
  t('AC5 the handoff threshold\'s evaluation line carries a report keyed by value', Object.keys(rep), ['20', '30', '45', 'config']);
  t('AC5 each value: its tickets, dollars per ticket and handoffs per ticket', [rep.config?.tickets, rep.config?.usd_per_ticket, rep.config?.handoffs_per_ticket, rep['45']?.usd_per_ticket, rep['45']?.handoffs_per_ticket], [4, 10.25, 0.5, 7.25, 3.5]);
  t('the report weighs merged tickets only: tickets parked at $0 make no value read cheaper', [rep['20']?.tickets, rep['20']?.usd_per_ticket], [4, 9.25]);
  t('no other lever\'s line carries one', evalsOf(HS).filter((e) => e.lever !== HT && e.handoff_report).length, 0);
  // In a holdback the arms are adopted and holdback: read as the adopted value and the baseline.
  const held = handoffReport([{ lever: HT, cost: 6, handoffs: 2, pin: { arms: { [HT]: 'adopted' } } }, { lever: HT, cost: 8, handoffs: 1, pin: { arms: { [HT]: 'holdback' } } }], '30', 'config');
  t('in a holdback, the report is keyed by the adopted value and the baseline, not on and off', JSON.stringify(held), JSON.stringify({ 30: { tickets: 1, usd_per_ticket: 6, handoffs_per_ticket: 2 }, config: { tickets: 1, usd_per_ticket: 8, handoffs_per_ticket: 1 } }));
}

// ---- DS-1036: a quality-risk model lever with three values, each weighed against config --------------
{
  const { ENTRIES, loadRegistry } = await import('../desk/bin/lever-registry.mjs');
  const WM = 'worker-model';
  const QV = loadRegistry({ ...ENTRIES, [WM]: { ...ENTRIES[WM], values: ['config', 'sonnet', 'haiku'] } });
  const S = 'acme__wm3';
  // Worker-model draws only XS and S tickets, so its rows alternate between the two.
  let n = 0;
  const band = () => (n++ % 2 ? 'XS' : 'S');
  const wrow = (v, cost) => row(S, 'off', null, { cost, size: band(), pin: { set: v === 'config' ? [] : [WM], arms: { [WM]: v }, trial_ids: { [WM]: `${S}/${WM}/initial` }, fp: null } });
  const rows = [['config', 10], ['sonnet', 6], ['haiku', 4]].flatMap(([v, c]) => Array.from({ length: 12 }, (_, i) => wrow(v, c + (i % 2) * 0.5)));
  evaluate({ repos: [repo(S, rows)], now: NOW, tz: 'UTC', root: join(T, `pooled-wm-${++seq}`), frozen: false, fingerprints: FP, registry: QV });
  const line = evalsOf(S).filter((e) => e.lever === WM).at(-1);
  t('DS-1036 a quality-risk lever with three values: each value but config is weighed against it', Object.keys(line?.values ?? {}).sort(), ['haiku', 'sonnet']);
  t('DS-1036 each at the probability its two values share', line?.p_required, 0.95);
  const rep = line?.value_report ?? {};
  t('DS-1036 AC4 its line carries a report per value: tickets and dollars per ticket', [Object.keys(rep).sort(), rep.config?.tickets, rep.config?.usd_per_ticket, rep.haiku?.usd_per_ticket], [['config', 'haiku', 'sonnet'], 12, 10.25, 4.25]);
  t('DS-1036 AC4 and each model\'s own decision against config, as its row weighed it', ['sonnet', 'haiku'].map((v) => !!rep[v]?.decision && rep[v].decision === line.values[v].decision && rep[v].reason === line.values[v].reason), [true, true]);
  t('DS-1036 the baseline carries no decision of its own', 'decision' in (rep.config ?? {}), false);
  t('DS-1036 only the model levers\' lines carry one', evalsOf(S).filter((e) => e.value_report).map((e) => e.lever).sort(), ['finder-model', 'text-model', WM]);

  // DS-1550 AC4: a trial whose row names sonnet alone is weighed on its own trial id, sonnet against
  // config, never on the tickets the full trial drew before.
  const SS = 'acme__wm-subset';
  const sid = `${SS}/${WM}/initial=sonnet`;
  const srow = (v, cost, tid) => row(SS, 'off', null, { cost, size: band(), pin: { set: v === 'config' ? [] : [WM], arms: { [WM]: v }, trial_ids: { [WM]: tid }, fp: null } });
  const subset = [['config', 10], ['sonnet', 6]].flatMap(([v, c]) => Array.from({ length: 12 }, (_, i) => srow(v, c + (i % 2) * 0.5, sid)));
  const before = [['config', 30], ['haiku', 1]].flatMap(([v, c]) => Array.from({ length: 12 }, () => srow(v, c, `${SS}/${WM}/initial`)));
  evaluate({ repos: [{ ...repo(SS, [...subset, ...before]), arms: { [WM]: ['sonnet'] } }], now: NOW, tz: 'UTC', root: join(T, `pooled-wm-${++seq}`), frozen: false, fingerprints: FP, registry: QV });
  const sline = evalsOf(SS).filter((e) => e.lever === WM).at(-1);
  t('DS-1550 AC4 a subset trial weighs only the arms it drew', [Object.keys(sline?.values ?? {}), sline?.p_required], [['sonnet'], DECISION_RULE.probability]);
  t('DS-1550 AC4 on its own tickets: none the full trial drew is counted', [sline?.values?.sonnet?.n?.on, sline?.values?.sonnet?.n?.off], [12, 12]);
  t('DS-1550 AC4 and its report, which the Levers page lists, names only those arms', Object.keys(sline?.value_report ?? {}).sort(), ['config', 'sonnet']);
}

// ---- DS-1634: a worker lever's arms are judged only where their starts are proven on their models ----------
{
  const { leverLine, excludedWhy } = await import('../desk/bin/levers-evaluate.mjs');
  const { startModels, isModel } = await import('../desk/bin/launched-model.mjs');
  const WM = 'worker-model';
  const CASES = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'worker-model-starts.json'), 'utf8'));
  // A merged ticket of repo `slug` whose starts are the fixture's `kind`, as phase0-report.mjs reads them,
  // sized XS or S in turn, the sizes worker-model draws.
  let n = 0;
  const ticket = (slug, kind, cost, tried = 'sonnet') => {
    const { arm, starts } = CASES[kind];
    const pin = { set: arm === 'config' ? [] : [WM], arms: { [WM]: arm }, trial_ids: { [WM]: `${slug}/${WM}/initial=${tried}` }, values: { [WM]: arm }, fp: null };
    const models = startModels(starts.map((s) => ({ sid: s.record.session, record: s.record, launched: s.init.model ?? null })), pin);
    return row(slug, 'off', null, { cost, size: n++ % 2 ? 'XS' : 'S', pin, start_records: starts.map((s, i) => ({ ...s.record, lever_fp: null, ...models[i] })),
      ...(kind === 'fallback' ? { pin_mismatch: true, worker_fallback_only: true } : {}) });
  };
  const weigh = (slug, counts) => {
    const rows = Object.entries(counts).flatMap(([kind, n]) => Array.from({ length: n }, (_, i) => ticket(slug, kind, (kind === 'baseline' ? 10 : 4) + (i % 5) * 0.1)));
    evaluate({ repos: [{ ...repo(slug, rows), arms: { [WM]: ['sonnet'] } }], now: NOW, tz: 'UTC', root: join(T, `pooled-1634-${++seq}`), frozen: false, fingerprints: FP });
    return evalsOf(slug).filter((e) => e.lever === WM).at(-1);
  };

  // These rows record no cost by stage, so worker-model's mechanism has no figure, and at the maximum
  // sample its evidence turns it off.
  const ok = weigh('acme__wm-proven', { baseline: 150, proven: 150 });
  t('DS-1634 AC5 with every start proven the lever is judged on its evidence', [ok.decision, ok.reason_code], ['revert', 'no_benefit_max_sample']);
  t('DS-1634 the arms\' starts are counted by what they are proven on', ok.arm_proof, { config: { starts: 150, proven: 150, fallbacks: 0, unproven: 0, other: 0 }, sonnet: { starts: 150, proven: 150, fallbacks: 0, unproven: 0, other: 0 } });

  const bar = weigh('acme__wm-bar', { baseline: 150, proven: 135, fallback: 15 });
  t('DS-1634 AC5 at 90% proven the lever is still judged', [bar.arm_proof.sonnet.proven, bar.decision], [135, 'revert']);
  t('DS-1634 AC4 a ticket that fell back keeps its cost in its assigned arm, and is counted as a fallback', [bar.n.on, bar.n.off, bar.cost_complete.sonnet, bar.arm_proof.sonnet.fallbacks], [150, 150, { tickets: 150, complete: 150 }, 15]);

  const short = weigh('acme__wm-short', { baseline: 150, proven: 134, fallback: 10, unproven: 6 });
  t('DS-1634 AC5 under 90% the lever holds, changing nothing', [short.decision, short.state, short.reason_code, transitionOf('acme__wm-short', WM).length], ['hold', 'trial', 'arm_model_unproven', 0]);
  t('DS-1634 AC5 naming the arm and its share', short.reason.startsWith('starts proven on their arm\'s model are under 90%: sonnet 89% (134 of 150), so its arms cannot be judged'), true);
  t('DS-1634 AC5 the reason code has its wording', reasonWording('arm_model_unproven') != null, true);
  t('DS-1634 AC2 a start whose session named no model is unproven, not a start on its arm', short.arm_proof.sonnet, { starts: 150, proven: 134, fallbacks: 10, unproven: 6, other: 0 });
  t('DS-1634 AC6 the printed line gives each arm its starts drawn, proven, fallen back and unproven', leverLine(short, 'wm-short').split('; starts on their arm\'s model: ')[1],
    'config 150 drawn, 150 proven, 0 fell back, 0 unproven; sonnet 150 drawn, 134 proven, 10 fell back, 6 unproven');
  t('DS-1634 AC6 no other lever\'s line carries it', evalsOf('acme__wm-short').filter((e) => e.arm_proof).map((e) => e.lever), [WM]);

  const low = weigh('acme__wm-escalated', { baseline: 60, escalated: 60 });
  t('DS-1634 an escalated try, whose model another step chose, is not counted in the arm', low.arm_proof.sonnet, { starts: 60, proven: 60, fallbacks: 0, unproven: 0, other: 0 });

  // Two repos on the trial, one of them on kimi alone, where every start fell back.
  const KIMI = CASES.endpoint.arm;
  const only = (slug, kind, n, cost, tried) => Array.from({ length: n }, (_, i) => ticket(slug, kind, cost + (i % 5) * 0.1, tried));
  const kimiFell = only('acme__wm-kimi', 'endpoint', 150, 4, KIMI).map((r) => ({ ...r, pin_mismatch: true, worker_fallback_only: true,
    start_records: r.start_records.map((s) => ({ ...s, launched_model: 'claude-opus-5-5', worker_fallback: true })) }));
  evaluate({ repos: [{ ...repo('acme__wm-sonnet', [...only('acme__wm-sonnet', 'baseline', 150, 10), ...only('acme__wm-sonnet', 'proven', 150, 4)]), arms: { [WM]: ['sonnet'] } },
    { ...repo('acme__wm-kimi', [...only('acme__wm-kimi', 'baseline', 150, 10, KIMI), ...kimiFell]), arms: { [WM]: [KIMI] } }],
  now: NOW, tz: 'UTC', root: join(T, `pooled-1634-${++seq}`), frozen: false, fingerprints: FP });
  const [onSonnet, onKimi] = ['acme__wm-sonnet', 'acme__wm-kimi'].map((s) => evalsOf(s).filter((e) => e.lever === WM).at(-1));
  t('DS-1634 AC5 an arm only another repo draws does not hold this one', [Object.keys(onSonnet.arm_proof), onSonnet.reason_code === 'arm_model_unproven'], [['config', 'sonnet'], false]);
  t('DS-1634 AC5 and holds the repo that draws it', [onKimi.reason_code, onKimi.reason.includes(`${KIMI} 0% (0 of 150)`)], ['arm_model_unproven', true]);

  const fellBack = { pin_mismatch: true, worker_fallback_only: true, cost: 1, cost_complete: true };
  t('DS-1634 AC4 only a worker lever keeps a ticket that fell back; every other lever leaves it out', [excludedWhy(fellBack, WM, null), excludedWhy(fellBack, 'text-model', null), excludedWhy(fellBack, null, null), excludedWhy({ ...fellBack, worker_fallback_only: undefined }, WM, null)],
    [null, 'pin_mismatch', 'pin_mismatch', 'pin_mismatch']);
  t('DS-1634 an alias is any model of its family, a full name itself or its dated release', [isModel('sonnet', 'claude-sonnet-5-5'), isModel('sonnet', 'claude-opus-5-5'), isModel('claude-sonnet-5-5', 'claude-sonnet-5-5-20261001'), isModel('claude-sonnet-5', 'claude-sonnet-5-5'), isModel('opencode-go/kimi-k3.1-pro', 'kimi-k3.1-pro')],
    [true, false, true, false, true]);

  // A recorded name's identity in a Models snapshot is by exact name, never the family match above.
  const { legacyIdentity } = await import('../desk/bin/launched-model.mjs');
  const endpoint = CASES.endpoint.starts[0].record;
  const snap = { models: [{ id: 'm1', release: 'kimi-k3.1-pro' }, { id: 'm2', release: 'claude-sonnet-5-5' }],
    routes: [{ id: 'r1', model_id: 'm1', provider: 'opencode-go', path: KIMI, effort: 'high' }, { id: 'r2', model_id: 'm1', provider: 'opencode-go', path: KIMI, effort: 'low' }, { id: 'r3', model_id: 'm2', provider: 'anthropic', path: 'claude-sonnet-5-5', effort: 'high' }] };
  const of = (model, runner, effort = 'high', routes = snap.routes) => { const i = legacyIdentity({ model, runner, effort, at: endpoint.at }, { ...snap, routes }); return [i.status, i.route_id ?? i.reason]; };
  t('DS-1871 a recorded endpoint start is its exact path at its own effort', of(endpoint.model, endpoint.endpoint.provider, endpoint.effort), ['resolved', 'r1']);
  t('DS-1871 a family name or a dated release no snapshot names is not guessed at', [of('sonnet', 'claude'), of('claude-sonnet-5-5-20261001', 'claude')], [['unresolved', 'unknown_name'], ['unresolved', 'unknown_name']]);
  t('DS-1871 a native start is its vendor\'s route, and none of another provider\'s', [of('claude-sonnet-5-5', 'claude'), of('claude-sonnet-5-5', 'opencode-go')], [['resolved', 'r3'], ['model_only', 'unknown_route']]);
  t('DS-1871 a recorded path is never another path of the same model, at an effort only that one has', of(KIMI, 'opencode-go', 'medium', [...snap.routes, { ...snap.routes[0], id: 'r5', path: `${KIMI}-fast`, effort: 'medium' }]), ['model_only', 'unknown_route']);
  t('DS-1871 a start two routes fit stays without one', of(KIMI, 'opencode-go', 'high', [...snap.routes, { ...snap.routes[0], id: 'r4' }]), ['model_only', 'ambiguous_route']);
}

// ---- DS-1633: the effort lever trials low against medium on one model, weighed per worker start --------------
{
  const { leverLine, workerUsd, effortStarts, excludedWhy, MECHANISMS } = await import('../desk/bin/levers-evaluate.mjs');
  const { effortProof, mismatchedArms } = await import('../desk/bin/launched-model.mjs');
  const EF = 'effort';
  const CASES = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'effort-starts.json'), 'utf8'));
  const r2 = (v) => (v == null ? v : Math.round(v * 100) / 100);
  // A merged ticket of repo `slug` of the fixture's `kind`, sized XS or S in turn, its cost scaled by `f`.
  let k = 0;
  const ticket = (slug, kind, f = 1, o = {}) => {
    const { arm, starts, cost_by_stage, row: rowFacts = {} } = CASES[kind];
    const pin = { set: arm === 'low' ? [EF] : [], arms: { [EF]: arm }, trial_ids: { [EF]: `${slug}/${EF}/initial` }, values: { [EF]: arm }, fp: null };
    const byStage = cost_by_stage.map((s) => ({ ...s, usd: s.usd * f }));
    return row(slug, 'off', null, { size: k++ % 2 ? 'XS' : 'S', pin, cost: byStage.reduce((a, s) => a + s.usd, 0), cost_by_stage: byStage,
      start_records: starts.map((s) => ({ at: at(-19), lever_fp: null, ...s })), ...rowFacts, ...o });
  };
  const weigh = (slug, counts, o = () => ({})) => {
    const rows = Object.entries(counts).flatMap(([kind, n]) => Array.from({ length: n }, (_, i) => ticket(slug, kind, 1 + (i % 5) * 0.01, o(kind, i))));
    evaluate({ repos: [repo(slug, rows)], now: NOW, tz: 'UTC', root: join(T, `pooled-1633-${++seq}`), frozen: false, fingerprints: FP });
    return evalsOf(slug).filter((e) => e.lever === EF).at(-1);
  };
  const one = (kind) => ticket('acme__ef-unit', kind);

  // AC2: the mechanism, from start records through to the decision line.
  t('DS-1633 AC2 the mechanism is worker-stage dollars over worker starts: a review round, Stage 7 and a Fable try are in neither',
    ['medium', 'low', 'low-resumed'].map((x) => [r2(workerUsd(one(x))), effortStarts(one(x))]), [[6, 1], [4, 1], [5, 2]]);
  t('DS-1633 AC2 it is the effort lever\'s mechanism', [MECHANISMS.effort.num === workerUsd, MECHANISMS.effort.den === effortStarts], [true, true]);
  const ok = weigh('acme__ef-ok', { medium: 150, low: 150 });
  t('DS-1633 AC2 the evaluation weighs low per worker start, a third under medium', [ok.values?.low?.mechanism?.metric, r2(ok.values?.low?.mechanism?.est)], ['worker-stage dollars per start', -0.33]);
  t('DS-1633 AC2 the registered minimum is that figure down 10%, and the line names it', [ok.values?.low?.mechanism?.min_benefit, leverLine(ok, 'ef-ok').includes(', weighed on worker-stage dollars per start, minimum down 10%')], [-0.1, true]);
  t('DS-1633 AC3 AC4 every worker start launched on its arm\'s effort and model: no mismatch, no hold for it', [ok.launch_proof, ok.reason_code === 'arm_launch_mismatch', /launched off their arm/.test(ok.reason)],
    [{ medium: { starts: 150, matched: 150, mismatched: 0, unrecorded: 0, effort: 0, model: 0 }, low: { starts: 150, matched: 150, mismatched: 0, unrecorded: 0, effort: 0, model: 0 } }, false, false]);

  // AC6: a mismatched start keeps its cost in its assigned arm and is counted on the decision line.
  const bar = weigh('acme__ef-bar', { medium: 150, low: 135, 'low-at-medium': 10, 'low-other-model': 3, 'low-fell-back': 2 });
  t('DS-1633 AC6 mismatched starts stay in their assigned arm, cost and all', [bar.n?.on, bar.n?.off, bar.n?.excluded?.pin_mismatch, bar.cost_complete.low], [150, 150, 0, { tickets: 150, complete: 150 }]);
  t('DS-1633 AC6 and are counted by why', bar.launch_proof.low, { starts: 150, matched: 135, mismatched: 15, unrecorded: 0, effort: 10, model: 5 });
  t('DS-1633 AC7 at 10% the lever is still judged', bar.reason_code === 'arm_launch_mismatch', false);
  t('DS-1633 AC6 the decision line counts them', [bar.reason.endsWith('; starts launched off their arm: medium 0 of 150, low 15 of 150 (10 on another effort, 5 on another model)'),
    leverLine(bar, 'ef-bar').endsWith('; worker starts launched off their arm: medium 0 of 150, low 15 of 150 (10 on another effort, 5 on another model)')], [true, true]);

  // AC7: over 10% of an arm's starts mismatched holds the lever, naming the arm and its share.
  const over = weigh('acme__ef-over', { medium: 150, low: 134, 'low-at-medium': 10, 'low-other-model': 4, 'low-unrecorded': 2 });
  t('DS-1633 AC7 over 10% the lever holds, changing nothing', [over.decision, over.state, over.reason_code, transitionOf('acme__ef-over', EF).length], ['hold', 'trial', 'arm_launch_mismatch', 0]);
  t('DS-1633 AC7 naming the arm and its share', over.reason.startsWith('starts launched off their arm\'s effort or model are over 10%: low 11% (16 of 150), so its arms cannot be judged'), true);
  t('DS-1633 AC7 the reason code has its wording', reasonWording('arm_launch_mismatch') != null, true);
  t('DS-1633 a start with no record is a mismatch, never a match', over.launch_proof.low.unrecorded, 2);
  t('DS-1633 no other lever\'s line carries the launch proof', evalsOf('acme__ef-over').filter((e) => e.launch_proof).map((e) => e.lever), [EF]);

  // Units the evaluation leans on.
  const pinOf = (arm, extra = {}) => ({ arms: { [EF]: arm }, ...extra });
  t('DS-1633 a ticket that carries a tried worker model is on another model, whatever its session says',
    effortProof([{ pin: pinOf('low', { set: [EF, 'worker-model'], values: { [EF]: 'low', 'worker-model': 'sonnet' } }), start_records: CASES.low.starts }], ['medium', 'low']).low, { starts: 1, matched: 0, mismatched: 1, unrecorded: 0, effort: 0, model: 1 });
  t('DS-1633 a rolled-back ticket is checked on the rollback\'s effort from the rollback on',
    effortProof([{ pin: pinOf('low', { rollbacks: { [EF]: { at: at(-30), to: 'medium' } } }), start_records: CASES.medium.starts.map((s) => ({ ...s, at: at(-19) })) }], ['medium', 'low']).low.matched, 1);
  const fell = ticket('acme__ef-unit', 'low-fell-back');
  t('DS-1633 AC6 a ticket off its pin only for a model fallback stays in the effort lever\'s evidence, and in no other non-model lever\'s',
    [excludedWhy(fell, EF, null), excludedWhy(fell, 'wrappers', null), excludedWhy({ ...fell, model_fallback_only: false }, EF, null)], [null, 'pin_mismatch', 'pin_mismatch']);
  t('DS-1633 one start in ten is at the bar, not over it', mismatchedArms({ low: { starts: 10, mismatched: 1 } }), null);
  t('DS-1633 one just over reads its share rounded up', mismatchedArms({ low: { starts: 99, mismatched: 10 } }), 'starts launched off their arm\'s effort or model are over 10%: low 11% (10 of 99)');

  // AC8: the low arm's fix tries crossing the guardrail's sequential boundary holds the lever for harm.
  const harm = weigh('acme__ef-harm', { medium: 12, low: 12 }, (kind, i) => (kind === 'low' ? { fix_tries: 6 + (i % 3) } : { fix_tries: i % 3 }));
  t('DS-1633 AC8 the low arm\'s fix tries breach the guardrail', harm.values?.low?.guardrails?.find((g) => g.name === 'fix-tries-parks')?.status, 'breached');
  t('DS-1633 AC8 and the lever holds for harm', [harm.decision, harm.state, harm.reason_code, transitionOf('acme__ef-harm', EF).length], ['hold', 'trial', 'held_for_harm', 0]);
}

// ---- DS-1635: worker-model is weighed on the worker starts it governs, and its cost gate on the whole ticket ---
{
  const { leverLine, workerUsd, workerPoints } = await import('../desk/bin/levers-evaluate.mjs');
  const { ticketRunCost, pointsByStage, windowPoints } = await import('../desk/bin/usage-ledger.mjs');
  const { startModels } = await import('../desk/bin/launched-model.mjs');
  const WM = 'worker-model';
  const KIMI = 'opencode-go/kimi-k3.1-pro';
  const STAGES = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'worker-model-stage-costs.json'), 'utf8'));
  const STARTS = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'worker-model-starts.json'), 'utf8'));
  const r2 = (v) => (v == null ? v : Math.round(v * 100) / 100);
  // A fixture ticket's cost and its figures by stage, as withLedgerCost gives them, each dollar scaled by `f`.
  const costed = (arm, f = 1) => {
    const { lines, calls } = STAGES[arm];
    const scale = (x) => ({ ...x, usd: x.usd * f, ...('preflight_usd' in x ? { preflight_usd: x.preflight_usd * f } : {}) });
    const c = ticketRunCost(lines.map(scale), { calls: calls.map(scale) });
    return { cost: c.cost, cost_complete: true, cost_by_stage: c.by_stage, points_by_stage: pointsByStage(lines) };
  };
  const one = { config: costed('config'), sonnet: costed('sonnet'), kimi: costed('kimi') };
  t('DS-1635 AC1 the mechanism is the worker starts\' dollars: the build, a resume and a fix try, a fallback among them', ['config', 'sonnet', 'kimi'].map((a) => r2(workerUsd(one[a]))), [10, 5, 3]);
  t('DS-1635 AC1 review rounds, Stage 7, a shadow seat, control-plane and triage calls and a Fable try are not in it', one.sonnet.cost_by_stage.filter((s) => !['0', 'resume', 'task'].includes(s.stage)).map((s) => s.stage).sort(), ['4b', '7', 'control-plane', 'escalation', 'shadow', 'triage']);
  t('DS-1635 AC2 the ticket\'s cost keeps every stage', [r2(one.config.cost), r2(one.sonnet.cost)], [16.5, 18]);
  t('DS-1635 AC1 a run with no stage recorded, a worker start with no dollars, or no figures by stage leave it unknown',
    [workerUsd({ cost_by_stage: [...one.config.cost_by_stage, { stage: 'not recorded', runs: 1, usd: 1 }] }), workerUsd({ cost_by_stage: [{ stage: '0', runs: 1, usd: null }] }), workerUsd({})], [null, null, null]);
  t('DS-1635 AC1 a fresh session at a later stage is a worker start too, a review round\'s and Stage 7\'s are not',
    workerUsd({ cost_by_stage: [{ stage: '0', runs: 1, usd: 4 }, { stage: '4b', runs: 1, usd: 3 }, { stage: '5', runs: 1, usd: 2 }, { stage: '7', runs: 1, usd: 1 }, { stage: '9', runs: 1, usd: 0.5 }] }), 6.5);
  t('DS-1635 AC7 a ticket with no worker start, or none read, is unknown, never zero', [workerUsd({ cost_by_stage: [] }), workerPoints({ points_by_stage: [] }), workerPoints({ points_by_stage: [{ stage: '7', runs: 1, points: 1 }] })], [null, null, null]);
  const oneReading = { start: { seven_day: { utilization: 0.2, resetsAt: 100 } }, end: { seven_day: { utilization: 0.2, resetsAt: 100 } } };
  t('DS-1635 AC7 a run holding one reading saw no measured use: unknown, not zero, on a line from before the count too',
    [windowPoints({ windows: { ...oneReading, readings: 1 } }), windowPoints({ windows: oneReading }), windowPoints({ windows: { ...oneReading, readings: 2 } })], [null, null, 0]);
  t('DS-1635 AC7 readings whose resets differ by seconds are one window, as quota-per-ticket reads them', windowPoints({ windows: { start: { seven_day: { utilization: 0.2, resetsAt: 100 } }, end: { seven_day: { utilization: 0.25, resetsAt: 103 } }, readings: 4 } }), 5);
  t('DS-1635 AC7 the 7-day window points the worker starts saw used, unknown with no reading', ['config', 'sonnet', 'kimi'].map((a) => workerPoints(one[a])), [6, 2, null]);

  // Merged tickets on each arm of one repo's trial: the fixture's costs, scaled a little, on starts proven on
  // the arm's model.
  const kinds = { config: 'baseline', sonnet: 'proven', kimi: 'endpoint' };
  const ticket = (slug, arm, i) => {
    const value = arm === 'kimi' ? KIMI : arm;
    const { starts } = STARTS[kinds[arm]];
    const pin = { set: value === 'config' ? [] : [WM], arms: { [WM]: value }, trial_ids: { [WM]: `${slug}/${WM}/initial` }, values: { [WM]: value }, fp: null };
    const models = startModels(starts.map((s) => ({ sid: s.record.session, record: s.record, launched: s.init.model ?? null })), pin);
    return row(slug, 'off', null, { ...costed(arm, 1 + (i % 5) * 0.01), size: 'S', pin, start_records: starts.map((s, k) => ({ ...s.record, lever_fp: null, ...models[k] })) });
  };
  const S = 'acme__wm-stages';
  const rows = ['config', 'sonnet', 'kimi'].flatMap((arm) => Array.from({ length: 150 }, (_, i) => ticket(S, arm, i)));
  evaluate({ repos: [repo(S, rows)], now: NOW, tz: 'UTC', root: join(T, `pooled-1635-${++seq}`), frozen: false, fingerprints: FP });
  const e = evalsOf(S).filter((x) => x.lever === WM).at(-1);
  const sonnet = e.values.sonnet;
  t('DS-1635 AC1 the evaluation weighs sonnet on its worker starts, half the baseline\'s', [sonnet.mechanism.metric, r2(sonnet.mechanism.est)], ['worker-stage dollars per merged ticket', -0.5]);
  t('DS-1635 AC2 its cost ratio is the whole ticket\'s, so the spend moved into review and rework counts against it', [sonnet.cost.ratio > 1, sonnet.decision === 'adopt', sonnet.reason.includes('cost ratio')], [true, false, true]);
  t('DS-1635 AC3 the registry gives worker-model a minimum of its worker-stage dollars down 15%', [REGISTRY[WM].mechanism.metric, REGISTRY[WM].mechanism.minimum, sonnet.mechanism.min_benefit], ['worker-stage dollars per merged ticket', 0.15, -0.15]);
  t('DS-1635 AC3 and the decision line names it', leverLine(e, 'wm-stages').includes(', weighed on worker-stage dollars per merged ticket, minimum down 15%; tickets with a complete cost: '), true);
  t('DS-1635 AC7 an arm on another provider is judged by the same cost gate and guardrails',
    [Object.keys(e.values).sort(), [sonnet, e.values[KIMI]].map((v) => [v.cost.margin, v.guardrails.map((g) => g.name).join()]).every(([m, g], _, all) => m === DECISION_RULE.cost_ratio_max && g === all[0][1])], [[KIMI, 'sonnet'], true]);
  t('DS-1635 AC7 and by the same audit rule: with no blind audit recorded neither arm adopts, each naming it',
    [sonnet, e.values[KIMI]].map((v) => [v.decision === 'adopt', v.reason.includes('no blind audit of its merged PRs is recorded in this repo yet')]), [[false, true], [false, true]]);
  t('DS-1635 AC7 each arm\'s quota use is recorded, unknown where its starts hold no reading', e.arm_quota,
    { config: { tickets: 150, read: 150, points: 6 }, sonnet: { tickets: 150, read: 150, points: 2 }, [KIMI]: { tickets: 150, read: 0, points: null } });
  const { leverRows } = await import('../desk/bin/levers-evaluate.mjs');
  t('DS-1635 AC6 on trial, a ticket outside its bands (drawn before it had them) is not in its evidence',
    leverRows([rows[0], { ...rows[0], key: 'WM-M-1', size: 'M' }, { ...rows[0], key: 'WM-U-1', size: null }], S, WM, { state: 'trial' }, null).map((r) => r.key), [rows[0].key]);
  t('DS-1635 AC7 and the line prints it', leverLine(e, 'wm-stages').split('; 7-day window points its worker starts saw used: ')[1].split('; starts on')[0],
    `config 6 point(s) per merged ticket (150 of 150 read), sonnet 2 point(s) per merged ticket (150 of 150 read), ${KIMI} unknown`);
}

// ---- DS-1637: a harmed worker-model arm stops alone and durably ------------------------------------------
{
  const { startModels } = await import('../desk/bin/launched-model.mjs');
  const { spendsNeedsYou } = await import('../desk/bin/lever-log.mjs');
  const WM = 'worker-model';
  const KIMI = 'opencode-go/kimi-k3.1-pro';
  const STARTS = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'worker-model-starts.json'), 'utf8'));
  const kinds = { config: 'baseline', sonnet: 'proven', [KIMI]: 'endpoint' };
  // One merged S ticket on `arm` of the trial drawing sonnet and kimi beside config, its starts proven on the
  // arm's model; `o` overrides the row (its CI reds, when it was admitted).
  const ticket = (slug, arm, o = {}) => {
    const { starts } = STARTS[kinds[arm]];
    const pin = { set: arm === 'config' ? [] : [WM], arms: { [WM]: arm }, trial_ids: { [WM]: `${slug}/${WM}/initial=sonnet,${KIMI}` }, values: { [WM]: arm }, fp: null };
    const models = startModels(starts.map((s) => ({ sid: s.record.session, record: s.record, launched: s.init.model ?? null })), pin);
    return row(slug, 'off', null, { cost: around(10), size: 'S', pin, start_records: starts.map((s, k) => ({ ...s.record, lever_fp: null, ...models[k] })), ...o });
  };
  const many = (slug, arm, n, o) => Array.from({ length: n }, () => ticket(slug, arm, o));
  const trialRepo = (slug, rows) => ({ ...repo(slug, rows), arms: { [WM]: ['sonnet', KIMI] } });
  const ev = (repos, now = NOW) => evaluate({ repos, now, tz: 'UTC', root: join(T, `pooled-1637-${++seq}`), frozen: false, fingerprints: FP });
  const wmRow = (slug) => evalsOf(slug).filter((x) => x.lever === WM).at(-1);
  const stopsOf = (slug) => eventsOf(slug, 'arm_stop').filter((x) => x.lever === WM);
  const asks = (slug, code) => eventsOf(slug, 'needs_you').filter((x) => x.lever === WM && x.reason_code === code);

  // AC1: sonnet's CI reds cross their sequential test; kimi's do not. 60 tickets an arm: past the minimum,
  // short of the maximum sample at which kimi would revert the lever.
  const N = 60;
  const S = 'acme__wm-armstop';
  const base = [...many(S, 'config', N), ...many(S, KIMI, N)];
  const harmed = many(S, 'sonnet', N, { ci_reds: 3 });
  ev([trialRepo(S, [...base, ...harmed])]);
  const first = wmRow(S);
  const [st] = stopsOf(S);
  t('DS-1637 AC1 the harmed arm alone is stopped in the lever log, naming the signal that crossed',
    stopsOf(S).map((x) => [x.arm, x.guardrail, x.sprt?.crossed, x.reason_code, x.state_id]), [['sonnet', 'ci-reds', true, 'arm_stopped_for_harm', null]]);
  t('DS-1637 AC1 the stop carries the crossing\'s figures and the evaluation\'s evidence', [st.sprt.statistic >= st.sprt.boundary, st.metric, !!st.eval_id && !!st.evidence_file, st.trial_id], [true, 'CI reds on the branch per ticket', true, `${S}/${WM}/initial=sonnet,${KIMI}`]);
  t('DS-1637 AC1 the lever is not held for harm, and Ben is not asked about it', [first.reason_code === 'held_for_harm', asks(S, 'held_for_harm').length, first.state], [false, 0, 'trial']);
  t('DS-1637 AC1 the evaluation row names the stopped arm and weighs kimi as the lead', [first.stopped_arms, first.value, first.p_required], [['sonnet'], KIMI, 0.95]);

  // AC3: on later days the stop persists, written once, and kimi alone is weighed against config.
  ev([trialRepo(S, [...base, ...harmed])], NOW + DAY);
  ev([trialRepo(S, [...base, ...harmed])], NOW + 2 * DAY);
  const later = wmRow(S);
  t('DS-1637 AC3 the stop persists on later days, written once', [stopsOf(S).length, later.stopped_arms], [1, ['sonnet']]);
  t('DS-1637 AC3 the remaining arm is weighed against the baseline, its probability corrected for it alone', [Object.keys(later.values), later.value, later.p_required], [[KIMI], KIMI, 0.9]);

  // Every arm but the baseline harmed: both stop, the lever holds, and Ben is asked once to clear one or turn it off.
  const A = 'acme__wm-allstop';
  const allRows = [...many(A, 'config', N), ...many(A, 'sonnet', N, { ci_reds: 3 }), ...many(A, KIMI, N, { ci_reds: 3 })];
  ev([trialRepo(A, allRows)]);
  const all = wmRow(A);
  t('DS-1637 every arm stopped: each is recorded, and the lever holds on its baseline', [stopsOf(A).map((x) => x.arm).sort(), all.decision, all.reason_code, all.state, all.stopped_arms.sort()], [[KIMI, 'sonnet'], 'hold', 'arms_all_stopped', 'trial', [KIMI, 'sonnet']]);
  const [ask] = asks(A, 'arms_all_stopped');
  t('DS-1637 one needs-you item asks Ben to clear an arm or turn the lever off', [asks(A, 'arms_all_stopped').length, ask.arms.sort(), ask.reason.includes(`levers clear wm-allstop ${WM} <arm>`), ask.reason.includes(`levers decide wm-allstop ${WM} config`)], [1, [KIMI, 'sonnet'], true, true]);
  ev([trialRepo(A, allRows)], NOW + DAY);
  t('DS-1637 the next evaluation asks no second time', [asks(A, 'arms_all_stopped').length, wmRow(A).reason_code], [1, 'arms_all_stopped']);
  t('DS-1637 a clear of either arm answers the item', spendsNeedsYou(ask, { kind: 'arm_clear', lever: WM, arm: 'sonnet' }), true);
  t('DS-1637 the reason code has its wording', ['arm_stopped_for_harm', 'arm_cleared', 'arms_all_stopped'].every((c) => reasonWording(c) != null), true);

  // AC4: once cleared, the arm's tests count only its tickets admitted since, so the old harm does not stop it again.
  const C = 'acme__wm-cleared';
  const cBase = [...many(C, 'config', N), ...many(C, KIMI, N)];
  const cOld = many(C, 'sonnet', N, { ci_reds: 3 });
  ev([trialRepo(C, [...cBase, ...cOld])], NOW - 9 * DAY);
  append(C, { kind: 'arm_clear', lever: WM, arm: 'sonnet', actor: 'ben', reason_code: 'arm_cleared', reason: 'cleared by hand', state_id: null, at: at(-8.5) });
  const cNew = many(C, 'sonnet', 40, { admitted_at: at(-8), merged_at: at(-6) });
  ev([trialRepo(C, [...cBase, ...cOld, ...cNew])]);
  const cleared = wmRow(C);
  const ciOf = (v) => v.guardrails.find((g) => g.name === 'ci-reds');
  t('DS-1637 AC4 after the clear no new stop is written: the old tickets no longer count', [stopsOf(C).length, cleared.stopped_arms], [1, []]);
  t('DS-1637 AC4 the cleared arm is weighed again on its 40 tickets admitted since, the others keeping their evidence',
    [Object.keys(cleared.values).sort(), cleared.values.sonnet.n.on, cleared.values.sonnet.n.off, cleared.values[KIMI].n.on, ciOf(cleared.values.sonnet).sprt.crossed], [[KIMI, 'sonnet'].sort(), 40, N, N, false]);
  // Tickets drawn onto the arm before the clear and moved to another batch since, which admits them afresh,
  // are timed by their draw, so they still do not count.
  const cMoved = many(C, 'sonnet', 10, { ci_reds: 3, admitted_at: at(-7), merged_at: at(-6) });
  for (const r of cMoved) append(C, { kind: 'assign', actor: 'levers-auto', reason_code: 'assigned_at_admission', reason: `${r.key} drew sonnet`, ticket: r.key, set: r.pin.set, arms: r.pin.arms, trial_ids: r.pin.trial_ids, at: at(-15) });
  ev([trialRepo(C, [...cBase, ...cOld, ...cNew, ...cMoved])], NOW + DAY);
  t('DS-1637 AC4 a ticket drawn before the clear and moved since does not count', [wmRow(C).values.sonnet.n.on, stopsOf(C).length], [40, 1]);
}

// ---- a guardrail with no estimate reads too early and never reverts a lever ----------------------------------
{
  const { guardrailEstimates, priorRevertsOf } = await import('../desk/bin/levers-evaluate.mjs');
  const { guardrailStatus } = await import('../desk/bin/levers-view.mjs');
  const findings = (slug, r, p1) => writeFileSync(join(stateOf(slug), 'workers', `${r.key}.findings.jsonl`), `${JSON.stringify({ ticket: r.key, round: 1, reviewer: 'self', p0: 0, p1, p2: 0, fixed: 0 })}\n`);
  const gRow = (on, review) => ({ slug: 'acme__g', on, review_p0_p1: review });
  const noneOff = [...Array.from({ length: 20 }, (_, i) => gRow(true, i % 3 === 0 ? 1 : 0)), ...Array.from({ length: 20 }, () => gRow(false, 0))];
  const [early] = guardrailEstimates(noneOff, { seed: 's', minN: 30, names: ['review-p0-p1'] });
  t('AC1 an off side with no P0 or P1 findings reads too early, with no p_worse', [early.status, early.est, early.p_worse], ['too_early', null, null]);
  const someOff = noneOff.map((r, i) => (!r.on && i % 4 === 0 ? { ...r, review_p0_p1: 1 } : r));
  const [figured] = guardrailEstimates(someOff, { seed: 's', minN: 30, names: ['review-p0-p1'] });
  t('AC3 a guardrail with an estimate keeps its figures and its status', [figured.est, Number.isFinite(figured.p_worse), figured.status === (figured.p_worse >= DECISION_RULE.probability ? 'breached' : 'too_early')], [1.4, true, true]);
  t('AC3 a logged guardrail with an estimate and a sure probability still reads breached', guardrailStatus({ est: 1.6, p_worse: 0.95 }, 21, 40), 'breached');
  t('AC1 a logged guardrail with no estimate but a probability reads too early, never breached', guardrailStatus({ est: null, p_worse: 0.9725 }, 21, 40), 'too_early');

  // End to end: at the revert floor, with findings only on the lever's arm.
  const G1 = 'acme__nofigure';
  const g1rows = arms(G1, initial(G1), DECISION_RULE.revert_min_per_arm, better.on, better.off);
  const g1 = repo(G1, g1rows);
  g1rows.filter((r) => r.pin.arms.wrappers === 'on').forEach((r, i) => findings(G1, r, i % 2));
  run([g1]);
  const g1row = wrappersRow(G1);
  t('AC1 the review guardrail reads too early in the evaluation', g1row.guardrails.find((g) => g.name === 'review-p0-p1')?.status, 'too_early');
  t('AC2 and the lever holds rather than reverts', [g1row.decision, transitionOf(G1).length], ['hold', 0]);

  const early2 = { name: 'review-p0-p1', est: null, lo90: null, hi90: null, p_worse: null, status: 'too_early' };
  const atMax = decide({ ...base, ...good, n: { on: 150, off: 150 }, guardrails: [ok, early2] });
  t('AC2 at the maximum sample a lever whose only failing guardrail has no figure holds', [atMax.decision, atMax.reason_code], ['hold', 'no_figure_yet']);
  t('AC5 and its reason says no figure yet', /review-p0-p1 has no figure yet/.test(atMax.reason) && !/null/.test(atMax.reason), true);
  const empty = { name: 'review-p0-p1', est: null, lo90: null, hi90: null, p_worse: null, status: 'no_data' };
  const atMaxEmpty = decide({ ...base, ...good, n: { on: 150, off: 150 }, guardrails: [ok, empty] });
  t('AC2 at the maximum sample a guardrail with no rows to measure holds too', [atMaxEmpty.decision, atMaxEmpty.reason_code, /review-p0-p1 has no figure yet/.test(atMaxEmpty.reason)], ['hold', 'no_figure_yet', true]);
  const noBenefit = decide({ ...base, ...good, mechanism: { ...good.mechanism, p_benefit: 0.2 }, n: { on: 150, off: 150 }, guardrails: [ok, early2] });
  t('AC2 one with no benefit at the maximum still reverts, for that', [noBenefit.decision, noBenefit.reason_code], ['revert', 'no_benefit_max_sample']);
  t('AC5 a revert reason never says null', /null/.test(noBenefit.reason), false);
  const breach = decide({ ...base, ...good, guardrails: [{ name: 'acceptance', status: 'breached', p_worse: 0.95, est: -0.2, margin: -0.05, lo90: -0.3, hi90: null }] });
  t('AC5 a breach with a missing bound and no crossed test holds, and its reason never says null', [breach.decision, /null/.test(breach.reason)], ['hold', false]);

  // AC4: a revert logged on a guardrail with no estimate raises one needs-you item, and no longer counts.
  const voidRevert = (slug) => append(slug, { kind: 'transition', lever: 'failure-class', from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_review_p0_p1',
    reason: 'review P0 and P1 findings per ticket worse than its margin with 97% probability', eval_id: 'evl_v', evidence_file: 'levers-evidence/evl_v.jsonl', at: at(-1),
    guardrails: [{ name: 'acceptance', est: 0.17, p_worse: 0.07, status: 'too_early' }, { name: 'review-p0-p1', scope: 'repo', est: null, lo90: null, hi90: null, margin: 1.25, p_worse: 0.9725, status: 'breached' }] });
  const G2 = 'acme__voided';
  const v = voidRevert(G2);
  run([repo(G2, [])]);
  const asks = () => eventsOf(G2, 'needs_you').filter((x) => x.reason_code === 'revert_no_figure');
  t('AC4 the revert raises one needs-you item on its lever, naming it', [asks().length, asks()[0]?.lever, asks()[0]?.revert_id], [1, 'failure-class', v.id]);
  t('AC4 it names the check and why the revert no longer counts, and asks keep off or test again',
    [/review P0 and P1 findings per ticket/.test(asks()[0]?.reason), /no figure yet/.test(asks()[0]?.reason), /Keep failure-class off, or test it again\?/.test(asks()[0]?.reason), /null/.test(asks()[0]?.reason)], [true, true, true, false]);
  run([repo(G2, [])], NOW + DAY);
  t('AC4 it is raised once per revert', asks().length, 1);
  t('the void revert does not count toward the second-revert freeze', priorRevertsOf(read(G2).events, 'failure-class'), 0);
  const G3 = 'acme__voidedset';
  voidRevert(G3);
  append(G3, { kind: 'override', lever: 'failure-class', from: 'reverted', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'put back on trial', at: at(-0.5) });
  run([repo(G3, [])]);
  t('AC4 a void revert Ben has already acted on raises nothing', eventsOf(G3, 'needs_you').filter((x) => x.reason_code === 'revert_no_figure').length, 0);
}

// ---- DS-1065: the recount, on evidence whose old whole-file fingerprints were reset ---------------------
// 30 tickets per arm ran on the code before its fingerprint covered only its part ('whole'), 5 since
// ('part'). The history the map comes from is lever-fp-history.mjs's, tested in test_lever_fp_history.mjs.
{
  const { recount } = await import('../desk/bin/levers-evaluate.mjs');
  const NOWFP = { ...FP, wrappers: 'part' };
  const history = () => ({ levers: { wrappers: { fp: 'part', from: ['whole'] } }, notes: [] });
  const fixture = (slug) => repo(slug, [
    ...arms(slug, initial(slug), 30, (i) => withFp('whole')(better.on(i)), () => withFp('whole')(better.off())),
    ...arms(slug, initial(slug), 5, (i) => withFp('part')(better.on(i)), () => withFp('part')(better.off())),
  ]);
  const evalAt = (r, root, now) => evaluate({ repos: [r], now, tz: 'UTC', root, frozen: false, fingerprints: NOWFP });
  const args = (r, root) => ({ repos: [{ slug: r.slug, name: r.name, state: r.state }], checkout: null, root, fingerprints: NOWFP, now: NOW + 60_000, history });

  const RC = 'acme__recount';
  const rcRoot = join(T, 'recount-root');
  const rc = fixture(RC);
  evalAt(rc, rcRoot, NOW);
  t('DS-1065 the fixture: the 60 tickets on the old fingerprint are left out', [wrappersRow(RC).n.on, wrappersRow(RC).n.off, wrappersRow(RC).n.excluded.fp_reset], [5, 5, 60]);
  const logged = read(RC).events.length;
  const dry = recount({ ...args(rc, rcRoot), dryRun: true });
  t('DS-1065 AC4 the dry run prints each lever\'s on and off counts, before and after', dry.lines.filter((l) => l.startsWith('recount wrappers')), ['recount wrappers: on 5 → 35, off 5 → 35']);
  t('DS-1065 AC4 a lever whose evidence nothing remaps keeps its counts', dry.lines.filter((l) => l.startsWith('recount memory')), ['recount memory: on 0 → 0, off 0 → 0']);
  t('DS-1065 AC4 and it writes nothing', [existsSync(join(rcRoot, 'levers', 'fp-map.json')), read(RC).events.length, dry.lines.at(-1)], [false, logged, 'dry run: nothing written']);
  recount({ ...args(rc, rcRoot), dryRun: false });
  const rcEv = eventsOf(RC, 'recount');
  t('DS-1065 AC5 one recount event in the repo\'s lever log, with each lever\'s before and after', [rcEv.length, rcEv[0]?.counts?.wrappers, rcEv[0]?.reason_code], [1, { before: { on: 5, off: 5 }, after: { on: 35, off: 35 } }, 'recount']);
  t('DS-1065 AC5 the map is written for every evaluation after it', JSON.parse(readFileSync(join(rcRoot, 'levers', 'fp-map.json'), 'utf8')).levers, { wrappers: { fp: 'part', from: ['whole'] } });
  evalAt(rc, rcRoot, NOW + DAY);
  t('DS-1065 AC5 the next evaluation counts every ticket whose code reads as today\'s', [wrappersRow(RC).n.on, wrappersRow(RC).n.off, wrappersRow(RC).n.excluded.fp_reset], [35, 35, 0]);
  t('DS-1065 no turned-off lever, so no needs-you item', eventsOf(RC, 'needs_you').length, 0);

  // AC6: a lever desk reverted is not judged again on its recounted evidence: Ben is asked.
  const RV = 'acme__recountoff';
  const rvRoot = join(T, 'recount-off-root');
  append(RV, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_ci_reds', reason: 'reverted', eval_id: 'evl_r', evidence_file: 'levers-evidence/evl_r.jsonl', at: at(-5) });
  const rv = fixture(RV);
  evalAt(rv, rvRoot, NOW);
  const rvDry = recount({ ...args(rv, rvRoot), dryRun: true });
  t('DS-1065 AC6 the dry run says the reverted lever is not judged again', rvDry.lines.filter((l) => l.startsWith('recountoff wrappers')), ['recountoff wrappers: on 5 → 35, off 5 → 35 (reverted: not judged again, Ben decides)']);
  recount({ ...args(rv, rvRoot), dryRun: false });
  const item = eventsOf(RV, 'needs_you');
  t('DS-1065 AC6 one needs-you item, naming the lever, its old and new counts, and both choices', [item.length, item[0]?.lever, item[0]?.reason_code, item[0]?.reason],
    [1, 'wrappers', 'recount_review', 'wrappers was turned off in recountoff (reverted) on 5 on and 5 off tickets; counted again on the code each ran on, it has 35 on and 35 off. Keep it off (levers decide recountoff wrappers off) or test it again (levers decide recountoff wrappers trial)']);
  // Run again before any evaluation re-reads the evidence, as after a recount stopped part way: the
  // counts still differ, so only the waiting item keeps it from asking twice.
  rmSync(join(rvRoot, 'levers', 'fp-map.json'), { force: true });
  recount({ ...args(rv, rvRoot), dryRun: false });
  t('DS-1065 AC6 a recount run again asks once: the item still waiting gets no second', [eventsOf(RV, 'needs_you').length, eventsOf(RV, 'recount').length], [1, 2]);
  evalAt(rv, rvRoot, NOW + DAY);
  t('DS-1065 AC6 the evaluation holds it for Ben, and turns nothing back on', [wrappersRow(RV).state, wrappersRow(RV).decision, wrappersRow(RV).reason_code, transitionOf(RV).length], ['reverted', 'hold', 'recount_review', 1]);

  // A lever reverted during its holdback: the revert's evaluation wrote adopted and holdback evidence,
  // which the map leaves as it was, but the next evaluation reads the trial's on and off tickets, which
  // the map counts again. The recount compares those, so Ben is still asked.
  const RH = 'acme__recounthb';
  const rhRoot = join(T, 'recount-holdback-root');
  append(RH, { kind: 'transition', lever: 'wrappers', from: 'adopted', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_ci_reds', reason: 'reverted in holdback', eval_id: 'evl_h', evidence_file: 'levers-evidence/evl_h.jsonl', at: at(-5) });
  const rh = fixture(RH);
  evalAt(rh, rhRoot, NOW);
  const trialRow = wrappersRow(RH);
  const hbRows = readFileSync(join(rh.state, trialRow.evidence_file), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => !x.excluded)
    .map((x) => ({ ...x, pin: { ...x.pin, arms: { ...x.pin.arms, wrappers: x.pin.arms.wrappers === 'on' ? 'adopted' : 'holdback' } } }));
  writeFileSync(join(rh.state, 'levers-evidence', 'evl_hb.jsonl'), hbRows.map((x) => `${JSON.stringify(x)}\n`).join(''));
  appendFileSync(join(rh.state, 'lever-evals.jsonl'), `${JSON.stringify({ ...trialRow, eval_id: 'evl_hb', at: new Date(NOW + 1000).toISOString(), state: 'reverted', from: 'adopted', evidence_file: 'levers-evidence/evl_hb.jsonl' })}\n`);
  t('DS-1065 AC6 a lever reverted in holdback is recounted on the trial tickets its next evaluation reads, and Ben is asked',
    recount({ ...args(rh, rhRoot), dryRun: true }).lines.filter((l) => l.startsWith('recounthb wrappers')), ['recounthb wrappers: on 5 → 35, off 5 → 35 (reverted: not judged again, Ben decides)']);

  // A reverted lever weighed on a pool across repos: the map brings back only another repo's tickets in
  // its evidence, so its own counts hold while the pool it is judged on grows. Ben is still asked.
  const RP = 'acme__recountpool';
  const rpRoot = join(T, 'recount-pool-root');
  append(RP, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_ci_reds', reason: 'reverted', eval_id: 'evl_p', evidence_file: 'levers-evidence/evl_p.jsonl', at: at(-5) });
  const rp = repo(RP, arms(RP, initial(RP), 5, (i) => withFp('part')(better.on(i)), () => withFp('part')(better.off())));
  evalAt(rp, rpRoot, NOW);
  const rpEvidence = join(rp.state, wrappersRow(RP).evidence_file);
  const theirs = readFileSync(rpEvidence, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((x) => ({ ...withFp('whole')(x), slug: 'acme__elsewhere', excluded: 'fp_reset' }));
  appendFileSync(rpEvidence, theirs.map((x) => `${JSON.stringify(x)}\n`).join(''));
  const rpDry = recount({ ...args(rp, rpRoot), dryRun: true });
  t('DS-1065 AC6 a reverted lever whose pool another repo\'s recounted tickets change is not judged again, though its own counts hold',
    rpDry.lines.filter((l) => l.startsWith('recountpool wrappers')), ['recountpool wrappers: on 5 → 5, off 5 → 5 (reverted: not judged again, Ben decides)']);
  recount({ ...args(rp, rpRoot), dryRun: false });
  const poolItem = eventsOf(RP, 'needs_you');
  t('DS-1065 AC6 and its needs-you item names the pool\'s old and new counts', [poolItem.length, /with the repos it is weighed with, 5 on and 5 off, now 10 and 10/.test(poolItem[0]?.reason ?? '')], [1, true]);

  // finder-model's evidence from when it had two arms: its `off` rows are config's, never counted on.
  const RL = 'acme__recountlegacy';
  const rlRoot = join(T, 'recount-legacy-root');
  const rl = fixture(RL);
  evalAt(rl, rlRoot, NOW);
  const fmRows = readFileSync(join(rl.state, wrappersRow(RL).evidence_file), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => !x.excluded).slice(0, 3)
    .map((x, i) => ({ ...x, pin: { ...x.pin, arms: { ...x.pin.arms, 'finder-model': i === 0 ? 'on' : 'off' } } }));
  writeFileSync(join(rl.state, 'levers-evidence', 'evl_fm.jsonl'), fmRows.map((x) => `${JSON.stringify(x)}\n`).join(''));
  appendFileSync(join(rl.state, 'lever-evals.jsonl'), `${JSON.stringify({ v: 1, eval_id: 'evl_fm', at: new Date(NOW + 1000).toISOString(), repo: RL, lever: 'finder-model', state: 'trial', evidence_file: 'levers-evidence/evl_fm.jsonl' })}\n`);
  t('DS-1065 a model lever\'s two-arm evidence splits its on and off as the values they meant',
    recount({ ...args(rl, rlRoot), fingerprints: { ...NOWFP, 'finder-model': 'fpFM' }, dryRun: true }).lines.filter((l) => l.startsWith('recountlegacy finder-model')), ['recountlegacy finder-model: on 1 → 1, off 2 → 2']);

  // A frozen lever is not evaluated, so its rows from then on carry its last evidence forward in the
  // frozen state: the recount splits that evidence in the state the row that wrote it read it in.
  const RF = 'acme__recountfrz';
  const rfRoot = join(T, 'recount-frozen-root');
  append(RF, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_ci_reds', reason: 'reverted', eval_id: 'evl_f1', evidence_file: 'levers-evidence/evl_f1.jsonl', at: at(-5) });
  const rf = fixture(RF);
  evalAt(rf, rfRoot, NOW);
  append(RF, { kind: 'transition', lever: 'wrappers', from: 'reverted', to: 'frozen', actor: 'levers-auto', reason_code: 'guardrail_ci_reds', reason: 'frozen', eval_id: 'evl_f2', evidence_file: 'levers-evidence/evl_f2.jsonl', at: at(0.5) });
  evalAt(rf, rfRoot, NOW + DAY);
  t('DS-1065 the fixture: the frozen lever\'s newest row carries its evidence forward', [wrappersRow(RF).state, !!wrappersRow(RF).evidence_from], ['frozen', true]);
  t('DS-1065 AC6 a frozen lever is recounted on both arms, and Ben is asked', recount({ ...args(rf, rfRoot), now: NOW + DAY + 60_000, dryRun: true }).lines.filter((l) => l.startsWith('recountfrz wrappers')),
    ['recountfrz wrappers: on 5 → 35, off 5 → 35 (frozen: not judged again, Ben decides)']);

  // While an evaluation holds its lock the recount writes nothing, so no evaluation reads the map
  // without the holds it needs.
  const RB = 'acme__recountbusy';
  const rbRoot = join(T, 'recount-busy-root');
  append(RB, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'reverted', actor: 'levers-auto', reason_code: 'guardrail_ci_reds', reason: 'reverted', eval_id: 'evl_b', evidence_file: 'levers-evidence/evl_b.jsonl', at: at(-5) });
  const rb = fixture(RB);
  evalAt(rb, rbRoot, NOW);
  const busy = join(rbRoot, 'levers', 'evaluate.lock.d');
  mkdirSync(busy, { recursive: true });
  writeFileSync(join(busy, 'pid'), `${process.pid}\n`);
  let refused = null;
  try { recount({ ...args(rb, rbRoot), dryRun: false }); } catch (e) { refused = e.message; }
  t('DS-1065 a recount while an evaluation runs is refused, and writes neither the map nor the holds',
    [/an evaluation is running/.test(refused ?? ''), existsSync(join(rbRoot, 'levers', 'fp-map.json')), eventsOf(RB, 'needs_you').length, eventsOf(RB, 'recount').length], [true, false, 0, 0]);
  rmSync(busy, { recursive: true, force: true });
}

// ---- a recount or evaluation that would empty a live trial's counts asks first --------------------------
// The trial's tickets ran on 'whole', which the last map read as today's 'part'; the history read now
// maps nothing to it, so a recount would leave only the tickets run on 'part'.
{
  const { recount, changedText } = await import('../desk/bin/levers-evaluate.mjs');
  const { writeFpMap, readFpMap } = await import('../desk/bin/lever-fp-history.mjs');
  const { spendsNeedsYou } = await import('../desk/bin/lever-log.mjs');
  const { changeLine } = await import('../desk/bin/lever-changes.mjs');
  const NOWFP = { ...FP, wrappers: 'part' };
  const OLD = { wrappers: { fp: 'part', from: ['whole'] } };
  const history = () => ({ levers: { wrappers: { fp: 'part', from: [] } }, notes: [] });
  const changed = ({ lever, fps }) => Object.fromEntries(fps.map((f) => [f, lever === 'wrappers' && f === 'whole' ? ['desk/bin/wrap.mjs'] : null]));
  // Both arms alike, so no evaluation ends the trial.
  const alike = () => ({ denials: 1 });
  const fixture = (slug, whole, part) => repo(slug, [
    ...arms(slug, initial(slug), whole, () => withFp('whole')(alike()), () => withFp('whole')(alike())),
    ...arms(slug, initial(slug), part, () => withFp('part')(alike()), () => withFp('part')(alike())),
  ]);
  const setUp = (slug, root, whole, part) => {
    writeFpMap(OLD, { root, at: at(-1) });
    const r = fixture(slug, whole, part);
    evaluate({ repos: [r], now: NOW, tz: 'UTC', root, frozen: false, fingerprints: NOWFP });
    return r;
  };
  const args = (r, root) => ({ repos: [{ slug: r.slug, name: r.name, state: r.state }], checkout: null, root, fingerprints: NOWFP, now: NOW + 60_000, history, changed });

  const TL = 'acme__trialloss';
  const tlRoot = join(T, 'trial-loss-root');
  const tl = setUp(TL, tlRoot, 30, 5);
  t('DS-1195 the fixture: the trial counts every ticket through the last map', [wrappersRow(TL).state, wrappersRow(TL).n.on, wrappersRow(TL).n.off], ['trial', 35, 35]);
  const tlDry = recount({ ...args(tl, tlRoot), dryRun: true });
  t('DS-1195 AC1 the dry run says the trial would lose over half its tickets, and what changed',
    tlDry.lines.filter((l) => l.startsWith('trialloss wrappers')), ['trialloss wrappers: on 35 → 5, off 35 → 5 (trial: under half its tickets still count, as desk/bin/wrap.mjs changed since they ran; the map would keep its entries until Ben decides)']);
  const tlRun = recount({ ...args(tl, tlRoot), dryRun: false });
  const ask = eventsOf(TL, 'needs_you');
  t('DS-1195 AC1 one recount_review ask naming the lever and its counts before and after', [ask.length, ask[0]?.lever, ask[0]?.reason_code, ask[0]?.before, ask[0]?.after],
    [1, 'wrappers', 'recount_review', { on: 35, off: 35 }, { on: 5, off: 5 }]);
  t('DS-1195 AC1 its question words the counts and both choices', ask[0]?.reason,
    'The wrappers trial in trialloss has 35 on and 35 off tickets; counted again on the code each ran on, it has 5 on and 5 off, as desk/bin/wrap.mjs changed since they ran. '
    + 'The fingerprint map keeps wrappers\'s entries as they were until you decide. Count it on today\'s code from now (node ~/.claude/desk/bin/levers-evaluate.mjs --recount --accept-reset) or turn it off (levers decide trialloss wrappers off)');
  t('DS-1195 AC2 the ask names the code files that changed', ask[0]?.changed_files, ['desk/bin/wrap.mjs']);
  t('DS-1195 AC3 the map keeps the trial\'s entries as they were', [readFpMap(tlRoot).wrappers, tlRun.held], [OLD.wrappers, ['wrappers']]);
  t('DS-1195 AC3 and says so', tlRun.lines.some((l) => /fingerprint map written: .*\(wrappers left as it was until Ben decides\)$/.test(l)), true);
  evaluate({ repos: [tl], now: NOW + DAY, tz: 'UTC', root: tlRoot, frozen: false, fingerprints: NOWFP });
  t('DS-1195 AC3 so the next evaluation still counts the trial\'s tickets', [wrappersRow(TL).n.on, wrappersRow(TL).n.off], [35, 35]);
  recount({ ...args(tl, tlRoot), now: NOW + DAY + 60_000, dryRun: false });
  t('DS-1195 a recount run again while the ask waits asks no second time, and still keeps the map', [eventsOf(TL, 'needs_you').length, readFpMap(tlRoot).wrappers], [1, OLD.wrappers]);
  const accepted = recount({ ...args(tl, tlRoot), now: NOW + DAY + 120_000, dryRun: false, acceptReset: true });
  const acceptEv = eventsOf(TL, 'recount').at(-1);
  t('DS-1195 --accept-reset writes the map as counted, asks nothing, and records the acceptance',
    [readFpMap(tlRoot).wrappers, accepted.held, eventsOf(TL, 'needs_you').length, acceptEv?.accept_reset], [{ fp: 'part', from: [] }, [], 1, true]);
  t('DS-1195 --accept-reset answers the waiting ask', spendsNeedsYou(ask[0], acceptEv), true);
  t('DS-1195 a recount without --accept-reset answers nothing', spendsNeedsYou(ask[0], eventsOf(TL, 'recount')[0]), false);

  // AC4: a trial that keeps at least half its tickets has its map written as today.
  const TK = 'acme__trialkeep';
  const tkRoot = join(T, 'trial-keep-root');
  const tk = setUp(TK, tkRoot, 5, 5);
  const tkRun = recount({ ...args(tk, tkRoot), dryRun: false });
  t('DS-1195 AC4 a trial left with half its tickets is not asked about', [tkRun.lines.filter((l) => l.startsWith('trialkeep wrappers')), eventsOf(TK, 'needs_you').length],
    [['trialkeep wrappers: on 10 → 5, off 10 → 5'], 0]);
  t('DS-1195 AC4 and the map is written as today', [readFpMap(tkRoot).wrappers, tkRun.held], [{ fp: 'part', from: [] }, []]);

  // What changed, worded: files git history names, and fingerprints it could not place.
  t('DS-1195 AC2 a fingerprint no version of the code hashes to is named with today\'s',
    changedText({ files: ['a.mjs'], unfound: ['f1'], to: 'f9' }), 'a.mjs changed since they ran, and fingerprint f1 is not any version of its code in the git history (today\'s is f9)');

  // AC5: the daily evaluation that drops over half a trial's tickets as fp_reset puts one line in the digest.
  const TD = 'acme__trialdigest';
  const tdRoot = join(T, 'trial-digest-root');
  const td = fixture(TD, 30, 5);
  evaluate({ repos: [td], now: NOW, tz: 'UTC', root: tdRoot, frozen: false, fingerprints: { ...FP, wrappers: 'whole' } });
  evaluate({ repos: [td], now: NOW + DAY, tz: 'UTC', root: tdRoot, frozen: false, fingerprints: NOWFP });
  const reset = eventsOf(TD, 'fp_reset');
  t('DS-1195 AC5 the evaluation records how many trial tickets counted and how many it dropped', [reset.length, reset[0]?.dropped, reset[0]?.counted, reset[0]?.lever_state], [1, 60, 70, 'trial']);
  t('DS-1195 AC5 the digest has one line naming the lever and the tickets lost', changeLine(reset[0]),
    'wrappers in trialdigest lost 60 of its 70 trial ticket(s) when its code fingerprint changed (whole to part): those run on the old code are left out and its count restarts');
  t('DS-1195 AC5 a reset that keeps at least half a trial\'s tickets has no digest line', changeLine({ ...reset[0], dropped: 35 }), null);
  t('DS-1195 AC5 nor does one recorded before the counts were', changeLine({ ...reset[0], counted: undefined, lever_state: undefined }), null);
}

// ---- DS-1454: the draw rules' evaluation side ----------------------------------------------------------------
{
  const { ENTRIES, loadRegistry } = await import('../desk/bin/lever-registry.mjs');
  const { rollbackPin } = await import('../desk/bin/levers-auto.mjs');
  const { factorialArms, costEstimate } = await import('../desk/bin/levers-evaluate.mjs');
  // wrappers stood in for a finder model lever: its values a model against `config`, weighed as before.
  const FIND = loadRegistry({ ...ENTRIES, wrappers: { ...ENTRIES.wrappers, model: 'finder', values: ['config', 'sonnet'], baseline: 'config' } });
  const ev2 = (repos, registry = FIND) => evaluate({ repos, now: NOW, tz: 'UTC', root: join(T, `pooled-1454-${++seq}`), frozen: false, fingerprints: FP, registry });
  const finderArms = ['sonnet', 'config'];

  // AC2: a finder lever whose row would adopt is refused while a worker lever's trial is open in the repo.
  const I2 = 'acme__instrument';
  const i2rows = arms(I2, initial(I2), 30, better.on, better.off, finderArms);
  append(I2, { kind: 'assign', actor: 'levers-auto', reason_code: 'assigned_at_admission', reason: 'drew worker-model config', at: at(-25), ticket: 'W-1', arms: { 'worker-model': 'config' }, trial_ids: { 'worker-model': `${I2}/worker-model/initial` }, set: [] });
  ev2([repo(I2, i2rows)]);
  const i2 = wrappersRow(I2);
  t('AC2 a finder lever that would adopt is refused while the worker-model trial is open', [i2.decision, i2.state, i2.reason_code], ['hold', 'trial', 'instrument_trial_open']);
  t('AC2 the refusal names the open trial', [i2.reason.includes(`the worker-model trial ${I2}/worker-model/initial is open`), i2.next.needs], [true, `the worker-model trial ${I2}/worker-model/initial to adopt or stop`]);
  t('AC2 nothing is written to the log for it', transitionOf(I2).length, 0);
  t('AC2 the reason code has its wording', reasonWording('instrument_trial_open') != null, true);
  const I2b = 'acme__instrumentfree';
  ev2([repo(I2b, arms(I2b, initial(I2b), 30, better.on, better.off, finderArms))]);
  t('AC2 with no worker-model ticket drawn the finder lever adopts', wrappersRow(I2b).decision, 'adopt');

  // AC7: a model lever on trial in two repos pools its minimum per arm across both; each repo's guardrails
  // read its own tickets alone.
  const P7a = 'acme__poola';
  const P7b = 'acme__poolb';
  ev2([repo(P7a, arms(P7a, initial(P7a), 20, better.on, better.off, finderArms)),
    repo(P7b, arms(P7b, initial(P7b), 20, (i) => ({ ...better.on(i), ci_reds: 3 }), better.off, finderArms))]);
  const p7a = wrappersRow(P7a);
  const p7b = wrappersRow(P7b);
  t('AC7 20 per arm in each repo, 40 pooled: the model lever is past its minimum of 30', [p7a.reason_code !== 'below_min_sample', p7a.n.on, p7a.n.pooled_on], [true, 20, 40]);
  const ci = (x) => x.guardrails.find((g) => g.name === 'ci-reds');
  t('AC7 each repo\'s guardrails read its own 40 tickets: the breach in one holds it for harm there alone', [ci(p7a).sprt.checks, ci(p7a).sprt.crossed, ci(p7b).sprt.checks, ci(p7b).sprt.crossed, p7a.reason_code, p7b.reason_code], [40, false, 40, true, 'adopt_conditions_unmet', 'held_for_harm']);
  const P7c = 'acme__poolc';
  const P7d = 'acme__poold';
  ev2([repo(P7c, arms(P7c, initial(P7c), 20, better.on, better.off)), repo(P7d, arms(P7d, initial(P7d), 20, better.on, better.off))], REGISTRY);
  t('AC7 a lever that is not a model lever still needs its minimum in the repo', wrappersRow(P7c).reason_code, 'below_min_sample');

  // AC8 and AC9: a hold for harm rolls back an in-flight ticket on the lever's arm; any other hold does not.
  const pin = { set: ['worker-model'], arms: { 'worker-model': 'sonnet' }, trial_ids: { 'worker-model': 'r8/worker-model/initial' }, values: { 'worker-model': 'sonnet' }, fp: {}, block: null, at: at(-3) };
  const harm = { id: 'h1', kind: 'needs_you', lever: 'worker-model', reason_code: 'held_for_harm', state_id: null, guardrail: 'post-merge', at: at(-1) };
  const back = rollbackPin(pin, { slug: 'r8', events: [harm], now: new Date(NOW) });
  t('AC8 held for harm: the ticket starts on the baseline value, off the set', [back.values['worker-model'], back.set], ['config', []]);
  t('AC8 the rollback is recorded on the ticket, and its draw kept', [back.rollbacks['worker-model'], back.arms['worker-model']], [{ arm: 'sonnet', to: 'config', at: new Date(NOW).toISOString(), reason_code: 'held_for_harm', event_id: 'h1', guardrail: 'post-merge' }, 'sonnet']);
  t('AC8 a ticket rolled back is not rolled back again', rollbackPin(back, { slug: 'r8', events: [harm] }), null);
  t('AC8 a ticket on the baseline arm is left as it is', rollbackPin({ ...pin, set: [], arms: { 'worker-model': 'config' }, values: { 'worker-model': 'config' } }, { slug: 'r8', events: [harm] }), null);
  const heldPin = { set: ['wrappers'], arms: { wrappers: 'adopted' }, trial_ids: { wrappers: 'r8/wrappers/a1' } };
  const adoptedState = { id: 'a1', kind: 'transition', lever: 'wrappers', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', at: at(-5) };
  t('AC8 an adopted lever held for harm rolls back its holdback\'s adopted arm', rollbackPin(heldPin, { slug: 'r8', events: [adoptedState, { ...harm, lever: 'wrappers', state_id: 'a1' }] })?.set, []);
  for (const code of ['trip_held', 'revert_held_no_bound']) {
    t(`AC9 held for ${code}: the pin is unchanged`, rollbackPin(pin, { slug: 'r8', events: [{ ...harm, reason_code: code }] }), null);
  }
  t('AC8 a hold for harm Ben has answered rolls back no ticket', rollbackPin(pin, { slug: 'r8', events: [harm, { id: 'k1', kind: 'override', lever: 'worker-model', to: 'trial', actor: 'ben', reason_code: 'ben_override', at: at(-0.5) }] }), null);
  const { pinDisagrees } = await import('../desk/bin/lever-pin.mjs');
  t('AC8 a start before the rollback, which ran the lever, still agrees with the rolled-back pin', [pinDisagrees(back.set, ['worker-model'], back.rollbacks), pinDisagrees(back.set, [], back.rollbacks)], [false, false]);
  t('AC8 a start off the pin on another lever still disagrees', pinDisagrees(back.set, ['codex'], back.rollbacks), true);
  t('AC9 a hold for harm in an earlier run of the lever\'s state does not roll back a ticket drawn under this one', rollbackPin({ ...pin, trial_ids: { 'worker-model': 'r8/worker-model/t2' } }, { slug: 'r8', events: [{ id: 't2', kind: 'override', lever: 'worker-model', to: 'trial', actor: 'ben', reason_code: 'ben_override', at: at(-2) }, harm] }), null);

  // AC10: an evaluation of a repo whose row names no quality-risk lever with trial: enrols none.
  const E10 = 'acme__unenrolled';
  const e10 = repo(E10, arms(E10, initial(E10), 5));
  evaluate({ repos: [{ ...e10, trial: ['codex'] }], now: NOW, tz: 'UTC', root: join(T, 'pooled-1454-e10'), frozen: false, fingerprints: FP });
  const q10 = evalsOf(E10).filter((x) => x.layer === 'quality-risk');
  t('AC10 a quality-risk lever the row does not enrol is not weighed, saying so', q10.filter((x) => x.lever !== 'codex').every((x) => x.reason_code === 'not_evaluated' && x.reason.includes('its levers row does not name trial:')), true);
  t('AC10 the one it names is weighed', q10.find((x) => x.lever === 'codex').reason_code, 'below_min_sample');

  // AC12: the cost ratio takes the factorial arms and their interaction with the arm weighed.
  const FAC = loadRegistry({ ...ENTRIES, memory: { ...ENTRIES.memory, layer: 'factorial' } });
  t('AC12 a row\'s factorial arms, but the lever weighed', [factorialArms({ pin: { arms: { memory: 'on', wrappers: 'off', codex: 'on' } } }, 'wrappers', FAC), factorialArms({ pin: { arms: { memory: 'on' } } }, 'memory', FAC)], [{ memory: 1 }, {}]);
  // The arm does nothing; the factorial lever doubles cost, and with the arm on triples it. It is on for
  // most of the arm's tickets and few of the others', so a fit without its terms reads the arm as dearer.
  const mix = [];
  for (let i = 0; i < 80; i++) {
    const on = i < 40;
    const f = on ? i % 5 !== 0 : i % 5 === 0;
    mix.push({ cost: 10 * (f ? (on ? 3 : 2) : 1) * (1 + ((i % 7) - 3) * 0.01), on, repo: 'a', size: 'S', week: 1, factorial: { memory: f ? 1 : 0 } });
  }
  const plain = costRatio(mix.map(({ factorial, ...r }) => r));
  const withTerms = costRatio(mix);
  t(`AC12 without the factorial terms the arm reads dearer (${plain?.toFixed(2)}); with them and their interaction it reads even (${withTerms?.toFixed(2)})`, [plain > 1.5, Math.abs(withTerms - 1) < 0.05], [true, true]);
  const viaPins = costEstimate(mix.map((r, i) => ({ cost: r.cost, on: r.on, slug: 'a', size: 'S', admitted_at: at(-10), merged_at: at(-1), key: `X-${i}`, pin: { arms: { wrappers: r.on ? 'on' : 'off', memory: r.factorial.memory ? 'on' : 'off' } } })), { seed: 'ac12', scope: 'repo', lever: 'wrappers', registry: FAC });
  t('AC12 the evaluation\'s cost estimate reads the factorial arms from each ticket\'s pin', Math.abs(viaPins.ratio - 1) < 0.05, true);
  t('AC12 a factorial arm no ticket varies on is left out, so the fit stands', Math.abs(costRatio(doubled.map((r) => ({ ...r, factorial: { memory: 1 } }))) - 2) < 0.05, true);
}

// ---- DS-1551: text-model, weighed on its tickets' Stage 7 dollars and redos ----------------------------
{
  const { GUARDS } = await import('../desk/bin/levers-evaluate.mjs');
  const TM = 'text-model';
  const tmRow = (slug, arm, o = {}) => row(slug, 'off', null, { stage7_starts: 1, stage7_cost: arm === 'sonnet' ? 1 : 2, stage7_models: [arm === 'sonnet' ? 'sonnet' : 'opus'], text_redos: 0, stage7_redos: 0,
    pin: { set: arm === 'sonnet' ? [TM] : [], arms: { [TM]: arm }, trial_ids: { [TM]: `${slug}/${TM}/initial` }, fp: null }, ...o });
  const both = (slug, n, sonnet = {}, config = {}) => ['sonnet', 'config'].flatMap((a) => Array.from({ length: n }, () => tmRow(slug, a, a === 'sonnet' ? sonnet : config)));
  const lineOf = (slug) => evalsOf(slug).filter((x) => x.lever === TM).at(-1);

  const S = 'acme__text';
  run([repo(S, [...both(S, 12),
    tmRow(S, 'sonnet', { stage7_models: ['sonnet', 'opus'] }), tmRow(S, 'sonnet', { stage7_models: [null] }), tmRow(S, 'config', { stage7_models: ['sonnet'] }),
    tmRow(S, 'sonnet', { pin_mismatch: true }), tmRow(S, 'sonnet', { location: 'cloud', tokens: { input: 1 } }), tmRow(S, 'sonnet', { stage7_cost: null }), tmRow(S, 'config', { stage7_starts: 0, stage7_cost: null, stage7_models: [] })])]);
  const line = lineOf(S);
  t('AC3 its cost is Stage 7 dollars per ticket, not the ticket\'s whole cost', [line.value_report.sonnet.usd_per_ticket, line.value_report.config.usd_per_ticket, line.cost.usd_per_admitted, Math.round(line.mechanism.est * 100)], [1, 2, { on: 1, off: 2 }, -50]);
  t('AC6 no ticket is weighed under an arm its Stage 7 did not run on, or that ran no Stage 7', [line.n.on, line.n.off, line.n.excluded['Stage 7 ran on another model'], line.n.excluded.pin_mismatch, line.n.excluded['ran in the cloud'], line.n.excluded.cost_incomplete], [12, 12, 3, 1, 1, 1]);
  t('AC3 with the arms redone alike the redo guardrail holds nothing', [line.reason_code, line.guardrails.find((g) => g.name === 'redo')?.sprt?.crossed ?? false], ['below_min_sample', false]);

  const R = 'acme__text-redo';
  run([repo(R, both(R, 30, { text_redos: 2, stage7_redos: 0 }, { text_redos: 0, stage7_redos: 9 }))]);
  const redo = lineOf(R);
  t('AC3 an arm whose text is written again more often is held for harm by the sequential test', [redo.decision, redo.reason_code, redo.guardrails.find((g) => g.name === 'redo')?.sprt.crossed], ['hold', 'held_for_harm', true]);
  t('AC3 and asks for the person\'s call, naming the lever and the guardrail', eventsOf(R, 'needs_you').map((x) => [x.lever, x.reason_code, x.guardrail]), [[TM, 'held_for_harm', 'redo']]);
  t('AC5 the report carries each arm\'s redos per ticket', [redo.value_report.sonnet.redos_per_ticket, redo.value_report.config.redos_per_ticket], [2, 0]);
  t('AC3 another Stage 7 lever\'s redos are still its Stage 7 re-runs', GUARDS.redo.value({ stage7_redos: 3, text_redos: 1 }), 3);
  t('AC5 no other model lever\'s report carries redos', evalsOf(R).filter((x) => x.lever !== TM && x.value_report).some((x) => Object.values(x.value_report).some((v) => 'redos_per_ticket' in v)), false);

  // A person's own rewrite of the text: what GitHub and Jira hold beyond the workers' own edits.
  const { handRewritten } = await import('../desk/bin/hand-edits.mjs');
  const user = { __typename: 'User' };
  const body = (text, shot) => `<!-- desk-pr: body -->\n${text}\n| Before | After |\n| ${shot} | x |\n<!-- desk-pr: end -->\npreview: ${shot}`;
  const edits = (...bodies) => ({ nodes: bodies.map(([diff, editor = user], i) => ({ editedAt: at(-5 + i), diff, editor })).reverse() });
  const none = { nodes: [] };
  const PRS = {
    p1: { userContentEdits: edits([body('A', '_drag a.png_')], [body('A', 'img')]), timelineItems: none },
    p2: { userContentEdits: edits([body('A', 'x')], [body('B', 'x')]), timelineItems: none },
    p3: { userContentEdits: edits([body('A', 'x')], [body('B', 'x')]), timelineItems: none },
    p4: { userContentEdits: none, timelineItems: { nodes: [{ actor: user }] } },
    p5: { userContentEdits: edits([body('A', 'x')], [body('B', 'x'), { __typename: 'Bot' }]), timelineItems: none },
    p6: null, p7: { userContentEdits: none, timelineItems: none }, p8: { userContentEdits: none, timelineItems: none },
    p9: { userContentEdits: edits([body('- [ ] read it', 'x')], [body('- [x] read it', 'x')]), timelineItems: none },
  };
  const ghHand = () => ({ status: 1, stdout: JSON.stringify({ data: { repository: PRS } }) });
  // Jira holds the marker's key as a link, so the marker's two halves are apart in the comment's body.
  const desk = (key) => [{ type: 'text', text: '(' }, { type: 'inlineCard', attrs: { url: `https://x.test/browse/${key}#icft=${key}` } }, { type: 'text', text: '/desk-ticket)' }];
  const comment = (edited, content) => ({ created: at(-3), updated: edited ? at(-2) : at(-3), body: { type: 'doc', content: [{ type: 'paragraph', content }] } });
  const issues = [
    { key: 'H-7', fields: { comment: { comments: [comment(true, desk('H-7'))] } } },
    { key: 'H-8', fields: { comment: { comments: [comment(true, [{ type: 'text', text: 'my own note' }]), comment(false, desk('H-8'))] } } },
  ];
  const searched = [];
  const search = (target, jql, max, fields) => { searched.push([target.cwd, jql, fields]); return { ok: true, issues }; };
  const asked = [...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({ key: `H-${n}`, pr: n, edits: { pr: n === 2 ? 1 : 0, comment: 0 } })), { key: 'issue-4', pr: null, edits: null }];
  t('AC3 a rewrite by the person is one the workers did not make: an image filled in, a ticked task, a worker\'s or a bot\'s edit, an unreadable PR and the person\'s own comment are none',
    [...handRewritten(asked, { repo: 'o/n', target: { cwd: T }, gh: ghHand, search })], ['H-3', 'H-4', 'H-7']);
  t('AC3 Jira is asked about its own keys alone, for their comments', searched, [[T, `key in (${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `H-${n}`).join(', ')})`, ['comment']]]);
  t('AC3 with no Jira to ask, or a search that failed, no comment counts', [{ why: 'its §4 Tracker is none' }, { cwd: T }].map((target) => [...handRewritten(asked, { repo: 'o/n', target, gh: ghHand, search: () => ({ ok: false, why: 'down' }) })]), [['H-3', 'H-4'], ['H-3', 'H-4']]);

  // repoRows counts it as one more redo, on the tickets that drew an arm of the lever alone.
  const { repoRows } = await import('../desk/bin/levers-evaluate.mjs');
  const dir = join(T, 'hand-batch');
  mkdirSync(join(dir, 'state', 'logs'), { recursive: true });
  const added = new Date(NOW - 3 * DAY).toISOString();
  const pinned = (arms) => ({ set: [], arms, trial_ids: {}, fp: {}, block: null, at: added });
  writeFileSync(join(dir, 'queue.json'), JSON.stringify({ tickets: Object.fromEntries([['H-3', 3, { [TM]: 'sonnet' }], ['H-4', 4, { wrappers: 'on' }], ['H-7', 7, { [TM]: 'sonnet' }]].map(([key, pr, arms]) => [key, { key, state: 'done', added_at: added, merged_at: at(-1), result: { pr }, branch: `feat/${key}`, levers: pinned(arms) }])) }));
  for (const key of ['H-3', 'H-4', 'H-7']) {
    writeFileSync(join(dir, 'state', 'logs', `${key}.log`), [{ type: 'desk_spawn', session: key, stage: '7', model: 'sonnet', at: at(-2) }, { type: 'system', subtype: 'init', session_id: key }, { type: 'result', total_cost_usd: 1 }].map((x) => `${JSON.stringify(x)}\n`).join(''));
  }
  const gh = (args) => (args[0] === 'api' ? ghHand() : { status: 0, stdout: '[]' });
  // Jira answers only in the repo's own checkout, which its config names under ~, and without the
  // calling repo's overrides.
  const checkout = join(T, 'home', 'hand');
  for (const d of [checkout, join(T, 'config', 'repos', 'acme__hand')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(T, 'config', 'repos', 'acme__hand', 'config.md'), '## 2. Paths\n| Field | Value |\n|---|---|\n| Primary repo root | `~/hand` |\n\n## 4. Tracker\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n');
  const jira = ({ cwd, env }) => (cwd === checkout && env && !('DESK_REPO_DIR' in env) ? { ok: true, issues } : { ok: false, why: 'another repo' });
  process.env.DESK_REPO_DIR = T;
  const got = repoRows({ slug: 'acme__hand', ghRepo: 'o/n', now: NOW, batches: [{ name: 'h', queue: join(dir, 'queue.json'), state: join(dir, 'state') }], gh, search: jira });
  delete process.env.DESK_REPO_DIR;
  t('AC3 a hand rewrite of the PR or the ticket comment is one more text redo, on a ticket of the lever alone', got.rows.map((r) => [r.key, r.stage7_starts, r.text_redos, r.ci_reds]), [['H-3', 1, 1, 0], ['H-4', 1, 0, 0], ['H-7', 1, 1, 0]]);
}

// DS-1445 AC7: a cloud ticket whose session ended with no captured usage is left out of every lever's arms.
{
  const { excludedWhy: why, CLOUD_USAGE_MISSING } = await import('../desk/bin/levers-evaluate.mjs');
  const unread = { input: null, output: null, cache_read: null, cache_write: null, model: null, why: 'x' };
  const read = { input: 10, output: 2, cache_read: 30, cache_write: 4, model: 'm', why: null };
  const cloud = { location: 'cloud', cost: 0, cost_complete: false, tokens: unread };
  t('DS-1445 AC7 the reason is "cloud usage missing"', CLOUD_USAGE_MISSING, 'cloud usage missing');
  t('DS-1445 AC7 a cloud ticket with no captured usage is left out, for any lever and for the ticket-wide reading', [why(cloud, 'worker-model', null), why(cloud, null, null)], [CLOUD_USAGE_MISSING, CLOUD_USAGE_MISSING]);
  t('DS-1445 AC7 a cloud row with no token record at all reads the same', why({ location: 'cloud', cost_complete: false }, 'worker-model', null), CLOUD_USAGE_MISSING);
  t('DS-1445 a pin mismatch still comes first', why({ ...cloud, pin_mismatch: true }, null, null), 'pin_mismatch');
  t('DS-1445 a cloud ticket whose usage was captured is not "cloud usage missing"', why({ ...cloud, tokens: read }, null, null), 'cost_incomplete');
  t('DS-1445 a local ticket is never "cloud usage missing"', [why({ location: 'local', cost: 1, cost_complete: true, tokens: unread }, null, null), why({ location: 'local', cost: 1, cost_complete: false, tokens: unread }, null, null)], [null, 'cost_incomplete']);
  const ran = { location: 'cloud', cost: 1, cost_complete: true, tokens: read };
  t('DS-1550 AC7 a ticket that ran in the cloud is weighed under no finder-model arm, its pin drawn before or not', [why(ran, 'finder-model', null), why({ ...ran, location: 'local' }, 'finder-model', null)], ['ran in the cloud', null]);
  t('DS-1550 AC7 a lever not needing local workers still weighs it, as does the ticket-wide reading', [why(ran, 'codex', null), why(ran, null, null)], [null, null]);
}
// DS-1437: the start-text lever is weighed on desk text bytes per start (the system prompt, first message,
// --agents file and desk skill files read before the first edit), over the starts that recorded all four,
// and its row reports each arm's bytes per start.
{
  const { MECHANISMS, startTextReport } = await import('../desk/bin/levers-evaluate.mjs');
  const s = (sys, prompt, agents, read) => ({ system_bytes: sys, prompt_bytes: prompt, agents_bytes: agents, desk_read_bytes: read });
  const row = { start_records: [s(1000, 200, 300, 500), s(1000, 100, 300, 100), s(1000, 100, null, 100)] };
  const m = MECHANISMS['start-text'];
  t('DS-1437 AC1 the mechanism sums the four figures over the starts that recorded all of them', [m.num(row), m.den(row)], [3500, 2]);
  const rows = [
    { lever: 'start-text', arm: 'config', start_records: [s(1000, 200, 300, 1500)] },
    { lever: 'start-text', arm: 'diet', start_records: [s(1000, 200, 300, 500), s(1000, 200, 300, 300)] },
    { lever: 'start-text', arm: 'diet', start_records: [] },
  ];
  t('DS-1437 AC7 the report gives each arm its tickets, starts and bytes per start',
    JSON.stringify(startTextReport(rows, null, 'config')), JSON.stringify({ config: { tickets: 1, starts: 1, bytes_per_start: 3000 }, diet: { tickets: 2, starts: 2, bytes_per_start: 1900 } }));
}

// ---- DS-1632: rereview-seats is weighed on review-stage spend, and adopts only with 20 shadow rounds and the blind audits ----
{
  const { MECHANISMS, reviewCost } = await import('../desk/bin/levers-evaluate.mjs');
  const RS = 'rereview-seats';
  // A ticket's stage costs (withLedgerCost's cost_by_stage): its build, its Stage 4b review and the seats it ran in shadow.
  const stages = (build, review, shadow) => [{ stage: '3', runs: 1, usd: build }, { stage: '4b', runs: 1, usd: review }, ...(shadow == null ? [] : [{ stage: 'shadow', runs: 1, usd: shadow }])];
  // The narrow arm's review costs 2 and its shadow seats 0.5 against the whole panel's 4, on the same build of 6.
  const rsRow = (slug, arm, o = {}) => {
    const build = around(6);
    const review = around(arm === 'narrow' ? 2 : 4);
    const shadow = arm === 'narrow' ? around(0.5) : null;
    return row(slug, 'off', null, { cost: build + review + (shadow ?? 0), cost_by_stage: stages(build, review, shadow), pin: { set: arm === 'narrow' ? [RS] : [], arms: { [RS]: arm }, trial_ids: { [RS]: `${slug}/${RS}/initial` }, fp: null }, ...o });
  };
  const both = (slug, n) => ['narrow', 'config'].flatMap((a) => Array.from({ length: n }, () => rsRow(slug, a)));
  // `k` of the narrow arm's tickets ran a round 2 in shadow, its dropped seats confirming `confirmed` findings of which the arm missed `missed`.
  const shadowed = (r, k, { confirmed = 1, missed = 0 } = {}) => {
    r.rows.filter((x) => x.pin.arms[RS] === 'narrow').slice(0, k).forEach((x, i) => writeFileSync(join(r.state, 'workers', `${x.key}.findings.jsonl`), [
      { ticket: x.key, round: 1, reviewer: 'self', p0: 0, p1: 0, p2: 0, fixed: 0 },
      { ticket: x.key, round: 2, reviewer: 'self', head: i.toString(16).padStart(40, 'c'), p0: 0, p1: 0, p2: 0, fixed: 0, shadow_confirmed: confirmed, shadow_missed: missed },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n'));
    return r;
  };
  const audited = (r) => { writeFileSync(join(r.state, 'audit.jsonl'), `${JSON.stringify({ v: 1, at: at(-2), repo: r.slug, ticket: 'T-a', trial_id: `${r.slug}/${RS}/initial`, reviewer: 'audit', p0: 0, p1: 0, usd: 4.2 })}\n`); return r; };
  const lineOf = (slug) => evalsOf(slug).filter((x) => x.lever === RS).at(-1);

  // AC1: the mechanism is review-stage dollars, shadow seats included, per merged ticket, with a 15% minimum.
  const m = MECHANISMS[RS];
  t('DS-1632 AC1 a ticket\'s review cost is its Stage 4b and shadow seat dollars, not its build', [m.num({ cost: 9, cost_by_stage: stages(6, 2, 0.5) }), m.den({}), m.merged], [2.5, 1, true]);
  t('DS-1632 AC1 a review stage with no dollars known, or no stages at all, is no figure; a ticket that ran no review cost none for it',
    [reviewCost({ cost: 6.5, cost_by_stage: stages(6, null, 0.5) }), reviewCost({ cost: 8, cost_by_stage: stages(6, 2, null).concat({ stage: 'shadow', runs: 1, usd: null }) }), reviewCost({ cost: 8 }), reviewCost({ cost: 5, cost_by_stage: [{ stage: '3', runs: 1, usd: 5 }] })], [null, null, null, 0]);
  t('DS-1632 AC1 the review rounds of fix tries, resumed runs and later stages count, beside the shadow seats they ran',
    reviewCost({ cost: 16, cost_by_stage: [...stages(6, 2, 0.5), { stage: '7', runs: 1, usd: 1 }, { stage: 'task', runs: 2, usd: 3 }, { stage: 'resume', runs: 1, usd: 1.5 }, { stage: 'plan-batch', runs: 1, usd: 2 }] }), 8);
  t('DS-1632 AC1 a Fable try, which usage-ledger books under its own escalation stage, still counts as a fix try re-running review',
    reviewCost({ cost: 12.5, cost_by_stage: [...stages(6, 2, 0.5), { stage: 'escalation', runs: 1, usd: 4 }] }), 6.5);
  t('DS-1632 AC1 a ticket whose whole cost is not known (a run with no dollars, or no line) is no figure, though the stages it has read zero for review',
    [reviewCost({ cost: null, cost_by_stage: [{ stage: '3', runs: 1, usd: 5 }] }), reviewCost({ cost_by_stage: stages(6, 2, 0.5) })], [null, null]);
  t('DS-1632 AC1 the registry weighs it on review-stage dollars per merged ticket, its minimum down 15%', [REGISTRY[RS].mechanism.metric, REGISTRY[RS].mechanism.minimum, REGISTRY[RS].shadow_rounds], ['review-stage dollars per merged ticket', 0.15, 20]);
  const S1 = 'acme__rr-spend';
  run([repo(S1, [...both(S1, 12), rsRow(S1, 'narrow', { merged_at: null, state: 'parked', cost_by_stage: stages(6, 100, 50) })])]);
  const l1 = lineOf(S1);
  t(`DS-1632 AC1 the decision line reads the narrow arm's review spend down about 37.5% (${l1.mechanism.est}), not its whole cost's 15%, a parked ticket's review left out`,
    [l1.mechanism.metric, l1.mechanism.min_benefit, Math.abs(l1.mechanism.est + 0.375) < 0.02, l1.n.on, l1.n.off], ['review-stage dollars per merged ticket', -0.15, true, 12, 12]);

  // AC3: 40 merged per arm meeting the cost and mechanism rules, the audits recorded, 12 shadow rounds: it holds and names the 8 still needed.
  const S3 = 'acme__rr-shadow-short';
  run([audited(shadowed(repo(S3, both(S3, 40)), 12))]);
  const l3 = lineOf(S3);
  t('DS-1632 AC3 short of 20 shadow rounds: it holds on trial, naming them', [l3.decision, l3.state, l3.reason_code, l3.shadow_rounds, /12 of the 20 review rounds/.test(l3.reason), l3.next.needs], ['hold', 'trial', 'shadow_rounds_short', { have: 12, need: 20 }, true, '8 more review round(s) on its arm run in shadow']);
  t('DS-1632 AC3 the mechanism, cost and guardrails alone would adopt it', [l3.mechanism.p_benefit >= 0.9, l3.cost.hi90 < 1, l3.guardrails.every((g) => ['ok', 'not_applicable'].includes(g.status))], [true, true, true]);
  t('DS-1632 AC3 the reason code has its wording', typeof reasonWording('shadow_rounds_short'), 'string');
  // The maximum sample (triage's call): short of its shadow rounds alone, it holds as no_figure_yet does; short of anything more, it reverts.
  const atMax = { ...base, n: { on: 150, off: 150 }, ...good };
  const held = decide({ ...atMax, shadowRounds: { have: 12, need: 20 } });
  t('DS-1632 AC3 at the maximum sample, short of its shadow rounds alone, it holds naming them', [held.decision, held.reason_code, held.next.needs], ['hold', 'shadow_rounds_short', '8 more review round(s) on its arm run in shadow']);
  const dear = decide({ ...atMax, cost: { ratio: 1.02, lo90: 0.95, hi90: 1.1 }, shadowRounds: { have: 12, need: 20 } });
  t('DS-1632 AC3 at the maximum sample, short of them and of another condition, it reverts', [dear.decision, dear.reason_code, /12 of the 20 review rounds/.test(dear.reason)], ['revert', 'max_sample_no_adopt', true]);
  t('DS-1632 a lever naming no shadow rounds adopts as before', decide({ ...base, ...good }).decision, 'adopt');

  // AC4: 20 shadow rounds but no blind audit, or one due and not recorded: it holds and names the audits.
  const S4 = 'acme__rr-no-audit';
  run([shadowed(repo(S4, both(S4, 40)), 20)]);
  const l4 = lineOf(S4);
  t('DS-1632 AC4 with its 20 shadow rounds and no blind audit recorded, it holds naming the audit', [l4.decision, l4.reason_code, l4.shadow_rounds.have, /no blind audit/.test(l4.next.needs)], ['hold', 'audit_missing', 20, true]);
  const S4b = 'acme__rr-audit-due';
  const r4b = audited(shadowed(repo(S4b, both(S4b, 40)), 20));
  writeFileSync(join(r4b.state, 'audit-queue.json'), JSON.stringify({ v: 1, trials: {}, items: { 'T-q': { ticket: 'T-q', trial_id: `${S4b}/${RS}/initial`, lever: RS, state: 'deferred' } } }));
  run([r4b]);
  const l4b = lineOf(S4b);
  t('DS-1632 AC4 with an audit due and not recorded, it holds naming it', [l4b.decision, l4b.reason_code, l4b.next.needs], ['hold', 'audits_pending', 'the 1 due audit(s) to be recorded']);

  // AC5: 20 shadow rounds, the audit recorded and every other condition met: it adopts.
  const S5 = 'acme__rr-adopts';
  run([audited(shadowed(repo(S5, both(S5, 40)), 20))]);
  const l5 = lineOf(S5);
  t('DS-1632 AC5 it adopts on the narrow arm, the line naming its shadow rounds and audit', [l5.decision, l5.state, l5.reason_code, transitionOf(S5, RS).map((x) => x.to), /20 review rounds run in shadow/.test(l5.reason), /1 blind audit/.test(l5.reason)], ['adopt', 'adopted', 'adopt_all_conditions', ['adopted'], true, true]);

  // AC6: shadow rounds whose dropped seats found P0s or P1s the arm missed count against its guardrail.
  const S6 = 'acme__rr-misses';
  run([audited(shadowed(repo(S6, both(S6, 40)), 20, { confirmed: 2, missed: 1 }))]);
  const l6 = lineOf(S6);
  const misses = l6.guardrails.find((g) => g.name === 'shadow-misses');
  t('DS-1632 AC6 the arm\'s misses count against the shadow guardrail, which holds it for harm', [misses?.confirmed, misses?.missed, misses?.status, l6.decision, l6.reason_code], [40, 20, 'breached', 'hold', 'held_for_harm']);
}

// ---- DS-2031: acceptance is scored on every ticket 7 days after it is admitted ------------------------------------------
{
  const { leverLine, recount, timeEstimate, withFailures } = await import('../desk/bin/levers-evaluate.mjs');
  const { guardrailStatus } = await import('../desk/bin/levers-view.mjs');
  const { append: note } = await import('../desk/bin/ticket-ledger.mjs');
  const acceptance = (x) => x.guardrails.find((g) => g.name === 'acceptance');
  const open = (state, o = {}) => ({ merged_at: null, state, cost_complete: false, ...o });
  const young = { admitted_at: at(-6), start_records: [] };
  for (const arm of ['on', 'off']) {
    // Beside 30 accepted tickets an arm, more on `arm` alone, a kind at a time.
    const scored = (name, more) => {
      const slug = `acme__aged-${name}-${arm}`;
      run([repo(slug, [...arms(slug, initial(slug), 30, better.on, better.off), ...more.map((o) => row(slug, arm, initial(slug), o))])]);
      const x = wrappersRow(slug);
      return { x, ac: acceptance(x), mine: acceptance(x).tickets[arm], other: acceptance(x).tickets[arm === 'on' ? 'off' : 'on'] };
    };
    const plain = { accepted: 30, not_accepted: 0, pending: 0, failures: 0 };
    const p = scored('pending', [{ ...young, merged_at: at(-5) }, { ...young, ...open('running') }, { ...young, ...open('parked') }]);
    t(`DS-2031 AC1 tickets admitted 6 days ago, merged or not, are pending and in no rate (${arm} arm)`, [p.mine, p.other, p.ac.est], [{ ...plain, pending: 3 }, plain, 0]);
    const n = scored('late', [open('running'), open('parked'), open('failed', { failed_at: at(-18) }), { merged_at: at(-11) }, { merged_at: at(-13) }]);
    t(`DS-2031 AC2, AC3 merged on day 7 is accepted; still running, parked, failed or merged on day 9 is not (${arm} arm)`, [n.mine, n.other], [{ accepted: 31, not_accepted: 4, pending: 0, failures: 1 }, plain]);
    t(`DS-2031 AC3 the open ticket counts in acceptance alone (${arm} arm)`, [Math.round(n.ac.est * 1e4) / 1e4, n.x.n.outcomes[arm], n.x.n[arm]], [arm === 'on' ? -0.1143 : 0.1143, 34, 32]);
    t(`DS-2031 AC4 the printed line gives the count of failures (${arm} arm)`, leverLine(n.x, 'aged').includes(`${arm} 31 of 35 (0 pending, 1 failed)`), true);
    // Moved to another batch on day 3 or 15, so admitted there afresh: the age is from the first admission.
    const m = scored('moved', [{ first_admitted_at: at(-20), admitted_at: at(-17), merged_at: at(-11) }, { first_admitted_at: at(-20), admitted_at: at(-5), failed_at: at(-18), ...open('running') }]);
    t(`DS-2031 AC3, AC4 a ticket moved between batches is scored from its first admission (${arm} arm)`, m.mine, { ...plain, not_accepted: 2, failures: 1 });
    const c = scored('cloud', [open('running', { location: 'cloud', tokens: { input: null } })]);
    t(`DS-2031 AC3 an open cloud ticket, whose usage is not captured yet, is not accepted (${arm} arm)`, c.mine, { ...plain, not_accepted: 1 });

    // AC4: a failure a requeue cleared is read from the ledger, whichever way the ledger holds it.
    const dir = join(T, `failures-${arm}`);
    const say = (type, key, when, data) => note(dir, { type, batch: 'standing', key, at: at(when), data }, { by: 'test' });
    const F = (key, o = {}) => ({ key, on: arm === 'on', admitted_at: at(-20), ...o });
    say('failed', 'F-1', -18, { subtype: 'x' });
    say('requeued', 'F-1', -17.9, {});
    say('legacy_set', 'F-2', -18, { fields: { state: 'failed', failed: { why: 'preflight', at: at(-18) } } });
    say('failed', 'F-3', -12, { subtype: 'x' });
    say('failed', 'F-4', -21, { subtype: 'x' });
    const failed = (rows, batches) => withFailures(rows, batches).filter((r) => r.failed_early).map((r) => r.key);
    t(`DS-2031 AC4 a retried failure counts, in the ticket's 7 days alone, and its queue entry's where the ledger has none (${arm} arm)`,
      [failed([F('F-1'), F('F-2'), F('F-3'), F('F-4'), F('F-5', { failed_at: at(-19) }), F('F-6')], [{ name: null, queue: join(dir, 'queue.json') }]), failed([F('F-1', { failed_at: at(-19) })], [])],
      [['F-1', 'F-2', 'F-5'], ['F-1']]);

    // AC6: `arm` merges the same share, 4 days later a ticket.
    const slug = `acme__aged-slow-${arm}`;
    const late = () => ({ merged_at: at(-14) });
    const soon = () => ({ merged_at: at(-18) });
    const both = arms(slug, initial(slug), 30, arm === 'on' ? late : soon, arm === 'on' ? soon : late);
    run([repo(slug, [...both, row(slug, 'on', initial(slug), open('running')), row(slug, 'off', initial(slug), open('running'))])]);
    const want = timeEstimate(both.map((r) => ({ ...r, on: r.pin.arms.wrappers === 'on' })), { seed: 's', scope: 'pooled' });
    const x = wrappersRow(slug);
    t(`DS-2031 AC6 an arm that merges the same share more slowly is level on acceptance, its time ratio as before (${arm} arm slow)`,
      [acceptance(x).est, x.time.ratio, x.time.hours, x.time.n.on, x.time.n.off, x.time.ratio], [0, want.ratio, want.hours, 30, 30, arm === 'on' ? 5 : 0.2]);
  }

  // AC1: the pending tickets are not in acceptance's minimum sample, so a lever that would adopt waits for them.
  const W = 'acme__aged-waiting';
  run([repo(W, arms(W, initial(W), 30, (i) => ({ ...better.on(i), ...(i ? {} : { admitted_at: at(-6) }) }), () => ({ denials: 1 })))]);
  const w = wrappersRow(W);
  t('DS-2031 AC1 with 29 of 30 tickets old enough on an arm, acceptance is too early and the lever holds', [acceptance(w).status, acceptance(w).tickets.on, w.decision, w.reason_code],
    ['too_early', { accepted: 29, not_accepted: 0, pending: 1, failures: 0 }, 'hold', 'adopt_conditions_unmet']);
  t('DS-2031 AC1 the view reads the same sample, whatever the arms\' merged tickets', guardrailStatus(acceptance(w), 500, 30), 'too_early');
  const WO = 'acme__aged-waiting-off';
  run([repo(WO, arms(WO, initial(WO), 30, better.on, (i) => ({ denials: 1, ...(i ? {} : { admitted_at: at(-6) }) })))]);
  const wo = wrappersRow(WO);
  t('DS-2031 AC1 and so with the 29 on the off arm', [acceptance(wo).status, acceptance(wo).tickets.off, wo.decision, wo.reason_code, guardrailStatus(acceptance(wo), 500, 30)],
    ['too_early', { accepted: 29, not_accepted: 0, pending: 1, failures: 0 }, 'hold', 'adopt_conditions_unmet', 'too_early']);
  const none = 'acme__aged-none';
  run([repo(none, arms(none, initial(none), 3, () => young, () => young))]);
  t('DS-2031 AC1 with every ticket pending, acceptance has no figure yet', [acceptance(wrappersRow(none)).est, acceptance(wrappersRow(none)).status], [null, 'too_early']);
  // At the maximum sample a lever only waiting for its tickets to age holds; one that fails otherwise reverts.
  const atMax = (p_benefit) => decide({ state: 'trial', n: { on: 150, off: 150 }, minN: 30, maxN: 150, now: NOW, holdbackWeeks: 4, guardrails: [acceptance(w)],
    mechanism: { metric: 'm', min_benefit: -0.25, est: -0.6, lo90: -0.7, hi90: -0.5, p_benefit }, cost: { ratio: 0.9, lo90: 0.8, hi90: 0.95 }, time: { ratio: 1, lo90: 0.9, hi90: 1.01, n: { on: 150, off: 150 } } });
  t('DS-2031 AC1 at the maximum sample, too few scored tickets alone hold the lever rather than revert it', [atMax(1), atMax(0)].map((d) => [d.decision, d.reason_code]), [['hold', 'no_figure_yet'], ['revert', 'no_benefit_max_sample']]);
  t('DS-2031 AC1 and it says what it waits for', atMax(1).next.needs, '30 tickets per arm admitted 7 or more days ago for acceptance');
  // A hold for harm on acceptance cites the tickets it was scored on.
  const H = 'acme__aged-harm';
  run([repo(H, [...arms(H, initial(H), 30, () => ({}), () => ({})), ...Array.from({ length: 30 }, () => row(H, 'on', initial(H), open('running')))])]);
  const h = wrappersRow(H);
  t('DS-2031 AC3 a lever that leaves its tickets open is held for harm, on its scored tickets', [h.reason_code, h.reason.endsWith('(60 vs 30 tickets admitted 7 or more days ago)'), h.n.outcomes], ['held_for_harm', true, { on: 30, off: 30 }]);
  // The evidence keeps the open tickets acceptance read, and a recount counts none of them.
  const got = recount({ repos: [{ slug: H, name: 'h', state: stateOf(H) }], checkout: null, dryRun: true, root: join(T, 'pooled-recount'), fingerprints: FP, now: NOW, history: () => ({ levers: {}, notes: [] }) }).repos[0].counts.wrappers;
  t('DS-2031 the evidence file holds the open tickets, and a recount leaves them out', [jsonl(join(stateOf(H), h.evidence_file)).filter((r) => r.open && r.state === 'running').length, got.before, got.after], [30, { on: 30, off: 30 }, { on: 30, off: 30 }]);
}

// ---- a read-only replay of each acceptance revert on today's acceptance score ----------------------------------
{
  const { replay, replayLines } = await import('../desk/bin/levers-replay.mjs');
  const ACT = at(-10);
  const EV = 'levers-evidence/evl_then.jsonl';
  const body = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join('');
  // A revert desk made at ACT on evidence `rows`, with an evidence file of `later` rows written at NOW and the
  // tickets `drawn` in the lever log alone; `x` overrides its evaluation row, `lost` its evidence file, and
  // `guardrails` are those the revert recorded.
  const reverted = (slug, { lever = 'wrappers', rows, later = [], drawn = [], x = {}, lost = null, guardrails = [] }) => {
    const state = stateOf(slug);
    conf(slug, slug.replace('__', '/'));
    mkdirSync(join(state, 'levers-evidence'), { recursive: true });
    if (lost !== 'missing') writeFileSync(join(state, EV), lost ?? body(rows));
    writeFileSync(join(state, 'levers-evidence', 'evl_now.jsonl'), body(later));
    const evals = [{ eval_id: 'evl_then', lever, at: ACT, evidence_file: EV, ...x }, { eval_id: 'evl_now', lever: 'memory', at: at(0), evidence_file: 'levers-evidence/evl_now.jsonl' }];
    writeFileSync(join(state, 'lever-evals.jsonl'), body(evals));
    const event = { v: 1, id: 'r1', at: ACT, repo: slug, kind: 'transition', lever, from: 'trial', to: 'reverted', reason_code: 'guardrail_acceptance', reason: 'acceptance rate worse', guardrails, eval_id: 'evl_then', evidence_file: EV, evidence_sha256: createHash('sha256').update(body(rows)).digest('hex') };
    const events = [...drawn.map(([ticket, arm, when]) => ({ v: 1, id: ticket, at: when, repo: slug, kind: 'assign', ticket, arms: { [lever]: arm }, trial_ids: { [lever]: `${slug}/${lever}/initial` } })), event];
    writeFileSync(logFile(slug), body(events));
    writeFileSync(join(state, 'decisions.jsonl'), '{"id":"d1"}\n');
    return { event, got: replay({ state, event, events, evals, now: NOW }) };
  };
  const many = (n, slug, arm, o) => Array.from({ length: n }, () => row(slug, arm, initial(slug), o));
  const parked = { merged_at: null, state: 'parked' };
  const none = { mature: 0, accepted: 0, not_accepted: 0, pending: 0 };

  // Ten days and more old at ACT unless `fresh`, which was two days old and so pending.
  const S = 'acme__replaystill';
  const fresh = { admitted_at: at(-12) };
  const slow = row(S, 'on', initial(S), { ...fresh, ...parked });
  const stuck = row(S, 'off', initial(S), { ...fresh, ...parked });
  const wasOpen = row(S, 'on', initial(S), { key: 'OPEN-1', merged_at: at(-5) });
  const oldCode = row(S, 'on', initial(S), { key: 'OLD-1', start_records: [{ at: at(-19), lever_fp: { wrappers: 'before' } }] });
  const still = reverted(S, {
    rows: [...many(3, S, 'on', { merged_at: at(-18) }), ...many(7, S, 'on', parked), ...many(10, S, 'off', { merged_at: at(-18) }),
      row(S, 'on', initial(S), { ...fresh, merged_at: at(-11) }), slow, stuck, row(S, 'on', initial(S), { key: 'base-red-main-20261112000000', ...parked })],
    later: [{ ...slow, merged_at: at(-8), state: 'done' }, stuck, wasOpen, oldCode],
    drawn: [['OPEN-1', 'on', at(-20)], ['OLD-1', 'on', at(-20)], ['GONE-1', 'on', at(-20)]],
  });
  t('DS-2032 AC1 each arm\'s counts as they stood when desk acted, a merge after that day unknown to them', still.got.stood,
    { on: { mature: 11, accepted: 3, not_accepted: 8, pending: 2 }, off: { mature: 10, accepted: 10, not_accepted: 0, pending: 1 } });
  t('DS-2032 AC2 what the pending tickets came to since is a set of its own', still.got.later,
    { on: { mature: 2, accepted: 2, not_accepted: 0, pending: 0 }, off: { mature: 1, accepted: 0, not_accepted: 1, pending: 0 } });
  t('DS-2032 AC3 a ticket the log drew that no evidence file holds is unknown', still.got.unknown.map((u) => [u.key, u.arm]), [['GONE-1', 'on']]);
  t('DS-2032 AC1 a repair and a ticket on other lever code are left out, and said', still.got.left_out, { "a red base's repair": 1, 'ran on other lever code': 1 });
  t('DS-2032 AC4 a revert the unknown ticket cannot change would still happen', still.got.result, 'would still happen');
  const printed = replayLines(still.got, still.event, 'replaystill');
  const heading = (re) => printed.findIndex((l) => re.test(l));
  t('DS-2032 AC2 the later outcomes print under their own heading, after the counts of the day', [heading(/^ {2}as it stood on 2026-11-22/) < heading(/^ {2}later outcomes, learned after 2026-11-22/), printed.filter((l) => l.startsWith('    on: '))],
    [true, ['    on: 11 mature, 3 accepted, 8 not accepted, 2 pending', '    on: 2 mature, 2 accepted, 0 not accepted, 0 pending']]);

  // A lever with values, no ticket on the arm desk acted on yet 7 days old, and one with no admission date.
  const V = 'acme__replayvalued';
  const valued = (arm, o) => row(V, arm, null, { pin: { set: [], arms: { 'handoff-threshold': arm }, trial_ids: { 'handoff-threshold': `${V}/handoff-threshold/initial` }, fp: null }, ...o });
  const undated = valued('20', { admitted_at: null, merged_at: null });
  const lone = valued('20', { ...fresh, ...parked });
  const not = reverted(V, { lever: 'handoff-threshold', rows: [lone, undated, valued('30', parked), valued('config', { merged_at: at(-18) })], x: { value: '20', baseline: 'config', values: { 20: {}, 30: {} } } });
  t('DS-2032 AC1 every arm of a lever with values has its counts', not.got.stood, { 20: { ...none, pending: 1 }, 30: { ...none, mature: 1, not_accepted: 1 }, config: { ...none, mature: 1, accepted: 1 } });
  t('DS-2032 AC3 a ticket with no admission date is unknown', not.got.unknown.map((u) => [u.key, u.why]), [[undated.key, 'no admission date']]);
  t('DS-2032 AC2 a pending ticket no later file shows has no later outcome', not.got.later_unknown.map((u) => u.key), [lone.key]);

  // Everything recorded was accepted, but six tickets drawn on the arm are in no evidence file.
  const U = 'acme__replayunknown';
  const unsure = reverted(U, { rows: [...many(10, U, 'on', {}), ...many(10, U, 'off', {})], drawn: Array.from({ length: 6 }, (_, i) => [`GONE-${i}`, 'on', at(-20)]) });
  t('DS-2032 AC4 unknown tickets that could change the answer make it indeterminate, and it says so', [unsure.got.result, unsure.got.why], ['indeterminate', '6 unknown ticket(s) old enough to be scored could change the answer']);
  const N = 'acme__replaynot';
  t('DS-2032 with the same tickets and none unknown it would not happen', reverted(N, { rows: [...many(10, N, 'on', {}), ...many(10, N, 'off', {})] }).got.result, 'would not happen');
  const parks = { name: 'fix-tries-parks', est: 2.75, lo90: 1.13, hi90: 14.09, p_worse: 0.93, status: 'breached' };
  const beside = (...guardrails) => reverted(N, { rows: [...many(10, N, 'on', {}), ...many(10, N, 'off', {})], guardrails }).got;
  const second = beside({ name: 'acceptance', est: -0.2, lo90: -0.3, hi90: -0.1, p_worse: 0.96, status: 'breached' }, parks);
  t('DS-2032 another guardrail over its limit that day would still have reverted it, and it is named', [second.result, second.why.includes('fix-tries-parks (93% likely past its margin)')], ['would still happen', true]);
  t('DS-2032 but not one with no upper bound, which desk did not revert on', beside({ ...parks, hi90: null }).result, 'would not happen');
  const early = reverted(N, { rows: [...many(10, N, 'on', { ...fresh, ...parked }), ...many(10, N, 'off', {})] }).got;
  t('DS-2032 with every ticket on the arm pending there was nothing to compare, so it would not happen', [early.result, early.why], ['would not happen', 'on had no ticket admitted 7 or more days before, so there was nothing to compare']);
  const L = 'acme__replaylost';
  const gone = reverted(L, { rows: many(2, L, 'on', {}), lost: 'missing' }).got;
  t('DS-2032 AC4 with its evidence file gone it is indeterminate, naming the file', [gone.result, gone.why], ['indeterminate', `its evidence file ${EV} cannot be read (ENOENT)`]);
  const changed = reverted(L, { rows: many(2, L, 'on', {}), lost: '{}\n' }).got;
  t('DS-2032 AC4 and with the file no longer the one desk recorded', [changed.result, changed.why.includes('its sha256 is not the one the lever log recorded')], ['indeterminate', true]);

  // AC5: the command itself, over every repo above.
  const files = () => [S, V, U, N, L].flatMap((s) => readdirSync(stateOf(s), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name)).sort().map((f) => [f, readFileSync(f, 'utf8')]));
  const before = JSON.stringify(files());
  const cli = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('../desk/bin/levers-replay.mjs', import.meta.url)), ...a], { encoding: 'utf8', env: process.env });
  const ran = cli();
  t('DS-2032 AC5 the command replays every revert, says it wrote nothing, and no file of the repo\'s state has changed',
    [ran.status, (ran.stdout.match(/^ {2}result: /gm) ?? []).length, ran.stdout.trim().endsWith('read only: nothing written'), JSON.stringify(files()) === before], [0, 5, true, true]);
  t('DS-2032 a lever name picks its reverts alone, and a name desk does not know is refused', [(cli('handoff-threshold').stdout.match(/^ {2}result: /gm) ?? []).length, cli('nosuch').status], [1, 2]);
}

// ---- config §3b "Lever time test" picks how time is judged ------------------------------------------------------
{
  // Both arms' tickets take the same wide spread of hours, the lever's `times` as long.
  const spread = (times) => (i) => ({ start_records: [{ at: new Date(Date.parse(at(-14)) - (2 + ((i * 7) % 30) * 2) * times * 3_600_000).toISOString(), system_bytes: 1000, prompt_bytes: 100 }] });
  const timed = (slug, times) => arms(slug, initial(slug), 30, (i) => ({ ...better.on(i), ...spread(times)(i) }), (i) => ({ denials: 1, ...spread(1)(i) }));
  const on = (slug, times, timeTest) => ({ ...repo(slug, timed(slug, times)), ...(timeTest ? { timeTest } : {}) });

  // AC1: a repo at `current` gets the rows one with no setting gets, to the byte.
  const same = 'acme__time-current';
  const sameRows = timed(same, 1);
  const rowsAt = (timeTest) => {
    rmSync(stateOf(same), { recursive: true, force: true });
    run([{ ...repo(same, sameRows), ...(timeTest ? { timeTest } : {}) }]);
    return readFileSync(join(stateOf(same), 'lever-evals.jsonl'), 'utf8');
  };
  const unset = rowsAt(null);
  t('DS-2060 AC1 at current every row is what it is with the setting unset', rowsAt('current') === unset, true);
  t('DS-2060 AC1 and carries nothing of the balanced test', [/p_slower|"test"/.test(unset), wrappersRow(same).time.margin, wrappersRow(same).decision], [false, 1.05, 'hold']);

  // AC2, two repos in one pool, each judged on its own setting.
  const [bal, cur, slow] = ['acme__time-balanced', 'acme__time-beside', 'acme__time-slow'];
  run([on(bal, 1, 'balanced'), on(cur, 1)]);
  t('DS-2060 AC2 a lever that does not change time is adopted at balanced, and held at current on the same pool',
    [wrappersRow(bal).decision, wrappersRow(cur).decision, /does not rule out 1\.05× slower/.test(wrappersRow(cur).reason)], ['adopt', 'hold', true]);
  t('DS-2060 AC2 the balanced row carries its margin and the probability it judged', [wrappersRow(bal).time.test, wrappersRow(bal).time.margin, wrappersRow(bal).time.p_slower < 0.9, 'p_slower' in wrappersRow(cur).time], ['balanced', 1.25, true, false]);
  run([on(slow, 3, 'balanced')]);
  t('DS-2060 AC2 one that takes three times as long is held for time', [wrappersRow(slow).decision, wrappersRow(slow).time.p_slower >= 0.9, /^time per ticket ratio .* is above 1\.25× with \d+(\.\d)?% probability$/.test(wrappersRow(slow).reason)], ['hold', true, true]);
  const balanced = (p_slower, o = {}) => ({ ratio: 1.3, lo90: 1, hi90: 1.7, margin: 1.25, test: 'balanced', p_slower, hours: { on: 7.8, off: 6 }, n: { on: 40, off: 40 }, ...o });
  t('DS-2060 AC2 it holds from a 90% chance and not below', [0.8975, 0.9].map((p) => decide({ ...base, ...good, time: balanced(p) }).decision), ['adopt', 'hold']);
  t('DS-2060 AC2 a ratio with no figure is not passed', decide({ ...base, ...good, time: balanced(null) }).decision, 'hold');
  t('DS-2060 AC2 at the maximum sample a lever slow on the balanced test is turned off', decide({ ...base, ...good, n: { on: 150, off: 150 }, time: balanced(0.95, { n: { on: 150, off: 150 } }) }).decision, 'revert');

  // AC3 and AC4: what else stands in an adopt's way is the same on either setting.
  const both = (o) => [good.time, balanced(0.1)].map((time) => { const d = decide({ ...base, ...good, time, ...o }); return [d.decision, d.reason_code, d.reason]; });
  const few = [good.time, balanced(0)].map((x) => decide({ ...base, ...good, time: { ...x, n: { on: 40, off: 29 } } }));
  t('DS-2060 AC3 too few timed tickets on a side is not adopted on either setting', few.map((d) => [d.decision, d.reason]), Array(2).fill(['hold', 'time per ticket has 29 of 30 timed tickets in the smaller arm, so desk cannot rule out slower tickets']));
  const others = {
    'an unmet mechanism': { mechanism: { ...good.mechanism, p_benefit: 0.5 } }, 'no registered minimum': { mechanism: { ...good.mechanism, min_benefit: null, p_benefit: null } },
    'a cost not ruled out': { cost: { ratio: 1, lo90: 0.9, hi90: 1.1 } }, 'a guardrail only watching': { guardrails: [{ name: 'ci-reds', status: 'watching' }] },
    'no audit recorded': { audits: { recorded: 0, pending: 0 } }, 'an audit pending': { audits: { recorded: 1, pending: 1 } }, 'an audit P0': { state: 'reverted', auditP0: true, audits: { recorded: 1, pending: 0 } },
  };
  for (const [what, o] of Object.entries(others)) {
    const [a, b] = both(o);
    t(`DS-2060 AC4 ${what} holds the lever with the same words on either setting`, [b, b[0]], [a, 'hold']);
  }

  // The daily run reads each repo's own row.
  const cfg = join(T, 'config-time');
  const dueRoot = join(T, 'home', '.desk-autopilot');
  const due = { 'acme__due-balanced': '| Lever time test | `current` | `balanced` |\n', 'acme__due-unset': '', 'acme__due-wrong': '| Lever time test | `current` | `loose` |\n' };
  for (const [slug, line] of Object.entries(due)) {
    mkdirSync(join(cfg, 'repos', slug), { recursive: true });
    writeFileSync(join(cfg, 'repos', slug, 'config.md'), `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`${slug.replace('__', '/')}\` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | \`none\` | \`auto\` |\n${line}`);
  }
  const dueRepos = Object.fromEntries(Object.keys(due).map((slug) => [slug, repo(slug, timed(slug, 1))]));
  rmSync(join(dueRoot, 'levers', 'pooled-evals.jsonl'), { force: true });
  const ran = evaluateDue({ now: NOW, configRoot: cfg, tz: 'UTC', calls: [], rowsFor: ({ slug }) => dueRepos[slug] });
  t('DS-2060 the daily run judges a repo on its own Lever time test row, current where it is unset or no setting desk knows',
    [ran.status, ...Object.keys(due).map((slug) => wrappersRow(slug).time.test ?? 'current')], ['ran', 'balanced', 'current', 'current']);

  // AC5: the replay, on evidence files as an evaluation writes them.
  const { recordedTickets, replay, replayLines } = await import('../desk/bin/lever-time-replay.mjs');
  const RP = join(T, 'replay-state');
  mkdirSync(join(RP, 'levers-evidence'), { recursive: true });
  const evidence = (day, lever, rows) => writeFileSync(join(RP, 'levers-evidence', `evl_${day}_r_${lever}.jsonl`), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const ticket = (i, o = {}) => ({ slug: 'r', batch: null, key: `R-${i}`, admitted_at: at(-20), merged_at: at(-14), ...spread(1)(i), ...o });
  evidence('2026-12-01', 'memory', [...Array.from({ length: 30 }, (_, i) => ticket(i)), ticket(30, { merged_at: null, open: true })]);
  evidence('2026-12-02', 'wrappers', [ticket(0, { excluded: 'fp_reset' }), ticket(30), ticket(31, { excluded: 'pin_mismatch' }), ticket(32, { merged_at: null, open: true })]);
  const tickets = recordedTickets([RP, join(T, 'no-such-state')]);
  t('DS-2060 AC5 each recorded ticket is read once: as last counted, else left out by why', [tickets.used.length, tickets.left], [31, { pin_mismatch: 1, not_merged: 1 }]);
  const RA = join(T, 'replay-archived');
  mkdirSync(join(RA, 'levers-evidence'), { recursive: true });
  const archived = (day, rows) => writeFileSync(join(RA, 'levers-evidence', `evl_${day}_r_memory.jsonl`), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  archived('2026-12-01', [ticket(0, { batch: 'B' }), ticket(1, { key: 'base-red-main-20261209005730' }), ticket(2, { key: 'fix-main', base_red_repair: true })]);
  archived('2026-12-02', [ticket(0, { batch: 'B (archived)' })]);
  const once = recordedTickets([RA]);
  t('DS-2060 AC5 a ticket whose batch was archived is still one ticket, and a red base\'s repair is none', [once.used.length, once.left], [1, {}]);
  // R-3 merges after a move to another batch, which admitted it again.
  archived('2026-12-03', [ticket(3, { merged_at: null, open: true })]);
  archived('2026-12-04', [ticket(3, { batch: 'C', admitted_at: at(-18), first_admitted_at: at(-20) })]);
  const moved = recordedTickets([RA]);
  t('DS-2060 AC5 a ticket moved to another batch is still one ticket', [moved.used.length, moved.left], [2, {}]);
  const lines = replayLines(tickets, { seed: 's', trials: 4 });
  t('DS-2060 AC5 it prints the tickets used and left out', lines[0], 'tickets: 31 used, 2 left out (1 not merged, 1 pin mismatch)');
  t('DS-2060 AC5 a fixed seed prints the same figures', replayLines(tickets, { seed: 's', trials: 4 }), lines);
  t('DS-2060 AC5 for both settings, each effect and each minimum, how often it passes, is held and is turned off',
    [lines.filter((l) => /^ {2}(current|balanced) +by +\d+ a side: passed +\d+% {2}held +\d+% {2}turned off +\d+%$/.test(l)).length, lines.filter((l) => /levers, (no effect on time|60% slower)$/.test(l))],
    [16, ['low-risk levers, no effect on time', 'low-risk levers, 60% slower', 'quality-risk and factorial levers, no effect on time', 'quality-risk and factorial levers, 60% slower']]);
  // Tickets that all take the same hours leave no chance in it: no effect passes either, 60% slower neither.
  const flat = replay([{ slug: 'r', hours: 5 }], { seed: 's', trials: 1 });
  t('DS-2060 AC5 with no spread in the hours, no effect always passes and 60% slower is held, then turned off',
    flat.map((r) => [r.looks[0], r.looks.at(-1)].map((l) => (l.passed ? 'passed' : l.held ? 'held' : 'off')).join(' ')), Array(2).fill(['passed passed', 'passed passed', 'held off', 'held off']).flat());
  t('DS-2060 AC5 with no recorded ticket it says so', replayLines({ used: [], left: {} }), ['tickets: 0 used, 0 left out', 'no recorded ticket has a time, so there is nothing to replay']);
}

rmSync(T, { recursive: true, force: true });
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('all checks passed');
