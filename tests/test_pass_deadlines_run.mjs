// suite: pass deadlines effects: the deadlines section's config rows, its logs, and the closed test runs it reads
// layer: L1
import {
  closedRunsOf,
  deadlineConfig,
} from '../desk/bin/pass/deadlines-run.mjs';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const root = mkdtempSync(join(tmpdir(), 'deadlines-run-'));
const state = join(root, 'batches', 'b1');
mkdirSync(state, { recursive: true });
const env = (rows, { throws = false } = {}) => ({
  configValue: (id) => { if (throws) throw new Error('no config'); return rows[id]; },
  repoStateOf: (s) => s.replace(/[/\\]batches[/\\][^/\\]+[/\\]?$/, ''),
});

// Unset rows take each row's default; a config that cannot be read takes them too.
for (const [name, E] of [['unset', env({})], ['unreadable', env({}, { throws: true })]]) {
  const c = deadlineConfig(E, state);
  t(`${name}: defaults`, [c.handoffRequeue, c.stallRestart, c.runAware], [false, 'shadow', 'off']);
}
const c = deadlineConfig(env({ 'handoff-requeue': 'on', 'stall-restart': 'on', 'progress-run-aware': 'shadow' }), state);
t('set rows read', [c.handoffRequeue, c.stallRestart, c.runAware], [true, 'on', 'shadow']);

// The restart log is the batch's, the run-aware log the repo's.
c.logRestart({ a: 1 });
c.logRunAware({ b: 2 });
t('restart log in the batch', readFileSync(join(state, 'stall-restart.jsonl'), 'utf8'), '{"a":1}\n');
t('run-aware log in the repo state', readFileSync(join(root, 'progress-run-aware.jsonl'), 'utf8'), '{"b":2}\n');
t('no run-aware log in the batch', existsSync(join(state, 'progress-run-aware.jsonl')), false);
// An unwritable log throws nothing.
let threw = false;
try { deadlineConfig(env({}), join(root, 'missing', 'batches', 'b2')).logRestart({ c: 3 }); } catch { threw = true; }
t('unwritable log throws nothing', threw, false);

// Closed runs are read from the oldest open pause, and only with the row on or at shadow.
const asked = [];
const runs = { closedRuns: ({ since }) => { asked.push(since); return [{ id: 'r1' }]; } };
const tickets = {
  A: { key: 'A', run_pause: { since: '2026-12-13T10:00:00Z' } },
  B: { key: 'B', run_pause: { since: '2026-12-13T09:00:00Z' } },
  C: { key: 'C' },
};
t('off reads nothing', closedRunsOf(tickets, 'off', runs), []);
t('no pause reads nothing', closedRunsOf({ C: tickets.C }, 'on', runs), []);
t('no call while off or unpaused', asked.length, 0);
t('shadow reads closed runs', closedRunsOf(tickets, 'shadow', runs), [{ id: 'r1' }]);
t('since the oldest pause', asked, [Date.parse('2026-12-13T09:00:00Z')]);
t('config binds its mode: off', deadlineConfig(env({}), state).closedRuns(tickets, runs), []);
t('config binds its mode: shadow', c.closedRuns(tickets, runs), [{ id: 'r1' }]);
t('unreadable records read none', closedRunsOf(tickets, 'on', { closedRuns: () => { throw new Error('x'); } }), []);

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
