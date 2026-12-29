// suite: levers audit (a blind audit sample measures review quality independently of the levers on trial)
// layer: L2
// covers: desk/bin/levers-audit.mjs desk/bin/merge-landed.mjs desk/bin/lever-registry.mjs desk/bin/lever-log.mjs desk/bin/levers-auto.mjs desk/bin/desk-env.mjs desk/bin/pass.mjs desk/bin/spawn-worker.sh
// runAudits() runs on synthetic queues and lever logs in a scratch HOME, with a stub review worker:
// its spawn, merge-commit read, end and log are functions the test supplies.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const T = scratch('levers-audit-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
// A desk-jira on PATH that records any call, so AC8 can show the audit never reached the tracker.
const fakeBin = join(T, 'bin');
mkdirSync(fakeBin, { recursive: true });
writeFileSync(join(fakeBin, 'desk-jira'), `#!/bin/sh\necho "$@" >> ${join(T, 'jira-calls')}\n`);
chmodSync(join(fakeBin, 'desk-jira'), 0o755);
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'none.md'), PATH: `${fakeBin}:${process.env.PATH}` });
mkdirSync(join(T, 'home'), { recursive: true });

const A = await import('../desk/bin/levers-audit.mjs');
const { append, read } = await import('../desk/bin/lever-log.mjs');
const { exposureOf, leverStatesIn, trialId } = await import('../desk/bin/levers-auto.mjs');
const { LEVERS } = await import('../desk/bin/desk-env.mjs');
const { repoTickets } = await import('../desk/bin/batches.mjs');
const { REGISTRY, REASON_CODES } = await import('../desk/bin/lever-registry.mjs');

const MIN = 60_000;
const DAY = 86_400_000;
// A Wednesday, so a week's start and the next are easy to read.
const NOW = Date.parse('2026-11-18T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const AUTO = Object.fromEntries(LEVERS.map((n) => [n, 'auto']));
const sha = (n) => String(n).padStart(40, 'a').replace(/[^0-9a-f]/g, 'a');
const jsonl = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join('');

// A repo whose codex lever is on trial, by hand, a day before NOW.
function repo(slug) {
  const e = append(slug, { kind: 'override', lever: 'codex', from: 'off', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'trial codex', at: iso(NOW - 30 * DAY) });
  return trialId(slug, 'codex', { id: e.id });
}
// `on` and `off` merged tickets drawn under trial `tid`, merged a minute apart, on before off.
function tickets(tid, nOn, nOff, prefix = 'C') {
  const out = [];
  let i = 0;
  for (const [arm, n] of [['on', nOn], ['off', nOff]]) {
    for (let k = 1; k <= n; k++) {
      i++;
      out.push({ key: `${prefix}-${arm}${k}`, state: 'done', result: { pr: 100 + i }, merged_at: iso(NOW - 20 * DAY + i * MIN),
        levers: { set: arm === 'on' ? ['codex'] : [], arms: { codex: arm }, trial_ids: { codex: tid }, fp: {}, block: null, at: iso(NOW - 25 * DAY) } });
    }
  }
  return out;
}
// The stub review worker: a log with the findings line it printed, the P0s it named and its cost.
function workerLog({ head, p0 = 0, p1 = 0, usd = 1.25, defects = [] }) {
  const said = [`AUTOPILOT_FINDINGS: ${JSON.stringify({ round: 1, reviewer: 'audit', head, p0, p1, p2: 0, fixed: 0, carried: false, refuter_vendor: 'claude' })}`,
    ...defects.map((d) => `AUDIT_P0: ${d}`), 'AUTOPILOT_DONE: pr=1 jira=none'];
  return jsonl([
    { type: 'assistant', message: { content: [{ type: 'text', text: said.join('\n') }] } },
    { type: 'result', total_cost_usd: usd, duration_ms: 1000, usage: {} },
  ]);
}
// A pass-by-pass harness around runAudits: every spawn is captured, and an audit ends when the test
// says so, with the log the test gives it.
function harness(slug, all, o = {}) {
  const h = { spawns: [], ended: new Map(), logs: new Map(), cleaned: [], pace: { hold: false }, spendUsd: 1000, model: () => 'opus' };
  h.pass = (now, extra = {}) => A.runAudits({
    slug, name: slug.split('__')[1], repo: `acme/${slug}`, states: o.states ?? AUTO, tickets: all, now,
    model: () => h.model(),
    spawn: async (x) => { h.spawns.push(x); return { session: `s-${x.item.ticket}`, worktree: `/wt/${x.key}`, state: join(T, 'state') }; },
    mergeCommit: async (item) => sha(item.pr),
    ended: (item) => h.ended.get(item.ticket) ?? null,
    log: (item) => h.logs.get(item.ticket) ?? '',
    cleanup: (item) => h.cleaned.push(item.ticket),
    pace: () => h.pace,
    spend: () => h.spendUsd,
    ...extra,
  });
  // Ends the running audit at `at`, its log as given, and runs the next pass.
  h.finish = async (ticket, at, log, now = at) => { h.ended.set(ticket, { at: iso(at) }); h.logs.set(ticket, log); return h.pass(now); };
  return h;
}
const auditRows = (slug) => { try { return readFileSync(A.auditFile(slug), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const queueOf = (slug) => JSON.parse(readFileSync(A.auditQueueFile(slug), 'utf8'));

// ---- AC1: 1 in 5 per arm, balanced -------------------------------------------------------------
const S1 = 'acme__sample';
const tid1 = repo(S1);
const all1 = tickets(tid1, 20, 20);
const sample1 = A.sampleAudits({ slug: S1, events: read(S1).events, tickets: all1, states: AUTO });
t('AC1 20 merged per arm: 4 audited per arm', ['on', 'off'].map((a) => sample1.filter((s) => s.arm === a).length), [4, 4]);
t('AC1 chosen 1 in 5 in merge order: the 5th, 10th, 15th and 20th of each arm',
  sample1.map((s) => s.ticket), ['C-on5', 'C-on10', 'C-on15', 'C-on20', 'C-off5', 'C-off10', 'C-off15', 'C-off20']);
const uneven = A.sampleAudits({ slug: S1, events: read(S1).events, tickets: tickets(tid1, 20, 12, 'U'), states: AUTO });
t('AC1 balanced: an arm with 12 merges holds the other to its 2', ['on', 'off'].map((a) => uneven.filter((s) => s.arm === a).length), [2, 2]);
t('AC1 a lever the row does not leave to auto is not sampled', A.sampleAudits({ slug: S1, events: read(S1).events, tickets: all1, states: { ...AUTO, codex: 'off' } }).length, 0);
t('AC1 a ticket drawn under another trial is not sampled', A.sampleAudits({ slug: S1, events: read(S1).events, tickets: tickets(`${S1}/codex/old`, 20, 20, 'X'), states: AUTO }).length, 0);

// A pass archives every done ticket whose PR merged (queue-store.mjs archiveDone): the sample and the
// weekly spend read those archived tickets as well as the live ones.
{
  const bdir = join(T, 'archived-batch');
  mkdirSync(join(bdir, 'logs'), { recursive: true });
  const [live, ...rest] = tickets(tid1, 5, 5, 'R');
  writeFileSync(join(bdir, 'queue.json'), JSON.stringify({ batch: 'B', tickets: { [live.key]: live } }));
  const recent = rest.at(-1);
  recent.merged_at = iso(NOW - DAY);
  writeFileSync(join(bdir, 'queue.archive.json'), JSON.stringify({ tickets: Object.fromEntries(rest.map((x) => [x.key, x])) }));
  writeFileSync(join(bdir, 'logs', `${recent.key}.log`), workerLog({ head: 'abc', usd: 8 }));
  const batches = [{ queue: join(bdir, 'queue.json'), state: bdir }];
  const got = repoTickets(S1, batches);
  t('AC1 archived merged tickets are sampled with the live ones', [got.length, A.sampleAudits({ slug: S1, events: read(S1).events, tickets: got, states: AUTO }).map((s) => s.ticket)], [10, ['R-on5', 'R-off5']]);
  t('AC6 an archived merged ticket counts in the weekly spend', A.weeklySpend({ slug: S1, now: NOW, batches }), 2);
}

// ---- AC2, AC3, AC4, AC9: one audit, start to record ----------------------------------------------
const S2 = 'acme__record';
const tid2 = repo(S2);
const all2 = tickets(tid2, 5, 5);
const h2 = harness(S2, all2);
const p1 = await h2.pass(NOW);
t('AC3 one audit starts at a time, the oldest merge first', [h2.spawns.length, p1.started.map((i) => i.ticket)], [1, ['C-on5']]);
const sp = h2.spawns[0];
t('AC3 it runs at the merge commit, with every lever off, on the trial\'s audit model', [sp.sha, sp.env.DESK_LEVERS, sp.model, sp.key], [sha(105), 'none', 'opus', 'audit.C-on5']);
const words = new RegExp(`\\b(${[...Object.keys(REGISTRY), 'lever', 'levers', 'arm', 'arms', 'trial', 'trials', 'holdback'].join('|')})\\b`, 'i');
t('AC2 the task and the briefing name no lever and no arm', [words.exec(sp.task)?.[0] ?? null, words.exec(sp.brief)?.[0] ?? null], [null, null]);
t('AC2 the task names the PR and its merge commit', [sp.task.includes('PR #105'), sp.task.includes(`${sha(105)}^1..${sha(105)}`), sp.task.includes('--reviewer audit')], [true, true, true]);
const p1b = await h2.pass(NOW + MIN);
t('AC3 nothing else starts while it runs', [h2.spawns.length, p1b.started.length], [1, 0]);
h2.model = () => 'sonnet';
const ENDED = NOW + 10 * MIN;
const p2 = await h2.finish('C-on5', ENDED, workerLog({ head: sha(105), p0: 0, p1: 2, usd: 1.5 }), ENDED + MIN);
const row = auditRows(S2)[0];
t('AC4 one line in the repo\'s audit file: ticket, merge commit, P0, P1, arm', [auditRows(S2).length, row.ticket, row.merge_commit, row.p0, row.p1, row.arm, row.reviewer], [1, 'C-on5', sha(105), 0, 2, 'on', 'audit']);
t('AC4 written after the review ended', Date.parse(row.at) >= ENDED, true);
t('AC9 it holds the audit\'s cost and duration', [row.usd, row.duration_s], [1.5, 600]);
t('AC4 one audit event cites the line', read(S2).events.filter((e) => e.kind === 'audit').map((e) => [e.ticket, e.evidence_file, e.evidence_line]), [['C-on5', A.auditFile(S2), 1]]);
t('AC4 the worktree is cleaned and the next audit starts', [h2.cleaned, p2.started.map((i) => i.ticket)], [['C-on5'], ['C-off5']]);
t('AC3 the audit model stays the trial\'s for its life', h2.spawns[1].model, 'opus');
t('AC1 an audited ticket is never queued again', [Object.keys(queueOf(S2).items), A.sampleAudits({ slug: S2, events: read(S2).events, tickets: all2, states: AUTO }).length], [['C-off5'], 2]);
t('AC4 an off-arm P0 is recorded and trips nothing', await (async () => {
  await h2.finish('C-off5', ENDED + 20 * MIN, workerLog({ head: sha(110), p0: 1 }));
  return [auditRows(S2)[1].p0, auditRows(S2)[1].arm, read(S2).events.filter((e) => ['trip', 'ramp', 'needs_you'].includes(e.kind)).length, leverStatesIn(read(S2).events).codex.state];
})(), [1, 'off', 0, 'trial']);

// ---- AC5, AC10: a tight window defers -------------------------------------------------------------
const S3 = 'acme__tight';
const tid3 = repo(S3);
const h3 = harness(S3, tickets(tid3, 5, 5));
h3.pace = { hold: true };
const d1 = await h3.pass(NOW);
const d2 = await h3.pass(NOW + MIN);
const deferred3 = read(S3).events.filter((e) => e.kind === 'audit_deferred');
t('AC5 with the window tight, the audit is deferred and recorded as deferred', [h3.spawns.length, queueOf(S3).items['C-on5'].state, queueOf(S3).items['C-on5'].deferred.reason], [0, 'deferred', 'window_tight']);
t('AC10 one audit_deferred event, reason window_tight, however many passes it waits', [deferred3.length, deferred3[0].reason_code, deferred3[0].lever, deferred3[0].ticket, d1.deferred.length, d2.deferred.length], [1, 'window_tight', 'codex', 'C-on5', 1, 0]);
h3.pace = { hold: false };
t('AC5 once the window eases it starts', [(await h3.pass(NOW + 2 * MIN)).started.map((i) => i.ticket)], [['C-on5']]);

// ---- AC6, AC10: the weekly cap defers to next week ------------------------------------------------
const S4 = 'acme__cap';
const tid4 = repo(S4);
const h4 = harness(S4, tickets(tid4, 5, 5));
h4.spendUsd = 40; // 5% of it is a $2 week
await h4.pass(NOW);
await h4.finish('C-on5', NOW + 10 * MIN, workerLog({ head: sha(105), usd: 2.5 }));
const capped = queueOf(S4).items['C-off5'];
const deferred4 = read(S4).events.filter((e) => e.kind === 'audit_deferred');
t('AC6 at the weekly audit cap, the next audit is deferred to next week', [h4.spawns.length, capped.state, capped.deferred.reason, capped.deferred.until], [1, 'deferred', 'weekly_cap', '2026-11-23T00:00:00.000Z']);
t('AC10 one audit_deferred event, reason weekly_cap', [deferred4.length, deferred4[0].reason_code], [1, 'weekly_cap']);
await h4.pass(NOW + DAY);
t('AC6 still deferred later the same week, with no second event', [h4.spawns.length, read(S4).events.filter((e) => e.kind === 'audit_deferred').length], [1, 1]);
const nextWeek = await h4.pass(Date.parse('2026-11-23T08:00:00Z'));
t('AC6 the next week it starts', nextWeek.started.map((i) => i.ticket), ['C-off5']);
t('AC6 the cap is 5% of the measured weekly ticket spend', A.BUDGET_SHARE, 0.05);

// ---- AC7, AC8: P0s on two more on-arm PRs than off-arm ones are a hard trip --------------------------
// Ends one audit after another: each [ticket, whether it found a P0], ten minutes apart from `from`.
// -> each pass's result
async function endAll(h, list, { from = NOW + 10 * MIN, defects = (k) => [`${k}: a defect`] } = {}) {
  const out = [];
  for (const [i, [k, p0]] of list.entries()) out.push(await h.finish(k, from + i * 10 * MIN, workerLog({ head: 'f'.repeat(12), p0: p0 ? 1 : 0, defects: p0 ? defects(k) : [] })));
  return out;
}
const S5 = 'acme__p0';
const tid5 = repo(S5);
// The third audit of each arm merges last, so both still wait when the lever is reverted.
const all5 = tickets(tid5, 15, 15).map((x) => (['C-on15', 'C-off15'].includes(x.key) ? { ...x, merged_at: iso(NOW - 10 * DAY) } : x));
const h5 = harness(S5, all5);
await h5.pass(NOW);
const defect = 'desk/bin/x.mjs:12: the lock is released before the write it guards';
const kinds = (slug, ...k) => read(slug).events.filter((e) => k.includes(e.kind));
const uneven5 = await endAll(h5, [['C-on5', true], ['C-on10', true], ['C-off5', false]], { defects: (k) => [k === 'C-on10' ? defect : 'another defect'] });
t('DS-2067 AC2 a lead of two while fewer are audited without the lever: still on trial, one item for each bug',
  [leverStatesIn(read(S5).events).codex.state, kinds(S5, 'trip').length, kinds(S5, 'needs_you').map((e) => [e.reason_code, e.ticket])],
  ['trial', 0, [['audit_p0_held', 'C-on5'], ['audit_p0_held', 'C-on10']]]);
t('DS-2067 AC1 the report line names the share it dropped to', /codex trial at 10% of tickets \(audit-p0 on C-on5\)/.test(uneven5[0].line), true);
const askedBefore = kinds(S5, 'needs_you').length;
const waiting5 = Object.keys(queueOf(S5).items);
const [tripped] = await endAll(h5, [['C-off10', false]], { from: NOW + 40 * MIN });
const trips = read(S5).events.filter((e) => e.kind === 'trip');
const needs = read(S5).events.filter((e) => e.kind === 'needs_you').slice(askedBefore);
t('AC7 once as many are audited on each side, the lever is reverted in the repo as a hard trip', [leverStatesIn(read(S5).events).codex.state, trips.map((e) => [e.lever, e.from, e.to, e.actor, e.trip, e.reason_code, e.ticket])],
  ['reverted', [['codex', 'trial', 'reverted', 'trip', 'audit-p0', 'audit_p0', 'C-on10']]]);
t('AC7 the trip cites the audit line of the latest P0 with the lever', [trips[0].evidence_file, trips[0].evidence_line], [A.auditFile(S5), 2]);
t('AC7 one needs-you item describes the defect', [needs.length, needs[0].lever, needs[0].reason.includes(defect)], [1, 'codex', true]);
t('AC7 the report line says so', /codex trial → reverted \(audit-p0 on C-on10\)/.test(tripped.line), true);
t('AC7 the registry declares the trip and its reason codes', [REGISTRY.codex.trips.some((x) => x.id === 'audit-p0'), ['audit_p0', 'audit_recorded', 'window_tight', 'weekly_cap'].every((c) => REASON_CODES[c])], [true, true]);
t('AC7 a reverted lever samples no more audits, and its queued ones are dropped', [waiting5.filter((k) => k.endsWith('15')).length, A.sampleAudits({ slug: S5, events: read(S5).events, tickets: all5, states: AUTO }).length, tripped.started.length, Object.keys(queueOf(S5).items)], [2, 0, 0, []]);
t('AC8 no audit wrote to the tracker', existsSync(join(T, 'jira-calls')), false);
t('AC8 the task forbids every tracker write', /no Jira ticket, comment or transition/.test(h5.spawns[0].task) && /jira=none/.test(h5.spawns[0].task), true);

// ---- DS-2067: a P0 is weighed against the trial's other arm -----------------------------------------
{
  // The trial `tid` of `lever` in `slug`: its share now.
  const shareOf = (slug, tid, lever = 'codex') => exposureOf(read(slug).events, { key: lever, id: tid }, REGISTRY[lever].ramp).share;
  const rampTo = (slug, tid, to, more = { lever: 'codex' }) => append(slug, { kind: 'ramp', ...more, actor: 'levers-auto', reason_code: 'ramp_clean', from: 0.1, to, trial_id: tid, reason: 'clean so far', at: iso(NOW - DAY) });

  const W1 = 'acme__weigh1';
  const w1 = repo(W1);
  rampTo(W1, w1, 0.5);
  const hw1 = harness(W1, tickets(w1, 5, 5));
  await hw1.pass(NOW);
  await endAll(hw1, [['C-on5', true]], { defects: () => [defect] });
  const drop = kinds(W1, 'ramp').at(-1);
  t('DS-2067 AC1 one P0 with the lever: the trial goes on, at the first share', [leverStatesIn(read(W1).events).codex.state, shareOf(W1, w1), [drop.from, drop.to, drop.reason_code, drop.ticket]], ['trial', 0.1, [0.5, 0.1, 'audit_p0_held', 'C-on5']]);
  t('DS-2067 AC1 and one needs-you item names the bug', kinds(W1, 'needs_you').map((e) => [e.lever, e.ticket, e.reason.includes(defect)]), [['codex', 'C-on5', true]]);
  t('DS-2067 AC3 the audit is reported as before', [auditRows(W1)[0].p0, kinds(W1, 'audit').length], [1, 1]);

  // P0s without the lever count against those with it, and a ticket counts once however many it had.
  const W2 = 'acme__weigh2';
  const w2 = repo(W2);
  const hw2 = harness(W2, tickets(w2, 15, 15));
  await hw2.pass(NOW);
  await hw2.finish('C-on5', NOW + 10 * MIN, workerLog({ head: 'f'.repeat(12), p0: 3, defects: ['three'] }));
  await endAll(hw2, [['C-on10', true], ['C-on15', false], ['C-off5', true], ['C-off10', false], ['C-off15', false]], { from: NOW + 20 * MIN });
  t('DS-2067 AC1 two with the lever and one without, three audited a side: still on trial', [auditRows(W2).length, leverStatesIn(read(W2).events).codex.state, kinds(W2, 'trip').length], [6, 'trial', 0]);
  const W3 = 'acme__weigh3';
  const hw3 = harness(W3, tickets(repo(W3), 5, 5));
  await hw3.pass(NOW);
  await hw3.finish('C-on5', NOW + 10 * MIN, workerLog({ head: 'f'.repeat(12), p0: 3, defects: ['three'] }));
  await endAll(hw3, [['C-off5', false]], { from: NOW + 20 * MIN });
  t('DS-2067 AC1 one ticket with three P0s counts once', [auditRows(W3).length, leverStatesIn(read(W3).events).codex.state], [2, 'trial']);

  // A share raised again while the lead waits for even sides goes back at the next audit.
  const W4 = 'acme__weigh4';
  const w4 = repo(W4);
  const hw4 = harness(W4, tickets(w4, 10, 10));
  await hw4.pass(NOW);
  await endAll(hw4, [['C-on5', true], ['C-on10', true]]);
  append(W4, { kind: 'ramp', lever: 'codex', actor: 'levers-auto', reason_code: 'ramp_clean', from: 0.1, to: 0.25, trial_id: w4, reason: 'clean so far', at: iso(NOW + 25 * MIN) });
  await endAll(hw4, [['C-off5', false]], { from: NOW + 30 * MIN });
  t('DS-2067 AC2 a lead of two still waiting holds the trial at its first share', [shareOf(W4, w4), kinds(W4, 'needs_you').length], [0.1, 2]);

  // AC4: an earlier trial's P0s are not counted.
  const W5 = 'acme__weigh5';
  const old = repo(W5);
  const hw5 = harness(W5, tickets(old, 5, 5, 'A'));
  await hw5.pass(NOW);
  await endAll(hw5, [['A-on5', true], ['A-off5', false]]);
  const again = append(W5, { kind: 'override', lever: 'codex', from: 'trial', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'a fresh trial', at: iso(NOW + 60 * MIN) });
  const hw5b = harness(W5, tickets(trialId(W5, 'codex', { id: again.id }), 5, 5, 'B'));
  await hw5b.pass(NOW + 61 * MIN);
  await endAll(hw5b, [['B-on5', true], ['B-off5', false]], { from: NOW + 70 * MIN });
  t('DS-2067 AC4 one P0 in an earlier trial and one in this one: still on trial', [auditRows(W5).filter((r) => r.p0).length, leverStatesIn(read(W5).events).codex.state], [2, 'trial']);

  // A row that names other arms starts another trial, though the lever's state never changed.
  const W7 = 'acme__weigh7';
  const finder = leverStatesIn([])['finder-model'];
  const [everyArm, sonnetOnly] = [trialId(W7, 'finder-model', finder), trialId(W7, 'finder-model', finder, ['sonnet'])];
  const drawn7 = (ticket, value, p0, id) => ({ v: 1, at: iso(NOW), ticket, pr: 1, merge_commit: 'a'.repeat(40), lever: 'finder-model', arm: value === 'config' ? 'off' : 'on', arms: { 'finder-model': value }, trial_id: id, trial_ids: { 'finder-model': id }, p0 });
  const afterRow = (firstTrial) => {
    mkdirSync(dirname(A.auditFile(W7)), { recursive: true });
    writeFileSync(A.auditFile(W7), jsonl([drawn7('a', 'sonnet', 1, firstTrial), drawn7('b', 'config', 0, firstTrial), drawn7('c', 'sonnet', 1, sonnetOnly), drawn7('d', 'config', 0, sonnetOnly)]));
    return A.auditP0Replay({ slug: W7, events: [], states: AUTO, arms: { 'finder-model': ['sonnet'] }, at: iso(NOW) }).map((e) => [e.kind, e.ticket]);
  };
  t('DS-2067 AC4 a P0 from before the row named other arms is not counted, and one in the same trial is',
    [afterRow(everyArm), afterRow(sonnetOnly).map(([k]) => k)], [[['ramp', 'c'], ['needs_you', 'c']], ['trip', 'needs_you']]);

  // Audits another trial's sample took make up a side that is short, and never leave the sides uneven.
  const W6 = 'acme__weigh6';
  const w6 = repo(W6);
  const row = (ticket, on, p0, own) => ({ v: 1, at: iso(NOW), ticket, pr: 1, merge_commit: 'a'.repeat(40), lever: own ? 'codex' : 'effort', arm: on ? 'on' : 'off', arms: { codex: on ? 'on' : 'off' }, trial_id: own ? w6 : `${W6}/effort/initial`, trial_ids: { codex: w6 }, p0 });
  // What the audits do to the codex trial: the trial that took another's audit weighs it too.
  const replay = (rows) => { mkdirSync(dirname(A.auditFile(W6)), { recursive: true }); writeFileSync(A.auditFile(W6), jsonl(rows)); return A.auditP0Replay({ slug: W6, events: read(W6).events, states: AUTO, at: iso(NOW) }).filter((e) => e.lever === 'codex').map((e) => e.kind); };
  const two = [row('a', true, 1, true), row('b', true, 1, true)];
  t('DS-2067 off-arm audits another trial sampled: extra ones do not hold the sides uneven, and one fills a missing own one',
    [replay([row('x', false, 0, false), row('y', false, 0, false), row('z', false, 0, false), row('c', false, 0, true), ...two]), replay([row('c', false, 0, true), ...two])], [['trip', 'needs_you'], ['ramp', 'needs_you', 'needs_you']]);
  // AC5: a trial that would have been turned off part way is, though a later P0 without the lever closes the lead.
  t('DS-2067 AC5 a replay turns off a trial the live rule would have at an earlier audit', replay([row('c', false, 0, true), row('d', false, 0, true), ...two, row('e', false, 1, true)]), ['trip', 'needs_you']);

  // An on-arm audit another trial sampled adds no P0 to a side the other does not match.
  const own22 = [row('c', false, 0, true), row('d', false, 0, true), row('a', true, 1, true), row('b', true, 0, true)];
  const held = ['ramp', 'needs_you', 'needs_you'];
  t('DS-2067 AC2 two with the lever, one from another trial\'s audit, at 3 audited against 2: held, and turned off once the sides are even',
    [replay([...own22, row('p', true, 1, false)]), replay([...own22, row('p', true, 1, false), row('q', false, 0, false)])], [held, ['trip', 'needs_you']]);
  t('DS-2067 AC2 three with the lever against one, at 3 audited against 2: held',
    replay([row('c', false, 1, true), row('d', false, 0, true), ...two, row('p', true, 1, false)]), [...held, 'needs_you']);
  // An audit that ended with no findings line found nothing either way, so it does not even the sides.
  t('DS-2067 AC2 an audit with no findings line is not counted as a clean one', replay([row('c', false, 0, true), row('d', false, null, true), ...two]), held);

  // AC5: the replay of each log ends where the live rule did, for every mix of up to two P0s a side.
  const order = ['C-on5', 'C-on10', 'C-off5', 'C-off10'];
  const differ = [];
  for (let m = 0; m < 16; m++) {
    const L = `acme__live${m}`;
    const lid = repo(L);
    const h = harness(L, tickets(lid, 10, 10));
    const before = read(L).events;
    await h.pass(NOW);
    await endAll(h, order.map((k, i) => [k, !!(m & (1 << i))]));
    const live = read(L).events.slice(before.length);
    const again5 = A.auditP0Replay({ slug: L, events: before, states: AUTO, at: iso(NOW) });
    const end = (es) => [leverStatesIn([...before, ...es]).codex.state, es.some((e) => e.kind === 'ramp')];
    const [a, b] = [end(live), end(again5)];
    // A replay that turns the trial off has no share to drop first.
    if (a[0] !== b[0] || (a[0] === 'trial' && a[1] !== b[1])) differ.push([m, a, b]);
    if ((a[0] === 'reverted') !== (m === 3)) differ.push([m, 'reverted only with both P0s with the lever', a]);
  }
  t('DS-2067 AC5 a replay reaches the live rule\'s result for every mix of P0s', differ, []);
}

// ---- DS-1000 AC6, AC8: the finder-model lever is audited and tripped as the other quality-risk levers are ----
// Its arms are its models: drawn on, sonnet or haiku; off, config.
{
  const SM = 'acme__finder';
  const tidM = trialId(SM, 'finder-model', leverStatesIn([])['finder-model']);
  const model = (x, i) => (x.levers.arms.codex === 'on' ? (i % 2 ? 'haiku' : 'sonnet') : 'config');
  const fm = tickets(tidM, 10, 10, 'F').map((x, i) => ({ ...x, levers: { ...x.levers, set: x.levers.set.length ? ['finder-model'] : [], arms: { 'finder-model': model(x, i) }, trial_ids: { 'finder-model': tidM }, values: { 'finder-model': model(x, i) } } }));
  const hm = harness(SM, fm);
  await hm.pass(NOW);
  const fmDefect = 'desk/bin/y.mjs:3: the guard reads the wrong field';
  await hm.finish('F-on5', NOW + 10 * MIN, workerLog({ head: sha(105), p0: 1, p1: 1, usd: 2, defects: [fmDefect] }));
  const r = auditRows(SM)[0];
  t('DS-1000 AC6 the audit row carries lever finder-model, its arm and the usual fields', [r.lever, r.arm, r.usd, r.duration_s, r.p0, r.p1, r.p2, r.fixed, r.carried], ['finder-model', 'on', 2, 600, 1, 1, 0, 0, false]);
  t('DS-1036 and the model the audited ticket drew', ['sonnet', 'haiku'].includes(r.arms?.['finder-model']), true);
  await endAll(hm, [['F-on10', true], ['F-off5', false], ['F-off10', false]], { from: NOW + 20 * MIN });
  const tr = read(SM).events.filter((e) => e.kind === 'trip');
  t('DS-1000 AC8 P0s on two on-arm PRs, on whichever model, and none off revert finder-model, reason audit_p0', [leverStatesIn(read(SM).events)['finder-model'].state, tr.map((e) => [e.lever, e.to, e.trip, e.reason_code])], ['reverted', [['finder-model', 'reverted', 'audit-p0', 'audit_p0']]]);
}

// A P0 from an audit drawn under one trial trips nothing on a fresh trial levers decide started since.
{
  const SF = 'acme__fresh';
  const tidF = repo(SF);
  const hF = harness(SF, tickets(tidF, 5, 5));
  await hF.pass(NOW);
  t('a sampled audit carries the trial each arm was drawn under', queueOf(SF).items['C-on5'].trial_ids, { codex: tidF });
  const fresh = append(SF, { kind: 'override', lever: 'codex', from: 'trial', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'a fresh trial', at: iso(NOW + 5 * MIN) });
  await hF.finish('C-on5', NOW + 10 * MIN, workerLog({ head: sha(105), p0: 1, defects: ['a defect'] }));
  const s = leverStatesIn(read(SF).events).codex;
  t('a P0 drawn under an earlier trial is recorded and trips nothing on the fresh trial', [auditRows(SF)[0]?.p0, read(SF).events.filter((e) => ['trip', 'ramp', 'needs_you'].includes(e.kind)).length, s.state, s.id], [1, 0, 'trial', fresh.id]);
  // A lever adopted from the trial since the audit was drawn still trips, as it did.
  const SA = 'acme__adopted';
  const hA = harness(SA, tickets(repo(SA), 5, 5));
  await hA.pass(NOW);
  append(SA, { kind: 'transition', lever: 'codex', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'adopted', eval_id: 'evl_a', evidence_file: 'levers-evidence/evl_a.jsonl', at: iso(NOW + 5 * MIN) });
  await hA.finish('C-on5', NOW + 10 * MIN, workerLog({ head: sha(105), p0: 1, defects: ['a defect'] }));
  t('a P0 drawn under the trial still trips the lever adopted from it', read(SA).events.filter((e) => e.kind === 'trip').map((e) => [e.from, e.to]), [['adopted', 'reverted']]);
}

// ---- spawn failures and the row ----------------------------------------------------------------
const S6 = 'acme__fail';
const tid6 = repo(S6);
const h6 = harness(S6, tickets(tid6, 5, 5));
for (let i = 0; i < 4; i++) await h6.pass(NOW + i * MIN, { spawn: async () => ({ error: 'refused' }) });
t('a spawn that fails three times is left failed, not tried every pass', [queueOf(S6).items['C-on5'].state, queueOf(S6).items['C-on5'].tries], ['failed', 3]);
const roomless = harness('acme__room', tickets(repo('acme__room'), 5, 5));
await roomless.pass(NOW, { room: () => 'no room' });
t('no room for a worker: it waits untried', [roomless.spawns.length, queueOf('acme__room').items['C-on5'].state, queueOf('acme__room').items['C-on5'].tries], [0, 'queued', 0]);
t('a repo with no auto in its row runs nothing', (await A.runAudits({ slug: 'acme__none', states: {}, tickets: [] })).line, null);
t('the week starts on Monday 00:00 UTC', iso(A.weekStart(NOW)), '2026-11-16T00:00:00.000Z');

// ---- AC3: the audit key is a ticket id of its own, which spawn-worker.sh runs with every lever off ----
const CFG = join(T, 'config.md');
writeFileSync(CFG, '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n\n## 4. Toolchain\n| Field | Value |\n|---|---|\n| Tracker | `jira` |\n| Ticket key pattern | `DS-[0-9]+` |\n| Other work id patterns | `none` |\n');
const kind = (id) => {
  const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'desk-env-cli.mjs'), 'ticket-kind', id], { env: { ...process.env, DESK_CONFIG: CFG, DESK_REPO_OVERRIDE: 'acme/widgets' }, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : `exit ${r.status}`;
};
t('AC3 audit.<key> is kind audit; an audit of an audit, or of no ticket, is refused', [kind('audit.DS-645'), kind('audit.audit.DS-645'), kind('audit.nope')], ['audit', 'exit 2', 'exit 2']);
t('issue-1557 shadow.<key>, a cloud PR\'s shadow review, is the same review-only kind; a shadow of an audit or of a shadow is refused', [kind('shadow.DS-645'), kind('shadow.audit.DS-645'), kind('audit.shadow.DS-645'), kind('shadow.nope')], ['audit', 'exit 2', 'exit 2', 'exit 2']);
// spawn-worker.sh exports what lever-pin.mjs env prints as DESK_LEVERS, before anything reads a lever.
const pinEnv = (id) => {
  const r = spawnSync('node', [join(import.meta.dirname, '..', 'desk', 'bin', 'lever-pin.mjs'), 'env', id], { env: { ...process.env, DESK_CONFIG: CFG, DESK_REPO_OVERRIDE: 'acme/widgets', DESK_QUEUE: join(T, 'no-queue.json') }, encoding: 'utf8' });
  return [r.status, r.stdout.trim()];
};
t('AC3 an audit runs with every lever off: its DESK_LEVERS is none; a ticket with no pin reads the row', [pinEnv('audit.DS-645'), pinEnv('DS-645')], [[0, 'none'], [3, '']]);

// ---- review findings: a rebase merge, a recording cut short, a usage limit, preflight spend ----------
t('a rebase merge of several commits is audited whole; a merge or squash from its first parent',
  [A.auditBase({ sha: 'abc', method: 'rebase', commits: 3 }), A.auditBase({ sha: 'abc', method: 'rebase', commits: 1 }), A.auditBase({ sha: 'abc', method: 'squash', commits: 3 }), A.auditBase({ sha: 'abc', method: 'merge', commits: 3 })],
  ['abc~3', 'abc^1', 'abc^1', 'abc^1']);
const S7 = 'acme__rebase';
const h7 = harness(S7, tickets(repo(S7), 5, 5));
await h7.pass(NOW, { mergeMethod: 'rebase', mergeCommit: async (item) => ({ sha: sha(item.pr), commits: 4 }) });
t('the task of a rebase-merged PR reviews all its commits', h7.spawns[0].task.includes(`${sha(105)}~4..${sha(105)}`), true);

const S8 = 'acme__resume';
const h8 = harness(S8, tickets(repo(S8), 5, 5));
await h8.pass(NOW);
h8.ended.set('C-on5', { at: iso(NOW + 10 * MIN) });
const cut = await h8.pass(NOW + 11 * MIN, { log: () => { throw new Error('the lever log is locked'); } });
t('a recording that fails is reported and left for a later pass', [cut.recorded.length, cut.failed.length, queueOf(S8).items['C-on5'].state, h8.cleaned], [0, 1, 'recording', []]);
const soon = await h8.pass(NOW + 12 * MIN);
t('a recording in hand is not claimed again at once', soon.recorded.length, 0);
h8.logs.set('C-on5', workerLog({ head: sha(105), p0: 1, defects: ['a.mjs:1: x'] }));
const resumed = await h8.pass(NOW + 30 * MIN);
t('a later pass finishes it: one row, one audit event, the share drop and its needs-you', [resumed.recorded.length, auditRows(S8).length, read(S8).events.filter((e) => e.kind === 'audit').length,
  read(S8).events.filter((e) => e.kind === 'ramp').length, read(S8).events.filter((e) => e.kind === 'needs_you').length, h8.cleaned], [1, 1, 1, 1, 1, ['C-on5']]);

const S9 = 'acme__limit';
const h9 = harness(S9, tickets(repo(S9), 5, 5));
for (let i = 0; i < 4; i++) await h9.pass(NOW + i * MIN, { spawn: async () => ({ wait: 'window_tight', why: 'its preflight was refused at the usage limit', preflight_usd: 0.1 }) });
t('a usage-limit refusal spends no try: the audit is deferred for a tight window, recorded once',
  [queueOf(S9).items['C-on5'].state, queueOf(S9).items['C-on5'].tries, read(S9).events.filter((e) => e.kind === 'audit_deferred').map((e) => e.reason_code)], ['deferred', 0, ['window_tight']]);
await h9.pass(NOW + 5 * MIN, { spawn: async () => ({ wait: 'no login', why: 'no login' }) });
t('no login to start on spends no try either', [queueOf(S9).items['C-on5'].state, queueOf(S9).items['C-on5'].tries], ['queued', 0]);

const S10 = 'acme__preflight';
const h10 = harness(S10, tickets(repo(S10), 5, 5));
h10.spendUsd = 40; // a $2 week
await h10.pass(NOW, { spawn: async () => ({ error: 'refused', preflight_usd: 0.5 }) });
const h10spawn = async (x) => { h10.spawns.push(x); return { session: `s-${x.item.ticket}`, worktree: `/wt/${x.key}`, state: join(T, 'state'), preflight_usd: 0.25 }; };
await h10.pass(NOW + MIN, { spawn: h10spawn });
h10.ended.set('C-on5', { at: iso(NOW + 10 * MIN) });
h10.logs.set('C-on5', workerLog({ head: sha(105), usd: 1 }));
await h10.pass(NOW + 10 * MIN, { spawn: async () => ({ error: 'refused', preflight_usd: 0.5 }) });
t('AC9 the audit\'s cost holds its preflights, a failed start\'s too', auditRows(S10)[0].usd, 1.75);
await h10.pass(NOW + 11 * MIN, { spawn: async () => ({ error: 'refused', preflight_usd: 0.5 }) });
t('AC6 a failed start\'s preflight counts against the week: $1.75 + $0.50 reaches the $2 cap', [queueOf(S10).items['C-off5'].state, queueOf(S10).items['C-off5'].deferred?.reason ?? null], ['deferred', 'weekly_cap']);

const S11 = 'acme__model';
const tid11 = repo(S11);
const h11 = harness(S11, tickets(tid11, 3, 3));
await h11.pass(NOW);
h11.model = () => 'sonnet';
t('AC3 the audit model is recorded on the trial when it is first seen running, before any audit is due', [queueOf(S11).trials[tid11]?.model, h11.spawns.length], ['opus', 0]);

// ---- DS-646: a pair trial of two kept quality-risk levers is audited too -----------------------------------------------
{
  const { pairAsked, pairTrial } = await import('../desk/bin/levers-auto.mjs');
  const SP = 'acme__pair';
  for (const [lever, to, days] of [['codex', 'adopted', 60], ['review-reuse', 'settled', 40]]) append(SP, { kind: 'override', lever, to, actor: 'ben', reason_code: 'ben_override', reason: `${lever} ${to}`, at: iso(NOW - days * DAY) });
  const pt = pairTrial({ slug: SP, events: read(SP).events, states: AUTO, values: null, now: NOW });
  const KEY = 'codex+review-reuse';
  const pairTickets = tickets('x', 10, 10, 'P').map((x) => ({ ...x, levers: { ...x.levers, set: x.levers.arms.codex === 'on' ? ['codex', 'review-reuse'] : ['codex'], arms: { [KEY]: x.levers.arms.codex }, trial_ids: { [KEY]: pt.id } } }));
  const s = A.sampleAudits({ slug: SP, events: read(SP).events, tickets: pairTickets, states: AUTO, now: NOW });
  t('the pair trial\'s merged PRs are sampled like a lever\'s, every 5th per arm', s.map((x) => [x.ticket, x.pair, x.lever, x.arm, x.trial_id === pt.id]), [['P-on5', KEY, 'codex', 'on', true], ['P-on10', KEY, 'codex', 'on', true], ['P-off5', KEY, 'codex', 'off', true], ['P-off10', KEY, 'codex', 'off', true]]);
  const hp = harness(SP, pairTickets);
  append(SP, { kind: 'ramp', pair: KEY, levers: pt.levers, actor: 'levers-auto', reason_code: 'ramp_clean', from: 0.1, to: 0.25, trial_id: pt.id, reason: 'clean so far', at: iso(NOW - DAY) });
  await hp.pass(NOW);
  await hp.finish('P-on5', NOW + 10 * MIN, workerLog({ head: sha(105), p0: 1, defects: ['src/a.js:3: drops the error'] }));
  const asked = read(SP).events.filter((e) => e.kind === 'needs_you');
  const ptNow = () => pairTrial({ slug: SP, events: read(SP).events, states: AUTO, values: null, now: NOW + 11 * MIN });
  t('DS-2067 one P0 on the pair\'s on arm drops the pair trial to its first share, and one item, asked while it runs, names the bug',
    [ptNow().state, exposureOf(read(SP).events, { key: KEY, id: pt.id }, REGISTRY.codex.ramp).share, asked.map((e) => [e.pair, e.ticket, e.reason.includes('src/a.js:3: drops the error'), pairAsked(e, ptNow())])], ['trial', 0.1, [[KEY, 'P-on5', true, true]]]);
  const done = (await endAll(hp, [['P-on10', true], ['P-off5', false], ['P-off10', false]], { from: NOW + 20 * MIN })).at(-1);
  const pe = read(SP).events.filter((e) => e.kind === 'pair');
  t('P0s on two of the pair\'s on arm and none off end the pair trial, the levers kept alone', [pe.map((e) => [e.from, e.to, e.reason_code, e.trial_id === pt.id]), ptNow().state], [[['trial', 'reverted', 'audit_p0', true]], 'reverted']);
  t('and trips neither lever alone', read(SP).events.filter((e) => e.kind === 'trip').length + (done.events.some((e) => e.kind === 'trip') ? 1 : 0), 0);
}

// An audit already started is recorded though the row no longer has `auto`, and none new starts.
{
  const SO = 'acme__autooff';
  const tidO = repo(SO);
  const hO = harness(SO, tickets(tidO, 5, 5, 'O'));
  t('auto off: an audit had started', (await hO.pass(NOW)).started.length, 1);
  hO.ended.set('O-on5', { at: iso(NOW + MIN) });
  hO.logs.set('O-on5', workerLog({ head: sha(105), p0: 0, p1: 1 }));
  const off = await hO.pass(NOW + 2 * MIN, { states: Object.fromEntries(LEVERS.map((n) => [n, 'off'])) });
  t('auto off: the started audit is still recorded, and nothing new starts', [off.recorded.map((r) => r.ticket), off.started.length, 'O-on5' in queueOf(SO).items], [['O-on5'], 0, false]);
  t('auto off: its line says so', /O-on5 audited/.test(off.line ?? ''), true);
}

// ---- DS-783: the audit's slot, its wake, its hold and its spend -----------------------------------
{
  const { decideSlots } = await import('../desk/bin/pass/eligibility.mjs');
  const writeQueue = (slug, items, extra = {}) => { mkdirSync(dirname(A.auditQueueFile(slug)), { recursive: true }); writeFileSync(A.auditQueueFile(slug), JSON.stringify({ v: 1, trials: {}, items, ...extra })); };
  // A batch of 2 with nothing to spawn, beside a live sibling batch of the repo with nothing ready.
  const slotsFor = (o = {}) => decideSlots({
    borrowOn: false, concurrency: 2, cap: 4, running: 0, spawnable: 0, others: [], machineCap: null, memory: { avail: 20, start: 4 }, spawnHeld: null, lockWhy: null,
    ownBaseFix: 0, auditWorkers: 0, baseWanted: false, machineProfiled: false, repoCaps: {}, otherRepos: [],
    repoBatches: [{ slug: 'acme__slot', batch: 'other', live: true, running: 1, ready: 0, share: 2, last: null }], batch: null, lastStart: null, maintHold: false, ...o,
  })[0];
  const SQ = 'acme__slot';
  writeQueue(SQ, { 'C-on5': { ticket: 'C-on5', state: 'queued', merged_at: iso(NOW - DAY) } });
  t('AC1 a queued audit is wanted', A.auditWanted(SQ, NOW), true);
  const due = slotsFor({ auditWanted: A.auditWanted(SQ, NOW) });
  t('AC1 a queued audit with a live sibling batch and nothing to spawn is counted in the demand and gets a slot', due.repo.room, 1);
  t('AC1 without it, the sibling batch leaves the pass no room', slotsFor({ auditWanted: false }).repo.room, 0);
  t('AC1 a batch already at its own number counts no audit slot', slotsFor({ auditWanted: true, running: 2 }).repo.room, 0);
  t('AC1 tickets filling the batch\'s number leave the audit none', slotsFor({ auditWanted: true, spawnable: 5 }).repo.room, 2);
  writeQueue(SQ, { 'C-on5': { ticket: 'C-on5', state: 'deferred', deferred: { reason: 'weekly_cap', until: iso(NOW + DAY) }, merged_at: iso(NOW - DAY) } });
  t('AC1 an audit capped for the week is not wanted until the week ends', [A.auditWanted(SQ, NOW), A.auditWanted(SQ, NOW + 2 * DAY)], [false, true]);
  // runAudits takes the earliest merged next and defers it again while capped, so a later one queued
  // behind it wants no slot either.
  writeQueue(SQ, { 'C-on5': { ticket: 'C-on5', state: 'deferred', deferred: { reason: 'weekly_cap', until: iso(NOW + DAY) }, merged_at: iso(NOW - DAY) },
    'C-off5': { ticket: 'C-off5', state: 'queued', merged_at: iso(NOW - DAY + MIN) } });
  t('AC1 an audit queued behind one capped for the week is not wanted until the week ends', [A.auditWanted(SQ, NOW), A.auditWanted(SQ, NOW + 2 * DAY)], [false, true]);

  // AC4: a start left part way past its retry window holds no slot; a fresh one does.
  writeQueue(SQ, { 'C-on5': { ticket: 'C-on5', state: 'starting', starting_at: iso(NOW - 2 * 3_600_000), merged_at: iso(NOW - DAY) } });
  t('AC4 a start a crashed pass left past its retry window holds no worker slot, and is wanted again', [A.auditsRunning(SQ, NOW), A.auditWanted(SQ, NOW)], [0, true]);
  writeQueue(SQ, { 'C-on5': { ticket: 'C-on5', state: 'starting', starting_at: iso(NOW - MIN), merged_at: iso(NOW - DAY) } });
  t('AC4 a start still within its window holds one', [A.auditsRunning(SQ, NOW), A.auditWanted(SQ, NOW)], [1, false]);

  // AC2: an idle batch's supervisor runs a pass once the audit spawned into its state has exited.
  const st = join(T, 'state-wake');
  mkdirSync(join(st, 'workers'), { recursive: true });
  writeQueue(SQ, { 'C-on5': { ticket: 'C-on5', key: 'audit.C-on5', state: 'running', session: 's-1', state_dir: st, started_at: iso(NOW - MIN), merged_at: iso(NOW - DAY) } });
  t('AC2 a running audit that has not exited does not wake the batch', A.auditEnded(SQ, st), false);
  writeFileSync(join(st, 'workers', 'audit.C-on5.exit.json'), JSON.stringify({ session: 's-1', at: iso(NOW) }));
  t('AC2 once its worker exits, the batch it was spawned into wants a pass; another batch does not', [A.auditEnded(SQ, st), A.auditEnded(SQ, join(T, 'state-other'))], [true, false]);
  // The supervisor's tick on an idle batch is tests/test_supervisor.sh's, and AC5's real pass is
  // tests/test_login_rotation.mjs's.

  // AC6: a failed start's preflight still counts once its trial ended and the item was dropped.
  const S12 = 'acme__dropped';
  const h12 = harness(S12, tickets(repo(S12), 5, 5));
  h12.spendUsd = 40; // a $2 week
  await h12.pass(NOW, { spawn: async () => ({ error: 'refused', preflight_usd: 2.5 }) });
  append(S12, { kind: 'override', lever: 'codex', from: 'trial', to: 'off', actor: 'ben', reason_code: 'ben_override', reason: 'end it', at: iso(NOW + MIN) });
  await h12.pass(NOW + 2 * MIN);
  t('AC6 the ended trial\'s unstarted audit is dropped, its preflight kept', [Object.keys(queueOf(S12).items), queueOf(S12).preflights.map((p) => p.usd)], [[], [2.5]]);
  const next = append(S12, { kind: 'override', lever: 'codex', from: 'off', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'again', at: iso(NOW + 3 * MIN) });
  const h12b = harness(S12, tickets(trialId(S12, 'codex', { id: next.id }), 5, 5, 'N'));
  h12b.spendUsd = 40;
  await h12b.pass(NOW + 4 * MIN);
  t('AC6 those charges still count in the week\'s audit spend: the next trial\'s audit is capped', [h12b.spawns.length, queueOf(S12).items['N-on5']?.deferred?.reason], [0, 'weekly_cap']);
  await h12b.pass(Date.parse('2026-11-23T08:00:00Z'));
  t('AC6 the next week they no longer count', [h12b.spawns.length, queueOf(S12).preflights.length], [1, 0]);

  // AC7: the merge commit says how a PR merged, whatever the repo's merge method.
  const { mergeMethodOf, landedOf } = await import('../desk/bin/merge-landed.mjs');
  const c = (at, subject) => ({ authoredDate: at, messageHeadline: subject });
  const l = (at, subject, parents = 1) => ({ parents, at, subject });
  const pr = [c('2026-11-01T10:00:00Z', 'one'), c('2026-11-01T11:00:00Z', 'two'), c('2026-11-01T12:00:00Z', 'three')];
  const rebased = pr.map((x) => l(x.authoredDate, x.messageHeadline)).reverse();
  t('AC7 a PR merged by rebase landed its own commits; by squash it did not; two parents is a merge',
    [mergeMethodOf({ landed: rebased, commits: pr }), mergeMethodOf({ landed: [l('2026-11-02T09:00:00Z', 'Feature (#12)'), l('2026-11-01T08:00:00Z', 'other')], commits: pr }),
      mergeMethodOf({ landed: [l('2026-11-02T09:00:00Z', 'Merge pull request #12', 2)], commits: pr }), mergeMethodOf({ landed: [], commits: pr })],
    ['rebase', 'squash', 'merge', null]);
  t('AC7 a squash keeping its last commit\'s date and subject is not read as a rebase of the rest', mergeMethodOf({ landed: [rebased[0], l('2026-10-30T09:00:00Z', 'earlier work')], commits: pr }), 'squash');
  t('AC7 git log\'s lines read as parents, author date and subject', landedOf('p1 p2\t2026-11-02T09:00:00+00:00\tMerge\tit\nq1\t2026-11-01T12:00:00+00:00\tthree\n'),
    [l('2026-11-02T09:00:00+00:00', 'Merge\tit', 2), l('2026-11-01T12:00:00+00:00', 'three')]);
  const S13 = 'acme__squash';
  const h13 = harness(S13, tickets(repo(S13), 5, 5));
  await h13.pass(NOW, { mergeMethod: 'rebase', mergeCommit: async (item) => ({ sha: sha(item.pr), commits: 4, method: 'squash' }) });
  t('AC7 a PR squashed in a rebase repo is audited over only its own change', [h13.spawns[0].task.includes(`${sha(105)}^1..${sha(105)}`), h13.spawns[0].task.includes('~4')], [true, false]);
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
