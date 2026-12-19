// Preloaded into desk-q (node --import) by tests/test_desk_q_audit.mjs: Date.now moves on by
// DESK_TEST_CLOCK_STEP_MS once desk-q reaches DESK_TEST_CLOCK_AT (a function name on the stack, e.g.
// repoJson), and stays moved, as time passes between two views a real audit draws one after the other.
const real = Date.now.bind(Date);
const step = Number(process.env.DESK_TEST_CLOCK_STEP_MS) || 0;
const at = new RegExp(`\\bat ${process.env.DESK_TEST_CLOCK_AT ?? '(?!)'}\\b`);
Error.stackTraceLimit = Infinity;
let moved = false;
Date.now = () => {
  if (!moved && at.test(new Error().stack ?? '')) moved = true;
  return real() + (moved ? step : 0);
};
