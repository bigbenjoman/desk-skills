#!/usr/bin/env node
// The spend ledger for paid test calls: a reservation is taken before each call and settled with its
// actual cost after it, so no race and no command that makes several calls can spend past a budget.
// Desk's own model usage (workers, decider, review) is not counted here.
//
//   desk-spend.mjs reserve <repo> <ticket> <cents>   grant a reservation: prints {"id", "cents", ...}
//   desk-spend.mjs settle <id> <cents>               record a reservation's actual cost
//   desk-spend.mjs status [<repo>]                   month-to-date and today's spend per repo
//
// A reservation is checked against, in order: a freeze on the repo for today, the repo's spend row
// (a row with no daily brake is refused, naming it), a monthly budget of $0, the repo's per-call limit,
// its daily brake, its monthly budget, and this computer's monthly ceiling (the machine profile's
// `spend-ceiling-usd` row; unset is refused, naming it). Every check and the write run under one lock
// on the ledger, so two reservations that together pass a limit cannot both be granted. A refusal
// exits REFUSED_EXIT with one line on stderr starting `desk-spend: refused: `, naming the limit, which a
// paid host action handler passes on (host-actions.mjs spendRefusal) so the work stops with one ask.
//
// The ledger is one file per computer, <dir>/ledger.jsonl (DESK_SPEND_DIR overrides
// ~/.desk-autopilot/spend), one JSON line per event: reserve {id, repo, ticket, cents} and settle {id,
// cents, freeze?: {repo, day}}. A settle that freezes carries the freeze in the same line, so no crash
// between two writes can record the overrun without its freeze (a standalone freeze {repo, day} line is
// still read). A settled reservation counts at its actual cost. One not settled within
// UNSETTLED_MS counts at its reserved size, and a late settle never lowers it: an expiry can never free budget that was really spent. An actual cost
// over FREEZE_RATIO times its reservation freezes the repo for the rest of the day. The daily drift check
// (spend-check.mjs) writes check {repo, day, ledger, provider | why, freeze?: {repo, day, reason: 'drift'}}:
// a day's ledger total against provider usage, freezing the repo for the rest of the check's day when they
// differ by more than DRIFT_CENTS. Days and months are UTC, as provider usage is. Budgets are never raised
// by desk.
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withDirLock } from './dir-lock.mjs';
import { SPEND_CEILING_KEY, benchSettingError } from './machine.mjs';

export const UNSETTLED_MS = 30 * 60 * 1000;
export const FREEZE_RATIO = 1.5;
export const DRIFT_CENTS = 50;
export const REFUSED_EXIT = 3;
export const REFUSED_PREFIX = 'desk-spend: refused: ';

// Each repo's spend row, in cents: its monthly budget, its daily brake (a quarter of the budget) and its
// per-call limit: $44 a month across both computers, never raised by desk. A repo not named here gets
// DEFAULT_ROW: no budget at all.
const PER_CALL = 10;
export const DEFAULT_ROW = Object.freeze({ monthly: 0, daily: 0, perCall: PER_CALL });
export const SPEND_ROWS = Object.freeze({
  voicepa: Object.freeze({ monthly: 2000, daily: 500, perCall: PER_CALL }),
  'pr-ninja': Object.freeze({ monthly: 1200, daily: 300, perCall: PER_CALL }),
  'ai-agents': Object.freeze({ monthly: 500, daily: 125, perCall: PER_CALL }),
  'studia-zendesk': Object.freeze({ monthly: 300, daily: 75, perCall: 25 }),
  'studia-web': Object.freeze({ monthly: 200, daily: 50, perCall: PER_CALL }),
  'gygg-platform': Object.freeze({ monthly: 100, daily: 25, perCall: PER_CALL }),
  forewatt: Object.freeze({ monthly: 100, daily: 25, perCall: PER_CALL }),
  'desk-skills': DEFAULT_ROW,
});

// A repo as the rows name it: `owner__name` (a desk slug) or `owner/name` reads as `name`.
export const repoName = (repo) => String(repo ?? '').trim().split(/__|\//).pop().toLowerCase();
export const spendRow = (repo, rows = SPEND_ROWS) => rows[repoName(repo)] ?? DEFAULT_ROW;

export const spendDir = () => process.env.DESK_SPEND_DIR || join(homedir(), '.desk-autopilot', 'spend');
export const ledgerFile = (dir = spendDir()) => join(dir, 'ledger.jsonl');
// Each repo's usage source (spend-check.mjs says what an entry holds), keyed as the spend rows name it.
export const sourcesFile = (dir = spendDir()) => join(dir, 'sources.json');
export function readSources(file = sourcesFile()) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${file} is not a JSON object of repos`);
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [repoName(k), v]));
}
const lockDir = (dir) => join(dir, 'ledger.lock');

export const utcDay = (d) => new Date(d).toISOString().slice(0, 10);
export const utcMonth = (d) => new Date(d).toISOString().slice(0, 7);
export const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

export function readLedger(file = ledgerFile()) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return text.split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

// Each reservation with what it counts at `now`: [{ id, repo, ticket, at, reserved, settled, counts,
// state: settled | open | unsettled }]. Open is still inside UNSETTLED_MS; unsettled is past it.
export function reservations(events, now = Date.now()) {
  const byId = new Map();
  for (const e of events) {
    if (e.kind === 'reserve') byId.set(e.id, { id: e.id, repo: e.repo, ticket: e.ticket, at: e.at, reserved: e.cents, settled: null, settledAt: null });
    else if (e.kind === 'settle' && byId.has(e.id) && byId.get(e.id).settled == null) Object.assign(byId.get(e.id), { settled: e.cents, settledAt: e.at });
  }
  return [...byId.values()].map((r) => {
    const deadline = Date.parse(r.at) + UNSETTLED_MS;
    const late = r.settled != null && Date.parse(r.settledAt) > deadline;
    if (r.settled != null && !late) return { ...r, counts: r.settled, state: 'settled' };
    if (r.settled != null) return { ...r, counts: Math.max(r.reserved, r.settled), state: 'unsettled' };
    return { ...r, counts: r.reserved, state: now > deadline ? 'unsettled' : 'open' };
  });
}

const freezeOf = (e) => (e.kind === 'freeze' ? e : e.kind === 'settle' || e.kind === 'check' ? e.freeze : null);
// The repo's freeze for the day of `now`, or null; a drift freeze ranks first, as its reason is the one
// that needs looking into.
export function freezeToday(events, repo, now = Date.now()) {
  const found = events.map(freezeOf).filter((f) => !!f && f.repo === repoName(repo) && f.day === utcDay(now));
  return found.find((f) => f.reason === 'drift') ?? found[0] ?? null;
}
export const frozenToday = (events, repo, now = Date.now()) => !!freezeToday(events, repo, now);

// A settled cost may be a fraction of a cent. Settle records it rounded up to a whole UNITS_PER_CENT unit
// (a token-priced cost such as 0.01851 cents is kept as 0.0186: spend is never under-counted), so totals
// are summed as whole units, never as floating cents: a float sum drifts past a limit the true sum meets
// exactly.
export const UNITS_PER_CENT = 10_000;
const units = (cents) => Math.round(cents * UNITS_PER_CENT);
// The float noise allowance keeps a cost already in whole units (4.0001 is 40000.99999… units) from
// rounding up a unit it does not have.
export const upToUnit = (cents) => Math.ceil(cents * UNITS_PER_CENT - 1e-6) / UNITS_PER_CENT;

// What each repo has spent, in cents, this UTC month and today: { [repo]: { month, today, rows } }, and
// the machine's month total.
export function totals(events, now = Date.now()) {
  const month = utcMonth(now);
  const day = utcDay(now);
  const sums = {};
  let machine = 0;
  for (const r of reservations(events, now)) {
    if (utcMonth(r.at) !== month) continue;
    const t = (sums[r.repo] ??= { month: 0, today: 0, rows: 0 });
    const u = units(r.counts);
    t.month += u;
    t.rows += 1;
    if (utcDay(r.at) === day) t.today += u;
    machine += u;
  }
  const repos = Object.fromEntries(Object.entries(sums).map(([name, t]) =>
    [name, { month: t.month / UNITS_PER_CENT, today: t.today / UNITS_PER_CENT, rows: t.rows }]));
  return { repos, machine: machine / UNITS_PER_CENT };
}

// This computer's monthly ceiling from the profile value `raw`: { units, cents }, in whole ledger units
// and in cents, or { why } when it is unset or not a number of dollars. The decimal is read digit by
// digit and anything finer than a unit dropped, so the ceiling is never rounded up past what was set.
export function ceilingCents(raw) {
  if (raw == null || String(raw).trim() === '') return { why: `the machine profile has no \`${SPEND_CEILING_KEY}\` row: set this computer's monthly ceiling with desk-env machine set ${SPEND_CEILING_KEY}=<dollars>` };
  const bad = benchSettingError(SPEND_CEILING_KEY, raw);
  if (bad) return { why: `the machine profile's ${bad}` };
  const [whole, frac = ''] = String(raw).trim().split('.');
  const unitsPerDollar = 100 * UNITS_PER_CENT;
  const places = String(unitsPerDollar).length - 1;
  const u = Number(whole) * unitsPerDollar + Number(frac.slice(0, places).padEnd(places, '0')); // cut-ok: digits
  return { units: u, cents: u / UNITS_PER_CENT };
}

// Whether a reservation of `cents` for `repo` may be granted against `events` at `now`: null, or the
// refusal naming the limit it would pass.
export function refusal({ repo, cents, events, now = Date.now(), rows = SPEND_ROWS, ceiling }) {
  const name = repoName(repo);
  const row = spendRow(name, rows);
  const frozen = freezeToday(events, name, now);
  if (frozen?.reason === 'drift') return `${name} is frozen for the rest of ${utcDay(now)} (UTC): spend drift: ${frozen.detail}`;
  if (frozen) return `${name} is frozen for the rest of ${utcDay(now)} (UTC): a call cost over ${FREEZE_RATIO} times its reservation`;
  if (row.daily == null) return `${name}'s spend row has no daily brake`;
  if (row.monthly == null) return `${name}'s spend row has no monthly budget`;
  if (row.monthly === 0) return `${name}'s monthly budget is $0`;
  if (row.perCall != null && cents > row.perCall) return `${dollars(cents)} is over ${name}'s per-call limit of ${dollars(row.perCall)}`;
  const { repos, machine } = totals(events, now);
  const mine = repos[name] ?? { month: 0, today: 0 };
  if (mine.today + cents > row.daily) return `${dollars(cents)} would pass ${name}'s daily brake: ${dollars(mine.today)} of ${dollars(row.daily)} spent today (UTC)`;
  if (mine.month + cents > row.monthly) return `${dollars(cents)} would pass ${name}'s monthly budget: ${dollars(mine.month)} of ${dollars(row.monthly)} spent this month`;
  const c = ceilingCents(ceiling);
  if (c.why) return c.why;
  if (units(machine) + cents * UNITS_PER_CENT > c.units) return `${dollars(cents)} would pass this computer's monthly ceiling: ${dollars(machine)} of ${dollars(c.cents)} spent this month`;
  return null;
}

const append = (file, rec) => appendFileSync(file, `${JSON.stringify(rec)}\n`);
const ceilingNow = async () => (await import('./desk-env.mjs')).machineValue(SPEND_CEILING_KEY);

// Reserve `cents` for `ticket` in `repo`, under the ledger lock. -> { id, repo, ticket, cents } or
// { refused }.
export function reserve({ repo, ticket, cents, dir = spendDir(), now = () => Date.now(), rows = SPEND_ROWS, ceiling }) {
  if (!Number.isSafeInteger(cents) || cents < 1) return { refused: `the size ${JSON.stringify(cents)} is not a whole number of cents, 1 or more` };
  mkdirSync(dir, { recursive: true });
  return withDirLock(lockDir(dir), () => {
    const file = ledgerFile(dir);
    const at = now();
    const why = refusal({ repo, cents, events: readLedger(file), now: at, rows, ceiling });
    if (why) return { refused: why };
    const rec = { kind: 'reserve', id: `sp-${randomUUID()}`, repo: repoName(repo), ticket: String(ticket), cents, at: new Date(at).toISOString() };
    append(file, rec);
    return { id: rec.id, repo: rec.repo, ticket: rec.ticket, cents };
  }, { waitMs: 30_000 });
}

// Settle reservation `id` at its actual `cents`, under the ledger lock; one over FREEZE_RATIO times its
// reservation freezes the repo for the rest of the day, judged on the cost as given. The ledger keeps the
// cost rounded up to a ten-thousandth of a cent (upToUnit). -> { id, cents, counts, frozen } or { error }.
export function settle({ id, cents: actual, dir = spendDir(), now = () => Date.now() }) {
  if (typeof actual !== 'number' || !Number.isFinite(actual) || actual < 0) return { error: `the actual cost ${JSON.stringify(actual)} is not a number of cents, 0 or more` };
  const cents = upToUnit(actual);
  // Past this the ledger's whole-unit sums lose exactness, and far past it the cost overflows to
  // Infinity, which a JSON line would store as null: an unsettled reservation.
  if (!(cents * UNITS_PER_CENT <= Number.MAX_SAFE_INTEGER)) return { error: `the actual cost ${actual} is too large to record` };
  mkdirSync(dir, { recursive: true });
  return withDirLock(lockDir(dir), () => {
    const file = ledgerFile(dir);
    const events = readLedger(file);
    const r = reservations(events).find((x) => x.id === id);
    if (!r) return { error: `no reservation ${id} in the ledger` };
    if (r.settled != null) return { error: `reservation ${id} is already settled at ${r.settled} cents` };
    const at = now();
    const frozen = actual > FREEZE_RATIO * r.reserved;
    append(file, { kind: 'settle', id, cents, at: new Date(at).toISOString(), ...(frozen ? { freeze: { repo: r.repo, day: utcDay(at) } } : {}) });
    const counts = reservations(readLedger(file), at).find((x) => x.id === id).counts;
    return { id, cents, counts, frozen };
  }, { waitMs: 30_000 });
}

// What `repo`'s reservations made on UTC `day` count at `now`, in cents.
export function dayCents(events, repo, day, now = Date.now()) {
  const name = repoName(repo);
  const u = reservations(events, now).filter((r) => r.repo === name && utcDay(r.at) === day).reduce((n, r) => n + units(r.counts), 0);
  return u / UNITS_PER_CENT;
}

// The drift checks recorded on the UTC day of `now`, the last per repo and compared day.
export function checksToday(events, now = Date.now()) {
  const by = new Map();
  for (const e of events) if (e.kind === 'check' && utcDay(e.at) === utcDay(now)) by.set(`${e.repo} ${e.day}`, e);
  return [...by.values()];
}

// The drift checks recorded in the 24 hours up to `now`, the last per repo and compared day: a check made
// in the afternoon (UTC) still reaches the next morning's digest.
export function recentChecks(events, now = Date.now()) {
  const by = new Map();
  for (const e of events) {
    const at = e.kind === 'check' ? Date.parse(e.at) : NaN;
    if (at <= now && at > now - 24 * 60 * 60 * 1000) by.set(`${e.repo} ${e.day}`, e);
  }
  return [...by.values()];
}

// Records the drift check of `repo` for UTC `day` under the ledger lock: `ledger` and `provider` in cents,
// or `why` the provider usage could not be read. Drift over DRIFT_CENTS freezes the repo for the rest of
// the day of `now`, in the same line; unread usage freezes nothing. A repo and day already checked
// today keep that check. -> the check event, with `recorded` false when it was already there.
export function recordCheck({ repo, day, ledger, provider = null, why = null, dir = spendDir(), now = () => Date.now() }) {
  mkdirSync(dir, { recursive: true });
  return withDirLock(lockDir(dir), () => {
    const file = ledgerFile(dir);
    const at = now();
    const name = repoName(repo);
    const had = checksToday(readLedger(file), at).find((c) => c.repo === name && c.day === day);
    if (had) return { ...had, recorded: false };
    const drift = provider == null ? null : Math.round(units(provider) - units(ledger)) / UNITS_PER_CENT;
    const over = drift != null && Math.abs(drift) > DRIFT_CENTS;
    const detail = over ? `on ${day} the ledger counted ${dollars(ledger)} and the provider ${dollars(provider)}, ${dollars(Math.abs(drift))} apart, over ${dollars(DRIFT_CENTS)}` : null;
    const rec = { kind: 'check', repo: name, day, ledger, ...(provider == null ? { provider: null, why: String(why ?? 'provider usage was not read') } : { provider, drift }),
      at: new Date(at).toISOString(), ...(over ? { freeze: { repo: name, day: utcDay(at), reason: 'drift', detail } } : {}) };
    append(file, rec);
    return { ...rec, recorded: true };
  }, { waitMs: 30_000 });
}

// The digest's line for drift check `c`: both figures and the drift, or that the day is unverified.
export function checkLine(c) {
  if (c.provider == null) return `${c.repo}: spend on ${c.day} unverified: the ledger counted ${dollars(c.ledger)} and provider usage could not be read (${c.why})`;
  const drift = `${dollars(Math.abs(c.drift))} ${c.drift < 0 ? 'under' : c.drift > 0 ? 'over' : 'apart'}`;
  return `${c.repo}: spend on ${c.day}: the ledger counted ${dollars(c.ledger)} and the provider ${dollars(c.provider)}, drift ${drift}${c.freeze ? `, more than ${dollars(DRIFT_CENTS)}: frozen for ${c.freeze.day}` : ''}`;
}

// The digest's lines, one per repo with ledger rows this month: month-to-date against its monthly
// budget and today against its daily brake; then one per drift check recorded in the last 24 hours.
export function digestLines(events, now = Date.now(), rows = SPEND_ROWS) {
  const { repos } = totals(events, now);
  const lines = Object.keys(repos).sort().map((name) => {
    const t = repos[name];
    const row = spendRow(name, rows);
    const brake = row.daily == null ? 'no daily brake set' : dollars(row.daily);
    return `${name}: ${dollars(t.month)} of ${dollars(row.monthly ?? 0)} this month; ${dollars(t.today)} of ${brake} today${frozenToday(events, name, now) ? ' (frozen today)' : ''}`;
  });
  const checks = recentChecks(events, now).sort((a, b) => a.repo.localeCompare(b.repo) || a.day.localeCompare(b.day));
  return [...lines, ...checks.map(checkLine)];
}

const usage = () => { console.error('usage: desk-spend.mjs reserve <repo> <ticket> <cents> | settle <id> <cents> | status [<repo>]'); return 2; };
// What each subcommand runs, given its arguments. -> exit code
export const SUBCOMMANDS = {
  async reserve(rest) {
    if (rest.length !== 3) return usage();
    const [repo, ticket, raw] = rest;
    const r = reserve({ repo, ticket, cents: /^\d+$/.test(raw) ? Number(raw) : raw, ceiling: await ceilingNow() });
    if (r.refused) { console.error(`${REFUSED_PREFIX}${r.refused}`); return REFUSED_EXIT; }
    console.log(JSON.stringify(r));
    return 0;
  },
  settle(rest) {
    if (rest.length !== 2) return usage();
    const [id, raw] = rest;
    const r = settle({ id, cents: /^\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw });
    if (r.error) { console.error(`desk-spend: ${r.error}`); return 1; }
    console.log(JSON.stringify(r));
    return 0;
  },
  status(rest) {
    if (rest.length > 1) return usage();
    const lines = digestLines(readLedger()).filter((l) => !rest[0] || l.startsWith(`${repoName(rest[0])}:`));
    console.log(lines.length ? lines.join('\n') : 'no paid test calls in the ledger this month');
    return 0;
  },
};
const main = async ([cmd, ...rest]) => (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(rest);

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
// Not a top-level await: desk-env.mjs reaches this module again (config-schema.mjs, host-actions.mjs),
// and a module still evaluating there never settles.
if (isMain()) main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
