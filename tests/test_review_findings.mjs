// suite: review findings (each review round's counts, harvested from the marker it prints)
// layer: L2
// verdict.mjs --findings prints a round's counts from its results file, and the pass records each
// AUTOPILOT_FINDINGS line a worker printed in the ticket's findings file, once, and a round that ended
// without one in its run record. Pure: no git, no GitHub; a scratch state directory only.
import { spawnSync } from 'node:child_process'
import { writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findingsLine, render, VerdictError } from '../skills/desk-review/bin/verdict.mjs'
import { reviewRounds, recordFindings, recordCarry, parseFindings, findingsPath, openGaps, runsPath } from '../desk/bin/findings.mjs'
import { withOutcomes } from '../desk/bin/levers-evaluate.mjs'
import { spawnRecords } from '../desk/bin/phase0-report.mjs'
import { scratch } from './scratch.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'skills', 'desk-review', 'bin', 'verdict.mjs')
let fails = 0
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`) }

const SHA = '0123456789abcdef0123456789abcdef01234567'
const PREV = 'fedcba9876543210fedcba9876543210fedcba98'
const seat = (role, vendor = 'claude') => ({ role, vendor, status: 'ran' })
const base = (o = {}) => ({ sha: SHA, round: 1, gaps: 0, skipped_files: 0, seats: [seat('correctness'), seat('codex', 'codex')], findings: [], ...o })
const f = (o = {}) => ({ id: 'F1', seat: 'correctness', severity: 'P1', where: 'src/a.ts:12', result: 'CONFIRMED', refuted_by: 'codex', ...o })
const line = (r, who) => JSON.parse(findingsLine(r, who).replace(/^AUTOPILOT_FINDINGS: /, ''))
const refused = (fn) => { try { fn(); return 'accepted' } catch (e) { return e instanceof VerdictError ? e.message : `threw ${e}` } }

// A worker log in stream-json: each string is one assistant text block.
const said = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
const logOf = (...texts) => texts.map(said).join('\n') + '\n'
const marker = (o) => `AUTOPILOT_FINDINGS: ${JSON.stringify({ round: 1, reviewer: 'self', head: SHA, p0: 0, p1: 0, p2: 0, fixed: 0, carried: false, refuter_vendor: 'codex', ...o })}`

const dir = scratch('review-findings-')
const jsonl = (p) => (existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
let n = 0
const harvest = (key, ...texts) => {
  const log = join(dir, `w${++n}.log`)
  writeFileSync(log, logOf(...texts))
  return recordFindings(dir, key, log, 'sess-1')
}

// ---- AC1: a Stage 4b review that finds 1 P0 and 1 P2 and fixes both
const ac1 = base({ findings: [f({ severity: 'P0', fixed: true }), f({ id: 'F2', severity: 'P2', fixed: true })] })
const l1 = line(ac1, 'self')
t('AC1 the line counts what the round found and fixed', [l1.reviewer, l1.p0, l1.p1, l1.p2, l1.fixed].join(), 'self,1,0,1,2')
t('AC1 fixed leaves the verdict untouched', render(ac1), render(base({ findings: [f({ severity: 'P0' }), f({ id: 'F2', severity: 'P2' })] })))
harvest('AC-1', 'AUTOPILOT_STAGE: 4b/9 self-review', findingsLine(ac1, 'self'), 'AUTOPILOT_STAGE: 5/9 evidence')
const w1 = jsonl(findingsPath(dir, 'AC-1'))
t('AC1 one line is appended to the ticket\'s findings file', w1.length, 1)
t('AC1 its fields', [w1[0].ticket, w1[0].reviewer, w1[0].p0, w1[0].p1, w1[0].p2, w1[0].fixed].join(), 'AC-1,self,1,0,1,2')
t('AC1 a round with its line is not noted missing', jsonl(runsPath(dir, 'AC-1')).length, 0)

// ---- DS-1451: the codex seat's figures, which the codex lever's guardrails weigh
const cx = (o) => f({ seat: 'codex', refuted_by: 'claude', ...o })
const seatRound = base({ findings: [
  cx({ id: 'C1', severity: 'P0' }), // its own, confirmed
  cx({ id: 'C2', severity: 'P1' }), f({ id: 'F2', severity: 'P1', result: 'DUPLICATE', duplicate_of: 'C2' }), // a Claude seat raised it too
  cx({ id: 'C3', severity: 'P2' }), cx({ id: 'C4', severity: 'P1', result: 'REJECTED' }), // a P2 of its own, and one refuted
  f({ id: 'F1', severity: 'P1' }), // Claude's alone
] })
t('DS-1451 AC1 the line carries the codex seat\'s run, its confirmed P0 and P1, those only it raised, and every confirmed finding',
  JSON.stringify(line(seatRound, 'self').codex), JSON.stringify({ runs: 1, p0_p1: 2, unique: 2, confirmed: 4 }))
t('DS-1451 a seat that died ran no Codex run', line(base({ seats: [seat('correctness'), { ...seat('codex', 'codex'), status: 'died' }] }), 'pr').codex.runs, 0)
t('DS-1451 a codex finding that duplicates another seat\'s is not its own',
  line(base({ findings: [f({ id: 'F1', severity: 'P2' }), cx({ id: 'C1', severity: 'P2', result: 'DUPLICATE', duplicate_of: 'F1' })] }), 'pr').codex.unique, 0)
const kept = parseFindings(findingsLine(seatRound, 'self').replace(/^AUTOPILOT_FINDINGS: /, ''))
t('DS-1451 the pass keeps the figures it reads', JSON.stringify(kept.line.codex), JSON.stringify({ runs: 1, p0_p1: 2, unique: 2, confirmed: 4 }))
t('DS-1451 a line without them reads as before, with none', 'codex' in parseFindings(marker({}).replace(/^AUTOPILOT_FINDINGS: /, '')).line, false)
t('DS-1451 figures that do not add up are refused', parseFindings(marker({ codex: { runs: 1, p0_p1: 3, unique: 0, confirmed: 2 } }).replace(/^AUTOPILOT_FINDINGS: /, '')).why, 'codex counts more than the round ran or confirmed')

// ---- AC2: a PR review round on head abc1234 that finds 2 P1 and fixes none
const ac2 = base({ findings: [f(), f({ id: 'F2' })] })
t('AC2 verdict.mjs counts 2 P1 and none fixed', [line(ac2, 'pr').p1, line(ac2, 'pr').fixed].join(), '2,0')
harvest('AC-2', marker({ reviewer: 'pr', head: 'abc1234', p1: 2 }))
const w2 = jsonl(findingsPath(dir, 'AC-2'))[0]
t('AC2 its line has reviewer pr, head abc1234, p1=2, fixed=0', [w2.reviewer, w2.head, w2.p1, w2.fixed].join(), 'pr,abc1234,2,0')

// ---- AC3: three rounds, three lines, and a second read of the same log adds none
const r3 = (round) => marker({ round, ...(round > 1 ? {} : { p1: 1, fixed: 1 }) })
harvest('AC-3', 'AUTOPILOT_STAGE: 4b/9 self-review', r3(1), r3(2), r3(3), 'AUTOPILOT_STAGE: 5/9 evidence')
t('AC3 three lines with rounds 1, 2 and 3', jsonl(findingsPath(dir, 'AC-3')).map((l) => l.round).join(), '1,2,3')
const again = join(dir, 'again.log')
writeFileSync(again, logOf(r3(1), r3(2), r3(3)))
recordFindings(dir, 'AC-3', again, 'sess-1')
t('AC3 harvesting the log again writes nothing new', jsonl(findingsPath(dir, 'AC-3')).length, 3)

// ---- AC4: a review that ends without printing the findings marker
const verdictOut = render(base({ findings: [f()] }))
harvest('AC-4', 'AUTOPILOT_STAGE: 4b/9 self-review', verdictOut, 'AUTOPILOT_STAGE: 5/9 evidence')
t('AC4 no line is written', jsonl(findingsPath(dir, 'AC-4')).length, 0)
const runs4 = jsonl(runsPath(dir, 'AC-4'))
t('AC4 the run record notes the round\'s findings were missing', JSON.stringify(runs4.map((r) => r.findings_missing)), JSON.stringify([{ head: SHA, round: 1, reviewer: 'self' }]))
t('AC4 the note is not read as a worker start', spawnRecords(dir).length, 0)
harvest('AC-4b', 'AUTOPILOT_STAGE: 4b/9 self-review', 'Review done, fixes committed.', 'AUTOPILOT_DONE: pr=12 jira=Review')
t('AC4 a Stage 4b closed with no line is noted too', JSON.stringify(jsonl(runsPath(dir, 'AC-4b'))[0]?.findings_missing), '{"reviewer":"self","stage":1}')
harvest('AC-4c', 'AUTOPILOT_STAGE: 4b/9 self-review', 'AUTOPILOT_STAGE: 5/9 evidence', marker({}))
t('AC4 a line printed just after the stage moved on still counts', jsonl(runsPath(dir, 'AC-4c')).length, 0)
harvest('AC-4d', 'AUTOPILOT_STAGE: 4b/9 self-review', 'AUTOPILOT_PARK: waiting on the test lock')
t('AC4 a Stage 4b still being worked is not missing', jsonl(runsPath(dir, 'AC-4d')).length, 0)
harvest('AC-4e', 'AUTOPILOT_STAGE: 4b/9 self-review', 'AUTOPILOT_FINDINGS: {"round": 1}', 'AUTOPILOT_STAGE: 5/9 evidence')
t('AC4 a line that does not read is noted, never written', [jsonl(findingsPath(dir, 'AC-4e')).length, jsonl(runsPath(dir, 'AC-4e')).some((r) => r.findings_unreadable)].join(), '0,true')
harvest('AC-4f', 'AUTOPILOT_STAGE: 4b/9 self-review', 'SELF-REVIEW skipped: §4 Local review command is none', 'AUTOPILOT_STAGE: 5/9 evidence')
t('AC4 a Stage 4b stated as skipped is not missing', jsonl(runsPath(dir, 'AC-4f')).length, 0)
harvest('AC-4g', 'AUTOPILOT_STAGE: 4b/9 self-review', 'AUTOPILOT_STAGE: 5/9 evidence', 'AUTOPILOT_DONE: pr=3 jira=Review review=SKIPPED (none configured)')
t('AC4 a Stage 4b its DONE says was skipped is not missing', jsonl(runsPath(dir, 'AC-4g')).length, 0)
// A round that parked at its verdict and printed its line in a later session's log.
harvest('AC-4h', marker({ reviewer: 'pr', round: 3, p1: 1 }))
harvest('AC-4h', render(base({ round: 3, since: PREV, findings: [f()] })))
t('AC4 a verdict an earlier log recorded the line for is not missing', jsonl(runsPath(dir, 'AC-4h')).length, 0)
// A self-review and a PR review can both run round 1 at one head: the self line does not stand for the
// PR verdict that printed none.
harvest('AC-4i', 'AUTOPILOT_STAGE: 4b/9 self-review', marker({}), 'AUTOPILOT_STAGE: 5/9 evidence')
harvest('AC-4i', render(base({ findings: [f({ severity: 'P0' })] })))
t('AC4 a PR verdict with no line is missing though a self line sits at its head and round', JSON.stringify(jsonl(runsPath(dir, 'AC-4i')).map((r) => r.findings_missing)), JSON.stringify([{ head: SHA, round: 1, reviewer: 'pr' }]))
harvest('AC-4j', 'AUTOPILOT_STAGE: 4b/9 self-review', verdictOut, marker({ p1: 1 }), 'AUTOPILOT_STAGE: 7/9 PR', verdictOut)
t('AC4 a self-review verdict posted again on the PR from the same log is not missing', [jsonl(runsPath(dir, 'AC-4j')).length, jsonl(findingsPath(dir, 'AC-4j')).length].join(), '0,1')
const toolOnly = join(dir, 'tool.log')
writeFileSync(toolOnly, `${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: marker({}) }] } })}\n`)
t('AC4 a marker only in a tool result is not the worker printing it', reviewRounds(readFileSync(toolOnly, 'utf8')).lines.length, 0)

// ---- A round is recorded from the worker's own verdict.mjs call, whether or not it repeats the line
const VERDICT_MJS = '/home/u/.agents/skills/desk-review/bin/verdict.mjs'
let calls = 0
const ran = (command, content) => {
  const id = `tool-${++calls}`
  return [JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } })].join('\n')
}
const harvestRaw = (key, ...events) => {
  const log = join(dir, `w${++n}.log`)
  writeFileSync(log, `${events.join('\n')}\n`)
  return recordFindings(dir, key, log, 'sess-1')
}
const stage = (s) => said(`AUTOPILOT_STAGE: ${s}`)
const findingsCmd = `node ${VERDICT_MJS} --findings desk-review-results-0123456-k3q9xz.json --reviewer self; desk-env tree-status`
const reads = (key) => withOutcomes([{ key, batch: 'b', state: 'done', merged_at: '2026-12-05T10:00:00Z' }], [{ name: 'b', state: dir }]).rows[0]
writeFileSync(join(dir, 'post-merge.jsonl'), `${JSON.stringify({ kind: 'scan', at: '2026-12-06T10:00:00Z', complete: true })}\n`)
harvestRaw('R-1', stage('4b/9 self-review'), ran(findingsCmd, findingsLine(base(), 'self')), stage('5/9 evidence'))
t('DS-1619 AC1 a clean round whose line stayed in the tool result is recorded with zero findings', jsonl(findingsPath(dir, 'R-1')).map((l) => [l.round, l.reviewer, l.p0, l.p1, l.p2, 'source' in l].join()).join('|'), '1,self,0,0,0,false')
t('DS-1619 AC1 and the levers evaluation reads it as clean, not missing', [reads('R-1').review_p0_p1, 'outcome_missing' in reads('R-1')].join(), '0,false')
harvestRaw('R-2', stage('4b/9 self-review'), ran(`node ${VERDICT_MJS} r.json`, render(base())), stage('5/9 evidence'))
t('DS-1619 AC1 a clean verdict with no findings line at all is recorded from its marker, and says so', jsonl(findingsPath(dir, 'R-2')).map((l) => [l.p0, l.p1, l.p2, l.fixed, l.refuter_vendor, l.source, 'codex' in l].join()).join('|'), '0,0,0,0,,verdict,false')
t('DS-1619 AC1 and is not noted missing', [jsonl(runsPath(dir, 'R-2')).length, reads('R-2').review_p0_p1].join(), '0,0')
harvestRaw('R-3', stage('4b/9 self-review'), ran(`node ${VERDICT_MJS} r.json`, render(base({ findings: [f()] }))), stage('5/9 evidence'))
t('DS-1619 a verdict with a P1 and no findings line is noted missing by its head and round, never recorded clean', [jsonl(findingsPath(dir, 'R-3')).length, JSON.stringify(jsonl(runsPath(dir, 'R-3'))[0]?.findings_missing)].join(), `0,${JSON.stringify({ head: SHA, round: 1 })}`)
harvestRaw('R-4', stage('4b/9 self-review'), ran(`V=${VERDICT_MJS}; node $V --findings r.json --reviewer self`, marker({ p1: 2 })), ran(findingsCmd, marker({ p1: 2, fixed: 2 })), stage('5/9 evidence'))
t('DS-1619 a round counted again once its fixes are marked keeps the later count', jsonl(findingsPath(dir, 'R-4')).map((l) => l.fixed).join(), '2')
harvestRaw('R-5', stage('4b/9 self-review'), ran(findingsCmd, marker({ p1: 2 })), said(marker({ p1: 2, fixed: 1 })), stage('5/9 evidence'))
t('DS-1619 the line the worker said wins over the one its call printed', jsonl(findingsPath(dir, 'R-5')).map((l) => l.fixed).join(), '1')
harvestRaw('R-6', stage('4b/9 self-review'), ran(`grep -rn FINDINGS ${VERDICT_MJS} old.log`, marker({ p1: 9 })), stage('5/9 evidence'))
t('DS-1619 a marker printed by any other command is not a round', [jsonl(findingsPath(dir, 'R-6')).length, jsonl(runsPath(dir, 'R-6')).length].join(), '0,1')
harvestRaw('R-7', stage('4b/9 self-review'), said(`${marker({ reviewer: 'pr', p0: 1 })}Writing the review body.`), stage('5/9 evidence'))
t('DS-1619 a line with words run on after it is read', [jsonl(findingsPath(dir, 'R-7')).map((l) => l.p0).join(), jsonl(runsPath(dir, 'R-7')).length].join(), '1,0')
harvestRaw('R-8', stage('4b/9 self-review'), said(verdictOut), ran(findingsCmd, marker({ reviewer: 'pr', p1: 1 })), stage('5/9 evidence'))
t('DS-1619 a review of an open PR run in a Stage 4b is not missing for naming reviewer pr', [jsonl(runsPath(dir, 'R-8')).length, jsonl(findingsPath(dir, 'R-8')).map((l) => [l.reviewer, l.p1].join()).join('|')].join(), '0,pr,1')
// A clean self-review line and, at its head and round, a PR review that found a P1 and printed no line.
const prVerdict = ran(`node ${VERDICT_MJS} r.json`, verdictOut)
const selfRound = [stage('4b/9 self-review'), ran(findingsCmd, marker({})), stage('5/9 evidence')]
const gapsOf = (key) => JSON.stringify(jsonl(runsPath(dir, key)).map((r) => [r.findings_missing, r.verdict]))
const p1Gap = JSON.stringify([[{ head: SHA, round: 1 }, { p0: 0, p1: 1, p2: 0 }]])
harvestRaw('R-9', ...selfRound)
harvestRaw('R-9', prVerdict)
t('DS-1619 a PR verdict with a P1 is missing though an earlier log recorded a clean self line at its head and round', [gapsOf('R-9'), reads('R-9').review_p0_p1].join(), `${p1Gap},`)
harvestRaw('R-10', ...selfRound, stage('7/9 PR'), prVerdict)
t('DS-1619 and so is one in the same log', gapsOf('R-10'), p1Gap)
harvestRaw('R-11', ...selfRound)
harvestRaw('R-11', stage('4b/9 self-review'), prVerdict, stage('5/9 evidence'))
t('DS-1619 and one whose review ran in a Stage 4b', [gapsOf('R-11'), reads('R-11').review_p0_p1].join(), `${p1Gap},`)
harvestRaw('R-12', stage('4b/9 self-review'), prVerdict, ran(findingsCmd, marker({})), stage('5/9 evidence'))
t('DS-1619 a verdict whose reviewer then counted the round again in its line is not missing', gapsOf('R-12'), '[]')
// An unreadable line is a gap until a line at the head and round it names is recorded.
const garbled = { run: 'sess-1', findings_unreadable: { why: 'not JSON', raw: marker({}).slice(20, -30) } }
t('DS-1619 an unreadable line whose head and round has its line is no gap', [openGaps([garbled], []).length, openGaps([garbled], [{ round: 1, reviewer: 'self', head: SHA }]).length].join(), '1,0')

// ---- AC5: a review whose verdict was carried over a rebase
const targeted = base({ round: 2, since: PREV, targeted: { from: PREV, range: 'aaaaaaa..bbbbbbb', files: ['src/a.ts'], users: [] } })
t('AC5 a targeted round prints carried true', line(targeted, 'pr').carried, true)
t('AC5 a full round prints carried false', line(base(), 'pr').carried, false)
harvest('AC-5', findingsLine(targeted, 'pr'))
t('AC5 its recorded line has carried true', jsonl(findingsPath(dir, 'AC-5'))[0]?.carried, true)
// The pass carrying a verdict to a rebased head with no round run there.
const HEAD2 = '89abcdef0123456789abcdef0123456789abcdef'
const reviews = [{ author: { login: 'me' }, body: render(base({ sha: PREV })) }]
const carry = (key, from = PREV) => recordCarry(dir, key, { head: HEAD2, from, reviews, handle: 'me' })
const carriedLine = carry('AC-5c')
t('AC5 a carry the pass reads writes a pr line at the new head', [carriedLine?.reviewer, carriedLine?.head, carriedLine?.round, carriedLine?.fixed, carriedLine?.carried, carriedLine?.from].join(), `pr,${HEAD2},1,0,true,${PREV}`)
carry('AC-5c')
t('AC5 the same carry read on the next pass adds nothing', jsonl(findingsPath(dir, 'AC-5c')).length, 1)
harvest('AC-5c', marker({ reviewer: 'pr', head: HEAD2, p1: 1 }))
t('a round then run at that head is recorded beside the carry, which ran none', jsonl(findingsPath(dir, 'AC-5c')).map((l) => [l.p1, 'from' in l].join()).join('|'), '0,true|1,false')
t('AC5 a verdict not posted on the carried commit writes nothing', carry('AC-5d', SHA), null)
t('AC5 a verdict someone else posted writes nothing', recordCarry(dir, 'AC-5e', { head: HEAD2, from: PREV, reviews, handle: 'other' }), null)

// ---- refuter vendor and what fixed may mark
t('refuter_vendor: codex refuted every finding', line(base({ findings: [f()] }), 'self').refuter_vendor, 'codex')
t('refuter_vendor: both vendors refuted', line(base({ findings: [f(), f({ id: 'F2', refuted_by: 'claude' })] }), 'self').refuter_vendor, 'mixed')
t('refuter_vendor: nothing refuted', line(base(), 'self').refuter_vendor, null)
t('a carried finding is not fixed', refused(() => line(base({ round: 2, since: PREV, findings: [f({ severity: 'P2', carried: true, fixed: true })] }), 'self')), 'finding F1: a carried finding is left unfixed, so it is not fixed')
t('a rejected finding is not fixed', refused(() => line(base({ findings: [f({ result: 'REJECTED', fixed: true })] }), 'self')), 'finding F1: only an outstanding finding can be fixed')
t('fixed is true or false', refused(() => line(base({ findings: [f({ fixed: 1 })] }), 'self')), 'finding F1: fixed must be true or false')
t('a duplicate dropped behind its target is not counted fixed', line(base({ findings: [f({ fixed: true }), f({ id: 'F2', result: 'DUPLICATE', duplicate_of: 'F1', fixed: true })] }), 'self').fixed, 1)
t('an unknown reviewer is refused', refused(() => findingsLine(base(), 'bot')), '--reviewer must be one of self, pr, audit')
t('a line fixing more than it found does not read', parseFindings(JSON.stringify({ round: 1, reviewer: 'self', head: SHA, p0: 0, p1: 1, p2: 0, fixed: 2, carried: false })).why, 'fixed is more than the round found')

// ---- DS-1438: seats the rereview-seats lever dropped, run in shadow on a sampled round
const shadowRound = (findings, o = {}) => base({ round: 2, since: PREV, seats: [seat('correctness'), seat('codex', 'codex'), { role: 'security', vendor: 'claude', status: 'shadow' }, { role: 'simplicity', vendor: 'claude', status: 'shadow' }], findings, ...o })
const sf = (o = {}) => f({ id: 'S1', seat: 'security', where: 'src/auth.ts:40', ...o })
const missedRound = shadowRound([f({ severity: 'P2' }), sf(), sf({ id: 'S2', where: 'src/a.ts:14' }), sf({ id: 'S3', severity: 'P2', result: 'UNREFUTED', refuted_by: undefined }),
  sf({ id: 'S4', seat: 'simplicity', result: 'REJECTED', refuted_by: 'codex', where: 'src/b.ts:3' })])
const ml = line(missedRound, 'pr')
t('DS-1438 AC8 a shadow seat\'s findings are never counted', [ml.p0, ml.p1, ml.p2].join(), '0,0,1')
t('DS-1438 AC9 a confirmed shadow P1 no counted seat cites is a miss; one beside a counted finding is caught; a P2 or a rejected one is neither', [ml.shadow_confirmed, ml.shadow_missed].join(), '2,1')
t('DS-1438 a round with no seat in shadow carries no shadow counts', 'shadow_confirmed' in line(base(), 'self'), false)
t('DS-1438 a shadow finding merged into a counted one is confirmed, not missed', (() => { const x = line(shadowRound([f(), sf({ result: 'DUPLICATE', duplicate_of: 'F1', where: 'src/a.ts:12' })]), 'pr'); return [x.p1, x.shadow_confirmed, x.shadow_missed].join() })(), '1,1,0')
t('DS-1438 a counted finding cannot be merged into a shadow one', refused(() => line(shadowRound([sf(), f({ result: 'DUPLICATE', duplicate_of: 'S1' })]), 'pr')), 'finding F1: duplicate_of S1 is a shadow seat\'s, which is never counted; keep F1 and mark the shadow one the DUPLICATE')
t('DS-1438 a shadow seat\'s same-vendor or unrefuted finding leaves the run cross-vendor', render(shadowRound([sf({ refuted_by: 'claude' }), sf({ id: 'S2', result: 'UNREFUTED', refuted_by: undefined })])).includes('vendor=codex-cross'), true)
t('DS-1438 a shadow seat\'s finding is never carried', refused(() => line(shadowRound([sf({ severity: 'P2', carried: true })]), 'pr')), 'finding S1: seat security ran in shadow, so its finding is never outstanding: not carried, deferred or fixed')
t('DS-1438 correctness is never in shadow', refused(() => line(base({ seats: [{ role: 'correctness', vendor: 'claude', status: 'shadow' }] }), 'self')), 'seat correctness runs on every round, so it is never in shadow')
const noAnchor = (o) => ({ result: 'REJECTED', anchor: 'missing', refuted_by: undefined, ...o })
t('DS-1438 a shadow finding rejected for a missing anchor is not in the posted anchor count, a counted one is',
  [render(shadowRound([sf(noAnchor())])).includes('missing anchor'), render(shadowRound([f(noAnchor())])).includes('missing anchor')].join(), 'false,true')
t('DS-1438 a round whose only open findings are in shadow reads clean', render(shadowRound([sf()])).includes('p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'), true)
t('DS-1438 the recorder keeps a round\'s shadow counts', JSON.stringify(parseFindings(JSON.stringify(ml)).line).includes('"shadow_confirmed":2,"shadow_missed":1'), true)
t('DS-1438 the recorder refuses more misses than confirmed findings', parseFindings(JSON.stringify({ ...ml, shadow_missed: 3 })).why, 'shadow_confirmed and shadow_missed must be whole numbers, missed no more than confirmed')

// ---- what a smaller panel would have missed, on a round where the whole panel ran
{
  const panel = { kept: ['correctness', 'codex'], left_out: ['api', 'simplicity'] }
  const ROUND = { round: 2, since: PREV, seats: [seat('correctness'), seat('codex', 'codex'), seat('api'), seat('simplicity')] }
  const cround = (findings, o = {}) => base({ ...ROUND, comparison: panel, findings, ...o })
  const af = (o = {}) => f({ id: 'A1', seat: 'api', where: 'src/api.ts:40', ...o })
  const cmp = (...a) => line(cround(...a), 'self').comparison
  const missed = (...a) => cmp(...a).misses.map((m) => `${m.id}:${m.seats.join('+')}`).join()

  const alone = [af({ title: 'drops the\ntenant filter' })]
  t('AC4 a confirmed P1 only a left-out seat raised is recorded with its finding and seat', JSON.stringify(cmp(alone)),
    JSON.stringify({ left_out: ['api', 'simplicity'], misses: [{ id: 'A1', seats: ['api'], severity: 'P1', where: 'src/api.ts:40', title: 'drops the tenant filter' }], incomplete: [] }))
  t('AC3 the verdict and report are the same with or without the comparison', render(cround(alone)), render(base({ ...ROUND, findings: alone })))
  t('AC3 and the left-out seat\'s P1 still blocks', /p0=0 p1=1 /.test(render(cround(alone))), true)
  t('AC4 a P2, a rejected P1 and a kept seat\'s P1 are no miss', missed([af({ severity: 'P2' }), af({ id: 'A2', result: 'REJECTED' }), f()]), '')
  t('AC4 one finding two left-out seats raised is one miss naming both', missed([af(), f({ id: 'S1', seat: 'simplicity', result: 'DUPLICATE', duplicate_of: 'A1' })]), 'A1:api+simplicity')
  t('AC5 merged into a kept seat\'s finding', missed([f(), af({ result: 'DUPLICATE', duplicate_of: 'F1' })]), '')
  t('AC5 or a kept seat\'s merged into it', missed([af(), f({ result: 'DUPLICATE', duplicate_of: 'A1' })]), '')
  t('AC5 or left unmerged on the same line', missed([af(), f({ where: 'src/api.ts:40' })]), '')
  t('AC5 another finding a line away is its own, so still a miss', missed([af(), f({ where: 'src/api.ts:41' })]), 'A1:api')
  t('AC5 one the refuter rejected from the kept seat would not have stood, so still a miss', missed([af(), f({ where: 'src/api.ts:40', result: 'REJECTED' })]), 'A1:api')
  t('AC4 a kept seat\'s P2 does not cover a left-out seat\'s P1, on its line or merged either way', [
    missed([af(), f({ where: 'src/api.ts:40', severity: 'P2' })]),
    missed([af(), f({ severity: 'P2', result: 'DUPLICATE', duplicate_of: 'A1' })]),
    missed([f({ severity: 'P2' }), af({ result: 'DUPLICATE', duplicate_of: 'F1' })]),
  ].join(), 'A1:api,A1:api,A1:api')
  const withReqs = { ...panel, kept: [...panel.kept, 'requirements'] }
  t('AC6 a targeted round, which dispatches no requirements seat, is complete without it, and any other round is not', [
    cmp([], { comparison: withReqs, targeted: { from: PREV, range: 'aaaaaaa..bbbbbbb', files: ['src/a.ts'], users: [] } }).incomplete.join(),
    cmp([], { comparison: withReqs }).incomplete.join(),
  ].join('|'), '|requirements did not run')
  const died = { seats: [seat('correctness'), { ...seat('codex', 'codex'), status: 'died' }, seat('api')] }
  t('AC6 a seat that died, or that never ran, makes it incomplete', cmp([], died).incomplete.join(), 'codex died,simplicity did not run')
  t('AC6 so does a finding never refuted, a P2 included, and one merged into it', cmp([af({ severity: 'P2', result: 'UNREFUTED', refuted_by: undefined }), f({ result: 'DUPLICATE', duplicate_of: 'A1' })]).incomplete.join(), 'A1 was not refuted,F1 was not refuted')
  t('AC6 an unproven premise and a missing anchor do not', cmp([af({ severity: 'PREMISE', result: undefined, refuted_by: undefined }), f(noAnchor())]).incomplete.length, 0)
  t('a round with no comparison records none', 'comparison' in line(base(), 'self'), false)
  t('a comparison on round 1 is refused', refused(() => line(base({ comparison: panel }), 'self')), 'comparison is for round 2 on, as desk-env seats prints it')
  t('a seat in neither list is refused', /^seat security is in neither/.test(refused(() => line(cround([], { seats: [...ROUND.seats, seat('security')] }), 'self'))), true)
  t('a seat in shadow is refused', /^seat api ran in shadow/.test(refused(() => line(cround([], { seats: [seat('correctness'), { ...seat('api'), status: 'shadow' }] }), 'self'))), true)
  harvest('DS-2040', findingsLine(cround(alone), 'self'))
  t('the pass records it', JSON.stringify(jsonl(findingsPath(dir, 'DS-2040'))[0]?.comparison), JSON.stringify(cmp(alone)))
  const garbled = parseFindings(marker({ round: 2, comparison: { left_out: ['api'], misses: 'none', incomplete: [] } }).replace(/^AUTOPILOT_FINDINGS: /, ''))
  t('a garbled comparison is left out, and the round keeps its line', [garbled.ok, 'comparison' in garbled.line].join(), 'true,false')
}

// ---- the CLI
const results = join(dir, 'results.json')
writeFileSync(results, JSON.stringify(ac1))
const cli = spawnSync(process.execPath, [SCRIPT, '--findings', results, '--reviewer', 'self'], { encoding: 'utf8' })
t('CLI prints the findings line', cli.stdout.trim(), findingsLine(ac1, 'self'))
const noWho = spawnSync(process.execPath, [SCRIPT, '--findings', results], { encoding: 'utf8' })
t('CLI refuses --findings without --reviewer', [noWho.status, /--reviewer/.test(noWho.stderr)].join(), '2,true')
t('CLI default mode is unchanged', spawnSync(process.execPath, [SCRIPT, results], { encoding: 'utf8' }).stdout.trim(), render(ac1))

// ---- DS-1835 AC1: the record lists each finder seat that ran, with its tokens and its findings that survived
{
  const seatsRound = base({
    seats: [{ ...seat('correctness'), files_read: ['src/a.ts', 'src/b.ts', 'src/a.ts'], routed: ['src/a.ts'] }, seat('codex', 'codex'),
      { ...seat('security'), status: 'died', reason: 'timed out' }, seat('requirements'), { ...seat('tests'), status: 'shadow' }],
    findings: [f(), f({ id: 'F2', result: 'REJECTED' }), f({ id: 'F3', severity: 'P2', result: 'UNREFUTED', refuted_by: undefined }),
      f({ id: 'C1', seat: 'codex', severity: 'P2', refuted_by: 'claude' }), f({ id: 'T1', seat: 'tests', severity: 'P2' })] })
  t('DS-1835 AC1 the line lists each finder seat that ran, its CONFIRMED findings, and the files it read in and outside its route',
    JSON.stringify(line(seatsRound, 'self').seats), JSON.stringify([{ role: 'correctness', surviving: 1, read: 2, outside: 1 }, { role: 'codex', surviving: 1 }]))
  t('DS-1835 a seat listing files outside the repo is refused', refused(() => findingsLine(base({ seats: [{ ...seat('correctness'), files_read: ['/etc/passwd'], routed: [] }] }), 'pr')), 'seat correctness: files_read must list repo-relative paths')
  const RUN = 'abc1234-k3q9xz'
  const ev = (o) => JSON.stringify(o)
  const agent = (id, role) => ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Agent', input: { description: `desk-review ${RUN} ${role}`, subagent_type: 'x', prompt: 'p' } }] } })
  const sub = (parent, id, usage) => ev({ type: 'assistant', parent_tool_use_id: parent, message: { id, content: [{ type: 'text', text: 'x' }], usage } })
  const log = [
    agent('tu1', 'correctness'),
    sub('tu1', 'm1', { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5 }),
    sub('tu1', 'm1', { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 40 }),
    sub('tu1', 'm2', { input_tokens: 2, cache_read_input_tokens: 2000, output_tokens: 60 }),
    ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'cx1', name: 'Bash', input: { command: `node /h/.claude/desk/bin/codex-exec.mjs review 'Read the review brief in desk-review-codex-brief-${RUN}.txt and do exactly what it says.'` } }] } }),
    ev({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'cx1', content: 'NO FINDINGS\ncodex-exec: ran gpt-6 at medium\ncodex-exec: tokens input=52000 output=3100' }] } }),
    said(findingsLine(seatsRound, 'self', { run: RUN })),
  ].join('\n') + '\n'
  const path = join(dir, 'ds1835.log')
  writeFileSync(path, log)
  recordFindings(dir, 'DS-1835', path, 'sess-1')
  const rec = jsonl(findingsPath(dir, 'DS-1835'))
  // A Codex call prints only its input and output, so its other figures are null.
  const notPrinted = { cache_write: null, cache_write_1h: null, cache_read: null, tool_calls: null, model: null }
  t('DS-1835 AC1 the recorded line gives each seat its tokens and cache figures from the log, each message once',
    JSON.stringify(rec[0]?.seats), JSON.stringify([
      { role: 'correctness', surviving: 1, read: 2, outside: 1, input: 3112, output: 100, cache_write: 100, cache_write_1h: 100, cache_read: 3000, tool_calls: 0, model: null },
      { role: 'codex', surviving: 1, input: 52000, output: 3100, ...notPrinted }]))
  writeFileSync(path, said(findingsLine(seatsRound, 'pr', { run: 'zzz0000-other1' })) + '\n')
  recordFindings(dir, 'DS-1835b', path, 'sess-2')
  t('DS-1835 a seat whose calls the log does not hold has null tokens, never 0',
    JSON.stringify(jsonl(findingsPath(dir, 'DS-1835b'))[0]?.seats[1]), JSON.stringify({ role: 'codex', surviving: 1, input: null, output: null, ...notPrinted }))
  t('DS-1835 malformed seat figures are refused', parseFindings(marker({ seats: [{ role: 'correctness', surviving: 1, read: 1, outside: 2 }] }).replace(/^AUTOPILOT_FINDINGS: /, '')).ok, false)
}

rmSync(dir, { recursive: true, force: true })
if (fails) { console.log(`\n${fails} failed`); process.exit(1) }
console.log('\nall passed')
