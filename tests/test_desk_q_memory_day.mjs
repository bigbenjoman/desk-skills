// suite: desk-q memory: a day of refreshes and cache bounds
// layer: L2
// runs: tests/test_desk_q_memory.mjs
// budget: 550 DS-1857 (141 CPU s locally with probe children every 200 ms, against 314 for the unsplit suite with one every 20 ms: about 322 of its 717 CPU s CI p90, 387 with 20%, and room for a loaded runner)
process.argv.push('--day');
await import('./test_desk_q_memory.mjs');
