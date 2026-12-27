// suite: needs-you, part 2 (person's steps, fixtures, promotions and the later answers)
// layer: L2
// runs: tests/test_needs_you.mjs
// budget: 490 DS-1858 (406 CPU s at p90 over 20 CI runs, 2026-12-25)
// covers: desk/bin/needs-you.mjs desk/bin/needs-you-logins.mjs desk/bin/needs-you-shared.mjs desk/bin/needs-you-ticketless.mjs desk/bin/housekeeping.mjs desk/bin/needs-you-uploads.mjs desk/bin/driver-sweep.mjs desk/bin/feedback-options.mjs desk/bin/asks.mjs desk/bin/decider.mjs desk/bin/cloud-worker.mjs skills/desk-needs-you/**
// test_needs_you.mjs's top-level setup and checks, then its blocks from DS-685's on: that file runs as two
// suites so that neither carries the whole of its CPU.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const r = spawnSync(process.execPath, [fileURLToPath(new URL('./test_needs_you.mjs', import.meta.url))], { stdio: 'inherit', env: { ...process.env, NEEDS_YOU_PART: '2' } });
process.exit(r.status ?? 1);
