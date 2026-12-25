// The dead-code baseline only shrinks: a pull request whose tests/fixtures/dead_baseline.json holds an
// entry its base does not fails, naming it. A base with no baseline file passes: the pull request
// adding it has nothing to grow from. Apart from tests/dead_code.mjs, which the static stage imports,
// because this one starts git.
//
//   node tests/dead_code_guard.mjs --base <ref>    the baseline at <ref> against the working tree's
//
// Exit 1 on growth, 2 on a usage error or a <ref> that is no commit, 0 otherwise.
import { execFileSync } from 'node:child_process';
import { BASELINE_PATH, key, readBaseline } from './dead_code.mjs';
import { baseArg, fileAtRef, grown, problemLine } from './prose_baseline_guard.mjs';

const ref = baseArg(process.argv.slice(2), 'dead_code_guard.mjs');
try {
  execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { stdio: 'ignore' });
} catch {
  console.error(`dead_code_guard.mjs: no commit ${ref} to compare the baseline with`);
  process.exit(2);
}
const atBase = fileAtRef(ref, BASELINE_PATH);
// The pull request that adds the baseline has none at its base: nothing to compare.
if (!atBase) {
  console.log(`no dead-code baseline at ${ref}: ${BASELINE_PATH} is new, so there is nothing for it to grow from`);
  process.exit(0);
}
const base = JSON.parse(atBase);
const head = readBaseline(BASELINE_PATH);
const added = grown(base, head, key);
for (const e of added) console.log(problemLine(BASELINE_PATH, `${BASELINE_PATH} gains an entry: ${e.kind} ${e.file}${e.value ? ` ${e.value}` : ''}`));
console.log(added.length
  ? `The dead-code baseline only shrinks: delete the module or export, or give it a consumer, rather than adding it to ${BASELINE_PATH}.`
  : `the dead-code baseline does not grow (${base.length} entries at the base, ${head.length} now)`);
process.exit(added.length ? 1 : 0);
