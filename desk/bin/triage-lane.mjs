// Triage's lane call, the one that writes a ticket's triage record. It runs on the route's own model unless
// the `triage-model` lever (lever-registry.mjs) is set by hand to another in this repo, which only a Claude
// route takes. Then that model writes the record, and one ticket in five (compares) is also given to the
// route's own model. Where that model gives no valid record, or the two lanes differ, the record is the
// route's own model's, whole. MAX_DIFFERENT differences in the first WINDOW finished comparisons since the
// lever was set stop it: every later triage runs on the route's own model, and one needs-you event in the
// lever log says why, until the lever is set again.
//
//   triage-lane.mjs call <TICKET> <route> <seconds> <prompt>   prints the record, with `lane_model` where the
//                                                              lever is set; fails as triage-route.mjs call does
//   triage-lane.mjs check <record> <TICKET>                    exit 1, saying why, on a malformed record
//
// `lane_model` is { asked, used, why?, lanes? }: the lever's model, the one that wrote the record, why it is
// not the one asked, and the lane each gave where both did. A finished comparison is a line of
// lane-comparisons.jsonl in the repo's state folder, which a batch move leaves in place (move-batch.mjs).
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BLOCKER_CALLS, uncalledBlockers } from './batch-state.mjs';
import { claudeModel } from './claude-policy.mjs';
import * as E from './desk-env.mjs';
import { isMain } from './is-main.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { appendChecked, read, stampAfter } from './lever-log.mjs';
import { TRIAGE_LEVER, laneStop, leverStatesIn } from './levers-auto.mjs';
import { appendRows } from './session-cost.mjs';
import { claudeTry, sayFailure, triageAnswer } from './triage-route.mjs';

const ONE_IN = 5;
export const WINDOW = 20;
export const MAX_DIFFERENT = 4;

// Whether `ticket`'s lane call is one of those both models answer: by its key alone, so every run agrees.
export const compares = (ticket) => createHash('sha256').update(ticket).digest().readUInt32BE(0) % ONE_IN === 0;

// Why `d` is no triage record of `ticket`, or null. triage.sh refuses such a record whichever model wrote it.
export function recordFault(d, ticket) {
  const text = (s) => typeof s === 'string' && !!s.trim();
  if (!d || typeof d !== 'object') return 'not a JSON object';
  if (d.ticket !== ticket) return 'wrong ticket';
  if (!['A', 'B', 'C', 'D', 'E'].includes(d.lane)) return 'bad lane';
  if (!text(d.branch)) return 'no branch';
  if (!['relocate', 'schema', 'shared', 'surface'].includes(d.change_kind)) return 'bad change_kind';
  if (d.unknowns !== undefined && !(Array.isArray(d.unknowns) && d.unknowns.every((x) => text(x) || text(x?.question)))) return 'bad unknowns';
  if (d.files_in_scope !== undefined && !(Array.isArray(d.files_in_scope) && d.files_in_scope.every(text))) return 'bad files_in_scope';
  if (d.ben_steps !== undefined && !(Array.isArray(d.ben_steps) && d.ben_steps.every((x) => text(x?.step) && text(x?.blocker)))) return 'bad ben_steps';
  // Readers still take a record written before the three calls, with a boolean, but a fresh one must give a call.
  const n = d.blocker_needs;
  if (n !== undefined && !(n && typeof n === 'object' && !Array.isArray(n) && Object.values(n).every((x) => x && typeof x === 'object' && BLOCKER_CALLS.includes(x.needs)))) return 'bad blocker_needs';
  return null;
}
const parsed = (text) => { try { return JSON.parse(text); } catch { return null; } };

// The open blockers of `ticket` that record `d` gives no call, read from the tracker as triage.sh reads them.
function uncalled(d, ticket) {
  if (E.ticketKind(ticket).kind !== 'tracker') return [];
  const dir = mkdtempSync(join(tmpdir(), 'desk-lane-'));
  try {
    const out = join(dir, 'record.json');
    writeFileSync(out, JSON.stringify(d));
    execFileSync(process.execPath, [fileURLToPath(new URL('./ticket-facts.mjs', import.meta.url)), ticket, '--out', out], { stdio: 'ignore' });
    return uncalledBlockers(JSON.parse(readFileSync(out, 'utf8')));
  } catch { return []; /* unread: triage.sh reads them again, and says so */ } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Why the lever's model's record `d` cannot stand: what triage.sh would refuse it for, now or later on.
function unusable(d, ticket) {
  const fault = recordFault(d, ticket) ?? E.branchProblem(d.branch);
  if (fault) return fault;
  const missing = uncalled(d, ticket);
  return missing.length ? `no call for open blocker ${missing.join(', ')}` : null;
}

// The lever as set by hand in this repo: { slug, model, id }, `id` the lever log event that set it; null
// where the lane call runs on the route's own model alone.
function leverFor(route) {
  if (route.runner !== 'claude' || E.leverStates({}).states[TRIAGE_LEVER] !== 'auto') return null;
  try {
    const slug = E.repoSlug();
    const log = read(slug);
    if (log.bad.length) throw new Error(`line ${log.bad[0].line} does not parse`);
    const s = leverStatesIn(log.events)[TRIAGE_LEVER];
    if (s.state !== 'overridden' || !s.value || s.value === E.MODEL_BASELINE || claudeModel(s.value) === route.model) return null;
    return { slug, model: s.value, id: s.id };
  } catch (e) {
    say(`the lever log could not be read (${e.message}), so the ${TRIAGE_LEVER} lever is taken as off`);
    return null;
  }
}
const say = (text) => console.error(`[triage] ${text}`);

const comparisonsPath = () => join(E.repoStateOf(E.stateDir()), 'lane-comparisons.jsonl');
// The differences that stop the lever as set by event `id`, or null while it runs on.
export function stoppedBy(rows, id) {
  const first = rows.filter((r) => r.state_id === id).slice(0, WINDOW); // cut-ok: a list of rows
  const different = first.filter((r) => r.differs);
  return different.length >= MAX_DIFFERENT ? { different, of: first.length } : null;
}

// The needs-you event for a stop, once for each time the lever is set.
function askOnce(lever, route, stop) {
  const { slug, model, id } = lever;
  try {
    const { why } = appendChecked(slug, (events) => {
      const byLever = leverStatesIn(events);
      if (byLever[TRIAGE_LEVER].id !== id || laneStop(events, byLever)) return null;
      return { kind: 'needs_you', lever: TRIAGE_LEVER, actor: 'triage', reason_code: 'lane_differences', at: stampAfter(events), state_id: id,
        reason: `${model} chose another lane than ${route.model} on ${stop.different.length} of the first ${stop.of} tickets both triaged (${stop.different.map((r) => `${r.ticket}: ${r.lanes[model]}, not ${r.lanes[route.model] ?? '?'}`).join('; ')}), so triage in ${slug} runs on ${route.model} until you set the lever again` };
    });
    if (why) say(`the needs-you item was not written: ${why}`);
  } catch (e) { say(`the needs-you item was not written: ${e.message}`); }
}

// One lane call for `ticket` on `route`. -> the text of the record; throws as triageAnswer does where the
// route's own model is the one that fails, a comparison's call included.
export async function laneCall(ticket, route, prompt, timeout) {
  const own = async () => (await triageAnswer(route, prompt, timeout)).message;
  const lever = leverFor(route);
  if (!lever) return own();
  const { model } = lever;
  const signed = (d, more) => JSON.stringify({ ...d, lane_model: { asked: model, ...more } });
  // The route's own model's answer, as it came where it is malformed: triage.sh refuses that.
  const ownSigned = async (why) => {
    say(`${ticket} lane call on ${route.model}, not ${model}: ${why}`);
    const text = await own();
    const d = parsed(text);
    return recordFault(d, ticket) ? text : signed(d, { used: route.model, why });
  };
  const stop = stoppedBy(jsonlRows(comparisonsPath()), lever.id);
  if (stop) {
    askOnce(lever, route, stop);
    return ownSigned(`${model} is stopped after ${stop.different.length} different lanes in ${stop.of} comparisons`);
  }
  const first = await claudeTry(route, model, prompt, timeout);
  const theirs = first.why ? null : parsed(first.message);
  const why = first.why ?? unusable(theirs, ticket);
  // Counted by triage.sh, which counts one call itself.
  const second = () => writeFileSync(join(E.stateDir(), 'triage', `${ticket}.lane.calls`), '1');
  if (why) { second(); return ownSigned(first.why ? `${model} did not answer: ${why}` : `${model}'s record is not valid: ${why}`); }
  const used = first.models.find((m) => claudeModel(m) === claudeModel(model));
  say(`${ticket} lane call on ${used}: lane ${theirs.lane}`);
  if (!compares(ticket)) return signed(theirs, { used });
  second();
  const text = await own();
  const ours = parsed(text);
  if (recordFault(ours, ticket)) return text;
  const lanes = { [model]: theirs.lane, [route.model]: ours.lane };
  const differs = theirs.lane !== ours.lane;
  appendRows(comparisonsPath(), [{ at: new Date().toISOString(), ticket, state_id: lever.id, model: used, configured: route.model, lanes, differs }]);
  say(`${ticket} compared: ${model} lane ${theirs.lane}, ${route.model} lane ${ours.lane}`);
  if (!differs) return signed(theirs, { used, lanes });
  const now = stoppedBy(jsonlRows(comparisonsPath()), lever.id);
  if (now) askOnce(lever, route, now);
  return signed(ours, { used: route.model, why: 'the two lanes differ', lanes });
}

// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  async call(ticket, route, seconds, prompt) {
    try { process.stdout.write(await laneCall(ticket, JSON.parse(route), prompt, Number(seconds))); } catch (e) { sayFailure(e); }
  },
  check(path, ticket) {
    const fault = recordFault(parsed(readFileSync(path, 'utf8')), ticket);
    if (fault) { console.error(`triage record: ${fault}`); process.exitCode = 1; }
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) {
    console.error('usage: triage-lane.mjs call <TICKET> <route> <seconds> <prompt> | check <record> <TICKET>');
    process.exit(2);
  }
  await SUBCOMMANDS[cmd](...args);
}
