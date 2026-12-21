// A span as "4m", "3h 24m" or, from a day, "3d 4h": a check's age as desk-q shows it and the pass logs
// it, and a health hold's age (repo-stall.mjs). Kept apart from gate.mjs, which re-exports it, so a
// reader that only needs the wording does not load the gate and everything it reads.
export const since = (ms) => {
  const m = Math.floor(ms / 60000);
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor(m / 60) % 24}h`;
};
