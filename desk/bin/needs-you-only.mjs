// needs-you.mjs list's --mirror and --item, and the reads a list of one item's key makes.
//
//   --mirror reads GitHub only from the GitHub mirror (needs-you-mirror.mjs), whatever the machine
//   profile's github-mirror-reads row says, and runs no gh: a fact the mirror does not hold is left
//   unread. It settles nothing. The desk app's Inbox lists with it.
//   --item <KEY> lists only the items keyed KEY, reading GitHub for no other ticket: the desk app's check
//   of one item before it records an answer to it.
import { mirrorReads } from './needs-you-mirror.mjs';

const SWITCHES = ['--json', '--no-settle', '--live', '--mirror', '--item'];

// `cmd` and its arguments `rest` as list reads them: { mirror, only, words, how, error }. `words` are the
// arguments that are no switch; `how` is listItems' arguments, given the run's `reads` (undefined for
// the default) and `fallback`, the reads a --mirror list starts from where none are given; `error` is
// the usage error to print, else null.
export function listFlags(cmd, rest, reads, fallback) {
  const list = cmd === 'list';
  const mirror = list && rest.includes('--mirror');
  const itemAt = list ? rest.indexOf('--item') : -1;
  const only = itemAt >= 0 ? rest[itemAt + 1] ?? '' : null;
  const words = rest.filter((a, i) => !SWITCHES.includes(a) && !(itemAt >= 0 && i === itemAt + 1));
  const error = list && mirror && rest.includes('--live') ? '--mirror and --live read GitHub two ways: give one\n'
    : list && only !== null && (!only || only.startsWith('--')) ? '--item takes an item key\n' : null;
  const read = mirror ? mirrorReads(reads ?? fallback) : reads;
  const how = { word: words[0] ?? null, settle: !mirror && !rest.includes('--no-settle'),
    ...(read === undefined ? {} : { reads: read }), ...(only ? { only } : {}) };
  return { mirror, only, words, how, error };
}

// Runs `main(opts)`, a run of the command line `argv`: for list --asks, which it takes out of `argv`, with
// `asksOf` for listItems (ask-groups.mjs inboxAsks), giving null where the asks cannot be grouped.
export function withAsks(argv, main) {
  const at = argv[0] === 'list' ? argv.indexOf('--asks') : -1;
  if (at < 0) { main(); return; }
  argv.splice(at, 1);
  // Not awaited: ask-groups.mjs imports needs-you.mjs, so it loads only once that module, the caller, has finished.
  import('./ask-groups.mjs').then(({ inboxAsks }) => main({ asksOf: (items, when) => {
    try { return inboxAsks(items, when); } catch (e) { console.error(`needs-you: the asks could not be grouped: ${e.message}`); return null; }
  } }));
}

// `ask`'s flags after the repo and text: { until, options, recommend, applyBy, neverDefault, blocked, why,
// recommendation, ifSilent, reversible }, or null where one is unknown or has no value.
export function askFlags(args) {
  const f = { until: [], options: [], recommend: null, applyBy: null, neverDefault: null, blocked: null, why: null, recommendation: null, ifSilent: null, reversible: false };
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === '--reversible') { f.reversible = true; i--; continue; }
    const [k, v] = [args[i], args[i + 1]];
    if (v == null) return null;
    if (k === '--blocked') f.blocked = v;
    else if (k === '--why') f.why = v;
    else if (k === '--recommendation') f.recommendation = v;
    else if (k === '--if-silent') f.ifSilent = v;
    else if (k === '--until') f.until = v.split(',').map((x) => x.trim()).filter(Boolean);
    else if (k === '--options') f.options = v.split('|').map((x) => x.trim()).filter(Boolean);
    else if (k === '--recommend') f.recommend = v.trim();
    else if (k === '--apply-by') f.applyBy = v.trim();
    else if (k === '--never-default') f.neverDefault = v;
    else return null;
  }
  return f;
}

// `claimed`'s arguments `rest`, `[<repo>] [--by <session>]`, as { word, by }, or null where they are not those.
export function claimedArgs(rest) {
  const at = rest.indexOf('--by'), by = at >= 0 ? rest[at + 1] : null;
  const words = at >= 0 ? rest.filter((a, i) => i !== at && i !== at + 1) : rest;
  return (at >= 0 && !by) || words.length > 1 || [by, ...words].some((a) => a?.startsWith('--')) ? null : { word: words[0] ?? null, by };
}

// collect's repo-level reads for the item keyed `key`: each read in `owns` (read name -> whether a key is
// that read's item) only where `key` is its item's, so list --item and record find the item as list
// does, reading nothing else.
export const keyReads = (key, reads, owns) => Object.fromEntries(Object.entries(owns)
  .map(([name, mine]) => [name, mine(key) ? reads?.[name] ?? null : null]));

// collect's arguments for the items keyed `only`: `rows`, the ticket rows of that key alone, so no other
// ticket's PR is read (none where `repoLevel`, the key being a repo-level item's), and its repo-level
// read (keyReads). collect then reads a follow item's steps only for a follow key.
export const onlyArgs = (only, reads, repoLevel, owns) => ({ only, rows: repoLevel ? null : only, ...keyReads(only, reads, owns) });
