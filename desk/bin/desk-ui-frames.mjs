// A conversation's transcript as Desk draws it: each line `claude -p --output-format stream-json
// --include-partial-messages` writes becomes the frames the panel reads (desktop-architecture §4.4):
//   init         { sessionId, model, tools, cwd }
//   delta        { messageId, text }                      a piece of Claude's reply as it streams
//   assistant    { messageId, content: Block[] }          text { text } | tool_use { id, name, input }
//   tool_result  { toolUseId, summary, isError }          summary at most SUMMARY_MAX characters
//   result       { costUsd, turns, isError, denials }     denials: [{ toolUseId, tool, input }], the
//                                                         calls the repo's settings refused this turn
// Nothing here runs anything or imports anything, so the panel's tests read the same frames.
export const SUMMARY_MAX = 4096;
const INPUT_MAX = 2048;

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
// A tool call's input as the card shows it: each string field clipped, nothing nested kept.
function inputOf(input) {
  const out = {};
  for (const [k, v] of Object.entries(input && typeof input === 'object' ? input : {})) {
    if (typeof v === 'string') out[k] = clip(v, INPUT_MAX);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}
const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '');

// `at` holds what one line needs from the lines before it: the message the deltas belong to.
//   -> the frames `line` makes, [] for one Desk does not draw
export function framesOf(m, at = {}) {
  if (!m || typeof m !== 'object') return [];
  if (m.type === 'system' && m.subtype === 'init') {
    return [{ type: 'init', sessionId: m.session_id ?? null, model: m.model ?? null, tools: Array.isArray(m.tools) ? m.tools.filter((t) => typeof t === 'string') : [], cwd: m.cwd ?? null }];
  }
  if (m.type === 'stream_event' && !m.parent_tool_use_id) {
    const ev = m.event ?? {};
    if (ev.type === 'message_start') { at.messageId = ev.message?.id ?? null; return []; }
    if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && typeof ev.delta.text === 'string' && ev.delta.text) {
      return [{ type: 'delta', messageId: at.messageId ?? null, text: ev.delta.text }];
    }
    return [];
  }
  if (m.type === 'assistant' && !m.parent_tool_use_id && Array.isArray(m.message?.content)) {
    const content = m.message.content.flatMap((b) => (b?.type === 'text' && typeof b.text === 'string' ? [{ type: 'text', text: b.text }]
      : b?.type === 'tool_use' && typeof b.id === 'string' ? [{ type: 'tool_use', id: b.id, name: String(b.name ?? ''), input: inputOf(b.input) }] : []));
    return content.length ? [{ type: 'assistant', messageId: m.message.id ?? null, content }] : [];
  }
  if (m.type === 'user' && !m.parent_tool_use_id && Array.isArray(m.message?.content)) {
    return m.message.content.filter((b) => b?.type === 'tool_result' && typeof b.tool_use_id === 'string')
      .map((b) => ({ type: 'tool_result', toolUseId: b.tool_use_id, summary: clip(textOf(b.content), SUMMARY_MAX), isError: b.is_error === true }));
  }
  if (m.type === 'result') {
    const denials = (Array.isArray(m.permission_denials) ? m.permission_denials : [])
      .filter((d) => d && typeof d.tool_use_id === 'string')
      .map((d) => ({ toolUseId: d.tool_use_id, tool: String(d.tool_name ?? ''), input: inputOf(d.tool_input) }));
    return [{ type: 'result', costUsd: typeof m.total_cost_usd === 'number' ? m.total_cost_usd : null, turns: Number.isInteger(m.num_turns) ? m.num_turns : null,
      isError: m.is_error === true, denials }];
  }
  return [];
}

// The quotes a conversation was seeded with, read back from its system prompt (seedPrompt): [{ source, text }].
export function quotesOf(seed) {
  const out = [];
  const re = /<quoted source="([^"]*)">\n([\s\S]*?)\n<\/quoted>/g;
  for (let m = re.exec(String(seed ?? '')); m; m = re.exec(String(seed ?? ''))) out.push({ source: m[1], text: m[2].replace(/&lt;(\/?)quoted/gi, '<$1quoted') });
  return out;
}
