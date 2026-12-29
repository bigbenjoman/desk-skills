// A model's context window, from model-windows.json: a Claude model's family and version give 200k or
// 1M (as desk-handoff.py's default_1m reads them), and any other model has the window the file's
// context_tokens records for it under `<provider>/<model>` (a Codex model as `codex/<model>`), or none.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// By path: Vite, which runs the desk app's tests, turns a `new URL` of a file beside this one into a web address.
const FILE = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'model-windows.json'), 'utf8'));
const DEFAULT_1M_SINCE = FILE.default_1m_since;
export const SMALL_WINDOW = 200_000;
export const LARGE_WINDOW = 1_000_000;

// Whether a model's default window is 1M with no [1m], parsed as desk-handoff.py's default_1m does.
export function default1m(model) {
  const parts = String(model ?? '').toLowerCase().replace('[1m]', '').split('-');
  const since = DEFAULT_1M_SINCE[parts.find((p) => p && p !== 'claude' && !/^\d+$/.test(p))];
  const nums = parts.filter((p) => /^\d{1,2}$/.test(p)).map(Number);
  if (!since || !nums.length) return false;
  const [major, minor = 0] = nums;
  return major > since[0] || (major === since[0] && minor >= since[1]);
}

// `n` where it is a whole number of tokens above 0, else null.
export const tokenCount = (n) => (Number.isInteger(n) && n > 0 ? n : null);

// The window in tokens of a worker-model lever value, or null when the file does not record one (an
// alias such as `opus` names no version, so it has none either).
export function contextWindow(lever) {
  const v = String(lever ?? '');
  if (v.includes('/')) {
    return tokenCount(FILE.context_tokens?.[v]);
  }
  if (!/^claude-/i.test(v)) return null;
  return default1m(v) || /\[1m\]/i.test(v) ? LARGE_WINDOW : SMALL_WINDOW;
}
