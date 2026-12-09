// suite: desk-q plain output (stopped and named batches, PR states, home notes, levers, --json and leases, in-process)
// layer: L2
// budget: 313 DS-1470 (32 of test_desk_q_interactive.mjs's 76 desk-q launches before its split, so 620 s p90 x 32 / 76 = 261 s, x 1.2)
// Part 2 of test_desk_q_interactive.mjs: that file's `if (PART === 2)` block, from DS-219 on, against
// fixture worlds of its own. The file's header says what each part holds.
process.env.DESK_Q_INTERACTIVE_PART = '2';
await import('./test_desk_q_interactive.mjs');
