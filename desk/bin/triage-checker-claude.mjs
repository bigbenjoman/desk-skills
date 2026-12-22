#!/usr/bin/env node
// Compatibility entry point for existing semantic-checker command settings. It follows the same
// fixed coding route as triage itself.
import { readFileSync } from 'node:fs';
import { triageCall, triageRoute } from './triage-route.mjs';
import { semanticPrompt } from './triage-checker.mjs';

try {
  const req = JSON.parse(readFileSync(0, 'utf8'));
  if (!req?.ticket || !req?.kind || !req?.question) throw new Error('the request has no ticket, kind or question');
  const secs = Number(process.env.DESK_TRIAGE_CHECKER_TIMEOUT_S);
  process.stdout.write(await triageCall(triageRoute(), semanticPrompt(req), secs > 0 ? secs : 300));
} catch (e) {
  console.error(`triage-checker: ${e.message}`);
  process.exitCode = 1;
}
