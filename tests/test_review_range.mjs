// suite: review-range (the range a desk-review round from round 2 reads, across a rebase or a base merge)
// layer: L2
// budget: 60 DS-1757 (one case commits and rebases a 220 MiB binary and reads its 283 MiB patch three times; 10 to 15 CPU s on an M5 Mac, 2026-12-21, no CI figure yet)
// covers: skills/desk-review/bin/review-range.mjs
// review-range.mjs narrows a later round to what changed since the previous reviewed head: the new
// commits when the branch only grew, the changed or new patches after a rebase, the fixes after a clean
// base merge, and the whole branch from the merge base whenever it cannot prove the rest was read.
// Each case builds its own throwaway repo, with `main` as the base. Scratch directory only.
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reviewRange } from '../skills/desk-review/bin/review-range.mjs'
import { scratch } from './scratch.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'skills', 'desk-review', 'bin', 'review-range.mjs')
let fails = 0
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`) }

Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' })
const T = scratch('desk-review-range-')
let n = 0

// A repo with main at one commit and the branch `feat` checked out from it.
function repo() {
  const dir = join(T, `r${n++}`)
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  spawnSync('git', ['init', '-q', '-b', 'main', dir])
  const commit = (file, body, msg = file) => { writeFileSync(join(dir, file), body); git('add', file); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD') }
  commit('base.txt', 'base\n')
  git('checkout', '-q', '-b', 'feat')
  const range = (previous, o = {}) => reviewRange({ previous, base: 'main', cwd: dir, fetch: false, ...o })
  const files = (since) => git('diff', '--name-only', `${since}..HEAD`).split('\n').filter(Boolean).sort()
  const onMain = (file, body) => { git('checkout', '-q', 'main'); commit(file, body); git('checkout', '-q', 'feat') }
  return { dir, git, commit, range, files, onMain, head: () => git('rev-parse', 'HEAD') }
}

// The branch only grew: since is the previous head.
{
  const r = repo()
  r.commit('a.txt', 'a\n'); const A = r.commit('b.txt', 'b\n')
  r.commit('fix.txt', 'fix\n')
  const got = await r.range(A)
  t('grew: kind fix, since the previous head', [got.kind, got.since === A], ['fix', true])
  t('grew: reads only the new commit', r.files(got.since), ['fix.txt'])
  t('same head: empty, never a clean review', (await r.range(r.head())).kind, 'empty')
}

// AC1: rebased onto a newer base with one new fix commit on top: only the fix is read.
{
  const r = repo()
  r.commit('a.txt', 'a\n'); const A = r.commit('b.txt', 'b\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('rebase', '-q', 'main')
  const rebasedB = r.head()
  r.commit('fix.txt', 'fix\n')
  const got = await r.range(A)
  t('AC1 rebase + fix: kind rebase', got.kind, 'rebase')
  t('AC1 rebase + fix: since is the rebased last reviewed patch', got.since === rebasedB, true)
  t('AC1 rebase + fix: reads only the fix, not the base or the reviewed patches', r.files(got.since), ['fix.txt'])
  t('AC4 rebase + fix: why names the rebase and the count', /rebased onto main: the first 2 commits are the patches read at [0-9a-f]{7}, so this round reads the 1 changed or new commit after/.test(got.why), true)
}

// A rebase that changed no patch: nothing of the branch's own to read.
{
  const r = repo()
  r.commit('a.txt', 'a\n'); const A = r.commit('b.txt', 'b\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('rebase', '-q', 'main')
  const got = await r.range(A)
  t('rebase, no patch changed: empty', [got.kind, got.since === r.head()], ['empty', true])
}

// AC2: a rebase that modified a patch in the middle, keeping its reviewed lines and adding one: that
// patch and everything after it are read.
{
  const r = repo()
  const f1 = r.commit('a.txt', 'a\n'); r.commit('b.txt', 'b\n'); const A = r.commit('c.txt', 'c\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('checkout', '-q', '-B', 'feat', 'main')
  r.git('cherry-pick', f1)
  const f1New = r.head()
  r.commit('b.txt', 'b\nb more\n', 'b.txt')
  r.commit('c.txt', 'c\n')
  const got = await r.range(A)
  t('AC2 modified patch: kind rebase', got.kind, 'rebase')
  t('AC2 modified patch: since is the last unchanged patch', got.since === f1New, true)
  t('AC2 modified patch: the modified patch and the one after it are read', r.files(got.since), ['b.txt', 'c.txt'])
}

// A rebase that changed the first patch: the whole branch.
{
  const r = repo()
  r.commit('a.txt', 'a\n'); const A = r.commit('b.txt', 'b\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('checkout', '-q', '-B', 'feat', 'main')
  r.commit('a.txt', 'a, reworded\n'); r.commit('b.txt', 'b\n')
  const got = await r.range(A)
  t('rebase changed the first patch: whole from the merge base', [got.kind, got.since === r.git('merge-base', 'main', 'HEAD')], ['whole', true])
}

// A rebase that dropped the last reviewed commit: the whole branch.
{
  const r = repo()
  const f1 = r.commit('a.txt', 'a\n'); const A = r.commit('b.txt', 'b\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('checkout', '-q', '-B', 'feat', 'main')
  r.git('cherry-pick', f1)
  t('rebase dropped a reviewed commit: whole', (await r.range(A)).kind, 'whole')
}

// A rebase that dropped a reviewed commit and added a fix: the drop shows in no later commit, so the
// whole branch is read, not only the fix.
{
  const r = repo()
  const f1 = r.commit('a.txt', 'a\n'); const A = r.commit('guard.txt', 'guard\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('checkout', '-q', '-B', 'feat', 'main')
  r.git('cherry-pick', f1)
  r.commit('fix.txt', 'fix\n')
  const got = await r.range(A)
  t('rebase dropped a reviewed commit, then a fix: whole', [got.kind, /a line a reviewed commit changed in guard\.txt is in no commit this round reads/.test(got.why)], ['whole', true])
}

// A rebase that dropped a reviewed chmod-only commit and added a fix: a mode change has no `@@` hunk,
// yet it is a reviewed change the rebase dropped, so the whole branch is read.
{
  const r = repo()
  const f1 = r.commit('run.sh', 'echo hi\n')
  chmodSync(join(r.dir, 'run.sh'), 0o755); r.git('add', 'run.sh'); r.git('commit', '-q', '-m', 'make run.sh executable'); const A = r.head()
  r.onMain('upstream.txt', 'u\n')
  r.git('checkout', '-q', '-B', 'feat', 'main')
  r.git('cherry-pick', f1)
  r.commit('fix.txt', 'fix\n')
  const got = await r.range(A)
  t('rebase dropped a reviewed chmod-only commit, then a fix: whole', [got.kind, /in run\.sh is in no commit/.test(got.why)], ['whole', true])
}

// A rebase that dropped a reviewed commit adding an empty file: no `@@` hunk either, so whole.
{
  const r = repo()
  const f1 = r.commit('a.txt', 'a\n'); const A = r.commit('empty.txt', '')
  r.onMain('upstream.txt', 'u\n')
  r.git('checkout', '-q', '-B', 'feat', 'main')
  r.git('cherry-pick', f1)
  r.commit('fix.txt', 'fix\n')
  const got = await r.range(A)
  t('rebase dropped a reviewed empty-file commit, then a fix: whole', [got.kind, /in empty\.txt is in no commit/.test(got.why)], ['whole', true])
}

// A rebase that changed the content of a binary file in the first reviewed commit: the patch id must
// see the bytes, so the changed commit is not matched as the one read, and the whole branch is read.
{
  const r = repo()
  r.commit('blob.bin', 'one\0\x01\x02\n'); const A = r.commit('b.txt', 'b\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('checkout', '-q', '-B', 'feat', 'main')
  r.commit('blob.bin', 'two\0\x03\x04\n'); r.commit('b.txt', 'b\n')
  t('rebase changed a binary file in a reviewed patch: whole', (await r.range(A)).kind, 'whole')
}

// A rebase that dropped a reviewed fix to a file and added a commit editing another line of the same
// file: the file is in this round's diff, but the reviewed line is not, so the whole branch is read.
{
  const r = repo()
  const f1 = r.commit('foo.txt', '1\n2\n3\n'); const A = r.commit('foo.txt', '1\ntwo\n3\n', 'fix line 2')
  r.onMain('upstream.txt', 'u\n')
  r.git('checkout', '-q', '-B', 'feat', 'main')
  r.git('cherry-pick', f1)
  r.commit('foo.txt', '1\n2\nthree\n', 'edit line 3')
  const got = await r.range(A)
  t('rebase dropped a reviewed fix, a later commit edits the same file: whole', [got.kind, /in foo\.txt is in no commit/.test(got.why)], ['whole', true])
}

// A rebase that changed only the whitespace of a reviewed patch: the reviewed line is gone, so the
// whole branch is read, never an empty round.
{
  const r = repo()
  const f1 = r.commit('a.txt', 'a\n'); r.commit('b.py', 'if x:\n    run()\n'); const A = r.commit('c.txt', 'c\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('checkout', '-q', '-B', 'feat', 'main')
  r.git('cherry-pick', f1)
  r.commit('b.py', 'if x:\n  run()\n', 'b.py')
  r.commit('c.txt', 'c\n')
  const got = await r.range(A)
  t('whitespace-only change: whole, not empty', [got.kind, got.since === r.git('merge-base', 'main', 'HEAD')], ['whole', true])
}

// A clean merge from the base, then a fix: only the fix is read, never the base's commits.
{
  const r = repo()
  r.commit('a.txt', 'a\n'); const A = r.commit('b.txt', 'b\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('merge', '-q', '--no-edit', 'main')
  const M = r.head()
  r.commit('fix.txt', 'fix\n')
  const got = await r.range(A)
  t('base merge + fix: kind merge, since the merge', [got.kind, got.since === M], ['merge', true])
  t('base merge + fix: reads only the fix', r.files(got.since), ['fix.txt'])
}

// Only base merges since the previous head: nothing of the branch's own to read.
{
  const r = repo()
  const A = r.commit('a.txt', 'a\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('merge', '-q', '--no-edit', 'main')
  t('only base merges: empty', (await r.range(A)).kind, 'empty')
}

// A fix before the base merge would sit outside a range starting at the merge: the whole branch.
{
  const r = repo()
  const A = r.commit('a.txt', 'a\n')
  r.commit('fix.txt', 'fix\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('merge', '-q', '--no-edit', 'main')
  const got = await r.range(A)
  t('fix before the base merge: whole', [got.kind, /a fix sits between/.test(got.why)], ['whole', true])
}

// A merge that resolved a conflict is the branch's own change: the whole branch.
{
  const r = repo()
  const A = r.commit('shared.txt', 'branch\n')
  r.onMain('shared.txt', 'main\n')
  spawnSync('git', ['merge', '-q', '--no-edit', 'main'], { cwd: r.dir })
  writeFileSync(join(r.dir, 'shared.txt'), 'resolved\n')
  r.git('commit', '-q', '-am', 'resolve')
  r.commit('fix.txt', 'fix\n')
  const got = await r.range(A)
  t('conflicted base merge: whole', [got.kind, /resolved conflicts/.test(got.why)], ['whole', true])
}

// AC3: a previous head that cannot be found, or a partial previous round: the whole branch.
{
  const r = repo()
  r.commit('a.txt', 'a\n'); const A = r.commit('b.txt', 'b\n')
  r.commit('fix.txt', 'fix\n')
  const mb = r.git('merge-base', 'main', 'HEAD')
  const gone = await r.range('f'.repeat(40))
  t('AC3 missing previous head: whole from the merge base', [gone.kind, gone.since === mb], ['whole', true])
  t('AC4 missing previous head: why says so', /cannot be found/.test(gone.why), true)
  const partial = await r.range(A, { partial: true })
  t('partial previous round: whole', [partial.kind, /was partial/.test(partial.why)], ['whole', true])

  const cli = spawnSync(process.execPath, [SCRIPT, A, '--base', 'main'], { cwd: r.dir, encoding: 'utf8' })
  const printed = JSON.parse(cli.stdout || '{}')
  t('cli: prints the range as JSON', [cli.status, printed.kind, printed.since === A], [0, 'fix', true])
  const bad = spawnSync(process.execPath, [SCRIPT, 'abc', '--base', 'main'], { cwd: r.dir, encoding: 'utf8' })
  t('cli: a short SHA is refused, exit 2', [bad.status, /full 40-character SHA/.test(bad.stderr)], [2, true])
}

// A rebased branch whose patches pass 256 MB, more than a spawn buffer holds: the patch ids are read
// as a stream, so the round still gets its range. The large binary is stored uncompressed
// (core.compression 0), which keeps the fixture quick and its patch a third larger than the file.
{
  const r = repo()
  r.git('config', 'core.compression', '0')
  r.commit('a.txt', 'a\n')
  r.onMain('upstream.txt', 'u\n')
  const big = r.commit('big.bin', Buffer.alloc(220 * 1024 * 1024)); const A = r.commit('b.txt', 'b\n')
  const buffered = spawnSync('git', ['log', '-p', '--binary', '--no-walk', '--format=commit %H', big], { cwd: r.dir, maxBuffer: 256 * 1024 * 1024 })
  t('large patch: the fixture passes a 256 MB buffer', buffered.error?.code, 'ENOBUFS')
  r.git('rebase', '-q', 'main')
  const rebasedB = r.head()
  r.commit('fix.txt', 'fix\n')
  const got = await r.range(A)
  t('large patch: kind rebase, since the rebased last reviewed patch', [got.kind, got.since === rebasedB], ['rebase', true])
  t('large patch: reads only the fix', r.files(got.since), ['fix.txt'])
}

// A git call that fails names what stopped it, never an empty reason: the buffer it overflowed, the
// signal that killed it, or its exit status when it printed nothing.
{
  const r = repo()
  r.commit('a.txt', `${'a'.repeat(1 << 20)}\n`); const A = r.commit('b.txt', 'b\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('rebase', '-q', 'main')
  r.commit('fix.txt', 'fix\n')
  const message = async (f) => { try { await f(); return '' } catch (e) { return e.message } }
  t('a buffer overflow is named ENOBUFS', /: ENOBUFS, git wrote more than this tool buffers$/.test(await message(() => r.range(A, { maxBuffer: 8 }))), true)

  // A git that stands in for the real one on `git log`, killed or failed without a word, or on
  // `git patch-id`, gone before a late `git log` writes the megabyte of patches it was to read.
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  const shim = join(T, 'shim')
  mkdirSync(shim)
  writeFileSync(join(shim, 'git'), `#!/bin/sh\ncase "$1:$FAKE_GIT" in log:kill) kill -KILL $$ ;; log:exit) exit 3 ;; log:id-gone) sleep 1 ;; patch-id:id-gone) exit 4 ;; esac\nexec '${realGit}' "$@"\n`, { mode: 0o755 })
  const cli = (mode) => spawnSync(process.execPath, [SCRIPT, A, '--base', 'main'], { cwd: r.dir, encoding: 'utf8', timeout: 30000, env: { ...process.env, PATH: `${shim}:${process.env.PATH}`, FAKE_GIT: mode } })
  const killed = cli('kill')
  t('cli: git log killed names the signal, exit 2', [killed.status, killed.stderr], [2, "review-range.mjs: cannot read the branch's patches: git was killed by SIGKILL\n"])
  const silent = cli('exit')
  t('cli: git log failing with no message names its status, exit 2', [silent.status, silent.stderr], [2, "review-range.mjs: cannot read the branch's patches: git exited 3\n"])
  const idGone = cli('id-gone')
  t('cli: git patch-id gone early ends the run with its status, never a wait on git log, exit 2', [idGone.status, idGone.stderr], [2, 'review-range.mjs: git patch-id failed: git exited 4\n'])
  t('cli: the stand-in git leaves a working run alone', JSON.parse(cli('').stdout || '{}').kind, 'rebase')
}

console.log(fails ? `\n${fails} failed` : '\nall passed')
process.exit(fails ? 1 : 0)
