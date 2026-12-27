// What Routing & capacity (routing.jsx) says of the snapshot's `subscriptions` (desk-q-json subscriptionsJson) and
// `fallback_chain`: what each ticket the last passes considered waits for, how each subscription stands, and why no
// worker runs. The pass judged all of it (next-activity.mjs); this only words it, and never calls a ticket ready to
// start: a limit whose reset has gone by is due another look, no more.
import { readText } from './models-catalogue.js';
import { windowWord } from './usage-figures.js';
import { ms, plural, VENDOR_NAME as VENDOR } from './words.js';

export const ROUTING = '/models/routing';
const reposOf = (snapshot) => snapshot?.subscriptions?.repos ?? [];
const passesOf = (snapshot) => reposOf(snapshot).flatMap((r) => r.passes ?? []);
// The newest pass's time, or null with none recorded.
export const lastPass = (snapshot) => passesOf(snapshot).map((p) => p.at).filter(Boolean).sort().at(-1) ?? null;

// ---- the tickets -----------------------------------------------------------------------------------------
// Each kind of next start, in the board's order, with the policy's rule for it and what every start of it must pass.
export const TASKS = [
  { id: 'build', name: 'New build', rule: 'Codex if eligible', gate: 'Fresh included pool and safe host' },
  { id: 'review', name: 'Review', rule: 'Independent Codex or wait', gate: 'Verify pinned seat and exact head' },
  { id: 'resume', name: 'Resume / fix', rule: 'Hold native session', gate: 'Recheck at verified reset' },
  { id: 'commit', name: 'Commit / handoff', rule: 'Hold if session bound', gate: 'Preserve gate ownership' },
];
const taskOf = (a) => (a.kind === 'resume' || a.stage === 'fix' ? 'resume' : a.stage === '4b' ? 'review' : ['0', null].includes(a.stage ?? null) ? 'build' : 'commit');
// One that started runs until the queue says otherwise (batchActivities drops it then), however old its pass's record is.
const stillRunning = (a) => (a.reason === 'started' && a.state === 'unknown' ? { ...a, state: 'running', route: a.pool, next: { event: 'worker-ends', at: null } } : a);
// Every ticket the last passes considered and that is still to start or running, each with its repo's name, its task and
// when its own pass looked (`looked`, ms, null from a server that sends no passes).
export const ticketsOf = (snapshot) => reposOf(snapshot).flatMap((r) => (r.next ?? []).filter((a) => a.state !== 'settled')
  .map((a) => ({ ...stillRunning(a), repo: r.name, task: taskOf(a), looked: ms(r.passes?.find((p) => p.batch === (a.batch ?? null))?.at) })));
export const stageText = (a) => (a.stage == null ? 'Stage not recorded' : a.stage === 'fix' ? 'Fix try' : `Stage ${a.stage}`);

const byLimit = (a) => ['usage', 'no-login'].includes(a.reason);
const limitName = (type) => (type === 'seven_day_overage_included' ? 'separate 7-day overage' : windowWord(type) ?? (type ? type.replaceAll('_', ' ') : 'usage'));
const STAGE_WAIT = { resume: 'a resumed session stays on its own subscription', fix: 'a fix waits for it', 'go-only': 'only OpenCode Go can carry this work on', handoff: 'a handoff waits for it', 'later-stage': 'a later stage waits for it', 'open-pr': 'work on an open PR waits for it' };
const REASON = {
  pacing: 'Held to slow its subscription’s use', memory: 'This Mac is short of memory', load: 'This Mac is busy', lock: 'Another job holds the lock it needs', maintenance: 'The maintenance window is open',
  budget: 'The batch’s budget is spent', config: 'The repo’s settings hold every start', 'spawn-hold': 'Every start is on hold', pool: 'Another computer owns its shared account','github-budget': 'GitHub’s request allowance is low', base: 'Its base branch is failing',
  slots: 'Every slot in its batch is taken', 'machine-cap': 'This Mac runs as many workers as it may', 'repo-cap': 'Its repo runs as many workers as it may', 'cloud-slots': 'Every cloud slot is taken',
  priority: 'A higher priority goes first', collision: 'Another ticket is changing the same files', worktree: 'Its worktree is in use', 'test-lock': 'The queue for the test lock is full', 'no-login': 'No subscription could start it',
  'login-hold': 'Codex is resting after slow starts', preflight: 'Its checks before starting failed', 'spawn-refused': 'Its start was refused', 'setup-failed': 'Its worktree couldn’t be set up', question: 'It waits for your answer',
};
const UNKNOWN = {
  'record-stale': 'No pass has looked at it lately', 'reading-missing': 'The pass had no allowance reading', 'reading-expired': 'The allowance reading is too old to go by',
  'plan-ambiguous': 'The pass didn’t record which allowance ran out', 'hold-unmatched': 'The pass gave a reason Desk doesn’t know',
};
// Whether `a`'s own pass looked after the reset it waits for: a limit the provider hasn't confirmed lifted is held past it.
const lookedSince = (a) => a.looked != null && ms(a.pool?.resets_at) != null && a.looked >= ms(a.pool.resets_at);
// Whether that reset has gone by with no pass since. Null `looked` can't say, so it is not.
const recheckDue = (a, now) => byLimit(a) && a.looked != null && ms(a.pool?.resets_at) != null && ms(a.pool.resets_at) <= now && !lookedSince(a);
const unknownText = (a) => (a.why !== 'reading-expired' || ms(a.pool?.resets_at) == null ? UNKNOWN[a.why] ?? UNKNOWN['hold-unmatched']
  : lookedSince(a) ? 'The limit was due to reset, but a pass since then couldn’t confirm it' : 'The limit was due to reset and hasn’t been read since');
const STATE = { running: ['Running', 'good'], stage: ['Held', 'warn'], pool: ['Held', 'warn'], waiting: ['Waiting', 'plain'], unknown: ['Unconfirmed', 'warn'] };
export const stateOf = (a) => { const [word, tone] = STATE[a.state] ?? STATE.unknown; return { word, tone }; };
export function holdText(a) {
  const on = VENDOR[a.pool?.vendor] ?? 'Its subscription';
  if (a.state === 'running') return `On ${VENDOR[a.route?.vendor] ?? 'a subscription that wasn’t recorded'}`;
  if (a.state === 'unknown') return unknownText(a);
  // A ticket held on its own pool with no window named is on another owner's subscription (subscription-owners.mjs ownNext).
  const onOwn = byLimit(a) && (a.pool?.window || ['stage', 'pool'].includes(a.state));
  if (!onOwn) return byLimit(a) && a.next?.event === 'usage-reset' ? 'Another subscription’s limit holds every start' : REASON[a.reason] ?? `Held by: ${a.reason.replaceAll('-', ' ')}`;
  return `${on} is at its ${limitName(a.pool.limit ?? a.pool.window)} limit${a.stage_wait ? `, and ${STAGE_WAIT[a.stage_wait] ?? 'this stage waits for it'}` : ''}`;
}
const PASSED_OVER = {
  not_permitted: 'not allowed here', no_subscription: 'no subscription it can use', limited: 'at its own limit', stale_reading: 'at its limit when last read, with nothing newer',
  resume: 'can’t take a resumed session', fix: 'can’t take a fix', 'go-only': 'can’t take work moved to OpenCode Go', handoff: 'can’t take a handoff', 'later-stage': 'only takes work from its start', 'open-pr': 'can’t take work on an open PR',
  'no-login': 'named, but no sign-in could start it', usage: 'named, but it reached its limit', 'login-hold': 'resting after slow starts',
};
// The vendors the pass passed over for `a`, each with why.
export const passedOver = (a) => (a.alternatives ?? []).map(({ vendor, reason }) => `${VENDOR[vendor] ?? vendor}: ${PASSED_OVER[reason] ?? 'named, but it didn’t start'}`);
const EVENT = {
  'usage-reset': 'The limit resets', 'capacity-frees': 'A slot, memory or a lock frees', 'files-free': 'The files or worktree free', 'higher-priority-starts': 'The higher priority starts', 'hold-ends': 'The hold ends',
  'pace-slows': 'The pace slows', 'base-green': 'The base passes again', 'person-acts': 'You act on it', 'worker-ends': 'Its worker ends', 'next-pass': 'The next pass looks',
};
// When `a` may be looked at again, in ms, or null: an out-of-date record's limit still stands until its reset.
const lookAt = (a) => ms(a.next?.at) ?? (a.state === 'unknown' && byLimit(a) ? ms(a.pool?.resets_at) : null);
// What `a` waits for, and when that is known to come: a limit's reset, else the pass that next looks for it.
export function eventText(a, now) {
  const reset = a.state === 'unknown' && byLimit(a) && ms(a.pool?.resets_at) > now;
  const event = reset ? 'usage-reset' : a.next?.event, at = reset ? a.pool.resets_at : a.next?.at;
  return { what: EVENT[event] ?? EVENT['next-pass'], when: !at ? null : event === 'usage-reset' ? readText(at) : `Next pass ${readText(at)}` };
}

// What the tickets of one task came to, for its row: "2 running on Codex · 3 wait for Claude".
export function taskText(tickets) {
  const count = (say) => [...Map.groupBy(tickets.map(say).filter(Boolean), (x) => x)].map(([text, xs]) => `${xs.length} ${text}`);
  const said = count((a) => (a.state === 'running' ? `running on ${VENDOR[a.route?.vendor] ?? 'an unrecorded subscription'}` : ['stage', 'pool'].includes(a.state) ? `held for ${VENDOR[a.pool?.vendor] ?? 'a subscription'}` : a.state === 'waiting' ? 'waiting' : 'unconfirmed'));
  return said.join(' · ') || 'None';
}

// ---- why nothing runs ------------------------------------------------------------------------------------
// The supervisor's check of a reset comes up to 30 s after it, and its pass takes a little: later than this, it was missed.
const WAKE_MS = 2 * 60_000;
const spanText = (n) => { const min = Math.max(1, Math.floor(n / 60_000)); return min < 60 ? `${min} min` : min < 48 * 60 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}` : `${Math.floor(min / 1440)} days`; };

// The page's first line, by whether workers run and what waits:
//   busy      workers are running
//   none      nothing is ready, so nothing should run
//   eligible  no worker runs though a ticket could be looked at now: its limit's reset has gone by with no pass since,
//             or no pass has looked at its repo yet
//   held      no worker runs and something still holds every ticket
// Workers are this Mac's and the cloud's. -> { kind, title, body }
export function standing(snapshot, now) {
  const repos = reposOf(snapshot), tickets = ticketsOf(snapshot), waits = tickets.filter((a) => a.state !== 'running');
  const sum = (xs, k) => xs.reduce((n, r) => n + (r[k] ?? 0), 0);
  // A server from before `cloud` still gives each cloud ticket the last passes started.
  const running = Math.max((snapshot?.machine?.running ?? sum(repos, 'workers')) + sum(repos, 'cloud'), tickets.length - waits.length);
  const ready = Math.max(sum(repos, 'ready'), waits.length);
  const workers = plural(running, 'worker');
  const list = (xs) => xs.map((r) => `${r.name} ${r.ready}`).join(' · ');
  const where = list(repos.filter((r) => r.ready > 0));
  const next = waits.map(lookAt).filter((t) => t > now).sort((a, b) => a - b)[0] ?? null;
  const check = next == null ? 'no time known for the next check' : `next check ${readText(next)}`;
  const counts = `${[where, running > 0 && `${workers} running`].filter(Boolean).join(' · ')}. Ready counts alone cannot establish how many can launch.`;
  if (running > 0) return { kind: 'busy', title: ready ? `${ready} ready · ${check}` : `0 ready · ${workers} running`, body: ready ? counts : 'No ticket is waiting to start.' };
  if (!ready) return { kind: 'none', title: '0 workers · 0 ready · legitimate idle', body: 'Nothing can start until a ticket is admitted or a blocker clears. This isn’t lost time.' };
  const due = waits.filter((a) => recheckDue(a, now));
  const unseen = waits.length ? repos.filter((r) => r.ready > 0 && !r.passes?.length && !r.next?.length) : repos.filter((r) => r.ready > 0), fresh = sum(unseen, 'ready');
  const seen = fresh ? `${list(unseen)}. No pass has considered these tickets yet, so nothing is known to hold them.` : '';
  const held = waits.length - due.length, rest = held ? ` ${held} more held, ${check}.` : '';
  if (due.length) {
    const first = due.reduce((a, b) => (ms(b.pool.resets_at) < ms(a.pool.resets_at) ? b : a)), since = ms(first.pool.resets_at), late = now - since > WAKE_MS;
    return { kind: 'eligible', title: `0 workers · ${due.length + fresh} eligible · ${late ? 'missed wake' : 'recheck due'}`,
      body: `${VENDOR[first.pool.vendor] ?? 'A subscription'}’s limit reset at ${readText(since)} and no pass has looked since. Eligible time idle: ${spanText(now - since)}. The next pass reads the allowance again before anything starts.${seen && ` ${seen}`}${rest}` };
  }
  if (fresh) return { kind: 'eligible', title: `0 workers · ${fresh} eligible · not looked at yet`, body: `${seen}${rest}` };
  return { kind: 'held', title: `0 workers · ${ready} ready · held, ${check}`, body: counts };
}

// ---- the subscriptions -----------------------------------------------------------------------------------
// A reading older than this says nothing of the allowance now (usage-pace.mjs RECENT_MS).
const OLD_MS = 6 * 60 * 60_000;
const readings = (r) => [['weekly', r?.seven_day], ['five-hour', r?.five_hour]].filter(([, w]) => w).map(([name, w]) => `${w.pct}% ${name}`).join(' · ');
const HELD = { word: 'Held', tone: 'warn' }, OLD = { word: 'Unread', tone: 'warn' }, ELIGIBLE = { word: 'Eligible', tone: 'good' };
const STARTS = {
  claude: 'Any stage may start here. Desk checks its sign-in, the repo’s policy and the seat before each launch.',
  codex: 'In the fallback order, for new builds only. Room here isn’t a start: Desk checks its sign-in, the repo’s policy and the seat before each launch.',
  go: 'In the fallback order, for new builds only. Room here isn’t a start: Desk checks its key, the repo’s policy and the seat before each launch.',
};
// Why no new build may move from Claude to `vendor`, by the fallback setting alone, or null where one may.
const noFallback = (chain, vendor) => (!chain ? 'No fallback order is known' : !chain.on ? 'Fallback is off' : !chain.order.includes(vendor) ? 'The fallback order leaves it out' : null);
const notFallback = (why, vendor) => ({ status: { word: 'Not a fallback', tone: 'plain' }, text: `${why}, so no new build moves to it from Claude. ${vendor === 'codex' ? 'Reviews, and any repo set to code on Codex, still use it.' : 'A repo set to code on it still does.'}` });

// How one subscription stands: `held` is the limit on it ({ type, until, pct, separate }), or null; `why` what else keeps
// it from use, and `over` why the last pass passed it over. A limit whose own window was last read below 100%, or a pass
// that passed over one that now seems to have room, is in dispute, which is a reason to hold it, never to start. A limit
// apart from the whole windows (`separate`) is read by the pass alone, so nothing newer says it has room: it stays spent.
function cardOf({ vendor, id, name, account = null, reading = null, held, why = null, over = null }) {
  const now = readings(reading), base = { id, vendor, name, account, dispute: null };
  if (held) {
    const last = reading?.[held.type]?.pct ?? held.pct, until = held.until ? ` until ${readText(held.until)}` : '', limit = limitName(held.type);
    const spent = { word: 'Exhausted', tone: 'warn' };
    if (last != null && last < 100) {
      return { ...base, status: held.separate ? spent : HELD, text: `${now ? `${now}. ` : ''}${held.separate ? `At its ${limit} limit${until}, though the pass last read that allowance at ${last}%.` : `Its ${limit} hold${until} is disputed: that allowance last read ${last}%.`}`,
        dispute: { hold: `${limit} limit${until}`, pass: held.pct == null ? 'No figure recorded' : `${held.pct}% used`, latest: now || 'No newer reading', at: reading?.at ?? null } };
    }
    return { ...base, status: spent, text: `${now ? `${now}. ` : ''}At its ${limit} limit${until}.` };
  }
  if (why) return { ...base, status: HELD, text: `${now ? `${now}. ` : ''}${why}.` };
  if (over) {
    return { ...base, status: HELD, text: `${now ? `${now}. ` : ''}Disputed: the last pass passed it over, ${over}, but it now seems to have room.`,
      dispute: { hold: `Passed over, ${over}`, pass: 'No figure recorded', latest: now || 'Room, with no figure', at: reading?.at ?? null } };
  }
  return { ...base, status: ELIGIBLE, text: `${now ? `${now}. ` : ''}${STARTS[vendor]}` };
}

// A card for each Claude subscription a repo codes on, the Codex default, and OpenCode Go where this Mac has one.
export function poolsOf(snapshot, now) {
  const subs = snapshot?.subscriptions, chain = snapshot?.fallback_chain;
  // A server from before `passes` still gives each held ticket the limit on its pool.
  const holds = [...passesOf(snapshot).map((p) => p.usage), ...ticketsOf(snapshot).filter((a) => a.pool?.window).map((a) => a.pool)].filter((u) => u && (u.resets_at == null || ms(u.resets_at) > now));
  const heldOn = (vendor, login, limit = null) => {
    const u = holds.find((x) => x.vendor === vendor && x.login === login);
    return u ? { type: u.limit ?? u.window, until: u.resets_at, pct: u.pct ?? null, separate: !!u.limit } : limit ? { type: limit.type, until: limit.at, pct: null } : null;
  };
  // Only while a ticket still waits on that pass: one with none says nothing of the vendor.
  const skipped = ticketsOf(snapshot).flatMap((a) => a.alternatives ?? []);
  const over = (vendor) => { const s = skipped.find((x) => x.vendor === vendor && ['limited', 'stale_reading'].includes(x.reason)); return s ? PASSED_OVER[s.reason] : null; };
  const own = (vendor, s) => {
    const inOrder = vendor === 'codex' ? chain?.vendors?.find((v) => v.vendor === vendor) : null;
    const held = heldOn(vendor, s.name, s.limit), why = inOrder && !inOrder.usable ? inOrder.why : null, unused = vendor === 'codex' ? noFallback(chain, vendor) : null;
    const card = cardOf({ vendor, id: `${vendor} ${s.name}`, name: [VENDOR[vendor], vendor === 'claude' && s.plan].filter(Boolean).join(' '), account: s.email ?? s.label, reading: s.reading, held, why, over: over(vendor) });
    if (card.status === ELIGIBLE && unused) return { ...card, ...notFallback(unused, vendor) };
    if (card.status !== ELIGIBLE || (s.reading?.at != null && now - s.reading.at <= OLD_MS)) return card;
    return { ...card, status: OLD, text: s.reading?.at == null ? 'Its allowance hasn’t been read yet, so nothing shows it has room.' : `Its allowance was last read ${readText(s.reading.at)}, too long ago to show it has room.` };
  };
  const go = [...(chain?.vendors ?? []), ...(chain?.unused ?? [])].find((v) => v.vendor === 'go' && v.subscription);
  const goCard = () => {
    const card = { vendor: 'go', id: 'go', name: VENDOR.go, account: go.subscription.name }, unused = noFallback(chain, 'go');
    // A limit on it holds the repos set to code on it, whatever the fallback order says. One out of the order has no `usable`.
    const read = cardOf({ ...card, held: heldOn('go', go.subscription.name), why: go.usable === false ? go.why : null, over: over('go') });
    return read.status === ELIGIBLE && unused ? { ...read, ...notFallback(unused, 'go') } : read;
  };
  return [
    ...(subs?.claude ?? []).filter((s) => !s.off && (s.is_default || s.pinned?.length)).map((s) => own('claude', s)),
    ...(subs?.codex ?? []).filter((s) => !s.off && s.is_default).map((s) => own('codex', s)),
    ...(go ? [goCard()] : []),
  ];
}

// The tickets the last passes left to their own rules, which no model is asked about.
export function graphText(snapshot) {
  const sum = (k) => passesOf(snapshot).reduce((n, p) => n + (p.counts?.[k] ?? 0), 0);
  return [[sum('blocked'), 'behind a blocker'], [sum('parked'), 'parked'], [sum('open_pr'), 'with a PR open']].filter(([n]) => n).map(([n, what]) => `${n} ${what}`).join(' · ');
}

// ---- the shadow router -----------------------------------------------------------------------------------
const PICK = {
  order: 'first eligible in the policy’s order', none_eligible: 'no route was eligible', classification_unavailable: 'not assessed, so the configured route', below_threshold: 'the assessment wasn’t sure enough, so the configured route',
  disclosure_denied: 'nothing could be sent for assessment', out_of_scope: 'not a new build', local_inactive: 'local routes are off',
};
export const pickText = (p) => (!p ? 'Not recorded' : p.rule ? `rule ${p.rule}` : PICK[p.reason] ?? String(p.reason ?? 'no reason recorded').replaceAll('_', ' '));
// Whether the server says the router records nothing now. One from before `observer` says nothing of it.
export const stopped = (observer) => ['off', 'invalid'].includes(observer);
// The recorded decisions that hold a recommendation: a start it skipped, which an older server lists, has none.
export const shadowsOf = (body) => (body?.items ?? []).filter((d) => d.status === 'observed');
export const shadowRoute = (d) => d.jev?.route ?? d.control?.route ?? null;

// Each stage of work the router judges (model-router.mjs ACTIVITIES), and the tasks of the board's rows it is part of.
export const ACTIVITY = { intake: 'Intake', research: 'Research', planning: 'Planning', build: 'New build', review: 'Review', refutation: 'Check of the review', tests: 'Tests', repairs: 'Repairs', release: 'Release', recovery: 'Recovery' };
const OF_TASK = { build: ['build'], review: ['review'], resume: ['repairs', 'recovery'], commit: ['release'] };
// The newest recommendation for `task`, from the tickets' latest stage `records` and the new builds' `picks`:
// { ticket, at, route (null for a hold), software }, or null with none.
export function taskPick(task, records, picks) {
  const found = records.filter((r) => r.latest).flatMap((r) => r.decisions.filter((d) => OF_TASK[task].includes(d.activity)).slice(0, 1)
    .map((d) => ({ ticket: r.ticket, at: r.pass_at, route: d.route === 'software' ? d.escalation : d.route, software: d.route === 'software' })));
  const pick = task === 'build' && picks[0] ? [{ ticket: picks[0].ticket, at: picks[0].start_at ?? picks[0].at, route: shadowRoute(picks[0]), software: false }] : [];
  return [...pick, ...found].reduce((a, b) => (a && ms(a.at) >= ms(b.at) ? a : b), null);
}

// What ran for a stage record or a new build's pick: { route, text }, `route` only where the session named its model.
const heldText = (reason) => (byLimit({ reason }) ? 'A usage limit held it' : REASON[reason] ?? (reason ? `Held by: ${reason.replaceAll('-', ' ')}` : 'The pass recorded no reason'));
export function executedOf({ real = { verdict: 'started' }, attempt, ran, configured }) {
  if (real.verdict !== 'started') return { route: null, word: 'Nothing started', text: `${heldText(real.reason)}.` };
  if (ran?.route) return { route: ran.route, word: null, text: 'Named by the session itself as it began.' };
  const set = ran?.asked ?? configured, on = VENDOR[real.vendor] ? `Started on ${VENDOR[real.vendor]}. ` : '';
  return { route: null, word: 'Not confirmed', text: `${on}${!attempt ? 'The pass recorded no attempt to match it to.' : ran ? 'The session never named the model it ran.' : 'No finished session is recorded for this attempt yet.'}${set ? ` It was set to ${set}.` : ''}` };
}

const RULED_OUT = {
  not_in_snapshot: 'not read', evidence_missing: 'no approval on record', evidence_unverified: 'its approval had not begun', evidence_expired: 'its approval had expired', bench_unpassed: 'has not passed the bench', endpoint_unusable: 'its provider could not be used',
  harness_unsupported: 'runs in a tool the policy does not allow', tools_insufficient: 'lacks a tool the work needs', context_unknown: 'its context size is not known', context_insufficient: 'its context is too small', handling_unknown: 'how it handles data is not known',
  handling_disallowed: 'how it handles data is not allowed', sensitive_disallowed: 'not allowed for sensitive files', model_prohibited: 'never allowed', spend_unapproved: 'paid per use, with no approved budget', login_missing: 'no sign-in for it', allowance_exhausted: 'at its limit',
  licence_unknown: 'its licence is not known', host_unpinned: 'its host is not fixed', boundary_unknown: 'where it runs is not known', local_inactive: 'local routes are off', role_unapproved: 'not approved for this stage', head_unknown: 'no commit recorded', head_moved: 'the commit moved after the pass',
  author_unknown: 'who wrote the work is not confirmed', self_review: 'its maker wrote some of the work', reviewer_unknown: 'no review to check', same_reviewer: 'its maker gave the review',
};
export const ruledOut = ({ reasons }) => reasons.map((r) => RULED_OUT[r] ?? r.replaceAll('_', ' ')).join(', ');
const LOOK = {
  'usage-reset': 'its limit resets', 'evidence-starts': 'an approval begins', 'evidence-renewed': 'an approval is renewed', 'bench-passes': 'a route passes the bench', 'next-reading': 'it is next read', 'person-signs-in': 'you sign in', 'head-recorded': 'a commit is recorded',
  'next-pass': 'the next pass looks', 'person-reviews': 'a person reviews it', 'policy-changes': 'the policy changes',
};
export const lookAgain = (next) => (next && `Worth another look once ${LOOK[next.event] ?? 'something changes'}${next.at ? `, ${readText(next.at)}` : ''}.`);
