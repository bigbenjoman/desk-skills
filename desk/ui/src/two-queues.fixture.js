// Two repos' Queues as GET /api/repos/<id> gives them (desk-q-json.mjs queuePageJson, with its worker controls),
// for tests only: every name is made up. The counts and shape are those of the approved boards' two queues: alpha has 3 running, 12
// ready, 1 held on the person, 1 merging and 1 done, and beta 2, 2, 1, 1 and 0.
const row = (key, group, more) => ({ key, group, state: group, stage: null, pos: null, need: '', holders: [], behind: [], starts: '—', ships: '—',
  title: `${key} work`, lane: 'A', size: 'M', batch: null, ...more });

function queue(name, prefix, { running, ready, done }) {
  let n = 0;
  const next = () => `${prefix}-${++n}`;
  const stages = ['3/9 implement', '4/9 verify', '4b/9 self-review'];
  const rows = [
    ...Array.from({ length: running }, (_, i) => row(next(), 'running', { pos: i + 1, stage: stages[i], need: `stage ${stages[i]} since 07:4${i}`, starts: 'running' })),
    ...Array.from({ length: ready }, (_, i) => row(next(), 'ready', { pos: running + i + 1, need: 'waits for a free worker' })),
    row(next(), 'needs', { state: 'needs', pos: running + ready + 1, need: 'answer the park' }),
    row(next(), 'merging', { need: 'required checks pending' }),
    ...Array.from({ length: done }, () => row(next(), 'done')),
  ];
  const slug = `acme__${name}`;
  const figures = { needs_you: 1, running, ready, merging: 1, waiting: 0, done, last_pass: '● supervisor · just now', workers: { running, allowed: 4, cap: 30, ready_no_place: 0 } };
  return { v: 1, id: slug, slug, name, repo: name, jira_browse: null, error: null, unreadable: [], figures, passes: { live: true, last: null, next: null, run_by: 'supervisor', supervisor_off: false }, rows, controls: { workers: 4, cap: 30, running } };
}

export const ALPHA = queue('alpha', 'AL', { running: 3, ready: 12, done: 1 });
export const BETA = queue('beta', 'BE', { running: 2, ready: 2, done: 0 });
