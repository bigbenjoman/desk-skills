// What the Models screen says of where its figures come from (GET /api/sources, desk-ui-models.mjs): each source's
// name, what is wrong with it and what can be done next. Every time is said in full and in UTC, never as an age,
// so a line that is announced changes only when there is something new to say. Scores and speeds are dated by their day.
import { covering, daysOld, dayText, limitsOf, OLD_DAYS, PLAN, readText } from './models-catalogue.js';
import { listed, plural } from './words.js';

const FEED = { codex: 'Codex model list', claude: 'Claude model list', gateway: 'Vercel AI Gateway prices', 'arena-coding': 'Arena coding scores' };
const WHAT = { scores: 'scores', speeds: 'speeds', models: 'model list', tariffs: 'prices' };
const BARE = { scores: 'Coding index', quota: 'Plan quota', outcomes: 'Desk outcomes' };
export function sourceName(s) {
  if (s.kind === 'quota' && s.plan) return `${PLAN[s.plan] ?? s.plan} quota`;
  return FEED[s.id] ?? BARE[s.id] ?? `${s.attribution ?? s.site ?? s.id} ${WHAT[s.kind] ?? ''}`.trim();
}

const past = (iso, now) => iso != null && Date.parse(iso) <= now;
const byDay = (s) => ['scores', 'speeds'].includes(s.kind);
// When source `s` was last read, in words.
export const goodText = (s) => (byDay(s) ? dayText : readText)(s.good_at);
// Whether `s` is a sound set of scores that is due to be read again.
const isDue = (s, now) => s.kind === 'scores' && statusOf(s, now) === 'ok' && s.good_at != null && daysOld(s.good_at, now) >= OLD_DAYS;
// A source's status at `now`: one that was sound when it was read goes out of date on this screen's own clock.
export const statusOf = (s, now) => (s.status === 'ok' && past(s.until, now) ? 'stale' : s.status);
export const STATUS_WORD = { stale: 'Out of date', offline: 'Offline', limited: 'Rate limited', refused: 'Refused', failed: 'Refresh failed', unread: 'Not read' };

const HEALTH = { label: 'Open Health', to: '/health' }, USAGE = { label: 'Open Usage & costs', to: '/usage' }, SOURCES = { label: 'See the sources', to: '/models/sources' };
const lastGood = (s) => (s.good_at ? `Showing the last good copy, read ${readText(s.good_at)}.` : 'Desk holds no earlier copy.');
const isRight = (s) => s.code?.startsWith('rights_');
// Why a refresh failed, and what a copy that is held says of itself, where its code tells.
const FAILED = { unreadable: 'the saved copy doesn’t match its own record', invalid_schema: 'the feed’s format changed', list_unreadable: 'its own list on this Mac couldn’t be read', list_undated: 'its own list on this Mac has no date' };
const HELD = { rolled_back: 'an earlier copy was put back', expiry_unknown: 'this copy doesn’t say how long it stands', rights_changed: 'its recorded licence changed after this copy was read', list_stale: 'its own list on this Mac is out of date' };
// The program whose own list feed `s` is, and that has to write it again before a refresh can read it.
const TOOL = { codex: 'Codex', claude: 'Claude Code' };
const fromTool = (s) => s.code?.startsWith('list_') && TOOL[s.id];

// The line for source `s` where something is wrong with it: { id, text, action }, else null.
export function sourceNotice(s, now) {
  const name = sourceName(s), status = statusOf(s, now), say = (text, action = SOURCES) => ({ id: s.id, text: `${name}: ${text}`, action });
  if (s.kind === 'quota') {
    if (status === 'unread') return say(`no reading${s.of > 1 ? ` for ${s.short} of ${s.of} accounts` : ''}. Check the account in Usage & costs.`, USAGE);
    return status === 'stale' ? say(`the reading expired${s.until ? ` on ${readText(s.until)}` : ''}. Check the provider before dispatch.`, USAGE) : null;
  }
  // A set of scores that is old or missing has its own state on the catalogue.
  if (['scores', 'speeds'].includes(s.kind)) return status === 'refused' ? say('the licence to use them has ended. Import a licensed set to rank by them again.') : null;
  if (s.kind === 'outcomes') return null;
  // Arena's scores are shown and nothing more: no route, sign-in or plan goes by them.
  const shownOnly = s.kind === 'ratings';
  if (status === 'offline') return shownOnly ? say(`the provider is offline. ${lastGood(s)}`) : say(`the provider is offline. ${lastGood(s)} Check Health before using its routes.`, HEALTH);
  if (status === 'limited') return say(`the provider is limiting requests (429). ${lastGood(s)} ${!s.retry_at ? 'Refresh it later.' : past(s.retry_at, now) ? 'The wait is over, so refresh it now.' : `Retry after ${readText(s.retry_at)}.`}`);
  if (status === 'refused' && shownOnly) return say(isRight(s) ? 'Desk has no licence in force to use them, so they are not shown. Check the entry in the owner’s sources.json.' : `the provider refused the request. ${lastGood(s)}`);
  if (status === 'refused') return say(`${isRight(s) ? 'Desk has no licence in force to use it' : 'the provider refused Desk’s sign-in'}. ${lastGood(s)} Confirm the approved harness and terms.`);
  const first = fromTool(s) ? ` Open ${fromTool(s)} and sign in, then refresh it.` : null;
  if (status === 'failed') return say(`refresh failed, because ${FAILED[s.code] ?? 'what came back can’t be used'}. ${s.good_at ? `The last good copy, read ${readText(s.good_at)}, is still shown.` : 'Desk holds no copy it can use.'}${first ?? (s.code === 'unreadable' ? ` ${shownOnly ? 'No score is shown' : 'Its routes stay held'} until it is restored from a backup.` : '')}`);
  if (status === 'stale') return say(`${HELD[s.code] ?? 'this copy is out of date'}. ${lastGood(s)}${first ?? (shownOnly ? ' Refresh it to see the latest scores.' : ' Refresh it before using its routes.')}`);
  return null;
}

// The lines for models a plan covers that something limits, and any whose price moved, one for each reason that no source's
// line gives.
const LIMIT_SAYS = [
  ['retired', 'Retired', 'Match a supported replacement before routing.'],
  ['unlisted', 'No longer listed by their source', 'Match a supported replacement before routing.'],
  ['price', 'Price changed', 'Confirm the tariff before approving a new budget.'],
];
const NAMED = 3;
export function limitNotices(items) {
  const of = items.filter((m) => !m.prohibited).map((m) => ({ name: m.release, mine: covering(m).length > 0, limits: limitsOf(m) }));
  return LIMIT_SAYS.flatMap(([id, word, next]) => {
    const names = of.filter((m) => (m.mine || id === 'price') && m.limits.some((l) => l.id === id)).map((m) => m.name);
    if (!names.length) return [];
    const said = names.length > NAMED ? [...names.slice(0, NAMED), `${names.length - NAMED} more`] : names;
    return [{ id: `limit:${id}`, text: `${word}: ${listed(said)}. ${next}`, action: null }];
  });
}

// The line over a copy the window kept because the last read of the catalogue gave nothing to replace it.
export const keptNotice = (read) => (read?.unanswered ? { id: 'kept', retry: true, action: null,
  text: `${read.unanswered === 'unreadable' ? 'Refresh failed, because the saved catalogue doesn’t match its own record.' : 'Offline.'} Showing the last good copy${read.readAt ? `, read ${readText(read.readAt)}` : ''}. ${
    read.unanswered === 'unreadable' ? 'Don’t route by it until a refresh succeeds.' : 'Reconnect to check availability.'}` } : null);

// What is said once sources `back` can be relied on again, and what that allows.
const NOW_CAN = { quota: 'You can check what is left in Usage & costs.', tariffs: 'You can go by its prices again.', models: 'You can choose its models again.', ratings: '8 local agents shows its latest scores.' };
export const recoveredText = (back) => back.map((s) => `${sourceName(s)}: refresh complete${s.good_at ? `, read ${goodText(s)}` : ''}. ${NOW_CAN[s.kind] ?? 'You can rank by them again.'}`).join(' ');

// ---- the registry ---------------------------------------------------------------------------------------
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export function ageText(s, now) {
  const iso = s.good_at, days = daysOld(iso, now);
  if (byDay(s)) return days < 1 ? 'Today' : `${plural(days, 'day')} old`;
  const ms = Math.max(0, now - Date.parse(iso));
  return ms < MIN ? 'Just now' : ms < HOUR ? `${Math.floor(ms / MIN)} min old` : ms < 2 * DAY ? `${plural(Math.floor(ms / HOUR), 'hour')} old` : `${Math.floor(ms / DAY)} days old`;
}
// When a source is next to be read, a sound one by when its copy stops standing.
export function nextCheck(s, now) {
  const status = statusOf(s, now);
  if (status === 'missing') return s.kind === 'scores' ? 'When a set is imported' : s.kind === 'outcomes' ? 'When its ledger is matched' : s.kind === 'quota' ? 'When a plan covers a route' : 'When first refreshed';
  if (s.code === 'unreadable') return 'Once it is restored';
  if (status !== 'ok') return s.retry_at && !past(s.retry_at, now) ? `After ${readText(s.retry_at)}` : 'Now';
  if (isDue(s, now)) return 'Now';
  return s.until ? `By ${readText(s.until)}` : s.kind === 'outcomes' ? 'When its ledger is next matched' : 'On release';
}
const FEED_METHOD = { codex: 'Codex’s own list on this Mac', claude: 'Claude Code’s own list', gateway: 'Provider’s public price list', 'arena-coding': 'Arena’s public dataset, read once a day' };
export function methodOf(s) {
  if (s.kind === 'quota') return 'Reading of the plan’s allowance';
  if (s.kind === 'outcomes') return 'Local ledger';
  return FEED_METHOD[s.id] ?? (s.status === 'missing' ? 'Licensed import required' : 'Licensed import');
}
// The command that reads source `s` or imports it, for `owner`, where one is due; null where none does.
const BIN = '~/.claude/desk/bin';
// The one site whose saved readings models-scores.mjs takes.
const SAVED = 'artificialanalysis.ai';
export function commandOf(s, owner, now) {
  const due = isDue(s, now);
  if (s.code === 'unreadable' || (!due && ['ok', 'unread'].includes(statusOf(s, now))) || ['quota', 'outcomes'].includes(s.kind)) return null;
  const to = `--owner ${owner ?? '<owner>'}`;
  if (due && s.site === SAVED) return `node ${BIN}/models-scores.mjs refresh <reading.json> --date <YYYY-MM-DD> ${to}`;
  if (FEED[s.id]) return `node ${BIN}/models-catalogue.mjs refresh ${s.id} ${to}`;
  return `node ${BIN}/models-${['scores', 'speeds'].includes(s.kind) ? 'benchmarks' : 'catalogue'}.mjs import <file.json> ${to}`;
}
// What has to be done before that command can work, or in its place, or null.
export function beforeCommand(s) {
  if (s.code === 'unreadable') return 'Restore the owner’s models folder from a backup. A refresh never replaces a damaged copy, since that would forget what it holds back.';
  if (['quota', 'outcomes', 'scores', 'speeds'].includes(s.kind)) return null;
  if (s.status === 'refused' && isRight(s) && FEED[s.id]) return 'First record its licence and attribution in the owner’s sources.json.';
  return fromTool(s) ? `First open ${fromTool(s)} and sign in, so it writes its list again.` : null;
}
