// suite: desk-q memory: a day of refreshes and cache bounds
// layer: L2
// runs: tests/test_desk_q_memory.mjs
// budget: 550 DS-1857 (probe children every 200 ms instead of 20 ms; estimate from the unsplit 707 CPU s CI p90 with a tenth of probe launches, plus 20% and fixture allowance)
process.argv.push('--day');
await import('./test_desk_q_memory.mjs');
