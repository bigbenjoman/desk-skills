// suite: dispute judge (a review fix try's disputed finding, ruled on by the other vendor: uphold or escalate only)
// layer: L1
// covers: desk/bin/dispute-judge.mjs desk/bin/fix-tries.mjs
import * as DISPUTES_MOD from '../desk/bin/dispute-judge.mjs';
import * as FIX_TRIES_MOD from '../desk/bin/fix-tries.mjs';
import { actCodes, coded } from './act_codes.mjs';

const { fixBrief, fixTask, DISPUTE_LINE } = coded(FIX_TRIES_MOD);
const {
  parseDispute,
  markersSince,
  commentMarkers,
  disputesOf,
  findingOf,
  pendingDisputes,
  standingRulings,
  raisedBy,
  judgeFor,
  judgePrompt,
  readRuling,
  withRulings,
  ruleOn,
  callJudge,
  DISPUTED,
} = coded(DISPUTES_MOD);

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const AT = '2026-11-30T12:00:00.000Z';
const fix = { kind: 'review', try: 1, pr: 7, head: OLD, at: '2026-11-30T10:00:00.000Z' };
const finding = { sev: 'P1', text: 'src/a.ts:12 the loop never ends' };
const dispute = { try: 1, pr: 7, head: OLD, finding: 'P1: src/a.ts:12 the loop never ends', reasoning: 'it breaks at src/a.ts:15', at: AT };

// The marker a fix try prints.
t('a dispute reads its finding and reasoning', parseDispute('{"finding": "P1: x", "reasoning": "y"}'), { ok: true, dispute: { finding: 'P1: x', reasoning: 'y' } });
t('one with no reasoning does not read', parseDispute('{"finding": "P1: x"}').ok, false);
t('nor one that is not JSON', parseDispute('P1: x is wrong').why, 'not JSON');

// Only the markers from this try's spawn on are its own.
const say = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const spawn = (at) => JSON.stringify({ type: 'desk_spawn', session: 's', at });
const log = [spawn('2026-11-30T09:00:00.000Z'), say('AUTOPILOT_DISPUTE: {"finding": "P1: earlier", "reasoning": "r"}'),
  spawn('2026-11-30T10:05:00.000Z'), say('AUTOPILOT_DISPUTE: {"finding": "P1: src/a.ts:12 the loop never ends", "reasoning": "it breaks at src/a.ts:15"}')].join('\n');
t('the markers since the try\'s spawn leave out an earlier try\'s', markersSince(log, fix.at).filter(([k]) => k === 'AUTOPILOT_DISPUTE').map(([, v]) => JSON.parse(v).finding), ['P1: src/a.ts:12 the loop never ends']);
t('a log with no spawn since the try gives none', markersSince(log, '2026-12-01T00:00:00.000Z'), []);

// Recorded once, on a review fix try only.
const marks = [['AUTOPILOT_DISPUTE', '{"finding": "P1: src/a.ts:12 the loop never ends", "reasoning": "it breaks at src/a.ts:15"}'], ['AUTOPILOT_DISPUTE', 'nope']];
const got = disputesOf(marks, fix, [], AT);
t('a review try\'s dispute is recorded with its try, PR and head', got.added, [dispute]);
t('and a line that does not read is said', got.unreadable, [{ why: 'not JSON', raw: 'nope' }]);
t('a dispute already recorded is not recorded again', disputesOf(marks, fix, got.disputes, AT).added, []);
t('a try that is not a review fix records none', disputesOf(marks, { ...fix, kind: 'checks' }).added, []);

// A cloud session disputes in a PR comment, read once its try pushes.
const cmt = (login, createdAt, body) => ({ author: { login }, createdAt, body });
const cloudMarks = commentMarkers({
  comments: [cmt('bot', '2026-11-30T09:00:00Z', 'AUTOPILOT_DISPUTE: {"finding": "P1: earlier", "reasoning": "r"}'),
    cmt('bot', '2026-11-30T10:30:00Z', 'Fixed the rest.\nAUTOPILOT_DISPUTE: {"finding": "P1: src/a.ts:12 the loop never ends", "reasoning": "it breaks at src/a.ts:15"}'),
    cmt('someone', '2026-11-30T10:31:00Z', 'AUTOPILOT_DISPUTE: {"finding": "P1: other", "reasoning": "r"}'),
    cmt('bot', '2026-11-30T10:32:00Z', '<!-- desk -->\nAUTOPILOT_DISPUTE: {"finding": "P1: quoted", "reasoning": "r"}')],
  reviews: [{ author: { login: 'bot' }, submittedAt: '2026-11-30T10:20:00Z', body: 'AUTOPILOT_DISPUTE: {"finding": "P2: src/b.ts:3 x", "reasoning": "y"}' }],
  opener: 'Bot', since: '2026-11-30T10:00:00Z' });
t('issue-1923 AC1 a cloud try\'s disputes are its own PR comments since the send, oldest first, desk\'s own aside', cloudMarks.map(([, v]) => JSON.parse(v).finding), ['P2: src/b.ts:3 x', 'P1: src/a.ts:12 the loop never ends']);
t('issue-1923 AC1 and they record as a local try\'s do', disputesOf(cloudMarks, { ...fix, at: undefined, sent_at: '2026-11-30T10:00:00Z' }, [], AT).added.map((d) => d.finding), ['P2: src/b.ts:3 x', 'P1: src/a.ts:12 the loop never ends']);
t('issue-1923 AC1 with no send time none are read', commentMarkers({ comments: [cmt('bot', '2026-11-30T10:30:00Z', 'AUTOPILOT_DISPUTE: {}')], opener: 'bot' }), []);
t('issue-1923 AC1 nor with no opener recorded, so nobody else\'s comment is taken for the session\'s', commentMarkers({ comments: [cmt('someone', '2026-11-30T10:30:00Z', 'AUTOPILOT_DISPUTE: {}')], since: '2026-11-30T10:00:00Z' }), []);

// The finding a dispute names.
t('a dispute names the finding with its words, severity aside', findingOf('P1:  SRC/a.ts:12 the loop never ends', [finding]), finding);
t('or the one finding at its file:line, reworded', findingOf('src/a.ts:12 loops forever', [finding]), finding);
t('two at that file:line are not guessed between', findingOf('src/a.ts:12 loops forever', [finding, { sev: 'P0', text: 'src/a.ts:12 also leaks' }]), null);
t('a pending dispute is one with no ruling whose finding is still listed', pendingDisputes({ disputes: [dispute] }, [finding]), [{ dispute, finding }]);
const bulleted = { sev: 'P1', text: '- src/a.ts:12 the loop never ends' };
t('a finding reviewFindings lists with its bullet matches a dispute quoting it either way', [findingOf('P1: - src/a.ts:12 the loop never ends', [bulleted]), findingOf(dispute.finding, [bulleted])], [bulleted, bulleted]);
t('and goes to the judge without its bullet', pendingDisputes({ disputes: [dispute] }, [bulleted]), [{ dispute, finding }]);
t('one ruled on is not pending',pendingDisputes({ disputes: [dispute], rulings: [{ dispute, outcome: 'uphold' }] }, [finding]), []);
t('one whose finding is gone is not pending', pendingDisputes({ disputes: [dispute] }, [{ sev: 'P1', text: 'src/b.ts:1 other' }]), []);
const upheldOnce = { dispute, sev: 'P1', finding: finding.text, outcome: 'uphold' };
t('a later try\'s dispute of a finding already ruled on is not pending, so it is not judged again', pendingDisputes({ disputes: [dispute, { ...dispute, try: 2 }], rulings: [upheldOnce] }, [bulleted]), []);
t('a ruling stands while the review lists its finding', standingRulings({ rulings: [upheldOnce] }, [bulleted]), [upheldOnce]);
t('and not once it is gone', standingRulings({ rulings: [upheldOnce] }, [{ sev: 'P1', text: 'src/b.ts:1 other' }]), []);

// The judge is the other vendor; a mixed or unknown finder is Claude, so Codex judges.
t('AC1 a Claude reviewer\'s finding goes to Codex', [raisedBy('/desk-review'), judgeFor(raisedBy('/desk-review'))], ['claude', 'codex']);
t('AC1 a Codex reviewer\'s finding goes to Claude', [raisedBy('chatgpt-codex-connector'), judgeFor(raisedBy('codex review --base main'))], ['codex', 'claude']);
t('AC1 an unknown reviewer is Claude', raisedBy(null), 'claude');
t('AC1 gate reviewers that are all Codex are Codex', raisedBy(['chatgpt-codex-connector', 'codex-bot']), 'codex');
t('AC1 mixed gate reviewers are Claude, so Codex judges', [raisedBy(['claude', 'chatgpt-codex-connector']), raisedBy([])], ['claude', 'claude']);
const prompt = judgePrompt({ pr: 7, head: HEAD, finding, dispute });
t('AC1 the judge is given the finding, the dispute and the head', [prompt.includes('P1: src/a.ts:12 the loop never ends'), prompt.includes('it breaks at src/a.ts:15'), prompt.includes(HEAD)], [true, true, true]);
t('AC2 the judge is told it cannot dismiss', /You cannot dismiss a finding/.test(prompt), true);

// AC2: uphold or escalate, and any other answer is an escalation.
t('AC2 an uphold reads as one, with its reasoning', readRuling('src/a.ts:12 loops when the cursor is empty.\nRULING: uphold'), { outcome: 'uphold', answered: 'uphold', reasoning: 'src/a.ts:12 loops when the cursor is empty.' });
t('AC2 an escalation reads as one', readRuling('Hard to tell.\n**RULING:** escalate').outcome, 'escalate');
t('AC2 an attempted dismissal is an escalation', readRuling('The finding is wrong.\nRULING: dismiss'), { outcome: 'escalate', answered: 'dismiss', reasoning: 'The finding is wrong.' });
t('AC2 no ruling at all is an escalation', readRuling('I think it is fine.'), { outcome: 'escalate', answered: null, reasoning: 'I think it is fine.' });

// Applying the rulings to the review fix answer.
const rf = { call: 'requeue', fix: { try: 2, of: 4, pr: 7, head: HEAD, kind: 'review', findings: [finding] } };
const ruling = (outcome, answered, reasoning, o = {}) => ({ dispute, sev: 'P1', finding: finding.text, pr: 7, head: HEAD, raised_by: 'claude', judge: 'codex', outcome, answered, reasoning, ...o });
t('AC2 an uphold rides on the next try with the judge\'s reasoning', withRulings(rf, [ruling('uphold', 'uphold', 'it loops')]).fix.upheld, [{ finding: 'P1: src/a.ts:12 the loop never ends', reasoning: 'it loops', judge: 'codex' }]);
const esc = withRulings(rf, [ruling('escalate', 'escalate', 'the break may end it')]);
t('AC2 an escalation goes to the person with both sides', [esc.call, esc.why.startsWith(DISPUTED), esc.why.includes('it breaks at src/a.ts:15'), esc.why.includes('the break may end it')], ['stuck', true, true, true]);
const dis = withRulings(rf, [ruling('escalate', 'dismiss', 'wrong')]);
t('AC2 a dismissal goes to the person as an escalation, saying the judge may not dismiss', [dis.call, /answered "dismiss", which it may not, so it is escalated/.test(dis.why)], ['stuck', true]);
t('one escalation among upholds still goes to the person', withRulings(rf, [ruling('uphold', 'uphold', 'a'), ruling('escalate', 'escalate', 'b')]).call, 'stuck');
t('a stuck answer stays stuck, naming the uphold', withRulings({ call: 'stuck', act: 'settle', why: 'review not clean after 4 fix tries' }, [ruling('uphold', 'uphold', 'a')]).why, 'review not clean after 4 fix tries (the judge upheld P1: src/a.ts:12 the loop never ends)');
t('no rulings change nothing', withRulings(rf, []), rf);

// A ruling: the judge's answer, or an escalation saying why none was given.
const asked = [];
const call = (answer) => (x) => { asked.push(x); return answer; };
const base = { dispute, finding, pr: 7, head: HEAD, raised: 'claude', cwd: '/w', timeout: 60 };
const up = ruleOn({ ...base, call: call({ text: 'It loops.\nRULING: uphold' }) });
t('AC3 a ruling holds the finding, the dispute, the outcome and the reasoning', [up.finding, up.dispute.reasoning, up.outcome, up.reasoning, up.judge], [finding.text, dispute.reasoning, 'uphold', 'It loops.', 'codex']);
t('AC1 the Codex judge is called for a Claude finding, in the worktree', [asked[0].judge, asked[0].cwd], ['codex', '/w']);
t('AC3 a dismissal is recorded as an escalation, with what was answered', [ruleOn({ ...base, call: call({ text: 'RULING: dismiss' }) })].map((r) => [r.outcome, r.answered]), [['escalate', 'dismiss']]);
t('a judge that gave no answer escalates, saying why', [ruleOn({ ...base, call: call({ why: 'the Codex judge gave no answer (timed out after 60s)' }) })].map((r) => [r.outcome, r.why]), [['escalate', 'the Codex judge gave no answer (timed out after 60s)']]);
const before = asked.length;
const cannot = ruleOn({ ...base, cannot: 'config §3 codex-review is "no"', call: call({ text: 'RULING: uphold' }) });
t('a judge the pass may not call is not called, and the finding escalates', [cannot.outcome, cannot.why, asked.length - before], ['escalate', 'config §3 codex-review is "no"', 0]);

// The calls themselves, read-only, on a stub spawn.
const spawned = [];
const stub = (r) => (cmd, args, opts) => { spawned.push({ cmd, args, cwd: opts.cwd }); return r; };
t('a Codex judge runs codex-exec.mjs\'s read-only review form in the worktree', [callJudge({ judge: 'codex', prompt: 'p', cwd: '/w', timeout: 60, spawn: stub({ status: 0, stdout: 'RULING: uphold\n' }) }), spawned[0].args.slice(1, 5), spawned[0].cwd], [{ text: 'RULING: uphold\n' }, ['review', '--cd', '/w', '--codex-only'], '/w']);
t('a Codex call that times out gives why', callJudge({ judge: 'codex', prompt: 'p', cwd: '/w', timeout: 60, spawn: stub({ status: 124, stderr: '' }) }), { why: 'the Codex judge gave no answer (timed out after 60s)' });
t('a Claude judge runs headless with only its read tools', [callJudge({ judge: 'claude', prompt: 'p', cwd: '/w', timeout: 60, spawn: stub({ status: 0, stdout: '{"result": "RULING: escalate"}' }) }), spawned[2].args.slice(spawned[2].args.indexOf('--tools'), spawned[2].args.indexOf('--tools') + 2)], [{ text: 'RULING: escalate' }, ['--tools', 'Read,Grep,Glob']]);
t('a Claude judge with no login to take it is not called', callJudge({ judge: 'claude', prompt: 'p', cwd: '/w', timeout: 60, login: () => ({ refuse: 'signed out' }), spawn: () => { throw new Error('called'); } }), { why: 'no Claude login could take the judge\'s call (signed out)' });

// The fix try's brief: how to dispute, and the judge's reasoning quoted on an upheld finding.
const tk = { key: 'T-1', fix: { kind: 'review', try: 2, of: 4, pr: 7, head: HEAD, verdict: 'p1=1', findings: [finding], item_tries: [{ item: 'P1: src/a.ts:12 the loop never ends', try: 2 }] } };
t('a review try\'s brief says how to dispute a finding', fixBrief(tk).includes(DISPUTE_LINE), true);
t('and its task allows it', /or dispute one you are sure is wrong as the briefing says/.test(fixTask(tk)), true);
const upheld = fixBrief({ ...tk, fix: { ...tk.fix, upheld: [{ finding: 'P1: src/a.ts:12 the loop never ends', reasoning: 'It loops when the cursor is empty.', judge: 'codex' }] } });
t('AC2 an upheld finding\'s brief quotes the judge\'s reasoning and says it must be addressed', [/upheld them, so each must be addressed in this try and may not be disputed again/.test(upheld), upheld.includes('  > It loops when the cursor is empty.')], [true, true]);

{
  const { asked, uncoded } = actCodes();
  t('every call above that puts a PR to the person carries an act code the unblock map knows', JSON.stringify([asked > 0, uncoded]), JSON.stringify([true, []]));
}

if (fails) { console.log(`${fails} failure(s)`); process.exit(1); }
console.log('all passed');
