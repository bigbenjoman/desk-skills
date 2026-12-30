// What a session handed the person to do, in its own words (needs-you.mjs ask): one file per repo, in
// its standing batch's state folder, so needs-you lists each one and desk-q counts it until the person
// says done, whether or not the repo has a batch.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { batchPaths } from './desk-env.mjs';
import { lock, unlock, writeJsonAtomic } from './dir-lock.mjs';
import { CONTRACT_KEYS } from './needs-you-contract.mjs';
import { parsedFile } from './parse-cache.mjs';

const asksPath = (stateDir) => join(stateDir, 'asks.json');
// An `until` entry naming a PR of the repo, `#<n>`, rather than a ticket: the reconcile step
// (pass/reconcile.mjs) closes the ask once every PR and ticket it names has merged.
export const PR_UNTIL = /^#\d+$/;

// The file's asks, [] when there is none. An unreadable file reads as none here; changing it refuses.
// Parsed once while the file is unchanged (parse-cache.mjs); each read takes its own shallow copies.
export function readAsks(stateDir) {
  const path = asksPath(stateDir);
  const asks = parsedFile('asks', path, () => { try { return JSON.parse(readFileSync(path, 'utf8')).asks ?? []; } catch { return []; } });
  return Array.isArray(asks) ? asks.map((a) => (a && typeof a === 'object' ? { ...a } : a)) : [];
}

// The file as it is, null with none; one that cannot be read throws, naming it.
function fileOf(stateDir) {
  const file = asksPath(stateDir);
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${file} cannot be read (${e.message}); fix or remove it first`); }
}

// Reads, changes and writes the file under its lock. `change(file)` mutates { next, asks } and returns
// the result.
function update(stateDir, change) {
  const file = asksPath(stateDir), held = `${file}.lock`;
  lock(held);
  try {
    const f = fileOf(stateDir) ?? { next: 1, asks: [] };
    const out = change(f);
    writeJsonAtomic(file, f);
    return out;
  } finally { unlock(held); }
}

// Adds `text`, or finds it already there: { id, added, until }. Ids never repeat, so a put-off one stays its own.
// `until`: the tickets the ask waits on, when it is a wait on them (needs-you.mjs ask --until), which
// pruneAsks drops once every one is finished; an ask with none stays until the person says done. An
// entry `#<n>` (PR_UNTIL) is a PR it waits on instead, which only the reconcile step reads. Asked
// again with an `until`, that list replaces the one kept; asked again with none, the kept one stands.
// `until` in the result is what is kept, so a caller says what a pass will act on. `settles: 'admit'`
// marks an ask its tickets' admission settles too (intake.mjs admit's ask to start a session), which
// settleAdmitted drops. `settles: 'drift'` with `rows` marks one naming config rows a release added
// that the config lacks (drift-asks.mjs), which settleDrift drops, with `rowText` each row's template text,
// which its answer settles (answerAsk), and `repos` ({ slug: [its rows] }) every repo it asks for, whose
// rows that answer settles in each repo's own file; `settles: 'reviewer'` with `login` one
// saying that gate reviewer is down (gate-reviewer.mjs), which settleReviewer drops; asked again for that
// login with other text, it takes that text and that call's contract (none: none) under its own id. `settles: 'tmpfs'` marks the one saying what
// still holds a tmpfs /tmp over its line (tmp-sweep.mjs), of which there is one: asked again with other
// text, it takes that text under its own id too. settleTmpfs drops it.
// `settles: 'standing'` with `rows` marks the one asking whether to restore the §3 standing rows a release
// narrowed (narrowed-rows.mjs), of which there is one: asked again with other text, it takes that text and
// those rows under its own id. settleStanding drops it.
// `choice` ({ options, recommended, apply_by, never_default }) makes it a choice between `options` (each
// one word), its `recommended` one applied by itself at `apply_by` unless `never_default` says why it
// never is (ask-defaults.mjs; a pass answers it once due, dueAsks); asked again with one, that choice replaces the one kept.
// `kind` ('desk-bug', a break desk-q audit found, as it logged them before it logged desk findings) with
// `invariant` (the one it broke) is kept on a new ask, and needs-you lists it with both.
// `contract` ({ blocked, why_you, recommendation, if_silent, reversible }, needs-you-contract.mjs) is kept
// on the ask; asked again with one, it replaces the one kept.
// `settles: 'promise'` with `flow` marks the promises check's ask that a flow stopped (promises.mjs
// watchTick): raised again for that flow within `window` ms of the one kept, it takes the new text under
// the kept id rather than adding a second ask for the same finding.
// `on` is the ticket whose step it asks for, and `hold` the merge hold (a merge_blocked note) where that step
// is its PR's merge: needs-you lists the ask as that ticket's assignee's, or its reviewers', where the step is
// theirs (step-owner.mjs handAsk). `approvedLaneC` is kept on an ask that a refused --approved-lane-c admit
// put (covered.mjs askCovered), so its answer admits the ticket with the flag again.
export function addAsk(stateDir, text, now = Date.now(), { until = [], settles = null, rows = null, rowText = null, repos = null, login = null, flow = null, window = 0, choice = null, kind = null, invariant = null, contract = null, on = null, hold = null, approvedLaneC = false } = {}) {
  const keys = [...new Set(until)];
  const step = { ...(on ? { on } : {}), ...(on && hold ? { hold } : {}), ...(approvedLaneC ? { approved_lane_c: true } : {}) };
  const told = contract ? Object.fromEntries(Object.entries(contract).filter(([, v]) => v)) : null;
  const drift = settles === 'drift' && rows?.length ? driftFields({ rows, rowText, repos }) : null;
  const pick = choice?.options?.length >= 2 ? Object.fromEntries(Object.entries({ options: [...choice.options], recommended: choice.recommended ?? null,
    apply_by: choice.apply_by ?? null, never_default: choice.never_default ?? null }).filter(([, v]) => v != null)) : null;
  return update(stateDir, (f) => {
    const same = f.asks.find((a) => a.text === text);
    if (same) {
      if (keys.length) same.until = keys;
      if (keys.length && settles) same.settles = settles;
      Object.assign(same, step, drift ?? {});
      if (pick) { for (const k of ['options', 'recommended', 'apply_by', 'never_default']) delete same[k]; Object.assign(same, pick); }
      if (told) { for (const k of CONTRACT_KEYS) delete same[k]; Object.assign(same, told); }
      return { id: same.id, added: false, until: same.until ?? [], ask: { ...same } };
    }
    // A reviewer's ask, or the tmpfs one, kept up to date takes the new text and keeps its id, so a not-now on it holds.
    const kept = settles === 'reviewer' && login ? f.asks.find((a) => a.settles === 'reviewer' && a.login === login)
      : settles === 'tmpfs' || settles === 'standing' ? f.asks.find((a) => a.settles === settles)
        : settles === 'promise' && flow ? f.asks.find((a) => a.settles === 'promise' && a.flow === flow && now - Date.parse(a.at) < window) : null;
    if (kept) {
      kept.text = text;
      if (settles === 'standing') kept.rows = [...rows];
      for (const k of CONTRACT_KEYS) delete kept[k];
      if (told) Object.assign(kept, told);
      return { id: kept.id, added: false, until: [], ask: { ...kept } };
    }
    const id = f.next ?? Math.max(0, ...f.asks.map((a) => a.id)) + 1;
    const settled = drift ?? (settles === 'reviewer' && login ? { settles, login } : settles === 'tmpfs' ? { settles }
      : settles === 'standing' ? { settles, rows: [...rows] }
      : settles === 'promise' && flow ? { settles, flow } : null);
    const a = { id, text, at: new Date(now).toISOString(), ...(keys.length ? { until: keys, ...(settles ? { settles } : {}) } : settled ?? {}), ...step, ...(pick ?? {}),
      ...(kind ? { kind } : {}), ...(kind && invariant ? { invariant } : {}), ...(told ?? {}) };
    f.asks.push(a);
    f.next = id + 1;
    return { id, added: true, until: keys, ask: { ...a } };
  });
}

const driftFields = ({ rows, rowText, repos }) => ({ settles: 'drift', rows: [...rows], ...(rowText ? { row_text: { ...rowText } } : {}), ...(repos ? { repos: { ...repos } } : {}) });

// Config-drift ask `id` as it now reads, under the same id, so a not-now on it holds: its text, rows,
// repos, row texts and contract. -> whether it was there
export function reviseDrift(stateDir, id, { text, rows, rowText, repos, contract }) {
  return update(stateDir, (f) => {
    const a = f.asks.find((x) => x.id === id && x.settles === 'drift');
    if (!a) return false;
    for (const k of CONTRACT_KEYS) delete a[k];
    Object.assign(a, { text }, driftFields({ rows, rowText, repos }), contract);
    return true;
  });
}

// Records ask `id` answered with `chose` (one of its options) `by` the person or by default, and takes it
// off the list. The answer is kept in the file's `answered` (the last ANSWERS_KEPT), so the session that
// asked reads it (needs-you.mjs ask-status). `due`: only where it is still unanswered and due at `now`,
// decided under the lock. -> the ask as answered, or null where it is not there (or not due)
const ANSWERS_KEPT = 50;
export function answerAsk(stateDir, id, { chose, by = 'person', at = Date.now(), due = false } = {}) {
  return update(stateDir, (f) => {
    const a = f.asks.find((x) => x.id === id);
    if (!a || (due && !isDue(a, at))) return null;
    // A choice ask is answered only by one of its options: its readers (dependabot.mjs tap, intake.mjs
    // coveredAnswers) map `chose` to an option, so free text there would read as a choice nobody made.
    if (a.options?.length >= 2 && !a.options.includes(chose)) throw new Error(`"${chose}" is not one of its options (${a.options.join(', ')})`);
    // Settled before the answer is written, so another repo's file that cannot be written leaves the ask open.
    if (a.settles === 'drift' && a.row_text) settleRepos(f, stateDir, a);
    f.asks = f.asks.filter((x) => x.id !== id);
    // One applied by default is `logged: false` until its decision is in the log (markLogged), so a pass
    // whose log write failed retries it (unlogged).
    const answered = { ...a, chose, by, answered_at: new Date(at).toISOString(), ...(by === 'default' ? { logged: false } : {}) };
    // The last ANSWERS_KEPT are kept, and every default not yet logged besides, so none is lost unlogged.
    const all = [...(f.answered ?? []), answered];
    const kept = new Set(all.filter((x) => x.logged !== false).slice(-ANSWERS_KEPT));
    f.answered = all.filter((x) => x.logged === false || kept.has(x));
    return answered;
  });
}

// The config rows an answered drift ask settled, in the file's `settled_rows`: { row: the template's text for
// it when answered }. Kept apart from `answered`, whose limit drops old ones.
function settleRows(f, texts) { f.settled_rows = { ...f.settled_rows, ...texts }; }
// The rows drift ask `a` names, settled in the file of each repo it names: `f`, open at `stateDir`, for that
// repo itself. One with no `repos` names rows of the repo whose file it is in. Every file is read before any
// is written, so one that cannot be read settles none.
function settleRepos(f, stateDir, a) {
  if (!a.repos) { settleRows(f, a.row_text); return; }
  const named = Object.entries(a.repos).map(([slug, rows]) => ({ dir: batchPaths(slug).state,
    texts: Object.fromEntries(rows.filter((r) => r in a.row_text).map((r) => [r, a.row_text[r]])) }));
  const others = named.filter(({ dir }) => resolve(dir) !== resolve(stateDir));
  for (const { dir } of others) fileOf(dir);
  for (const { dir, texts } of others) update(dir, (other) => settleRows(other, texts));
  for (const { dir, texts } of named) if (resolve(dir) === resolve(stateDir)) settleRows(f, texts);
}
// The rows settled in a repo's file, as they are: { row: text }.
export const settledNow = (stateDir) => fileOf(stateDir)?.settled_rows ?? {};
// That record for the rows still missing, `texts` ({ row: its template text now }); a row no longer missing
// is dropped from it. An answered drift ask that kept no row text settles its missing rows as `texts` has them, once.
// A file that cannot be read throws: no answer could be written to it either.
export function settledRows(stateDir, texts) {
  const bare = (a) => a.settles === 'drift' && Array.isArray(a.rows) && !a.row_text;
  const f = fileOf(stateDir);
  if (!f) return {};
  if (!(f.answered ?? []).some(bare) && Object.keys(f.settled_rows ?? {}).every((r) => r in texts)) return f.settled_rows ?? {};
  return update(stateDir, (now) => {
    for (const a of (now.answered ?? []).filter(bare)) {
      a.row_text = Object.fromEntries(a.rows.filter((r) => r in texts).map((r) => [r, texts[r]]));
      settleRows(now, a.row_text);
    }
    now.settled_rows = Object.fromEntries(Object.entries(now.settled_rows ?? {}).filter(([r]) => r in texts));
    return now.settled_rows;
  });
}
// Whether ask `a` applies its recommendation by itself at `now`.
export const isDue = (a, now = Date.now()) => !!a.recommended && !a.never_default && !!a.apply_by && Date.parse(a.apply_by) <= now;
// The asks due at `now`.
export const dueAsks = (stateDir, now = Date.now()) => readAsks(stateDir).filter((a) => isDue(a, now));
// An answered ask, by id, or null.
export function answerOf(stateDir, id) {
  return answeredAsks(stateDir).filter((a) => a.id === id).at(-1) ?? null;
}
// Every answered ask kept, oldest first; [] when the file cannot be read.
export function answeredAsks(stateDir) {
  try { return JSON.parse(readFileSync(asksPath(stateDir), 'utf8')).answered ?? []; } catch { return []; }
}

// Whether two waits name the same tickets, in any order.
const sameWait = (a, b) => { const sorted = (keys) => [...(keys ?? [])].map(String).sort().join(); return sorted(a) === sorted(b); };

// Removes ask `id`; whether it was there. With `until`, only while the ask still waits on exactly those,
// decided under the lock: one asked again meanwhile with another `until` is kept. A config-drift ask is
// removed only by the person's done, which settles its rows as an answer does.
export function removeAsk(stateDir, id, { until = null } = {}) {
  const same = (a) => until == null || sameWait(a.until, until);
  return update(stateDir, (f) => {
    const gone = f.asks.filter((a) => a.id === id && same(a));
    for (const a of gone) if (a.settles === 'drift' && a.row_text) settleRepos(f, stateDir, a);
    f.asks = f.asks.filter((a) => !gone.includes(a));
    return gone.length > 0;
  });
}

// Gives ask `id` the text `text` and the wait `until` in place of its own, under its id, so a not-now on it
// holds. Like removeAsk's, `from` is the wait it was judged on: one asked again since is left alone.
//   -> whether it was changed
export function rewordAsk(stateDir, id, { text, until, from }) {
  return update(stateDir, (f) => {
    const a = f.asks.find((x) => x.id === id && sameWait(x.until, from));
    if (a) Object.assign(a, { text, until: [...until] });
    return !!a;
  });
}

// Drops each ask recorded as a wait on tickets (its `until`), every one of them `known` to the queue and
// `finished` (merged, or done with no PR): what it waited on has happened, so it waits on nothing. An
// ask with no `until` is a step the person owes whatever the tickets do, and stays until they say done.
//   -> the asks dropped, each { id, text, keys }
export const pruneAsks = (stateDir, { known, finished }) =>
  dropAsks(stateDir, (a) => Array.isArray(a.until) && a.until.length && a.until.every((k) => known(k) && finished(k)));

// Drops each ask its tickets' admission settles (`settles: 'admit'`) whose every `until` ticket is
// `placed` in a batch now: no session needs starting for them.
//   -> the asks dropped, each { id, text, keys }
export const settleAdmitted = (stateDir, placed) =>
  dropAsks(stateDir, (a) => a.settles === 'admit' && Array.isArray(a.until) && a.until.length && a.until.every((k) => placed(k)));

// Drops each gate-reviewer-down ask (`settles: 'reviewer'`, its `login`) `gone(ask)` holds for.
//   -> the asks dropped, each { id, text, keys }
export const settleReviewer = (stateDir, gone) => dropAsks(stateDir, (a) => a.settles === 'reviewer' && gone(a));

// Drops the tmpfs ask (`settles: 'tmpfs'`): /tmp is under its line again.
//   -> the asks dropped, each { id, text, keys }
export const settleTmpfs = (stateDir) => dropAsks(stateDir, (a) => a.settles === 'tmpfs');

// Drops the ask to restore narrowed standing rows (`settles: 'standing'`): the config has none left.
//   -> the asks dropped, each { id, text, keys } (keys: the rows it named)
export const settleStanding = (stateDir) => dropAsks(stateDir, (a) => a.settles === 'standing');

// Drops each config-drift ask (`settles: 'drift'`) `gone(ask)` holds for.
//   -> the asks dropped, each { id, text, keys } (keys: the rows it named)
export const settleDrift = (stateDir, gone) =>
  dropAsks(stateDir, (a) => a.settles === 'drift' && Array.isArray(a.rows) && gone(a));

// Drops each ask `gone(ask)` holds for. The unlocked read only spares a write when none does: what is
// dropped is decided again under the lock, so an ask asked again meanwhile is judged as it now is.
function dropAsks(stateDir, gone) {
  if (!readAsks(stateDir).some(gone)) return [];
  return update(stateDir, (f) => {
    const out = f.asks.filter(gone);
    f.asks = f.asks.filter((a) => !gone(a));
    return out.map(({ id, text, until, rows }) => ({ id, text, keys: until ?? rows }));
  });
}

// The asks applied by default whose decision is not yet logged.
export function unlogged(stateDir) {
  try { return (JSON.parse(readFileSync(asksPath(stateDir), 'utf8')).answered ?? []).filter((a) => a.logged === false); } catch { return []; }
}
// Marks the default answer to ask `id` logged.
export function markLogged(stateDir, id) {
  update(stateDir, (f) => { for (const a of f.answered ?? []) if (a.id === id && a.logged === false) a.logged = true; });
}
