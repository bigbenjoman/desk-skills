// The scripts most tickets edit only shrink: tests/fixtures/script_line_counts.json records each one's
// line count (newlines, as `wc -l` counts them) and a mode. A script longer than its count, or a pull
// request that raises a count above its base's, warns in mode `warn` and fails in mode `fail`. A script
// the base already has over its count only warns in either mode, unless the pull request adds lines to
// it: two pull requests can each pass and together take main over. A script more than SLACK lines under
// its count fails in either mode, so the drop is recorded and kept.
//
//   node tests/script_line_counts.mjs --base <ref>    the counts and lengths at <ref> against the working
//                                                     tree's, and each script's length against its count
//
// CI runs it for every pull request, against its base (HEAD^1 of the merge commit); tests/test_script_
// line_counts.mjs runs the length check as a suite, where over only warns. A counts file missing at the
// base, or a script it does not list, raises nothing. Exit 1 on a failure, 2 on a usage error, 0 otherwise.
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { baseArg, fileAtRef, problemLine } from './prose_baseline_guard.mjs';

export const COUNTS_PATH = 'tests/fixtures/script_line_counts.json';
export const SLACK = 100;
const MODES = ['warn', 'fail'];

export const lineCount = (text) => (text.match(/\n/g) || []).length;

// { mode, counts: { path: lines } } from the file's text; a mode outside MODES is a problem, not a default.
export const parseCounts = (text) => {
  const j = JSON.parse(text || '{}');
  return { mode: j.mode, counts: j.counts || {} };
};
export const modeProblems = (mode) => (MODES.includes(mode) ? [] : [`${COUNTS_PATH} mode is ${JSON.stringify(mode)}, not one of ${MODES.join(' or ')}`]);

const MODULE_HINT = 'new code goes in a module under desk/bin/pass/ or beside the script';

// Each script against its recorded count, given `lines` (path -> its line count, undefined for a missing
// file) and the same two at the base: { over, baseOver, under }, each a list of messages. Over is warned
// or failed by the mode; baseOver, a script the base had over its own count and the head adds no lines
// to, only ever warns; under always fails.
export function lengthProblems(counts, lines, base = { counts: {}, lines: {} }) {
  const over = [], baseOver = [], under = [];
  for (const [path, n] of Object.entries(counts)) {
    const got = lines[path];
    const was = base.lines[path] > base.counts[path] ? base.lines[path] : undefined;
    if (got === undefined) under.push(`${path} is recorded in ${COUNTS_PATH} but does not exist: take it off`);
    else if (got > n && was === undefined) over.push(`${path} is ${got} lines, over its recorded ${n}: ${MODULE_HINT}`);
    else if (got > n && got > was) over.push(`${path} grows from ${was} lines at the base to ${got}, and the base is already over its recorded ${n}: ${MODULE_HINT}`);
    else if (got > n) baseOver.push(`${path} is ${got} lines, over its recorded ${n}, but the base is already over at ${was} and this adds none`);
    else if (got < n - SLACK) under.push(`${path} is ${got} lines, more than ${SLACK} under its recorded ${n}: record ${got} in ${COUNTS_PATH}`);
  }
  return { over, baseOver, under };
}

// The counts the head raises above the base's, one message each.
export const raised = (base, head) => Object.entries(head).filter(([p, n]) => p in base && n > base[p])
  .map(([p, n]) => `${COUNTS_PATH} raises ${p} from ${base[p]} at the base to ${n}: leave the count, as ${MODULE_HINT}`);

// Warnings and failures by mode: in `warn`, over-length and raised counts are warnings.
export const sort = (mode, { soft, hard }) => (mode === 'fail' ? { warnings: [], failures: [...soft, ...hard] } : { warnings: soft, failures: hard });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ref = baseArg(process.argv.slice(2), 'script_line_counts.mjs');
  const base = parseCounts(fileAtRef(ref, COUNTS_PATH)).counts;
  const head = parseCounts(existsSync(COUNTS_PATH) ? readFileSync(COUNTS_PATH, 'utf8') : '');
  const lines = Object.fromEntries(Object.keys(head.counts).map((p) => [p, existsSync(p) ? lineCount(readFileSync(p, 'utf8')) : undefined]));
  const baseLines = Object.fromEntries(Object.keys(base).map((p) => [p, lineCount(fileAtRef(ref, p))]));
  const { over, baseOver, under } = lengthProblems(head.counts, lines, { counts: base, lines: baseLines });
  const { warnings, failures } = sort(head.mode, { soft: [...over, ...raised(base, head.counts)], hard: [...modeProblems(head.mode), ...under] });
  warnings.push(...baseOver);
  const gh = process.env.GITHUB_ACTIONS === 'true';
  for (const w of warnings) console.log(`${gh ? '::warning::' : 'warning: '}${w}`);
  for (const f of failures) console.log(gh ? problemLine(COUNTS_PATH, f) : `error: ${f}`);
  if (!warnings.length && !failures.length) console.log(`the script line counts hold (mode ${head.mode})`);
  process.exit(failures.length ? 1 : 0);
}
