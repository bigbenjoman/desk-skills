// suite: the measured chance that a route passes Desk's gate
// layer: L2
// covers: desk/bin/model-router-chance.mjs desk/bin/model-router-evidence.mjs desk/bin/model-router-classify.mjs
// Synthetic state directories: launch evidence written through launchAttempt, start records, stop rows and
// worker logs with and without an init event, read back with a merge log's events.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, chanceOf, chanceReport, chanceSettings, finishedTickets, renderReport, storedScores } from '../desk/bin/model-router-chance.mjs';
import { importBenchmarks } from '../desk/bin/models-benchmarks.mjs';
import { authorise } from '../desk/bin/model-router-classify.mjs';
import { launchAttempt, stopCause } from '../desk/bin/model-router-evidence.mjs';
import { loadPolicy } from '../desk/bin/model-router.mjs';
import { stopRowOf } from '../desk/bin/stop-row.mjs';
import { scratch } from './scratch.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };

const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
const ROUTE = `claude/${OPUS}@claude-code:high`;
const KEY = { route: ROUTE, kind: 'story', difficulty: 'M' };
const REPO = { repo: 'acme__app', ghRepo: 'acme/app' };
const NOW = Date.parse('2026-12-20T00:00:00.000Z');
const HOUR = 3_600_000;
const iso = (n) => new Date(n).toISOString();
const daysAgo = (n) => NOW - n * 24 * HOUR;

// A batch's state folder and the merges its tickets made.
function batch() {
  const S = scratch('mrc-');
  for (const d of ['triage', 'workers', 'logs']) mkdirSync(join(S, d), { recursive: true });
  return { S, merges: [], q: { tickets: {} }, pr: 100 };
}
const put = (file, row) => appendFileSync(file, `${JSON.stringify(row)}\n`);
// One ticket whose attempts started an hour apart from `start`, merged an hour after the last unless `merged` is
// false (its PR then closed unmerged) or null (still open).
//   each attempt: { kind, path, model (its init event's, null for none), effort, outcome (one that never
//   started), stop (its stop row's fields, null for no row), fix (the kind of fix try it is), runner }
function ticket(b, key, attempts, { start = daysAgo(10), merged = true, size = 'M', type = 'Story' } = {}) {
  writeFileSync(join(b.S, 'triage', `${key}.json`), JSON.stringify({ ticket: key, type, size, files_in_scope: ['a.mjs'], existing_coverage: [], unknowns: [], inputs_hash: 'abcdef0123456789' }));
  attempts.forEach(({ kind = 'fresh', path = 'main', model = OPUS, effort = 'high', outcome = 'spawned', stop = {}, fix = 'checks', runner = 'claude' }, i) => {
    const at = start + i * HOUR;
    const session = outcome === 'spawned' ? `${key}-s${i}` : null;
    const a = launchAttempt(b.S, { key, fix: kind === 'fix' ? { kind: fix } : null }, { kind, path, configured: 'opus', drawn: 'opus', now: () => at });
    a.end(outcome, { preflight: 'opus', session });
    if (!session) return;
    put(join(b.S, 'workers', `${key}.runs.jsonl`), { at: iso(at), ticket: key, session, attempt: a.attempt, runner, stage: '0', model: 'opus', effort, desk_commit: 'x' });
    if (model) put(join(b.S, 'logs', `${key}.log`), { type: 'system', subtype: 'init', session_id: session, model });
    if (stop) put(join(b.S, 'workers', `${key}.stops.jsonl`), { session, class: 'done', reaped: false, host_action: 'record-done', at: iso(at + HOUR / 2), ...stop });
  });
  const pr = b.pr++;
  const end = start + attempts.length * HOUR;
  b.q.tickets[key] = { key, state: 'done', result: { pr }, ...(merged === false ? { pr_status: { pr, state: 'CLOSED' } } : {}) };
  if (merged) b.merges.push({ at: iso(end), repo: 'acme/app', pr: String(pr), sha: 'b'.repeat(40), by: 'merger', event: 'merged', ticket: key });
}
const read = (b) => finishedTickets(b.S, { ...REPO, q: b.q, entries: [], merges: b.merges });
const ask = (b, over = {}, opts = {}) => chanceOf(read(b), { ...KEY, ...over }, { now: NOW, ...opts });
const small = { min_tickets: 1, window_days: 90 };
const LIMIT = { class: 'failed', host_action: 'resume-usage' };
const HANDOFF = { class: 'handoff', host_action: 'start-stage-4b' };
const later = (o) => ({ kind: 'resumed', path: 'handoff', ...o });

// ---- no history ------------------------------------------------------------------------------------
{
  const empty = { status: 'unknown', chance: null, tickets: 0, accepted: 0, minimum: 20, from: null, to: null, stopped: {}, public_score: null };
  t('AC2 an empty history is unknown with a count of none', ask(batch()), { ...KEY, ...empty });
  t('AC2 so is a state folder that does not exist', finishedTickets(join(scratch('mrc-none-'), 'absent'), { ...REPO, q: { tickets: {} }, entries: [], merges: [] }), []);
}

// ---- AC1 and AC2: enough tickets, and one too few ---------------------------------------------------
{
  const b = batch();
  for (let i = 0; i < 19; i++) ticket(b, `MC-${i}`, i < 4 ? [{}, { kind: 'fix' }] : [{}], { start: daysAgo(40 - i) });
  const few = ask(b, {}, { score: { value: 71.5, source: 'Example Bench', date: '2026-12-01' } });
  t('AC2 one below the minimum is unknown, with the count so far, and the public score does not stand in',
    [few.status, few.chance, few.tickets, few.minimum], ['unknown', null, 19, 20]);
  ticket(b, 'MC-19', [{}], { start: daysAgo(5) });
  // Other groups, an unfinished ticket and one finished before the window do not count.
  ticket(b, 'MC-30', [{}], { size: 'S' });
  ticket(b, 'MC-31', [{}], { type: 'Bug' });
  ticket(b, 'MC-32', [{ model: SONNET }]);
  ticket(b, 'MC-33', [{ effort: 'low' }]);
  ticket(b, 'MC-34', [{}], { merged: null });
  ticket(b, 'MC-35', [{}], { start: daysAgo(91) });
  const got = ask(b);
  t('AC1 at the minimum it is the share accepted first time, with the count and the dates',
    got, { ...KEY, status: 'measured', chance: 0.8, tickets: 20, accepted: 16, minimum: 20, from: iso(daysAgo(40) + 2 * HOUR), to: iso(daysAgo(5) + HOUR), stopped: {}, public_score: null });
  const r = chanceReport(read(b), { now: NOW });
  t('AC1 each route, kind and difficulty is its own chance', r.chances.map((c) => [c.route, c.kind, c.difficulty, c.tickets]),
    [[ROUTE, 'bug', 'M', 1], [ROUTE, 'story', 'M', 20], [ROUTE, 'story', 'S', 1], [`claude/${OPUS}@claude-code:low`, 'story', 'M', 1], [`claude/${SONNET}@claude-code:high`, 'story', 'M', 1]]);

  // ---- AC5: the public score beside it ----
  const score = { value: 71.5, source: 'Example Bench', date: '2026-12-01' };
  const scored = ask(b, {}, { score });
  t('AC5 a public score appears with its source and date', scored.public_score, score);
  t('AC5 and changes nothing else', { ...scored, public_score: null }, got);
  t('AC5 a score with no source or date is not recorded', [{ value: 1 }, { ...score, source: '' }, { ...score, date: 'soon' }, { ...score, value: '71' }].map((s) => ask(b, {}, { score: s }).public_score), [null, null, null, null]);
  const text = renderReport(chanceReport(read(b), { now: NOW, scores: { [OPUS]: score } })).join('\n');
  t('AC5 the report prints it apart from the chance, and says where one is not recorded',
    [/story, size M: 80%, 16 of 20 tickets/.test(text), /not used in the chance: 71\.5 \(Example Bench, 2026-12-01\)/.test(text), /not used in the chance: not recorded/.test(text)], [true, true, true]);
}

// ---- a Token Pass ticket, whose model is named with its maker ---------------------------------------
{
  const b = batch(), runner = 'vercel-token-pass', full = `${runner}/zai/glm-5.3`, route = `${full}@claude-code:high`;
  ticket(b, 'TP-1', [{ runner, model: full }]);
  ticket(b, 'TP-2', [{ runner, model: 'zai/glm-5.3' }, { kind: 'fix', runner, model: 'zai/glm-5.3' }]);
  ticket(b, 'TP-3', [{ model: 'zai/glm-5.3' }]);
  const score = { value: 55, source: 'Example Bench', date: '2026-12-01' };
  const r = chanceReport(read(b), { settings: small, now: NOW, scores: { 'zai/glm-5.3': score } });
  t('its finished tickets are counted on its route, by the full model id or without the provider, with its public score',
    r.chances.map((c) => [c.route, c.tickets, c.accepted, c.chance, c.public_score]), [[route, 2, 1, 0.5, score]]);
  t('and such a model on a Claude start is still not confirmed', r.left_out, { model_unconfirmed: 1 });
}

// ---- AC5: the score the Models snapshot holds ------------------------------------------------------
{
  const usage = scratch('mrc-models-');
  const figure = (value) => [{ metric: 'coding_index', value, unit: 'points' }];
  const scored = (release, effort, value, basis = 'independent') => ({ publisher: 'anthropic', release, basis, version: '4.1', harness: 'bench-agent', harness_version: '2.0', effort, figures: figure(value) });
  const take = (results, as_of, until = null) => importBenchmarks('owner-1', JSON.stringify({ v: 1, source: { url: 'https://bench.example.test/coding', licence: 'Example terms 1', attribution: 'Example Bench', rights_until: until },
    as_of: iso(as_of), models: [OPUS, SONNET].map((release) => ({ publisher: 'anthropic', release, lifecycle: 'active', weights: 'closed', licence: null })), results }), { usage, now: NOW - HOUR }).status;
  t('the scores are imported', [take([scored(OPUS, 'high', 60), scored(OPUS, 'medium', 50), scored(SONNET, 'high', 40, 'estimate')], daysAgo(9)), take([scored(OPUS, 'low', 45)], daysAgo(3)), take([scored(SONNET, 'low', 30)], daysAgo(2), iso(NOW - HOUR / 2))], ['published', 'published', 'published']);
  const stored = storedScores('owner-1', { usage, now: NOW });
  t('AC5 a route has its model\'s score at its own effort, with its source and date', stored({ model: OPUS, effort: 'high' }), { value: 60, source: 'Example Bench', date: iso(daysAgo(9)), effort: 'high' });
  t('AC5 one with no score at its effort has the newest at another, which it names', stored({ model: OPUS, effort: 'default' }), { value: 45, source: 'Example Bench', date: iso(daysAgo(3)), effort: 'low' });
  t('AC5 an estimate, a score whose rights ended, a model not held and no owner are not recorded', [stored({ model: SONNET, effort: 'high' }), stored({ model: 'claude-other', effort: 'high' }), storedScores(null)({ model: OPUS, effort: 'high' })], [null, null, null]);
  const b = batch();
  ticket(b, 'MS-1', [{}]);
  const own = { value: 71.5, source: 'By hand', date: '2026-12-01' };
  const [plainly, held, named] = [{}, { stored }, { stored, scores: { [OPUS]: own } }].map((o) => chanceReport(read(b), { settings: small, now: NOW, ...o }));
  t('AC5 the report sets it beside the chance, which it does not change, and a score given by hand comes first', [held.chances[0].public_score.value, named.chances[0].public_score, { ...held.chances[0], public_score: null }], [60, own, plainly.chances[0]]);
  t('AC5 and prints the effort it was measured at', renderReport(held).at(-1), `  public coding score, not used in the chance: 60 (Example Bench, ${iso(daysAgo(9))}, at high effort)`);
}

// ---- AC3: attempts stopped by something else --------------------------------------------------------
{
  const b = batch();
  ticket(b, 'ST-1', [{ outcome: 'usage_limit' }, { outcome: 'usage_limit' }, { stop: LIMIT }, { kind: 'restarted' }]);
  ticket(b, 'ST-2', [{ stop: { class: 'killed', host_action: 'requeue' } }, {}]);
  ticket(b, 'ST-3', [{ stop: HANDOFF }, later({ stop: { class: 'handoff', host_action: 'resume-reboot' } }), { kind: 'restarted' }]);
  const got = ask(b, {}, { settings: small });
  t('AC3 attempts stopped by a limit, an outage or the machine are left out and counted by cause',
    [got.tickets, got.accepted, got.stopped], [3, 3, { usage_limit: 3, died: 1, machine: 1 }]);
  ticket(b, 'ST-4', [{ stop: LIMIT }], { merged: false });
  ticket(b, 'ST-5', [{ stop: LIMIT }, { kind: 'fix' }]);
  const r = chanceReport(read(b), { settings: small, now: NOW });
  t('AC3 a ticket with no first attempt that ran to its own end is no evidence, a fix try after it included', [r.chances[0].tickets, r.left_out, r.stopped.usage_limit], [3, { no_first_attempt: 2 }, 5]);
  t('AC3 what each stop row says cut the session short', [
    LIMIT, { class: 'killed', reaped: true, host_action: 'resume-maintenance' }, { class: 'killed', reaped: false, host_action: 'resume-pending' },
    { class: 'failed', host_action: 'start-stage-7', cause: 'outage' }, { class: 'failed', host_action: 'start-stage-7' }, { class: 'failed', host_action: 'requeue' },
    { class: 'handoff', host_action: 'resume-maintenance', cause: 'died' }, { class: 'killed', reaped: true, host_action: 'park' }, { class: 'failed', host_action: 'mark-failed' },
    { class: 'parked', host_action: 'requeue' }, { class: 'failed', host_action: 'resume-budget' }, { class: 'done', host_action: 'record-done' },
  ].map(stopCause), ['usage_limit', 'machine', 'died', 'outage', null, null, 'machine', null, null, null, null, null]);
  // Rows as their stoppers write them, whose class and action alone do not say what cut the session short.
  const at = iso(daysAgo(10) + HOUR / 2);
  const moved = (over) => stopRowOf({ actions: [{ type: 'kill', cause: 'usage_limit' }], after: { state: 'triaged' }, at, ...over });
  const full = stopRowOf({ actions: [{ type: 'park', cause: 'machine' }], markers: { park: 'x' }, after: { state: 'parked', park: {} }, at });
  const m = batch();
  ticket(m, 'ST-7', [{ stop: moved() }, { kind: 'restarted' }]);
  ticket(m, 'ST-8', [{ stop: moved({ handoffWritten: true }) }, later()]);
  ticket(m, 'ST-9', [{ stop: full }, { kind: 'restarted' }]);
  const cuts = ask(m, {}, { settings: small });
  t('AC3 so are one moved off its login at a limit, with a handoff or without, and one the computer could not run commands for',
    [cuts.tickets, cuts.accepted, cuts.stopped], [3, 3, { usage_limit: 2, machine: 1 }]);
  // One that wrote its handoff briefing and then died, waiting to resume or refused one, and one whose start was refused.
  const g = batch();
  const row = (o) => stopRowOf({ at, ...o });
  ticket(g, 'ST-10', [{ stop: row({ handoffWritten: true, actions: [{ type: 'set' }], after: { state: 'triaged', resume: 'pending' } }) }, { kind: 'restarted' }]);
  ticket(g, 'ST-11', [{ stop: row({ handoffWritten: true, actions: [{ type: 'park', killed: true }], after: { state: 'parked', park: {} } }) }, { kind: 'restarted' }]);
  ticket(g, 'ST-12', [{ stop: row({ actions: [{ type: 'set', cause: 'outage' }], after: { state: 'triaged' } }) }, {}]);
  const died = ask(g, {}, { settings: small });
  t('AC3 so are one that died after writing its handoff and one whose start was refused', [died.tickets, died.accepted, died.stopped], [3, 3, { died: 2, outage: 1 }]);
  // A session resumed after its limit, whose last row is its own end, was not cut short.
  const c = batch();
  ticket(c, 'ST-6', [{ stop: LIMIT }]);
  put(join(c.S, 'workers', 'ST-6.stops.jsonl'), { session: 'ST-6-s0', class: 'done', reaped: false, host_action: 'record-done', at: iso(daysAgo(10) + 0.75 * HOUR) });
  const back = ask(c, {}, { settings: small });
  t('AC3 a session that carried on after its limit and finished counts as its attempt', [back.tickets, back.accepted, back.stopped], [1, 1, {}]);
}

// ---- AC4: several attempts, one ticket --------------------------------------------------------------
{
  const b = batch();
  ticket(b, 'TR-1', [{}, { kind: 'fix' }, { kind: 'fix' }]);
  t('AC4 a ticket that took three attempts counts once, not accepted first time', [ask(b, {}, { settings: small }).tickets, ask(b, {}, { settings: small }).chance], [1, 0]);
  ticket(b, 'TR-2', [{}, { kind: 'restarted' }]);
  ticket(b, 'TR-3', [{}], { merged: false });
  t('AC4 nor is one restarted, or one whose PR closed unmerged', [ask(b, {}, { settings: small }).tickets, ask(b, {}, { settings: small }).accepted], [3, 0]);
  ticket(b, 'TR-4', [{ stop: HANDOFF }, later({ stop: { class: 'parked', host_action: 'park' } }), later()]);
  t('AC4 the fresh sessions of its later stages are the same attempt', [ask(b, {}, { settings: small }).tickets, ask(b, {}, { settings: small }).accepted], [4, 1]);
  // Work after the merge is not another try at it.
  ticket(b, 'TR-5', [{}, { kind: 'fix' }]);
  b.merges.find((m) => m.ticket === 'TR-5').at = iso(daysAgo(10) + 0.75 * HOUR);
  t('AC4 an attempt started after the merge is not one it took', ask(b, {}, { settings: small }).accepted, 2);

  // A later stage started again after its session fell short is another attempt, a cut one between them or not.
  const c = batch();
  const short = [{ class: 'failed', host_action: 'mark-failed' }, { class: 'killed', reaped: true, host_action: 'park' }, {}];
  short.forEach((stop, i) => ticket(c, `TR-1${i}`, [{ stop: HANDOFF }, later({ stop }), later()]));
  ticket(c, 'TR-13', [{ stop: HANDOFF }, later({ stop: short[0] }), later({ stop: LIMIT }), later()]);
  t('AC4 a later stage that failed, stalled or stopped short and was started again was not accepted first time', [ask(c, {}, { settings: small }).tickets, ask(c, {}, { settings: small }).accepted], [4, 0]);

  // One that wrote its handoff briefing and then failed, or hung and was ended, never handed off.
  const f = batch();
  const unsaid = (over) => stopRowOf({ handoffWritten: true, at: iso(daysAgo(10) + HOUR / 2), ...over });
  ticket(f, 'TR-14', [{ stop: unsaid({ actions: [{ type: 'fail' }], after: { state: 'failed' } }) }, { kind: 'restarted' }]);
  ticket(f, 'TR-15', [{ stop: unsaid({ actions: [{ type: 'kill' }], after: { state: 'parked', park: {} } }) }, { kind: 'restarted' }]);
  t('AC4 nor is one whose first session wrote a handoff but failed or hung before saying so', [ask(f, {}, { settings: small }).tickets, ask(f, {}, { settings: small }).accepted], [2, 0]);

  // One that ended short of its PR stage with no marker, and was sent back, fell short itself.
  const n = batch();
  const back = (after) => ({ stop: stopRowOf({ actions: [{ type: 'park' }, { type: 'send-back' }], after: { state: 'triaged', ...after }, at: iso(daysAgo(10) + HOUR / 2) }) });
  ticket(n, 'TR-16', [back({}), { kind: 'restarted' }]);
  ticket(n, 'TR-17', [back({ handoff: 'pending', handoff_stage: '4' }), later()]);
  const sent = ask(n, {}, { settings: small });
  t('AC4 nor is one sent back for stopping short with no marker, which is no outage', [sent.tickets, sent.accepted, sent.stopped], [2, 0, {}]);

  // A try told to change no code sends nothing back; one that follows it still does.
  const d = batch();
  ticket(d, 'TR-20', [{}, { kind: 'fix', fix: 'rereview' }, { kind: 'fix', fix: 'capture', stop: LIMIT }]);
  ticket(d, 'TR-21', [{}, { kind: 'fix', fix: 'rereview' }, { kind: 'fix', fix: 'review' }]);
  const codeless = ask(d, {}, { settings: small });
  t('AC4 a review or screenshot try that changes no code is not another attempt, and a fix after it is', [codeless.tickets, codeless.accepted, codeless.stopped], [2, 1, { usage_limit: 1 }]);

  const e = batch();
  ticket(e, 'TR-30', [{ stop: null }, later()]);
  t('a first attempt whose session left no word of how it ended, with a start after it, is left out', chanceReport(read(e), { settings: small, now: NOW }).left_out, { end_unrecorded: 1 });
}

// ---- AC6: the actual model --------------------------------------------------------------------------
{
  const b = batch();
  ticket(b, 'UM-1', [{ model: null }]);
  ticket(b, 'UM-2', [{ model: null }, { kind: 'restarted' }]);
  ticket(b, 'UM-3', [{ stop: HANDOFF }, later({ model: null })]);
  ticket(b, 'UM-4', [{ stop: HANDOFF }, later({ model: SONNET })]);
  const r = chanceReport(read(b), { settings: small, now: NOW });
  t('AC6 an attempt whose model no init event confirmed is left out, and a later one is not made the first', [r.chances, r.left_out], [[], { model_unconfirmed: 3, several_models: 1 }]);
  ticket(b, 'UM-5', [{}, { kind: 'fix', model: null }]);
  t('AC6 an unconfirmed fix try still means the first attempt was not accepted', [ask(b, {}, { settings: small }).tickets, ask(b, {}, { settings: small }).accepted], [1, 0]);
  // A start with no launch evidence, and a merge the merge log has no line for.
  ticket(b, 'UM-6', [{}]);
  put(join(b.S, 'workers', 'UM-6.runs.jsonl'), { at: iso(daysAgo(11)), ticket: 'UM-6', session: 'before', stage: '0', model: 'opus' });
  ticket(b, 'UM-7', [{}], { merged: null });
  b.q.tickets['UM-7'].merged_at = iso(daysAgo(9));
  t('a ticket whose starts or merge are not fully recorded is left out, saying which', chanceReport(read(b), { settings: small, now: NOW }).left_out,
    { model_unconfirmed: 3, several_models: 1, launch_unrecorded: 1, merge_unrecorded: 1 });
  t('and the report says each reason in words', renderReport(chanceReport(read(b), { settings: small, now: NOW })).filter((l) => /^ {2}left out, \d+: [a-z].+ .+/.test(l) && !l.includes('undefined')).length, 4);
}

{
  // A Codex session logs no init event, and its stop row holds the model its own session log named, or null.
  const b = batch();
  const codex = (model) => [{ runner: 'codex', model: null, stop: { class: 'parked', host_action: 'park', observed: { model, effort: 'high' } } }];
  ticket(b, 'CX-1', codex('gpt-6.1-sol'));
  ticket(b, 'CX-2', codex(null));
  const r = chanceReport(read(b), { settings: small, now: NOW });
  t('DS-1908 a Codex ticket counts for the model its session log named, and one whose log named none is left out',
    [r.chances.map((c) => [c.route, c.chance, c.tickets]), r.left_out], [[['codex/gpt-6.1-sol@codex:high', 1, 1]], { model_unconfirmed: 1 }]);
}

// ---- the settings, and the command ------------------------------------------------------------------
{
  const dir = scratch('mrc-usage-');
  const set = (s) => { writeFileSync(join(dir, 'model-router.json'), typeof s === 'string' ? s : JSON.stringify(s)); return chanceSettings(dir); };
  t('the minimum and window are 20 tickets and 90 days with no settings file', chanceSettings(dir), DEFAULTS);
  t('and with a file that does not set them', set({ shadow: 'off' }), DEFAULTS);
  t('each can be set on its own', set({ chance: { min_tickets: 5 } }), { min_tickets: 5, window_days: 90 });
  t('a chance block leaves the rest of the settings file valid', authorise(dir).skip, 'shadow_off');
  t('a wrong value or an unknown field is refused, never defaulted', [{ min_tickets: 0 }, { window_days: '90' }, { minimum: 5 }, null].map((c) => set({ chance: c }).invalid), ['chance', 'chance', 'chance', 'chance']);

  const b = batch();
  ticket(b, 'CL-1', [{}], { start: Date.now() - 48 * HOUR });
  writeFileSync(join(b.S, 'queue.json'), JSON.stringify(b.q));
  writeFileSync(join(b.S, 'merges.jsonl'), b.merges.map((m) => `${JSON.stringify(m)}\n`).join(''));
  writeFileSync(join(b.S, 'scores.json'), JSON.stringify({ [OPUS]: { value: 71.5, source: 'Example Bench', date: '2026-12-01' } }));
  const env = { ...process.env, DESK_AUTOPILOT_STATE: b.S, DESK_QUEUE: join(b.S, 'queue.json'), DESK_MERGE_LOG: join(b.S, 'merges.jsonl'), DESK_COST_DIR: join(b.S, 'costs'), DESK_USAGE_DIR: dir, DESK_GH_REPO: 'acme/app' };
  const cli = (...args) => spawnSync(process.execPath, [join(BIN, 'model-router-chance.mjs'), ...args], { cwd: b.S, env, encoding: 'utf8' });
  t('the command refuses settings it cannot use', [cli().status, /model-router\.json is not usable: chance/.test(cli().stderr)], [1, true]);
  set({ chance: { min_tickets: 1 } });
  // What a start reads: the queue, the batch's state folder and the usage folder, whose model-router.json holds
  // the recommendation policy.
  const held = () => [b.S, dir].flatMap((root) => readdirSync(root, { recursive: true, withFileTypes: true })
    .map((f) => [join(f.parentPath, f.name), f.isFile() ? readFileSync(join(f.parentPath, f.name), 'utf8') : null])).sort();
  const policy = loadPolicy(dir);
  const before = held();
  const ran = cli('--scores', join(b.S, 'scores.json'), '--json');
  t('the command prints the chances with the score beside them', [ran.status, ran.stderr, JSON.parse(ran.stdout || '{}').chances?.map((c) => [c.route, c.chance, c.public_score?.source])], [0, '', [[ROUTE, 1, 'Example Bench']]]);
  t('AC7 measuring a chance leaves the queue, the batch\'s records and the router settings a start reads as they were', held(), before);
  set({});
  t('AC7 and its settings change nothing in the router\'s policy', loadPolicy(dir), policy);
  t('and refuses an argument it does not know', cli('--score').status, 2);
}

console.log(fails ? `\n${fails} failure(s)` : '\nall ok');
process.exit(fails ? 1 : 0);
