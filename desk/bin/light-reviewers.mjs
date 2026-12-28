// The finder-model lever's sonnet-light value: of desk-review's reviewers, it moves only simplicity and
// tests, to Sonnet. Every other reviewer and the refuters keep their model.
//
// A reviewer moves only once its replay on Opus and Sonnet (finder-eval.mjs --compare-models) passed and
// Ben approved it, both in the repo's lever log:
//   replay    one reviewer's result, with the version of its instructions, its effort and its refuter
//             (levers replay <repo> <results.json>); its latest is the one that counts
//   approval  Ben's, of the replays passed by then (levers approve <repo> finder-model sonnet-light); a
//             replay recorded later needs his approval again
// In a review round it moves only while its instructions, its effort and the round's refuter are the replay's.
// On BOTH_RATE of rounds it runs on both models, as `<role>-opus` and `<role>-sonnet`, and both runs' findings
// count (verdict.mjs). A P0 or P1 only the Opus run confirms ends the trial: the pass reverts the lever
// (levers-trips.mjs `sonnet-miss`), and every later round, of tickets already on it too, runs on the usual
// models until Ben approves again. It neither starts nor runs a round beside another live review trial
// (lever-registry.mjs `review`).
//
//   import { lightWhy, lightRound, lightLines, replayEvents, LIGHT_SEATS } from './light-reviewers.mjs'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { leverStates, leverValue, repoSlug, stateDir } from './desk-env.mjs';
import { LIGHT_VALUE, SONNET_MISS, repoValues, trialArms } from './lever-registry.mjs';
import { shadowSampled } from './rereview-seats.mjs';

export const LEVER = 'finder-model';
// Each reviewer's role in a review, and the finder eval seat that replays it.
export const LIGHT_SEATS = Object.freeze({ simplicity: 'simplicity', tests: 'mira-playwright-expert' });
const ROLES = Object.freeze(Object.keys(LIGHT_SEATS));
// The share of rounds that run them on both models.
export const BOTH_RATE = 0.2;
// A worker log quiet for longer than this was harvested, so its rounds are in the findings files.
const LIVE_LOG_MS = 24 * 3_600_000;

const isLight = (e) => e.lever === LEVER && e.value === LIGHT_VALUE;
const list = (xs) => (xs.length ? xs.join(' ') : 'none');

// What the lever log `events` (oldest first) says of each reviewer: its latest replay where that passed and
// Ben approved it since, else why it may not run on Sonnet. `why` is why none may, or null.
//   -> { why, approval: event | null, reviewers: { <role>: { replay } | { why } } }
export function lightRecord(events) {
  const last = (is) => events.findLastIndex(is);
  const approvedAt = last((e) => e.kind === 'approval' && isLight(e));
  const missedAt = last((e) => e.kind === 'trip' && e.lever === LEVER && e.trip === SONNET_MISS.id);
  const reviewers = Object.fromEntries(ROLES.map((role) => {
    const at = last((e) => e.kind === 'replay' && isLight(e) && e.reviewer === role);
    if (at < 0) return [role, { why: 'no replay is recorded' }];
    if (!events[at].passed) return [role, { why: 'its last replay did not pass' }];
    if (approvedAt < 0) return [role, { why: 'Ben has not approved it' }];
    if (at > approvedAt) return [role, { why: 'its replay was recorded after Ben\'s approval, so it needs his approval again' }];
    if (missedAt > approvedAt) return [role, { why: `a Sonnet run missed a bug on ${events[missedAt].ticket}, and Ben has not approved it again since` }];
    return [role, { replay: events[at] }];
  }));
  const refused = Object.values(reviewers).every((r) => r.why);
  return { why: refused ? ROLES.map((role) => `${role}: ${reviewers[role].why}`).join('; ') : null, approval: events[approvedAt] ?? null, reviewers };
}

const besideWhy = (others) => (others.length ? `the ${others.join(' and ')} trial is live, and only one review trial runs at a time` : null);

// Why the lever may not draw or run sonnet-light in a repo, or null: `others` names its other live review
// trials (levers-auto.mjs reviewTrials).
export const lightWhy = (events, others = []) => {
  const why = [lightRecord(events).why, besideWhy(others)].filter(Boolean).join('; ');
  return why ? `${LIGHT_VALUE} is refused (${why})` : null;
};

// Why `lever` may not be set to `value` by hand, or null (levers.mjs decide, lever-changes.mjs overrideEvent):
// only a trial's tickets are read for a miss, so sonnet-light set outside one would not end on it.
export const byHandWhy = (lever, value) => (lever === LEVER && value === LIGHT_VALUE
  ? `${LIGHT_VALUE} runs only as a trial, which one missed bug ends: name trial:${LEVER}=${LIGHT_VALUE} in the Phase 0 levers row` : null);

// Which reviewers of `panel` a round runs on Sonnet, on both models or on their usual one. `live` is the
// round's own { instructions: { <role>: version }, effort, refuter }, the refuter a Claude model family or
// another vendor's name, and `missed` a miss recorded since Ben's approval and not yet in the lever log.
//   -> { sonnet: [role], both: [role], usual: [{ role, why }] }
export function lightRound({ events, others = [], panel, key, live, missed = null }) {
  const { reviewers } = lightRecord(events);
  const stop = besideWhy(others) ?? (missed ? `a Sonnet run missed a bug on ${missed}` : null);
  const mismatch = (replay, role) => [
    ['instructions', live.instructions?.[role], replay.instructions, live.instructions?.[role] === replay.instructions],
    ['effort', live.effort, replay.effort, live.effort === replay.effort],
    ['refuter', live.refuter, replay.refuter, !!live.refuter && replay.refuter.split(', ').every((m) => m.toLowerCase().includes(live.refuter))],
  ].filter(([, , , same]) => !same).map(([what, here, there]) => `${what} here ${here ?? 'unknown'}, ${there} in its replay`).join('; ');
  const moved = [], usual = [];
  for (const role of ROLES.filter((r) => panel.includes(r))) {
    const why = reviewers[role].why ?? stop ?? mismatch(reviewers[role].replay, role);
    if (why) usual.push({ role, why }); else moved.push(role);
  }
  const both = moved.length > 0 && shadowSampled(`${key}:light`, BOTH_RATE);
  return { sonnet: both ? [] : moved, both: both ? moved : [], usual };
}

// What `desk-env light-seats` prints for a round: the ticket's value, then each reviewer's model, and last
// the JSON the results file's `light` takes, where any moved.
export function lightLines({ sonnet, both, usual }) {
  const moved = [...sonnet, ...both];
  return [`value: ${LIGHT_VALUE}`, `sonnet: ${list(sonnet)}`, `both: ${list(both)}`,
    `usual: ${usual.length ? usual.map((u) => `${u.role} (${u.why})`).join(', ') : 'none'}`,
    ...(moved.length ? [`light: ${JSON.stringify({ seats: moved, both: both.length > 0 })}`] : [])];
}

// The lever log events a finder eval's `--compare-models` results.json gives, one a reviewer it judged.
// Throws, naming what is wrong, on any other file.
export function replayEvents(data, { file, actor }) {
  const models = data?.compare === '--compare-models' && Array.isArray(data.models) ? data.models : [];
  const found = ROLES.flatMap((role) => models.filter((m) => m?.seat === LIGHT_SEATS[role]).map((m) => ({ role, m })));
  if (!found.length) throw new Error(`${file} holds no --compare-models result for ${ROLES.join(' or ')}`);
  return found.map(({ role, m }) => {
    for (const k of ['version', 'effort', 'refuter']) if (typeof m[k] !== 'string' || !m[k]) throw new Error(`${file} does not say the ${k} ${role} was replayed with`);
    const passed = m.passed === true;
    return { kind: 'replay', lever: LEVER, value: LIGHT_VALUE, actor, reason_code: 'replay_recorded', reviewer: role, passed,
      instructions: m.version, effort: m.effort, refuter: m.refuter, models: { opus: m.opus?.ran ?? null, sonnet: m.sonnet?.ran ?? null }, evidence_file: file,
      reason: `${role} ${passed ? 'passed' : 'did not pass'} its replay on Opus and Sonnet: ${m.judged} finished pairs in which Opus confirmed a known bug, ${m.missed?.length ?? 0} missed by Sonnet alone${passed ? '' : ` (${(m.why ?? []).join('; ')})`}` };
  });
}

// The ticket of a miss a review recorded since `since` (ms) that the pass may not have put in the lever log
// yet, or null: from the findings files of every batch of repo `slug`, and from the worker logs still being
// written, since a running worker's rounds are harvested only once it ends.
async function missSince(slug, since) {
  const [{ reviewRounds, readJsonl }, { listBatches }] = await Promise.all([import('./findings.mjs'), import('./batches.mjs')]);
  const states = [...new Set([stateDir(), ...listBatches(slug).map((b) => b.state)])];
  const files = (dir, end) => states.flatMap((state) => { try { return readdirSync(join(state, dir)).filter((n) => n.endsWith(end)).map((n) => [n.slice(0, -end.length), join(state, dir, n)]); } catch { return []; } });
  const isMiss = (at) => (l) => l?.light?.misses?.length > 0 && Date.parse(l.fingerprint?.started ?? l.at ?? at) > since;
  for (const [key, file] of files('workers', '.findings.jsonl')) if (readJsonl(file).some(isMiss())) return key;
  for (const [key, file] of files('logs', '.log')) {
    const { mtimeMs } = statSync(file);
    if (!(mtimeMs > Math.max(since, Date.now() - LIVE_LOG_MS))) continue;
    const text = readFileSync(file, 'utf8');
    if (text.includes('misses') && reviewRounds(text).lines.some(isMiss(new Date(mtimeMs).toISOString()))) return key;
  }
  return null;
}

// What a review of `ticket` runs its reviewers with now: the version of each one's instructions and the
// refuter's model as the worker's own agents give them, and the effort its session was started at.
async function liveSetup({ state, ticket, refuter }) {
  const [{ seatVersion, REFUTER }, { buildAgents }, { readJsonl, runsPath }] = await Promise.all([import('./finder-eval.mjs'), import('./worker-agents.mjs'), import('./findings.mjs')]);
  const { agents } = buildAgents({ home: process.env.HOME || homedir(), wt: process.cwd() });
  const version = (seat) => { try { return seatVersion(seat, agents); } catch { return null; } };
  const start = existsSync(runsPath(state, ticket)) ? readJsonl(runsPath(state, ticket)).findLast((r) => r.session && r.effort) : null;
  return { instructions: Object.fromEntries(ROLES.map((r) => [r, version(LIGHT_SEATS[r])])), effort: start?.effort ?? null,
    refuter: refuter === 'claude' ? agents[REFUTER]?.model ?? null : refuter };
}

// `desk-env light-seats`: the lines for this worker's round. A value other than sonnet-light moves no
// reviewer here, and anything that cannot be read leaves every reviewer on its usual model.
export async function lightSeats({ ticket, round, panel, key, refuter }) {
  const value = leverValue(LEVER);
  if (value !== LIGHT_VALUE) return [`value: ${value ?? 'none'} (no reviewer moves by it here)`];
  try {
    const [{ read }, { reviewTrials }] = await Promise.all([import('./lever-log.mjs'), import('./levers-auto.mjs')]);
    const slug = repoSlug(), state = stateDir();
    const { events, bad } = read(slug);
    if (bad.length) throw new Error(`line ${bad[0].line} of the repo's lever log does not parse`);
    // The repo's row, not the pin this worker carries.
    const row = leverStates({});
    const others = reviewTrials({ slug, events, values: repoValues(), ...trialArms(row) });
    const { approval, why } = lightRecord(events);
    const [live, missed] = why ? [{}, null] : await Promise.all([liveSetup({ state, ticket, refuter }), missSince(slug, Date.parse(approval.at))]);
    return lightLines(lightRound({ events, others, panel, key: `${key}:${round}`, live, missed }));
  } catch (e) {
    return lightLines({ sonnet: [], both: [], usual: ROLES.filter((r) => panel.includes(r)).map((role) => ({ role, why: `the lever could not be read: ${e.message}` })) });
  }
}
