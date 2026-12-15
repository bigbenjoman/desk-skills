// Whether the outside reviewer a §4 State check of kind external reads (its gate reviewer, a bot such
// as a review app) has stopped reviewing across the repo, rather than one PR waiting on it. Each pass's
// fix-tries step reads that reviewer's reviews on every ready PR waiting for it; the pass records here,
// per reviewer login, the latest review it saw, how long each of its recent reviews took after the PR
// first waited on it, and which PRs wait now, in <repo state>/gate-reviewer.json:
//   { reviewers: { <login>: { last: ISO|null, lags: [minutes], seeded?: ISO, asked?: { id, since }, waiting: { <pr>: { head, since, batch? } } } },
//     outages: [{ login, from, to: ISO|null }] }   (outagesAfter)
// A reviewer new to the record is seeded from GitHub once (seedOf): its latest review on the repo, its
// recent lags, and when each PR waiting on it began waiting, so an outage already under way when the
// record starts reads as down at once, from when it began.
// Down is: ready PRs waiting on it, none reviewed for longer than its threshold (four times its recent
// median lag, at least an hour), and no review from it in that time. The pass then puts one repo-level
// ask to the person in place of each PR's wait, within working hours only, and drops it on the
// reviewer's next review. The reviewer's `asked` ({ id, since }) is the ask raised for its quiet spell.
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic, lock, unlock } from './dir-lock.mjs';
import { addAsk, readAsks, settleReviewer } from './asks.mjs';
import { loginIn } from './gate.mjs';

export const FLOOR_MIN = 60;
export const LAGS_KEPT = 20;
const fileOf = (state) => join(state, 'gate-reviewer.json');
const iso = (ms) => new Date(ms).toISOString();

// The record, { reviewers: {} } where there is none or it cannot be read.
export function readRecord(state) {
  try { const r = JSON.parse(readFileSync(fileOf(state), 'utf8')); return r?.reviewers ? r : { reviewers: {} }; } catch { return { reviewers: {} }; }
}
export const writeRecord = (state, rec) => writeJsonAtomic(fileOf(state), rec);
export const hasRecord = (state) => existsSync(fileOf(state));

// The minutes a reviewer may go without a review while PRs wait before it reads as down: four times
// the median of its recent lags, at least FLOOR_MIN.
export function threshold(lags = []) {
  const xs = lags.filter(Number.isFinite).sort((a, b) => a - b);
  if (!xs.length) return FLOOR_MIN;
  const mid = xs.length >> 1;
  const median = xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
  return Math.max(FLOOR_MIN, 4 * median);
}

// The record after one pass of `batch` (each batch's pass reads only its own PRs, so it replaces only
// its own waits; null is the standing batch): `seen`, the reviewer reads it made ({ login, pr, head,
// reviewedAtHead, last: ISO of its latest review on that PR, or null }), and `waits`, its PRs waiting on
// a reviewer ({ login, pr, head }). A PR waiting at the same head keeps when it began; one reviewed at
// the head it waited at adds its lag. -> a new record
// `live`, the repo's named batches that still exist (null: not read): a wait of a batch no longer among
// them, archived without a last pass, goes, as no pass of it will clear it.
// `began`, { <login>: { <pr>: ISO } } from seedOf: when each PR began waiting, read from GitHub, which a
// wait new to the record starts from, and which moves an earlier start back.
export function update(rec, { seen = [], waits = [], now = Date.now(), batch = null, live = null, began = {} }) {
  const mine = (w) => (w.batch ?? null) === batch;
  const gone = (w) => live != null && w.batch != null && !live.includes(w.batch);
  const out = { reviewers: { ...rec.reviewers } };
  const of = (login) => (out.reviewers[login] = { last: null, lags: [], waiting: {}, ...out.reviewers[login] });
  for (const x of seen) {
    const r = of(x.login);
    if (x.last && (!r.last || Date.parse(x.last) > Date.parse(r.last))) r.last = x.last;
    const w = r.waiting?.[x.pr];
    if (x.reviewedAtHead && w && w.head === x.head && x.last) {
      const lag = (Date.parse(x.last) - Date.parse(w.since)) / 60000;
      if (Number.isFinite(lag) && lag >= 0) r.lags = [...(r.lags ?? []), Math.round(lag)].slice(-LAGS_KEPT);
    }
  }
  for (const w of waits) of(w.login);
  for (const login of Object.keys(out.reviewers)) {
    const r = out.reviewers[login];
    const before = r.waiting ?? {};
    // Another batch's waits stay as its own last pass left them.
    r.waiting = Object.fromEntries(Object.entries(before).filter(([, w]) => !mine(w) && !gone(w)));
    for (const w of waits.filter((x) => x.login === login)) {
      const had = before[w.pr];
      const b = began[login]?.[w.pr] && Date.parse(began[login][w.pr]) <= now ? began[login][w.pr] : null;
      const since = had && had.head === w.head ? (b && Date.parse(b) < Date.parse(had.since) ? b : had.since) : b ?? iso(now);
      r.waiting[w.pr] = { head: w.head, since, ...(batch ? { batch } : {}), ...(w.repair ? { repair: true } : {}) };
    }
  }
  return out;
}

// Seeding from GitHub. A cold seed reads the repo's most recently updated PRs, SEED_PRS a page, until
// it has the reviewer's latest review (a review updates its PR, so one no older than the oldest PR read
// is the latest), or SEED_PAGES pages, past which its last review is left unknown.
export const SEED_PRS = 50;
export const SEED_PAGES = 4;
// REVIEW_PAGES: how many earlier pages of one PR's reviews a seed reads to find that reviewer's.
export const REVIEW_PAGES = 5;
const reviewsQuery = (n) => `query($owner:String!,$name:String!,$before:String!){repository(owner:$owner,name:$name){pullRequest(number:${Number(n)}){reviews(last:100,before:$before){pageInfo{hasPreviousPage startCursor} nodes{author{login} submittedAt}}}}}`;
const PR_FIELDS = 'number createdAt updatedAt commits(last:1){nodes{commit{committedDate}}} timelineItems(itemTypes:[READY_FOR_REVIEW_EVENT],last:20){nodes{... on ReadyForReviewEvent{createdAt}}} reviews(last:50){pageInfo{hasPreviousPage startCursor} nodes{author{login} submittedAt}}';
// The GraphQL query for a seed ($owner, $name; with `cold` $q, seedSearch's, and with `after` $after):
// each of `prs`, and with `cold` a page of the repo's most recently updated PRs too.
export function seedQuery(prs, cold, after = false) {
  const each = prs.map((n) => `p${Number(n)}: pullRequest(number:${Number(n)}){${PR_FIELDS}}`).join(' ');
  const recent = cold ? `recent: search(query:$q,type:ISSUE,first:${SEED_PRS}${after ? ',after:$after' : ''}){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{${PR_FIELDS}}}} ` : '';
  return `query($owner:String!,$name:String!${cold ? ',$q:String!' : ''}${cold && after ? ',$after:String!' : ''}){${recent}repository(owner:$owner,name:$name){${each || 'id'}}}`;
}
// A seed for `login` in `repo` read through `gql(query, vars)` (the payload, or null unread): seedOf's
// result over every page read, or null where a page could not be read.
export function seedRead(gql, repo, login, prs, cold) {
  const nodes = [];
  let named = null;
  let after = null;
  // Proven: the PRs ran out, or the latest review read is no older than the oldest PR read.
  let proven = false;
  for (let page = 0; page < (cold ? SEED_PAGES : 1); page++) {
    const p = gql(seedQuery(page ? [] : prs, cold, !!after), { ...(cold ? { q: seedSearch(repo) } : {}), ...(after ? { after } : {}) });
    if (!p?.data) return null;
    if (!page) named = p.data.repository ?? {};
    if (!cold) { if (!fill(gql, Object.values(named).filter((n) => n?.number), login)) return null; break; }
    const r = p.data.recent ?? {};
    const fresh = (r.nodes ?? []).filter((n) => n?.number);
    if (!page && !fill(gql, Object.values(named).filter((n) => n?.number), login)) return null;
    if (!fill(gql, fresh, login)) return null;
    nodes.push(...fresh);
    const floor = nodes.map((n) => n.updatedAt).filter(Boolean).sort()[0];
    const last = seedOf({ data: { recent: { nodes } } }, login).last;
    if (!r.pageInfo?.hasNextPage || (last && floor && Date.parse(last) >= Date.parse(floor))) { proven = true; break; }
    after = r.pageInfo.endCursor;
  }
  const s = seedOf({ data: { recent: { nodes }, repository: named } }, login);
  // Past the pages, a later review may sit on a PR not read: its last review is unknown, not the one read.
  return cold && !proven ? { ...s, last: null } : s;
}
// Each of `prs` whose reviews are cut off with none of `login`'s shown has its earlier reviews read in,
// REVIEW_PAGES pages at most, until one of that reviewer's is among them or none are left. -> false where
// a page could not be read or the pages ran out first: no other author's review stands in for theirs.
function fill(gql, prs, login) {
  for (const p of prs) {
    for (let page = 0; cutOff(p, login); page++) {
      if (page >= REVIEW_PAGES) return false;
      const r = gql(reviewsQuery(p.number), { before: p.reviews.pageInfo.startCursor })?.data?.repository?.pullRequest?.reviews;
      if (!r) return false;
      p.reviews = { pageInfo: r.pageInfo ?? {}, nodes: [...(r.nodes ?? []), ...(p.reviews.nodes ?? [])] };
    }
  }
  return true;
}
const cutOff = (p, login) => !!p.reviews?.pageInfo?.hasPreviousPage && !(p.reviews.nodes ?? []).some((r) => loginIn(r?.author?.login, login));
export const seedSearch = (repo) => `repo:${repo} is:pr sort:updated-desc`;

// What a seed query's payload says of `login`: { last (its latest review read), lags (minutes from each
// recent PR's ready time to its first review after it, oldest first), began ({ <pr>: ISO }, when each
// PR queried by number began waiting: the latest of its ready time, its head commit, and that
// reviewer's last review on it) }.
export function seedOf(payload, login) {
  const d = payload?.data ?? {};
  const reviews = (p) => (p.reviews?.nodes ?? []).filter((r) => r?.submittedAt && loginIn(r.author?.login, login)).map((r) => r.submittedAt).sort();
  const latest = (p) => reviews(p).at(-1) ?? null;
  const readies = (p) => (p.timelineItems?.nodes ?? []).map((e) => e?.createdAt).filter(Boolean).sort();
  const recent = (d.recent?.nodes ?? []).filter((p) => p?.number);
  const named = Object.entries(d.repository ?? {}).filter(([k, p]) => /^p\d+$/.test(k) && p?.number).map(([, p]) => p);
  // Pages read without reaching its latest review leave it unknown (null): no other activity stands in,
  // and verdict then counts the quiet from when the oldest PR began waiting.
  const last = [...recent, ...named].map(latest).filter(Boolean).sort().at(-1) ?? null;
  const lags = [];
  for (const p of recent) {
    // A PR whose earlier reviews were not read cannot say which of that reviewer's came first.
    const first = p.reviews?.pageInfo?.hasPreviousPage ? null : reviews(p)[0];
    if (!first) continue;
    const ready = readies(p).filter((t) => t <= first).at(-1) ?? p.createdAt;
    const lag = (Date.parse(first) - Date.parse(ready)) / 60000;
    if (Number.isFinite(lag) && lag >= 0) lags.push({ at: first, lag: Math.round(lag) });
  }
  const began = {};
  for (const p of named) {
    const ts = [readies(p).at(-1) ?? p.createdAt, p.commits?.nodes?.[0]?.commit?.committedDate, latest(p)].map((t) => Date.parse(t)).filter(Number.isFinite);
    if (ts.length) began[p.number] = iso(Math.max(...ts));
  }
  return { last, lags: lags.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-LAGS_KEPT).map((x) => x.lag), began };
}

// The record with each reviewer that PRs wait on seeded where it needs it, through `seed(login, prs,
// cold)` (seedOf's result, or null unread): one not yet seeded is read cold, with every PR waiting on it;
// one seeded already, only for the PRs new to its waits. -> { rec, began, lines, fresh (the logins read
// cold this pass) }
export function seeded(rec, waits, seed, now = Date.now()) {
  const out = { reviewers: { ...rec.reviewers } };
  const began = {};
  const lines = [];
  const fresh = new Set();
  for (const login of [...new Set(waits.map((w) => w.login))]) {
    const r = out.reviewers[login];
    const cold = !r?.seeded;
    const prs = waits.filter((w) => w.login === login && (cold || !r.waiting?.[w.pr])).map((w) => w.pr);
    if (!cold && !prs.length) continue;
    let s = null;
    try { s = seed(login, prs, cold); } catch { s = null; }
    if (!s) { lines.push(`gate reviewer: ${login}'s reviews could not be read from GitHub, so its record goes on what the passes saw`); continue; }
    began[login] = s.began ?? {};
    if (!cold) continue;
    const last = [r?.last, s.last].filter(Boolean).sort().at(-1) ?? null;
    out.reviewers[login] = { last, lags: r?.lags?.length ? r.lags : s.lags ?? [], waiting: r?.waiting ?? {}, seeded: iso(now) };
    fresh.add(login);
  }
  return { rec: out, began, lines, fresh };
}

// Whether `login` reads as down: { down, since (its last review, else when the oldest wait began),
// prs (the PRs waiting, oldest first), threshold (minutes) }.
export function verdict(rec, login, now = Date.now()) {
  const r = rec.reviewers?.[login];
  const waiting = Object.entries(r?.waiting ?? {}).map(([pr, w]) => ({ pr: Number(pr), since: w.since })).sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
  const t = threshold(r?.lags);
  if (!waiting.length) return { down: false, since: r?.last ?? null, prs: [], threshold: t };
  const oldest = Date.parse(waiting[0].since);
  const quiet = r.last ? Math.min(now - Date.parse(r.last), now - oldest) : now - oldest;
  return { down: quiet > t * 60000, since: r.last ?? waiting[0].since, lastSeen: !!r.last, prs: waiting.map((w) => w.pr), threshold: t };
}

// The ask for a reviewer that reads as down, and a message the person can send as it is. `owner`: who
// runs it, from §4 Infra and security owner, or null. -> { text, draft, contract (needs-you-contract.mjs) }
export function downAsk(login, v, { repo, owner = null } = {}) {
  const prs = v.prs.map((n) => `#${n}`).join(', ');
  const n = v.prs.length;
  const when = v.lastSeen ? `since ${v.since}` : `since ${v.since}, when the oldest PR began waiting on it`;
  const draft = `${owner ? `Hi ${owner}, ` : ''}${login} has posted no review on ${repo} ${when}, and ${n} ready PR${n === 1 ? ' is' : 's are'} waiting on it (${prs}). It usually reviews well within ${Math.round(v.threshold / 4)} minutes. Could you check whether it is running?`;
  const text = `gate reviewer down: ${login} has posted no review ${when} (over ${v.threshold} minutes, four times its usual wait), and ${n} ready PR${n === 1 ? ' is' : 's are'} waiting on it (${prs}). ${owner ? `${owner} runs it (§4 Infra and security owner): send` : 'Send whoever runs it'} this as it is: "${draft}". This clears itself on ${login}'s next review`;
  const contract = {
    blocked: `${prs}: ${n === 1 ? 'it cannot' : 'none of them can'} merge until ${login} reviews ${n === 1 ? 'it' : 'them'}`,
    why_you: `only ${owner ?? 'whoever runs it'} can restart ${login}, and desk has no way to reach them`,
    recommendation: `send ${owner ?? 'whoever runs it'} the message above`,
    if_silent: `${n === 1 ? 'the PR waits' : 'the PRs wait'} for ${login} to review; each pass checks again and drops this on its next review`,
  };
  return { text, draft, contract };
}

// Working hours, when a down reviewer is put to the person: Monday to Friday, local time, from the first
// of `times` (§3b Check-in times, digest.mjs checkinTimes's, sorted) to the last, or to midnight with one.
// -> { open, next (a Date: the next start, null while open) }
export function workingHours(times, now = Date.now()) {
  const d = new Date(now);
  const hm = (t) => t.split(':').map(Number);
  const at = (day, [h, m]) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
  const weekday = (x) => x.getDay() >= 1 && x.getDay() <= 5;
  const first = hm(times[0]);
  const end = times.length > 1 && times.at(-1) !== times[0] ? at(d, hm(times.at(-1))) : at(d, [24, 0]);
  if (weekday(d) && d >= at(d, first) && d < end) return { open: true, next: null };
  for (let ahead = 0; ahead < 8; ahead++) {
    const s = at(new Date(d.getFullYear(), d.getMonth(), d.getDate() + ahead), first);
    if (weekday(s) && s > d) return { open: false, next: s };
  }
  return { open: false, next: null };
}
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (x) => String(x).padStart(2, '0');
const localWhen = (t) => `${DAYS[t.getDay()]} ${t.getDate()} ${MONTHS[t.getMonth()]} ${p2(t.getHours())}:${p2(t.getMinutes())}`;

// A red base's repair PR waiting on a gate reviewer holds every merge into that base behind it, so it
// is put to the person once it has waited REPAIR_WAIT_MIN, rather than after the reviewer's outage
// threshold (at least FLOOR_MIN, four times its usual wait). A wait is a repair's where the pass marks it
// so (`repair` on the wait, kept on the record's entry, so every batch's pass reads it).
export const REPAIR_WAIT_MIN = 30;
// The repair PRs `login` has kept waiting REPAIR_WAIT_MIN or more: [{ pr, since }], oldest first.
export function repairWaits(rec, login, now = Date.now()) {
  return Object.entries(rec.reviewers?.[login]?.waiting ?? {}).filter(([, w]) => w?.repair && now - Date.parse(w.since) >= REPAIR_WAIT_MIN * 60000)
    .map(([pr, w]) => ({ pr: Number(pr), since: w.since })).sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
}
// The ask for repair PRs `ws` (repairWaits) kept waiting on `login`. `owner` as downAsk's.
export function repairAsk(login, ws, { repo, owner = null, now = Date.now() } = {}) {
  const prs = ws.map((w) => `#${w.pr}`).join(', ');
  const mins = Math.round((now - Date.parse(ws[0].since)) / 60000);
  const it = ws.length === 1 ? 'it' : 'them';
  return `red base repair waits on review: ${login} has not reviewed ${prs} on ${repo} in ${mins} minutes, and ${ws.length === 1 ? 'it is the repair' : 'they are repairs'} of a red base that holds every merge into it. `
    + `${owner ? `${owner} runs ${login} (§4 Infra and security owner): ask them` : `Ask whoever runs ${login}`} to review ${it} now. This clears itself once ${login} reviews ${it}`;
}

// One pass's step, after its fix tries: the record updated with `seen` and `waits`, each reviewer that
// reads as down put to the person as one ask in `state` (the repo's), the last pass's for it brought up
// to date under its id while the outage is the same, in place of each PR's wait line, and the ask of one whose
// outage has ended (its next review seen, or nothing waiting on it) dropped. A reviewer not down that keeps a
// red base's repair waiting (repairWaits) gets the same one ask, worded for the repair, kept while it waits.
// A dry run writes nothing. -> the pass's report lines
// `seed`: seeded's reader, also the repo-wide read of a reviewer's latest review before it is called
// down (repoLast), or null to read nothing from GitHub.
// `urgent(key)`: whether the PR of ticket `key` is a red base's repair, or null where none is.
// `hours`: §3b Check-in times (workingHours), outside which a down reviewer raises no ask, the pass line
// saying when it will; null asks at any hour. An ask the person took off the list is not raised again
// while the same quiet spell (its `since`) goes on.
export function reviewerStep(state, { seen = [], waits: all = [], now = Date.now(), owner = null, repo = '', dry = false, batch = null, live = null, seed = null, urgent = null, hours = null } = {}) {
  const waits = urgent ? all.map((w) => (urgent(w.key) ? { ...w, repair: true } : w)) : all;
  if (!seen.length && !waits.length && !hasRecord(state)) return [];
  // The record is the repo's, shared by its batches' passes: read, changed and written under its lock.
  let held = null;
  if (!dry) {
    try { mkdirSync(state, { recursive: true }); lock(`${fileOf(state)}.lock`); held = `${fileOf(state)}.lock`; } catch (e) {
      return [...waits.map((w) => w.line), `gate reviewer: its record could not be locked (${firstLine(e)}), so whether it is down is not known this pass`];
    }
  }
  try { return step(state, { seen, waits, now, owner, repo, dry, batch, live, seed, hours }); } finally { if (held) unlock(held); }
}
function step(state, { seen, waits, now, owner, repo, dry, batch, live, seed, hours }) {
  const lines = [];
  let rec;
  let sd;
  try {
    const base = readRecord(state);
    sd = seed ? seeded(base, waits, seed, now) : { rec: base, began: {}, lines: [], fresh: new Set() };
    lines.push(...sd.lines);
    rec = { ...update(sd.rec, { seen, waits, now, batch, live, began: sd.began }), outages: Array.isArray(base.outages) ? base.outages : [] };
  } catch (e) {
    return [...waits.map((w) => w.line), `gate reviewer: its record could not be read (${firstLine(e)}), so whether it is down is not known this pass`];
  }
  const down = new Set();
  const downSince = {};
  // An ask's outage has ended once its reviewer has reviewed since it was raised, or nothing waits on it.
  // Waits that restart on a new head end nothing: the same outage keeps its ask and its not-now.
  const ended = (a) => {
    const r = rec.reviewers[a.login];
    return !Object.keys(r?.waiting ?? {}).length || (!!r.last && Date.parse(r.last) > Date.parse(a.at));
  };
  for (const login of Object.keys(rec.reviewers)) {
    let v = verdict(rec, login, now);
    if (!v.down) continue;
    // The record sees only the PRs desk tracks: before calling it down, its latest review is read across
    // the repo (seedRead's proven read, through `seed`), and one there within the threshold means it is
    // only behind on desk's PRs. One seeded cold this pass was read so already.
    if (seed && !sd.fresh.has(login)) {
      const latest = repoLast(seed, login);
      if (latest === undefined) lines.push(`gate reviewer: ${login}'s latest review across the repo could not be read from GitHub, so whether it is down goes on what the passes saw`);
      else if (latest && (!rec.reviewers[login].last || Date.parse(latest) > Date.parse(rec.reviewers[login].last))) {
        rec.reviewers[login] = { ...rec.reviewers[login], last: latest };
        v = verdict(rec, login, now);
        if (!v.down) continue;
      }
    }
    down.add(login);
    downSince[login] = v.since;
    const { text, contract } = downAsk(login, v, { repo, owner });
    const reads = `gate reviewer: ${login} reads as down: no review since ${v.since}, over its ${v.threshold}-minute threshold, while ${v.prs.length} ready PR(s) wait on it (${v.prs.map((n) => `#${n}`).join(', ')})`;
    const wh = hours?.length ? workingHours(hours, now) : { open: true };
    if (!wh.open) {
      lines.push(`${reads}: outside working hours (Monday to Friday, ${hours[0]} to ${hours.length > 1 ? hours.at(-1) : 'midnight'} local), so no one is asked now; it is put on the needs-you list at the next working-hours start${wh.next ? `, ${localWhen(wh.next)}` : ''}, if still down`);
      continue;
    }
    const asked = rec.reviewers[login].asked;
    if (asked?.since === v.since && !readAsks(state).some((a) => a.id === asked.id)) {
      lines.push(`${reads}: needs-you ask ${asked.id} for this quiet spell was taken off the list, so it is not raised again until ${login} reviews or a new spell starts`);
      continue;
    }
    lines.push(`${reads}: on the needs-you list in place of each PR's wait`);
    if (dry) continue;
    try {
      // The same outage keeps its ask, its text brought up to date; an ended one's ask goes for a fresh one.
      settleReviewer(state, (a) => a.login === login && ended(a));
      const { id } = addAsk(state, text, now, { settles: 'reviewer', login, contract });
      rec.reviewers[login] = { ...rec.reviewers[login], asked: { id, since: v.since } };
    } catch (e) { lines.push(`gate reviewer: the ask for ${login} could not be recorded (${firstLine(e)})`); }
  }
  for (const login of Object.keys(rec.reviewers)) {
    if (!down.has(login) && rec.reviewers[login].asked) { const { asked, ...r } = rec.reviewers[login]; rec.reviewers[login] = r; }
  }
  const repairs = new Set();
  for (const login of Object.keys(rec.reviewers)) {
    const ws = down.has(login) ? [] : repairWaits(rec, login, now);
    if (!ws.length) continue;
    repairs.add(login);
    lines.push(`gate reviewer: ${login} has kept red base repair ${ws.map((w) => `#${w.pr}`).join(', ')} waiting ${REPAIR_WAIT_MIN} minutes or more: on the needs-you list, as every merge into that base waits behind it`);
    if (dry) continue;
    try { addAsk(state, repairAsk(login, ws, { repo, owner, now }), now, { settles: 'reviewer', login }); } catch (e) { lines.push(`gate reviewer: the repair ask for ${login} could not be recorded (${firstLine(e)})`); }
  }
  for (const w of waits) if (!down.has(w.login)) lines.push(w.line);
  if (dry) return lines;
  try {
    for (const a of settleReviewer(state, (x) => !down.has(x.login) && !repairs.has(x.login) && ended(x))) lines.push(`needs-you: ask ${a.id} dropped, as the gate reviewer it named reviews again or nothing waits on it`);
  } catch (e) { lines.push(`gate reviewer: its asks could not be rechecked (${firstLine(e)})`); }
  rec.outages = outagesAfter(rec.outages, downSince, now);
  try { writeRecord(state, rec); } catch (e) { lines.push(`gate reviewer: its record could not be written (${firstLine(e)})`); }
  return lines;
}

// The outage history after a pass: each reviewer down now has one open outage ({ login, from: its last
// review or first wait, to: null }); one no longer down has its open outage closed at `now`. The
// newest OUTAGES_KEPT are kept, for merge-stages.mjs to leave the waits inside them out of its medians.
export const OUTAGES_KEPT = 50;
export function outagesAfter(outages, downSince, now = Date.now()) {
  const out = (outages ?? []).map((o) => ({ ...o }));
  for (const o of out) if (o.to == null && !(o.login in downSince)) o.to = iso(now);
  for (const [login, since] of Object.entries(downSince)) {
    if (!out.some((o) => o.login === login && o.to == null)) out.push({ login, from: since ?? iso(now), to: null });
  }
  return out.slice(-OUTAGES_KEPT);
}
// The outside reviewer a red PR waits on through an outage still open (outagesAfter's, `to` null), or
// null: only where every one of `red` (its red check names) is a §4 State check of kind external
// (`stateChecks`, parsed) whose reviewer has one. Nothing failed there: no review came, and the driver
// reruns no state check. -> { login, since (the outage's `from`) }
export function waitingOnDown(red, stateChecks, outages) {
  const open = new Map((outages ?? []).filter((o) => o?.to == null && o.login).map((o) => [o.login, o.from ?? null]));
  if (!red?.length || !open.size) return null;
  const ext = new Map((stateChecks ?? []).filter((c) => c.kind === 'external').map((c) => [c.name, c.login]));
  const logins = red.map((n) => ext.get(n));
  if (logins.some((l) => !l || !open.has(l))) return null;
  return { login: logins[0], since: open.get(logins[0]) };
}

// `login`'s latest review across the repo, through `seed` read cold for no PR: an ISO time, null where
// none is proven among the pages read, or undefined where GitHub could not be read.
function repoLast(seed, login) {
  let s;
  try { s = seed(login, [], true); } catch { s = null; }
  return s ? s.last ?? null : undefined;
}
const firstLine = (e) => String(e?.message ?? e).split('\n')[0];
