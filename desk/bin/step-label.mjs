// A worker's park that names a step desk itself runs, relabelled at harvest. The step is matched
// by config row, never by keyword:
//
//   host     it names the command of a §4 row of type command, a §4 Check builds entry or a §4 Live
//            reads entry: a command desk runs on this computer
//
// `follow` is the label a park relabelled for a merge hold's command kept; no config row gives one now
// (a merge hold names a handler id, never a command), so it stays only for undo.
//
// The park keeps the label it had beside the new one (park.relabel.was) and stays on the person's
// list, since nothing runs a host step for it yet: a question that only quotes a command loses
// nothing, and undo puts its label back. The relabel is logged as a decision, one
// per ticket and step, so the check-in digest lists it as one line with its override: replying undo
// puts the original label back at the next pass, and that step is never relabelled again. A step is
// only ever relabelled toward desk's own lanes, never to a grant: nothing here answers a park.
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROWS, parseCommandItem, parseOperatorChecks, parseLiveReads, isNone } from './config-schema.mjs';

export const DESK_STEP_KINDS = ['host', 'follow'];
// The choice an override takes to put the original label back.
export const UNDO = 'undo';

const items = (values, id) => {
  try {
    const v = values(id);
    return Array.isArray(v) && !isNone(v) ? v.filter((x) => x && !isNone(x)) : [];
  } catch { return []; }
};

// What desk runs, from the config `values(id)` reads (desk-env.mjs configValues): { host }, each
// [{ cmd, row }] with `row` the config row's name. A row that does not read gives nothing.
export function deskSteps(values) {
  const host = [];
  for (const r of ROWS) {
    if (r.section !== '4' || r.type !== 'command') continue;
    for (const x of items(values, r.id)) host.push({ cmd: parseCommandItem(x).cmd, row: r.label });
  }
  for (const c of parseOperatorChecks(items(values, 'check-builds')).checks) host.push({ cmd: c.command, row: 'Check builds' });
  for (const c of parseLiveReads(items(values, 'live-reads')).reads) host.push({ cmd: c.command, row: 'Live reads' });
  return { host };
}

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Whether `text` holds command `cmd` whole: not inside a longer word or path (`pnpm lint` is not in
// `pnpm lint:fix`, `x.sh` is not in `x.sh.bak`). A command of one bare word (`make`) names nothing:
// it reads as prose too often.
export function namesCommand(text, cmd) {
  const c = squash(cmd);
  if (!c || !/[\s/.]/.test(c)) return false;
  return new RegExp(`(?<![\\w./:-])${escape(c).replace(/ /g, '\\s+')}(?![\\w/:-]|\\.\\w)`).test(squash(text));
}

// The label park `question` takes, given what desk runs (`steps`, from deskSteps): { kind, cmd, row }
// for the first command it names, or null where it names none.
export function stepLabel(question, steps) {
  const hit = (steps?.host ?? []).find((s) => namesCommand(question, s.cmd));
  return hit ? { kind: 'host', cmd: squash(hit.cmd), row: hit.row } : null;
}

// The decision the relabel of park `step` is logged as (decisions.mjs parseDecision's shape): the
// digest lists it as one line under the ticket's key, and an override choosing UNDO puts `was` back.
// The step is in its question, so each step of a ticket is its own decision, whichever session parked it.
// Its id is made from the sentence as first worded (`id_as`), which the undos already logged name.
export function relabelCall(label, was, step) {
  const said = `Its park "${squash(step)}" names \`${label.cmd}\` (config §4 ${label.row}), a command desk runs on this computer, so it was relabelled ${label.kind} from ${was}: desk's own step. Reply ${UNDO} to put`;
  return {
    question: `${said} that label back.`,
    id_as: `${said} it back as yours.`,
    options: [label.kind, UNDO],
    chose: label.kind,
    category: 'engineering',
  };
}

// Each park relabelled host, one line { at, ticket, session, id } per park, since the decision (`id`) is
// logged once per step however often the ticket parks on it. `at` is when the worker parked (ms), so a
// park harvested twice gives the same line again.
export const hostParkLog = (stateDir) => join(stateDir, 'host-parks.jsonl');
export const logHostPark = (stateDir, { at, ticket, session = null, id }) =>
  appendFileSync(hostParkLog(stateDir), `${JSON.stringify({ at: new Date(at).toISOString(), ticket, session, id })}\n`);

const undid = (overrides, id) => overrides.some((o) => o?.override_of === id && squash(o.chose).toLowerCase() === UNDO);

// Whether the relabel logged as decision `id` was undone (`overrides`, digest.mjs readDecisions): that
// step keeps its own label from then on, even after its ticket was requeued and parked on it again.
export const relabelUndone = (id, overrides = []) => !!id && undid(overrides, id);

// The label an undo in `overrides` puts back on parked ticket `t`, whose park.relabel is { id (the
// decision's), was }: `was`, or null where its park carries no relabel or nobody undid it.
export function undoOf(t, overrides = []) {
  const r = t?.state === 'parked' ? t.park?.relabel : null;
  if (!r?.id || !DESK_STEP_KINDS.includes(t.park?.kind)) return null;
  return undid(overrides, r.id) ? r.was : null;
}
// The queue fields an undo sets (queue.mjs set): the label back, the relabel gone.
export const undoSets = (was) => [`park.kind=${was}`, 'park.relabel=null'];
