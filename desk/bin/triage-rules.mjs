#!/usr/bin/env node
// The checks intake runs on a triaged ticket that need no model, run before the model reads it: a
// ticket they settle is routed, refused or held with no model call, and one a hard lane rule places
// has its lane set in code. triage.sh runs it first.
//
//   triage-rules.mjs <KEY>
//
// config §3b "Triage rules first" (triage-rules-first) says what it does:
//   off      nothing: triage runs as it did before these rules
//   shadow   the rules are read and recorded beside the model's call (the default): nothing changes
//            what triage does, so the two can be compared before the rules act
//   on       a verdict settles the ticket with no model call (exit 4) in an admission (intake.mjs sets
//            DESK_TRIAGE_ADMISSION=1; a session's plan and an epic's children need a record, so the
//            model triages them), and a hard lane rule sets the lane and skips the lane challenge
//
// For a tracker key with §4 Field defaults set, `desk-jira fill-defaults` first fills each required
// field the ticket has blank (a dry run in shadow, and where §3 jira-edit is not yes). Then the Jira
// facts are read (ticket-facts.mjs --out) into $DESK_STATE/triage/<KEY>.rules.json, with:
//   mode, verdict (route | refuse | hold | null), why, until and base (a hold's blockers, and the base
//   each must land on: intake.mjs holdStill checks that in code), repo (a route's
//   {slug, ghRepo, root}), hard_lane ({lane, why} or null), model_calls 0
// and settles (whether the verdict acts), and one line, "[rules] <KEY> <mode>: <verdict or none>: <why>".
// Exit 4 only when mode is on, a verdict is set and this is an admission; else 0. Facts that could not be read settle nothing: the model triages it.
//
// The rules, in order (rulesVerdict):
//   1. its Repository field names another repo set up for desk: route there (desk-env repoPlacement);
//      a repo no configured repo is, or several are: refuse, saying so. Then its promise finding was
//      raised in another repo (raised-in.mjs): refuse, naming that repo; intake refuses it in every mode
//   2. a blocking lint finding: refuse with its line, less a design finding on a canvas no worker can
//      read (the ticket is admitted parked on it) and the findings /desk-admit fills from triage's
//      record (ticket-fill.mjs fillable): a GitHub issue's or a ticket file's criteria and design, and a
//      Jira ticket's missing "No UI." line and, where §4 Size field is set, its unset Size. Only a
//      by-hand admission fills them (intake.mjs sets DESK_TRIAGE_FILLS): in standing intake and push
//      nothing does, so they refuse there, with no model call. The unblock pass's admission fills a Jira
//      ticket's criteria too (DESK_TRIAGE_FILLS=criteria)
//   3. a Blocks link to a ticket in no batch and not in this call (DESK_TRIAGE_PEERS) that is open, or
//      Done with its code not on the batch's base (intake.mjs landedOn): hold until each lands. A
//      blocker that is the person's step, or whose landing cannot be read, settles nothing. A named base
//      (DESK_TRIAGE_BASE: admit --base's branch, or the base of the batch admit --into names) is the one
//      read. Admitted onto it by --base (DESK_TRIAGE_FREE_ON_BASE), an open blocker (not an epic) whose
//      code git finds on that base with no PR of it left open holds nothing, as intake's holdsFor frees
//      it; one not there holds, and one whose reading fails settles nothing. An epic not Done whose batch
//      recorded its epic PR merged (batches.mjs epicMerged) has landed and holds nothing, as intake's
//      holdStill releases it: an epic is never transitioned, so holding on it would release and hold again
// A ticket labelled as the person's step (labelPark) is admitted parked whatever its lint or links, so
// only rule 1 applies to it.
// The hard lane rules (hardLane): size L or XL, and a pending priority proposal (priority-proposal.mjs),
// which a person settles first, are lane C.
import { existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { labelPark, personStep, lintBlocking, readQueue, sizePark, RULES_EXIT, rulesPath } from './batch-state.mjs';
import { epicMerged as epicMergedOf, listBatches, readAsPass } from './batches.mjs';
import { fillable } from './ticket-fill.mjs';
import { isEpic } from './desk-q-eta.mjs';
import { raisedElsewhere } from './raised-in.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export { RULES_EXIT, rulesPath };
export const MODES = ['off', 'shadow', 'on'];

// config §3b "Triage rules first": off, shadow or on; unset, TODO or anything else is shadow.
export function rulesMode(raw = (() => { try { return E.configValue('triage-rules-first'); } catch { return null; } })()) {
  const v = String(raw ?? '').trim().toLowerCase();
  return MODES.includes(v) ? v : 'shadow';
}


// The blocking lint findings that refuse a ticket before triage (batch-state.mjs lintBlocking), less the
// ones /desk-admit fills from triage's record for a ticket of `kind` (ticket-fill.mjs fillable) where
// this admission is one that fills them (`fills`, a by-hand admission's, 'criteria' the unblock pass's).
function blockingLint(rec, kind, sizeField, fills) {
  return lintBlocking(rec).filter((f) => !(fills && fillable(f, kind, { sizeField, criteria: fills === 'criteria' })));
}

// What the rules settle for the facts `rec` (ticket-facts.mjs's fields), or null for the model to triage:
// {verdict: 'route', why, repo: {slug, ghRepo, root}} | {verdict: 'refuse', why} | {verdict: 'hold', why, until}.
//   placement(repository) -> repoPlacement's answer (null: this repo)
//   slug                  -> this repo's slug, or null to leave the raising repo unchecked
//   landed(key)           -> true, false, or null when it cannot be read (intake.mjs landedOn on the base)
//   peers                 -> the keys of this admission, which it waits for there
//   inBatch(key)          -> whether a live batch holds it, where intake's holds wait for it
//   kind                  -> desk-env ticketKind's kind
//   sizeField             -> §4 Size field's id (desk-env jiraSizeFieldId), or null
//   fills                 -> whether this admission fills what fillable names (a by-hand one, DESK_TRIAGE_FILLS),
//                            'criteria' where a Jira ticket's criteria are among it
//   ontoBase              -> whether this admission is onto a base it names (admit --base,
//                            DESK_TRIAGE_FREE_ON_BASE): an open blocker is freed by `onBase`, as intake.mjs
//                            holdsFor's freeOnBase frees it
//   onBase(key)           -> whether open blocker key's code is on the base with no PR of it left open: true,
//                            false, or null when it cannot be read (intake.mjs blockerTruth)
//   epicMerged(key)       -> whether not-Done blocker key is an epic whose batch recorded its epic PR merged
//                            (batches.mjs epicMerged, the reader intake.mjs holdStill releases a hold by)
//   stepLabels, inputLabels -> config §4 Person-step and Person-input labels
export function rulesVerdict(rec, { placement = () => null, slug = null, landed = () => null, peers = [], inBatch = () => false, kind = 'tracker', sizeField = null, fills = false, ontoBase = false, onBase = () => null, epicMerged = () => false, stepLabels = [], inputLabels = [] } = {}) {
  if (!rec || typeof rec !== 'object') return null;
  const p = rec.repository ? placement(rec.repository) : null;
  if (p?.unknown) {
    const which = p.slugs?.length ? `several are (${p.slugs.join(', ')})` : 'no repo set up for desk on this computer is';
    return { verdict: 'refuse', why: `its Repository field names ${rec.repository}, which ${which}: correct the field, or set that repo up with /desk-setup` };
  }
  if (p) return { verdict: 'route', why: `its Repository field names ${p.ghRepo}`, repo: { slug: p.slug, ghRepo: p.ghRepo, root: p.root ?? null } };
  const away = slug ? raisedElsewhere(rec, slug) : null;
  if (away) return { verdict: 'refuse', why: away };
  if (labelPark(rec, stepLabels, inputLabels)) return null;
  // Unread facts never settle a ticket: the model triages it, and intake asks about what it could not read.
  if (rec.facts_error || rec.lint_error) return null;
  const lint = blockingLint(rec, kind, sizeField, fills);
  if (lint.length) return { verdict: 'refuse', why: lint.map((f) => `lint (blocking): ${f.message}`).join('; ') };
  const until = [];
  for (const b of Array.isArray(rec.blockers) ? rec.blockers : []) {
    if (!b?.key || peers.includes(b.key) || inBatch(b.key)) continue;
    if (b.category !== 'done') {
      // An epic is never transitioned to Done: one whose epic PR merged has landed, as holdStill reads it.
      if (epicMerged(b.key)) continue;
      // The person's step holds as its label or summary says (blockerHold), which the model may read.
      if (personStep(b, null, stepLabels, inputLabels)) return null;
      // Onto a named base, an open blocker whose code is already there holds nothing (holdsFor's
      // freeOnBase, which reads no epic so); one whose reading fails settles nothing.
      if (ontoBase && !isEpic({ name: b.type })) {
        const o = onBase(b.key);
        if (o === null) return null;
        if (o === true) continue;
      }
      until.push(b.key);
      continue;
    }
    const l = landed(b.key);
    if (l === null) return null;
    if (l === false) until.push(b.key);
  }
  if (until.length) {
    return { verdict: 'hold', until, why: `blocked by ${until.join(', ')}, outside any batch, not yet landed: held until ${until.length === 1 ? 'it lands' : 'each lands'}` };
  }
  return null;
}

// The lane a hard rule sets, or null: {lane: 'C', why}.
export function hardLane(rec) {
  const size = String(rec?.size ?? '').toUpperCase();
  if (sizePark(size)) return { lane: 'C', why: `size ${size}: a person agrees a plan or a split before a worker takes it` };
  const pp = rec?.priority_proposal;
  if (pp) return { lane: 'C', why: `a pending priority proposal${pp.to ? ` (to ${pp.to})` : ''} on it, which a person settles before a worker takes it` };
  return null;
}

// Whether a live batch in this repo, standing or named, holds `key`.
function batchHolds() {
  const held = new Set();
  const queues = [E.queueFile()];
  try {
    for (const b of listBatches()) queues.push(b.queue);
  } catch { /* outside a repo: the standing queue only */ }
  for (const q of new Set(queues.map((x) => resolvePath(x)))) {
    try { if (existsSync(q)) for (const k of Object.keys(readQueue(q).tickets ?? {})) held.add(k); } catch { /* unreadable: holds nothing known */ }
  }
  return (k) => held.has(k);
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();

if (isMain) {
  const key = process.argv[2];
  const mode = rulesMode();
  if (mode === 'off') process.exit(0);
  const kind = E.ticketKind(key);
  if (!kind.ok) { console.error(kind.error); process.exit(2); }
  const state = E.stateDir();
  mkdirSync(join(state, 'triage'), { recursive: true });
  const out = rulesPath(state, key);
  const notes = [];
  // §4 Field defaults, filled before anything reads the ticket: a dry run unless the rules act and
  // §3 jira-edit lets the write go.
  if (kind.kind === 'tracker' && (E.configValues('jira-field-defaults') ?? []).length) {
    const write = mode === 'on' && E.permission('jira-edit') === 'yes';
    const f = spawnSync('desk-jira', ['fill-defaults', key, ...(write ? [] : ['--dry-run'])], { encoding: 'utf8', env: process.env });
    const said = `${f.stdout ?? ''}`.trim();
    if (f.status === 0) { if (said) console.log(said.split('\n').map((l) => `[rules] ${key} ${l}`).join('\n')); }
    else notes.push(`field defaults not filled: ${String(f.stderr ?? '').trim().split('\n').pop() || `exit ${f.status}`}`);
    if (f.status === 0 && !write && /^would fill/m.test(said)) notes.push(`field defaults not written (${mode === 'on' ? `config §3 ${E.permissionKey('jira-edit')} is "${E.permission('jira-edit')}"` : 'shadow'})`);
  }
  writeFileSync(out, `${JSON.stringify({ ticket: key }, null, 2)}\n`);
  const facts = spawnSync(process.execPath, [join(HERE, 'ticket-facts.mjs'), key, '--out', out], { encoding: 'utf8', env: process.env, maxBuffer: 64 << 20 });
  if (facts.status !== 0) {
    console.error(`[rules] ${key} ${mode}: none: its facts could not be read (${String(facts.stderr ?? '').trim().split('\n').pop()}): the model triages it`);
    process.exit(0);
  }
  const rec = JSON.parse(readFileSync(out, 'utf8'));
  // The base a blocker must land on: the one intake names (DESK_TRIAGE_BASE: admit --base's branch, or the
  // base of the batch admit --into names), else the standing queue's, else the default branch.
  const ontoBase = String(process.env.DESK_TRIAGE_BASE ?? '').trim();
  const freeOnBase = !!ontoBase && process.env.DESK_TRIAGE_FREE_ON_BASE === '1';
  let base = E.configValue('default-branch') || 'main';
  if (ontoBase) base = ontoBase;
  else try { const q = readQueue(E.queueFile()); base = q?.base ?? base; } catch { /* no queue: the default branch */ }
  const { landedOn, blockerTruth, readThrough } = await import('./intake.mjs');
  readThrough(await readAsPass());
  const peers = String(process.env.DESK_TRIAGE_PEERS ?? '').split(',').map((s) => s.trim()).filter((s) => s && s !== key);
  const v = rulesVerdict(rec, {
    placement: (r) => E.repoPlacement(r),
    slug: rec.raised_in ? E.slugOf(E.ghRepo()) : null,
    landed: (k) => landedOn(k, base),
    peers,
    inBatch: batchHolds(),
    kind: kind.kind,
    sizeField: E.jiraSizeFieldId(),
    fills: process.env.DESK_TRIAGE_FILLS === 'criteria' ? 'criteria' : process.env.DESK_TRIAGE_FILLS === '1',
    ontoBase: freeOnBase,
    onBase: (k) => { const t = blockerTruth(k, base); return t.onBase === null ? null : t.onBase === true && !t.open.length; },
    epicMerged: (k) => epicMergedOf(k),
    stepLabels: E.personStepLabels(),
    inputLabels: E.personInputLabels(),
  });
  const lane = hardLane(rec);
  // Only an admission acts on a verdict (intake.mjs sets DESK_TRIAGE_ADMISSION): a session planning a
  // batch, and an epic's children, need the model's record whatever the rules say.
  const settles = mode === 'on' && !!v && process.env.DESK_TRIAGE_ADMISSION === '1';
  const record = { ...rec, ticket: key, mode, verdict: v?.verdict ?? null, why: v?.why ?? null, ...(v?.until ? { until: v.until, base } : {}), ...(v?.repo ? { repo: v.repo } : {}),
    settles, hard_lane: lane, model_calls: 0, ...(notes.length ? { notes } : {}) };
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  for (const n of notes) console.log(`[rules] ${key} ${n}`);
  console.log(`[rules] ${key} ${mode}: ${v ? `${v.verdict}: ${v.why}${mode === 'on' && !settles ? ' (not an admission: the model triages it)' : ''}` : 'none: the model triages it'}${lane ? `; lane ${lane.lane} by rule: ${lane.why}` : ''}`);
  process.exit(settles ? RULES_EXIT : 0);
}
