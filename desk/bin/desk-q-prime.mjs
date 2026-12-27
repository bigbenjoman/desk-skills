// The files a desk-q view reads whatever else it shows, parsed while its commands run: a build waits
// about 100 ms on git, launchctl and the session registry, and parses nothing meanwhile. What is read
// here is only kept in parse-cache.mjs, which checks each file's stamp again as the build asks for it, so
// a file that changes in between is read again and the view is the same with or without this.
import { readTriageSeen } from './batch-state.mjs';
import { listBatches } from './batches.mjs';
import { newBuild, readsOut } from './build-memo.mjs';
import { configuredRepos, shortName } from './desk-env.mjs';
import { passLineSeen, readBatchQueue, readTriageLogs } from './desk-q-seen.mjs';
import { readArchiveSeen } from './queue-store.mjs';
import { logsIn } from './usage-pace.mjs';
import { join } from 'node:path';

// Each read in turn, the dearest first. With `word`, a repo's name or slug (one of its batches' names
// after a colon left out), only that repo's archive and triage records: the view reads no others.
function* steps(word) {
  const name = word?.split(':')[0].toLowerCase();
  const repos = configuredRepos().map(({ slug }) => slug);
  const shown = repos.filter((slug) => !name || [slug, shortName(slug)].some((n) => n.toLowerCase() === name));
  const batches = shown.flatMap((slug) => listBatches(slug));
  for (const b of batches) yield () => readArchiveSeen(b.queue);
  for (const slug of repos) for (const b of listBatches(slug)) yield () => readBatchQueue(b.queue);
  for (const b of batches) {
    yield () => readTriageLogs(join(b.state, 'triage'));
    yield () => passLineSeen(b.state);
    for (const [key, t] of Object.entries(readBatchQueue(b.queue)?.tickets ?? {})) if (t?.state !== 'done') yield () => readTriageSeen(b.state, key);
  }
  for (const slug of repos) for (const b of listBatches(slug)) yield () => newBuild(() => logsIn(b.state, Date.now()));
}

// Runs the steps while a held read is out, one a turn so each command's end is seen as it comes, and
// stops as soon as none is. A step that fails leaves its file to the build, which says so.
export async function primeFiles(word = null) {
  const turn = () => new Promise((res) => { setImmediate(res); });
  await turn();
  try {
    for (const step of steps(word)) {
      if (!readsOut()) return;
      try { step(); } catch { /* read in the build */ }
      await turn();
    }
  } catch { /* no repo or batch listed: the build says why */ }
}
