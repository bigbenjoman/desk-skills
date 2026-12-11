// suite: merge log (who merged what, at which head)
// layer: L2
// merge-log.mjs claim refuses a merge another merger has claimed recently, merged or armed, and lets the
// same merger through; record and show keep and print every event; the CLI exits 11 on a refusal.
import { readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('merge-log-');
process.env.DESK_MERGE_LOG = join(T, 'merges.jsonl');
const M = await import('../desk/bin/merge-log.mjs');
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'merge-log.mjs');
let fails = 0;
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};
const path = process.env.DESK_MERGE_LOG;
const NOW = Date.parse('2026-11-20T10:00:00Z');
const R = 'acme/widgets';
const D = 'merge-driver acme__widgets';
const S = 'session s-1';

t('#809 a first claim is recorded', M.claim({ repo: R, pr: 7, sha: 'abc1234', by: D, now: NOW, path }), { ok: true });
t('#809 the same merger claims again (a retry)', M.claim({ repo: R, pr: 7, sha: 'abc1234', by: D, now: NOW + 1000, path }).ok, true);
const r = M.claim({ repo: R, pr: 7, sha: 'abc1234', by: S, now: NOW + 2000, path });
t('#809 another merger within the claim window is refused, naming the claim', [r.ok, r.why], [false, `${R}#7 is already claimed by ${D} (2026-11-20T10:00:01.000Z, at abc1234): not merging`]);
t('#809 a claim older than CLAIM_MS no longer holds the PR', M.claim({ repo: R, pr: 7, sha: 'abc1234', by: S, now: NOW + M.CLAIM_MS + 5000, path }).ok, true);
t('#809 a claim on another repo or PR does not hold this one', [M.claim({ repo: 'acme/other', pr: 7, sha: 'abc1234', by: D, now: NOW, path }).ok, M.claim({ repo: R, pr: 8, sha: 'abc1234', by: S, now: NOW, path }).ok], [true, true]);

M.record({ repo: R, pr: 9, sha: 'def5678', by: D, event: 'merged', now: NOW, path });
const m = M.claim({ repo: R, pr: 9, sha: 'def5678', by: S, now: NOW + 3 * M.CLAIM_MS, path });
t('#809 a PR another merger recorded merged is refused at any age', [m.ok, m.why], [false, `${R}#9 is already merged by ${D} (2026-11-20T10:00:00.000Z, at def5678): not merging`]);
M.record({ repo: R, pr: 10, sha: 'aaa1111', by: S, event: 'armed', now: NOW, path });
t('#809 auto-merge armed by another merger holds the PR too', M.claim({ repo: R, pr: 10, sha: 'aaa1111', by: D, now: NOW + 3 * M.CLAIM_MS, armedNow: () => true, path }).ok, false);
M.record({ repo: R, pr: 10, sha: 'aaa1111', by: D, event: 'disarmed', now: NOW + 1000, path });
t('#809 once anyone disarms it, the armed hold is gone', M.claim({ repo: R, pr: 10, sha: 'aaa1111', by: D, now: NOW + 3 * M.CLAIM_MS, path }).ok, true);
M.record({ repo: R, pr: 12, sha: 'ccc3333', by: S, event: 'armed', now: NOW, path });
M.record({ repo: R, pr: 12, sha: 'ccc3333', by: S, event: 'failed', why: 'auto-merge cancelled', now: NOW + 1000, path });
t('#809 an armer whose last event is a failure no longer holds it', M.claim({ repo: R, pr: 12, sha: 'ccc3333', by: D, now: NOW + 2000, path }).ok, true);
M.record({ repo: R, pr: 13, sha: 'ddd4444', by: S, event: 'disarmed', now: NOW, path });
M.record({ repo: R, pr: 13, sha: 'ddd4444', by: S, event: 'armed', now: NOW + 1000, path });
M.record({ repo: R, pr: 14, sha: 'eee5555', by: S, event: 'armed', now: NOW, path });
const on = () => true, off = () => false, unread = () => null;
t('#809 with GitHub showing auto-merge on, the armed record holds', M.claim({ repo: R, pr: 14, sha: 'eee5555', by: D, now: NOW + 1000, armedNow: on, path }).ok, false);
const u = M.claim({ repo: R, pr: 14, sha: 'eee5555', by: D, now: NOW + 1500, armedNow: unread, path });
t('#809 with GitHub unreadable, the armed record still holds, saying why', [u.ok, /GitHub could not be read/.test(u.why)], [false, true]);
t('#809 with GitHub showing it off (turned off outside desk), it does not', M.claim({ repo: R, pr: 14, sha: 'eee5555', by: D, now: NOW + 2000, armedNow: off, path }).ok, true);
t('#809 and the stale armed record is closed in the log, saying why', M.readLog(path).filter((e) => e.pr === '14').map((e) => `${e.event}${e.why ? ` (${e.why})` : ''}`).join(', '), 'armed, disarmed (GitHub shows auto-merge off), claim');
t('#809 armed again after a disarm holds it again', M.claim({ repo: R, pr: 13, sha: 'ddd4444', by: D, now: NOW + 2000, armedNow: () => true, path }).ok, false);
M.claim({ repo: R, pr: 11, sha: 'bbb2222', by: S, now: NOW, path });
M.record({ repo: R, pr: 11, sha: 'bbb2222', by: S, event: 'failed', why: 'not mergeable', now: NOW + 1000, path });
t('#809 a merger whose last event is a failure no longer holds the PR', M.claim({ repo: R, pr: 11, sha: 'bbb2222', by: D, now: NOW + 2000, path }).ok, true);
t('#809 a torn line is skipped, never fatal', (() => { appendFileSync(path, '{"at": "torn\n'); const n = readFileSync(path, 'utf8').split('\n').filter(Boolean).length; const l = M.readLog(path); return [l.length === n - 1, l.every((e) => e.repo)]; })(), [true, true]);
{
  const P = join(T, 'lines.jsonl');
  writeFileSync(P, '{"pr":"1","event":"armed"}\n{"at": "torn\n{"pr":"1","event":"disarmed"}\n');
  t('DS-900 each event carries its line in the log, a torn line keeping its place', M.readLogLines(P).map((e) => [e.event, e.line]), [['armed', 0], ['disarmed', 2]]);
  t('DS-900 no log yet is no events', M.readLogLines(join(T, 'none.jsonl')), []);
}

// The CLI: exit 11 naming the other on a refusal, 0 and one line each otherwise.
const cli = (...a) => spawnSync('node', [BIN, ...a, '--repo', R], { encoding: 'utf8', env: { ...process.env } });
// The CLI reads GitHub with gh: a stub answers with the file `answer` holds.
const GH = scratch('merge-log-gh-');
writeFileSync(join(GH, 'gh'), '#!/bin/sh\ncat "$GH_ANSWER"\n', { mode: 0o755 });
const answer = join(GH, 'answer.json');
const cliGh = (...a) => spawnSync('node', [BIN, ...a, '--repo', R], { encoding: 'utf8', env: { ...process.env, PATH: `${GH}:${process.env.PATH}`, GH_ANSWER: answer } });
const c1 = cli('claim', '20', 'cafe123', '--by', S);
t('#809 the CLI claims, exit 0', [c1.status, c1.stdout.trim()], [0, `claimed ${R}#20 at cafe123 for ${S}`]);
const c2 = cli('claim', '20', 'cafe123', '--by', D);
t('#809 and refuses another merger, exit 11', [c2.status, c2.stderr.trim().startsWith(`merge-log: ${R}#20 is already claimed by ${S}`)], [11, true]);
writeFileSync(answer, '{"mergedBy":{"login":"octocat"}}');
const c3 = cliGh('record', '20', 'cafe123', '--by', S, '--event', 'merged');
t('#809 record says what it wrote', [c3.status, c3.stdout.trim()], [0, `recorded ${R}#20 merged at cafe123 by ${S} (GitHub: octocat)`]);
const c4 = cli('show', '--pr', '20');
t('#809 show prints the PR\'s events, oldest first', c4.stdout.trim().split('\n').map((l) => l.split(/\s+/).slice(1, 3).join(' ')), [`${R}#20 claim`, `${R}#20 merged`]);
// Two mergers claiming at once, ten times over: the lock lets exactly one through each time.
const claimAt = (pr, by) => new Promise((res) => {
  const c = spawn('node', [BIN, 'claim', String(pr), 'feed123', '--by', by, '--repo', R], { env: { ...process.env } });
  c.on('close', (code) => res(code));
});
const races = await Promise.all(Array.from({ length: 10 }, (_, i) => Promise.all([claimAt(30 + i, S), claimAt(30 + i, D)])));
t('#809 two claims at once: exactly one gets the PR, every time', races.filter((r) => r.sort().join() !== '0,11').length, 0);
t('#809 a bad event is refused with the usage', cli('record', '20', 'cafe123', '--by', S, '--event', 'closed').status, 11);
t('#809 a claim with no --by is refused', cli('claim', '20', 'cafe123').status, 11);
// The stub answers for PR 40, armed then not.
cli('record', '40', 'beef123', '--by', S, '--event', 'armed');
writeFileSync(answer, '{"autoMergeRequest":{"enabledAt":"x"}}');
const armedCli = cliGh('claim', '40', 'beef123', '--by', D).status;
writeFileSync(answer, '{"autoMergeRequest":null}');
t('#809 the CLI checks GitHub: armed there holds, off there releases', [armedCli, cliGh('claim', '40', 'beef123', '--by', D).status], [11, 0]);

// A merged line carries the merger GitHub names, read from GitHub.
const mergedLine = (pr) => M.readLog(path).findLast((e) => e.pr === pr && e.event === 'merged');
writeFileSync(answer, '{"mergedBy":{"login":"bigbenjoman"}}');
cliGh('record', '41', 'beef123', '--by', D, '--event', 'merged');
t('DS-1030 AC4 a merged record names its merger, with the GitHub user GitHub reports', [mergedLine('41')?.by, mergedLine('41')?.merged_by], [D, 'bigbenjoman']);
writeFileSync(answer, '{"mergedBy":null}');
cliGh('record', '42', 'beef123', '--by', D, '--event', 'merged');
t('DS-1030 AC3 GitHub naming no merger records it unknown, not the merger given', [mergedLine('42')?.by, mergedLine('42')?.merged_by], ['unknown', null]);
writeFileSync(answer, '{"mergedBy":{"login":"someone-else"}}');
cliGh('record', '43', 'beef123', '--by', 'github someone-else', '--event', 'merged');
t('DS-1030 AC1 an outside merger given as --by keeps that name, with the GitHub user', [mergedLine('43')?.by, mergedLine('43')?.merged_by], ['github someone-else', 'someone-else']);
writeFileSync(answer, 'not json');
cliGh('record', '44', 'beef123', '--by', D, '--event', 'merged');
t('DS-1030 GitHub unread keeps the merger given, with no merged_by', [mergedLine('44')?.by, 'merged_by' in (mergedLine('44') ?? {})], [D, false]);
t('DS-1030 an outside merger is github <login>, or unknown', [M.outsideMerger('someone'), M.outsideMerger(null)], ['github someone', 'unknown']);
// recordOutside: a PR GitHub already shows merged is recorded as its outside merger's, at the head GitHub merged.
const outside = (pr, g, ticket = null) => M.recordOutside({ repo: R, pr, sha: 'beef123', ticket, read: () => g, path });
const o1 = outside('45', { merged: true, head: 'beef1234567', login: 'someone-else' }, 'DS-9');
t('DS-1030 AC1 outside: GitHub showing it merged records github <login> at its head',
  [o1?.line, mergedLine('45')?.by, mergedLine('45')?.merged_by, mergedLine('45')?.sha, mergedLine('45')?.ticket],
  ['already merged on GitHub by github someone-else', 'github someone-else', 'someone-else', 'beef1234567', 'DS-9']);
const o2 = outside('46', { merged: true, head: '0dd0dd0dd0d', login: null });
t('DS-1030 AC3 outside: a head other than the one checked is recorded and named, the merger unknown',
  [o2?.line, mergedLine('46')?.by, mergedLine('46')?.sha],
  ['already merged on GitHub by unknown at 0dd0dd0dd, not the head checked, beef123: something merged unchecked', 'unknown', '0dd0dd0dd0d']);
const o3 = outside('47', { merged: false, head: 'beef123', login: null });
const o4 = outside('48', null);
t('DS-1030 outside: open or unread on GitHub writes nothing',
  [o3, o4, M.readLog(path).filter((e) => ['47', '48'].includes(e.pr)).length], [null, null, 0]);
// ghMerged with `more`: the fields a merge's confirming read compares, under the env it is given.
let seenGh = null;
const runGh = (cmd, a, o) => { seenGh = { a: a.join(' '), env: o.env.X }; return { status: 0, stdout: JSON.stringify({ state: 'OPEN', headRefOid: 'beef123', mergedBy: null, isDraft: false, reviewDecision: '', statusCheckRollup: [{ name: 'tests' }], baseRefName: 'main' }) }; };
t('ghMerged more: reads draft, review, checks and base too, under the env given',
  [M.ghMerged(R, 49, { more: true, env: { X: '1' }, run: runGh }), seenGh],
  [{ merged: false, head: 'beef123', login: null, state: 'OPEN', draft: false, review: 'NONE', rollup: [{ name: 'tests' }], base: 'main' },
    { a: `pr view 49 --repo ${R} --json state,headRefOid,mergedBy,isDraft,reviewDecision,statusCheckRollup,baseRefName`, env: '1' }]);

// DS-835: the ticket on a record, and a PR's latest outcome.
M.record({ repo: R, pr: 50, sha: 'f0f0f0f', by: D, event: 'merged', ticket: 'DS-1', now: NOW, path });
t('DS-835 AC1 a record names the ticket it was given', M.readLog(path).filter((e) => e.pr === '50').map((e) => e.ticket), ['DS-1']);
const ev = [
  { repo: R, pr: '60', event: 'claim', by: S, sha: 'a1', at: '1' },
  { repo: R, pr: '60', event: 'armed', by: S, sha: 'a1', at: '2' },
  { repo: 'acme/other', pr: '60', event: 'merged', by: D, sha: 'z9', at: '3' },
  { repo: R, pr: '61', event: 'armed', by: S, sha: 'b1', at: '1' },
  { repo: R, pr: '61', event: 'disarmed', by: D, sha: 'b1', at: '2' },
  { repo: R, pr: '62', event: 'armed', by: S, sha: 'c1', at: '1' },
  { repo: R, pr: '62', event: 'merged', by: D, sha: 'c2', at: '2' },
  { repo: R, pr: '62', event: 'disarmed', by: D, sha: 'c2', at: '3' },
  { repo: R, pr: '63', event: 'claim', by: D, sha: 'd1', at: '1' },
  { repo: R, pr: '63', event: 'failed', by: D, sha: 'd1', at: '2' },
  { repo: R, pr: '65', event: 'armed', by: S, sha: 'e1', at: '1' },
  { repo: R, pr: '65', event: 'failed', by: S, sha: 'e1', at: '2' },
  { repo: R, pr: '66', event: 'armed', by: S, sha: 'f1', at: '1' },
  { repo: R, pr: '66', event: 'failed', by: D, sha: 'f1', at: '2' },
];
const pick = (pr, repo = R) => { const e = M.latest(ev, { repo, pr }); return e && [e.event, e.by, e.sha, e.at].join(' '); };
t('DS-835 AC3 an armed PR reads as armed, with who, head and time', pick(60), `armed ${S} a1 2`);
t('DS-835 AC3 another repo\'s line for the same number is not this PR', pick(60, 'acme/other'), `merged ${D} z9 3`);
t('DS-835 AC3 armed then disarmed reads as no outcome', pick(61), null);
t('DS-835 AC3 a merge outranks a later disarm', pick(62), `merged ${D} c2 2`);
t('DS-835 AC2 a claim then a failure is no merged entry', pick(63), null);
t('DS-835 AC4 a PR with no lines has none', pick(64), null);
t('DS-937 armed then a failure its armer records reads as no outcome', pick(65), null);
t('DS-937 another merger\'s failure leaves the arm standing', pick(66), `armed ${S} f1 1`);
t('DS-937 the repo matches whatever its case', pick(60, R.toUpperCase()), `armed ${S} a1 2`);
const l1 = cli('show', '--pr', '50', '--latest');
t('DS-835 AC3 CLI: show --latest prints the latest outcome as JSON', [l1.status, JSON.parse(l1.stdout).event, JSON.parse(l1.stdout).ticket], [0, 'merged', 'DS-1']);
const empty = spawnSync('node', [BIN, 'show', '--pr', '7', '--latest', '--repo', R], { encoding: 'utf8', env: { ...process.env, DESK_MERGE_LOG: join(T, 'none', 'merges.jsonl') } });
t('DS-835 AC4 CLI: with no log yet, show --latest prints nothing and exits 0', [empty.status, empty.stdout, empty.stderr], [0, '', '']);
t('DS-835 CLI: show --latest needs --pr', cli('show', '--latest').status, 11);
writeFileSync(answer, '{"mergedBy":{"login":"octocat"}}');
const c5 = cliGh('record', '51', 'cafe123', '--by', S, '--event', 'merged', '--ticket', 'DS-2');
t('DS-835 CLI: record --ticket writes the ticket', [c5.status, M.readLog(path).find((e) => e.pr === '51')?.ticket], [0, 'DS-2']);

const A = 'session DS-1-story', B = 'session DS-2-bug';
const armedClaim = M.claim({ repo: R, pr: 70, sha: 'abcdef1', by: A, now: NOW, path }).ok;
M.record({ repo: R, pr: 70, sha: 'abcdef1', by: A, event: 'armed', now: NOW + 1000, path });
t('DS-936 AC3 a session arming auto-merge claims, then records armed at its head', [armedClaim, M.readLog(path).filter((e) => e.pr === '70').map((e) => [e.event, e.sha, e.by].join(' '))], [true, [`claim abcdef1 ${A}`, `armed abcdef1 ${A}`]]);
const b = M.claim({ repo: R, pr: 70, sha: 'abcdef1', by: B, now: NOW + 3 * M.CLAIM_MS, armedNow: () => true, path });
t('DS-936 AC4 a second session reaching its merge step is refused, naming who armed it and at which head', [b.ok, b.why], [false, `${R}#70 is already armed by ${A} (2026-11-20T10:00:01.000Z, at abcdef1): not merging`]);
t('DS-936 AC4 and nothing is written for the refused session', M.readLog(path).filter((e) => e.pr === '70' && e.by === B).length, 0);
const bu = M.claim({ repo: R, pr: 70, sha: 'abcdef1', by: B, now: NOW + 3 * M.CLAIM_MS, armedNow: unread, path });
t('DS-936 AC4 with GitHub unreadable, the refusal still names who armed it and at which head', [bu.ok, bu.why], [false, `${R}#70 has auto-merge armed by ${A} in the merge log (2026-11-20T10:00:01.000Z, at abcdef1), and GitHub could not be read to check it is still on: not merging`]);
cli('record', '71', 'abcdef1', '--by', A, '--event', 'armed');
writeFileSync(answer, '{"autoMergeRequest":{"enabledAt":"x"}}');
const ca = cliGh('claim', '71', 'abcdef1', '--by', B);
t('DS-936 AC4 CLI: a session claiming a PR another session armed exits 11, naming it and the head', [ca.status, ca.stderr.trim().startsWith(`merge-log: ${R}#71 is already armed by ${A} (`), ca.stderr.includes('at abcdef1)')], [11, true, true]);
const cu = cli('claim', '72', 'abcdef1');
t('DS-936 AC4 CLI: a usage refusal exits 11 and names no other merger', [cu.status, /already|armed by/.test(cu.stderr)], [11, false]);

console.log(fails ? `${fails} FAILED` : 'all merge log checks passed');
process.exit(fails ? 1 : 0);
