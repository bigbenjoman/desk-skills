// suite: Git LFS: which tickets pull, detection, and the cloud brief's step
// layer: L2
// lfs.mjs against scratch git repos, and the cloud briefs it adds a step to.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lfsNeeded, lfsInUse, lfsAttributes, LFS_PULL } from '../desk/bin/lfs.mjs';
import { cloudPrompt, cloudFixPrompt } from '../desk/bin/cloud-worker.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

// AC2: the triage record decides whether a worktree pulls.
t('a ticket that renders pulls', lfsNeeded({ renders: true }), 'triage says it renders');
t('a lane D ticket pulls', lfsNeeded({ lane: 'D' }), 'triage says it renders');
t('a ticket needing a database pulls', lfsNeeded({ needs_db: true }), 'triage says it needs a database');
t('a ticket needing local services pulls', lfsNeeded({ needs_services: ['search'] }), 'triage says it needs local services');
t('blank service names do not count', lfsNeeded({ needs_services: ['', ' '] }), null);
t('a ticket needing none of them keeps pointers', lfsNeeded({ renders: false, needs_db: false, needs_services: [] }), null);
t('no triage record keeps pointers', lfsNeeded(null), null);

// Detection: any .gitattributes at the ref, nested ones included.
const T = scratch('lfs');
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
const repo = (name, files) => {
  const d = join(T, name); mkdirSync(d, { recursive: true });
  git(d, 'init', '-q', '-b', 'main');
  for (const [p, body] of Object.entries(files)) { mkdirSync(join(d, p, '..'), { recursive: true }); writeFileSync(join(d, p), body); }
  git(d, 'add', '-A'); git(d, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init');
  return d;
};
t('a root .gitattributes with filter=lfs is LFS', lfsInUse(repo('root', { '.gitattributes': '*.png filter=lfs diff=lfs merge=lfs -text\n', 'a.png': 'x' })), true);
t('a nested one is too', lfsInUse(repo('nested', { 'apps/web/.gitattributes': '*.mp3 filter=lfs diff=lfs merge=lfs -text\n', 'a.txt': 'x' })), true);
t('.gitattributes without it is not', lfsInUse(repo('plain', { '.gitattributes': '*.sh text eol=lf\n', 'a.txt': 'x' })), false);
t('filter=lfs outside a .gitattributes is not', lfsInUse(repo('readme', { 'README.md': 'use filter=lfs\n' })), false);
t('a ref that does not exist is not', lfsInUse(join(T, 'root'), 'origin/nope'), false);
t('a commented-out rule is not', lfsInUse(repo('commented', { '.gitattributes': '# *.png filter=lfs diff=lfs merge=lfs -text\n  #*.mp3 filter=lfs\n', 'a.txt': 'x' })), false);
t('filter=lfs inside another attribute is not', lfsInUse(repo('substring', { '.gitattributes': '*.png myfilter=lfs\n', 'a.txt': 'x' })), false);
t('a rule ending the line in filter=lfs is', lfsInUse(repo('bare', { '.gitattributes': '*.png filter=lfs\n', 'a.txt': 'x' })), true);
t('the declaring files are listed at a ref, without its prefix', lfsAttributes(join(T, 'nested'), 'HEAD').join(','), 'apps/web/.gitattributes');
t('and in the working tree', lfsAttributes(join(T, 'nested')).join(','), 'apps/web/.gitattributes');

// The CLI setup-worktree.sh and desk-setup run, reached through a linked bin directory as an install is.
const bin = join(T, 'linked-bin');
symlinkSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin'), bin);
const cli = (...a) => { const r = spawnSync(process.execPath, [join(bin, 'lfs.mjs'), ...a], { encoding: 'utf8' }); return `${r.status} ${r.stdout.trim()}`; };
writeFileSync(join(T, 'renders.json'), '{"renders": true}');
t('in-use through a link lists the declaring file', cli('in-use', join(T, 'nested'), 'HEAD'), '0 apps/web/.gitattributes');
t('in-use through a link fails a repo without LFS', cli('in-use', join(T, 'plain'), 'HEAD'), '1 ');
t('need through a link says why', cli('need', join(T, 'renders.json')), '0 triage says it renders');
t('need through a link fails with no record', cli('need', join(T, 'none.json')), '1 ');

// AC3: a cloud session in an LFS repo is told to pull before it builds; others are told nothing.
const brief = { key: 'K-1', repo: 'acme/widgets', base: 'main', branch: 'feat/K-1-x', text: 'Fix it', tests: [] };
const fix = { key: 'K-1', repo: 'acme/widgets', pr: 7, branch: 'feat/K-1-x', fix: { try: 1, of: 2, pr: 7, kind: 'checks', head: 'aaaa1111bbbb2222', checks: [{ name: 'Lint', url: 'https://ci/run/7' }] }, rules: {}, text: 'Fix it' };
t('the brief tells an LFS repo\'s session to pull', cloudPrompt({ ...brief, lfs: true }).includes('`git lfs install && git lfs pull`'), true);
t('the step comes before step 1', cloudPrompt({ ...brief, lfs: true }).indexOf(LFS_PULL) < cloudPrompt({ ...brief, lfs: true }).indexOf('1. '), true);
t('a brief without LFS does not mention it', cloudPrompt(brief).includes('git lfs'), false);
t('a fix try\'s brief tells it too', cloudFixPrompt({ ...fix, lfs: true }).includes(LFS_PULL), true);
t('a fix try\'s brief without LFS does not', cloudFixPrompt(fix).includes('git lfs'), false);

console.log(`lfs: ${fails ? `${fails} failed` : 'all passed'}`);
process.exit(fails ? 1 : 0);
