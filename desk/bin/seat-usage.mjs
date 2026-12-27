// Each desk-review finder seat's tokens, read from a worker's stream-json log.
//
// A Claude seat is the Agent call desk-review dispatched with the description `desk-review <run> <role>`
// (Phase 3): its tokens are its subagent's messages, those whose parent_tool_use_id is that call, each
// message once, counted by worker-cost.mjs messageUsage. A seat re-run after it died counts both calls.
// The codex seat is the desk-codex or codex-exec call whose prompt names `desk-review-codex-brief-<run>.txt`,
// and its tokens are the `tokens input=<n> output=<n>` line that call printed (codex-usage.mjs), which
// says nothing of its cache, its tool calls or its model, so it has none of those fields.
//
//   seatUsage(logText)  -> Map(run -> Map(role -> use))
//   seatRows(logText)   -> [{ review, role, ...use }], the same as the usage ledger's line keeps them
//
// `use` is { input, output }, and on a Claude seat SEAT_CACHE's fields too: cache_write, cache_write_1h and
// cache_read are parts of input, tool_calls the calls its subagent made, and model the one its messages
// name, null where they name more than one.

import { messageUsage } from './worker-cost.mjs';

const DESCRIPTION =/^desk-review ([A-Za-z0-9-]+) ([a-z][a-z0-9-]*)$/;
const CODEX_BRIEF = /desk-review-codex-brief-([A-Za-z0-9-]+)\.txt/;
const CODEX_TOKENS = /(?:desk-codex|codex-exec): tokens input=(\d+) output=(\d+)/;
const AGENT_TOOLS = ['Agent', 'Task'];
const COUNTS = ['input', 'output', 'cache_write', 'cache_write_1h', 'cache_read', 'tool_calls'];
export const SEAT_CACHE = ['cache_write', 'cache_write_1h', 'cache_read', 'tool_calls', 'model'];

const events = (text) => String(text ?? '').split('\n').flatMap((l) => { try { const d = JSON.parse(l); return d && typeof d === 'object' ? [d] : []; } catch { return []; } });
const resultText = (c) => (typeof c?.content === 'string' ? c.content
  : Array.isArray(c?.content) ? c.content.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('\n') : '');

export function seatUsage(logText) {
  const all = events(logText);
  const seats = new Map(); // Agent call id -> { run, role }
  const codex = new Map(); // codex call id -> run
  const calls = new Map(); // Agent call id -> the ids of the tool calls its subagent made
  for (const d of all) {
    if (d.type !== 'assistant') continue;
    for (const c of d.message?.content ?? []) {
      if (c?.type !== 'tool_use' || !c.id) continue;
      if (d.parent_tool_use_id) calls.set(d.parent_tool_use_id, (calls.get(d.parent_tool_use_id) ?? new Set()).add(c.id));
      const m = AGENT_TOOLS.includes(c.name) ? DESCRIPTION.exec(String(c.input?.description ?? '').trim()) : null;
      if (m) { seats.set(c.id, { run: m[1], role: m[2] }); continue; }
      const cmd = c.name === 'Bash' ? String(c.input?.command ?? '') : '';
      const brief = CODEX_BRIEF.exec(cmd);
      if (brief && /(?:desk-codex(?:\.mjs)?\s+finder|codex-exec\.mjs\s+review)\b/.test(cmd)) codex.set(c.id, brief[1]);
    }
  }
  const out = new Map();
  const add = (run, role, use) => {
    if (!out.has(run)) out.set(run, new Map());
    const r = out.get(run);
    const had = r.get(role) ?? {};
    r.set(role, { ...had, ...Object.fromEntries(COUNTS.filter((k) => k in use).map((k) => [k, (had[k] ?? 0) + use[k]])) });
  };
  for (const d of all) {
    if (d.type !== 'user' || d.parent_tool_use_id) continue;
    for (const c of d.message?.content ?? []) {
      if (c?.type !== 'tool_result' || !codex.has(c.tool_use_id)) continue;
      const m = CODEX_TOKENS.exec(resultText(c));
      if (m) add(codex.get(c.tool_use_id), 'codex', { input: Number(m[1]), output: Number(m[2]) });
    }
  }
  const models = new Map(); // a seat's use -> the models its messages name
  for (const { tag: { run, role }, model, ...use } of messageUsage(String(logText ?? ''), (d) => seats.get(d.parent_tool_use_id)).values()) {
    add(run, role, { ...use, tool_calls: 0 });
    const k = `${run}\0${role}`;
    if (!models.has(k)) models.set(k, new Set());
    // A message Claude Code wrote itself (an API error) ran on no model.
    if (model && model !== '<synthetic>') models.get(k).add(model);
  }
  for (const [id, { run, role }] of seats) {
    const use = out.get(run)?.get(role);
    if (use && 'tool_calls' in use) use.tool_calls += calls.get(id)?.size ?? 0;
  }
  for (const [k, names] of models) {
    const [run, role] = k.split('\0');
    out.get(run).get(role).model = names.size === 1 ? [...names][0] : null;
  }
  return out;
}

export const seatRows = (logText) => [...seatUsage(logText)].flatMap(([review, roles]) => [...roles].map(([role, use]) => ({ review, role, ...use })));
