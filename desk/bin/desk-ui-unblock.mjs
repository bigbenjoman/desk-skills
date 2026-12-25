// desk-ui's read of one repo's unblock map (desk-ui.mjs routes it):
//   GET /api/unblock/<slug>   the view its page was last drawn from (unblock-refresh.mjs mapDrawn), as
//        unblock-page.mjs mapModel says it, so the app and the page desk-q opens show the same roots and counts:
//        { slug, name, at, stale, failed, lost, updating, figures, lead, counts, empty, rows, cleared, items }. `at` is when
//        the map was built, null with none built yet, and then nothing after `updating`. `failed` is what to say of a last update that
//        failed, and `lost` of tickets no root holds, each { title, text, … } or null; `stale` that nothing has
//        rebuilt it. A repo not set up here is 404.
// A map that is due (missing, old, or whose last update failed) is rebuilt behind the read, one build at a time
// and at most one a RETRY_MS: `updating` says one is running, so the window reads again.
import * as E from './desk-env.mjs';
import { failedNote, lostNote, mapModel } from './unblock-page.mjs';
import { mapDrawn, mapLinks, mapState } from './unblock-refresh.mjs';

const RETRY_MS = 60 * 1000;

// `rebuild()` runs the refresh (unblock-refresh.mjs) and resolves once it has ended; `dir` is where it writes.
export function makeUnblock({ rebuild, now = Date.now, dir } = {}) {
  let running = null, tried = -Infinity;
  const behind = () => {
    if (running || now() - tried < RETRY_MS) return;
    tried = now();
    running = Promise.resolve().then(rebuild).catch((e) => console.error(`desk-ui: unblock map: ${e.message}`)).finally(() => { running = null; });
  };
  return {
    read(slug) {
      if (!E.configuredRepos().some((r) => r.slug === slug)) return { status: 404, json: { error: { code: 'repo', message: 'That is not a configured repo.' } } };
      const state = mapState({ now: now(), dir }), r = state.repos.find((x) => x.slug === slug) ?? null, drawn = mapDrawn(slug, { dir }), failed = r?.failed ?? state.failed;
      if (!drawn || !r || r.old || failed) behind();
      const updating = !!running;
      if (!drawn) return { status: 200, json: { slug, name: r?.name ?? null, at: null, stale: false, lost: null, updating, failed: failed && { title: "The unblock map couldn't be built", text: `The last try failed because ${failed.why}. Desk tries again on its next check.`, detail: failed.detail } } };
      const m = mapModel(drawn.repo, { at: drawn.at, links: mapLinks(slug, (key) => (key ? `/inbox/${encodeURIComponent(slug)}/${encodeURIComponent(key)}/parked` : '/inbox')) });
      return { status: 200, json: { slug, name: drawn.name, at: drawn.at, stale: !!r?.stale, failed: failed ? failedNote(failed, drawn.at) : null, lost: m.figures.unexplained ? lostNote(m.figures.unexplained) : null, updating, ...m } };
    },
  };
}
