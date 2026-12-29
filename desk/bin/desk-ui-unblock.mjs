// desk-ui's read of one repo's unblock map (desk-ui.mjs routes it), and its Refresh now:
//   GET /api/unblock/<slug>   the view its page was last drawn from (unblock-refresh.mjs mapDrawn), as
//        unblock-page.mjs mapModel says it, so the app and the page desk-q opens show the same roots and counts:
//        { slug, name, at, stale, failed, lost, updating, refreshing, figures, lead, counts, empty, rows, cleared, items }.
//        `at` is when the map was built, null with none built yet, and then nothing after `refreshing`. `failed` is what to
//        say of a last update that failed, and `lost` of tickets no root holds, each { title, text, … } or null; `stale`
//        that nothing has rebuilt it. A repo not set up here is 404.
//   POST /api/unblock/<slug>/refresh {}   builds a new map now, however new the last one is, and answers 202 with that
//        read at once. `refreshing` is true until that build has ended.
// A map that is due (missing, old, or whose last update failed) is rebuilt behind the read, one build at a time
// and at most one a RETRY_MS: `updating` says any build is running, so the window reads again.
import * as E from './desk-env.mjs';
import { failedNote, lostNote, mapModel } from './unblock-page.mjs';
import { mapDrawn, mapLinks, mapState } from './unblock-refresh.mjs';

const RETRY_MS = 60 * 1000;
const NO_REPO = { status: 404, json: { error: { code: 'repo', message: 'That is not a configured repo.' } } };
const configured = (slug) => E.configuredRepos().some((r) => r.slug === slug);

// `rebuild({ force })` runs the refresh (unblock-refresh.mjs, past the kept view with `force`) and resolves to its
// result once it has ended.
export function makeUnblock({ rebuild, now = Date.now } = {}) {
  // `running` is the build under way and `pressed` the refresh asked for, which can still be waiting for that build.
  // `missed` is a refresh asked for that failed with nothing on disk to say so: { at, why, detail }.
  let running = null, tried = -Infinity, pressed = null, missed = null;
  const start = (force) => {
    tried = now();
    running = Promise.resolve().then(() => rebuild({ force })).finally(() => { running = null; });
    return running;
  };
  const log = (e) => console.error(`desk-ui: unblock map: ${e.message}`);
  const behind = () => { if (!running && !pressed && now() - tried >= RETRY_MS) start(false).catch(log); };
  const fail = (why, detail = null) => { missed = { at: new Date(now()).toISOString(), why, detail }; };
  async function forced() {
    // One already running may have read its inputs before the press, so it does not stand for this one.
    await running?.catch(() => {});
    try {
      const r = await start(true), state = mapState({ now: now() });
      if (r?.ran === false) fail('another update was still running');
      else if (r?.ok === false && !state.failed && !state.repos.some((x) => x.failed)) fail('desk hit an error', r.where ?? null);
      else missed = null;
    } catch (e) { log(e); fail('desk hit an error', e.message); }
  }
  // A miss stands until a map built after it is drawn.
  const missOf = (drawn) => (missed && !(Date.parse(drawn?.at) >= Date.parse(missed.at)) ? missed : null);
  function read(slug) {
    if (!configured(slug)) return NO_REPO;
    const state = mapState({ now: now() }), r = state.repos.find((x) => x.slug === slug) ?? null, drawn = mapDrawn(slug), failed = r?.failed ?? state.failed ?? missOf(drawn);
    if (!drawn || !r || r.old || failed) behind();
    const refreshing = !!pressed, updating = refreshing || !!running;
    if (!drawn) return { status: 200, json: { slug, name: r?.name ?? null, at: null, stale: false, lost: null, updating, refreshing, failed: failed && { title: "The unblock map couldn't be built", text: `The last try failed because ${failed.why}. Desk tries again on its next check.`, detail: failed.detail } } };
    const m = mapModel(drawn.repo, { at: drawn.at, links: mapLinks(slug, (key) => (key ? `/inbox/${encodeURIComponent(slug)}/${encodeURIComponent(key)}/parked` : '/inbox')) });
    return { status: 200, json: { slug, name: drawn.name, at: drawn.at, stale: !!r?.stale, failed: failed ? failedNote(failed, drawn.at) : null, lost: m.figures.unexplained ? lostNote(m.figures.unexplained) : null, updating, refreshing, ...m } };
  }
  return {
    read,
    refresh(slug) {
      if (!configured(slug)) return NO_REPO;
      pressed ??= forced().finally(() => { pressed = null; });
      return { status: 202, json: read(slug).json };
    },
  };
}
