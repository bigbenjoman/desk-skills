// The needs-you items from the Models data, for information only: a model Artificial Analysis's feed newly lists, and
// coding scores old enough to read again. needs-you.mjs lists and answers each. They are the machine's, so each is listed
// where `home` says (needs-you.mjs loginHome), is put off in desk's home, and is counted nowhere.
import { deskHome } from './desk-env.mjs';
import { readBenchmarks } from './models-benchmarks.mjs';
import { clearNews, newsOf } from './models-catalogue.mjs';
import { sha256 } from './models-common.mjs';
import { GENERAL } from './models-general.mjs';
import { sessionOwner } from './models-owner.mjs';
import { one } from './needs-you-shared.mjs';

const NEW_MODEL = 'new-model';
const SCORES_DUE = 'scores-due';
// Whether `key` is one of these items'.
export const isModelsKey = (key) => key === SCORES_DUE || key.startsWith(`${NEW_MODEL}:`);

const DAY = 24 * 60 * 60 * 1000, DUE_DAYS = 7;
// Counted in UTC days, as the scores are dated.
const daysOld = (at, now) => Math.floor(now / DAY) - Math.floor(Date.parse(at) / DAY);
const dayText = (at) => new Date(at).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
// The one site whose saved readings models-scores.mjs takes.
const SAVED = 'artificialanalysis.ai';

function newModel(r, owner, m) {
  return { r, dir: deskHome(), t: { key: `${NEW_MODEL}:${sha256(m.path).slice(0, 8)}` }, item: { kind: NEW_MODEL, repoLevel: true, fyi: true, owner_id: owner, path: m.path,
    need: `new model: ${one(m.name)} from ${m.creator ? one(m.creator) : 'a creator the feed does not name'}, first seen in Artificial Analysis's list on ${dayText(m.at)}`,
    actions: [['done', null, 'done takes it off your list, and it is not listed again while the feed goes on listing it'], ['gone', null, 'gone does the same as done'], ['not-now']],
    since: Date.parse(m.at) } };
}
// The newest coding scores in force, once they are DUE_DAYS old. Keyed by their date, so done holds until newer ones age.
function scoresDue(r, owner, now) {
  const newest = readBenchmarks(owner, { now }).results.independent.find((x) => !x.run && !x.held.length && x.figures.coding_index?.value != null);
  if (!newest || daysOld(newest.as_of, now) < DUE_DAYS) return [];
  const command = newest.source.site === SAVED ? 'models-scores.mjs refresh <reading.json> --date <YYYY-MM-DD>' : 'models-benchmarks.mjs import <file.json>';
  return [{ r, dir: deskHome(), t: { key: SCORES_DUE }, item: { kind: SCORES_DUE, repoLevel: true, fyi: true,
    need: `the coding scores are due a refresh: they were read on ${dayText(newest.as_of)}. Save a new reading, then run: node ~/.claude/desk/bin/${command} --owner ${owner}`,
    putOffNeed: `read on ${newest.as_of}`,
    actions: [['done', null, 'newer scores drop this item by themselves; done takes it off your list until those are due in turn'], ['gone', null, 'gone does the same as done'], ['not-now']],
    since: Date.parse(newest.as_of) + DUE_DAYS * DAY } }];
}

// The items, or none where whose Models data this computer reads is not known or it cannot be read.
export function modelsItems(home, now = Date.now()) {
  try {
    const { owner } = sessionOwner(), r = owner && home(() => false);
    return r ? [...newsOf(owner, GENERAL).map((m) => newModel(r, owner, m)), ...scoresDue(r, owner, now)] : [];
  } catch { return []; }
}

// Done or gone on item `i`: a new model leaves the feed's list of them, and the scores' item is `dismiss`ed.
export function modelsDone(i, dismiss, say) {
  try { if (i.kind === NEW_MODEL) clearNews(i.owner_id, GENERAL, i.path); else dismiss(i); } catch (e) { return say(false, `recording it was refused (${one(e.message)}), so it stays on your list.`); }
  return say(true, `recorded, so it is off your list${i.kind === SCORES_DUE ? ' until newer scores are due in turn' : ''}.`);
}
