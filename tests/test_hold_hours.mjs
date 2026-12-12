// suite: hold hours (each shipped ticket's hours held by usage cause, the person's minutes per park and per escape, and the Codex and OpenCode Go allowance per shipped ticket)
// layer: L1
// covers: desk/bin/hold-hours.mjs desk/bin/stuck-time.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import * as H from '../desk/bin/hold-hours.mjs';
import { USAGE_CAUSES as U, usageHoldCause } from '../desk/bin/stuck-time.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = JSON.stringify;
const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const HOUR = 3_600_000;
const at = (hoursAgo) => new Date(NOW - hoursAgo * HOUR).toISOString();

// The cause a usage spawn hold records for each held ticket.
t('a 5-hour limit on the login', usageHoldCause({ type: 'five_hour' }), U.login);
t('a weekly limit on the login', usageHoldCause({ type: 'seven_day', paced: true }), U.login);
t('a limit scoped to one model', usageHoldCause({ type: 'seven_day_opus' }), U.model);
t('pacing with no limit met', usageHoldCause({ paced: true }), U.pacing);
t('new work already on the fallback, held there too', usageHoldCause({ paced: true, bothLogins: true }), U.both);
t('an escalation try waiting to start', usageHoldCause({ type: 'five_hour', bothLogins: true, escalation: true }), U.escalation);

// AC1: five tickets each held by one cause, one by two, one by a cause recorded before the split.
const intervals = [
  { key: 'DS-1', cause: U.login, start: at(100), end: at(96) },
  { key: 'DS-1', cause: U.login, start: at(98), end: at(94) }, // overlaps the first: 6h, not 8h
  { key: 'DS-2', cause: U.model, start: at(90), end: at(87) },
  { key: 'DS-3', cause: U.pacing, start: at(80), end: at(78) },
  { key: 'DS-3', cause: U.both, start: at(78), end: at(77) },
  { key: 'DS-4', cause: U.escalation, start: at(70), end: at(69.5) },
  { key: 'DS-5', cause: 'usage', start: at(60), end: at(59) },
  { key: 'DS-5', cause: 'collision', start: at(59), end: at(50) }, // not a usage hold
  { key: 'DS-6', cause: U.login, start: at(30), end: null }, // still open, ticket not shipped
  { key: 'DS-7', cause: U.login, start: at(900), end: at(890) }, // before its own admission
];
const tickets = [
  { key: 'DS-1', added_at: at(120), merged_at: at(10) }, { key: 'DS-2', added_at: at(120), merged_at: at(10) },
  { key: 'DS-3', added_at: at(120), merged_at: at(10) }, { key: 'DS-4', added_at: at(120), merged_at: at(10) },
  { key: 'DS-5', added_at: at(120), merged_at: at(10) }, { key: 'DS-6', added_at: at(120) },
  { key: 'DS-7', added_at: at(200), merged_at: at(10) }, { key: 'DS-8', added_at: at(2000), merged_at: at(24 * 40) },
];
const shipped = H.shippedIn(tickets, { from: NOW - H.WINDOW_DAYS * 24 * HOUR, to: NOW });
t('shipped: merged inside the window only', j(shipped.map((s) => s.key).sort()), j(['DS-1', 'DS-2', 'DS-3', 'DS-4', 'DS-5', 'DS-7']));
const per = Object.fromEntries(H.ticketHolds(intervals, shipped, NOW).map((x) => [x.key, x.hours]));
t('AC1 login usage, overlapping intervals once', per['DS-1'][U.login], 6);
t('AC1 a model-scoped limit', per['DS-2'][U.model], 3);
t('AC1 pacing and both logins split on one ticket', j([per['DS-3'][U.pacing], per['DS-3'][U.both]]), j([2, 1]));
t('AC1 an escalation wait', per['DS-4'][U.escalation], 0.5);
t('AC1 a hold before the cause split stays apart, a collision is no usage hold', j(per['DS-5']), j({ usage: 1 }));
t('AC1 time before its admission is not counted', j(per['DS-7']), j({}));

const repo = { slug: 'acme__web', name: 'web', tickets, asks: [], answered: [] };
const f = H.holdFigures({ repos: [repo], intervals: () => intervals, now: NOW });
const row = (c) => f.causes.find((x) => x.cause === c);
t('AC1 every cause a row, in order', j(f.causes.map((c) => c.cause)), j([U.login, U.model, U.pacing, U.both, U.escalation]));
t('AC1 login row: hours, tickets and per shipped ticket', j([row(U.login).hours, row(U.login).tickets, row(U.login).per_ticket]), j([6, 1, 1]));
t('AC1 the unsplit row is apart', j([f.unsplit.hours, f.unsplit.tickets]), j([1, 1]));
t('AC1 tickets held longest first, with each cause', j(f.tickets.map((x) => [x.key, x.total])), j([['DS-1', 6], ['DS-2', 3], ['DS-3', 3], ['DS-5', 1], ['DS-4', 0.5]]));

// AC4: a cause with no holds in the window is null with its reason, never 0.
const quiet = H.holdFigures({ repos: [repo], intervals: () => intervals.filter((e) => e.cause !== U.model), now: NOW });
t('AC4 a cause with no holds has no hours', quiet.causes.find((c) => c.cause === U.model).hours, null);
t('AC4 and says why', quiet.causes.find((c) => c.cause === U.model).reason, H.NO_HOLDS);
const none = H.holdFigures({ repos: [{ ...repo, tickets: [] }], intervals: () => intervals, now: NOW });
t('AC4 no ticket shipped: every cause says so', j(none.causes.map((c) => c.reason)), j(Array(5).fill(H.NO_SHIPPED)));
t('AC4 no ticket shipped: the person and allowance say so too', j([none.person.parks.reason, none.allowance.codex.reason]), j([H.NO_SHIPPED, H.NO_SHIPPED]));

// AC2: the person's minutes per park and per escape from the items' own timestamps.
const asks = [
  { key: 'DS-1', since: at(50), raised_at: at(50), presented: [{ via: 'digest', at: at(40) }, { via: 'push', at: at(45) }], answered: { by: 'person', at: at(44.5) } },
  { key: 'DS-2', since: at(30), raised_at: at(30), presented: [], answered: { by: 'person', at: at(29) } },
  { key: 'DS-3', since: at(30), raised_at: at(30), presented: [], answered: { by: 'decider', at: at(29) } }, // not the person's
  { key: 'DS-6', since: at(30), raised_at: at(30), presented: [], answered: { by: 'person', at: at(29) } }, // not shipped
  { key: 'DS-4', since: at(30), raised_at: at(30), presented: [] }, // never answered
];
const answered = [
  { id: 1, text: 'sign in', at: at(20), until: ['DS-1', 'DS-2'], by: 'person', answered_at: at(19.75) },
  { id: 2, text: 'choose', at: at(20), until: ['DS-3'], by: 'default', answered_at: at(10) },
  { id: 3, text: 'no ticket', at: at(20), by: 'person', answered_at: at(19) },
];
const p = H.holdFigures({ repos: [{ ...repo, asks, answered }], intervals: () => [], now: NOW }).person;
t('AC2 a park: from its first presentation to the answer, and from raising with none', j([p.parks.n, p.parks.minutes, p.parks.per_item]), j([2, 90, 45]));
t('AC2 parks over tickets', p.parks.tickets, 2);
t('AC2 an escape: from its asking to its answer, once per ticket it names', j([p.escapes.n, p.escapes.minutes, p.escapes.per_item, p.escapes.tickets]), j([2, 30, 15, 2]));
const noAns = H.holdFigures({ repos: [{ ...repo, asks: [], answered: [] }], intervals: () => [], now: NOW }).person;
t('AC2 none answered: no data, with why', j([noAns.parks.per_item, noAns.parks.reason, noAns.escapes.reason]), j([null, H.NO_PARKS, H.NO_ESCAPES]));
const offLedger = H.holdFigures({ repos: [{ ...repo, asks: [], answered: [], ledger: false }], intervals: () => [], now: NOW }).person;
t('AC2 the ledger lever off: parks say their answers are not recorded', offLedger.parks.reason, H.NO_LEDGER);

// AC3: each subscription's own 7-day reading, its rise since its previous line, counted to the ticket.
const line = (ticket, endedHoursAgo, allowance) => ({ repo: 'acme__web', ticket, ended_at: at(endedHoursAgo), allowance });
const reading = (name, seven, hoursAgo) => ({ name, five_hour: null, seven_day: seven, at: at(hoursAgo) });
const lines = [
  line('DS-9', 60, { codex: [reading('c1', 10, 60)] }), // the first reading: nothing to rise from
  line('DS-1', 50, { codex: [reading('c1', 14, 50)] }),
  line('DS-2', 40, { codex: [reading('c1', 3, 40)], 'opencode-go': [reading('go1', 20, 40)] }), // a reset: 3 used
  line('DS-2', 30, { codex: [reading('c1', 5, 30)], 'opencode-go': [reading('go1', 26, 30)] }),
  line('DS-3', 20, null),
];
const uses = H.allowanceUse(lines);
t('AC3 rises since each subscription\'s previous line', j(uses.map((u) => [u.ticket, u.vendor, u.points])),
  j([['DS-9', 'codex', null], ['DS-1', 'codex', 4], ['DS-2', 'codex', 3], ['DS-2', 'opencode-go', null], ['DS-2', 'codex', 2], ['DS-2', 'opencode-go', 6]]));
const a = H.holdFigures({ repos: [repo], intervals: () => [], lines, now: NOW }).allowance;
t('AC3 Codex per shipped ticket that used it', j([a.codex.tickets, a.codex.measured, a.codex.points, a.codex.per_ticket]), j([2, 2, 9, 4.5]));
t('AC3 OpenCode Go: a ticket with no earlier reading is unknown, never 0', j([a['opencode-go'].tickets, a['opencode-go'].unknown, a['opencode-go'].per_ticket, a['opencode-go'].reason]), j([1, 1, null, H.NO_READING]));

// The intervals are read from the repo's own stuck-intervals.jsonl.
const root = scratch('hold-hours-');
mkdirSync(join(root, 'acme__web'), { recursive: true });
writeFileSync(join(root, 'acme__web', 'stuck-intervals.jsonl'), `${JSON.stringify({ key: 'DS-1', batch: null, cause: U.pacing, start: at(5), end: at(4), recorded: at(4) })}\nnot json\n`);
t('repoIntervals reads the repo\'s file, a bad line skipped', j(H.repoIntervals(root)('acme__web').map((e) => e.cause)), j([U.pacing]));
t('repoIntervals: none for a repo with no file', H.repoIntervals(root)('acme__none').length, 0);

process.exit(fails ? 1 : 0);
