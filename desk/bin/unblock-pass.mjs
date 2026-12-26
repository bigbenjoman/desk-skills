#!/usr/bin/env node
// The unblock pass: the supervisor's own step for a repo that sits idle with work queued. It reads the
// unblock map (unblock-view.mjs) and, under config §3b "Unblock pass", says what it would do about each
// root and keeps that in a ledger. At `on` it also takes the repairs desk may make with no one asked
// (unblock-acts.mjs), at most MAX_ACTS a tick; at `report` it only says them, and changes nothing.
//   node unblock-pass.mjs step [--busy] [--tick=<id>] [--idle=<batch>]... [--wanted=<batch>]...
//                                        what it did and would do now: prints JSON { lines, driver? }.
//                                        --busy: a worker runs in one of the repo's batches. --idle: a pass
//                                        just found that batch (`standing`: the standing one) idle, which its
//                                        state may not record. `driver`: the caller is to start the repo's
//                                        merge driver. --tick: names the caller's tick, whose repairs are at
//                                        most MAX_ACTS, whichever of these commands made them
//   node unblock-pass.mjs starting --since=<time> [--tick=<id>] [--idle=<batch>]... [--wanted=<batch>]...
//                                        the supervisor is about to start the merge driver: at `on` keeps a
//                                        line for each batch it is for that no step asked for since <time>, when
//                                        its round began, and prints JSON { lines, hold? }. `hold`: the tick
//                                        has made its MAX_ACTS, so the start waits for the next. --wanted: a
//                                        batch it wants the driver for whatever the batch's PRs say
//   node unblock-pass.mjs push           the one item to push while nothing runs: prints JSON
//                                        { push: {key, text} | null }
// Both are built from the batches' own state, but for the machine's checks where a failing one's fix is due,
// origin's refs where a PR is (unblock-designs.mjs), a red PR's base, fetched from origin where config §3b
// "Unblock pass: tries a day" allows a try, the admit of a refused candidate, and whether a counter has its
// issue already before one is filed. Jira is asked which waiting tickets changed.
//
// Its repairs are looked for on every step. It says what it would do about the other roots where no worker
// has run for "Unblock pass: idle passes" of a batch's passes and a ticket is
// blocked, or, whatever runs, where one root has stood for over "Unblock pass: hours held" holding
// "Unblock pass: tickets held" or more that could start. It then takes every root of the repo but one put
// off or never to clear (`dead`), and one a worker is on already. While one of the repo's queues cannot
// be read it names that queue, does nothing and says nothing of the roots.
//
// The ledger, <repo state>/unblock-ledger.jsonl, has one line per root and what it would do there: { at,
// mode, trigger, root, kind, key, batch, action, act, who, authority, desk_may_act, frees: { startable,
// closes }, since, inputs }. `inputs` hashes what the action rests on (its words, whose it is and the
// question asked), so the same action on the same root is logged once, however often a tick finds it. What
// it did has a line of its own with `result` (asked, opened, raised, cleared, sent or failed), `detail` and
// `tick` too, which the map's already-cleared list is read from (unblock-ledger.mjs), with `diff`, the file
// holding what it discarded, or `pr`, the PR it opened, where there is one. So has a PR it stops trying
// (stopped), one stuck no longer after a try (eased), and a day whose tries are used up (capped), none with a
// `tick`.
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listBatches } from './batches.mjs';
import { clipText } from './cut-text.mjs';
import * as E from './desk-env.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';
import { collect, forInfo } from './needs-you.mjs';
import { itemTicket } from './needs-you-shared.mjs';
import { UNKNOWN_OWNER } from './page-words.mjs';
import { runningSince } from './pass-metrics.mjs';
import { appendTrimmed } from './supervisor-ticks.mjs';
import { actsMade, driverStarts, MAX_ACTS, takeActs, tierOne } from './unblock-acts.mjs';
import { freesOf, print } from './unblock-entry.mjs';
import { didDetail, ledgerFile, ledgerLines, lineKey } from './unblock-ledger.mjs';
import { dailyTries, tierTwo, TRIES_ROW } from './unblock-tries.mjs';
import { unblockView, unreadOf } from './unblock-view.mjs';

const HOUR_MS = 60 * 60 * 1000;

// ---- what it would do ----------------------------------------------------------------------------

// Config §3b "Unblock pass": off, report or on, or null where it is unset or anything else, which reports
// nothing, as `off` does, but still sends the push below.
export const passMode = (raw) => { const v = String(raw ?? '').trim().toLowerCase(); return ['off', 'report', 'on'].includes(v) ? v : null; };

// Each threshold row and what it reads as unset, or as anything but a number.
const LIMITS = { idlePasses: ['unblock-idle-passes', 2], heldTickets: ['unblock-held-tickets', 3], heldHours: ['unblock-held-hours', 4] };
export const passLimits = (read) => Object.fromEntries(Object.entries(LIMITS).map(([name, [id, unset]]) => {
  const raw = String(read(id) ?? '').trim(), n = Number(raw);
  return [name, raw !== '' && Number.isFinite(n) && n >= 0 ? n : unset];
}));

// How many passes in a row found no worker in the repo, given each batch's passes ([{ at, running }],
// oldest first): the most any one batch has made since the last batch to run a worker was first seen
// without one, so two batches passed in one round count once. None made before `busyAt` (ms) counts: when
// a step last found a worker of any kind, as a pass's `running` leaves out cloud sessions and base fixes.
export function idlePasses(batches, busyAt = -Infinity) {
  const from = Math.max(busyAt, ...batches.map((passes) => {
    const last = passes.findLastIndex((p) => p.running > 0);
    return last < 0 ? -Infinity : passes[last + 1]?.at ?? passes[last].at + 1;
  }));
  return Math.max(0, ...batches.map((passes) => passes.filter((p) => p.at >= from).length));
}

const NAMED = 5;
const names = (keys) => `${keys.slice(0, NAMED).join(', ')}${keys.length > NAMED ? ` and ${keys.length - NAMED} more` : ''}`;
const hoursOf = (r, now) => (now - Date.parse(r.since ?? '')) / HOUR_MS;

function freesWords(r, now) {
  const { startable, closes } = r.frees, only = closes.filter((k) => !startable.includes(k)), hours = hoursOf(r, now);
  return [startable.length && `lets ${startable.length} start (${names(startable)})`, only.length && `closes ${only.length} (${names(only)})`, hours >= 0 && `standing ${Math.floor(hours)} h`].filter(Boolean).join(', ');
}
function wouldLine(r, now) {
  const does = r.desk_may_act === 'yes' ? r.action : r.desk_may_act === 'ask' ? `${r.action}, after your yes`
    : `ask ${r.who === UNKNOWN_OWNER ? 'its owner (unknown)' : r.who} to ${r.action}`;
  const frees = freesWords(r, now);
  return `would do: ${does}${frees ? `: ${frees}` : ''}`;
}
const DID = { asked: 'asked for', opened: 'opened', raised: 'put on needs-you', cleared: 'cleared', failed: 'failed', sent: 'sent', stopped: 'stopped, now in Needs you', eased: 'stuck no longer', capped: 'capped' };
function didLine(e, now) {
  const frees = e.result === 'cleared' ? freesWords(e, NaN) : freesWords(e, now), said = didDetail(e);
  return `${DID[e.result]}: ${e.action}${said ? ` (${said})` : ''}${frees ? `: ${frees}` : ''}`;
}

// What the pass would do for `repo` (an unblock-view.mjs repo): { why, entries }, `why` null where nothing
// sets it off, and `entries` the ledger's lines without their time and mode. `busy`: a worker runs now;
// `busyAt`: when a step last found one.
export function wouldDo({ repo, busy, busyAt, passes, limits, now }) {
  const roots = repo.roots.filter((r) => !r.dead && r.state !== 'running');
  const idle = busy ? 0 : idlePasses(passes, busyAt);
  const held = roots.find((r) => r.frees.startable.length >= limits.heldTickets && hoursOf(r, now) > limits.heldHours);
  const trigger = !busy && idle >= limits.idlePasses && repo.items.length ? 'idle' : held ? 'held' : null;
  if (!trigger) return { why: null, entries: [] };
  return {
    why: trigger === 'idle' ? `no worker for ${idle} pass(es), ${repo.items.length} ticket(s) blocked`
      : `${held.label} has held ${held.frees.startable.length} ticket(s) that could start for ${Math.floor(hoursOf(held, now))} h`,
    entries: roots.map((r) => ({
      trigger, root: r.id, kind: r.kind, key: r.key, batch: r.batch, action: r.action, act: r.act, who: r.who, authority: r.authority, desk_may_act: r.desk_may_act,
      frees: freesOf(r), since: r.since,
      inputs: print(r.action, r.authority, r.question),
    })),
  };
}

const LEDGER_KEEP = 5000;
// Keeps the `entries` the ledger `file` does not hold yet, and gives them back.
export function logNew(file, entries, { mode, now }) {
  return withDirLock(`${file}.lock`, () => {
    const had = new Set(ledgerLines(file).map(lineKey));
    const fresh = entries.filter((e) => !had.has(lineKey(e)));
    for (const e of fresh) appendTrimmed(file, { at: new Date(now).toISOString(), mode, ...e }, LEDGER_KEEP);
    return fresh;
  });
}
// Keeps what the tick `tick` did, every line of it.
function logDone(file, entries, { mode, now, tick }) {
  if (entries.length) withDirLock(`${file}.lock`, () => { for (const e of entries) appendTrimmed(file, { at: new Date(now).toISOString(), mode, ...e, ...(tick ? { tick } : {}) }, LEDGER_KEEP); });
}

// The repairs desk may make unasked, then the review and fix tries it may send (unblock-tries.mjs), taken at
// `on` and only said at `report`: { lines, driver, roots }, `roots` those they are about, which the step says
// nothing more of.
async function repairs({ slug, repo, file, mode, now, idle, wanted, tick }) {
  const past = ledgerLines(file);
  // At `report` a driver the supervisor wants is not said: it starts that one whatever this row holds.
  const found = tierOne({ slug, view: repo, past, now, idle, wanted: mode === 'on' ? wanted : [] });
  const tries = tierTwo({ slug, view: repo, past, now, cap: dailyTries(E.configValue(TRIES_ROW)) });
  const todo = [...found.todo, ...tries.todo], about = (entries) => new Set(entries.map((e) => e.root));
  if (mode !== 'on') {
    const entries = todo.flatMap((a) => a.entries);
    return { lines: [...logNew(file, entries, { mode, now }).map((e) => wouldLine(e, now)), ...found.unread], driver: false, roots: about(entries) };
  }
  const { entries, driver, left } = await takeActs({ records: found.records, todo, made: actsMade(past, tick) });
  // Dated once they are made: the map this step read still has the roots they cleared (withHistory).
  logDone(file, entries, { mode, now: Date.now(), tick });
  // Neither is one of the tick's repairs. A stop not written is tried again on the next tick.
  const stops = tries.stops.filter((s) => s.write() == null).map((s) => s.entry).filter(Boolean);
  const said = logNew(file, [...stops, ...(tries.capped ? [tries.capped] : [])], { mode, now });
  return { lines: [...[...entries, ...said].map((e) => didLine(e, now)), ...(left ? [`${left} more repair(s) wait for the next tick`] : []), ...found.unread], driver, roots: about(entries) };
}

// When a step last found a worker running, in ms, from <repo state>/unblock-busy.json: { at }.
function lastBusy(file) {
  try { const at = Date.parse(JSON.parse(readFileSync(file, 'utf8')).at); return Number.isFinite(at) ? at : -Infinity; } catch { return -Infinity; }
}

// The passes a step counts over: a batch at rest still makes one every half hour while anything is parked.
const PASS_WINDOW_MS = 24 * HOUR_MS;
async function step({ busy, idle, wanted, tick, now = Date.now() }) {
  const mode = passMode(E.configValue('unblock-pass'));
  if (mode == null || mode === 'off') return { lines: [] };
  const slug = E.repoSlug(), view = unblockView({ now }), repo = view.repos.find((r) => r.slug === slug);
  // A queue of this repo's the map could not read: its tickets are missing from the map, so a root may be
  // wrong, and whether a worker runs there is not known.
  const unread = unreadOf(view.unread, slug);
  const dir = E.repoStateOf(E.stateDir()), busyFile = join(dir, 'unblock-busy.json');
  mkdirSync(dir, { recursive: true });
  if (busy || unread.length) writeJsonAtomic(busyFile, { at: new Date(now).toISOString() });
  if (unread.length) return { lines: [`nothing said of the repo's roots, as a queue could not be read: ${unread.join('; ')}`] };
  if (!repo) return { lines: [] };
  const file = ledgerFile(dir), did = await repairs({ slug, repo, file, mode, now, idle, wanted, tick });
  const passes = busy ? [] : listBatches(slug).map((b) => runningSince(b.state, now - PASS_WINDOW_MS));
  const { why, entries } = wouldDo({ repo, busy, busyAt: lastBusy(busyFile), passes, limits: passLimits(E.configValue), now });
  const fresh = logNew(file, entries.filter((e) => !did.roots.has(e.root)), { mode, now });
  const roots = new Map(repo.roots.map((r) => [r.id, r]));
  const would = fresh.length ? [`${why} (${mode}, nothing done)`, ...fresh.map((e) => wouldLine(roots.get(e.root), now))] : [];
  return { lines: [...did.lines, ...would], ...(did.driver ? { driver: true } : {}) };
}

// Records at `on` that the supervisor is starting the merge driver, for each batch it is started for that no
// step has asked for since `since`: { lines }, what the ledger now says, with `hold` where the tick has made its
// repairs and the start waits. A queue that cannot be read keeps no other batch's line back.
function starting({ since, idle, wanted, tick, now = Date.now() }) {
  const mode = passMode(E.configValue('unblock-pass'));
  if (mode !== 'on') return { lines: [] };
  const dir = E.repoStateOf(E.stateDir()), file = ledgerFile(dir);
  mkdirSync(dir, { recursive: true });
  const { entries, hold } = driverStarts({ slug: E.repoSlug(), past: ledgerLines(file), since, tick, now, idle, wanted });
  if (hold) return { lines: [`the merge driver's start waits for the next tick, as this one has made ${MAX_ACTS} repairs`], hold };
  logDone(file, entries, { mode, now, tick });
  return { lines: entries.map((e) => didLine(e, now)) };
}

// ---- the one item pushed while nothing runs --------------------------------------------------------

// Of what needs the person in this repo (needs-you.mjs collect), those waiting UNBLOCK_AFTER_MS or more,
// the one holding the most tickets (a base sync, which freezes every spawn, holds them all), ties in
// collect's own order. The supervisor's idle check-in asks for it only while no worker runs in any of the
// repo's batches, and sends it once per key.
export const UNBLOCK_AFTER_MS = 2 * HOUR_MS;
const NEED_CHARS = 200;

// When the item started waiting on the person: a failed ticket from its failure (collect dates it from
// when it was added), unknown when that was not recorded; anything else from collect's `since`.
const waitStart = (i) => {
  if (i.t?.state !== 'failed') return i.since;
  const at = Date.parse(i.t.failed?.at ?? '');
  return Number.isFinite(at) ? at : null;
};
const held = (i) => (i.holdsAll ? Infinity : i.behind ?? 0);

// Of `items` (collect's, already ranked) in repo `slug` waiting UNBLOCK_AFTER_MS by `now`, the first
// holding the most tickets, or null. An item queued for an interactive session (a browser read), or
// listed for information only (forInfo), is never pushed.
export function pickUnblock(items, slug, now) {
  let best = null;
  for (const i of items) {
    const since = waitStart(i);
    if (i.queued || forInfo(i) || i.r?.slug !== slug || !Number.isFinite(since) || now - since < UNBLOCK_AFTER_MS) continue;
    if (!best || held(i) > held(best)) best = i;
  }
  return best;
}

// Its push, keyed by the item and when its wait started, so a new park on the same ticket is a new key.
export function unblockPush(i, now) {
  const since = waitStart(i);
  const hours = Math.floor((now - since) / HOUR_MS);
  const behind = i.behind ?? 0;
  const holds = i.holdsAll ? 'every ticket waiting to spawn held behind it'
    : behind ? `${behind} ticket${behind === 1 ? '' : 's'} held behind it` : 'no ticket held behind it';
  const need = String(i.need ?? '').replace(/\s+/g, ' ').trim();
  const cut = clipText(need, NEED_CHARS);
  const ticket = itemTicket(i);
  return {
    key: `unblock:${i.r.word}:${i.t.key}:${i.kind}:${since}`,
    text: `Nothing is running. Answer ${ticket ?? 'this'} first (${holds}, waiting ${hours} h): ${cut}`,
  };
}

function push(now = Date.now()) {
  if (passMode(E.configValue('unblock-pass')) === 'off') return { push: null };
  const slug = E.repoSlug();
  const i = pickUnblock(collect({ now, reads: null, ciRed: null }).items, slug, now);
  return { push: i ? unblockPush(i, now) : null };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

const usage = () => {
  console.error('usage: unblock-pass.mjs step [--busy] [--tick=<id>] [--idle=<batch>]... [--wanted=<batch>]... | starting --since=<time> [--tick=<id>] [--idle=<batch>]... [--wanted=<batch>]... | push');
  process.exit(2);
};
// What each subcommand runs, given its arguments and the options read from them. -> what to print
export const SUBCOMMANDS = {
  step(rest, { idle, wanted, tick }) {
    if (!rest.every((a) => a === '--busy' || /^--(tick|idle|wanted)=/.test(a))) usage();
    return step({ busy: rest.includes('--busy'), idle, wanted, tick });
  },
  starting(rest, { idle, wanted, tick, since }) {
    if (!Number.isFinite(since) || !rest.every((a) => /^--(since|tick|idle|wanted)=/.test(a))) usage();
    return starting({ since, idle, wanted, tick });
  },
  push(rest) {
    if (rest.length) usage();
    return push();
  },
};

if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const all = (name) => rest.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.replace(`--${name}=`, ''));
  const opts = { idle: all('idle'), wanted: all('wanted'), tick: all('tick')[0] || null, since: Date.parse(all('since')[0] ?? '') };
  console.log(JSON.stringify(await (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(rest, opts)));
}
