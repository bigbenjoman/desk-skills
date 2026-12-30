// suite: undraft (which §4 Clean review verdict values the pass can read a review against)
// layer: L2
import {
  DISPATCH_GRACE_MS,
  dispatchCall,
  dragCells,
  dragFiles,
  evidenceFixPlan,
  evidenceRecord,
  failureKey,
  firstErrorLine,
  fixTicket,
  missingShots,
  parseEvidenceRow,
  readFixes,
  recordDispatch,
  runFailed,
  runIdFrom,
  writeFixes,
} from '../desk/bin/evidence.mjs';
import {
  DEFAULT_STATE_CHECKS,
  runnerFault,
  untriggeredChecks,
} from '../desk/bin/gate.mjs';
import {
  followOnIn,
  followOnPending,
  unreadableFollowOn,
} from '../desk/bin/harvest.mjs';
import { verdictHandle } from '../desk/bin/pass/shared.mjs';
import * as PASS_UNDRAFT_MOD from '../desk/bin/pass/undraft.mjs';
import * as UNDRAFT_MOD from '../desk/bin/undraft.mjs';
import { render } from '../skills/desk-review/bin/verdict.mjs';
import {
  PULLBOT_APPROVAL,
  PULLBOT_CLEAN_COUNTS,
  PULLBOT_SHA,
  pullbotRound,
} from './fixtures/pullbot-review.mjs';
import { scratch } from './scratch.mjs';
import {
  execFileSync,
  spawnSync,
} from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { actCodes, coded } from './act_codes.mjs';

const {
  DESK_REVIEW_CLEAN,
  QUEUED_MARK,
  UPLOAD_CRASHED,
  VERDICT_CHECK,
  buildPark,
  cellPlan,
  doneVerdictLine,
  humanReviewed,
  leftOver,
  mergePark,
  mergedOnly,
  personHold,
  restsOn,
  restsOnAlways,
  restsOnCarries,
  reviewCarries,
  reviewScope,
  targetedReview,
  undraftCall,
  undraftComment,
  verdictCarries,
  withQueuedNote,
} = coded(UNDRAFT_MOD);
const { undraftWrite } = coded(PASS_UNDRAFT_MOD);
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const ALL_ZERO = 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0';
const CLEAN_TEXT = 'No findings. Nothing deferred or carried.';
const green = [{ name: 'tests', status: 'completed', conclusion: 'success' }];
const tk = { key: 'T-1' };
const marker = (counts, sha = HEAD) => `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${sha} ${counts} vendor=codex-cross round=1 -->\nclean`;
const review = (body, oid = HEAD, login = 'ben') => ({ author: { login }, body, commit: { oid } });
const call = (clean, reviews) => undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews, checks: green },
  { perm: 'yes', localReview: '/code-review', clean, handle: 'ben', required: ['tests'] });

// AC1: a plain-text row, and a desk-review verdict marker with every count desk-review writes at 0.
t('AC1 the counts read are every count desk-review writes', DESK_REVIEW_CLEAN, ALL_ZERO);
const zero = call('no findings', [review(marker(ALL_ZERO))]);
t('AC1 a clean marker under "no findings" is undrafted', zero?.call, 'ready');
t('AC1 it carries the marker it read', zero?.verdict?.sha, HEAD);
for (const k of ['p2', 'deferred', 'gaps', 'unrefuted', 'partial']) {
  t(`AC1 a marker with ${k}=1 alone is not`, call('no findings', [review(marker(ALL_ZERO.replace(`${k}=0`, `${k}=1`)))])?.why.includes(`${k}=1`), true);
}
t('AC1 a marker missing a count is not: the head is reviewed again (DS-316)', call('no findings', [review(marker('p0=0 p1=0 deferred=0 gaps=0'))])?.call, 'review');
const unread = marker('p0=0 p1=0 gaps=0').replace(/\nclean$/, `\n${CLEAN_TEXT}`);
t('AC1 nor read as a plain review under a heading stating the value', call('no findings', [review(unread)])?.why, 'its desk-review verdict marker is not one the review gate reads');
t('AC1 a marker for an older head is not', call('no findings', [review(marker(ALL_ZERO, OLD), OLD)])?.why.includes('not the head'), true);

// AC2: no marker, and the latest review at the head states the value.
const plain = call('no findings', [review(`## Code review\n\n**${CLEAN_TEXT}**`)]);
t('AC2 a review stating the value at the head, nothing left over, is undrafted', plain?.call, 'ready');
t('AC2 its verdict is the line stating the value', plain?.verdict, CLEAN_TEXT);
t('AC2 the comment quotes that line', undraftComment(plain.verdict, HEAD, 'no findings'),
  `Out of draft: the review posted on this head (\`${HEAD.slice(0, 12)}\`) is clean under §4 Clean review verdict (\`no findings\`).\n\n> \`${CLEAN_TEXT}\``);
const carried = call('no findings', [review('No findings.\n\n- Deferred: rename the helper (follow-up DS-300)\n- Carried from round 2: the retry cap')]);
t('AC2 deferred or carried items keep it draft', carried?.call, 'person');
t('AC2 and the reason names each one', carried?.why.includes('"Deferred: rename the helper (follow-up DS-300)"') && carried?.why.includes('"Carried from round 2: the retry cap"'), true);
t('AC2 and the action is to settle them', carried?.action, 'settle the findings or gaps on #701');
t('AC2 "no findings, one deferred" is still left over', leftOver('No blocking findings, one deferred to DS-300').length, 1);
t('AC2 "deferred: none" is not left over', leftOver('Deferred: none\nCarried: 0\nnothing to defer').length, 0);
t('AC2 "deferred: no timeout…" defers an item', leftOver('Deferred: no timeout on outbound requests\nCarried: 0 retries for transient failures').length, 2);
t('AC2 a deferral named "no …" keeps it draft', call('no findings', [review(`${CLEAN_TEXT}\nDeferred: no timeout on outbound requests`)])?.call, 'person');
t('AC2 a review stating it at an older commit is not read', call('no findings', [review(CLEAN_TEXT, OLD)])?.why.includes(`is for ${OLD.slice(0, 9)}, not the head`), true);
t('AC2 nor one with no commit recorded: it goes to a review worker (DS-316)', call('no findings', [review(CLEAN_TEXT, '')])?.call, 'review');
t('AC2 a review that does not state it is not clean', call('no findings', [review('Two issues, see inline.')])?.why.includes('does not open a line with "no findings"'), true);
t('AC2 nor one that only mentions it beside a finding', call('no findings', [review('Correctness: 1 finding, null deref at x.js:10\nSecurity: no findings. Nothing deferred or carried.')])?.call, 'person');
t('AC2 nor one that goes on to name a finding', call('no findings', [review(`${CLEAN_TEXT}\n\nCorrectness: 1 finding at x.js:10`)])?.why.includes('"Correctness: 1 finding at x.js:10"'), true);
t('AC2 nor "no findings in the docs"', call('no findings', [review('No findings in the docs; nothing deferred.')])?.call, 'person');
t('AC2 nor one silent on what is deferred or carried', call('no findings', [review('No findings.')])?.why.includes('not that nothing is deferred or carried'), true);
t('AC2 under "clean", "not clean" is not clean', call('clean', [review('Not clean. Nothing deferred.')])?.call, 'person');
t('AC2 only the handle\'s own review counts', call('no findings', [review(CLEAN_TEXT, HEAD, 'someone')])?.call, 'review');
t('AC2 an empty review (a reply to an inline comment) does not hide the verdict', call('no findings', [review(CLEAN_TEXT), review('')])?.call, 'ready');
t('AC2 a later review at the head that reports findings wins', call('no findings', [review(CLEAN_TEXT), review('2 findings, see inline.')])?.call, 'person');
// DS-281: and its P0 is a findings call for a fix worker, as under key=value counts.
t('AC2 the latest verdict wins over an earlier clean one', call('no findings', [review(CLEAN_TEXT), review(marker('p0=1 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'))])?.call, 'findings');
// It lists that P2 nowhere, so it goes once to a review worker (DS-2016), then to the person.
t('AC2 a marker with only a P2 under "no findings" is not clean', call('no findings', [review(marker(ALL_ZERO.replace('p2=0', 'p2=1')))])?.call, 'findings');

// AC3: key=value counts read as before; a review with no marker is no verdict.
t('AC3 key=value counts still undraft a clean marker', call('p0=0 p1=0 gaps=0', [review(marker(ALL_ZERO))])?.call, 'ready');
t('AC3 but not a marker the review gate rejects: the head is reviewed again (DS-316)', call('p0=0 p1=0 gaps=0', [review(marker('p0=0 p1=0 deferred=0 gaps=0'))])?.call, 'review');
t('AC3 and still ignore a plain review', call('p0=0 p1=0 gaps=0', [review(CLEAN_TEXT)])?.why, 'no desk-review verdict is posted on it');

// DS-544: a PullBot round's own markers are a verdict, compared on the counts PullBot writes.
{
  const at = (clean, reviews, head = PULLBOT_SHA) => undraftCall(tk, { number: 2640, head, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews, checks: green },
    { perm: 'yes', localReview: '/pullbot', clean, handle: 'ben', required: ['tests'] });
  const PLAIN = 'no P0, P1 or P2 findings';
  const round = review(pullbotRound(), PULLBOT_SHA);
  const approval = review(PULLBOT_APPROVAL, PULLBOT_SHA, 'mousedown');
  const plainClean = at(PLAIN, [round, approval]);
  t('DS-544 AC1 a clean PullBot round at the head under the plain-text row is undrafted', `${plainClean?.call} ${plainClean?.verdict?.sha === PULLBOT_SHA}`, 'ready true');
  t('DS-544 AC2 and under the counts row', at(PULLBOT_CLEAN_COUNTS, [round, approval])?.call, 'ready');
  for (const clean of [PLAIN, PULLBOT_CLEAN_COUNTS]) {
    const p1 = at(clean, [review(pullbotRound(PULLBOT_SHA, 'p0=0 p1=1 p2=0 deferred=0 gaps=0'), PULLBOT_SHA)]);
    t(`DS-544 AC3 a P1 at the head under "${clean}" goes to a fix worker, named`, `${p1?.call} ${p1?.why.includes('p1=1')}`, 'findings true');
    const old = at(clean, [review(pullbotRound(OLD), OLD)]);
    t(`DS-544 AC4 a round for an older head under "${clean}" asks for a review of the head`, `${old?.call} ${old?.why.includes(`its review verdict is for ${OLD.slice(0, 9)}, not the head`)}`, 'review true');
  }
  t('DS-544 AC1 another handle\'s round attests nothing', at(PLAIN, [review(pullbotRound(), PULLBOT_SHA, 'mousedown')])?.call, 'review');
  t('DS-544 a PullBot marker the gate cannot read is no verdict, never a plain review',
    at(PLAIN, [review(pullbotRound().replace(' rounds=5', ''), PULLBOT_SHA)])?.why, 'its PullBot verdict marker is not one the review gate reads');
}

// AC4: unset or not filled in.
for (const clean of [null, '', 'TODO (how the local review says clean)', 'none']) {
  const c = call(clean, [review(marker(ALL_ZERO))]);
  t(`AC4 ${JSON.stringify(clean)} is the person's, set with /desk-setup`, `${c?.call} ${c?.action}`, 'person set it with /desk-setup');
}
// So is one with no local review to read, or no handle whose verdict counts.
for (const [row, act] of [[{ localReview: 'none' }, 'review'], [{ handle: null }, 'setup']]) {
  const c = undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [], checks: [] }, { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests'], ...row });
  t(`a draft with ${JSON.stringify(row)} is the person's, with its act code`, `${c?.call} ${c?.act}`, `person ${act}`);
}

// DS-323 AC3: checks a workflow skips on a draft are not "not green". DS-1368: once the rest holds, the
// pass undrafts it where §3 pr-ready lets it, and the person otherwise.
const withChecks = (checks, reviews, o = {}) => undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews, checks },
  { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests'], ...o });
const skippedTests = [{ name: 'tests', status: 'completed', conclusion: 'skipped' }, { name: 'lint', status: 'completed', conclusion: 'success' }];
const allSkipped = skippedTests.map((c) => ({ ...c, conclusion: 'skipped' }));
const sk = withChecks(allSkipped, [review(marker(ALL_ZERO))]);
t('DS-1368 AC1 a clean draft whose every check was skipped is undrafted under pr-ready yes', `${sk?.call} ${sk?.verdict?.sha === HEAD}`, 'ready true');
const askd = withChecks(allSkipped, [review(marker(ALL_ZERO))], { perm: 'ask', permKey: 'pr-ready' });
t('DS-1368 AC2 under pr-ready ask it is the person\'s to undraft, worded as before', `${askd?.call} | ${askd?.why} | ${askd?.action}`, 'person | CI does not run on a draft, so its checks were skipped | undraft #701');
t('DS-1368 AC2 under pr-ready ask it is the person\'s even with the batch\'s approval', withChecks(allSkipped, [review(marker(ALL_ZERO))], { perm: 'ask', approved: true, permKey: 'pr-ready' })?.call, 'person');
t('DS-1368 AC1 one with a conflict is not undrafted', undraftCall(tk, { number: 701, head: HEAD, mergeable: 'CONFLICTING', mergeState: 'DIRTY', body: '', reviews: [review(marker(ALL_ZERO))], checks: allSkipped },
  { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests'], conflictUnreviewed: 'yes' })?.call, 'conflict');
t('DS-1368 AC3 one with no verdict at its head goes to a review worker', withChecks(allSkipped, [review(marker(ALL_ZERO, OLD), OLD)])?.call, 'review');
t('DS-1368 AC3 one whose review has gaps goes to a fix worker under autopilot-judgement yes', withChecks(allSkipped, [review(marker(ALL_ZERO.replace('gaps=0', 'gaps=2')))], { judgement: 'yes' })?.call, 'findings');
// A skipped required check passes, as branch protection counts it, so beside a success the draft is green.
t('DS-329 AC1 a clean draft whose required check was skipped beside a passing one undrafts', withChecks(skippedTests, [review(marker(ALL_ZERO))])?.call, 'ready');
t('DS-323 AC3 one whose review is not clean says that instead', withChecks(skippedTests.map((c) => ({ ...c, conclusion: 'skipped' })), [review(marker(ALL_ZERO.replace('gaps=0', 'gaps=2')))])?.why.includes('gaps=2'), true);
t('DS-323 AC3 a failed check beside a skipped one is still not green', withChecks([...skippedTests, { name: 'build', status: 'completed', conclusion: 'failure' }], [review(marker(ALL_ZERO))])?.why.startsWith('its checks are not green'), true);

// #831: a draft red only on checks the merge driver waives (§4 Known flaky checks) gets no fix worker: it
// leaves draft as a green one does, and the driver reruns and waives them.
{
  const flakyRed = [{ name: 'tests', status: 'completed', conclusion: 'success', runId: 1 }, { name: 'Integration', status: 'completed', conclusion: 'failure', runId: 9 }];
  const asked = [];
  const wv = (ok) => (names) => { asked.push(names.join(',')); return ok; };
  const draftOf = (checks, waived, perm = 'yes') => undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(marker(ALL_ZERO))], checks },
    { perm, localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests'], waived });
  t('#831 a clean draft red only on a waived check undrafts', draftOf(flakyRed, wv(true))?.call, 'ready');
  t('#831 the waiver is asked about the red checks only', asked.join(' '), 'Integration');
  t('#831 one the waiver does not cover goes to a fix worker, as before', draftOf(flakyRed, wv(false))?.call, 'checks');
  t('#831 with no waiver read, as before', draftOf(flakyRed, undefined)?.call, 'checks');
  t('#831 a required check red is never asked about', `${(asked.length = 0, draftOf([{ ...flakyRed[0], conclusion: 'failure' }, flakyRed[1]], wv(true))?.call)} ${asked.length}`, 'checks 0');
  const held = draftOf(flakyRed, wv(true), 'no');
  t('#831 without pr-ready, the person is told it is red only on known flaky checks', held?.why?.startsWith('it is clean, red only on §4 Known flaky checks the merge driver waives (Integration)'), true);
}

// DS-330: a draft whose red checks were all cancelled or timed out is re-run where §3 ci-rerun is yes.
const rerunPr = (checks, more = {}) => undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(marker(ALL_ZERO))], checks: [{ name: 'types', status: 'completed', conclusion: 'success' }, ...checks] },
  { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests'], rerun: 'yes', reruns: () => 0, cooledDown: true, ...more });
const cancelled = [{ name: 'tests', status: 'completed', conclusion: 'cancelled', runId: 11 }, { name: 'lint', status: 'completed', conclusion: 'timed_out', runId: 12 }];
const rr = rerunPr(cancelled);
t('DS-330 AC1 a cancelled and a timed-out run are re-run', `${rr?.call} ${rr?.runs.join(',')}`, 'rerun 11,12');
t('DS-330 AC1 with the gate as rerun.sh reads it', JSON.stringify(rr?.gate), '{"pending":[],"failedRuns":["11","12"],"reasons":["required check \\"tests\\" is cancelled","\\"lint\\" timed_out"],"failing":[{"name":"tests","runId":"11"},{"name":"lint","runId":"12"}]}');
const running = rerunPr([...cancelled, { name: 'build', status: 'in_progress', conclusion: null, runId: 11 }]);
t('DS-330 AC1 while another check still runs it waits, spending no rerun', `${running?.call} | ${running?.why}`, 'wait | checks still running (build) beside cancelled or timed-out ones, re-run once they finish');
// A red check no rerun or build clears takes the failed-check path: a checks call, for a fix worker (DS-316).
t('DS-330 AC2 a failure beside a cancelled check of the same name is not re-run', rerunPr([{ name: 'tests', status: 'completed', conclusion: 'failure', runId: 15 }, cancelled[0]])?.call, 'checks');
t('DS-330 AC1 and not put to the person', rr?.action, undefined);
t('DS-330 AC1 within the last rerun\'s cooldown it waits', rerunPr(cancelled, { cooledDown: false })?.call, 'wait');
t('DS-330 AC1 one rerun spent leaves another', rerunPr(cancelled, { reruns: () => 1 })?.call, 'rerun');
const again = rerunPr([{ name: 'tests', status: 'completed', conclusion: 'failure', runId: 13 }], { reruns: () => 1 });
t('DS-330 AC2 a rerun that fails takes the failed-check path', `${again?.call} | ${again?.why}`, 'checks | its checks are not green: required check "tests" is failure');
t('DS-330 AC2 so does a cancel beside a failure', rerunPr([cancelled[0], { name: 'build', status: 'completed', conclusion: 'failure', runId: 14 }])?.call, 'checks');
const spent = rerunPr(cancelled, { reruns: (name) => (name === 'tests' ? 2 : 1) });
t('DS-330 AC3 two reruns spent: the failed-check path, with the conclusion', `${spent?.call} | ${spent?.why}`, 'checks | its checks are not green: required check "tests" is cancelled; "lint" timed_out, still after 2 reruns at this head');
for (const rerun of ['ask', 'no', undefined]) {
  const c = rerunPr(cancelled, { rerun });
  t(`DS-330 AC4 ci-rerun ${rerun}: nothing is re-run, and no fix worker spends a try on it`, `${c?.call} | ${c?.why}`, 'person | its checks are not green: required check "tests" is cancelled; "lint" timed_out');
}
t('DS-330 a cancelled check with no run id has nothing to re-run', rerunPr([{ name: 'tests', status: 'completed', conclusion: 'cancelled' }])?.call, 'person');

// DS-498: a red check the runner killed or lost is re-run once, then the person's, never a fix worker's.
const note = (message) => ({ path: '.github', annotation_level: 'failure', message });
const step = (name, status, conclusion) => ({ name, status, conclusion });
const setUp = step('Set up job', 'completed', 'success');
const LOGS = {
  oom: { notes: [note('Process completed with exit code 137.')], job: { name: 'tests', steps: [setUp, step('Type-check', 'completed', 'failure'), step('Post', 'completed', 'skipped')] } },
  term: { notes: [note('Process completed with exit code 143.')], job: { name: 'tests', steps: [setUp, step('Tests', 'completed', 'failure')] } },
  shutdown: { notes: [note('The runner has received a shutdown signal. This can happen when the runner service is stopped, or a manually started runner is canceled.'), note('The operation was canceled.')], job: { name: 'tests', steps: [setUp, step('Tests', 'completed', 'cancelled')] } },
  hosted: { notes: [note('The hosted runner: GitHub Actions 7 lost communication with the server. Anything in your workflow that terminates the runner process, starves it for CPU/Memory, or blocks its network access can cause this error.')], job: { name: 'tests', steps: [] } },
  lost: { notes: [], job: { name: 'tests', steps: [setUp, step('Tests', 'in_progress', null), step('Post', 'pending', null)] } },
  code: { notes: [note('src/app.ts(3,7): error TS2322: Type \'string\' is not assignable to type \'number\'.'), note('Process completed with exit code 2.')], job: { name: 'tests', steps: [setUp, step('Type-check', 'completed', 'failure'), step('Post', 'completed', 'skipped')] } },
  exit1: { notes: [note('Process completed with exit code 1.')], job: { name: 'tests', steps: [setUp, step('Tests', 'completed', 'failure')] } },
};
const whyOf = (k) => runnerFault(LOGS[k].notes, LOGS[k].job);
t('DS-498 AC1 exit 137 is the runner out of memory', whyOf('oom'), 'exit code 137: the runner ran out of memory and killed it');
t('DS-498 AC1 exit 143 is the runner stopping it', whyOf('term'), 'exit code 143: the runner was stopped mid-job');
t('DS-498 AC1 a runner shutdown signal is the runner stopping it', whyOf('shutdown'), 'the runner received a shutdown signal mid-job');
t('DS-498 AC2 a hosted runner that lost communication is a lost runner', whyOf('hosted'), 'the runner lost communication with GitHub mid-job');
t('DS-498 AC2 steps left unfinished with none failed and no error line is a lost runner', whyOf('lost'), 'the runner was lost: steps were left unfinished with no error line');
t('DS-498 a type error is the code\'s, not the runner\'s', whyOf('code'), null);
t('DS-498 a bare exit 1 is the code\'s, not the runner\'s', whyOf('exit1'), null);
// Recorded from GitHub (gh run view --attempt 1 --json jobs, and the job's check-run annotations), trimmed
// to the fields read: bigbenjoman/pr-ninja run 41470904289 job 125364562971 (exit 137) and run 41789422277
// job 126439706836 (a self-hosted runner lost mid-job, its steps left in_progress and pending).
const pending = (name) => step(name, 'pending', '');
const RECORDED = {
  oom959: { notes: [{ annotation_level: 'warning', message: 'Node.js 20 is deprecated. The following actions target Node.js 20 but are being forced to run on Node.js 24: actions/cache/restore@v4, actions/checkout@v4, actions/setup-node@v4, pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1.' }, note('Process completed with exit code 137.'), note('@repo/api#type-check: command (/home/runner/_work/pr-ninja/pr-ninja/packages/api) /home/runner/setup-pnpm/node_modules/.bin/pnpm run type-check exited (137)')],
    job: { name: 'Run unit tests', conclusion: 'failure', steps: [setUp, step('Type-check every workspace except web (web is gated by the build)', 'completed', 'failure'), step('Post Run actions/setup-node@v4', 'completed', 'skipped')] } },
  lost956: { notes: [note('The self-hosted runner lost communication with the server. Verify the machine is running and has a healthy network connection. Anything in your workflow that terminates the runner process, starves it for CPU/Memory, or blocks its network access can cause this error.')],
    job: { name: 'Run unit tests', conclusion: 'failure', steps: [setUp, step('Generate Prisma client', 'completed', 'success'), step('Run apps/web vitest suite', 'in_progress', ''), pending('Run apps/portal vitest suite'), pending('Complete runner')] } },
};
t('DS-498 AC1 a recorded exit 137 is the runner out of memory', runnerFault(RECORDED.oom959.notes, RECORDED.oom959.job), 'exit code 137: the runner ran out of memory and killed it');
t('DS-498 AC2 a recorded lost self-hosted runner is a lost runner', runnerFault(RECORDED.lost956.notes, RECORDED.lost956.job), 'the runner lost communication with GitHub mid-job');
t('DS-498 AC2 and its unfinished steps alone, with no error line, are too', runnerFault([], RECORDED.lost956.job), 'the runner was lost: steps were left unfinished with no error line');
t('DS-498 unfinished steps beside an error line are not a lost runner', runnerFault([note('boom: assertion failed')], LOGS.lost.job), null);
t('DS-498 annotations that could not be read classify nothing', runnerFault(undefined, LOGS.lost.job), null);
const killedPr = (k, more = {}) => rerunPr([{ name: 'tests', status: 'completed', conclusion: 'failure', runId: 21 }], { fault: () => runnerFault(LOGS[k].notes, LOGS[k].job), ...more });
for (const k of ['oom', 'term', 'shutdown', 'hosted', 'lost']) {
  const c = killedPr(k);
  t(`DS-498 AC1/AC2 ${k}: the failed run is re-run, and no fix worker is sent`, `${c?.call} ${c?.runs?.join(',')} ${/^its checks were ended by the runner, not their code, so they are re-run once/.test(c?.why ?? '')}`, 'rerun 21 true');
}
t('DS-498 AC1 the rerun names why', killedPr('oom')?.why, 'its checks were ended by the runner, not their code, so they are re-run once: "tests" exit code 137: the runner ran out of memory and killed it');
t('DS-498 AC1 with the gate as rerun.sh reads it', JSON.stringify(killedPr('oom')?.gate?.failing), '[{"name":"tests","runId":"21"}]');
t('DS-498 AC1 within the last rerun\'s cooldown it waits', killedPr('oom', { cooledDown: false })?.why, 'checks re-run after they were ended by the runner ("tests" exit code 137: the runner ran out of memory and killed it), waiting out the rerun\'s cooldown');
t('DS-498 a code error still goes to a fix worker', killedPr('code')?.call, 'checks');
t('DS-498 so does a runner fault beside a code error', rerunPr([{ name: 'tests', status: 'completed', conclusion: 'failure', runId: 21 }, { name: 'lint', status: 'completed', conclusion: 'failure', runId: 22 }], { fault: (f) => (f.name === 'tests' ? runnerFault(LOGS.oom.notes, LOGS.oom.job) : null) })?.call, 'checks');
const killedAgain = killedPr('oom', { reruns: () => 1 });
t('DS-498 AC3 killed again after its one rerun: the person\'s, never a fix worker\'s', `${killedAgain?.call} | ${killedAgain?.why}`, 'person | its "tests" check was ended by the runner after desk re-ran it at this head: "tests" (exit code 137: the runner ran out of memory and killed it)');
t('DS-498 AC3 with the infrastructure fix, not a branch fix', killedAgain?.action, 'give that job a bigger runner, or cap the memory it uses (fewer test workers, a lower heap limit), then re-run it on #701');
t('DS-498 AC3 a rerun that then fails on its code goes to a fix worker', killedPr('code', { reruns: () => 1 })?.call, 'checks');
// Only a rerun GitHub accepted spends the one rerun: a refused one is tried again, up to RERUNS_MAX.
t('DS-498 AC1 a rerun GitHub refused is tried again', killedPr('oom', { reruns: () => 1, rerunsOk: () => 0 })?.call, 'rerun');
t('DS-498 AC1 one GitHub accepted is spent', killedPr('oom', { reruns: () => 1, rerunsOk: () => 1 })?.call, 'person');
const allRefused = killedPr('oom', { reruns: () => 2, rerunsOk: () => 0 });
t('DS-498 AC3 every rerun refused: the person\'s, never a fix worker\'s', `${allRefused?.call} | ${allRefused?.why}`, 'person | its "tests" check was ended by the runner, and GitHub refused desk\'s 2 reruns of it at this head: "tests" (exit code 137: the runner ran out of memory and killed it)');
// A runner shutdown GitHub reports as cancelled is the runner's too, not a cancelled check's two reruns.
const shutdownPr = (more = {}) => rerunPr([{ name: 'tests', status: 'completed', conclusion: 'cancelled', runId: 21 }], { fault: () => runnerFault(LOGS.shutdown.notes, LOGS.shutdown.job), ...more });
t('DS-498 AC1 a cancelled check with a shutdown signal is re-run once', `${shutdownPr()?.call} ${/ended by the runner/.test(shutdownPr()?.why ?? '')}`, 'rerun true');
t('DS-498 AC3 and once that rerun ran, the person\'s, not a fix worker\'s', shutdownPr({ reruns: () => 1 })?.call, 'person');
t('DS-498 AC4 with ci-rerun not yes it says reruns are not granted', /desk is not granted a rerun$/.test(shutdownPr({ rerun: 'no' })?.why ?? ''), true);
t('DS-498 a plain cancelled check is still re-run twice', rerunPr([{ name: 'tests', status: 'completed', conclusion: 'cancelled', runId: 21 }], { fault: () => null, reruns: () => 1 })?.call, 'rerun');
for (const rerun of ['ask', 'no', undefined]) {
  const c = killedPr('lost', { rerun });
  t(`DS-498 AC4 ci-rerun ${rerun}: no rerun, and it says reruns are not granted`, `${c?.call} | ${c?.why}`, `person | its "tests" check was ended by the runner, not its code: "tests" (the runner was lost: steps were left unfinished with no error line); config §3 ci-rerun is "${rerun ?? 'no'}", so desk is not granted a rerun`);
}

// A required check its workflow never runs on the PR's base is put to the person as the trigger to
// change, not a re-run.
const FEAT = 'feat/VPL-626-voice-pa-on-off-contacts';
const ciOn = (branches) => [{ file: '.github/workflows/ci.yml', text: `on:\n  push:\n    branches: [main]\n  pull_request:\n    branches: ${branches}\njobs:\n  ci:\n    name: tests\n` }];
const read410 = [];
const basePr = (base, branches) => undraftCall(tk, { number: 770, head: HEAD, base, branch: 'feature/VPL-627', mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(marker(ALL_ZERO))], checks: [{ name: 'Vercel', status: 'completed', conclusion: 'success' }] },
  { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests'], rerun: 'yes', reruns: () => 0, cooledDown: true,
    untriggered: (b, h, br) => { read410.push(`${b}@${h.slice(0, 3)} from ${br}`); return untriggeredChecks(['tests'], b, ciOn(branches), { branch: br }); } });
const u410 = basePr(FEAT, '[main, production]');
t('DS-410 AC1 the reason names the workflow trigger', u410?.why, `its checks are not green: required check "tests" never runs on PRs into ${FEAT} (workflow trigger: .github/workflows/ci.yml runs on pull requests only into main, production)`);
t('DS-410 AC1 the person is told the repo change, not a re-run', `${u410?.call} | ${/^add feat\/VPL-626-voice-pa-on-off-contacts \(or a pattern such as feat\/\*\*\) to the pull_request branches of the workflow that runs "tests"/.test(u410?.action ?? '')} | ${/fix or re-run/.test(u410?.action ?? '')}`, 'person | true | false');
t('DS-410 the workflows are read for the PR\'s base at its head, with its branch', read410[0], `${FEAT}@aaa from feature/VPL-627`);
const fixed410 = basePr(FEAT, "[main, 'feat/**']");
t('DS-410 negative control: a trigger that takes the base keeps today\'s call and words', `${fixed410?.call} | ${fixed410?.why} | ${fixed410?.action}`, 'checks | its checks are not green: required check "tests" has not reported | fix or re-run the checks on #770');
// DS-1318: a draft held only by a review gate that never reported, with no verdict at its head, goes to a
// review worker; with a clean verdict there it leaves draft, as beside a red or pending one (DS-2096).
{
  const GATE = '🔐 Review gate';
  const cfg1318 = { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests', GATE], stateChecks: [{ name: GATE, kind: 'approval' }] };
  const draft1318 = (reviews, cfg = cfg1318) => undraftCall(tk, { number: 771, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews, checks: green }, cfg);
  t('DS-1318 AC1 a draft held only by a review gate that never reported, no verdict: a review worker', draft1318([])?.call, 'review');
  const cleanAt = [review(marker(ALL_ZERO))];
  t('DS-2096 AC2 with a clean verdict at the head it leaves draft, whatever the kind of the gate', ['approval', 'external', null].map((kind) => draft1318(cleanAt, { ...cfg1318, stateChecks: [{ name: GATE, kind }] })?.call).join(), 'ready,ready,ready');
  const asked = draft1318(cleanAt, { ...cfg1318, perm: 'no', permKey: 'pr-ready' });
  t('DS-2096 AC2 or is the person\'s to undraft, naming the gate', `${asked?.act} ${asked?.why}`, `undraft it is clean, waiting only on §4 State checks (${GATE}), and config §3 pr-ready is "no"`);
  t('DS-2096 negative control: a clean draft lacking a required code check too, or desk\'s own verdict check, stays held',
    ['build', 'desk-review verdict'].map((name) => draft1318(cleanAt, { ...cfg1318, required: ['tests', GATE, name] })?.call).join(), 'checks,checks');
  const based = (more) => undraftCall(tk, { number: 771, head: HEAD, base: FEAT, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: cleanAt, checks: green }, { ...cfg1318, ...more });
  t('DS-2096 negative control: a gate no workflow runs on its base, or that a base sync starts, is held for that',
    [based({ untriggered: () => ({ [GATE]: 'is never run on this base' }) }), based({ stale: () => ({ behind: { [GATE]: 'needs a sync' } }) })].map((c) => `${c?.call} ${c?.act}`).join(), 'person trigger,wait undefined');
  t('DS-1318 a bare state check missing is the person\'s as before', draft1318([], { ...cfg1318, stateChecks: [{ name: GATE, kind: null }] })?.call, 'checks');
}
read410.length = 0;
const green410 = undraftCall(tk, { number: 770, head: HEAD, base: FEAT, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(marker(ALL_ZERO))], checks: green },
  { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests'], untriggered: () => { read410.push('read'); return {}; } });
t('DS-410 AC2 once the check reports green the PR is undrafted as today, with no workflow read', `${green410?.call} | ${read410.length}`, 'ready | 0');
// DS-416: one only the default branch's workflow runs on the base waits for the pass's base sync and
// reopen, and is not put to the person as a trigger to add.
const stalePr = (stale) => undraftCall(tk, { number: 771, head: HEAD, base: FEAT, baseHead: 'b1', branch: 'feature/VPL-627', mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(marker(ALL_ZERO))], checks: [{ name: 'Vercel', status: 'completed', conclusion: 'success' }] },
  { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests'], rerun: 'yes', reruns: () => 0, cooledDown: true, untriggered: () => ({}), stale });
const behind416 = { tests: `has not reported because ${FEAT} is behind main, whose copy of its workflow runs it on PRs into ${FEAT}: syncing ${FEAT} with main and reopening the PR starts it` };
const s416 = stalePr(() => ({ behind: behind416, reopen: {} }));
t('DS-416 a draft behind the default branch waits on the base sync, naming no workflow change', `${s416?.call} | ${s416?.why}`, `wait | its base ${FEAT} is to be synced or the PR reopened before CI runs: required check "tests" ${behind416.tests}`);
t('DS-416 negative control: with nothing stale it goes as before', stalePr(() => ({ behind: {}, reopen: {} }))?.call, 'checks');

// DS-330: the pass reruns through rerun.sh, the merge driver's own rerun, against a fake gh.
const tmp = scratch('undraft-rerun-');
mkdirSync(join(tmp, 'bin'));
writeFileSync(join(tmp, 'bin', 'gh'), `#!/usr/bin/env bash\necho "$*" >> "${tmp}/gh.log"\n`, { mode: 0o755 });
const rerunSh = (perm) => spawnSync('bash', [fileURLToPath(new URL('../desk/bin/rerun.sh', import.meta.url)), join(tmp, 'sd'), 'o/r', '701', HEAD], {
  input: JSON.stringify({ gate: rr.gate }), encoding: 'utf8', env: { ...process.env, PATH: `${join(tmp, 'bin')}:${process.env.PATH}`, ...(perm ? { RERUN_PERM: perm } : {}) },
});
const read = (f) => { try { return readFileSync(join(tmp, f), 'utf8'); } catch { return ''; } };
rerunSh(undefined);
t('DS-330 AC4 rerun.sh with no RERUN_PERM reruns nothing', read('gh.log'), '');
const ran = rerunSh('yes');
t('DS-330 AC1 rerun.sh reruns each run with --failed', read('gh.log'), 'run rerun 11 --repo o/r --failed\nrun rerun 12 --repo o/r --failed\n');
t('DS-330 AC1 and records it in the driver\'s files', `${read(`sd/reruns-701-${HEAD}`)}|${read(`sd/reruns-ok-701-${HEAD}`)}|${/^\d+\n$/.test(read('sd/cooldown-701'))}`, 'tests\nlint\n|tests\nlint\n|true');
t('DS-330 AC1 rerun.sh exits 0', ran.status, 0);
// It also reads what the first rerun came to (second-rerun.mjs), so only the reruns are counted here.
const ghCalls = () => read('gh.log').split('\n').filter(Boolean);
rerunSh('yes');
t('DS-330 AC1 a second rerun inside the cooldown is not made', ghCalls().filter((l) => l.startsWith('run rerun ')).length, 2);
// #1417: an outside reviewer's gate (a §4 State check of kind external) the only red check, as while that
// reviewer is down: the driver's rerun makes no gh call and leaves the PR's rerun count where it was.
const ext1417 = { gate: { pending: [], failedRuns: [], failedJobs: [], failing: [{ name: '🔐 Review gate', runId: '7' }], reasons: ['"🔐 Review gate" failure'],
  stateFailing: [{ name: '🔐 Review gate', kind: 'external', login: 'agent-pullbot', runId: '7', why: 'no review from agent-pullbot at the head' }] } };
const before1417 = ghCalls().length;
const ran1417 = spawnSync('bash', [fileURLToPath(new URL('../desk/bin/rerun.sh', import.meta.url)), join(tmp, 'sd'), 'o/r', '951', HEAD], {
  input: JSON.stringify(ext1417), encoding: 'utf8', env: { ...process.env, PATH: `${join(tmp, 'bin')}:${process.env.PATH}`, RERUN_PERM: 'yes' } });
t('#1417 AC2 the driver reruns no reviewer\'s gate check, and its rerun count is unchanged',
  JSON.stringify([ran1417.status, ghCalls().length - before1417, read(`sd/reruns-951-${HEAD}`), /a state check: a rerun reads the same PR state, so it is not rerun/.test(ran1417.stdout)]), JSON.stringify([0, 0, '', true]));
rmSync(tmp, { recursive: true, force: true });

// DS-490: a check pending with its run completed (an orphaned job), or pending past the limit, is
// re-run once, then put to the person naming the job.
const NOW = Date.parse('2026-11-06T10:00:00Z');
const at = (h) => new Date(NOW - h * 36e5).toISOString();
const ORPHAN = { name: 'Cookie Notice (local build)', status: 'in_progress', conclusion: null, runId: '41593194273', startedAt: at(75) };
const doneRun = { status: 'completed', startedAt: at(75), jobs: [{ databaseId: 9001, name: ORPHAN.name, status: 'in_progress', startedAt: at(75) }, { databaseId: 9002, name: 'tests', status: 'completed' }] };
const runs490 = [];
const stuckPr = (checks, run, more = {}) => rerunPr([{ name: 'tests', status: 'completed', conclusion: 'success', runId: '41593194273' }, ...checks], { now: NOW, cancels: () => 0, runOf: (id) => { runs490.push(id); return run; }, ...more });
const o490 = stuckPr([ORPHAN], doneRun);
t('DS-490 AC1 a job left in progress by a completed run is re-run as that job only', `${o490?.call} | ${o490?.why}`, `rerun | "${ORPHAN.name}" is still in_progress though its run 41593194273 has completed, so that job is re-run`);
t('DS-490 AC1 with the gate rerun.sh reads, by job id', JSON.stringify(o490?.gate?.failedJobs), `[{"runId":"41593194273","jobId":"9001","name":"${ORPHAN.name}","why":"whose run completed without it"}]`);
t('DS-490 AC1 and no whole-run rerun', `${o490?.gate?.failedRuns.length} ${o490?.gate?.pending.length}`, '0 0');
t('DS-490 AC1 the run is read by the check\'s run id', runs490[0], '41593194273');
t('DS-490 AC1 a job the run already reports completed is not re-run (the rollup lags)', stuckPr([ORPHAN], { ...doneRun, jobs: [{ ...doneRun.jobs[0], status: 'completed' }] })?.call, 'wait');
t('DS-490 AC1 negative control: a young check in a running run still waits', `${stuckPr([{ ...ORPHAN, startedAt: at(1) }], { ...doneRun, status: 'in_progress', jobs: [{ ...doneRun.jobs[0], startedAt: at(1) }] })?.call}`, 'wait');
t('DS-490 AC1 negative control: an unreadable run waits', stuckPr([ORPHAN], null)?.call, 'wait');
t('DS-490 AC1 an orphan beside a cancelled check is re-run rather than waited on', stuckPr([ORPHAN, { name: 'lint', status: 'completed', conclusion: 'cancelled', runId: '12' }], doneRun)?.call, 'rerun');
const live = { ...doneRun, status: 'in_progress' };
const c490 = stuckPr([ORPHAN], live);
t('DS-490 AC2 pending past the limit with its run in progress: the run is cancelled to re-run it', `${c490?.call} | ${c490?.runs} | ${c490?.checks} | ${c490?.why}`,
  `cancel | 41593194273 | ${ORPHAN.name} | "${ORPHAN.name}" has been in_progress for 3d 3h with its run 41593194273 still in progress, past the 6h 0m limit, so the run is cancelled and its checks re-run`);
t('DS-490 AC2 just under the limit it waits', stuckPr([{ ...ORPHAN, startedAt: at(5.9) }], { ...live, jobs: [{ ...live.jobs[0], startedAt: at(5.9) }] })?.call, 'wait');
const second = stuckPr([ORPHAN], live, { cancels: (n) => (n === ORPHAN.name ? 1 : 0) });
t('DS-490 AC2 on a second expiry it is the person\'s, naming the job', `${second?.call} | ${second?.job} | ${second?.action}`, `person | ${ORPHAN.name} | re-run job "${ORPHAN.name}" of run 41593194273 on #701 once a runner can take it`);
t('DS-490 AC2 a rerun for an earlier cancel is not this expiry\'s try: the run is still cancelled once', stuckPr([ORPHAN], live, { reruns: (n) => (n === ORPHAN.name ? 1 : 0) })?.call, 'cancel');
t('DS-490 AC2 an orphan already re-run at this head is the person\'s', `${stuckPr([ORPHAN], doneRun, { reruns: (n) => (n === ORPHAN.name ? 1 : 0) })?.why}`, `"${ORPHAN.name}" is still in_progress though its run 41593194273 has completed, after it was re-run once at this head`);
t('DS-490 with ci-rerun not yes a stuck check is the person\'s', stuckPr([ORPHAN], doneRun, { rerun: 'ask' })?.why.endsWith('config §3 ci-rerun is "ask"'), true);
t('DS-490 a queued job with no start reads its age from the run', stuckPr([{ ...ORPHAN, status: 'queued', startedAt: '0001-01-01T00:00:00Z' }], { ...live, jobs: [{ ...live.jobs[0], status: 'queued', startedAt: '0001-01-01T00:00:00Z' }] })?.call, 'cancel');

const reads = () => runs490.length;
let before = reads();
t('DS-1267 AC1 a draft read from the mirror has no run read while its pending check is inside the limit', [stuckPr([{ ...ORPHAN, startedAt: at(1) }], doneRun, { mirrored: true })?.call, reads() - before].join(' '), 'wait 0');
before = reads();
t('DS-1267 AC1 past the limit, or with no start of its own, its run is read', [stuckPr([ORPHAN], doneRun, { mirrored: true })?.call, stuckPr([{ ...ORPHAN, startedAt: null }], doneRun, { mirrored: true })?.call, reads() - before].join(' '), 'rerun rerun 2');

// DS-2012: a check waiting on an offline self-hosted runner is the runner's, never the draft's person's.
{
  const SINCE = at(75);
  const VERA = { name: 'VERA walks the preview', status: 'queued', conclusion: null, runId: '77', jobId: '78', startedAt: SINCE };
  const ended = (conclusion) => ({ ...VERA, status: 'completed', conclusion });
  const wait = (offline, ran = false, registered = true) => () => ({ labels: 'self-hosted, vera', since: SINCE, offline, registered, ran });
  const pr = (checks, more = {}) => stuckPr(checks, { status: 'in_progress', startedAt: SINCE, jobs: [{ databaseId: 78, name: VERA.name, status: 'queued', startedAt: SINCE }] }, { runnerWait: wait(true), ...more });
  const GATE = { name: 'Review gate', status: 'completed', conclusion: 'failure', runId: '90', jobId: '91' };
  const gates = { stateChecks: [{ name: 'Review gate', kind: 'approval' }] };
  const said = '"VERA walks the preview" waits on the self-hosted runner labelled self-hosted, vera, which has taken no job since 2026-11-03 07:00Z, so it';

  const q = pr([VERA]);
  t('DS-2012 a check queued past the limit on an offline runner is left queued, not cancelled', `${q?.call} | ${q?.why}`, `wait | ${said} stays queued`);
  t('DS-2012 AC5 the call names it for the runner\'s item', JSON.stringify(q?.offline), JSON.stringify([{ name: VERA.name, runId: '77', labels: 'self-hosted, vera', since: SINCE, status: 'queued' }]));
  t('DS-2012 negative control: its runner online, the stuck run is cancelled as before', pr([VERA], { runnerWait: wait(false) })?.call, 'cancel');
  t('DS-2012 negative control: a check queued 5 minutes names no runner', JSON.stringify(pr([{ ...VERA, startedAt: at(5 / 60) }])?.offline), undefined);
  const c = pr([ended('cancelled')], { reruns: () => 2 });
  t('DS-2012 AC5 a cancelled one waits, whatever tries it spent', `${c?.call} | ${c?.why}`, `wait | ${said} is re-run once that runner is online`);
  t('DS-2012 AC5 so it does beside a red review gate', pr([ended('cancelled'), GATE], gates)?.call, 'wait');
  t('DS-2012 one GitHub failed after a day with no runner waits too', pr([ended('failure')])?.call, 'wait');
  t('DS-2012 negative control: one a runner took and failed goes to a fix worker', pr([ended('failure')], { runnerWait: wait(true, true) })?.call, 'checks');
  const red = pr([ended('cancelled'), { name: 'build', status: 'completed', conclusion: 'failure', runId: '80', jobId: '81' }], { runnerWait: (x) => (x.name === VERA.name ? wait(true)() : null) });
  t('DS-2012 beside a red check, that check alone goes to a fix worker, the runner still named', `${red?.call} ${red?.failing?.map((f) => f.name)} ${red?.offline?.length}`, 'checks build 1');
  t('DS-2012 a required check that runs after a queued one is not asked for', pr([VERA], { required: ['tests', 'after VERA'] })?.call, 'wait');
  const back = pr([ended('cancelled')], { runnerWait: wait(false) });
  t('DS-2012 AC6 the runner back online, the cancelled check is re-run', `${back?.call} ${back?.runs} ${back?.offline}`, 'rerun 77 undefined');
  const beside = pr([ended('cancelled'), GATE], { ...gates, runnerWait: wait(false) });
  t('DS-2012 AC6 beside a red review gate too, the gate left out of the rerun', `${beside?.call} ${beside?.gate?.failing.map((f) => f.name)}`, `rerun ${VERA.name}`);
  t('DS-2012 AC6 and one that failed with no runner', pr([ended('failure')], { runnerWait: (x) => (x.name === VERA.name ? wait(false)() : null) })?.call, 'rerun');
  t('DS-2012 one cancelled on a runner that boots for each job, none registered now, is re-run', pr([ended('cancelled')], { runnerWait: wait(true, false, false) })?.call, 'rerun');
  t('DS-2012 so is one cancelled after a runner took it, whose runner is offline now', pr([ended('cancelled')], { runnerWait: wait(true, true) })?.call, 'rerun');
  t('DS-2012 its rerun queued past the limit waits under the runner', pr([VERA], { runnerWait: wait(true, false, false) })?.call, 'wait');
  // The gate job reads the others' results, so it fails once one of them is cancelled.
  const CI = { name: 'CI gate', status: 'completed', conclusion: 'failure', runId: '77', jobId: '79' };
  const only = (w) => ({ required: ['CI gate'], runnerWait: (x) => (x.name === VERA.name ? w() : null), runsAfter: (_head, job, check) => job === VERA.name && check === 'CI gate' });
  const gated = pr([ended('cancelled'), CI], only(wait(true)));
  t('DS-2012 AC5 a required gate that failed for the cancelled check waits with it', `${gated?.call} ${gated?.offline?.map((o) => [o.name, o.after])}`, `wait ${VERA.name},CI gate`);
  const again = pr([ended('cancelled'), CI], only(wait(false)));
  t('DS-2012 AC6 both are re-run once the runner is online', `${again?.call} ${again?.runs} ${again?.gate?.failing.map((f) => f.name)}`, `rerun 77 CI gate,${VERA.name}`);
  t('DS-2012 negative control: a gate in another run, or one that runs after nothing here, goes to a fix worker', [pr([ended('cancelled'), { ...CI, runId: '80' }], only(wait(true)))?.call, pr([ended('cancelled'), CI], { ...only(wait(true)), runsAfter: () => false })?.call].join(), 'checks,checks');
  const both = pr([ended('cancelled'), CI, { name: 'build', status: 'completed', conclusion: 'failure', runId: '77', jobId: '81' }], only(wait(true)));
  t('DS-2012 beside a job that failed itself, that one alone goes to the fix worker', `${both?.call} ${both?.failing?.map((f) => f.name)}`, 'checks build');
  // GitHub re-runs no run still in progress, as one with a job queued on the offline runner is.
  const cut = (runId) => ({ name: 'e2e', status: 'completed', conclusion: 'cancelled', runId, jobId: '82' });
  const vera = { runnerWait: (x) => (x.name === VERA.name ? wait(true)() : null), reruns: () => 0 };
  t('DS-2012 a check cancelled in the queued one\'s own run waits with it, spending no try', pr([VERA, cut('77')], vera)?.call, 'wait');
  const other = pr([VERA, cut('77'), { ...cut('80'), name: 'unit' }], vera);
  t('DS-2012 one in another run is re-run now, that run alone', `${other?.call} ${other?.runs} ${other?.gate?.failing.map((f) => f.name)}`, 'rerun 80 unit');
  // Two workflows may each have a job of one name: each check is read as its own run's.
  const build = (workflow, runId, status, conclusion = null) => ({ name: 'build', workflow, status, conclusion, runId, jobId: `${runId}1`, startedAt: SINCE });
  const builds = (x) => (x.name === 'build' && x.conclusion !== 'failure' ? wait(true)() : null);
  const cuts = ['77', '80'].map((runId) => pr([build('CI', '77', 'queued'), build('Release', '80', 'queued'), cut(runId)], { required: ['build'], runnerWait: builds, reruns: () => 0 }));
  t('DS-2012 a job queued under one name in each of two runs keeps both runs from a re-run', cuts.map((x) => `${x?.call} ${x?.offline?.map((o) => o.runId)}`).join(' | '), 'wait 77,80 | wait 77,80');
  for (const required of [['build'], []]) {
    const mixed = pr([build('CI', '77', 'queued'), build('Release', '80', 'completed', 'failure')], { required, runnerWait: builds });
    t(`DS-2012 one that failed on the code beside one queued goes to a fix worker, its tries kept (${required.length ? 'required' : 'not required'})`, `${mixed?.call} ${mixed?.failing?.map((f) => f.runId)} ${mixed?.offline?.map((o) => o.runId)} [${mixed?.untested}]`, 'checks 80 77 []');
  }
  const asked = [];
  pr([{ ...ended('cancelled'), workflow: 'CI' }, { ...CI, workflow: 'CI' }], { ...only(wait(true)), runsAfter: (...a) => { asked.push(a.slice(1)); return true; } });
  t('DS-2012 a failed check is asked about with its run\'s workflow', JSON.stringify(asked), JSON.stringify([[VERA.name, 'CI gate', 'CI']]));
  t('DS-2012 AC6 with §3 ci-rerun not yes nothing is re-run', pr([ended('cancelled')], { runnerWait: wait(false), rerun: 'ask' })?.call, 'person');
}

// DS-490: rerun.sh re-runs the orphaned job by its id, and logs which and why.
const tmp490 = scratch('undraft-orphan-');
mkdirSync(join(tmp490, 'bin'));
writeFileSync(join(tmp490, 'bin', 'gh'), `#!/usr/bin/env bash\necho "$*" >> "${tmp490}/gh.log"\n`, { mode: 0o755 });
const orphanRun = spawnSync('bash', [fileURLToPath(new URL('../desk/bin/rerun.sh', import.meta.url)), join(tmp490, 'sd'), 'o/r', '701', HEAD], {
  input: JSON.stringify({ gate: o490.gate }), encoding: 'utf8', env: { ...process.env, PATH: `${join(tmp490, 'bin')}:${process.env.PATH}`, RERUN_PERM: 'yes' },
});
const read490 = (f) => { try { return readFileSync(join(tmp490, f), 'utf8'); } catch { return ''; } };
t('DS-490 AC1 rerun.sh re-runs that job only', read490('gh.log'), 'run rerun --job 9001 --repo o/r\n');
t('DS-490 AC1 and logs the job and why', orphanRun.stdout.trim(), `#701 red + completed -> rerun job 9001 of run 41593194273 ("${ORPHAN.name}"), whose run completed without it`);
t('DS-490 AC2 the rerun is recorded, so a second expiry is the person\'s', read490(`sd/reruns-701-${HEAD}`), `${ORPHAN.name}\n`);
rmSync(tmp490, { recursive: true, force: true });

// DS-327: a draft red only on checks §4 Check builds names gets that build, once per head, then a re-run.
const FLOWS = { name: 'Flows image', status: 'completed', conclusion: 'failure', runId: 21 };
const builds = [{ name: 'Flows image', command: './scripts/ensure-flows-image.sh' }];
const buildPr = (checks, built = null, more = {}) => rerunPr([{ name: 'tests', status: 'completed', conclusion: 'success' }, ...checks], { builds, built: (h) => (h === HEAD ? built : null), ...more });
const b0 = buildPr([FLOWS]);
t('DS-327 AC1 no build at this head yet: build it', `${b0?.call} | ${b0?.command} | ${b0?.checks} | ${b0?.runs}`, 'build | ./scripts/ensure-flows-image.sh | Flows image | 21');
t('DS-327 AC1 while it runs it waits', buildPr([FLOWS], { state: 'running', command: b0.command })?.why, `its check build \`./scripts/ensure-flows-image.sh\` is running at ${HEAD.slice(0, 9)}, then "Flows image" is re-run`);
const ok = { state: 'done', command: b0.command, code: 0, tail: 'pushed', reran: null };
t('DS-327 AC1 once it succeeded, the check is re-run', `${buildPr([FLOWS], ok)?.call} ${buildPr([FLOWS], ok)?.runs}`, 'rebuilt 21');
t('DS-327 AC1 while the re-run runs, it waits as any running check does', buildPr([{ ...FLOWS, status: 'in_progress', conclusion: null }], { ...ok, reran: { ok: true } })?.call, 'wait');
const failed = buildPr([FLOWS], { ...ok, code: 3, tail: 'step 7 / no Docker context' });
t('DS-327 AC2 a failed build is the person\'s, with the command, its exit code and its last lines', `${failed?.call} | ${failed?.why} | ${failed?.action}`,
  `person | its check build \`./scripts/ensure-flows-image.sh\` exited 3 at ${HEAD.slice(0, 9)}: step 7 / no Docker context | fix the build, run it at the head of #701, then re-run "Flows image"`);
t('DS-327 AC2 a build stopped before it wrote a code says so', buildPr([FLOWS], { ...ok, code: null, tail: '' })?.why, `its check build \`./scripts/ensure-flows-image.sh\` stopped before it finished at ${HEAD.slice(0, 9)}`);
const refused = buildPr([FLOWS], { ...ok, reran: { ok: false, out: 'run 21: HTTP 403' } });
t('DS-327 AC2 a refused re-run is the person\'s', `${refused?.call} | ${refused?.action}`, 'person | re-run "Flows image" on #701');
const still = buildPr([FLOWS], { ...ok, reran: { ok: true, out: '' } });
t('DS-327 AC3 still red after the build and its re-run: the person, naming the check', `${still?.call} | ${still?.why}`,
  `person | "Flows image" is still red at ${HEAD.slice(0, 9)} after its check build \`./scripts/ensure-flows-image.sh\` ran and the check was re-run`);
t('DS-327 AC3 a build at another head is not this head\'s', buildPr([FLOWS], null, { built: (h) => (h === OLD ? ok : null) })?.call, 'build');
t('DS-327 AC4 a red check the row does not name beside it is handled as before', buildPr([FLOWS, { name: 'lint', status: 'completed', conclusion: 'failure', runId: 22 }])?.why,
  'its checks are not green: "Flows image" failure; "lint" failure; none of them is a §4 Required check');
t('DS-327 AC4 so is any red check with no row', buildPr([FLOWS], null, { builds: [] })?.call, 'checks');
// DS-647: the build starts whatever else is running; only its re-run waits, and only on its own run.
const LINT_OTHER = { name: 'Lint, Type Check & Build', status: 'in_progress', conclusion: null, runId: 31 };
const LINT_SAME = { ...LINT_OTHER, runId: 21 };
const LINT_UNKNOWN = { ...LINT_OTHER, runId: undefined };
const c647 = buildPr([FLOWS, LINT_OTHER]);
t('DS-647 AC1 a check build red beside a check running in another run is built at once', `${c647?.call} | ${c647?.runs}`, 'build | 21');
t('DS-647 AC1 so is one beside a check running in its own run', buildPr([FLOWS, LINT_SAME])?.call, 'build');
const w647 = buildPr([FLOWS, LINT_SAME], ok);
t('DS-647 AC2 built, with a check still running in its own run, the re-run waits', `${w647?.call} | ${w647?.why}`,
  `wait | its check build \`./scripts/ensure-flows-image.sh\` ran at ${HEAD.slice(0, 9)}; "Flows image" is re-run once Lint, Type Check & Build finishes, as GitHub re-runs no run still in progress`);
const r647 = buildPr([FLOWS, LINT_OTHER], ok);
t('DS-647 AC3 built, with only another run\'s check running, it is re-run', `${r647?.call} | ${r647?.runs}`, 'rebuilt | 21');
t('DS-647 AC5 built, beside a running check whose run is unknown, the re-run waits as before', buildPr([FLOWS, LINT_UNKNOWN], ok)?.call, 'wait');
t('DS-647 built, with no run id on the failing check, every running check holds the re-run', rerunPr([{ name: 'tests', status: 'completed', conclusion: 'success' }, { ...FLOWS, runId: undefined }, LINT_OTHER], { builds, built: (h) => (h === HEAD ? ok : null) })?.call, 'wait');
t('DS-647 a failed build beside a running check waits for it, as before', buildPr([FLOWS, LINT_OTHER], { ...ok, code: 3, tail: 'x' })?.call, 'wait');
t('DS-647 a build still running beside one waits on itself', buildPr([FLOWS, LINT_OTHER], { state: 'running', command: b0.command })?.why, `its check build \`./scripts/ensure-flows-image.sh\` is running at ${HEAD.slice(0, 9)}, then "Flows image" is re-run`);
t('DS-647 negative control: a red check the row does not name beside a running one is not built', buildPr([FLOWS, LINT_OTHER, { name: 'lint', status: 'completed', conclusion: 'failure', runId: 22 }])?.call === 'build', false);
for (const rerun of ['ask', 'no']) {
  const u = buildPr([FLOWS], null, { rerun });
  t(`DS-863 AC3 ci-rerun ${rerun}: nothing is built, and the person is told why, with the command`, `${u?.call} | ${u?.why} | ${u?.action}`,
    `person | "Flows image" red at ${HEAD.slice(0, 9)} was not built, though §4 Check builds clears it: config §3 ci-rerun is "${rerun}", so the pass neither runs \`./scripts/ensure-flows-image.sh\` nor re-runs the check | run \`./scripts/ensure-flows-image.sh\` at the head of #701, then re-run "Flows image"`);
}
t('DS-863 AC3 negative control: ci-rerun not yes beside a red check the row does not name, a fix worker gets it as before',
  buildPr([FLOWS, { name: 'lint', status: 'completed', conclusion: 'failure', runId: 22 }], null, { rerun: 'no' })?.call, 'checks');
t('DS-863 AC3 negative control: ci-rerun not yes, a cancelled build check is not blamed on a missing build',
  buildPr([{ ...FLOWS, conclusion: 'cancelled' }], null, { rerun: 'no' })?.why.includes('was not built'), false);
t('DS-863 AC3 a required check that never reported is named beside the unbuilt one',
  buildPr([FLOWS], null, { rerun: 'no', required: ['tests', 'deploy'] })?.why.endsWith('nor re-runs the check; its checks are not green besides: required check "deploy" has not reported'), true);
t('DS-863 AC3 negative control: ci-rerun not yes while a check still runs, the draft waits for it first',
  buildPr([FLOWS, { ...LINT_OTHER, runId: 31 }], null, { rerun: 'no' })?.call, 'wait');
// DS-2096: each says when the check alone holds the draft, for the pass to read it against an outage.
t('DS-2096 a build\'s answer, or an unbuilt check\'s, says the check alone holds the draft',
  [failed, refused, still, b0, buildPr([FLOWS], ok), buildPr([FLOWS], null, { rerun: 'no' })].map((c) => `${c?.call} ${c?.alone} ${c?.own} ${c?.failing?.map((f) => f.name)}`).join(),
  ['person', 'person', 'person', 'build', 'rebuilt', 'person'].map((x) => `${x} true true Flows image`).join());
t('DS-2096 but not beside a required check that has not reported', [buildPr([FLOWS], { ...ok, code: 3 }, { required: ['tests', 'deploy'] }), buildPr([FLOWS], null, { rerun: 'no', required: ['tests', 'deploy'] })].map((c) => `${c?.call} ${c?.alone}`).join(), 'person undefined,person undefined');

// DS-440: a check build that failed at a head behind its base goes to a worker that merges the base.
const behindTail = { ...ok, code: 1, tail: "main's backend/ has changed since this branch was cut" };
const behind = buildPr([FLOWS], behindTail, { behind: (h) => (h === HEAD ? 'main' : null) });
t('DS-440 AC1 a failed build behind the base is a sync, naming the base', `${behind?.call} | ${behind?.base} | ${behind?.why}`,
  `sync | main | its check build \`./scripts/ensure-flows-image.sh\` exited 1 at ${HEAD.slice(0, 9)}: main's backend/ has changed since this branch was cut; its head is behind main`);
t('DS-440 AC4 a failed build at a head up to date with its base is the person\'s, as before', buildPr([FLOWS], behindTail, { behind: () => null })?.call, 'person');
t('DS-440 AC4 so is one where git cannot say', buildPr([FLOWS], behindTail)?.call, 'person');
t('DS-440 a build that succeeded behind the base is re-run, not synced', buildPr([FLOWS], ok, { behind: () => 'main' })?.call, 'rebuilt');
const afterSync = undraftCall({ key: 'T-1', fix: { try: 1, of: 2, kind: 'sync', base: 'main', finished: '2026-11-06T10:00:00Z' }, result: { summary: 'pr=701 jira=In Review said=renumbered migration 125 to 126' } },
  { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(marker(ALL_ZERO))], checks: [{ name: 'tests', status: 'completed', conclusion: 'success' }, FLOWS] },
  { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests'], rerun: 'yes', reruns: () => 0, cooledDown: true, builds, built: () => behindTail, behind: () => null });
t('DS-440 AC5 a build still failing at the head a sync try left names that try\'s outcome', afterSync?.why,
  `its check build \`./scripts/ensure-flows-image.sh\` exited 1 at ${HEAD.slice(0, 9)}: main's backend/ has changed since this branch was cut, after sync try 1 of 2 merged main, which said: pr=701 jira=In Review said=renumbered migration 125 to 126`);

// DS-327 AC5: /desk-setup proposes the row from the instructions, and the row is a config row.
const doc = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
t('DS-327 AC5 setup step 1 proposes §4 Check builds, not prose only', /\*\*Check builds\.\*\*[\s\S]*propose it for §4 Check builds[\s\S]*Never leave it as prose only/.test(doc('../skills/desk-setup/references/step-1-detect.md')), true);
t('DS-327 AC5 the config template has the row', /^\| Check builds \| /m.test(doc('../desk-config.md')), true);
const cbDir = scratch('desk-check-builds-');
writeFileSync(join(cbDir, 'config.md'), '## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Check builds | `Flows image: ./scripts/ensure-flows-image.sh` |\n');
const cbList = spawnSync('node', [fileURLToPath(new URL('../desk/bin/desk-env-cli.mjs', import.meta.url)), 'list', 'check-builds'],
  { encoding: 'utf8', env: { ...process.env, DESK_CONFIG: join(cbDir, 'config.md'), DESK_MACHINE: join(cbDir, 'none.md'), HOME: cbDir } });
t('DS-327 AC5 desk-env reads the row as check-builds', `${cbList.status} ${cbList.stdout.trim()}`, '0 Flows image: ./scripts/ensure-flows-image.sh');
rmSync(cbDir, { recursive: true, force: true });

// DS-402: a worker's park whose only blocker is a red §4 Check builds check is recorded done, so the pass builds it.
const s5 = doc('../skills/desk-autopilot/references/worker-contract-stage-5.md');
t('DS-402 AC1 the Stage 5 to 7 contract says a red Check builds check is finished DONE, not parked',
  /\*\*A red check §4 Check builds names\*\*[^]*?is not a\s+park, at Stage 6 or 7[^]*?print `AUTOPILOT_DONE`/.test(s5), true);
// VPL-603's park, as its worker printed it.
const P603 = 'PR #744 is open as a draft, but its Flows image check fails because ECR has no voicepa/flows-lambda:staging-tree-6bf03fb. Can someone run ./scripts/ensure-flows-image.sh';
const TESTS_OK = { name: 'tests', status: 'completed', conclusion: 'success' };
const prOf = (checks, more = {}) => ({ state: 'OPEN', isDraft: true, checks: [TESTS_OK, ...checks], ...more });
const bp = (question, pr, more = {}) => {
  let read = 0;
  const r = buildPark(question, () => { read++; return pr; }, { builds, rerun: 'yes', required: ['tests'], ...more });
  return { r, read };
};
const p603 = bp(P603, prOf([FLOWS]));
t('DS-402 AC2 VPL-603\'s park, its draft red only on "Flows image": recorded done with the build', `${p603.r?.checks} | ${p603.r?.command}`, 'Flows image | ./scripts/ensure-flows-image.sh');
t('DS-402 AC2 a park naming only the command counts too', bp('Can someone run ./scripts/ensure-flows-image.sh at the head?', prOf([FLOWS])).r?.checks?.join(), 'Flows image');
const LINT = { name: 'lint', status: 'completed', conclusion: 'failure', runId: 22 };
t('DS-402 AC3 a red check the row does not name beside it: parked as today', bp(P603, prOf([FLOWS, LINT])).r, null);
t('DS-402 AC2 a build-only park that names the steps it did not reach, as every park must, counts too',
  bp(`${P603}. Not reached: the review comment, the Jira comment and the transition to In Review`, prOf([FLOWS])).r?.checks?.join(), 'Flows image');
t('DS-402 AC3 a question that only mentions the remaining steps, beside the build: parked as today',
  bp(`${P603}. Before the remaining steps, should we delete the existing customer records or preserve them?`, prOf([FLOWS])).r, null);
t('DS-402 AC3 a not-reached tail that also asks something: parked as today',
  bp(`${P603}. Not reached: the Jira comment, so confirm the fee`, prOf([FLOWS])).r, null);
t('DS-402 AC2 a "Steps not reached" tail with the PR number and stage counts too',
  bp(`${P603}. Steps not reached: the review comment on PR #744 (stage 7), the Jira comment and transition`, prOf([FLOWS])).r?.checks?.join(), 'Flows image');
t('DS-402 AC3 a tail of only step words that is a question: parked as today',
  bp(`${P603}. Remaining steps: post the review or the transition?`, prOf([FLOWS])).r, null);
t('DS-402 AC2 a tail ending in a full stop counts too',
  bp(`${P603}. Not reached: the Jira comment and the transition.`, prOf([FLOWS])).r?.checks?.join(), 'Flows image');
t('DS-402 AC2 a tail naming self-review and desk-review, hyphens kept, counts too',
  bp(`${P603}. Not reached: self-review — the desk-review comment, the Jira comment and transition`, prOf([FLOWS])).r?.checks?.join(), 'Flows image');
t('DS-402 AC3 a park of only its not-reached steps, naming no build: parked as today',
  bp('Not reached: the Jira comment and the transition', prOf([FLOWS])).r, null);
t('DS-402 AC3 a park naming the build and asking something else beside it: parked as today',
  bp('Flows image is red, run ./scripts/ensure-flows-image.sh; also confirm whether the fee should be £5 or £10', prOf([FLOWS])).r, null);
t('DS-402 AC3 a park naming the build, then a question on its own line: parked as today',
  bp(`${P603}\nShould the copy say "Sign in" or "Log in"`, prOf([FLOWS])).r, null);
t('DS-402 AC3 a park naming no build check: the PR is never read', JSON.stringify(bp('Should the copy say "Sign in" or "Log in"?', prOf([FLOWS]))), '{"r":null,"read":0}');
t('DS-402 AC3 a PR out of draft: parked as today', bp(P603, prOf([FLOWS], { isDraft: false })).r, null);
t('DS-402 AC3 no open PR: parked as today', bp(P603, null).r, null);
t('DS-402 AC3 a check still running: parked as today', bp(P603, prOf([FLOWS, { name: 'lint', status: 'in_progress', conclusion: null }])).r, null);
t('DS-402 AC3 nothing red: parked as today', bp(P603, prOf([])).r, null);
for (const rerun of ['ask', 'no']) t(`DS-402 AC3 ci-rerun ${rerun}, so the pass builds nothing: parked as today`, bp(P603, prOf([FLOWS]), { rerun }).r, null);

// DS-509: a worker's park that waits only on its own green, clean PR merging is no park.
{
  const COND = { kind: 'pr-merged', pr: 871 };
  const GRANT = { by: 'config', why: 'config §3 autopilot-merge is "yes" and pr-merge-green is "yes"' };
  const pr871 = (more = {}) => ({ state: 'OPEN', number: 871, head: HEAD, checks: green, ...more });
  const mp = (cond, pr, more = {}) => mergePark(cond, () => pr, { required: ['tests'], verdict: () => ({ clean: true }), ready: 'yes', merge: GRANT, ...more });
  t('DS-509 AC1 green at head, clean review, pr-ready and the merge grant yes: recorded done on the PR', JSON.stringify(mp(COND, pr871())), JSON.stringify({ call: 'done', pr: 871, head: HEAD }));
  t('DS-509 AC3 a clears-when other than its PR merging stays a park', mp({ kind: 'pr-ready', pr: 871 }, pr871()), null);
  t('DS-509 AC3 a clears-when on another PR stays a park', mp({ kind: 'pr-merged', pr: 900 }, pr871()), null);
  t('DS-509 AC3 no open PR stays a park', mp(COND, null), null);
  t('DS-509 AC3 a red check stays a park', mp(COND, pr871({ checks: [{ name: 'tests', status: 'completed', conclusion: 'failure' }] })), null);
  t('DS-509 AC3 a check still running stays a park', mp(COND, pr871({ checks: [{ name: 'tests', status: 'in_progress', conclusion: null }] })), null);
  t('DS-509 AC3 no clean review at the head stays a park', mp(COND, pr871(), { verdict: () => ({ clean: false }) }), null);
  t('DS-509 AC3 an unread review stays a park', mp(COND, pr871(), { verdict: () => null }), null);
  const ask = mp(COND, pr871(), { merge: { by: null, why: 'config §3 pr-merge-green is "ask" with no batch approval' } });
  t('DS-509 AC4 pr-merge-green not yes: the merge question, naming the row', `${ask?.call} | ${ask?.question}`,
    `ask | PR #871 is green at ${HEAD.slice(0, 9)} with a clean review, and desk does not merge it because config §3 pr-merge-green is "ask" with no batch approval: undraft and merge it on GitHub, or set that row to yes with /desk-setup, and desk merges it; the ticket is then done`);
  t('DS-509 AC4 pr-ready not yes: the question names it too', /config §3 pr-ready is "no"/.test(mp(COND, pr871(), { ready: 'no' })?.question ?? ''), true);
  // AC2: the DONE marker's follow-on steps.
  const fo = (s) => { const { steps, error } = followOnIn(s); return JSON.stringify({ steps, error }); };
  t('DS-509 AC2 a DONE line with follow_on keeps each step and its row',
    fo('pr=871 jira=In Review follow_on=[{"step": "run provision-telnyx-assistant.ts --env staging", "row": "staging-write"}, {"step": "start staging-crons frequent"}] said=two steps wait on the merge'),
    JSON.stringify({ steps: [{ step: 'run provision-telnyx-assistant.ts --env staging', row: 'staging-write' }, { step: 'start staging-crons frequent', row: null }], error: null }));
  t('DS-509 AC2 a step naming a ] in its text still reads', followOnIn('pr=1 follow_on=[{"step": "run x [staging]", "row": null}]').steps[0]?.step, 'run x [staging]');
  t('DS-509 AC2 no follow_on: none', fo('pr=871 jira=In Review'), JSON.stringify({ steps: [], error: null }));
  t('DS-509 AC2 one that does not read says so and keeps none', followOnIn('pr=1 follow_on=[{"step": 3}]').error?.startsWith('an entry is not'), true);
  t('DS-509 AC2 one that is not JSON says so', followOnIn('pr=1 follow_on={} said=x').error, 'not a JSON array');
  const word = followOnIn('pr=1 jira=none follow_on="studia-web-peak-check" said=one step');
  t('issue-1549 AC1 a bare word is kept as one step, with a repair',
    JSON.stringify([word.steps, word.error, word.raw, word.repaired]),
    JSON.stringify([[{ step: 'studia-web-peak-check', row: null }], null, '"studia-web-peak-check"', 'not a JSON array, read as [{"step":"studia-web-peak-check","row":null}]']));
  const list = followOnIn('pr=1 follow_on="a, b"');
  t('issue-1549 AC1 a comma-separated list is kept as one step a name, with a repair',
    `${JSON.stringify(list.steps)} ${!!list.repaired}`, '[{"step":"a","row":null},{"step":"b","row":null}] true');
  t('issue-1549 AC1 a bare word stops at the next field', followOnIn('pr=1 follow_on=peak-check jira=none').steps[0]?.step, 'peak-check');
  for (const field of ['"a", "b"', "'a', 'b'", "'a, b'", 'a,b'])
    t(`issue-1549 AC1 the list ${field} is kept as one step a name`, JSON.stringify(followOnIn(`pr=1 follow_on=${field} said=x`).steps), '[{"step":"a","row":null},{"step":"b","row":null}]');
  for (const field of ['none', 'null', '"none"', 'N/A', '-', ''])
    t(`issue-1549 AC1 follow_on=${field} keeps no step and reads as none, repaired`,
      ((f) => `${f.steps.length} ${f.error} ${!!f.repaired}`)(followOnIn(`pr=1 follow_on=${field} said=x`)), '0 null true');
  const obj = followOnIn('pr=1 follow_on={} said=x');
  t('issue-1549 AC2 an object keeps nothing, with its raw text to report',
    `${obj.steps.length} ${obj.repaired} ${obj.raw} ${unreadableFollowOn(obj.raw)}`, '0 null {} follow-on unreadable: {}');
  t('issue-1549 AC2 an array that does not read gives its raw text too', followOnIn('pr=1 follow_on=[{"step": 3}] said=x').raw, '[{"step": 3}]');
  const proper = followOnIn('pr=1 follow_on=[{"step": "run x", "row": null}]');
  t('issue-1549 AC3 a well-formed array is unchanged, with no repair',
    JSON.stringify([proper.steps, proper.error, proper.repaired]), JSON.stringify([[{ step: 'run x', row: null }], null, null]));
  // AC4: the worker's check before it prints its DONE line rejects a bare word and passes the array.
  const HARVEST = fileURLToPath(new URL('../desk/bin/harvest.mjs', import.meta.url));
  const check = (line) => { const r = spawnSync(process.execPath, [HARVEST, '--check-done', line], { encoding: 'utf8', timeout: 30_000 }); return `${r.status} ${(r.stdout + r.stderr).trim()}`; };
  t('issue-1549 AC4 the self-check rejects a bare word, naming the array form',
    check('AUTOPILOT_DONE: pr=1 jira=none follow_on=peak-check').startsWith('1 follow_on= is not a JSON array, read as [{"step":"peak-check","row":null}]; write it as the JSON array: follow_on=[{"step"'), true);
  t('issue-1549 AC4 and an object', check('AUTOPILOT_DONE: pr=1 follow_on={} said=x').startsWith('1 not a JSON array: follow_on=['), true);
  t('issue-1549 AC4 the array passes', check('AUTOPILOT_DONE: pr=1 jira=none follow_on=[{"step": "run x", "row": null}] said=y'), '0 reads as 1 follow-on step(s)');
  t('DS-2025 the self-check refuses a "clears_when" no pass can check, naming the step', check('AUTOPILOT_DONE: pr=1 follow_on=[{"step": "run x", "row": null, "clears_when": "when it rains"}]').startsWith('1 follow_on= step "run x" has a "clears_when" no pass can check: "when it rains" is not one of: pr <n> merged'), true);
  t('issue-1549 AC4 no follow_on= passes', check('AUTOPILOT_DONE: pr=1 jira=none'), '0 no follow_on=');
  t('DS-1976 the self-check refuses an already_fixed= naming no PR or commit', check('AUTOPILOT_DONE: pr=none jira=To Do already_fixed=DS-1921').startsWith('1 already_fixed= is "DS-1921"; write the pull request or commit'), true);
  t('DS-1976 and passes one that does', check('AUTOPILOT_DONE: pr=none jira=To Do already_fixed=#3010'), '0 no follow_on=');
  // #1599 AC2 AC4: a step a follow-step checker runs that names a desk file desk never writes is refused.
  const checkStep = (s, row = null) => check(`AUTOPILOT_DONE: pr=1 follow_on=${JSON.stringify([{ step: s, row }])}`);
  t('#1599 AC2 AC4 the self-check refuses a step naming a missing file, naming it',
    /^1 follow_on= step "read base-red\.jsonl for main read red twice" names base-red\.jsonl, which no desk file is and desk does not write[\s\S]*Reword it/.test(checkStep('read base-red.jsonl for main read red twice')), true);
  t('#1599 AC2 it refuses a state .json desk never writes, naming it', /^1 follow_on= step .* names \$DESK_STATE\/red-reads\.json, which/.test(checkStep('read $DESK_STATE/red-reads.json for main read red twice')), true);
  t('#1599 AC2 and passes one naming a log desk writes', checkStep("read maintenance.log for main's tests check read red twice"), '0 reads as 1 follow-on step(s)');
  t('#1599 AC2 the same runnable step is refused with no row and accepted with one: a step with a row is the person\'s, not checked for files',
    [checkStep('read base-red.jsonl for main read red twice')[0], checkStep('read base-red.jsonl for main read red twice', 'staging-read')].join(' | '), '1 | 0 reads as 1 follow-on step(s)');
  const session = (more) => check(`AUTOPILOT_DONE: pr=1 follow_on=${JSON.stringify([{ step: 'stop a worker and watch it come back', row: null, session: true, ...more }])}`);
  t('DS-2030 the self-check passes a step marked "session", which is kept', `${session({})} ${JSON.stringify(followOnIn('pr=1 follow_on=[{"step": "x", "row": null, "session": true}, {"step": "y", "row": null, "session": false}]').steps)}`,
    '0 reads as 1 follow-on step(s) [{"step":"x","row":null,"session":true},{"step":"y","row":null}]');
  t('DS-2030 it refuses one no session can take, and a "session" that is not true or false',
    [session({ row: 'staging-write' }), session({ after: 'production' }), session({ step: 'deploy the worker stack' })].map((x) => /^1 follow_on= step .* is marked "session", but/.test(x)).concat(/^1 an entry's "session" is not true or false/.test(session({ session: 'yes' }))).join(), 'true,true,true,true');
  t('issue-1549 AC4 follow_on=none is rejected, saying to leave it out',
    check('AUTOPILOT_DONE: pr=1 jira=none follow_on=none').startsWith('1 follow_on= "none" names no step, read as none; with no steps leave follow_on= out'), true);
  t('DS-785 AC1 a step whose "after" is production keeps that gate',
    fo('pr=1 follow_on=[{"step": "open Osteopaths in the production portal", "row": null, "after": "production"}, {"step": "call staging", "row": null, "after": "main"}]'),
    JSON.stringify({ steps: [{ step: 'open Osteopaths in the production portal', row: null, after: 'production' }, { step: 'call staging', row: null, after: 'main' }], error: null }));
  t('DS-785 AC6 a step with no "after", or "after": "merge", keeps the merge gate, written as no after',
    fo('pr=1 follow_on=[{"step": "run x", "row": null}, {"step": "run y", "row": null, "after": "merge"}]'),
    JSON.stringify({ steps: [{ step: 'run x', row: null }, { step: 'run y', row: null }], error: null }));
  const badAfter = followOnIn('pr=1 follow_on=[{"step": "run x", "row": null}, {"step": "run y", "row": null, "after": "staging"}]');
  t('DS-785 AC7 an "after" that is not merge, main or production keeps nothing and names the entry',
    `${badAfter.steps.length} ${badAfter.error}`, '0 an entry\'s "after" is not one of merge, main, production: {"step":"run y","row":null,"after":"staging"}');
  t('DS-966 AC2 a step\'s "wait_days" is kept',
    fo('pr=1 follow_on=[{"step": "read audit.jsonl", "row": null, "wait_days": 14}]'), JSON.stringify({ steps: [{ step: 'read audit.jsonl', row: null, wait_days: 14 }], error: null }));
  t('DS-966 a "wait_days" that is not a positive number keeps nothing',
    followOnIn('pr=1 follow_on=[{"step": "read audit.jsonl", "row": null, "wait_days": "2w"}]').error?.startsWith('an entry\'s "wait_days" is not a positive number'), true);
  t('DS-2026 AC3 the criterion a step names is kept',
    fo('pr=1 follow_on=[{"step": "ring the line", "row": null, "after": "main", "gap": " AC7 "}]'), JSON.stringify({ steps: [{ step: 'ring the line', row: null, after: 'main', gap: 'AC7' }], error: null }));
  t('DS-2026 a "gap" that is not a name keeps nothing, naming the entry',
    followOnIn('pr=1 follow_on=[{"step": "ring the line", "row": null, "gap": 7}]').error, 'an entry\'s "gap" is not a criterion\'s name on one line: {"step":"ring the line","row":null,"gap":7}');
  const twins = followOnIn('pr=1 follow_on=[{"step": "read audit.jsonl", "row": null, "wait_days": 7}, {"step": "read audit.jsonl", "row": null, "wait_days": 28}]');
  t('DS-966 two steps alike but for their wait keep nothing, as one would settle the other',
    `${twins.steps.length} ${twins.error}`, '0 two entries have the same "step" and "after": "read audit.jsonl"');
  t('DS-966 the same text under two gates is two steps',
    followOnIn('pr=1 follow_on=[{"step": "read audit.jsonl", "row": null}, {"step": "read audit.jsonl", "row": null, "after": "main"}]').steps.length, 2);
  const waits = (c) => followOnIn(`pr=1 follow_on=[{"step": "run x", "row": null, "clears_when": ${JSON.stringify(c)}}]`);
  t('DS-2025 a step\'s "clears_when" is kept as the condition a park\'s reads as, and "none" as no condition',
    JSON.stringify(['pr 812 merged', 'ticket ABC-41 done', 'none'].map((c) => waits(c).steps[0]?.clears_when ?? null)), '[{"kind":"pr-merged","pr":812},{"kind":"ticket-done","ticket":"ABC-41"},null]');
  t('DS-2025 AC6 one no pass can check for a merged ticket keeps the step, marked unreadable, and says why',
    JSON.stringify(['when it rains', 'git push origin feat/x succeeds', 'lock test free', 'file out/x.csv exists', 5].map((c) => [waits(c).steps[0]?.clears_when.kind, waits(c).error, waits(c).unread?.length])),
    JSON.stringify(Array(5).fill(['unreadable', null, 1])));
  const step = [{ step: 'run x', row: null }];
  t('DS-509 AC5 a merged ticket with steps not yet run waits on the person', followOnPending({ merged_at: '2026-11-08T10:00:00Z', follow_on: step }), true);
  t('DS-509 AC5 one not merged, one said run, and one with no steps do not',
    [{ follow_on: step }, { merged_at: '2026-11-08T10:00:00Z', follow_on: step, follow_on_done: '2026-11-08T11:00:00Z' }, { merged_at: '2026-11-08T10:00:00Z', follow_on: [] }].some(followOnPending), false);
  // The worker brief forbids the park and names the follow-on form.
  const s5c = doc('../skills/desk-autopilot/references/worker-contract-stage-5.md');
  t('DS-509 the Stage 5 to 7 contract forbids a "who merges it" park', /\*\*Who merges your PR is never a park\.\*\*[^]*?print `AUTOPILOT_DONE`/.test(s5c), true);
  t('DS-509 the Stage 5 to 7 contract makes post-merge steps follow-ons on the DONE line', /\*\*Steps that can only run once your PR merges are follow-ons, not a park\*\*[^]*?follow_on=\[\{"step"/.test(s5c), true);
}

// Evidence workflow: screenshot cells a repo's own workflow fills are started there, not put to the person.
{
  const EVB = 'Before | After\n_drag a-before.png_ | _drag a-after.png_\n\n```evidence\na-before.png | before | /x | 1280\n```\n';
  const ev = (body, cfgX = {}) => undraftCall(tk, { number: 740, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body, reviews: [review(marker(ALL_ZERO))], checks: green },
    { perm: 'yes', localReview: '/desk-review', clean: 'p0=0 p1=0 gaps=0', handle: 'ben', required: ['tests'], evidence: { workflow: 'pr-evidence.yml' }, ...cfgX });
  const start = ev(EVB);
  t('EV cells left with an evidence block start the workflow', `${start?.call} ${start?.workflow}`, 'evidence pr-evidence.yml');
  t('EV it says how many cells', start?.why.startsWith('2 screenshot cell(s) left'), true);
  t('EV while it runs, the PR waits', ev(EVB, { evidenceRun: () => ({ state: 'running', url: null }) })?.call, 'wait');
  const after = ev(EVB, { evidenceRun: () => ({ state: 'done', conclusion: 'success', url: 'https://x/actions/runs/1' }) });
  t('EV cells still left after the run are the person\'s', after?.call, 'person');
  t('EV and the person is told how to re-run it', after?.action.includes('gh workflow run pr-evidence.yml -f pr=740'), true);
  const LEFT = 'edit the body of #740 so no `_drag <file>_` cell is left';
  t('EV no evidence block, every file held: the person is told what to do, never to upload', ev('_drag a.png_')?.action, LEFT);
  t('EV no §4 row: the same', ev(EVB, { evidence: null })?.action, LEFT);
  // DS-492: a local upload that left cells stands aside for the workflow that fills them, and holds nothing once the cells are gone.
  const shotDraft = (tt, body, cfgX = {}) => undraftCall({ key: 'T-1', ...tt }, { number: 740, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body, reviews: [review(marker(ALL_ZERO))], checks: green },
    { perm: 'yes', localReview: '/desk-review', clean: 'p0=0 p1=0 gaps=0', handle: 'ben', required: ['tests'], evidence: { workflow: 'pr-evidence.yml' }, ...cfgX });
  const part = { images_uploaded: 'partial' };
  const have = (files) => ({ missingShots: (body) => missingShots(body, files) });
  t('DS-492 AC1 a partial upload whose cells the evidence workflow fills starts it', `${shotDraft(part, EVB)?.call} ${shotDraft(part, EVB)?.cells}`, 'evidence 2');
  t('DS-492 AC1 and the PR waits on it, with nothing put to the person', shotDraft(part, EVB, { evidenceRun: () => ({ state: 'running', url: null }) })?.call, 'wait');
  t('DS-492 AC1 a run that fails after a partial upload is the repo\'s to fix, not the person\'s', shotDraft(part, EVB, { evidenceRun: () => ({ state: 'done', conclusion: 'failure', runId: '7', url: null }) })?.call, 'evidence-failed');
  const ranSome = { evidenceRun: () => ({ state: 'done', conclusion: 'success', runId: '7', url: null, cells: 3 }) };
  const rest = shotDraft(part, EVB, { ...ranSome, ...have(['a-before.png']) });
  t('DS-492 cells the run left with no file go to a capture worker', `${rest?.call} ${rest?.files}`, 'capture a-after.png');
  t('DS-492 negative control: cells left with no evidence block still go to capture', shotDraft(part, '_drag a.png_', have([]))?.call, 'capture');
  const filled = EVB.replace(/_drag \S+_/g, '![x](https://img/x.png)');
  t('DS-492 AC2 a partial upload with every cell filled leaves draft', shotDraft(part, filled, have([]))?.call, 'ready');
  t('DS-492 AC2 screenshots held for approval with no cell left in the body hold nothing', shotDraft({ images_reported: true }, filled, have([]))?.call, 'ready');
  t('DS-492 AC2 negative control: one cell left stays draft', shotDraft(part, `${filled}\n_drag a.png_`, { evidence: null, ...have(['a.png']) })?.call, 'person');
  // AC5: what done tells the person about each cell is read off the same call, so it says what the pass does.
  const plan = (tt, body, cfgX = {}) => cellPlan({ key: 'T-1', ...tt }, { number: 740, head: HEAD, body }, { evidence: { workflow: 'pr-evidence.yml' }, ...cfgX })
    .map((c) => `${c.file}: ${c.doing}`).join('; ');
  t('DS-492 AC5 no run yet: the workflow takes each cell', plan(part, EVB), 'a-before.png: `pr-evidence.yml` takes it at the next pass; a-after.png: `pr-evidence.yml` takes it at the next pass');
  t('DS-492 AC5 a run going: it is taking them', plan(part, EVB, { evidenceRun: () => ({ state: 'running', url: null }) }).endsWith('a-after.png: `pr-evidence.yml` is taking it now'), true);
  t('DS-492 AC5 a failed run: desk fixes the workflow, never a capture worker', plan(part, EVB, { evidenceRun: () => ({ state: 'done', conclusion: 'failure', runId: '7', url: null }), ...have([]) }).endsWith('a-after.png: `pr-evidence.yml` failed, so desk fixes the workflow for the repo and runs it again'), true);
  t('DS-492 AC5 a run that left a cell with no file: a capture worker, the held one named as held', plan(part, EVB, { ...ranSome, ...have(['a-before.png']) }), 'a-before.png: desk holds its file but could not put it in the body; a-after.png: a capture worker takes it at the next pass');
  t('DS-492 AC5 the capture try spent: it says so', plan({ ...part, fix_tries: [{ kind: 'capture' }] }, '_drag a.png_', { evidence: null, ...have([]) }), "a.png: desk's capture try could not take it");
  t('DS-492 AC5 a run that left cells desk holds the files for', plan(part, EVB, { ...ranSome, ...have(['a-before.png', 'a-after.png']) }).endsWith('a-after.png: `pr-evidence.yml` ran and could not take it'), true);
  t('DS-492 AC5 no cell: nothing to say', plan(part, filled, have([])), '');
  // Files desk holds whose upload §3 pr-images left to the person: the approval fills them, whether or not a run came first.
  const unsent = { images_reported: true, images_uploaded: null };
  const approve = shotDraft(unsent, EVB, { ...ranSome, ...have(['a-before.png', 'a-after.png']) });
  t('DS-492 AC3 a run that left cells whose files wait for the upload approval: the person approves it', `${approve?.call} ${approve?.action.startsWith('approve it with `DESK_UPLOAD_APPROVED=1')}`, 'person true');
  t('DS-492 AC5 and done says the same', plan(unsent, EVB, { ...ranSome, ...have(['a-before.png', 'a-after.png']) }).endsWith('a-after.png: its file is saved, and config §3 pr-images leaves its upload to a person'), true);
  t('DS-492 negative control: approved, the run\'s own call stands', /^its evidence workflow/.test(shotDraft(part, EVB, { ...ranSome, ...have(['a-before.png', 'a-after.png']) })?.why), true);
  const stuckCell = shotDraft(part, 'x _drag a.png_ _drag b.png_', { evidence: null, ...have(['a.png', 'b.png']) });
  t('DS-492 AC3 a cell nothing fills is named, with why', stuckCell?.why, '2 screenshot cell(s) left: a.png, b.png, whose files desk holds but could not put in the body');
  t('DS-492 AC3 and the person is not asked to upload', stuckCell?.action, LEFT);
  // KAN-629: files desk holds for every cell, with no upload tried (the worker never printed
  // AUTOPILOT_IMAGES), go to the pass's own upload while §3 pr-images is yes, never to the person.
  const up = { upload: 'yes', shotDir: '/s/images/T-1' };
  const two = 'x _drag a.png_ _drag b.png_';
  const sent = shotDraft({}, two, { evidence: null, ...have(['a.png', 'b.png']), ...up });
  t('KAN-629 files held and never uploaded: the pass uploads them from the ticket\'s directory', `${sent?.call} ${sent?.dir} ${sent?.action}`, 'upload /s/images/T-1 null');
  t('KAN-629 and its why names the cells and the directory', sent?.why, '2 screenshot cell(s) left: a.png, b.png, whose files desk holds in /s/images/T-1, and the pass uploads them');
  t('KAN-629 a stale `none` (the directory was empty when the round ended) allows the upload', shotDraft({ images_uploaded: 'none' }, two, { evidence: null, ...have(['a.png', 'b.png']), ...up })?.call, 'upload');
  t('KAN-629 a stale `partial` does not: its assets are on GitHub already, so it stays the person\'s', shotDraft(part, two, { evidence: null, ...have(['a.png', 'b.png']), ...up })?.why, stuckCell?.why);
  t('KAN-629 nor does a stale `true`', shotDraft({ images_uploaded: true }, two, { evidence: null, ...have(['a.png', 'b.png']), ...up })?.call, 'person');
  t('KAN-629 negative control: §3 pr-images not yes, it is not uploaded', shotDraft({}, two, { evidence: null, ...have(['a.png', 'b.png']), ...up, upload: 'ask' })?.call, 'person');
  t('KAN-629 negative control: no screenshot directory given, no upload', shotDraft({}, two, { evidence: null, ...have(['a.png', 'b.png']), upload: 'yes' })?.call, 'person');
  t('KAN-629 a file still missing goes to capture first', shotDraft({}, two, { evidence: null, ...have(['a.png']), ...up })?.call, 'capture');
  t('KAN-629 a crash with a retry to come still waits on it', shotDraft({ upload_crash: { pr: 740, dir: '/d', tries: 1, log: 'l' } }, two, { evidence: null, ...have(['a.png', 'b.png']), ...up })?.call, 'wait');
  t('KAN-629 a spent crash still goes to the person, never a third upload', shotDraft({ upload_crash: { pr: 740, dir: '/d', tries: 2, log: 'l' } }, two, { evidence: null, ...have(['a.png', 'b.png']), ...up })?.call, 'person');
  // DS-1124: a spent crash on a PR that changes no UI leaves draft, carrying its cells for a follow-on step.
  const spentCrash = { upload_crash: { pr: 740, dir: '/d', tries: 2, log: 'l' } };
  const noUi = { evidence: null, ...have(['a.png', 'b.png']), ...up, nonUi: true };
  const past = shotDraft(spentCrash, two, noUi);
  t('DS-1124 AC1 a non-UI PR whose upload crashed twice is undrafted', `${past?.call} ${past?.past?.log}`, 'ready l');
  t('DS-1124 AC1 and it carries what puts the cells in', past?.past?.action.startsWith('read that output, then put them in with `node ~/.claude/desk/bin/upload-images.mjs 740 /d`'), true);
  t('DS-1124 AC2 a repo whose §4 Evidence workflow is set keeps it draft', shotDraft(spentCrash, two, { ...noUi, evidence: { workflow: 'pr-evidence.yml' } })?.call, 'person');
  t('DS-1124 AC3 the first crash still waits on its retry', shotDraft({ upload_crash: { pr: 740, dir: '/d', tries: 1, log: 'l' } }, two, noUi)?.call, 'wait');
  t('DS-1124 AC4 a PR that changes UI stays draft', shotDraft(spentCrash, two, { ...noUi, nonUi: false })?.call, 'person');
  const askPast = shotDraft(spentCrash, two, { ...noUi, perm: 'ask', permKey: 'pr-ready' });
  t('DS-1124 under §3 pr-ready ask the person undrafts it, told the cells are for after the merge', `${askPast?.call} ${askPast?.why.includes("the cells desk's upload could not put in (its output is saved in l) are a follow-on step for after it merges")}`, 'person true');
  t('DS-1124 worded so needs-you reads it as an undraft, not as cells to fill', `${UPLOAD_CRASHED.test(askPast?.why)} ${/screenshot/.test(askPast?.why)}`, 'false false');
  const skipDraft = (perm) => undraftCall({ key: 'T-1', ...spentCrash }, { number: 740, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: two, reviews: [review(marker(ALL_ZERO))], checks: [{ name: 'tests', status: 'completed', conclusion: 'skipped' }] },
    { perm, permKey: 'pr-ready', localReview: '/desk-review', clean: 'p0=0 p1=0 gaps=0', handle: 'ben', required: ['tests'], ...noUi });
  const skipPast = skipDraft('ask');
  t('DS-1124 CI skipped on the draft under pr-ready ask: the person undrafts it, and the cells still go with it for after the merge', `${skipPast?.call} ${skipPast?.past?.log} ${skipPast?.why.startsWith("CI does not run on a draft, so its checks were skipped; the cells desk's upload could not put in")}`, 'person l true');
  const skipReady = skipDraft('yes');
  t('DS-1368 AC1 under pr-ready yes the pass undrafts it, the cells still going with it', `${skipReady?.call} ${skipReady?.past?.log}`, 'ready l');
  t('DS-1124 done says the cell waits for after the merge', plan(spentCrash, '_drag a.png_', { evidence: null, ...have(['a.png']), nonUi: true }), "a.png: desk's upload of it crashed on every try (its output is in l), so the PR leaves draft without it and putting it in is a step for after the merge");
  // #1982 AC2: cells whose job waits in an upload queue this release found GitHub's page broken for go
  // out of draft with the PR, UI or not, the body naming the files queued.
  const WHY = "GitHub's PR page changed: the comment composer took no file by its file input, add-files button, drop or paste";
  const broken = { uploadBroken: (names) => ({ why: WHY, files: names.map((n) => `/s/images/T-1/${n}`) }) };
  const queuedOut = shotDraft({}, two, { evidence: null, ...have(['a.png', 'b.png']), ...up, ...broken });
  t('#1982 AC2 a UI PR whose screenshots wait in a broken upload queue is undrafted', `${queuedOut?.call} ${queuedOut?.past?.why}`, `ready screenshots queued: upload broken (${WHY})`);
  t('#1982 AC2 carrying the queued files by path for its body', JSON.stringify(queuedOut?.past?.queued), JSON.stringify({ why: WHY, files: ['/s/images/T-1/a.png', '/s/images/T-1/b.png'] }));
  t('#1982 AC2 negative control: with the queue not broken it uploads as before', shotDraft({}, two, { evidence: null, ...have(['a.png', 'b.png']), ...up, uploadBroken: () => null })?.call, 'upload');
  t('#1982 AC2 a file still missing goes to capture first', shotDraft({}, two, { evidence: null, ...have(['a.png']), ...up, ...broken })?.call, 'capture');
  const askQueued = shotDraft({}, two, { evidence: null, ...have(['a.png', 'b.png']), ...up, ...broken, perm: 'ask', permKey: 'pr-ready' });
  t('#1982 AC2 under pr-ready ask the person undrafts it, worded as an undraft, not cells to fill', `${askQueued?.call} ${askQueued?.why.includes("wait in desk's upload queue while its uploader is broken")} ${/screenshot/.test(askQueued?.why)} ${!!askQueued?.past?.queued}`, 'person true false true');
  t('#1982 AC2 done says the cell waits in the queue', plan({}, '_drag a.png_', { evidence: null, ...have(['a.png']), ...up, ...broken }), `a.png: it waits in desk's upload queue, as its uploader is broken (${WHY}), so the PR leaves draft without it and the queue puts it in once desk is installed with a fix`);
  const noted = withQueuedNote('Body.\n', { why: WHY, files: ['/s/a.png'] });
  t('#1982 AC2 the body note names each file by path', noted, `Body.\n\n${QUEUED_MARK}\n**Screenshots queued: upload broken** (${WHY}). desk's upload queue holds these files and puts each in its cell once its uploader works again:\n- \`/s/a.png\`\n`);
  t('#1982 AC2 and is added once', withQueuedNote(noted, { why: WHY, files: ['/s/b.png'] }), noted);
  const reported = (upload, more = {}, cfg = {}) => shotDraft({ images_reported: true, ...more }, two, { evidence: null, ...have(['a.png', 'b.png']), ...up, upload, ...cfg });
  t('KAN-629 held for approval while §3 pr-images is not yes, the approval stays the person\'s', `${reported('ask')?.call} ${reported('ask')?.unapproved}`, 'person true');
  t('DS-2013 its record names the upload row as what holds it', reported('ask')?.held_by, 'upload');
  t('DS-2013 and once that row is yes the pass uploads them', `${reported('yes')?.call} ${reported('yes')?.dir}`, 'upload /s/images/T-1');
  t('DS-2013 screenshots already partly uploaded name no row, as yes would not move them', `${reported('ask', { images_uploaded: 'partial' })?.call} ${reported('ask', { images_uploaded: 'partial' })?.held_by}`, 'person undefined');
  t('DS-2013 nor do ones with no screenshot directory to upload from', reported('ask', {}, { shotDir: null })?.held_by, undefined);
  t('KAN-629 cells an evidence run left with their files held are uploaded, not put to the person', shotDraft({}, EVB, { ...ranSome, ...have(['a-before.png', 'a-after.png']), ...up })?.call, 'upload');
  t('KAN-629 and done says desk uploads them', plan({}, two, { evidence: null, ...have(['a.png', 'b.png']), ...up }), 'a.png: desk holds its file and uploads it at the next pass; b.png: desk holds its file and uploads it at the next pass');
  const ranAll = shotDraft(part, EVB, { ...ranSome, ...have(['a-before.png', 'a-after.png']) });
  t('DS-492 AC3 cells an evidence run left with their files held are named', `${ranAll?.call} ${/left 2 screenshot cell\(s\): a-before\.png, a-after\.png$/.test(ranAll?.why)} ${/upload/.test(ranAll?.action)}`, 'person true false');
  t('EV cells filled: it is undrafted', ev(EVB.replace(/_drag \S+_/g, '![x](https://img/x.png)'))?.call, 'ready');
  t('EV red checks come first: no run while a check is red', ev(EVB, {})?.call === 'evidence' && undraftCall(tk, { number: 740, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: EVB, reviews: [review(marker(ALL_ZERO))], checks: [{ name: 'tests', status: 'completed', conclusion: 'failure' }] },
    { perm: 'yes', localReview: '/desk-review', clean: 'p0=0 p1=0 gaps=0', handle: 'ben', required: ['tests'], evidence: { workflow: 'pr-evidence.yml' } })?.call === 'checks', true);

  // DS-379: cells whose file was never taken go to a capture worker, where the evidence workflow does not fill them.
  const shots = (have) => (body) => missingShots(body, have);
  const cap = ev('_drag a-before.png_ | _drag a-after.png_ | _drag a-after.png_', { evidence: null, missingShots: shots(['a-before.png']) });
  t('DS-379 AC1 a cell with no screenshot file is a capture call, naming each file once', `${cap?.call} ${cap?.files.join(',')}`, 'capture a-after.png');
  t('DS-379 AC1 its why names the files', cap?.why, '1 screenshot(s) in its body were never taken: a-after.png');
  t('DS-379 AC1 a partial upload whose left cells have no file goes to capture too', undraftCall({ key: 'T-1', images_uploaded: 'partial' }, { number: 740, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '_drag a.png_', reviews: [review(marker(ALL_ZERO))], checks: green },
    { perm: 'yes', localReview: '/desk-review', clean: 'p0=0 p1=0 gaps=0', handle: 'ben', required: ['tests'], missingShots: shots([]) })?.call, 'capture');
  const unapproved = undraftCall({ key: 'T-1', images_reported: true }, { number: 740, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '_drag a.png_', reviews: [review(marker(ALL_ZERO))], checks: green },
    { perm: 'yes', localReview: '/desk-review', clean: 'p0=0 p1=0 gaps=0', handle: 'ben', required: ['tests'], missingShots: shots(['a.png']) });
  t('DS-379 AC4 every file taken but the upload not approved: the person, naming the cell and the row', `${unapproved?.call} ${unapproved?.why}`, 'person 1 screenshot cell(s) left: a.png, whose files are saved, but config §3 pr-images leaves their upload to a person');
  t('DS-379 AC4 and what approves it', unapproved?.action.includes('DESK_UPLOAD_APPROVED=1 node ~/.claude/desk/bin/upload-images.mjs 740'), true);
  t('DS-379 an evidence workflow that fills the cells comes before a capture worker', ev(EVB, { missingShots: shots([]) })?.call, 'evidence');
  t('DS-379 a review not clean comes before a capture worker', undraftCall(tk, { number: 740, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '_drag a.png_', reviews: [review(marker(ALL_ZERO.replace('p2=0', 'p2=1')))], checks: green },
    { perm: 'yes', localReview: '/desk-review', clean: ALL_ZERO, handle: 'ben', required: ['tests'], missingShots: shots([]) })?.call !== 'capture', true);
  t('DS-379 dragFiles reads each cell\'s file once, in order', dragFiles('_drag b.png_ x _drag a.jpg_ _drag b.png_').join(','), 'b.png,a.jpg');
  // DS-381: #348's own body named the cell in backticks, and that held it for screenshots it never needed.
  const prose = 'A body whose `_drag <file>_` cells had no file went to the person, and ``_drag <file>_`` too.';
  t('DS-381 AC1 a cell named in a code span is not a cell', dragCells(prose), 0);
  t('DS-381 AC1 nor a file to capture', dragFiles(prose).length, 0);
  const named = undraftCall(tk, { number: 740, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: prose, reviews: [review(marker(ALL_ZERO))], checks: green },
    { perm: 'yes', localReview: '/desk-review', clean: 'p0=0 p1=0 gaps=0', handle: 'ben', required: ['tests'], missingShots: shots([]) });
  t('DS-381 AC1 a body that only names the cell sends no capture worker', named?.call !== 'capture', true);
  t('DS-381 AC1 nor asks the person for screenshots', /screenshot/.test(named?.why ?? ''), false);
  t('DS-381 AC2 a real cell beside prose is still a cell', dragCells(`${prose}\n| _drag after.png_ |`), 1);
  t('DS-381 AC3 a cell in a fenced block is not listed; the real one is', dragFiles('| _drag before.png_ |\n```md\n| _drag example.png_ |\n```\n').join(','), 'before.png');
  // An unbalanced backtick above the table must not pair with one below it and hide the real cell.
  const tail = '\n| _drag after.png_ |\n\nthen ``code`` below';
  t('DS-379 a lone backtick in prose does not hide a real cell', dragCells('a stray ` here' + tail), 1);
  t('DS-379 nor does the four-backtick form around three backticks', dragCells('write it as ```` ``` ```` here' + tail), 1);
  t('DS-379 nor a run with no partner of its own length', dragCells('an unclosed `` run' + tail), 1);
  t('DS-379 a span still hides a cell on its own line', dragCells('see ``_drag x.png_`` and `_drag y.png_`'), 0);

  t('EV row: a workflow file', JSON.stringify(parseEvidenceRow(['pr-evidence.yml'])), '{"workflow":"pr-evidence.yml"}');
  t('EV row: none is off', parseEvidenceRow(['none']), null);
  t('EV row: unset is off', parseEvidenceRow(null), null);
  t('EV row: not a workflow file is refused', !!parseEvidenceRow(['run the screenshots'])?.errors, true);
  // DS-549 AC1: a worker's own dispatch, checked by evidence.mjs dispatch rather than by a `pr=*` rule.
  const own = { headRefName: 'fix/a', state: 'OPEN', isCrossRepository: false };
  const dc = (argv, over = {}) => dispatchCall({ argv, view: own, workflow: 'pr-evidence.yml', repo: 'o/r', ref: 'main', allowed: true, ...over });
  t('DS-549 AC1 its own open PR: run as the pass does, on the default branch', dc(['fix/a', '935']).args?.join(' '), 'workflow run pr-evidence.yml --repo o/r --ref main -f pr=935');
  for (const pr of ['93*', '*', '935;id', '0935', '9 35', '', '-1', '935\n'])
    t(`DS-549 AC1 "${pr}" is not a PR number`, /not a PR number/.test(dc(['fix/a', pr]).refused ?? ''), true);
  t('DS-549 AC1 an extra argument is refused', /usage/.test(dc(['fix/a', '935', '-f']).refused ?? ''), true);
  t('DS-549 AC1 no PR number is refused', /usage/.test(dc(['fix/a']).refused ?? ''), true);
  t('DS-549 AC1 another branch\'s PR is refused', /not fix\/b's own PR/.test(dc(['fix/b', '935']).refused ?? ''), true);
  t('DS-549 AC1 a fork\'s PR on the same branch name is refused', /own PR/.test(dc(['fix/a', '935'], { view: { ...own, isCrossRepository: true } }).refused ?? ''), true);
  t('DS-549 AC1 a merged PR is refused', dc(['fix/a', '935'], { view: { ...own, state: 'MERGED' } }).refused, 'PR #935 is merged');
  t('DS-549 AC1 an unreadable PR is refused', dc(['fix/a', '935'], { view: null }).refused, 'PR #935 could not be read');
  t('DS-549 AC2 dispatch not yes is refused', /worker-workflow-dispatch/.test(dc(['fix/a', '935'], { allowed: false }).refused ?? ''), true);
  t('DS-549 AC3 no evidence workflow is refused', /names no usable workflow/.test(dc(['fix/a', '935'], { workflow: null }).refused ?? ''), true);
  t('DS-550 AC2 a preview-database PR held for its error-page check is refused, saying why', dc(['fix/a', '935'], { hold: 'held: run the check' }).refused, 'held: run the check');
  t('DS-550 AC1 and once its check passed it is dispatched (negative control)', dc(['fix/a', '935'], { hold: null }).args?.join(' '), 'workflow run pr-evidence.yml --repo o/r --ref main -f pr=935');
  t('EV run id from gh workflow run', runIdFrom('https://github.com/o/r/actions/runs/41191877067\n'), '41191877067');
  const evDir = scratch('desk-evidence-');
  t('EV nothing recorded at a head reads as none', evidenceRecord(evDir, 740, HEAD, () => null), null);
  recordDispatch(evDir, 740, HEAD, { workflow: 'pr-evidence.yml', out: 'https://github.com/o/r/actions/runs/9' });
  t('EV a run not completed is running', evidenceRecord(evDir, 740, HEAD, () => ({ status: 'in_progress' }))?.state, 'running');
  t('EV an unreadable run is running', evidenceRecord(evDir, 740, HEAD, () => null)?.state, 'running');
  const doneRec = evidenceRecord(evDir, 740, HEAD, (id) => (id === '9' ? { status: 'completed', conclusion: 'success' } : null));
  t('EV a completed run is done, with its url', `${doneRec?.state} ${doneRec?.conclusion} ${doneRec?.url}`, 'done success https://github.com/o/r/actions/runs/9');
  t('EV another head has its own record', evidenceRecord(evDir, 740, OLD, () => null), null);
  const at = new Date(0).toISOString();
  recordDispatch(evDir, 741, HEAD, { workflow: 'pr-evidence.yml', out: '', at });
  t('EV no run id: running within the grace', evidenceRecord(evDir, 741, HEAD, () => null, Date.parse(at) + DISPATCH_GRACE_MS - 1)?.state, 'running');
  t('EV no run id: done after it', evidenceRecord(evDir, 741, HEAD, () => null, Date.parse(at) + DISPATCH_GRACE_MS)?.state, 'done');
  rmSync(evDir, { recursive: true, force: true });

  // DS-415: a run that failed is the repo's to fix, once for every PR it fails the same way.
  const runDone = (conclusion, cells = 2) => ({ evidenceRun: () => ({ state: 'done', conclusion, url: 'https://x/actions/runs/7', runId: '7', cells }) });
  const failed = ev(EVB, runDone('failure'));
  t('DS-415 AC1 a run that failed is evidence-failed, not the person\'s', `${failed?.call} ${failed?.runId} ${failed?.workflow} ${failed?.conclusion}`, 'evidence-failed 7 pr-evidence.yml failure');
  t('DS-415 AC1 its why says it failed', failed?.why, 'its evidence workflow `pr-evidence.yml` failed at aaaaaaaaa (https://x/actions/runs/7) and left 2 screenshot cell(s)'.replace('aaaaaaaaa', HEAD.slice(0, 9)));
  t('DS-415 a run that succeeded but filled no cell is evidence-failed too', ev(EVB, runDone('success', 2))?.call, 'evidence-failed');
  t('DS-415 AC4 a run that succeeded and filled some cells is the person\'s, naming the cells left', `${ev(EVB, runDone('success', 3))?.call} ${/left 2 screenshot cell/.test(ev(EVB, runDone('success', 3))?.why)}`, 'person true');
  t('DS-415 a run with no id is the person\'s, as no log can be read', ev(EVB, { evidenceRun: () => ({ state: 'done', conclusion: 'failure', url: null, runId: null, cells: 2 }) })?.call, 'person');
  t('DS-415 the dispatch call carries the cells it was started for', ev(EVB)?.cells, 2);
  const cellsDir = scratch('desk-evidence-');
  recordDispatch(cellsDir, 740, HEAD, { workflow: 'pr-evidence.yml', out: 'https://github.com/o/r/actions/runs/9', cells: 2 });
  const cellsRec = evidenceRecord(cellsDir, 740, HEAD, () => ({ status: 'completed', conclusion: 'failure' }));
  t('DS-415 the record keeps its run id and cells', `${cellsRec?.runId} ${cellsRec?.cells} ${runFailed(cellsRec, 2)}`, '9 2 true');
  rmSync(cellsDir, { recursive: true, force: true });

  // The same failure on three PRs: a run log each, with its own run id, timestamps and SHA.
  const logOf = (id, sha, pr) => [
    `evidence\tSet up job\t2026-11-01T19:29:0${id}.1234567Z Current runner version: '2.320.0'`,
    `evidence\tShoot\t2026-11-01T19:29:1${id}.7654321Z \x1b[36;1mnode scripts/evidence.mjs --pr ${pr} --sha ${sha}\x1b[0m`,
    `evidence\tShoot\t2026-11-01T19:29:2${id}.0000000Z Error: did not set a _vercel_jwt cookie for the bypass secret (run 4119187706${id}, ${sha})`,
    `evidence\tShoot\t2026-11-01T19:29:2${id}.1000000Z ##[error]Process completed with exit code 1.`,
  ].join('\n');
  const lines = [['1', 'a1b2c3d4e5f6', 784], ['2', 'f00dfeed1234', 794], ['3', '0123456789abcdef0123456789abcdef01234567', 791]].map(([id, sha, pr]) => firstErrorLine(logOf(id, sha, pr)));
  t('DS-415 AC2 the first error line is the script\'s, not the runner\'s exit', lines[0], 'Error: did not set a _vercel_jwt cookie for the bypass secret (run 41191877061, a1b2c3d4e5f6)');
  t('DS-415 AC2 three runs of one failure share one key', new Set(lines.map((l) => failureKey('pr-evidence.yml', l))).size, 1);
  t('DS-415 AC2 the key is the workflow and the line, normalised', failureKey('pr-evidence.yml', lines[0]), 'pr-evidence.yml: Error: did not set a _vercel_jwt cookie for the bypass secret (run <n>, <sha>)');
  t('DS-415 another error is another key', failureKey('pr-evidence.yml', 'Error: page /x timed out') === failureKey('pr-evidence.yml', lines[0]), false);
  t('DS-415 another workflow is another key', failureKey('other.yml', lines[0]) === failureKey('pr-evidence.yml', lines[0]), false);
  t('DS-415 a log with no error line has none', firstErrorLine('job\tstep\t2026-11-01T00:00:00Z all good'), null);
  t('DS-415 the runner\'s ##[error] marker is taken off', firstErrorLine('j\ts\t2026-11-01T00:00:00Z ##[error]Process completed with exit code 1.'), 'Process completed with exit code 1.');

  const KEY = failureKey('pr-evidence.yml', lines[0]);
  const f = (n, head = HEAD) => ({ n, ticket: `VPL-${n}`, head, key: KEY, workflow: 'pr-evidence.yml', line: lines[0], run: String(n), url: null });
  const three = [f(784), f(794), f(791)];
  const none = evidenceFixPlan(three, {}, () => 'open');
  t('DS-415 AC2 three PRs failing the same way file one fix', `${none.file.length} ${none.file[0]?.prs.map((p) => p.n).join(',')}`, '1 784,794,791');
  t('DS-415 AC2 and none of them goes to the person', none.prs.map((p) => p.call).join(','), 'file,file,file');
  const fixes = { [KEY]: { fix: 'DS-900', prs: {} } };
  const waiting = evidenceFixPlan(three, fixes, () => 'open');
  t('DS-415 AC2 a fix already started: no other is filed and the PRs wait on it', `${waiting.file.length} ${waiting.prs.map((p) => `${p.call}:${p.fix}`).join(',')}`, '0 wait:DS-900,wait:DS-900,wait:DS-900');
  const merged = evidenceFixPlan(three, fixes, (k) => (k === 'DS-900' ? 'done' : 'open'));
  t('DS-415 AC3 once the fix is done, each waiting PR\'s run is started again', merged.prs.map((p) => p.call).join(','), 'rerun,rerun,rerun');
  const again = evidenceFixPlan([f(784)], { [KEY]: { fix: 'DS-900', prs: { 784: { head: HEAD, rerun: HEAD } } } }, () => 'done');
  t('DS-415 a run that fails the same way after the fix, at the head it was re-run at, is the person\'s', `${again.prs[0].call} ${/after DS-900 fixed it/.test(again.prs[0].why)}`, 'person true');
  t('DS-415 a new head after the fix is started again', evidenceFixPlan([f(784, OLD)], { [KEY]: { fix: 'DS-900', prs: { 784: { head: HEAD, rerun: HEAD } } } }, () => 'done').prs[0].call, 'rerun');
  const gone = evidenceFixPlan([f(784)], fixes, () => 'gone');
  t('DS-415 a fix that failed leaves the PR to the person', `${gone.prs[0].call} ${/DS-900, the fix started for it, failed/.test(gone.prs[0].why)}`, 'person true');
  const doneFix = { [KEY]: { fix: 'DS-900', done_at: '2026-11-02T10:00:00Z', prs: { 784: { head: HEAD, rerun: null } } } };
  const before = evidenceFixPlan([{ ...f(784), at: '2026-11-02T09:00:00Z' }], doneFix, () => 'done');
  t('DS-415 a run started before its fix was done is started again', `${before.file.length} ${before.prs[0].call}`, '0 rerun');
  const back = evidenceFixPlan([{ ...f(784, OLD), at: '2026-11-03T09:00:00Z' }, { ...f(794), at: '2026-11-03T09:05:00Z' }], doneFix, () => 'done');
  t('DS-415 a failure that comes back after its fix was done files a new fix, once, for every PR it fails', `${back.file.length} ${back.file[0]?.prs.map((p) => p.n).join(',')} ${back.prs.map((p) => p.call).join(',')}`, '1 784,794 file,file');
  const mixed = evidenceFixPlan([{ ...f(784), at: '2026-11-02T09:00:00Z' }, { ...f(794), at: '2026-11-03T09:05:00Z' }], doneFix, () => 'done');
  t('DS-415 a run from before the fix, read ahead of one from after it, joins the new fix rather than being started again under the old', `${mixed.file.length} ${mixed.file[0]?.prs.map((p) => p.n).join(',')} ${mixed.prs.map((p) => p.call).join(',')}`, '1 784,794 file,file');

  const ft = fixTicket({ workflow: 'pr-evidence.yml', line: lines[0], run: '41191877061', url: 'https://github.com/o/r/actions/runs/41191877061', prs: [{ n: 784, ticket: 'VPL-640' }, { n: 794, ticket: 'VPL-652' }] }, { repo: 'o/r', base: 'main', today: '2026-11-02' });
  t('DS-415 the fix ticket names the workflow and its error line', ft.summary.startsWith('evidence workflow pr-evidence.yml fails on every PR: Error: did not set a _vercel_jwt cookie'), true);
  t('DS-415 its body names the run and every PR waiting on it', ft.body.includes('https://github.com/o/r/actions/runs/41191877061') && ft.body.includes('#784 (VPL-640), #794 (VPL-652)'), true);
  t('DS-415 its body has every section of the Bug template', ['Problem', 'Where seen', 'Steps to reproduce', 'Diagnosis', 'Acceptance criteria', 'Verification', 'Design', 'Out of scope', 'Decisions', 'Build on'].every((h) => ft.body.includes(`\n## ${h}\n`) || ft.body.startsWith(`## ${h}\n`)), true);
  t('DS-415 AC5 its body tells the worker to park naming a setting only the person holds', /parks naming that setting and why/.test(ft.body), true);
  const fxDir = scratch('desk-evidence-');
  t('DS-415 no fixes recorded reads as none', JSON.stringify(readFixes(fxDir)), '{}');
  writeFixes(fxDir, fixes);
  t('DS-415 fixes round-trip', readFixes(fxDir)[KEY].fix, 'DS-900');
  rmSync(fxDir, { recursive: true, force: true });

  t('EV setup step 1 proposes §4 Evidence workflow', /\*\*Evidence workflow\.\*\*[\s\S]*propose it for §4 Evidence workflow/.test(doc('../skills/desk-setup/references/step-1-detect.md')), true);
  t('EV the config template has the row', /^\| Evidence workflow \| /m.test(doc('../desk-config.md')), true);
  const evCfg = scratch('desk-evidence-cfg-');
  writeFileSync(join(evCfg, 'config.md'), '## 4. Tracker\n\n| Field | Value |\n|---|---|\n| Evidence workflow | `pr-evidence.yml` |\n');
  const evList = spawnSync('node', [fileURLToPath(new URL('../desk/bin/desk-env-cli.mjs', import.meta.url)), 'list', 'evidence-workflow'],
    { encoding: 'utf8', env: { ...process.env, DESK_CONFIG: join(evCfg, 'config.md'), DESK_MACHINE: join(evCfg, 'none.md'), HOME: evCfg } });
  t('EV desk-env reads the row as evidence-workflow', `${evList.status} ${evList.stdout.trim()}`, '0 pr-evidence.yml');
  rmSync(evCfg, { recursive: true, force: true });
}

// DS-316: a verdict for an older head is read at the head when only clean merges of the base came since.
const withCarry = (reviews, carry, clean = 'p0=0 p1=0 gaps=0', checks = green) => undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews, checks, carry },
  { perm: 'yes', localReview: '/desk-review', clean, handle: 'ben', required: ['tests'] });
const older = [review(marker(ALL_ZERO, OLD), OLD)];
const cr = withCarry(older, (sha) => sha === OLD);
t('DS-316 AC1 a verdict that carries to the head undrafts it, saying where from', `${cr?.call} ${cr?.carried === OLD}`, 'ready true');
const crComment = undraftComment(cr.verdict, HEAD, 'p0=0 p1=0 gaps=0', cr.carried);
t('DS-316 AC1 its comment names the commit reviewed and the head it holds on', crComment.includes(`posted on \`${OLD.slice(0, 12)}\` is clean`) && crComment.includes(`holds on this head (\`${HEAD.slice(0, 12)}\`): every commit since is a clean merge of the base`), true);
t('DS-316 AC1 under a plain-text row too', `${withCarry(older, () => true, 'no findings')?.call} ${withCarry(older, () => true, 'no findings')?.carried === OLD}`, 'ready true');
t('DS-316 a carried verdict with a P1 is that head\'s findings', withCarry([review(marker(ALL_ZERO.replace('p1=0', 'p1=1'), OLD), OLD)], () => true)?.call, 'findings');
// A gap fix try's empty commit carries the verdict it answered: its head goes to a review try, not another gap fix try.
const judged = (counts, carry, sha = OLD) => undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(marker(counts, sha), sha)], checks: green, carry },
  { perm: 'yes', localReview: '/desk-review', clean: 'p0=0 p1=0 gaps=0', handle: 'ben', required: ['tests'], judgement: 'yes' });
const gapsAt = ALL_ZERO.replace('gaps=0', 'gaps=1');
const gc1612 = judged(gapsAt, () => true);
t('DS-1612 AC1 a gaps-only verdict carried to the head is a review call, not a carried one', `${gc1612?.call} | ${gc1612?.carried} | ${gc1612?.action}`, 'review | undefined | review #701 at its head');
t('DS-1612 AC1 and its reason names the verdict\'s commit and the head', gc1612?.why, `its review verdict is for ${OLD.slice(0, 9)}, not the head ${HEAD.slice(0, 9)}`);
t('DS-1612 a gaps-only verdict at the head is still the gap fix try\'s', judged(gapsAt, () => true, HEAD)?.call, 'findings');
t('DS-1612 a carried verdict with a P1 beside its gaps is still that head\'s findings', judged(gapsAt.replace('p1=0', 'p1=1'), () => true)?.call, 'findings');
const nc = withCarry(older, () => false);
t('DS-316 AC2 a verdict that does not carry sends the head to a review worker', `${nc?.call} | ${nc?.action} | ${nc?.carried}`, 'review | review #701 at its head | undefined');
let asked = 0;
withCarry([review(marker(ALL_ZERO))], () => { asked++; return true; });
t('DS-316 a verdict at the head asks for no carry', asked, 0);
const rc = withCarry([review(marker(ALL_ZERO))], undefined, 'p0=0 p1=0 gaps=0', [{ name: 'tests', status: 'completed', conclusion: 'failure', runId: '77' }]);
t('DS-316 AC4 a red required check is a checks call, with the failing check', `${rc?.call} ${rc?.failing?.[0]?.name} ${rc?.failing?.[0]?.runId}`, 'checks tests 77');
// desk-gate's verdict check reads only a verdict on the head, so no code fix turns it green.
const gateRed = { name: VERDICT_CHECK, status: 'completed', conclusion: 'failure', runId: '78' };
const gc = withCarry(older, (sha) => sha === OLD, 'p0=0 p1=0 gaps=0', [...green, gateRed]);
t('DS-316 a carried verdict whose verdict check is red goes to a review worker, saying where from', `${gc?.call} | ${gc?.carried === OLD} | ${gc?.action}`, 'review | true | review #701 at its head');
t('DS-316 and its reason names the check and the carry', gc?.why, `its desk-review verdict check reads only a verdict posted on the head, and its verdict is carried from ${OLD.slice(0, 9)}`);
t('DS-316 a stale verdict whose verdict check is red goes to a review worker, not a fix worker', withCarry(older, () => false, 'p0=0 p1=0 gaps=0', [...green, gateRed])?.call, 'review');
const both = withCarry(older, () => true, 'p0=0 p1=0 gaps=0', [{ ...green[0], conclusion: 'failure', runId: '77' }, gateRed]);
t('DS-316 beside a red code check, only the code check goes to the fix worker', `${both?.call} ${both?.failing?.map((f) => f.name).join(',')}`, 'checks tests');

// DS-578: a §4 State check other than the verdict check reads reviews a reviewer posts only on a ready
// PR, so a clean draft red on such checks alone leaves draft under §3 pr-ready as a green one does.
{
  const gateCheck = { name: 'Review gate', status: 'completed', conclusion: 'failure', runId: '79' };
  const redTests = { ...green[0], conclusion: 'failure', runId: '77' };
  const st = (kind, { checks = [...green, gateCheck], perm = 'yes', approved = false, reviews = [review(marker(ALL_ZERO))], stateChecks = [{ name: 'Review gate', kind }, ...DEFAULT_STATE_CHECKS] } = {}) =>
    undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews, checks },
      { perm, permKey: 'pr-ready', approved, localReview: '/desk-review', clean: ALL_ZERO, handle: 'ben', required: ['tests'], stateChecks });
  t('DS-578 AC1 red only on an approval state check, clean at the head, pr-ready yes: ready', st('approval')?.call, 'ready');
  t('DS-578 AC1 and on a verdict state check', st('verdict')?.call, 'ready');
  const ask = st('approval', { perm: 'ask' });
  t('DS-578 AC2 pr-ready ask with no batch approval: the person undrafts it', `${ask?.call} | ${ask?.action}`, 'person | undraft #701');
  t('DS-578 AC2 and the reason names the state check', ask?.why, 'it is clean, red only on §4 State checks (Review gate), and config §3 pr-ready is "ask" with no batch approval');
  t('DS-578 AC2 pr-ready ask with the batch approval: ready', st('approval', { perm: 'ask', approved: true })?.call, 'ready');
  const mixed = st('approval', { checks: [redTests, gateCheck] });
  t('DS-578 AC3 beside a red code check: a checks call naming only the code check', `${mixed?.call} ${mixed?.failing?.map((f) => f.name).join(',')}`, 'checks tests');
  t('DS-579 AC2 and the red state check goes with it, for the fix try to name', mixed?.state?.map((f) => f.name).join(), 'Review gate');
  t('DS-578 AC4 a P1 at the head: findings, not undrafted', st('approval', { reviews: [review(marker(ALL_ZERO.replace('p1=0', 'p1=1')))] })?.call, 'findings');
  t('DS-578 AC4 no verdict at the head: a review worker', st('approval', { reviews: [review(marker(ALL_ZERO, OLD), OLD)] })?.call, 'review');
  t('DS-578 AC5 a bare state check: ready', st(null)?.call, 'ready');
  t('DS-578 AC5 under pr-ready ask, the person', st(null, { perm: 'ask' })?.call, 'person');
  t('DS-578 AC6 red only on the verdict check: a review worker', st('approval', { checks: [...green, { ...gateRed }] })?.call, 'review');
  t('DS-578 AC6 beside another red state check too', st('approval', { checks: [...green, gateCheck, gateRed] })?.call, 'review');
  t('DS-578 a check §4 State checks does not name is still a checks call', st('approval', { stateChecks: DEFAULT_STATE_CHECKS })?.call, 'checks');
  t('DS-578 a required check that never reported keeps it draft beside a red state check', st('approval', { checks: [gateCheck] })?.call, 'checks');
  const unreported = st('approval', { checks: [gateCheck] });
  t('DS-579 with no red code check, the state check is not handed on, so its why still names the check that never reported', `${unreported?.state} ${unreported?.failing?.length} ${/tests/.test(unreported?.why)}`, 'undefined 0 true');
  const onlyState = undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(marker(ALL_ZERO))],
    checks: [{ name: VERDICT_CHECK, status: 'completed', conclusion: 'success' }, { name: 'protected-path approval', status: 'completed', conclusion: 'failure', runId: '80' }] },
  { perm: 'yes', permKey: 'pr-ready', approved: false, localReview: '/desk-review', clean: ALL_ZERO, handle: 'ben', required: [], stateChecks: DEFAULT_STATE_CHECKS });
  t('DS-578 with no check but state checks, a green verdict check is the success the gate needs: ready', onlyState?.call, 'ready');
}

// verdictCarries, against a real repository: the reviewed commit A, the base merged in to make B.
const dir = scratch('undraft-carry-');
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const g = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const git = (args) => { try { return { ok: true, out: g(...args) }; } catch (e) { return { ok: false, out: String(e.stderr ?? '') }; } };
const put = (file, text) => writeFileSync(join(dir, file), text);
const commit = (msg) => { g('add', '-A'); g('commit', '-q', '-m', msg); return g('rev-parse', 'HEAD'); };
const carries = (from, head) => verdictCarries({ from, head, base: 'main', git });
g('init', '-q', '-b', 'main');
put('a.txt', 'one\ntwo\nthree\n'); const BASE = commit('base');
g('checkout', '-q', '-b', 'pr');
put('b.txt', 'pr work\n'); const A = commit('pr work');
g('checkout', '-q', 'main'); put('c.txt', 'other\n'); commit('main moves');
g('checkout', '-q', 'pr'); g('merge', '-q', '--no-edit', 'main'); const B = g('rev-parse', 'HEAD');
t('DS-316 AC1 a clean merge of the base carries the verdict', carries(A, B), true);
t('DS-316 AC1 from an abbreviated sha too', carries(A.slice(0, 9), B), true);
put('b.txt', 'pr work, changed\n'); const C = commit('own change');
t('DS-316 AC2 an own commit since is not a carry', carries(A, C), false);
t('DS-316 nor a head the reviewed commit is not under', carries(C, B), false);
g('checkout', '-q', 'main'); put('d.txt', 'more\n'); commit('main again');
g('checkout', '-q', '-b', 'pr2', B); g('merge', '-q', '--no-commit', 'main'); put('b.txt', 'slipped in\n'); g('add', '-A'); g('commit', '-q', '--no-edit');
t('DS-316 a base merge that adds a change of its own is not a carry', carries(A, g('rev-parse', 'HEAD')), false);
g('checkout', '-q', '-b', 'pr3', A); put('a.txt', 'one\nTWO pr\nthree\n'); const A3 = commit('pr edits a');
g('checkout', '-q', 'main'); put('a.txt', 'one\nTWO main\nthree\n'); commit('main edits a');
g('checkout', '-q', 'pr3'); git(['merge', '-q', '--no-edit', 'main']); put('a.txt', 'one\nTWO both\nthree\n'); g('add', '-A'); g('commit', '-q', '--no-edit');
t('DS-316 a base merge that resolved a conflict is not a carry', carries(A3, g('rev-parse', 'HEAD')), false);
g('checkout', '-q', '-b', 'side', A); put('e.txt', 'side\n'); commit('side');
g('checkout', '-q', '-b', 'pr4', A); g('merge', '-q', '--no-ff', '--no-edit', 'side');
t('DS-316 a merge of a branch that is not the base is not a carry', carries(A, g('rev-parse', 'HEAD')), false);
// Merges from the base alone since the last clean verdict, with no commit of the PR's own.
const only = (from, head) => mergedOnly({ from, head, base: 'main', git });
t('issue-1885 AC1 a head moved only by a merge from the base is merge-only', only(A, B), true);
t('issue-1885 AC2 a head with a commit of its own since is not', only(A, C), false);
t('issue-1885 nor is the reviewed head itself, which no merge moved', only(A, A), false);
t('issue-1885 nor a merge of a branch that is not the base', only(A, g('rev-parse', 'HEAD')), false);
t('issue-1885 nor a head the verdict\'s commit is not under', only(C, B), false);
g('checkout', '-q', 'main'); g('merge', '-q', '--no-ff', '--no-edit', 'pr');
t('DS-316 a head whose first parents pass the reviewed commit by is not a carry', carries(A, g('rev-parse', 'HEAD')), false);
// Its only commit since is a clean merge of the base, but its first parent is older than the reviewed commit.
g('checkout', '-q', '-b', 'pr5', BASE); g('merge', '-q', '--no-ff', '--no-edit', 'main');
t('DS-316 a clean base merge onto a commit before the reviewed one is not a carry', carries(A, g('rev-parse', 'HEAD')), false);
// An empty commit adds nothing, so with clean base merges it carries the verdict too.
g('checkout', '-q', '-b', 'pr6', A); g('commit', '-q', '--allow-empty', '-m', 'empty'); const E = g('rev-parse', 'HEAD');
t('#881 an empty commit alone carries the verdict', carries(A, E), true);
g('merge', '-q', '--no-edit', 'main'); g('commit', '-q', '--allow-empty', '-m', 'empty again'); g('merge', '-q', '--no-edit', 'main');
t('#881 base merges and empty commits together carry it', carries(A, g('rev-parse', 'HEAD')), true);
put('b.txt', 'pr work, changed after\n'); commit('own change after');
t('#881 an own commit among them still does not', carries(A, g('rev-parse', 'HEAD')), false);
rmSync(dir, { recursive: true, force: true });

// With the review-reuse lever on, a verdict carries past a rebase or any base merge only while
// the PR's own diff is unchanged and the base moved none of the files the review rests on.
{
  const rd = scratch('undraft-rests-');
  const rg = (...args) => execFileSync('git', ['-C', rd, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const rgit = (args) => { try { return { ok: true, out: rg(...args) }; } catch (e) { return { ok: false, out: String(e.stderr ?? '') }; } };
  const rput = (file, text) => { mkdirSync(join(rd, file, '..'), { recursive: true }); writeFileSync(join(rd, file), text); };
  const rcommit = (msg) => { rg('add', '-A'); rg('commit', '-q', '-m', msg); return rg('rev-parse', 'HEAD'); };
  const files = ['src/a.js', 'src/caller.js'];
  const holds = (from, head, f = files) => restsOnCarries({ from, head, base: 'main', files: f, git: rgit });
  rg('init', '-q', '-b', 'main');
  rput('src/a.js', 'a\n'); rput('src/caller.js', 'calls a\n'); rput('src/other.js', 'other\n'); rput('package-lock.json', '{}\n'); rput('tsconfig.json', '{}\n');
  const M0 = rcommit('base');
  rg('checkout', '-q', '-b', 'pr'); rput('src/a.js', 'a, changed by the PR\n'); const P = rcommit('pr work');
  // Rebase onto a base that moved an unrelated file.
  const onto = (name, file, text) => {
    rg('checkout', '-q', '-b', name, M0); rput(file, text); const m = rcommit(`${name} moves ${file}`);
    rg('checkout', '-q', '-b', `${name}-pr`, m); rput('src/a.js', 'a, changed by the PR\n'); return { m, head: rcommit('pr work, rebased') };
  };
  rg('branch', '-q', '-f', 'main', M0);
  const un = onto('b1', 'src/other.js', 'other, moved\n');
  rg('branch', '-q', '-f', 'main', un.m);
  const got = holds(P, un.head);
  t('DS-448 AC2 a rebase over unrelated files carries the review', got?.range, `${M0.slice(0, 12)}..${un.m.slice(0, 12)}`);
  t('DS-448 AC2 from an abbreviated sha too', !!holds(P.slice(0, 9), un.head), true);
  t('DS-448 a review that records no files is not carried', holds(P, un.head, null), null);
  const read = onto('b2', 'src/caller.js', 'calls a differently\n');
  rg('branch', '-q', '-f', 'main', read.m);
  t('DS-448 AC3 a rebase over a file a finder read is not carried', holds(P, read.head), null);
  const lock = onto('b3', 'package-lock.json', '{"lockfileVersion":3}\n');
  rg('branch', '-q', '-f', 'main', lock.m);
  t('DS-448 AC5 a rebase over a changed lockfile is not carried', holds(P, lock.head), null);
  const conf = onto('b4', 'tsconfig.json', '{"strict":true}\n');
  rg('branch', '-q', '-f', 'main', conf.m);
  t('DS-448 AC5 a rebase over a changed configuration file is not carried', holds(P, conf.head), null);
  const wf = onto('b5', '.github/workflows/ci.yml', 'on: push\n');
  rg('branch', '-q', '-f', 'main', wf.m);
  t('DS-448 AC5 nor over a new workflow file', holds(P, wf.head), null);
  rg('branch', '-q', '-f', 'main', un.m);
  rg('checkout', '-q', '-b', 'b6-pr', un.m); rput('src/a.js', 'a, changed by the PR, and changed again\n'); const own = rcommit('pr work, rebased and edited');
  t('DS-448 AC4 a rebase that changed the PR\'s own diff is not carried', holds(P, own), null);
  // Merges of the base: one over an unrelated file, one clean merge over a recorded file.
  rg('checkout', '-q', '-b', 'm1', P); rg('merge', '-q', '--no-edit', un.m); const merged = rg('rev-parse', 'HEAD');
  t('DS-448 AC2 a clean base merge over unrelated files carries it', !!holds(P, merged), true);
  rg('branch', '-q', '-f', 'main', read.m);
  rg('checkout', '-q', '-b', 'm2', P); rg('merge', '-q', '--no-edit', read.m); const overRead = rg('rev-parse', 'HEAD');
  t('DS-448 AC8 a clean base merge over a recorded file is not carried', holds(P, overRead), null);
  t('DS-448 AC8 though verdictCarries, the lever-off carry, does carry it', verdictCarries({ from: P, head: overRead, base: 'main', git: rgit }), true);
  // reviewCarries is every carry's choice (the pass's, the epic PR's and the merge driver's), read from the review's body.
  const recordedBody = (list) => `${marker(ALL_ZERO, P)}\n<!-- desk-review:rests-on v=1 files=${JSON.stringify(list)} -->`;
  const either = (reuse, head, body) => reviewCarries({ reuse, from: P, head, base: 'main', body, git: rgit });
  t('DS-448 AC8 reviewCarries, lever on: a clean merge over a recorded file is not carried', either(true, overRead, recordedBody(files)), null);
  t('DS-448 AC2 reviewCarries, lever on: over files the review does not record it carries', !!either(true, overRead, recordedBody(['src/a.js'])), true);
  t('DS-448 reviewCarries, lever on: a review that records no files is not carried', either(true, overRead, marker(ALL_ZERO, P)), null);
  t('DS-448 AC7 reviewCarries, lever off: the clean-merge carry, whatever the body', either(false, overRead, marker(ALL_ZERO, P)), true);
  const accent = onto('b7', 'src/café.js', 'moved\n');
  rg('branch', '-q', '-f', 'main', accent.m);
  t('DS-448 AC3 a recorded file with a non-ASCII name is matched', holds(P, accent.head, [...files, 'src/café.js']), null);
  t('DS-448 and with that file not recorded the review carries', !!holds(P, accent.head), true);
  const next = onto('b8', 'next.config.ts', 'export default {}\n');
  rg('branch', '-q', '-f', 'main', next.m);
  t('DS-448 AC5 a rebase over a changed next.config.ts is not carried', holds(P, next.head), null);
  rmSync(rd, { recursive: true, force: true });

  // AC1: the record verdict.mjs prints is the one the pass reads back.
  const seats = [{ role: 'correctness', vendor: 'claude', status: 'ran' }];
  const recorded = render({ sha: OLD, round: 1, gaps: 0, skipped_files: 0, seats, findings: [], rests_on: ['src/b.js', 'src/a>b.js', 'src/b.js'] });
  t('DS-448 AC1 the files a review rests on read back from its body', JSON.stringify(restsOn(recorded)), JSON.stringify(['src/a>b.js', 'src/b.js']));
  t('DS-448 AC1 a review that records none reads as null', restsOn(marker(ALL_ZERO)), null);
  t('DS-448 config, manifests and lockfiles count wherever they sit', ['apps/web/package.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'requirements-dev.txt', 'go.sum', 'Cargo.toml', 'apps/web/tsconfig.build.json', '.nvmrc', '.github/workflows/ci.yml', 'scripts/desk/review-gate.mjs', 'npm-shrinkwrap.json', 'apps/web/next.config.ts', 'apps/web/vite.config.mjs', 'pnpm-workspace.yaml', 'turbo.json', 'apps/web/Dockerfile', 'apps/api/docker-compose.yml', 'apps/web/.eslintrc.json', 'apps/api/Gemfile', 'apps/api/flake.lock'].every(restsOnAlways), true);
  t('DS-448 other code does not, a name holding "lock" included', ['src/clock.ts', 'src/blocks/a.ts', 'apps/web/src/b.js'].some(restsOnAlways), false);

  // AC2, AC6: the carry names the range, and the comment says the head itself was not reviewed.
  const body = recorded;
  let given = null;
  const rc2 = withCarry([review(body, OLD)], (sha, b) => { given = b; return { range: 'aaaa..bbbb' }; }, DESK_REVIEW_CLEAN);
  t('DS-448 AC2 the carry is asked with the review\'s body', given === body, true);
  t('DS-448 AC2 a carried call names the range checked', `${rc2?.call} ${rc2?.carried === OLD} ${rc2?.range}`, 'ready true aaaa..bbbb');
  const said = undraftComment(rc2.verdict, HEAD, DESK_REVIEW_CLEAN, rc2.carried, rc2.range);
  t('DS-448 AC6 its comment says carried, not reviewed, at the head, and names the range', said.includes('is carried to this head') && said.includes('which no review has read') && said.includes('`aaaa..bbbb`'), true);
  const plainCarry = withCarry(older, () => true);
  t('DS-448 a carry that names no range is read as one, with no range', `${plainCarry?.call} ${plainCarry?.carried === OLD} ${'range' in plainCarry}`, 'ready true false');
  t('DS-448 and its comment keeps the clean-merge wording', undraftComment(plainCarry.verdict, HEAD, 'p0=0 p1=0 gaps=0', plainCarry.carried, plainCarry.range).includes('every commit since is a clean merge of the base'), true);
}

// DS-449: with the review-reuse lever on, a rebase or base merge over files a clean review rests on
// narrows the head's review to those files and the PR's code that uses them; a lockfile or
// configuration file the base changed needs the whole review.
{
  const rd = scratch('undraft-targeted-');
  const rg = (...args) => execFileSync('git', ['-C', rd, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const rgit = (args) => { try { return { ok: true, out: rg(...args) }; } catch (e) { return { ok: false, out: String(e.stderr ?? '') }; } };
  const rput = (file, text) => { mkdirSync(join(rd, file, '..'), { recursive: true }); writeFileSync(join(rd, file), text); };
  const rcommit = (msg) => { rg('add', '-A'); rg('commit', '-q', '-m', msg); return rg('rev-parse', 'HEAD'); };
  // The PR changes src/a.js, which imports src/helper.js, and adds src/[id].js, which uses nothing.
  const files = ['src/a.js', 'src/helper.js', 'src/lone.js', 'src/[id].js'];
  rg('init', '-q', '-b', 'main');
  rput('src/a.js', "import { h } from './helper.js'\n"); rput('src/helper.js', 'export const h = 1\n'); rput('src/lone.js', 'lone\n');
  rput('src/other.js', 'other\n'); rput('package-lock.json', '{}\n');
  const M0 = rcommit('base');
  rg('checkout', '-q', '-b', 'pr'); rput('src/a.js', "import { h } from './helper.js'\nexport const a = h + 1\n"); rput('src/[id].js', 'page\n'); const P = rcommit('pr work');
  const onto = (name, moves) => {
    rg('checkout', '-q', '-b', name, M0); for (const [f, x] of moves) rput(f, x); const m = rcommit(`${name} moves`);
    rg('checkout', '-q', '-b', `${name}-pr`, m); rput('src/a.js', "import { h } from './helper.js'\nexport const a = h + 1\n"); rput('src/[id].js', 'page\n');
    rg('branch', '-q', '-f', 'main', m);
    return { m, head: rcommit('pr work, rebased') };
  };
  const narrow = (head, f = files, from = P) => targetedReview({ from, head, base: 'main', files: f, git: rgit });
  const one = onto('t1', [['src/helper.js', 'export const h = 2\n']]);
  const got = narrow(one.head);
  t('DS-449 AC1 a rebase over one recorded file names only it, and the PR code that uses it', JSON.stringify(got), JSON.stringify({ from: P, range: `${M0.slice(0, 12)}..${one.m.slice(0, 12)}`, files: ['src/helper.js'], users: ['src/a.js'] }));
  t('DS-449 AC1 the carry does not hold there', restsOnCarries({ from: P, head: one.head, base: 'main', files, git: rgit }), null);
  const lone = onto('t2', [['src/lone.js', 'lone, moved\n'], ['src/other.js', 'other, moved\n']]);
  t('DS-449 AC1 a recorded file no PR file uses is named with no users, and an unrecorded one not at all', JSON.stringify(narrow(lone.head)?.files) + JSON.stringify(narrow(lone.head)?.users), '["src/lone.js"][]');
  const lock = onto('t3', [['src/helper.js', 'export const h = 3\n'], ['package-lock.json', '{"lockfileVersion":3}\n']]);
  t('DS-449 AC4 the base changed a lockfile too: the whole review', narrow(lock.head), null);
  const conf = onto('t4', [['src/helper.js', 'export const h = 4\n'], ['tsconfig.json', '{"strict":true}\n']]);
  t('DS-449 AC4 the base changed a configuration file too: the whole review', narrow(conf.head), null);
  const yconf = onto('t5', [['src/helper.js', 'export const h = 5\n'], ['apps/web/app.config.yaml', 'a: 1\n']]);
  t('DS-449 AC4 so does any *.config.* file', narrow(yconf.head), null);
  const wf = onto('t6', [['src/helper.js', 'export const h = 6\n'], ['.github/workflows/ci.yml', 'on: push\n']]);
  t('DS-449 AC4 or a workflow', narrow(wf.head), null);
  const un = onto('t7', [['src/other.js', 'other, moved again\n']]);
  t('DS-449 a base move over no recorded file carries, so nothing is narrowed', `${!!restsOnCarries({ from: P, head: un.head, base: 'main', files, git: rgit })} ${narrow(un.head)}`, 'true null');
  t('DS-449 a review that records no files is reviewed whole', narrow(one.head, null), null);
  rg('branch', '-q', '-f', 'main', one.m);
  rg('checkout', '-q', '-b', 't8-pr', one.m); rput('src/a.js', 'changed again by the PR\n'); const own = rcommit('pr work, rebased and edited');
  t('DS-449 the PR\'s own diff changed: the whole review', narrow(own), null);
  rg('checkout', '-q', '-b', 'm1', P); rg('merge', '-q', '--no-edit', one.m); const merged = rg('rev-parse', 'HEAD');
  t('DS-449 AC1 a clean base merge over a recorded file is narrowed the same way', JSON.stringify(narrow(merged)?.users), '["src/a.js"]');
  const body = `${marker(ALL_ZERO, P)}\n<!-- desk-review:rests-on v=1 files=${JSON.stringify(files)} -->`;
  t('DS-449 AC1 reviewScope, lever on, reads the files from the review body', reviewScope({ reuse: true, from: P, head: one.head, base: 'main', body, git: rgit })?.files?.[0], 'src/helper.js');
  t('DS-449 AC5 reviewScope, lever off, narrows nothing', reviewScope({ reuse: false, from: P, head: one.head, base: 'main', body, git: () => { throw new Error('asked'); } }), null);
  rmSync(rd, { recursive: true, force: true });

  // The undraft call: a clean review that does not carry hands its narrowing to the review try.
  const scoped = { from: OLD, range: 'aaaa..bbbb', files: ['src/helper.js'], users: ['src/a.js'] };
  let asked = null;
  const rc = undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(body, OLD)], checks: green, carry: () => null, scope: (sha, b) => { asked = [sha, b === body]; return scoped; } },
    { perm: 'yes', localReview: '/desk-review', clean: DESK_REVIEW_CLEAN, handle: 'ben', required: ['tests'] });
  t('DS-449 AC1 a clean review the base moved under is a narrowed review call', `${rc?.call} ${rc?.targeted === scoped} ${JSON.stringify(asked)}`, `review true ${JSON.stringify([P, true])}`);
  const plainOff = withCarry(older, () => null);
  t('DS-449 AC5 with no scope (the lever off) it is the review call as today', `${plainOff?.call} ${'targeted' in plainOff}`, 'review false');
  const scopedCall = (reviews) => undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews, checks: green, carry: () => null, scope: () => scoped },
    { perm: 'yes', localReview: '/desk-review', clean: DESK_REVIEW_CLEAN, handle: 'ben', required: ['tests'] });
  const dirty = scopedCall([review(marker('p0=0 p1=1 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0', OLD), OLD)]);
  t('DS-449 an unclean review for an older head is reviewed whole', `${dirty?.call} ${'targeted' in (dirty ?? {})}`, 'review false');
  // AC3: the targeted review, once posted at the head with a P1, is a findings call like any other.
  const atHeadP1 = scopedCall([review(body, OLD), review(marker('p0=0 p1=1 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'), HEAD)]);
  t('DS-449 AC3 a targeted review at the head that finds a P1 goes to a fix worker as any review does', `${atHeadP1?.call} ${'targeted' in (atHeadP1 ?? {})}`, 'findings false');
}

// DS-317 AC3: a verdict whose only gap the person accepted, as verdict.mjs prints it, re-posted at the
// head after the one that counted the gap, is clean, and the pass undrafts the PR.
const acSeats = [{ role: 'correctness', vendor: 'claude', status: 'ran' }, { role: 'codex', vendor: 'codex', status: 'ran' }];
const acRound = (o) => render({ sha: HEAD, round: 1, skipped_files: 0, seats: acSeats, findings: [], ...o });
const acGap = review(acRound({ gaps: 1 }));
const acAccepted = review(`${acRound({ gaps: 0, accepted: [{ gap: 'AC3', by: 'ben', at: '2026-10-29', url: 'https://github.com/acme/shop/pull/701#issuecomment-1' }] })}\n\n### Accepted gaps\n- AC3: accepted by \`ben\` on 2026-10-29`);
t('DS-317 AC3 the gap counted at the head keeps it draft', call(DESK_REVIEW_CLEAN, [acGap])?.why.includes('gaps=1'), true);
const acReady = call(DESK_REVIEW_CLEAN, [acGap, acAccepted]);
t('DS-317 AC3 then accepted at the same head, it is undrafted', acReady?.call, 'ready');
t('DS-317 AC3 reading gaps=0', acReady?.verdict?.gaps, '0');
t('DS-317 AC3 under a plain-text row too', call('no findings', [acGap, acAccepted])?.call, 'ready');

// DS-576: a verdict posted by §4 Review account is read as desk's own, as one by the §1 handle is.
const asAccount = (reviews, handle, clean = DESK_REVIEW_CLEAN) => undraftCall(tk, { number: 701, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews, checks: green },
  { perm: 'yes', localReview: '/desk-review', clean, handle, required: ['tests'] });
const byAccount = [review(marker(ALL_ZERO), HEAD, 'agent-pullbot')];
t('DS-576 AC5 a clean verdict at the head by the review account undrafts it', asAccount(byAccount, 'ben,agent-pullbot')?.call, 'ready');
t('DS-576 AC5 under a plain-text row too', asAccount(byAccount, 'ben,agent-pullbot', 'no findings')?.call, 'ready');
t('DS-576 AC5 in any case', asAccount([review(marker(ALL_ZERO), HEAD, 'Agent-PullBot')], 'ben,agent-pullbot')?.call, 'ready');
t('DS-576 AC5 with the handle alone it is not read', asAccount(byAccount, 'ben')?.call, 'review');
t('DS-576 AC7 a clean verdict by neither login is not desk\'s own', asAccount([review(marker(ALL_ZERO), HEAD, 'mallory')], 'ben,agent-pullbot')?.call, 'review');
t('DS-576 AC7 nor one by a login that only contains one of them', asAccount([review(marker(ALL_ZERO), HEAD, 'agent-pullbot2')], 'ben,agent-pullbot')?.call, 'review');
t('DS-576 the review account is not a person who reviewed', humanReviewed({ reviews: byAccount, comments: [] }, 'ben,agent-pullbot'), false);
t('DS-576 and another login still is', humanReviewed({ reviews: [review('looks off', HEAD, 'mallory')], comments: [] }, 'ben,agent-pullbot'), true);
{
  const ra = scratch('desk-review-account-');
  const logins = (row) => {
    writeFileSync(join(ra, 'config.md'), `## 4. Tracker\n\n| Field | Value |\n|---|---|\n${row ? `| Review account | ${row} |\n` : ''}`);
    const r = spawnSync('node', [fileURLToPath(new URL('../desk/bin/desk-env-cli.mjs', import.meta.url)), 'verdict-logins'],
      { encoding: 'utf8', env: { ...process.env, DESK_CONFIG: join(ra, 'config.md'), DESK_MACHINE: join(ra, 'none.md'), HOME: ra, DESK_GITHUB_HANDLE: 'ben' } });
    return `${r.status} ${r.stdout.trim()}`;
  };
  t('DS-576 verdict-logins: the handle and the review account', logins('`agent-pullbot: ~/.config/gh-agent-pullbot`'), '0 ben,agent-pullbot');
  t('DS-576 verdict-logins: the handle alone with the row none', logins('`none`'), '0 ben');
  t('DS-576 verdict-logins: the handle alone with no row', logins(''), '0 ben');
  t('DS-576 verdict-logins: the handle alone with a malformed row', logins('`agent pullbot`'), '0 ben');
  rmSync(ra, { recursive: true, force: true });
}

// #806: a red check that is neither §4 Required nor §4 Advisory still holds the draft, and says the row is the fix.
{
  const optPr = (checks, more = {}) => undraftCall(tk, { number: 806, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(marker(ALL_ZERO))], checks },
    { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests'], ...more });
  const report = { name: 'test-report', status: 'completed', conclusion: 'failure', runId: 31 };
  const lint = { name: 'lint', status: 'completed', conclusion: 'failure', runId: 32 };
  const opt = optPr([...green, report]);
  t('#806 a red non-required check still goes to a fix worker', opt?.call, 'checks');
  t('#806 its why says it is not a §4 Required check', opt?.why, 'its checks are not green: "test-report" failure; it is not a §4 Required check');
  t('#806 its action names §4 Advisory checks as the fix', opt?.action, 'list "test-report" under §4 Advisory checks (/desk-setup) to let #806 through without it, or fix it on #806: any red check holds the draft unless that row names it');
  t('#806 named under §4 Advisory checks, it undrafts', optPr([...green, report], { advisory: ['test-report'] })?.call, 'ready');
  t('#806 two of them are named together', optPr([...green, report, lint])?.action, 'list "test-report", "lint" under §4 Advisory checks (/desk-setup) to let #806 through without them, or fix them on #806: any red check holds the draft unless that row names it');
  const req = optPr([{ ...green[0], conclusion: 'failure' }, report]);
  t('#806 negative control: beside a red required check the words are unchanged', `${req?.call} | ${req?.action}`, 'checks | fix or re-run the checks on #806');
  const missing = optPr([{ name: 'types', status: 'completed', conclusion: 'success' }, report]);
  t('#806 negative control: nor beside a required check that has not reported', missing?.action, 'fix or re-run the checks on #806');
  // DS-2096: `alone` says those checks are all that holds the draft, whatever §4 Required checks names.
  const gate = { name: 'Review gate', status: 'completed', conclusion: 'failure', runId: 33 };
  const stateChecks = [{ name: 'Review gate', kind: 'external' }];
  t('DS-2096 a clean draft red on one check is held by it alone', opt?.alone, true);
  t('DS-2096 so is one beside a review gate its reviewer has not turned green, red or never reported',
    [optPr([...green, report, gate], { stateChecks }), optPr([...green, report], { stateChecks, required: ['tests', 'Review gate'] })].map((c) => c?.alone).join(), 'true,true');
  t('DS-2096 and one §4 Required checks names', optPr([...green, report], { required: ['tests', 'test-report'] })?.alone, true);
  t('DS-2096 and one cancelled or timed out that desk may not re-run, still the person\'s',
    ['cancelled', 'timed_out'].map((conclusion) => { const c = optPr([...green, { ...report, conclusion }]); return `${c?.call} ${c?.alone} ${c?.failing?.map((f) => f.name)}`; }).join(), 'person true test-report,person true test-report');
  const lostRunner = (more) => { const c = optPr([...green, report], { fault: (f) => (f.name === 'test-report' ? 'the runner was lost' : null), ...more }); return `${c?.call} ${c?.alone} ${c?.failing?.map((f) => f.name)} ${/was ended by the runner/.test(c?.why)}`; };
  t('DS-2096 and one the runner ended, with no rerun granted, its one rerun run, or every rerun refused',
    [lostRunner({ rerun: 'no' }), lostRunner({ rerun: 'yes', reruns: () => 1 }), lostRunner({ rerun: 'yes', reruns: () => 2, rerunsOk: () => 0 })].join(), Array(3).fill('person true test-report true').join());
  t('DS-2096 but not beside another check that has not reported', optPr([{ name: 'types', status: 'completed', conclusion: 'success' }, report], { fault: () => 'the runner was lost', rerun: 'no' })?.alone, undefined);
  t('DS-2096 where desk may re-run it, it is re-run first', optPr([...green, { ...report, conclusion: 'cancelled' }], { rerun: 'yes' })?.call, 'rerun');
  t('DS-2096 not beside a required check that has not reported, an unread review, or screenshots left to take',
    [missing, optPr([...green, report], { handle: 'someone-else' }), undraftCall(tk, { number: 806, head: HEAD, mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: 'x _drag a.png_', reviews: [review(marker(ALL_ZERO))], checks: [...green, report] },
      { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', required: ['tests'], missingShots: () => ['a.png'] })].map((c) => `${c?.call} ${c?.alone}`).join(), 'checks undefined,checks undefined,checks undefined');
  // CI that skips a draft leaves its head with no success, which the red check going green would be.
  const skip = { name: 'tests', status: 'completed', conclusion: 'skipped', runId: 30 };
  const says = (c) => `${c?.call} ${c?.alone} ${c?.bare}`;
  t('DS-2096 one red where CI skipped the rest on the draft, or nothing else ran, is held by it alone',
    [optPr([skip, report]), optPr([skip, report, gate], { stateChecks }), optPr([report], { required: [] })].map(says).join(), 'checks true undefined,checks true undefined,checks true true');
  t('DS-2096 AC2 named under §4 Advisory checks, it undrafts there too, but not where nothing else ran',
    [optPr([skip, report], { advisory: ['test-report'] }), optPr([skip, report, gate], { stateChecks, advisory: ['test-report'] }), optPr([report], { required: [], advisory: ['test-report'] })].map((c) => c?.call).join(), 'ready,ready,checks');
  t('DS-2096 negative control: skipped checks beside another red one do not undraft', optPr([skip, report, lint], { advisory: ['test-report'] })?.call, 'checks');
  // The gate judges a required check whatever advisory says of it or its workflow, so CI skipping the rest never hides its red.
  const both = { required: ['test-report'], advisory: ['test-report'] };
  t('DS-2096 a red check both required and advisory holds the draft where CI skipped the rest, by name or by workflow',
    [optPr([skip, report], both), optPr([skip, { ...report, workflow: 'Reports' }], { required: ['test-report'], advisory: ['Reports'] }), optPr([skip, report], { ...both, perm: 'no' })].map((c) => `${c?.call} ${c?.failing?.map((f) => f.name)}`).join(), Array(3).fill('checks test-report').join());
  const advSkip = { name: 'lint', status: 'completed', conclusion: 'skipped', runId: 34 };
  t('DS-2096 a clean draft whose only skipped checks are advisory still leaves draft, alone or beside a red advisory one',
    [optPr([advSkip], { required: [], advisory: ['lint'] }), optPr([advSkip, report], { required: [], advisory: ['lint', 'test-report'] })].map((c) => c?.call).join(), 'ready,ready');
  t('DS-2096 and one red beside only that is held by it alone, with another check to run', says(optPr([advSkip, report], { required: [], advisory: ['lint'] })), 'checks true undefined');
  // A required review gate that never reported, beside the outage: held alone, but not where its run waits on something else.
  const never = { stateChecks, required: ['tests', 'Review gate'] };
  t('DS-2096 AC2 a clean draft whose red check is advisory undrafts beside a required gate that never reported', optPr([...green, report], { ...never, advisory: ['test-report'] })?.call, 'ready');
  const onBase = (more) => undraftCall(tk, { number: 806, head: HEAD, base: 'feat/x', mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(marker(ALL_ZERO))], checks: [...green, report] },
    { perm: 'yes', localReview: '/code-review', clean: 'no findings', handle: 'ben', ...never, ...more });
  t('DS-2096 AC2 it is not held alone beside a gate no workflow runs on its base, or a base sync or reopen starts, or desk\'s own verdict check never reported',
    [onBase({}), onBase({ untriggered: () => { throw new Error('HTTP 502'); } }), onBase({ untriggered: () => ({ 'Review gate': 'x' }) }), onBase({ stale: () => ({ behind: { 'Review gate': 'x' } }) }), onBase({ stale: () => ({ reopen: { 'Review gate': 'x' } }) }), onBase({ required: ['tests', VERDICT_CHECK] })].map((c) => c?.alone).join(), 'true,true,,,,');
  // A review gate that completed neutral is not a pass, and no re-run or fix turns it green on a draft.
  const neutral = { ...gate, conclusion: 'neutral' };
  t('DS-2096 AC2 a clean draft leaves draft beside a neutral review gate, required or not, the rest green or skipped',
    [optPr([...green, neutral], never), optPr([skip, neutral], { stateChecks }), optPr([skip, neutral], never)].map((c) => c?.call).join(), 'ready,ready,ready');
  t('DS-2096 AC2 or is the person\'s to undraft, naming the gate', optPr([...green, neutral], { ...never, perm: 'no', permKey: 'pr-ready' })?.why, 'it is clean, waiting only on §4 State checks (Review gate), and config §3 pr-ready is "no"');
  t('DS-2096 negative control: a neutral required code check, desk\'s own verdict check neutral, or no clean verdict still holds it',
    [optPr([{ ...green[0], conclusion: 'neutral' }, lint], { advisory: ['lint'] }), optPr([...green, { ...neutral, name: VERDICT_CHECK }], { required: ['tests', VERDICT_CHECK] }), optPr([...green, neutral], { ...never, handle: 'someone-else' })].map((c) => c?.call).join(), 'checks,checks,checks');
  // Held alone means listing the red check frees the draft: the two answers agree in every state of the rest.
  const gates = [null, gate, neutral, { ...gate, conclusion: 'success' }, { ...gate, conclusion: 'skipped' }, { ...gate, conclusion: null }, { ...gate, status: 'in_progress', conclusion: null }, { ...gate, status: 'in_progress', conclusion: null, runId: null }];
  const wrong = [];
  let freed = 0;
  for (const g of gates) for (const rest of [[...green], [skip], [], [{ ...green[0], conclusion: 'neutral' }], [...green, { ...skip, name: 'build' }]]) for (const required of [['tests'], ['tests', 'Review gate'], []]) for (const perm of ['yes', 'no']) {
    for (const where of [{}, { untriggered: () => ({ 'Review gate': 'x' }) }, { stale: () => ({ behind: { 'Review gate': 'x' } }) }]) {
      const at = (cks, more = {}) => undraftCall(tk, { number: 806, head: HEAD, base: 'feat/x', mergeable: 'MERGEABLE', mergeState: 'DRAFT', body: '', reviews: [review(marker(ALL_ZERO))], checks: cks },
        { perm, permKey: 'pr-ready', localReview: '/code-review', clean: 'no findings', handle: 'ben', required, stateChecks, ...where, ...more });
      const checks = [...rest, ...(g ? [g] : []), report], held = at(checks), after = at(checks, { advisory: ['test-report'] });
      const free = after?.call === 'ready' || after?.act === 'undraft';
      freed += free;
      if (held?.call !== 'wait' && (!!held?.alone && !held.bare) !== free) wrong.push(`${g?.status} ${g?.conclusion} ${g?.runId}, ${rest.map((c) => c.conclusion)}, ${required}, ${perm}, ${Object.keys(where)}: ${held?.call} ${held?.alone} then ${after?.call}`);
    }
  }
  t('DS-2096 AC2 a draft is held by its red check alone exactly where listing that check frees it', `${wrong.slice(0, 5).join(' | ')} ${freed > 0}`, ' true');
  // Where CI skipped the draft's checks the undraft is the person's unless §3 pr-ready is yes, whatever a review gate is doing.
  const lost = [];
  let asked = 0;
  for (const g of gates) for (const name of ['Review gate', VERDICT_CHECK]) for (const rest of [[skip], [skip, advSkip], [skip, report], [...green, { ...skip, name: 'build' }]]) for (const required of [['tests'], ['tests', name], []]) {
    const at = (more) => optPr([...rest, ...(g ? [{ ...g, name }] : [])], { stateChecks: [{ name, kind: 'external' }], required, advisory: ['test-report'], permKey: 'pr-ready', ...more });
    const goes = at({ perm: 'yes' })?.call === 'ready', ran = rest.some((c) => c.conclusion === 'success');
    for (const more of [{ perm: 'ask', approved: true }, { perm: 'ask' }, { perm: 'no' }]) {
      const c = at(more), skippedSaid = /^CI does not run on a draft/.test(c?.why ?? '');
      asked += skippedSaid;
      if (goes && !ran ? !(c?.act === 'undraft' && skippedSaid) : (c?.call === 'ready' && !(goes && more.approved))) lost.push(`${name} ${g?.status} ${g?.conclusion} ${g?.runId}, ${rest.map((x) => x.conclusion)}, ${required}, ${more.perm} ${more.approved}: ${c?.call} ${c?.why}`);
    }
  }
  t('DS-2096 where CI skipped its checks the undraft is the person\'s under pr-ready ask or no, approved or not, saying so, whatever the review gate is doing', `${lost.slice(0, 5).join(' | ')} ${asked > 0}`, ' true');
  t('DS-2096 negative control: where a check ran and passed beside the red gate, the batch\'s approval undrafts it',
    optPr([...green, gate], { stateChecks, perm: 'ask', approved: true, permKey: 'pr-ready' })?.call, 'ready');
  // A review gate pending as a status has no run to time out, so it holds a clean draft no more than a red one.
  const pend = { name: 'Review gate', status: 'in_progress', conclusion: null, runId: null };
  const cut = { ...report, conclusion: 'cancelled' };
  const beside = (checks, more = {}) => optPr(checks, { stateChecks, ...more });
  t('DS-2096 a cancelled check is re-run beside a review gate pending with no run, and is held alone once its re-runs are spent',
    [beside([...green, cut, pend], { rerun: 'yes' }), beside([...green, cut, pend], { rerun: 'yes', reruns: () => 2 })].map(says).join(), 'rerun undefined undefined,checks true undefined');
  t('DS-2096 named under §4 Required checks, the gate is no different', says(beside([...green, cut, pend], { required: ['tests', 'Review gate'], rerun: 'yes', reruns: () => 2 })), 'checks true undefined');
  t('DS-2096 AC2 a clean draft whose red check is advisory undrafts beside it, or is the person\'s, naming it',
    [beside([...green, report, pend], { advisory: ['test-report'] }), beside([...green, pend], { perm: 'no', permKey: 'pr-ready' })].map((c) => `${c?.call} ${/waiting only on §4 State checks \(Review gate\)/.test(c?.why ?? '')}`).join(), 'ready false,person true');
  const second = { stateChecks: [...stateChecks, { name: 'Approval', kind: 'approval' }] };
  t('DS-2096 nor beside a second gate that never reported, unless a required code check has not either',
    [['tests', 'Approval'], ['tests', 'Approval', 'build']].map((required) => optPr([...green, pend], { ...second, required })?.call).join(), 'ready,wait');
  t('DS-2096 negative control: one with a run, any other pending check, a head with no verdict, or a head where nothing else reported waits as before',
    [beside([...green, cut, { ...pend, runId: 33 }], { rerun: 'yes' }), beside([...green, cut, { ...pend, name: 'Vercel' }], { rerun: 'yes' }), beside([...green, pend], { handle: 'someone-else' }), beside([pend])].map((c) => c?.call).join(), 'wait,wait,wait,wait');
}

// A red check beside checks still running is a wait on CI, not the person's or a fix worker's, as long
// as a running check has an Actions run that stuckCall can time out.
{
  const ci = (checks) => rerunPr(checks, { required: ['CI gate', 'Review gate'] });
  const live = ci([{ name: 'Review gate', status: 'completed', conclusion: 'failure', runId: 31 }, { name: 'Build, typecheck, lint & unit tests', status: 'in_progress', conclusion: null, runId: 32 }, { name: 'Integration tests', status: 'in_progress', conclusion: null, runId: 33 }]);
  t('#897 a red gate beside checks still running waits on them', `${live?.call} | ${live?.why}`, 'wait | checks still running (Build, typecheck, lint & unit tests, Integration tests)');
  const done = ci([{ name: 'Review gate', status: 'completed', conclusion: 'failure', runId: 31 }, { name: 'CI gate', status: 'completed', conclusion: 'success', runId: 34 }]);
  t('#897 once every check has finished, the red one goes on as before', done?.call, 'checks');
  const status = ci([{ name: 'Review gate', status: 'completed', conclusion: 'failure', runId: 31 }, { name: 'external CI', status: 'in_progress', conclusion: null, runId: null }]);
  t('#897 one pending with no run to time out does not hold a red draft', status?.call, 'checks');
}


// #752: a draft GitHub has no mergeability answer for is aged per head, and is the person's past the limit.
{
  const NOW = '2026-11-20T12:00:00.000Z';
  const ago = (m) => new Date(Date.parse(NOW) - m * 60000).toISOString();
  const wedged = (undraft, head = HEAD) => undraftCall({ key: 'T-752', undraft }, { number: 752, head, mergeable: 'UNKNOWN', mergeState: 'UNKNOWN', body: '', reviews: [review(marker(ALL_ZERO), head)], checks: [] },
    { perm: 'yes', localReview: '/code-review', clean: ALL_ZERO, handle: 'ben', required: ['tests'], passAt: NOW });
  const first = wedged(undefined);
  t('#752 a first pass with no answer waits, from now', `${first?.call} ${first?.unknown_since}`, `wait ${NOW}`);
  const later = wedged({ call: 'wait', pr: 752, sha: HEAD, unknown_since: ago(29) });
  t('#752 DS-856 AC3 within the limit it still waits, from when it was first seen at that head, with no repair', `${later?.call} ${later?.unknown_since} ${later?.unknown_repair}`, `wait ${ago(29)} undefined`);
  const late = wedged({ call: 'wait', pr: 752, sha: HEAD, unknown_since: ago(61) });
  t('#752 DS-856 AC5 past the limit with no repair permitted it is the person\'s, naming the wedged merge ref, that no repair was permitted, and what gives a fresh one', `${late?.call} | ${late?.why} | ${late?.action}`,
    `person | GitHub has not worked out whether it conflicts with its base (UNKNOWN) at ${HEAD.slice(0, 12)} for 61 minutes: its merge ref looks wedged, and GitHub starts no run for that head; no repair was permitted, as config §3 pr-update-branch is "no" | push a new commit to #752 (an empty one will do) for a fresh merge ref; if it still has no answer, open a new PR from its branch`);
  t('#752 once the person\'s, it stays theirs from the same time', wedged({ call: 'person', pr: 752, sha: HEAD, unknown_since: ago(90) })?.unknown_since, ago(90));
  t('#752 a new head starts the clock again', wedged({ call: 'wait', pr: 752, sha: OLD, unknown_since: ago(90) })?.call, 'wait');
}

// DS-856: past the limit, where §3 pr-update-branch is yes, the branch is updated once; past the limit
// again after that, across the new head, it is the person's, naming the repair.
{
  const NOW = '2026-11-20T12:00:00.000Z';
  const ago = (m) => new Date(Date.parse(NOW) - m * 60000).toISOString();
  const wedged = (undraft, { head = HEAD, mergeable = 'UNKNOWN', updateBranch = 'yes' } = {}) => undraftCall({ key: 'T-856', undraft }, { number: 856, head, mergeable, mergeState: mergeable === 'MERGEABLE' ? 'CLEAN' : 'UNKNOWN', body: '', reviews: [review(marker(ALL_ZERO, head), head)], checks: [{ name: 'tests', status: 'in_progress', conclusion: null }] },
    { perm: 'yes', localReview: '/code-review', clean: ALL_ZERO, handle: 'ben', required: ['tests'], passAt: NOW, updateBranch });
  const within = wedged({ call: 'wait', pr: 856, sha: HEAD, unknown_since: ago(29) });
  t('DS-856 AC3 within the limit it waits, with no repair', within?.call, 'wait');
  const due = wedged({ call: 'wait', pr: 856, sha: HEAD, unknown_since: ago(31) });
  t('DS-856 AC1 past the limit it repairs the head once, saying which head, how long and why', `${due?.call} | ${due?.why} | ${due?.unknown_since}`,
    `repair | GitHub has not worked out whether it conflicts with its base (UNKNOWN) at ${HEAD.slice(0, 12)} for 31 minutes: its merge ref looks wedged, and GitHub starts no run for that head, so its branch is updated from its base once (gh pr update-branch) for a fresh merge ref | ${ago(31)}`);
  const tried = { at: ago(10), head: OLD, ok: true };
  const after = wedged({ call: 'wait', pr: 856, sha: OLD, unknown_since: ago(41), unknown_repair: tried });
  t('DS-856 after the repair, at its new head, it waits out the limit again from the repair, keeping both records', `${after?.call} ${after?.unknown_since} ${after?.unknown_repair === tried}`, `wait ${ago(41)} true`);
  const still = wedged({ call: 'wait', pr: 856, sha: OLD, unknown_since: ago(70), unknown_repair: { ...tried, at: ago(31) } });
  t('DS-856 AC2 still no answer past the limit after the repair, it is the person\'s, naming the PR, how long, and the repair', `${still?.call} | ${still?.why} | ${still?.action}`,
    `person | GitHub has not worked out whether it conflicts with its base (UNKNOWN) at ${HEAD.slice(0, 12)} for 70 minutes: its merge ref looks wedged, and GitHub starts no run for that head; desk already updated its branch from its base once (gh pr update-branch at ${OLD.slice(0, 12)}, ${ago(31)}), and GitHub still has no answer | push a new commit to #856 (an empty one will do) for a fresh merge ref; if it still has no answer, open a new PR from its branch`);
  const refused = wedged({ call: 'person', pr: 856, sha: HEAD, unknown_since: ago(40), unknown_repair: { at: ago(5), head: HEAD, ok: false, out: 'HTTP 422: no new commits on the base branch' } });
  t('DS-856 a refused repair is not tried again: it stays the person\'s, saying why it was refused', `${refused?.call} ${/was refused: HTTP 422: no new commits on the base branch$/.test(refused?.why ?? '')}`, 'person true');
  const answered = wedged({ call: 'wait', pr: 856, sha: HEAD, unknown_since: ago(70), unknown_repair: tried }, { mergeable: 'MERGEABLE' });
  t('DS-856 AC4 once GitHub answers, the call carries no unknown_since or repair', `${answered?.call} ${answered?.unknown_since} ${answered?.unknown_repair}`, 'wait undefined undefined');
  const rec = { call: answered.call, why: answered.why, action: null, sha: HEAD, carried_from: null, pr: 856 };
  const w = undraftWrite({ key: 'T-856', undraft: { call: 'wait', why: answered.why, action: null, sha: HEAD, carried_from: null, pr: 856, unknown_since: ago(70), unknown_repair: tried } }, rec, { dry: false, at: NOW });
  t('DS-856 AC4 and the undraft record is rewritten without them', w && !/unknown_/.test(w.fields[0]), true);
  const fresh = wedged({ call: 'wait', why: answered.why, pr: 856, sha: HEAD });
  t('DS-856 AC4 so a later spell with no answer starts a fresh count, from now', `${fresh?.call} ${fresh?.unknown_since}`, `wait ${NOW}`);
}


// #752: a draft already waiting on no answer when this shipped (its record has no unknown_since) gains one
// on its first pass, and passes on from there reach the person: undraftCall and undraftWrite together.
{
  const HEAD752 = HEAD;
  const pass = (t, now) => {
    const c = undraftCall(t, { number: 752, head: HEAD752, mergeable: 'UNKNOWN', mergeState: 'UNKNOWN', body: '', reviews: [review(marker(ALL_ZERO))], checks: [] },
      { perm: 'yes', localReview: '/code-review', clean: ALL_ZERO, handle: 'ben', required: ['tests'], passAt: now });
    const rec = { call: c.call, why: c.why ?? null, action: c.action ?? null, sha: HEAD752, carried_from: null, pr: 752, ...(c.unknown_since ? { unknown_since: c.unknown_since } : {}) };
    const w = undraftWrite(t, rec, { dry: false, at: now });
    return { c, t: w ? { ...t, undraft: JSON.parse(w.fields[0].slice('undraft='.length)) } : t, wrote: !!w };
  };
  const legacy = { key: 'T-752', undraft: { call: 'wait', why: 'GitHub has not yet worked out whether it conflicts with its base (UNKNOWN)', action: null, sha: HEAD752, carried_from: null, pr: 752, at: '2026-11-20T08:00:00.000Z' } };
  const p1 = pass(legacy, '2026-11-20T10:00:00.000Z');
  t('#752 a pre-change wait record gains unknown_since on its first pass', `${p1.wrote} ${p1.t.undraft.unknown_since}`, 'true 2026-11-20T10:00:00.000Z');
  const p2 = pass(p1.t, '2026-11-20T10:20:00.000Z');
  t('#752 a pass within the limit writes nothing and keeps it', `${p2.wrote} ${p2.c.call} ${p2.c.unknown_since}`, 'false wait 2026-11-20T10:00:00.000Z');
  const p3 = pass(p2.t, '2026-11-20T11:05:00.000Z');
  t('#752 a pass past the limit is the person\'s', `${p3.c.call} ${p3.wrote}`, 'person true');
}

// issue-1477: what a finished ticket's done line says of its review, read from its PR.
{
  const at = (reviews, head = HEAD) => doneVerdictLine({ headRefOid: head, reviews }, 'ben');
  const r2 = marker('p0=0 p1=1 p2=2 deferred=0 gaps=0 unrefuted=0 partial=0').replace('round=1', 'round=2');
  t('issue-1477 AC1 a verdict at the head gives its round, SHA and counts', at([review(marker(ALL_ZERO, OLD), OLD), review(r2)]),
    'review read from the PR: round 2 at aaaaaaaaa, p0=0 p1=1 p2=2 deferred=0 gaps=0 unrefuted=0 partial=0');
  t('issue-1477 AC1 a verdict marker abbreviated to the head\'s short SHA is at the head', at([review(marker(ALL_ZERO, HEAD.slice(0, 7)))]),
    'review read from the PR: round 1 at aaaaaaa, p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0');
  t('issue-1477 AC2 a verdict for an older commit says the head has none, naming the latest', at([review(marker(ALL_ZERO, OLD), OLD)]),
    'review read from the PR: the head aaaaaaaaa has no review verdict (the latest, round 1, is at bbbbbbbbb)');
  t('issue-1477 AC2 a PR with no verdict says the head has none', at([review(CLEAN_TEXT)]), 'review read from the PR: the head aaaaaaaaa has no review verdict');
  t('issue-1477 AC2 another account\'s verdict at the head is not the person\'s', at([review(marker(ALL_ZERO), HEAD, 'mallory')]), 'review read from the PR: the head aaaaaaaaa has no review verdict');
  // issue-1556: the done line reads by the logins the pass's own reads count (verdictHandle).
  const cloudT = { location: 'cloud', cloud: { pr: 7, opener: 'cloudbot' } };
  const byOpener = (pr) => doneVerdictLine({ headRefOid: HEAD, reviews: [review(marker(ALL_ZERO), HEAD, 'cloudbot')] }, verdictHandle(cloudT, pr, 'ben'));
  t('issue-1556 a cloud ticket\'s PR opener\'s verdict reads at the head on its done line', byOpener('7'),
    'review read from the PR: round 1 at aaaaaaaaa, p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0');
  t('issue-1556 the opener\'s verdict on another PR is not read', byOpener('8'), 'review read from the PR: the head aaaaaaaaa has no review verdict');
}

{
  const { asked, uncoded } = actCodes();
  t('every call above that puts a PR to the person carries an act code the unblock map knows', JSON.stringify([asked > 0, uncoded]), JSON.stringify([true, []]));
}

process.exit(fails ? 1 : 0);
