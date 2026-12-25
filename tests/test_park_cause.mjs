// suite: park cause (each park's cause and, for a human-capability park, what the worker lacked; the parks-by-cause counts and hours desk-q parks shows)
// layer: L1
// covers: desk/bin/park-cause.mjs desk/bin/queue-writer.mjs desk/bin/stuck-time.mjs desk/bin/desk-q-model.mjs desk/bin/batch-state.mjs desk/bin/review-wait.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { HUMAN_CAPABILITY, PARK_CAUSES, REVIEW_WAIT, causeOfStuck, lackedOf, parkCauseOf } from '../desk/bin/park-cause.mjs';
import { newPark, parkArgs } from '../desk/bin/queue-writer.mjs';
import { validatePark } from '../desk/bin/batch-state.mjs';
import * as ST from '../desk/bin/stuck-time.mjs';
import { parksScreen, reviewWaitSegs } from '../desk/bin/desk-q-model.mjs';
import { reviewWaitOf, reviewWaitQuestion, reviewWaitText } from '../desk/bin/review-wait.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = JSON.stringify;
const D = (day, h, m = 0) => `2026-11-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
const cause = (p) => parkCauseOf(typeof p === 'string' ? { question: p } : p).cause;

// ---- each cause, from the question and the park's kind and class -------------------------------------------------
{
  t('the causes are the ticket\'s, with other last', j(PARK_CAUSES), j([HUMAN_CAPABILITY, 'product decision', 'disk or tmp', 'duplicate or superseded', 'approval', 'CI', 'fix-try cap', 'dependency wait', REVIEW_WAIT, 'other']));
  t('a step the config does not grant is a human capability', cause('worker-workflow-dispatch (no): need gh workflow run evidence.yml for the PR'), HUMAN_CAPABILITY);
  t('a refused command is a human capability', cause('`python3 ./measure.py` is refused under my permission mode'), HUMAN_CAPABILITY);
  t('a missing permission word alone is a human capability', cause('I lack the permission to read the staging logs'), HUMAN_CAPABILITY);
  t('a call the person makes is a product decision', cause({ question: 'Should the empty state show the import button?', class: 'missing decision' }), 'product decision');
  t('a full disk is disk or tmp', cause('ENOSPC: no space left on device writing the build'), 'disk or tmp');
  t('a full /tmp is disk or tmp', cause('the suite cannot write /tmp: it is full'), 'disk or tmp');
  t('a duplicate ticket is duplicate or superseded', cause('this is a duplicate of ABC-12'), 'duplicate or superseded');
  t('work another PR covers is duplicate or superseded', cause('already merged: covered by PR #44'), 'duplicate or superseded');
  t('a write awaiting approval is approval', cause('Post the Jira comment, awaiting approval'), 'approval');
  t('awaiting approval wins over a not-granted step in the same question', cause('jira-comment is not granted: post this text, awaiting approval'), 'approval');
  t('a sign-off asked for is approval', cause('Needs your sign-off on the migration'), 'approval');
  t('a check red on the base is CI', cause({ question: 'lint is red on main too', class: 'base red' }), 'CI');
  t('checks still running are CI', cause('checks still running on the PR'), 'CI');
  t('a spent fix-try budget is the fix-try cap', cause('out of fix tries on PR #88'), 'fix-try cap');
  t('fix tries used up is the fix-try cap', cause('the fix tries are used up after 3 rounds'), 'fix-try cap');
  t('a hold is a dependency wait', cause({ question: 'held: behind ABC-3', kind: 'hold' }), 'dependency wait');
  t('a blocked-until date is a dependency wait', cause({ question: 'held: blocked until 2026-12-01', kind: 'date' }), 'dependency wait');
  t('a dependency-wait class is a dependency wait', cause({ question: 'waiting on PR #9', class: 'dependency wait' }), 'dependency wait');
  t('a product question naming the login page is a product decision', cause({ question: 'Should the login page keep remember-me?', class: 'missing decision' }), 'product decision');
  t('a product question naming the login page carries no lacks', parkCauseOf({ question: 'Should the login page keep remember-me?', class: 'missing decision' }).lacks, null);
  t('a product question about user permissions is no human capability', cause({ question: 'Which roles get the export permission?', class: 'missing decision' }), 'product decision');
  t('a product question naming CI is a product decision', cause({ question: 'Should CI run the e2e suite on every push?', class: 'missing decision' }), 'product decision');
  t('a product question naming an API key is a product decision', cause('Should the settings page show the API key needed for the export?'), 'product decision');
  t('a sign-in the worker needs, asked as a question, is still a human capability', cause({ question: 'gh is not logged in on this host: can you sign in?', class: 'missing decision' }), HUMAN_CAPABILITY);
  t('a refusal asked as a should-question is still a human capability', cause({ question: 'Should I wait? `uv sync` is refused here', class: 'missing decision' }), HUMAN_CAPABILITY);
  t('a product question about who is denied is a product decision', cause({ question: 'What should the error say when access is denied?', class: 'missing decision' }), 'product decision');
  t('a product question about who is not allowed is a product decision', cause({ question: 'Should guests who are not allowed to edit see the Edit button?', class: 'missing decision' }), 'product decision');
  t('a could-question naming the login page is a product decision', cause({ question: 'Could the login page show the API key?', class: 'missing decision' }), 'product decision');
  t('a refusal of the worker\'s own, asked as a question, is a human capability', cause({ question: 'Pushing is denied to me here: can you push it?', class: 'missing decision' }), HUMAN_CAPABILITY);
  // Through newPark, which gives the class parkClass does: a missing decision for any refusal and any question ending in ?.
  const made = (q) => { const p = newPark(q, D(30, 9)); return [p.class, p.cause, p.lacks ?? null]; };
  t('an impersonal refusal, as newPark classes it, is a human capability', j(made('the push was refused by the branch rule')), j(['missing decision', HUMAN_CAPABILITY, null]));
  t('a worker row not granted, as newPark classes it, is a human capability naming the row', j(made('worker-dependency-install is not granted')), j(['missing decision', HUMAN_CAPABILITY, '§3 worker-dependency-install']));
  t('a worker row read (no) is a human capability naming the row', j(made('worker-local-services (no): postgres cannot start')), j(['unclassified', HUMAN_CAPABILITY, '§3 worker-local-services']));
  t('the SV-4017 park is a human capability naming its row', made('K-10 needs two new Merl dependencies and worker-dependency-install is not granted. Please run `bun add --cwd apps/merl @aws-sdk/client-s3` and requeue.')[1], HUMAN_CAPABILITY);
  t('a worker row not granted, asked as allow-or-skip, is a human capability', j(made('Stage 5 needs worker-screenshots, which is not granted. Allow it, or skip the screenshots? Not reached: Stage 7 PR.')), j(['missing decision', HUMAN_CAPABILITY, '§3 worker-screenshots']));
  t('a sign-in lacked, asked with ?, is a human capability', j(made('gh is not logged in: can you run gh auth login?')), j(['missing decision', HUMAN_CAPABILITY, 'sign-in']));
  t('a secret missing, asked with ?, is a human capability', j(made('the STRIPE api key is missing from the env: can you add it?')), j(['missing decision', HUMAN_CAPABILITY, 'secrets']));
  // A third-party credential lacked, then the person asked to supply it, names no tool or env of the worker's.
  for (const [q, lacks] of [['the STRIPE api key is missing: can you add it?', 'secrets'], ['The Sentry auth token has expired: can you re-issue it?', 'sign-in'],
    ['The Resend API key is missing, please add the key?', 'secrets'], ['The Google OAuth client secret is missing: can you add it?', 'secrets'],
    ['The SendGrid API key is missing from the project settings: can you add it?', 'secrets'], ['The Azure tenant token has expired: can you re-issue it?', 'sign-in'],
    ['For the customer portal, the Stripe API key is missing: can you add it?', 'secrets'], ['The Slack user token has expired: can you re-issue it?', 'sign-in'],
    ['The deploy token in the repo settings is missing: can you add it?', 'secrets'], ['The API key for the test user is missing: can you add it?', 'secrets'],
    // A client or tenant owning the credential, and where it lives, name the worker's own (round 9's F2).
    ['The OAuth client\'s secret is missing: can you add it?', 'secrets'], ['The Azure tenant\'s token has expired: can you re-issue it?', 'sign-in'],
    ['The SendGrid API key is missing from the Vercel settings page: can you add it?', 'secrets'],
    ['The customer portal\'s Stripe API key is missing: can you add it?', 'secrets']]) {
    t(`a lacked credential the person is asked to supply is a human capability: ${q}`, j(made(q)), j(['missing decision', HUMAN_CAPABILITY, lacks]));
  }
  // However the worker asks, a question naming its own side (a tool, its push, its env, an env var) is its capability.
  for (const [q, lacks] of [['gh is not logged in, can you sign in?', 'sign-in'], ['the STRIPE api key is missing from the env - can you add it?', 'secrets'],
    ['gh auth token has expired. Run gh auth login?', 'sign-in'], ['The push was refused by the branch rule; should I open a PR?', null],
    ['STRIPE_SECRET_KEY is not set, can you add it?', 'secrets'], ['git push denied: can you push it?', null], ['gh token expired, can you sign in?', 'sign-in']]) {
    t(`a capability question naming the worker's side is a human capability: ${q}`, j(made(q).slice(1)), j([HUMAN_CAPABILITY, lacks]));
  }
  t('remember-me on the login page is a product decision', j(made('Keep remember-me on the login page?')), j(['missing decision', 'product decision', null]));
  t('a login page question naming here is a product decision', j(made('Keep the login link here on the header?')), j(['missing decision', 'product decision', null]));
  // Product questions opening with no call word, holding refusal or lack words: the class cannot tell them apart, so the asking does.
  for (const q of ['Could guests who are not allowed to edit see the Edit button?', 'Can denied users see the appeal button?',
    'Show the pricing page to visitors not logged in?', 'Force users to reauthenticate before deleting an account?',
    'Hide the API key field when there is no API key?', 'Show a banner when the session has expired?',
    'Could you hide the export for users with no API key?', 'Access is denied to guests. Can you show them the appeal button?',
    'Visitors who are not logged in see the pricing page. Could you confirm that stays?', 'The export shows for users with no API key. Could you confirm?',
    'Users denied push notifications see a banner?',
    // A tool, the push or an upper-case name the question holds, but not as the subject of the refusal or lack.
    'Subscriptions in PAST_DUE are not allowed to export: hide the button or show it disabled?', 'Show the push notification prompt to visitors not logged in?',
    'Could guests who are not allowed to deploy see the Vercel button?', 'NEXT_PUBLIC_BANNER_TEXT is empty: what copy should the banner show?',
    'Users without an API key see an error: can you add a prompt to create one?',
    // A lack then an option the product could take, or a request about the product's own screen or users.
    'When a customer\'s API key is missing, generate one automatically or show an error?', 'The user\'s token has expired: refresh it silently or log them out?',
    'Merchants\' webhook secret missing on legacy plans: create a new one or block checkout?', 'When the session has expired, re-authenticate silently or show the login page?',
    'New users have no API key: generate one at sign-up?', 'The API key field is missing from the settings page: can you add it?',
    'When a user\'s token has expired, could you refresh it silently?',
    // A product user as a clause's subject or before a comma owns the lack (round 9's F1).
    'When a user returns after a week, their session has expired: could you refresh it silently?',
    'If a customer is missing an API key, can you generate one?', 'When the user is not signed in, can you re-authenticate them silently?',
    'For customers, the API key is missing: can you add it?']) {
    t(`a product question holding refusal or lack words is a product decision: ${q}`, j(made(q)), j(['missing decision', 'product decision', null]));
  }
  t('a product question with a Not reached tail is no human capability', made('Show the pricing page to visitors not logged in? Not reached: the PR, the Jira comment.')[1] === HUMAN_CAPABILITY, false);
  t('a capability question with a Not reached tail is still a human capability', made('gh is not logged in: can you run gh auth login? Not reached: the PR.')[1], HUMAN_CAPABILITY);
  t('a bare I in a product question is no worker speaking', cause({ question: 'Can I see the API key on the login page?', class: 'missing decision' }), 'product decision');
  t('a word the worker uses of itself is a human capability', cause({ question: 'I need a sign-in to the staging admin: can you add one?', class: 'missing decision' }), HUMAN_CAPABILITY);
  t('the bare word permission is no refusal', cause('the page shows a permission badge'), 'other');
  t('anything else is other', cause('the worker ended without a marker'), 'other');
  t('an empty park is other', cause({}), 'other');
  t('every cause it gives is one of PARK_CAUSES', ['x', 'refused', '?', 'ENOSPC'].every((q) => PARK_CAUSES.includes(cause(q))), true);
}

// ---- what a human-capability park lacked ----------------------------------------------------------------------------
{
  t('workflow dispatch is named as gh workflow run', lackedOf('need to run gh workflow run evidence.yml --ref b'), 'workflow dispatch (gh workflow run)');
  t('workflow_dispatch is named the same', lackedOf('this needs a workflow_dispatch of e2e.yml'), 'workflow dispatch (gh workflow run)');
  t('a §3 key is named as its row', lackedOf('§3 `worker-local-services` is no, so postgres cannot start'), '§3 worker-local-services');
  t('a command quoted before refused is named as quoted', lackedOf('`docker compose up -d db` is refused'), 'docker compose up -d db');
  t('a command quoted after denied is named as quoted', lackedOf('denied when I ran `uv sync` in the worktree'), 'uv sync');
  t('python refused is named python', lackedOf('python3 is refused here'), 'python');
  t('a missing secret is named secrets', lackedOf('the STRIPE api key is missing from my env'), 'secrets');
  t('a needed sign-in is named sign-in', lackedOf('gh is not logged in on this host'), 'sign-in');
  t('a live session is named', lackedOf('this needs a live Claude session to drive the browser'), 'a live Claude session');
  t('a question naming none gives null', lackedOf('what colour should it be'), null);
  t('a human-capability park carries what it lacked', j(parkCauseOf({ question: '`gh pr merge` is denied to workers' })), j({ cause: HUMAN_CAPABILITY, lacks: 'gh pr merge' }));
  t('another cause carries no lacks', parkCauseOf({ question: 'out of fix tries' }).lacks, null);
  t('the worker\'s own lacks wins over the question\'s text', j(parkCauseOf({ question: 'gh workflow run is refused', lacks: 'gh workflow run e2e.yml (§3 worker-workflow-dispatch)' })),
    j({ cause: HUMAN_CAPABILITY, lacks: 'gh workflow run e2e.yml (§3 worker-workflow-dispatch)' }));
  t('a lacks given makes the park a human capability whatever its text', parkCauseOf({ question: 'cannot go on', lacks: 'secrets' }).cause, HUMAN_CAPABILITY);
  t('a blank lacks is no lacks', parkCauseOf({ question: 'cannot go on', lacks: '  ' }).cause, 'other');
  t('an old interval\'s stuck cause gives its cause: a hold', causeOfStuck('park: hold (dependency wait)'), 'dependency wait');
  t('an old interval\'s stuck cause gives its cause: a classed question', causeOfStuck('park: question (missing decision)'), 'product decision');
  t('an old interval\'s stuck cause gives its cause: base red', causeOfStuck('park: failure (base red)'), 'CI');
  t('a stuck cause that is not a park gives null', causeOfStuck('usage'), null);
}

// ---- a park record carries its cause when it is written -------------------------------------------------------------
{
  const p = newPark('`gh workflow run e2e.yml` is refused: worker-workflow-dispatch is no', D(30, 9));
  t('a new park carries its cause and what it lacked', j([p.cause, p.lacks]), j([HUMAN_CAPABILITY, 'workflow dispatch (gh workflow run)']));
  t('a new park keeps its kind and class beside its cause', j([p.kind, p.class, p.since]), j(['question', 'missing decision', D(30, 9)]));
  const own = newPark('cannot dispatch the e2e run', D(30, 9), null, 'gh workflow run e2e.yml');
  t('a new park takes the worker\'s own lacks', j([own.cause, own.lacks]), j([HUMAN_CAPABILITY, 'gh workflow run e2e.yml']));
  const other = newPark('out of fix tries', D(30, 9));
  t('a park of another cause carries no lacks field', j([other.cause, 'lacks' in other]), j(['fix-try cap', false]));
  t('park arguments take --lacks out of the question', j(parkArgs(['--lacks', 'secrets', 'need', 'the', 'key'])), j({ question: 'need the key', kind: null, lacks: 'secrets', act: null }));
  t('park arguments take --kind and --lacks together', j(parkArgs(['--kind', 'host', 'q', '--lacks', 'sign-in'])), j({ question: 'q', kind: 'host', lacks: 'sign-in', act: null }));
  const coded = parkArgs(['--act', 'requeue', 'stopped: requeue it']);
  t('park arguments take --act, which the park keeps', j([coded.question, newPark(coded.question, D(30, 9), null, null, coded.act).act, newPark('q', D(30, 9)).act ?? null]), j(['stopped: requeue it', 'requeue', null]));
  let bad = null;
  try { parkArgs(['--act', 'dance', 'q']); } catch (e) { bad = e.message; }
  t('and refuse one that is no code', bad, 'bad park act "dance" (want a code of step-acts.mjs)');
  t('park arguments without --lacks give null', parkArgs(['a', 'question']).lacks, null);
  let why = '';
  try { parkArgs(['--lacks', '', 'q']); } catch (e) { why = e.message; }
  t('an empty --lacks is refused', why, '--lacks wants the command or permission the worker lacked');
  t('a park file\'s lacks is a declared field', validatePark({ question: 'q', lacks: 'gh workflow run' }), null);
  t('a field still undeclared is still named', validatePark({ question: 'q', lack: 'x' }), 'its park file holds a field the park file does not declare: lack');
}

// ---- the counts: parks and hours by cause in the window -------------------------------------------------------------
const intervalsFile = (S, rows) => writeFileSync(join(S, 'stuck-intervals.jsonl'), rows.map((r) => JSON.stringify({ batch: null, created: null, recorded: r.end ?? r.start, ...r })).join('\n') + '\n');
{
  const S = scratch('park-cause-');
  const now = Date.parse(D(30, 12));
  intervalsFile(S, [
    // A: one park whose stuck cause changed mid-way: two joined spans, one park, 4h.
    { key: 'A', cause: 'park: question (missing decision)', park_cause: HUMAN_CAPABILITY, lacks: 'workflow dispatch (gh workflow run)', start: D(29, 8), end: D(29, 10) },
    { key: 'A', cause: 'person-wait', park_cause: HUMAN_CAPABILITY, lacks: 'workflow dispatch (gh workflow run)', start: D(29, 10), end: D(29, 12) },
    // B: another workflow-dispatch park, 1h; C: a human-capability park naming nothing, 2h.
    { key: 'B', cause: 'park: question', park_cause: HUMAN_CAPABILITY, lacks: 'workflow dispatch (gh workflow run)', start: D(30, 9), end: D(30, 10) },
    { key: 'C', cause: 'park: question', park_cause: HUMAN_CAPABILITY, start: D(30, 6), end: D(30, 8) },
    // A again later: a second park of A, apart from the first.
    { key: 'A', cause: 'park: question', park_cause: HUMAN_CAPABILITY, lacks: 'secrets', start: D(30, 10), end: D(30, 11) },
    // D: an approval park still open, from 10:00 to now: 2h.
    { key: 'D', cause: 'park: question', park_cause: 'approval', start: D(30, 10), end: null },
    // E: a park started before the window: only its hours inside count.
    { key: 'E', cause: 'park: failure (base red)', start: D(22, 12), end: D(23, 15) },
    // F: an old interval with no park_cause, from before parks carried one.
    { key: 'F', cause: 'park: hold (dependency wait)', start: D(28, 0), end: D(28, 5) },
    // G: a park wholly before the window, and H: a stall that is no park.
    { key: 'G', cause: 'park: question', park_cause: 'other', start: D(10, 0), end: D(10, 5) },
    { key: 'H', cause: 'usage', start: D(30, 0), end: D(30, 6) },
  ]);
  const s = ST.parksByCause(S, { now, days: 7 });
  const row = (c) => s.causes.find((r) => r.cause === c);
  t('the window is the 7 days to now', j([s.days, s.from, s.to]), j([7, D(23, 12), D(30, 12)]));
  t('human capability: joined spans one park, a later park another, hours summed', j(row(HUMAN_CAPABILITY)), j({ cause: HUMAN_CAPABILITY, parks: 4, hours: 8 }));
  t('an open park counts to now', j(row('approval')), j({ cause: 'approval', parks: 1, hours: 2 }));
  t('a park begun before the window counts its hours inside it', j(row('CI')), j({ cause: 'CI', parks: 1, hours: 3 }));
  t('an interval with no park_cause takes its stuck cause\'s', j(row('dependency wait')), j({ cause: 'dependency wait', parks: 1, hours: 5 }));
  t('a park before the window and a stall are not counted', j([row('other'), s.causes.some((c) => c.cause === 'usage')]), j([undefined, false]));
  t('the causes run most hours first', j(s.causes.map((c) => c.cause)), j([HUMAN_CAPABILITY, 'dependency wait', 'CI', 'approval']));
  t('the totals', j([s.parks, s.hours]), j([7, 18]));
  t('what human-capability parks lacked, each with its parks and hours',
    j(s.lacks), j([{ lacks: 'workflow dispatch (gh workflow run)', parks: 2, hours: 5 }, { lacks: null, parks: 1, hours: 2 }, { lacks: 'secrets', parks: 1, hours: 1 }]));
  // From 29 Nov 12:00, A's first park ends at the window's start, so only A's second park counts of it.
  t('a 1-day window keeps only its own day\'s', j(ST.parksByCause(S, { now, days: 1 }).causes.map((c) => [c.cause, c.parks, c.hours])), j([[HUMAN_CAPABILITY, 3, 4], ['approval', 1, 2]]));
  t('an empty state has no parks', j(ST.parksByCause(scratch('park-cause-empty-'), { now })), j({ days: 7, from: D(23, 12), to: D(30, 12), parks: 0, hours: 0, causes: [], lacks: [] }));

  // ---- desk-q parks: the screen ----------------------------------------------------------------------------------
  const repos = [{ name: 'alpha', slug: 'test-owner__park-cause-alpha', stateDir: S, batch: null }, { name: 'beta', slug: 'test-owner__park-cause-beta', stateDir: null, batch: null },
    { name: 'gamma', slug: 'test-owner__park-cause-gamma', stateDir: scratch('park-cause-gamma-'), batch: null }];
  const out = parksScreen(repos, null, { now, days: 7 }).split('\n');
  t('the screen names its window', out[0], 'Parks by cause · last 7 days');
  t('a repo line gives its parks and hours stuck', out.includes('alpha · 7 parks · 18h stuck'), true);
  t('each cause is a row of parks and hours', out.some((l) => /^ {2}human capability +4 +8\.0h$/.test(l)), true);
  t('under human capability, what its parks lacked', out.includes('    lacked: workflow dispatch (gh workflow run) ×2 · not named ×1 · secrets ×1'), true);
  t('the lacked line sits under the human capability row', out.findIndex((l) => l.startsWith('    lacked:')) === out.findIndex((l) => l.startsWith('  human capability')) + 1, true);
  t('a repo with no state says so', out.includes('beta · no autopilot state yet'), true);
  t('a repo with no parks says so', out.includes('gamma · no parks in the last 7 days'), true);
  const one = parksScreen(repos, 'test-owner__park-cause-gamma', { now, days: 1 });
  t('a repo named keeps to that repo, and one day reads singular', j(one.split('\n')), j(['Parks by cause · last 1 day', '', 'gamma · no parks in the last 1 day']));
}

// ---- an interval opened before parks carried a cause takes it on the next pass ---------------------------------------
{
  const S = scratch('park-cause-open-');
  const now = Date.parse(D(30, 12));
  intervalsFile(S, [{ key: 'X', cause: 'park: question', start: D(30, 8), end: null }]);
  const parked = [{ key: 'X', kind: 'question', class: null, since: D(30, 8), park_cause: HUMAN_CAPABILITY, lacks: 'secrets' }];
  const events = [];
  const lines = ST.stuckStep(S, { parked, ledger: (e) => events.push(e), now: D(30, 10) });
  const s = ST.parksByCause(S, { now, days: 7 });
  t('the open interval takes its park cause and lacks, keeping its start', j([s.causes, s.lacks]), j([[{ cause: HUMAN_CAPABILITY, parks: 1, hours: 4 }], [{ lacks: 'secrets', parks: 1, hours: 4 }]]));
  t('taking them writes no ledger event and reports nothing', j([events.length, lines]), j([0, []]));
  const size = readFileSync(join(S, 'stuck-intervals.jsonl'), 'utf8').length;
  ST.stuckStep(S, { parked, ledger: (e) => events.push(e), now: D(30, 11) });
  t('a pass after that writes nothing more', [readFileSync(join(S, 'stuck-intervals.jsonl'), 'utf8').length === size, events.length].join(), 'true,0');
  ST.stuckStep(S, { parked: [{ key: 'X', kind: 'question', class: null, since: D(30, 8) }], now: D(30, 11) });
  t('a park giving no cause leaves the recorded one', ST.parksByCause(S, { now, days: 7 }).causes[0].cause, HUMAN_CAPABILITY);
}

// ---- DS-1278 AC5: a review waiting on its repo's reviews subscription is typed, naming it and its reset -------------
{
  const RESET = '2026-12-03T16:10:00.000Z';
  const limited = reviewWaitQuestion('#4 Codex Pro', `the Codex default, codex-2, is at its limit until ${RESET}`);
  const signedOut = reviewWaitQuestion('#5 Codex Plus', "acme__widgets's reviewer pin, #5 codex codex-3, is not signed in (desk-env logins check)");
  t('DS-1278 AC5 desk-codex\'s question names the subscription', limited, `review waits for subscription #4 Codex Pro: the Codex default, codex-2, is at its limit until ${RESET}`);
  t('DS-1278 AC5 it reads back as the subscription, why and its reset', j(reviewWaitOf({ question: limited })), j({ subscription: '#4 Codex Pro', why: `the Codex default, codex-2, is at its limit until ${RESET}`, until: RESET }));
  t('DS-1278 AC5 a Not reached tail is not part of why', reviewWaitOf({ question: `${limited}. Not reached: the PR review comment` })?.why, `the Codex default, codex-2, is at its limit until ${RESET}`);
  t('DS-1278 AC5 signed out has no reset', reviewWaitOf({ question: signedOut })?.until, null);
  t('DS-1278 AC5 a plan not recorded still reads', reviewWaitOf({ question: reviewWaitQuestion('#4 Codex (plan unknown)', 'x is not signed in') })?.subscription, '#4 Codex (plan unknown)');
  t('DS-1278 AC5 any other park is not a review wait', [reviewWaitOf({ question: 'Which colour should the button be?' }), reviewWaitOf({ question: 'the review waits: x' }), reviewWaitOf(null)].join(), ',,');
  t('DS-1278 AC5 its cause is the reviews subscription, not a human capability for "signed in"', [cause(limited), cause(signedOut)].join(), `${REVIEW_WAIT},${REVIEW_WAIT}`);
  t('DS-1278 AC5 a worker\'s own lacks still wins', cause({ question: signedOut, lacks: 'a sign-in' }), HUMAN_CAPABILITY);
  t('DS-1278 AC5 the park record carries the cause', newPark(limited, D(30, 8)).cause, REVIEW_WAIT);
  t('DS-1278 AC5 the report line names the PR, the subscription and its reset',
    reviewWaitText(reviewWaitOf({ question: limited }), { pr: 2167 }),
    `PR #2167's review waits for subscription #4 Codex Pro, at its limit until ${RESET}; desk reviews it on no other subscription, and a pass requeues it at the reset`);
  t('DS-1278 AC5 signed out asks for a sign-in', reviewWaitText(reviewWaitOf({ question: signedOut })),
    'review waits for subscription #5 Codex Plus, signed out: sign it in (desk-env logins check); desk reviews it on no other subscription');
  const wrongAccount = reviewWaitQuestion('#2 Claude Ultra', "acme__widgets's reviewer pin, #2 claude rev, is signed in to r@x.io instead of other@x.io (sign it back in to other@x.io; desk-env logins check)");
  t('DS-1279 a Claude reviewer on another account says so, not signed out', reviewWaitText(reviewWaitOf({ question: wrongAccount })),
    'review waits for subscription #2 Claude Ultra, is signed in to r@x.io instead of other@x.io (sign it back in to other@x.io; desk-env logins check); desk reviews it on no other subscription');
  const segs = reviewWaitSegs(reviewWaitOf({ question: limited }), 2167);
  t('DS-1278 AC5 the desk-q row leads with the PR', segs[0][0], '#2167');
  t('DS-1278 AC5 and names the subscription and its reset', /review waits for subscription #4 Codex Pro, at its limit until \d\d:\d\d; desk reviews it on no other subscription/.test(segs.at(-1)[0]), true);
  t('DS-1278 AC5 with no PR yet the row is the wait alone', reviewWaitSegs(reviewWaitOf({ question: signedOut }), null).length, 1);
  const parkedT = { key: 'R', state: 'parked', park: { question: limited } };
  t('DS-1278 AC5 stuck time types the wait', ST.waitCause(parkedT), ST.REVIEW_WAITS);
  t('DS-1278 AC5 and names it as such', ST.causeName(ST.REVIEW_WAITS), 'review waiting on its subscription');
  t('DS-1278 AC5 a person-step park still reads as the person\'s', ST.waitCause(parkedT, { kind: 'person-step' }), ST.PERSON_WAIT);
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
