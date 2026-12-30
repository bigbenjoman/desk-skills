// The behaviour registry: every on/off setting that changes how desk behaves, one row each. A fix to
// wrong behaviour ships on; a new behaviour ships as a row here with `isNew: true` and default `off`,
// so it reaches only the machines that turn it on, or that run the early release channel.
//
// A row is { name, where, label, short, group, what, shipped, default, isNew }:
//   name     the setting: a repo config id (`desk-env get <name>`) or a machine profile key
//   where    'repo' for a config row (config-schema.mjs takes its default from here), 'machine' for a
//            machine profile row (`desk-env machine set <name>=on`)
//   label    its name in the Desk app's Settings, as a person would say it
//   short    one line under the label there: what it changes for them
//   group    a machine row's heading there, one of GROUPS; a repo row has none
//   shadow   only on a machine row that also takes `shadow`: what that does, as Settings says it
//   what     one line: what it does and why someone would turn it on
//   shipped  the day it shipped, YYYY-MM-DD
//   default  'on' or 'off': what it reads as wherever it is unset, on the stable channel
//   isNew    true for a new behaviour, which reads as on on an early machine unless set where it lives
//
// A row that ships off with isNew false stays opt-in on every channel and never graduates, so it says
// why on the line just above it, dated as a Decisions entry is:
//   // opt-in: YYYY-MM-DD <who>: <why no channel turns it on>
// The behaviour-change check fails a default-off row that is neither new nor carries that line.
//
// This file imports nothing, so behaviour-change.mjs can load any commit's copy of it on its own.
export const CHANNEL_KEY = 'release-channel';
export const CHANNELS = Object.freeze(['stable', 'early']);
export const DEFAULT_CHANNEL = 'stable';
export const ON_OFF = Object.freeze(['on', 'off']);
export const WHERE = Object.freeze(['repo', 'machine']);
// The machine rows' headings in the Desk app's Settings, in the order it shows them.
export const GROUPS = Object.freeze(['Tests and locks', 'Workers', 'Usage limits', 'GitHub', 'Desk app']);
// What a new behaviour reads as on an early machine.
export const EARLY_VALUE = 'on';

export const BEHAVIOURS = Object.freeze([
  { name: 'baseline-checks', where: 'repo', shipped: '2026-10-20', default: 'off', isNew: true,
    label: 'Ignore errors already on the base', short: 'Workers fail only on typecheck and lint errors they add.',
    what: 'workers fail only on typecheck and lint errors the base does not already have, for a repo whose base is not clean' },
  { name: 'borrow-idle', where: 'repo', shipped: '2026-10-21', default: 'off', isNew: true,
    label: 'Borrow idle worker slots', short: 'A busy batch uses slots that other live batches aren\'t using.',
    what: 'a batch borrows worker slots other live batches are not using, so one busy batch finishes sooner' },
  { name: 'slot-candidates', where: 'repo', shipped: '2026-11-25', default: 'off', isNew: true,
    label: 'Suggest tickets for a free slot', short: 'Lists what could be admitted when a slot is free and nothing is ready.',
    what: 'a pass lists what could be admitted while the standing batch has a slot free and nothing ready, so the slot is not left idle unnoticed' },
  // opt-in: 2026-12-09 desk (DS-1463): it admits tickets into the batch without the person, which is each repo's own call on who decides what runs, so no channel turns it on
  { name: 'admit-candidates', where: 'repo', shipped: '2026-11-28', default: 'off', isNew: false,
    label: 'Fill a free slot without asking', short: 'Admits one checked ticket by itself. Works only with Suggest tickets on.',
    what: 'with slot-candidates on, a pass admits one checked candidate itself, so a free slot fills without a person' },
  { name: 'handoff-requeue', where: 'repo', shipped: '2026-11-29', default: 'off', isNew: true,
    label: 'Requeue a lost handoff', short: 'Tries once more when the next session hasn\'t started after 15 minutes.',
    what: 'a handoff whose next session has not started 15 minutes after it is requeued once, so a lost session does not strand its ticket' },
  // opt-in: 2026-12-09 desk (DS-1463): it starts cloud sessions, which spend the person's cloud usage, so each repo turns it on itself
  { name: 'pushed-cloud', where: 'repo', shipped: '2026-12-01', default: 'off', isNew: false,
    label: 'Send pushed work to the cloud', short: 'Used when no local slot is free. Spends your cloud usage.',
    what: 'with no local slot free and a cloud session free, a handoff or fix try of a ticket whose branch is pushed with nothing unpushed runs in a new cloud session from that branch' },
  { name: 'shadow-review', where: 'repo', shipped: '2026-12-01', default: 'on', isNew: false,
    label: 'Review cloud PRs locally too', short: 'Holds each cloud PR until the Codex cross-check is logged.',
    what: 'every cloud PR is also reviewed locally with the codex cross-check before it merges, and held until that review is logged' },
  { name: 'conflict-carry', where: 'repo', shipped: '2026-12-27', default: 'on', isNew: false,
    label: 'Carry small findings after a conflict', short: 'On a PR that had reviewed clean. Off fixes or splits each one first.',
    what: 'the first review after a resolved conflict on a PR that had reviewed clean may carry its P2s into the PR body, so a conflict does not cost a second full round of small fixes; turn it off to fix or split every P2 of that round 1' },
  { name: 'cloud-auto-mode', where: 'repo', shipped: '2026-12-01', default: 'on', isNew: false,
    label: 'Start cloud sessions in Auto', short: 'Off starts them in the default mode.',
    what: 'a cloud session starts with --permission-mode auto, so it runs in Auto rather than Accept edits; turn it off to start them in the default mode' },
  { name: 'gap-places', where: 'repo', shipped: '2026-12-27', default: 'on', isNew: false,
    label: 'List every place a review gap covers', short: 'So one fix settles it. Off leaves the lists out.',
    what: 'a review gap that covers many places carries the search and every place found, and the fix worker\'s brief quotes them, so one fix settles the criterion; turn it off for reviews and briefs as they were' },
  { name: 'fix-shared-cause', where: 'repo', shipped: '2026-12-27', default: 'on', isNew: false,
    label: 'Ask for the shared cause of repeat fixes', short: 'On the second review fix in the same file. Off sends the usual brief.',
    what: 'a PR\'s second automatic review repair, where it and the one before both quote a P0 or P1 in one file, is asked for the cause they share, where else it occurs and what test would cover it; turn it off for the brief without that' },
  { name: 'fix-try-wake', where: 'repo', shipped: '2026-12-27', default: 'on', isNew: false,
    label: 'Start fix tries at once', short: 'Wakes the batch straight away, not at the next timed pass.',
    what: 'a pass that ends with a fix try waiting for a worker wakes its own batch at once; turn it off to leave the try to the next timed pass' },
  // opt-in: 2026-12-09 desk (DS-1463): its go runs the repo's production promotion, which each repo opts into itself, so no channel turns it on
  { name: 'promotion-standing-item', where: 'repo', shipped: '2026-12-01', default: 'off', isNew: false,
    label: 'Keep a production promotion ready', short: 'One item while main is ahead and green. It runs only on your go.',
    what: 'one standing production promotion item per repo while main is ahead and green, whose go runs §4 Promotion command for exactly the SHA it showed' },
  { name: 'light-express-lane', where: 'machine', shipped: '2026-11-23', default: 'off', isNew: true,
    label: 'Express lane for small test runs', short: 'A small run takes its own slot, so it never queues behind a long one.', group: 'Tests and locks',
    what: 'a small light run takes one light lock slot of its own, so a quick related-suite run never queues behind a long one' },
  { name: 'job-tokens', where: 'machine', shipped: '2026-11-24', default: 'off', isNew: true,
    label: 'One job token per test suite', short: 'Stops parallel runs from oversubscribing the cores.', group: 'Tests and locks',
    what: 'each suite tests/run.sh starts holds one machine-wide job token, so parallel runs cannot oversubscribe the cores' },
  { name: 'lock-durable-requests', where: 'machine', shipped: '2026-12-01', default: 'off', isNew: true,
    label: 'Keep a worker\'s place in the lock queue', short: 'A resumed worker doesn\'t queue again from the back.', group: 'Tests and locks',
    what: 'a resumable lock request keeps its place when its worker exits, so the resume the pass starts does not queue again from the back' },
  // opt-in: 2026-12-12 desk (DS-1149): it runs in shadow first, and goes on only where the gate report shows standing waits over the queue deadline, so no channel turns it on
  { name: 'lock-exit-resume', where: 'machine', shipped: '2026-12-04', default: 'off', isNew: false,
    label: 'Park workers while a lock is busy', short: 'They hold no worker slot while they wait.', group: 'Tests and locks', shadow: 'only logs where it would park a worker',
    what: 'a worker whose suite finds the lock busy leaves a resumable request and ends parked until a slot is free, so it holds no worker slot while it waits; shadow only logs where it would' },
  { name: 'person-use', where: 'machine', shipped: '2026-11-27', default: 'off', isNew: true,
    label: 'Make room while you use this computer', short: 'Lowers the local worker cap, never under its floor.', group: 'Workers',
    what: 'while the person uses this computer the local worker cap loses the workers their measured use leaves no room for, never under its floor, so desk keeps out of their way' },
  { name: 'vmmem-reclaim', where: 'machine', shipped: '2026-11-28', default: 'off', isNew: true,
    label: 'Reclaim memory on WSL', short: 'Drops the Linux page cache when it holds up new workers. No effect on a Mac.', group: 'Workers',
    what: 'on WSL the Linux page cache is dropped when vmmem runs well over RSS, so cache does not hold spawns' },
  { name: 'worker-cap-adjust', where: 'machine', shipped: '2026-11-28', default: 'off', isNew: true,
    label: 'Adjust the worker cap automatically', short: 'Moves it by one from memory, swap, lock waits and usage.', group: 'Workers',
    what: 'the local worker cap rises or falls by one from measured memory, swap, lock waits and usage' },
  // opt-in: 2026-12-16 Ben (DS-1724): it spends other vendors' subscriptions, so it goes on only where its user sets it, on no channel by itself
  { name: 'vendor-fallback', where: 'machine', shipped: '2026-12-16', default: 'off', isNew: false,
    label: 'Use other subscriptions at the Claude limit', short: 'New coding work moves to OpenCode Go or Codex, and back at the reset.', group: 'Usage limits',
    what: 'while the Claude coding default is at its usage limit, new coding work moves to OpenCode Go, another endpoint provider or Codex in the order vendor-fallback-order sets, one subscription per vendor, and back to Claude at its reset; a repo pinned to Token Pass moves the same way while its credit is used up' },
  { name: 'home-pinned-login-lines', where: 'machine', shipped: '2026-11-30', default: 'off', isNew: true,
    label: 'Show pinned logins on desk-q\'s home', short: 'Each Claude login a repo is pinned to gets its own usage line.', group: 'Usage limits',
    what: 'desk-q\'s home gives each Claude login a repo is pinned to a usage line of its own, rather than counting those repos on the default\'s line' },
  { name: 'gh-call-log', where: 'machine', shipped: '2026-12-02', default: 'off', isNew: true,
    label: 'Log GitHub calls', short: 'Records each gh call desk makes, with its caller, role and token identity.', group: 'GitHub',
    what: 'every gh a desk-started process runs is logged by desk\'s gh wrapper, with its caller, role and token identity, to the machine\'s GitHub call log (desk-gh calls); off still runs gh through the wrapper, unlogged' },
  { name: 'github-mirror', where: 'machine', shipped: '2026-12-03', default: 'off', isNew: true,
    label: 'Keep a local copy of open PRs', short: 'One daemon keeps every repo\'s PRs, checks and reviews on disk.', group: 'GitHub',
    what: 'one mirror daemon per computer keeps every configured repo\'s open PRs, their checks and reviews on disk, read with mirror.mjs read and wait; in shadow, so nothing reads it yet' },
  { name: 'github-reserve', where: 'machine', shipped: '2026-12-05', default: 'off', isNew: true,
    label: 'Reserve GitHub budget for merges', short: 'Keeps 15% of each rate limit for merges, reviews and your own sessions.', group: 'GitHub',
    what: 'the GitHub mirror keeps 15% of each rate-limit bucket in reserve for merges, review posts and your own sessions: below it, it reads each repo at most every 5 minutes and defers display-only refreshes' },
  { name: 'github-mirror-reads', where: 'machine', shipped: '2026-12-06', default: 'off', isNew: true,
    label: 'Read PRs from the local copy', short: 'Turn it on once the mirror shadow report shows its copies agree.', group: 'GitHub',
    what: 'the gate, the pass and the merge driver read PRs from the GitHub mirror instead of GitHub, reuse a verdict while a PR is unchanged, and merge only after one live read of its head; turn it on once the mirror shadow report shows its copies agree' },
  { name: 'github-budget-hold', where: 'machine', shipped: '2026-12-06', default: 'off', isNew: true,
    label: 'Pause new workers when GitHub runs low', short: 'Starts none while the budget is under the reserve.', group: 'GitHub',
    what: 'a pass starts no worker on this computer while the GitHub core or GraphQL budget is below the reserve (used up, with github-reserve off) and resets over 10 minutes from now, and tickets parked on the limit wait its reset plus up to 2 minutes' },
  { name: 'desk-ui-cache', where: 'machine', shipped: '2026-12-21', default: 'off', isNew: true,
    label: 'Preload the next screen', short: 'Reads local state and the GitHub mirror only, never GitHub itself.', group: 'Desk app',
    what: 'the Desk app preloads the screen you are about to open (the Inbox items either side, a Queue\'s rows on screen, a hovered row, a ticket\'s PR checks and failing log, a notification\'s item) from local state and the GitHub mirror only, never a live gh, at the lowest OS priority within 5% of one core an hour' },
].map((r) => Object.freeze(r)));

export const behaviourOf = (name, rows = BEHAVIOURS) => rows.find((r) => r.name === name) ?? null;

// What is wrong with the registry's rows, one line each; [] when every row reads.
export function registryProblems(rows = BEHAVIOURS) {
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    const at = `behaviour \`${r?.name}\``;
    if (!/^[a-z][a-z0-9-]*$/.test(String(r?.name ?? ''))) out.push(`${at}: the name is not lowercase words joined by hyphens`);
    if (seen.has(r?.name)) out.push(`${at}: named twice`);
    seen.add(r?.name);
    if (!WHERE.includes(r?.where)) out.push(`${at}: where is "${r?.where}", want ${WHERE.join(' or ')}`);
    for (const k of ['label', 'short', 'what']) if (!String(r?.[k] ?? '').trim() || /[\r\n]/.test(r?.[k] ?? '')) out.push(`${at}: ${k} is not one line`);
    if (r?.where === 'machine' && !GROUPS.includes(r?.group)) out.push(`${at}: group is "${r?.group ?? ''}", want ${GROUPS.join(', ')}`);
    if (!isDay(r?.shipped)) out.push(`${at}: shipped is "${r?.shipped}", want a real YYYY-MM-DD`);
    if (!ON_OFF.includes(r?.default)) out.push(`${at}: default is "${r?.default}", want on or off`);
    if (typeof r?.isNew !== 'boolean') out.push(`${at}: isNew is not true or false`);
    if (r?.isNew === true && r?.default !== 'off') out.push(`${at}: a new behaviour ships off, so its default is off`);
  }
  return out;
}
function isDay(s) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''));
  if (!d) return false;
  const at = new Date(Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3])));
  return at.getUTCMonth() === Number(d[2]) - 1 && at.getUTCDate() === Number(d[3]);
}

// The machine's release channel from its profile value: unset is stable, and so is anything but
// stable or early, which `bad` names, so a typo never turns new behaviour on. -> { channel, bad }
export function channelOf(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return { channel: DEFAULT_CHANNEL, bad: null };
  if (CHANNELS.includes(v)) return { channel: v, bad: null };
  return { channel: DEFAULT_CHANNEL, bad: `\`${CHANNEL_KEY}\` is "${String(raw).trim()}": want ${CHANNELS.join(' or ')}, so it reads as ${DEFAULT_CHANNEL}` };
}
// Why a value cannot be stored as the channel, or null when it can.
export function channelProblem(raw) {
  const v = String(raw ?? '').trim();
  if (CHANNELS.includes(v.toLowerCase())) return null;
  return `\`${CHANNEL_KEY}\` is ${v ? `"${v}"` : 'empty'}: want ${CHANNELS.join(' or ')}`;
}

// A behaviour's value on this machine and repo, and where it came from. `set` is its value where it
// was set, or null where unset; `from` is where that is, 'repo' or 'machine' (a repo row unset in the
// repo config falls back to the machine profile's row of the same name). -> { value, source }, source
// one of 'repo config', 'machine config', 'early channel' or 'default'.
export function resolveBehaviour(row, { set = null, from = row.where, channel = DEFAULT_CHANNEL } = {}) {
  const v = set == null ? '' : String(set).trim();
  if (v) return { value: v, source: from === 'repo' ? 'repo config' : 'machine config' };
  if (row.isNew && channel === 'early') return { value: EARLY_VALUE, source: 'early channel' };
  return { value: row.default, source: 'default' };
}

// `desk-env diff`'s lines: the channel when it is not the default, then each behaviour whose value
// differs from its default, as `<setting>  <value>  (default <default>; from <source>)`, columns
// padded. `values` is [{ name, value, default, source }]. -> [line]
export function diffLines(values) {
  const rows = values.filter((r) => r.value !== r.default);
  const nameW = Math.max(0, ...rows.map((r) => r.name.length));
  const valueW = Math.max(0, ...rows.map((r) => String(r.value).length));
  return rows.map((r) => `${r.name.padEnd(nameW)}  ${String(r.value).padEnd(valueW)}  (default ${r.default}; from ${r.source})`);
}
