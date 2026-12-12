// The needs-you items for screenshot uploads the upload queue cannot run (upload-queue.mjs): the whole
// queue paused on GitHub's PR page, and one repo's passes failing at the queue itself. needs-you.mjs
// lists, counts and answers both.
import { deskHome, slugOf } from './desk-env.mjs';
import { andList, timeOf } from './desk-q-model.mjs';
import { finite, ghRepoOf, one, standingDir } from './needs-you-shared.mjs';
import { PAGE_RESUMES, readUploadFault, uploadPause, uploadQueueFile } from './upload-queue.mjs';

// ---- the machine's upload queue paused on GitHub's PR page (upload-queue.mjs page): one item --------
// While the uploader finds no comment composer, no repo's screenshot upload runs, so it is one desk
// fault for the machine, not a drag-it-in item per PR. It is listed in a batch of the repo whose upload
// found it, else of a repo with an upload waiting; desk-q counts it only in the first (`home`). It is
// put off for the machine, in desk's home, whichever repo lists it. done records nothing: the first
// upload after desk is installed again that finds the composer drops it.
export const PAGE = 'upload-page';
export function pageItems(batches, { home = false } = {}) {
  const pause = uploadPause();
  if (!pause) return [];
  const { page: p, jobs, prs } = pause;
  const live = batches.filter((x) => !x.error && x.q);
  const first = (bs) => bs.find((b) => b.batch == null) ?? bs[0];
  // The queue holds the pass's GitHub repo as its origin spells it; GitHub's names are case-insensitive.
  const isRepo = (b, repo) => repo != null && [b.slug, slugOf(ghRepoOf(b))].includes(slugOf(String(repo)));
  const r = first(live.filter((b) => isRepo(b, p.repo))) ?? (home ? null : first(live.filter((b) => jobs.some((j) => isRepo(b, j.repo)))));
  if (!r) return [];
  return [{ r, dir: deskHome(), t: { key: PAGE }, item: { kind: PAGE, repoLevel: true,
    need: `desk's screenshot uploader is broken by a GitHub page change (${one(p.why)}), so no repo's screenshot upload runs and ${prs.length} PR(s) wait for their screenshots. ${PAGE_RESUMES}`,
    note: prs.length ? `Waiting in the upload queue: ${andList(prs)}.` : 'No upload waits on it yet.',
    actions: [['done', 'once desk is installed again with a fix, the next pass uploads what waits and drops this item'], ['not-now']],
    since: timeOf(p.at) } }];
}

// ---- a repo's uploads that cannot reach the upload queue (upload-queue.mjs readUploadFault): one item -
// While a batch's last pass could not run the machine's upload queue, add a job to it or read its
// results, that batch's screenshots wait with no result to show, so it is one item for the repo naming
// each cause and PR. done records nothing: the first pass with no such fault drops it. A batch whose
// passes have stopped is left out: no pass of it uploads, nor clears its record.
export const FAULT = 'upload-fault';
export function faultItems(batches) {
  const found = batches.filter((b) => b.live).map((b) => ({ b, f: readUploadFault(b.stateDir) })).filter((x) => x.f);
  if (!found.length) return [];
  const r = batches.find((b) => b.batch == null) ?? found[0].b;
  const faults = found.flatMap((x) => x.f.faults);
  const prs = [...new Set(faults.filter((f) => f.pr).map((f) => `PR #${f.pr} (${f.key})`))];
  const since = finite(Math.min(...found.map((x) => timeOf(x.f.since) ?? Infinity)));
  // Put off as each batch's outage and its causes, less the pid, time or ticket each names, which differ
  // from pass to pass: a later outage, another batch's, or another cause in this one, is listed again.
  const outages = found.map(({ b, f }) => `${b.batch ?? 'standing batch'} since ${f.since}: ${[...new Set(f.faults.map((x) => one(x.why).replace(/\d+/g, '#')))].sort().join('; ')}`).sort();
  return [{ r, dir: standingDir(r), t: { key: FAULT }, item: { kind: FAULT, repoLevel: true,
    need: `${r.repo}'s screenshot uploads are failing at the upload queue: ${[...new Set(faults.map((f) => one(f.why)))].join('; ')}. Each pass tries again; if it stays, check that ${uploadQueueFile()} and its folder can be written and the disk has room`,
    putOffNeed: `uploads failing at the upload queue: ${outages.join(' | ')}`,
    note: prs.length ? `Waiting for their screenshots: ${andList(prs)}.` : 'No PR is named as waiting on it yet.',
    actions: [['done', 'the next pass tries the upload queue again and drops this item once it works; until then it stays'], ['not-now']],
    since } }];
}
