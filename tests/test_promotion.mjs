// suite: promotion window (one question a day at the last check-in, staging-check page, go, production-broken)
// layer: L1
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkin, promote, DEFAULT_TIMES } from '../desk/bin/digest.mjs';
import { promotionRef, promotionFor, rangeCommits, personSteps, urgentPromotion, promotionSlot, recordOffered,
  standingPromotion, standingText, standingOn, readPromotionState, goPromote, recordGo, promoteApproved, promotionCommand, promotedAlready, clearRefused } from '../desk/bin/promotion.mjs';
import { keptIn } from '../desk/bin/pass/pr-changes.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const at = (d, hm) => new Date(`${d}T${hm}:00`);

const FROM = 'a'.repeat(40);
const TO = 'b'.repeat(40);
const body = (testing) => `<!-- desk-pr: body -->\nWhat it does.\n\n### Changes\n- a\n\n### Testing\n${testing}\n<!-- desk-pr: end -->`;
const PRS = {
  11: { number: 11, title: 'feat: export button', url: 'https://github.com/acme/a/pull/11', body: body('- unit specs pass\n- [ ] Open /settings on staging and export a CSV\n- [x] already checked') },
  12: { number: 12, title: 'chore: bump deps', url: 'https://github.com/acme/a/pull/12', body: body('- CI green') },
  13: { number: 13, title: 'fix: checkout 500', url: 'https://github.com/acme/a/pull/13', body: '<!-- desk-pr: body -->\nPRODUCTION BROKEN: checkout returns 500.\n\n### Testing\n- [ ] Buy one item on staging' },
};
// A fake git and gh: the range holds a merge commit and a squash, oldest last as git prints them.
const fakeExec = ({ log = `${'c'.repeat(40)}\tfix: tidy (#12)\n${'d'.repeat(40)}\tMerge pull request #11 from acme/feat`, prs = PRS, calls = [] } = {}) => (cmd, args) => {
  calls.push(`${cmd} ${args.join(' ')}`);
  if (cmd === 'git') {
    const sub = args[2];
    if (sub === 'fetch') return '';
    if (sub === 'rev-parse') return args.at(-1).startsWith('origin/production') ? FROM : TO;
    if (sub === 'log') return log;
  }
  if (cmd === 'gh') return JSON.stringify(prs[Number(args[2])]);
  throw new Error(`unexpected ${cmd}`);
};
const ghDown = (base) => (cmd, args) => { if (cmd === 'gh') throw new Error('gh: HTTP 502'); return base(cmd, args); };
const inputs = (extra = {}) => ({ slug: 'acme__a', root: '/repo', ghRepo: 'acme/a', def: 'main', ref: 'origin/production', staging: ['web: https://staging.acme.test'], ...extra });

t('a merge commit and a squash both read, oldest first', rangeCommits(`x\tfix: y (#12)\nz\tMerge pull request #11 from a/b`).prs.join(','), '11,12');
t('a commit naming no PR (a rebase merge) is kept, not dropped', rangeCommits(`r\tfix: rebased`).loose[0]?.subject, 'fix: rebased');
t('a ## Testing heading reads as well as ###', personSteps('## Testing\n- [ ] look at it').join(''), 'look at it');
t('an origin branch that is not a production branch is refused', /is not a production branch/.test(promotionRef('origin/main').why), true);
t('a production branch is a ref', promotionRef('origin/production').ref, 'origin/production');
t('only unchecked Testing items are steps', personSteps(PRS[11].body).join('|'), 'Open /settings on staging and export a CSV');
t('a body with no Testing section has no steps', personSteps('### Changes\n- [ ] not testing').length, 0);
t('the promotion slot is the day\'s last', `${promotionSlot(DEFAULT_TIMES, '2026-10-22T08:00')} ${promotionSlot(DEFAULT_TIMES, '2026-10-22T17:00')}`, 'false true');

// AC2 and AC3: the page.
const p = promotionFor({ ...inputs(), exec: fakeExec() });
t('AC2 the range runs from the Promotion ref to the default branch', `${p.range.from} ${p.range.to}`, `${FROM} ${TO}`);
t('AC2 each PR is listed with its title and link', p.page.includes('[#11 feat: export button](https://github.com/acme/a/pull/11)'), true);
t('AC2 the steps its Testing leaves to a person are listed', p.page.includes('- [ ] Open /settings on staging and export a CSV'), true);
t('AC2 the page names the staging URL', p.page.includes('`web: https://staging.acme.test`'), true);
t('AC3 a PR with no steps is under Nothing to look at', /## Nothing to look at[\s\S]*#12 chore: bump deps/.test(p.page), true);
t('AC3 and not under To look at', /## To look at[\s\S]*#12[\s\S]*## Nothing/.test(p.page), false);
const down = promotionFor({ ...inputs(), exec: ghDown(fakeExec()) });
t('a PR whose body could not be read is under Not read, never Nothing to look at', `${down.page.includes('## Not read')} ${down.page.includes('## Nothing to look at')}`, 'true false');
t('commits with no PR are listed, not read as nothing merged', promotionFor({ ...inputs(), exec: fakeExec({ log: `${'f'.repeat(40)}\tfix: rebased` }) }).page?.includes('## Commits with no PR'), true);

// AC5: no ref.
t('AC5 a none row asks nothing and says why', promotionRef('none').why, 'config §4 "Promotion ref" is none');
t('AC5 an unset row asks nothing and says why', promotionFor({ ...inputs({ ref: null }), exec: fakeExec() }).why, 'config §4 "Promotion ref" is unset');
t('AC4 nothing merged since the ref is empty', promotionFor({ ...inputs(), exec: fakeExec({ log: '' }) }).empty, true);

// The digest: two repos, one with a range, one with no Promotion ref, one with nothing merged.
const root = scratch('desk-promotion-');
// A promotion holds the prod lease (promotion.mjs prodHold): this suite's own lease store.
process.env.DESK_LEASE_DIR = join(root, 'leases');
// And its own config root: a repo's rows (Promotion: standing item, standing-prod-deploy) are read by
// slug, never from whatever this machine's config holds for acme__a.
process.env.DESK_CONFIG_ROOT = join(root, 'config-root');
const repo = (slug) => {
  const state = join(root, 'state', slug);
  mkdirSync(state, { recursive: true });
  const queue = join(root, 'q', slug, 'queue.json');
  mkdirSync(dirname(queue), { recursive: true });
  writeFileSync(queue, JSON.stringify({ batch: 'b', tickets: {} }));
  return { slug, state, queue };
};
const A = repo('acme__a');
const B = repo('acme__b');
const C = repo('acme__c');
const list = [A, B, C];
const dir = join(root, 'digest');
const promoteFake = (r) => (r.slug === 'acme__a' ? promotionFor({ ...inputs(), exec: fakeExec() })
  : r.slug === 'acme__b' ? promotionFor({ ...inputs({ slug: 'acme__b', ref: 'none' }), exec: fakeExec() })
    : promotionFor({ ...inputs({ slug: 'acme__c' }), exec: fakeExec({ log: '' }) }));

const morning = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-22', '08:01'), dir, list, bin: BIN, self: 'acme__a', promote: promoteFake });
t('AC1 the 08:00 check-in asks no promotion question', `${morning.promotions} ${readFileSync(morning.page, 'utf8').includes('Promote')}`, '0 false');
const evening = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-22', '17:01'), dir, list, bin: BIN, self: 'acme__a', promote: promoteFake });
const page = readFileSync(evening.page, 'utf8');
t('AC1 the 17:00 check-in holds one promotion question', page.match(/- \[ \] Promote /g)?.length, 1);
t('AC1 it covers every PR merged since the ref', page.includes(`Promote \`${FROM.slice(0, 12)}..${TO.slice(0, 12)}\` (2 change(s)`), true);
t('AC1 the push counts it', /1 promotion question\(s\)/.test(evening.push?.text), true);
t('AC2 the page links its staging-check page', existsSync(join(dir, '2026-10-22T1700-acme__a-staging.md')), true);
t('AC5 a repo with Promotion ref none is told why', page.includes('No promotion question for acme__b: config §4 "Promotion ref" is none.'), true);
t('AC5 and gets no question', page.includes('## acme__b'), false);
t('AC4 a repo with nothing merged gets no question', page.includes('## acme__c'), false);
t('AC4 and no staging page', readdirSync(dir).some((f) => f.includes('acme__c')), false);

// AC6: go.
const range = `${FROM.slice(0, 12)}..${TO.slice(0, 12)}`;
t('anything but go is refused', promote({ slug: 'acme__a', range, text: 'maybe', dir, list, by: 'Ben' }).ok, false);
const go = promote({ slug: 'acme__a', range, text: 'go', dir, list, by: 'Ben', now: at('2026-10-22', '17:30') });
t('AC6 go is recorded', go.ok, true);
const notes = readFileSync(join(A.state, 'batch-notes.md'), 'utf8');
t('AC6 the batch notes record the full approved range', notes.includes(`approved promoting acme__a \`${FROM}..${TO}\` to production`), true);
t('AC6 and leave promoting to the repo\'s own steps', notes.includes("Run this repo's own promotion steps"), true);
t('AC6 the page marks it', /- \[x\] Promote .* go from Ben/.test(readFileSync(evening.page, 'utf8')), true);

// AC7: a production-broken fix merged between check-ins.
const U = repo('acme__u');
const brokenLog = `${'e'.repeat(40)}\tfix: checkout 500 (#13)\n${'d'.repeat(40)}\tMerge pull request #11 from acme/feat`;
const urgent = (merged, exec, now) => urgentPromotion({ inputs: inputs({ slug: 'acme__u' }), state: U.state, dir, merged, exec, now });
t('AC7 a fix whose body could not be read is not pushed yet', urgent([13], ghDown(fakeExec({ log: brokenLog }))), null);
const calls = [];
const u = urgent([13], fakeExec({ log: brokenLog, calls }), at('2026-10-22', '11:00'));
t('AC7 it is read again on the next pass and pushed at once', /acme__u: production-broken fix #13 merged; promote .* \(2 change\(s\)\) now\?/.test(u?.push.text), true);
t('AC7 its page is written', existsSync(u.page), true);
t('AC7 it is pushed once, then carried under the same key for a failed notification', urgent([13, 14], fakeExec({ log: brokenLog }))?.push.key, u.push.key);
const before = calls.length;
urgent([13], fakeExec({ log: brokenLog, calls }));
t('a pass with no newly merged PR reads nothing', calls.length, before);
recordOffered(U.state, { from: FROM, to: TO });
t('AC7 the evening question ends the carried push', urgent([13], fakeExec({ log: brokenLog })), null);
t('an ordinary merge is not pushed', urgentPromotion({ inputs: inputs({ slug: 'acme__v' }), state: repo('acme__v').state, dir, merged: [11], exec: fakeExec() }), null);

// DS-1915 AC1: a pass answers a range's PRs from what an earlier pass read of them, until one changes.
{
  const W = repo('acme__w');
  const cache = join(root, 'cache');
  const updated = { 11: '2026-10-20T08:00:00Z', 13: '2026-10-20T08:00:00Z' };
  // The newest-updated PRs as GitHub gives them to the change read.
  const changes = () => ({ status: 0, stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(Object.entries(updated).map(([n, at]) => ({ number: Number(n), state: 'closed', merged_at: at, updated_at: at, head: { ref: `b${n}` } })))}` });
  const seen = [];
  const views = () => seen.splice(0).filter((c) => c.startsWith('gh pr view')).map((c) => c.split(' ')[3]).join(',');
  // Each call is a pass of its own: a fresh reader on the same files.
  const inPass = (merged, prs = PRS) => urgentPromotion({ inputs: inputs({ slug: 'acme__w' }), state: W.state, dir, merged, exec: fakeExec({ log: brokenLog, prs, calls: seen }),
    kept: (r, args, read) => keptIn(cache, r, { run: changes }).through(args, read, { proven: true }) });
  const quiet = { ...PRS, 13: { ...PRS[13], body: body('- CI green') } };
  inPass([11], quiet);
  t('DS-1915 the first pass to see a merge reads each PR of the range', views(), '11,13');
  inPass([11, 13], quiet);
  t('DS-1915 AC1 a later pass that sees another merge reads none that has not changed', views(), '');
  updated[13] = new Date().toISOString();
  const told = inPass([11, 13, 14]);
  t('DS-1915 one edited since is read again, and its production-broken line is still found', `${views()} ${/fix #13 merged/.test(told?.push.text)}`, '13 true');
}

// DS-1164: the standing item. A fake git and gh: main at `to`, its checks and status as given.
const NEWER = 'e'.repeat(40);
const RANGE_LOG = `${'c'.repeat(40)}\tfix: tidy (#12)\n${'d'.repeat(40)}\tMerge pull request #11 from acme/feat`;
const standExec = ({ to = TO, checks = 'tests\tcompleted\tsuccess\nlint\tcompleted\tskipped', status = { state: 'pending', total_count: 0 }, onMain = true, calls = [] } = {}) => (cmd, args) => {
  calls.push(`${cmd} ${args.join(' ')}`);
  if (cmd === 'git') {
    const sub = args[2];
    if (sub === 'fetch') return '';
    if (sub === 'rev-parse') return args.at(-1).startsWith('origin/production') ? FROM : to;
    if (sub === 'log') return args.includes('--format=%cI') ? '2026-12-01T10:00:00Z\n2026-11-30T08:00:00Z' : RANGE_LOG;
    if (sub === 'merge-base') { if (!onMain) throw Object.assign(new Error('exit 1'), { stderr: '' }); return ''; }
  }
  if (cmd === 'gh' && args[0] === 'api') return args[1] === '--paginate' ? checks : JSON.stringify(status);
  throw new Error(`unexpected ${cmd} ${args.join(' ')}`);
};
const S = repo('acme__s');
const sInputs = inputs({ slug: 'acme__s' });
const stand = (o = {}) => standingPromotion({ inputs: sInputs, state: S.state, now: new Date('2026-12-01T12:00:00Z'), exec: standExec(o) });
const ran = [];
const shell = (cmd, cwd) => { ran.push(`${cwd} ${cmd}`); return 'deployed\n'; };
const CMD = './scripts/promote.sh {sha} {target}';

const s1 = stand();
t('DS-1164 AC1 main ahead and green: one standing item for the main SHA', s1.standing?.sha, TO);
t('DS-1164 AC1 it reads Promote: N PRs, oldest X h, with the main SHA', standingText(s1.standing, 'main', Date.parse('2026-12-01T12:00:00Z')), `Promote: 2 PRs, oldest 28 h, main ${TO.slice(0, 12)} to origin/production`);
t('DS-1164 AC1 it is kept for needs-you', readPromotionState(S.state).standing?.sha, TO);
t('DS-1164 AC7 main red: no item', stand({ checks: 'tests\tcompleted\tfailure' }).standing, null);
t('DS-1164 AC7 and the pass line says why', /not green: "tests" failure on b{12}/.test(stand({ checks: 'tests\tcompleted\tfailure' }).line), true);
t('DS-1164 AC7 a check still running raises no item', stand({ checks: 'tests\tin_progress\t' }).standing, null);
t('DS-1164 AC7 a failing commit status raises no item', stand({ status: { state: 'failure', total_count: 2 } }).standing, null);
t('DS-1164 AC7 no check at all is not green', stand({ checks: '' }).standing, null);
t('nothing merged since the ref: no item', standingPromotion({ inputs: sInputs, state: S.state, exec: (c, a) => (a[2] === 'log' ? '' : standExec()(c, a)) }).standing, null);
t('the row reads on only at on', `${standingOn('on')} ${standingOn('`on`')} ${standingOn('off')} ${standingOn(null)}`, 'true true false false');

stand();
const g1 = goPromote({ inputs: sInputs, state: S.state, sha: TO, cmd: CMD, by: 'Ben', now: new Date('2026-12-01T12:05:00Z'), exec: standExec(), shell });
t('DS-1164 AC2 a go is recorded and promoted', g1.ok, true);
const a1 = readPromotionState(S.state).approvals?.[0] ?? {};
t('DS-1164 AC2 it stores the repo, the SHA, the target, who and when', JSON.stringify([a1.repo, a1.sha, a1.target, a1.by, a1.at]), JSON.stringify(['acme__s', TO, 'origin/production', 'Ben', '2026-12-01T12:05:00.000Z']));
t('DS-1164 AC3 the Promotion command runs for exactly that SHA and target', ran.at(-1), `/repo ./scripts/promote.sh ${TO} origin/production`);
t('DS-1164 AC3 a command quoting its placeholders gets the values as they are', promotionCommand('./p.sh "{sha}" "{target}"', { sha: TO, target: 'origin/production' }).cmd, `./p.sh "${TO}" "origin/production"`);
t('a target a shell could read as syntax is refused', /holds a character a command could read as shell syntax/.test(promotionCommand(CMD, { sha: TO, target: "x'; rm -r y" }).why), true);
t('DS-1164 AC6 a go whose shown target is no longer the Promotion ref records nothing', `${goPromote({ inputs: sInputs, state: S.state, sha: TO, target: 'origin/release', cmd: CMD, by: 'Ben', exec: standExec(), shell }).ok} ${readPromotionState(S.state).approvals.length}`, 'false 1');
t('DS-1164 AC3 a command naming no {sha} takes it last', promotionCommand('deploy: ./go.sh', { sha: TO, target: 'origin/production' }).cmd, `./go.sh ${TO}`);
t('DS-1164 AC3 and runs in the directory it names', promotionCommand('deploy: ./go.sh', { sha: TO, target: 'origin/production' }).dir, 'deploy');
t('an unset command refuses', promotionCommand(null, { sha: TO, target: 'x' }).why, 'config §4 "Promotion command" is unset');
t('DS-1164 AC2 the promoted SHA leaves the standing item answered', promotedAlready(readPromotionState(S.state), { sha: TO, target: 'origin/production' }), true);
t('a go is used once', promoteApproved({ inputs: sInputs, state: S.state, target: 'origin/production', cmd: CMD, exec: standExec(), shell }).ok, false);

// DS-1158 AC6: an approved promotion runs only holding the prod lease, released after; a lease it cannot
// take runs nothing and keeps the go for another try.
const SL = repo('acme__sl');
const slIn = inputs({ slug: 'acme__sl' });
const leaseLog = [];
const holding = { ok: true, release: () => leaseLog.push('released') };
const gl = goPromote({ inputs: slIn, state: SL.state, sha: TO, cmd: CMD, by: 'Ben', exec: standExec(),
  shell: (c, d) => { leaseLog.push('ran'); return shell(c, d); }, prod: (a) => { leaseLog.push(`took ${a.repo}`); return holding; } });
t('DS-1158 AC6 the promotion runs holding the prod lease, and releases it after', `${gl.ok} ${leaseLog.join(',')}`, 'true took acme/a,ran,released');
const SL2 = repo('acme__sl2');
const sl2In = inputs({ slug: 'acme__sl2' });
let ranHeld = false;
const gh2 = goPromote({ inputs: sl2In, state: SL2.state, sha: TO, cmd: CMD, by: 'Ben', exec: standExec(),
  shell: () => { ranHeld = true; return 'ok'; }, prod: () => ({ ok: false, why: 'the prod lease is held by another promotion' }) });
const kept = readPromotionState(SL2.state).approvals?.[0] ?? {};
// The row read is the promoted repo's own, whatever the session's config says.
const prodRow = (slug, v) => { mkdirSync(join(root, 'config-root', 'repos', slug), { recursive: true });
  writeFileSync(join(root, 'config-root', 'repos', slug, 'config.md'), `## 3. Permissions\n\n| Key | Action | Recommended | Your setting |\n|---|---|---|---|\n| \`standing-prod-deploy\` | Deploy | \`ask\` | \`${v}\` |\n`); };
prodRow('acme__pno', 'no'); prodRow('acme__pask', 'ask');
const PH = await import('../desk/bin/promotion.mjs');
const noHold = PH.prodHold({ slug: 'acme__pno', repo: 'acme/pno', by: 'Ben' });
const askHold = PH.prodHold({ slug: 'acme__pask', repo: 'acme/pask', by: 'Ben' });
askHold.release?.();
t('DS-1158 AC6 the promoted repo\'s standing-prod-deploy decides: no refuses, ask takes the lease', `${noHold.ok} ${askHold.ok}`, 'false true');
t('DS-1158 AC6 with the prod lease held elsewhere nothing runs, and the go is kept unclaimed', `${gh2.ok} ${ranHeld} ${kept.started_at ?? 'unclaimed'} ${kept.promoted_at ?? 'unpromoted'}`, 'false false unclaimed unpromoted');

// AC4: main moved on after the go, before the promotion ran.
const S4 = repo('acme__s4');
const s4In = inputs({ slug: 'acme__s4' });
recordGo({ slug: 'acme__s4', state: S4.state, sha: TO, target: 'origin/production', by: 'Ben' });
const p4 = promoteApproved({ inputs: s4In, state: S4.state, target: 'origin/production', cmd: CMD, exec: standExec({ to: NEWER }), shell });
t('DS-1164 AC4 main moved after the go: the approved SHA is still the one promoted', `${p4.ok} ${p4.sha === TO} ${ran.at(-1).includes(TO)} ${ran.at(-1).includes(NEWER)}`, 'true true true false');
const n4 = standingPromotion({ inputs: s4In, state: S4.state, exec: standExec({ to: NEWER }) }).standing;
t('DS-1164 AC4 the newer commits get a new item', `${n4?.sha === NEWER} ${promotedAlready(readPromotionState(S4.state), n4)}`, 'true false');

// AC5: the approved SHA left main, or went red.
const S5 = repo('acme__s5');
const s5In = inputs({ slug: 'acme__s5' });
const before5 = ran.length;
recordGo({ slug: 'acme__s5', state: S5.state, sha: TO, target: 'origin/production', by: 'Ben' });
const p5 = promoteApproved({ inputs: s5In, state: S5.state, target: 'origin/production', cmd: CMD, exec: standExec({ onMain: false }), shell });
t('DS-1164 AC5 a SHA no longer on main is refused', `${p5.ok} ${p5.why}`, `false ${TO.slice(0, 12)} is no longer on origin/main`);
t('DS-1164 AC5 the refusal is kept for one item to say why', readPromotionState(S5.state).refused?.why, `${TO.slice(0, 12)} is no longer on origin/main`);
recordGo({ slug: 'acme__s5', state: S5.state, sha: TO, target: 'origin/production', by: 'Ben' });
t('a new go clears the refusal', readPromotionState(S5.state).refused, null);
const p5b = promoteApproved({ inputs: s5In, state: S5.state, target: 'origin/production', cmd: CMD, exec: standExec({ checks: 'tests\tcompleted\tfailure' }), shell });
t('DS-1164 AC5 a SHA no longer green is refused', /is no longer green: "tests" failure/.test(p5b.why), true);
t('DS-1164 AC5 and nothing ran', ran.length, before5);
clearRefused(S5.state);
t('done clears it', readPromotionState(S5.state).refused, null);

// AC6: a go for another target.
const S6 = repo('acme__s6');
recordGo({ slug: 'acme__s6', state: S6.state, sha: TO, target: 'origin/release', by: 'Ben' });
const p6 = promoteApproved({ inputs: inputs({ slug: 'acme__s6' }), state: S6.state, target: 'origin/production', cmd: CMD, exec: standExec(), shell });
t('DS-1164 AC6 a go recorded for another target is not used', `${p6.ok} ${p6.why}`, 'false no unused go is recorded for acme__s6 to origin/production');
t('a short SHA is never a go', recordGo({ slug: 'acme__s6', state: S6.state, sha: 'abc1234', target: 'origin/production', by: 'Ben' }).ok, false);

// A go is claimed before its command runs, so a second answer meanwhile does not run it again.
const S7 = repo('acme__s7');
const s7In = inputs({ slug: 'acme__s7' });
recordGo({ slug: 'acme__s7', state: S7.state, sha: TO, target: 'origin/production', by: 'Ben' });
let inner = null;
const p7 = promoteApproved({ inputs: s7In, state: S7.state, target: 'origin/production', cmd: CMD, exec: standExec(),
  shell: () => { inner = promoteApproved({ inputs: s7In, state: S7.state, target: 'origin/production', cmd: CMD, exec: standExec(), shell }); return 'ok'; } });
t('a go being run is not run again by a second answer', `${p7.ok} ${inner?.ok}`, 'true false');

// Two gos for one SHA and target: a second answer on the same item while the first runs records its go,
// drops it, and runs nothing; so does one after the SHA was promoted. A claim older than the command's
// timeout no longer holds the SHA.
const S8 = repo('acme__s8');
const s8In = inputs({ slug: 'acme__s8' });
const before8 = ran.length;
let second = null;
const p8 = goPromote({ inputs: s8In, state: S8.state, sha: TO, cmd: CMD, by: 'Ben', exec: standExec(),
  shell: (c, d) => { second = goPromote({ inputs: s8In, state: S8.state, sha: TO, cmd: CMD, by: 'Bea', exec: standExec(), shell }); return shell(c, d); } });
t('a second go for a SHA being promoted runs nothing', `${p8.ok} ${second?.ok} ${ran.length - before8}`, 'true false 1');
t('and says who is promoting it', /is already being promoted to origin\/production on Ben's go/.test(second?.line), true);
t('and its go is kept, dropped', JSON.stringify(readPromotionState(S8.state).approvals.map((a) => [a.by, !!a.promoted_at, !!a.dropped_at])), JSON.stringify([['Ben', true, false], ['Bea', false, true]]));
const p8b = goPromote({ inputs: s8In, state: S8.state, sha: TO, cmd: CMD, by: 'Bea', exec: standExec(), shell });
t('a go for a SHA already promoted runs nothing', `${p8b.ok} ${/was already promoted/.test(p8b.line)} ${ran.length - before8}`, 'false true 1');
const S9 = repo('acme__s9');
const s9In = inputs({ slug: 'acme__s9' });
let late9 = null;
// The claim's timeout is the subject here: a run that died has left its prod lease to lapse with its
// process, so neither go waits on a lease this one live test process still holds (DS-1158 AC6 covers the lease).
const lapsed = () => ({ ok: true, release: () => {} });
goPromote({ inputs: s9In, state: S9.state, sha: TO, cmd: CMD, by: 'Ben', now: new Date('2026-12-01T10:00:00Z'), exec: standExec(), prod: lapsed,
  shell: () => { late9 = goPromote({ inputs: s9In, state: S9.state, sha: TO, cmd: CMD, by: 'Bea', now: new Date('2026-12-01T10:40:00Z'), exec: standExec(), shell, prod: lapsed }); return 'ok'; } });
t('a claim left by a run that died holds the SHA only until the command times out', late9?.ok, true);

// The claim is taken after the checks, just before the command: a second go arriving while the first is
// still fetching runs, and the first, finding it running at its claim, is dropped. One command runs.
const S10 = repo('acme__s10');
const s10In = inputs({ slug: 'acme__s10' });
const before10 = ran.length;
let during = null;
const ex10 = standExec();
const p10 = goPromote({ inputs: s10In, state: S10.state, sha: TO, cmd: CMD, by: 'Ben', shell,
  exec: (c, a) => { if (a.includes('fetch') && !during) { during = goPromote({ inputs: s10In, state: S10.state, sha: TO, cmd: CMD, by: 'Bea', exec: ex10, shell }); } return ex10(c, a); } });
t('a second go during the first one’s checks: exactly one command runs', `${during?.ok} ${p10.ok} ${/was already promoted to origin\/production on Bea's go/.test(p10.line)} ${ran.length - before10}`, 'true false true 1');

// Two gos one person gives for one SHA in the same millisecond are still two gos: the second finds the
// first promoted, rather than finding no unused go because it matched the first one's record.
const S11 = repo('acme__s11');
const s11In = inputs({ slug: 'acme__s11' });
const same = new Date('2026-12-01T11:00:00Z');
const before11 = ran.length;
goPromote({ inputs: s11In, state: S11.state, sha: TO, cmd: CMD, by: 'Bea', now: same, exec: standExec(), shell });
const p11 = goPromote({ inputs: s11In, state: S11.state, sha: TO, cmd: CMD, by: 'Bea', now: same, exec: standExec(), shell });
t('a second go in the same millisecond finds the SHA promoted and runs nothing', `${p11.ok} ${/was already promoted/.test(p11.line)} ${ran.length - before11}`, 'false true 1');

// With the standing item on, the day's last check-in asks no promotion question for that repo.
const late = await checkin({ times: DEFAULT_TIMES, now: at('2026-10-23', '17:01'), dir, list, bin: BIN, self: 'acme__a', promote: promoteFake, standingFor: (r) => r.slug === 'acme__a' });
t('DS-1164 with the standing item on, the window asks nothing', readFileSync(late.page, 'utf8').includes('- [ ] Promote '), false);

process.exit(fails ? 1 : 0);
