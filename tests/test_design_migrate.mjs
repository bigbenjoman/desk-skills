// suite: desk-design migrate (tracked design folders onto refs/desk/designs)
// layer: L2
// design-migrate.mjs against a local bare remote: folders tracked on the default branch, a batch base,
// docs/design-* and desk-shots/* branches are published to their refs or retired, checked, and deleted
// by one PR per branch. Jira, GitHub and the render check are stand-ins; the offline render check
// runs in a real browser where desk's Playwright is installed. Scratch git repos only.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { migrate, openDeletePr, classify,ticketState, foldersOn, mergedReader, readerOf, MERGED_LIMIT, RETIRE_DAYS, BODY_LIMIT, exitOf } from '../desk/bin/design-migrate.mjs';
import { checkCopy, collect, designsOnRefs, snapshotReader } from '../desk/bin/desk-design.mjs';
import { findPlaywright, importPlaywright } from '../desk/bin/find-playwright.mjs';
import { scratch } from './scratch.mjs';

Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const T = scratch('desk-design-migrate-');
const put = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); };
const git = (r, ...a) => execFileSync('git', ['-C', r, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const DIR = 'docs/design';
const NOW = Date.parse('2026-12-09T00:00:00Z');
const ago = (days) => new Date(NOW - days * 86_400_000).toISOString();
const src = (url, version, keys) => JSON.stringify({ url, version, dir: 'x', tickets: keys.map((key) => ({ key, boards: [] })) });
const folder = (r, name, { url = `https://claude.ai/design/p/${name}`, version = '1', keys = [], source = true, extra = {} } = {}) => {
  if (source) put(join(r, DIR, name, 'source.json'), src(url, version, keys));
  put(join(r, DIR, name, 'board.html'), `<p>${name} v${version}</p>`);
  for (const [f, s] of Object.entries(extra)) put(join(r, DIR, name, f), s);
};

// origin, with a hook that refuses the PUSHNO design ref.
const origin = join(T, 'origin.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
put(join(origin, 'hooks/pre-receive'), '#!/bin/sh\nwhile read old new ref; do case "$ref" in refs/desk/designs/PUSHNO) echo "refused by policy" >&2; exit 1 ;; esac; done\n');
chmodSync(join(origin, 'hooks/pre-receive'), 0o755);
const A = join(T, 'a');
execFileSync('git', ['clone', '-q', origin, A], { stdio: 'ignore' });
put(join(A, 'README.md'), 'x\n');
put(join(A, '.gitignore'), 'node_modules/');
folder(A, 'OPEN1', { keys: ['DS-1'], extra: { 'screens/shot.png': 'PNG', 'notes.md': 'kept' } });
folder(A, 'OLD', { keys: ['DS-2'] });
folder(A, 'DS-9', { keys: ['DS-2'] });
folder(A, 'RECENT', { keys: ['DS-3'] });
folder(A, 'NOSRC', { source: false });
folder(A, 'EMPTY', { keys: [] });
folder(A, 'UNK', { keys: ['DS-4'] });
folder(A, 'SHARED', { keys: ['DS-2', 'DS-1'] });
folder(A, 'PUSHNO', { keys: ['DS-1'] });
folder(A, 'RENDERBAD', { keys: ['DS-1'] });
git(A, 'add', '-A'); git(A, 'commit', '-q', '-m', 'designs'); git(A, 'push', '-q', 'origin', 'main');
const branch = (name, fn, from = 'main') => { git(A, 'checkout', '-q', '-B', name, `origin/${from}`); fn(); git(A, 'add', '-A'); git(A, 'commit', '-q', '--allow-empty', '-m', name); git(A, 'push', '-q', '-f', 'origin', name); git(A, 'checkout', '-q', 'main'); };
branch('docs/design-OPEN1', () => folder(A, 'OPEN1', { keys: ['DS-1'], version: '2', extra: { 'screens/shot.png': 'PNG', 'notes.md': 'kept' } }));
branch('docs/design-STALE', () => {});
branch('docs/design-NOPUSH', () => folder(A, 'PUSHNO', { keys: ['DS-1'], version: '2' }));
branch('desk-shots/DS-1', () => put(join(A, 'shots.txt'), 'x'));
branch('feat/E', () => folder(A, 'BASEONLY', { keys: ['DS-5'] }));
t('foldersOn lists the folders under the design directory', foldersOn(A, 'origin/main', DIR).map((f) => f.name).join(' '), 'DS-9 EMPTY NOSRC OLD OPEN1 PUSHNO RECENT RENDERBAD SHARED UNK');

const STATES = { 'DS-1': { state: 'open', why: 'DS-1 is In Progress' }, 'DS-2': { state: 'finished', at: ago(30) }, 'DS-3': { state: 'finished', at: ago(3) }, 'DS-4': { state: 'unknown', why: 'Jira could not return DS-4' }, 'DS-5': { state: 'open' } };
const ticket = (k) => STATES[k] ?? { state: 'unknown' };
const fakeGh = (open) => {
  const calls = [];
  return { calls, openPrs: () => open, create: (o) => { calls.push(['create', o]); return 100 + calls.length; }, edit: (n, o) => calls.push(['edit', n, o]), close: (n, c) => calls.push(['close', n, c]) };
};
const checked = [];
const check = (at) => { checked.push(at.split('/').pop()); return at.endsWith('RENDERBAD') ? { ok: false, why: 'missing styles/app.css (from board.html)' } : { ok: true }; };
const run = (o = {}) => migrate({ root: A, dir: DIR, defaultBranch: 'main', bases: ['feat/E'], visibility: 'private', ticket, check, gh: fakeGh([]), release: 'abc1234', now: NOW, ...o });
const refs = (r = A) => git(r, 'ls-remote', 'origin', 'refs/desk/designs/*').split('\n').filter(Boolean).map((l) => l.split('\t')[1].slice('refs/desk/designs/'.length)).sort().join(' ');
const has = (r, s) => r.lines.some((l) => l.includes(s));

// AC9: unreadable visibility changes nothing.
const blind = await run({ visibility: null, gh: fakeGh([]) });
t('AC9 unreadable visibility: nothing published, no PR, says why', `${blind.state} ${refs()}|${blind.prs.length} ${has(blind, 'could not read whether the repo is public or private')}`, 'visibility |0 true');

const gh1 = fakeGh([{ number: 11, headRefName: 'docs/design-OPEN1', baseRefName: 'main' }]);
const r1 = await run({ gh: gh1 });
// Every branch here forks from main, so each carries main's folders too.
t('AC1: each folder is listed with the branches it came from', has(r1, 'folder: docs/design/OPEN1/ from main, feat/E, docs/design-NOPUSH, docs/design-OPEN1, docs/design-STALE, desk-shots/DS-1: publish'), true);
t('AC1: a folder only a batch base holds is listed from it', has(r1, 'folder: docs/design/BASEONLY/ from feat/E: publish'), true);
t('AC1/AC4: open, recent, unrecorded and unread folders are published; the refused push is not', refs(), 'BASEONLY EMPTY NOSRC OPEN1 RECENT RENDERBAD SHARED UNK');
t('AC3: a folder whose tickets finished over 14 days ago is retired with no ref, the folder name aside', `${r1.retired.join(' ')} ${has(r1, 'folder: docs/design/DS-9/ from main, feat/E, docs/design-NOPUSH, docs/design-OPEN1, docs/design-STALE, desk-shots/DS-1: retire')}`, 'DS-9 OLD true');
t('AC4: no source.json, an empty tickets list and an unread ticket each publish', ['NOSRC', 'EMPTY', 'UNK'].every((n) => r1.published.includes(n)), true);
t('a folder shared by a finished and an open ticket is published', r1.published.includes('SHARED'), true);
const tip = git(A, 'ls-remote', 'origin', 'refs/desk/designs/OPEN1').split('\t')[0];
git(A, 'fetch', '-q', 'origin', '+refs/desk/designs/*:refs/desk/designs/*');
t('AC2: the branch\'s newer copy is the ref\'s newest commit, after the default branch\'s', `${JSON.parse(git(A, 'show', `${tip}:source.json`)).version} ${JSON.parse(git(A, 'show', `${tip}^:source.json`)).version}`, '2 1');
t('AC5: a dropped render is printed', has(r1, 'dropped: docs/design/OPEN1/screens/shot.png'), true);
t('AC5: the ref keeps every non-render file', `${git(A, 'ls-tree', '-r', '--name-only', tip).split('\n').join(' ')}`, 'board.html notes.md source.json');
t('AC6: the published copy is checked, and a failed render keeps the folder tracked naming the file', `${checked.includes('RENDERBAD')} ${has(r1, 'kept: docs/design/RENDERBAD/ stays tracked: the published copy at')} ${has(r1, 'missing styles/app.css')}`, 'true true true');
t('AC7: a refused push keeps the folder tracked and says why', `${r1.kept.find((k) => k.name === 'PUSHNO')?.why.startsWith('could not push refs/desk/designs/PUSHNO')} ${has(r1, 'refused by policy')}`, 'true true');
const mainPr = gh1.calls.find((c) => c[0] === 'create' && c[1].base === 'main')?.[1];
const want = 'DS-9 EMPTY NOSRC OLD OPEN1 RECENT SHARED UNK';
t('AC10: one PR deletes exactly the confirmed and retired folders', r1.prs.find((p) => p.base === 'main')?.deleted.join(' '), want);
git(A, 'fetch', '-q', 'origin');
const migrated = git(A, 'ls-tree', '--name-only', `origin/${mainPr.head}:${DIR}`).split('\n').join(' ');
t('AC10: the PR branch keeps the folders left tracked, not the directory as a whole', migrated, 'PUSHNO RENDERBAD');
t('AC10: the PR adds the design directory to .gitignore, after what was there', JSON.stringify(git(A, 'show', `origin/${mainPr.head}:.gitignore`)), JSON.stringify('node_modules/\n/docs/design/'));
t('AC10: the PR body lists each deleted path and each folder left tracked', ['`docs/design/OPEN1/`: on `refs/desk/designs/OPEN1`', '`docs/design/OLD/`: every ticket', '## Left tracked', '`docs/design/PUSHNO/`: could not push'].every((s) => mainPr.body.includes(s)), true);
t('AC11: the batch base gets its own delete PR', JSON.stringify(r1.prs.find((p) => p.base === 'feat/E')?.deleted), '["BASEONLY","DS-9","EMPTY","NOSRC","OLD","OPEN1","RECENT","SHARED","UNK"]');
t('AC12: the open docs/design PR is closed naming the ref', `${gh1.calls.filter((c) => c[0] === 'close').map((c) => c[1]).join(' ')} ${gh1.calls.find((c) => c[0] === 'close')?.[2].includes('refs/desk/designs/OPEN1')}`, '11 true');
t('AC13: branches with every design on a ref or the default branch are listed for deletion', r1.branches.delete.join(' '), 'docs/design-OPEN1 docs/design-STALE desk-shots/DS-1');
t('AC13: a branch holding an unpublished design is listed to keep', `${r1.branches.hold.join(' ')} ${has(r1, 'branch: docs/design-NOPUSH holds an unpublished design (docs/design/PUSHNO/)')}`, 'docs/design-NOPUSH true');
t('AC16: the PR body names the first release that reads design refs and asks for /desk-update', mainPr.body.includes('`abc1234`') && mainPr.body.includes('runs `/desk-update` before this merges'), true);
t('AC17: the summary recommends a blobless clone', has(r1, 'git clone --filter=blob:none'), true);

// AC14/AC15: a re-run, the delete PRs already open, updates them and publishes nothing.
const gh2 = fakeGh([{ number: 101, headRefName: 'desk-design-migrate/main', baseRefName: 'main' }, { number: 102, headRefName: 'desk-design-migrate/feat/E', baseRefName: 'feat/E' }]);
const before = git(A, 'ls-remote', 'origin', 'refs/desk/designs/*');
const r2 = await run({ gh: gh2 });
t('AC15: a re-run publishes nothing', `${r2.published.length} ${git(A, 'ls-remote', 'origin', 'refs/desk/designs/*') === before}`, '0 true');
t('AC14: a re-run updates the open PRs and opens none', gh2.calls.map((c) => `${c[0]}:${c[0] === 'edit' ? c[1] : c[1].base ?? c[1]}`).join(' '), 'edit:101 edit:102');

// AC8: a public repo is migrated as a private one is.
const pOrigin = join(T, 'public.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', pOrigin]);
const P = join(T, 'p');
execFileSync('git', ['clone', '-q', pOrigin, P], { stdio: 'ignore' });
folder(P, 'PUB', { keys: ['DS-1'] });
git(P, 'add', '-A'); git(P, 'commit', '-q', '-m', 'd'); git(P, 'push', '-q', 'origin', 'main');
const ghP = fakeGh([]);
const rp = await migrate({ root: P, dir: DIR, defaultBranch: 'main', visibility: 'public', ticket, check: () => ({ ok: true }), gh: ghP, now: NOW });
t('AC8: a public repo publishes, confirms and deletes as a private one', `${refs(P)} ${rp.prs.map((p) => p.deleted.join(',')).join(' ')}`, 'PUB PUB');
t('AC16: with no release reading design refs the body says it cannot merge yet', ghP.calls[0][1].body.includes('No desk release reads design refs yet'), true);

// origin unreachable: nothing changes.
git(P, 'remote', 'set-url', 'origin', join(T, 'gone.git'));
const off = await migrate({ root: P, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: () => ({ ok: true }), gh: fakeGh([]), now: NOW });
t('AC7: origin unreachable migrates nothing and says why', `${off.state} ${has(off, 'could not reach origin')}`, 'offline true');

// classify on its own.
const fin = () => ({ state: 'finished', at: ago(30) });
t('classify: a ticket finished exactly RETIRE_DAYS ago retires', classify([{ tickets: [{ key: 'X-1' }] }], () => ({ state: 'finished', at: ago(RETIRE_DAYS) }), NOW).action, 'retire');
t('AC4: a copy with no source.json beside one whose tickets finished publishes', `${classify([{ tickets: [{ key: 'X-1' }] }, null], fin, NOW).action} ${classify([{ tickets: [{ key: 'X-1' }] }, null], fin, NOW).why}`, 'publish a copy of it has no source.json');
t('AC4: a copy listing no tickets beside one whose tickets finished publishes', classify([{ tickets: [{ key: 'X-1' }] }, { tickets: [] }], fin, NOW).action, 'publish');

// Copies that share a tree, a copy passed over for a newer one, a retired folder on a docs branch, a
// docs PR with nothing of its own, and a re-run with nothing left to delete.
const qOrigin = join(T, 'q.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', qOrigin]);
const Q = join(T, 'q');
execFileSync('git', ['clone', '-q', qOrigin, Q], { stdio: 'ignore' });
put(join(Q, 'README.md'), 'x\n');
folder(Q, 'SAME', { keys: ['DS-1'] });
folder(Q, 'AGED', { keys: ['DS-1'], version: '1' });
git(Q, 'add', '-A'); git(Q, 'commit', '-q', '-m', 'd'); git(Q, 'push', '-q', 'origin', 'main');
const qBranch = (name, fn, from = 'main') => { git(Q, 'checkout', '-q', '-B', name, `origin/${from}`); fn(); git(Q, 'add', '-A'); git(Q, 'commit', '-q', '--allow-empty', '-m', name); git(Q, 'push', '-q', '-f', 'origin', name); git(Q, 'checkout', '-q', 'main'); };
// A base carrying a folder main lacks, and two docs branches off it with that same copy.
qBranch('feat/B', () => { folder(Q, 'BONLY', { keys: ['DS-1'] }); folder(Q, 'GONE', { keys: ['DS-2'] }); });
qBranch('docs/design-B1', () => {}, 'feat/B');
qBranch('docs/design-B2', () => {}, 'feat/B');
// AGED's ref already holds a newer version than main's copy.
qBranch('docs/design-AGED', () => folder(Q, 'AGED', { keys: ['DS-1'], version: '3' }));
// A docs branch whose copy of SAME has no source.json: it sorts level with main's and would land last.
qBranch('docs/design-UNREC', () => { git(Q, 'rm', '-q', `${DIR}/SAME/source.json`); put(join(Q, DIR, 'SAME', 'board.html'), '<p>changed</p>'); });
const ghQ = fakeGh([{ number: 21, headRefName: 'docs/design-B1', baseRefName: 'feat/B' }, { number: 22, headRefName: 'docs/design-SAMEONLY', baseRefName: 'main' }]);
qBranch('docs/design-SAMEONLY', () => {});
const qrun = (o) => migrate({ root: Q, dir: DIR, defaultBranch: 'main', bases: ['feat/B'], visibility: 'private', ticket, check: () => ({ ok: true }), now: NOW, release: 'abc1234', ...o });
const rq = await qrun({ gh: ghQ });
t('C8: two docs branches sharing a base\'s copy of a folder main lacks both read as on the ref', rq.branches.delete.filter((b) => b.startsWith('docs/design-B')).join(' '), 'docs/design-B1 docs/design-B2');
t('C8: the open PR of the other is closed naming the ref', ghQ.calls.some((c) => c[0] === 'close' && c[1] === 21 && c[2].includes('refs/desk/designs/BONLY')), true);
t('AC3: a retired folder on a docs branch does not hold the branch', rq.branches.hold.join(' '), '');
t('AC12: a docs PR whose folders all equal the default branch\'s, published, is closed', ghQ.calls.some((c) => c[0] === 'close' && c[1] === 22), true);
const sameTip = git(Q, 'rev-parse', 'refs/desk/designs/SAME');
t('a copy with no source.json stays in the ref\'s history, the recorded version its tip', `${JSON.parse(git(Q, 'show', `${sameTip}:source.json`)).url} ${git(Q, 'log', '--format=%T', sameTip).split('\n').includes(git(Q, 'rev-parse', `origin/docs/design-UNREC:${DIR}/SAME`))} ${rq.branches.delete.includes('docs/design-UNREC')}`, 'https://claude.ai/design/p/SAME true true');
t('AC2: a branch copy with no source.json is the ref\'s newest, with the recorded source.json added', `${git(Q, 'show', `${sameTip}:board.html`)} ${git(Q, 'rev-parse', `${sameTip}:source.json`) === git(Q, 'rev-parse', `origin/main:${DIR}/SAME/source.json`)}`, '<p>changed</p> true');
const onRefs = (n) => designsOnRefs(Q, DIR, { any: true }).find((d) => d.name === n);
t('a ref holding a copy with no source.json reads as unrecorded, keeping its tickets; one without does not', `${onRefs('SAME')?.unrecorded} ${onRefs('SAME')?.tickets.join()} ${onRefs('AGED')?.unrecorded}`, 'true DS-1 false');
// A later version saved on top keeps the history, so the ref still reads as unrecorded.
git(Q, 'update-ref', 'refs/desk/designs/SAME', git(Q, 'commit-tree', git(Q, 'rev-parse', `${sameTip}^{tree}`), '-p', sameTip, '-m', 'design: SAME, version 2'));
t('a version saved on top of an unrecorded copy still reads as unrecorded', onRefs('SAME')?.unrecorded, true);
t('C1: a base copy on the ref is deleted from that base', rq.prs.find((p) => p.base === 'feat/B')?.deleted.join(' '), 'AGED BONLY GONE SAME');
// A ref already newer than the default branch's copy.
const R = join(T, 'r.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', R]);
const W = join(T, 'w');
execFileSync('git', ['clone', '-q', R, W], { stdio: 'ignore' });
folder(W, 'NEWER', { keys: ['DS-1'], version: '5' });
git(W, 'add', '-A'); git(W, 'commit', '-q', '-m', 'v5');
const v5 = git(W, 'rev-parse', 'HEAD:docs/design/NEWER');
git(W, 'push', '-q', 'origin', `${git(W, 'commit-tree', v5, '-m', 'v5')}:refs/desk/designs/NEWER`);
git(W, 'rm', '-rq', 'docs'); folder(W, 'NEWER', { keys: ['DS-1'], version: '2' });
git(W, 'add', '-A'); git(W, 'commit', '-q', '-m', 'v2'); git(W, 'push', '-q', 'origin', 'HEAD:main');
const ghW = fakeGh([]);
const rw = await migrate({ root: W, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: () => ({ ok: true }), gh: ghW, now: NOW });
t('C1: a default-branch copy older than the ref\'s newest is left tracked, with the reason', `${rw.prs.length} ${has(rw, 'kept: docs/design/NEWER/ stays tracked on main: main\'s copy is not on refs/desk/designs/NEWER')}`, '0 true');
// C4: a re-run with nothing safe to delete closes the delete PR an earlier run opened.
const ghW2 = fakeGh([{ number: 31, headRefName: 'desk-design-migrate/main', baseRefName: 'main' }]);
await migrate({ root: W, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: () => ({ ok: true }), gh: ghW2, now: NOW });
t('C4: a re-run with nothing to delete closes the earlier delete PR, saying why', `${ghW2.calls.map((c) => `${c[0]}:${c[1]}`).join(' ')} ${ghW2.calls[0]?.[2]?.includes('nothing main tracks that is safe to delete')}`, 'close:31 true');

// A folder code on the branch reads stays tracked there, naming the file and line; one named only in a
// comment or a prose file is deleted.
{
  const kOrigin = join(T, 'k.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', kOrigin]);
  const K = join(T, 'k');
  execFileSync('git', ['clone', '-q', kOrigin, K], { stdio: 'ignore' });
  for (const n of ['READ', 'CONST', 'NOTED', 'LATE']) folder(K, n, { keys: ['DS-1'] });
  put(join(K, 'src/__tests__/cards.test.ts'), "import { readFileSync } from 'node:fs';\n\nconst html = readFileSync( /* fixture */ 'docs/design/READ/board.html', 'utf8');\n");
  put(join(K, 'scripts/boards.mjs'), "/* boards */ export const BOARDS = ['assets/*', 'docs/design/CONST/project', 'src/**/*.png'];\n");
  put(join(K, 'scripts/check.mjs'), "import { BOARDS_DIR } from './boards.mjs';\n");
  put(join(K, 'scripts/notes.mjs'), "// drawn from docs/design/NOTED/board.html\nconst x = 1; // see docs/design/NOTED/\nconst y = /* docs/design/NOTED/ */ 2;\n");
  put(join(K, '.github/workflows/ci.yml'), "jobs:\n  # docs/design/NOTED/ is a design\n  a: { runs-on: x }\n");
  put(join(K, 'README.md'), 'See `docs/design/NOTED/` and docs/design/READ/.\n');
  put(join(K, 'scripts/similar.mjs'), "const a = 'docs/design/LATE2/x'; const b = 'mydocs/design/LATE/x';\n");
  git(K, 'add', '-A'); git(K, 'commit', '-q', '-m', 'd'); git(K, 'push', '-q', 'origin', 'main');
  const krun = (gh) => migrate({ root: K, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: () => ({ ok: true }), gh, now: NOW });
  t('readerOf: a test reading a design file names its file and line', JSON.stringify(readerOf(K, 'origin/main', DIR, 'READ')), '{"file":"src/__tests__/cards.test.ts","line":3}');
  t('readerOf: a comment, a workflow comment and a README naming a folder do not read it', readerOf(K, 'origin/main', DIR, 'NOTED'), null);
  t('readerOf: a longer folder name or another directory ending the same does not count', readerOf(K, 'origin/main', DIR, 'LATE'), null);
  const withConfig = (key, value, fn) => {
    Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: key, GIT_CONFIG_VALUE_0: value });
    try { return fn(); } finally { for (const k of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) delete process.env[k]; }
  };
  t('readerOf: color.grep=always in the user\'s config does not garble the file and line', JSON.stringify(withConfig('color.grep', 'always', () => readerOf(K, 'origin/main', DIR, 'READ'))), '{"file":"src/__tests__/cards.test.ts","line":3}');
  t('readerOf: a search git cannot run counts as a reader, naming the error', typeof withConfig('grep.patternType', 'bogus', () => readerOf(K, 'origin/main', DIR, 'READ'))?.error, 'string');
  const ghK = fakeGh([]);
  const rk = await krun(ghK);
  const kPr = ghK.calls.find((c) => c[0] === 'create')?.[1];
  t('AC1/AC2/AC3: the delete PR keeps the folders code reads and deletes the one only comments and prose name', rk.prs[0]?.deleted.join(' '), 'LATE NOTED');
  t('AC1: the PR lists a read folder under Left tracked, naming the file and line', kPr?.body.includes('## Left tracked\n- `docs/design/CONST/`: `scripts/boards.mjs:1` on main reads it') && kPr?.body.includes('- `docs/design/READ/`: `src/__tests__/cards.test.ts:3` on main reads it'), true);
  t('AC2: a folder a script constant names stays tracked on that branch, with the reason', `${rk.held.map((h) => `${h.name}@${h.branch}`).join(' ')} ${has(rk, 'kept: docs/design/CONST/ stays tracked on main: `scripts/boards.mjs:1` on main reads it')}`, 'CONST@main READ@main true');
  git(K, 'fetch', '-q', 'origin');
  t('AC1: the delete branch still tracks the read folders', git(K, 'ls-tree', '--name-only', `origin/${kPr.head}:${DIR}`).split('\n').join(' '), 'CONST READ');
  // AC4: code that reads a folder an open delete PR deletes lands; the re-run takes it out of that PR.
  put(join(K, 'scripts/late.mjs'), "const late = new URL('../docs/design/LATE/board.html', import.meta.url);\n");
  git(K, 'add', '-A'); git(K, 'commit', '-q', '-m', 'reads LATE'); git(K, 'push', '-q', 'origin', 'main');
  const ghK2 = fakeGh([{ number: 41, headRefName: kPr.head, baseRefName: 'main' }]);
  const rk2 = await krun(ghK2);
  git(K, 'fetch', '-q', 'origin');
  t('AC4: a re-run updates the open delete PR so a folder code now reads is no longer deleted', `${ghK2.calls.map((c) => `${c[0]}:${c[1]}`).join(' ')} ${rk2.prs[0]?.deleted.join(' ')} ${git(K, 'ls-tree', '--name-only', `origin/${kPr.head}:${DIR}`).split('\n').join(' ')} ${ghK2.calls[0]?.[2]?.body.includes('`docs/design/LATE/`: `scripts/late.mjs:1` on main reads it')}`, 'edit:41 NOTED CONST LATE READ true');
}

// A folder named so desk cannot fetch it back is left tracked, unpublished.
const uOrigin = join(T, 'u.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', uOrigin]);
const U = join(T, 'u');
execFileSync('git', ['clone', '-q', uOrigin, U], { stdio: 'ignore' });
folder(U, 'legacy+design', { keys: ['DS-1'] });
folder(U, 'FINE', { keys: ['DS-1'] });
git(U, 'add', '-A'); git(U, 'commit', '-q', '-m', 'd'); git(U, 'push', '-q', 'origin', 'main');
const ru = await migrate({ root: U, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: () => ({ ok: true }), gh: fakeGh([]), now: NOW });
t('a folder whose name desk cannot fetch by is not published and stays tracked, saying why', `${refs(U)} ${ru.prs.map((p) => p.deleted.join(',')).join(' ')} ${has(ru, 'kept: docs/design/legacy+design/ stays tracked: desk cannot fetch a design named legacy+design')}`, 'FINE FINE true');

// Forty folders whose published copies lack over forty assets each: the delete PR's description stays
// under GitHub's limit, and an unopened delete PR is named in the summary and fails the run.
const lOrigin = join(T, 'l.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', lOrigin]);
const L = join(T, 'l');
execFileSync('git', ['clone', '-q', lOrigin, L], { stdio: 'ignore' });
folder(L, 'GOOD', { keys: ['DS-1'] });
for (let i = 0; i < 40; i++) folder(L, `BAD${i}`, { keys: ['DS-1'] });
git(L, 'add', '-A'); git(L, 'commit', '-q', '-m', 'd'); git(L, 'push', '-q', 'origin', 'main');
const lost = Array.from({ length: 45 }, (_, i) => `asset ${'f'.repeat(32)}${i} (from project/board.html as /_blob/${'f'.repeat(32)}${i}: read it from the artifact by its id)`);
const checkL = (at) => (at.endsWith('GOOD') ? { ok: true } : { ok: false, why: `missing ${lost.join(', ')}`, missing: lost });
const ghL = fakeGh([]);
const rl = await migrate({ root: L, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: checkL, gh: ghL, now: NOW });
const bodyL = ghL.calls.find((c) => c[0] === 'create')?.[1].body ?? '';
t('a delete PR opens for 40 folders left tracked, its description under the limit', `${rl.prs.length} ${bodyL.length < BODY_LIMIT} ${exitOf(rl)}`, '1 true 0');
t('a Left tracked line names the folder and the count of missing files in one line', bodyL.split('\n').includes(`- \`docs/design/BAD7/\`: the published copy at ${git(L, 'ls-remote', 'origin', 'refs/desk/designs/BAD7').slice(0, 7)} does not render: 45 file(s) missing`), true);
t('migrate\'s output still lists every missing file', has(rl, `kept: docs/design/BAD7/ stays tracked: the published copy at`) && rl.lines.find((l) => l.startsWith('kept: docs/design/BAD7/')).includes(lost[44]), true);
const ghL2 = fakeGh([{ number: 41, headRefName: 'desk-design-migrate/main', baseRefName: 'main' }]);
await migrate({ root: L, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: checkL, gh: ghL2, now: NOW });
const editL = ghL2.calls.find((c) => c[0] === 'edit');
t('a re-run updates the open delete PR under the same cap', `${editL?.[1]} ${editL?.[2].body === bodyL}`, '41 true');
const ghF = { ...fakeGh([]), create: () => { throw new Error('gh pr create failed: Body is too long (maximum is 65536 characters)'); } };
const rf = await migrate({ root: L, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: checkL, gh: ghF, now: NOW });
t('an unopened delete PR is named in the summary with why, and the run exits 3', `${has(rf, '0 delete PR(s), 1 not opened or updated: desk-design-migrate/main into main not opened (gh pr create failed: Body is too long')} ${exitOf(rf)}`, 'true 3');
const ghE = { ...fakeGh([{ number: 41, headRefName: 'desk-design-migrate/main', baseRefName: 'main' }]), edit: () => { throw new Error('gh pr edit 41 failed: HTTP 502'); } };
const re = await migrate({ root: L, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: checkL, gh: ghE, now: NOW });
t('a delete PR whose description could not be updated is named by number as not updated, and the run exits 3', `${has(re, '1 not opened or updated: #41 desk-design-migrate/main into main not updated (gh pr edit 41 failed: HTTP 502)')} ${exitOf(re)}`, 'true 3');

// C7: a deck with no index.html beside it fails the check before any browser.
const D = join(T, 'deck');
put(join(D, 'source.json'), src('https://claude.ai/design/p/deck', '1', ['DS-1']));
put(join(D, 'project/deck.json'), '{}');
const nodeck = await checkCopy(D, { chromium: { launch: () => { throw new Error('no browser expected'); } } });
t('C7: a deck with no index.html does not pass, naming the file', `${nodeck.ok} ${nodeck.why}`, 'false missing index.html, the page that shows the deck');

// C9: fetch with no folders lists a ref whose copy has no source.json.
const fetched = execFileSync('node', [join(import.meta.dirname, '../desk/bin/desk-design.mjs'), 'fetch'], { cwd: A, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
t('C9: fetch with no folders lists a ref with no source.json', fetched.includes('docs/design/NOSRC'), true);

// ticketState: the live reads, stood in for.
const S = join(T, 's');
execFileSync('git', ['clone', '-q', origin, S], { stdio: 'ignore' });
put(join(S, 'r.txt'), 'x'); git(S, 'add', '-A'); git(S, 'commit', '-q', '-m', 'Revert "feat: DS-7 thing (#70)"');
put(join(S, 'p.txt'), 'x'); git(S, 'add', '-A'); git(S, 'commit', '-q', '-m', 'Revert "Merge pull request #510 from o/feat/F"'); git(S, 'push', '-q', 'origin', 'HEAD:main'); git(S, 'fetch', '-q');
const done = { status: { name: 'Done', statusCategory: { key: 'done' } } };
const jira = { 'DS-6': done, 'DS-7': done, 'DS-8': { status: { name: 'To Do', statusCategory: { key: 'new' } } }, 'DS-10': { ...done, resolutiondate: ago(40) }, 'DS-11': done, 'DS-13': done, 'DS-14': done, 'DS-15': done };
const prs = { 'DS-6': [{ number: 60, title: 'feat: DS-6 x', baseRefName: 'main', mergedAt: ago(20) }], 'DS-7': [{ number: 70, title: 'feat: DS-7 thing', baseRefName: 'main', mergedAt: ago(20) }], 'DS-8': [{ number: 80, title: 'DS-8 y', baseRefName: 'main', mergedAt: ago(20) }], 'DS-10': [], 'DS-11': [{ number: 110, title: 'DS-11 z', baseRefName: 'feat/E', mergedAt: ago(20) }], 'DS-12': [{ number: 120, title: 'DS-12 z', baseRefName: 'feat/E', mergedAt: ago(20) }], 'DS-13': [{ number: 130, title: 'DS-13 z', baseRefName: 'feat/F', mergedAt: ago(20) }], 'DS-14': [{ number: 140, title: 'DS-14 z', baseRefName: 'feat/G', mergedAt: ago(20) }], 'DS-15': [{ number: 150, title: 'DS-15 z', baseRefName: 'feat/H', mergedAt: ago(20) }] };
const PROMOS = { 'DS-11': { at: ago(16), pr: 500 }, 'DS-13': { at: ago(16), pr: 510 }, 'DS-14': { at: ago(16), pr: null }, 'DS-15': { at: ago(16), pr: 51 } };
const ts = ticketState({ root: S, repo: 'o/r', defaultBranch: 'main', jira: (k) => jira[k] ?? (k === 'DS-12' ? jira['DS-6'] : null), prs: (k) => prs[k] ?? [], promoted: (k) => PROMOS[k] ?? null });
const st = (k) => { const s = ts(k); return `${s.state}${s.at ? `@${Math.round((NOW - Date.parse(s.at)) / 86_400_000)}` : ''}`; };
t('ticketState: a PR merged into the default branch finishes the ticket', st('DS-6'), 'finished@20');
t('ticketState: a revert on the default branch since leaves it unfinished', st('DS-7'), 'open');
t('ticketState: a merged PR on a ticket Jira shows not done is a requeue', `${st('DS-8')} ${ts('DS-8').why.includes('requeued')}`, 'open true');
t('ticketState: Done in Jira with no PR finishes it at its resolution', st('DS-10'), 'finished@40');
t('ticketState: an epic child counts from its epic\'s promotion', st('DS-11'), 'finished@16');
t('ticketState: an epic child not yet promoted is not finished', st('DS-12'), 'open');
t('ticketState: an epic child whose promotion PR was reverted on the default branch is not finished', `${st('DS-13')} ${ts('DS-13').why.includes('reverted')}`, 'open true');
t('ticketState: an epic child promoted by a PR its batch does not name is unknown', st('DS-14'), 'unknown');
t('ticketState: a revert of #510 is not one of promotion #51', st('DS-15'), 'finished@16');
t('ticketState: a ticket Jira cannot return is unknown', st('DS-404'), 'unknown');

// mergedReader: one list by state for every key, which ticketState matches; a list at its limit is unknown.
{
  const list = [{ number: 1, title: 'fix: DS-6', headRefName: 'fix/DS-6', baseRefName: 'main', mergedAt: ago(20) },
    { number: 2, title: 'chore: tidy', headRefName: 'hotfix-DS-10', baseRefName: 'feat/E', mergedAt: ago(20) }];
  let reads = 0;
  const under = mergedReader((limit) => { reads++; return limit === 5 ? list : null; }, 5);
  t('mergedReader: a list under its limit is given whole for each key', `${under('DS-6').length} ${under('DS-9').length}`, '2 2');
  t('mergedReader: the list is read once for every key', reads, 1);
  t('mergedReader: a list at its limit is unknown for every key, as it may be cut short', mergedReader(() => list, 2)('DS-6'), null);
  t('mergedReader: a list GitHub could not read is unknown', mergedReader(() => { throw new Error('gh'); })('DS-6'), null);
  const via = (prs) => ticketState({ root: S, repo: 'o/r', defaultBranch: 'main', jira: () => jira['DS-10'], prs, promoted: () => null });
  t('ticketState over mergedReader: a PR into the default branch finishes its key only', `${via(under)('DS-6').state} ${via(under)('DS-9').at === jira['DS-10'].resolutiondate}`, 'finished true');
  t('ticketState over mergedReader: a key after a hyphen in a head branch still counts its unpromoted PR', via(under)('DS-10').state, 'open');
  t('ticketState over mergedReader: Done in Jira, with a list at its limit, stays unknown', via(mergedReader(() => list, 2))('DS-9').state, 'unknown');
  t('mergedReader: the default limit reads the whole history, not the background window', MERGED_LIMIT > 1000, true);
}

// A copy saved before save copied support.js and /_blob/ assets: completed from its artifact through the
// reader, or kept saying why it could not be.
const FILLED = join(T, 'filled');
{
  const fOrigin = join(T, 'fill.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', fOrigin]);
  const F = join(T, 'f');
  execFileSync('git', ['clone', '-q', fOrigin, F], { stdio: 'ignore' });
  const ID = 'ab'.repeat(16);
  const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(8)]);
  const lacking = (name, url) => {
    put(join(F, DIR, name, 'source.json'), JSON.stringify({ url, version: '1', dir: name, tickets: [{ key: 'DS-1', boards: [] }] }));
    // Two boards load the one support.js, as a canvas's boards do.
    put(join(F, DIR, name, 'project/canvas.json'), JSON.stringify({ boards: { 'Board.dc.html': { w: 800, title: 'Board' }, 'Other.dc.html': { w: 800, title: 'Other' } } }));
    put(join(F, DIR, name, 'project/Board.dc.html'), `<script src="./support.js"></script><img src="/_blob/${ID}"><p>${name}</p>`);
    put(join(F, DIR, name, 'project/Other.dc.html'), `<script src="./support.js"></script><p>${name} other</p>`);
  };
  lacking('FILL', 'https://claude.ai/design/p/FILL');
  // FILL already holds a second image the boards load from the asset store, under the store's own path.
  const ID2 = 'cd'.repeat(16);
  put(join(F, DIR, 'FILL', 'project/Other.dc.html'), `<script src="./support.js"></script><img src="/_blob/${ID2}"><p>FILL other</p>`);
  put(join(F, DIR, 'FILL', `_blob/${ID2}`), PNG);
  lacking('NOLINK', 'https://example.com/boards/NOLINK');
  lacking('UNREAD', 'https://claude.ai/design/p/UNREAD');
  git(F, 'add', '-A'); git(F, 'commit', '-q', '-m', 'd'); git(F, 'push', '-q', 'origin', 'main');
  const asked = [];
  const artifact = (url, need) => {
    asked.push(`${url.split('/').pop()}:${need.runtime}:${need.assets.join(',')}`);
    return url.endsWith('UNREAD') ? { ok: false, why: 'signed out of claude.ai' } : { ok: true, runtime: 'window.DC = 1;', assets: { [ID]: PNG } };
  };
  const shapeCheck = (at) => { const s = collect(at); return s.missing.length ? { ok: false, why: `missing ${s.missing.join(', ')}` } : { ok: true }; };
  // A desk with no reader published FILL incomplete first, as an earlier migrate did.
  await migrate({ root: F, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: shapeCheck, gh: fakeGh([]), now: NOW });
  const incomplete = git(F, 'ls-remote', 'origin', 'refs/desk/designs/FILL').split('\t')[0];
  git(F, 'push', '-q', 'origin', ':refs/desk/designs/NOLINK', ':refs/desk/designs/UNREAD');
  git(F, 'update-ref', '-d', 'refs/desk/designs/NOLINK'); git(F, 'update-ref', '-d', 'refs/desk/designs/UNREAD');
  // MIXED: main's copy is complete (version 2); an older docs branch copy lacks what no read supplies.
  git(F, 'checkout', '-q', '-b', 'docs/design-MIXED');
  lacking('MIXED', 'https://claude.ai/design/p/MIXED-UNREAD');
  git(F, 'add', '-A'); git(F, 'commit', '-q', '-m', 'old'); git(F, 'push', '-q', 'origin', 'docs/design-MIXED');
  git(F, 'push', '-q', 'origin', 'docs/design-MIXED');
  // OTHERD: main's copy is complete; a docs branch holds another design under the name, not completed.
  git(F, 'checkout', '-q', '-b', 'docs/design-OTHERD', 'main');
  lacking('OTHERD', 'https://claude.ai/design/p/OTHER-UNREAD');
  put(join(F, DIR, 'OTHERD', 'source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/OTHER-UNREAD', version: '1', dir: 'OTHERD', tickets: [{ key: 'DS-7', boards: [] }] }));
  git(F, 'add', '-A'); git(F, 'commit', '-q', '-m', 'other'); git(F, 'push', '-q', 'origin', 'docs/design-OTHERD');
  git(F, 'checkout', '-q', 'main');
  folder(F, 'OTHERD', { url: 'https://claude.ai/design/p/OTHERD', version: '2', keys: ['DS-1'] });
  folder(F, 'MIXED', { url: 'https://claude.ai/design/p/MIXED-UNREAD', version: '2', keys: ['DS-1'] });
  git(F, 'add', '-A'); git(F, 'commit', '-q', '-m', 'new'); git(F, 'push', '-q', 'origin', 'main');
  const ghF = fakeGh([]);
  const rf = await migrate({ root: F, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: shapeCheck, gh: ghF, artifact, now: NOW });
  git(F, 'fetch', '-q', 'origin', '+refs/desk/designs/*:refs/desk/designs/*');
  const ls = (ref) => git(F, 'ls-tree', '-r', '--name-only', ref).split('\n').join(' ');
  t('fill: the reader is asked only for an artifact link, for the runtime and each asset', asked.sort().join(' '), `FILL:true:${ID} MIXED-UNREAD:true:${ID} OTHER-UNREAD:true:${ID} UNREAD:true:${ID}`);
  t('fill: an older copy that could not be completed does not hold back the complete one', `${rf.published.includes('MIXED')} ${rf.prs.find((p) => p.base === 'main')?.deleted.includes('MIXED')}`, 'true true');
  t('fill: an uncompleted copy of another design keeps the folder, publishing nothing', `${rf.published.includes('OTHERD')} ${rf.kept.find((k) => k.name === 'OTHERD')?.why.includes('another design')}`, 'false true');
  t('fill: the uncompleted copy is not on the ref, and its branch keeps it saying why', `${ls('refs/desk/designs/MIXED')} ${rf.branches.hold.includes('docs/design-MIXED')}`, 'board.html source.json true');
  t('fill AC1: the ref holds the runtime as support.js and the asset under assets/', ls('refs/desk/designs/FILL'), `_blob/${ID2} project/Board.dc.html project/Other.dc.html project/assets/${ID}.png project/assets/${ID2}.png project/canvas.json project/support.js source.json`);
  t('fill AC1: an image the copy already held is put where the board is pointed', git(F, 'show', 'refs/desk/designs/FILL:project/Other.dc.html').includes(`src="assets/${ID2}.png"`), true);
  t('fill AC1: the board is pointed at the saved asset', git(F, 'show', 'refs/desk/designs/FILL:project/Board.dc.html').includes(`src="assets/${ID}.png"`), true);
  t('fill AC1: the completed copy is in the delete PR', rf.prs.find((p) => p.base === 'main')?.deleted.join(' '), 'FILL MIXED');
  t('fill AC2: no artifact link keeps the folder, saying the files cannot be read without one', rf.kept.find((k) => k.name === 'NOLINK')?.why.includes('names no Claude Design artifact to read them from'), true);
  const failWhy = rf.kept.find((k) => k.name === 'UNREAD')?.why ?? '';
  t('fill AC3: a failed read keeps the folder, naming the link and the failure', `${failWhy.includes('https://claude.ai/design/p/UNREAD')} ${failWhy.includes('signed out of claude.ai')}`, 'true true');
  t('fill AC2/AC3: a copy that could not be completed is not published', refs(F).split(' ').filter((n) => !['FILL', 'MIXED'].includes(n)).join(' '), '');
  t('fill AC4: the completed copy is the ref\'s newest commit, after the incomplete one', `${git(F, 'rev-parse', 'refs/desk/designs/FILL^') === incomplete} ${ls('refs/desk/designs/FILL').includes('project/support.js')}`, 'true true');
  // A ref an earlier desk published incomplete stays as it is, and the reason says why it was not completed.
  const rf1 = await migrate({ root: F, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: shapeCheck, gh: fakeGh([]), now: NOW });
  const rf3 = await migrate({ root: F, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: shapeCheck, gh: fakeGh([]), artifact, now: NOW });
  const why = (n) => rf3.kept.find((k) => k.name === n)?.why ?? '';
  t('fill AC2/AC3: over an incomplete ref already published, the reason still says why', `${rf1.published.includes('UNREAD')} ${why('NOLINK').includes('names no Claude Design artifact')} ${why('UNREAD').includes('signed out of claude.ai')} ${why('UNREAD').includes('does not render')}`, 'true true true true');
  // A later run that cannot read the artifact leaves the completed copy as the ref's newest commit.
  const completed = git(F, 'rev-parse', 'refs/desk/designs/FILL');
  const rf2 = await migrate({ root: F, dir: DIR, defaultBranch: 'main', visibility: 'private', ticket, check: shapeCheck, gh: fakeGh([]), artifact: () => ({ ok: false, why: 'no snapshot' }), now: NOW });
  t('fill: a failed read never publishes over a completed copy', `${rf2.published.length} ${git(F, 'ls-remote', 'origin', 'refs/desk/designs/FILL').split('\t')[0] === completed}`, '0 true');
  mkdirSync(FILLED, { recursive: true });
  execFileSync('sh', ['-c', `git -C '${F}' archive refs/desk/designs/FILL | tar -x -C '${FILLED}'`]);
  // snapshotReader: the snapshot a session read supplies them; none, or one lacking them, says so.
  const S = join(T, 'state');
  put(join(S, 'designs/DS-1/source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/FILL', version: '2' }));
  put(join(S, 'designs/DS-1/artifact-type/dc-runtime.js'), 'rt');
  put(join(S, 'designs/DS-1/_blob/' + ID), PNG);
  const read = snapshotReader(S);
  const got = read('https://claude.ai/design/p/FILL', { runtime: true, assets: [ID] });
  t('snapshotReader: the snapshot\'s runtime and asset', `${got.ok} ${String(got.runtime)} ${got.assets[ID]?.length}`, `true rt ${PNG.length}`);
  t('snapshotReader: no snapshot of the artifact says where to read it', read('https://claude.ai/design/p/OTHER', { runtime: true, assets: [] }).why.startsWith(`no snapshot of it under ${join(S, 'designs')}`), true);
  put(join(S, 'designs/FILL/source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/FILL', version: '2' }));
  put(join(S, 'designs/FILL/assets/' + 'cd'.repeat(16) + '.png'), PNG);
  t('snapshotReader: two snapshots each lacking a file fail, never mixed', read('https://claude.ai/design/p/FILL', { runtime: true, assets: [ID, 'cd'.repeat(16)] }).ok, false);
  t('snapshotReader: a later snapshot holding them all is taken over an earlier one lacking one', read('https://claude.ai/design/p/FILL', { runtime: false, assets: ['cd'.repeat(16)] }).ok, true);
  t('snapshotReader: a snapshot lacking an asset names it', read('https://claude.ai/design/p/FILL', { runtime: false, assets: ['ef'.repeat(16)] }).why.includes(`lacks asset ${'ef'.repeat(16)}`), true);
}

// checkCopy in a browser: a missing local file fails it naming the file; a remote load is refused,
// not counted.
// ---- a delete PR opens with §4 Ticketless PR label where the row is set
{
  const calls = [], notes = [];
  const gh = (refuse) => (args, opts) => { calls.push([args, opts?.input]); if (refuse === 'late' && args[1] === 'list') return { ok: true, out: JSON.stringify([{ number: 53, url: 'https://github.com/acme/w/pull/53' }]) }; return refuse && args.includes('--label') ? { ok: false, out: `could not add label: '${args.at(-1)}' not found` } : { ok: args[1] === 'create', out: args[1] === 'create' ? 'https://github.com/acme/w/pull/52\n' : '' }; };
  const open = (waiver, refuse) => { calls.length = 0; notes.length = 0; return openDeletePr('acme/w', { base: 'main', head: 'desk-design-migrate/main', title: 'T', body: 'B', say: (l) => notes.push(l) }, { waiver, run: gh(refuse) }); };
  t('DS-2018 AC8 with the row set the delete PR opens as a draft with that label', `${open({ label: 'no-jira' })} ${calls.length} ${calls[0][0].slice(-2).join(' ')} ${calls[0][0].includes('--draft')} ${calls[0][1]}`, '52 1 --label no-jira true B');
  t('DS-2018 AC8 with no row it opens with none', `${open(null)} ${calls[0][0].includes('--label')}`, '52 false');
  t('DS-2018 AC8 a label the repo does not have never keeps it from opening, and the run says so', `${open({ label: 'gone' }, true)} ${/^label: gh pr create refused §4 Ticketless PR label gone/.test(notes[0])}`, '52 true');
  t('DS-2018 AC8 one gh opened though it failed is found by its branch in that repo, and not opened twice',
    `${open({ label: 'gone' }, 'late')} ${calls.map(([a]) => a[1]).join(',')} ${calls[1][0].join(' ')}`, '53 create,list pr list --head desk-design-migrate/main --state open --json number,url --repo acme/w');
}

const pw = findPlaywright();
if (!pw.entry) console.log(`SKIP checkCopy in a browser: no desk Playwright (tried ${pw.tried.join(', ')})`);
else {
  const { chromium } = await importPlaywright(pw);
  const C = join(T, 'copies');
  put(join(C, 'good/source.json'), src('https://claude.ai/design/p/good', '1', ['DS-1']));
  put(join(C, 'good/index.html'), '<link rel="stylesheet" href="app.css"><script src="https://cdn.example.com/react.js"></script><p>hi</p>');
  put(join(C, 'good/app.css'), 'p{color:red}');
  put(join(C, 'bad/source.json'), src('https://claude.ai/design/p/bad', '1', ['DS-1']));
  // Only a script asks for the file, at run time, so nothing but the browser can find it missing.
  put(join(C, 'bad/index.html'), '<p>hi</p><script>const i = new Image(); i.src = ["img", "late.png"].join("/"); document.body.append(i);</script>');
  put(join(C, 'blank/source.json'), src('https://claude.ai/design/p/blank', '1', ['DS-1']));
  put(join(C, 'blank/index.html'), '<script>void 0</script>');
  const good = await checkCopy(join(C, 'good'), { chromium });
  const bad = await checkCopy(join(C, 'bad'), { chromium });
  const blank = await checkCopy(join(C, 'blank'), { chromium });
  t('checkCopy: a page whose only failed load is a refused remote one renders', good.ok, true);
  t('checkCopy: a local file only a script loads, missing, fails in the browser naming it', `${bad.ok} ${bad.why.includes('could not load')} ${bad.why.includes('img/late.png')}`, 'false true true');
  t('checkCopy: a page that paints nothing fails', `${blank.ok} ${blank.why}`, 'false index.html painted nothing');
  t('checkCopy writes nothing into the folder', existsSync(join(C, 'good/screens')), false);
  const filled = await checkCopy(FILLED, { chromium });
  t('fill AC1: the completed copy renders offline', `${filled.ok} ${filled.why ?? ''}`, 'true ');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
