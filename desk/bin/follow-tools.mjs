// The follow-step checker's tools (follow-steps.mjs): which tool names the running Claude Code has.
//
// A tool name granted that the build does not have (Glob and Grep, in builds whose file search goes
// through Bash) is no tool at all: the checker cannot use it and nothing says so. So before a checker
// is granted a tool, `claudeTools` asks the running claude for its tool list (the `tools` of a
// stream-json session's init line, read and the session stopped), cached per `claude --version` under
// <state>/follow/tools.json. `followGrants` keeps the names it has; one it lacks is a desk finding,
// replaced by its Bash equivalent (FOLLOW_TOOLS, run through follow-read.mjs), never dropped.
//
//   node follow-tools.mjs probe <claude>                      the tool names, as a JSON array
import { fixedClaude } from './claude-policy.mjs';
import {
  spawn,
  spawnSync,
} from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

// The tool names a checker is granted, each with the Bash commands that stand in for it in a build
// without it. Bash has none: it is the floor.
export const FOLLOW_TOOLS = { Read: "follow-read.mjs's cat, head and tail", Bash: null };
// The tools every Claude Code build has: what a checker is granted when the running claude does not
// say which it has, so it can still read files and run follow-read.mjs.
export const KNOWN_TOOLS = ['Bash', 'Read'];

// A follow-tools finding's id: one per claude version and tool (or 'probe'), whichever ticket met it.
export const toolFindingId = (key, version) => createHash('sha256').update(JSON.stringify(['follow-tools', key, version ?? 'unknown'])).digest('hex').slice(0, 12);

// ---- which tools the running claude has ---------------------------------------------------------
// -> { version, tools, fallback }: the tool names `claude` starts with, cached per version under
// <state>/follow/tools.json. When it could not say, or named none, KNOWN_TOOLS with `fallback` true, not
// cached, so the next checker asks again.
export function claudeTools({ state, claude = 'claude', env = process.env, probe = runProbe }) {
  const v = spawnSync(claude, ['--version'], { env, encoding: 'utf8', timeout: 30_000 });
  const version = v.status === 0 ? String(v.stdout).trim() : null;
  const file = join(state, 'follow', 'tools.json');
  if (version) {
    try { const c = JSON.parse(readFileSync(file, 'utf8')); if (c.version === version && Array.isArray(c.tools) && c.tools.length) return { version, tools: c.tools, fallback: false }; } catch { /* none cached */ }
  }
  const probed = probe({ claude, env });
  const tools = probed?.length ? probed : null;
  if (version && tools) {
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify({ version, tools })}\n`); } catch { /* asked again next time */ }
  }
  return tools ? { version, tools, fallback: false } : { version, tools: [...KNOWN_TOOLS], fallback: true };
}

function runProbe({ claude, env }) {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'probe', claude], { env, encoding: 'utf8', timeout: 90_000 });
  try { const t = JSON.parse(String(r.stdout).trim()); return Array.isArray(t) ? t.map(String) : null; } catch { return null; }
}

// What a checker is granted from the names the running claude has (`tools`, null when unknown):
// { grant: names to grant, missing: [{ tool, instead }] }, a name it lacks, or could not confirm, with
// the Bash commands that stand in for it.
export function followGrants(tools) {
  const grant = [];
  const missing = [];
  for (const [tool, instead] of Object.entries(FOLLOW_TOOLS)) {
    if (Array.isArray(tools) && tools.includes(tool)) grant.push(tool);
    else missing.push({ tool, instead });
  }
  return { grant, missing };
}

// ---- CLI ---------------------------------------------------------------------------------------
const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
const usage = () => { console.error('usage: follow-tools.mjs probe <claude>'); process.exit(2); };
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  probe(claude) {
    if (!claude) usage();
    // The init line comes before the first request; the session is stopped once it is read.
    const call = fixedClaude(['-p', 'Reply ok.', '--output-format', 'stream-json', '--verbose', '--max-turns', '1',
      '--setting-sources', '', '--strict-mcp-config', '--permission-mode', 'dontAsk']);
    const child = spawn(claude, call.args, { env: call.env, stdio: ['ignore', 'pipe', 'ignore'] });
    let buf = '';
    let done = false;
    const stop = setTimeout(() => { child.kill('SIGKILL'); process.exit(1); }, 60_000);
    child.stdout.on('data', (b) => {
      buf += b;
      for (let k; !done && (k = buf.indexOf('\n')) >= 0; buf = buf.slice(k + 1)) {
        let d; try { d = JSON.parse(buf.slice(0, k)); } catch { continue; }
        if (d?.type === 'system' && d.subtype === 'init' && Array.isArray(d.tools)) {
          done = true; clearTimeout(stop); child.kill('SIGTERM');
          process.stdout.write(`${JSON.stringify(d.tools)}\n`);
        }
      }
    });
    child.on('error', () => process.exit(1));
    child.on('close', () => { clearTimeout(stop); process.exit(done ? 0 : 1); });
  },
};
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(...rest);
}
