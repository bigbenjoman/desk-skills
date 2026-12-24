#!/usr/bin/env node
// Why nothing is running in a repo: opens its unblock map in the browser, built first where there is none or
// it is due, then prints that map's headline and the path that clears it. What /desk-unblock-map runs.
//
//   node unblock-open.mjs [<repo>]    <repo> as desk-q names it, its slug or owner/name; without one, the
//                                     repo this runs in
//
// Exits 0 with a map printed, 1 with none to print, 2 for a repo not set up here.
import * as E from './desk-env.mjs';
import { resolveRepo, systemOpener } from './desk-q-model.mjs';
import { mapControl } from './desk-q-pages.mjs';
import { mapDrawn, refresh } from './unblock-refresh.mjs';
import { unblockLines } from './unblock-view.mjs';

function slugOf(word) {
  const repos = E.configuredRepos(), names = E.shownNames(repos.map((r) => r.slug));
  if (!repos.length) throw new Error('No repo is set up for desk on this machine. Run /desk-setup in a repo first.');
  if (word) return resolveRepo(repos.map((r, i) => ({ slug: r.slug, id: r.slug, name: names[i], word: names[i], batch: null })), word).slug;
  const slug = E.repoSlug();
  if (!repos.some((r) => r.slug === slug)) throw new Error(`${slug} is not set up for desk. Run /desk-setup in it, or name one of: ${names.join(', ')}.`);
  return slug;
}

const say = (s) => console.log(s);
try {
  const slug = slugOf(process.argv[2]);
  try {
    mapControl({ clock: Date.now, opener: systemOpener, origin: () => undefined, rebuild: (done) => { refresh(); done(); }, say, over: () => false }).open(slug);
    const drawn = mapDrawn(slug);
    if (drawn) say(['', ...unblockLines(drawn.repo)].join('\n'));
    else process.exitCode = 1;
  } catch (e) { console.error(`Couldn't build the unblock map: ${e.message}`); process.exitCode = 1; }
} catch (e) { console.error(e.message); process.exitCode = 2; }
