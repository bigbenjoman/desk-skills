// suite: review-range (the range a desk-review round from round 2 reads, across a rebase or a base merge)
// layer: L2
// budget: 60 DS-1757 (one case commits and rebases a 220 MiB binary and reads its 283 MiB patch three times; 10 to 15 CPU s on an M5 Mac, 2026-12-21, no CI figure yet)
// covers: skills/desk-review/bin/review-range.mjs desk/bin/review-range-replay.mjs
// review-range.mjs narrows a later round to what changed since the previous reviewed head: the new
// commits when the branch only grew, the changed or new patches after a rebase, the fixes after a clean
// base merge, and the whole branch from the merge base whenever it cannot prove the rest was read.
// review-range-replay.mjs then replays past rounds that read the whole branch against the fixes alone.
// Each case builds its own throwaway repo, with `main` as the base. Scratch directory only.
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reviewRange } from '../skills/desk-review/bin/review-range.mjs'
import { fixSpans, placeOf, replayRepo, replayText } from '../desk/bin/review-range-replay.mjs'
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

// ---- DS-2039: the replay (desk/bin/review-range-replay.mjs)
const numbered = (n, o = {}) => `${Array.from({ length: n }, (_, i) => o[i + 1] ?? `line ${i + 1}`).join('\n')}\n`
// A reviewed branch of a 40-line file, a fix, a clean merge of main and another fix, as { r, A, F, M, H, live }:
// the reviewed head, each commit after it, and the range a live review reads there.
async function aroundMerge() {
  const r = repo()
  r.commit('app.txt', numbered(40)); const A = r.commit('other.txt', numbered(3))
  const F = r.commit('app.txt', numbered(40, { 5: 'fixed 5' }), 'fix one')
  r.onMain('upstream.txt', 'u\n')
  r.git('merge', '-q', '--no-edit', 'main')
  const M = r.head()
  r.commit('app.txt', numbered(41, { 5: 'fixed 5' }), 'fix two')
  const H = r.commit('late.txt', numbered(2))
  return { r, A, F, M, H, live: await r.range(A) }
}
const spansOf = (r, previous, o = {}) => fixSpans({ previous, head: r.head(), since: r.git('merge-base', 'main', 'HEAD'), base: 'main', cwd: r.dir, fetch: false, ...o })
const around = await aroundMerge()

{
  const { r, A, F, M, H, live } = around
  t('DS-2039 AC6: a live review of that history still reads the whole branch', [live.kind, live.since === r.git('merge-base', 'main', 'HEAD'), /: a fix sits between [0-9a-f]{7} and the base merge [0-9a-f]{7}$/.test(live.why)], ['whole', true, true])
  const got = spansOf(r, A)
  t('DS-2039 AC1: both fix spans, in order', got.spans.map((s) => [s.from, s.to, s.commits, s.files]), [[A, F, 1, ['app.txt']], [M, H, 2, ['app.txt', 'late.txt']]])
  const at = (where) => placeOf(where, got, { head: H, cwd: r.dir })
  t('DS-2039 AC3: a line either fix shows, its context included, is inside', ['app.txt:5', 'app.txt:8', 'app.txt:41', 'late.txt:1', 'app.txt:9-38'].map(at), Array(5).fill('inside'))
  t('DS-2039 AC3: another line of the same file, or a file no fix touched, is outside', ['app.txt:20', 'app.txt:9-37', 'other.txt:2', 'upstream.txt:1'].map(at), Array(4).fill('outside'))
  t('DS-2039 AC4: a finding with no line, or none at that head, has no place', [undefined, 'app.txt', 'app.txt:42', 'gone.txt:1', 'app.txt:0', 'app.txt:5 and more'].map(at), Array(6).fill(null))

  // The base moving on after the round changes nothing: it is read as it was then.
  r.onMain('later.txt', 'l\n')
  t('DS-2039 a base that moved on since gives the same spans', spansOf(r, A).spans, got.spans)
  t('DS-2039 AC2: a partial earlier round needs the whole branch', /was partial$/.test(spansOf(r, A, { partial: true }).whole), true)
  t('DS-2039 AC2: missing history needs the whole branch', [{ previous: 'f'.repeat(40) }, { head: 'e'.repeat(40) }].map((o) => spansOf(r, A, o).whole), ['the commit fffffff cannot be found', 'the commit eeeeeee cannot be found'])
}

// AC2: a merge that resolved a conflict, in a branch with a fix before it.
{
  const r = repo()
  const A = r.commit('shared.txt', 'branch\n')
  r.commit('fix.txt', 'fix\n')
  r.onMain('shared.txt', 'main\n')
  spawnSync('git', ['merge', '-q', '--no-edit', 'main'], { cwd: r.dir })
  writeFileSync(join(r.dir, 'shared.txt'), 'resolved\n')
  r.git('commit', '-q', '-am', 'resolve')
  r.commit('fix2.txt', 'fix\n')
  t('DS-2039 AC2: a merge that resolved a conflict needs the whole branch', /^the base merge [0-9a-f]{7} resolved conflicts or changed files of its own$/.test(spansOf(r, A).whole), true)
}

// AC2: a merge with no conflict that carries a change of its own.
{
  const r = repo()
  const A = r.commit('a.txt', 'a\n')
  r.commit('fix.txt', 'fix\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('merge', '-q', '--no-commit', '--no-ff', 'main')
  writeFileSync(join(r.dir, 'a.txt'), 'slipped in\n')
  r.git('commit', '-q', '-am', 'merge main')
  t('DS-2039 AC2: a merge that changed files of its own needs the whole branch', /changed files of its own$/.test(spansOf(r, A).whole), true)
}

// AC2: a fix and the base changing different lines of one file merge cleanly, yet neither span shows both,
// whichever side of the merge the fix is on.
for (const side of ['before', 'after']) {
  const r = repo()
  r.onMain('both.txt', numbered(30))
  r.git('merge', '-q', '--ff-only', 'main')
  const A = r.commit('a.txt', 'a\n')
  const fix = () => r.commit('both.txt', numbered(30, { 2: 'fixed', ...(side === 'after' ? { 28: 'base' } : {}) }), 'fix')
  if (side === 'before') fix(); else r.commit('fix.txt', 'fix\n')
  r.onMain('both.txt', numbered(30, { 28: 'base' }))
  r.git('merge', '-q', '--no-edit', 'main')
  if (side === 'after') fix(); else r.commit('fix.txt', 'fix\n')
  t(`DS-2039 AC2: a file changed by both the base and a fix ${side} the merge needs the whole branch`, spansOf(r, A).whole, 'both.txt changed in both a fix and main')
}

// AC2: the base edits a file under the name it had before the branch renamed it, and git carries that edit to
// the new name a fix also changed.
{
  const r = repo()
  r.onMain('old.txt', numbered(30))
  r.git('merge', '-q', '--ff-only', 'main')
  r.git('mv', 'old.txt', 'new.txt')
  r.git('commit', '-q', '-m', 'rename')
  const A = r.head()
  r.commit('new.txt', numbered(30, { 2: 'fixed' }), 'fix')
  r.onMain('old.txt', numbered(30, { 28: 'base' }))
  r.git('merge', '-q', '--no-edit', 'main')
  r.commit('fix.txt', 'fix\n')
  t('DS-2039 AC2: the merge carried the base edit to the new name', r.git('show', 'HEAD:new.txt').split('\n')[27], 'base')
  t('DS-2039 AC2: a renamed file changed by both a fix and the base needs the whole branch', spansOf(r, A).whole, 'new.txt changed in both a fix and main')
}

// A rebased branch has no spans to read.
{
  const r = repo()
  const A = r.commit('a.txt', 'a\n')
  r.onMain('upstream.txt', 'u\n')
  r.git('rebase', '-q', 'main')
  r.commit('fix.txt', 'fix\n')
  t('DS-2039 a rebased branch needs the whole branch', /^the branch was rebased since /.test(spansOf(r, A).whole), true)
}

// The recorded rounds: worker logs holding each round's review-range.mjs call and its results file as the
// worker wrote and edited it, beside the findings line the pass recorded.
{
  const { r, A, H, live } = around
  const state = join(T, 'state')
  for (const d of ['logs', 'workers']) mkdirSync(join(state, d), { recursive: true })
  const NOW = Date.parse('2026-12-20T12:00:00Z')
  let ids = 0
  const call = (name, input, output) => {
    const id = `t${++ids}`
    return [{ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: output }] } }]
  }
  const ranged = (range, flags = '') => call('Bash', { command: `node ~/.agents/skills/desk-review/bin/review-range.mjs ${A} --base origin/main${flags}` }, JSON.stringify(range))
  const file = (run) => `/w/desk-review-results-${run}.json`
  const seats = [{ role: 'correctness', vendor: 'claude', status: 'ran' }, { role: 'tests', vendor: 'claude', status: 'shadow' }]
  const finding = (id, severity, where, o = {}) => ({ id, seat: 'correctness', severity, ...(where ? { where } : {}), result: 'CONFIRMED', refuted_by: 'codex', ...o })
  const results = (range, findings, o = {}) => ({ sha: H, round: 2, gaps: 0, skipped_files: 0, since: range.since, range: { kind: range.kind, why: range.why }, seats, findings, ...o })
  const ticket = (key, events, rows) => {
    writeFileSync(join(state, 'logs', `${key}.log`), events.flat().map((e) => `${JSON.stringify(e)}\n`).join(''))
    writeFileSync(join(state, 'workers', `${key}.findings.jsonl`), rows.map((row) => `${JSON.stringify({ ticket: key, round: 2, reviewer: 'pr', head: H, p0: 0, p1: 0, p2: 0, fixed: 0, carried: false, at: '2026-12-19T12:00:00Z', ...row })}\n`).join(''))
  }
  const wrote = (run, body) => call('Write', { file_path: file(run), content: JSON.stringify(body) }, 'ok')
  const partial = { ...live, why: 'whole branch: the previous round was partial' }
  const narrow = { since: A, kind: 'fix', why: 'the branch only grew' }

  // One inside, two outside, one of them confirmed only by a later edit; then a finding with no line, one no
  // refuter answered, one rejected, one of a shadow seat, a duplicate and a P2, none of which is listed.
  const open = results(live, [finding('F1', 'P0', 'app.txt:5'), finding('F2', 'P1', 'app.txt:20'), finding('F3', 'P1', 'other.txt:2', { result: 'PENDING' }), finding('F4', 'P1'),
    { id: 'F5', seat: 'correctness', severity: 'P1', where: 'other.txt:1', result: 'UNREFUTED' }, finding('F6', 'P0', 'other.txt:1', { result: 'REJECTED' }),
    finding('F7', 'P0', 'other.txt:3', { seat: 'tests' }), finding('F8', 'P1', 'app.txt:20', { result: 'DUPLICATE', duplicate_of: 'F2' }), finding('F9', 'P2', 'other.txt:1')])
  ticket('ACME-1', [ranged(live), wrote('one', open), call('Edit', { file_path: file('one'), old_string: '"PENDING"', new_string: '"CONFIRMED"' }, 'ok')],
    [{ review_run: 'one', p0: 1, p1: 4, p2: 1 }, { review_run: 'one', reviewer: 'self', p0: 1, p1: 4, p2: 1 }])
  ticket('ACME-2', [ranged(partial, ' --partial'), wrote('two', results(partial, []))], [{ review_run: 'two' }])
  ticket('ACME-3', [ranged(narrow), wrote('three', results(narrow, []))], [{ review_run: 'three' }, { round: 1 }, { round: 3, carried: true }, { round: 4, at: '2026-11-01T12:00:00Z' }])
  // Records that do not match exactly, one a round.
  const lost = finding('F1', 'P0', 'other.txt:2')
  ticket('ACME-4', [ranged(live), wrote('counts', results(live, [lost]))], [{ review_run: 'counts' }])
  ticket('ACME-5', [wrote('nocall', results(live, [lost]))], [{ review_run: 'nocall', p0: 1 }])
  ticket('ACME-6', [ranged(live), wrote('edit', results(live, [lost])), call('Edit', { file_path: file('edit'), old_string: 'not there', new_string: 'x' }, 'ok')], [{ review_run: 'edit', p0: 1 }])
  ticket('ACME-7', [ranged(live), wrote('else', results(live, [lost]))], [{ review_run: 'another', p0: 1 }])
  ticket('ACME-8', [ranged(live), wrote('norange', results(live, [], { range: undefined }))], [{ review_run: 'norange' }])

  const days = 21
  const got = replayRepo({ name: 'acme/app', root: r.dir, batches: [{ state, queue: join(state, 'queue.json') }], since: NOW - days * 86400000, fetch: false })
  t('DS-2039 AC3: the round is replayed once, listing each confirmed P0 and P1 outside its spans', got.spans.map((s) => [s.ticket, s.round, s.previous === A, s.spans.length, s.confirmed, s.outside.map((f) => f.id)]), [['ACME-1', 2, true, 2, 3, ['F2', 'F3']]])
  t('DS-2039 AC4: a finding with no line is counted apart, and one never refuted is left out', [got.unplaced, got.unrefuted], [1, 1])
  t('DS-2039 AC2: a round after a partial one is listed as needing the whole branch', got.whole.map((w) => [w.ticket, /was partial$/.test(w.why)]), [['ACME-2', true]])
  t('DS-2039 a round that read a narrower range, or carried a verdict, is not replayed', got.other, 2)
  t('DS-2039 AC4: each round whose records do not match is counted apart, with why', got.unmatched, [
    'its results give other counts than its recorded line', 'the call that gave its range is in no worker log', 'its results are in no worker log', 'its results are in no worker log', 'its results name no range'])

  const text = replayText({ repos: [got], days, now: NOW })
  const lines = text.split('\n')
  const s7 = (sha) => sha.slice(0, 7)
  const from = lines.indexOf('  acme/app ACME-1 round 2')
  t('DS-2039 AC1: the report prints both spans in order beside the whole-branch range', lines.slice(from + 1, from + 4),
    [`    whole branch, as read: ${s7(live.since)}..${s7(H)}`, `    fix span 1: ${s7(A)}..${s7(around.F)} (1 commit)`, `    fix span 2: ${s7(around.M)}..${s7(H)} (2 commits)`])
  t('DS-2039 AC3: and the findings outside them', lines.slice(from + 4, from + 6), ['    outside: P1 app.txt:20 (correctness, F2)', '    outside: P1 other.txt:2 (correctness, F3)'])
  t('DS-2039 AC4: and what did not match, apart', [text.includes('Not matched exactly, and in no figure above:\n  rounds: 5\n'), text.includes('    its results are in no worker log: 2\n'), text.includes('that name no line at their head: 1')], [true, true, true])
  const caveat = 'does not show the shorter range is safe'
  t('DS-2039 AC5: the report says a clean result is not proof, with rounds and with none', [text, replayText({ repos: [], days, now: NOW })].map((x) => x.includes(caveat)), [true, true])

  const REPLAY = join(ROOT, 'desk', 'bin', 'review-range-replay.mjs')
  const home = join(T, 'home')
  mkdirSync(home)
  const env = Object.fromEntries(Object.entries({ ...process.env, HOME: home }).filter(([k]) => !/^(DESK|AUTOPILOT|CLAUDE)_|^XDG_/.test(k)))
  const run = (...args) => spawnSync(process.execPath, [REPLAY, ...args], { cwd: home, encoding: 'utf8', env })
  const ran = run()
  t('DS-2039 AC5: cli: it says so', [ran.status, ran.stdout.includes(caveat)], [0, true])
  t('DS-2039 cli: a bad --days is a usage error', run('--days', 'x').status, 2)
}

console.log(fails ? `\n${fails} failed` : '\nall passed')
process.exit(fails ? 1 : 0)
