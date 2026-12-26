// desk-q's side of the pages it opens in the browser, Levers and each repo's unblock map: opening one, rebuilt
// first where it is due, and the head line for the map on Home and on a repo's Queue. The line reads what
// unblock-refresh.mjs last recorded; nothing here builds a page itself.
import { pathToFileURL } from 'node:url';
import {
  BAR,
  BOLD,
  GREY,
  UNDERLINE,
  WARN,
  YOU_BOLD,
  agoShort,
  couldNotOpen,
  fitRuns,
  hhmm,
  leversDue,
  openLeversPage,
  plural,
  segLine,
} from './desk-q-model.mjs';
import { pageState } from './levers-refresh.mjs';
import { mapFile } from './unblock-page.mjs';
import { mapState } from './unblock-refresh.mjs';
import { cappedWords } from './unblock-view.mjs';

// A map's URL: its http one under `origin` while desk-q serves the pages (levers-refresh.mjs serveLevers), none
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
    if (failed) fields.push([[`map from ${agoShort(Math.max(0, now - failed.builtAt))} ago, its last update failed`, WARN]]);
    else if (stale) fields.push([[`map built ${agoShort(Math.max(0, now - stale.builtAt))} ago`, WARN]]);
    const capped = built.filter((r) => cappedWords(r.line.capped, now));
    if (capped.length) fields.push([[`${built.length > 1 ? `${capped.map((r) => r.name).join(', ')}: ` : ''}the day's review and fix tries are used up`, WARN]]);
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

// Opens a page, rebuilding it first in the background where it is due; the message says what happened, and
// desk-q stays open. `read(id)` is the page as it stands, `due(p)` whether to rebuild it, `show(p, id, before)`
// opens it and says so, `before` the build time a rebuild replaced (undefined with none). `rebuild(done)` runs
// the refresh, `say` shows a message and draws, `over()` is whether the screen has closed, and `starting(p)`
// is what a rebuild says as it starts.
function opening({ name, read, due, show, rebuild, say, over, starting = () => `Updating ${name}…` }) {
  let busy = false;
  return {
    busy: () => busy,
    open(id) {
      const p = read(id);
      if (!due(p)) return say(show(p, id));
      if (busy) return say(`Still updating ${name}…`);
      busy = true;
      say(starting(p));
      rebuild(() => { busy = false; if (!over()) say(show(read(id), id, p?.builtAt ?? null)); });
    },
  };
}

export const leversControl = ({ clock, opener, origin, ...run }) => opening({ name: 'Levers', read: () => pageState({ now: clock() }), due: leversDue,
  show: (p, _, before) => openLeversPage(p, opener, before, origin()), ...run });

// Opens repo `id`'s map, or says why there is none.
export function mapControl({ clock, opener, origin, ...run }) {
  const read = (slug) => mapState({ now: clock() }).repos.find((r) => r.slug === slug) ?? null;
  const show = (r, _, before) => {
    const failed = r?.failed ?? mapState({ now: clock() }).failed, why = failed && `${failed.why}${failed.detail ? ` (${failed.detail})` : ''}`;
    if (!r?.page) return failed ? `Couldn't build the unblock map: ${why}. There's no earlier map to open.` : "The unblock map isn't built yet: another build is still running. Try again in a moment.";
    const at = urlOf(r, origin()) ?? r.page;
    try { opener(at); } catch (e) { return couldNotOpen(at, e); }
    if (failed) return `Couldn't update the unblock map: ${why}. Opened the last good one, built ${hhmm(r.builtAt)}.`;
    return `Opened the unblock map of ${r.name} in your browser. Built ${before !== undefined && r.builtAt !== before ? 'just now' : hhmm(r.builtAt)}.`;
  };
  return opening({ name: 'the unblock map', read, due: (r) => !r?.page || r.old || !!r.failed, show,
    starting: (r) => (r?.page ? 'Updating the unblock map…' : 'No unblock map yet, building it first…'), ...run });
}
