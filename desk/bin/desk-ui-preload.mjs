// Preloading for the desk app: a read the window asks for ahead of the person using it, marked with
// the X-Desk-Preload header, so the screen they go to next is already held when they get there.
//
// A preload reads only local state and the GitHub mirror. It may ask for a ticket's page, the pages of up to
// PAGES_MAX tickets at once (a Queue's rows on and near the screen), a ticket's PR (the read
// held, the mirror's last copy or the last pass's: desk-ui-ticket.mjs held) and a failing job's log
// already held, a Queue, and the Inbox's list as the server holds it; any other path is refused, so a
// preload never reaches Jira, a needs-you list run, the callers report or a live gh. The model reads a
// ticket or a Queue needs run in a child process at the lowest OS priority (nice 19), one at a time
// (desk-ui-offthread.mjs offProcess). One whose request the window has closed is dropped before its read
// starts; one already running holds back no other, and is ended if it is in the way (makePreloader). What
// preloads cost is held to BUDGET_SHARE of one core over any
// hour: past it a preload is refused, one waiting its turn included, until the hour moves on; the reads
// already running then are the most it can go over by. The cost is what each model read cost in
// the child and the CPU the server spent while it answered each preload, both upper bounds. With the
// machine's desk-ui-cache setting off, every preload is refused and the window preloads nothing.
import * as E from './desk-env.mjs';
import { loadOffThread } from './desk-ui-events.mjs';
import { offProcess } from './desk-ui-offthread.mjs';

export const PRELOAD_HEADER = 'x-desk-preload';
export const BEHAVIOUR = 'desk-ui-cache';
// 5% of one core, over a rolling hour.
export const BUDGET_SHARE = 0.05;
export const BUDGET_WINDOW_MS = 60 * 60 * 1000;

export const isPreload = (req) => String(req?.headers?.[PRELOAD_HEADER] ?? '') === '1';

// Whether this machine preloads: the desk-ui-cache behaviour (behaviours.mjs), off unless set on.
export function preloadOn() {
  try { return E.machineBehaviour(BEHAVIOUR).value === 'on'; } catch { return false; }
}

// How many tickets' pages one preload may ask for.
export const PAGES_MAX = 80;

// Whether a preload may read `path` (with `query`, the text after its ?): a ticket, several tickets' pages,
// a ticket's PR, a job log, a Queue, or the Inbox without a settle. Only GET and HEAD.
export function preloadable(path, method = 'GET', query = '') {
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (path === '/api/inbox') return new URLSearchParams(query ?? '').get('settle') !== '1';
  return /^\/api\/repos\/[^/]+(?:\/tickets(?:\/[^/]+(?:\/pr(?:\/jobs\/\d{1,20}\/log)?)?)?)?$/.test(String(path));
}

// The refusals a preload is answered with, as [status, code, message]: the hour's budget is used up, or
// its request was closed before its turn came (which nobody reads).
export const OVER_BUDGET = [429, 'preload_budget', "Preloading has used this hour's CPU budget."];
const DROPPED = [503, 'preload_dropped', 'The window no longer wants this preload.'];
const refused = (refuse) => Object.assign(new Error(refuse[2]), { refuse });

// What preloads have cost, held to BUDGET_SHARE of one core over a rolling BUDGET_WINDOW_MS.
//   spend(ms) records a cost now; over() is whether the budget is used up; spent() the ms in the window.
export function makeBudget({ now = Date.now } = {}) {
  const limit = BUDGET_SHARE * BUDGET_WINDOW_MS;
  const spends = [];
  const trim = () => { const from = now() - BUDGET_WINDOW_MS; while (spends.length && spends[0].at <= from) spends.shift(); };
  const spent = () => { trim(); return spends.reduce((a, s) => a + s.ms, 0); };
  return {
    spend(ms) { if (ms > 0) spends.push({ at: now(), ms }); },
    spent,
    over: () => spent() >= limit,
    limit,
  };
}

// How many model reads run at once: the one somebody waits for, beside one nobody does any more.
const AT_ONCE = 2;

// The server's preloader. `load(now, opts, wanted)` reads as desk-ui-events.mjs loadOffThread does, and
// `pages({ slug, keys, at }, wanted)` the ticket pages of `keys` ({ <key>: page }) from one model read,
// each made by `loader` (a low-priority child; the tests pass a stand-in) and charged to the budget, a
// read that failed included. Reads go in the order asked, one at a time, but a running read `wanted()`
// says nobody waits for gives way: the next starts beside it, in a second child, and where both running
// are such reads the older is ended, with its child. As its turn comes, a read nobody waits for, or one
// past the budget, is not made: it throws an error whose `refuse` is the refusal to answer with. `next()`
// starts what may start now, for when a request closes. `charge(from)` charges the CPU this process has
// spent since `from` (process.cpuUsage()): the server's own part of answering a preload.
//   -> { load, pages, next, charge, over, stop }
export function makePreloader({ loader = null, budget = makeBudget() } = {}) {
  const children = [], idle = [], waiting = [], running = new Set();
  const start = () => {
    const child = loader ?? offProcess(new URL('./desk-ui-events.mjs', import.meta.url).href, 'loadWire');
    children.push(child);
    return child;
  };
  async function read(r) {
    r.child = idle.pop() ?? start();
    r.began = Date.now();
    running.add(r);
    let spent, settle;
    try {
      const { value, cpu_ms } = await r.child(...r.args);
      spent = cpu_ms; settle = () => r.resolve(value);
    } catch (e) { spent = e?.cpu_ms; settle = () => r.reject(e); }
    if (!running.delete(r)) return; // ended by end(), which settled it
    budget.spend(spent ?? 0);
    settle();
    idle.push(r.child);
    next();
  }
  // Ends running read `r` and its child, charged the time it ran, as no figure of the child's comes back.
  function end(r) {
    running.delete(r);
    children.splice(children.indexOf(r.child), 1);
    budget.spend(Date.now() - r.began);
    r.reject(refused(DROPPED));
    r.child.stop?.();
  }
  function next() {
    while (waiting.length) {
      const [r] = waiting;
      const refuse = !r.wanted() ? DROPPED : budget.over() ? OVER_BUDGET : null;
      if (!refuse && [...running].some((x) => x.wanted())) return;
      // Nobody waits for any read running: with no room beside them, the oldest ends.
      if (!refuse && running.size >= AT_ONCE) { end(running.values().next().value); continue; }
      waiting.shift();
      if (refuse) r.reject(refused(refuse));
      else read(r);
    }
  }
  const inTurn = (wanted) => (...args) => new Promise((resolve, reject) => {
    waiting.push({ wanted, args, resolve, reject });
    next();
  });
  return {
    load: (now = Date.now(), opts = {}, wanted = () => true) => loadOffThread(now, opts, inTurn(wanted)),
    pages: async (pages, wanted = () => true) => (await inTurn(wanted)(pages.at, null, { pages })).pages,
    next,
    charge(from) { const d = process.cpuUsage(from); budget.spend((d.user + d.system) / 1000); },
    over: () => budget.over(),
    stop: () => { for (const c of children) c.stop?.(); },
  };
}
