// A time gh prints, or null where GitHub has not set it: gh writes an unset time as the zero time,
// 0001-01-01. A leaf module, so gate.mjs (which re-exports it) and mirror/shadow.mjs (which gate.mjs
// loads inside its own top-level await, and so cannot import gate.mjs back) share one copy.
export const ghTime = (s) => (s && !String(s).startsWith('0001-') ? s : null);
