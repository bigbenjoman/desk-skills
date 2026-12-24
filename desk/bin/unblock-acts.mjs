// What the unblock pass (unblock-pass.mjs) does itself about a repo's roots, with no one asked: four
// mechanical repairs, none of which touches a product repo's code.
//   driver    a batch with unmerged PRs has no live merge driver: the supervisor is asked to start the
//             repo's one driver, which serves every batch. Cleared once a later step finds it running. None
//             is asked for where the batch's last pass found it idle, its PRs merged or closed (foundIdle)
//   health    a failing check with a §4 Health fixes command: a pass runs it once per failure streak
//             (health.mjs), which is recorded here. Where no pass has read the checks for HEALTH_TTL_MS, as
//             in a batch at rest, the checks are run here, under that same rule
//   env       a ticket's kept worktree whose env file has lost a placeholder value to an earlier copy
//             (env-secrets.mjs): put back from the main checkout's file, never while a worker runs there
//   register  duplicate lines in a batch's put-off register (not-now.mjs): merged
//
//   tierOne({ slug, view, past, now, idle })  -> { records, todo }, reading only; `idle` names the batches a
//              pass has just found idle, whose state may not record it yet:
//     records  ledger lines for what desk's own repairs have already done and the ledger does not hold
//     todo     what is left to do, [{ entries, run, split?, driver? }]: `entries` the ledger's lines without
//              time, mode or result, and `run(entries)` -> those lines with theirs ([] where nothing is left
//              to do), or null where a pass holds the batch and it waits. It is one repair however many roots
//              it clears, but with `split` one for each line, and may be given only the first of them.
//              `driver`: it asks for the merge driver
//   takeActs({ records, todo })         -> { entries, driver, left }: takes them, at most MAX_ACTS with
//              what is already done, though the driver's ask, first of them, never waits, and gives the lines
//              with their results. `driver`: start the driver; `left`: how many wait for the next tick
//   driverStarts({ slug, past, since, idle, wanted }) -> the lines of a driver start the step did not ask for
// A `result` is asked (the driver, not yet seen running), cleared or failed. A failed try is not made again
// while its `inputs` stand.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { readQueue } from './batch-state.mjs';
import { driverOwed, foundIdle } from './batches.mjs';
import { envRows } from './codex-publish.mjs';
import * as E from './desk-env.mjs';
import { envFileRels } from './desk-lines.mjs';
import { tryLockFile, unlockFile, writeTextAtomic } from './dir-lock.mjs';
import { restorePlaceholders } from './env-secrets.mjs';
import { HEALTH_TTL_MS, health, healthFixes, readRecord, standingFix } from './health.mjs';
import { notNowPath, readRegister, registerMerges } from './not-now.mjs';
import { buildView } from './unblock-view.mjs';
import { graphOptions, loadBatches } from './wait-graph.mjs';

export const MAX_ACTS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

const print = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16); // cut-ok: a hash
const NONE = { startable: [], closes: [] };
const entry = (e) => ({ trigger: 'tick', batch: null, act: null, who: 'desk', authority: 'desk-auto', desk_may_act: 'yes', frees: NONE, since: null, ...e });
const freesOf = (r) => (r ? { startable: r.frees.startable, closes: r.frees.closes } : NONE);
const nameOf = (b) => b.batch ?? 'standing';

// `fn` with the batch at `stateDir` held as a pass holds it, so none starts a worker or runs its checks
// meanwhile. -> null where a pass holds it already.
async function heldAsPass(stateDir, fn) {
  const file = join(stateDir, 'orchestrator.lock');
  if (tryLockFile(file, { by: 'unblock-pass.mjs' }) !== true) return null;
  try { return await fn(); } finally { unlockFile(file); }
}

// ---- the merge driver --------------------------------------------------------------------------

const live = (slug, b) => E.mergeDriverHolder(b.stateDir) != null || E.mergeDriverHolder(E.batchPaths(slug).state, E.REPO_DRIVER_LOCK) != null;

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

function drivers({ slug, mine, rootOf, past, now, idle }) {
  // The last ask since one was seen to work.
  const asked = (b) => {
    const last = past.findLast((e) => e.result && e.root === `driver:${slug}:${nameOf(b)}`);
    return last?.result === 'asked' && now - Date.parse(last.at) < DAY_MS ? last : null;
  };
  const records = mine.filter((b) => asked(b) && live(slug, b)).map((b) => {
    const { at: _, mode: _m, ...e } = asked(b);
    return { ...e, result: 'cleared', detail: 'the merge driver is running' };
  });
  const entries = stopped({ slug, mine, rootOf, idle });
  return { records, todo: entries.length ? [{ entries, driver: true, run: (es) => es.map((e) => ({ ...e, result: 'asked', detail: 'asked the supervisor to start it' })) }] : [] };
}

// The lines of a driver start the supervisor is about to make, for the batches with none of theirs in the
// ledger since `since` (ms), when its round began: the step has not asked for those.
export function driverStarts({ slug, past, since, now = Date.now(), batches = loadBatches().batches, idle = [], wanted = [] }) {
  let map = null;
  const rootOf = (id) => (map ??= viewOf(batches, slug, now)).roots.find((r) => r.id === id) ?? null;
  const had = new Set(past.filter((e) => e.result === 'asked' && Date.parse(e.at) >= since).map((e) => e.root));
  return stopped({ slug, mine: batches.filter((b) => b.repo === slug), rootOf, idle, wanted }).filter((e) => !had.has(e.root))
    .map((e) => ({ ...e, result: 'asked', detail: 'the supervisor starts it' }));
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
  try { main = files.length ? E.repoRoot() : null; } catch { /* no main checkout to copy from */ }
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
const RESTING = new Set(['queued', 'triaged', 'parked', 'failed']);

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

// ---- the step's own ----------------------------------------------------------------------------

const viewOf = (batches, slug, now) => buildView(batches, { now, slugs: [slug], ...graphOptions() }).repos.find((r) => r.slug === slug);

// `view` is the repo's map, and `past` the ledger's lines. A driver that ended since the map was built is
// not in it yet, so a root it lacks is looked for in one built now.
export function tierOne({ slug, view, past, now = Date.now(), batches = loadBatches().batches, fixes = healthFixes(), rows = envSource(), idle = [] }) {
  let fresh = null;
  const rootOf = (id) => view?.roots.find((r) => r.id === id) ?? (fresh ??= viewOf(batches, slug, now)).roots.find((r) => r.id === id) ?? null;
  const at = { slug, batches, mine: batches.filter((b) => b.repo === slug), rootOf, past, now, fixes, rows, idle };
  const had = new Set(past.filter((e) => e.result && e.result !== 'asked').map((e) => `${e.root}\n${e.inputs}`));
  const isNew = (e) => !had.has(`${e.root}\n${e.inputs}`);
  // A driver's ask and its clearing share their inputs, so one cleared before is not taken for this one.
  const driver = drivers(at), rest = [checks(at), envs(at), registers(at)];
  return {
    records: [...driver.records, ...rest.flatMap((p) => p.records).filter(isNew).map((r) => (r.line ? r.line() : r))],
    todo: [...driver.todo, ...rest.flatMap((p) => p.todo).map((a) => ({ ...a, entries: a.entries.filter(isNew) })).filter((a) => a.entries.length)],
  };
}

export async function takeActs({ records, todo }) {
  const entries = [...records];
  let room = Math.max(0, MAX_ACTS - records.length), left = 0, driver = false;
  for (const a of todo) {
    // The supervisor starts a stopped driver in this tick however much else was done, so its ask never waits.
    const wants = a.split ? a.entries.length : 1, take = a.driver ? 1 : Math.min(wants, room);
    if (!take) { left += wants; continue; }
    const mine = a.split ? a.entries.slice(0, take) : a.entries; // cut-ok: a list
    let done;
    try { done = await a.run(mine); } catch (e) { done = mine.map((x) => ({ ...x, result: 'failed', detail: String(e?.message ?? e).split('\n')[0] })); }
    if (!done) { left += wants; continue; }
    left += wants - take;
    if (!done.length) continue;
    room = Math.max(0, room - take);
    driver ||= a.driver === true;
    entries.push(...done);
  }
  return { entries, driver, left };
}
