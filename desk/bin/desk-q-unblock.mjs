// desk-q's side of the unblock map: the head line on Home and on a repo's Queue, and opening a repo's page in
// the browser (w on a repo's own screen, or a click on the line). It reads what unblock-refresh.mjs last
// recorded, and builds nothing itself.
import { pathToFileURL } from 'node:url';
import { BAR, BOLD, GREY, UNDERLINE, WARN, YOU_BOLD, couldNotOpen, fitRuns, hhmm, segLine } from './desk-q-model.mjs';
import { mapFile } from './unblock-page.mjs';
import { mapState } from './unblock-refresh.mjs';

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const ago = (ms) => { const m = Math.floor(ms / 60000); return m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`; };
// A page's URL: its http one under `origin` while desk-q serves the pages (levers-refresh.mjs serveLevers), none
// while `origin` is null (to be served, not yet listening), else its file's.
const urlOf = (r, origin) => (!r?.page || origin === null ? null : origin ? new URL(`unblock/${mapFile(r.slug)}`, origin).href : pathToFileURL(r.page).href);

// Of repos with a map, the one whose first root comes first: what holds a worker, then what frees the most.
const topOf = (repos) => repos.filter((r) => r.line?.top).sort((a, b) => Number(b.line.top.holds_worker) - Number(a.line.top.holds_worker) || b.line.top.frees - a.line.top.frees)[0] ?? null;

// The Unblock line over the repos `slugs`: what holds their tickets, the first root and what it frees, how many
// roots need the person, then a link to the map of the repo with that root. `link: 'unblock'` marks it for a
// click to find, and `slug` names the map it opens.
/** @param {string[]} slugs @param {number} now @param {number | null} [width] @param {{ origin?: string | null, dir?: string }} [opts] */
export function unblockLine(slugs, now, width = null, { origin, dir } = {}) {
  const state = mapState({ now, dir }), repos = state.repos.filter((r) => slugs.includes(r.slug)), built = repos.filter((r) => r.line);
  const sum = (k) => built.reduce((a, r) => a + r.line[k], 0);
  const top = topOf(built), opens = top ?? built.find((r) => r.line.unexplained) ?? built[0] ?? repos[0] ?? null;
  const lost = sum('unexplained'), roots = sum('roots'), fields = [];
  const failed = built.find((r) => r.failed), stale = built.find((r) => r.stale);
  if (!built.length) fields.push(state.failed || repos.some((r) => r.failed) ? [["the map couldn't be built", WARN]] : [['no map built yet', GREY]]);
  else {
    if (failed) fields.push([[`map from ${ago(Math.max(0, now - failed.builtAt))} ago, its last update failed`, WARN]]);
    else if (stale) fields.push([[`map built ${ago(Math.max(0, now - stale.builtAt))} ago`, WARN]]);
    if (lost) fields.push([[`${plural(lost, 'ticket')} ${lost === 1 ? 'matches' : 'match'} no root (logged)`, WARN]]);
    // A run that opens with a blank starts a field (fitRuns), so each field's words are kept in one run.
    if (roots) fields.push([[`${plural(roots, 'root')} ${roots === 1 ? 'holds' : 'hold'} ${sum('held')}`, BOLD]]);
    else if (!lost) fields.push([['0 roots, nothing is held', GREY]]);
    if (top) fields.push([['top: ', GREY], [`${built.length > 1 ? `${top.name} ` : ''}${top.line.top.label} frees ${top.line.top.frees}`, BOLD], [` (${top.line.top.who})`, GREY]]);
    if (sum('needs_you')) fields.push([[`${sum('needs_you')} need${sum('needs_you') === 1 ? 's' : ''} you`, YOU_BOLD]]);
  }
  const link = [BAR, ['Open the map ↗', UNDERLINE]], room = width == null ? null : width - link.reduce((a, [s]) => a + s.length, 0);
  const segs = [['Unblock: ', GREY], ...fields.flatMap((x, i) => [...(i ? [[' · ', GREY]] : []), ...x])];
  const url = urlOf(opens, origin);
  return { ...segLine([...fitRuns(segs, room), ...link]), link: 'unblock', slug: opens?.slug ?? slugs[0] ?? null, ...(url ? { href: url } : {}) };
}

// Opens repo `slug`'s map (or, with none, says why not), rebuilding it first where it is old, missing or its
// last build failed. `rebuild(done)` runs the refresh in the background; `say` shows a message and draws.
export function mapControl({ clock, opener, origin, rebuild, say, over }) {
  let busy = false;
  const of = (slug) => mapState({ now: clock() }).repos.find((r) => r.slug === slug) ?? null;
  const show = (slug, before) => {
    const r = of(slug), failed = r?.failed ?? mapState({ now: clock() }).failed, why = failed && `${failed.why}${failed.detail ? ` (${failed.detail})` : ''}`;
    if (!r?.page) return failed ? `Couldn't build the unblock map: ${why}. There's no earlier map to open.` : "The unblock map isn't built yet: another build is still running. Try again in a moment.";
    const at = urlOf(r, origin()) ?? r.page;
    try { opener(at); } catch (e) { return couldNotOpen(at, e); }
    if (failed) return `Couldn't update the unblock map: ${why}. Opened the last good one, built ${hhmm(r.builtAt)}.`;
    return `Opened the unblock map of ${r.name} in your browser. Built ${before !== undefined && r.builtAt !== before ? 'just now' : hhmm(r.builtAt)}.`;
  };
  return {
    busy: () => busy,
    open(slug) {
      const r = of(slug);
      if (r?.page && !r.old && !r.failed) return say(show(slug));
      if (busy) return say('Still updating the unblock map…');
      busy = true;
      say('Updating the unblock map…');
      rebuild(() => { busy = false; if (!over()) say(show(slug, r?.builtAt ?? null)); });
    },
  };
}
