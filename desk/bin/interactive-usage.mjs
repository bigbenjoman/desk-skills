// Interactive use, attributed: from the session transcripts of every Claude login (claude-logins.mjs),
// each request an interactive session made (cache-report.mjs callerOf: entrypoint `cli`) counted under
// the skill active when it was made, its session, and the event that woke the model for that turn.
// Each session shows its peak context and compactions, and coordinator sessions (a batch loop or
// watch: the desk-autopilot skill, or a pass run) are listed apart. It reads transcripts and prints to
// the terminal; it writes nothing.
//
// A turn's trigger is the last line that woke the model before the request: a typed prompt or command;
// a loop or cron tick (a user line carrying a prompt the session scheduled with /loop, CronCreate or
// ScheduleWakeup), split by that prompt; a Monitor event or a background task finishing (a
// <task-notification>, a Monitor's when its task id is one a Monitor call returned); a message from
// another session; or a compaction resume. The skill is the last one loaded, by the Skill tool or a
// slash command. A subagent's requests are joined to the Agent call that launched them, through its
// tool use id, and take that call's skill and trigger. Anything with no skill or trigger to give is
// `unattributed`, never dropped. A request is counted once by its request id, as cache-report does.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { callerOf, requestOf, requestUsd, span, table, textOf, tokens, transcripts, usd, windowsFromArgs, worktreeDirs } from './cache-report.mjs';
import { projectsDirs } from './claude-logins.mjs';

export const UNATTRIBUTED = 'unattributed';
export const TRIGGERS = ['prompt or command', 'loop', 'monitor', 'background task', 'peer message', 'compaction', UNATTRIBUTED];
const COORDINATOR_SKILL = 'desk-autopilot';
const PASS_RUN = /\bpass\.mjs\b/;
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const LOOP_TOOLS = new Set(['CronCreate', 'ScheduleWakeup']);
const NOT_A_WAKE = ['<local-command', '<system-reminder', 'Caveat:', '[Request interrupted'];
const PEER = /^Another Claude session sent a message|<cross-session-message/;
const SKILL_BASE = /Base directory for this skill:\s*(\S+)/;

const blocks = (d) => (Array.isArray(d?.message?.content) ? d.message.content : []);
const skillName = (s) => String(s).replace(/^\//, '').split(':').pop().trim();
const tag = (text, name) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() ?? null;

// The prompt a slash command line runs, `/name args`, or the line's own text.
const asPrompt = (text) => {
  const name = tag(text, 'command-name');
  if (!name) return text.trim();
  const args = tag(text, 'command-args');
  return `/${name.replace(/^\//, '')}${args ? ` ${args}` : ''}`;
};
const isLoopCommand = (text) => skillName(tag(text, 'command-name') ?? '') === 'loop';
// /loop's arguments are an optional interval, then the prompt it repeats.
const loopPrompt = (args) => String(args ?? '').replace(/^\s*\d+\s*[smhd]\b\s*/i, '').trim();

// What woke the model on line `d`, or null for a line that continues a turn. `s` holds the session's
// scheduled loop prompts and its Monitor task ids.
export function wakeOf(d, s) {
  let text;
  let meta = !!d?.isMeta;
  if (d?.type === 'user' && !d.isSidechain) {
    if (blocks(d).some((c) => c?.type === 'tool_result')) return null;
    if (d.isCompactSummary) return { trigger: 'compaction' };
    text = textOf(d.message?.content);
  } else if (d?.type === 'attachment' && d.attachment?.type === 'queued_command' && !d.isSidechain) {
    text = textOf(d.attachment.prompt);
    meta = false;
  } else return null;
  const t = text.trim();
  if (!t) return null;
  if (t.startsWith('<task-notification')) return { trigger: s.monitors.has(tag(t, 'task-id')) ? 'monitor' : 'background task' };
  if (PEER.test(t)) return { trigger: 'peer message' };
  // A skill's body echoes its arguments, and a typed /loop names its prompt: neither is a tick.
  if (SKILL_BASE.test(t)) return null;
  const as = asPrompt(t);
  // A dynamic /loop's tick is the `/loop <input>` it scheduled for itself.
  if (isLoopCommand(t)) return s.loops.has(as) ? { trigger: 'loop', prompt: as } : { trigger: 'prompt or command' };
  const loop = [...s.loops].find((p) => as === p || t === p || t.includes(p));
  if (loop) return { trigger: 'loop', prompt: loop };
  if (meta || NOT_A_WAKE.some((p) => t.startsWith(p))) return null;
  return { trigger: 'prompt or command' };
}

const label = (w) => (w.trigger === 'loop' ? `loop: ${w.prompt}` : w.trigger);
const emptyRow = () => ({ sessions: new Set(), requests: 0, input: 0, output: 0, usd: 0, unpriced: 0 });
const add = (row, sid, r) => {
  row.sessions.add(sid);
  row.requests += 1;
  row.input += r.uncached + r.w1h + r.w5m + r.read;
  row.output += r.output;
  const u = requestUsd(r);
  if (u) row.usd += u.total; else row.unpriced += 1;
};
const bump = (map, key, sid, r) => { if (!map.has(key)) map.set(key, emptyRow()); add(map.get(key), sid, r); };

// The session a transcript line belongs to: its sessionId, else the session folder a subagent's file
// sits in (<session>/subagents/agent-<id>.jsonl), else the file's own name.
const sessionOfFile = (file) => (basename(dirname(file)) === 'subagents' ? basename(dirname(dirname(file))) : basename(file, '.jsonl'));

// The subagent a sidechain line ran in, and the parent tool use id a line names, where it names them.
const agentOf = (d) => d?.agentId ?? d?.data?.agentId ?? d?.toolUseResult?.agentId ?? null;
const parentCallOf = (d) => d?.parentToolUseID ?? d?.parent_tool_use_id ?? null;

// window: { from, to } in epoch ms, `to` exclusive.
//   -> { sessions: [{ id, project, start, coordinator, peak, compactions, total, triggers, skills }],
//        triggers, skills, main, sidechain, skipped }
// `triggers` and `skills` are Maps of label -> row, each session's and across all sessions; `main` and
// `sidechain` count the requests counted from each.
export function interactiveUsage({ dirs = projectsDirs(), window, worktrees = worktreeDirs() }) {
  const bySession = new Map();
  let skipped = 0;
  for (const file of [...new Set(dirs)].flatMap(transcripts)) {
    try { if (statSync(file).mtimeMs < window.from) continue; } catch { continue; }
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) {
      if (!l.trim()) continue;
      let d;
      try { d = JSON.parse(l); } catch { skipped += 1; continue; }
      if (!d || typeof d !== 'object') continue;
      if (basename(dirname(file)) === 'subagents') d.isSidechain = true;
      const sid = d.sessionId ?? sessionOfFile(file);
      if (!bySession.has(sid)) bySession.set(sid, { file, lines: [] });
      const s = bySession.get(sid);
      if (!d.isSidechain) s.file = file;
      s.lines.push(d);
    }
  }

  // Request id -> { r, out, skill, wake, side }, first sighting; a repeat keeps the largest output.
  const seen = new Map();
  const sessions = [];
  for (const [sid, { file, lines }] of bySession) {
    const mainLines = lines.filter((d) => !d.isSidechain);
    const first = mainLines.find((d) => d.type === 'user' && textOf(d.message?.content));
    const caller = callerOf({ prompt: textOf(first?.message?.content), cwd: mainLines.find((d) => d.cwd)?.cwd ?? '', entrypoint: mainLines.find((d) => d.entrypoint)?.entrypoint ?? null }, worktrees);
    if (caller !== 'interactive') continue;

    const s = { loops: new Set(), monitors: new Set() };
    const monitorCalls = new Set();
    const calls = new Map(); // Agent tool use id -> { skill, wake } when it was called
    const agents = new Map(); // subagent id -> its Agent tool use id
    const out = { id: sid, project: basename(dirname(file)), start: null, coordinator: false, peak: 0, compactions: 0, total: emptyRow(), triggers: new Map(), skills: new Map() };
    const count = (r, skill, wake, side = false) => {
      const k = r.id ?? `line-${seen.size}`;
      const had = seen.get(k);
      if (had) had.r.output = Math.max(had.r.output, r.output);
      else seen.set(k, { r, out, skill, wake, side });
    };

    let skill = UNATTRIBUTED;
    let wake = { trigger: UNATTRIBUTED };
    for (const d of mainLines) {
      const at = Date.parse(d.timestamp);
      if (d.type === 'system' && d.subtype === 'compact_boundary' && !(at < window.from || at >= window.to)) out.compactions += 1;
      const w = wakeOf(d, s);
      if (w) wake = w;
      const r = requestOf(d);
      if (r && Number.isFinite(r.at)) count(r, skill, wake);
      const base = d.type === 'user' ? SKILL_BASE.exec(textOf(d.message?.content)) : null;
      if (base) skill = skillName(basename(base[1]));
      if (d.type === 'user' && isLoopCommand(textOf(d.message?.content))) {
        const p = loopPrompt(tag(textOf(d.message.content), 'command-args'));
        if (p) s.loops.add(p);
      }
      const parent = parentCallOf(d);
      if (parent && agentOf(d)) agents.set(agentOf(d), parent);
      for (const c of blocks(d)) {
        if (c?.type === 'tool_use') {
          if (c.name === 'Skill' && c.input?.skill) skill = skillName(c.input.skill);
          if (AGENT_TOOLS.has(c.name)) calls.set(c.id, { skill, wake });
          if (c.name === 'Monitor') monitorCalls.add(c.id);
          if (LOOP_TOOLS.has(c.name) && typeof c.input?.prompt === 'string' && c.input.prompt.trim()) s.loops.add(c.input.prompt.trim());
          if (c.name === 'Bash' && PASS_RUN.test(String(c.input?.command ?? ''))) out.coordinator = true;
        }
        if (c?.type === 'tool_result' && calls.has(c.tool_use_id) && agentOf(d)) agents.set(agentOf(d), c.tool_use_id);
        if (c?.type === 'tool_result' && monitorCalls.has(c.tool_use_id)) {
          const res = d.toolUseResult ?? {};
          const named = [...String(textOf(c.content)).matchAll(/task[ _-]?id\W+([\w-]+)/gi)].map((m) => m[1]);
          for (const id of [res.taskId, res.task_id, res.id, ...named]) if (id) s.monitors.add(String(id));
        }
      }
      if (skill === COORDINATOR_SKILL) out.coordinator = true;
    }
    // Each subagent request takes the skill and trigger of the Agent call that launched it.
    for (const d of lines.filter((x) => x.isSidechain)) {
      const r = requestOf(d);
      if (!r || !Number.isFinite(r.at)) continue;
      const call = calls.get(parentCallOf(d) ?? agents.get(agentOf(d)));
      count(r, call?.skill ?? UNATTRIBUTED, call?.wake ?? { trigger: UNATTRIBUTED }, true);
    }
    sessions.push(out);
  }

  const all = { triggers: new Map(), skills: new Map() };
  let main = 0;
  let sidechain = 0;
  for (const { r, out, skill, wake, side } of seen.values()) {
    if (r.at < window.from || r.at >= window.to) continue;
    if (side) sidechain += 1;
    else { main += 1; out.peak = Math.max(out.peak, r.uncached + r.w1h + r.w5m + r.read); }
    out.start = Math.min(out.start ?? r.at, r.at);
    add(out.total, out.id, r);
    for (const [m, key] of [[out.triggers, label(wake)], [all.triggers, label(wake)], [out.skills, skill], [all.skills, skill]]) bump(m, key, out.id, r);
  }
  const live = sessions.filter((x) => x.total.requests).sort((a, b) => a.start - b.start);
  return { sessions: live, ...all, main, sidechain, skipped };
}

const rowCells = (r) => [r.sessions.size, r.requests, tokens(r.input), tokens(r.output), usd(r.usd)];
// Trigger labels in TRIGGERS order, each loop prompt under `loop`; skills by requests, unattributed last.
const triggerOrder = (m) => [...m.keys()].sort((a, b) => TRIGGERS.indexOf(a.split(':')[0]) - TRIGGERS.indexOf(b.split(':')[0]) || a.localeCompare(b));
const skillOrder = (m) => [...m.keys()].sort((a, b) => (a === UNATTRIBUTED) - (b === UNATTRIBUTED) || m.get(b).requests - m.get(a).requests || a.localeCompare(b));
const clock = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');
const cut = (s, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function reportText(rep, window) {
  const head = ['', '', 'sessions', 'requests', 'input', 'output', '$'];
  const sessionBlock = (list) => (list.length ? table(['session', 'started (UTC)', 'requests', 'input', 'output', '$', 'peak context', 'compactions'],
    list.flatMap((x) => [[`${x.id.slice(0, 8)} ${x.project}`, clock(x.start), x.total.requests, tokens(x.total.input), tokens(x.total.output), usd(x.total.usd), tokens(x.peak), x.compactions],
      ...triggerOrder(x.triggers).map((k) => [`    ${cut(k)}`, '', x.triggers.get(k).requests, tokens(x.triggers.get(k).input), tokens(x.triggers.get(k).output), usd(x.triggers.get(k).usd), '', ''])]))
    : ['  none']);
  const coord = rep.sessions.filter((x) => x.coordinator);
  const rest = rep.sessions.filter((x) => !x.coordinator);
  const unpriced = rep.sessions.reduce((n, x) => n + x.total.unpriced, 0);
  return [`INTERACTIVE USAGE ${span(window)}: input is every input token, cached or not; dollars are API-equivalent at list prices (cache-report.mjs)`,
    'By skill', ...table(['skill', ...head.slice(1)], skillOrder(rep.skills).map((k) => [cut(k), '', ...rowCells(rep.skills.get(k))])),
    'By trigger', ...table(['trigger', ...head.slice(1)], triggerOrder(rep.triggers).map((k) => [cut(k), '', ...rowCells(rep.triggers.get(k))])),
    `Coordinator sessions (a batch loop or watch), each with its requests by trigger`, ...sessionBlock(coord),
    'Other sessions', ...sessionBlock(rest),
    `  (${rep.main} main-thread request(s), as cache-report's interactive row counts them, and ${rep.sidechain} subagent request(s); skipped ${rep.skipped} line(s) that are not JSON${unpriced ? `; ${unpriced} request(s) on a model with no price, left out of the dollars` : ''})`,
  ].join('\n');
}

// ---- CLI ---------------------------------------------------------------------------------------
const USAGE = 'usage: interactive-usage.mjs --since <YYYY-MM-DD> [--until <YYYY-MM-DD>]';
const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  const argv = process.argv.slice(2);
  const windows = argv.includes('--before') || argv.includes('--after') ? null : windowsFromArgs(argv);
  if (!windows) { console.error(USAGE); process.exit(2); }
  console.log(reportText(interactiveUsage({ window: windows[0] }), windows[0]));
}
