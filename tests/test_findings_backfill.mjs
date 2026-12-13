// suite: findings backfill (recover the review rounds the findings log is missing)
// layer: L1
// findings-backfill.mjs over the checked-in state in fixtures/findings-backfill, read back through the
// levers evaluation's own reading of a ticket's outcomes. No git, no GitHub: the PR's reviews are handed in.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backfill, backfillTicket, postedVerdicts, report } from '../desk/bin/findings-backfill.mjs'
import { findingsPath, latestPrFindings, openGaps, recordFindings, roundRows, runsPath } from '../desk/bin/findings.mjs'
import { withOutcomes } from '../desk/bin/levers-evaluate.mjs'
import { scratch } from './scratch.mjs'

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'findings-backfill')
let fails = 0
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`) }

const dir = scratch('findings-backfill-')
cpSync(FIXTURE, dir, { recursive: true })
const state = join(dir, 'state')
const batches = [{ name: null, queue: join(dir, 'queue.json'), state }]
const jsonl = (p) => (existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const KEYS = Array.from({ length: 8 }, (_, i) => `F-${i + 1}`)
const read = () => Object.fromEntries(withOutcomes(KEYS.map((key) => ({ key, batch: null, state: 'done', merged_at: '2026-12-05T10:00:00Z' })), batches).rows
  .map((r) => [r.key, r.outcome_missing ? 'missing' : r.review_p0_p1]))
const files = () => Object.fromEntries(readdirSync(join(state, 'workers')).sort().map((f) => [f, readFileSync(join(state, 'workers', f), 'utf8')]))
const counts = (key) => jsonl(findingsPath(state, key)).map((l) => [l.round, l.reviewer, l.p0, l.p1, l.p2, l.fixed, l.backfilled])

t('before the backfill every ticket reads as missing its review', [...new Set(Object.values(read()))], ['missing'])

const H5 = '7'.repeat(40)
const marker = (o) => `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${o.sha} p0=${o.p0} p1=${o.p1} p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex-cross round=${o.round} -->\n**desk-review, round ${o.round}**`
const reviews = [
  { author: { login: 'me' }, body: marker({ sha: H5, p0: 0, p1: 1, round: 1 }) },
  { author: { login: 'stranger' }, body: marker({ sha: '9'.repeat(40), p0: 0, p1: 0, round: 2 }) },
  { author: { login: 'me' }, body: 'no marker here' },
]
const asked = []
const gh = (args) => { asked.push(args[2]); return { status: 0, stdout: JSON.stringify({ reviews: args[2] === '105' ? reviews : [] }) } }
const run = () => backfill(batches, (x) => postedVerdicts(x, { repo: 'o/r', logins: 'me', gh }), '2026-12-12T00:00:00.000Z')
const first = run()
const after = read()

t('AC2 a round flagged findings_missing is recovered from its results file', counts('F-1'), [[1, 'self', 0, 1, 0, 1, true]])
t('AC2 and the evaluation no longer names the runs file', after['F-1'], 1)
t('AC2 a Stage 4b flagged with no head is recovered from the line its verdict.mjs call printed', counts('F-2'), [[1, 'pr', 0, 2, 1, 3, true]])
t('AC2 its flag is matched to that round, so the evaluation reads the count', after['F-2'], 2)
t('AC2 a line from a log keeps the codex seat\'s figures', jsonl(findingsPath(state, 'F-2'))[0].codex, { runs: 1, p0_p1: 1, unique: 1, confirmed: 3 })
t('AC3 a round flagged findings_unreadable is recovered by the head and round it names', counts('F-3'), [[2, 'pr', 1, 0, 0, 0, true]])
t('AC3 and the flag no longer counts as missing', after['F-3'], 1)
t('AC4 a merged ticket with no findings file gets one from its results files, every round', counts('F-4').sort(), [[1, 'self', 0, 1, 0, 0, true], [2, 'self', 0, 0, 0, 0, true]])
t('AC4 and reads as reviewed', after['F-4'], 1)
const l5 = jsonl(findingsPath(state, 'F-5'))
t('AC4 with only a verdict the handle posted on the PR, its counts are written, marked as a marker\'s alone',
  l5.map((l) => [l.head, l.p1, l.fixed, l.refuter_vendor, 'codex' in l, l.source, l.backfilled, 'from' in l]), [[H5, 1, 0, null, false, 'verdict', true, false]])
t('the PR of each merged ticket with no findings file is read once', asked.sort(), ['101', '102', '103', '104', '105', '106', '107', '108'])

const lost = first.unrecoverable.map((u) => [u.ticket, u.round, u.head?.slice(0, 7) ?? null])
t('AC5 each round with no record left is listed by ticket, round and head', lost,
  [['F-6', 3, '6666666'], ['F-6', null, null], ['F-7', null, null], ['F-8', null, null]])
t('AC5 and printed', report(first).split('\n').filter((l) => /^unrecoverable: F-6 round 3 head 6{40}: no verdict record left$/.test(l)).length, 1)
t('AC5 a flag whose log is gone says so', /F-6 round unknown head unknown: Stage 4b 1 of run run-gone: its log is gone/.test(report(first)), true)
t('AC5 their outcomes stay missing, never clean', [after['F-6'], after['F-7'], existsSync(findingsPath(state, 'F-7'))], ['missing', 'missing', false])
t('AC5 a merged ticket recovered only in part keeps its P0 line and stays missing for the round that is gone', [counts('F-8'), after['F-8']], [[[1, 'self', 1, 1, 0, 0, true]], 'missing'])

const saved = files()
const second = run()
t('AC6 a second run writes nothing', files(), saved)
t('AC6 and prints zero recovered', /^findings backfill: 0 round\(s\) recovered, 0 flag\(s\) matched to their rounds, 4 unrecoverable and still missing$/m.test(report(second)), true)

// A PR gh could not read is not a round with no record: it says which it was.
const unread = backfillTicket({ state, key: 'F-7', merged: true, posted: () => postedVerdicts({ pr_status: { pr: 7 } }, { repo: 'o/r', logins: 'me', gh: () => ({ status: 1, stdout: '' }) }) })
t('a PR that could not be read is said, and nothing is written', [unread.written.length, /could not be read/.test(unread.unrecoverable[0].why)], [0, true])

// A merged ticket whose results files hold its self-review rounds, and whose PR alone holds another review.
const mixed = (name, reviewsOn) => {
  const at = join(dir, name)
  cpSync(join(FIXTURE, 'state', 'reviews', 'F-4'), join(at, 'reviews', 'F-4'), { recursive: true })
  const go = () => backfillTicket({ state: at, key: 'F-4', merged: true, posted: () => postedVerdicts({ pr_status: { pr: 104 } }, { repo: 'o/r', logins: 'me', gh: reviewsOn }) })
  return { go, lines: () => jsonl(findingsPath(at, 'F-4')).map((l) => [l.round, l.reviewer, l.head.slice(0, 1), l.p1]) }
}
const posts = (...bodies) => () => ({ status: 0, stdout: JSON.stringify({ reviews: bodies.map((o) => ({ author: { login: 'me' }, body: marker(o) })) }) })
const both = mixed('both', posts({ sha: '5'.repeat(40), p0: 0, p1: 0, round: 2 }, { sha: '5'.repeat(40), p0: 0, p1: 2, round: 2 }, { sha: H5, p0: 0, p1: 3, round: 1 }))
both.go()
t('AC4 a round only the PR holds is written beside the local ones, a self-review posted there not twice', both.lines(), [[1, 'self', '4', 1], [2, 'self', '5', 0], [2, 'pr', '5', 2], [1, 'pr', '7', 3]])
t('AC6 and a second run writes none of them again', both.go().written.length, 0)
const cut = mixed('cut', () => ({ status: 1, stdout: '' }))
t('AC5 with its PR unread, none of its rounds is written, so it stays missing', [cut.go().unrecoverable.length, cut.lines()], [1, []])

// A PR review's P1 flagged beside a clean self line at its head and round, the review run in a Stage 4b.
const st3 = join(dir, 'three')
cpSync(join(FIXTURE, 'state', 'workers', 'F-1.runs.jsonl'), runsPath(st3, 'F-9'))
writeFileSync(runsPath(st3, 'F-9'), `${JSON.stringify({ run: 'gone', findings_missing: { head: H5, round: 1, reviewer: 'self' }, verdict: { p0: 0, p1: 1, p2: 0 } })}\n`)
writeFileSync(findingsPath(st3, 'F-9'), `${JSON.stringify({ round: 1, reviewer: 'self', head: H5, p0: 0, p1: 0, p2: 0, fixed: 0, carried: false })}\n`)
const nine = () => backfillTicket({ state: st3, key: 'F-9' })
nine()
t('a flag\'s own counts recover its round, never the clean line beside it', jsonl(findingsPath(st3, 'F-9')).map((l) => [l.reviewer, l.p1]), [['self', 0], ['pr', 1]])
t('and its flag is settled, so a second run writes nothing', [openGaps(jsonl(runsPath(st3, 'F-9')), jsonl(findingsPath(st3, 'F-9'))).length, nine().written.length], [0, 0])

// A ticket reworked after its first merge: PR 1, kept in merged_pr, alone holds the round that found a P1.
const H4 = '4'.repeat(40)
const second9 = 'https://github.com/o/r/pull/9'
const rework = { merged_pr: [1], merge: { pr: 1 }, result: { pr: 9 }, pr_status: { pr: 9, url: second9, state: 'MERGED' } }
const reworked = (name, ticket, first) => {
  const at = join(dir, name), views = []
  const view = (args) => { views.push(args[2]); return args[2] === '1' ? first : posts({ sha: H5, p0: 0, p1: 0, round: 1 })() }
  const r = backfillTicket({ state: at, key: 'F-9', merged: true, posted: () => postedVerdicts(ticket, { repo: 'o/r', logins: 'me', gh: view }) })
  return [views, jsonl(findingsPath(at, 'F-9')).map((l) => [l.head.slice(0, 1), l.p1]), r.unrecoverable.length]
}
const firstPr = posts({ sha: H4, p0: 0, p1: 1, round: 1 })()
t('AC4 a reworked ticket gets the rounds of its earlier merged PR too, each PR read once', reworked('rework', rework, firstPr), [['1', second9], [['4', 1], ['7', 0]], 0])
t('AC5 and with that PR unread, none of its rounds is written', reworked('rework-cut', rework, { status: 1, stdout: '' }), [['1'], [], 1])
// Its kept PR 1 is a bare number, so this repo's; its current PR is o/other's PR 1, then this repo's.
const other1 = 'https://github.com/o/other/pull/1', own1 = 'https://github.com/o/r/pull/1'
const sameNumber = (url) => ({ merged_pr: [1], merge: { pr: 1 }, result: { pr: 1 }, pr_status: { pr: 1, url, state: 'MERGED' } })
t('AC4 another repo\'s PR of the same number does not hide the ticket\'s own kept one', reworked('same-number', sameNumber(other1), firstPr), [['1', other1], [['4', 1], ['7', 0]], 0])
t('and this repo\'s PR kept both bare and with its url is read once', reworked('same-pr', sameNumber(own1), firstPr)[0], [own1])
t('a merge\'s bare number is the PR whose url has it, not a second one', reworked('merge-elsewhere', { ...sameNumber(other1), merged_pr: undefined }, firstPr)[0], [other1])
// It kept o/other's PR 1, then shipped on this repo's PR 1: with no PR status, then with one still naming o/other's.
const shipped = { merged_pr: [{ pr: 1, url: other1 }], merge: { pr: 1 }, result: { pr: 1 }, shipped_pr: 1 }
const bothRepos = [[other1, '1'], [['7', 0], ['4', 1]], 0]
t('AC4 a kept PR of another repo does not hide the one of the same number it shipped on here', reworked('shipped-here', shipped, firstPr), bothRepos)
t('nor does a PR status still naming the other repo\'s', reworked('shipped-stale', { ...shipped, pr_status: { pr: 1, url: other1, state: 'MERGED' } }, firstPr), bothRepos)
t('and the PR it shipped on is read once where its status gives its url', reworked('shipped-read', { ...shipped, pr_status: { pr: 1, url: own1, state: 'MERGED' } }, firstPr)[0], [other1, own1])
t('AC5 with the PR it shipped on unread, none of its rounds is written', reworked('shipped-cut', shipped, { status: 1, stdout: '' }), [[other1, '1'], [], 1])
t('the PR of another ticket that did its work is not read', reworked('done-by', { ...rework, merged_pr: undefined, done_by: { pr: 1 } }, firstPr), [[second9], [['7', 0]], 0])

// A flag that keeps no counts, for a PR review beside a clean self-review at its head and round.
const says = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
const cleanLine = { round: 1, reviewer: 'self', head: H5, p0: 0, p1: 0, p2: 0, fixed: 0, carried: false, refuter_vendor: null }
const uncounted = (name, { log = null, post = posts(), results = false, merged = false }) => {
  const at = join(dir, name)
  for (const d of ['workers', 'logs', 'reviews/F-9']) mkdirSync(join(at, d), { recursive: true })
  writeFileSync(runsPath(at, 'F-9'), `${JSON.stringify({ run: 'run-f9', findings_missing: { head: H5, round: 1, reviewer: 'pr' } })}\n`)
  if (!merged) writeFileSync(findingsPath(at, 'F-9'), `${JSON.stringify(cleanLine)}\n`)
  if (log) writeFileSync(join(at, 'logs', 'F-9.log'), `${[JSON.stringify({ type: 'system', session_id: 'run-f9' }), ...log.map(says)].join('\n')}\n`)
  if (results) writeFileSync(join(at, 'reviews', 'F-9', 'desk-review-results-7777777-fff777.json'), JSON.stringify({ sha: H5, round: 1, gaps: 0, skipped_files: 0, seats: [{ role: 'correctness', vendor: 'claude', status: 'ran' }, { role: 'codex', vendor: 'codex', status: 'ran' }], findings: [] }))
  const go = () => backfillTicket({ state: at, key: 'F-9', merged, posted: () => postedVerdicts({ pr_status: { pr: 9 } }, { repo: 'o/r', logins: 'me', gh: post }) })
  go()
  const lines = () => jsonl(findingsPath(at, 'F-9')).map((l) => [l.reviewer, l.p1])
  return [lines(), openGaps(jsonl(runsPath(at, 'F-9')), jsonl(findingsPath(at, 'F-9'))).length, go().written.length]
}
const twoReviews = ['AUTOPILOT_STAGE: 4b/9 self-review', marker({ sha: H5, p0: 0, p1: 0, round: 1 }), `AUTOPILOT_FINDINGS: ${JSON.stringify(cleanLine)}`, 'AUTOPILOT_STAGE: 7/9 PR', marker({ sha: H5, p0: 0, p1: 1, round: 1 })]
const twoPosted = posts({ sha: H5, p0: 0, p1: 0, round: 1 }, { sha: H5, p0: 0, p1: 1, round: 1 })
const bothKept = [[['self', 0], ['pr', 1]], 0, 0]
t('a flag with no counts takes its own reviewer\'s verdict from the log, never the clean self line', uncounted('uncounted-log', { log: twoReviews }), bothKept)
t('the same where the merged ticket has no findings file yet', uncounted('uncounted-merged', { log: twoReviews, merged: true }), bothKept)
t('with its log gone, the posted review that found most', uncounted('uncounted-posted', { post: twoPosted }), bothKept)
t('and not a clean results file at that head and round', uncounted('uncounted-results', { post: twoPosted, results: true }), bothKept)
t('which settles nothing while the PR cannot be read', uncounted('uncounted-unread', { post: () => ({ status: 1, stdout: '' }), results: true }), [[['self', 0]], 1, 0])

// A targeted re-review, after a base move: its line has carried true, so the evaluation leaves its counts out.
const aimed = `${marker({ sha: H5, p0: 0, p1: 1, round: 1 })}\n<!-- desk-review:targeted v=1 from=${H4} range=1234567..7654321 -->`
const carriedOf = (name, go) => { const at = join(dir, name); mkdirSync(join(at, 'logs'), { recursive: true }); go(at); return jsonl(findingsPath(at, 'F-9')).map((l) => [l.p1, l.carried]) }
const aimedPr = () => ({ status: 0, stdout: JSON.stringify({ reviews: [aimed, marker({ sha: H4, p0: 0, p1: 2, round: 1 })].map((body) => ({ author: { login: 'me' }, body })) }) })
t('a targeted review posted on the PR is written as carried, a full one not', carriedOf('aimed', (at) => backfillTicket({ state: at, key: 'F-9', merged: true, posted: () => postedVerdicts({ pr_status: { pr: 9 } }, { repo: 'o/r', logins: 'me', gh: aimedPr }) })), [[1, true], [2, false]])
t('and so is one only its flag\'s counts still hold', carriedOf('aimed-log', (at) => {
  const log = join(at, 'logs', 'F-9.log')
  writeFileSync(log, `${says(aimed)}\n`)
  recordFindings(at, 'F-9', log, 'run-f9')
  writeFileSync(log, '')
  backfillTicket({ state: at, key: 'F-9' })
}), [[1, true]])

// Two reviews of one head and round, told apart by their review_run: the second goes in the run record, as the recorder puts it.
const twice = join(dir, 'twice')
mkdirSync(join(twice, 'logs'), { recursive: true })
writeFileSync(join(twice, 'logs', 'F-9.log'), `${['a', 'b', 'b'].map((review_run) => says(`AUTOPILOT_FINDINGS: ${JSON.stringify({ ...cleanLine, review_run })}`)).join('\n')}\n`)
const backTwice = () => { backfillTicket({ state: twice, key: 'F-9', merged: true }); return roundRows(twice, 'F-9').map((l) => l.review_run) }
t('a repeat of one reviewer, head and round is recovered beside the first, once however often it runs', [backTwice(), backTwice(), jsonl(findingsPath(twice, 'F-9')).length], [['a', 'b'], ['a', 'b'], 1])
t('a line from a results file holds its review\'s id', jsonl(findingsPath(state, 'F-4')).map((l) => l.review_run).sort(), ['4444444-ddd444', '5555555-eee555'])

// openGaps: a findings_recovered record settles its flag only while each round it names has a line.
const flag = { reviewer: 'self', stage: 1 }
const notes = [{ run: 'r', findings_missing: flag }, { run: 'r', findings_recovered: { flag, rounds: [{ head: H5, round: 1, reviewer: 'pr' }] } }]
const line = { head: H5, round: 1, reviewer: 'pr' }
t('a recovered record with no line for its round leaves the gap open', openGaps(notes, []).length, 1)
t('with the line, the gap is closed', openGaps(notes, [line]).length, 0)
t('another run\'s flag of the same stage stays open', openGaps([...notes, { run: 's', findings_missing: flag }], [line]).length, 1)

// A self-review line does not stand for a PR review that found a P0 at the same head and round.
const st2 = join(dir, 'two')
cpSync(join(FIXTURE, 'state', 'logs'), join(st2, 'logs'), { recursive: true })
cpSync(join(FIXTURE, 'state', 'workers', 'F-1.runs.jsonl'), runsPath(st2, 'F-8'))
const { appendFileSync } = await import('node:fs')
appendFileSync(runsPath(st2, 'F-8'), `${JSON.stringify({ run: 'run-f8', findings_missing: { head: '8'.repeat(40), round: 1, reviewer: 'pr' } })}\n`)
appendFileSync(findingsPath(st2, 'F-8'), `${JSON.stringify({ round: 1, reviewer: 'self', head: '8'.repeat(40), p0: 0, p1: 0, p2: 0, fixed: 0, carried: false })}\n`)
backfillTicket({ state: st2, key: 'F-8' })
t('a PR round is recovered with its own counts beside a self-review line at its head and round', jsonl(findingsPath(st2, 'F-8')).map((l) => [l.reviewer, l.p0, l.p1]), [['self', 0, 0], ['pr', 1, 1]])
appendFileSync(findingsPath(st2, 'F-8'), `${JSON.stringify({ round: 4, reviewer: 'pr', head: H5, p0: 0, p1: 0, p2: 2, fixed: 0, carried: false })}\n${JSON.stringify({ round: 2, reviewer: 'pr', head: H5, p0: 9, p1: 0, p2: 0, fixed: 0, carried: false, backfilled: true })}\n`)
t('an older round the backfill appended is not the ticket\'s latest PR review', latestPrFindings(st2, 'F-8').round, 4)

// A merged ticket with one round in a log and a later one only in its results files gets both.
cpSync(join(FIXTURE, 'state', 'reviews', 'F-4'), join(st2, 'reviews', 'F-2'), { recursive: true })
backfillTicket({ state: st2, key: 'F-2', merged: true })
t('rounds only a results file holds are recovered beside the ones a log shows', jsonl(findingsPath(st2, 'F-2')).map((l) => [l.round, l.head.slice(0, 1), l.p1]), [[1, '2', 2], [1, '4', 1], [2, '5', 0]])

if (fails) { console.log(`\n${fails} failed`); process.exit(1) }
console.log('\nall passed')
