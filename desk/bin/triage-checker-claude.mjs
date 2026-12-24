#!/usr/bin/env node
// A reference triage semantic checker (triage-checker.mjs) that asks Claude: set config §4 "Triage
// semantic checker" to `node ~/.claude/desk/bin/triage-checker-claude.mjs` to use it. It reads one
// request on stdin and prints one reply on stdout, as any checker command does, and runs one read-only
// `claude -p` on the login a new worker would start on (call-login.mjs), as triage's own passes do. A
// subscription no login here is signed in to runs nothing: it exits 1 saying why, and triage proceeds
// on the code rules. It prints the JSON object in the model's answer, without any code fence or prose
// around it, so an answer with no reply-shaped JSON is no verdict to triage-checker.mjs.
//
// The ticket's triage settings ($DESK_STATE/workers/<TICKET>.triage.settings.json, which triage.sh
// writes before it asks) allow the read-only git commands, so with them it can read the base and its
// history; without them it reads the checkout with Read, Grep and Glob only.
// DESK_TRIAGE_CHECKER_BUDGET_USD caps the call (default 1).
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { stateDir } from './desk-env.mjs';
import { callLogin } from './call-login.mjs';
import { fixedClaude } from './claude-policy.mjs';

const fail = (why) => { console.error(`triage-checker-claude: ${why}`); process.exit(1); };

let req;
try { req = JSON.parse(readFileSync(0, 'utf8')); } catch { fail('the request on stdin is not JSON'); }
if (!req?.ticket || !req?.kind || !req?.question) fail('the request has no ticket, kind or question');

let login;
try { login = callLogin({ fixed: true }); } catch (e) { fail(`the login could not be read (${e.message})`); }
if (login.refuse) fail(`${login.refuse}, and the checker never runs on another login`);

const base = req.repo?.base ?? 'HEAD';
let settings = null;
try { const s = join(stateDir(), 'workers', `${req.ticket}.triage.settings.json`); if (existsSync(s)) settings = s; } catch { /* no state: no settings */ }
const reads = settings
  ? `Read code as it is on ${base}: \`git show ${base}:<path>\`, \`git grep -n <pattern> ${base}\`, and its history with \`git log --oneline ${base}\`. Run plain \`git <subcommand>\`; anything that writes is refused.`
  : 'Read the checkout with Read, Grep and Glob.';

const prompt = `You answer one question for an automated triage of ticket ${req.ticket}${req.repo?.name ? ` in ${req.repo.name}` : ''}. Read-only: change nothing. ${reads}

Question (${req.kind}): ${req.question}

The ticket, as its tracker gives it:
<ticket>
${String(req.text ?? '')}
</ticket>

Read enough of the code to answer. Then write ONLY this JSON, no prose and no code fence:
{"verdict": "pass|fail|unsure", "evidence": ["<a file:line, commit or PR, and what it shows>"], "confidence": <a number from 0 to 1>}
Answer "unsure" when the code does not settle it.`;

const args = ['-p', prompt, '--setting-sources', '', '--strict-mcp-config',
  '--tools', settings ? 'Bash,Read,Grep,Glob' : 'Read,Grep,Glob',
  ...(settings ? ['--settings', settings] : []),
  '--permission-mode', 'dontAsk',
  '--max-budget-usd', process.env.DESK_TRIAGE_CHECKER_BUDGET_USD || '1',
  '--output-format', 'json'];
const call = fixedClaude(args, login.env);
const r = spawnSync('claude', call.args, { encoding: 'utf8', env: call.env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 });
if (r.error) fail(`claude could not start (${r.error.message})`);
let text;
try { text = JSON.parse(r.stdout).result; } catch { fail(`claude exited ${r.status} with no result${r.stderr ? `: ${r.stderr.trim().split('\n').pop()}` : ''}`); }
if (typeof text !== 'string') fail(`claude exited ${r.status} with no result`);
const m = /\{[\s\S]*\}/.exec(text);
process.stdout.write(`${m ? m[0] : text}\n`);
