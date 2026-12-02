#!/usr/bin/env node
// What raising a ticket to one of the two highest values of §4 Priority would hold: in each batch of the
// repo that has the ticket waiting to start, the tickets ready to start there that priorityHold
// (spawn-order.mjs) would hold behind it, read as a dry pass over that batch's queue as the pass reads it,
// and the limit on each hold. desk-jira edit prints the line before a raise is sent, and needs-you's
// promote answer carries the same line. Nothing is written.
//
//   node raise-holds.mjs <KEY> <priority value>   the line, or nothing when the value is no raise; exit 0
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { otherQueues } from './borrow.mjs';
import { describeCrash } from './batch-state.mjs';
import { priorityOf } from './candidates.mjs';
import { readyToStart, startsSoon } from './pass/shared.mjs';
import { blockersOf } from './queue-states.mjs';
import { appendOnlyFrom, collisionFiles } from './scope-report.mjs';
import { globToRegExp } from './gate.mjs';
import { inheritedRank, priorityHoldMaxH, priorityMode, priorityRank, raiseHolds, reach, unstarted } from './spawn-order.mjs';

// A raise is to one of this many highest values §4 Priority lists (P0 or P1).
const RAISE_TOP = 2;
const MODE_ROW = E.CONFIG_ROWS['queue-priority'].row;
const MAX_ROW = E.CONFIG_ROWS['priority-hold-max-h'].row;

// The queues of repo `slug` and a reader of each ticket's triage record, as the pass reads them.
function readRepo(slug) {
  const queues = otherQueues({}).filter((o) => o.slug === slug);
  const triage = (batch, key) => {
    try { return JSON.parse(readFileSync(join(E.batchPaths(slug, batch).state, 'triage', `${key}.json`), 'utf8')); } catch { return null; }
  };
  return { queues, triage };
}

// The rows as read from repo `slug`'s config, or from the active one (DESK_CONFIG honoured) with no slug.
const configOf = (slug) => {
  const one = (id) => (slug == null ? E.configValue(id) : E.repoConfigValue(slug, id));
  const list = (id) => (slug == null ? E.configValues(id) : E.repoConfigValues(slug, id));
  return { mode: one('queue-priority'), maxH: one('priority-hold-max-h'), priority: list('jira-priority'), appendOnly: () => list('append-only-paths') };
};

// The tickets ready to start in one batch's queue that priorityHold would hold behind `key` at rank
// `to`, as that batch's pass weighs them: rank, blocker links and the ticket's chance to start soon
// read from that queue alone, and a hold already released (priority_holds) left released.
function batchHolds(o, key, to, { mode, order, triage, appendOnly }) {
  const tickets = o.q.tickets ?? {};
  const all = Object.values(tickets).filter((t) => t?.key);
  const rec = (k) => triage(o.batch, k);
  const rank = inheritedRank(all, (k) => (k === key ? to : priorityRank(rec(k), order)));
  const succ = {};
  for (const t of all) for (const p of blockersOf(t)) (succ[p] ??= []).push(t.key);
  const ready = all.filter((t) => unstarted(t) && readyToStart(t) && !blockersOf(t).length).map((t) => t.key);
  return raiseHolds(key, { mode, rank, ready, files: (k) => collisionFiles(rec(k), appendOnly),
    blocks: (a, b) => reach(a, succ[a] ?? [], succ).has(b),
    // A running ticket's collision is the pass's to read at spawn; here only a park, a blocker or a wait.
    soon: (h) => startsSoon(tickets[h], () => false),
    released: (k, h) => !!tickets[k]?.priority_holds?.[h]?.released })
    .map((h) => ({ ...h, batch: o.batch ?? null }));
}

// The hold count for raising `key` to `value` in repo `slug`. `queues` are borrow.mjs otherQueues entries
// of that repo, `triage(batch, key)` a ticket's triage record or null, `config` the rows as read (from
// `slug`'s config unless given; `slug` null reads the active config).
// -> null where `value` is no raise (not one of the two highest); else { key, value, mode, maxH, held: [{ key, batch, why }], queued, unread: null | why }
export function raiseHoldCount({ slug, key, value, queues, triage, config }) {
  let cfg;
  try { cfg = config ?? configOf(slug); } catch (e) { return { key, value, unread: `the repo config did not read: ${describeCrash(e)}` }; }
  const { order } = priorityOf(cfg.priority);
  const to = order.indexOf(String(value ?? '').trim().toLowerCase());
  if (to < 0 || to >= RAISE_TOP) return null;
  const mode = priorityMode(cfg.mode, MODE_ROW).mode;
  const maxH = priorityHoldMaxH(cfg.maxH, MAX_ROW).hours;
  const base = { key, value, mode, maxH, held: [], queued: false, unread: null };
  let read;
  try { read = queues ? { queues, triage } : readRepo(slug ?? E.repoSlug()); } catch (e) { return { ...base, unread: describeCrash(e) }; }
  const bad = read.queues.filter((o) => o.error);
  if (bad.length) return { ...base, unread: bad.map((o) => o.error).join('; ') };
  if (!read.queues.length) return { ...base, unread: `there is no desk queue for ${slug ?? 'this repo'}` };
  const mine = read.queues.filter((o) => o.q.tickets?.[key] && unstarted(o.q.tickets[key]));
  if (!mine.length) return base;
  const appendOnly = appendOnlyFrom(cfg.appendOnly ?? (() => null)).globs.map(globToRegExp);
  const held = mode === 'off' ? [] : mine.flatMap((o) => batchHolds(o, key, to, { mode, order, triage: read.triage, appendOnly }));
  return { ...base, held, queued: true };
}

const limitText = (r) => (r.mode === 'strict'
  ? `a strict hold has no limit: each waits until ${r.key} starts`
  : r.maxH > 0 ? `each hold lapses after ${r.maxH} h (§3b "${MAX_ROW}")` : `the holds never lapse (§3b "${MAX_ROW}" is 0)`);

// The line a raise prints, or null where it is no raise.
export function raiseHoldLine(r) {
  if (!r) return null;
  const at = `${r.key} at ${r.value}`;
  if (r.unread) return `hold count: could not be read (${r.unread}), so which ready tickets ${at} would hold is not known; the raise goes on`;
  if (r.mode === 'off') return `hold count: ${at} holds no ready ticket: §3b "${MODE_ROW}" is off`;
  if (!r.queued) return `hold count: ${at} holds no ready ticket: it is not waiting to start in any of this repo's batches`;
  if (!r.held.length) return `hold count: ${at} holds no ready ticket (§3b "${MODE_ROW}" ${r.mode}); ${limitText(r)}`;
  const names = r.held.map((h) => (h.batch ? `${h.key} (batch ${h.batch})` : h.key)).join(', ');
  return `hold count: ${at} would hold ${r.held.length} ready ticket${r.held.length === 1 ? '' : 's'} behind it: ${names} (§3b "${MODE_ROW}" ${r.mode}); ${limitText(r)}`;
}

// The line for raising `key` to `value` in repo `slug`, read from its queues now; never throws.
export function raiseLine(slug, key, value) {
  try { return raiseHoldLine(raiseHoldCount({ slug, key, value })); }
  catch (e) { return `hold count: could not be read (${describeCrash(e)}); the raise goes on`; }
}

function isMain() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (isMain()) {
  const [key, value] = process.argv.slice(2);
  if (!key || value == null) { process.stderr.write('usage: raise-holds.mjs <KEY> <priority value>\n'); process.exit(2); }
  // No slug: the active config and this repo's queues, as desk-jira and the pass read them.
  const line = raiseLine(null, key, value);
  if (line) process.stdout.write(`${line}\n`);
}
