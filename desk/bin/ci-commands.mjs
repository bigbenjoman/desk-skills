// The commands a repo's required checks run that a worker could run too, and that no §4 row gives it:
// `desk-env drift` prints each as a CICHECK line proposing it for §4 Lint. Imported, never run.
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isNone, parseCommandItem } from './config-schema.mjs';
import { commandItemProblem, driftValues } from './desk-env.mjs';
import { branchEvents, checkIsJob, fullReasons, textOf, tokens } from './desk-ci.mjs';
import { checkNameOf, jobSteps, localWorkflows, mapping, parseWorkflow, unquote } from './workflow-yaml.mjs';

// The rows whose commands every worker runs before it pushes, and the ones whose commands need a service.
const COVERING_ROWS = ['lint-cmd', 'typecheck-cmd', 'test-cmd', 'pre-push-checks'];
const SERVICE_ROWS = ['integration-cmd', 'e2e-cmd', 'db-migrate-cmd', 'seed-cmd'];

const SECRET = /\$\{\{[^}]*\bsecrets\b|\bgithub\.token\b|\bGITHUB_TOKEN\b/;
const START_SERVICE = /\bdocker(?:-compose|\s+(?:compose|run|start))\b/;

// A condition's term that keeps a step or job from running, or from mattering, on a pull request.
const OFF_PR = /^(?:false$|failure\(\)|cancelled\(\)|startsWith\(\s*github\.ref)|\bevent_name\s*(?:==\s*'(?!pull_request)|!=\s*'pull_request')|\bgithub\.ref(?:_name)?\s*==/;
// An expression's terms at an operator, outside its parentheses.
function terms(expr, op) {
  const out = [''];
  for (let i = 0, depth = 0; i < expr.length; i++) {
    if (expr[i] === '(') depth++;
    if (expr[i] === ')') depth--;
    if (!depth && expr.startsWith(op, i)) { out.push(''); i += op.length - 1; } else out[out.length - 1] += expr[i];
  }
  return out.map((t) => t.trim());
}
function neverOnPr(expr) {
  const any = terms(expr, '||');
  if (any.length > 1) return any.every(neverOnPr);
  const both = terms(expr, '&&');
  if (both.length > 1) return both.some(neverOnPr);
  const group = /^\(([\s\S]*)\)$/.exec(expr);
  return group ? neverOnPr(group[1].trim()) : !expr.startsWith('!') && OFF_PR.test(expr);
}
const offPr = (k) => !!k && neverOnPr(unquote(textOf(k).replace(/^[|>][-+0-9]*\s/, '').trim()).replace(/^\$\{\{([\s\S]*)\}\}$/, '$1').trim());
// Whether a workflow starts on a pull request, or on a push to any branch.
function runsOnPr(on) {
  const t = branchEvents(on);
  return !t || t.events.some((e) => e.event !== 'push' || !e.branches || e.unread || e.branches.some((b) => b.startsWith('*')));
}

// What sets a job up or acts outside the checkout, rather than checks the repo's code.
const NOT_A_CHECK = new Set(['apt', 'apt-get', 'brew', 'sudo', 'curl', 'wget', 'docker', 'docker-compose', 'git', 'gh', 'aws', 'gcloud',
  'az', 'kubectl', 'terraform', 'vercel', 'psql', 'pip', 'pip3', 'pipx', 'corepack', 'nvm', 'rustup', 'gem', 'env', 'echo', 'printf',
  'mkdir', 'cp', 'mv', 'rm', 'cat', 'ls', 'pwd', 'export', 'source', '.', 'set', 'exit', 'true', 'sleep', 'chmod', 'tar', 'unzip', 'test', 'command', 'which', '[', '[[']);
const SETUP_WORD = new Set(['install', 'i', 'add', 'sync', 'download', 'login', 'fetch', 'cache', 'config', 'publish', 'deploy', '--version', 'version']);

// Shell that decides whether or how the lines around it run.
const FLOW = /\|\||;|<<|`|(?:^|[^&>])&(?![&>])|^\(|^(?:if|for|while|until|case|function)\b|\{$/;
// A whole quoted string of a shell line.
const QUOTED = /"(?:\\.|[^"\\])*"|'[^']*'/g;
// A shell line with the text of each whole quoted string taken out; a quote left is one not closed.
const unquoted = (l) => l.replace(QUOTED, '');
const isFlow = (l) => /["']/.test(unquoted(l)) || FLOW.test(unquoted(l));
// The commands a shell line chains with `&&`. Inside a quoted string, and after a quote not closed,
// `&&` is text handed to the command holding it, never a command of the line's own.
const CHAIN = new RegExp(`${QUOTED.source}|["'].*|&&`, 'gs');
const chained = (l) => l.replace(CHAIN, (m) => (m === '&&' ? '\0' : m)).split('\0');
// The plain commands in a shell text run in `dir`, each with the directory it runs in, up to the first
// line that is FLOW and the first `cd` that cannot be followed. `loose` reads past both.
function plainCommands(text, dir, loose = false) {
  const lines = text.replace(/\\\n\s*/g, ' ').split('\n').map((l) => l.trim().replace(/(?:^|\s)#.*$/, '')).filter(Boolean);
  const flow = loose ? -1 : lines.findIndex(isFlow);
  const out = [];
  let at = dir;
  for (const part of lines.slice(0, flow < 0 ? lines.length : flow).flatMap(chained)) {
    const cmd = part.trim().split(/\s+/).join(' ');
    if (/^(?:cd|pushd|popd)\b/.test(cmd)) {
      const to = /^cd ([\w.@][\w.@/-]*)$/.exec(cmd)?.[1];
      const next = to ? posix.join(at, to).replace(/\/$/, '') : '..';
      if (!next.startsWith('..')) at = next;
      else if (!loose) break;
    } else if (cmd && !/[$`|<>\\()]/.test(cmd) && !/["']/.test(unquoted(cmd))) out.push({ dir: at, cmd });
  }
  return out;
}
function runText(run) {
  const block = run.block.filter((l) => !l.blank && !l.text.startsWith('#')).map((l) => l.text);
  return /^>/.test(run.value) ? block.join(' ') : /^\|/.test(run.value) ? block.join('\n') : [unquote(run.value), ...block].join(' ');
}
// The variables set in front of a command.
const ENV_PREFIX = /^(?:env )?(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'])*\s+)+/;
function isRepoCommand({ cmd: whole }) {
  const cmd = whole.replace(ENV_PREFIX, '');
  const ws = cmd.split(' ');
  if (NOT_A_CHECK.has(ws[0]) || /^\w+=/.test(cmd) || /^yarn(?: -\S+)*$|^(?:npm|pnpm|bun) ci\b/.test(cmd)) return false;
  // CI's checkout of a pull request is a merge commit; a branch's HEAD^ is only its last commit.
  if (/\bHEAD[\^~]/.test(cmd)) return false;
  const run = ws.indexOf('run');
  if (run > 0 && run < 4) return !/(?:^|:)(?:deploy|publish|release|migrate)/.test(ws[run + 1] ?? '');
  return !ws.slice(1, 4).some((w) => SETUP_WORD.has(w));
}

const runDir = (k) => { const run = k && mapping(k.block).run; return run ? mapping(run.block)['working-directory'] : undefined; };
// The job of a called workflow a check names, as `<caller> / <job>`, or null where it names none.
const calledPart = (check) => (check?.includes(' / ') ? check.replace(/^.+? \/ /, '') : null);

// Each such command the checks named run in the checkout at `root`: -> [{ check, job, step, dir, cmd }].
// A check's job counts with every job it needs, and those of a workflow in the repo it calls.
export function requiredCommands(checks, root) {
  const files = new Map(localWorkflows(root).flatMap(({ file, text }) => { try { return [[file, parseWorkflow(text)]]; } catch { return []; } }));
  const out = [];
  const seen = new Set();
  const visit = (check, wf, job, sub = null) => {
    const uses = unquote(job.keys.uses?.value ?? '');
    const called = uses.startsWith('./') ? files.get(uses.slice(2).replace(/@.*$/, '')) : null;
    const at = `${[...files.values()].indexOf(wf)}\t${job.id}\t${called ? sub : ''}`;
    if (seen.has(at) || job.keys['continue-on-error']?.value === 'true' || offPr(job.keys.if)) return;
    seen.add(at);
    const needs = job.keys.needs ? tokens(textOf(job.keys.needs)) : [];
    for (const need of wf.jobs.filter((j) => needs.includes(j.id))) visit(check, wf, need);
    for (const j of called?.jobs ?? []) if (sub == null || checkIsJob(sub, checkNameOf(j))) visit(check, called, j, calledPart(sub));
    if (job.keys.services || [job.keys.env, wf.env].some((k) => SECRET.test(textOf(k)))) return;
    for (const step of jobSteps(job)) {
      const lines = Object.values(step).flatMap((k) => [k.line, ...k.block]);
      const text = lines.map((l) => l.text).join('\n');
      if (step.run && START_SERVICE.test(textOf(step.run))) return;
      if (!step.run || SECRET.test(text) || /\$\{\{/.test(textOf(step.env)) || step['continue-on-error']?.value === 'true' || offPr(step.if)) continue;
      if (step.shell && !/^(?:ba)?sh\b/.test(unquote(step.shell.value))) continue;
      if (fullReasons({ keys: {}, lines }, {}).length) continue;
      const wd = step['working-directory'] ?? runDir(job.keys.defaults) ?? runDir(mapping(wf.lines).defaults);
      const dir = unquote(wd?.value ?? '').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '') || '.';
      if (/[$\s]|\.\./.test(dir)) continue;
      for (const c of plainCommands(runText(step.run), dir).filter(isRepoCommand)) {
        out.push({ check, job: checkNameOf(job), step: step.name?.value ? unquote(step.name.value) : null, ...c });
      }
    }
  };
  for (const check of checks) {
    for (const wf of files.values()) {
      if (!runsOnPr(wf.on)) continue;
      for (const job of wf.jobs) if (checkIsJob(check, checkNameOf(job))) visit(check, wf, job, calledPart(check));
    }
  }
  return out;
}

const RUNNER = /^(?:npx|pnpx|bunx|(?:pnpm|yarn) exec|npm exec --|bun x) |^\.\/node_modules\/\.bin\//;
// Options and variables that change how a check runs or prints, never what it checks. CI sets CI itself.
const HOW_OPTION = / --(?:maxWorkers|concurrency|reporter|format|output-format)[= ]\S+| --(?:no-)?colors?(?= |$)/g;
const HOW_VAR = /(?:^|(?<= ))(?:CI|FORCE_COLOR|NO_COLOR)=\S* /g;
// What a command is compared by, those left out (`key`, and `bare` without its other variables), and
// the commands a package.json script it runs (`parts`) or a shell script it runs (`shell`) holds.
function reading({ dir, cmd }, root, prefix) {
  let c = cmd.split(/\s+/).join(' ').replace(HOW_OPTION, '').replace(/ --$/, '');
  const set = ENV_PREFIX.exec(c)?.[0] ?? '';
  const env = set.replace(/^env /, '').replace(HOW_VAR, '');
  c = c.slice(set.length);
  if (prefix && c.startsWith(`${prefix} `)) c = c.slice(prefix.length + 1);
  const read = (f) => { try { return readFileSync(join(root, dir, f), 'utf8'); } catch { return ''; } };
  const m = /^(npm|pnpm|yarn|bun) (run )?(\S+)(.*)$/.exec(c);
  let scripts = {};
  if (m) { try { scripts = JSON.parse(read('package.json')).scripts ?? {}; } catch { /* no package.json */ } }
  const body = m && (m[2] || m[1] !== 'npm' || /^(?:test|start)$/.test(m[3])) && Object.hasOwn(scripts, m[3]) ? String(scripts[m[3]]) : null;
  const key = body == null ? c.replace(RUNNER, '').replace(/^(?:pnpm|yarn) (?!run )/, '') : `script ${m[3]}${m[4]}`;
  const parts = body == null || m[4].trim() || /[;|<>`]|\$\(/.test(body) ? [] : chained(body).map((p) => ({ dir, cmd: p.trim() }));
  const sh = /^(?:(?:ba)?sh )?([\w./-]+\.sh)$/.exec(c)?.[1];
  const within = (held) => held.map((h) => ({ ...h, cmd: `${env}${h.cmd}` }));
  return { key: `${dir}\t${env}${key}`, bare: `${dir}\t${key}`, parts: within(parts), shell: sh ? within(plainCommands(read(sh), dir, true)) : [] };
}
// The reading of every command the items run: their own, and those of the scripts they start.
function readingsOf(items, root, prefix, depth = 0) {
  return items.flatMap((i) => { const r = reading(i, root, prefix); return [r, ...(depth < 3 ? readingsOf([...r.parts, ...r.shell], root, prefix, depth + 1) : [])]; });
}
// Whether a covering row runs a command as it stands, or it is a service row's, whatever options or
// variables the check adds to it: those need the service just the same.
function runs(rows, c, root, prefix, depth = 0) {
  const { key, bare, parts } = reading(c, root, prefix);
  return rows.covering.some((r) => key === r.key) || rows.service.some((r) => bare === r.bare || bare.startsWith(`${r.bare} -`))
    || (depth < 3 && parts.length > 0 && parts.every((p) => runs(rows, p, root, prefix, depth + 1)));
}

// requiredCommands for the config's §4 Required checks, without those a row above runs, each once.
export function uncoveredCommands(parsed, root) {
  const items = (id) => { const v = driftValues(parsed, id); return !v || isNone(v) ? [] : v; };
  const prefix = items('command-prefix')[0] ?? null;
  const read = (ids) => readingsOf(ids.flatMap(items).map(parseCommandItem), root, prefix);
  const rows = { covering: read(COVERING_ROWS), service: read(SERVICE_ROWS) };
  const shown = new Set();
  return requiredCommands(items('required-checks'), root).filter((c) => {
    if (runs(rows, c, root, prefix)) return false;
    const { key } = reading(c, root, prefix);
    return !shown.has(key) && shown.add(key);
  });
}

export function ciCheckLine({ check, job, step, dir, cmd }) {
  const item = dir === '.' ? cmd : `${dir}: ${cmd}`;
  const why = commandItemProblem(cmd);
  return `CICHECK  required check "${check}" runs \`${item}\` (${step ? `step "${step}"` : 'a step'} of job "${job}"), which no §4 Lint, Typecheck, Unit tests or Pre-push checks item runs, `
    + `so a worker can push code that fails it: add \`${item}\` to §4 Lint${why ? `, as a script run as \`bash <path>.sh\`, since it ${why.replace(/ — .*$/, '')}` : ''}`;
}
