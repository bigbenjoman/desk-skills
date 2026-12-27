// The §3 standing rows (standing.mjs) an earlier desk release filled in at `no` while the older rows each
// replaces were at `yes`: noted as changing nothing, though the new row wins, so each switched off what the
// person had allowed. A pass puts them to the person as one ask for the repo (asks.mjs, settles 'standing'),
// and their answer on needs-you writes the rows. Nothing here changes a row without that answer. A
// production row is never one of them, nor a row without that release's note, which the person set.
import { addAsk, readAsks, settleStanding } from './asks.mjs';
import { prStatusOf, readQueueSeen } from './batch-state.mjs';
import { listBatches } from './batches.mjs';
import * as E from './desk-env.mjs';
import { OUTAGE_HOLD_FILE, outageHoldAt } from './fix-tries.mjs';
import { andList } from './needs-you-contract.mjs';
import { CLASSES, answerOf } from './standing.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// How the note on a §3 row desk fills in at `no` starts its reason (drift-asks.mjs considered).
export const READS_AS_NO = 'a §3 row the config lacks already reads as no';
const OLD_NOTE = `set by desk: ${READS_AS_NO}`;

// What desk does under each class, as the ask says it stopped.
const DOES = {
  merge: "merging a batch's green PRs",
  undraft: 'taking reviewed PRs out of draft',
  'base-push': "pushing a batch's base up to date",
  'ci-rerun': 're-running cancelled or flaky checks',
  upload: 'uploading screenshots to PRs',
};

// The narrowed rows of the config at `config`: [{ cls, row, older }], `older` the §3 rows it stands over,
// each at yes.
export function narrowedRows(config) {
  if (!config || !existsSync(config)) return [];
  const text = readFileSync(config, 'utf8'), parsed = E.parseConfigFile(config);
  const at = (id) => E.permissionOrUnset(id, parsed);
  return Object.entries(CLASSES).filter(([, c]) => !c.prod && at(c.row) === 'no' && E.rowCell(text, '3', c.row)?.includes(OLD_NOTE)).flatMap(([cls, c]) =>
    (answerOf(cls, { orUnset: (id) => (id === c.row ? null : at(id)) }).answer === 'yes' ? [{ cls, row: c.row, older: c.legacy }] : []));
}

// The class ticket `t`'s draft waits on, read off the undraft record (undraft.mjs undraftCall) that left it to
// the person, or null. The record keeps no class of its own, and two calls it makes without the class name no
// row: checks only cancelled or timed out, which it re-runs where each has a run, and cells whose files desk
// holds, which it uploads where it has put none of them on GitHub yet.
function classHeld(t) {
  const u = t.undraft, why = String(u?.why ?? '');
  if (u?.call !== 'person') return null;
  if (u.act === 'undraft') return 'undraft';
  if (u.act === 'checks') {
    const cut = (prStatusOf(t)?.checks ?? []).filter((c) => ['cancelled', 'timed_out'].includes(c.conclusion));
    return why.includes('config §3 ci-rerun is "') || (why.startsWith('its checks are not green') && cut.length && cut.every((c) => c.runId)) ? 'ci-rerun' : null;
  }
  const unsent = why.includes('whose files desk holds but could not put in') && [undefined, null, 'none'].includes(t.images_uploaded);
  return u.act === 'shots' && (why.includes('config §3 pr-images leaves') || unsent) ? 'upload' : null;
}
// What the repo's batches record as waiting on class `cls`: { prs, since }, `since` when the first of them began to.
function waitingOn(cls, batches) {
  const prs = new Set(), since = [];
  for (const { state, q } of batches) {
    if (cls === 'ci-rerun') {
      for (const h of Object.values(outageHoldAt(join(state, OUTAGE_HOLD_FILE)))) {
        if (!h?.seen?.length) continue;
        for (const x of h.seen) prs.add(x.pr);
        since.push(h.since);
      }
    }
    for (const t of Object.values(q?.tickets ?? {})) {
      const s = prStatusOf(t);
      if (s?.state !== 'OPEN' || !s.isDraft || classHeld(t) !== cls) continue;
      prs.add(s.pr);
      since.push(t.undraft.at);
    }
  }
  return { prs: [...prs].sort((a, b) => a - b), since: since.filter(Boolean).sort()[0] ?? null };
}
const day = (at) => new Date(at).toISOString().split('T')[0];
const olderSaid = (r) => `${andList(r.older)} ${r.older.length === 1 ? 'is' : 'are'} yes`;
function stopped(r, batches) {
  const w = waitingOn(r.cls, batches), one = w.prs.length === 1;
  const what = w.prs.length ? `, which ${andList(w.prs.map((n) => `#${n}`))} ${one ? 'waits' : 'wait'} on now${w.since ? `, ${one ? '' : 'the first '}since ${day(w.since)}` : ''}` : '';
  return `${r.row} at no, though your ${olderSaid(r)}: it stopped desk ${DOES[r.cls]}${what}`;
}

const batchesOf = (slug) => listBatches(slug).map((b) => { let q = null; try { q = readQueueSeen(b.queue); } catch { /* an unreadable queue names no PR */ } return { state: b.state, q }; });

// Records the repo's one ask for its narrowed rows, or drops it once the config has none. `state` is the
// repo's own state folder, whichever batch's pass this is. -> the pass's report lines
export function askNarrowed({ slug, config, state, now = Date.now() }) {
  const rows = narrowedRows(config), names = rows.map((r) => r.row), one = rows.length === 1;
  const was = readAsks(state).find((a) => a.settles === 'standing');
  if (!rows.length) return was ? settleStanding(state).map((a) => `needs-you: ask ${a.id} dropped, as no §3 row it named (${a.keys.join(', ')}) is still at the no desk wrote`) : [];
  const batches = batchesOf(slug);
  const text = `desk switched off ${one ? 'something' : `${rows.length} things`} you had allowed: an earlier release filled in ${one ? 'a new §3 row' : 'new §3 rows'} at no, and ${one ? 'it overrides' : 'each overrides'} the older one. ${rows.map((r) => stopped(r, batches)).join('; ')}. Restore ${one ? 'it' : 'them'}, or keep ${one ? 'it' : 'them'} off?`;
  if (was?.text === text) return [];
  const { id, added } = addAsk(state, text, now, {
    settles: 'standing', rows: names,
    choice: { options: ['restore', 'keep'], recommended: 'restore', never_default: 'it widens what desk may do on its own' },
    contract: {
      blocked: `what ${one ? 'the row' : 'each row'} stopped, as listed`,
      why_you: 'these are your permissions, and desk changes no §3 row without your answer',
      recommendation: `restore: ${andList(names)} ${one ? 'takes' : 'take'} yes, as the older ${one && rows[0].older.length === 1 ? 'row says' : 'rows say'}, since you never chose no`,
      if_silent: `no row changes, and desk goes on not ${andList(rows.map((r) => DOES[r.cls]))}`,
    },
  });
  return added ? [`needs-you: ask ${id} asks whether to restore ${andList(names)}, which an earlier desk release set to no over your yes`] : [];
}

// What each option does, as the ask's item says it.
export const OPTION_SAYS = {
  restore: 'desk sets each row listed to yes, as its older row says, noting your answer and its date',
  keep: 'the rows stay at no, each noted as your choice, and this is not asked again',
};

// Writes the person's answer `chose` (restore or keep) to ask `id`'s rows, each noted with it and its date.
// A row changed since it was listed is left as it is. Throws, writing nothing, for the decider (`by`) or a
// worker, as desk-env refuses a worker's `row set`; and where the config refuses a row, the ask then
// staying open for the rows left. -> what was written, in words, or null where the ask is not open
export function answerNarrowed({ slug, state, id, chose, by = null, now = Date.now() }) {
  if (by === 'decider' || process.env.DESK_AUTOPILOT_WORKER === '1') throw new Error('only the person answers what changes their §3 rows');
  const ask = readAsks(state).find((a) => a.id === id && a.settles === 'standing');
  if (!ask) return null;
  if (!Object.hasOwn(OPTION_SAYS, chose)) throw new Error(`"${chose}" is not restore or keep`);
  const config = join(E.deskConfigRoot(), 'repos', slug, 'config.md');
  const rows = narrowedRows(config).filter((r) => ask.rows.includes(r.row));
  for (const r of rows) {
    E.setConfigRow({ config, row: r.row, value: chose === 'restore' ? 'yes' : 'no',
      note: `set ${day(now)} by you on needs-you: ${chose === 'restore' ? `restored, as ${olderSaid(r)}` : `kept at no, though ${olderSaid(r)}`}` });
  }
  const left = ask.rows.filter((x) => !rows.some((r) => r.row === x));
  const wrote = rows.length ? `§3 ${andList(rows.map((r) => r.row))} ${rows.length === 1 ? 'is' : 'are'} ${chose === 'restore' ? 'now yes' : 'kept at no'}, noted as your answer` : 'no row was left to change';
  return `${wrote}${left.length ? `; ${andList(left)} had changed since, so ${left.length === 1 ? 'it was' : 'they were'} left` : ''}`;
}
