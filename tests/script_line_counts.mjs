// The scripts most tickets edit only shrink: tests/fixtures/script_line_counts.json records each one's
// line count (newlines, as `wc -l` counts them) and a mode. A script longer than its count, or a pull
// request that raises a count above its base's, warns in mode `warn` and fails in mode `fail`. A script
// more than SLACK lines under its count fails in either mode, so the drop is recorded and kept.
//
//   node tests/script_line_counts.mjs --base <ref>    the counts at <ref> against the working tree's, and
//                                                     each script's length against the working tree's count
//
// CI runs it for every pull request, against its base (HEAD^1 of the merge commit); tests/test_script_
// line_counts.mjs runs the length check as a suite. A counts file missing at the base, or a script it
// does not list, raises nothing. Exit 1 on a failure, 2 on a usage error, 0 otherwise.
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

export const COUNTS_PATH = 'tests/fixtures/script_line_counts.json';
export const SLACK = 100;
export const MODES = ['warn', 'fail'];

export const lineCount = (text) => (text.match(/\n/g) || []).length;

// { mode, counts: { path: lines } } from the file's text; a mode outside MODES is a problem, not a default.
export const parseCounts = (text) => {
  const j = JSON.parse(text || '{}');
  return { mode: j.mode, counts: j.counts || {} };
};
export const modeProblems = (mode) => (MODES.includes(mode) ? [] : [`${COUNTS_PATH} mode is ${JSON.stringify(mode)}, not one of ${MODES.join(' or ')}`]);

const MODULE_HINT = 'new code goes in a module under desk/bin/pass/ or beside the script';

// Each script against its recorded count, given `lines` (path -> its line count, undefined for a missing
// file): { over: [message], under: [message] }. Over is warned or failed by the mode; under always fails.
export function lengthProblems(counts, lines) {
  const over = [], under = [];
  for (const [path, n] of Object.entries(counts)) {
    const got = lines[path];
    if (got === undefined) under.push(`${path} is recorded in ${COUNTS_PATH} but does not exist: take it off`);
    else if (got > n) over.push(`${path} is ${got} lines, over its recorded ${n}: ${MODULE_HINT}`);
    else if (got < n - SLACK) under.push(`${path} is ${got} lines, more than ${SLACK} under its recorded ${n}: record ${got} in ${COUNTS_PATH}`);
  }
  return { over, under };
}

// The counts the head raises above the base's, one message each.
export const raised = (base, head) => Object.entries(head).filter(([p, n]) => p in base && n > base[p])
  .map(([p, n]) => `${COUNTS_PATH} raises ${p} from ${base[p]} at the base to ${n}`);

// Warnings and failures by mode: in `warn`, over-length and raised counts are warnings.
export const sort = (mode, { soft, hard }) => (mode === 'fail' ? { warnings: [], failures: [...soft, ...hard] } : { warnings: soft, failures: hard });

function atRef(ref) {
  try { return execFileSync('git', ['show', `${ref}:${COUNTS_PATH}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  if (args[0] !== '--base' || !args[1] || args.length !== 2) {
    console.error('usage: script_line_counts.mjs --base <ref>');
    process.exit(2);
  }
  const base = parseCounts(atRef(args[1])).counts;
  const head = parseCounts(existsSync(COUNTS_PATH) ? readFileSync(COUNTS_PATH, 'utf8') : '');
  const lines = Object.fromEntries(Object.keys(head.counts).map((p) => [p, existsSync(p) ? lineCount(readFileSync(p, 'utf8')) : undefined]));
  const { over, under } = lengthProblems(head.counts, lines);
  const { warnings, failures } = sort(head.mode, { soft: [...over, ...raised(base, head.counts)], hard: [...modeProblems(head.mode), ...under] });
  const gh = process.env.GITHUB_ACTIONS === 'true';
  for (const w of warnings) console.log(`${gh ? '::warning::' : 'warning: '}${w}`);
  for (const f of failures) console.log(`${gh ? '::error::' : 'error: '}${f}`);
  if (!warnings.length && !failures.length) console.log(`the script line counts hold (mode ${head.mode})`);
  process.exit(failures.length ? 1 : 0);
}
