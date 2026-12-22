// suite: desk-q memory: a day of refreshes and cache bounds
// layer: L2
// runs: tests/test_desk_q_memory.mjs
// budget: 850 DS-1857 (98.6% of the unsplit suite's local CPU: about 707 of its 717 CPU s at p90, DS-1858; the 1,350 refreshes are nearly all of it)
process.argv.push('--day');
await import('./test_desk_q_memory.mjs');
