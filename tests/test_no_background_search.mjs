// suite: no background search (desk's background PR lists never use a GitHub search)
// layer: L2
// covers: desk/bin/*.mjs desk/bin/*.sh desk/bin/pass/*.mjs
// DS-1332: `gh pr list --author` and `--search` are GitHub searches, which have a far tighter limit than
// ordinary reads. On 2026-12-02 and 2026-12-03 GitHub refused every search for over 40 minutes while
// ordinary reads still worked, and admits failed. A background path lists by state, base or head and
// filters the author or key itself. This test fails naming each `gh pr list` call under desk/bin that
// passes either flag, unless EXEMPT names it with why. DS-1334: it also runs the shared PR-list readers
// against a recorded list through a gh that refuses every search.
import { readFileSync, readdirSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Calls allowed to search, each named by its file, a piece of the call's own text and how many calls hold
// it, with why. DS-1334 converted the last of them, so it is empty and DS-1334 AC4 keeps it so. An entry
// matching more calls than its count, or fewer, fails: a new call copying an exempt one's text is named,
// and a converted call leaves here.
const EXEMPT = [];

const walk = (dir) => readdirSync(join(root, dir)).flatMap((f) => {
  const p = join(dir, f);
  if (statSync(join(root, p)).isDirectory()) return walk(p);
  return /\.(mjs|sh)$/.test(f) ? [p] : [];
});
const files = walk('desk/bin');

// Each `gh pr list` call in a file, as the text that holds its arguments: in JS the array from
// `['pr', 'list'` to its closing bracket; in shell the command line and its `\` continuations. A JS
// file whose call spreads arguments in from a wrapper (`...args`) has each line passing a quoted
// `--search` or `--author` outside a call counted as one too: the wrapper's caller supplies the flag.
function prListCalls(src, shell) {
  const out = [];
  if (shell) {
    const lines = src.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*#/.test(lines[i]) || !/\bgh pr list\b/.test(lines[i])) continue;
      let text = lines[i];
      while (/\\\s*$/.test(lines[i]) && i + 1 < lines.length) text += `\n${lines[++i]}`;
      out.push(text);
    }
    return out;
  }
  const re = /\[\s*['"]pr['"]\s*,\s*['"]list['"]/g;
  const spans = [];
  let m;
  while ((m = re.exec(src))) {
    let depth = 0, j = m.index;
    for (; j < src.length; j++) {
      if (src[j] === '[') depth++;
      else if (src[j] === ']' && --depth === 0) break;
    }
    spans.push([m.index, j]);
    out.push(src.slice(m.index, j + 1));
  }
  // A flag inside a call's own array is that call's, counted once above; only one outside every call
  // is passed in to a wrapper.
  if (out.some((c) => c.includes('...'))) {
    const flag = /['"`]--(search|author)['"`]/g;
    let at = 0;
    for (const line of src.split('\n')) {
      let f;
      flag.lastIndex = 0;
      while (!/^\s*\/\//.test(line) && (f = flag.exec(line))) {
        const i = at + f.index;
        if (!spans.some(([a, b]) => i > a && i < b)) { out.push(line); break; }
      }
      at += line.length + 1;
    }
  }
  return out;
}
const SEARCH = /(['"`\s])--(search|author)\b/;

const found = files.flatMap((f) => prListCalls(readFileSync(join(root, f), 'utf8'), f.endsWith('.sh'))
  .filter((c) => SEARCH.test(c)).map((c) => ({ file: f, call: c })));
const used = EXEMPT.map(() => 0);
const named = (file, call) => `${file}: ${call.split('\n')[0].trim().slice(0, 160)}`;
const bad = found.filter(({ file, call }) => {
  const e = EXEMPT.findIndex((x) => x.file === file && call.includes(x.has));
  if (e === -1) return true;
  // A call past its entry's count is a new one copying an exempt call's text: named like any other.
  return ++used[e] > EXEMPT[e].count;
}).map(({ file, call }) => named(file, call));

t(`the scripts under desk/bin are read (${files.length} files)`, files.length > 50, true);
t('DS-1332 AC4 no background gh pr list passes --author or --search unless EXEMPT names it', bad, []);
t('every EXEMPT entry still matches as many calls as it counts: a converted call leaves the list',
  EXEMPT.filter((x, i) => used[i] < x.count).map((x) => `${x.file}: ${x.has}`), []);
t('every EXEMPT entry says why and how many calls', EXEMPT.filter((x) => !String(x.why ?? '').trim() || !(x.count > 0)).length, 0);
t('DS-1334 AC4 no background gh pr list is exempt', EXEMPT.length, 0);

// AC1: a driver keeps the author's PRs from a list of every author's, and an open list at its limit fails.
const byAuthor = (login, limit, list) => spawnSync('bash', ['-c', '. "$1"; by_author "$2" "$3"', '_',
  join(root, 'desk/bin/merge-driver-lib.sh'), login, limit], { input: JSON.stringify(list), encoding: 'utf8' });
const some = [{ number: 1, author: { login: 'Me' } }, { number: 2, author: { login: 'other' } }, { number: 3 }];
t('DS-1332 AC1 by_author keeps the author\'s PRs, case aside', JSON.parse(byAuthor('me', '', some).stdout).map((p) => p.number), [1]);
t('DS-1332 AC1 by_author with no author keeps every PR', JSON.parse(byAuthor('', '', some).stdout).map((p) => p.number), [1, 2, 3]);
t('DS-1332 AC1 by_author fails on a list that reached its limit', byAuthor('me', '3', some).status !== 0, true);
t('DS-1332 AC1 by_author takes a list under its limit', byAuthor('me', '4', some).status, 0);

// The finder itself: it sees each form a call takes, and nothing else.
t('a JS call with --search is seen', prListCalls("gh(['pr', 'list', '--repo', r, '--search', key])", false).filter((c) => SEARCH.test(c)).length, 1);
t('a JS call spread across lines with --author is seen', prListCalls("x(['pr', 'list',\n  '--author', h,\n  '--json', 'n'])", false).filter((c) => SEARCH.test(c)).length, 1);
t('a shell call whose --author is on a continuation line is seen', prListCalls('raw=$(gh pr list --repo "$R" \\\n  --author "$A" --json n)', true).filter((c) => SEARCH.test(c)).length, 1);
t('a call listing by base and state is not', prListCalls("gh(['pr', 'list', '--state', 'open', '--base', b, '--json', 'author'])", false).filter((c) => SEARCH.test(c)).length, 0);
t('a shell comment naming --author is not a call', prListCalls('# gh pr list --author is a search', true).length, 0);
t('a flag passed in to a wrapper that spreads it into the call is seen',
  prListCalls("const read = (a) => gh(['pr', 'list', ...a]);\nread(['--search', key]);", false).filter((c) => SEARCH.test(c)).length, 1);
t('in a file with a wrapper, a call holding its own flag on one line is seen once',
  prListCalls("const read = (a) => gh(['pr', 'list', ...a]);\nconst r = gh('gh', ['pr', 'list', '--search', key]);", false).filter((c) => SEARCH.test(c)).length, 1);

// DS-1334 AC3: the shared PR-list readers, run against a recorded list through a gh that refuses every
// search, as GitHub did. Each prints the PRs in --state, only the --json fields asked for, up to --limit;
// with "full" set it answers with exactly --limit PRs, as a list GitHub cut short does.
const { prsNaming, ownOpenNaming } = await import('../desk/bin/recoveries.mjs');
const { mergedPrs } = await import('../desk/bin/scope-precision.mjs');
const { MERGED_WINDOW } = await import('../desk/bin/desk-q-eta.mjs');
const stubDir = scratch('nbs-gh-');
const RECORDED = join(stubDir, 'prs.json');
const LOG = join(stubDir, 'gh.log');
writeFileSync(join(stubDir, 'gh'), `#!${process.execPath}
const fs = require('fs');
const a = process.argv.slice(2);
const at = (f) => a[a.indexOf(f) + 1];
fs.appendFileSync(${JSON.stringify(LOG)}, a.join(' ') + '\\n');
if (a.includes('--search') || a.includes('--author')) { console.error('GraphQL: API rate limit exceeded for search'); process.exit(1); }
const rec = JSON.parse(fs.readFileSync(${JSON.stringify(RECORDED)}, 'utf8'));
let prs = rec.prs.filter((p) => p.state === at('--state'));
if (rec.full) prs = Array.from({ length: Number(at('--limit')) }, (_, i) => ({ ...prs[0], number: 1000 + i }));
console.log(JSON.stringify(prs.slice(0, Number(at('--limit'))).map((p) => Object.fromEntries(at('--json').split(',').map((k) => [k, p[k]])))));
`);
chmodSync(join(stubDir, 'gh'), 0o755);
process.env.PATH = `${stubDir}:${process.env.PATH}`;
const record = (prs, full = false) => { writeFileSync(RECORDED, JSON.stringify({ prs, full })); writeFileSync(LOG, ''); };
const calls = () => readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean);
const pr = (number, state, title, headRefName, more = {}) => ({ number, state, title, headRefName, isCrossRepository: false, mergedAt: '2026-12-01T10:00:00Z', files: [], ...more });
record([
  pr(11, 'open', 'fix(x): DS-50 the thing', 'fix/other'),
  pr(12, 'open', 'chore: tidy', 'fix/DS-50-more'),
  pr(13, 'open', 'fix: DS-500 not it', 'fix/DS-500'),
  pr(14, 'merged', 'fix: DS-50 shipped', 'fix/DS-50'),
]);
t('DS-1334 AC3 prsNaming matches an open list by head branch only, without inTitle',
  prsNaming('acme/widgets', 'open', 'DS-50', { fields: 'title' }).map((p) => p.number), [12]);
t('DS-1334 AC3 its open list is one read by state at 500, with no search',
  calls(), ['pr list --repo acme/widgets --state open --limit 500 --json number,headRefName,title']);
t('DS-1334 AC3 and by title too with inTitle, a longer key not matching',
  prsNaming('acme/widgets', 'open', 'DS-50', { fields: 'title', inTitle: true }).map((p) => p.number), [11, 12]);
record([pr(11, 'open', 'fix: DS-50', 'fix/DS-50')], true);
let threw = null;
try { prsNaming('acme/widgets', 'open', 'DS-50', { fields: 'title' }); } catch (e) { threw = e.message; }
t('DS-1334 AC3 an open list that fills its 500 throws, as it may be cut short', /500 or more open PRs/.test(String(threw)), true);
record([pr(14, 'merged', 'fix: DS-50 shipped', 'fix/DS-50'), pr(15, 'merged', 'chore', 'fix/DS-51')]);
t('DS-1334 AC3 a merged list matches locally', prsNaming('acme/widgets', 'merged', 'DS-50', { fields: 'title' }).map((p) => p.number), [14]);
t(`DS-1334 AC3 and reads the newest ${MERGED_WINDOW} merged PRs, with no search`,
  calls(), [`pr list --repo acme/widgets --state merged --limit ${MERGED_WINDOW} --json number,headRefName,title`]);
record([...Array.from({ length: 3 }, (_, i) => pr(20 + i, 'merged', 't', `fix/DS-${i}`))], true);
t('DS-1334 AC3 a merged list at its window does not throw: it is the newest window', prsNaming('acme/widgets', 'merged', 'DS-0', { fields: 'title' }).length, MERGED_WINDOW);
record([
  pr(30, 'merged', 'fix: DS-7', 'fix/DS-7', { mergedAt: '2026-11-20T00:00:00Z', files: [{ path: 'a.mjs' }] }),
  pr(31, 'merged', 'fix: DS-8', 'fix/DS-8', { mergedAt: '2026-11-01T00:00:00Z', files: [{ path: 'b.mjs' }] }),
  pr(32, 'open', 'fix: DS-9', 'fix/DS-9', { mergedAt: null }),
]);
t('DS-1334 AC3 scope precision\'s mergedPrs keeps the recorded merged PRs since the date, with their files',
  mergedPrs('acme/widgets', '2026-11-15'), [{ number: 30, headRefName: 'fix/DS-7', files: ['a.mjs'] }]);
t(`DS-1334 AC3 and reads them as one merged list at ${MERGED_WINDOW}, with no search`,
  calls(), [`pr list --repo acme/widgets --state merged --limit ${MERGED_WINDOW} --json number,headRefName,files,mergedAt`]);

// DS-1334 AC5: a handoff's unrecorded PR is matched in the pass's one open-PR list, never a list of its own.
const open = [
  { number: 40, title: 'fix: DS-60 a', headRefName: 'feat/DS-60-a' },
  { number: 41, title: 'chore: tidy', headRefName: 'fix/other' },
];
t('DS-1334 AC5 ownOpenNaming finds the one open PR naming the key at the branch', ownOpenNaming(open, 'DS-60', 'feat/DS-60-a'), 40);
t('DS-1334 AC5 not one at another branch', ownOpenNaming(open, 'DS-60', 'feat/DS-60-b'), null);
t('DS-1334 AC5 not a fork\'s', ownOpenNaming([{ ...open[0], isCrossRepository: true }], 'DS-60', 'feat/DS-60-a'), null);
t('DS-1334 AC5 not where two PRs name the key', ownOpenNaming([...open, { number: 42, title: 'DS-60 too', headRefName: 'x' }], 'DS-60', 'feat/DS-60-a'), null);
const passSrc = readFileSync(join(root, 'desk/bin/pass.mjs'), 'utf8');
const handoffPrBody = passSrc.slice(passSrc.indexOf('function handoffPr('), passSrc.indexOf('\n}\n', passSrc.indexOf('function handoffPr(')));
// The shared list is pass/pr-lists.mjs's (DS-1658), read live where its kept copy finds no PR (openConfirmed).
t('DS-1334 AC5 pass.mjs handoffPr reads the shared open-PR list, not openPrOf or prsNaming',
  [handoffPrBody.includes('prListsNow().openConfirmed('), /openPrOf|prsNaming/.test(handoffPrBody)], [true, false]);
const { OPEN_FIELDS } = await import('../desk/bin/pass/pr-lists.mjs');
t('DS-1334 AC5 and the shared list carries isCrossRepository for its fork check', OPEN_FIELDS.split(',').includes('isCrossRepository'), true);

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
