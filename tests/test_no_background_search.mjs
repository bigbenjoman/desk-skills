// suite: no background search (desk's background PR lists never use a GitHub search)
// layer: L1
// covers: desk/bin/*.mjs desk/bin/*.sh desk/bin/pass/*.mjs
// DS-1332: `gh pr list --author` and `--search` are GitHub searches, which have a far tighter limit than
// ordinary reads. On 2026-12-02 and 2026-12-03 GitHub refused every search for over 40 minutes while
// ordinary reads still worked, and admits failed. A background path lists by state, base or head and
// filters the author or key itself. This test fails naming each `gh pr list` call under desk/bin that
// passes either flag, unless EXEMPT names it with why. Reads the files only.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Calls still searching, each named by its file, a piece of the call's own text and how many calls hold
// it, with why. Each is DS-1334's to convert. An entry matching more calls than its count, or fewer, fails:
// a new call copying an exempt one's text is named, and a converted call leaves here.
const EXEMPT = [
  { file: 'desk/bin/pass.mjs', has: "'--search', `${t.key} in:title`])", count: 1, why: 'a cloud ticket\'s PR by title: DS-1334' },
  { file: 'desk/bin/pass.mjs', has: "'--state', 'merged', '--search', `${t.key} in:title`", count: 1, why: 'a merged PR naming the key in its title: DS-1334' },
  { file: 'desk/bin/pass.mjs', has: "'--state', 'open', '--search', a.key", count: 1, why: 'the open PRs naming an admitted key: DS-1334' },
  { file: 'desk/bin/pass.mjs', has: "'--author', handle", count: 2, why: 'the ticketless PR lists: DS-1334' },
  { file: 'desk/bin/merge-driver.sh', has: '--author app/dependabot', count: 1, why: 'the Dependabot PR list: DS-1334' },
  { file: 'desk/bin/candidates.mjs', has: "'--search', key", count: 1, why: 'a spawn candidate\'s merged PRs: DS-1334' },
  { file: 'desk/bin/candidates.mjs', has: "'--search', `merged:>=", count: 1, why: 'the recently merged PRs\' files: DS-1334' },
  { file: 'desk/bin/linked-issues.mjs', has: "'--search', key", count: 1, why: 'merged PRs naming a key, for a linked issue: DS-1334' },
  { file: 'desk/bin/recoveries.mjs', has: "'--search', key", count: 1, why: 'a recovery\'s PRs by key: DS-1334' },
  { file: 'desk/bin/scope-precision.mjs', has: "'--search', `merged:>=", count: 1, why: 'the merged PRs scope precision measures: DS-1334' },
];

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

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
