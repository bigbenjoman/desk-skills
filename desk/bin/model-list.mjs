#!/usr/bin/env node
// The models the installed Claude Code CLI offers this login, one `value` per line.
//   model-list.mjs
//
// Read from the CLI's `initialize` control response (stream-json input, as the Agent SDK's
// supportedModels() reads it). No user message is sent, so the call spends no model turn: spawn-worker.sh
// checks §3b Worker models' finder= and text= values against this list before it pays for a one-word
// probe on each. Exit 0 with the list; exit 1 when the CLI gave none (a CLI without the request, an
// error response, a timeout), and the caller keeps its paid probe.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FetchRefused } from './bounded-fetch.mjs';

const ID = 'desk-model-list';
const TIMEOUT_MS = 30000;

// Each model a stream of the CLI's stdout lines lists in its answer to our request, or null while (or if) no
// such answer is among them: its `value`, `id` the exact model that stands for, which a CLI older than 2.1.197
// does not say, so it is the value again, and the efforts it takes, none where the CLI gives none.
const words = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x) : []);
function listedModels(lines) {
  for (const line of lines) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type !== 'control_response' || d.response?.request_id !== ID) continue;
    const models = d.response.subtype === 'success' ? d.response.response?.models : null;
    if (!Array.isArray(models)) return [];
    return models.map((m) => (typeof m === 'string' ? { value: m } : m)).filter((m) => typeof m?.value === 'string' && m.value)
      .map((m) => ({ value: m.value, id: typeof m.resolvedModel === 'string' && m.resolvedModel ? m.resolvedModel : m.value, efforts: words(m.supportedEffortLevels) }));
  }
  return null;
}

// The list's values alone.  -> Promise<[value]>, or of null when the CLI gave none
export const listModels = async (env, maxBytes) => (await modelRows(env, maxBytes))?.map((m) => m.value) ?? null;

// The list, asked of the CLI as `env` finds it.  -> Promise<[{ value, id, efforts }]>, or of null when it gave
// none; one that prints more than `maxBytes` before it answers is a FetchRefused
export function modelRows(env = process.env, maxBytes = Infinity) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--setting-sources', '', '--strict-mcp-config'], { stdio: ['pipe', 'pipe', 'ignore'], env });
    let buf = '';
    let size = 0;
    let done = false;
    const finish = (models, refused = null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch {}
      child.kill('SIGTERM');
      if (refused) reject(refused);
      else resolve(models?.length ? models : null);
    };
    const timer = setTimeout(() => finish(null), TIMEOUT_MS);
    child.on('error', () => finish(null));
    child.stdin.on('error', () => {});
    child.stdout.on('data', (d) => {
      size += d.length;
      if (size > maxBytes) return finish(null, new FetchRefused('response_too_large'));
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      const models = listedModels(lines);
      if (models) finish(models);
    });
    child.on('close', () => finish(listedModels([buf])));
    child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: ID, request: { subtype: 'initialize' } })}\n`);
  });
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  listModels().then((models) => {
    if (models) process.stdout.write(`${models.join('\n')}\n`);
    process.exitCode = models ? 0 : 1;
  });
}
