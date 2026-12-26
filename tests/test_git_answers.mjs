// suite: git-answers (git's answers about fixed commits, kept on disk for every desk process)
// layer: L2
// covers: desk/bin/git-answers.mjs desk/bin/seen-disk.mjs desk/bin/build-memo.mjs desk/bin/installed.mjs desk/bin/ship-times.mjs
// runOnce asks real git in fixture repos under a scratch HOME and counts every git it starts: a
// merge-base or rev-parse about full SHAs is asked once, then answered from the saved file, by a new
// process too; a failure, a ref question and a shallow clone are asked every time. Scratch directory only.
import cp from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// Every git started through spawnSync or spawn, counted.
let gits = 0;
for (const name of ['spawnSync', 'spawn']) {
  const real = cp[name];
  cp[name] = function (...a) { if (a[0] === 'git') gits += 1; return real.apply(this, a); };
}
syncBuiltinESMExports();

const T = scratch('git-answers-');
const env = { ...process.env, HOME: join(T, 'home'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
Object.assign(process.env, env);
const real = (dir, ...args) => cp.execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// main: A - B - C; orphan: O, sharing no history with it.
const REPO = join(T, 'repo');
mkdirSync(REPO, { recursive: true });
real(REPO, 'init', '-q', '-b', 'main');
const commit = (m) => { real(REPO, 'commit', '-q', '--allow-empty', '-m', m); return real(REPO, 'rev-parse', 'HEAD'); };
const A = commit('a'), B = commit('b'), C = commit('c');
real(REPO, 'checkout', '-q', '--orphan', 'lone');
const O = commit('o');
real(REPO, 'checkout', '-q', 'main');
const WT = join(T, 'wt');
real(REPO, 'worktree', 'add', '-q', WT, B);
const SHALLOW = join(T, 'shallow');
cp.execFileSync('git', ['clone', '-q', '--depth', '1', '--branch', 'main', `file://${REPO}`, SHALLOW], { env, stdio: 'ignore' });

const M = await import('../desk/bin/build-memo.mjs');
const G = await import('../desk/bin/git-answers.mjs');
const FILE = G.answersFile();
t('the file is machine-wide, under HOME', FILE, join(T, 'home', '.desk-autopilot', 'machine', 'git-answers.json'));
// Each ask is outside a build, where runOnce memoises nothing, so every git it starts is counted.
const ask = (dir, ...args) => { const n = gits; const r = M.runOnce('git', ['-C', dir, ...args]); return { out: M.outOrNull(r), gits: gits - n }; };
const turn = () => new Promise((res) => { setImmediate(res); });

// AC3: asked once, then answered from the cache.
t('merge-base of two SHAs asks git the first time', ask(REPO, 'merge-base', A, C), { out: A, gits: 1 });
t('and is answered without git after', ask(REPO, 'merge-base', A, C), { out: A, gits: 0 });
t('is-ancestor, a yes, asks git once', [ask(REPO, 'merge-base', '--is-ancestor', A, C).gits, ask(REPO, 'merge-base', '--is-ancestor', A, C)], [1, { out: '', gits: 0 }]);
t('rev-parse of a fetched commit asks git once', [ask(REPO, 'rev-parse', '--verify', '--quiet', `${B}^{commit}`).gits, ask(REPO, 'rev-parse', '--verify', '--quiet', `${B}^{commit}`)], [1, { out: B, gits: 0 }]);
t('a linked worktree shares the answers', ask(WT, 'merge-base', A, C), { out: A, gits: 0 });

// AC4: a failure or no answer is asked again.
t('merge-base with no common commit asks git each time', [ask(REPO, 'merge-base', A, O), ask(REPO, 'merge-base', A, O)], [{ out: null, gits: 1 }, { out: null, gits: 1 }]);
t('is-ancestor, a no, asks git each time', [ask(REPO, 'merge-base', '--is-ancestor', C, A).gits, ask(REPO, 'merge-base', '--is-ancestor', C, A).gits], [1, 1]);
const GONE = 'f'.repeat(40);
t('a commit not fetched asks git each time', [ask(REPO, 'rev-parse', '--verify', '--quiet', `${GONE}^{commit}`), ask(REPO, 'rev-parse', '--verify', '--quiet', `${GONE}^{commit}`)], [{ out: null, gits: 1 }, { out: null, gits: 1 }]);

// AC6: a branch or HEAD is never answered here.
t('merge-base naming HEAD asks git each time', [ask(REPO, 'merge-base', A, 'HEAD').gits, ask(REPO, 'merge-base', A, 'HEAD').gits], [1, 1]);
t('rev-parse of a branch asks git each time', [ask(REPO, 'rev-parse', '--verify', '--quiet', 'main^{commit}').gits, ask(REPO, 'rev-parse', '--verify', '--quiet', 'main^{commit}').gits], [1, 1]);
t('an abbreviated SHA is a question this cache refuses', G.questionOf(['-C', REPO, 'merge-base', A.slice(0, 12), C]), null);
t('other git commands are refused', [G.questionOf(['-C', REPO, 'rev-list', A]), G.questionOf(['-C', REPO, 'rev-parse', '--abbrev-ref', 'HEAD']), G.questionOf(['merge-base', A, C])], [null, null, null]);

// AC5: nothing kept for or answered in a shallow clone.
const S = real(SHALLOW, 'rev-parse', 'HEAD');
t('the shallow clone reads as shallow, the repo and its worktree not', [G.shallowAt(SHALLOW), G.shallowAt(REPO), G.shallowAt(WT)], [true, false, false]);
t('a shallow clone asks git each time, even for an answer kept from a full clone', [ask(SHALLOW, 'merge-base', A, C).gits, ask(SHALLOW, 'merge-base', A, C).gits], [1, 1]);
t('and keeps none of its own', [ask(SHALLOW, 'rev-parse', '--verify', `${S}^{commit}`).gits, ask(SHALLOW, 'rev-parse', '--verify', `${S}^{commit}`).gits], [1, 1]);

// Saved once the turn ends; only positive answers are in the file.
await turn();
const saved = JSON.parse(readFileSync(FILE, 'utf8'));
t('the saved file holds the three positive answers only', Object.keys(saved).sort(), [`merge-base --is-ancestor ${A} ${C}`, `merge-base ${A} ${C}`, `rev-parse --verify --quiet ${B}^{commit}`].sort());
t('a held read keeps its answer too', await (async () => {
  M.holdReads();
  const first = M.newBuild(() => M.runOnce('git', ['-C', REPO, 'merge-base', B, C]));
  await M.readsLanded();
  M.releaseReads();
  await turn();
  return [first.pending ?? false, JSON.parse(readFileSync(FILE, 'utf8'))[`merge-base ${B} ${C}`], ask(REPO, 'merge-base', B, C).gits];
})(), [true, `${B}\n`, 0]);

// AC3, after a restart: a new process, whose git only fails, answers from the file.
const BIN = join(T, 'bin');
mkdirSync(BIN);
const LOG = join(T, 'fake-git.log');
writeFileSync(join(BIN, 'git'), `#!/bin/sh\necho "$*" >> "${LOG}"\nexit 1\n`);
chmodSync(join(BIN, 'git'), 0o755);
const child = cp.spawnSync(process.execPath, ['--input-type=module', '-e', `
  const M = await import(${JSON.stringify(join(ROOT, 'desk', 'bin', 'build-memo.mjs'))});
  const out = (args) => M.outOrNull(M.runOnce('git', ['-C', ${JSON.stringify(REPO)}, ...args]));
  console.log(JSON.stringify([out(['merge-base', ${JSON.stringify(A)}, ${JSON.stringify(C)}]), out(['rev-parse', '--verify', '--quiet', ${JSON.stringify(`${B}^{commit}`)}]), out(['merge-base', ${JSON.stringify(A)}, 'HEAD'])]));
`], { encoding: 'utf8', env: { ...env, PATH: `${BIN}${delimiter}${env.PATH}` } });
t('a new process answers kept questions from the file', JSON.parse(child.stdout || 'null'), [A, B, null]);
t('and starts git only for the ref question', existsSync(LOG) ? readFileSync(LOG, 'utf8').trim().split('\n') : [], [`-C ${REPO} merge-base ${A} HEAD`]);

// Answers another process saved since this one read the file are merged, not overwritten.
const other = JSON.parse(readFileSync(FILE, 'utf8'));
other[`merge-base ${O} ${O}`] = `${O}\n`;
writeFileSync(FILE, JSON.stringify(other));
ask(REPO, 'merge-base', B, B);
await turn();
const merged = JSON.parse(readFileSync(FILE, 'utf8'));
t('a save keeps what another process saved', [merged[`merge-base ${O} ${O}`], merged[`merge-base ${B} ${B}`]], [`${O}\n`, `${B}\n`]);
t('another process\'s answer is used', ask(REPO, 'merge-base', O, O), { out: O, gits: 0 });

// A runner on gitAnswer (desk-ui's and the release step's gitIn) shares the same answers.
const I = await import('../desk/bin/installed.mjs');
const viaGitIn = (...a) => { const n = gits; const r = I.gitIn(REPO)(...a); return { status: r.status, gits: gits - n }; };
t('gitIn answers a kept question without git', viaGitIn('merge-base', '--is-ancestor', A, C), { status: 0, gits: 0 });
t('and keeps a new yes for the next ask', [viaGitIn('merge-base', '--is-ancestor', B, C).gits, viaGitIn('merge-base', '--is-ancestor', B, C)], [1, { status: 0, gits: 0 }]);
t('a no is asked of git each time', [viaGitIn('merge-base', '--is-ancestor', C, B), viaGitIn('merge-base', '--is-ancestor', C, B)], [{ status: 1, gits: 1 }, { status: 1, gits: 1 }]);

// The post-merge watch's `contains` (ship-times ghDeploys) shares the same answers: a merge already in a
// deploy head is asked of git once, a merge not in it each time.
const ST = await import('../desk/bin/ship-times.mjs');
const contains = (shas, head) => { const n = gits; const r = ST.ghDeploys('o/r', REPO, () => '[]').contains(shas, head); return { r, gits: gits - n }; };
t('contains asks git for the head and the ancestry the first time', contains([A], B), { r: true, gits: 2 });
t('and only for the head after, the ancestry kept', contains([A], B), { r: true, gits: 1 });
t('a merge not in the head is asked of git each time', [contains([C], A), contains([C], A)], [{ r: false, gits: 2 }, { r: false, gits: 2 }]);

// An unreadable file is no answer, never an error.
writeFileSync(FILE, '{not json');
t('an unreadable file asks git', ask(REPO, 'merge-base', A, B), { out: A, gits: 1 });

// Only text is an answer, and what is saved beside it stays a plain question to text file.
await turn();
writeFileSync(FILE, JSON.stringify({ [`merge-base ${A} ${B}`]: ['1:2:3', C], [`merge-base ${A} ${C}`]: `${A}\n` }));
t('a value that is not text is no answer', [ask(REPO, 'merge-base', A, B), ask(REPO, 'merge-base', A, C)], [{ out: A, gits: 1 }, { out: A, gits: 0 }]);
await turn();
t('the file stays plain text by question', JSON.parse(readFileSync(FILE, 'utf8')), { [`merge-base ${A} ${C}`]: `${A}\n`, [`merge-base ${A} ${B}`]: `${A}\n` });

// The pass's shOut (gitText): its runner is called only where no answer is kept, a failure is thrown and
// never kept, and a run with its own env, or another command, always runs.
const GA = await import('../desk/bin/git-answers.mjs');
writeFileSync(FILE, '{}');
let runs = 0;
const text = (cmd, args, envOf = null) => GA.gitText(cmd, args, envOf, () => { runs += 1; return cp.execFileSync(cmd, args, { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }); });
const mb = ['-C', REPO, 'merge-base', A, C];
t('gitText runs git the first time, then answers from the kept answer', [text('git', mb).trim(), text('git', mb).trim(), runs], [A, A, 1]);
runs = 0;
const nope = ['-C', REPO, 'merge-base', A, O];
const thrown = () => { try { text('git', nope); return false; } catch { return true; } };
t('gitText throws a failure and asks again next time', [thrown(), thrown(), runs], [true, true, 2]);
runs = 0;
t('gitText with an env set always runs', [text('git', mb, { X: '1' }).trim(), runs], [A, 1]);

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
