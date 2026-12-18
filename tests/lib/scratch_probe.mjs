// TEMPORARY (DS-1752 diagnosis, removed before merge): on SIGUSR2, writes this process's own memory
// figures to $SCRATCH_PROBE.<n>, so the memory suite can print what holds a desk-q's RSS on CI.
import { writeFileSync } from 'node:fs';
import v8 from 'node:v8';

let n = 0;
process.on('SIGUSR2', () => {
  try {
    writeFileSync(`${process.env.SCRATCH_PROBE}.${n++}`, JSON.stringify({
      mu: process.memoryUsage(),
      hs: v8.getHeapStatistics(),
      sp: v8.getHeapSpaceStatistics().map((s) => [s.space_name, s.space_size, s.space_used_size, s.physical_space_size]),
    }));
  } catch { /* the suite reads no file and says so */ }
});
