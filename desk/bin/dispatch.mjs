#!/usr/bin/env node
// A worker's dispatch of a §4 Worker workflows entry (§3 worker-workflow-dispatch), with typed inputs.
// Each entry is `<file>.yml [-f <key>=<value>…]`, where a value is either a fixed literal or
// `~<regex>`: the worker passes any value the regex matches whole (dispatch.mjs anchors it, so
// `~staging|preview` takes `staging` or `preview` and nothing longer). A worker's settings allow only
//
//   node <bin>/dispatch.mjs <its branch> <file>.yml [-f <key>=<value>…]
//
// with the branch fixed by the rule and the rest free, so this checks the rest: the workflow is one the
// row lists, every input the entry names is given once and no other, each literal is given exactly and
// each regex value matches. Then it starts the run on that branch, as `gh workflow run <file>.yml
// --repo <§0 GitHub repo> --ref <branch> -f …`. A literal-only entry is also allowed to the worker as
// the exact `gh workflow run` command (worker-settings.mjs).
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BRANCH_NAME, batchBase, configValues, defaultBranch, ghRepo, isNone, permission } from './desk-env.mjs';

const WORKFLOW = /^[A-Za-z0-9._-]+\.ya?ml$/;
const KEY = /^[A-Za-z0-9_-]+$/;
const ITEM = /^([A-Za-z0-9._-]+\.ya?ml)((?: -f [A-Za-z0-9_-]+=(?:~\S*|[A-Za-z0-9._:/-]+))*)$/;

// One §4 Worker workflows item as { workflow, inputs: [{ key, literal } | { key, regex, source }] },
// or { error } saying why it is not one.
export function parseWorkflowItem(raw) {
  const m = ITEM.exec(String(raw ?? '').trim());
  if (!m) return { error: 'is not `<file>.yml` followed by `-f key=value` or `-f key=~<regex>` inputs' };
  const inputs = [];
  for (const [, key, value] of m[2].matchAll(/ -f ([A-Za-z0-9_-]+)=(\S+)/g)) {
    if (inputs.some((i) => i.key === key)) return { error: `names input ${key} twice` };
    if (!value.startsWith('~')) { inputs.push({ key, literal: value }); continue; }
    const source = value.slice(1);
    if (!source) return { error: `gives input ${key} an empty regex` };
    // Compiled alone first: an unbalanced `)` would otherwise close the anchoring group early.
    try { new RegExp(source, 'u'); inputs.push({ key, regex: new RegExp(`^(?:${source})$`, 'u'), source }); }
    catch (e) { return { error: `gives input ${key} a regex that does not compile (${e.message})` }; }
  }
  return { workflow: m[1], inputs };
}

// Whether an entry has an input only a regex bounds, which no exact allow rule can hold.
export const hasRegex = (item) => !!item?.inputs?.some((i) => i.regex);

// Why the inputs `given` ([[key, value]…]) do not fit `item`, or null when they do.
function misfit(item, given) {
  const keys = new Set(item.inputs.map((i) => i.key));
  const extra = given.find(([k]) => !keys.has(k));
  if (extra) return `input ${extra[0]} is not listed`;
  for (const input of item.inputs) {
    const value = given.find(([k]) => k === input.key)?.[1];
    if (value === undefined) return `input ${input.key} is missing`;
    if (input.regex ? !input.regex.test(value) : value !== input.literal) {
      return `input ${input.key}=${JSON.stringify(value)} does not match ${input.regex ? `~${input.source}` : input.literal}`;
    }
  }
  return null;
}

// The worker's arguments checked against the row. `items` is the §4 Worker workflows row's items
// (desk-env configValues); `branch` the worker's own, fixed by its settings; `defaultBranch` and
// `batchBase` the branches no worker dispatches on. -> { args } for `gh`, or { refused } saying why.
export function dispatchCall({ argv, items, repo, defaultBranch: def, batchBase: base, allowed }) {
  const [branch, workflow, ...rest] = argv;
  if (!branch || !workflow) return { refused: 'usage: dispatch.mjs <branch> <file>.yml [-f key=value…]' };
  if (!allowed) return { refused: '§3 worker-workflow-dispatch is not yes' };
  if (!repo) return { refused: 'no §0 GitHub repo' };
  if (!BRANCH_NAME.test(branch) || branch.includes('..') || branch.endsWith('.lock')) return { refused: `"${branch}" is not a branch name` };
  if (branch === def || (base && branch === base)) return { refused: `${branch} is ${branch === def ? 'the default branch' : 'the batch base'}, which no worker dispatches on` };
  if (!WORKFLOW.test(workflow)) return { refused: `"${workflow}" is not a workflow file name` };
  const given = [];
  for (let i = 0; i < rest.length; i += 2) {
    if (rest[i] !== '-f') return { refused: `"${rest[i]}" is not -f: inputs are given as -f key=value, and nothing else` };
    const pair = rest[i + 1] ?? '';
    const eq = pair.indexOf('=');
    const key = eq > 0 ? pair.slice(0, eq) : ''; // cut-ok: to an '=''s position
    if (!KEY.test(key)) return { refused: `"${pair}" is not key=value` };
    if (given.some(([k]) => k === key)) return { refused: `input ${key} is given twice` };
    const value = pair.slice(eq + 1);
    if (/\p{Cc}/u.test(value)) return { refused: `input ${key} holds a control character` };
    given.push([key, value]);
  }
  const listed = (items ?? []).map(parseWorkflowItem).filter((p) => p.workflow === workflow);
  if (!listed.length) return { refused: `${workflow} is not in §4 Worker workflows` };
  const why = [];
  for (const item of listed) {
    const no = misfit(item, given);
    if (!no) {
      const inputs = item.inputs.flatMap(({ key }) => ['-f', `${key}=${given.find(([k]) => k === key)[1]}`]);
      return { args: ['workflow', 'run', workflow, '--repo', repo, '--ref', branch, ...inputs] };
    }
    why.push(no);
  }
  return { refused: `${workflow}: ${[...new Set(why)].join('; ')}` };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  const safe = (f) => { try { return f(); } catch { return null; } };
  const items = safe(() => configValues('worker-workflows'));
  const call = dispatchCall({
    argv: process.argv.slice(2),
    items: items && !isNone(items) ? items : [],
    repo: safe(ghRepo),
    defaultBranch: safe(defaultBranch) || 'main',
    batchBase: safe(batchBase),
    allowed: safe(() => permission('worker-workflow-dispatch')) === 'yes',
  });
  if (call.refused) { console.error(`dispatch.mjs: refused: ${call.refused}`); process.exit(1); }
  const r = spawnSync('gh', call.args, { stdio: 'inherit' });
  if (r.error) { console.error(`dispatch.mjs: ${r.error.message}`); process.exit(1); }
  process.exit(r.status ?? 1);
}
