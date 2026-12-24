// Each desk-review finder seat's tokens, read from a worker's stream-json log.
//
// A Claude seat is the Agent call desk-review dispatched with the description `desk-review <run> <role>`
// (Phase 3): its tokens are its subagent's messages, those whose parent_tool_use_id is that call, each
// message once, counted by worker-cost.mjs messageUsage. A seat re-run after it died counts both calls.
// The codex seat is the desk-codex or codex-exec call whose prompt names `desk-review-codex-brief-<run>.txt`,
// and its tokens are the `tokens input=<n> output=<n>` line that call printed (codex-usage.mjs).
//
//   seatUsage(logText)  -> Map(run -> Map(role -> { input, output }))
//   seatRows(logText)   -> [{ review, role, input, output }], the same as the usage ledger's line keeps them

import { messageUsage } from './worker-cost.mjs';

const DESCRIPTION =/^desk-review ([A-Za-z0-9-]+) ([a-z][a-z0-9-]*)$/;
const CODEX_BRIEF = /desk-review-codex-brief-([A-Za-z0-9-]+)\.txt/;
const CODEX_TOKENS = /(?:desk-codex|codex-exec): tokens input=(\d+) output=(\d+)/;
const AGENT_TOOLS = ['Agent', 'Task'];

const events = (text) => String(text ?? '').split('\n').flatMap((l) => { try { const d = JSON.parse(l); return d && typeof d === 'object' ? [d] : []; } catch { return []; } });
const resultText = (c) => (typeof c?.content === 'string' ? c.content
  : Array.isArray(c?.content) ? c.content.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('\n') : '');

export function seatUsage(logText) {
  const all = events(logText);
  const seats = new Map(); // Agent call id -> { run, role }
  const codex = new Map(); // codex call id -> run
  for (const d of all) {
    if (d.type !== 'assistant') continue;
    for (const c of d.message?.content ?? []) {
      if (c?.type !== 'tool_use' || !c.id) continue;
      const m = AGENT_TOOLS.includes(c.name) ? DESCRIPTION.exec(String(c.input?.description ?? '').trim()) : null;
      if (m) { seats.set(c.id, { run: m[1], role: m[2] }); continue; }
      const cmd = c.name === 'Bash' ? String(c.input?.command ?? '') : '';
      const brief = CODEX_BRIEF.exec(cmd);
      if (brief && /(?:desk-codex(?:\.mjs)?\s+finder|codex-exec\.mjs\s+review)\b/.test(cmd)) codex.set(c.id, brief[1]);
    }
  }
  const out = new Map();
  const add = (run, role, input, output) => {
    if (!out.has(run)) out.set(run, new Map());
    const r = out.get(run);
    const had = r.get(role) ?? { input: 0, output: 0 };
    r.set(role, { input: had.input + input, output: had.output + output });
  };
  for (const d of all) {
    if (d.type !== 'user' || d.parent_tool_use_id) continue;
    for (const c of d.message?.content ?? []) {
      if (c?.type !== 'tool_result' || !codex.has(c.tool_use_id)) continue;
      const m = CODEX_TOKENS.exec(resultText(c));
      if (m) add(codex.get(c.tool_use_id), 'codex', Number(m[1]), Number(m[2]));
    }
  }
  for (const { tag, input, output } of messageUsage(String(logText ?? ''), (d) => seats.get(d.parent_tool_use_id)).values()) add(tag.run, tag.role, input, output);
  return out;
}

export const seatRows = (logText) => [...seatUsage(logText)].flatMap(([review, roles]) => [...roles].map(([role, use]) => ({ review, role, ...use })));
