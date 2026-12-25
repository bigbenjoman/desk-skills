// "1 commit", "3 updates".
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// The workers holding a slot, split where some are paused at a usage limit: "3 running · 24 paused", else `whole`.
export const runningSplit = (running, paused, whole) => (paused > 0 ? `${Math.max(0, running - paused)} running · ${paused} paused` : whole);
// "a, b and c".
export const listed = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
// "your plan" -> "Your plan", and nothing as it came.
export const capital = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
// A desk-ticket stage marker as the screen says it: "4/9 verify" -> "4/9 Verify".
export const stageName = (label) => String(label ?? '').replace(/^(\S+)\s+(\S)/, (_, n, c) => `${n} ${c.toUpperCase()}`);
// A path's segment as its name, or as it came where it does not decode.
export const decoded = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
// A time as epoch ms, from an ISO string or as it came, or null with none.
export const ms = (at) => { const t = typeof at === 'number' ? at : Date.parse(at ?? ''); return Number.isFinite(t) ? t : null; };
// Each vendor new work can run on, Claude first, as the screens name it.
export const VENDOR_NAME = { claude: 'Claude', go: 'OpenCode Go', codex: 'Codex', 'vercel-token-pass': 'Vercel Token Pass' };
// A commit as the window shows it: its first 8 characters.
export const short = (sha) => String(sha ?? '').slice(0, 8);
