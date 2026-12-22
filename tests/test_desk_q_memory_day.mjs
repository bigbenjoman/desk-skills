// suite: desk-q memory: a day of refreshes and cache bounds
// layer: L2
// runs: tests/test_desk_q_memory.mjs
// budget: 600 DS-1857 (1,350 refreshes with real probe and login children, and cache bounds)
process.argv.push('--day');
await import('./test_desk_q_memory.mjs');
