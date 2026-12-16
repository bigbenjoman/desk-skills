#!/usr/bin/env node
// desk-ui's permission relay: the stdio MCP server a Desk conversation's `claude -p` starts from the
// `--mcp-config` desk-ui-sessions.mjs builds, and names as its `--permission-prompt-tool`
// (mcp__desk_ui__approve). Claude Code calls its one tool, `approve`, for each tool call the repo's
// settings neither allow nor deny, and waits for the answer.
//
// Each call opens a connection to the server's relay socket (DESK_UI_APPROVE_SOCKET), sends one line
// { id, token, tool, input, toolUseId } naming the conversation, and waits for one line { decision }:
// the person's answer in the transcript's permission card. `allow` lets the call run once, with the
// input Claude Code sent here, never one the server sends back; anything else, the connection closing
// first, or the socket not answering is a denial. No answer ever adds a rule, so the next call asks
// again. A call Claude Code cancels closes its connection, which withdraws the card.
//
// It speaks newline-delimited JSON-RPC 2.0 on stdin and stdout, and imports nothing but node's own.
import { connect } from 'node:net';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TOOL = 'approve';
const MAX_LINE = 1 << 20;
const PROTOCOL = '2024-11-05';

// The tool's text answer, as Claude Code's permission-prompt tool contract reads it.
export const allowed = (input) => JSON.stringify({ behavior: 'allow', updatedInput: input });
export const denied = (message) => JSON.stringify({ behavior: 'deny', message });

// Asks the server about one call. -> a promise of the tool's text answer; `cancel()` withdraws it.
export function ask({ socket, id, token }, { tool, input, toolUseId }) {
  let conn = null, done;
  const answer = new Promise((resolve) => { done = resolve; });
  if (!socket || !id || !token) { done(denied('Desk could not ask about this: the relay was started without its conversation.')); return { answer, cancel() {} }; }
  let buf = '', settled = false;
  const settle = (text) => { if (settled) return; settled = true; done(text); conn?.destroy(); };
  conn = connect(socket);
  conn.setEncoding('utf8');
  conn.on('connect', () => conn.write(`${JSON.stringify({ id, token, tool, input, toolUseId })}\n`));
  conn.on('data', (d) => {
    buf += d;
    if (buf.length > MAX_LINE) return settle(denied('Desk sent an answer that was too long, so this was not allowed.'));
    const i = buf.indexOf('\n');
    if (i < 0) return;
    let m;
    try { m = JSON.parse(buf.slice(0, i)); } catch { m = null; }
    settle(m?.decision === 'allow' ? allowed(input) : denied('The user denied this in Desk.'));
  });
  conn.on('error', () => settle(denied('Desk could not ask about this: its server did not answer.')));
  conn.on('close', () => settle(denied('Desk withdrew this request before it was answered.')));
  return { answer, cancel: () => settle(denied('Cancelled.')) };
}

const TOOLS = [{
  name: TOOL,
  description: 'Asks the person in Desk whether a tool call may run, once.',
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] },
}];

// Serves MCP on `stdin`/`stdout` until stdin ends. `relay` is { socket, id, token }.
export function serve({ stdin = process.stdin, stdout = process.stdout, relay }) {
  const calls = new Map(); // JSON-RPC id -> ask() handle
  const out = (m) => stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const result = (id, r) => out({ id, result: r });
  const text = (t) => ({ content: [{ type: 'text', text: t }] });
  function onMessage(m) {
    if (!m || typeof m !== 'object' || typeof m.method !== 'string') return;
    const id = m.id;
    const has = id !== undefined && id !== null;
    switch (m.method) {
      case 'initialize': return has && result(id, { protocolVersion: typeof m.params?.protocolVersion === 'string' ? m.params.protocolVersion : PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'desk_ui', version: '1' } });
      case 'ping': return has && result(id, {});
      case 'tools/list': return has && result(id, { tools: TOOLS });
      case 'tools/call': {
        if (!has) return undefined;
        const p = m.params ?? {};
        if (p.name !== TOOL) return out({ id, error: { code: -32602, message: `No tool ${String(p.name)}.` } });
        const a = p.arguments ?? {};
        const input = a.input && typeof a.input === 'object' && !Array.isArray(a.input) ? a.input : {};
        const handle = ask(relay, { tool: String(a.tool_name ?? ''), input, toolUseId: typeof a.tool_use_id === 'string' ? a.tool_use_id : null });
        calls.set(id, handle);
        handle.answer.then((t) => { if (calls.get(id) !== handle) return; calls.delete(id); result(id, text(t)); });
        return undefined;
      }
      case 'notifications/cancelled': {
        const handle = calls.get(m.params?.requestId);
        if (handle) { calls.delete(m.params.requestId); handle.cancel(); }
        return undefined;
      }
      default: return has && out({ id, error: { code: -32601, message: `No method ${m.method}.` } });
    }
  }
  let buf = '';
  stdin.setEncoding('utf8');
  stdin.on('data', (d) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try { onMessage(JSON.parse(line)); } catch { /* not JSON: nothing to answer */ }
    }
    if (buf.length > MAX_LINE) buf = '';
  });
  // Claude Code stopped: every call still waiting withdraws its card.
  stdin.on('end', () => { for (const h of calls.values()) h.cancel(); calls.clear(); });
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  serve({ relay: { socket: process.env.DESK_UI_APPROVE_SOCKET, id: process.env.DESK_UI_APPROVE_ID, token: process.env.DESK_UI_APPROVE_TOKEN } });
}
