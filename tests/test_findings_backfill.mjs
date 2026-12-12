// suite: findings backfill (recover the review rounds the findings log is missing)
// layer: L2
// findings-backfill.mjs over the checked-in state in fixtures/findings-backfill, read back through the
// levers evaluation's own reading of a ticket's outcomes. No git, no GitHub: the PR's reviews are handed in.
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backfill, backfillTicket, postedVerdicts, report } from '../desk/bin/findings-backfill.mjs'
import { findingsPath, latestPrFindings, openGaps, runsPath } from '../desk/bin/findings.mjs'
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
