// suite: desk-q plain output (levers, --json, listings, leases and the narrow Queue, in-process)
// layer: L2
// budget: 65 DS-1470 (part 2 took 27 CPU s locally, and a PR run's p90 was about twice a local run before the split, so ~54 s, x 1.2)
// Part 2 of test_desk_q_interactive.mjs: that file's `if (PART === 2)` block, from DS-654 on, against
// fixture worlds of its own. The file's header says what each part holds.
process.env.DESK_Q_INTERACTIVE_PART = '2';
await import('./test_desk_q_interactive.mjs');
