// What the window tests share: a JSON response, and a desk-ui server whose stream the test drives.
// Only tests import it.
import { act } from '@testing-library/react';
import { vi } from 'vitest';

export const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// resources.js idbStore's methods over two Maps, as the tests' IndexedDB; `s` holds each saved answer.
export function memoryStore() {
  const s = new Map(), m = new Map();
  return {
    s,
    all: async () => [...s].map(([hash, json]) => ({ hash, json })),
    meta: async () => [...m].map(([hash, x]) => ({ hash, ...x })),
    put: async (rows) => { for (const r of rows) { if ((m.get(r.hash)?.at ?? -1) > r.at) continue; s.set(r.hash, r.json); m.set(r.hash, { at: r.at, size: r.size }); } },
    del: async (hashes) => { for (const h of hashes) { s.delete(h); m.delete(h); } },
    clear: async () => { s.clear(); m.clear(); },
  };
}

// A server that answers setup and `snapshot`, and whose `send(event, data)` is the server emitting a change.
export function stubServer(snapshot) {
  const s = { streams: [] };
  s.get = vi.fn(async (url) => {
    if (url === '/api/setup') return json({ installed: true, checkout: '~/studia/desk-skills', repos: 4, found: [] });
    if (url === '/api/snapshot') return json(snapshot);
    return json({ error: { code: 'not_found' } }, 404);
  });
  s.Events = class {
    constructor(url) { this.url = url; this.on = {}; s.streams.push(this); queueMicrotask(() => this.onopen?.()); }
    addEventListener(name, f) { this.on[name] = f; }
    close() {}
  };
  s.send = (event, data) => act(() => { for (const es of s.streams) es.on[event]?.({ data: JSON.stringify(data) }); });
  return s;
}

// The snapshot's fallback_chain as fallback-chain.mjs gives it: the order on, OpenCode Go then Codex, Claude in use.
export const fallbackChain = ({ state = {}, ...more } = {}) => ({ on: true, order: ['go', 'codex'], problem: null,
  vendors: [{ vendor: 'go', label: 'OpenCode Go', usable: true, why: null }, { vendor: 'codex', label: 'Codex', usable: true, why: null }],
  state: { active: null, since: null, claude_back_at: null, hold: null, skipped: [], updated_at: null, ...state }, ...more });
