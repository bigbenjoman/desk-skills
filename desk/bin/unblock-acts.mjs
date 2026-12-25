// What the unblock pass (unblock-pass.mjs) does itself about a repo's roots, with no one asked: repairs, none
// of which changes what a product repo's branches hold but by a PR.
//   driver    a batch with unmerged PRs has no live merge driver: the supervisor is asked to start the
//             repo's one driver, which serves every batch. Cleared once a later step finds it running. None
//             is asked for where the batch's last pass found it idle, its PRs merged or closed (foundIdle)
//   health    a failing check with a §4 Health fixes command: a pass runs it once per failure streak
//             (health.mjs), which is recorded here. Where no pass has read the checks for HEALTH_TTL_MS, as
//             in a batch at rest, the checks are run here, under that same rule
//   env       a ticket's kept worktree whose env file has lost a placeholder value to an earlier copy
//             (env-secrets.mjs): put back from the main checkout's file, never while a worker runs there
//   register  duplicate lines in a batch's put-off register (not-now.mjs): merged
//   base, worktree  a base worktree or a ticket's, frozen by generated files alone: their diff is saved and
//             they are put back (unblock-generated.mjs)
//   design-copy      design folders the default branch tracks that hide a design ref's copy: one PR removes
//             them (unblock-designs.mjs)
//   field     a Jira description that repeats a field desk may tidy (unblock-fields.mjs)
//   counter   two open PRs that rewrite one generated file or version counter (unblock-counters.mjs)
//   ask, regroom   a free slot's refused candidates (unblock-backlog.mjs). Last, as an admit may take minutes
//
//   tierOne({ slug, view, past, now, idle, wanted })  -> { records, todo, unread }, reading only; `idle` names the
//              batches a pass has just found idle, whose state may not record it yet, and `wanted` those the
//              supervisor wants the driver for whatever their record says:
//     records  ledger lines for what desk's own repairs have already done and the ledger does not hold
//     todo     what is left to do, [{ entries, run, split?, driver? }]: `entries` the ledger's lines without
//              time, mode or result, and `run(entries)` -> those lines with theirs ([] where nothing is left
//              to do), or null where a pass holds the batch and it waits. It is one repair however many roots
//              it clears, but with `split` one for each line, and may be given only the first of them.
//              `driver`: it asks for the merge driver
//     unread   why the tickets, the PRs or the refused candidates could not be looked at, a line each: the
//              other repairs go on without them
//   takeActs({ records, todo, made })   -> { entries, driver, left }: takes them, the driver's ask first, at
//              most MAX_ACTS with what is already done and the `made` of this tick, and gives the lines with
//              their results. `driver`: start the driver; `left`: how many wait for the next tick
//   actsMade(past, tick)                -> how many repairs the ledger has for the tick `tick`
//   driverStarts({ slug, past, since, tick, idle, wanted }) -> { entries, hold }: the lines of a driver start
//              the step did not ask for, or `hold` where MAX_ACTS are made and it waits for the next tick
// A `result` is asked (the driver, not yet seen running), opened (a PR, not yet merged), raised (put on
// needs-you), cleared or failed, and for the tries it takes from unblock-tries.mjs, sent. A failed try is not
// made again while its `inputs` stand.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { readQueue, RESTING } from './batch-state.mjs';
import { driverOwed, foundIdle } from './batches.mjs';
import { envRows } from './codex-publish.mjs';
import * as E from './desk-env.mjs';
import { envFileRels } from './desk-lines.mjs';
import { writeTextAtomic } from './dir-lock.mjs';
import { restorePlaceholders } from './env-secrets.mjs';
import { HEALTH_TTL_MS, health, healthFixes, readRecord, standingFix } from './health.mjs';
import { notNowPath, readRegister, registerMerges } from './not-now.mjs';
import { backlogActs, refusedKeys } from './unblock-backlog.mjs';
import { counterTickets } from './unblock-counters.mjs';
import { designCopies } from './unblock-designs.mjs';
import { entry, freesOf, heldAsPass, nameOf, print } from './unblock-entry.mjs';
import { fieldRepairs } from './unblock-fields.mjs';
import { generated, generatedGlobs } from './unblock-generated.mjs';
import { lineKey } from './unblock-ledger.mjs';
import { buildView } from './unblock-view.mjs';
import { graphOptions, loadBatches } from './wait-graph.mjs';

export const MAX_ACTS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---- the merge driver --------------------------------------------------------------------------

const live = (slug, b) => E.batchDriverHolder(slug, b.stateDir) != null;

// The ledger's line for each batch whose stopped driver is to be started: none for one found idle, unless it
// is `wanted`, one the supervisor starts the driver for whatever its record says.
function stopped({ slug, mine, rootOf, idle, wanted = [] }) {
  return mine.flatMap((b) => {
    const name = nameOf(b), asks = wanted.includes(name);
    if (!asks && (b.driver?.state !== 'dead' || idle.includes(name) || foundIdle(b.stateDir, b.q))) return [];
    // The map has a root only where a ticket waits on the driver, which a batch's PRs alone do not make.
    const root = `driver:${slug}:${name}`, r = rootOf(root), action = `restart the merge driver ${name}`;
    if (!r && !asks && !driverOwed({ name: b.batch, state: b.stateDir }, b.q, E.mergeGrant(b.q)).length) return [];
    return [entry({ root, kind: 'driver', key: `driver ${name}`, batch: b.batch ?? null, action, frees: freesOf(r), since: r?.since ?? b.driver?.since ?? null, inputs: print('driver', action) })];
  });
}

function drivers({ slug, mine, rootOf, past, now, idle, wanted }) {
  // The last ask since one was seen to work.
  const asked = (b) => {
    const last = past.findLast((e) => e.result && e.root === `driver:${slug}:${nameOf(b)}`);
    return last?.result === 'asked' && now - Date.parse(last.at) < DAY_MS ? last : null;
  };
  const records = mine.filter((b) => asked(b) && live(slug, b)).map((b) => {
    const { at: _, mode: _m, tick: _t, ...e } = asked(b);
    return { ...e, result: 'cleared', detail: 'the merge driver is running' };
  });
  const running = mine.filter((b) => live(slug, b)).map(nameOf);
  const entries = stopped({ slug, mine, rootOf, idle, wanted: wanted.filter((w) => !running.includes(w)) });
  return { records, todo: entries.length ? [{ entries, driver: true, run: (es) => es.map((e) => ({ ...e, result: 'asked', detail: 'asked the supervisor to start it' })) }] : [] };
}

// The lines of a driver start the supervisor is about to make, for the batches with none of theirs in the
// ledger since `since` (ms), when its round began: the step has not asked for those. A start the step has
// asked for is one of the tick's repairs already, so it is never held.
export function driverStarts({ slug, past, since, tick = null, now = Date.now(), batches = loadBatches().batches, idle = [], wanted = [] }) {
  const asks = past.filter((e) => e.result === 'asked' && Date.parse(e.at) >= since), had = new Set(asks.map((e) => e.root));
  if (!asks.some((e) => e.tick === tick) && actsMade(past, tick) >= MAX_ACTS) return { entries: [], hold: true };
  let map = null;
  const rootOf = (id) => (map ??= viewOf(batches, slug, now)).roots.find((r) => r.id === id) ?? null;
  const entries = stopped({ slug, mine: batches.filter((b) => b.repo === slug), rootOf, idle, wanted }).filter((e) => !had.has(e.root))
    .map((e) => ({ ...e, result: 'asked', detail: 'the supervisor starts it' }));
  return { entries, hold: false };
}

// ---- failing checks ----------------------------------------------------------------------------

// How long after a fix the pass that ran it may still be starting tickets.
const FIX_PASS_MS = 20 * 60 * 1000;

function checks({ slug, batches, mine, rootOf, now, fixes }) {
  // Each batch's pass keeps its own record. The newest is the one the map reads its health roots from.
  const read = mine.filter((x) => Number.isFinite(Date.parse(x.health?.at ?? ''))).sort((x, y) => Date.parse(y.health.at) - Date.parse(x.health.at));
  const [b] = read;
  if (!b) return { records: [], todo: [] };
  const rec = b.health, holding = Array.isArray(rec.holding) ? rec.holding : [];
  const rootId = (id) => `health:${slug}:${id}`;
  const line = (id, command, since, frees) => entry({ root: rootId(id), kind: 'health', key: `health ${id}`, action: `run the configured fix for the ${id} check (${command})`, frees, since, inputs: print('health', id, since) });
  // What a check that its fix `f` cleared was holding: the map as it would be with that check still failing,
  // and the tickets started since, as the check held every start until then.
  const heldBy = (id, f) => {
    const failing = Object.create(b, { health: { value: { ...rec, holding: [...new Set([...holding, id])], since: { ...rec.since, [id]: f.since } } } });
    const held = freesOf(viewOf(batches.map((x) => (x === b ? failing : x)), slug, now).roots.find((r) => r.id === rootId(id)));
    const after = (t) => Date.parse(t?.running_at ?? '') - Date.parse(f.at);
    const started = mine.flatMap((x) => Object.values(x.q?.tickets ?? {})).filter((t) => t?.state === 'running' && after(t) >= 0 && after(t) < FIX_PASS_MS).map((t) => t.key);
    return { ...held, startable: [...new Set([...held.startable, ...started])] };
  };
  const outcome = (f) => ({ result: f.passed ? 'cleared' : 'failed', detail: f.tried });
  // One batch's run stands in every batch's record while its streak lasts, so it is taken once.
  const runs = new Map(read.flatMap((x) => Object.entries(x.health.fix_runs ?? {})).filter(([, f]) => now - Date.parse(f.at) < DAY_MS).map(([id, f]) => [`${id}\n${f.since}`, { id, f }]));
  const records = [...runs.values()].map(({ id, f }) => ({
    root: rootId(id), inputs: print('health', id, f.since),
    line: () => ({ ...line(id, f.command, f.since, f.passed ? heldBy(id, f) : freesOf(rootOf(rootId(id)))), ...outcome(f) }),
  }));
  const stale = now - Date.parse(rec.at) >= HEALTH_TTL_MS;
  const due = stale ? fixes.filter(({ check }) => holding.includes(check) && !standingFix(read.map((x) => x.health), check)) : [];
  const idOf = new Map(due.map(({ check }) => [rootId(check), check]));
  const todo = due.length ? [{
    split: true,
    entries: due.map(({ check, command }) => line(check, command, rec.since?.[check] ?? rec.at, freesOf(rootOf(rootId(check))))),
    run: (es) => heldAsPass(b.stateDir, async () => {
      if (readRecord(b.stateDir)?.at !== rec.at) return []; // a pass has read them since
      const r = await health({ state: b.stateDir, slug, now, mayFix: es.map((e) => idOf.get(e.root)) });
      const ran = readRecord(b.stateDir)?.fix_runs ?? {};
      return es.flatMap((e) => {
        const id = idOf.get(e.root);
        // Another batch's pass was at this fix meanwhile, so that batch's record has what it did.
        if (r.fixedElsewhere?.includes(id)) return [];
        if (ran[id]) return { ...e, ...outcome(ran[id]) };
        return { ...e, ...(r.off || r.failing.includes(id) ? { result: 'failed', detail: `its fix was not run: ${r.line}` } : { result: 'cleared', detail: 'the check passed when it was run again' }) };
      });
    }),
  }] : [];
  return { records, todo };
}

// ---- placeholders in a worktree's env files ----------------------------------------------------

// §4 Env files and Env placeholder prefixes, and the main checkout they are copied from.
function envSource() {
  const { envFiles, placeholders } = envRows(E), files = envFileRels(envFiles);
  let main = null;
  try { main = E.repoRoot(); } catch { /* no main checkout to copy from */ }
  return { files, placeholders, main };
}
const text = (f) => { try { return readFileSync(f, 'utf8'); } catch { return null; } };
// The env file `rel` of worktree `wt`, or null where it is missing, or resolves outside the worktree.
function envFile(wt, rel) {
  try { const f = realpathSync(join(wt, rel)); return f.startsWith(`${realpathSync(wt)}${sep}`) ? f : null; } catch { return null; }
}
// The env files of worktree `wt` that lack a placeholder, each { file, rel, names, text } with it put back.
const lostIn = (wt, { files, placeholders, main }) => files.flatMap((rel) => {
  const file = envFile(wt, rel), has = file && text(file), source = text(join(main, rel));
  if (has == null || source == null || file === envFile(main, rel)) return [];
  const r = restorePlaceholders(has, source, placeholders);
  return r.names.length ? [{ file, rel, ...r }] : [];
});

function envs({ slug, mine, rows }) {
  if (!rows.files.length || !rows.main) return { records: [], todo: [] };
  const named = (lost) => lost.map((l) => `${l.names.join(', ')} in ${l.rel}`).join('; ');
  const todo = mine.flatMap((b) => Object.values(b.q?.tickets ?? {}).filter((t) => RESTING.has(t?.state) && t.worktree && existsSync(t.worktree)).flatMap((t) => {
    const found = lostIn(t.worktree, rows);
    if (!found.length) return [];
    return [{
      entries: [entry({ root: `env:${slug}:${t.key}`, kind: 'env', key: t.key, batch: b.batch, action: `put the placeholder values back in ${t.key}'s worktree`, inputs: print('env', t.worktree, named(found)) })],
      // Read again once no pass can start a worker there: one may have since, and stripped the file anew.
      run: (es) => heldAsPass(b.stateDir, () => {
        const is = readQueue(b.queue).tickets?.[t.key];
        const lost = RESTING.has(is?.state) && is.worktree === t.worktree ? lostIn(t.worktree, rows) : [];
        for (const l of lost) writeTextAtomic(l.file, l.text, { mode: statSync(l.file).mode & 0o777 });
        return lost.length ? es.map((e) => ({ ...e, result: 'cleared', detail: `put back ${named(lost)}` })) : [];
      }),
    }];
  }));
  return { records: [], todo };
}

// ---- the put-off register ----------------------------------------------------------------------

function registers({ slug, mine, now }) {
  const line = (b, inputs) => entry({ root: `register:${slug}:${nameOf(b)}`, kind: 'register', key: `put-off register ${nameOf(b)}`, batch: b.batch, action: `merge the duplicate lines of the ${nameOf(b)} put-off register`, inputs });
  const done = (merged) => ({ result: 'cleared', detail: `merged ${merged} duplicate line(s)` });
  const records = mine.flatMap((b) => registerMerges(b.stateDir).filter((m) => now - Date.parse(m.at) < DAY_MS).map((m) => ({ ...line(b, print('register', m.at)), ...done(m.merged) })));
  const todo = mine.flatMap((b) => {
    const reg = readRegister(b.stateDir, { write: false, now });
    if (!reg.ok || !reg.merged) return [];
    return [{
      entries: [line(b, print('register', reg.merged, statSync(notNowPath(b.stateDir)).mtimeMs))],
      run: (es) => {
        const r = readRegister(b.stateDir, { now });
        // Keyed as its merge line in the register is, so a later step does not record it a second time.
        const did = r.ok && r.written ? { ...done(r.merged), inputs: print('register', new Date(now).toISOString()) } : { result: 'failed', detail: r.why ?? 'the register could not be written' };
        return es.map((e) => ({ ...e, ...did }));
      },
    }];
  });
  return { records, todo };
}

// ---- tickets, PRs and refused candidates -------------------------------------------------------

// The parts that read Jira, git and the last admits, each on its own: one that fails is named in `unread`
// and keeps none of the rest back.
function ticketParts(at) {
  const { slug, mine } = at, dir = E.batchPaths(slug).state, unread = [];
  const part = (what, look) => { try { return look(); } catch (e) { unread.push(`${what} could not be looked at: ${String(e?.message ?? e).split('\n')[0]}`); return { records: [], todo: [] }; } };
  let root = null;
  try { root = E.repoRoot(); } catch { /* no main checkout to read PRs from */ }
  const parts = [
    part('repeated ticket fields', () => fieldRepairs({ ...at, dir, refused: refusedKeys(mine) })),
    part('PRs that change one counter', () => counterTickets({ ...at, dir, root })),
    part('refused candidates', () => backlogActs({ ...at, dir })),
  ];
  return { parts, unread };
}

// ---- the step's own ----------------------------------------------------------------------------

const viewOf = (batches, slug, now) => buildView(batches, { now, slugs: [slug], ...graphOptions() }).repos.find((r) => r.slug === slug);

// `view` is the repo's map, and `past` the ledger's lines. A driver that ended since the map was built is
// not in it yet, so a root it lacks is looked for in one built now.
export function tierOne({ slug, view, past, now = Date.now(), batches = loadBatches().batches, fixes = healthFixes(), rows = envSource(), globs = generatedGlobs(), idle = [], wanted = [] }) {
  let fresh = null;
  const rootOf = (id) => view?.roots.find((r) => r.id === id) ?? (fresh ??= viewOf(batches, slug, now)).roots.find((r) => r.id === id) ?? null;
  const at = { slug, view, batches, mine: batches.filter((b) => b.repo === slug), rootOf, past, now, fixes, rows, globs, idle, wanted };
  const had = new Set(past.filter((e) => e.result && e.result !== 'asked').map(lineKey));
  const isNew = (e) => !had.has(lineKey(e));
  // A driver's ask and its clearing share their inputs, so one cleared before is not taken for this one. So do
  // a PR's opening and the clearing it brings.
  const { parts, unread } = ticketParts(at);
  const driver = drivers(at), designs = designCopies({ slug, past, main: rows.main, now });
  const rest = [generated(at), checks(at), envs(at), registers(at), { records: [], todo: designs.todo }, ...parts];
  return {
    unread,
    records: [...driver.records, ...designs.records, ...rest.flatMap((p) => p.records).filter(isNew).map((r) => (r.line ? r.line() : r))],
    todo: [...driver.todo, ...rest.flatMap((p) => p.todo).map((a) => ({ ...a, entries: a.entries.filter(isNew) })).filter((a) => a.entries.length)],
  };
}

// A driver's start is one repair, however many batches it is asked for, and so is a PR, whatever it removes.
export function actsMade(past, tick) {
  const mine = tick == null ? [] : past.filter((e) => e.result && e.tick === tick);
  return new Set(mine.map((e) => (['asked', 'opened'].includes(e.result) ? `${e.result} ${e.at}` : lineKey(e)))).size;
}

export async function takeActs({ records, todo, made = 0 }) {
  const entries = [...records];
  let room = Math.max(0, MAX_ACTS - made - records.length), left = 0, driver = false;
  for (const a of todo) {
    const wants = a.split ? a.entries.length : 1, take = Math.min(wants, room);
    if (!take) { left += wants; continue; }
    const mine = a.split ? a.entries.slice(0, take) : a.entries; // cut-ok: a list
    let done;
    try { done = await a.run(mine); } catch (e) { done = mine.map((x) => ({ ...x, result: 'failed', detail: String(e?.message ?? e).split('\n')[0] })); }
    if (!done) { left += wants; continue; }
    left += wants - take;
    if (!done.length) continue;
    room -= take;
    driver ||= a.driver === true;
    entries.push(...done);
  }
  return { entries, driver, left };
}
