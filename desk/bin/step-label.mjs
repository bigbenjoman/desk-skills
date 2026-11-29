// A worker's park that names a step desk itself runs, relabelled at harvest so it does not sit on the
// person's list holding every ticket behind it (DS-1104: pr-ninja KAN-1503, a host step parked as the
// person's, held 16 tickets 9 deep). The step is matched by config row, never by keyword:
//
//   host     it names the command of a §4 row of type command, a §4 Check builds entry or a §4 Live
//            reads entry: a command desk runs on this computer
//   follow   it names a §4 Merge holds routine (`<why>; desk runs: <command>`), which the merge
//            driver runs itself
//
// The park keeps the label it had beside the new one (park.relabel.was), and the relabel is logged as
// a decision, so the check-in digest lists it as one line with its override: replying undo puts the
// original label back at the next pass, and that step is never relabelled again (relabel_undone). A
// step is only ever relabelled toward desk's own lanes, never to a grant: nothing here answers a park.
import { ROWS, parseCommandItem, parseOperatorChecks, parseLiveReads, parseHolds, isNone } from './config-schema.mjs';

export const DESK_STEP_KINDS = ['host', 'follow'];
// The choice an override takes to put the original label back.
export const UNDO = 'undo';

const items = (values, id) => {
  try {
    const v = values(id);
    return Array.isArray(v) && !isNone(v) ? v.filter((x) => x && !isNone(x)) : [];
  } catch { return []; }
};

// What desk runs, from the config `values(id)` reads (desk-env.mjs configValues): { host, follow },
// each [{ cmd, row }] with `row` the config row's name. A row that does not read gives nothing.
export function deskSteps(values) {
  const host = [];
  for (const r of ROWS) {
    if (r.section !== '4' || r.type !== 'command') continue;
    for (const x of items(values, r.id)) host.push({ cmd: parseCommandItem(x).cmd, row: r.label });
  }
  for (const c of parseOperatorChecks(items(values, 'check-builds')).checks) host.push({ cmd: c.command, row: 'Check builds' });
  for (const c of parseLiveReads(items(values, 'live-reads')).reads) host.push({ cmd: c.command, row: 'Live reads' });
  const follow = parseHolds(items(values, 'merge-holds')).filter((h) => h.routine).map((h) => ({ cmd: h.routine, row: 'Merge holds' }));
  return { host, follow };
}

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Whether `text` holds command `cmd` whole: not inside a longer word or path (`pnpm lint` is not in
// `pnpm lint:fix`). A command of one bare word (`make`) names nothing: it reads as prose too often.
export function namesCommand(text, cmd) {
  const c = squash(cmd);
  if (!c || !/[\s/.]/.test(c)) return false;
  return new RegExp(`(?<![\\w./:-])${escape(c).replace(/ /g, '\\s+')}(?![\\w/:-])`).test(squash(text));
}

// The label park `question` takes, given what desk runs (`steps`, from deskSteps): { kind, cmd, row }
// for the first command it names, a routine before a host command, or null where it names none.
export function stepLabel(question, steps) {
  for (const kind of ['follow', 'host']) {
    const hit = (steps?.[kind] ?? []).find((s) => namesCommand(question, s.cmd));
    if (hit) return { kind, cmd: squash(hit.cmd), row: hit.row };
  }
  return null;
}

// The decision the relabel is logged as (decisions.mjs parseDecision's shape): the digest lists it as
// one line under the ticket's key, and an override choosing UNDO puts `was` back.
export function relabelCall(label, was) {
  const what = label.kind === 'host' ? 'a command desk runs on this computer' : 'a routine the merge driver runs';
  return {
    question: `Its park names \`${label.cmd}\` (config §4 ${label.row}), ${what}, so it was relabelled ${label.kind} from ${was}: desk's own step, not yours. Reply ${UNDO} to put it back as yours.`,
    options: [label.kind, UNDO],
    chose: label.kind,
    category: 'engineering',
  };
}

// Whether ticket `t` has had a relabel of park `question` undone: that step keeps its own label.
export const relabelUndone = (t, question) => (Array.isArray(t?.relabel_undone) ? t.relabel_undone : []).includes(squash(question));

// The undo an override in `overrides` (digest.mjs readDecisions) asks of parked ticket `t`, whose
// park.relabel is { id (the decision's), was, step (the worker's park as relabelled) }: { was, undone }
// with `undone` its relabel_undone list once this step is added, or null where its park carries no
// relabel or no override chose UNDO on it.
export function undoOf(t, overrides = []) {
  const r = t?.state === 'parked' ? t.park?.relabel : null;
  if (!r?.id || !DESK_STEP_KINDS.includes(t.park?.kind)) return null;
  if (!overrides.some((o) => o?.override_of === r.id && squash(o.chose).toLowerCase() === UNDO)) return null;
  const was = Array.isArray(t.relabel_undone) ? t.relabel_undone : [];
  return { was: r.was, undone: [...new Set([...was, squash(r.step ?? t.park.question)])] };
}
