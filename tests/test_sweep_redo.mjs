// suite: a sweep PR in conflict rebuilt on its base by its recorded command and check (sweep-redo.mjs rebuildSweep)
// layer: L2
// covers: desk/bin/sweep-redo.mjs
// Each case is a throwaway bare origin and a clone on the sweep PR's branch, with two merges into main
// that conflict with it. The commands run through an injected runner (sh -c in the worktree), except the
// AC5 case, which runs one through with-lock.sh as the pass does. Nothing touches GitHub or your state.
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { rebuildSweep, runCommand } from '../desk/bin/sweep-redo.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

// A fixed identity, and no user or system git config, so the fixture is the same on every machine.
Object.assign(process.env, { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' });
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (dir, file, text) => { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); };

const BRANCH = 'chore/T-1-sort';
const SORT = 'sort -o src/a.ts src/a.ts';
// origin with main holding src/a.ts unsorted; the sweep PR's branch sorted it; then two merges into main
// change the same lines, so the PR conflicts. -> { wt (the ticket's worktree, on the PR's branch), origin, head }
function fixture() {
  const S = scratch('sweep-redo-');
  const origin = join(S, 'origin.git'), seed = join(S, 'seed'), wt = join(S, 'wt');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, seed], { stdio: 'ignore' });
  git(seed, 'checkout', '-q', '-b', 'main');
  write(seed, 'src/a.ts', 'c\nb\n');
  write(seed, 'lib/other.ts', 'other\n');
  git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'base'); git(seed, 'push', '-q', 'origin', 'main');
  git(seed, 'checkout', '-q', '-b', BRANCH);
  write(seed, 'src/a.ts', 'b\nc\n');
  write(seed, 'src/only.ts', 'kept\n');
  git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'sort'); git(seed, 'push', '-q', 'origin', BRANCH);
  // Two merges into main, each through a branch of its own, both on the lines the sweep sorted.
  for (const [name, text] of [['one', 'z\nb\n'], ['two', 'a\nz\nb\n']]) {
    git(seed, 'checkout', '-q', 'main'); git(seed, 'checkout', '-q', '-b', name);
    write(seed, 'src/a.ts', text); git(seed, 'commit', '-q', '-am', name);
    git(seed, 'checkout', '-q', 'main'); git(seed, 'merge', '-q', '--no-ff', '-m', `Merge ${name}`, name);
  }
  git(seed, 'push', '-q', 'origin', 'main');
  execFileSync('git', ['clone', '-q', '-b', BRANCH, origin, wt], { stdio: 'ignore' });
  return { wt, origin, head: git(wt, 'rev-parse', 'HEAD') };
}
// The runner rebuildSweep is given: each command item, by sh in the worktree, recorded with its lock.
const runner = () => {
  const calls = [];
  const run = ({ path, item, lock }) => {
    calls.push([item, lock]);
    const r = spawnSync('sh', ['-c', item], { cwd: path, encoding: 'utf8' });
    return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, stopped: r.status == null };
  };
  return { run, calls };
};
const originHead = (f) => git(f.origin, 'rev-parse', `refs/heads/${BRANCH}`);
const clean = (f) => git(f.wt, 'status', '--porcelain') === '' && git(f.wt, 'rev-parse', 'HEAD') === f.head;

// ---- AC1 base side taken, the command run again, pushed without force ----
{
  const f = fixture();
  const { run, calls } = runner();
  const r = rebuildSweep({ path: f.wt, base: 'main', branch: BRANCH, head: f.head, command: SORT, check: 'grep -qx z src/a.ts', run });
  t('AC1 the rebuild is pushed', j([r.ok, typeof r.pushed, r.changed]), j([true, 'string', ['src/a.ts']]));
  t('AC1 origin\'s branch is at the pushed commit', originHead(f), r.pushed);
  t('AC1 the base was taken whole, and the command sorted it (no line the base removed comes back)', git(f.origin, 'show', `${r.pushed}:src/a.ts`), 'a\nb\nz');
  t('AC1 a file only the PR changed is kept', git(f.origin, 'show', `${r.pushed}:src/only.ts`), 'kept');
  t('AC1 pushed without force: the PR\'s head is an ancestor of it', spawnSync('git', ['-C', f.origin, 'merge-base', '--is-ancestor', f.head, r.pushed]).status, 0);
  t('AC1 and it holds the base', spawnSync('git', ['-C', f.origin, 'merge-base', '--is-ancestor', 'main', r.pushed]).status, 0);
  t('AC1 the command runs with no lock, the check under the test lock', j(calls), j([[SORT, 'nolock'], ['grep -qx z src/a.ts', 'test']]));
  t('AC1 the worktree is left clean at the pushed commit', j([git(f.wt, 'status', '--porcelain'), git(f.wt, 'rev-parse', 'HEAD')]), j(['', r.pushed]));
  const again = rebuildSweep({ path: f.wt, base: 'main', branch: BRANCH, head: r.pushed, command: SORT, check: 'true', run });
  t('AC1 a head that already holds the base and the sweep has nothing to push', j([again.ok, again.pushed, again.changed, originHead(f) === r.pushed]), j([true, null, [], true]));
}

// ---- AC2 the check decides the push ----
{
  const f = fixture();
  const r = rebuildSweep({ path: f.wt, base: 'main', branch: BRANCH, head: f.head, command: SORT, check: 'echo "1 failing"; exit 1', run: runner().run });
  t('AC2 a failing check pushes nothing', j([r.ok, r.reason, r.item, r.output]), j([false, 'check', 'echo "1 failing"; exit 1', '1 failing']));
  t('AC2 origin\'s branch stands at the PR\'s head', originHead(f), f.head);
  t('AC2 the worktree goes back to the PR\'s head, clean', clean(f), true);
  // A check that leaves files behind is cleaned away, and only the commits are pushed.
  const g = fixture();
  const ok = rebuildSweep({ path: g.wt, base: 'main', branch: BRANCH, head: g.head, command: SORT, check: 'echo x > coverage.txt', run: runner().run });
  t('AC2 a passing check is pushed, and what it wrote is not', j([ok.ok, originHead(g) === ok.pushed, git(g.wt, 'status', '--porcelain')]), j([true, true, '']));
}

// ---- AC3 a file outside the sweep's scope ----
{
  const f = fixture();
  const cmd = `${SORT} && echo x > lib/stray.ts && echo y > lib/other.ts`;
  const r = rebuildSweep({ path: f.wt, base: 'main', branch: BRANCH, head: f.head, command: cmd, check: 'true', scope: ['src/'], run: runner().run });
  t('AC3 nothing is pushed, and the files outside the scope are named', j([r.ok, r.reason, r.files]), j([false, 'scope', ['lib/other.ts', 'lib/stray.ts']]));
  t('AC3 origin\'s branch stands', originHead(f), f.head);
  t('AC3 the worktree goes back, clean', clean(f), true);
  const g = fixture();
  const inside = rebuildSweep({ path: g.wt, base: 'main', branch: BRANCH, head: g.head, command: `${SORT} && echo x > lib/stray.ts`, check: 'true', scope: ['lib/'], run: runner().run });
  t('AC3 a file the triage scope names is in it', inside.ok, true);
  // A rename into the scope still changes the file it came from, outside it.
  const h = fixture();
  const renamed = rebuildSweep({ path: h.wt, base: 'main', branch: BRANCH, head: h.head, command: `${SORT} && git mv lib/other.ts src/other.ts`, check: 'true', scope: ['src/'], run: runner().run });
  t('AC3 a rename into the scope names the file it moved out of', j([renamed.reason, renamed.files, originHead(h) === h.head, clean(h)]), j(['scope', ['lib/other.ts'], true, true]));
  // A command that commits its own change is read against the merge, not its own commit.
  const k = fixture();
  const committed = rebuildSweep({ path: k.wt, base: 'main', branch: BRANCH, head: k.head, command: `${SORT} && echo x > lib/stray.ts && git add -A && git commit -qm sweep`, check: 'true', scope: ['src/'], run: runner().run });
  t('AC3 a command that commits a file outside the scope is caught too', j([committed.reason, committed.files, originHead(k) === k.head, clean(k)]), j(['scope', ['lib/stray.ts'], true, true]));
  const m = fixture();
  const ownCommit = rebuildSweep({ path: m.wt, base: 'main', branch: BRANCH, head: m.head, command: `${SORT} && git add -A && git commit -qm sweep`, check: 'true', scope: ['src/'], run: runner().run });
  t('AC3 a command that commits only in-scope files is pushed', j([ownCommit.ok, ownCommit.changed, originHead(m) === ownCommit.pushed]), j([true, ['src/a.ts'], true]));
}

// ---- the pass's deadline: no command runs past it ----
{
  const f = fixture();
  const { run, calls } = runner();
  const at = 1_000_000;
  const none = rebuildSweep({ path: f.wt, base: 'main', branch: BRANCH, head: f.head, command: SORT, check: 'true', run, deadline: at + 60_000, now: () => at, reserve: 0 });
  t('with under two minutes of the pass left nothing is started', j([none.ok, none.reason, none.cut, calls.length, originHead(f) === f.head, clean(f)]), j([false, 'later', null, 0, true, true]));
  const pushRoom = rebuildSweep({ path: f.wt, base: 'main', branch: BRANCH, head: f.head, command: SORT, check: 'true', run, deadline: at + 6 * 60_000, now: () => at });
  t('the push keeps its own time before the deadline: nothing starts that would leave it too little', j([pushRoom.reason, calls.length]), j(['later', 0]));
  const seen = [];
  const stop = ({ item, timeout }) => { seen.push([item, timeout]); return { code: 1, out: '', stopped: true }; };
  const cut = rebuildSweep({ path: f.wt, base: 'main', branch: BRANCH, head: f.head, command: SORT, check: 'true', run: stop, deadline: at + 10 * 60_000 + 0.75, now: () => at, reserve: 0 });
  t('a run is given only what is left of the pass, in whole milliseconds, and one it stops waits for the next pass, naming what it stopped',
    j([cut.reason, cut.cut, seen, originHead(f) === f.head, clean(f)]), j(['later', { reason: 'command', item: SORT }, [[SORT, 10 * 60_000]], true, true]));
  const own = rebuildSweep({ path: f.wt, base: 'main', branch: BRANCH, head: f.head, command: SORT, check: 'true', run: stop, deadline: at + 60 * 60_000, now: () => at, reserve: 0 });
  t('a run stopped at its own bound, with time left, is a failed command', j([own.reason, own.output, seen.at(-1)[1]]), j(['command', 'it did not finish', 30 * 60_000]));
  const thrown = rebuildSweep({ path: f.wt, base: 'main', branch: BRANCH, head: f.head, command: SORT, check: 'true', run: () => { throw new Error('bad timeout'); } });
  t('a runner that throws leaves the worktree at the PR\'s head', j([thrown.reason, thrown.why, originHead(f) === f.head, clean(f)]), j(['error', `\`${SORT}\` could not be run: bad timeout`, true, true]));
  // The real runner, with a deadline as the pass gives one (performance.timeOrigin is fractional).
  const g = fixture();
  const real = rebuildSweep({ path: g.wt, base: 'main', branch: BRANCH, head: g.head, command: SORT, check: 'true',
    // nolock for the check too: this suite already holds the test lock.
    run: (o) => runCommand({ bin: join(REPO, 'desk/bin'), prefix: '' })({ ...o, lock: 'nolock' }), deadline: Date.now() + 10 * 60_000 + 0.5, reserve: 0 });
  t('a fractional deadline runs through spawnSync, and the rebuild is pushed', j([real.ok, originHead(g) === real.pushed]), j([true, true]));
}

// ---- what cannot be tried, or fails, leaves everything as it was ----
{
  const f = fixture();
  const r = rebuildSweep({ path: f.wt, base: 'main', branch: BRANCH, head: f.head, command: 'exit 3', check: 'true', run: runner().run });
  t('a failing command pushes nothing', j([r.ok, r.reason, r.output, originHead(f) === f.head, clean(f)]), j([false, 'command', 'it exited 3', true, true]));
  write(f.wt, 'src/mine.ts', 'x\n');
  const dirty = rebuildSweep({ path: f.wt, base: 'main', branch: BRANCH, head: f.head, command: SORT, check: 'true', run: runner().run });
  t('a worktree with changes of its own is not touched', j([dirty.reason, dirty.why, readFileSync(join(f.wt, 'src/mine.ts'), 'utf8')]), j(['error', 'its worktree has changes of its own: ?? src/mine.ts', 'x\n']));
  const g = fixture();
  const moved = rebuildSweep({ path: g.wt, base: 'main', branch: BRANCH, head: 'b'.repeat(40), command: SORT, check: 'true', run: runner().run });
  t('a worktree not at the PR\'s head is not touched', j([moved.reason, /not the PR's head bbbbbbbbb/.test(moved.why)]), j(['error', true]));
}

// ---- AC5 the command's environment holds no key ----
{
  const f = fixture();
  const keys = { FAKE_API_KEY: 'fake-key-value-one', JIRA_API_TOKEN: 'fake-key-value-two', GH_TOKEN: 'fake-key-value-three', AWS_SECRET_ACCESS_KEY: 'fake-key-value-four' };
  const was = Object.fromEntries(Object.keys(keys).map((k) => [k, process.env[k]]));
  Object.assign(process.env, keys);
  let r;
  try { r = runCommand({ bin: join(REPO, 'desk/bin'), prefix: '' })({ path: f.wt, item: 'env', lock: 'nolock' }); }
  finally { for (const [k, v] of Object.entries(was)) { if (v == null) delete process.env[k]; else process.env[k] = v; } }
  t('AC5 the command ran', r.code, 0);
  t('AC5 no provider, cloud or tracker key is in its environment', Object.keys(keys).filter((k) => r.out.includes(`${k}=`)).join(), '');
  t('AC5 nor any of their values', Object.values(keys).filter((v) => r.out.includes(v)).join(), '');
}

process.exit(fails ? 1 : 0);
