// A time, in ms or as an ISO string, to the minute in UTC: "2026-11-09 19:40 UTC". A leaf module, so
// batch-state.mjs and usage-limit.mjs, which most of desk imports, can use it too.
export const utc = (at) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`; // cut-ok: a time
