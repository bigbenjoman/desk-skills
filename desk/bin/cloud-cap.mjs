// Cloud cap: adjust from data. With the machine profile's `cloud-cap-adjust` row on, the pass moves the
// cloud cap (§3b "Cloud sessions at once", the number it starts from) up or down by one from what it
// measures, between the row's floor and ceiling. Off (unset is off: a machine opts in), the cap is the
// §3b row's number and nothing here runs.
//
// Up by one once every one of these has held for the whole window (cloud-cap-window-min):
//   demand    the cloud cap is full and ready cloud-able tickets are waiting
//   usage     7-day usage is at or under an even pace to its reset (usage-pace.mjs)
//   prs       open cloud PRs are not piling up: no more than the cap open, or as many merged as opened
//             in the window
//   sessions  no cloud session is erroring (a start that failed and parked, or one abandoned, in the
//             window) or stalling (sent the retry follow-up for going quiet, with no PR yet)
//   findings  cloud PRs' review findings are no worse than local ones
// Down by one when any of usage, prs, sessions or findings reads bad (demand only says whether more
// cloud room is wanted: no waiting ticket is not the cloud doing badly), at most once a window. Never
// under the floor or over the ceiling. A signal that cannot be read (no usage reading, too few findings
// to compare) is neither: it holds a raise back and lowers nothing.
//
// The rows (machine profile Sizing, set with `desk-env machine set`; machine.mjs checks each):
//   cloud-cap-adjust      off | on <floor>-<ceiling>   off when unset, e.g. `on 2-8`
//   cloud-cap-window-min  minutes each raise needs every signal good, and between changes   60
//
// The batch keeps { n, good_since, changed_at, last } as cloud_cap (pass.mjs); each change is appended
// to <state>/cloud-cap.jsonl and named in the pass report, and desk-q shows the cap and the last change.

export const ADJUST_KEY = 'cloud-cap-adjust';
export const WINDOW_KEY = 'cloud-cap-window-min';
export const DEFAULT_WINDOW_MIN = 60;
// The fewest finished tickets with a review findings line each side needs before cloud and local
// findings are compared.
export const MIN_FINDINGS = 3;
export const SIGNALS = Object.freeze(['demand', 'usage', 'prs', 'sessions', 'findings']);
// The signals whose going bad lowers the cap.
const LOWERS = Object.freeze(['usage', 'prs', 'sessions', 'findings']);

// The park line pass.mjs spawnCloud writes for a cloud start that failed, whatever failed.
export const START_FAILED = /^cloud worker did not start\b/;

const ROW_FORM = /^on\s+(\d+)\s*-\s*(\d+)$/;
// What is wrong with a cloud-cap-adjust value, or null: `off`, or `on <floor>-<ceiling>` with the floor
// at most the ceiling.
export function adjustProblem(raw) {
  const v = String(raw ?? '').trim();
  if (v === 'off') return null;
  const m = ROW_FORM.exec(v);
  if (!m) return `\`${ADJUST_KEY}\` is "${v}": want off, or on <floor>-<ceiling> (e.g. on 2-8)`;
  if (Number(m[1]) > Number(m[2])) return `\`${ADJUST_KEY}\` is "${v}": want the floor (${m[1]}) at most the ceiling (${m[2]})`;
  return null;
}

// The rows through `get(key)` (a profile value or null): -> { on, floor, ceiling, windowMin, problems }.
// On only where cloud-cap-adjust reads `on <floor>-<ceiling>`; a value that does not read is off and a
// problem. A window row that does not read is its default and a problem, said only while it is on.
export function cloudCapRows(get) {
  const raw = get(ADJUST_KEY);
  const v = raw == null ? '' : String(raw).trim();
  const off = { on: false, floor: null, ceiling: null, windowMin: DEFAULT_WINDOW_MIN, problems: [] };
  if (v === '' || v === 'off') return off;
  const bad = adjustProblem(v);
  if (bad) return { ...off, problems: [`${bad}; read as off`] };
  const [, floor, ceiling] = ROW_FORM.exec(v).map(Number);
  const w = get(WINDOW_KEY);
  const ws = w == null ? '' : String(w).trim();
  const wn = Number(ws);
  const okWindow = ws === '' || (/^\d+(\.\d+)?$/.test(ws) && wn > 0);
  return {
    on: true, floor, ceiling, windowMin: ws === '' || !okWindow ? DEFAULT_WINDOW_MIN : wn,
    problems: okWindow ? [] : [`\`${WINDOW_KEY}\` is "${w}": read as ${DEFAULT_WINDOW_MIN}`],
  };
}

const clamp = (n, rows) => Math.min(rows.ceiling, Math.max(rows.floor, n));
const ms = (iso) => Date.parse(iso ?? '');
const within = (iso, now, windowMs) => { const t = ms(iso); return Number.isFinite(t) && t <= now && now - t <= windowMs; };
const sig = (ok, why) => ({ ok, why });

// Each signal from what the pass has read, as { ok: true | false | null, why }, null where it cannot be read.
//   cap         the cloud cap now
//   running     cloud sessions running for the repo
//   waiting     ready cloud-able tickets the pass could start in the cloud
//   usage       the 7-day reading { utilization, resetsAt } or null, and `pace` its even pace in percent
//               (usage-pace.mjs paceAt) or null, and `hold` whether pacing holds spawns
//   tickets     the batch's ticket records
//   cloud(t)    whether ticket t ran in a cloud session (cloud-worker.mjs ranInCloud)
//   findings(t) ticket t's latest PR review findings line { p0, p1 } or null
export function cloudSignals({ cap, running, waiting, usage = null, pace = null, hold = false, tickets = [], cloud, findings = () => null, now, windowMin }) {
  const windowMs = windowMin * 60_000;
  const list = Object.values(tickets ?? {}).filter((t) => t && typeof t === 'object');
  const out = {};
  out.demand = running >= cap && waiting > 0 ? sig(true, `the cloud cap is full (${running} of ${cap}) with ${waiting} cloud-able ticket(s) waiting`)
    : sig(false, waiting > 0 ? `the cloud cap is not full (${running} of ${cap})` : 'no cloud-able ticket is waiting');

  if (hold) out.usage = sig(false, 'usage is past its pacing headroom');
  else if (!usage || pace == null || !(usage.resetsAt * 1000 > now)) out.usage = sig(null, 'no 7-day usage reading');
  else {
    const used = Math.round(usage.utilization * 1000) / 10;
    out.usage = used <= pace ? sig(true, `7-day usage ${Math.round(used)}% is at or under pace ${Math.round(pace)}%`)
      : sig(null, `7-day usage ${Math.round(used)}% is over pace ${Math.round(pace)}%, inside its headroom`);
  }

  const cloudTickets = list.filter((t) => cloud(t));
  const open = cloudTickets.filter((t) => t.cloud?.pr_at && !t.merged_at && t.state !== 'failed').length;
  const opened = cloudTickets.filter((t) => within(t.cloud?.pr_at, now, windowMs)).length;
  const merged = cloudTickets.filter((t) => within(t.merged_at, now, windowMs)).length;
  const prFig = `${open} cloud PR(s) open; ${opened} opened and ${merged} merged in the last ${windowMin} min`;
  out.prs = open <= cap || merged >= opened ? sig(true, prFig) : sig(false, `cloud PRs are piling up: ${prFig}, over the cap of ${cap}`);

  const erroring = cloudTickets.filter((t) => (t.state === 'parked' && START_FAILED.test(String(t.park?.question ?? '')) && within(t.park?.since, now, windowMs))
    || within(t.cloud?.abandoned_at, now, windowMs));
  const stalling = cloudTickets.filter((t) => t.state === 'running' && t.cloud?.retried_at && !t.cloud?.pr_at);
  out.sessions = erroring.length || stalling.length
    ? sig(false, [erroring.length ? `${erroring.map((t) => t.key).join(', ')} erroring` : null, stalling.length ? `${stalling.map((t) => t.key).join(', ')} stalling` : null].filter(Boolean).join('; '))
    : sig(true, 'no cloud session erroring or stalling');

  const score = (side) => {
    const rows = list.filter((t) => ['done', 'failed'].includes(t.state) && cloud(t) === side).map((t) => findings(t)).filter(Boolean);
    return { n: rows.length, mean: rows.length ? rows.reduce((a, r) => a + (Number(r.p0) || 0) + (Number(r.p1) || 0), 0) / rows.length : null };
  };
  const c = score(true), l = score(false);
  const fig = (s) => (s.mean == null ? 'none' : `${Math.round(s.mean * 10) / 10} P0+P1 a PR over ${s.n}`);
  if (c.n < MIN_FINDINGS || l.n < MIN_FINDINGS) out.findings = sig(null, `too few review findings to compare (cloud ${c.n}, local ${l.n}; ${MIN_FINDINGS} each wanted)`);
  else out.findings = c.mean <= l.mean ? sig(true, `cloud findings ${fig(c)} are no worse than local ${fig(l)}`)
    : sig(false, `cloud findings ${fig(c)} are worse than local ${fig(l)}`);
  return out;
}

// The cap after this pass. `prev` is the batch's stored cloud_cap ({ n, good_since, changed_at, last }
// or null), `base` the §3b number, `signals` cloudSignals' result, `now` an ISO string.
// -> { n, good_since, changed_at, last, change: null | { from, to, why, at }, why }
export function nextCap(prev, base, signals, rows, now) {
  const t = ms(now);
  const windowMs = rows.windowMin * 60_000;
  const n = clamp(Number.isInteger(prev?.n) ? prev.n : base, rows);
  const keep = { good_since: prev?.good_since ?? null, changed_at: prev?.changed_at ?? null, last: prev?.last ?? null };
  const cooled = !Number.isFinite(ms(keep.changed_at)) || t - ms(keep.changed_at) >= windowMs;
  const bad = LOWERS.filter((k) => signals[k]?.ok === false);
  const step = (to, why) => {
    const change = { from: n, to, why, at: now };
    return { n: to, good_since: null, changed_at: now, last: change, change, why };
  };
  if (bad.length) {
    const why = bad.map((k) => signals[k].why).join('; ');
    if (n <= rows.floor) return { n, ...keep, good_since: null, change: null, why: `held at the floor of ${rows.floor}: ${why}` };
    if (!cooled) return { n, ...keep, good_since: null, change: null, why: `held at ${n}, changed at ${keep.changed_at}, under ${rows.windowMin} min ago: ${why}` };
    return step(n - 1, why);
  }
  const notGood = SIGNALS.filter((k) => signals[k]?.ok !== true);
  if (notGood.length) return { n, ...keep, good_since: null, change: null, why: `held at ${n}: ${notGood.map((k) => signals[k]?.why ?? `${k} unread`).join('; ')}` };
  const since = keep.good_since ?? now;
  if (n >= rows.ceiling) return { n, ...keep, good_since: since, change: null, why: `held at the ceiling of ${rows.ceiling}: every signal is good` };
  if (t - ms(since) < windowMs) return { n, ...keep, good_since: since, change: null, why: `held at ${n}: every signal good since ${since}; it rises after ${rows.windowMin} min of that` };
  return step(n + 1, `every signal good for ${rows.windowMin} min: ${SIGNALS.map((k) => signals[k].why).join('; ')}`);
}

// The line the pass and desk-q show for a change.
export const changeLine = (c) => `cloud cap ${c.from} → ${c.to}: ${c.why}`;
// desk-q's head line while it is on.
export const capLine = (rec, rows) => `cloud cap ${rec.n} (adjusts from data, ${rows.floor}-${rows.ceiling})${rec.last ? ` · last ${rec.last.from} → ${rec.last.to} at ${String(rec.last.at).slice(11, 16)}` : ''}`;
