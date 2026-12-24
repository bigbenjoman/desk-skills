// What the unblock pass (unblock-pass.mjs) does itself about a repo's roots, with no one asked: four
// mechanical repairs, none of which touches a product repo's code.
//   driver    a batch with unmerged PRs has no live merge driver: the supervisor is asked to start the
//             repo's one driver, which serves every batch. Cleared once a later step finds it running
//   health    a failing check with a §4 Health fixes command: a pass runs it once per failure streak
//             (health.mjs), which is recorded here. Where no pass has read the checks for HEALTH_TTL_MS, as
//             in a batch at rest, the checks are run here, under that same rule
//   env       a ticket's kept worktree whose env file has lost a placeholder value to an earlier copy
//             (env-secrets.mjs): put back from the main checkout's file, never while a worker runs there
//   register  duplicate lines in a batch's put-off register (not-now.mjs): merged
//
//   tierOne({ slug, view, past, now })  -> { records, todo }, reading only:
//     records  ledger lines for what desk's own repairs have already done and the ledger does not hold
//     todo     what is left to do, [{ entries, run }]: `entries` the ledger's lines without time, mode or
//              result, one per root it clears, and `run()` -> { result, detail, inputs?, driver? }
//   takeActs({ records, todo })         -> { entries, driver, left }: takes them, at most MAX_ACTS with
//              what is already done, and gives the lines with their results. `driver`: start the driver;
//              `left`: how many wait for the next tick
// A `result` is asked (the driver, not yet seen running), cleared or failed. A failed try is not made again
// while its `inputs` stand.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import * as E from './desk-env.mjs';
import { writeTextAtomic } from './dir-lock.mjs';
import { PLACEHOLDER_PREFIXES, restorePlaceholders } from './env-secrets.mjs';
import { HEALTH_TTL_MS, health, healthFixes, readRecord } from './health.mjs';
import { notNowPath, readRegister, registerMerges } from './not-now.mjs';
import { buildView } from './unblock-view.mjs';
import { graphOptions, loadBatches } from './wait-graph.mjs';

export const MAX_ACTS = 3;
// Asks for the driver in a row, none of which was seen to bring it up, before the pass stops asking for a day.
const DRIVER_TRIES = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

const print = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16); // cut-ok: a hash
const NONE = { startable: [], closes: [] };
const entry = (e) => ({ trigger: 'tick', batch: null, act: null, who: 'desk', authority: 'desk-auto', desk_may_act: 'yes', frees: NONE, since: null, ...e });
const freesOf = (r) => (r ? { startable: r.frees.startable, closes: r.frees.closes } : NONE);
const nameOf = (b) => b.batch ?? 'standing';

// ---- the merge driver --------------------------------------------------------------------------

const live = (slug, b) => E.mergeDriverHolder(b.stateDir) != null || E.mergeDriverHolder(E.batchPaths(slug).state, E.REPO_DRIVER_LOCK) != null;

function drivers({ slug, mine, rootOf, past, now }) {
  const of = (b) => past.filter((e) => e.result && e.root === `driver:${slug}:${nameOf(b)}`);
  // The asks since the last one seen to work.
  const asks = (b) => { const l = of(b); return l.slice(l.findLastIndex((e) => e.result === 'cleared') + 1).filter((e) => e.result === 'asked' && now - Date.parse(e.at) < DAY_MS); };
  const records = mine.filter((b) => asks(b).length && live(slug, b)).map((b) => {
    const { at: _, mode: _m, ...e } = asks(b).at(-1);
    return { ...e, result: 'cleared', detail: 'the merge driver is running' };
  });
  const entries = mine.filter((b) => b.driver?.state === 'dead' && asks(b).length < DRIVER_TRIES).flatMap((b) => {
    const r = rootOf(`driver:${slug}:${nameOf(b)}`);
    return r ? [entry({ root: r.id, kind: r.kind, key: r.key, batch: r.batch, action: r.action, frees: freesOf(r), since: r.since, inputs: print('driver', r.action) })] : [];
  });
  return { records, todo: entries.length ? [{ entries, run: () => ({ result: 'asked', detail: 'asked the supervisor to start it', driver: true }) }] : [] };
}

// ---- failing checks ----------------------------------------------------------------------------

function checks({ slug, batches, mine, rootOf, now, fixes }) {
  // The repo's newest record, the one the map reads its health roots from.
  const b = mine.filter((x) => Number.isFinite(Date.parse(x.health?.at ?? ''))).sort((x, y) => Date.parse(y.health.at) - Date.parse(x.health.at))[0];
  if (!b) return { records: [], todo: [] };
  const rec = b.health, runs = rec.fix_runs ?? {}, holding = Array.isArray(rec.holding) ? rec.holding : [];
  const line = (id, command, since, frees) => entry({ root: `health:${slug}:${id}`, kind: 'health', key: `health ${id}`, action: `run the configured fix for the ${id} check (${command})`, frees, since, inputs: print('health', id, since) });
  // What a check that has passed since was holding: the map as it would be with that check still failing.
  const heldBy = (id, since) => {
    const failing = Object.create(b, { health: { value: { ...rec, holding: [...new Set([...holding, id])], since: { ...rec.since, [id]: since } } } });
    return freesOf(viewOf(batches.map((x) => (x === b ? failing : x)), slug, now).roots.find((r) => r.id === `health:${slug}:${id}`));
  };
  const outcome = (f) => ({ result: f.passed ? 'cleared' : 'failed', detail: f.tried });
  const records = Object.entries(runs).filter(([, f]) => now - Date.parse(f.at) < DAY_MS)
    .map(([id, f]) => ({ line: () => ({ ...line(id, f.command, f.since, f.passed ? heldBy(id, f.since) : freesOf(rootOf(`health:${slug}:${id}`))), ...outcome(f) }), root: `health:${slug}:${id}`, inputs: print('health', id, f.since) }));
  const stale = now - Date.parse(rec.at) >= HEALTH_TTL_MS;
  const todo = fixes.filter(({ check }) => stale && holding.includes(check) && !runs[check]).map(({ check, command }) => ({
    entries: [line(check, command, rec.since?.[check] ?? rec.at, freesOf(rootOf(`health:${slug}:${check}`)))],
    run: async () => {
      const r = await health({ state: b.stateDir, slug, now });
      const f = readRecord(b.stateDir)?.fix_runs?.[check];
      if (f) return outcome(f);
      return r.off || r.failing.includes(check) ? { result: 'failed', detail: `its fix was not run: ${r.line}` } : { result: 'cleared', detail: 'the check passed when it was run again' };
    },
  }));
  return { records, todo };
}

// ---- placeholders in a worktree's env files ----------------------------------------------------

// §4 Env files and Env placeholder prefixes, as copy-env.sh reads them.
function envRows() {
  const list = (id) => { const v = E.configValues(id); return v == null ? null : [].concat(v).filter((x) => !E.isNone(x)); };
  try {
    const files = (list('env-files') ?? []).filter((f) => !f.startsWith('/') && !f.split('/').includes('..'));
    return { files, placeholders: list('env-placeholders') ?? PLACEHOLDER_PREFIXES, main: files.length ? E.repoRoot() : null };
  } catch { return { files: [], placeholders: [], main: null }; }
}
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return null; } };
// The env file `rel` of worktree `wt`, or null where it is missing, or resolves outside the worktree.
function envFile(wt, rel) {
  try { const f = realpathSync(join(wt, rel)); return f.startsWith(`${realpathSync(wt)}${sep}`) ? f : null; } catch { return null; }
}
const RESTING = new Set(['queued', 'triaged', 'parked', 'failed']);

function envs({ slug, mine, rows }) {
  if (!rows.files.length || !rows.main) return { records: [], todo: [] };
  const todo = mine.flatMap((b) => Object.values(b.q?.tickets ?? {}).filter((t) => RESTING.has(t?.state) && t.worktree && existsSync(t.worktree)).flatMap((t) => {
    const lost = rows.files.flatMap((rel) => {
      const file = envFile(t.worktree, rel), text = file && read(file), source = read(join(rows.main, rel));
      if (text == null || source == null || file === envFile(rows.main, rel)) return [];
      const r = restorePlaceholders(text, source, rows.placeholders);
      return r.names.length ? [{ file, rel, ...r }] : [];
    });
    if (!lost.length) return [];
    const names = lost.map((l) => `${l.names.join(', ')} in ${l.rel}`).join('; ');
    return [{
      entries: [entry({ root: `env:${slug}:${t.key}`, kind: 'env', key: t.key, batch: b.batch, action: `put the placeholder values back in ${t.key}'s worktree`, inputs: print('env', t.worktree, names) })],
      run: () => {
        for (const l of lost) writeTextAtomic(l.file, l.text, { mode: statSync(l.file).mode & 0o777 });
        return { result: 'cleared', detail: `put back ${names}` };
      },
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
      run: () => {
        const r = readRegister(b.stateDir, { now });
        // Keyed as its merge line in the register is, so a later step does not record it a second time.
        return r.ok && r.written ? { ...done(r.merged), inputs: print('register', new Date(now).toISOString()) } : { result: 'failed', detail: r.why ?? 'the register could not be written' };
      },
    }];
  });
  return { records, todo };
}

// ---- the step's own ----------------------------------------------------------------------------

const viewOf = (batches, slug, now) => buildView(batches, { now, slugs: [slug], ...graphOptions() }).repos.find((r) => r.slug === slug);

// `view` is the repo's map, and `past` the ledger's lines. A driver that ended since the map was built is
// not in it yet, so a root it lacks is looked for in one built now.
export function tierOne({ slug, view, past, now = Date.now(), batches = loadBatches().batches, fixes = healthFixes(), rows = envRows() }) {
  let fresh = null;
  const rootOf = (id) => view?.roots.find((r) => r.id === id) ?? (fresh ??= viewOf(batches, slug, now)).roots.find((r) => r.id === id) ?? null;
  const at = { slug, batches, mine: batches.filter((b) => b.repo === slug), rootOf, past, now, fixes, rows };
  const parts = [drivers(at), checks(at), envs(at), registers(at)];
  const had = new Set(past.filter((e) => e.result && e.result !== 'asked').map((e) => `${e.root}\n${e.inputs}`));
  const isNew = (e) => !had.has(`${e.root}\n${e.inputs}`);
  return {
    // A driver's ask and its clearing share their inputs, so one cleared before is not taken for this one.
    records: parts.flatMap((p, i) => (i === 0 ? p.records : p.records.filter(isNew).map((r) => (r.line ? r.line() : r)))),
    todo: parts.flatMap((p, i) => (i === 0 ? p.todo : p.todo.filter((a) => a.entries.some(isNew)))),
  };
}

export async function takeActs({ records, todo }) {
  const take = todo.slice(0, Math.max(0, MAX_ACTS - records.length)), entries = [...records]; // cut-ok: a list
  let driver = false;
  for (const a of take) {
    let r;
    try { r = await a.run(); } catch (e) { r = { result: 'failed', detail: String(e?.message ?? e).split('\n')[0] }; }
    const { driver: asked, ...said } = r;
    driver ||= asked === true;
    entries.push(...a.entries.map((e) => ({ ...e, ...said })));
  }
  return { entries, driver, left: todo.length - take.length };
}
