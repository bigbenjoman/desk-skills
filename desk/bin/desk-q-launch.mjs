#!/usr/bin/env node
// desk-q's command, as bin/desk-q starts it. Opening the screen, it enters it and draws the frame that
// view last showed (desk-q-start.mjs), fitted to the terminal, or with none that it is reading, before
// desk-q's own modules load, which is most of a start; desk-q.mjs then draws the screen over it. Every
// module loaded after it goes through Node's compile cache, so each start compiles only what changed.
import { enableCompileCache } from 'node:module';
import {
  enterEarly,
  leaveScreen,
  readingFrame,
  savedFrame,
  viewKey,
} from './desk-q-start.mjs';

try { enableCompileCache?.(); } catch { /* compiled each start, as without it */ }
const argv = process.argv.slice(2);
// The subcommands and flags that never open the screen.
const NO_SCREEN = ['rollback', 'gate-report', 'cloud-vs-local', 'whats-new', 'audit', 'delta'];
let early = null, saved = false;
if (process.stdin.isTTY && process.stdout.isTTY && !NO_SCREEN.includes(argv[0]) && !argv.some((a) => ['--plain', '--help', '--json', '--profile'].includes(a))) {
  const key = viewKey(argv);
  const text = savedFrame(key, process.stdout.columns, process.stdout.rows);
  saved = text != null;
  // With none saved, only home or a repo, which always open the screen, draws that it is reading.
  if (saved || argv.filter((a) => !a.startsWith('--')).length <= 1) early = enterEarly(text ?? readingFrame(key));
}
// Destructured in a declaration, so test-scope follows the one name taken (an assignment it cannot).
const { main } = await import('./desk-q.mjs').catch((e) => {
  if (early) { early(); leaveScreen(); }
  throw e;
});
await main(argv, { early, saved });
