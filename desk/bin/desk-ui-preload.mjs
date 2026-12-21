// Preloading for the desk app (DS-1734): a read the window asks for ahead of Ben, marked with the
// X-Desk-Preload header, so the screen he goes to next is already held when he gets there.
//
// A preload reads only local state and the GitHub mirror. It may ask for a ticket's page, its PR (the read
// held, else the mirror's last copy, else the last pass's: desk-ui-ticket.mjs) and a failing job's log
// already held, a Queue, and the Inbox's list as the server holds it; any other path is refused, so a
// preload never reaches Jira, a needs-you list run, the callers report or a live gh. The model reads a ticket or a Queue needs run in one child process at
// the lowest OS priority (nice 19), one at a time, and the CPU they spend is held to BUDGET_SHARE of one
// core over any hour: past it a preload is refused until the hour moves on. With the machine's
// desk-ui-cache setting off, every preload is refused and the window preloads nothing.
import { fork } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';

export const PRELOAD_HEADER = 'x-desk-preload';
export const BEHAVIOUR = 'desk-ui-cache';
// 5% of one core, over a rolling hour.
export const BUDGET_SHARE = 0.05;
export const BUDGET_WINDOW_MS = 60 * 60 * 1000;
const CHILD_ARG = '--desk-ui-preload-child';

export const isPreload = (req) => String(req?.headers?.[PRELOAD_HEADER] ?? '') === '1';

// Whether this machine preloads: the desk-ui-cache behaviour (behaviours.mjs), off unless set on.
export function preloadOn() {
  try { return E.machineBehaviour(BEHAVIOUR).value === 'on'; } catch { return false; }
}

// What a preload of `path` (with `query`, the text after its ?) reads, or null for a read no preload may
// make: 'ticket', 'pr', 'log', 'queue', or 'inbox' (the list held, never a settle). Only GET and HEAD.
export function preloadable(path, method = 'GET', query = '') {
  if (method !== 'GET' && method !== 'HEAD') return null;
  const tk = String(path).match(/^\/api\/repos\/[^/]+\/tickets\/[^/]+(?:\/(pr)(?:\/jobs\/(\d{1,20})\/log)?)?$/);
  if (tk) return tk[2] ? 'log' : tk[1] ? 'pr' : 'ticket';
  if (path === '/api/inbox') return new URLSearchParams(query ?? '').get('settle') === '1' ? null : 'inbox';
  return /^\/api\/repos\/[^/]+$/.test(String(path)) ? 'queue' : null;
}

// The CPU preloads have spent, held to `share` of one core over a rolling `windowMs`.
//   spend(ms) records CPU spent now; over() is whether the budget is used up; spent() the CPU ms in the window.
export function makeBudget({ share = BUDGET_SHARE, windowMs = BUDGET_WINDOW_MS, now = Date.now } = {}) {
  const spends = [];
  const trim = () => { const from = now() - windowMs; while (spends.length && spends[0].at <= from) spends.shift(); };
  const spent = () => { trim(); return spends.reduce((a, s) => a + s.ms, 0); };
  return {
    spend(ms) { if (ms > 0) spends.push({ at: now(), ms }); },
    spent,
    over: () => spent() >= share * windowMs,
    limit: share * windowMs,
  };
}

// CPU ms this process spent since `from` (process.cpuUsage()), user and system.
export const cpuSince = (from) => { const d = process.cpuUsage(from); return (d.user + d.system) / 1000; };

// The low-priority child: desk-ui-events.mjs loadWire(...args) in a process forked at nice 19, one call
// at a time. -> call(...args) resolving { value, cpu_ms }, cpu_ms being the CPU the child spent on it.
// `start` makes the child (tests pass a stand-in); `priority` lowers it.
export function lowPriorityLoader({ start = () => fork(fileURLToPath(import.meta.url), [CHILD_ARG], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], serialization: 'advanced' }),
  priority = (pid) => setPriority(pid, constants.priority.PRIORITY_LOW) } = {}) {
  let child = null, next = 0;
  const pending = new Map();
  const fail = (c, e) => {
    if (child !== c) return;
    child = null;
    for (const p of pending.values()) p.reject(e);
    pending.clear();
  };
  function begin() {
    const c = start();
    try { priority(c.pid); } catch (e) { console.error(`desk-ui: preload: could not lower the child's priority: ${e.message}`); }
    c.on('message', ({ id, value, error, cpu_ms }) => {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (!pending.size) c.unref?.();
      if (error) p.reject(new Error(error));
      else p.resolve({ value, cpu_ms });
    });
    c.on('error', (e) => fail(c, e));
    c.on('exit', (code) => fail(c, new Error(`the preload child exited ${code}`)));
    return c;
  }
  let turn = Promise.resolve();
  const call = (...args) => {
    const ran = turn.then(() => new Promise((resolve, reject) => {
      child ??= begin();
      const id = ++next;
      pending.set(id, { resolve, reject });
      child.ref?.();
      child.send({ id, args, env: { ...process.env } });
    }));
    turn = ran.then(() => {}, () => {});
    return ran;
  };
  call.stop = () => { child?.kill(); child = null; };
  call.pid = () => child?.pid ?? null;
  return call;
}

// The server's preloader. `load(now, opts)` reads as desk-ui-events.mjs loadOffThread does, through the
// low-priority child, and charges the budget the CPU it took here and there.
//   -> { load, over, budget }
export function makePreloader({ loader = null, budget = makeBudget() } = {}) {
  let child = loader;
  async function load(now = Date.now(), opts = {}) {
    child ??= lowPriorityLoader();
    const { value: got, cpu_ms } = await child(now, null, opts);
    budget.spend(cpu_ms ?? 0);
    const from = process.cpuUsage();
    const Q = await import('./desk-q-model.mjs');
    E.forgetReads();
    const out = { Q, all: Q.modelRepos(got.wire) ?? [], health: null, home: got.home ?? null, queue: got.queue ?? null, ticket: got.ticket ?? null, usage: null };
    budget.spend(cpuSince(from));
    return out;
  }
  return { load, over: () => budget.over(), budget, stop: () => child?.stop?.() };
}

// The child: each call in turn, with the caller's environment in place first.
if (process.argv.includes(CHILD_ARG) && process.send) {
  let turn = Promise.resolve();
  process.on('message', ({ id, args, env }) => {
    turn = turn.then(async () => {
      for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
      Object.assign(process.env, env);
      const from = process.cpuUsage();
      try {
        const { loadWire } = await import('./desk-ui-events.mjs');
        const value = await loadWire(...args);
        process.send({ id, value, cpu_ms: cpuSince(from) });
      } catch (e) {
        process.send({ id, error: e?.message ?? String(e), cpu_ms: cpuSince(from) });
      }
    });
  });
  process.on('disconnect', () => process.exit(0));
}
