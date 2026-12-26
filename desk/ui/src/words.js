// A tracker ticket's key, as against a GitHub issue's, a slug's or a PR's.
export const TICKET_KEY = /^[A-Z][A-Z0-9]*-\d+$/;
// "1 commit", "3 updates".
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// The workers holding a slot, split where some are paused at a usage limit: "3 running · 24 paused", else `whole`.
export const runningSplit = (running, paused, whole) => (paused > 0 ? `${Math.max(0, running - paused)} running · ${paused} paused` : whole);
// A count as a sentence starts with it: "Three", or 12 as it is.
export const counted = (n) => ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'][n] ?? String(n);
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
// How long ago a pass ran or a map was built, as the screens say it: just now, 12m ago, 2h ago, 3d ago.
export function passAgo(iso, now = Date.now()) {
  if (!iso) return null;
  const m = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.floor(m / 60)}h ago`;
  return `${Math.floor(m / 1440)}d ago`;
}
// Each vendor new work can run on, Claude first, as the screens name it.
export const VENDOR_NAME = { claude: 'Claude', go: 'OpenCode Go', codex: 'Codex', 'vercel-token-pass': 'Vercel Token Pass' };
// A commit as the window shows it: its first 8 characters.
export const short = (sha) => String(sha ?? '').slice(0, 8);
