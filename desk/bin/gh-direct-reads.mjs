// Background reads outside the GitHub mirror. Once the gate, the pass, the merge driver,
// pr-watch, needs-you and health read the mirror, a background process (DESK_GH_ROLE background) has
// no other reason to read GitHub itself, bar these, which stay live:
//
//   a write's one confirming read       DESK_GH_CONFIRM=1 (gh-confirm.mjs, the merge driver)
//   a read made live, the mirror down   DESK_GH_MIRROR=degraded (mirror/reads.mjs)
//   a PR's body or comments             `gh pr view <n> --json` naming only body and comments, or a GET
//                                       of an issue's or PR's comments: those the mirror cannot answer
//                                       (mirror/reads.mjs textRead: the relay polling, a copy not fresh,
//                                       comments dirty)
//   the ci-main-red issue list          `gh issue list --label ci-main-red`, where the mirror holds no
//                                       current list (mirror/reads.mjs issuesRead)
//   health's hourly login check         `gh auth status` (health.mjs)
//
// Any other background read bypasses the mirror. The machine profile's `gh-direct-reads` row says
// what desk's gh wrapper does with one: `log` (the default, and anything but `deny`) sends it and logs
// it `bypass: true`; `deny` refuses it with the budget exit code (gh-budget.mjs BUDGET_EXIT), logged
// with its caller. A worker's read, the mirror's, the person's own and every write go out as ever.
// Which calls those are is gh-calls.mjs bypassesMirror, as this file may not import the wrapper: the
// wrapper's own top-level await would never settle.
//
// The row and its modes live in machine.mjs, which imports nothing.
export { DIRECT_READS_KEY, directReadsMode } from './machine.mjs';

// A PR's own text, which the mirror does not keep.
const TEXT_FIELDS = new Set(['body', 'comments']);
// The `--json` fields a gh porcelain call asks for, [] for none.
function jsonFields(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') out.push(...String(args[i + 1] ?? '').split(','));
    else if (args[i].startsWith('--json=')) out.push(...args[i].slice(7).split(','));
  }
  return out.map((f) => f.trim()).filter(Boolean);
}
// `--label` values, both spellings, and comma lists.
function labels(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--label' || args[i] === '-l') out.push(...String(args[i + 1] ?? '').split(','));
    else if (args[i].startsWith('--label=')) out.push(...args[i].slice(8).split(','));
  }
  return out.map((l) => l.trim());
}
const COMMENTS_PATH = /^\/?repos\/[^/?]+\/[^/?]+\/(?:issues|pulls)\/\d+\/comments(?:\?|$)/;

// Why a read stays live though it is not the mirror's, or null: one of the rows above. `cmd` is
// gh-calls.mjs commandOf(args).
export function liveWhy(args, cmd, env = {}) {
  if (env.DESK_GH_CONFIRM === '1') return 'confirm';
  if (env.DESK_GH_MIRROR === 'degraded') return 'mirror degraded';
  if (cmd === 'auth status') return 'login check';
  if (cmd === 'pr view') {
    const f = jsonFields(args);
    if (f.length && f.every((x) => TEXT_FIELDS.has(x))) return 'pr text';
  }
  if (args[0] === 'api' && COMMENTS_PATH.test(cmd.slice(4))) return 'pr text';
  if (cmd === 'issue list' && labels(args).includes('ci-main-red')) return 'ci-main-red';
  return null;
}
