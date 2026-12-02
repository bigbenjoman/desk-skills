// The behaviour-change check: a pull request that adds, changes or removes a row of the behaviour
// registry (behaviours.mjs) carries the `behaviour-change` label and adds a one-line entry to
// CHANGELOG.md. CI runs it on each pull request's merge commit (.github/workflows/behaviour-change.yml).
//
//   node desk/bin/behaviour-change.mjs --base <ref> [--labels <JSON array of the PR's label names>]
//
// The registry and CHANGELOG.md at <ref> are held against the working tree's, run from the repo root.
// A registry missing at <ref> has no rows. A head registry that does not load, or whose rows do not
// read (registryProblems), fails as well. Exit 1 on a failure, 2 on a usage error, 0 otherwise.
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { registryProblems } from './behaviours.mjs';

export const LABEL = 'behaviour-change';
export const REGISTRY_PATH = 'desk/bin/behaviours.mjs';
export const CHANGELOG_PATH = 'CHANGELOG.md';

// A registry module's text -> its BEHAVIOURS rows; '' (no registry there) has none. The registry
// imports nothing, so any commit's copy loads on its own.
export async function rowsOf(text) {
  if (!String(text ?? '').trim()) return [];
  const mod = await import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
  return [...(mod.BEHAVIOURS ?? [])];
}

// The rows added, changed or removed between two registries, matched by name: -> [{ name, how }].
const canon = (r) => JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]));
export function changedRows(before, after) {
  const was = new Map(before.map((r) => [r.name, r]));
  const now = new Map(after.map((r) => [r.name, r]));
  const out = [];
  for (const [name, r] of now) {
    if (!was.has(name)) out.push({ name, how: 'added' });
    else if (canon(r) !== canon(was.get(name))) out.push({ name, how: 'changed' });
  }
  for (const name of was.keys()) if (!now.has(name)) out.push({ name, how: 'removed' });
  return out;
}

// The list items (`- …` or `* …`) the head's CHANGELOG.md has beyond the base's.
const ENTRY = /^\s*[-*]\s+\S/;
export function addedEntries(before, after) {
  const left = new Map();
  for (const l of String(before ?? '').split('\n')) left.set(l.trim(), (left.get(l.trim()) ?? 0) + 1);
  return String(after ?? '').split('\n').filter((l) => {
    if (!ENTRY.test(l)) return false;
    const n = left.get(l.trim()) ?? 0;
    if (n) { left.set(l.trim(), n - 1); return false; }
    return true;
  });
}

// The verdict on one pull request: -> { ok, changed, lines }.
export function behaviourCheck({ before = [], after = [], labels = [], entries = [], problems = [] }) {
  const changed = changedRows(before, after);
  const lines = problems.map((p) => `${REGISTRY_PATH}: ${p}`);
  if (!changed.length) {
    lines.push(`no behaviour setting is added, changed or removed in ${REGISTRY_PATH}`);
    return { ok: !problems.length, changed, lines };
  }
  lines.push(`behaviour settings in ${REGISTRY_PATH}: ${changed.map((c) => `${c.name} ${c.how}`).join(', ')}`);
  const missing = [
    ...(labels.includes(LABEL) ? [] : [`the \`${LABEL}\` label`]),
    ...(entries.length ? [] : [`a one-line entry in ${CHANGELOG_PATH}`]),
  ];
  lines.push(missing.length ? `this pull request needs ${missing.join(' and ')}` : `it carries the \`${LABEL}\` label and a ${CHANGELOG_PATH} entry`);
  return { ok: !problems.length && !missing.length, changed, lines };
}

// <path> as it is at <ref>, or '' where the ref or the file is missing.
const fileAtRef = (ref, path) => {
  try { return execFileSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; }
};
const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '');

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  const argv = process.argv.slice(2);
  const usage = () => { console.error('usage: behaviour-change.mjs --base <ref> [--labels <JSON array of label names>]'); process.exit(2); };
  let base = null; let labels = [];
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--base' && argv[i + 1]) base = argv[i + 1];
    else if (argv[i] === '--labels' && argv[i + 1] != null) {
      try { labels = JSON.parse(argv[i + 1] || '[]'); } catch { usage(); }
      if (!Array.isArray(labels) || !labels.every((l) => typeof l === 'string')) usage();
    } else usage();
  }
  if (!base) usage();
  let after;
  try { after = await rowsOf(read(REGISTRY_PATH)); } catch (e) {
    console.log(`${REGISTRY_PATH} does not load: ${e.message}`);
    process.exit(1);
  }
  const r = behaviourCheck({
    before: await rowsOf(fileAtRef(base, REGISTRY_PATH)).catch(() => []), after, labels,
    entries: addedEntries(fileAtRef(base, CHANGELOG_PATH), read(CHANGELOG_PATH)), problems: registryProblems(after),
  });
  for (const l of r.lines) console.log(l);
  process.exit(r.ok ? 0 : 1);
}
