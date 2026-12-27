#!/usr/bin/env node
// Which range a round from round 2 reads: from the previous round's reviewed head to HEAD when the
// branch only grew, and across a rebase or a base merge only the commits that changed since, so a
// later round never re-reads the whole branch for a small fix. Falls back to the merge base with the
// base, the whole branch, whenever it cannot prove the rest was already read.
//
//   node review-range.mjs <previous reviewed SHA> --base origin/<base> [--partial]
//
// Prints one JSON object: { "since": "<full SHA>", "kind": "<kind>", "why": "<one line>" }, the
// results file's `since` and `range`. Exit 2 when the arguments or git fail.
//
//   fix      the branch only grew since the previous head: since is that head
//   rebase   a rebase kept the branch's first commits as the same patches, byte for byte, and dropped
//            none of the reviewed ones: since is the last of them, so every changed patch (git
//            range-diff's modified ones) and every new commit is read
//   merge    only clean merges of the base sit between the previous head and the fixes after them:
//            since is the last such merge
//   whole    anything else: since is the merge base, and `why` says what forced it
//   empty    nothing of the branch's own changed (a rebase with no patch changed, or only base
//            merges): since is HEAD, and the round is a stated stop, never a clean review
//
// --partial says the previous verdict was partial, so that round never read part of the branch and
// this one reads it whole.
//
// The patches and diffs it compares are read as streams, so a branch of any size gets a range. A git
// call that fails is named with what stopped it: ENOBUFS, a signal, git's own message or its status.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

class RangeFail extends Error {}
const no = (m) => { throw new RangeFail(m) }
const short = (s) => s.slice(0, 7)
const plural = (c, one, many = `${one}s`) => `${c} ${c === 1 ? one : many}`

// Why a git call failed, never empty: what stopped it (a spawn error, as ENOBUFS when its output
// passed the buffer, or a signal), else what it printed, else its exit status.
const failed = (r) => !!r.error || r.status !== 0
function cause(r) {
  const said = String(r.stderr ?? '').trim()
  if (r.error) return r.error.code === 'ENOBUFS' ? 'ENOBUFS, git wrote more than this tool buffers' : r.error.code || r.error.message
  if (r.signal) return `git was killed by ${r.signal}${said ? `: ${said}` : ''}`
  return said || `git exited ${r.status}`
}

// A git call whose output is read as it comes, so no buffer bounds it: `child` to read or pipe from,
// and `done`, which resolves, never rejects, to what failed() and cause() read.
function stream(cwd, args, stdin = 'ignore') {
  const child = spawn('git', args, { cwd, stdio: [stdin, 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (d) => { if (stderr.length < 65536) stderr += d })
  const done = new Promise((resolve) => {
    child.on('error', (error) => resolve({ error, stderr }))
    child.on('close', (status, signal) => resolve({ status, signal, stderr }))
  })
  return { child, done }
}

// Git calls in `cwd` read whole: `git` the call itself, `ok` whether it exited 0, and `out` its trimmed
// output, which throws `what` and the cause where it failed. maxBuffer bounds each (SHAs, commit lists, a
// merge's tree), none of which grows with the size of the branch's patches.
export function gitIn(cwd, maxBuffer = 256 * 1024 * 1024) {
  const git = (args) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer })
  const ok = (args) => git(args).status === 0
  const out = (args, what) => {
    const r = git(args)
    if (failed(r)) no(`${what}: ${cause(r)}`)
    return r.stdout.trim()
  }
  return { git, ok, out }
}

// Why the merge commit `line` (its SHA, then its parents) is not a clean merge of the base, whose tip is
// `baseTip` and name `base`, or null where it is one: git's own merge of its parents gives its tree.
export function mergeFault({ git, ok, out }, line, { base, baseTip }) {
  const [sha, , second] = line
  if (line.length > 3 || !ok(['merge-base', '--is-ancestor', second, baseTip])) return `${short(sha)} merges something other than ${base}`
  const auto = git(['merge-tree', '--write-tree', `${sha}^1`, `${sha}^2`])
  if (auto.status !== 0 || auto.stdout.split('\n')[0] !== out(['rev-parse', `${sha}^{tree}`], 'cannot read a merge tree')) {
    return `the base merge ${short(sha)} resolved conflicts or changed files of its own`
  }
  return null
}

export async function reviewRange({ previous, base, partial = false, cwd = process.cwd(), fetch = true, maxBuffer }) {
  const g = gitIn(cwd, maxBuffer)
  const { git, ok, out } = g
  const commit = (ref) => out(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], `${ref} is not a commit here`)
  const list = (args) => out(['rev-list', ...args], 'cannot list commits').split('\n').filter(Boolean)

  if (!/^[0-9a-f]{40}$/.test(String(previous ?? ''))) no('the previous reviewed SHA must be the full 40-character SHA')
  if (!base) no('--base names the base, as origin/main')
  const tip = commit('HEAD')
  const baseTip = commit(base)
  const mb = out(['merge-base', baseTip, tip], `${short(tip)} shares no history with ${base}`)
  const whole = (why) => ({ since: mb, kind: 'whole', why: `whole branch from the merge base ${short(mb)}: ${why}` })

  if (partial) return whole(`the previous round at ${short(previous)} was partial, so part of the branch was never read`)
  // A head force-pushed away may still be on the remote, which keeps it until it is collected.
  if (!ok(['cat-file', '-e', `${previous}^{commit}`]) && fetch) git(['fetch', '--quiet', 'origin', previous])
  if (!ok(['cat-file', '-e', `${previous}^{commit}`])) return whole(`the previous reviewed head ${short(previous)} cannot be found`)
  if (previous === tip) return { since: tip, kind: 'empty', why: `the head ${short(tip)} is the one the previous round reviewed` }

  if (ok(['merge-base', '--is-ancestor', previous, tip])) {
    const chain = list(['--first-parent', '--reverse', '--parents', `${previous}..${tip}`]).map((l) => l.split(' '))
    const merges = chain.filter((c) => c.length > 2)
    if (!merges.length) return { since: previous, kind: 'fix', why: `the branch only grew since ${short(previous)}: ${plural(chain.length, 'new commit')}` }
    // Only a run of base merges straight after the previous head can be stepped over: a fix before
    // one would sit outside the range, and a merge that resolved anything is the branch's own change.
    let last = -1
    for (const [i, line] of chain.entries()) {
      if (line.length <= 2) break
      const fault = mergeFault(g, line, { base, baseTip })
      if (fault) return whole(fault)
      last = i
    }
    if (merges.length > last + 1) return whole(`a fix sits between ${short(previous)} and the base merge ${short(merges.at(-1)[0])}`)
    const since = chain[last][0]
    if (last === chain.length - 1) return { since: tip, kind: 'empty', why: `only merges of ${base} since ${short(previous)}` }
    return { since, kind: 'merge', why: `${base} was merged in at ${short(since)} with no conflict resolved, so this round reads the ${plural(chain.length - 1 - last, 'commit')} after it` }
  }

  // Rebased: the previous head is not on this branch. The branch's commits that are the same patches
  // (whitespace included), in the same order, as the reviewed branch's first commits were read; from
  // the first that is not, every commit is read, a modified patch and anything after it.
  const oldMb = git(['merge-base', baseTip, previous])
  if (oldMb.status !== 0) return whole(`the previous reviewed head ${short(previous)} shares no history with ${base}`)
  const range = (from, to) => list(['--reverse', '--parents', `${from}..${to}`]).map((l) => l.split(' '))
  const before = range(oldMb.stdout.trim(), previous)
  const now = range(mb, tip)
  if ([...before, ...now].some((c) => c.length > 2)) return whole('the branch was rebased and has a merge commit, whose changes cannot be matched patch by patch')
  const ids = await patchIds([...before, ...now].map((c) => c[0]), cwd)
  let same = 0
  while (same < before.length && same < now.length && ids.get(now[same][0]) && ids.get(now[same][0]) === ids.get(before[same][0])) same++
  if (same === 0) return whole(`the branch was rebased and its first commit ${short(now[0]?.[0] ?? tip)} is not a patch the previous round read`)
  if (same === now.length) {
    if (same < before.length) return whole(`the branch was rebased and dropped ${plural(before.length - same, 'reviewed commit')} from its end`)
    return { since: tip, kind: 'empty', why: `the branch was rebased onto ${base} with every patch unchanged since ${short(previous)}` }
  }
  const since = now[same - 1][0]
  // A reviewed change the rebase dropped or trimmed shows in no later commit, yet the matched commits
  // were reviewed beside it. So every line the unmatched reviewed commits added or removed must still
  // be added or removed, in the same file, in this round's diff; one that is not reads the whole branch.
  if (same < before.length) {
    const lost = missingLines(await changedLines(before[same - 1][0], previous, cwd), await changedLines(since, tip, cwd))
    if (lost) return whole(`the branch was rebased and a line a reviewed commit changed in ${lost} is in no commit this round reads, so a reviewed change was dropped or undone`)
  }
  return { since, kind: 'rebase', why: `rebased onto ${base}: the first ${plural(same, 'commit')} are the patches read at ${short(previous)}, so this round reads the ${plural(now.length - same, 'changed or new commit')} after ${short(since)}` }
}

// Every added and removed line of `from..to`, counted per file and sign, and every mode change, file
// added or deleted, or binary change, which has no `@@` hunk (a chmod, an empty file), as its header
// line. Binary files read as text, so none slips past as "Binary files differ". The diff is read as a
// stream and an added or removed line is kept as its digest, so neither the diff nor a line of any
// length is held in memory.
const HEADER_CHANGE = /^(old mode|new mode|new file mode|deleted file mode|Binary files) /
async function changedLines(from, to, cwd) {
  const { child, done } = stream(cwd, ['diff', '--no-color', '--no-ext-diff', '--no-renames', '--text', '-U0', from, to])
  const lines = new Map()
  const count = (key) => lines.set(key, (lines.get(key) ?? 0) + 1)
  let file = ''
  let header = false
  // The line being read: the digest so far of an added or removed one, else its bytes (a header or
  // hunk line, which is short).
  let hash = null
  let text = null
  const part = (bytes) => {
    if (!hash && !text) {
      if (!header && (bytes[0] === 0x2b || bytes[0] === 0x2d)) hash = createHash('sha256')
      else text = []
    }
    if (hash) hash.update(bytes)
    else text.push(bytes)
  }
  const end = () => {
    if (hash) count(`${file}\n${hash.digest('hex')}`)
    else if (text) {
      const l = Buffer.concat(text).toString()
      if (l.startsWith('diff --git ')) { file = l; header = true }
      else if (l.startsWith('@@')) header = false
      else if (header && HEADER_CHANGE.test(l)) count(`${file}\n${l}`)
    }
    hash = text = null
  }
  child.stdout.on('data', (chunk) => {
    let at = 0
    for (let nl; (nl = chunk.indexOf(0x0a, at)) !== -1; at = nl + 1) {
      if (nl > at) part(chunk.subarray(at, nl))
      end()
    }
    if (at < chunk.length) part(chunk.subarray(at))
  })
  const r = await done
  end()
  if (failed(r)) no(`cannot read a diff: ${cause(r)}`)
  return lines
}

// The first file with a changed line `want` has more often than `have`, or null.
function missingLines(want, have) {
  for (const [key, n] of want) if ((have.get(key) ?? 0) < n) return key.split('\n')[0].replace(/^diff --git a\/(.*) b\/.*$/, '$1')
  return null
}

// Each commit's patch id, whitespace and binary bytes included (--verbatim, --binary), or none for a
// commit with no hunk (a mode-only change). The patches are piped from git log to git patch-id, never
// held, so their size has no limit. Throws when git fails.
async function patchIds(shas, cwd) {
  const ids = new Map()
  if (!shas.length) return ids
  const log = stream(cwd, ['log', '-p', '--binary', '--no-walk=unsorted', '--format=commit %H', ...shas])
  const id = stream(cwd, ['patch-id', '--verbatim'], 'pipe')
  // Either one ending ends the other, so neither waits on a pipe nobody reads or writes: a patch-id
  // gone before the log's last byte stops the log, and a log that is gone closes patch-id's input.
  id.child.stdin.on('error', () => {})
  id.done.then(() => { if (!log.child.stdout.readableEnded) { log.child.stdout.destroy(); log.child.kill() } })
  log.done.then(() => id.child.stdin.end())
  log.child.stdout.pipe(id.child.stdin)
  let stdout = ''
  id.child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d })
  const [logged, r] = await Promise.all([log.done, id.done])
  if (failed(r)) no(`git patch-id failed: ${cause(r)}`)
  if (failed(logged)) no(`cannot read the branch's patches: ${cause(logged)}`)
  for (const line of stdout.split('\n')) {
    const [id, sha] = line.split(' ')
    if (id && sha) ids.set(sha, id)
  }
  return ids
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
})()
if (isMain) {
  try {
    const args = process.argv.slice(2)
    const opt = { partial: false }
    const rest = []
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--partial') opt.partial = true
      else if (args[i] === '--base') opt.base = args[++i]
      else rest.push(args[i])
    }
    if (rest.length !== 1) no('usage: review-range.mjs <previous reviewed SHA> --base origin/<base> [--partial]')
    process.stdout.write(`${JSON.stringify(await reviewRange({ previous: rest[0], ...opt }))}\n`)
  } catch (e) {
    process.stderr.write(`review-range.mjs: ${e.message}\n`)
    process.exit(2)
  }
}
