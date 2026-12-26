// When a merged ticket goes to §4 Done state, by §4 Done when: `merge` (the default), as its PR merges
// onto the default branch, or `production`, once a deployment record shows its merge live on production
// (ship-times.mjs prod_at). Production needs §4 Production set, the only place that evidence comes from,
// so without it the row reads as merge. Either way a batch child merged into its base is not on the
// default branch yet, and is never Done before the promotion PR that takes it there has merged.
//
//   node done-when.mjs mode    prints merge or production, as the merge driver reads it
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { shipTargets } from './ship-times.mjs';

// The mode `value(id)` (a config reader) gives.
export function doneWhen(value) {
  const row = String(value('done-when') ?? '').trim().replace(/^`|`$/g, '').toLowerCase();
  return row === 'production' && shipTargets(value).includes('prod') ? 'production' : 'merge';
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};

// What each subcommand runs.
export const SUBCOMMANDS = {
  mode() {
    import('./desk-env.mjs').then(({ configValue }) => {
      let mode = 'merge';
      try { mode = doneWhen(configValue); } catch (e) { console.error(`done-when: config not read (${String(e?.message ?? e).split('\n')[0]}), so merge`); }
      console.log(mode);
    });
  },
};

if (isMain()) {
  const [cmd] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) { console.error('usage: done-when.mjs mode'); process.exit(2); }
  SUBCOMMANDS[cmd]();
}
