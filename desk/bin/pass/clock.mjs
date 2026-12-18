// The pass's clock (pass-metrics.mjs passClock), made as pass.mjs loads so a subprocess its setup runs
// is timed too. pass.mjs alone imports it: making it wraps child_process for the whole process.
// pass.mjs starts it with PASS_AT, marks each `// ---- <name>` section's phase as it starts, and writes
// its fields on the pass's metrics line.
import { passClock } from '../pass-metrics.mjs';

export const PASS_CLOCK = passClock();
