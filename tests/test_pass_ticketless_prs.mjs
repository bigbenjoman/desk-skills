// suite: pass phase: ticketless PRs (the open PRs a desk session opened that no ticket owns)
// layer: L1
import { decideTicketless, ticketlessPrs, ownerOf, repoOwners, waitingOn, DESK_PR_FENCE } from '../desk/bin/pass/ticketless-prs.mjs';
import { checksState, holdAt, housekeepingChecks, withHousekeeping } from '../desk/bin/pass/housekeeping-checks.mjs';
import { housekeepingKind } from '../desk/bin/housekeeping.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const BODY = `${DESK_PR_FENCE}\nWhat it does.\n<!-- desk-pr: end -->`;
const pr = (number, o = {}) => ({ number, title: `fix: change ${number}`, headRefName: `fix/change-${number}`, baseRefName: 'main', body: BODY,
  createdAt: '2026-11-20T10:00:00Z', author: { login: 'deskbot' }, ...o });
// One ticketless desk-opened PR, one a person opened under another handle, one under desk's handle with no
// fence (a person's own PR), and one for each way a ticket owns a PR: its title, its branch, its PR number.
const PRS = [
  pr(10),
  pr(11, { author: { login: 'someone' } }),
  pr(12, { body: 'Bumps a dependency.' }),
  pr(13, { title: 'fix(DS-5): the queue reads', headRefName: 'fix/queue-reads' }),
  pr(14, { headRefName: 'feat/recorded-branch' }),
  pr(15),
];
const TICKETS = [{ key: 'DS-5', state: 'running' }, { key: 'DS-6', branch: 'feat/recorded-branch' }, { key: 'DS-7', result: { pr: 15 } }];
const snap = (o = {}) => ({ prs: PRS, tickets: TICKETS, handle: 'DeskBot', base: 'main', recorded: null, dry: false, ...o });

t('DS-836 AC1 the PRs under desk\'s handle no ticket owns are the ones listed', j(ticketlessPrs(snap()).map((p) => p.pr)), '[10,12]');
t('DS-836 AC1 it is recorded with its title, branch and opening time', j(ticketlessPrs(snap())[0]),
  j({ pr: 10, title: 'fix: change 10', branch: 'fix/change-10', since: '2026-11-20T10:00:00Z' }));
t('DS-836 AC3 a PR a person opened under another handle is not listed', ticketlessPrs(snap({ prs: [PRS[1]] })).length, 0);
t('DS-1121 AC2 a PR under desk\'s handle without desk\'s body fence is listed only, marked fence false', j(ticketlessPrs(snap({ prs: [PRS[2]] }))),
  j([{ pr: 12, title: 'fix: change 12', branch: 'fix/change-12', since: '2026-11-20T10:00:00Z', fence: false }]));
t('DS-836 AC4 a PR whose title names a queued ticket is owned', ownerOf(PRS[3], TICKETS), 'DS-5');
t('DS-836 AC4 a PR on a ticket\'s recorded branch is owned', ownerOf(PRS[4], TICKETS), 'DS-6');
t('DS-836 AC4 a ticket\'s recorded PR is owned', ownerOf(PRS[5], TICKETS), 'DS-7');
t('a PR from a batch\'s base, its promotion or epic PR, is that batch\'s and not listed', ticketlessPrs(snap({ prs: [pr(10, { headRefName: 'feat/x' })], heads: ['feat/x'] })).length, 0);
t('a PR into another branch than the batch\'s base is not listed', ticketlessPrs(snap({ prs: [pr(10, { baseRefName: 'feat/x' })] })).length, 0);

// DS-1235: the reviewers a PR waits on, from gh's pending review requests (GitHub drops one once answered).
{
  const asked = (rr) => pr(20, { body: 'Bumps a dependency.', reviewRequests: rr });
  t('DS-1235 AC1 a PR with a review requested from someone else is recorded waiting on them', j(ticketlessPrs(snap({ prs: [asked([{ __typename: 'User', login: 'mousedown' }])] }))[0]),
    j({ pr: 20, title: 'fix: change 20', branch: 'fix/change-20', since: '2026-11-20T10:00:00Z', fence: false, waiting_on: ['mousedown'] }));
  t('DS-1235 AC1 a team is named by its slug, a bot by its login', j(waitingOn({ reviewRequests: [{ __typename: 'Team', name: 'Web Core', slug: 'acme/web-core' }, { __typename: 'Bot', login: 'copilot' }] }, 'deskbot')),
    '["acme/web-core","copilot"]');
  t('DS-1235 AC1 a request gh lists with no name still waits on someone', j(waitingOn({ reviewRequests: [{ __typename: 'Mannequin' }] }, 'deskbot')), '["a reviewer"]');
  t('DS-1235 AC1 a request to the person themself is theirs, not a wait', j(waitingOn({ reviewRequests: [{ login: 'DESKBOT' }] }, 'deskbot')), '[]');
  t('DS-1235 AC3 with the review answered (no request pending) it records no waiting_on', 'waiting_on' in ticketlessPrs(snap({ prs: [asked([])] }))[0], false);
  t('DS-1235 AC3 gh listing no reviewRequests at all records none either', 'waiting_on' in ticketlessPrs(snap({ prs: [asked(undefined)] }))[0], false);
  const before = ticketlessPrs(snap({ prs: [asked([{ login: 'mousedown' }])] }));
  t('DS-1235 review requests gh could not read: the PR keeps the wait recorded for it', j(ticketlessPrs(snap({ prs: [asked(undefined)], reviewsUnread: true, recorded: before }))[0].waiting_on), '["mousedown"]');
  t('DS-1235 review requests unread and none recorded: nothing is made up', 'waiting_on' in ticketlessPrs(snap({ prs: [asked(undefined)], reviewsUnread: true }))[0], false);
  t('DS-1235 AC3 the review answered, the next pass rewrites the record without it, and says nothing new', j(decideTicketless(snap({ prs: [asked([])], recorded: before }))),
    j([{ type: 'set-batch', fields: [`ticketless_prs=${j(ticketlessPrs(snap({ prs: [asked([])] })))}`] }]));
}

// The decision: the record written when it changes, and a report line only for a PR listed for the first time.
{
  const first = decideTicketless(snap());
  t('DS-836 AC1 the first pass records them and says so once each', j(first.map((a) => a.type)), '["set-batch","out","out"]');
  t('DS-836 AC1 the record is the list, as JSON', first[0].fields[0], `ticketless_prs=${j(ticketlessPrs(snap()))}`);
  t('DS-1121 AC1 the report line names the fenced PR and that the merge driver merges it', first[1].line,
    "PR #10 (fix/change-10) into main was opened by a desk session and no ticket owns it: desk adopts it, and the merge driver merges it once green and clean-reviewed at its head under config §3's own grant (needs-you lists it only where that merge is the person's)");
  t('DS-1460 AC2 the report line names the unfenced PR and that desk adopts it too', first[2].line,
    "PR #12 (fix/change-12) into main is under the handle with no desk fence and no ticket owns it: desk adopts it, and the merge driver merges it once green and clean-reviewed at its head under config §3's own grant (needs-you lists it only where that merge is the person's)");
  t('DS-836 AC5 a second pass with the same PR writes nothing and says nothing', j(decideTicketless(snap({ recorded: ticketlessPrs(snap()) }))), '[]');
  t('DS-836 AC2 once the PR is merged or closed, the next pass drops the record', j(decideTicketless(snap({ prs: [], recorded: ticketlessPrs(snap()) }))),
    j([{ type: 'set-batch', fields: ['ticketless_prs=null'] }]));
  t('a PR list gh could not read leaves the record as it is', j(decideTicketless(snap({ prs: null, recorded: ticketlessPrs(snap()) }))), '[]');
  t('no GitHub handle: nothing is listed or dropped', j(decideTicketless(snap({ handle: null, recorded: ticketlessPrs(snap()) }))), '[]');
  t('a dry run writes no record', j(decideTicketless(snap({ dry: true })).map((a) => a.type)), '["out","out"]');
}

// DS-2020: when each reviewer was first seen asked, on a PR no ticket owns and on a ticket's own.
{
  const [T1, T2] = ['2026-12-01T10:00:00.000Z', '2026-12-02T10:00:00.000Z'];
  const user = (login) => ({ __typename: 'User', login });
  const lone = (...rr) => pr(20, { reviewRequests: rr });
  const first = ticketlessPrs(snap({ prs: [lone(user('mousedown'), { __typename: 'Team', slug: 'acme/web' }, { __typename: 'Bot', login: 'copilot' })], passAt: T1 }));
  const seen = { mousedown: T1, 'acme/web': T1, copilot: T1 };
  t('DS-2020 AC1 a request is kept with when it was first seen, and AC4 a team\'s and a bot\'s as no one person\'s', j([first[0].waiting_on, first[0].asked_at, first[0].no_person]), j([['mousedown', 'acme/web', 'copilot'], seen, ['acme/web', 'copilot']]));
  t('DS-2020 AC1 a team keeps that time when a read names it by its bare slug', j(ticketlessPrs(snap({ prs: [lone({ __typename: 'Team', slug: 'web' })], passAt: T2, recorded: first }))[0].asked_at), j({ web: T1 }));
  const next = ticketlessPrs(snap({ prs: [lone(user('mousedown'), user('joni-p'))], passAt: T2, recorded: first }));
  t('DS-2020 AC4 a later pass keeps that time, and gives one newly asked its own', j(next[0].asked_at), j({ mousedown: T1, 'joni-p': T2 }));
  t('DS-2020 AC4 requests gh could not read keep all three', j(ticketlessPrs(snap({ prs: [lone()], passAt: T2, recorded: first, reviewsUnread: true })).map((p) => [p.waiting_on, p.asked_at, p.no_person])), j([[first[0].waiting_on, seen, first[0].no_person]]));
  const owned = pr(15, { reviewRequests: [user('mousedown'), user('DeskBot')] });
  const run = (o) => decideTicketless(snap({ prs: [owned], own: TICKETS, passAt: T1, ...o }));
  const keptFor = (key) => [{ pr: 15, key, waiting_on: ['mousedown'], asked_at: { mousedown: T1 } }], kept = keptFor('DS-7');
  t('DS-2020 AC1 a ticket\'s PR with a review requested from someone else is recorded, never a request to the person', j(run({})), j([{ type: 'set-batch', fields: [`review_requests=${j(kept)}`] }]));
  t('DS-2020 AC1 it is written again only when it changes, never on a dry run, nor for another batch\'s ticket', j([run({ requested: kept, passAt: T2 }), run({ dry: true }), run({ own: [] })]), '[[],[],[]]');
  const again = { key: 'DS-9', merged_at: T1, merged_pr: [{ pr: 9, url: null }] };
  t('DS-2020 AC1 so is a PR its worker is still on, a rework\'s new one, running or done, and one a new spawn took off its ticket, which keeps its branch',
    j([{ key: 'DS-9', state: 'running', draft_pr: 15 }, { ...again, state: 'running', draft_pr: 15 }, { ...again, state: 'done', result: { pr: 15 } }, { key: 'DS-9', state: 'running', branch: 'fix/change-15' }].map((x) => run({ own: [x], tickets: [x] })[0]?.fields)), j(Array(4).fill([`review_requests=${j(keptFor('DS-9'))}`])));
  // An earlier ticket the PR only mentions, in queue order before the one that records it.
  const follows = pr(15, { title: 'fix(DS-9): follows DS-5', reviewRequests: [user('mousedown')] });
  const keyFor = (p, mine, others = []) => decideTicketless(snap({ prs: [p], own: mine, tickets: [...mine, ...others], passAt: T1 })).map((a) => JSON.parse(a.fields[0].replace('review_requests=', ''))[0].key);
  t('DS-2020 AC1 it is kept under the ticket that records the PR, by number or branch, not an earlier one its title mentions',
    j([{ result: { pr: 15 } }, { draft_pr: 15 }, { branch: 'fix/change-15' }].map((x) => keyFor({ ...follows, title: 'fix: DS-5 then DS-9' }, [{ key: 'DS-5' }, { key: 'DS-9', ...x }])[0])), j(Array(3).fill('DS-9')));
  t('DS-2020 AC1 with none recording it, under the one it names first', j(keyFor(follows, [{ key: 'DS-5' }, { key: 'DS-9' }])), '["DS-9"]');
  t('DS-2020 AC1 a PR another batch\'s ticket records is not kept for one of this batch\'s it mentions', j(keyFor(follows, [{ key: 'DS-5' }], [{ key: 'DS-9', result: { pr: 15 } }])), '[]');
  // Another person's PR, or a fork's, that only names a ticket; and theirs that a ticket records.
  const theirs = { ...follows, author: { login: 'someone' } }, fork = { ...follows, isCrossRepository: true };
  t('DS-2020 AC3 another person\'s PR, or a fork\'s, that only names a queued ticket is not that ticket\'s, nor is a fork\'s on a branch of its name',
    j([keyFor(theirs, [{ key: 'DS-9' }]), keyFor(fork, [{ key: 'DS-9' }]), keyFor(fork, [{ key: 'DS-9', branch: 'fix/change-15' }])]), '[[],[],[]]');
  t('DS-2020 AC1 but one a ticket records is, whoever opened it: by its number, a cloud session\'s included, or its branch',
    j([{ result: { pr: 15 } }, { cloud: { pr: 15 } }, { branch: 'fix/change-15' }].map((x) => keyFor(theirs, [{ key: 'DS-9', ...x }])[0])), j(Array(3).fill('DS-9')));
  t('DS-2020 AC7 the review answered, or the PR closed, the next pass drops it', j([run({ prs: [pr(15, { reviewRequests: [] })], requested: kept }), run({ prs: [], requested: kept })]),
    j(Array(2).fill([{ type: 'set-batch', fields: ['review_requests=null'] }])));
}

// DS-1154: with another batch's queue unread, the record only shrinks.
{
  const rec = ticketlessPrs(snap());
  t('DS-1154 a queue unread: a recorded PR a readable ticket has since adopted leaves the record',
    j(decideTicketless(snap({ ownersUnread: true, recorded: rec, tickets: [...TICKETS, { key: 'DS-9', result: { pr: 10 } }] }))),
    j([{ type: 'set-batch', fields: [`ticketless_prs=${j(rec.filter((p) => p.pr !== 10))}`] }]));
  t('DS-1154 a queue unread: a PR not yet recorded is not added, and nothing is said',
    j(decideTicketless(snap({ ownersUnread: true, recorded: rec.filter((p) => p.pr !== 10) }))), '[]');
  t('DS-1154 a queue unread with nothing recorded: nothing is listed', j(decideTicketless(snap({ ownersUnread: true }))), '[]');
  t('DS-1154 a queue unread: a recorded PR that closed still leaves the record',
    j(decideTicketless(snap({ ownersUnread: true, prs: [], recorded: rec }))), j([{ type: 'set-batch', fields: ['ticketless_prs=null'] }]));
}

// ---- the PRs desk opened for its own housekeeping are recorded with their head and checks
{
  const [A, B] = ['a'.repeat(40), 'b'.repeat(40)];
  const move = pr(30, { headRefName: 'desk-design-migrate/main', headRefOid: A });
  t('DS-2018 the two kinds are told by their branch, and no other PR is one',
    j(['desk-design-migrate/feat/x', 'chore/desk-templates-2026-12-27', 'desk-templates-2026-12-27', 'fix/desk-templates', 'chore/desk-templates-2026-12-27-b', null].map(housekeepingKind)),
    '["designs","templates","templates",null,null,null]');
  const check = (name, conclusion, status = 'COMPLETED') => ({ __typename: 'CheckRun', name, status, conclusion });
  const lists = { required: ['tests'], advisory: ['lint'], extra: [] };
  t('DS-2018 AC1 checks read as green, red naming the check, or waiting', j([[check('tests', 'SUCCESS'), check('lint', 'FAILURE')], [check('tests', 'FAILURE')], [check('tests', null, 'QUEUED')], [check('tests', 'SKIPPED')], []].map((r) => checksState(r, lists))),
    j([{ state: 'green', why: [] }, { state: 'red', why: ['"tests" failure'] }, { state: 'waiting', why: ['required check "tests" is queued', 'no check has completed with success'] },
      { state: 'waiting', why: ['every check was skipped, as CI does on a draft'] }, { state: 'waiting', why: ['required check "tests" has not reported', 'no check has completed with success'] }]));
  const asked = [];
  const run = (args) => { asked.push(args); return { ok: true, out: JSON.stringify({ data: { repository: { p30: { number: 30, headRefOid: B, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [check('tests', 'SUCCESS')] } } } }] } } } } }) }; };
  const states = housekeepingChecks([...PRS, move], 'acme/w', lists, run);
  t('DS-2018 they are read in one call, for the housekeeping PRs alone', `${asked.length} ${/p30:/.test(asked[0].join(' '))} ${/p10:/.test(asked[0].join(' '))}`, '1 true false');
  t('DS-2018 with no housekeeping PR nothing is asked', `${housekeepingChecks(PRS, 'acme/w', lists, run).size} ${asked.length}`, '0 1');
  const heldReads = [], rows = [['scripts/**: a person checks it'], 'no'];
  const heldAt = (n) => { heldReads.push(n); return { head: B, base: 'main', holds: [{ glob: 'scripts/**', why: 'a person checks it', files: ['scripts/x'] }] }; };
  const reads = { run, rows, heldAt, approvals: () => ({ 30: { head: A, target: 'main' } }) };
  const whole = snap({ prs: [...PRS, move] }), withStates = withHousekeeping(whole, 'acme/w', lists, reads);
  const held = withStates.states.get(30).hold;
  t('DS-2018 the snapshot keeps its fields and gains the housekeeping PRs\' states', `${j([...withStates.states].map(([n, { hold, ...x }]) => [n, x]))} ${withStates.prs === whole.prs} ${asked.length}`, `${j([...states])} true 2`);
  t('DS-2018 each with the merge holds it is under, from the first pass that reads it', `${held.why} ${heldReads.join()}`, 'a person checks it (scripts/**) 30');
  const recorded = ticketlessPrs(withStates).filter((p) => p.pr === 30);
  t('DS-2018 the record keeps the hold', j(recorded[0].hold), j(held));
  t('DS-2018 which is not read again at the same head under the same rows', `${withHousekeeping({ ...whole, recorded }, 'acme/w', lists, reads).states.get(30).hold === recorded[0].hold} ${heldReads.length}`, 'true 1');
  const none = holdAt(30, B, held, [[], 'no'], () => ({ head: B, holds: [] }));
  t('DS-2018 a changed row reads it again, and one under none is recorded so, with no reason', `${none !== null} ${none.why} ${none.at !== held.at}`, 'true null true');
  t('DS-2018 one unread or read at another head has no hold', j([holdAt(30, B, null, rows, () => null), holdAt(30, A, held, rows, heldAt)]), '[null,null]');
  const carries = (more) => decideTicketless({ ...withStates, recorded, ...more }).filter((a) => a.type === 'carry');
  t('DS-2018 AC5 an approval at another head is asked to carry to the new one, before the head is recorded',
    j([carries(), decideTicketless(withStates)[0].type]), j([[{ type: 'carry', pr: 30, head: B, target: 'main' }], 'carry']));
  t('DS-2018 none is asked at the head approved or one carried to, into another target, with none approved or on a dry run',
    [{ approvals: { 30: { head: B, target: 'main' } } }, { approvals: { 30: { head: A, target: 'main', carried: [B] } } },{ approvals: { 30: { head: A, target: 'feat/x' } } }, { approvals: {} }, { dry: true }].map((m) => carries(m).length).join(), '0,0,0,0,0');
  const owned = withHousekeeping({ ...whole, heads: [move.headRefName] }, 'acme/w', lists, reads);
  t('DS-2018 one a batch owns is not read', `${owned.states.size} ${asked.length}`, '0 3');
  t('DS-2018 with the open PRs unread there are none', `${withHousekeeping(snap({ prs: null }), 'acme/w', lists, reads).states.size} ${asked.length}`, '0 3');
  const rec = ticketlessPrs(snap({ prs: [move], states }))[0];
  t('DS-2018 the record holds the head its checks were read at', j([rec.head, rec.checks]), j([B, { state: 'green', why: [] }]));
  t('DS-2018 checks unread keep those recorded at the same head', j(ticketlessPrs(snap({ prs: [{ ...move, headRefOid: B }], recorded: [rec] }))[0].checks), j({ state: 'green', why: [] }));
  t('DS-2018 and none at another head', j([ticketlessPrs(snap({ prs: [move], recorded: [rec] }))[0]].map((p) => [p.head, 'checks' in p])), j([[A, false]]));
  t('DS-2018 the report line says needs-you lists it with the others', decideTicketless(snap({ prs: [move], states })).at(-1).line,
    "PR #30 (desk-design-migrate/main) into main is desk's own housekeeping and no ticket owns it: needs-you lists it with every other one, for one approval");
}

// ---- repoOwners: the tickets and bases of every batch, as the pass and the merge driver's light loop read them
{
  const queues = { a: { tickets: { 'DS-1': { key: 'DS-1' } }, base: 'feat/a' }, b: { tickets: { 'DS-2': { key: 'DS-2' } } } };
  const read = (q) => { if (!queues[q]) throw new Error('unreadable'); return queues[q]; };
  const got = repoOwners([{ queue: 'a' }, { queue: 'gone' }, { queue: 'b' }], read, { tickets: [{ key: 'DS-0' }], heads: ['main'] });
  t('DS-1154 every readable batch adds its tickets after the start ones', j(got.tickets.map((x) => x.key)), '["DS-0","DS-1","DS-2"]');
  t('DS-1154 a batch adds its base when it has one, and an unreadable one adds nothing', j(got.heads), '["main","feat/a"]');
  t('DS-1154 an unreadable queue is named in unread', j(got.unread), '["gone"]');
}

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
