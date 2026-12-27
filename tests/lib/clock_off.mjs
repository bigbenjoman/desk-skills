// Preloaded into a node process (node --import) by tests/test_leases.mjs: every Date that process reads
// is DESK_TEST_CLOCK_OFF_MS from the computer's, while the file system keeps the computer's own time.
const Real = Date;
const off = Number(process.env.DESK_TEST_CLOCK_OFF_MS) || 0;
globalThis.Date = class extends Real {
  constructor(...args) { if (args.length) super(...args); else super(Real.now() + off); }
  static now() { return Real.now() + off; }
};
