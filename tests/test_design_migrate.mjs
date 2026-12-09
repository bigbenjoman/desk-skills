// suite: desk-design migrate (tracked design folders onto refs/desk/designs)
// layer: L2
// design-migrate.mjs against a local bare remote: folders tracked on the default branch, a batch base,
// docs/design-* and desk-shots/* branches are published to their refs or retired, checked, and deleted
// by one PR per branch. Jira, GitHub and the render check are stand-ins; the offline render check
// runs in a real browser where desk's Playwright is installed. Scratch git repos only.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { migrate, classify, ticketState, foldersOn, RETIRE_DAYS } from '../desk/bin/design-migrate.mjs';
import { checkCopy } from '../desk/bin/desk-design.mjs';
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

// origin, with a hook that refuses the PUSHFAIL design ref.
const origin = join(T, 'origin.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
put(join(origin, 'hooks/pre-receive'), '#!/bin/sh\nwhile read old new ref; do case "$ref" in refs/desk/designs/PUSHFAIL) echo "refused by policy" >&2; exit 1 ;; esac; done\n');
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
folder(A, 'PUSHFAIL', { keys: ['DS-1'] });
folder(A, 'RENDERFAIL', { keys: ['DS-1'] });
git(A, 'add', '-A'); git(A, 'commit', '-q', '-m', 'designs'); git(A, 'push', '-q', 'origin', 'main');
const branch = (name, fn, from = 'main') => { git(A, 'checkout', '-q', '-B', name, `origin/${from}`); fn(); git(A, 'add', '-A'); git(A, 'commit', '-q', '--allow-empty', '-m', name); git(A, 'push', '-q', '-f', 'origin', name); git(A, 'checkout', '-q', 'main'); };
branch('docs/design-OPEN1', () => folder(A, 'OPEN1', { keys: ['DS-1'], version: '2', extra: { 'screens/shot.png': 'PNG', 'notes.md': 'kept' } }));
branch('docs/design-STALE', () => {});
branch('docs/design-FAIL', () => folder(A, 'PUSHFAIL', { keys: ['DS-1'], version: '2' }));
branch('desk-shots/DS-1', () => put(join(A, 'shots.txt'), 'x'));
branch('feat/E', () => folder(A, 'BASEONLY', { keys: ['DS-5'] }));
t('foldersOn lists the folders under the design directory', foldersOn(A, 'origin/main', DIR).map((f) => f.name).join(' '), 'DS-9 EMPTY NOSRC OLD OPEN1 PUSHFAIL RECENT RENDERFAIL SHARED UNK');

const STATES = { 'DS-1': { state: 'open', why: 'DS-1 is In Progress' }, 'DS-2': { state: 'finished', at: ago(30) }, 'DS-3': { state: 'finished', at: ago(3) }, 'DS-4': { state: 'unknown', why: 'Jira could not return DS-4' }, 'DS-5': { state: 'open' } };
const ticket = (k) => STATES[k] ?? { state: 'unknown' };
const fakeGh = (open) => {
  const calls = [];
  return { calls, openPrs: () => open, create: (o) => { calls.push(['create', o]); return 100 + calls.length; }, edit: (n, o) => calls.push(['edit', n, o]), close: (n, c) => calls.push(['close', n, c]) };
};
const checked = [];
const check = (at) => { checked.push(at.split('/').pop()); return at.endsWith('RENDERFAIL') ? { ok: false, why: 'missing styles/app.css (from board.html)' } : { ok: true }; };
const run = (o = {}) => migrate({ root: A, dir: DIR, defaultBranch: 'main', bases: ['feat/E'], visibility: 'private', ticket, check, gh: fakeGh([]), release: 'abc1234', now: NOW, ...o });
const refs = (r = A) => git(r, 'ls-remote', 'origin', 'refs/desk/designs/*').split('\n').filter(Boolean).map((l) => l.split('\t')[1].slice('refs/desk/designs/'.length)).sort().join(' ');
const has = (r, s) => r.lines.some((l) => l.includes(s));

// AC9: unreadable visibility changes nothing.
const blind = await run({ visibility: null, gh: fakeGh([]) });
t('AC9 unreadable visibility: nothing published, no PR, says why', `${blind.state} ${refs()}|${blind.prs.length} ${has(blind, 'could not read whether the repo is public or private')}`, 'visibility |0 true');

const gh1 = fakeGh([{ number: 11, headRefName: 'docs/design-OPEN1', baseRefName: 'main' }]);
const r1 = await run({ gh: gh1 });
// Every branch here forks from main, so each carries main's folders too.
t('AC1: each folder is listed with the branches it came from', has(r1, 'folder: docs/design/OPEN1/ from main, feat/E, docs/design-FAIL, docs/design-OPEN1, docs/design-STALE, desk-shots/DS-1: publish'), true);
t('AC1: a folder only a batch base holds is listed from it', has(r1, 'folder: docs/design/BASEONLY/ from feat/E: publish'), true);
t('AC1/AC4: open, recent, unrecorded and unread folders are published; the refused push is not', refs(), 'BASEONLY EMPTY NOSRC OPEN1 RECENT RENDERFAIL SHARED UNK');
t('AC3: a folder whose tickets finished over 14 days ago is retired with no ref, the folder name aside', `${r1.retired.join(' ')} ${has(r1, 'folder: docs/design/DS-9/ from main, feat/E, docs/design-FAIL, docs/design-OPEN1, docs/design-STALE, desk-shots/DS-1: retire')}`, 'DS-9 OLD true');
t('AC4: no source.json, an empty tickets list and an unread ticket each publish', ['NOSRC', 'EMPTY', 'UNK'].every((n) => r1.published.includes(n)), true);
t('a folder shared by a finished and an open ticket is published', r1.published.includes('SHARED'), true);
const tip = git(A, 'ls-remote', 'origin', 'refs/desk/designs/OPEN1').split('\t')[0];
git(A, 'fetch', '-q', 'origin', '+refs/desk/designs/*:refs/desk/designs/*');
t('AC2: the branch\'s newer copy is the ref\'s newest commit, after the default branch\'s', `${JSON.parse(git(A, 'show', `${tip}:source.json`)).version} ${JSON.parse(git(A, 'show', `${tip}^:source.json`)).version}`, '2 1');
t('AC5: a dropped render is printed', has(r1, 'dropped: docs/design/OPEN1/screens/shot.png'), true);
t('AC5: the ref keeps every non-render file', `${git(A, 'ls-tree', '-r', '--name-only', tip).split('\n').join(' ')}`, 'board.html notes.md source.json');
t('AC6: the published copy is checked, and a failed render keeps the folder tracked naming the file', `${checked.includes('RENDERFAIL')} ${has(r1, 'kept: docs/design/RENDERFAIL/ stays tracked: the published copy at')} ${has(r1, 'missing styles/app.css')}`, 'true true true');
t('AC7: a refused push keeps the folder tracked and says why', `${r1.kept.find((k) => k.name === 'PUSHFAIL')?.why.startsWith('could not push refs/desk/designs/PUSHFAIL')} ${has(r1, 'refused by policy')}`, 'true true');
const mainPr = gh1.calls.find((c) => c[0] === 'create' && c[1].base === 'main')?.[1];
const want = 'DS-9 EMPTY NOSRC OLD OPEN1 RECENT SHARED UNK';
t('AC10: one PR deletes exactly the confirmed and retired folders', r1.prs.find((p) => p.base === 'main')?.deleted.join(' '), want);
git(A, 'fetch', '-q', 'origin');
const migrated = git(A, 'ls-tree', '--name-only', `origin/${mainPr.head}:${DIR}`).split('\n').join(' ');
t('AC10: the PR branch keeps the folders left tracked, not the directory as a whole', migrated, 'PUSHFAIL RENDERFAIL');
t('AC10: the PR adds the design directory to .gitignore, after what was there', JSON.stringify(git(A, 'show', `origin/${mainPr.head}:.gitignore`)), JSON.stringify('node_modules/\n/docs/design/'));
t('AC10: the PR body lists each deleted path and each folder left tracked', ['`docs/design/OPEN1/`: on `refs/desk/designs/OPEN1`', '`docs/design/OLD/`: every ticket', '## Left tracked', '`docs/design/PUSHFAIL/`: could not push'].every((s) => mainPr.body.includes(s)), true);
t('AC11: the batch base gets its own delete PR', JSON.stringify(r1.prs.find((p) => p.base === 'feat/E')?.deleted), '["BASEONLY","DS-9","EMPTY","NOSRC","OLD","OPEN1","RECENT","SHARED","UNK"]');
t('AC12: the open docs/design PR is closed naming the ref', `${gh1.calls.filter((c) => c[0] === 'close').map((c) => c[1]).join(' ')} ${gh1.calls.find((c) => c[0] === 'close')?.[2].includes('refs/desk/designs/OPEN1')}`, '11 true');
t('AC13: branches with every design on a ref or the default branch are listed for deletion', r1.branches.delete.join(' '), 'docs/design-OPEN1 docs/design-STALE desk-shots/DS-1');
t('AC13: a branch holding an unpublished design is listed to keep', `${r1.branches.hold.join(' ')} ${has(r1, 'branch: docs/design-FAIL holds an unpublished design (docs/design/PUSHFAIL/)')}`, 'docs/design-FAIL true');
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
t('classify: a ticket finished exactly RETIRE_DAYS ago retires', classify([{ tickets: [{ key: 'X-1' }] }], () => ({ state: 'finished', at: ago(RETIRE_DAYS) }), NOW).action, 'retire');

// ticketState: the live reads, stood in for.
const S = join(T, 's');
execFileSync('git', ['clone', '-q', origin, S], { stdio: 'ignore' });
put(join(S, 'r.txt'), 'x'); git(S, 'add', '-A'); git(S, 'commit', '-q', '-m', 'Revert "feat: DS-7 thing (#70)"'); git(S, 'push', '-q', 'origin', 'HEAD:main'); git(S, 'fetch', '-q');
const jira = { 'DS-6': { status: { name: 'Done', statusCategory: { key: 'done' } } }, 'DS-7': { status: { name: 'Done', statusCategory: { key: 'done' } } }, 'DS-8': { status: { name: 'To Do', statusCategory: { key: 'new' } } }, 'DS-10': { status: { name: 'Done', statusCategory: { key: 'done' } }, resolutiondate: ago(40) }, 'DS-11': { status: { name: 'Done', statusCategory: { key: 'done' } } } };
const prs = { 'DS-6': [{ number: 60, title: 'feat: DS-6 x', baseRefName: 'main', mergedAt: ago(20) }], 'DS-7': [{ number: 70, title: 'feat: DS-7 thing', baseRefName: 'main', mergedAt: ago(20) }], 'DS-8': [{ number: 80, title: 'DS-8 y', baseRefName: 'main', mergedAt: ago(20) }], 'DS-10': [], 'DS-11': [{ number: 110, title: 'DS-11 z', baseRefName: 'feat/E', mergedAt: ago(20) }], 'DS-12': [{ number: 120, title: 'DS-12 z', baseRefName: 'feat/E', mergedAt: ago(20) }] };
const ts = ticketState({ root: S, repo: 'o/r', defaultBranch: 'main', jira: (k) => jira[k] ?? (k === 'DS-12' ? jira['DS-6'] : null), prs: (k) => prs[k] ?? [], promoted: (k) => (k === 'DS-11' ? ago(16) : null) });
const st = (k) => { const s = ts(k); return `${s.state}${s.at ? `@${Math.round((NOW - Date.parse(s.at)) / 86_400_000)}` : ''}`; };
t('ticketState: a PR merged into the default branch finishes the ticket', st('DS-6'), 'finished@20');
t('ticketState: a revert on the default branch since leaves it unfinished', st('DS-7'), 'open');
t('ticketState: a merged PR on a ticket Jira shows not done is a requeue', `${st('DS-8')} ${ts('DS-8').why.includes('requeued')}`, 'open true');
t('ticketState: Done in Jira with no PR finishes it at its resolution', st('DS-10'), 'finished@40');
t('ticketState: an epic child counts from its epic\'s promotion', st('DS-11'), 'finished@16');
t('ticketState: an epic child not yet promoted is not finished', st('DS-12'), 'open');
t('ticketState: a ticket Jira cannot return is unknown', st('DS-404'), 'unknown');

// checkCopy in a browser: a missing local file fails it naming the file; a remote load is refused,
// not counted.
const pw = findPlaywright();
if (!pw.entry) console.log(`SKIP checkCopy in a browser: no desk Playwright (tried ${pw.tried.join(', ')})`);
else {
  const { chromium } = await importPlaywright(pw);
  const C = join(T, 'copies');
  put(join(C, 'good/source.json'), src('https://claude.ai/design/p/good', '1', ['DS-1']));
  put(join(C, 'good/index.html'), '<link rel="stylesheet" href="app.css"><script src="https://cdn.example.com/react.js"></script><p>hi</p>');
  put(join(C, 'good/app.css'), 'p{color:red}');
  put(join(C, 'bad/source.json'), src('https://claude.ai/design/p/bad', '1', ['DS-1']));
  put(join(C, 'bad/index.html'), '<p>hi</p><img src="img/missing.png">');
  const good = await checkCopy(join(C, 'good'), { chromium });
  const bad = await checkCopy(join(C, 'bad'), { chromium });
  t('checkCopy: a page whose only failed load is a refused remote one renders', good.ok, true);
  t('checkCopy: a missing local file fails, naming it', `${bad.ok} ${bad.why.includes('img/missing.png')}`, 'false true');
  t('checkCopy writes nothing into the folder', existsSync(join(C, 'good/screens')), false);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
