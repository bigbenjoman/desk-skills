// The needs-you item for a self-hosted runner that takes no job: one per runner, by its labels, for a repo
// however many of its batches wait on it, for whoever runs that runner. What waits on it comes from three
// records: the merge driver's of the ready PRs it read (gate.mjs offlineQueued, 20 minutes queued), each
// draft's undraft record (undraft.mjs runnerChecks), and the health check's, which also knows the runner's
// name, whether a §4 Required check needs it, and so whether the repo's merges are paused. done records
// nothing: the item goes once none of them names the runner.
import { STALE_MS, liveOffline } from './base-red.mjs';
import { prStatusOf } from './batch-state.mjs';
import { andList } from './desk-q-model.mjs';
import { utcMinute } from './gate.mjs';
import { standingDir } from './needs-you-shared.mjs';
import { missingRunners } from './offline-runners.mjs';

export const OFFLINE_RUNNER = 'offline-runner:';
const ENDED = { cancelled: 'cancelled', timed_out: 'timed out', failure: 'failed' };

// The checks a ticket's open draft has waiting on an offline runner, at the head they were read at.
const draftWaits = (t) => {
  const ps = prStatusOf(t), u = t.undraft;
  return ps?.state === 'OPEN' && ps.isDraft && u?.pr === ps.pr && u.sha === ps.head ? (u.offline ?? []).map((o) => ({ ...o, pr: ps.pr })) : [];
};

// `batches`: every readable batch of one repo.
export function offlineRunnerItems(batches) {
  const read = batches.filter((b) => b.stateDir);
  if (!read.length) return [];
  const runners = new Map();
  const at = (labels) => {
    const id = String(labels).toLowerCase();
    if (!runners.has(id)) runners.set(id, { labels: id, since: [], runs: [] });
    return runners.get(id);
  };
  const add = (labels, u) => {
    const x = at(labels);
    x.since.push(u.since);
    if (!x.runs.some((o) => o.check === u.check && (u.pr == null ? String(o.runId) === String(u.runId) : o.pr === u.pr))) x.runs.push(u);
  };
  for (const b of read) {
    for (const x of liveOffline(b.stateDir)?.runners ?? []) for (const u of x.runs) add(x.labels, u);
    for (const t of Object.values(b.q?.tickets ?? {})) for (const o of draftWaits(t)) add(o.labels, { ...o, check: o.name });
  }
  for (const m of missingRunners(read[0].stateDir, { maxAgeMs: STALE_MS })) {
    for (const j of m.jobs) for (const pr of j.prs.length ? j.prs : [null]) add(m.labels, { pr, check: j.job, runId: j.run, since: j.since });
    const x = at(m.labels);
    x.since.push(m.since);
    Object.assign(x, { names: m.names, required: m.required, unread: m.unread });
  }
  const r = read.find((b) => b.batch == null) ?? [...read].sort((a, c) => String(a.batch).localeCompare(String(c.batch)))[0];
  return [...runners.values()].map((x) => runnerItem(r, x));
}

function runnerItem(r, { labels, names, required, unread, since, runs }) {
  const from = since.filter(Boolean).sort()[0];
  const say = (u) => {
    const on = u.pr == null ? `"${u.check}"` : `"${u.check}" on #${u.pr}`;
    const ended = ENDED[u.status];
    return `${on}${u.runId ? ` (run ${u.runId})` : ''}, queued since ${utcMinute(u.since)}${ended ? ` and now ${ended}` : ''}`;
  };
  // The health check reads the jobs of the oldest runs alone, so the rest are named as what they may be.
  const more = unread ? `. ${unread.runs} more waiting ${unread.runs === 1 ? 'run' : 'runs'}${unread.prs.length ? `, for ${andList(unread.prs.map((n) => `#${n}`))},` : ''} may wait on it too: desk has not read their jobs` : '';
  const holds = required ? 'a §4 Required check needs it, so every merge in the repo is paused until then' : "each of those PRs holds until then, but the red base's repair";
  const rerun = runs.some((u) => u.rerun) ? '. desk re-runs each draft\'s ended check once the runner is online' : '';
  return { r, dir: standingDir(r), t: { key: `${OFFLINE_RUNNER}${labels}` }, behind: new Set(runs.map((u) => u.pr).filter((n) => n != null)).size,
    item: { kind: 'offline-runner', repoLevel: true, labels,
      need: `the self-hosted runner labelled ${labels}${names?.length ? ` (${names.join(', ')})` : ''} has started none of the jobs queued on it since ${utcMinute(from)}: ${andList(runs.map(say))}${more}. Whoever runs that runner brings it back online, or the workflow stops asking for it; ${holds}${rerun}. Then say done`,
      // Put off as the runner being out, not as the PRs waiting on it, which change while it is.
      putOffNeed: `the self-hosted runner labelled ${labels} is offline${required ? ', which pauses every merge' : ''}`,
      actions: [['done', 'desk reads the runs again on each pass and merge driver loop, and this item goes once none waits on that runner'], ['not-now']],
      since: Date.parse(from) } };
}
