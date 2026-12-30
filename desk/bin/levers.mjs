#!/usr/bin/env node
// Ben's own call on a lever in one repo, and the undo of a lever change, each one command:
//
//   levers decide <repo> <lever> off|trial   sets the lever by hand: one `override` event, actor ben,
//                                            in the repo's lever log, and one line in its decision log
//                                            with the same id. A lever with more than two arms takes
//                                            one of its values or trial, never off
//   levers decide <repo> <lever> trial --share <s>
//                                            as trial, for a quality-risk lever, starting the new trial at
//                                            share <s> of the ramp (0.25 or 50%, say) rather than its first:
//                                            one `ramp` event, actor ben, for the new trial id
//   levers decide <repo> <a+b> off|trial    Ben's call on the repo's ended pair trial of a with b:
//                                            trial tests it again under a new trial id, off leaves it
//                                            ended; one `pair` event, actor ben, and one decision line
//   levers undo <repo> <lever>               reverses the lever's latest change there: desk's adopt is
//                                            turned off by hand; Ben's own call puts the lever back in
//                                            the state it had before it, with the needs-you items that
//                                            call cleared
//   levers clear <repo> <lever> <arm>        clears the stop on a worker model lever's arm stopped for
//                                            harm alone: one `arm_clear` event, actor ben; the arm draws
//                                            again, tested on its tickets admitted from then
//   levers replay <repo> <results.json>      records how each reviewer did in a finder eval's
//                                            --compare-models results, one `replay` event each
//   levers approve <repo> finder-model sonnet-light
//                                            Ben's approval of the reviewers whose replay passed: one
//                                            `approval` event, without which sonnet-light never draws
//                                            (light-reviewers.mjs)
//   levers route <repo> repairs --cap-usd <n>
//                                            lets the model router choose the model of the repo's review
//                                            repairs, on a pilot report that passes, until it has spent <n>
//                                            dollars at API prices (model-router-live.mjs). Ben's alone: it is
//                                            refused outside a terminal and to a worker, and no lever turns it on
//   levers route <repo> off|status           puts the previous rules back from the next pass, or says how it stands
//
// <repo> is the repo's name as desk-q shows it, or its slug. The override is read by admission and
// the levers view as any other (levers-auto.mjs leverStatesIn): `off` pins the lever off, `trial` puts it
// on trial with a fresh trial id. An undo back to an earlier state names it in `restores`, so a trial keeps its trial
// id and an adopt its holdback, and a lever with more than two arms its value. Undoing desk's adopt of
// such a lever puts it back on its baseline. Both refuse a lever the repo's Phase 0 levers row does not leave to
// `auto`, since admission never reads the lever log for it, and admission-model's `codex` while its recorded
// pairs do not allow it (admission-model.mjs codexRefusal). A run that wrote its override but not its
// decision line is finished by running it again, not repeated. Exits 0 once recorded (or with nothing
// to undo), 2 on a refusal that writes nothing, 1 when a log could not be written.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isMain } from './is-main.mjs';
import { codexRefusal } from './admission-model.mjs';
import { batchPaths, currentRepo, deskConfigRoot, leverRow, namedRepos, repoConfigValues, rowArms, rowStates, rowTrial } from './desk-env.mjs';
import { auditP0Replay } from './levers-audit.mjs';
import { KEPT_STATES, LIGHT_VALUE, PAIR_CHOICES, REGISTRY, decideChoices, isValued, repoValuesOf, stopsArms, trialArms } from './lever-registry.mjs';
import { appendChecked, BY_HAND, byHand, isStateChange, keptByDesk, read, spendsNeedsYou, stampAfter as stamp } from './lever-log.mjs';
import { armStops, exposureOf, isPairKey, leverStatesIn, pairKey, pairTrial, reviewTrials, trialId } from './levers-auto.mjs';
import { LEVER as LIGHT_LEVER, byHandWhy, lightRecord, lightWhy, replayEvents } from './light-reviewers.mjs';
import { CATEGORY, VALUES, choicesOf, recordLeverDecision } from './lever-changes.mjs';
import { approveLive, endLive, liveDir, liveStanding, liveTally } from './model-router-live.mjs';
import { readLedger } from './model-router-paid.mjs';
import { pilotReport } from './model-router-pilot.mjs';
import { appendDecisions } from './decisions.mjs';
import { readDecisions } from './digest.mjs';
import { resolveRepo as resolveShown, shortName, Usage } from './desk-q-model.mjs';


export class LeversRefusal extends Error {}
const refuse = (why) => { throw new LeversRefusal(why); };

// The configured repo `want` names, as desk-q resolves its repos (desk-q-model.mjs resolveRepo, over each
// repo's name as desk-q shows it), or by its GitHub `owner/name`. Refuses a name no repo has, naming the
// configured ones, and a name two share, naming both slugs.
export function resolveRepo(want, root = deskConfigRoot()) {
  const rows = namedRepos(root);
  const w = String(want ?? '').trim();
  const lw = w.toLowerCase();
  const pick = (r) => ({ slug: r.slug, ghRepo: r.ghRepo, name: r.name });
  const byGh = rows.filter((r) => String(r.ghRepo).toLowerCase() === lw);
  if (byGh.length === 1) return pick(byGh[0]);
  const sharing = rows.filter((r) => shortName(r.slug).toLowerCase() === lw && r.name.toLowerCase() !== lw);
  if (sharing.length > 1) refuse(`levers: ${w} names ${sharing.length} configured repos (${sharing.map((r) => r.slug).join(', ')}): give the slug`);
  if (!rows.length) refuse(`levers: no configured repo is called ${w}; configured: none (run /desk-setup in the repo)`);
  try { return pick(resolveShown(rows, w)); } catch (e) {
    // desk-q's own words for a prefix two names share; for no match, the configured repos by name and slug.
    if (e instanceof Usage) refuse(rows.some((r) => r.name.toLowerCase().startsWith(lw)) ? `levers: ${e.message}`
      : `levers: no configured repo is called ${w}; configured: ${rows.map((r) => `${r.name} (${r.slug})`).join(', ')}`);
    throw e;
  }
}

function checkLever(lever, registry = REGISTRY) {
  if (!Object.hasOwn(registry, lever)) refuse(`levers: ${lever} is not a lever the registry declares; declared: ${Object.keys(registry).join(', ')}`);
}

// Admission reads the lever log only for a lever the repo's Phase 0 levers row leaves to `auto`
// (levers-auto.mjs assignPin), so a call on any other would change nothing it does.
function checkRow(r, lever, root) {
  let items = null;
  try { items = repoConfigValues(r.slug, 'levers', root); } catch { items = null; }
  const row = leverRow(items);
  if (row.on.includes(lever)) refuse(`levers: ${lever} is named in ${r.name}'s Phase 0 levers row, so it is on for every ticket whatever its lever log says; take it out of the row first`);
  if (!row.auto) refuse(`levers: ${r.name}'s Phase 0 levers row is not auto, so admission never reads its lever log and this would change nothing; add auto to the row first`);
}

// Why `lever`'s trial may not start in repo `r`, or null: the row names sonnet-light alone for it, and that
// is refused there (light-reviewers.mjs lightWhy).
function lightTrialWhy(r, lever, root, registry) {
  const items = repoConfigValues(r.slug, 'levers', root);
  const row = trialArms({ states: rowStates(items), trial: rowTrial(items), arms: rowArms(items) }, registry);
  if (lever !== LIGHT_LEVER || row.arms[lever]?.join() !== LIGHT_VALUE) return null;
  const { events } = read(r.slug);
  return lightWhy(events, reviewTrials({ slug: r.slug, events, ...row, values: repoValuesOf(r.slug, root), registry }));
}

const decisionId = (...parts) => createHash('sha256').update(['levers', ...parts].join('\0')).digest('hex').slice(0, 16);

// Every id the repo's decision log holds.
function loggedIds(state) {
  const { taken, checks, overrides } = readDecisions(state);
  return new Set([...taken, ...checks, ...overrides].map((d) => d.id));
}

// The lever's latest state change in `events`, or undefined.
const latestChange = (events, lever) => events.filter((e) => isStateChange(e, lever)).at(-1);

// An override of Ben's whose decision line was never written: the run that wrote it stopped short.
const unfinished = (e, logged) => byHand(e) && !!e.decision_id && !logged.has(e.decision_id);

// Ben's latest call on the lever in `events`, an override by hand with a decision id, while nothing but
// trips changed the lever after it: a trip its undo's own replay wrote, or one a pass wrote since, would
// otherwise hide an undo whose decision line was never written from the run that finishes it. Any
// other change since (desk's adopt) is the latest change, and this run undoes that instead.
function latestCall(events, lever) {
  const changes = events.filter((e) => isStateChange(e, lever));
  const k = changes.findLastIndex((e) => byHand(e) && !!e.decision_id);
  return k >= 0 && changes.slice(k + 1).every((e) => e.kind === 'trip') ? changes[k] : undefined;
}

// Appends what `build` returns from the repo's log under its lock (lever-log.mjs appendChecked). -> the
// event (or events) as written, or null; throws on a refusal, which writes nothing.
function appendFrom(slug, build, registry = REGISTRY) {
  let r;
  try { r = appendChecked(slug, build, { registry }); } catch (e) { if (e instanceof LeversRefusal) throw e; throw new Error(`levers: ${slug}'s lever log refused it: ${e.message}`); }
  if (r.why) throw new Error(`levers: nothing written: ${r.why}`);
  return r.event;
}

function logDecision(state, entry) {
  try { appendDecisions([entry], state); } catch (e) {
    throw new Error(`levers: the override is in the lever log as decision ${entry.id}, but its decision line was not written (${e.message}): run the same command again to finish it`);
  }
}

const pct = (v) => `${Math.round(v * 100)}%`;

// The share a `--share` value names: a fraction (0.5) or a percentage (50%). -> a number, or NaN.
export function parseShare(text) {
  const s = String(text ?? '').trim();
  if (!/^\d+(\.\d+)?%?$/.test(s)) return NaN;
  return s.endsWith('%') ? Number(s.slice(0, -1)) / 100 : Number(s);
}

// Refuses a `share` levers decide cannot start `lever`'s trial at: one with no ramp (a low-risk lever),
// a choice other than trial, or a share that is not one of the ramp's steps.
function checkShare(lever, choice, share, registry) {
  if (share == null) return;
  const steps = registry[lever].ramp?.ramp;
  if (!Array.isArray(steps)) refuse(`levers decide: --share is for a quality-risk lever, whose trial ramps its share; ${lever} is drawn on for a fixed share`);
  if (choice !== 'trial') refuse(`levers decide: --share sets the share a trial starts at, so it goes with trial, not "${choice}"`);
  if (!steps.includes(share)) refuse(`levers decide: ${lever}'s trial ramps through ${steps.map(pct).join(', ')}, so --share is one of those, not ${Number.isFinite(share) ? pct(share) : 'that'}`);
}

// Ben's call on `lever` in `repo`: `off` or `trial`, or one of a valued lever's values. A pair's key
// (`a+b`) in place of a lever is his call on its ended pair trial (decidePair). With `share`, a
// quality-risk lever's new trial starts at that step of its ramp: one `ramp` event for the trial id the
// override begins, which exposureOf reads as the trial's share. -> { event, ramp, entry, repo, text }
export function decide({ repo, lever, choice, share = null, configRoot = deskConfigRoot(), now = new Date(), registry = REGISTRY }) {
  if (isPairKey(lever)) {
    if (share != null) refuse('levers decide: --share is for one lever\'s trial, not a pair\'s');
    return decidePair({ repo, key: lever, choice, configRoot, now, registry });
  }
  const r = resolveRepo(repo, configRoot);
  checkLever(lever, registry);
  const choices = decideChoices(lever, registry);
  if (byHandWhy(lever, choice)) refuse(`levers decide: ${byHandWhy(lever, choice)}`);
  if (!choices.includes(choice)) refuse(`levers decide: the choice ${isValued(registry[lever]) ? `for ${lever}, which has more than two arms, is one of its values${registry[lever].trialled ? ' or trial' : ''} (${choices.join(', ')})` : `is ${choices.join(' or ')}`}, not "${choice}"`);
  if (choice === 'trial' && !registry[lever].trialled) refuse(`levers decide: ${lever} is not trialled; name it in the repo's Phase 0 levers row to turn it on`);
  checkShare(lever, choice, share, registry);
  checkRow(r, lever, configRoot);
  const unproven = codexRefusal(lever, choice, r.slug, configRoot) ?? (choice === 'trial' ? lightTrialWhy(r, lever, configRoot, registry) : null);
  if (unproven) refuse(`levers decide: ${unproven}`);
  const state = batchPaths(r.slug).state;
  let pending = null;
  const written = appendFrom(r.slug, (events) => {
    const last = latestChange(events, lever);
    if (unfinished(last, loggedIds(state)) && last.undoes_event == null && (last.to === choice || (last.to === 'overridden' && last.value === choice))) { pending = last; return null; }
    const at = stamp(events, now);
    const s = leverStatesIn(events, registry)[lever];
    // A valued lever set to a value is overridden to it, as a digest override sets one.
    const valued = isValued(registry[lever]) && choice !== 'trial';
    return {
      kind: 'override', lever, actor: BY_HAND, reason_code: 'ben_override', at, from: s.state, to: valued ? 'overridden' : choice,
      ...(valued || VALUES.includes(choice) ? { value: choice } : {}), decision_id: decisionId(r.slug, lever, choice, at),
      reason: `set ${choice} by hand with levers decide (it was ${s.state})`,
    };
  }, registry);
  const event = written ?? pending;
  // The share goes in before the decision line, so a run stopped between the two is finished by the
  // same command: the override is found pending, and a ramp already written for its trial is not repeated.
  const ramp = share == null ? null : startShare({ r, lever, share, override: event, now, registry, configRoot });
  const entry = {
    id: event.decision_id, at: event.at, repo: r.ghRepo, ticket: null, question: `Is ${lever} ${choice}${share == null ? '' : ` at ${pct(share)}`} in ${r.name}?`,
    options: [choice, ...choices.filter((c) => c !== choice)], chose: choice, category: CATEGORY, pr: null, source: 'levers', run: null,
    by: BY_HAND, slug: r.slug, lever, ...(share == null ? {} : { share }),
  };
  logDecision(state, entry);
  return {
    event, ramp, entry, repo: r,
    text: `levers decide: override recorded in ${r.name}/levers.jsonl (${lever} → ${choice}${share == null ? '' : ` at ${pct(share)} of tickets`}, actor ${BY_HAND}, decision ${event.decision_id}) · decision logged in decisions.jsonl`,
  };
}

// Writes the `ramp` event that starts the trial `override` began at `share`: its trial id is the one
// admission draws under (levers-auto.mjs trialId over the lever's state), so it must still be that
// trial, with the arms the repo's row names for it. -> the ramp event, written now or by an earlier run
// of the same command.
function startShare({ r, lever, share, override, now, registry, configRoot }) {
  let found = null;
  const arms = trialArms({ arms: rowArms(repoConfigValues(r.slug, 'levers', configRoot)) }, registry).arms[lever];
  const written = appendFrom(r.slug, (events) => {
    const s = leverStatesIn(events, registry)[lever];
    if (s.state !== 'trial' || s.id !== override.id) return { why: `${lever}'s trial in ${r.name} changed before its share was set (it is ${s.state} now), so no share was written: decide it again` };
    const id = trialId(r.slug, lever, s, arms);
    found = events.find((e) => e.kind === 'ramp' && e.lever === lever && e.trial_id === id && e.to === share) ?? null;
    if (found) return null;
    const from = exposureOf(events, { key: lever, id }, registry[lever].ramp, undefined, registry).share;
    return {
      kind: 'ramp', lever, actor: BY_HAND, reason_code: 'ben_override', at: stamp(events, now), from, to: share, trial_id: id,
      decision_id: override.decision_id, reason: `trial started at ${pct(share)} of ${r.name}'s tickets by hand with levers decide`,
    };
  }, registry);
  return written ?? found;
}

// Ben's call on the repo's ended pair trial `key` (levers-auto.mjs pairKey): `trial` tests it again, one
// `pair` event to `trial` naming the trial it `restarts`, which pairTrial folds into a new trial id;
// `off` leaves it ended, one `pair` event that keeps it reverted. Either spends the pair's needs-you item.
// Refuses a pair the repo is not running, or one whose trial has not ended. -> { event, entry, repo, text }
function decidePair({ repo, key, choice, configRoot, now, registry }) {
  const r = resolveRepo(repo, configRoot);
  const levers = key.split('+');
  for (const l of levers) checkLever(l, registry);
  if (levers.length !== 2 || pairKey(...levers) !== key) refuse(`levers decide: a pair is named by its two levers sorted and joined by +, as ${pairKey(...levers.slice(0, 2))}, not "${key}"`);
  if (!PAIR_CHOICES.includes(choice)) refuse(`levers decide: the choice for a pair is ${PAIR_CHOICES.join(' or ')}, not "${choice}"`);
  for (const l of levers) checkRow(r, l, configRoot);
  const state = batchPaths(r.slug).state;
  const states = rowStates(repoConfigValues(r.slug, 'levers', configRoot));
  const to = choice === 'trial' ? 'trial' : 'reverted';
  // A run that wrote its pair event but not its decision line is finished, not repeated.
  const unlogged = (events) => {
    const last = events.filter((e) => e.kind === 'pair' && e.pair === key).at(-1);
    return last?.actor === BY_HAND && !!last.decision_id && last.to === to && !loggedIds(state).has(last.decision_id) ? last : null;
  };
  const why = (events) => {
    const pt = pairTrial({ slug: r.slug, events, states, values: null, registry });
    if (pt?.key !== key) return `levers decide: ${r.name} is not running a pair trial of ${levers.join(' with ')}${pt ? ` (its pair is ${pt.key})` : ''}`;
    if (pt.state !== 'reverted') return `levers decide: the pair trial of ${levers.join(' with ')} in ${r.name} is ${pt.state}, not ended, so there is nothing to decide`;
    return null;
  };
  const before = read(r.slug).events;
  if (!unlogged(before) && why(before)) refuse(why(before));
  let pending = null;
  const written = appendFrom(r.slug, (events) => {
    pending = unlogged(events);
    if (pending) return null;
    if (why(events)) return { why: why(events) };
    const pt = pairTrial({ slug: r.slug, events, states, values: null, registry });
    const at = stamp(events, now);
    return {
      kind: 'pair', levers, pair: key, ...(to === 'trial' ? { restarts: pt.id } : { trial_id: pt.id }), from: pt.state, to, actor: BY_HAND, reason_code: 'ben_override', at,
      decision_id: decisionId(r.slug, key, choice, at),
      reason: choice === 'trial' ? 'tested again by hand with levers decide (it was ended)' : 'left ended by hand with levers decide',
    };
  }, registry);
  const event = written ?? pending;
  const entry = {
    id: event.decision_id, at: event.at, repo: r.ghRepo, ticket: null, question: `Is the pair trial of ${levers.join(' with ')} tested again in ${r.name}?`,
    options: [choice, ...PAIR_CHOICES.filter((c) => c !== choice)], chose: choice, category: CATEGORY, pr: null, source: 'levers', run: null,
    by: BY_HAND, slug: r.slug, lever: key, pair: levers,
  };
  logDecision(state, entry);
  return {
    event, entry, repo: r,
    text: `levers decide: pair event recorded in ${r.name}/levers.jsonl (${key} → ${choice === 'trial' ? 'tested again' : 'left ended'}, actor ${BY_HAND}, decision ${event.decision_id}) · decision logged in decisions.jsonl`,
  };
}

// The needs-you items for `lever` still listed just before event `i` of `events`, which that event spent.
function spentBy(events, i, lever) {
  return events.slice(0, i).filter((e, k) => e.kind === 'needs_you' && e.lever === lever
    && !events.slice(k + 1, i).some((x) => spendsNeedsYou(e, x)));
}

// The adopt a kept state stands on: the transition itself for an adopt, the latest adopt before it for
// a settle (lever-changes.mjs logs the adopt call against the adopt).
function adoptOf(events, kept) {
  if (kept.to !== 'settled') return kept;
  return events.slice(0, events.indexOf(kept)).filter((e) => e.kind === 'transition' && e.lever === kept.lever && e.to === 'adopted').at(-1) ?? kept;
}

// What an undo says of the events its replay wrote (levers-audit.mjs auditP0Replay).
const replayText = (replayed) => (!replayed.length ? ''
  : replayed.some((e) => e.kind === 'trip' || e.kind === 'pair') ? ' A blind audit found a P0 on its trial while it was off, so that trial is reverted now.'
    : ' A blind audit found a P0 on its trial while it was off, so that trial is at its smallest share now.');

// Reverses `lever`'s latest change in `repo`. -> { event, entry, relisted, repo, text } (event null
// with nothing to undo)
export function undo({ repo, lever, configRoot = deskConfigRoot(), now = new Date(), registry = REGISTRY }) {
  const r = resolveRepo(repo, configRoot);
  checkLever(lever, registry);
  const valuedLever = isValued(registry[lever]);
  checkRow(r, lever, configRoot);
  const state = batchPaths(r.slug).state;
  let nothing = null;
  let undone = null;
  let adopt = null;
  let relisted = [];
  let pending = null;
  let replays = 0;
  let pendingReplay = [];
  const written = appendFrom(r.slug, (events) => {
    const own = latestCall(events, lever);
    // An undo whose decision line was never written is finished, not undone in its turn.
    if (unfinished(own, loggedIds(state)) && own.undoes_event != null) {
      pending = own;
      undone = events.find((e) => e.id === own.undoes_event) ?? null;
      adopt = undone?.kind === 'transition' ? adoptOf(events, undone) : null;
      relisted = events.filter((e) => e.kind === 'needs_you' && e.relisted_by === own.decision_id);
      pendingReplay = events.filter((e) => e.replayed_by === own.decision_id);
      return null;
    }
    const last = latestChange(events, lever);
    const at = stamp(events, now);
    const id = decisionId('undo', r.slug, lever, at);
    const cur = leverStatesIn(events, registry)[lever];
    if (byHand(last)) {
      const i = events.indexOf(last);
      const restored = leverStatesIn(events.slice(0, i), registry)[lever];
      undone = last;
      // Back to an earlier call by hand, pinned to its value again; back to a plain state (a lever that
      // was simply off, or paused) with no value, so it reads as that state and is not pinned. A lever
      // with more than two arms takes back the value it was kept on or set to.
      // A lever set by hand `on` or `off` while it had two arms, with no value of its own now (`legacy`,
      // leverStatesIn), is pinned to that arm again in the shape levers decide wrote it then.
      const valued = valuedLever && restored.value != null && ['overridden', ...KEPT_STATES].includes(restored.state);
      const unproven = valued ? codexRefusal(lever, restored.value, r.slug, configRoot) : null;
      if (unproven) refuse(`levers undo: ${unproven}`);
      const legacyArm = restored.state === 'overridden' && restored.value == null && restored.legacy ? restored.legacy : null;
      const to = legacyArm ?? (restored.state === 'overridden' && !valued ? restored.value : restored.state);
      const override = {
        kind: 'override', lever, actor: BY_HAND, reason_code: 'ben_override', at, from: cur.state, to,
        ...(legacyArm ? { value: legacyArm } : restored.state === 'overridden' || valued ? { value: restored.value } : {}), restores: { id: restored.id, at: restored.at },
        decision_id: id, undoes_event: last.id, ...(last.decision_id ? { undoes: last.decision_id } : {}),
        reason: `undid ${last.decision_id ? `decision ${last.decision_id}` : 'the last change by hand'} with levers undo: back to ${to}${valued ? ` on ${restored.value}` : ''}`,
      };
      // The items Ben's call cleared are listed again, after the undo that brings them back, in the same write.
      const relist = spentBy(events, i, lever).map(({ v, id: itemId, at: _at, repo: _repo, ...rest }) => ({ ...rest, at, relisted_from: itemId, relisted_by: id }));
      // A trial the undo restores answers the blind audits recorded while it was off, in this same write.
      // Each carries the undo's decision id, so a run finishing this undo logs the trip's decision too.
      const replay = auditP0Replay({ slug: r.slug, name: r.name, events: [...events, override], states: rowStates(repoConfigValues(r.slug, 'levers', configRoot)), arms: rowArms(repoConfigValues(r.slug, 'levers', configRoot)), at })
        .map((e) => ({ ...e, replayed_by: id }));
      replays = replay.length;
      return [override, ...relist, ...replay];
    }
    if (keptByDesk(last)) {
      undone = last;
      adopt = adoptOf(events, last);
      // A lever with more than two arms goes back to its baseline, set by hand.
      const back = valuedLever ? { to: 'overridden', value: registry[lever].baseline } : { to: 'off', value: 'off' };
      return {
        kind: 'override', lever, actor: BY_HAND, reason_code: 'ben_override', at, from: cur.state, ...back,
        decision_id: id, undoes_event: last.id,
        reason: valuedLever ? `put back on its baseline, ${back.value}, by hand with levers undo, reversing desk's ${last.to === 'settled' ? 'settled adopt' : 'adopt'}`
          : `turned off by hand with levers undo, reversing desk's ${last.to === 'settled' ? 'settled adopt' : 'adopt'}`,
      };
    }
    const ever = events.some((e) => e.lever === lever && ((e.kind === 'transition' && KEPT_STATES.includes(e.to)) || e.kind === 'override'));
    nothing = ever
      ? `${lever}'s latest change in ${r.name} is desk's ${last.to}, not an adopt or your own call, so there's nothing to undo.`
      : `${lever} has never been adopted in ${r.name}, so there's nothing to undo.`;
    return null;
  }, registry);
  if (!written && !pending) return { event: null, entry: null, relisted: [], repo: r, text: nothing };
  if (!written) replays = pendingReplay.length;
  const lines = written ? [written].flat() : [pending, ...relisted, ...pendingReplay];
  const replayed = lines.splice(lines.length - replays, replays);
  const [event, ...items] = lines;

  // An adopt desk logged as a taken call is overridden by this undo, so the digest stops offering it.
  const adoptCall = adopt ? readDecisions(state).taken.find((d) => d.lever_event === adopt.id || d.lever_event === undone.id) : null;
  // A valued lever's call names its value: the baseline an undone adopt goes back to, or the value restored.
  const shown = valuedLever && event.value ? event.value : event.to;
  const entry = {
    id: event.decision_id, at: event.at, repo: r.ghRepo, ticket: null, question: `Is ${lever} ${shown} in ${r.name}?`,
    ...(adoptCall
      ? { override_of: adoptCall.id, was: adoptCall.chose, chose: valuedLever ? event.value : 'off' }
      : { options: valuedLever && event.value ? [event.value, ...choicesOf(lever, registry).filter((c) => c !== event.value)] : [event.to, event.from], chose: shown, category: CATEGORY, pr: null, source: 'levers', run: null }),
    by: BY_HAND, slug: r.slug, lever, ...(event.undoes ? { undoes: event.undoes } : {}),
  };
  logDecision(state, entry);
  recordLeverDecision(replayed.filter((e) => e.kind === 'trip'), { slug: r.slug, repo: r.ghRepo, state, registry });
  const text = undone?.kind === 'transition'
    ? (valuedLever ? `Put ${lever} back on its baseline, ${event.value}, in ${r.name}. It stays there until you set it again.` : `Turned off ${lever} in ${r.name}. It stays off until you set it back.`)
    : `Put ${lever} back to ${event.to} in ${r.name}, undoing your decision ${event.undoes ?? '(no id)'}.${items.length ? ` Its needs-you item${items.length === 1 ? ' is' : 's are'} listed again.` : ''}${replayText(replayed)}`;
  return { event, entry, relisted: items, replayed, repo: r, text };
}

// Clears the stop on `lever`'s arm `arm` in `repo` (levers-auto.mjs armStops): one `arm_clear` event, actor
// ben, after which the arm draws again and its tests count only its tickets admitted since. Refuses a
// lever that does not stop arms alone, and an arm not stopped now. -> { event, repo, text }
export function clear({ repo, lever, arm, configRoot = deskConfigRoot(), now = new Date(), registry = REGISTRY }) {
  const r = resolveRepo(repo, configRoot);
  checkLever(lever, registry);
  const l = registry[lever];
  if (!stopsArms(l)) refuse(`levers clear: ${lever} does not stop an arm alone; only ${Object.keys(registry).filter((n) => stopsArms(registry[n])).join(', ')} does`);
  const arms = l.values.filter((v) => v !== l.baseline);
  if (!arms.includes(arm)) refuse(`levers clear: the arm is one of ${lever}'s values but its baseline ${l.baseline} (${arms.join(', ')}), not "${arm}"`);
  checkRow(r, lever, configRoot);
  const why = (events) => {
    const stops = armStops(events, lever, leverStatesIn(events, registry));
    return stops.has(arm) ? null : `levers clear: ${lever}'s ${arm} arm is not stopped in ${r.name}${stops.size ? ` (stopped: ${[...stops.keys()].join(', ')})` : ''}, so there is nothing to clear`;
  };
  const before = why(read(r.slug).events);
  if (before) refuse(before);
  const event = appendFrom(r.slug, (events) => {
    if (why(events)) return { why: why(events) };
    const stop = armStops(events, lever, leverStatesIn(events, registry)).get(arm);
    return {
      kind: 'arm_clear', lever, arm, actor: BY_HAND, reason_code: 'arm_cleared', at: stamp(events, now), state_id: stop.state_id ?? null, trial_id: stop.trial_id ?? null, clears: stop.id ?? null,
      reason: `cleared by hand with levers clear: ${arm} draws again, its tests counting its tickets admitted from now`,
    };
  }, registry);
  return { event, repo: r, text: `levers clear: arm_clear recorded in ${r.name}/levers.jsonl (${lever} ${arm} draws again, actor ${BY_HAND}); its tests count only its tickets admitted from ${event.at}` };
}

// Records in `repo`'s lever log how each reviewer did in the finder eval's `--compare-models` results file
// (light-reviewers.mjs replayEvents). -> { events, repo, text }
export function replay({ repo, file, configRoot = deskConfigRoot(), now = new Date() }) {
  const r = resolveRepo(repo, configRoot);
  let built;
  try { built = replayEvents(JSON.parse(readFileSync(file, 'utf8')), { file: resolve(file), actor: BY_HAND }); } catch (e) { refuse(`levers replay: ${e.message}`); }
  const events = appendFrom(r.slug, (log) => built.map((e) => ({ ...e, at: stamp(log, now) })));
  return { events, repo: r, text: events.map((e) => `levers replay: ${e.reason}`).join('\n') };
}

// Ben's approval, in `repo`, of running on Sonnet each reviewer whose latest replay passed. Refuses while
// none has. -> { event, repo, text }
export function approve({ repo, lever, value, configRoot = deskConfigRoot(), now = new Date() }) {
  const r = resolveRepo(repo, configRoot);
  if (lever !== LIGHT_LEVER || value !== LIGHT_VALUE) refuse(`levers approve: only ${LIGHT_LEVER} ${LIGHT_VALUE} is approved this way`);
  const event = appendFrom(r.slug, (events) => {
    const approval = { kind: 'approval', lever, value, actor: BY_HAND, reason_code: 'ben_approved', at: stamp(events, now) };
    const { why, reviewers } = lightRecord([...events, approval]);
    if (why) refuse(`levers approve: nothing to approve in ${r.name} (${why})`);
    return { ...approval, reason: `approved ${value} for ${Object.keys(reviewers).filter((role) => reviewers[role].replay).join(' and ')} with levers approve` };
  });
  return { event, repo: r, text: `levers approve: ${event.reason} in ${r.name}. It draws tickets only where the levers row names trial:${lever}=${value}` };
}

// Live model routing in `repo` (model-router-live.mjs): `what` is the kind of work to turn it on for, `off` or `status`.
// Turning it on is Ben's alone, so it needs a `terminal`, which neither desk's jobs nor a Claude session's commands
// have; turning it off needs none. -> { text }
export function route({ repo, what, capUsd = null, configRoot = deskConfigRoot(), now = new Date(), terminal = !!process.stdin.isTTY, worker = process.env.DESK_AUTOPILOT_WORKER === '1',
  here = () => currentRepo().slug, report = pilotReport }) {
  const r = resolveRepo(repo, configRoot);
  if (what === 'status') return { text: `levers route: ${routeStatus(r)}` };
  if (worker) refuse('levers route: a worker cannot change it');
  if (what === 'off') {
    return { text: endLive({ repo: r.slug, now }) ? `levers route: off in ${r.name}. From the next pass its repairs start on the configured model; running workers finish`
      : `levers route: it is not on in ${r.name}, so there is nothing to turn off` };
  }
  if (!terminal) refuse(`levers route: turning it on is your own call, so run it yourself in a terminal: levers route ${r.name} ${what} --cap-usd <n>`);
  if (here() !== r.slug) refuse(`levers route: run it in ${r.name}'s checkout, where the pilot's tickets are`);
  const { refused, approval } = approveLive({ repo: r.slug, activity: what, cap_usd: capUsd, report: report(), now });
  if (refused) refuse(`levers route: not turned on in ${r.name}: ${refused}`);
  return { text: `levers route: on for ${approval.activity} in ${r.name} from the next pass, on ${approval.routes.join(', else ')}, until $${approval.cap_usd} is spent. Turn it off with levers route ${r.name} off` };
}
function routeStatus(r) {
  const s = liveStanding();
  if (!s || (s.approval && s.approval.repo !== r.slug)) return `off in ${r.name}: never turned on there, or since turned on for another repo`;
  if (!s.approval) return `off in ${r.name}: ${s.why}`;
  const n = liveTally(readLedger(liveDir()), s.id);
  return `${s.why ? `off in ${r.name}: ${s.why}` : `on for ${s.approval.activity} in ${r.name}`} · ${n.starts} start(s), ${n.failed} failed, $${n.spent_usd.toFixed(2)} of $${s.approval.cap_usd} spent`;
}

const USAGE = 'usage: levers decide <repo> <lever> off|trial|<value> [--share <s>] · levers undo <repo> <lever> · levers clear <repo> <lever> <arm> · levers replay <repo> <results.json> · levers approve <repo> <lever> <value> · levers route <repo> repairs --cap-usd <n> · levers route <repo> off|status';

// `--share <s>` or `--share=<s>` from the arguments after the choice. -> { share, ok }
function shareArg(extra) {
  if (!extra.length) return { share: null, ok: true };
  if (extra.length === 1 && extra[0].startsWith('--share=')) return { share: parseShare(extra[0].slice(8)), ok: true };
  if (extra.length === 2 && extra[0] === '--share') return { share: parseShare(extra[1]), ok: true };
  return { share: null, ok: false };
}

const usage = () => { console.error(USAGE); process.exit(2); };
// What each subcommand runs, given its repo, lever, choice and any arguments after them. -> { text }
export const SUBCOMMANDS = {
  decide(repo, lever, choice, extra) {
    const { share, ok } = shareArg(extra);
    if (!ok || !choice) usage();
    return decide({ repo, lever, choice, share });
  },
  clear(repo, lever, choice, extra) {
    if (extra.length || !choice) usage();
    return clear({ repo, lever, arm: choice });
  },
  undo(repo, lever, choice, extra) {
    if (extra.length || choice != null) usage();
    return undo({ repo, lever });
  },
  replay(repo, file, choice, extra) {
    if (extra.length || choice != null) usage();
    return replay({ repo, file });
  },
  approve(repo, lever, choice, extra) {
    if (extra.length || !choice) usage();
    return approve({ repo, lever, value: choice });
  },
  route(repo, what, flag, extra) {
    const change = ['off', 'status'].includes(what);
    if (change ? flag != null : flag !== '--cap-usd' || extra.length !== 1 || !(Number(extra[0]) > 0)) usage();
    return route({ repo, what, capUsd: change ? null : Number(extra[0]) });
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, repo, lever, choice, ...extra] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || !repo || !lever) usage();
  try {
    const r = SUBCOMMANDS[cmd](repo, lever, choice, extra);
    console.log(r.text);
  } catch (e) {
    console.error(e.message);
    process.exit(e instanceof LeversRefusal ? 2 : 1);
  }
}
