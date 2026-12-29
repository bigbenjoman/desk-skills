#!/usr/bin/env node
// The built-in tools each headless `claude -p` call is launched with, as `--tools <list>`.
//   worker-tools.mjs worker|none   prints the comma-separated list ("" for none)
//
// An allow-list, not --disallowedTools, so a tool a new Claude Code release adds never reaches a
// worker unseen. Every tool definition rides in every call's context, so a tool nobody uses is paid
// for on every turn. desk-env.sh's desk_tool_args turns a list into the flag, and passes no flag at
// all (Claude Code's default list) when AUTOPILOT_DEFAULT_TOOLS is set.
import { isMain } from './is-main.mjs';

// A worker, and the preflight that vets it: every tool the worker contract or a skill the worker
// loads names, and nothing else. tests/test_worker_tools.mjs checks both directions against the files.
// WebFetch and WebSearch stay listed: worker-settings.mjs denies them unless §3 worker-web-read is yes.
// ReportFindings is named outside this repo: a repo whose §4 Local review is /code-review reports with it.
export const WORKER_TOOLS = [
  'Agent', 'Bash', 'Edit', 'Glob', 'Grep', 'Read', 'ReportFindings', 'Skill',
  'TaskStop', 'ToolSearch', 'WebFetch', 'WebSearch', 'Write',
];

// The tools each harness gives a worker, by desk's names for them: Codex's are its shell and its apply_patch.
export const HARNESS_TOOLS = Object.freeze({ claude: WORKER_TOOLS, codex: ['Bash', 'Edit'] });

// The list each subcommand prints.
export const SUBCOMMANDS = { worker: WORKER_TOOLS, none: [] };

if (isMain(import.meta.url, process.argv[1])) {
  const list = Object.hasOwn(SUBCOMMANDS, process.argv[2]) ? SUBCOMMANDS[process.argv[2]] : null;
  if (!list) {
    console.error('usage: worker-tools.mjs worker|none');
    process.exit(2);
  }
  console.log(list.join(','));
}
