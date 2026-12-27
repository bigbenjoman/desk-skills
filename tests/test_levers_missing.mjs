// suite: levers evaluate: missing outcomes, counted the way that argues against a change, and base-red repairs
// layer: L1
// covers-file: tests/levers_evaluate.covers
// covers: desk/bin/rereview-seats.mjs desk/bin/findings.mjs tests/fixtures/levers-missing-outcomes.json
// evaluate() runs on the checked-in rows of tests/fixtures/levers-missing-outcomes.json, one fixture per trial
// shape, in a scratch HOME with a fixed clock, so its seeded bootstrap draws the same numbers every run.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const T = scratch('levers-missing-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'none.md') });
mkdirSync(join(T, 'home'), { recursive: true });

const { evaluate, evaluateDue, repoRows, withOutcomes } = await import('../desk/bin/levers-evaluate.mjs');
const { append, read } = await import('../desk/bin/lever-log.mjs');
const { pairTrial } = await import('../desk/bin/levers-auto.mjs');
const { ENTRIES, loadRegistry } = await import('../desk/bin/lever-registry.mjs');
const { shadowSampled } = await import('../desk/bin/rereview-seats.mjs');
const { LEVERS } = await import('../desk/bin/desk-env.mjs');
const { missingView } = await import('../desk/bin/levers-view.mjs');

const FIX = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'levers-missing-outcomes.json'), 'utf8'));
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-02T08:00:00.000Z');
const at = (days) => new Date(NOW + days * DAY).toISOString();
const AUTO = Object.fromEntries(LEVERS.map((n) => [n, 'auto']));
const stateOf = (slug) => join(T, 'home', '.desk-autopilot', slug);
const jsonl = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const lines = (file, xs) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, xs.map((x) => `${JSON.stringify(x)}\n`).join('')); };
// The quality-risk levers of the fixtures with a minimum set, so their evidence can meet every adopt condition.
const minimum = (name) => ({ ...ENTRIES[name], mechanism: { ...ENTRIES[name].mechanism, minimum: 0.2, minimum_set: true } });
const R = loadRegistry({ ...ENTRIES, 'review-reuse': minimum('review-reuse'), 'rereview-seats': minimum('rereview-seats') });

// A full head whose round `round` is (or is not) sampled for shadow.
function headFor(round, sampled) {
  for (let i = 0; ; i++) {
    const h = createHash('sha1').update(`${round}${sampled}${i}`).digest('hex');
    if (shadowSampled(`${h}:${round}`) === sampled) return h;
  }
}
const QUIET = headFor(1, false);
const SAMPLED = headFor(2, true);
const UNSAMPLED = headFor(2, false);
const found = (key, p1, o = {}) => ({ ticket: key, round: 1, reviewer: 'self', head: QUIET, p0: 0, p1, p2: 0, fixed: 0, carried: false, codex: { runs: 1, p0_p1: 1, unique: 1, confirmed: 2 }, ...o });

let seq = 0;
// The repo of fixture `groups` on the arms of `lever` (a lever, or a pair trial's key) under trial `tid`, with
// its findings files, run records and post-merge watch as a pass leaves them, and `more` rows beside them.
function repo(slug, groups, lever, tid, { set = lever, more = [] } = {}) {
  const state = stateOf(slug);
  const unwatched = join(state, 'batches', 'unwatched');
  const reverts = [];
  const rows = groups.flatMap((g) => Array.from({ length: g.n }, (_, i) => {
    seq += 1;
    const key = `M-${seq}`;
    const batch = g.lost === 'post_merge' ? 'unwatched' : null;
    const dir = join(batch ? unwatched : state, 'workers');
    if (g.lost === 'review') lines(join(dir, `${key}.runs.jsonl`), [{ ticket: key, findings_missing: { head: UNSAMPLED, round: 2, reviewer: 'self' } }]);
    else if (g.lost === 'shadow') lines(join(dir, `${key}.findings.jsonl`), [found(key, i % 2), found(key, 0, { round: 2, head: SAMPLED })]);
    // A rereview-seats arm adopts only once enough of its rounds ran in shadow (its `shadow_rounds`), so each
    // of its tickets whose outcomes are in ran its round 2 in shadow. The first confirms the P1 the arm found
    // (missing none), so the shadow-misses signal has a figure; the rest find nothing. One confirmed finding
    // leaves three lost rounds still crossing the boundary, and one lost round still short of it.
    else if (g.review) lines(join(dir, `${key}.findings.jsonl`), [found(key, g.review[i % g.review.length]), ...(lever === 'rereview-seats' && g.arm !== 'config' ? [found(key, 0, { round: 2, head: SAMPLED, codex: null, shadow_confirmed: i === 0 ? 1 : 0, shadow_missed: 0 })] : [])]);
    if (g.post_merge?.[i % g.post_merge.length]) reverts.push({ kind: 'revert', ticket: key, pr: seq, merged_at: at(-14), commit: 'c', subject: 's', at: at(-13) });
    const on = ['on', 'adopted'].includes(g.arm) || !['off', 'holdback', 'config'].includes(g.arm);
    // rereview-seats is weighed on review-stage dollars (levers-evaluate.mjs reviewCost): the fixture's cost is all Stage 4b.
    const reviewStage = (cost) => (lever === 'rereview-seats' ? { cost_by_stage: [{ stage: '4b', runs: 1, usd: cost }] } : {});
    return {
      ...reviewStage(g.row?.cost ?? (on ? 9 : 10)),
      slug, batch, key, type: 'Story', size: seq % 2 ? 'S' : 'M', admitted_at: at(-20), merged_at: at(-14), state: 'done', cost: on ? 9 : 10, cost_complete: true,
      preflight_cost: 0.1, starts: 1, fix_tries: 0, parks: 0, parks_by_class: {}, denials: 1, ci_reds: 0, stage7_redos: 0, review_rounds: 1, pin_mismatch: false,
      start_records: [{ at: at(-19), desk_commit: 'a'.repeat(40), claude_version: '2.4.1', lever_fp: null }],
      pin: { set: on ? set.split('+') : [], arms: { [lever]: g.arm }, trial_ids: { [lever]: tid }, fp: null }, ...g.row,
    };
  }));
  mkdirSync(join(unwatched, 'workers'), { recursive: true });
  lines(join(state, 'post-merge.jsonl'), [...reverts, { kind: 'scan', at: at(-1), complete: true }]);
  return { slug, name: slug.split('__')[1], state, states: AUTO, rows: [...rows, ...more], batches: [{ name: null, state }, { name: 'unwatched', state: unwatched }] };
}
const run = (r, now = NOW) => evaluate({ repos: [r], now, tz: 'UTC', root: join(T, `pooled-${++seq}`), frozen: false, fingerprints: {}, registry: R });
const rowOf = (slug, lever) => jsonl(join(stateOf(slug), 'lever-evals.jsonl')).filter((x) => x.lever === lever).at(-1);
const guard = (row, name) => row.guardrails.find((g) => g.name === name);
// An on/off fixture evaluated on the wrappers lever's first trial.
function onOff(name, slug = `acme__${name.replaceAll('_', '-')}`, o = {}) {
  run(repo(slug, FIX.on_off[name], 'wrappers', `${slug}/wrappers/initial`, o));
  return rowOf(slug, 'wrappers');
}
const said = (x) => [x.decision, x.reason_code];

// ---- AC1: the decision line counts what is missing ---------------------------------------------------------------
{
  const x = onOff('parked_and_failed');
  t('AC1 the review outcomes missing per arm, over every eligible ticket, parked, failed and cost-incomplete ones included',
    x.missing_outcomes.review, { off: { missing: 0, of: 40, share: 0 }, on: { missing: 4, of: 50, share: 0.08 } });
  t('AC1 of eight tickets in a batch with no post-merge watch, the two merged miss its outcome and the six failed before a merge do not', x.missing_outcomes['post-merge'], { off: { missing: 0, of: 40, share: 0 }, on: { missing: 2, of: 50, share: 0.04 } });
  t('AC1 the decision line prints each count and share', x.reason.includes('missing outcomes: review off 0 of 40 (0%), on 4 of 50 (8%); post-merge off 0 of 40 (0%), on 2 of 50 (4%)'), true);
  t('AC1 a lever not judged on a shadow sample names no shadow outcome', 'shadow' in x.missing_outcomes, false);

  // A merge the watch has not scanned since: no outcome yet until a scan was due, missing from then on.
  const scanned = join(T, 'scanned');
  const merge = (merged, records = []) => {
    const key = `P-${++seq}`;
    lines(join(scanned, 'workers', `${key}.findings.jsonl`), [found(key, 0)]);
    lines(join(scanned, 'post-merge.jsonl'), [...records.map((r) => ({ ...r, ticket: key })), { kind: 'scan', at: at(-3), complete: true }]);
    const r = withOutcomes([{ key, batch: 'b', state: 'done', merged_at: at(merged), pin: null }], [{ name: 'b', state: scanned }], NOW).rows[0];
    return [r.post_merge, r.outcome_gaps ?? null, missingView(r.outcome_missing ?? [])];
  };
  t('AC1 a merge the latest scan covered has its outcome, one merged since has none yet, and one a scan is overdue for misses it', [merge(-4), merge(-4, [{ kind: 'revert' }]), merge(-0.5), merge(-2)],
    [[0, null, []], [1, null, []], [null, null, []], [null, { post_merge: { known: 0 } }, [{ what: 'the post-merge watch hasn’t scanned since the merge', files: ['post-merge.jsonl'] }]]]);

  // ---- AC2, AC3: those tickets stay in the rates
  // On: 50 tickets, 34 merged, 4 with two fix tries (their review missing), 10 with one (their cost incomplete,
  // 4 of them merged at $1000 so far). Off: 40, all merged, one fix try each. Every other ticket cost $9 on and $10 off.
  t('AC2, AC3 acceptance is read over every one of them: 34 of 50 against 40 of 40', guard(x, 'acceptance').est, -0.32);
  t('AC2, AC3 so is rework: 18 fix tries over 50 against 40 over 40', guard(x, 'fix-tries-parks').est, 0.36);
  t('AC3 the sample still leaves the cost-incomplete tickets out, counted', [x.n.on, x.n.outcomes, x.n.excluded.cost_incomplete], [30, { on: 50, off: 40 }, 10]);
  t('AC3 so does the cost estimate, though four of them merged', x.cost.ratio, 0.9);
  t('AC3 a cost-incomplete ticket run on other lever code is in no rate', (() => {
    const slug = 'acme__oldcode';
    const r = repo(slug, FIX.on_off.parked_and_failed, 'wrappers', `${slug}/wrappers/initial`);
    for (const y of r.rows) if (!y.cost_complete) y.pin.fp = { wrappers: 'old' };
    evaluate({ repos: [r], now: NOW, tz: 'UTC', root: join(T, 'pooled-oldcode'), frozen: false, fingerprints: { wrappers: 'new' }, registry: R });
    return rowOf(slug, 'wrappers').n.outcomes;
  })(), { on: 40, off: 40 });
}

// ---- AC4: an adopt survives each missing outcome counted against the lever -----------------------------------------
{
  const few = onOff('few_missing');
  t('AC4 two missing reviews counted as findings break no guardrail: it adopts, its line saying what is missing', [...said(few), /missing outcomes: review off 0 of 40 \(0%\), on 2 of 40 \(5%\)/.test(few.reason)], ['adopt', 'adopt_all_conditions', true]);
  t('AC4 the transition it writes says so too', read('acme__few-missing').events.find((e) => e.kind === 'transition')?.reason, few.reason);
  const review = onOff('reviews_missing');
  t('AC4 fourteen would: every guardrail holds on what was recorded, and it still does not adopt', [...said(review), review.guardrails.every((g) => g.status === 'ok')], ['hold', 'evidence_incomplete', true]);
  t('AC4 its line names the guardrail, and the first files missing', [/would adopt .* counted against the lever, review-p0-p1 would not hold; missing outcomes: /.test(review.reason), /outcome files missing: (workers\/M-\d+\.findings\.jsonl(, )?){3} and 11 more$/.test(review.reason), review.missing.length], [true, true, 14]);
  const pm = onOff('post_merge_missing');
  t('AC4 a missing post-merge outcome counts as a revert', [...said(pm), /post-merge would not hold/.test(pm.reason)], ['hold', 'evidence_incomplete', true]);
  const off = onOff('off_arm_missing');
  t('AC4 the off arm\'s missing outcomes count as clean, never as findings that would excuse the lever', [...said(off), /review-p0-p1 would not hold/.test(off.reason)], ['hold', 'evidence_incomplete', true]);
}

// ---- AC5: a revert survives each missing outcome counted for the lever --------------------------------------------
{
  const rests = onOff('breach_rests_on_missing');
  t('AC5 a breach the off arm\'s missing findings would clear does not revert', [...said(rests), /would revert .* counted for the lever, review-p0-p1 no longer stand/.test(rests.reason)], ['hold', 'evidence_incomplete', true]);
  t('AC5 one that holds still reverts', said(onOff('breach_survives')), ['revert', 'max_sample_no_adopt']);
  t('AC5 a revert resting on the mechanism stands, whatever is missing', said(onOff('no_benefit')), ['revert', 'no_benefit_max_sample']);
}

// ---- AC6, AC7: a valued lever, and its shadow sample --------------------------------------------------------------
{
  const valued = (name, slug) => {
    const tr = append(slug, { kind: 'override', lever: 'rereview-seats', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'on trial', at: at(-30) });
    const tid = `${slug}/rereview-seats/${tr.id}`;
    const r = repo(slug, FIX.valued[name], 'rereview-seats', tid);
    lines(join(stateOf(slug), 'audit.jsonl'), [{ v: 1, at: at(-2), repo: slug, ticket: 'T-a', trial_id: tid, reviewer: 'audit', p0: 0, p1: 0 }]);
    run(r);
    return rowOf(slug, 'rereview-seats');
  };
  const x = valued('best_value_fails', 'acme__valued');
  t('AC6 three rounds sampled for shadow with no counts read as three missed findings, and the value fails', [x.values['narrow+small'].decision, x.values['narrow+small'].reason_code, /shadow-misses would not hold/.test(x.values['narrow+small'].reason)], ['hold', 'evidence_incomplete', true]);
  t('AC7 each value is checked against the baseline, and one that passes leads over a better one that does not', [x.decision, x.value, x.values['narrow+small'].mechanism.est < x.values.narrow.mechanism.est], ['adopt', 'narrow', true]);
  t('AC1 the line counts the shadow outcomes missing per value', x.missing_outcomes.shadow, { config: { missing: 0, of: 40, share: 0 }, narrow: { missing: 0, of: 40, share: 0 }, 'narrow+small': { missing: 3, of: 40, share: 0.075 } });
  const one = valued('one_shadow_missing', 'acme__valued-one');
  t('AC6 one such round could not cross the boundary: the better value adopts', [one.decision, one.value], ['adopt', 'narrow+small']);

  // Which rounds were due a shadow outcome, read from the recorded head and round.
  const state = join(T, 'seats');
  lines(join(state, 'post-merge.jsonl'), [{ kind: 'scan', at: at(-1), complete: true }]);
  const gap = (arm, recorded, { notes = [], pin = { arms: { 'rereview-seats': arm } }, merged_at = null } = {}) => {
    const key = `S-${++seq}`;
    if (recorded) lines(join(state, 'workers', `${key}.findings.jsonl`), recorded.map((o) => found(key, 0, o)));
    if (notes.length) lines(join(state, 'workers', `${key}.runs.jsonl`), notes);
    return withOutcomes([{ key, batch: 'b', state: 'parked', merged_at, pin }], [{ name: 'b', state }], NOW).rows[0].outcome_gaps?.shadow ?? 0;
  };
  const second = (head, o = {}) => ({ round: 2, head, ...o });
  t('AC6 a sampled round with no counts is missing; one not sampled, or with its counts, is not', [gap('narrow', [second(SAMPLED)]), gap('narrow', [second(UNSAMPLED)]), gap('narrow', [second(SAMPLED, { shadow_confirmed: 0, shadow_missed: 0 })])], [1, 0, 0]);
  t('AC6 one whose full head was not recorded is missing', gap('narrow', [second(UNSAMPLED.slice(0, 12))]), 1);
  t('AC6 the first round drops no seat on narrow, and any round may on narrow+small', [gap('narrow', [{ head: headFor(1, true) }]), gap('narrow+small', [{ head: headFor(1, true) }])], [0, 1]);
  t('AC6 the whole panel on config, a carried round and a blind audit are due none', [gap('config', [second(SAMPLED)]), gap('narrow', [second(SAMPLED, { carried: true })]), gap('narrow', [second(SAMPLED, { reviewer: 'audit' })])], [0, 0, 0]);
  t('AC6 a lost round counts where its head samples it, once however often noted', [
    gap('narrow', null, { notes: [{ findings_missing: { head: SAMPLED, round: 2 } }, { findings_unreadable: { why: 'x', raw: JSON.stringify({ head: SAMPLED, round: 2 }) } }] }),
    gap('narrow', null, { notes: [{ findings_missing: { head: UNSAMPLED, round: 2 } }] }), gap('narrow', null, { notes: [{ findings_missing: { reviewer: 'self', stage: 1 } }] }), gap('narrow', null, { merged_at: at(-1) })], [1, 0, 1, 1]);
  const lostTwice = (...reviewers) => gap('narrow', null, { notes: reviewers.map((reviewer) => ({ findings_missing: { reviewer, head: SAMPLED, round: 2 } })) });
  t('AC6 a self-review and a PR review lost at one head and round are two, one review noted twice is one', [lostTwice('self', 'pr'), lostTwice('pr', 'pr')], [2, 1]);
  const back = { arms: { 'rereview-seats': 'narrow' }, values: { 'rereview-seats': 'config' }, rollbacks: { 'rereview-seats': { arm: 'narrow', to: 'config', at: at(-5) } } };
  t('AC6 a ticket rolled back to the whole panel is due one only on its rounds before that', [gap('narrow', [second(SAMPLED, { at: at(-6) })], { pin: back }), gap('narrow', [second(SAMPLED, { at: at(-4) })], { pin: back }),
    gap('narrow', null, { pin: back, notes: [{ at: at(-4), findings_missing: { reviewer: 'pr', head: SAMPLED, round: 2 } }] })], [1, 0, 0]);
  t('AC6 a kept lever\'s value is read from the pin, and one with none recorded as the arm that drops the most', [
    gap(null, [second(SAMPLED)], { pin: { set: ['rereview-seats'], arms: {}, values: { 'rereview-seats': 'narrow' } } }), gap(null, [{ head: headFor(1, true) }], { pin: { set: ['rereview-seats'], arms: { 'rereview-seats': 'adopted' } } }), gap(null, [second(SAMPLED)], { pin: null })], [1, 1, 0]);
}

// ---- AC8: a pair trial --------------------------------------------------------------------------------------------------
{
  const pair = (name, slug) => {
    for (const [lever, to, when] of [['codex', 'adopted', -60], ['review-reuse', 'settled', -40]]) append(slug, { kind: 'override', lever, to, actor: 'ben', reason_code: 'ben_override', reason: 'by hand', at: at(when) });
    const pt = pairTrial({ slug, events: read(slug).events, states: AUTO, values: null, registry: R, now: NOW });
    const r = repo(slug, FIX.pair[name], pt.key, pt.id);
    lines(join(stateOf(slug), 'audit.jsonl'), [{ v: 1, at: at(-2), repo: slug, ticket: 'T-a', trial_id: pt.id, reviewer: 'audit', p0: 0, p1: 0 }]);
    run(r);
    return rowOf(slug, pt.key);
  };
  t('AC8 a pair with every outcome recorded adopts', said(pair('complete', 'acme__pair')), ['adopt', 'adopt_all_conditions']);
  const x = pair('reviews_missing', 'acme__pair-missing');
  t('AC8 the same pair with fourteen reviews missing does not, as an on/off lever does not', [...said(x), x.guardrails.every((g) => g.status === 'ok')], ['hold', 'evidence_incomplete', true]);
  t('AC8 a missing review counts against the Codex seat\'s own guardrails too', /codex-p0-p1/.test(x.reason), true);
  t('AC1 its line counts them per arm', [x.missing_outcomes.review.on, /missing outcomes: review off 0 of 40 \(0%\), on 14 of 40 \(35%\)/.test(x.reason)], [{ missing: 14, of: 40, share: 0.35 }, true]);
}

// ---- AC9: settlement ----------------------------------------------------------------------------------------------------
{
  const holdback = (name, slug) => {
    const a = append(slug, { kind: 'transition', lever: 'wrappers', from: 'trial', to: 'adopted', actor: 'levers-auto', reason_code: 'adopt_all_conditions', reason: 'adopted', eval_id: 'evl_z', evidence_file: 'levers-evidence/evl_z.jsonl', at: at(-29) });
    run(repo(slug, FIX.holdback[name], 'wrappers', `${slug}/wrappers/${a.id}`));
    return rowOf(slug, 'wrappers');
  };
  t('AC9 two missing outcomes breach nothing at the worst case: it settles', said(holdback('few_missing', 'acme__settles')), ['settle', 'holdback_ended']);
  const x = holdback('worst_case_breach', 'acme__unsettled');
  t('AC9 a breach at the worst case keeps it adopted', [...said(x), x.state, /would settle .* review-p0-p1 would not hold/.test(x.reason)], ['hold', 'evidence_incomplete', 'adopted', true]);
  const clean = holdback('clean_holdback', 'acme__clean-holdback');
  t('AC9 a holdback arm with no finding at all still shows the breach, though its ratio has no figure', [...said(clean), /counted against the lever, review-p0-p1 would not hold/.test(clean.reason)], ['hold', 'evidence_incomplete', true]);
  const unwatched = holdback('unwatched', 'acme__unwatched');
  t('AC9 so does a post-merge watch that recorded nothing on either arm', [...said(unwatched), /counted against the lever, post-merge would not hold/.test(unwatched.reason)], ['hold', 'evidence_incomplete', true]);
  t('AC9 one missing outcome against a clean holdback is no sure breach: it settles', said(holdback('one_missing_clean_holdback', 'acme__one-missing')), ['settle', 'holdback_ended']);
  t('AC1 a holdback\'s line names its arms', x.missing_outcomes.review, { adopted: { missing: 36, of: 40, share: 0.9 }, holdback: { missing: 0, of: 40, share: 0 } });
}

// ---- AC10: a crossed sequential test ------------------------------------------------------------------------------------
{
  const x = onOff('crossed');
  t('AC10 it holds for harm with outcomes missing on both arms, and asks', [...said(x), read('acme__crossed').events.filter((e) => e.kind === 'needs_you' && e.lever === 'wrappers').map((e) => [e.reason_code, e.guardrail])], ['hold', 'held_for_harm', [['held_for_harm', 'fix-tries-parks']]]);
  t('AC1 its line still counts them', x.missing_outcomes.review.on, { missing: 8, of: 20, share: 0.4 });
}

// ---- AC11: base-red repairs ---------------------------------------------------------------------------------------------------
{
  // A repair as the queue records it, read back as its per-ticket row: `admitted_by` marks it, whatever its key.
  const dir = join(T, 'repair-batch');
  const pin = (slug, o = {}) => ({ set: ['wrappers'], arms: { wrappers: 'on' }, trial_ids: { wrappers: `${slug}/wrappers/initial` }, fp: {}, block: null, at: at(-20), ...o });
  const SLUG = 'acme__repairs';
  mkdirSync(join(dir, 'state', 'logs'), { recursive: true });
  const ticket = (key, o) => ({ key, state: 'done', added_at: at(-3), merged_at: at(-2), result: { pr: 1 }, branch: `fix/${key}`, levers: pin(SLUG), ...o });
  const REPAIR = 'base-red-main-20261129000000';
  writeFileSync(join(dir, 'queue.json'), JSON.stringify({ tickets: { [REPAIR]: ticket(REPAIR, { admitted_by: 'base-red' }), 'Z-1': ticket('Z-1', { levers: pin(SLUG, { values: { 'rereview-seats': 'narrow' } }) }) } }));
  const got = repoRows({ slug: SLUG, ghRepo: 'acme/repairs', now: NOW, batches: [{ name: null, queue: join(dir, 'queue.json'), state: join(dir, 'state') }], gh: () => ({ status: 0, stdout: '[]' }) }).rows;
  t('AC11 a ticket admitted to repair a red base is marked as one; another is not', got.map((r) => [r.key, r.base_red_repair ?? false]), [[REPAIR, true], ['Z-1', false]]);
  t('a row carries the values its pin ran the valued levers on, where it has any', got.map((r) => r.pin.values ?? null), [null, { 'rereview-seats': 'narrow' }]);

  const repair = (key, o) => ({ ...got[0], key, slug: SLUG, batch: null, ...o });
  const more = [repair(REPAIR, { cost: 5.8, cost_complete: true }), repair(`${REPAIR}-2`, { cost: 1.25, cost_complete: false })];
  const r = repo(SLUG, FIX.on_off.few_missing, 'wrappers', `${SLUG}/wrappers/initial`, { more });
  mkdirSync(join(T, 'config', 'repos', SLUG), { recursive: true });
  writeFileSync(join(T, 'config', 'repos', SLUG, 'config.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/repairs` |\n| Default branch | `main` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `auto` |\n');
  const ran = evaluateDue({ now: NOW, tz: 'UTC', configRoot: join(T, 'config'), rowsFor: () => ({ rows: r.rows, batches: r.batches }) });
  const x = rowOf(SLUG, 'wrappers');
  t('AC11 a repair is in no arm\'s count and no list of what is missing', [x.n.on, x.n.outcomes, x.missing_outcomes.review.on.of, x.missing.some((f) => f.includes('base-red'))], [38 + 2, { on: 40, off: 40 }, 40, false]);
  t('AC11 nor is it in the evidence', jsonl(join(stateOf(SLUG), x.evidence_file)).some((e) => e.base_red_repair), false);
  t('AC11 the run prints what the repairs cost, one whose cost is not whole included and counted', ran.detail.at(-1), '  base-red repair spend, in no lever\'s sample: $7.05 over 2 repair(s) (repairs $7.05), 1 with its cost not fully recorded');
  // The second line is the lever's share of tickets with a complete cost, the third the unattributed
  // control-plane spend (test_lever_cost.mjs AC6).
  t('AC1 and the decision line of each lever with missing outcomes', [ran.detail.length, ran.detail[0] === `  wrappers in repairs: adopt (adopt_all_conditions): ${x.reason}`], [4, true]);
  t('AC11 the day\'s pooled record keeps it', jsonl(join(T, 'home', '.desk-autopilot', 'levers', 'pooled-evals.jsonl')).find((p) => p.lever === null)?.repairs, [{ repo: SLUG, name: 'repairs', tickets: 2, usd: 7.05, unknown: 1 }]);
}

rmSync(T, { recursive: true, force: true });
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('all checks passed');
