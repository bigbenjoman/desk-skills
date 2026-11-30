// suite: stop review (weekly stop-class comparison on the digest, and the merge log backfill)
// layer: L2
// covers: desk/bin/stop-review.mjs desk/bin/digest.mjs
// readStopRows and compare count a batch's stop rows by class over a week against the week before;
// the check-in digest's first page of each week carries it; backfill writes a merge log line for a
// merged PR the log has no outcome for, as hand or other, and never a second one. Scratch directory only.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backfill, backfillBy, classCounts, compare, parseSince, readStopRows, reviewLines, weekOf } from '../desk/bin/stop-review.mjs';
import { checkin, DEFAULT_TIMES } from '../desk/bin/digest.mjs';
import { readLog, record } from '../desk/bin/merge-log.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const at = (d, hm) => new Date(`${d}T${hm}:00`);   // local time, as the check-in slots are
const DAY = 86_400_000;

const root = scratch('stop-review-');
process.env.DESK_CONFIG_ROOT = join(root, 'cfg');
const state = join(root, 'state', 'acme__a');
const queue = join(root, 'q', 'acme__a', 'queue.json');
mkdirSync(join(state, 'workers'), { recursive: true });
mkdirSync(dirname(queue), { recursive: true });
writeFileSync(queue, JSON.stringify({ batch: 'b', tickets: {} }));
const stop = (key, cls, when, extra = {}) => appendFileSync(join(state, 'workers', `${key}.stops.jsonl`), `${j({ session: `s-${key}`, class: cls, end_marker_inferred: false, at: when.toISOString(), ...extra })}\n`);

// Monday 2026-11-30 08:00 is the slot; this week is the seven days before it, the week before the seven before that.
const MON = at('2026-11-30', '08:00');
const ago = (days) => new Date(MON.getTime() - days * DAY);
stop('A-1', 'parked', ago(1)); stop('A-1', 'done', ago(0.5));
stop('A-2', 'parked', ago(3)); stop('A-2', 'killed', ago(2), { end_marker_inferred: true });
stop('A-3', 'parked', ago(9)); stop('A-3', 'failed', ago(10)); stop('A-3', 'done', ago(8));
stop('A-4', 'done', ago(20));   // outside both weeks
appendFileSync(join(state, 'workers', 'A-4.stops.jsonl'), '{"torn\n');
writeFileSync(join(state, 'workers', 'A-5.exit.json'), j({ session: 's', stop: { class: 'done', at: ago(1).toISOString() } }));

const rows = readStopRows(state);
t('every stop row is read, a torn line skipped and the exit file left alone', rows.length, 8);
t('each row names its ticket from its file', rows.filter((r) => r.ticket === 'A-2').length, 2);
t('a state with no workers folder has none', readStopRows(join(root, 'nowhere')).length, 0);
t('classCounts counts only the window', j(classCounts(rows, ago(7).getTime(), MON.getTime()).classes), j({ done: 1, parked: 2, handoff: 0, killed: 1, failed: 0 }));

const cmp = compare(rows, { now: MON.getTime() });
t('AC1 this week against the week before, by class', j([cmp.now.total, cmp.before.total]), j([4, 3]));
const lines = reviewLines(cmp);
t('AC1 a class either week holds is listed with the week before and the change',
  lines.join('\n'), [
    '- done: 1 (week before 1, same)',
    '- parked: 2 (week before 1, +1)',
    '- killed: 1 (week before 0, +1)',
    '- failed: 0 (week before 1, -1)',
    '- all stops: 4 (week before 3, +1)',
    '- class inferred (no end marker): 1 (week before 0, +1)',
  ].join('\n'));
t('two empty weeks compare to nothing', compare(rows, { now: ago(-30).getTime() }), null);
t('the week of a slot is its Monday', `${weekOf('2026-11-30T08:00')} ${weekOf('2026-12-06T17:00')} ${weekOf('2026-12-07T08:00')}`, '2026-11-30 2026-11-30 2026-12-07');
t('--since reads days and hours', `${parseSince('7d')} ${parseSince('12h')} ${parseSince('7')} ${parseSince('0d')}`, `${7 * DAY} ${12 * 3_600_000} null null`);

// AC1 on the digest: Monday's 08:00 page carries it, the 17:00 page that week does not, next Monday's does.
const dir = join(root, 'digest');
const list = [{ slug: 'acme__a', batch: null, state, queue }];
const run = (now) => checkin({ times: DEFAULT_TIMES, now, dir, list, bin: BIN, self: 'acme__a', promote: () => null, checkJira: () => null });
const r1 = await run(at('2026-11-30', '08:01'));
const p1 = readFileSync(r1.page, 'utf8');
t('AC1 Monday 08:00\'s digest carries the stop review', p1.includes('### Why work stopped: this week against the week before\n\n- done: 1 (week before 1, same)\n- parked: 2 (week before 1, +1)'), true);
t('AC1 the summary line names it', p1.includes('the weekly stop review for 1 batch(es)'), true);
t('AC1 the review alone pushes nothing', r1.push, null);
t('the week reviewed is recorded', JSON.parse(readFileSync(join(dir, 'last.json'), 'utf8')).stop_week, '2026-11-30');
const r2 = await run(at('2026-11-30', '17:01'));
t('a later slot the same week leaves it out', readFileSync(r2.page, 'utf8').includes('Why work stopped'), false);
stop('A-6', 'handoff', at('2026-12-03', '12:00'));
const r3 = await run(at('2026-12-07', '08:02'));
const p3 = readFileSync(r3.page, 'utf8');
t('AC1 next Monday\'s digest carries the new week', p3.includes('- handoff: 1 (week before 0, +1)') && p3.includes('- all stops: 1 (week before 4, -3)'), true);
// A week whose first slot no pass saw: the first page after it carries the review.
const r4 = await run(at('2026-12-15', '17:05'));
t('a week whose Monday slot was missed carries it on its first page', readFileSync(r4.page, 'utf8').includes('Why work stopped'), true);

// AC2 and AC3: the merge log backfill.
const log = join(root, 'merges.jsonl');
const REPO = 'acme/a';
record({ repo: REPO, pr: '10', sha: 'aaaaaaa', by: 'merge-driver acme__a', event: 'merged', mergedBy: 'ben', path: log, now: Date.parse('2026-11-01T00:00:00Z') });
record({ repo: REPO, pr: '11', sha: 'bbbbbbb', by: 'merge-driver acme__a', event: 'armed', path: log, now: Date.parse('2026-11-01T00:00:00Z') });
record({ repo: REPO, pr: '12', sha: 'ccccccc', by: 'session x', event: 'failed', path: log, now: Date.parse('2026-11-01T00:00:00Z') });
record({ repo: 'acme/other', pr: '13', sha: 'ddddddd', by: 'session x', event: 'merged', path: log, now: Date.parse('2026-11-01T00:00:00Z') });
const pr = (number, login, mergedAt) => ({ number, headRefOid: `${number}`.padStart(7, 'f'), mergedAt, mergedBy: login ? { login } : null });
const prs = [pr(10, 'ben', '2026-11-01T00:00:00Z'), pr(11, 'ben', '2026-11-02T00:00:00Z'), pr(12, 'Ben', '2026-11-04T00:00:00Z'),
  pr(13, 'carol', '2026-11-03T00:00:00Z'), pr(14, null, '2026-11-05T00:00:00Z')];
t('the person\'s own login is hand, whatever its case', `${backfillBy('Ben', 'ben')} ${backfillBy('carol', 'ben')} ${backfillBy(null, 'ben')}`, 'hand other other');
const dry = backfill({ repo: REPO, prs, hand: 'ben', path: log, dryRun: true });
t('a dry run writes nothing', readLog(log).length, 4);
const out = backfill({ repo: REPO, prs, hand: 'ben', path: log });
t('the dry run names what the run writes', j(dry.map((e) => [e.pr, e.by])), j(out.map((e) => [e.pr, e.by])));
t('AC2 each merged PR with no outcome in the log gets one, oldest first', j(out.map((e) => [e.pr, e.by])), j([['13', 'other'], ['12', 'hand'], ['14', 'other']]));
const e12 = readLog(log).find((e) => e.pr === '12' && e.event === 'merged');
t('AC2 the line is from GitHub: its merger, head and merge time', j([e12.merged_by, e12.sha, e12.at, e12.why]), j(['Ben', 'fffff12', '2026-11-04T00:00:00.000Z', 'backfill']));
t('AC2 a PR GitHub names no merger for is other', readLog(log).find((e) => e.pr === '14' && e.repo === REPO).by, 'other');
t('AC3 a PR already merged or armed in the log gets no line', readLog(log).filter((e) => e.repo === REPO && ['10', '11'].includes(e.pr)).length, 2);
const again = backfill({ repo: REPO, prs: [...prs, pr(12, 'Ben', '2026-11-04T00:00:00Z')], hand: 'ben', path: log });
t('AC3 a second run writes no second row', `${again.length} ${readLog(log).length}`, '0 7');

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
