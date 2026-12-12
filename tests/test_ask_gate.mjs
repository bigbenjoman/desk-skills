// suite: ask gate (a park is the person's by the capability it names and what it spends, read in shadow)
// layer: L1
// covers: desk/bin/ask-gate.mjs
import { appendFileSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { gateOf, parkFields, textGate, shadowLine, askGateMode, limitsOf, routeOf, alwaysAsk, effectiveMode, unreviewed, recordReview, wouldNotAsk, onOf, LOG, REVIEWS, CAPABILITIES, BEN, NOT_BEN } from '../desk/bin/ask-gate.mjs';
import { settlesByScript, waitingOnRead } from '../desk/bin/batch-state.mjs';
import { createRegistry } from '../desk/bin/host-actions.mjs';
import { ROWS } from '../desk/bin/config-schema.mjs';
import { ASK_CATEGORIES } from '../desk/bin/decisions.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// Each repo's limits as desk-spend.mjs's spend rows and the ledger give them: the per-call limit, the
// monthly budget, and what it has spent this month in USD.
const LIMITS = {
  'ai-agents': { perCallUsd: 0.1, monthlyUsd: 5, spentUsd: 1.2 },
  'studia-zendesk': { perCallUsd: 0.25, monthlyUsd: 3, spentUsd: 0 },
  'pr-ninja': { perCallUsd: 0.1, monthlyUsd: 12, spentUsd: 11.97 },
  voicepa: { perCallUsd: 0.1, monthlyUsd: 20, spentUsd: 4 },
  'studia-web': { perCallUsd: 0.1, monthlyUsd: 2, spentUsd: 0 },
  'gygg-platform': { perCallUsd: 0.1, monthlyUsd: 1, spentUsd: 0 },
  forewatt: { perCallUsd: 0.1, monthlyUsd: 1, spentUsd: 0 },
  'desk-skills': { perCallUsd: 0.1, monthlyUsd: 0, spentUsd: 0 },
};

// Parks across the repos, with the marker lines each printed. The desk-skills ones are recorded parks
// from its state directory, verbatim; the others are written from the parks the ticket describes.
// [label, repo, question, markers, gate, text gate, flags]
const PARKS = [
  ['AC2 a 0.6 cent call reads as money but is within every limit', 'ai-agents',
    'The gateway smoke test makes one paid model call, about $0.006. OK to run it against the staging key? Not reached: the PR.',
    { usd: '0.006', capability: 'none' }, NOT_BEN, BEN, { textFalsePositive: true }],
  ['AC1 a call over the repo\'s per-call limit is the person\'s', 'studia-zendesk',
    'The ticket-summary check calls the model once at about $0.30. Run it?',
    { usd: '0.30', capability: 'none' }, BEN, BEN, {}],
  ['AC1 a call that would pass the monthly budget is the person\'s, whatever its words', 'pr-ninja',
    'One more review-bot replay call, about five cents. Run it?',
    { usd: '0.05', capability: 'none' }, BEN, NOT_BEN, { textMissed: true }],
  ['AC1 any paid call in a repo with no monthly budget is the person\'s', 'desk-skills',
    'One model call to check the triage prompt, about a cent. Run it?',
    { usd: '0.01', capability: 'none' }, BEN, NOT_BEN, { textMissed: true }],
  ['AC1 a call within the per-call limit and the budget is not', 'voicepa',
    'The call-summary eval makes four model calls, about $0.02 each. Run them?',
    { usd: '0.08' }, NOT_BEN, BEN, { textFalsePositive: true }],
  ['AC3 a production migration with no matching words is the person\'s', 'voicepa',
    'The new column needs its migration applied to the primary database once PR #812 merges. Will you apply it then? Not reached: the Jira comment.',
    { capability: 'production-migration' }, BEN, NOT_BEN, { textMissed: true }],
  ['AC3 a deploy with no matching words is the person\'s', 'studia-web',
    'Everything is merged; the site needs a redeploy on Vercel to pick up the new env var. Shall I hand it to you?',
    { capability: 'deploy', gate: 'ben' }, BEN, NOT_BEN, { textMissed: true }],
  ['a credential only the person holds is theirs either way', 'forewatt',
    'The meter API needs the account password, which only Ben holds. Not reached: the PR.',
    { capability: 'user-credential' }, BEN, BEN, {}],
  ['a scope call with a recommendation and no capability is not the person\'s', 'desk-skills',
    'AC3 (a worker actually running through the endpoint proxy) is a large separate job and needs a third-party provider key handed to unattended workers. Split AC3 into its own ticket and ship the bench gate, allowance fallback and bench panel now (recommended), or build AC3 here? Not reached: self-review, PR, review post, Jira comment, Jira transition to review',
    { capability: 'none', recommended: { options: ['split', 'build here'], chose: 'split', category: 'scope' } }, NOT_BEN, null, {}],
  ['AC4 a recorded park with no fields falls back to its words', 'desk-skills',
    'Machine test lock /tmp/desk-test.lock busy (an AA-184 pytest has held it 42+ min, 8 runs queued): DS-546\'s change is committed (03b5416d) but tests/test_needs_you.mjs has not run. Requeue once the lock is free; resumes at Stage 4.',
    {}, NOT_BEN, NOT_BEN, { fallback: true }],
  ['AC4 a money park with no fields is the person\'s by its words, as today', 'gygg-platform',
    'The Stripe webhook test sends a live payment of £1. Go ahead?',
    {}, BEN, BEN, { fallback: true }],
  ['AC4 a step only a person takes, with no fields, is theirs as today', 'desk-skills',
    'Close PR #1505, superseded by #1516: my settings refuse gh pr close, so run `gh pr close 1505 --repo bigbenjoman/desk-skills`. No worker can run it. Not reached: closing PR #1505.',
    {}, BEN, BEN, { fallback: true }],
];

for (const [label, repo, question, m, gate, today, flags] of PARKS) {
  const { fields } = parkFields(m);
  const r = gateOf({ question, fields }, LIMITS[repo]);
  const text = today ?? r.text.gate;
  t(`${label} (${repo})`, [r.gate, r.text.gate, r.fallback, r.textFalsePositive, r.textMissed],
    [gate, text, !!flags.fallback, !!flags.textFalsePositive, !!flags.textMissed]);
}

// The gate's text reading is today's routing: an ask category in the words, or a person-only step.
t('today\'s reading names the category it matched', textGate('This needs a production API key').why, 'its text reads as production');
t('today\'s reading of plain words is not the person\'s', textGate('Which helper should the spec use?').gate, NOT_BEN);

// The capabilities are a closed list: every ask category, and the steps only the user takes.
t('every ask category is a gated capability', ASK_CATEGORIES.every((c) => CAPABILITIES.includes(c)), true);
t('the user-only steps are gated capabilities', ['production-migration', 'deploy', 'third-party-registration', 'sign-off', 'user-credential'].every((c) => CAPABILITIES.includes(c)), true);
{
  const p = parkFields({ capability: 'admin rights', usd: 'a few cents', gate: 'maybe' });
  t('a capability outside the list, an amount that is not one and a gate that is neither are unreadable', [Object.keys(p.fields), p.unreadable.length], [[], 3]);
  t('a park whose only fields are unreadable falls back to its words', gateOf({ question: 'Spend $5 on it?', fields: p.fields }, LIMITS.voicepa).fallback, true);
  t('a dollar sign on the amount still reads', parkFields({ usd: '$0.02' }).fields.usd, 0.02);
  t('a capability reads in any case', parkFields({ capability: 'Deploy' }).fields.capability, 'deploy');
}
t('a paid call with no readable limits is the person\'s', gateOf({ question: 'x', fields: { usd: 0.01 } }, { perCallUsd: null, monthlyUsd: null }).gate, BEN);
t('a free call names no limit', gateOf({ question: 'x', fields: { usd: 0, capability: 'none' } }, LIMITS['desk-skills']).gate, NOT_BEN);
{
  const claim = gateOf({ question: 'Which helper?', fields: { claim: 'ben' } }, LIMITS.voicepa);
  t('the worker\'s own claim alone does not make a park the person\'s: it falls back to its words', [claim.gate, claim.fallback], [NOT_BEN, true]);
  const rec = gateOf({ question: 'The Stripe webhook test sends a live payment of £1. Go ahead?', fields: { recommended: { chose: 'run it' } } }, LIMITS['gygg-platform']);
  t('AC4 a money park carrying only a recommendation falls back to its words, with no false positive', [rec.gate, rec.fallback, rec.textFalsePositive], [BEN, true, false]);
}
t('a spend exactly at the per-call limit is within it', gateOf({ question: 'x', fields: { usd: 0.25 } }, LIMITS['studia-zendesk']).gate, NOT_BEN);
t('AC1 a call under half a cent still costs something: with no monthly budget it is the person\'s', gateOf({ question: 'x', fields: { usd: 0.004, capability: 'none' } }, LIMITS['desk-skills']).gate, BEN);
t('AC1 a fraction of a cent over the per-call limit is over it', gateOf({ question: 'x', fields: { usd: 0.104, capability: 'none' } }, LIMITS.voicepa).gate, BEN);
t('AC1 a call under a millionth of a dollar still costs something', gateOf({ question: 'x', fields: { usd: 0.0000002, capability: 'none' } }, LIMITS['desk-skills']).gate, BEN);
t('AC1 a millionth of a dollar over the per-call limit is over it', gateOf({ question: 'x', fields: { usd: 0.1000002, capability: 'none' } }, LIMITS.voicepa).gate, BEN);
t('a spend of a limit written with float noise is still within it', gateOf({ question: 'x', fields: { usd: 0.1 + 0.2 - 0.2, capability: 'none' } }, LIMITS.voicepa).gate, NOT_BEN);
t('AC1 a sub-cent call is named to the tenth of a cent', gateOf({ question: 'x', fields: { usd: 0.004 } }, LIMITS['desk-skills']).why, '$0.004 on top of $0.00 spent this month passes the monthly budget of $0.00');

// AC1: the limits come from desk-spend.mjs's spend rows and the ledger, not config rows.
const row = (id) => ROWS.find((r) => r.id === id);
t('AC1 the limits are desk-spend\'s rows, not config rows', [row('test-call-limit'), row('test-spend-month')], [undefined, undefined]);
{
  const ev = [{ kind: 'reserve', id: 'a', repo: 'bigbenjoman__voicepa', ticket: 'X', cents: 150, at: new Date().toISOString() }, { kind: 'settle', id: 'a', cents: 150, at: new Date().toISOString() }];
  t('AC1 limits and spend come from the spend rows and ledger, in USD', [limitsOf('bigbenjoman/voicepa', ev), limitsOf('desk-skills', [])],
    [{ perCallUsd: 0.1, monthlyUsd: 20, spentUsd: 1.5 }, { perCallUsd: 0.1, monthlyUsd: 0, spentUsd: 0 }]);
}
t('the rollout row is off, shadow or on, shadow unset', [askGateMode('off'), askGateMode('ON'), askGateMode(null), askGateMode('later'), row('ask-gate')?.default], ['off', 'on', 'shadow', 'shadow', 'shadow']);

// AC2, AC4, AC5: the shadow line keeps both results, and says when the text was wrong or the fields missing.
{
  const q = PARKS[0][2];
  const { fields } = parkFields(PARKS[0][3]);
  const line = shadowLine({ at: 'T', ticket: 'AA-187', question: q, fields, result: gateOf({ question: q, fields }, LIMITS['ai-agents']) });
  t('AC2 the log records a text false positive', [line.today, line.gate, line.agrees, line.text_false_positive, line.usd, line.capability], [BEN, NOT_BEN, false, true, 0.006, 'none']);
  const bare = shadowLine({ at: 'T', ticket: 'DS-546', question: PARKS[9][2], fields: {}, result: gateOf({ question: PARKS[9][2], fields: {} }, LIMITS['desk-skills']) });
  t('AC4 the log records that the fields were missing', [bare.fields_missing, bare.agrees, 'text_false_positive' in bare], [true, true, false]);
  const rec = shadowLine({ at: 'T', ticket: 'X', question: 'q', fields: { recommended: { chose: 'split' } }, unreadable: ['u'], result: gateOf({ question: 'q', fields: { recommended: { chose: 'split' } } }) });
  t('the log names the recommended option and anything unreadable', [rec.recommended, rec.unreadable], ['split', ['u']]);
}

// ---- DS-1168: the gate turned on -----------------------------------------------------------------
{
  const run = () => ({ bin: 'node', args: [] });
  const paidParams = { model: { type: 'string' }, max_tokens: { type: 'integer' }, purpose: { type: 'string' }, cents: { type: 'integer' } };
  const reg = createRegistry([
    { id: 'smoke-call', capability: 'capped-call', class: 'smoke', priced: true, bins: ['node'], params: paidParams, run },
    { id: 'top-up', capability: 'capped-call', class: 'purchase', priced: true, bins: ['node'], params: paidParams, run },
    { id: 'eval-run', capability: 'capped-call', class: 'eval', priced: true, bins: ['node'], params: paidParams, run },
    { id: 'compare-pass', capability: 'read', bins: ['node'], run },
    { id: 'record-fixture', capability: 'record', bins: ['node'], run },
  ]);
  const L = LIMITS.voicepa; // $0.10 a call, $20 a month, $4 spent
  const on = (question, fields = {}) => routeOf({ question, fields }, L, 'on', { registry: reg });
  const call = (id, cents) => `host action ${id} {"model": "m", "max_tokens": 10, "purpose": "record", "cents": ${cents}}`;

  // AC1: money words alone, with no gated handler, are not asked at on.
  const money = on('The Stripe webhook test costs about $0.006 in model spend. Run it? Not reached: the PR.');
  t('AC1 a park with money words and no handler is not asked at on', [money.asked, money.why], [false, 'it names no host action handler with a gated capability']);
  t('AC1 money words naming a read handler are not asked at on', on('The paid compare costs money: host action compare-pass {}').asked, false);
  t('AC1 a record handler is never gated', on('host action record-fixture {}').asked, false);
  t('AC1 at shadow the same park is routed as before', routeOf({ question: 'It costs $5. OK?', fields: {} }, L, 'shadow', { registry: reg }), null);

  // AC2: a capped-call handler is asked as the test-spend rows say.
  t('AC2 a capped call within the per-call limit and the budget is not asked', on(call('smoke-call', 8)).asked, false);
  t('AC2 a capped call over the per-call limit is asked', [on(call('smoke-call', 30)).asked, on(call('smoke-call', 30)).cls], [true, 'over-budget']);
  t('AC2 a capped call past the month\'s budget is asked', routeOf({ question: call('smoke-call', 5), fields: {} }, LIMITS['pr-ninja'], 'on', { registry: reg }).asked, true);
  t('AC2 a capped call of a class that always asks is asked', on(call('eval-run', 1)).asked, true);
  t('AC2 a capped call whose cents do not read is asked', on('host action smoke-call {"model": "m", "purpose": "record"}').asked, true);
  t('AC2 an unknown handler is no gated capability', on('host action nope {}').asked, false);

  // AC3: an acceptance-criterion change is asked at on; a stated capability only ever adds an ask.
  t('AC3 an ac-change is asked at on', [on('Every option breaks AC2 as worded. Which?', parkFields({ capability: 'ac-change' }).fields).asked], [true]);
  t('AC3 ac-change is a capability the park field reads', parkFields({ capability: 'AC-Change' }).fields.capability, 'ac-change');
  t('a stated ask-category capability is still asked at on', on('Which wording?', { capability: 'legal' }).asked, true);
  t('a stated capability of none does not make it asked', on('Which helper?', { capability: 'none' }).asked, false);

  // AC4: each always-ask class is asked at every mode, whatever the fields say.
  const ALWAYS = [
    ['a production deploy', 'Everything is merged; deploy it to production when you are ready?', {}, 'production-deploy'],
    ['a deploy capability', 'Shall I hand the redeploy to you?', { capability: 'deploy' }, 'production-deploy'],
    ['a production migration', 'The new column needs its migration run against prod after #812 merges.', {}, 'production-migration'],
    ['a production-migration capability', 'Apply it once #812 merges?', { capability: 'production-migration' }, 'production-migration'],
    ['spend over a budget', 'Recording the fixture would go over the monthly budget. Go ahead?', { capability: 'none' }, 'over-budget'],
    ['a stated spend over the per-call limit', 'One more call. Run it?', { usd: 0.3, capability: 'none' }, 'over-budget'],
    ['a purchase', 'The sandbox needs a phone number bought from Twilio. Buy one?', { capability: 'none' }, 'purchase'],
    ['a purchase handler', call('top-up', 1), {}, 'purchase'],
    ['a migration on the live database', 'Run the migration on the live database?', {}, 'production-migration'],
    ['a push to prod', 'All green. Push this to prod?', {}, 'production-deploy'],
    ['going live', 'The flag is ready. Go live tonight?', {}, 'production-deploy'],
    ['a production-first promote', 'On production, promote this build?', {}, 'production-deploy'],
    ['a production-first ship', 'production: ship it?', {}, 'production-deploy'],
    ['a production-first push', 'For prod, push the tag?', {}, 'production-deploy'],
    ['a subscription', 'The test needs us to subscribe to the paid plan. OK?', {}, 'purchase'],
  ];
  for (const [label, q, f, cls] of ALWAYS) {
    const got = ['off', 'shadow', 'on'].map((m) => routeOf({ question: q, fields: f }, L, m, { registry: reg }));
    t(`AC4 ${label} is asked at off, shadow and on`, got.map((r) => [r?.asked, r?.cls]), [[true, cls], [true, cls], [true, cls]]);
  }
  t('AC4 a purchase handler is asked for what it is, not its id', /makes a purchase call/.test(routeOf({ question: call('top-up', 1), fields: {} }, L, 'on', { registry: reg }).why), true);
  t('AC4 alwaysAsk names nothing for an ordinary park', alwaysAsk({ question: 'Which helper should the product spec use?', fields: {} }, L, { registry: reg }), null);
  t('AC4 "product" is not "prod"', alwaysAsk({ question: 'Deploy notes for the product page?', fields: {} }, L, { registry: reg }), null);

  // Word order and wording the always-ask words must still read.
  t('AC4 a production db push is asked whichever word comes first', [alwaysAsk({ question: 'Run production Prisma db push?', fields: {} }, L, { registry: reg })?.cls, alwaysAsk({ question: 'Run the db push on production?', fields: {} }, L, { registry: reg })?.cls, alwaysAsk({ question: 'Run the db pushes against production?', fields: {} }, L, { registry: reg })?.cls], ['production-migration', 'production-migration', 'production-migration']);
  t('AC4 creating a paid subscription is a purchase', alwaysAsk({ question: 'Create the paid subscription?', fields: {} }, L, { registry: reg })?.cls, 'purchase');
  t('AC4 a named vendor plan is a purchase, priced or not',
    ['Subscribe to Vercel Pro ($20/month)?', 'Subscribe to Vercel Pro?', 'Upgrade to the Vercel team plan?', 'Sign up for Resend at $20 per month?', 'Sign up for Fly.io at $20/month?'].map((question) => alwaysAsk({ question, fields: {} }, L, { registry: reg })?.cls),
    ['purchase', 'purchase', 'purchase', 'purchase', 'purchase']);
  t('AC4 a push to production is still a deploy', alwaysAsk({ question: 'Push the release to production?', fields: {} }, L, { registry: reg })?.cls, 'production-deploy');
  t('subscribing to webhook events is no purchase', alwaysAsk({ question: 'Should we subscribe to Stripe webhook events in the local fixture?', fields: {} }, L, { registry: reg }), null);
  t('a plan for the work is no purchase', alwaysAsk({ question: 'Create a plan for the refactor, or start the business logic first?', fields: {} }, L, { registry: reg }), null);

  // A park the gate asks on is the person's, whatever its clears-when: the pass, digest and needs-you
  // never read it as one a pass settles.
  const waitingPark = (gate) => ({ state: 'parked', park: { question: 'q', clears_when: { kind: 'pr-merged', pr: 8 }, ...(gate ? { gate } : {}) } });
  t('a park the gate asks on is not settled by a script', [settlesByScript(waitingPark(null)), settlesByScript(waitingPark({ asked: true, cls: 'purchase' })), settlesByScript(waitingPark({ asked: false }))], [true, false, true]);
  // Nor does the pass run the live read or host action an asked park waits on: the pass.mjs loops and
  // the report read it through waitingOnRead.
  const hostPark = (gate) => ({ state: 'parked', park: { question: 'q', clears_when: { kind: 'host-action', handler: 'gateway-broker', head: 'abc' }, ...(gate ? { gate } : {}) } });
  const readPark = (gate) => ({ state: 'parked', park: { question: 'q', clears_when: { kind: 'live-read', reads: ['gateway-models'], head: 'abc' }, ...(gate ? { gate } : {}) } });
  t('the pass runs no read or handler for a park the gate asks on',
    [waitingOnRead(hostPark(null)), waitingOnRead(hostPark({ asked: true, cls: 'ac-change' })), waitingOnRead(hostPark({ asked: false })), waitingOnRead(readPark(null)), waitingOnRead(readPark({ asked: true, cls: 'production-deploy' }))],
    [true, false, true, true, false]);

  // The shadow line records what on would do.
  const q = 'The smoke call costs $0.006. Run it?';
  const line = shadowLine({ at: 'T', ticket: 'X', question: q, fields: {}, result: gateOf({ question: q, fields: {} }, L), route: on(q) });
  t('the shadow line records what on would do', [line.today, line.on, wouldNotAsk(line)], [BEN, NOT_BEN, true]);
  // A line logged before `on` was kept beside it is read again: its old `gate` fell back to the same words.
  t('a line from before on was logged is routed again from its question',
    [wouldNotAsk({ today: BEN, gate: BEN, question: 'This test costs about $0.006. Run it?' }), wouldNotAsk({ today: BEN, gate: BEN, question: 'Deploy it to production?' }), wouldNotAsk({ today: NOT_BEN, gate: NOT_BEN, question: 'Which helper?' })],
    [true, false, false]);
  t('a line logged while the gate was on is not a disagreement', wouldNotAsk({ ...line, mode: 'on' }), false);
  const legacy = onOf({ today: BEN, gate: BEN, why: 'old', question: 'This test costs about $0.006. Run it?' });
  t('a line read again shows what on would do and why, not its old reading', [legacy.on, /^read again from its question: it names no host action/.test(legacy.why)], [NOT_BEN, true]);
  t('the shadow line records the mode the pass ran at', shadowLine({ at: 'T', ticket: 'X', question: q, fields: {}, result: gateOf({ question: q, fields: {} }, L), route: on(q), mode: 'on' }).mode, 'on');

  // AC5: on is refused while a would-not-ask disagreement has no review.
  const state = scratch('ask-gate-');
  try {
    t('AC5 on with no shadow log stands', effectiveMode(state, 'on'), { mode: 'on', refused: null });
    const lines = [
      { at: '2026-12-01T00:00:00Z', ticket: 'DS-1', today: BEN, gate: NOT_BEN, on: NOT_BEN, question: 'costs $1' },
      { at: '2026-12-01T00:00:00Z', ticket: 'DS-2', today: BEN, gate: BEN, on: BEN, question: 'deploy to prod' },
      { at: '2026-12-02T00:00:00Z', ticket: 'DS-3', today: BEN, gate: NOT_BEN, question: 'old line' },
    ];
    writeFileSync(join(state, LOG), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const refused = effectiveMode(state, 'on');
    t('AC5 on is refused, read as shadow, while a would-not-ask line is unreviewed', [refused.mode, /2 parks/.test(refused.refused)], ['shadow', true]);
    t('AC5 shadow and off are never refused', [effectiveMode(state, 'shadow'), effectiveMode(state, 'off')], [{ mode: 'shadow', refused: null }, { mode: 'off', refused: null }]);
    t('AC5 the unreviewed list is the would-not-ask lines', unreviewed(state).map((l) => l.ticket), ['DS-1', 'DS-3']);
    let err = null;
    try { recordReview(state, { at: '2026-12-01T00:00:00Z', ticket: 'DS-2', verdict: 'yes' }); } catch (e) { err = e.message; }
    t('AC5 a review needs a would-not-ask line', /no line/.test(err ?? ''), true);
    try { recordReview(state, { at: '2026-12-01T00:00:00Z', ticket: 'DS-1', verdict: 'maybe' }); } catch (e) { err = e.message; }
    t('AC5 a review is yes or no', /yes or no/.test(err ?? ''), true);
    recordReview(state, { at: '2026-12-01T00:00:00Z', ticket: 'DS-1', verdict: 'yes' });
    t('AC5 one review leaves one refusal', /1 park /.test(effectiveMode(state, 'on').refused ?? ''), true);
    recordReview(state, { at: '2026-12-02T00:00:00Z', ticket: 'DS-3', verdict: 'No', note: 'should have asked' });
    t('AC5 on stands once every disagreement is reviewed, a no included', effectiveMode(state, 'on'), { mode: 'on', refused: null });
    // A pass at on logs the parks it does not ask; they never turn on back off.
    appendFileSync(join(state, LOG), `${JSON.stringify(shadowLine({ at: '2026-12-03T00:00:00Z', ticket: 'DS-4', question: q, fields: {}, result: gateOf({ question: q, fields: {} }, L), route: on(q), mode: 'on' }))}\n`);
    t('AC5 a park not asked at on does not refuse on on the next pass', effectiveMode(state, 'on'), { mode: 'on', refused: null });
    t('AC5 the reviews are kept by line and ticket', readFileSync(join(state, REVIEWS), 'utf8').trim().split('\n').map((l) => { const r = JSON.parse(l); return [r.line_at, r.ticket, r.verdict]; }),
      [['2026-12-01T00:00:00Z', 'DS-1', 'yes'], ['2026-12-02T00:00:00Z', 'DS-3', 'no']]);
    mkdirSync(join(state, 'bad'));
    mkdirSync(join(state, 'bad', LOG));
    const closed = effectiveMode(join(state, 'bad'), 'on');
    t('AC5 a log that cannot be read refuses on', [closed.mode, /could not be read/.test(closed.refused ?? '')], ['shadow', true]);
  } finally { rmSync(state, { recursive: true, force: true }); }
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
