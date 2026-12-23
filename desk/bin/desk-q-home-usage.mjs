// @ts-check
// desk-q's usage lines, the ones under every screen's header, and each role's default subscription as home
// shows it (DS-1906), which desk-q --json and the Desk app's glance read too. Kept out of
// desk-q-model.mjs, which only shrinks; it re-exports usageLines.
import { subscriptionsPath } from './desk-env.mjs';
import {
  GREY,
  barRun,
  barSegs,
  hasWindow,
  listedSubs,
  loginLabel,
  numberOf,
  pad,
  resetText,
  segLine,
  tailSegs,
  usageLine,
  usageSgr,
  usageTable,
  windowRead,
} from './desk-q-model.mjs';
import * as Full from './full-use.mjs';
import {
  KIND_LABEL,
  readSubscriptions,
  roleDefault,
} from './logins.mjs';
import { WINDOW_LABELS } from './usage-pace.mjs';

// The usage lines: with no subscriptions file, the usage line alone. With one, a line per role's default
// (roleLines). Where that file gives no default, a line per tool naming its default (loginsNow), its bars
// as the usage line's, then "│ default", the Claude line adding how many repos are pinned elsewhere. The
// Codex line has no "as of" or pace note: its reading changes only when Codex is used, which logs anew.
// The names take the longest one's width, so the lines' bars line up. Weekly pace is judged on desk-q's
// own login (usageOf), which need not be the one named, so a hold is the note alone. Of the other Claude
// logins, only with home-pinned-login-lines on does a login a repo is pinned to (claudeSide's `others`)
// have a line, under the defaults', saying why it is shown; the Usage tab (view 6) lists every login.
const repoCount = (n) => `${n} repo${n === 1 ? '' : 's'} pinned`;
function loginLine(tool, s, { now, solid = false, nameW = 0, toolW = 8 }, { held = false, heldBy = [], running = null } = {}, why = null) {
  const r = s.reading;
  const segs = [[pad(tool, toolW), GREY], [`${s.name.padEnd(nameW)}  `, null]];
  if (r?.at == null) segs.push(['no reading yet', GREY]);
  else segs.push(...barSegs(r, false, now, solid));
  segs.push([`  │ ${why ?? `default${s.pinned ? ` · ${repoCount(s.pinned)}` : ''}${Full.shareText(s)}`}`, GREY]);
  segs.push(...tailSegs(r, { running, held, heldBy }, now));
  return segLine(segs.filter(([x]) => x));
}
// Why another Claude login has a line: that new work runs on it, and how many repos are pinned to it.
const otherWhy = (s) => ['new work runs here', ...(s.pinned ? [repoCount(s.pinned)] : [])].join(' · ');
// A line per role's default (homeSubscriptions), then one per other Claude login repos are pinned to. The
// Claude default's line counts the repos pinned elsewhere while it codes. A login already shown as the
// reviewer says why it is pinned on its own line, never on a second one. An old Claude reading's time comes
// straight after its bars, so a narrow screen cuts the reason before it. Weekly pace's hold is a line of its
// own, last: it is about the repos it names, whichever subscriptions code and review.
const CODER = 'Default coder', ROLE_W = 15;
function roleLines(u, opts) {
  const name = (s) => `${s.provider} ${s.account}`;
  const claude = u.logins?.claude;
  const named = (s) => `${KIND_LABEL.claude} ${s.name}`;
  const pinned = (claude?.others ?? []).map((s) => ({ ...s, name: named(s) }));
  const others = pinned.filter((p) => !u.defaults.some((s) => name(s) === p.name));
  const o = { ...opts, toolW: ROLE_W, nameW: Math.max(...u.defaults.map((s) => name(s).length), ...others.map((s) => s.name.length)) };
  const why = (s) => {
    const coder = s.role === CODER, isDefault = !!claude && name(s) === named(claude);
    const pin = coder ? null : pinned.find((p) => p.name === name(s));
    return [...(s.also_reviewer ? ['also reviewer'] : []), ...(coder && isDefault && claude.pinned ? [repoCount(claude.pinned)] : []),
      ...(pin ? [otherWhy(pin)] : []), ...(isDefault && claude.fullUntil ? [Full.untilText(claude.fullUntil)] : [])].join(' · ');
  };
  const hold = tailSegs(null, { held: u.held, heldBy: u.heldBy }, opts.now);
  return [...u.defaults.map((s) => segLine([
    [pad(s.role, ROLE_W), GREY], [`${name(s).padEnd(o.nameW)}  `, null],
    ...Object.entries(s.windows).filter(([, w]) => w).flatMap(([k, w], i) => [
      ...(i ? [[' · ', GREY]] : []), [`${WINDOW_LABELS[k]} `, GREY],
      ...barRun(w.pct, usageSgr(w.pct, false), opts.solid),
      ...(w.resets_at != null ? [[` ${resetText(w.resets_at, opts.now)}`, null]] : [])]),
    ...(Object.values(s.windows).some(Boolean) ? [] : [['no reading yet', GREY]]),
    ...tailSegs({ at: s.read_at }, { running: u.running }, opts.now),
    ...(why(s) ? [[`  │ ${why(s)}`, GREY]] : [])])),
  ...others.map((s) => loginLine('', s, o, { running: u.running }, otherWhy(s))),
  ...(hold.length ? [segLine(hold)] : [])];
}
export function usageLines(u, opts) {
  if (u.defaults?.length) return roleLines(u, opts);
  const l = u.logins;
  const others = (l?.claude?.others ?? []).filter((s) => s.login.dir !== l.claude.login.dir);
  const o = { ...opts, nameW: Math.max(0, ...[l?.claude, l?.codex, ...others].map((s) => s?.name.length ?? 0)) };
  return [l?.claude ? loginLine('Claude', l.claude, o, u) : usageLine(u, opts),
    ...others.map((s) => loginLine('', s, o, { running: u.running }, otherWhy(s))),
    ...(l?.codex ? [loginLine('Codex', l.codex, o)] : [])];
}

// Home uses the same role resolution and account-keyed readings as the Usage table. That table has no row
// for a listed login whose folder is missing, so a default it leaves out gets one here, with no reading.
// `read_at` is when a Claude reading was taken (epoch ms), null with none and for the other tools, whose
// readings carry no "as of" time.
export function homeSubscriptions(repos, now) {
  let rows;
  try {
    if (!readSubscriptions(subscriptionsPath()).exists) return [];
    rows = usageTable(repos, now).all.filter((x) => x.codes || x.reviews);
    const subs = listedSubs();
    for (const [role, has] of [['coding', 'codes'], ['reviews', 'reviews']]) {
      const s = subs && !rows.some((x) => x[has]) ? roleDefault(subs, role) : null;
      if (s?.source !== 'file') continue;
      let x = rows.find((r) => r.tool === s.tool && r.login.dir === s.dir);
      if (!x) rows.push(x = { n: numberOf(s.tool, s.dir), tool: s.tool, login: s, reading: null, codes: false, reviews: false });
      x[has] = true;
    }
  } catch { return []; }
  return rows
    .sort((a, b) => Number(a.codes) - Number(b.codes))
    .map((x) => ({ n: x.n, provider: KIND_LABEL[x.tool] ?? 'OpenCode Go', account: loginLabel(x.login),
      role: x.codes ? CODER : 'Reviewer', also_reviewer: !!(x.codes && x.reviews),
      read_at: x.tool === 'claude' ? x.reading?.at ?? null : null,
      windows: Object.fromEntries(['five_hour', 'seven_day', 'monthly'].map((k) => {
        const w = x.reading?.[k] && hasWindow(x, k) ? windowRead(x, k, now) : null;
        return [k, w ? { pct: w.pct, resets_at: w.at } : null];
      })) }));
}
