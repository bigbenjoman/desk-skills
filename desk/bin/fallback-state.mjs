// What the pass is doing about a Claude usage limit, for desk-q and the Desk app (DS-1724).
// Written by the pass each run; read by desk-q view 6, desk-q-json and the Desk app.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './dir-lock.mjs';
import * as E from './desk-env.mjs';

// {
// A vendor is its word (machine.mjs vendorKind): 'go', 'codex' or another endpoint provider's kind.
//   active: null | vendor,           // vendor new coding work goes to now; null = Claude
//   since: ISO | null,               // when active was set
//   claude_back_at: ISO | null,      // when Claude's limit resets, if known
//   claude_login?: string | null,    // the folder of the Claude login that limit is on (null: the default
//                                    // folder); a record without it is read as the pass's own login
//   hold: null | { first_back: { vendor: 'claude' | vendor, at: ISO | null } },  // every vendor in the order is full
//   skipped: [{ vendor, why: string, kind?: 'config' }],  // vendors in the order passed over, and why; 'config': the repo's §3 row
//   pinned: null | { key_file, to: vendor, base_to?: vendor },  // a repo pinned to Token Pass, its credit used up: the key file of
//                                    // the subscription it left, and the vendor its new coding work goes to now
//                                    // (worker-policy.mjs movedRoute allows a start there);
//                                    // `base_to`: where its batch base's workers go, with `to` Codex
//   updated_at: ISO
// }
export const EMPTY = Object.freeze({ active: null, since: null, claude_back_at: null, hold: null, skipped: [], pinned: null, updated_at: null });

export const fallbackStatePath = (state = E.stateDir()) => join(state, 'fallback-state.json');

export function readFallbackState(path = fallbackStatePath()) {
  if (!existsSync(path)) return { ...EMPTY, skipped: [] };
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'));
    return { ...EMPTY, ...s, skipped: Array.isArray(s?.skipped) ? s.skipped : [] };
  } catch {
    return { ...EMPTY, skipped: [] };
  }
}

export function writeFallbackState(s, path = fallbackStatePath(), now = new Date()) {
  writeJsonAtomic(path, { ...EMPTY, ...s, updated_at: now.toISOString() });
}
