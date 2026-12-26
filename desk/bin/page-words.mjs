// The words desk's static pages (levers-page.mjs, unblock-page.mjs) and its printed reports share. It imports nothing, and each function
// uses nothing from outside its own body, as a page's script carries it by its source.

// An age in seconds as words: "3 hours ago". `short` gives minutes as "min", as a page's header does.
export function ageWords(s, short) {
  if (s == null) return 'never recorded';
  const m = Math.round(s / 60);
  if (m < 1) return 'under a minute ago';
  if (m < 60) return short ? `${m} min ago` : `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(s / 3600);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return `${Math.round(s / 86400)} days ago`;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// Who takes a step that is another person's, where config names no one: a step's `who`, which its readers compare with.
export const UNKNOWN_OWNER = 'owner unknown';
