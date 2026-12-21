// Each desk-review finder seat's tokens, read from a worker's stream-json log.
//
// A Claude seat is the Agent call desk-review dispatched with the description `desk-review <run> <role>`
// (Phase 3): its tokens are its subagent's messages, those whose parent_tool_use_id is that call, each
// message once. Input is fresh input plus cache writes and cache reads; output is the most any event of the
// message reports, as worker-cost.mjs stageUsage counts it. A seat re-run after it died counts both calls.
// The codex seat is the desk-codex or codex-exec call whose prompt names `desk-review-codex-brief-<run>.txt`,
// and its tokens are the `tokens input=<n> output=<n>` line that call printed (codex-usage.mjs).
//
//   seatUsage(logText)  -> Map(run -> Map(role -> { input, output }))

const DESCRIPTION = /^desk-review ([A-Za-z0-9-]+) ([a-z][a-z0-9-]*)$/;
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
  const n = (v) => Number(v) || 0;
  const msgs = new Map(); // message id -> { seat, input, output }
  for (const [i, d] of all.entries()) {
    if (d.type === 'assistant' && seats.has(d.parent_tool_use_id) && d.message?.usage) {
      const u = d.message.usage;
      const id = d.message.id ?? `line-${i}`;
      const had = msgs.get(id);
      msgs.set(id, { seat: seats.get(d.parent_tool_use_id),
        input: n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens),
        output: Math.max(had?.output ?? 0, n(u.output_tokens)) });
    } else if (d.type === 'user' && !d.parent_tool_use_id) {
      for (const c of d.message?.content ?? []) {
        if (c?.type !== 'tool_result' || !codex.has(c.tool_use_id)) continue;
        const m = CODEX_TOKENS.exec(resultText(c));
        if (m) add(codex.get(c.tool_use_id), 'codex', Number(m[1]), Number(m[2]));
      }
    }
  }
  for (const { seat, input, output } of msgs.values()) add(seat.run, seat.role, input, output);
  return out;
}
