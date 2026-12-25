// The prose baseline only shrinks: a pull request whose tests/fixtures/prose_baseline.json holds an
// entry its base does not fails, naming it. Entries are counted by kind, value and context, without
// the file, so moving a reference into another file and its entry with it is not growth.
//
//   node tests/prose_baseline_guard.mjs --base <ref>        # the baseline at <ref> against the working tree's
//
// CI runs it for every pull request, against its base (HEAD^1 of the merge commit). A
// baseline missing at the base counts as empty. Exit 1 on growth, 2 on a usage error, 0 otherwise.
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

export const BASELINE_PATH = 'tests/fixtures/prose_baseline.json';
const proseKey = (e) => JSON.stringify([e.kind, e.value, e.context]);

// The head's entries beyond the base's count of each key (by default kind, value and context).
export function grown(base, head, keyOf = proseKey) {
  const left = new Map();
  for (const e of base) left.set(keyOf(e), (left.get(keyOf(e)) ?? 0) + 1);
  const out = [];
  for (const e of head) {
    const n = left.get(keyOf(e)) ?? 0;
    if (n) left.set(keyOf(e), n - 1);
    else out.push(e);
  }
  return out;
}

export const report = (e) => `${BASELINE_PATH} gains an entry: ${e.file}: ${e.kind} ${e.value} (in: ${e.context})`;

const parse = (text) => JSON.parse(text || '[]');

// <path> as it is at <ref>, or '' where the ref or the file is missing.
export function fileAtRef(ref, path) {
  try { return execFileSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; }
}

// The <ref> of `<script> --base <ref>`, the only arguments a base guard takes; anything else exits 2.
export function baseArg(argv, script) {
  if (argv[0] !== '--base' || !argv[1] || argv.length !== 2) {
    console.error(`usage: ${script} --base <ref>`);
    process.exit(2);
  }
  return argv[1];
}

// A base guard's problem as it prints it: in GitHub Actions an error annotation on the file, which is what
// desk quotes to the worker it sends, and which it never reads as a platform's outage (fix-tries.mjs outageText).
export const problemLine = (file, text) => (process.env.GITHUB_ACTIONS === 'true'
  ? `::error file=${file}::${text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}` : text);

if (import.meta.url === `file://${process.argv[1]}`) {
  const base = parse(fileAtRef(baseArg(process.argv.slice(2), 'prose_baseline_guard.mjs'), BASELINE_PATH));
  const head = parse(existsSync(BASELINE_PATH) ? readFileSync(BASELINE_PATH, 'utf8') : '');
  const added = grown(base, head);
  for (const e of added) console.log(problemLine(BASELINE_PATH, report(e)));
  console.log(added.length
    ? `The prose baseline only shrinks: fix each reference, or keep it with a prose-ok opt-out and its reason, rather than adding it to ${BASELINE_PATH}.`
    : `the prose baseline does not grow (${base.length} entries at the base, ${head.length} now)`);
  process.exit(added.length ? 1 : 0);
}
