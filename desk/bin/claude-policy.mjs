// Local headless Claude calls name a model family, never a version: the Claude CLI runs the newest
// model of it, so a new Opus needs no change here. Fable, and any family not listed, is refused.
// Calls keep their existing permissions.
// Cloud sessions and arbitrary model overrides are held by worker-policy.mjs.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

export const CLAUDE_FAMILIES = Object.freeze(['opus', 'sonnet', 'haiku']);
// The allowed family of a model name: the family itself, or any version of it (`claude-opus-5-6`,
// `claude-opus-5-6[1m]`, `claude-haiku-4-5-20251001`). Null for Fable and for anything else.
const VERSION = new RegExp(`^claude-(${CLAUDE_FAMILIES.join('|')})-[0-9]+(?:-[0-9]+)*(?:\\[1m\\])?$`);
export const claudeModel = (name = 'opus') => (name === 'default' ? 'opus' : CLAUDE_FAMILIES.includes(name) ? name : VERSION.exec(name ?? '')?.[1] ?? null);
// Why `what`, a run on `model`, is refused, or null: Fable on any vendor, and on a Claude login any model
// of no allowed family. A run that names no model is on Opus.
export function modelRefused(what, model, { claude = true } = {}) {
  if (/fable/i.test(model ?? '')) return `${what} is Fable, which no desk session may run on`;
  if (!claude || claudeModel(model ?? undefined)) return null;
  return `${what} is of no family a Claude session may run on (${CLAUDE_FAMILIES.join(', ')})`;
}
// What Fable's own setting points at: no model has the name, so nothing the name reaches can run on Fable.
// A subagent that asks for Fable runs on the call's own model, which CLAUDE_CODE_SUBAGENT_MODEL sets.
const NO_MODEL = 'desk-refuses-fable';
// A headless prompt is text: the CLI attaches no file for an `@path` in it. A call that does not go through
// fixedClaude puts this in its own environment.
export const NO_FILE_MENTIONS = Object.freeze({ CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1' });
// The text with a space after each @, so it names no file whatever the CLI does with one; and the same for
// a prompt or part of one that holds text from outside the team (Jira, Sentry), saying so at its end.
export const asText = (text) => text.replace(/@/g, '@ ');
export const outsideText = (text) => (text.includes('@') ? `${asText(text)}\n\n(In the text above, each at sign has had a space put after it. Leave that space out wherever you write the same text.)` : text);
const competing = /^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|OPENAI_API_KEY$)/;
// `env` without what could point a claude at another model, account or endpoint, or tell it that it runs
// inside another Claude session.
export const withoutCompeting = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => !competing.test(name)));
// The models a finished call's result says ran, the CLI's own stand-in for a reply no model gave left out.
export const modelsRan = (result) => Object.keys(result?.modelUsage ?? {}).filter((m) => m !== '<synthetic>');
// Whether the models a finished call reported (its result's modelUsage names, `ran`) are not the one it
// was asked for: on a Claude login the family `want`, beside no other but Haiku, which the CLI runs for
// its own small calls; on an endpoint (`exact`), whose every request names one model, `want` alone. A call
// that `answered` without reporting `want` is not confirmed; one that failed may have stopped before it ran.
const HELPER = 'haiku';
export function otherModel(ran, want, { exact = false, answered = true } = {}) {
  const asked = (m) => (exact ? m === want : claudeModel(m) === want);
  return (answered && !ran.some(asked)) || ran.some((m) => !asked(m) && (exact || claudeModel(m) !== HELPER));
}
// True for a variable fixedClaude itself sets on every call, at a value it could have set.
export const ownModelVar = (name, value) => (name === 'ANTHROPIC_DEFAULT_FABLE_MODEL' ? value === NO_MODEL
  : name === 'CLAUDE_CODE_SUBAGENT_MODEL' && CLAUDE_FAMILIES.includes(value));
const settingsOf = (arg) => arg.trim().startsWith('{') ? JSON.parse(arg) : JSON.parse(readFileSync(arg, 'utf8'));

// A resume is confined to the selected login and a session whose model records are known.
function canResume(session, env) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(session ?? '')) return false;
  const root = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || '', '.claude'), 'projects');
  const files = [];
  const collect = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) collect(path);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(path);
    }
  };
  try {
    for (const project of readdirSync(root)) {
      const dir = join(root, project);
      const path = join(dir, `${session}.jsonl`);
      if (!existsSync(path)) continue;
      files.push(path);
      collect(join(dir, session));
    }
    if (!files.length) return false;
    let seen = false;
    for (const file of files) for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
      const event = JSON.parse(line);
      if (event.type !== 'assistant') continue;
      const model = event.message?.model;
      if (model === '<synthetic>') continue;
      if (!claudeModel(model)) return false;
      seen = true;
    }
    return seen;
  } catch { return false; }
}

export function fixedClaude(args, env = process.env) {
  const out = [];
  let model = 'opus';
  let settings = {};
  let mentions = true;
  let seenModel = false;
  let seenSettings = false;
  const reject = () => { throw new Error('Worker held: a fixed non-Fable Claude model cannot be verified'); };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { out.push(...args.slice(i)); break; }
    if (arg === '-p' || arg === '--print') {
      out.push(arg);
      // A print prompt is a positional value even if it contains a model name.
      if (args[i + 1] != null && !args[i + 1].startsWith('--')) out.push(args[++i]);
      continue;
    }
    // desk's own flag: the CLI attaches nothing at all, its skill list and notices included.
    if (arg === '--no-mentions') { mentions = false; continue; }
    if (arg === '--resume' || arg === '-r') {
      const id = args[++i];
      if (!canResume(id, env)) reject();
      out.push(arg, id);
      continue;
    }
    if (['--continue', '-c', '--cloud', '--remote', '--fallback-model', '--plugin-dir', '--plugin-url', '--mcp-config'].includes(arg)) reject();
    if (/^--(?:model|settings|resume|continue|cloud|remote|fallback-model|plugin-dir|plugin-url|mcp-config|agents|setting-sources)=/.test(arg)) reject();
    if (arg === '--setting-sources') {
      if (args[i + 1] !== '') reject();
      out.push(arg, args[++i]);
    } else if (arg === '--agents') {
      const agents = settingsOf(args[++i] ?? '');
      if (Object.values(agents).some((agent) => agent?.model && agent.model !== 'inherit' && !claudeModel(agent.model))) reject();
      out.push(arg, args[i]);
    } else if (arg === '--model') {
      if (seenModel || !(model = claudeModel(args[++i]))) reject();
      seenModel = true;
    } else if (arg === '--settings') {
      if (seenSettings || !args[i + 1]) reject();
      settings = settingsOf(args[++i]);
      seenSettings = true;
    } else out.push(arg);
  }
  if (!out.includes('-p') && !out.includes('--print')) reject();
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) || settings.fallbackModel || settings.fallbackModels || settings.modelOverrides) reject();
  const kept = withoutCompeting(env);
  const aliases = {
    ANTHROPIC_DEFAULT_FABLE_MODEL: NO_MODEL,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_COMPACT: '1',
    ...NO_FILE_MENTIONS,
    ...(mentions ? {} : { CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' }),
  };
  const settingsEnv = Object.fromEntries(Object.entries(settings.env ?? {}).filter(([name]) => !competing.test(name) && !['CLAUDE_CONFIG_DIR', 'HOME'].includes(name)));
  const configured = settings.availableModels;
  const models = CLAUDE_FAMILIES.filter((m) => !configured || configured.some((name) => claudeModel(name) === m));
  if (!models.includes(model)) reject();
  const config = { ...settings, model, availableModels: models, fastMode: false, env: { ...settingsEnv, ...aliases } };
  // Set the model before the command's prompt delimiter and fully exclude custom settings and MCP.
  const fixed = ['--model', model, '--settings', JSON.stringify(config)];
  if (!out.includes('--setting-sources')) fixed.push('--setting-sources', '');
  if (!out.includes('--strict-mcp-config')) fixed.push('--strict-mcp-config');
  const at = out.indexOf('--');
  if (at < 0) out.push(...fixed);
  else out.splice(at, 0, ...fixed);
  return { args: out, env: { ...kept, ...aliases }, model, models };
}

// The line a session ended for naming a model of another family leaves.
export const UNAPPROVED_MODEL = 'Worker held: Claude reported an unapproved model';

function main() {
  let call;
  try { call = fixedClaude(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exitCode = 1; return; }
  const dir = mkdtempSync(join(tmpdir(), 'desk-claude-policy-'));
  const file = join(dir, 'settings.json');
  const at = call.args.indexOf('--settings') + 1;
  writeFileSync(file, call.args[at], { mode: 0o600 });
  call.args[at] = file;
  const child = spawn('claude', call.args, { env: call.env, stdio: ['ignore', 'pipe', 'inherit'] });
  let pending = '';
  let violation = false;
  const inspect = (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    const names = [
      ...(event.type === 'system' && event.subtype === 'init' ? [event.model] : []),
      ...(event.type === 'assistant' ? [event.message?.model] : []),
      ...(event.type === 'result' ? Object.keys(event.modelUsage ?? {}) : []),
    ];
    const wrongInit = event.type === 'system' && event.subtype === 'init' && claudeModel(event.model) !== call.model;
    if (wrongInit || names.some((m) => m && m !== '<synthetic>' && !call.models.includes(claudeModel(m)))) {
      violation = true;
      child.kill('SIGKILL');
    }
  };
  child.stdout.on('data', (chunk) => {
    const lines = (pending + chunk.toString('utf8')).split('\n');
    pending = lines.pop();
    for (const line of lines) inspect(line);
    if (!violation) process.stdout.write(chunk);
  });
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => child.kill(signal));
  child.on('error', (err) => { console.error(err.message); process.exitCode = 1; });
  child.on('close', (code) => {
    if (pending) inspect(pending);
    rmSync(dir, { recursive: true, force: true });
    if (violation) console.error(UNAPPROVED_MODEL);
    process.exitCode = violation ? 1 : code ?? 1;
  });
}
if (import.meta.main) main();
