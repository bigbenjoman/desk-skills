// Whether the passes after a call for a spawn (a requeued fix try, a handoff) were free to start it, read from the
// pass log that holds the call: promises.mjs uses it so a flow whose spawn a pass held on purpose (a
// timed spawn hold, a worker cap, the memory budget, a usage limit, no login) reads as held, naming the
// hold and since when, and is broken only once the passes were free to start it for longer than its
// window and did not.
//
// A pass is the block of its report from its `== <time>Z pass:` header to the next one. It held ticket
// `key` where its report says so: its `why idle:` line names a hold that kept every spawn from starting
// (pass/report.mjs whyIdle, from heldText), or names one against `key` in its per-ticket reasons, or
// `key`'s own line says it waits for a free local slot (a fronted start's, or a handoff's
// batch-state.mjs slotWaitWords).

const PASS_HEAD = /^== (\S+Z) pass:/;
const WHY_IDLE = /^why idle: \d+ eligible ticket\(s\) spawned nothing — (.*)$/;

// A pass hold (pass/report.mjs holdOf) that keeps every spawn from starting, a cloud session's and a fix
// try's included: the maintenance window, or a usage limit (pass/shared.mjs usageHeldText), never the
// usage pace, which lets fix tries start, nor a timed spawn hold, which holds no cloud session.
export const EVERY_SPAWN = { maintenance: /^the maintenance window holds every spawn/, usage: /holds every spawn and resume, until it lifts/ };

// The holds a pass's words name, each as [its words, at their start, and the hold's name].
export const PASS_HOLDS = [
  [/^a timed spawn hold holds every spawn/, 'a timed spawn hold'],
  [EVERY_SPAWN.maintenance, 'the maintenance window'],
  [EVERY_SPAWN.usage, 'a usage limit'],
  [/^the usage limit was met this pass/, 'a usage limit'],
  [/^no login could start a new session/, 'no login to start a session on'],
  [/^claude cannot start on this computer/, 'an environment outage'],
  [/^its route is held/, 'a route no worker can start on'],
  [/^the machine budget: /, 'the machine\'s worker cap'],
  [/^load \d.* over the limit of /, 'the computer\'s load limit'],
  [/^the repo's shared cap: /, 'the repo\'s worker cap'],
  [/^every slot is taken: /, 'the batch\'s worker cap'],
  [/^memory: \S+ available, under the \S+ spawn gate|^a local start was refused its memory share/, 'the memory budget'],
];

const holdIn = (words) => /^(the [A-Z][a-z]+ (?:weekly|5-hour) limit)(?:.*holds every spawn and resume| was met this pass)/.exec(words)?.[1] ?? PASS_HOLDS.find(([re]) => re.test(words))?.[1] ?? null;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The hold one line of a pass's report puts on ticket `key`, by name, else null.
export function passHoldOn(line, key) {
  if (new RegExp(`^\\s*${esc(key)}: (.*held for a free local slot|waiting for a slot \\(held by )`).test(line)) return 'no free local slot';
  const idle = WHY_IDLE.exec(line);
  if (!idle) return null;
  // Per-ticket reasons read `<keys>: <why>; <keys>: <why>`, after the whole pass's where it had one: the
  // hold the one naming `key` gives, else the whole line's.
  for (const part of idle[1].split('; ')) {
    const at = part.indexOf(': ');
    if (at > 0 && part.slice(0, at).split(', ').includes(key)) return holdIn(part.slice(at + 2)) ?? holdIn(idle[1]);
  }
  return holdIn(idle[1]);
}

// How the passes in `lines` (a log's lines, oldest first, each { l }) from call `c` ({ key, at }) on, up
// to `now` (ms), treated its ticket: { held: the holds named, in the order first seen; since: the first
// held pass's time; free: ms the passes were free to start it, from each pass no hold named for it to
// the next pass, or `now` }. The pass that logged the call counts. null where no pass follows it.
export function passHolds(lines, c, now) {
  const passes = [];
  let cur = null;
  for (const { l } of lines ?? []) {
    const head = PASS_HEAD.exec(l);
    if (head) {
      const at = Date.parse(head[1]);
      cur = Number.isFinite(at) && at >= c.at ? { at, held: null } : null;
      if (cur) passes.push(cur);
    } else if (cur && !cur.held) cur.held = passHoldOn(l, c.key);
  }
  if (!passes.length) return null;
  let free = 0;
  passes.forEach((p, i) => { if (!p.held) free += Math.max(0, (passes[i + 1]?.at ?? now) - p.at); });
  const held = [...new Set(passes.map((p) => p.held).filter(Boolean))];
  return { held, since: passes.find((p) => p.held)?.at ?? null, free };
}

// The words for a call the passes held, else null: some pass held its ticket, and the passes were free
// to start it for no longer than `windowMs`. `span` says a span of ms in words.
export function passesHeld(lines, c, now, windowMs, span) {
  const r = c?.key ? passHolds(lines, c, now) : null;
  if (!r?.held.length || r.free > windowMs) return null;
  const free = r.free ? `, and was free to start it for only ${span(r.free)} in all` : ' on every pass since';
  return `the pass held it (${r.held.join(', ')}) from ${new Date(r.since).toISOString()}${free}`;
}
