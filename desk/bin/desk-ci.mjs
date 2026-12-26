#!/usr/bin/env node
// Places each job in a repo's GitHub Actions workflows on a self-hosted runner (the repo's own arm64
// Linux cloud runners) or a GitHub-hosted one by a written rule, and lints workflows so no job that
// can land on a self-hosted runner receives a secret. The repo's `.github/desk-ci.yml` declares its AWS
// runner labels, which count as its cloud runners. Read-only: it never writes a workflow.
//   node desk-ci.mjs classify [<workflow file or directory>...]   default .github/workflows
//   node desk-ci.mjs ci-lint  [<workflow file or directory>...]   exits 1 on any finding
// classify prints `<file>:<line>  <job>  <hosted|self-hosted>  <reason>` per job, the line being
// the one that decided it, then `summary: jobs=<n> hosted=<n> self-hosted=<n>`. In a repo that
// declares AWS runner labels a job is `hosted` or `aws`, and the summary reads `hosted=<n> aws=<n>`.
// ci-lint prints `<file>:<line>  <job>  <problem>` per finding, then `summary: findings=<n>`.
//   node desk-ci.mjs measure [--repo owner/name] [--days 90] [--budget 600] [--out <dir>]
// measure reads a window of Actions runs, jobs and pull requests over the GitHub API within a call
// budget, prints what CI cost and how often it held PRs up, and saves the report under .handoffs/.
//   node desk-ci.mjs batch-red [--prs 12,13 | --queue <queue.json>] [--baseline <measure json>] [--repo owner/name]
// batch-red measures an autopilot batch's PRs (default: the queue's finished tickets) the way measure
// does and compares their CI red rate per PR with the newest measure baseline; exit 1 on a rise of
// more than 5 percentage points. It also lists the PRs whose latest desk-review was same-vendor or
// ran a fallback seat.
//   node desk-ci.mjs profile [<workflow file or directory>...] [--required <check>]... [--measure <measure json>] [--batch-prs <n>]
// profile places each job light (no database, preview or browser) or full, prints the change that runs
// only light jobs on PRs into a batch base, and estimates the saving from a measure report.
//   node desk-ci.mjs protection snapshot|restore <file>|pin|token [--repo owner/name] [--apply <plan id>]
// protection saves and restores branch protection and rulesets, pins required checks to the GitHub
// Actions app and makes the default workflow token read-only. Every write is gated on config §3
// ci-protection and printed as a plan first.
//   node desk-ci.mjs aws-fallback off --repo owner/name | status [--repo owner/name]
// aws-fallback turns a repo's AWS fallback off, or shows whether it is on, since when, and when the
// watchdog last ran (aws-fallback.mjs).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, realpathSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, basename, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { permissionOrUnset, queueFile, configValue, configValues, isNone } from './desk-env.mjs';
import { parseVerdict as gateVerdict } from '../templates/scripts/desk/review-gate.mjs';
// The workflow YAML scanner every rule here reads lines with.
import { parseWorkflow, checkNameOf, keyOf, blockAfter, mapping, unquote } from './workflow-yaml.mjs';
import { quantile } from './quantile.mjs';
import { repoRunnerFile, runListPath, storedRunList, storeRunList } from './run-lists.mjs';
import { pick } from './subcommands.mjs';
export { parseWorkflow, checkNameOf };

// ---- the rules --------------------------------------------------------------------------------

const all = (k) => (k ? [k.line, ...k.block] : []);
export const textOf = (k) => (k ? [k.value, ...k.block.map((l) => l.text)].join('\n') : '');

// Every secret but GITHUB_TOKEN a set of lines hands over, one hit per line.
function secretHits(lines, why = '') {
  const hits = [];
  for (const l of lines) {
    if (l.blank) continue;
    const names = [...l.text.matchAll(/\bsecrets\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1])
      .filter((s) => s.toUpperCase() !== 'GITHUB_TOKEN');
    if (/\bsecrets\s*\[/.test(l.text)) names.push('secrets[…]');
    if (/\btoJSON\s*\(\s*secrets\s*\)/i.test(l.text)) names.push('toJSON(secrets)');
    if (/^secrets\s*:\s*inherit$/.test(l.text)) names.push('secrets: inherit');
    if (names.length) hits.push({ line: l, kind: 'secret', why: `secret ${[...new Set(names)].join(', ')}${why}` });
  }
  return hits;
}

function idTokenHits(job, wf) {
  const own = job.keys.permissions;
  const perms = own ?? wf.permissions;
  const why = own ? '' : ' (inherited workflow-level permissions)';
  for (const l of all(perms)) {
    if (/\bid-token\s*:\s*write\b/.test(l.text)) return [{ line: l, kind: 'id-token', why: `id-token: write${why}` }];
    if (/^permissions\s*:\s*write-all$/.test(l.text)) return [{ line: l, kind: 'id-token', why: `permissions: write-all grants id-token${why}` }];
  }
  return [];
}

const environmentHits = (job) => (job.keys.environment
  ? [{ line: job.keys.environment.line, kind: 'environment', why: `environment ${textOf(job.keys.environment).trim().split('\n')[0] || ''}`.trim() }]
  : []);

const STAGING_URL = [
  /https?:\/\/[^\s'"]*\b(staging|preview)\b[^\s'"]*/i,
  /\b[\w.-]+\.vercel\.app\b/i,
  /\b[A-Z0-9_]*(STAGING|PREVIEW)[A-Z0-9_]*_URL\b/i,
  /\b(vars|env|secrets)\.[A-Z0-9_]*(STAGING|PREVIEW)[A-Z0-9_]*/i,
  /\bdeployment_status\.(target_url|environment_url)\b/,
];
function stagingHits(lines) {
  for (const l of lines) {
    const m = !l.blank && STAGING_URL.map((re) => re.exec(l.text)).find(Boolean);
    if (m) return [{ line: l, kind: 'staging', why: `staging or preview URL ${m[0]}` }];
  }
  return [];
}

// Actions and CLIs that exist to talk to an outside service. A download over curl counts too: the
// self-hosted VM's network is not GitHub's, so anything leaving it is placed hosted until reviewed.
const SERVICE_ACTION = /^(codecov|vercel|amondnet\/vercel-action|slackapi|rtcamp\/action-slack-notify|getsentry|chromaui|netlify|cloudflare|aws-actions|google-github-actions|azure|docker\/login-action|browserstack|saucelabs|percy|snyk|sonarsource|datadog|supabase|neondatabase|superfly|railwayapp)\b/i;
const SERVICE_CLI = /(^|[;&|(]\s*|^run:\s*|^-\s*run:\s*|\b(npx|bunx|dlx|exec)\s+)(vercel|netlify|flyctl|gcloud|aws|wrangler|heroku|railway|doctl|supabase|neonctl|sentry-cli|codecov)\s+[a-z-]/;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|([\w-]+\.)*github\.com|([\w-]+\.)*githubusercontent\.com|ghcr\.io)$/i;
function serviceHits(job) {
  for (const l of job.lines) {
    if (l.blank) continue;
    const uses = /^(?:-\s+)?uses\s*:\s*['"]?([^'"\s@]+)/.exec(l.text);
    if (uses && SERVICE_ACTION.test(uses[1])) return [{ line: l, kind: 'service', why: `third-party service action ${uses[1]}` }];
    const cli = SERVICE_CLI.exec(l.text);
    if (cli) return [{ line: l, kind: 'service', why: `third-party service CLI ${cli[3]}` }];
    const fetch = /\b(curl|wget)\b.*?https?:\/\/([^/\s'"$:]+)/.exec(l.text);
    if (fetch && !LOCAL_HOST.test(fetch[2])) return [{ line: l, kind: 'service', why: `outside host ${fetch[2]} (${fetch[1]})` }];
  }
  return [];
}

// Images published for amd64 only, which an arm64 self-hosted runner cannot run natively.
const AMD64_ONLY = [/^(docker\.io\/)?postgis\/postgis(:|$)/i, /^mcr\.microsoft\.com\/mssql\/server(:|$)/i];
// Every line of a job's `container:` and `services:` blocks, with the image it names, if any.
function imageLines(job) {
  return [job.keys.container, job.keys.services].filter(Boolean).flatMap(all)
    .map((l) => ({ line: l, image: /^(?:-\s+)?(?:image|container)\s*:\s*['"]?([^'"\s]+)/.exec(l.text)?.[1] ?? null }));
}
function imageHits(job) {
  for (const { line: l, image } of imageLines(job)) {
    if (image && AMD64_ONLY.some((re) => re.test(image))) return [{ line: l, kind: 'image', why: `image ${image} has no arm64 build` }];
    if (/--platform[=\s]+linux\/amd64\b/.test(l.text)) return [{ line: l, kind: 'image', why: 'container pinned to linux/amd64' }];
  }
  return [];
}

const PARITY = /\b(vercel[\s_-]*(parity|build)|production[\s_-]*build|prod[\s_-]*build|x64[\s_-]*parity|build[\s_-]*parity)\b/i;
function parityHits(job) {
  const name = job.keys.name;
  if (name && PARITY.test(name.value)) return [{ line: name.line, kind: 'parity', why: `production x64 build parity (name: ${name.value})` }];
  if (PARITY.test(job.id)) return [{ line: job.line, kind: 'parity', why: `production x64 build parity (job ${job.id})` }];
  const vb = job.lines.find((l) => !l.blank && /\bvercel\s+build\b/.test(l.text));
  return vb ? [{ line: vb, kind: 'parity', why: 'production x64 build parity (vercel build)' }] : [];
}

const inheritedEnv = (wf) => secretHits(all(wf.env), ' (inherited workflow-level env)');

// A YAML alias pulls in a block defined elsewhere (a secret env, an id-token permission) that the
// line rules above never see, so it is treated as handing over whatever it could.
const ALIAS = /(?:^|:\s+|-\s+|[[,{]\s*)\*([A-Za-z0-9_-]+)\s*(?:$|[,\]}])/;
function aliasHits(lines, why = '') {
  for (const l of lines) {
    const m = !l.blank && !l.scalar && ALIAS.exec(l.text);
    if (m) return [{ line: l, kind: 'alias', why: `YAML alias *${m[1]}${why}, which may carry a secret or permission not checked here` }];
  }
  return [];
}
const inheritedAliases = (wf) => aliasHits([...all(wf.env), ...all(wf.permissions)], ' (workflow level)');

export function hostedReasons(job, wf) {
  return [
    ...secretHits(job.lines), ...inheritedEnv(wf),
    ...environmentHits(job), ...idTokenHits(job, wf),
    ...stagingHits([...job.lines, ...all(wf.env)]),
    ...serviceHits(job), ...imageHits(job), ...parityHits(job),
    ...aliasHits(job.lines), ...inheritedAliases(wf),
  ];
}

// A job that calls a reusable workflow, in this repo (`./…`, read in its own file) or outside it.
function reusableCall(job) {
  const uses = job.keys.uses;
  if (!uses || job.keys['runs-on']) return null;
  const local = uses.value.startsWith('./');
  return { line: uses.line.n, uses: uses.value, local, why: local ? null : `calls ${uses.value}, a workflow outside this repo that cannot be read here` };
}

// With the repo's .github/desk-ci.yml read (ciConfigFor): a job on a declared AWS runner label names
// it, and every job of a workflow listed under hosted-workflows is placed hosted. A repo that declares
// AWS runner labels places every other job aws, except one that needs x64 where it declares no x64
// label, and a call to a reusable workflow outside the repo.
export function classify(text, { awsLabels = [], x64Labels = [], hostedWorkflow = false } = {}) {
  const wf = parseWorkflow(text);
  return wf.jobs.map((job) => {
    const reasons = hostedReasons(job, wf);
    const today = AWS_TODAY(runnersOf(job, awsLabels).aws);
    if (hostedWorkflow) return { job: job.id, placement: 'hosted', line: job.line.n, why: `hosted-workflows (${CI_CONFIG})${today}`, also: reasons };
    if (awsLabels.length) return awsPlacement(job, reasons, today, x64Labels);
    if (reasons.length) return { job: job.id, placement: 'hosted', line: reasons[0].line.n, why: `${reasons[0].why}${today}`, also: reasons.slice(1) };
    const call = reusableCall(job);
    if (call && !call.local) return { job: job.id, placement: 'hosted', line: call.line, why: call.why, also: [] };
    return untriggered(job, call, today, 'self-hosted');
  });
}

// A job with nothing keeping it hosted: a call to a workflow in this repo, or one with runs-on.
function untriggered(job, call, today, placement) {
  if (call) return { job: job.id, placement, line: call.line, why: `calls ${call.uses}: no hosted trigger here; its own jobs are placed in that file`, also: [] };
  const ro = job.keys['runs-on'];
  const runsOn = today || (ro ? ` (runs-on today: ${textOf(ro).replace(/\s+/g, ' ').trim()})` : '');
  return { job: job.id, placement, line: job.line.n, why: `no hosted trigger${runsOn}`, also: [] };
}

// On a repo's AWS runners, which are Linux and arm64 unless declared under aws-x64-runner-labels, a
// secret, an environment, id-token or an outside service is no reason to stay hosted. Needing macOS or
// Windows is, and so is needing x64 where no x64 label is declared. A call to a workflow has no
// runs-on: one outside the repo stays hosted, and one inside is placed in its own file.
const NEEDS_X64 = new Set(['image', 'parity']);
const NOT_LINUX = /^(macos|windows)(-|$)/i;
function osHit(job) {
  const choices = runsOnChoices(job);
  const labels = (choices?.sets ?? []).filter(Array.isArray).flat()
    .filter((l) => typeof l === 'string' && NOT_LINUX.test(l.trim())).map((l) => l.trim());
  return labels.length ? { line: job.keys['runs-on'].line, why: `runs-on ${[...new Set(labels)].join(', ')}` } : null;
}
function awsPlacement(job, reasons, today, x64Labels) {
  const rest = (r0) => reasons.filter((r) => r !== r0);
  const call = reusableCall(job);
  if (call && !call.local) return { job: job.id, placement: 'hosted', line: call.line, why: call.why, also: reasons };
  const os = !call && osHit(job);
  if (os) return { job: job.id, placement: 'hosted', line: os.line.n, why: `needs macOS or Windows: ${os.why}, and the repo's AWS runners are Linux${today}`, also: reasons };
  const x64 = !call && reasons.find((r) => NEEDS_X64.has(r.kind));
  if (x64 && !x64Labels.length) return { job: job.id, placement: 'hosted', line: x64.line.n, why: `needs x64: ${x64.why}, and the repo's AWS runners are arm64${today}`, also: rest(x64) };
  if (x64) return { job: job.id, placement: 'aws', line: x64.line.n, why: `needs x64: ${x64.why}, on AWS x64 runner ${x64Labels[0]}${today}`, also: rest(x64) };
  const own = call ? reasons.filter((r) => !NEEDS_X64.has(r.kind)) : reasons;
  if (own.length) return { job: job.id, placement: 'aws', line: own[0].line.n, why: `${own[0].why}, which the AWS runners take${today}`, also: reasons.filter((r) => r !== own[0]) };
  return untriggered(job, call, today, 'aws');
}

// ---- runs-on ----------------------------------------------------------------------------------

export const HOSTED_LABEL = /^(ubuntu|macos|windows)-[a-z0-9.-]+$/i;
const ACTOR = (op) => `(?:github\\.actor\\s*${op}\\s*'dependabot\\[bot\\]'|'dependabot\\[bot\\]'\\s*${op}\\s*github\\.actor)`;
const DEPENDABOT_EQ = new RegExp(`${ACTOR('==')}\\s*&&\\s*'([^']*)'`);
const DEPENDABOT_NE = new RegExp(`${ACTOR('!=')}\\s*&&\\s*'[^']*'\\s*\\|\\|\\s*'([^']*)'`);

// What runs-on gives Dependabot: 'hosted' (a GitHub-hosted or declared AWS runner), 'not-hosted' (the
// branch exists but picks anything else, or cannot be read), or 'missing'.
function dependabotBranch(text, aws) {
  const m = DEPENDABOT_EQ.exec(text) ?? DEPENDABOT_NE.exec(text);
  if (m) { const t = tokens(m[1]); return t.length && runnerOf(t, aws) !== 'self-hosted' ? 'hosted' : 'not-hosted'; }
  return new RegExp(ACTOR('[!=]=')).test(text) ? 'not-hosted' : 'missing';
}

export const tokens = (s) => s.split(/[\s,[\]"'{}]+/).filter((t) => t && t !== '-' && !/^[\w-]+:$/.test(t));

// A YAML flow sequence's items, split at top-level commas: a `${{ }}` or a quoted item may hold one.
function flowItems(s) {
  const inner = s.trim().replace(/^\[([\s\S]*)\]$/, '$1');
  const items = [];
  let cur = '';
  let q = '';
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (q) { if (c === q) q = ''; cur += c; continue; }
    if (inner.startsWith('${{', i)) { depth++; cur += '${{'; i += 2; continue; }
    if (depth && inner.startsWith('}}', i)) { depth--; cur += '}}'; i += 1; continue; }
    if (!depth && (c === '"' || c === "'")) q = c;
    else if (!depth && (c === '[' || c === '{')) q = c === '[' ? ']' : '}';
    if (!depth && c === ',') { items.push(cur.trim()); cur = ''; } else cur += c;
  }
  if (cur.trim()) items.push(cur.trim());
  return items;
}
const yamlScalar = (s) => {
  const t = s.trim();
  if (/^'[\s\S]*'$/.test(t)) return t.slice(1, -1).replace(/''/g, "'");
  if (/^"[\s\S]*"$/.test(t)) return t.slice(1, -1).replace(/\\(["\\])/g, '$1');
  return t;
};
// A YAML value as a label set when written as a list, else as one string.
const yamlValue = (s) => (/^\[[\s\S]*\]$/.test(s.trim()) ? flowItems(s).map(yamlScalar) : yamlScalar(s));
// How deep in `{` and `[` the end of a flow text sits, quoted strings skipped.
const nesting = (s) => {
  let braces = 0;
  let brackets = 0;
  let q = '';
  for (const c of s) {
    if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c;
    else if (c === '{') braces++; else if (c === '}') braces--; else if (c === '[') brackets++; else if (c === ']') brackets--;
  }
  return { braces, brackets };
};
// A key's value with a flow sequence that runs on over the lines after it (`following`, whatever their
// indent) read through to its closing bracket.
const flowValue = (value = '', following = []) => {
  let v = value.trim();
  if (!v.startsWith('[')) return value;
  for (const l of following) {
    if (nesting(v).brackets <= 0) break;
    if (!l.blank && !l.scalar) v += ` ${l.text}`;
  }
  return nesting(v).brackets <= 0 ? v : `${v}]`;
};
// Whether a flow match at `at` in a `matrix:` line is one of the matrix's own axes: one mapping deep,
// in no list. A key inside an include or exclude entry is one value, not an axis.
const isFlowAxis = (text, at) => {
  const { braces, brackets } = nesting(text.slice(text.indexOf(':') + 1, at + 1));
  return braces === 1 && brackets === 0;
};

// Whether a YAML value is an expression, quoted or not.
const isExpr = (s) => /^["']?\s*\$\{\{/.test(s.trim());
// Whether a flow value is computed: an expression itself, or a list with an expression for an item.
const computedFlow = (v) => {
  const t = v.trim();
  if (isExpr(t)) return true;
  if (!t.startsWith('[')) return false;
  let end = 1;
  while (end < t.length && nesting(t.slice(0, end)).brackets > 0) end++;
  return flowItems(t.slice(0, end)).some(isExpr);
};
// Whether a line of YAML holds an alias (`*name`) or a merge key (`<<:`) where a value starts. A
// quoted string is text, and so is the rest of a plain value once it starts (`it's the '90s`).
function yamlAlias(line) {
  let start = true;
  let quoted = false; // just past a quoted string: a `:` there ends a key, space after it or not
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const next = line[i + 1] ?? ' ';
    if (start && /\s/.test(c)) continue;
    if (start && (c === "'" || c === '"')) {
      for (i++; i < line.length; i++) {
        if (c === '"' && line[i] === '\\') i++;
        else if (line[i] === c) { if (c === "'" && line[i + 1] === "'") i++; else break; }
      }
      start = false;
      quoted = true;
      continue;
    }
    if (start && c === '*' && /[^\s,[\]{}]/.test(next)) return true;
    if (start && /^<<\s*:/.test(line.slice(i))) return true;
    if (start && c === '-' && /\s/.test(next)) continue;
    if (/[,[{]/.test(c) || (c === ':' && (quoted || /\s/.test(next)))) start = true;
    else start = false;
    quoted = quoted && /\s/.test(c);
  }
  return false;
}

// Whether the matrix has an include of its own that it computes (an expression anywhere in it) or
// that comes from elsewhere (a YAML alias): that can add any value to any key, so no key's values can
// be read here. An include field inside an axis value is not the matrix's, and an exclude only removes.
const computedInclude = (lines) => {
  const mi = lines.findIndex((l) => keyOf(l)?.key === 'matrix');
  if (mi < 0) return false;
  const kv = keyOf(lines[mi]);
  const block = blockAfter(lines, mi);
  // A flow mapping, on the `matrix:` line or below it, over one line or several (at any indent): read
  // it as one text, through to its closing brace.
  const own = [kv.value, ...block.filter((l) => !l.blank && !l.scalar).map((l) => l.text)];
  let flow = own.join(' ').trim();
  if (flow.startsWith('{')) {
    for (const l of lines.slice(mi + 1 + block.length)) {
      if (nesting(flow).braces <= 0) break;
      if (!l.blank && !l.scalar) { flow += ` ${l.text}`; own.push(l.text); }
    }
  }
  // A YAML alias or merge key brings in entries written elsewhere in the file, which this matrix's own
  // text cannot show, so it is read as unreadable too.
  if (own.some(yamlAlias)) return true;
  if (flow.startsWith('{')) {
    const text = `matrix: ${flow}`;
    return [...text.matchAll(/[{,]\s*["']?include["']?\s*:/g)]
      .some((m) => isFlowAxis(text, m.index) && computedFlow(text.slice(m.index + m[0].length)));
  }
  if (kv.value) return false;
  const axisIndent = block.find((l) => !l.blank && !l.scalar)?.indent;
  return block.some((l, j) => {
    if (l.indent !== axisIndent || /^-\s/.test(l.text) || keyOf(l)?.key !== 'include') return false;
    // However the include is spelled (a scalar, quoted or not, on its line or below; a flow list; a
    // block list; a block scalar), an expression anywhere in it is read as one that can add any
    // value. That also counts an expression in a field of a static entry, which errs toward reporting.
    const idx = mi + 1 + j;
    const text = [flowValue(keyOf(l).value, lines.slice(idx + 1)), ...blockAfter(lines, idx).map((b) => b.text)].join(' ');
    return text.includes('${{');
  });
};

// The values matrix.<key> can take, or null when the matrix is computed and cannot be read here. A
// key directly under `matrix:` lists its values; one in an include or exclude entry is one value.
// `includes: false` leaves a computed include unread, as it was before AWS runner labels existed.
function matrixValues(job, key, { includes = true } = {}) {
  const strat = job.keys.strategy;
  if (!strat) return null;
  const vals = [];
  const lines = strat.block;
  if (includes && computedInclude(lines)) return null;
  let found = false;
  const flow = new RegExp(`[{,]\\s*${key}\\s*:\\s*(\\[[^\\]]*\\]|[^,}]+)`, 'g');
  const mi = lines.findIndex((l) => keyOf(l)?.key === 'matrix');
  const axisIndent = mi >= 0 ? blockAfter(lines, mi).find((l) => !l.blank && !l.scalar)?.indent : undefined;
  lines.forEach((l, idx) => {
    if (l.scalar) return;
    const kv = keyOf(l);
    for (const m of l.text.matchAll(flow)) {
      found = true;
      const v = yamlValue(m[1]);
      if (kv?.key === 'matrix' && Array.isArray(v) && isFlowAxis(l.text, m.index)) vals.push(...flowItems(m[1]).map(yamlValue)); else vals.push(v);
    }
    if (!kv || kv.key !== key) return;
    found = true;
    const axis = l.indent === axisIndent && !/^-\s/.test(l.text);
    const block = blockAfter(lines, idx);
    const items = block.filter((b) => !b.blank).map((b) => b.text.replace(/^-\s*/, ''));
    if (kv.value) {
      const value = flowValue(kv.value, lines.slice(idx + 1));
      const v = yamlValue(value);
      if (axis && Array.isArray(v)) vals.push(...flowItems(value).map(yamlValue)); else vals.push(v);
    } else if (axis) vals.push(...items.map(yamlValue));
    else vals.push(items.map(yamlScalar));
  });
  if (!found || JSON.stringify(vals).includes('${{')) return null;
  return vals;
}

// ---- what a runs-on expression can resolve to ----
// A `${{ }}` expression is evaluated to every value it can take. ANY stands for a value read from
// somewhere this file does not fix, FALSY for a falsy one of those. A comparison or a `!` yields only
// true or false, so whatever it reads is not a label source.
const ANY = Symbol('any');
const FALSY = Symbol('falsy');
const MAX_VALUES = 64;
const isTruthy = (v) => v !== FALSY && !(v === false || v === 0 || v === '' || v === null || Number.isNaN(v));
const capped = (vs) => {
  const seen = new Map();
  for (const v of vs) seen.set(typeof v === 'symbol' ? v : JSON.stringify(v), v);
  return seen.size > MAX_VALUES ? [ANY] : [...seen.values()];
};
const BOOLEANS = [true, false];
const BOOLEAN_FUNCTIONS = new Set(['contains', 'startswith', 'endswith', 'success', 'always', 'failure', 'cancelled']);

function lexExpr(src) {
  const out = [];
  const re = /\s*(?:('(?:[^']|'')*')|(\d+(?:\.\d+)?|0x[0-9a-f]+)|([A-Za-z_][\w-]*)|(==|!=|<=|>=|&&|\|\||[<>!().,[\]*]))/iy;
  let m;
  while (re.lastIndex < src.length) {
    const at = re.lastIndex;
    if (!(m = re.exec(src))) { if (/^\s*$/.test(src.slice(at))) break; return null; }
    if (m[1] != null) out.push({ str: m[1].slice(1, -1).replace(/''/g, "'") });
    else if (m[2] != null) out.push({ num: Number(m[2]) });
    else if (m[3] != null) out.push({ id: m[3] });
    else out.push({ op: m[4] });
  }
  return out;
}

function formatValues(args) {
  let results = [[]];
  for (const vs of args) {
    if (vs.some((v) => typeof v === 'symbol' || (v !== null && typeof v === 'object'))) return [ANY];
    results = results.flatMap((r) => vs.map((v) => [...r, v]));
    if (results.length > MAX_VALUES) return [ANY];
  }
  return capped(results.map(([t, ...rest]) => String(t).replace(/\{\{|\}\}|\{(\d+)\}/g, (s, n) => (n == null ? s[0] : String(rest[n] ?? '')))));}

// The values a GitHub Actions expression can take, matrix values read from the job.
export function exprValues(src, job) {
  const toks = lexExpr(src);
  if (!toks) return [ANY];
  let i = 0;
  const peek = (op) => toks[i]?.op === op;
  const take = (op) => { if (!peek(op)) throw new Error(`expected ${op}`); i++; };
  function primary() {
    const t = toks[i++];
    if (!t) throw new Error('unexpected end');
    if (t.str != null) return [t.str];
    if (t.num != null) return [t.num];
    if (t.op === '(') { const v = or(); take(')'); return v; }
    if (t.op === '!') { unary(); return BOOLEANS; }
    if (!t.id) throw new Error(`unexpected ${t.op}`);
    const lc = t.id.toLowerCase();
    if (lc === 'true') return [true];
    if (lc === 'false') return [false];
    if (lc === 'null') return [null];
    if (peek('(')) {
      i++;
      const args = [];
      while (!peek(')')) { args.push(or()); if (!peek(')')) take(','); }
      i++;
      if (BOOLEAN_FUNCTIONS.has(lc)) return BOOLEANS;
      if (lc === 'format' && args.length) return formatValues(args);
      if (lc === 'fromjson' && args.length === 1) {
        return capped(args[0].map((v) => { if (typeof v !== 'string') return ANY; try { return JSON.parse(v); } catch { return ANY; } }));
      }
      return [ANY];
    }
    const path = [t.id];
    let indexed = false;
    while (peek('.') || peek('[')) {
      if (peek('.')) { i++; const p = toks[i++]; if (!p || !(p.id || p.op === '*')) throw new Error('bad property'); path.push(p.id ?? '*'); } else { i++; or(); take(']'); indexed = true; }
    }
    const vals = !indexed && path.length === 2 && path[0] === 'matrix' ? matrixValues(job, path[1]) : null;
    return vals ?? [ANY];
  }
  function unary() { return primary(); }
  function compare() {
    let v = unary();
    while (['<', '<=', '>', '>=', '==', '!='].some(peek)) { i++; unary(); v = BOOLEANS; }
    return v;
  }
  function and() {
    let v = compare();
    while (peek('&&')) {
      i++;
      const right = compare();
      v = capped([...v.flatMap((x) => (x === ANY ? [FALSY] : isTruthy(x) ? [] : [x])), ...right]);
    }
    return v;
  }
  function or() {
    let v = and();
    while (peek('||')) { i++; const right = and(); v = capped([...v.filter(isTruthy), ...right]); }
    return v;
  }
  try {
    const v = or();
    return i === toks.length ? v : [ANY];
  } catch { return [ANY]; }
}

// A string with `${{ }}` in it: every value it can take, or a lone expression's own values.
function templateValues(s, job) {
  const parts = s.split(/\$\{\{([\s\S]*?)\}\}/);
  if (parts.length === 3 && parts[0].trim() === '' && parts[2].trim() === '') return exprValues(parts[1], job);
  const args = parts.map((p, idx) => (idx % 2 ? exprValues(p, job).map((v) => (v === FALSY ? ANY : v)) : [p.replace(/[{}]/g, (c) => c + c)]));
  return formatValues([[parts.map((_, idx) => `{${idx}}`).join('')], ...args]);
}

// The label sets runs-on can pick: { group, sets: [[label, …] | ANY] }, or null with no runs-on.
function runsOnChoices(job) {
  const ro = job.keys['runs-on'];
  if (!ro) return null;
  const sub = mapping(ro.block);
  if (sub.group) return { group: true, sets: [] };
  const src = sub.labels ?? ro;
  const value = /^[|>]/.test(src.value) ? src.block.map((l) => l.text).join(' ') : flowValue(src.value, job.lines.slice(job.lines.indexOf(src.line) + 1));
  const items = value ? (/^\[[\s\S]*\]$/.test(value.trim()) ? flowItems(value) : [value])
    : src.block.filter((l) => !l.blank && /^-(\s|$)/.test(l.text)).map((l) => l.text.replace(/^-\s*/, ''));
  const single = items.length === 1 && !/^\[/.test(value?.trim() ?? '');
  const perItem = items.map((it) => {
    const s = yamlScalar(it);
    return s.includes('${{') ? templateValues(s, job) : [s];
  });
  if (single) return { group: false, sets: perItem[0].filter(isTruthy).map((v) => (Array.isArray(v) ? v : typeof v === 'symbol' ? ANY : [v])) };
  let sets = [[]];
  for (const vs of perItem) {
    if (vs.some((v) => typeof v === 'symbol' || Array.isArray(v))) return { group: false, sets: [ANY] };
    sets = sets.flatMap((st) => vs.map((v) => [...st, v]));
    if (sets.length > MAX_VALUES) return { group: false, sets: [ANY] };
  }
  return { group: false, sets };
}

// What a set of labels lands on: 'hosted' (GitHub-hosted images only), 'aws' (the repo's declared
// AWS runner labels, with or without `self-hosted`), or 'self-hosted' (anything else).
function runnerOf(set, aws) {
  if (set === ANY) return 'self-hosted';
  const labels = set.map((l) => (typeof l === 'string' ? l.trim().toLowerCase() : l)).filter((l) => l !== '');
  if (labels.some((l) => typeof l !== 'string')) return 'self-hosted';
  if (labels.length && labels.every((l) => HOSTED_LABEL.test(l))) return 'hosted';
  const own = labels.filter((l) => l !== 'self-hosted');
  return own.length && own.every((l) => aws.has(l)) ? 'aws' : 'self-hosted';
}

// The declared AWS labels and each one's on-demand twin, which the same runners carry.
export const awsSet = (labels = []) => new Set(labels.flatMap((l) => [l.toLowerCase(), `${l.toLowerCase()}-on-demand`]));

// The runners runs-on can pick, of 'hosted', 'aws' and 'self-hosted', and the AWS labels among them.
export function runnersOf(job, awsLabels = []) {
  const choices = runsOnChoices(job);
  if (!choices) return { kinds: new Set(), aws: [] };
  if (choices.group) return { kinds: new Set(['self-hosted']), aws: [] };
  const aws = awsSet(awsLabels);
  const kinds = new Set(choices.sets.map((s) => runnerOf(s, aws)));
  const labels = choices.sets.filter((s) => runnerOf(s, aws) === 'aws').flatMap((s) => s.filter((l) => l.trim() && l.trim().toLowerCase() !== 'self-hosted').map((l) => l.trim()));
  return { kinds, aws: [...new Set(labels)].sort() };
}

// Whether runs-on can resolve to a self-hosted runner the repo has not declared as an AWS runner: a
// self-hosted or custom label, a runner group, or a value read from somewhere this file does not fix.
// A repo that declares no AWS runner labels is read as it was before .github/desk-ci.yml existed, so
// its ci-lint output does not change: every quoted literal in an expression is a possible label.
function canResolveSelfHosted(job, awsLabels) {
  if (awsLabels.length) return runnersOf(job, awsLabels).kinds.has('self-hosted');
  const ro = job.keys['runs-on'];
  if (!ro) return false;
  const text = textOf(ro);
  if (/(^|\n)\s*group\s*:/.test(text)) return true;
  const cands = [];
  let unknown = false;
  const rest = text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expr) => {
    const e = expr
      .replace(/[\w.[\]-]+\s*[!=]=\s*'[^']*'/g, '')
      .replace(/'[^']*'\s*[!=]=\s*[\w.[\]-]+/g, '');
    for (const m of e.matchAll(/'([^']*)'/g)) cands.push(...tokens(m[1]));
    for (const m of e.replace(/'[^']*'/g, '').matchAll(/\b(matrix|inputs|vars|env|needs|steps|github|jobs)\.([\w-]+)/g)) {
      const vals = m[1] === 'matrix' ? matrixValues(job, m[2], { includes: false }) : null;
      if (vals) cands.push(...vals.flat().flatMap(tokens)); else unknown = true;
    }
    return ' ';
  });
  cands.push(...tokens(rest.replace(/(^|\n)\s*labels\s*:/g, ' ')));
  return unknown || cands.some((c) => !HOSTED_LABEL.test(c));
}

// ---- .github/desk-ci.yml ----
// A repo declares its AWS runner labels and the workflows kept on GitHub-hosted runners:
//   aws-runner-labels: [voicepa-linux-arm64, voicepa-linux-arm64-8cpu]   # arm64
//   aws-x64-runner-labels: [voicepa-linux-x64]
//   hosted-workflows:
//     - release.yml
// and the CI steps, by name, whose result a rerun cannot change (no-rerun.mjs):
//   no-rerun-steps:
//     - The line counts do not rise
export const CI_CONFIG = '.github/desk-ci.yml';

export function parseCiConfig(text) {
  const { lines } = parseWorkflow(text);
  const out = { 'aws-runner-labels': [], 'aws-x64-runner-labels': [], 'hosted-workflows': [], 'no-rerun-steps': [] };
  lines.forEach((l, idx) => {
    const kv = l.indent === 0 ? keyOf(l) : null;
    if (!kv || !(kv.key in out)) return;
    const items = kv.value
      ? flowItems(flowValue(kv.value, lines.slice(idx + 1))).map((v) => ({ value: yamlScalar(v), line: l.n }))
      : blockAfter(lines, idx).filter((b) => !b.blank && /^-(\s|$)/.test(b.text)).map((b) => ({ value: yamlScalar(b.text.replace(/^-\s*/, '')), line: b.n }));
    out[kv.key].push(...items.filter((x) => x.value));
  });
  const labels = (key) => out[key].filter((x) => !notAws(x.value)).map((x) => x.value);
  const x64Labels = labels('aws-x64-runner-labels');
  return {
    awsLabels: [...labels('aws-runner-labels'), ...x64Labels],
    x64Labels,
    hostedWorkflows: out['hosted-workflows'].map((x) => basename(x.value)),
    noRerunSteps: out['no-rerun-steps'].map((x) => x.value),
    findings: ['aws-runner-labels', 'aws-x64-runner-labels'].flatMap((key) => out[key].filter((x) => notAws(x.value))
      .map((x) => ({ job: key, line: x.line, problem: `${x.value} is ${x.value === 'self-hosted' ? 'the bare self-hosted label' : 'a GitHub-hosted label'}, not an AWS runner label` }))),
  };
}
const notAws = (label) => label.toLowerCase() === 'self-hosted' || HOSTED_LABEL.test(label);

// The desk-ci.yml of the repo holding a workflow file: the nearest one walking up from it, stopping
// at the repo root (the directory holding .git).
export function ciConfigFor(workflowFile) {
  let dir = dirname(resolve(workflowFile));
  for (;;) {
    const file = join(dir, CI_CONFIG);
    if (existsSync(file)) return { file, ...parseCiConfig(readFileSync(file, 'utf8')) };
    if (existsSync(join(dir, '.git')) || dirname(dir) === dir) return null;
    dir = dirname(dir);
  }
}

const AWS_TODAY = (labels) => (labels.length ? ` (runs-on today: AWS runner ${labels.join(', ')})` : '');

export function lint(text, { awsLabels = [], hostedWorkflow = false } = {}) {
  const wf = parseWorkflow(text);
  const out = [];
  for (const job of wf.jobs) {
    const ro = job.keys['runs-on'];
    if (hostedWorkflow && [...runnersOf(job, awsLabels).kinds].some((k) => k !== 'hosted')) {
      out.push({ job: job.id, line: ro.line.n, problem: `is in a workflow listed under hosted-workflows in ${CI_CONFIG} but runs-on can pick a runner that is not GitHub-hosted` });
    }
    if (!canResolveSelfHosted(job, awsLabels)) continue;
    const hits = [...secretHits(job.lines), ...inheritedEnv(wf), ...environmentHits(job), ...idTokenHits(job, wf),
      ...aliasHits(job.lines), ...inheritedAliases(wf)];
    for (const h of hits) out.push({ job: job.id, line: h.line.n, problem: `can run self-hosted but receives ${h.why}` });
    const dependabot = dependabotBranch(textOf(ro), awsSet(awsLabels));
    if (dependabot === 'missing') {
      out.push({ job: job.id, line: ro.line.n, problem: "can run self-hosted but runs-on has no github.actor == 'dependabot[bot]' branch to a hosted runner" });
    } else if (dependabot === 'not-hosted') {
      out.push({ job: job.id, line: ro.line.n, problem: "can run self-hosted and its github.actor == 'dependabot[bot]' branch does not pick a GitHub-hosted runner" });
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

// ---- measure: the numbers -----------------------------------------------------------------------
// Runs, jobs and pull requests are the REST API's own shapes. A run's jobs (`filter=all`) carry
// every attempt, so a red attempt a re-run later turned green is still seen.

const RED = new Set(['failure', 'timed_out', 'startup_failure']);
const DECIDED = new Set(['success', ...RED]);
// A cancelled or approval-waiting attempt is neither red nor a pass.
const PASSING = new Set(['success', 'skipped', 'neutral']);
const ms = (s) => (s ? Date.parse(s) : NaN);
const finite = (xs) => xs.filter(Number.isFinite);

export { quantile };

export const isSelfHosted = (job) => (job.labels ?? []).includes('self-hosted')
  || (!!job.runner_group_name && job.runner_group_name !== 'GitHub Actions');

// A GitHub-hosted job stops at 6 hours, so a longer span (a stuck job's cancelled record) counts as
// 360 minutes. A self-hosted job has no such limit and is counted as reported.
export const HOSTED_CAP = 360;
const jobSpan = (job) => { const d = ms(job.completed_at) - ms(job.started_at); return Number.isFinite(d) && d > 0 ? d / 60000 : 0; };
const rawMinutes = (job) => Math.ceil(jobSpan(job));
export const isCapped = (job) => !isSelfHosted(job) && rawMinutes(job) > HOSTED_CAP;

// GitHub bills each hosted job in whole minutes, rounded up; a self-hosted runner is the repo's own
// EC2 instance, which bills by the second, so its jobs count to the second. A job that never ran
// counts nothing.
export function jobMinutes(job) {
  if (isSelfHosted(job)) return jobSpan(job);
  return isCapped(job) ? HOSTED_CAP : rawMinutes(job);
}

// Hosted minutes bill at the runner OS's multiplier.
const osMultiplier = (job) => { const l = (job.labels ?? []).join(' '); return /macos/i.test(l) ? 10 : /windows/i.test(l) ? 2 : 1; };

// Red and re-run runs are what the PR figures turn on, so their jobs are read first; the rest are
// sampled per workflow, red-or-green and month (by run creation date), and scaled back up within it,
// so each month's minutes come from that month's own runs. A workflow is its file (its id, else its
// path without the `@ref` a run may carry): Dependabot names every run after its update, so grouping
// by name would make each run a workflow of its own.
const mustRead = (run) => RED.has(run.conclusion) || (run.run_attempt ?? 1) > 1;
const pathOf = (run) => (run.path ?? '').replace(/@.*$/, '');
const workflowOf = (run) => (run.workflow_id != null ? `id:${run.workflow_id}` : pathOf(run) || run.name || '?');
const spanMinutes = (run) => { const d = ms(run.updated_at) - ms(run.run_started_at ?? run.created_at); return Number.isFinite(d) && d > 0 ? d / 60000 : 0; };
// A run that did not pass and lasted past the hosted cap may hold a stuck job (a job GitHub stops at
// 6 h fails or is cancelled). It is read before anything else and stands for itself alone, as does
// any run read with a capped job, so a capped job's 360 minutes are never multiplied by a stratum's
// weight.
const isLong = (run) => !PASSING.has(run.conclusion) && spanMinutes(run) > HOSTED_CAP;
const stratum = (run, solo = new Set()) => `${workflowOf(run)}\u0000${isLong(run) || solo.has(run.id) ? `solo:${run.id}` : mustRead(run) ? 'red' : 'rest'}\u0000${(run.created_at ?? '').slice(0, 7)}`;

// The fewest runs of a stratum read when the budget allows, so no month rests on one or two runs.
const MIN_READS = 3;

export function pickSample(runs, n) {
  if (n >= runs.length) return runs.slice();
  const groupOf = (rs) => { const g = new Map(); for (const r of rs) { const k = stratum(r); if (!g.has(k)) g.set(k, []); g.get(k).push(r); } return g; };
  const picked = new Set();
  const take = (r) => { if (picked.size < n) picked.add(r); };
  for (const r of runs) if (isLong(r)) take(r);
  const groups = groupOf(runs.filter((r) => !isLong(r)));
  const keys = [...groups.keys()].sort((a, b) => Number(a.includes('\u0000rest\u0000')) - Number(b.includes('\u0000rest\u0000')));
  for (const k of keys) take(groups.get(k)[0]);
  for (const r of runs) if (mustRead(r)) take(r);
  if (picked.size >= n) return runs.filter((r) => picked.has(r));

  // The rest goes where it most narrows each month's minutes: a stratum's need is its runs times the
  // spread of their lengths (run start to last update), over its month's total length (Neyman
  // allocation, per month). Every stratum first gets MIN_READS, then each read goes to the stratum it
  // helps most, so the reads end up in proportion to need.
  const monthLen = new Map();
  for (const r of runs) { const mo = (r.created_at ?? '').slice(0, 7); monthLen.set(mo, (monthLen.get(mo) ?? 0) + spanMinutes(r)); }
  const strata = keys.filter((k) => k.includes('\u0000rest\u0000')).map((k) => {
    const rs = groups.get(k);
    const lens = rs.map(spanMinutes);
    const avg = lens.reduce((t, x) => t + x, 0) / rs.length;
    const sd = Math.sqrt(lens.reduce((t, x) => t + (x - avg) ** 2, 0) / rs.length);
    return { rs, need: (rs.length * sd) / (monthLen.get(k.split('\u0000')[2]) || 1), q: rs.filter((r) => picked.has(r)).length };
  });
  if (!strata.some((s) => s.need > 0)) for (const s of strata) s.need = s.rs.length;
  let left = n - picked.size;
  for (let round = 1; round <= MIN_READS && left > 0; round++) {
    for (const s of [...strata].sort((a, b) => b.need - a.need)) if (left > 0 && s.q < Math.min(round, s.rs.length)) { s.q++; left--; }
  }
  // Moving a stratum from q to q + 1 reads takes need² × (1/q − 1/(q + 1)) off the summed variance.
  const gain = (s) => (s.q >= s.rs.length ? -1 : s.need ** 2 / (s.q * (s.q + 1)));
  while (left > 0) {
    let best = null;
    for (const s of strata) if (gain(s) >= 0 && (!best || gain(s) > gain(best))) best = s;
    if (!best) break;
    best.q++;
    left--;
  }
  // Within a stratum, the runs read are spread evenly over its runs ordered by length, so short and
  // long ones are both read.
  for (const s of strata) {
    const unread = s.rs.filter((r) => !picked.has(r)).sort((a, b) => spanMinutes(a) - spanMinutes(b));
    const q = s.q - (s.rs.length - unread.length);
    for (let i = 0; i < q; i++) picked.add(unread[Math.floor(((i + 0.5) * unread.length) / q)]);
  }
  return runs.filter((r) => picked.has(r));
}

// Each read run stands for the runs of its stratum that were not read.
export function sampleWeights(runs, readIds, solo = new Set()) {
  const total = new Map();
  const read = new Map();
  for (const r of runs) {
    const k = stratum(r, solo);
    total.set(k, (total.get(k) ?? 0) + 1);
    if (readIds.has(r.id)) read.set(k, (read.get(k) ?? 0) + 1);
  }
  const w = new Map();
  for (const r of runs) if (readIds.has(r.id)) w.set(r.id, total.get(stratum(r, solo)) / read.get(stratum(r, solo)));
  return w;
}

// A run is red only as GitHub shows it. The latest attempt takes the run's own conclusion, which a
// continue-on-error job's failure never turns red. The API keeps no conclusion for an earlier
// attempt, so that is read from its jobs: any failed job counts, except one that has failed in a run
// GitHub concluded success. Today's required checks are not applied to older runs.
const jobKey = (run, job) => `${workflowOf(run)}\u0000${job.name}`;

function nonBlockingJobs(runs, jobs) {
  const out = new Set();
  for (const r of runs) {
    if (!PASSING.has(r.conclusion)) continue;
    const last = r.run_attempt ?? 1;
    for (const j of jobs.get(r.id) ?? []) if ((j.run_attempt ?? 1) === last && RED.has(j.conclusion)) out.add(jobKey(r, j));
  }
  return out;
}

// One record per attempt of a run. Without its jobs only the latest attempt is known.
function attemptsOf(run, jobs, estimate, nonBlocking = new Set()) {
  const blocks = (j) => !nonBlocking.has(jobKey(run, j));
  const latest = run.run_attempt ?? 1;
  const byAttempt = new Map();
  for (const j of jobs ?? []) {
    const a = j.run_attempt ?? 1;
    if (!byAttempt.has(a)) byAttempt.set(a, []);
    byAttempt.get(a).push(j);
  }
  if (!byAttempt.size) {
    return [{ run, attempt: latest, sha: run.head_sha, created: ms(run.run_started_at ?? run.created_at), completed: ms(run.updated_at),
      red: RED.has(run.conclusion), decided: DECIDED.has(run.conclusion), passed: PASSING.has(run.conclusion),
      done: run.status === 'completed', minutes: estimate, jobs: [], failing: [] }];
  }
  return [...byAttempt.entries()].sort((a, b) => a[0] - b[0]).map(([attempt, js]) => {
    const failed = js.filter((j) => RED.has(j.conclusion));
    let red;
    let passed;
    let decided;
    if (attempt === latest) {
      red = RED.has(run.conclusion);
      passed = PASSING.has(run.conclusion);
      decided = DECIDED.has(run.conclusion);
    } else {
      red = failed.some(blocks);
      passed = !red && js.every((j) => PASSING.has(j.conclusion) || RED.has(j.conclusion));
      decided = red || js.some((j) => j.conclusion === 'success');
    }
    return {
      run, attempt, sha: run.head_sha,
      created: Math.min(...finite(js.map((j) => ms(j.created_at ?? j.started_at)))),
      completed: Math.max(...finite(js.map((j) => ms(j.completed_at)))),
      red, decided, passed,
      done: js.every((j) => j.status === 'completed'),
      minutes: js.reduce((t, j) => t + jobMinutes(j) * (isSelfHosted(j) ? 1 : osMultiplier(j)), 0), jobs: js,
      failing: !red ? [] : failed.some(blocks) ? failed.filter(blocks) : failed,
    };
  });
}

// The pull request a run tested: the one GitHub names, else the open PR whose head branch it ran on.
function prOfRun(run, prs, byNumber) {
  for (const p of run.pull_requests ?? []) if (byNumber.has(p.number)) return byNumber.get(p.number);
  const t = ms(run.created_at);
  return prs.find((p) => p.head?.ref === run.head_branch
    && (!run.head_repository || !p.head?.repo || p.head.repo.full_name === run.head_repository.full_name)
    && ms(p.created_at) <= t && t <= (ms(p.merged_at ?? p.closed_at) || Infinity)) ?? null;
}

// A PR's CI history in push order. A head commit is green at the first moment every run on it has an
// attempt that passed. A round trip runs from the first red to the next green, by re-run or by a new push.
export function prTimeline(atts) {
  const shas = new Map();
  for (const a of atts) { if (!shas.has(a.sha)) shas.set(a.sha, []); shas.get(a.sha).push(a); }
  const order = [...shas.values()].map((as) => {
    const passes = new Map();
    for (const a of as) {
      if (!passes.has(a.run.id)) passes.set(a.run.id, null);
      const p = passes.get(a.run.id);
      if (a.done && a.passed && (!p || a.completed < p.completed)) passes.set(a.run.id, a);
    }
    const pass = [...passes.values()];
    const reds = as.filter((a) => a.red).map((a) => a.completed);
    return {
      first: Math.min(...as.map((a) => a.created)),
      greenAt: pass.every(Boolean) && pass.some((a) => a.decided) ? Math.max(...pass.map((a) => a.completed)) : null,
      redAt: reds.length ? Math.min(...reds) : null,
    };
  }).sort((a, b) => a.first - b.first);
  const trips = [];
  let open = null;
  for (const s of order) {
    if (s.redAt !== null && open === null) open = s.redAt;
    if (s.greenAt !== null && open !== null && s.greenAt >= open) {
      const end = s.greenAt;
      const minutes = atts.filter((a) => a.created >= open && a.created <= end).reduce((t, a) => t + a.minutes, 0);
      trips.push({ start: open, end, minutes });
      open = null;
    }
  }
  const greens = order.map((s) => s.greenAt).filter((g) => g !== null);
  const start = Math.min(...atts.map((a) => a.created));
  return { red: order.some((s) => s.redAt !== null), trips, unresolved: open !== null, timeToGreen: greens.length ? Math.min(...greens) - start : null };
}

export function measure({ runs: listed, jobs = new Map(), prs = [], since, until, coveredSince = since }) {
  const runs = listed.filter((r) => r.status === 'completed');
  const readIds = new Set(runs.filter((r) => jobs.has(r.id)).map((r) => r.id));
  const nonBlocking = nonBlockingJobs(runs, jobs);
  const solo = new Set([...readIds].filter((id) => jobs.get(id).some(isCapped)));
  const weight = sampleWeights(runs, readIds, solo);
  // A workflow is shown by its runs' name when they share one, else by its file.
  const names = new Map();
  const paths = new Map();
  for (const r of runs) {
    const k = workflowOf(r);
    if (!names.has(k)) names.set(k, new Set());
    names.get(k).add(r.name ?? pathOf(r) ?? k);
    if (pathOf(r)) paths.set(k, pathOf(r));
  }
  const label = (k) => (names.get(k).size === 1 ? [...names.get(k)][0] : paths.get(k) ?? k);

  const runMin = new Map();
  for (const r of runs) {
    if (!readIds.has(r.id)) continue;
    let billed = 0;
    let self = 0;
    for (const j of jobs.get(r.id)) { if (isSelfHosted(j)) self += jobMinutes(j); else billed += jobMinutes(j) * osMultiplier(j); }
    runMin.set(r.id, { billed, self });
  }
  const mean = new Map();
  const byId = new Map(runs.map((r) => [r.id, r]));
  for (const [id, m] of runMin) {
    const k = stratum(byId.get(id), solo);
    const s = mean.get(k) ?? { n: 0, m: 0 };
    s.n++; s.m += m.billed + m.self;
    mean.set(k, s);
  }
  const estimate = (r) => { const s = mean.get(stratum(r, solo)); return s ? s.m / s.n : 0; };

  const workflows = new Map();
  const jobRows = new Map();
  const months = new Map();
  const month = (key) => { if (!months.has(key)) months.set(key, { month: key, billed: 0, self: 0, merged: 0 }); return months.get(key); };
  const attemptsByRun = new Map();
  let unmeasured = 0;
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  const prOf = new Map(runs.map((r) => [r.id, prOfRun(r, prs, byNumber)]));
  for (const r of runs) {
    const name = workflowOf(r);
    if (!workflows.has(name)) workflows.set(name, { workflow: label(name), runs: 0, attempts: 0, decided: 0, failed: 0, billed: 0, self: 0, firstFailing: {} });
    const w = workflows.get(name);
    const atts = attemptsOf(r, jobs.get(r.id), estimate(r), nonBlocking);
    attemptsByRun.set(r.id, atts);
    w.runs++;
    for (const a of atts) {
      w.attempts++;
      if (a.decided) w.decided++;
      if (!a.red) continue;
      w.failed++;
      if (!readIds.has(r.id)) continue;
      const first = a.failing.slice().sort((x, y) => ms(x.completed_at) - ms(y.completed_at))[0];
      const label = first?.name ?? '(no job ran)';
      w.firstFailing[label] = (w.firstFailing[label] ?? 0) + 1;
    }
    if (!readIds.has(r.id)) { if (!mean.has(stratum(r, solo))) unmeasured++; continue; }
    const k = weight.get(r.id);
    const m = runMin.get(r.id);
    w.billed += m.billed * k;
    w.self += m.self * k;
    const mo = month(r.created_at.slice(0, 7));
    mo.billed += m.billed * k;
    mo.self += m.self * k;
    for (const j of jobs.get(r.id)) {
      const key = `${name}\u0000${j.name}`;
      if (!jobRows.has(key)) jobRows.set(key, { workflow: label(name), job: j.name, runs: 0, billed: 0, self: 0 });
      const row = jobRows.get(key);
      row.runs += k;
      if (isSelfHosted(j)) row.self += jobMinutes(j) * k; else row.billed += jobMinutes(j) * osMultiplier(j) * k;
    }
  }
  for (const p of prs) {
    const d = p.merged_at?.slice(0, 10);
    if (d && d >= coveredSince && d <= until) month(d.slice(0, 7)).merged++; // cut-ok: a date
  }

  const prAttempts = new Map();
  for (const r of runs) {
    const pr = prOf.get(r.id);
    if (!pr) continue;
    if (!prAttempts.has(pr.number)) prAttempts.set(pr.number, []);
    prAttempts.get(pr.number).push(...attemptsByRun.get(r.id));
  }
  const perPr = [...prAttempts.entries()].map(([number, atts]) => ({ number, ...prTimeline(atts) }));
  const trips = perPr.flatMap((p) => p.trips);

  const queue = { hosted: [], self: [] };
  for (const id of readIds) {
    for (const j of jobs.get(id)) {
      if (j.conclusion === 'skipped') continue;
      const q = (ms(j.started_at) - ms(j.created_at)) / 1000;
      if (Number.isFinite(q) && q >= 0) (isSelfHosted(j) ? queue.self : queue.hosted).push(q);
    }
  }
  const capped = [];
  for (const id of readIds) {
    for (const j of jobs.get(id)) {
      if (isCapped(j)) capped.push({ workflow: label(workflowOf(byId.get(id))), job: j.name, run: id, attempt: j.run_attempt ?? 1, reported: rawMinutes(j), counted: HOSTED_CAP });
    }
  }
  const spread = (xs) => ({ n: xs.length, median: quantile(xs, 0.5), p90: quantile(xs, 0.9) });
  const wfs = [...workflows.values()].sort((a, b) => b.billed + b.self - (a.billed + a.self));

  return {
    since, until, coveredSince, capped: capped.sort((a, b) => b.reported - a.reported),
    runs: { listed: listed.length, completed: runs.length, read: readIds.size, mustRead: runs.filter(mustRead).length,
      mustReadRead: runs.filter((r) => mustRead(r) && readIds.has(r.id)).length, unmeasured },
    totals: {
      billed: wfs.reduce((t, w) => t + w.billed, 0), self: wfs.reduce((t, w) => t + w.self, 0),
      attempts: wfs.reduce((t, w) => t + w.attempts, 0), decided: wfs.reduce((t, w) => t + w.decided, 0),
      failed: wfs.reduce((t, w) => t + w.failed, 0),
    },
    workflows: wfs.map((w) => ({ ...w, failureRate: w.decided ? w.failed / w.decided : null })),
    jobs: [...jobRows.values()].sort((a, b) => b.billed + b.self - (a.billed + a.self)),
    prs: {
      withCi: perPr.length, red: perPr.filter((p) => p.red).length, redNumbers: perPr.filter((p) => p.red).map((p) => p.number).sort((a, b) => a - b),
      roundTrips: { n: trips.length, unresolved: perPr.filter((p) => p.unresolved).length,
        medianMinutes: quantile(trips.map((t) => t.minutes), 0.5), medianWait: quantile(trips.map((t) => t.end - t.start), 0.5) },
      timeToGreen: spread(perPr.map((p) => p.timeToGreen).filter((x) => x !== null)),
    },
    queue: { hosted: spread(queue.hosted), self: spread(queue.self) },
    months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month))
      .map((m) => ({ ...m, perMerged: m.merged ? (m.billed + m.self) / m.merged : null })),
  };
}

// ---- measure: the API, within a call budget -----------------------------------------------------

const day = (s, n = 0) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const chunks = (since, until, size = 30) => {
  const out = [];
  for (let from = since; from <= until; from = day(from, size)) { const to = day(from, size - 1); out.push({ from, to: to < until ? to : until }); }
  return out;
};

function ghApi(path) {
  const out = execFileSync('gh', ['api', '-H', 'Accept: application/vnd.github+json', path],
    { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out);
}

// Every job of a run, every attempt included, or null when a page could not be read (the budget ran
// out, or the call failed).
export function readJobs(get, repo, id) {
  const js = [];
  for (let p = 1; ; p++) {
    let page;
    try { page = get(`repos/${repo}/actions/runs/${id}/jobs?filter=all&per_page=100&page=${p}`); } catch { return null; }
    if (!page) return null;
    js.push(...page.jobs);
    if (page.jobs.length < 100 || js.length >= page.total_count) return js;
  }
}

// Every call is counted against the smaller of the budget and what the rate limit can spare above a
// reserve (a tenth of the limit, at least 100). The limit is re-read every 100 calls, since other
// sessions spend it too. Lists stop at a share of the allowance so job reads are never starved; what
// is left over reads jobs, sampled when it cannot cover every run.
export function collect({ repo, since, until, budget = 600, api = ghApi }) {
  const rate = () => api('rate_limit').resources.core;
  const start = rate();
  const reserve = Math.max(100, Math.ceil(start.limit * 0.1));
  let allowance = Math.min(budget, start.remaining - reserve);
  if (allowance < 3) {
    throw new Error(`GitHub API rate limit too low to measure: ${start.remaining} of ${start.limit} left, ${reserve} kept in reserve; it resets at ${new Date(start.reset * 1000).toISOString()}`);
  }
  let calls = 0;
  let rechecks = 0;
  const notes = [];
  const get = (path, share = 1) => {
    if (calls >= Math.min(Math.ceil(allowance * share), allowance)) return null;
    if (calls && calls % 100 === 0 && rechecks < calls / 100) {
      rechecks++;
      const now = rate();
      allowance = Math.min(allowance, calls + now.remaining - reserve);
      if (calls >= allowance) { notes.push(`stopped at ${calls} calls: the rate limit fell to ${now.remaining}, the reserve is ${reserve}`); return null; }
    }
    calls++;
    return api(path);
  };

  const runs = new Map();
  let coveredSince = since;
  let truncated = false;
  const todo = chunks(since, until).reverse();
  const runsPath = (c, p) => `repos/${repo}/actions/runs?created=${c.from}..${c.to}&per_page=100&page=${p}`;
  list: while (todo.length) {
    const c = todo.shift();
    const first = get(runsPath(c, 1), 0.5);
    if (!first) { truncated = true; break; }
    if (first.total_count > 1000 && c.from < c.to) {
      const mid = day(c.from, Math.floor(daysBetween(c.from, c.to) / 2));
      todo.unshift({ from: day(mid, 1), to: c.to }, { from: c.from, to: mid });
      continue;
    }
    if (first.total_count > 1000) notes.push(`${c.from} had ${first.total_count} runs; the API lists 1000 per query, so the rest are not counted`);
    for (const r of first.workflow_runs) runs.set(r.id, r);
    const pages = Math.ceil(Math.min(first.total_count, 1000) / 100);
    for (let p = 2; p <= pages; p++) {
      const next = get(runsPath(c, p), 0.5);
      if (!next) { truncated = true; break list; }
      for (const r of next.workflow_runs) runs.set(r.id, r);
    }
    coveredSince = c.from;
  }
  if (truncated) {
    const oldest = [...runs.values()].map((r) => r.created_at.slice(0, 10)).sort()[0];
    coveredSince = oldest ? day(oldest, 1) : until;
    for (const [id, r] of runs) if (r.created_at.slice(0, 10) < coveredSince) runs.delete(id);
    notes.push(`the run list stopped at the call budget: the window covers ${coveredSince} to ${until}, not ${since}`);
  }

  const prs = [];
  for (let p = 1; ; p++) {
    const page = get(`repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=${p}`, 0.65);
    if (!page) { notes.push('the pull request list stopped at the call budget: PR figures cover only the most recently updated'); break; }
    prs.push(...page.filter((x) => x.updated_at.slice(0, 10) >= coveredSince));
    if (page.length < 100 || page[page.length - 1].updated_at.slice(0, 10) < coveredSince) break;
  }

  const completed = [...runs.values()].filter((r) => r.status === 'completed');
  const jobs = new Map();
  const sample = pickSample(completed, Math.max(0, allowance - calls));
  for (const r of [...sample.filter(isLong), ...sample.filter((x) => !isLong(x) && mustRead(x)), ...sample.filter((x) => !isLong(x) && !mustRead(x))]) {
    const js = readJobs(get, repo, r.id);
    if (js) jobs.set(r.id, js);
    else if (calls >= allowance) break;
  }
  return { repo, since, until, coveredSince, runs: [...runs.values()], jobs, prs, calls, budget, allowance, reserve, rate: start, notes };
}

// ---- measure: the report ------------------------------------------------------------------------

const int = (x) => (x == null ? 'n/a' : Math.round(x).toLocaleString('en-US'));
const min2 = (x) => (x == null ? 'n/a' : x.toLocaleString('en-US', { maximumFractionDigits: 2 }));
const pct = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : 'n/a');
const dur = (v) => (v == null ? 'n/a' : v < 3600000 ? `${Math.round(v / 60000)}m` : `${(v / 3600000).toFixed(1)}h`);
const secs = (v) => (v == null ? 'n/a' : v < 120 ? `${Math.round(v)}s` : `${(v / 60).toFixed(1)}m`);
const cell = (s) => String(s).replace(/\|/g, '\\|');

export function report(m, c, measuredAt) {
  const sampled = m.runs.read < m.runs.completed;
  const est = sampled ? ' (est.)' : '';
  const days = daysBetween(m.coveredSince, m.until) + 1;
  const out = [
    `# CI measure: ${c.repo}, ${m.coveredSince} to ${m.until} (${days} days)`,
    '',
    `- measured ${measuredAt}`,
    `- API calls: ${c.calls} of an allowance of ${c.allowance} (budget ${c.budget}; rate limit ${c.rate.remaining} of ${c.rate.limit} left at the start, ${c.reserve} kept in reserve)`,
    sampled
      ? `- sampled: jobs read for ${m.runs.read} of ${m.runs.completed} completed runs, including ${m.runs.mustReadRead} of the ${m.runs.mustRead} red or re-run ones; minutes are scaled per workflow, red-or-green and month (a run that may hold a stuck job stands for itself alone), and marked (est.)`
      : `- not sampled: jobs read for all ${m.runs.completed} completed runs`,
    ...(m.runs.listed > m.runs.completed ? [`- ${m.runs.listed - m.runs.completed} runs still in progress are left out`] : []),
    ...(m.runs.unmeasured ? [`- ${m.runs.unmeasured} runs are in a workflow, red-or-green and month with no job read, so carry no minutes`] : []),
    ...(m.capped.length ? [`- ${m.capped.length} hosted jobs reported more than 6 h and count as ${HOSTED_CAP} min each (listed under Capped jobs)`] : []),
    ...c.notes.map((n) => `- ${n}`),
    '',
    '## Totals',
    '',
    `- billed minutes${est}: ${int(m.totals.billed)}, each job rounded up to the minute, macOS ×10, Windows ×2 (counts against the account's included minutes, shared by every private repo on it)`,
    `- self-hosted minutes${est}: ${min2(m.totals.self)}, each job to the second`,
    '- red as GitHub shows it: by the run\'s conclusion, and for an earlier attempt of a re-run any failed job that is not continue-on-error; today\'s required checks are not applied to older runs',
    `- attempts: ${m.totals.attempts}, red ${m.totals.failed} (${pct(m.totals.failed, m.totals.decided)} of ${m.totals.decided} that passed or failed)`,
    '',
    '## By workflow',
    '',
    `| workflow | runs | attempts | failure rate | billed min${est} | self-hosted min${est} | first failing job |`,
    '|---|---|---|---|---|---|---|',
    ...m.workflows.map((w) => `| ${cell(w.workflow)} | ${w.runs} | ${w.attempts} | ${pct(w.failed, w.decided)} | ${int(w.billed)} | ${int(w.self)} | ${cell(Object.entries(w.firstFailing).sort((a, b) => b[1] - a[1]).map(([j, n]) => `${j} ×${n}`).join(', ') || '-')} |`),
    '',
    '## By job',
    '',
    `| workflow | job | runs${est} | billed min${est} | self-hosted min${est} |`,
    '|---|---|---|---|---|',
    ...m.jobs.map((j) => `| ${cell(j.workflow)} | ${cell(j.job)} | ${int(j.runs)} | ${int(j.billed)} | ${int(j.self)} |`),
    '',
    '## Pull requests',
    '',
    '| measure | value |',
    '|---|---|',
    `| PRs with CI in the window | ${m.prs.withCi} |`,
    `| CI red rate per PR | ${m.prs.red} of ${m.prs.withCi} (${pct(m.prs.red, m.prs.withCi)}) went red at least once |`,
    `| red-to-fix round trips | ${m.prs.roundTrips.n}: median ${int(m.prs.roundTrips.medianMinutes)} CI min${est} and ${dur(m.prs.roundTrips.medianWait)} from red to green; ${m.prs.roundTrips.unresolved} PRs left red |`,
    `| PR time to green (first CI run to first green head) | median ${dur(m.prs.timeToGreen.median)}, p90 ${dur(m.prs.timeToGreen.p90)} over ${m.prs.timeToGreen.n} PRs |`,
    `| queue time, hosted | median ${secs(m.queue.hosted.median)}, p90 ${secs(m.queue.hosted.p90)} over ${m.queue.hosted.n} jobs |`,
    `| queue time, self-hosted | median ${secs(m.queue.self.median)}, p90 ${secs(m.queue.self.p90)} over ${m.queue.self.n} jobs |`,
    '',
    '## Minutes per merged PR by month',
    '',
    `| month | billed min${est} | self-hosted min${est} | merged PRs | CI min per merged PR${est} |`,
    '|---|---|---|---|---|',
    ...m.months.map((x) => `| ${x.month} | ${int(x.billed)} | ${int(x.self)} | ${x.merged} | ${int(x.perMerged)} |`),
    '',
    ...(m.capped.length ? [
      '## Capped jobs',
      '',
      `A GitHub-hosted job stops at 6 h, so each of these counts as ${HOSTED_CAP} min (before the OS multiplier). Self-hosted jobs are not capped.`,
      '',
      '| workflow | job | run | attempt | reported min | counted min |',
      '|---|---|---|---|---|---|',
      ...m.capped.map((x) => `| ${cell(x.workflow)} | ${cell(x.job)} | ${x.run} | ${x.attempt} | ${int(x.reported)} | ${x.counted} |`),
      '',
    ] : []),
  ];
  return out.join('\n');
}

const flagsOf = (args) => {
  const f = {};
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z]+)(?:=(.*))?$/.exec(args[i]);
    if (!m) throw new Error(`unexpected argument: ${args[i]}`);
    f[m[1]] = m[2] ?? args[++i];
  }
  return f;
};

function originRepo() {
  const url = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
  const m = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(url);
  if (!m) throw new Error(`origin is not a GitHub remote (${url}); pass --repo owner/name`);
  return m[1];
}

// The main checkout, even from a worktree: the parent of the shared git directory.
const mainCheckout = () => dirname(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' }).trim());

function runMeasure(args) {
  const f = flagsOf(args);
  const days = Number(f.days ?? 90);
  const budget = Number(f.budget ?? 600);
  if (!(days >= 1) || !(budget >= 1)) throw new Error('--days and --budget take a positive number');
  const repo = f.repo ?? originRepo();
  const now = new Date();
  const until = now.toISOString().slice(0, 10);
  const since = day(until, -(days - 1));
  const dir = f.out ?? join(mainCheckout(), '.handoffs');
  mkdirSync(dir, { recursive: true });
  const c = collect({ repo, since, until, budget });
  const m = measure({ ...c });
  const text = report(m, c, now.toISOString());
  console.log(text);
  const base = join(dir, `${until}-ci-measure-${repo.replace('/', '__')}`);
  writeFileSync(`${base}.md`, text);
  writeFileSync(`${base}.json`, `${JSON.stringify({ repo, measuredAt: now.toISOString(), calls: c.calls, budget, allowance: c.allowance, notes: c.notes, ...m }, null, 2)}\n`);
  console.log(`saved: ${base}.md and ${base}.json`);
}

// ---- batch-red: an autopilot batch's red rate against the measured baseline ---------------------
// The batch's PRs measured exactly as `measure` measures a window (same red, same PR matching), so
// the two rates compare. A run's earlier attempts are known only from its jobs, so jobs are read for
// every re-run run and for no other. The baseline is the newest `measure` JSON for the repo.

export const RED_RISE_PP = 5;

export function collectBatch({ repo, prs: numbers, api = ghApi }) {
  const prs = [];
  const runs = new Map();
  let calls = 0;
  const get = (path) => { calls++; return api(path); };
  const reviews = new Map();
  for (const n of numbers) {
    const p = get(`repos/${repo}/pulls/${n}`);
    prs.push(p);
    const rs = [];
    for (let page = 1; ; page++) {
      const r = get(`repos/${repo}/pulls/${n}/reviews?per_page=100&page=${page}`);
      rs.push(...r);
      if (r.length < 100) break;
    }
    reviews.set(p.number, rs);
    for (let page = 1; ; page++) {
      const r = get(`repos/${repo}/actions/runs?branch=${enc(p.head.ref)}&per_page=100&page=${page}`);
      for (const x of r.workflow_runs) runs.set(x.id, x);
      if (r.workflow_runs.length < 100) break;
    }
  }
  const jobs = new Map();
  for (const r of runs.values()) {
    if (r.status !== 'completed' || (r.run_attempt ?? 1) < 2) continue;
    // Without its jobs a re-run's earlier attempts are unknown, which would undercount red.
    const js = readJobs(get, repo, r.id);
    if (!js) throw new Error(`batch-red: could not read the jobs of run ${r.id}; the red rate would undercount`);
    jobs.set(r.id, js);
  }
  return { prs, runs: [...runs.values()], jobs, calls, reviews };
}

export function batchRed(c) {
  const dates = c.runs.map((r) => (r.created_at ?? '').slice(0, 10)).filter(Boolean).sort();
  const m = measure({ runs: c.runs, jobs: c.jobs, prs: c.prs, since: dates[0] ?? '', until: dates[dates.length - 1] ?? '' });
  return { prs: c.prs.length, withCi: m.prs.withCi, red: m.prs.red, redNumbers: m.prs.redNumbers,
    ...(c.reviews ? { review: reviewMethod(c.prs.map((p) => p.number), c.reviews) } : {}) };
}

// The method line desk-review writes after its heading: how many seats fell back to a general-purpose agent.
const METHOD = /^<!--\s*desk-review:method\s+v=1\s+fallback=(\d+)\s*-->$/m;

// How each PR's latest desk-review verdict was reached: the PRs refuted same-vendor, those with a
// fallback seat, those whose review predates the method line, and those with no verdict at all.
export function reviewMethod(numbers, reviews) {
  const out = { sameVendor: [], fallback: [], unrecorded: [], none: [] };
  for (const n of numbers) {
    const body = (reviews.get(n) ?? []).map((r) => r.body).filter((b) => gateVerdict(b)).pop();
    if (!body) { out.none.push(n); continue; }
    if (gateVerdict(body).vendor !== 'codex-cross') out.sameVendor.push(n);
    const m = METHOD.exec(body);
    if (!m) out.unrecorded.push(n);
    else if (Number(m[1]) > 0) out.fallback.push(n);
  }
  return out;
}

// The newest `<date>-ci-measure-<owner>__<name>.json` in a directory, or null.
export function newestBaseline(dir, repo) {
  const tail = `-ci-measure-${repo.replace('/', '__')}.json`;
  let names = [];
  try { names = readdirSync(dir).filter((f) => f.endsWith(tail)).sort(); } catch { return null; }
  return names.length ? join(dir, names[names.length - 1]) : null;
}

// -> { rate, base, deltaPp, flag: 'rise' | 'ok' | 'no-baseline' | 'no-ci' }
export function compareRed(batch, baseline) {
  const rate = batch.withCi ? batch.red / batch.withCi : null;
  const base = baseline?.prs?.withCi ? baseline.prs.red / baseline.prs.withCi : null;
  if (rate === null) return { rate, base, deltaPp: null, flag: 'no-ci' };
  if (base === null) return { rate, base, deltaPp: null, flag: 'no-baseline' };
  const deltaPp = Math.round((rate - base) * 1000) / 10;
  return { rate, base, deltaPp, flag: deltaPp > RED_RISE_PP ? 'rise' : 'ok' };
}

export function batchReport(batch, cmp, baselineFile, baseline) {
  const sign = (x) => (x > 0 ? `+${x}` : `${x}`);
  return [
    `batch: ${batch.red} of ${batch.withCi} PRs with CI went red at least once (${pct(batch.red, batch.withCi)}); ${batch.prs} PRs read${batch.redNumbers?.length ? `; red: ${batch.redNumbers.map((n) => `#${n}`).join(' ')}` : ''}`,
    baseline
      ? `baseline: ${baseline.prs.red} of ${baseline.prs.withCi} (${pct(baseline.prs.red, baseline.prs.withCi)}), ${baseline.coveredSince} to ${baseline.until}, from ${baselineFile}`
      : 'baseline: none — run `desk-ci.mjs measure` to record one',
    cmp.flag === 'rise' ? `RED RATE ROSE: ${sign(cmp.deltaPp)} pp against the baseline, more than ${RED_RISE_PP} pp`
      : cmp.flag === 'ok' ? `change: ${sign(cmp.deltaPp)} pp against the baseline, within ${RED_RISE_PP} pp`
        : cmp.flag === 'no-ci' ? 'change: n/a — no PR in the batch has a completed CI run' : 'change: n/a — no baseline',
    `summary: red=${batch.red} with_ci=${batch.withCi} rate=${pct(batch.red, batch.withCi)} baseline=${cmp.base === null ? 'none' : `${Math.round(cmp.base * 1000) / 10}%`} delta_pp=${cmp.deltaPp ?? 'n/a'} flag=${cmp.flag}`,
    ...(batch.review ? reviewLines(batch.review, batch.prs) : []),
  ].join('\n');
}

const prNumbers = (ns) => (ns.length ? `: ${ns.map((n) => `#${n}`).join(' ')}` : '');
function reviewLines(r, prs) {
  return [
    `review: ${r.sameVendor.length} of ${prs} PRs reviewed same-vendor${prNumbers(r.sameVendor)}`,
    `review: ${r.fallback.length} of ${prs} PRs reviewed with a fallback seat${prNumbers(r.fallback)}`,
    ...(r.unrecorded.length ? [`review: fallback seats unknown on ${r.unrecorded.length}, reviewed before the method line${prNumbers(r.unrecorded)}`] : []),
    ...(r.none.length ? [`review: no desk-review verdict on ${r.none.length}${prNumbers(r.none)}`] : []),
    `review summary: prs=${prs} same_vendor=${r.sameVendor.length} fallback=${r.fallback.length} unknown=${r.unrecorded.length} no_verdict=${r.none.length}`,
  ];
}

// The PRs of a batch: every ticket in the queue whose worker finished with one.
export const queuePrs = (q) => [...new Set(Object.values(q?.tickets ?? {}).map((t) => Number(t.result?.pr)).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);

function runBatchRed(args) {
  const f = flagsOf(args);
  const repo = f.repo ?? originRepo();
  const numbers = f.prs
    ? String(f.prs).split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0)
    : queuePrs(JSON.parse(readFileSync(f.queue ?? queueFile(), 'utf8')));
  if (!numbers.length) throw new Error('batch-red: no PRs (pass --prs 12,13, or --queue <queue.json> with finished tickets)');
  const file = f.baseline ?? newestBaseline(join(mainCheckout(), '.handoffs'), repo);
  const baseline = file ? JSON.parse(readFileSync(file, 'utf8')) : null;
  const batch = batchRed(collectBatch({ repo, prs: numbers }));
  const cmp = compareRed(batch, baseline);
  console.log(batchReport(batch, cmp, file, baseline));
  return cmp.flag === 'rise' ? 1 : 0;
}

// ---- profile: light CI on PRs into a batch base --------------------------------------------------
// A batch's children merge into a batch base, and the promotion PR into the default branch runs every
// job again, so a child PR needs only the light jobs: those that need no database, preview or
// browser. `profile` sorts each job light or full, citing the line that decided it, and prints the
// workflow change that skips full jobs on PRs into any other branch than the default. Writes nothing.

const DB_IMAGE = /(^|\/)(postgres(ql)?|postgis|mysql|mariadb|mongo(db)?|redis|valkey|mssql|cockroach(db)?|clickhouse)([:@/-]|$)/i;
const DB_ACTION = /\b(setup-postgres|postgresql-action|setup-mysql|mysql-action|setup-mongodb|mongodb-github-action|redis-github-action)\b/i;
const DB_CMD = /\b(psql|pg_isready|mysqladmin|mongosh|redis-cli)\b|\bprisma\s+(migrate|db\s+push)\b|\bsupabase\s+(start|db)\b|\bmanage\.py\s+migrate\b|\brails\s+db:/;
const DB_URL = /\b[A-Z0-9_]*DATABASE_URL\b|\bPG(HOST|DATABASE|URL)\b/;
const PREVIEW_DEPLOY = /(^|[\s/'"])(vercel|netlify)\b/i;
const BROWSER = /\b(playwright|cypress|puppeteer|selenium|webdriverio|wdio|testcafe|chromedriver|geckodriver|setup-chrome|setup-firefox)\b/i;

function lineHit(lines, re, kind, why) {
  const l = lines.find((x) => !x.blank && re.test(x.text));
  return l ? [{ line: l, kind, why: why(re.exec(l.text)) }] : [];
}

// Everything in a job that needs a database, a preview or a browser, in line order.
export function fullReasons(job, wf) {
  const img = imageLines(job).find((x) => x.image && DB_IMAGE.test(x.image));
  return [
    ...(img ? [{ line: img.line, kind: 'database', why: `database service ${img.image}` }] : []),
    ...lineHit(job.lines, DB_ACTION, 'database', (m) => `database action ${m[1]}`),
    ...lineHit(job.lines, DB_CMD, 'database', (m) => `database command ${m[0]}`),
    ...lineHit(job.lines, DB_URL, 'database', (m) => `database URL ${m[0]}`),
    ...stagingHits([...job.lines, ...all(wf.env)]).map((h) => ({ ...h, kind: 'preview' })),
    ...lineHit(job.lines, PREVIEW_DEPLOY, 'preview', (m) => `preview deploy ${m[2]}`),
    ...lineHit(job.lines, BROWSER, 'browser', (m) => `browser ${m[1]}`),
  ].sort((a, b) => a.line.n - b.line.n);
}

// Whether a check (or a job in measure's report) is this job's: the exact name, a matrix leg
// `name (a, b)`, a job of the workflow it calls `name / job`, or, for a job in a called workflow,
// `caller / name`. A name with an expression in it matches on the text before the expression.
export function checkIsJob(check, name) {
  const expr = name.indexOf('${{');
  return [check, check.replace(/^.+? \/ /, '')].some((c) => (expr > 0
    ? c.startsWith(name.slice(0, expr)) // cut-ok: to an expression's position
    : c === name || c.startsWith(`${name} (`) || c.startsWith(`${name} / `)));
}

// The branch events an `on:` names (pull_request, pull_request_target, push), each with its
// `branches` and `branches-ignore` filters (null where unset), and `types` where it names its activity
// types (unset where it takes GitHub's default), or null with no `on:` at all. `unread`
// marks a filter whose patterns hold a `[…]` class, which tokens() cannot keep whole. `called`: a
// reusable workflow (`workflow_call`), which runs on whatever its caller runs on, PRs included.
const BRANCH_EVENTS = ['pull_request', 'pull_request_target', 'push'];
export function branchEvents(on) {
  if (!on) return null;
  const flowFilter = (text, key) => new RegExp(`(?:^|[\\s{,])${key}\\s*:\\s*\\[([^\\]]*)\\]`).exec(text)?.[1];
  const hasClass = (raw) => /[[\]]/.test(raw.trim().replace(/^\[([\s\S]*)\]$/, '$1'));
  if (on.value) {
    const named = BRANCH_EVENTS.filter((e) => new RegExp(`\\b${e}\\b(?!_)`).test(on.value));
    return { called: /\bworkflow_call\b/.test(on.value), events: named.map((event) => ({ event, branches: null, ignore: null, unread: /^\s*\{/.test(on.value), line: on.line.n })) };
  }
  const m = mapping(on.block);
  const first = on.block.find((l) => !l.blank && !l.scalar);
  const items = on.block.filter((l) => !l.scalar && l.indent === first?.indent && /^-\s/.test(l.text)).map((l) => unquote(l.text.replace(/^-\s+/, '')));
  const events = BRANCH_EVENTS.filter((e) => e in m || items.includes(e)).map((event) => {
    const k = m[event];
    if (!k) return { event, branches: null, ignore: null, unread: false, line: on.line.n };
    const e = { event, branches: null, ignore: null, unread: false, line: k.line.n };
    const keys = mapping(k.block);
    for (const [key, field] of [['branches', 'branches'], ['branches-ignore', 'ignore']]) {
      const flow = flowFilter(k.value, key);
      const kv = keys[key];
      if (flow == null && !kv) continue;
      let raw = flow != null ? `[${flow}]` : textOf(kv);
      // A flow list over several lines may close at the key's own indent, past its block.
      if (flow == null && kv.value.startsWith('[') && !raw.includes(']')) {
        const rest = k.block.slice(k.block.indexOf(kv.line) + 1);
        const end = rest.findIndex((l) => l.text.includes(']'));
        raw = end < 0 ? null : [kv.value, ...rest.slice(0, end + 1).map((l) => l.text)].join('\n');
      }
      e[field] = raw == null ? [] : tokens(raw);
      if (raw == null || hasClass(raw) || !e[field].length) e.unread = true;
      if (flow == null && field === 'branches') e.line = kv.line.n;
    }
    const tf = /(?:^|[\s{,])["']?types["']?\s*:\s*\[([^\]]*)\]/.exec(k.value)?.[1], tk = keys.types;
    if (tf != null || tk) e.types = tokens((tf != null ? `[${tf}]` : textOf(tk)).replace(/#.*$/gm, ''));
    return e;
  });
  return { called: 'workflow_call' in m || items.includes('workflow_call'), events };
}

// Each job of a repo's workflows that calls another of them which runs on pushes, the base's own
// (`uses: ./.github/workflows/<file>`), by the check name it reports under, with the check names of the
// called workflow's jobs, as written (a matrix or `${{ }}` name unexpanded: checkIsJob matches them).
// GitHub names a called job's check `<caller> / <job>` (base-tests.yml's job `base tests` calls
// tests.yml, which runs on pushes to main, so `base tests / tests` and `base tests / shard 2/4` are
// main's `tests` and `shard 2/4`). A call to a workflow only ever called, or to a file not among them,
// adds nothing. workflows: [{ file, text }] (gate.mjs readWorkflows, workflow-yaml.mjs localWorkflows).
// -> Map caller -> [job name].
export function workflowCallers(workflows) {
  const files = new Map();
  for (const w of workflows ?? []) {
    try { files.set(String(w.file).replace(/^\.\//, ''), parseWorkflow(String(w.text ?? ''))); } catch { /* unread: calls nothing */ }
  }
  const out = new Map();
  for (const wf of files.values()) {
    for (const job of wf.jobs) {
      const uses = unquote(job.keys.uses?.value ?? '');
      const called = uses.startsWith('./') ? files.get(uses.slice(2).replace(/@.*$/, '')) : null;
      if (!branchEvents(called?.on)?.events.some((e) => e.event === 'push')) continue;
      const name = checkNameOf(job);
      out.set(name, [...(out.get(name) ?? []), ...called.jobs.map(checkNameOf)]);
    }
  }
  return out;
}

// The PR trigger: whether the workflow runs on pull requests, and the base branches it is limited to.
// A reusable workflow runs on its caller's PRs and sees the caller's `github` context, so it counts
// as running on them with no branch filter of its own.
function prTrigger(on) {
  const t = branchEvents(on);
  if (!t) return { runs: true, called: false, branches: null, line: null };
  const k = t.events.find((e) => e.event !== 'push');
  return { runs: t.called || !!k, called: t.called, branches: k?.branches ?? null, line: k?.line ?? on.line.n };
}

export function profileJobs(text) {
  const wf = parseWorkflow(text);
  const rows = new Map(wf.jobs.map((job) => {
    const hits = fullReasons(job, wf);
    const call = reusableCall(job);
    let r;
    if (hits.length) r = { profile: 'full', line: hits[0].line.n, why: hits[0].why, also: hits.slice(1) };
    else if (call && !call.local) r = { profile: 'full', line: call.line, why: call.why, also: [] };
    else if (call) r = { profile: 'light', line: call.line, why: `calls ${call.uses}: its own jobs are profiled in that file`, also: [] };
    else r = { profile: 'light', line: job.line.n, why: 'no database, preview or browser', also: [] };
    const needs = job.keys.needs;
    return [job.id, { job: job.id, name: checkNameOf(job), jobLine: job.line.n, cond: job.keys.if, calls: call?.local ? call.uses : null, needs: needs ? tokens(textOf(needs)) : [], needsLine: needs?.line.n, ...r }];
  }));
  // A job that needs a full one is skipped with it, or runs and finds it skipped.
  for (let changed = true; changed;) {
    changed = false;
    for (const r of rows.values()) {
      const dep = r.profile === 'light' && r.needs.find((id) => rows.get(id)?.profile === 'full');
      if (!dep) continue;
      Object.assign(r, { profile: 'full', line: r.needsLine, why: `needs ${dep}, which is full`, also: [] });
      changed = true;
    }
  }
  return { name: wf.name?.value ? unquote(wf.name.value) : null, trigger: prTrigger(wf.on), jobs: [...rows.values()] };
}

// The `if:` that runs a job on every event but a PR into another branch than the default.
export function fullIf(cond, def) {
  const gate = `!github.base_ref || github.base_ref == '${def}'`;
  if (!cond) return { action: 'add', line: null, text: `if: \${{ ${gate} }}` };
  const body = /^[|>]/.test(cond.value) ? cond.block.filter((l) => !l.blank) : [];
  const raw = body.length ? body.map((l) => l.text).join(' ') : cond.value;
  const cur = unquote(raw.trim()).replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, '$1');
  return { action: 'replace', line: cond.line.n, end: body.length ? body.at(-1).n : cond.line.n, was: `if: ${cond.value}`, text: `if: \${{ (${cur}) && (${gate}) }}` };
}

// files: [{ file, text }]. measure: a saved measure report's JSON, or null.
export function profile(files, { defaultBranch, required = [], measure: m = null, batchPrs = null }) {
  const wfs = files.map(({ file, text }) => ({ file, ...profileJobs(text) }));
  const changes = [];
  const notes = [];
  for (const w of wfs) {
    const b = w.trigger.branches;
    if (w.trigger.runs && b && !b.some((x) => x.includes('*'))) {
      notes.push(`${w.file}:${w.trigger.line}  pull_request runs only on PRs into ${b.join(', ')}: add the batch base branches (for example 'feat/**') so the light jobs run on PRs into them`);
    }
    const full = w.jobs.filter((j) => j.profile === 'full');
    if (!full.length) continue;
    if (!w.trigger.runs) { notes.push(`${w.file}  does not run on pull requests: no change`); continue; }
    for (const j of full) changes.push({ file: w.file, job: j.job, at: j.jobLine, ...fullIf(j.cond, defaultBranch) });
  }
  const skipped = wfs.filter((w) => w.trigger.runs).flatMap((w) => w.jobs.filter((j) => j.profile === 'full').map((j) => ({ ...j, file: w.file })));
  const requiredFull = required.flatMap((check) => {
    const j = skipped.find((x) => checkIsJob(check, x.name));
    return j ? [{ check, job: j.job, file: j.file, line: j.jobLine }] : [];
  });
  // A name that is all expression reports checks no name can be matched to: any required check no
  // job claims may be one of them.
  const opaque = skipped.filter((j) => j.name.startsWith('${{'));
  const everyJob = wfs.flatMap((w) => w.jobs);
  for (const check of required) {
    if (!opaque.length || everyJob.some((j) => checkIsJob(check, j.name))) continue;
    for (const j of opaque) requiredFull.push({ check, job: j.job, file: j.file, line: j.jobLine, maybe: true });
  }
  let saving = null;
  if (m) {
    let billed = 0;
    let self = 0;
    const unmatched = [];
    const used = new Set();
    const ofWorkflow = (r, w) => r.workflow === w.name || r.workflow === w.file || r.workflow.endsWith(`/${basename(w.file)}`);
    for (const j of skipped) {
      const w = wfs.find((x) => x.file === j.file);
      // A called workflow's jobs are reported under each caller's workflow, as `<caller job> / job`.
      const callers = wfs.flatMap((c) => c.jobs.filter((x) => x.calls && basename(x.calls) === basename(w.file)).map((x) => ({ wf: c, name: x.name })));
      const rows = (m.jobs ?? []).filter((r) => !used.has(r) && checkIsJob(r.job, j.name)
        && (ofWorkflow(r, w) || callers.some((c) => ofWorkflow(r, c.wf) && r.job.startsWith(`${c.name} / `))));
      if (!rows.length) unmatched.push(`${j.file} ${j.job}`);
      for (const r of rows) { used.add(r); billed += r.billed; self += r.self; }
    }
    const withCi = m.prs?.withCi ?? 0;
    const perPr = withCi ? (billed + self) / withCi : null;
    saving = { billed, self, withCi, perPr, batchPrs, perBatch: perPr !== null && batchPrs ? perPr * batchPrs : null,
      since: m.coveredSince ?? m.since, until: m.until, sampled: (m.runs?.read ?? 0) < (m.runs?.completed ?? 0), unmatched };
  }
  return { defaultBranch, workflows: wfs, changes, notes, requiredFull, saving };
}

export function profileReport(p, { measureFile = null, measureHint = '', checksRead = true, batchFrom = '' } = {}) {
  const jobs = p.workflows.flatMap((w) => w.jobs.map((j) => ({ ...j, file: w.file })));
  const n = (k) => jobs.filter((j) => j.profile === k).length;
  const out = jobs.map((j) => `${j.file}:${j.line}  ${j.job}  ${j.profile}  ${j.why}${j.also.length ? `  (also ${j.also.map((a) => `${a.kind} :${a.line.n}`).join(', ')})` : ''}`);
  out.push('');
  out.push(`plan (writes nothing): PRs into ${p.defaultBranch}, and every push, schedule or manual run, run every job; PRs into any other branch, a batch base, run the light jobs only`);
  if (!p.changes.length && !p.notes.length) out.push('  no change: no full job runs on pull requests');
  for (const c of p.changes) {
    out.push(c.action === 'add'
      ? `  ${c.file}:${c.at}  ${c.job}  add under the job:  ${c.text}`
      : c.end > c.line
        ? `  ${c.file}:${c.line}-${c.end}  ${c.job}  replace \`${c.was}\` and the ${c.end - c.line} lines under it with:  ${c.text}`
        : `  ${c.file}:${c.line}  ${c.job}  replace \`${c.was}\` with:  ${c.text}`);
  }
  for (const x of p.notes) out.push(`  ${x}`);
  for (const r of p.requiredFull) {
    if (r.maybe) {
      out.push(`REQUIRED CHECK MAY BE ONLY IN FULL: "${r.check}" matches no job by name, and ${r.job} (${r.file}:${r.line}) is full with a name that is an expression, so the check may be its. If it is, the plan skips it on PRs into a batch base, and green counts a skipped required check as passing, so they merge without it running.`);
      continue;
    }
    out.push(`REQUIRED CHECK ONLY IN FULL: "${r.check}" comes from ${r.job} (${r.file}:${r.line}), which the plan skips on PRs into a batch base, and green counts a skipped required check as passing, so they merge without it running. Keep ${r.job} light, or leave its workflow unchanged.`);
  }
  if (!checksRead) out.push('note: no required checks read (config §4 Required checks unset or none); pass --required <check> for each to check them');
  out.push('');
  const s = p.saving;
  if (!s) {
    out.push(`saving: not estimated: no measure report${measureHint}. Run \`node ~/.claude/desk/bin/desk-ci.mjs measure\` to record one, then run profile again.`);
  } else if (s.perPr === null) {
    out.push(`saving: not estimated: the measure report ${measureFile ?? ''} has no PRs with CI`.replace(/ {2,}/g, ' '));
  } else {
    const est = s.sampled ? ', itself sampled' : '';
    out.push(`saving (estimate): the full jobs cost ~${int(s.perPr)} CI min per PR (${int(s.billed)} billed and ${int(s.self)} self-hosted min over ${s.withCi} PRs with CI, ${s.since} to ${s.until}${est}), so ${s.batchPrs
      ? `~${int(s.perBatch)} min per batch of ${s.batchPrs} child PRs${batchFrom}`
      : 'per batch ~that times its child PRs (pass --batch-prs <n> for a total)'}.`);
    out.push(`  An estimate, not a measurement: it divides every run of those jobs in the window by its PRs, so pushes and schedules that run them too make it high.${measureFile ? ` From ${measureFile}.` : ''}`);
    if (s.unmatched.length) out.push(`  no minutes in the report for: ${s.unmatched.join(', ')}`);
  }
  out.push(`summary: jobs=${jobs.length} light=${n('light')} full=${n('full')} changes=${p.changes.length} required_full=${p.requiredFull.length} saving_per_pr=${s?.perPr == null ? 'none' : Math.round(s.perPr)}`);
  return out.join('\n');
}

const PROFILE_FLAGS = new Set(['default', 'required', 'measure', 'repo', 'batch-prs']);

function runProfile(args) {
  // --required repeats, one check per flag, since a check name can hold a comma.
  const f = { required: [] };
  const paths = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(args[i]);
    if (!m) { paths.push(args[i]); continue; }
    if (!PROFILE_FLAGS.has(m[1])) throw new Error(`unexpected argument: ${args[i]}`);
    const v = m[2] ?? args[++i];
    if (v === undefined) throw new Error(`--${m[1]} takes a value`);
    if (m[1] === 'required') f.required.push(v); else f[m[1]] = v;
  }
  const cfg = (fn) => { try { return fn(); } catch { return null; } };
  const def = f.default ?? cfg(() => configValue('default-branch'));
  if (!def) throw new Error('profile: no default branch in this repo\'s config (§0 Default branch); pass --default <branch>');
  const checks = f.required.length ? f.required : (cfg(() => configValues('required-checks')) ?? []).filter((c) => !isNone(c));
  let batchPrs = f['batch-prs'];
  let batchFrom = '';
  if (batchPrs !== undefined) {
    batchPrs = Number(batchPrs);
    if (!(Number.isInteger(batchPrs) && batchPrs > 0)) throw new Error('--batch-prs takes a positive whole number');
  } else {
    batchPrs = cfg(() => Object.keys(JSON.parse(readFileSync(queueFile(), 'utf8')).tickets ?? {}).length) || null;
    batchFrom = batchPrs ? ` (the autopilot queue's ${batchPrs} tickets)` : '';
  }
  let file = f.measure ?? null;
  let hint = '';
  if (!file) {
    const repo = f.repo ?? cfg(originRepo);
    const dir = join(cfg(mainCheckout) ?? '.', '.handoffs');
    file = repo ? newestBaseline(dir, repo) : null;
    hint = repo ? ` for ${repo} in ${dir}` : ' (origin is not a GitHub remote; pass --repo or --measure)';
  }
  const m = file ? JSON.parse(readFileSync(file, 'utf8')) : null;
  const files = workflowFiles(paths).map((x) => ({ file: x, text: readFileSync(x, 'utf8') }));
  console.log(profileReport(profile(files, { defaultBranch: def, required: checks, measure: m, batchPrs }), { measureFile: file, measureHint: hint, checksRead: checks.length > 0, batchFrom }));
}

// ---- protection: snapshot, restore, pin, token --------------------------------------------------
// Every write is computed as a plan first and printed in full; it runs only when `--apply <id>`
// names that exact plan, re-computed from live state, so what runs is what was shown. Each command
// takes an injectable `api(path, { method, body })` that throws an Error carrying `.status`.

export const ACTIONS_SLUG = 'github-actions';
const enc = encodeURIComponent;
const sortBy = (xs, f) => [...xs].sort((a, b) => (f(a) < f(b) ? -1 : f(a) > f(b) ? 1 : 0));

// JSON with object keys sorted, so two reads of the same state compare equal.
export function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

// One `gh api` call, as GH_TOKEN `token` when one is given. -> the parsed JSON, or null for no body.
// A failure throws with `status`, the HTTP code gh reported, and `body`, the JSON it answered.
export function ghCall(path, { method = 'GET', body, token } = {}) {
  const args = ['api', '-H', 'Accept: application/vnd.github+json', '-X', method, path];
  if (body !== undefined) args.push('--input', '-');
  try {
    const out = execFileSync('gh', args, {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, input: body === undefined ? undefined : JSON.stringify(body),
      stdio: [body === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], env: token ? { ...process.env, GH_TOKEN: token } : process.env,
    });
    return out.trim() ? JSON.parse(out) : null;
  } catch (e) {
    const stderr = String(e.stderr ?? e.message).trim();
    const err = new Error(`gh api -X ${method} ${path}: ${stderr}`);
    err.status = Number(/HTTP (\d{3})/.exec(stderr)?.[1]) || null;
    try { err.body = JSON.parse(e.stdout); } catch { /* no JSON body */ }
    throw err;
  }
}

// Reading protection needs admin rights. GitHub answers 404 both for "Branch not protected" and for
// a token that cannot see it, so only that exact message reads as unprotected: a snapshot that
// recorded an unreadable protection as none would make restore delete it.
function readClassic(api, repo, branch) {
  try { return api(`repos/${repo}/branches/${enc(branch)}/protection`); } catch (e) {
    if (e.status === 404 && /branch not protected/i.test(e.body?.message ?? e.message)) return null;
    throw new Error(`cannot read ${branch}'s branch protection (it needs admin rights on ${repo}): ${e.message}`);
  }
}

function readBranch(api, repo, branch) {
  try { api(`repos/${repo}/branches/${enc(branch)}`); } catch (e) { if (e.status === 404) return { exists: false }; throw e; }
  return { exists: true, classic: readClassic(api, repo, branch), rules: api(`repos/${repo}/rules/branches/${enc(branch)}?per_page=100`) ?? [] };
}

// Only the repo's own rulesets can be restored from here; an organisation's are listed by name.
function readRulesets(api, repo) {
  const list = api(`repos/${repo}/rulesets?includes_parents=false&per_page=100`) ?? [];
  if (list.length >= 100) throw new Error(`${repo} has 100 or more rulesets; reading past the first page is not supported`);
  return list.filter((r) => (r.source_type ?? 'Repository') === 'Repository').map((r) => api(`repos/${repo}/rulesets/${r.id}`));
}

// The check runs on a ref, with the app that produced each.
function checkRunsOn(api, repo, ref) {
  return (api(`repos/${repo}/commits/${enc(ref)}/check-runs?per_page=100`)?.check_runs ?? [])
    .map((c) => ({ name: c.name, appId: c.app?.id ?? null, appSlug: c.app?.slug ?? null, sha: c.head_sha }));
}

// The GitHub Actions app id, read from a real check run: the default branch's head, else the latest
// completed Actions run's commit. That run list is the one stored in `listFile` (the repo's runner.json)
// under 10 minutes ago where there is one, else read and stored there (run-lists.mjs).
export function readChecks(api, repo, branch, { listFile = null, now = Date.now() } = {}) {
  let runs = checkRunsOn(api, repo, branch);
  if (!runs.some((c) => c.appSlug === ACTIONS_SLUG)) {
    const stored = storedRunList(listFile, 'completed', { now, perPage: 1 });
    let list = stored?.runs;
    if (!list) {
      list = api(runListPath(repo, 'completed', 1))?.workflow_runs ?? [];
      storeRunList(listFile, 'completed', list, { now, perPage: 1 });
    }
    const sha = list[0]?.head_sha;
    if (sha) runs = [...runs, ...checkRunsOn(api, repo, sha)];
  }
  const actions = runs.find((c) => c.appSlug === ACTIONS_SLUG);
  return { runs, actionsAppId: actions?.appId ?? null, actionsNames: new Set(runs.filter((c) => c.appSlug === ACTIONS_SLUG).map((c) => c.name)) };
}

// Each required check on a branch, wherever it is required, with the app allowed to satisfy it.
export function requiredChecks(branch, rulesets = [], apps = new Map()) {
  if (!branch?.exists) return [];
  const name = (id) => rulesets.find((r) => r.id === id)?.name;
  const label = (id) => (id == null ? 'any app' : `app ${id}${apps.get(id) ? ` (${apps.get(id)})` : ''}`);
  const out = [];
  const rsc = branch.classic?.required_status_checks;
  const classic = rsc ? (rsc.checks ?? (rsc.contexts ?? []).map((context) => ({ context, app_id: null }))) : [];
  for (const c of classic) out.push({ context: c.context, appId: c.app_id ?? null, source: label(c.app_id ?? null), via: 'branch protection' });
  for (const r of branch.rules ?? []) {
    if (r.type !== 'required_status_checks') continue;
    const via = `${r.ruleset_source_type === 'Organization' ? 'organisation ' : ''}ruleset ${name(r.ruleset_id) ? `"${name(r.ruleset_id)}" ` : ''}#${r.ruleset_id}`;
    for (const c of r.parameters?.required_status_checks ?? []) out.push({ context: c.context, appId: c.integration_id ?? null, source: label(c.integration_id ?? null), via, rulesetId: r.ruleset_id, org: r.ruleset_source_type === 'Organization' });
  }
  return out;
}

// `listFile` is the runner.json a run list is stored in: the repo's own state folder's for the real
// API, none for any other `api`.
export function snapshot({ repo, branches, api = ghCall, takenAt = new Date().toISOString(), listFile = api === ghCall ? repoRunnerFile(repo) : null }) {
  const def = api(`repos/${repo}`).default_branch;
  const names = [...new Set(branches?.length ? branches : [def, 'production'])];
  const checks = readChecks(api, repo, def, { listFile });
  const apps = new Map(checks.runs.filter((c) => c.appId != null).map((c) => [c.appId, c.appSlug]));
  const rulesets = readRulesets(api, repo);
  const out = {
    kind: 'desk-ci protection snapshot', version: 1, repo, takenAt, defaultBranch: def,
    actionsAppId: checks.actionsAppId, actionsChecks: [...checks.actionsNames].sort(), branches: {}, rulesets,
  };
  for (const b of names) {
    const st = readBranch(api, repo, b);
    out.branches[b] = st.exists ? { ...st, requiredChecks: requiredChecks(st, rulesets, apps) } : st;
  }
  return out;
}

// Classic protection in the shape PUT takes, which is also the form compared. GET reports a check
// any app may satisfy as `app_id: null`, while PUT reads an omitted app_id as "the app that last
// sent it", so "any" is written as -1, which GitHub stores as null again.
const anyApp = (id) => (id == null || id === -1 ? -1 : id);
const logins = (o) => ({
  users: (o?.users ?? []).map((u) => u.login ?? u).sort(),
  teams: (o?.teams ?? []).map((t) => t.slug ?? t).sort(),
  apps: (o?.apps ?? []).map((a) => a.slug ?? a).sort(),
});
const on = (x) => !!(x?.enabled ?? x);
export function classicBody(p) {
  const rsc = p.required_status_checks;
  const rpr = p.required_pull_request_reviews;
  return {
    required_status_checks: rsc ? {
      strict: !!rsc.strict,
      checks: sortBy((rsc.checks ?? (rsc.contexts ?? []).map((context) => ({ context }))).map((c) => ({ context: c.context, app_id: anyApp(c.app_id) })), (c) => c.context),
    } : null,
    enforce_admins: on(p.enforce_admins),
    required_pull_request_reviews: rpr ? {
      dismiss_stale_reviews: !!rpr.dismiss_stale_reviews,
      require_code_owner_reviews: !!rpr.require_code_owner_reviews,
      required_approving_review_count: rpr.required_approving_review_count ?? 0,
      require_last_push_approval: !!rpr.require_last_push_approval,
      ...(rpr.dismissal_restrictions ? { dismissal_restrictions: logins(rpr.dismissal_restrictions) } : {}),
      ...(rpr.bypass_pull_request_allowances ? { bypass_pull_request_allowances: logins(rpr.bypass_pull_request_allowances) } : {}),
    } : null,
    restrictions: p.restrictions ? logins(p.restrictions) : null,
    required_linear_history: on(p.required_linear_history),
    allow_force_pushes: on(p.allow_force_pushes),
    allow_deletions: on(p.allow_deletions),
    block_creations: on(p.block_creations),
    required_conversation_resolution: on(p.required_conversation_resolution),
    lock_branch: on(p.lock_branch),
    allow_fork_syncing: on(p.allow_fork_syncing),
  };
}
const classicForm = (p) => (p ? { ...classicBody(p), required_signatures: on(p.required_signatures) } : null);

export function rulesetBody(r) {
  return {
    name: r.name,
    target: r.target ?? 'branch',
    enforcement: r.enforcement,
    bypass_actors: sortBy((r.bypass_actors ?? []).map((a) => ({ actor_id: a.actor_id ?? null, actor_type: a.actor_type, bypass_mode: a.bypass_mode })), (a) => `${a.actor_type}:${a.actor_id}`),
    conditions: r.conditions ?? {},
    rules: sortBy((r.rules ?? []).map((x) => ({ type: x.type, ...(x.parameters ? { parameters: x.parameters } : {}) })), (x) => x.type),
  };
}

// Where two snapshots differ, by branch and by ruleset name: an empty list is a match.
export function compareSnapshots(want, got) {
  const diffs = [];
  const keys = (a, b) => [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter((k) => stable(a?.[k]) !== stable(b?.[k]));
  for (const [b, w] of Object.entries(want.branches)) {
    const g = got.branches[b];
    if (!w.exists) continue;
    if (!g?.exists) { diffs.push(`branch ${b}: no longer exists`); continue; }
    const wf = classicForm(w.classic);
    const gf = classicForm(g.classic);
    if (!wf !== !gf) diffs.push(`branch ${b}: protection is ${gf ? 'set' : 'off'}, the snapshot has it ${wf ? 'set' : 'off'}`);
    else if (wf && stable(wf) !== stable(gf)) diffs.push(`branch ${b}: protection differs in ${keys(wf, gf).join(', ')}`);
  }
  const byName = (rs) => new Map(rs.map((r) => [r.name, rulesetBody(r)]));
  const w = byName(want.rulesets);
  const g = byName(got.rulesets);
  for (const [n, body] of w) {
    if (!g.has(n)) diffs.push(`ruleset "${n}": missing`);
    else if (stable(body) !== stable(g.get(n))) diffs.push(`ruleset "${n}": differs in ${keys(body, g.get(n)).join(', ')}`);
  }
  for (const n of g.keys()) if (!w.has(n)) diffs.push(`ruleset "${n}": not in the snapshot`);
  return diffs;
}

// The writes that put `snap` back, against the live state `cur` (a snapshot taken now).
export function restorePlan(snap, cur) {
  const writes = [];
  const notes = [];
  const repo = snap.repo;
  for (const [b, s] of Object.entries(snap.branches)) {
    if (!s.exists) continue;
    const c = cur.branches[b] ?? { exists: false };
    if (!c.exists) { notes.push(`branch ${b} no longer exists: its protection cannot be restored`); continue; }
    const path = `repos/${repo}/branches/${enc(b)}/protection`;
    if (!s.classic && c.classic) writes.push({ method: 'DELETE', path });
    if (s.classic && stable(classicBody(s.classic)) !== stable(c.classic ? classicBody(c.classic) : null)) writes.push({ method: 'PUT', path, body: classicBody(s.classic) });
    if (s.classic && on(s.classic.required_signatures) !== on(c.classic?.required_signatures)) {
      writes.push({ method: on(s.classic.required_signatures) ? 'POST' : 'DELETE', path: `${path}/required_signatures` });
    }
  }
  const live = new Map(cur.rulesets.map((r) => [r.id, r]));
  const claimed = new Set();
  for (const r of snap.rulesets) {
    const match = live.get(r.id) ?? cur.rulesets.find((x) => x.name === r.name && !claimed.has(x.id));
    const body = rulesetBody(r);
    if (!match) { writes.push({ method: 'POST', path: `repos/${repo}/rulesets`, body }); continue; }
    claimed.add(match.id);
    if (stable(body) !== stable(rulesetBody(match))) writes.push({ method: 'PUT', path: `repos/${repo}/rulesets/${match.id}`, body });
  }
  for (const r of cur.rulesets) if (!claimed.has(r.id)) writes.push({ method: 'DELETE', path: `repos/${repo}/rulesets/${r.id}`, name: r.name });
  return { writes, notes };
}

// ---- a committed file that rewrites protection ----
// A repo whose CI rewrites its own protection from a committed file undoes a pin on its next run.
// A JSON file is read for each required check it writes; any other file that calls the protection or
// rulesets endpoint must name the Actions app id itself, or name a JSON file that is checked here.
// The REST path (an expression such as `${{ github.repository }}` may sit inside it) with a method or
// body flag near it, or an Octokit method that writes protection (actions/github-script).
const PROTECTION_CALL = /branches\/.{0,160}?\/protection\b|\/rulesets\b/;
const WRITE_VERB = /\b(PUT|POST|PATCH)\b|--input\b|(^|\s)-[fFd]\b|--(raw-)?field\b|--data(-raw|-binary)?\b|--method\b/;
export const OCTOKIT_WRITE = /\b(updateBranchProtection|updateStatusCheckProtection|setStatusCheckContexts|addStatusCheckContexts|(create|update)(Repo|Org)Ruleset)\b/;

function jsonChecks(v, out = []) {
  if (Array.isArray(v)) { v.forEach((x) => jsonChecks(x, out)); return out; }
  if (!v || typeof v !== 'object') return out;
  for (const [k, x] of Object.entries(v)) {
    if (k === 'required_status_checks' && Array.isArray(x)) for (const c of x) out.push({ context: c.context, id: c.integration_id ?? null, field: 'integration_id' });
    else if (k === 'required_status_checks' && x && typeof x === 'object') {
      for (const c of x.checks ?? []) out.push({ context: c.context, id: c.app_id ?? null, field: 'app_id' });
      for (const c of x.contexts ?? []) out.push({ context: c, id: null, field: 'app_id', bare: true });
    } else jsonChecks(x, out);
  }
  return out;
}

// files: [{ path, text }]. -> [{ path, line, change }], one per file that does not carry the pin.
export function protectionFiles(files, actionsAppId) {
  const out = [];
  const jsonWriters = new Set();
  for (const f of files.filter((x) => /\.json$/i.test(x.path))) {
    let parsed;
    try { parsed = JSON.parse(f.text); } catch { continue; }
    const checks = jsonChecks(parsed);
    if (!checks.length) continue;
    jsonWriters.add(f.path);
    const unpinned = checks.filter((c) => c.bare || c.id !== actionsAppId);
    if (!unpinned.length) continue;
    const line = f.text.split('\n').findIndex((l) => l.includes('required_status_checks')) + 1;
    const bare = unpinned.some((c) => c.bare);
    out.push({
      path: f.path, line,
      change: `${bare ? 'replace "contexts" with "checks" and ' : ''}set "${unpinned[0].field}": ${actionsAppId} on ${unpinned.map((c) => c.context).join(', ')}`,
    });
  }
  const pin = new RegExp(`(app_id|integration_id)\\D{0,8}${actionsAppId}\\b`);
  for (const f of files.filter((x) => !/\.json$/i.test(x.path))) {
    const lines = f.text.split('\n');
    // The call and its method or body flag, on the same line or within three of it.
    const at = lines.findIndex((l, i) => OCTOKIT_WRITE.test(l) || (PROTECTION_CALL.test(l) && lines.slice(Math.max(0, i - 3), i + 4).some((x) => WRITE_VERB.test(x))));
    if (at < 0) continue;
    if (actionsAppId != null && pin.test(f.text) && !/\bcontexts\b/.test(f.text)) continue;
    if ([...jsonWriters].some((p) => f.text.includes(p) || f.text.includes(basename(p)))) continue;
    out.push({ path: f.path, line: at + 1, change: `the protection write here must pass app_id ${actionsAppId} for each required check (checks[][app_id]; integration_id in a ruleset), with no "contexts"` });
  }
  return out;
}

// The writes that make every required check on the snapshot's branches accept only GitHub Actions.
// Only a check any app may satisfy, and that an Actions check run carries, is repointed: one no
// Actions run carries is `left` (pinning it would block every merge), and one already bound to
// another app is `other` (repointing it would let a PR's own workflow satisfy it). Either keeps the
// pin from reporting success, since that check does not accept only GitHub Actions.
export function pinPlan(cur, { actionsAppId, actionsNames, files = [] }) {
  if (actionsAppId == null) throw new Error(`no check run from GitHub Actions found on ${cur.repo}: the app id cannot be read, so nothing can be pinned`);
  const repo = cur.repo;
  const writes = [];
  const left = [];
  const other = [];
  const pinned = [];
  const rulesetIds = new Set();
  for (const [b, st] of Object.entries(cur.branches)) {
    if (!st.exists) continue;
    for (const c of st.requiredChecks) {
      if (c.appId === actionsAppId) continue;
      if (c.appId != null) { other.push(`${b}: ${c.context} (${c.via}) accepts only ${c.source}, not GitHub Actions; it is left as it is`); continue; }
      if (c.org) { left.push(`${b}: ${c.context} (${c.via}, ${c.source}): set at the organisation; pin it there`); continue; }
      if (c.rulesetId != null) rulesetIds.add(c.rulesetId);
      if (actionsNames.has(c.context)) pinned.push(`${b}: ${c.context} (${c.via}): ${c.source} -> app ${actionsAppId} (${ACTIONS_SLUG})`);
      else left.push(`${b}: ${c.context} (${c.via}, ${c.source}): no GitHub Actions check run of that name was found, so it is left as it is`);
    }
    const rsc = st.classic?.required_status_checks;
    if (!rsc) continue;
    const before = classicBody(st.classic).required_status_checks;
    const after = { strict: before.strict, checks: before.checks.map((c) => (c.app_id === -1 && actionsNames.has(c.context) ? { ...c, app_id: actionsAppId } : c)) };
    if (stable(after) !== stable(before)) writes.push({ method: 'PATCH', path: `repos/${repo}/branches/${enc(b)}/protection/required_status_checks`, body: after });
  }
  for (const r of cur.rulesets.filter((x) => rulesetIds.has(x.id))) {
    const body = rulesetBody(r);
    const next = { ...body, rules: body.rules.map((x) => (x.type !== 'required_status_checks' ? x : {
      ...x, parameters: { ...x.parameters, required_status_checks: x.parameters.required_status_checks.map((c) => (c.integration_id == null && actionsNames.has(c.context) ? { ...c, integration_id: actionsAppId } : c)) },
    })) };
    if (stable(next) !== stable(body)) writes.push({ method: 'PUT', path: `repos/${repo}/rulesets/${r.id}`, body: next });
  }
  return { writes, left, other, pinned, files: protectionFiles(files, actionsAppId) };
}

// After a pin: no repo-level check an Actions check run carries still accepts any app.
export function pinUnverified(cur, { actionsNames }) {
  const out = [];
  for (const [b, st] of Object.entries(cur.branches)) {
    if (!st.exists) continue;
    for (const c of st.requiredChecks) if (!c.org && actionsNames.has(c.context) && c.appId == null) out.push(`${b}: ${c.context} (${c.via}) still accepts ${c.source}`);
  }
  return out;
}

// ---- the default workflow token ----
// workflows: [{ file, text }]; current: GET actions/permissions/workflow.
export function tokenPlan(repo, workflows, current) {
  const missing = workflows.filter((w) => !parseWorkflow(w.text).permissions).map((w) => w.file);
  if (missing.length) return { missing, writes: [] };
  if (current.default_workflow_permissions === 'read') return { missing, writes: [], already: true };
  return {
    missing,
    writes: [{ method: 'PUT', path: `repos/${repo}/actions/permissions/workflow`, body: { default_workflow_permissions: 'read', can_approve_pull_request_reviews: !!current.can_approve_pull_request_reviews } }],
  };
}

// ---- plans: the id, the gate, applying ----
export const planId = (writes) => createHash('sha256').update(stable(writes.map(({ method, path, body }) => ({ method, path, body })))).digest('hex').slice(0, 12);

export function printPlan(writes, log = console.log) {
  const id = planId(writes);
  log(`plan ${id}: ${writes.length} write${writes.length === 1 ? '' : 's'}`);
  for (const w of writes) {
    log(`  ${w.method} ${w.path}${w.name ? `  (ruleset "${w.name}")` : ''}`);
    if (w.body !== undefined) for (const l of JSON.stringify(w.body, null, 2).split('\n')) log(`    ${l}`);
  }
  return id;
}

// §3 ci-protection gates every write; an unset row is `ask`, which the skill asks before applying.
export function gate(perm, applyId, writes) {
  const p = perm ?? 'ask';
  if (applyId == null) return false;
  if (!['yes', 'ask'].includes(p)) throw new Error(`config §3 ci-protection is ${p}: protection and settings writes are off, so nothing was applied`);
  const id = planId(writes);
  if (applyId !== id) throw new Error(`the plan is now ${id}, not ${applyId}: live state changed since it was shown. Read the new plan and apply that`);
  return true;
}

export function applyWrites(api, writes) {
  writes.forEach((w, i) => {
    try { api(w.path, { method: w.method, body: w.body }); } catch (e) {
      throw new Error(`write ${i + 1} of ${writes.length} failed (${w.method} ${w.path}); ${i} applied before it. Restore from the snapshot. ${e.message}`);
    }
  });
}

// ---- protection: the CLI ------------------------------------------------------------------------

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

// What the default branch carries, as GitHub runs it: origin/<default>, fetched and checked against
// the head GitHub reports, so a stale or missing ref is refused rather than read.
function committedRef(api, repo, def) {
  const head = api(`repos/${repo}/branches/${enc(def)}`).commit.sha;
  try { git('fetch', '--quiet', 'origin', def); } catch (e) { throw new Error(`cannot fetch origin/${def} to read its committed files: ${String(e.stderr ?? e.message).trim()}`); }
  let sha = '';
  try { sha = git('rev-parse', '--verify', '-q', `refs/remotes/origin/${def}`).trim(); } catch { /* compared below */ }
  if (sha !== head) throw new Error(`origin/${def} here is ${sha || 'missing'} but GitHub's ${def} is ${head}: fetch it, then run this again`);
  console.log(`committed files read at origin/${def} ${head.slice(0, 12)}`);
  return `origin/${def}`;
}

// The committed files checked are this checkout's, so the repo written must be this checkout's too.
function targetRepo(f) {
  const repo = originRepo();
  if (f.repo && f.repo !== repo) throw new Error(`this checkout is ${repo}, not ${f.repo}: run it from a checkout of ${f.repo}, whose committed files and config are the ones that decide`);
  return repo;
}
const treePaths = (ref) => git('ls-tree', '-r', '--name-only', ref).split('\n').filter(Boolean);
const committedWorkflows = (ref) => treePaths(ref).filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)).map((file) => ({ file, text: git('show', `${ref}:${file}`) }));

// Files that could rewrite protection: anything under .github/, a JSON file, or a file a workflow
// names, that mentions required checks or the protection endpoints.
function committedProtectionFiles(ref) {
  let hits = [];
  try { hits = git('grep', '-l', '-I', '-E', `required_status_checks|/protection|/rulesets|${OCTOKIT_WRITE.source.replace(/\\b/g, '')}`, ref).split('\n').filter(Boolean).map((l) => l.slice(ref.length + 1)); } catch { /* no match */ }
  const workflows = committedWorkflows(ref).map((w) => w.text).join('\n');
  return hits.filter((p) => p.startsWith('.github/') || /\.json$/i.test(p) || workflows.includes(p)).map((path) => ({ path, text: git('show', `${ref}:${path}`) }));
}

const snapshotSuffix = (repo) => `-ci-protection-${repo.replace('/', '__')}.json`;
const hasSnapshot = (dir, repo) => { try { return readdirSync(dir).some((f) => f.endsWith(snapshotSuffix(repo))); } catch { return false; } };

function ciProtectionPerm() {
  try { return permissionOrUnset('ci-protection'); } catch { return null; }
}

function printChecks(snap) {
  for (const [b, st] of Object.entries(snap.branches)) {
    if (!st.exists) { console.log(`${b}: no such branch`); continue; }
    console.log(`${b}: branch protection ${st.classic ? 'on' : 'off'}, ${st.requiredChecks.length} required check${st.requiredChecks.length === 1 ? '' : 's'}`);
    for (const c of st.requiredChecks) console.log(`  ${c.context}  accepts ${c.source}  via ${c.via}`);
  }
  console.log(`rulesets: ${snap.rulesets.length ? snap.rulesets.map((r) => `"${r.name}" #${r.id} (${r.enforcement})`).join(', ') : 'none'}`);
  console.log(`GitHub Actions app: ${snap.actionsAppId ?? 'no Actions check run found'}`);
}

// What `protection <sub> …` works with, read from its arguments.
function protectionArgs(args) {
  const [sub, ...rest] = args;
  const file = sub === 'restore' ? rest.shift() : null;
  if (sub === 'restore' && (!file || file.startsWith('--'))) throw new Error('usage: desk-ci.mjs protection restore <snapshot file> [--apply <plan id>]');
  const f = flagsOf(rest);
  const dir = f.out ?? join(mainCheckout(), '.handoffs');
  const branches = f.branches ? f.branches.split(',').map((s) => s.trim()).filter(Boolean) : null;
  const applyHint = (id) => {
    const perm = ciProtectionPerm() ?? 'ask';
    console.log(['yes', 'ask'].includes(perm)
      ? `nothing applied (config §3 ci-protection is ${perm}). To apply exactly this plan: node ~/.claude/desk/bin/desk-ci.mjs protection ${args.join(' ')} --apply ${id}`
      : `nothing applied: config §3 ci-protection is ${perm}, so protection and settings writes are off`);
  };
  const needSnapshot = (repo) => { if (!hasSnapshot(dir, repo)) throw new Error(`no protection snapshot of ${repo} in ${dir}: run \`protection snapshot\` before changing anything`); };
  return { file, f, dir, branches, applyHint, needSnapshot };
}

// What each `protection` subcommand runs, given protectionArgs. -> exit code
const PROTECTION = {
  snapshot({ f, dir, branches }) {
    if (!f.ticket) throw new Error('pass --ticket <the cut-over ticket> to attach the snapshot to, or --ticket none to save it only');
    const repo = f.repo ?? originRepo();
    const snap = snapshot({ repo, branches });
    printChecks(snap);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${snap.takenAt.replace(/[:]/g, '').replace(/\.\d+Z$/, 'Z')}${snapshotSuffix(repo)}`);
    writeFileSync(path, `${JSON.stringify(snap, null, 2)}\n`, { flag: 'wx' });
    console.log(`saved: ${path}`);
    if (/^none$/i.test(f.ticket)) { console.log('not attached to a ticket (--ticket none)'); return 0; }
    // desk-jira sends only files inside the checkout it runs in, and the snapshot is in the main one.
    try { execFileSync('desk-jira', ['attach', f.ticket, path], { stdio: 'inherit', cwd: f.out ? undefined : mainCheckout() }); } catch {
      console.log(`saved but not attached to ${f.ticket}. Attach it with: desk-jira attach ${f.ticket} ${path}`);
      return 1;
    }
    console.log(`attached to ${f.ticket}`);
    return 0;
  },

  restore({ file, f, applyHint }) {
    const snap = JSON.parse(readFileSync(file, 'utf8'));
    if (snap.kind !== 'desk-ci protection snapshot') throw new Error(`${file} is not a desk-ci protection snapshot`);
    if (snap.repo !== targetRepo(f)) throw new Error(`${file} is a snapshot of ${snap.repo}: restore it from a checkout of ${snap.repo}, whose config gates the write`);
    const read = () => snapshot({ repo: snap.repo, branches: Object.keys(snap.branches) });
    const { writes, notes } = restorePlan(snap, read());
    for (const n of notes) console.log(`note: ${n}`);
    if (!writes.length) {
      const diffs = compareSnapshots(snap, read());
      for (const d of diffs) console.log(`differs: ${d}`);
      console.log(diffs.length || notes.length ? `not restored: ${snap.repo} does not match ${file}` : `restored: ${snap.repo} already matches ${file}`);
      return diffs.length || notes.length ? 1 : 0;
    }
    const id = printPlan(writes);
    if (!gate(ciProtectionPerm(), f.apply ?? null, writes)) { applyHint(id); return 0; }
    applyWrites(ghCall, writes);
    const diffs = compareSnapshots(snap, read());
    for (const d of diffs) console.log(`differs: ${d}`);
    console.log(diffs.length || notes.length ? `not restored: read back, ${snap.repo} still differs from ${file}` : `restored: read back, ${snap.repo} matches ${file}`);
    return diffs.length || notes.length ? 1 : 0;
  },

  pin({ f, branches, applyHint, needSnapshot }) {
    const repo = targetRepo(f);
    const cur = snapshot({ repo, branches });
    const files = committedProtectionFiles(committedRef(ghCall, repo, cur.defaultBranch));
    const ctx = { actionsAppId: cur.actionsAppId, actionsNames: new Set(cur.actionsChecks) };
    const plan = pinPlan(cur, { ...ctx, files });
    console.log(`GitHub Actions app id ${cur.actionsAppId}, read from a check run on ${repo}`);
    for (const p of plan.pinned) console.log(`pin: ${p}`);
    for (const l of plan.left) console.log(`left: ${l}`);
    for (const o of plan.other) console.log(`another app: ${o}`);
    for (const x of plan.files) console.log(`${x.path}:${x.line}  rewrites protection and needs: ${x.change}`);
    let after = cur;
    if (plan.writes.length) {
      const id = printPlan(plan.writes);
      if (f.apply == null) { applyHint(id); return 0; }
      needSnapshot(repo);
      gate(ciProtectionPerm(), f.apply, plan.writes);
      applyWrites(ghCall, plan.writes);
      after = snapshot({ repo, branches });
    }
    const unverified = pinUnverified(after, ctx);
    for (const u of unverified) console.log(`not pinned: ${u}`);
    const ok = !unverified.length && !plan.left.length && !plan.other.length && !plan.files.length;
    console.log(ok
      ? `pinned: every required check accepts only GitHub Actions (app ${cur.actionsAppId}), read back`
      : `not pinned: ${[unverified.length && `${unverified.length} check(s) did not read back pinned`, plan.left.length && `${plan.left.length} check(s) left`, plan.other.length && `${plan.other.length} check(s) bound to another app`, plan.files.length && `${plan.files.length} committed file(s) would undo the pin`].filter(Boolean).join('; ')}`);
    return ok ? 0 : 1;
  },

  token({ f, applyHint, needSnapshot }) {
    const repo = targetRepo(f);
    const ref = committedRef(ghCall, repo, ghCall(`repos/${repo}`).default_branch);
    const current = ghCall(`repos/${repo}/actions/permissions/workflow`);
    const plan = tokenPlan(repo, committedWorkflows(ref), current);
    console.log(`default workflow token on ${repo}: ${current.default_workflow_permissions}`);
    for (const m of plan.missing) console.log(`${m}: no top-level permissions block (${ref})`);
    if (plan.missing.length) { console.log(`not changed: ${plan.missing.length} workflow(s) declare no top-level permissions; give each one first`); return 1; }
    if (plan.already) { console.log('read-only already: nothing to change'); return 0; }
    const id = printPlan(plan.writes);
    if (f.apply == null) { applyHint(id); return 0; }
    needSnapshot(repo);
    gate(ciProtectionPerm(), f.apply, plan.writes);
    applyWrites(ghCall, plan.writes);
    const now = ghCall(`repos/${repo}/actions/permissions/workflow`).default_workflow_permissions;
    console.log(now === 'read' ? 'read-only: the default workflow token is read, read back' : `not changed: the default workflow token reads back as ${now}`);
    return now === 'read' ? 0 : 1;
  },
};

// ---- CLI --------------------------------------------------------------------------------------

function workflowFiles(args) {
  const roots = args.length ? args : ['.github/workflows'];
  const files = [];
  for (const r of roots) {
    let st;
    try { st = statSync(r); } catch { throw new Error(`no such file or directory: ${r}`); }
    if (st.isDirectory()) files.push(...readdirSync(r).filter((f) => /\.ya?ml$/.test(f)).sort().map((f) => join(r, f)));
    else files.push(r);
  }
  if (!files.length) throw new Error(`no workflow files in ${roots.join(' ')}`);
  return files;
}

// classify's and lint's options for a workflow file, from its repo's desk-ci.yml.
function ciOptions(file, cfg = ciConfigFor(file)) {
  return cfg ? { awsLabels: cfg.awsLabels, x64Labels: cfg.x64Labels, hostedWorkflow: cfg.hostedWorkflows.includes(basename(file)) } : {};
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

function runClassify(rest) {
  const count = { hosted: 0, 'self-hosted': 0, aws: 0 };
  let jobs = 0;
  let aws = false;
  for (const f of workflowFiles(rest)) {
    const opts = ciOptions(f);
    if (opts.awsLabels?.length) aws = true;
    for (const r of classify(readFileSync(f, 'utf8'), opts)) {
      jobs++; count[r.placement]++;
      const also = r.also.length ? `  (also ${r.also.map((a) => `${a.kind} :${a.line.n}`).join(', ')})` : '';
      console.log(`${f}:${r.line}  ${r.job}  ${r.placement}  ${r.why}${also}`);
    }
  }
  const others = aws ? `aws=${count.aws}${count['self-hosted'] ? ` self-hosted=${count['self-hosted']}` : ''}` : `self-hosted=${count['self-hosted']}`;
  console.log(`summary: jobs=${jobs} hosted=${count.hosted} ${others}`);
}

function runLint(rest) {
  let n = 0;
  const configs = new Set();
  for (const f of workflowFiles(rest)) {
    const cfg = ciConfigFor(f);
    if (cfg && !configs.has(cfg.file)) {
      configs.add(cfg.file);
      for (const r of cfg.findings) { n++; console.log(`${relative(process.cwd(), cfg.file)}:${r.line}  ${r.job}  ${r.problem}`); }
    }
    for (const r of lint(readFileSync(f, 'utf8'), ciOptions(f, cfg))) { n++; console.log(`${f}:${r.line}  ${r.job}  ${r.problem}`); }
  }
  console.log(`summary: findings=${n}`);
  process.exit(n ? 1 : 0);
}

// Not awaited: aws-fallback.mjs imports this file, and a top-level await here would leave this
// module evaluating while that one waits for it, so Node exits 13 with nothing run. exitCode, not
// process.exit, as exiting just after the import can hang Node's shutdown.
function awsFallback(args) {
  import('./aws-fallback.mjs').then((m) => { process.exitCode = m.cli(args); }).catch((e) => { console.error(e.message); process.exitCode = 2; });
}

// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  classify: runClassify,
  'ci-lint': runLint,
  lint: runLint,
  measure: (rest) => runMeasure(rest),
  profile: (rest) => runProfile(rest),
  'batch-red': (rest) => process.exit(runBatchRed(rest)),
  ...Object.fromEntries(Object.entries(PROTECTION).map(([sub, run]) => [`protection ${sub}`, (rest) => process.exit(run(protectionArgs([sub, ...rest])))])),
  'aws-fallback off': (rest) => awsFallback(['off', ...rest]),
  'aws-fallback status': (rest) => awsFallback(['status', ...rest]),
};

if (isMain) {
  const { run, rest } = pick(SUBCOMMANDS, process.argv.slice(2));
  try {
    if (run) run(rest);
    else {
      throw new Error('usage: desk-ci.mjs classify|ci-lint [<workflow file or directory>...] | measure [--repo owner/name] [--days 90] [--budget 600] [--out <dir>] | batch-red [--prs a,b | --queue <file>] [--baseline <file>] | profile [<workflow file or directory>...] [--required <check>]... [--measure <file>] [--batch-prs <n>] [--default <branch>] | protection snapshot|restore <file>|pin|token | aws-fallback off --repo owner/name | aws-fallback status [--repo owner/name]');
    }
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
