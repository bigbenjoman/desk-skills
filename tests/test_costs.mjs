// suite: cost sources (desk-env costs detect, propose, write, show) and what tokens cost in GBP
// layer: L2
// Cost sources: the AWS config and Vercel parsers on fixture output, the proposal that matches
// sources to names, the costs.md file, token bills in GBP at made-up tariffs, and the desk-env costs CLI against a fake gh, a local stand-in
// for the Vercel API and a scratch AWS config. Scratch directories only; nothing reads this computer.
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseAwsConfig, parseVercelTeams, parseVercelProjects, matchName, propose, parseEdits,
  renderCosts, parseCosts, readCosts, costsByName, costBill, cacheScenarios, atCacheShare, splitPlanFee,
} from '../desk/bin/costs.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');

// ---- fixtures: the Mac mini as measured, with the shapes the AWS config and the Vercel API use
const AWS = `[default]
region = eu-west-2

[profile voicepa-admin]
sso_session = ben
sso_account_id = 111111111111

[profile prninja-admin]
region = eu-west-2
[profile forewatt]
[profile yieldindex]
[profile fansurge]
[sso-session ben]
sso_start_url = https://example.awsapps.com/start
`;
const team = (id, slug, name, plan) => ({ id, slug, name, avatar: null, createdAt: 1700000000000, membership: { role: 'OWNER', confirmed: true }, billing: { plan } });
const TEAMS = { teams: [
  team('team_vpa', 'voice-pa', 'Voice PA', 'pro'),
  team('team_prn', 'pr-ninja', 'PR Ninja', 'pro'),
  team('team_blp', 'ben-lavenders-projects', "Ben Lavender's projects", 'hobby'),
  { slug: 'no-id' },
], pagination: { count: 4, next: null, prev: null } };
const project = (name) => ({ id: `prj_${name}`, name, accountId: 'x', framework: 'nextjs', updatedAt: 1700000000000 });
const PROJECTS = {
  team_vpa: [{ projects: [project('voicepa-web'), project('voicepa-admin')], pagination: { count: 2, next: 1699999999999, prev: null } },
    { projects: [project('voicepa-docs')], pagination: { count: 1, next: null, prev: null } }],
  team_prn: [{ projects: [project('pr-ninja')], pagination: { count: 1, next: null, prev: null } }],
  team_blp: [{ projects: [project('forewatt'), project('yield-index'), project('gygg-platform')], pagination: { count: 3, next: null, prev: null } }],
};
const REPOS = [
  { slug: 'bigbenjoman__voicepa', ghRepo: 'bigbenjoman/voicepa' },
  { slug: 'bigbenjoman__pr-ninja', ghRepo: 'bigbenjoman/pr-ninja' },
  { slug: 'bigbenjoman__forewatt', ghRepo: 'bigbenjoman/forewatt' },
  { slug: 'bigbenjoman__yield-index', ghRepo: 'bigbenjoman/yield-index' },
  { slug: 'bigbenjoman__gygg-platform', ghRepo: 'bigbenjoman/gygg-platform' },
  { slug: 'pranichealinguk__pranicuk', ghRepo: 'pranichealinguk/pranicuk' },
];

// ---- parsers
t('aws: default and every profile, no sso-session', parseAwsConfig(AWS).join(), 'default,voicepa-admin,prninja-admin,forewatt,yieldindex,fansurge');
t('aws: no config reads as no profiles', parseAwsConfig(null).length, 0);
const pt = parseVercelTeams(TEAMS);
t('vercel teams: id, slug and plan', pt.teams.map((x) => `${x.id}:${x.slug}:${x.plan}`).join(), 'team_vpa:voice-pa:pro,team_prn:pr-ninja:pro,team_blp:ben-lavenders-projects:hobby');
t('vercel teams: one without an id is skipped, not guessed', pt.skipped, 1);
t('vercel teams: no billing reads as unknown', parseVercelTeams({ teams: [{ id: 'a', slug: 'b' }] }).teams[0].plan, 'unknown');
t('vercel teams: a body with no teams is none', parseVercelTeams({ error: { code: 'forbidden' } }).teams.length, 0);
const pp = parseVercelProjects(PROJECTS.team_vpa[0]);
t('vercel projects: names and the next page', `${pp.projects.join()} ${pp.next}`, 'voicepa-web,voicepa-admin 1699999999999');

// ---- names
const names = ['voicepa', 'pr-ninja', 'forewatt', 'yield-index', 'gygg-platform', 'pranicuk'];
t('match: a profile with a role suffix', matchName('prninja-admin', names), 'pr-ninja');
t('match: a team slug with a hyphen', matchName('voice-pa', names), 'voicepa');
t('match: a profile without the hyphen', matchName('yieldindex', names), 'yield-index');
t('match: nothing for a name with no repo', matchName('fansurge', names), null);
t('match: the longest name wins', matchName('pr-ninja-pro', ['pr-ninja', 'pr-ninja-pro']), 'pr-ninja-pro');

// ---- the proposal (AC1, AC3, AC4, AC5)
const withProjects = pt.teams.map((x) => ({ ...x, projects: PROJECTS[x.id].flatMap((p) => p.projects.map((q) => q.name)) }));
const found = { repos: REPOS, login: 'bigbenjoman', vercel: { auth: '/a/auth.json', teams: withProjects, error: null }, aws: { path: '/a/config', profiles: parseAwsConfig(AWS), error: null } };
const TODAY = '2026-10-27';
const p1 = propose({ found, saved: null, today: TODAY });
const one = (p, id) => p.entries.find((e) => `${e.supplier}:${e.key}` === id);
t('AC1 every repo proposed against its name', one(p1, 'github:bigbenjoman/voicepa').name, 'voicepa');
t('AC1 a team that matches a name takes its projects', ['voice-pa/voicepa-web', 'voice-pa/voicepa-docs'].map((k) => one(p1, `vercel:${k}`).name).join(), 'voicepa,voicepa');
t('AC1 an AWS profile against its repo', `${one(p1, 'aws:voicepa-admin').name} ${one(p1, 'aws:prninja-admin').name} ${one(p1, 'aws:yieldindex').name}`, 'voicepa pr-ninja yield-index');
t('AC1 every source is new', p1.entries.every((e) => e.status === 'new'), true);
t('AC3 an unmatched profile gets its own name', one(p1, 'aws:fansurge').name, 'fansurge');
t('AC3 and no repo', one(p1, 'aws:fansurge').repo, null);
t('AC4 each project of a mixed team under its own name', ['forewatt', 'yield-index', 'gygg-platform'].map((k) => one(p1, `vercel:ben-lavenders-projects/${k}`).name).join(), 'forewatt,yield-index,gygg-platform');
t('AC4 and against its repo', one(p1, 'vercel:ben-lavenders-projects/gygg-platform').repo, 'bigbenjoman__gygg-platform');
t('AC5 a repo in another account: that account', one(p1, 'github:pranichealinguk/pranicuk').account, 'pranichealinguk');
t('AC5 and not readable', one(p1, 'github:pranichealinguk/pranicuk').readable, false);
t('AC5 a repo in the signed-in account is readable', one(p1, 'github:bigbenjoman/voicepa').readable, true);
t('gh signed out: readable unknown', one(propose({ found: { ...found, login: null }, saved: null, today: TODAY }), 'github:bigbenjoman/voicepa').readable, null);

// ---- edits (AC3, AC6, AC7)
const e1 = parseEdits(['--name', 'aws:default=voicepa', '--drop', 'vercel:voice-pa/voicepa-docs', '--actions-budget', '$40', '--credit', 'fansurge=1200.50@2027-03-31']);
const p2 = propose({ found, saved: null, edits: e1, today: TODAY });
t('edit: a source renamed takes that name and its repo', `${one(p2, 'aws:default').name} ${one(p2, 'aws:default').repo}`, 'voicepa bigbenjoman__voicepa');
t('edit: a dropped source is gone', one(p2, 'vercel:voice-pa/voicepa-docs'), undefined);
t('AC6 the actions budget in dollars', p2.budget.actionsUsd, 40);
t('AC7 a credit with its end and the day entered', JSON.stringify(one(p2, 'aws:fansurge').credit), '{"usd":1200.5,"ends":"2027-03-31","entered":"2026-10-27"}');
const threw = (f) => { try { f(); return 'no error'; } catch (e) { return e.message; } };
t('edit: an unknown source is refused', /no source aws:nope/.test(threw(() => propose({ found, saved: null, edits: parseEdits(['--name', 'aws:nope=x']), today: TODAY }))), true);
t('edit: a credit with no date is refused', /--credit wants/.test(threw(() => parseEdits(['--credit', 'fansurge=1200']))), true);
t('edit: an unknown option is refused', /unknown option/.test(threw(() => parseEdits(['--budget', '1']))), true);

// ---- the file (AC2, AC4, AC10)
const text = renderCosts(p2);
const back = parseCosts(text);
t('round trip: every source comes back', back.entries.length, p2.entries.length);
t('round trip: the same names', back.entries.map((e) => `${e.supplier}:${e.key}=${e.name}`).sort().join(), p2.entries.map((e) => `${e.supplier}:${e.key}=${e.name}`).sort().join());
t('AC2 a vercel row keeps the team id, slug and plan', /\| `forewatt` \| `bigbenjoman__forewatt` \| `team_blp` \| `ben-lavenders-projects` \| `hobby` \| `yes` \| `forewatt` \|/.test(text), true);
t('AC4 a team with one name is not shared', /\| `voicepa` \| `bigbenjoman__voicepa` \| `team_vpa` \| `voice-pa` \| `pro` \| `no` \| `voicepa-admin, voicepa-web` \|/.test(text), true);
t('AC3 a name with no repo is written as none', /\| `fansurge` \| `none` \| `fansurge` \| `1200.5` \| `2027-03-31` \| `2026-10-27` \|/.test(text), true);
t('no token anywhere: logins say where', /\| `vercel` \| `\/a\/auth.json` \|/.test(text), true);
const by = costsByName(back);
t('AC10 each name as data: vercel', JSON.stringify(by['yield-index'].vercel), '[{"teamId":"team_blp","team":"ben-lavenders-projects","plan":"hobby","shared":true,"projects":["yield-index"]}]');
t('AC10 each name as data: github', JSON.stringify(by.pranicuk.github), '[{"repo":"pranichealinguk/pranicuk","account":"pranichealinguk","readable":false}]');
t('AC10 each name as data: aws credit', by.fansurge.aws[0].credit.ends, '2027-03-31');
t('AC10 the budget', back.budget.actionsUsd, 40);
const missing = readCosts('/nonexistent/costs.md');
t('AC10 a missing file is no cost sources, not an error', `${missing.exists} ${missing.entries.length} ${missing.budget.actionsUsd}`, 'false 0 null');

// ---- a re-run (AC8)
const morePa = { ...found, aws: { ...found.aws, profiles: [...found.aws.profiles, 'newco-admin'] } };
const p3 = propose({ found: morePa, saved: back, today: '2026-11-01' });
t('AC8 saved sources keep their names', one(p3, 'aws:default').name, 'voicepa');
t('AC8 saved sources read as saved', one(p3, 'aws:default').status, 'saved');
t('AC8 a new profile is proposed', `${one(p3, 'aws:newco-admin').name} ${one(p3, 'aws:newco-admin').status}`, 'newco new');
t('AC8 a saved credit is kept', one(p3, 'aws:fansurge').credit.entered, '2026-10-27');
t('AC8 the saved budget is kept', p3.budget.actionsUsd, 40);
t('AC8 a dropped source comes back as new', one(p3, 'vercel:voice-pa/voicepa-docs').status, 'new');
const gone = propose({ found: { ...found, aws: { ...found.aws, profiles: ['default'] } }, saved: back, today: TODAY });
t('AC8 a saved profile no longer in the config is kept and said', one(gone, 'aws:fansurge').status, 'not found');
const unread = propose({ found: { ...found, vercel: { auth: '/a', teams: [], error: 'not signed in' } }, saved: back, today: TODAY });
t('AC8 a supplier that could not be read keeps its sources as saved', one(unread, 'vercel:ben-lavenders-projects/forewatt').status, 'saved');
const plan = propose({ found: { ...found, vercel: { ...found.vercel, teams: withProjects.map((x) => (x.id === 'team_vpa' ? { ...x, plan: 'enterprise' } : x)) } }, saved: back, today: TODAY });
t('AC8 a changed plan is refreshed and said', `${one(plan, 'vercel:voice-pa/voicepa-web').plan} ${one(plan, 'vercel:voice-pa/voicepa-web').status}`, 'enterprise changed');

// ---- comparable API costs in GBP. Every tariff, rate and token count is made up, and each expected bill
// was worked out by hand from the prices, not by the code under test.
const is = (name, got, want) => t(name, JSON.stringify(got), JSON.stringify(want));
const JAN = '2026-01-01T00:00:00Z', FEB = '2026-02-01T00:00:00Z', MAR = '2026-03-01T00:00:00Z';
const PRICES = { input: 4000000, cache_read: 200000, cache_write_5m: 5000000, cache_write_1h: 8000000, output: 20000000 };
const tariff = (more = {}) => ({ route: 'acme/glint-3', currency: 'USD', tax: 'exclusive', tax_rate: '0.2', from: JAN, to: null, source: 'made up', prices: PRICES, ...more });
const rate = (more = {}) => ({ currency: 'USD', gbp: '0.7543', from: JAN, to: null, source: 'made up', ...more });
const MIX = { input: 100000, cache_read: 800000, cache_write_5m: 60000, cache_write_1h: 40000, output: 50000, reasoning: 20000, reasoning_in_output: true };
const used = (more = {}) => ({ route: 'acme/glint-3', at: '2026-01-10T00:00:00Z', tokens: MIX, ...more });
const bill = (usage, more = {}) => costBill({ usage: [usage].flat(), tariffs: [tariff()], fx: [rate()], ...more });
const amounts = (b, field = 'amount') => Object.fromEntries(b.lines[0].charges.map((c) => [c.kind, c[field]]));

const runs = cacheScenarios({ usage: [used()], tariffs: [tariff()], fx: [rate()] });
is('GBP AC1 each kind of token is charged apart, in the tariff\'s currency', amounts(runs.measured),
  { input: '0.4', cache_read: '0.16', cache_write_5m: '0.3', cache_write_1h: '0.32', reasoning: '0.4', output: '0.6' });
// Of a 1,000,000-token prompt: $2.18 as measured, $4 + $1, $2 + $0.10 + $1, and $0.20 + $0.19 + $1.
is('GBP AC1 the measured bill and the 0%, 50% and 95% ones', Object.entries(runs).map(([k, b]) => [k, b.total.gbp.total]),
  [['measured', '1.644374'], ['cache_0', '3.7715'], ['cache_50', '2.33833'], ['cache_95', '1.048477']]);
is('GBP AC1 the same with 20% tax on top', Object.values(runs).map((b) => b.total.gbp_with_tax.total), ['1.9732488', '4.5258', '2.805996', '1.2581724']);
is('GBP a cached count that is not whole rounds down, and the prompt stays whole', atCacheShare({ input: 3, cache_read: 0, output: 1 }, 50), { input: 2, cache_read: 1, output: 1 });
is('GBP one token at a small price and a long rate loses no digit', bill(used({ tokens: { input: 1, cache_read: 0, output: 0 } }), { tariffs: [tariff({ prices: { input: 1 } })], fx: [rate({ gbp: '0.754312345678' })] }).total.gbp.total, '0.000000000000754312345678');

const plain = { ...MIX, reasoning: undefined, reasoning_in_output: undefined };
is('GBP AC2 reasoning the output counts is billed once: the bill is the one without the split', [bill(used()).total, amounts(bill(used({ tokens: plain }))).output], [bill(used({ tokens: plain })).total, '1']);
is('GBP AC2 reasoning reported beside the output is billed on top', ['reasoning', 'output'].map((k) => amounts(bill(used({ tokens: { ...MIX, reasoning_in_output: false } })))[k]), ['0.4', '1']);
is('GBP AC2 a reasoning price of its own is the one charged', amounts(bill(used(), { tariffs: [tariff({ prices: { ...PRICES, reasoning: 10000000 } })] })).reasoning, '0.2');
const whyOf = (b, kind) => b.lines[0].charges.find((c) => c.kind === kind).missing.amount ?? null;
is('GBP AC2 where nothing says whether output counts it, neither is known', ['reasoning', 'output', 'input'].map((k) => whyOf(bill(used({ tokens: { ...MIX, reasoning_in_output: null } })), k)), ['reasoning_basis_unknown', 'reasoning_basis_unknown', null]);
is('GBP AC2 more reasoning than the output that counts it is not believed', whyOf(bill(used({ tokens: { ...MIX, reasoning: 50001 } })), 'output'), 'reasoning_over_output');

const noFx = bill(used(), { fx: [] });
is('GBP AC3 with no rate the dollars are kept and the pounds are unknown, not zero', [amounts(noFx).input, amounts(noFx, 'gbp').input, noFx.total.gbp, noFx.unknown], ['0.4', null, { known: '0', total: null }, ['no_fx']]);
is('GBP AC3 a rate from another time is not used', [bill(used(), { fx: [rate({ from: FEB })] }).unknown, bill(used(), { fx: [rate({ to: '2026-01-10T00:00:00Z' })] }).unknown], [['no_fx'], ['no_fx']]);
is('GBP AC3 a tariff in pounds needs none', bill(used(), { tariffs: [tariff({ currency: 'GBP' })], fx: [] }).total.gbp.total, '2.18');
const partly = bill([used(), used({ route: 'acme/unpriced' })]);
is('GBP AC3 one line that cannot be costed leaves the total unknown and says what is known', [partly.total.gbp, partly.unknown], [{ known: '1.644374', total: null }, ['no_tariff']]);

const dearer = [tariff({ to: FEB }), tariff({ from: FEB, prices: { ...PRICES, input: 8000000 } })];
const rates = [rate({ to: FEB }), rate({ from: FEB, gbp: '0.8' })];
const both = bill([used(), used({ at: FEB })], { tariffs: dearer, fx: rates });
is('GBP AC3 each side of a change is costed at its own tariff and rate', both.lines.map((l) => [l.charges[0].amount, l.charges[0].gbp, l.basis.fx.gbp]), [['0.4', '0.30172', '0.7543'], ['0.8', '0.64', '0.8']]);
const across = used({ at: '2026-01-31T00:00:00Z', until: '2026-02-02T00:00:00Z' });
is('GBP AC3 tokens spent across a change are not put on either side of it', [bill(across, { tariffs: dearer }).unknown, bill(across, { fx: rates }).unknown, bill(across, { tariffs: dearer }).total.gbp], [['tariff_changed'], ['fx_changed'], { known: '0', total: null }]);
is('GBP AC3 two tariffs for one time are not chosen between', bill(used(), { tariffs: [tariff(), tariff({ to: MAR })] }).unknown, ['tariff_overlap']);
is('GBP AC3 a span its tariff only partly covers has none', bill(across, { tariffs: [tariff({ to: FEB })] }).unknown, ['no_tariff']);
const saved = JSON.parse(JSON.stringify(bill(used(), { fees: [{ name: 'plan', at: JAN, amount: 20000000, currency: 'USD', tax: 'exclusive', tax_rate: '0.2' }] })));
const rewritten = { tariffs: [tariff({ prices: { ...PRICES, input: 9000000 } })], fx: [rate({ gbp: '0.9' })] };
is('GBP AC3 a saved bill costed again after its tables were rewritten is the bill it was', costBill({ usage: saved.lines, fees: saved.fees, ...rewritten }), saved);
// $0.90 + $0.16 + $0.30 + $0.32 + $1 = $2.68, at 0.9.
is('GBP AC3 the same usage with no saved basis is costed at the rewritten ones', bill(used(), rewritten).total.gbp.total, '2.412');
const unpriced = JSON.parse(JSON.stringify(noFx));
is('GBP AC3 a line saved with no rate stays unknown until there is one, then keeps its tariff', [costBill({ usage: unpriced.lines, ...rewritten, fx: [] }).unknown, costBill({ usage: unpriced.lines, ...rewritten, fx: [rate()] }).total.gbp.total], [['no_fx'], '1.644374']);

is('GBP a fee is a charge of its own, beside the tokens', [saved.by_kind.fixed_fee.gbp.total, saved.by_kind.input.gbp.total, saved.total.gbp.total], ['15.086', '0.30172', '16.730374']);
const taxed = bill([used(), used({ route: 'acme/taxed' })], { tariffs: [tariff(), tariff({ route: 'acme/taxed', tax: 'inclusive', tax_rate: null })] });
is('GBP amounts before and after tax are added up only with tax', [taxed.total.gbp, taxed.total.gbp_with_tax.total, taxed.unknown], [{ known: null, total: null }, '3.6176228', ['mixed_tax_basis']]);
is('GBP a tariff whose tax basis is not known has no figure with tax', [bill(used(), { tariffs: [tariff({ tax: null, tax_rate: null })] }).total.gbp_with_tax.total, bill(used(), { tariffs: [tariff({ tax_rate: null })] }).unknown], [null, ['tax_unknown']]);
is('GBP a count that was never read is unknown', [whyOf(bill(used({ tokens: { input: null, cache_read: 0, output: 1 } })), 'input'), whyOf(bill(used({ tokens: { input: 1, cache_read: 0 } })), 'output')], ['tokens_unknown', 'tokens_unknown']);
is('GBP cache writes of a lifetime nobody recorded are unknown, and none are nothing', [5, 0].map((n) => whyOf(bill(used({ tokens: { input: 1, cache_read: 0, cache_write: n, output: 1 } })), 'cache_write')), ['no_price', null]);
const tiered = { tariffs: [tariff({ over: { above: 999999, prices: { ...PRICES, input: 8000000 } } })] };
is('GBP a long prompt\'s prices are for one request past the threshold', [amounts(bill(used({ requests: 1 }), tiered)).input, whyOf(bill(used(), tiered), 'input'), amounts(bill(used({ tokens: { ...MIX, input: 99999 } }), tiered)).input], ['0.8', 'tier_unknown', '0.399996']);
is('GBP a tariff that is not sound is refused', [{ tax: undefined }, { prices: { input: 0.5 } }, { prices: { inputs: 1 } }, { to: JAN }].map((x) => /not a sound tariff/.test(threw(() => bill(used(), { tariffs: [tariff(x)] })))), [true, true, true, true]);
is('GBP and so is a rate', ['0', '7e-1', 0.75].map((gbp) => /not a sound exchange rate/.test(threw(() => bill(used(), { fx: [rate({ gbp })] })))), [true, true, true]);
is('GBP and usage with a kind of token no tariff has, or no route', [{ tokens: { ...MIX, cache_write_5min: 5 } }, { route: undefined }].map((x) => /not a sound usage/.test(threw(() => bill(used(x))))), [true, true]);
const NO_ZONE = '2026-01-10T00:00:00';
is('GBP a time with no zone is not a time', [bill(used({ at: NO_ZONE })).unknown, /not a sound tariff/.test(threw(() => bill(used(), { tariffs: [tariff({ from: NO_ZONE })] })))], [['time_unknown'], true]);
const beside = cacheScenarios({ usage: [used({ tokens: { input: 1, cache_read: 0, output: 1, reasoning_in_output: false } })], tariffs: [tariff()], fx: [rate()] });
const planFee = { name: 'acme plan', at: JAN, amount: 100, currency: 'USD', tax: null, tax_rate: null };
is('DS-1876 AC1 a plan fee is split once: the parts add up to it, in dollars and in pounds', splitPlanFee({ fee: planFee, fx: [rate({ gbp: '0.5' })], weights: [1, 1, 1] }), { currency: 'USD', amount: [34, 33, 33], gbp: [17, 17, 16], missing: { gbp_with_tax: 'tax_unknown' } });
is('DS-1876 what is left over goes to the largest remainder', splitPlanFee({ fee: planFee, weights: [1, 6, 0, 0.5] }).amount, [13, 80, 0, 7]);
is('DS-1876 with no rate the pounds are unknown, not zero', [splitPlanFee({ fee: planFee, weights: [1] })].map((r) => [r.amount, r.gbp, r.missing.gbp]), [[[100], null, 'no_fx']]);
is('DS-1876 AC2 with nothing to split by there is no split', splitPlanFee({ fee: planFee, weights: [0, 0] }).amount, null);
is('DS-1876 a weight that is no number is refused', /not weights/.test(threw(() => splitPlanFee({ fee: planFee, weights: [1, null] }))), true);
is('GBP reasoning said to be beside the output but not counted is unknown, at every cache share', Object.values(beside).map((b) => [whyOf(b, 'reasoning'), whyOf(b, 'output'), b.total.gbp.total]), Array(4).fill(['tokens_unknown', null, null]));

// ---- the CLI, end to end (AC1, AC2, AC6, AC8, AC9)
const T = scratch('desk-costs-');
const server = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.headers.authorization !== 'Bearer vercel-fixture-token') return send(403, { error: { code: 'forbidden' } });
  if (u.pathname === '/v2/teams') return send(200, TEAMS);
  if (u.pathname === '/v9/projects') return send(200, PROJECTS[u.searchParams.get('teamId')]?.[u.searchParams.get('until') ? 1 : 0] ?? { projects: [] });
  return send(404, {});
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
try {
  for (const r of REPOS) {
    mkdirSync(join(T, 'config', 'repos', r.slug), { recursive: true });
    writeFileSync(join(T, 'config', 'repos', r.slug, 'config.md'), `## 0. Repo\n\n| Field | Value | Notes |\n|---|---|---|\n| GitHub repo | \`${r.ghRepo}\` | x |\n`);
  }
  mkdirSync(join(T, 'bin'));
  writeFileSync(join(T, 'bin', 'gh'), '#!/bin/sh\n[ "$1 $2" = "api user" ] && echo bigbenjoman\n');
  chmodSync(join(T, 'bin', 'gh'), 0o755);
  writeFileSync(join(T, 'aws'), AWS);
  writeFileSync(join(T, 'auth.json'), JSON.stringify({ token: 'vercel-fixture-token' }));
  const costs = join(T, 'config', 'costs.md');
  const env = { ...process.env, PATH: `${join(T, 'bin')}:${process.env.PATH}`, HOME: T, DESK_CONFIG_ROOT: join(T, 'config'),
    DESK_COSTS: costs, DESK_VERCEL_AUTH: join(T, 'auth.json'), DESK_VERCEL_API: `http://127.0.0.1:${server.address().port}`, AWS_CONFIG_FILE: join(T, 'aws') };
  for (const k of ['DESK_CONFIG', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_MACHINE', 'DESK_AUTOPILOT_WORKER']) delete env[k];
  const cli = (...a) => new Promise((res) => execFile('node', [join(BIN, 'desk-env-cli.mjs'), 'costs', ...a], { env, cwd: T, encoding: 'utf8' },
    (err, stdout, stderr) => res({ rc: err ? err.code ?? 1 : 0, out: stdout + stderr })));

  let r = await cli('show');
  t('AC10 show with no file: no cost sources, exit 0', `${r.rc} ${/^no cost sources/.test(r.out)}`, '0 true');
  r = await cli('detect');
  t('detect: the gh login', /github \(gh signed in as bigbenjoman\)/.test(r.out), true);
  t('detect: a team, its plan and every page of projects', /voice-pa\s+team_vpa\s+plan pro\s+projects: voicepa-web, voicepa-admin, voicepa-docs/.test(r.out), true);
  t('detect: the token is never printed', r.out.includes('vercel-fixture-token'), false);
  t('detect: AWS profiles', /\n {2}fansurge\n/.test(r.out), true);
  r = await cli('propose', '--actions-budget', '50');
  t('AC1 propose: shown against names', /fansurge\s+none \(no repo in desk\)\s+aws:fansurge/.test(r.out), true);
  t('AC4 propose: the shared plan said', r.out.includes('vercel team ben-lavenders-projects bills more than one name'), true);
  t('AC9 propose writes nothing', existsSync(costs), false);
  r = await cli('write', '--actions-budget', '50', '--credit', 'fansurge=900@2027-01-31');
  t('AC2 write: written', `${r.rc} ${existsSync(costs)}`, '0 true');
  const saved = readCosts(costs);
  t('AC6 write: the budget stored', saved.budget.actionsUsd, 50);
  t('AC2 write: every name', Object.keys(costsByName(saved)).sort().join(), 'default,fansurge,forewatt,gygg-platform,pr-ninja,pranicuk,voicepa,yield-index');
  const before = readFileSync(costs, 'utf8');
  writeFileSync(join(T, 'aws'), `${AWS}[profile newco]\n`);
  r = await cli('propose');
  t('AC8 re-run: the new profile proposed', /newco\s+none \(no repo in desk\)\s+aws:newco\s+no credit entered\s+new/.test(r.out), true);
  t('AC8 re-run: the saved credit shown', /aws:fansurge\s+credit \$900 until 2027-01-31/.test(r.out), true);
  t('AC8 re-run: nothing changes until confirmed', readFileSync(costs, 'utf8'), before);
  r = await cli('show', '--json');
  t('AC10 show --json: each name as data', JSON.parse(r.out).names.voicepa.vercel[0].team, 'voice-pa');
  r = await cli('write', '--drop', 'aws:newco');
  t('write again keeps a backup', existsSync(`${costs}.bak`), true);
  t('write again keeps the budget', readCosts(costs).budget.actionsUsd, 50);
  writeFileSync(join(T, 'auth.json'), '{}');
  r = await cli('propose');
  t('vercel signed out: said, and saved teams kept', `${/warning: vercel: not signed in/.test(r.out)} ${/voice-pa\/voicepa-web\s+team voice-pa \(team_vpa\), plan pro\s+saved/.test(r.out)}`, 'true true');
  r = await cli('write', '--name', 'aws:nope=x');
  t('write: an unknown source is refused and nothing written', `${r.rc !== 0} ${/no source aws:nope/.test(r.out)}`, 'true true');
} finally {
  server.close();
  rmSync(T, { recursive: true, force: true });
}

console.log(fails ? `${fails} FAILED` : 'all cost source checks passed');
process.exit(fails ? 1 : 0);
