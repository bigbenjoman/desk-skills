// suite: a worker moved off a login at its usage limit: its handoff built from its stopped session's transcript
// layer: L2
import {
  handoffPath,
  readHandoff,
  renderHandoff,
} from '../desk/bin/handoff.mjs';
import {
  commitFiles,
  moveText,
  movedNote,
  transcriptDigest,
  writeMoveHandoff,
} from '../desk/bin/move-handoff.mjs';
import { scratch } from './scratch.mjs';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = JSON.stringify;

const T = scratch('move-handoff-');
const state = join(T, 'state');
const login = join(T, 'login');
mkdirSync(state, { recursive: true });

// A worker's transcript, as Claude Code writes it: its stage line, messages, a task list, and commands
// with their results; a sidechain's entries are not its own.
const line = (o) => `${j(o)}\n`;
const says = (text) => line({ type: 'assistant', isSidechain: false, message: { content: [{ type: 'text', text }] } });
const uses = (id, name, input) => line({ type: 'assistant', isSidechain: false, message: { content: [{ type: 'tool_use', id, name, input }] } });
const result = (id, content, error = false) => line({ type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: error }] } });
const fixture = [
  says('Reading the ticket.\nAUTOPILOT_STAGE: 3/9 implement'),
  uses('t1', 'TodoWrite', { todos: [{ content: 'parse the payload', status: 'completed' }, { content: 'wire the route', status: 'in_progress' }, { content: 'add the spec', status: 'pending' }] }),
  says('Parsed the payload with the schema.'),
  uses('b1', 'Bash', { command: 'git status --porcelain' }),
  result('b1', ' M src/route.ts'),
  says('AUTOPILOT_STAGE: 4/9 verify'),
  says('Running the route spec next.'),
  line({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'a subagent talking' }] } }),
  uses('b2', 'Bash', { command: 'with-lock.sh test -- vitest run route.spec.ts' }),
  result('b2', [{ type: 'text', text: 'x route.spec.ts > returns 404\nexpected 200' }], true),
  says('The route spec fails on the 404 case: the guard runs before the lookup.'),
].join('');

const d = transcriptDigest(fixture);
t('AC1 the stage is its last AUTOPILOT_STAGE line', d.stage, '4');
t('AC1 its last three messages, oldest first, a sidechain\'s left out', j(d.said), j(['AUTOPILOT_STAGE: 4/9 verify', 'Running the route spec next.', 'The route spec fails on the 404 case: the guard runs before the lookup.']));
t('AC1 its task list as the last TodoWrite left it', j(d.tasks), j([{ status: 'completed', text: 'parse the payload' }, { status: 'in_progress', text: 'wire the route' }, { status: 'pending', text: 'add the spec' }]));
t('AC1 the last command it ran, with its result and that it failed', j(d.last), j({ command: 'with-lock.sh test -- vitest run route.spec.ts', result: 'x route.spec.ts > returns 404\nexpected 200', error: true }));
const tasks = transcriptDigest([uses('c1', 'TaskCreate', { subject: 'one' }), uses('c2', 'TaskCreate', { subject: 'two' }), uses('u1', 'TaskUpdate', { taskId: '1', status: 'completed' })].join(''));
t('a task list built with TaskCreate and TaskUpdate', j(tasks.tasks), j([{ status: 'completed', text: 'one' }, { status: 'pending', text: 'two' }]));
t('a command stopped before its result came back has none', transcriptDigest(uses('b9', 'Bash', { command: 'pnpm build' })).last.result, null);
t('an echoed stage line is the stage', transcriptDigest(uses('e1', 'Bash', { command: 'echo "AUTOPILOT_STAGE: 6/9 hygiene"' })).stage, '6');

// The worktree its WIP commit is in.
const wt = join(T, 'wt');
const git = (...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
mkdirSync(wt);
git('init', '-q', '-b', 'main');
git('commit', '-q', '--allow-empty', '-m', 'base');
mkdirSync(join(wt, 'src'));
writeFileSync(join(wt, 'src', 'route.ts'), 'x\n');
git('add', '-A');
git('commit', '-q', '-m', 'wip(M-1): work in progress');
const sha = git('rev-parse', 'HEAD');
t('the WIP commit\'s files', j(commitFiles(wt, sha)), j(['src/route.ts']));

// AC1: the transcript, read from the old login's projects folder, becomes the briefing.
mkdirSync(join(login, 'projects', '-wt-M-1'), { recursive: true });
writeFileSync(join(login, 'projects', '-wt-M-1', 's-old.jsonl'), fixture);
const w = writeMoveHandoff(state, { key: 'M-1', session: 's-old', loginDir: login, stage: '3/9', from: 'studia', wip: { sha, branch: 'feat/M-1' }, files: commitFiles(wt, sha) });
t('AC1 the handoff is written, at the stage the transcript names', j([w.ok, w.stage, w.path]), j([true, '4', handoffPath(state, 'M-1')]));
const r = readHandoff(state, 'M-1');
t('AC1 the pass reads it as a handoff briefing, with no criteria handed on', j([r.ok, r.data?.criteria]), j([true, ['Not handed on: read them from M-1 at the start of Stage 4']]));
const brief = renderHandoff({ key: 'M-1', stage: '4', data: r.data, branch: 'feat/M-1', worktree: wt, base: 'origin/main', commits: [`${sha.slice(0, 7)} wip(M-1): work in progress`] });
t('AC1 the briefing says it was moved off its login at Stage 4 and starts there', brief.includes('was partway through Stage 4 when its login, studia, reached its usage limit') && brief.includes('## Handoff: this session starts at Stage 4'), true);
t('AC1 it names the WIP commit and its files', brief.includes(`Its unfinished work is the WIP commit \`${sha}\``) && brief.includes('- src/route.ts'), true);
t('AC1 it holds its last messages', brief.includes('> The route spec fails on the 404 case: the guard runs before the lookup.'), true);
t('AC1 it holds its task list', brief.includes('- [in_progress] wire the route') && brief.includes('- [pending] add the spec'), true);
t('AC1 it holds the last command and its result', brief.includes('with-lock.sh test -- vitest run route.spec.ts') && brief.includes('Its result (an error):') && brief.includes('expected 200'), true);
t('AC1 and names the transcript it was read from', brief.includes(join(login, 'projects', '-wt-M-1', 's-old.jsonl')), true);

// An earlier handoff's criteria, lane and checks are kept.
writeFileSync(handoffPath(state, 'M-2'), j({ ticket: 'M-2', stage: '4b', criteria: ['AC1: it saves'], lane: 'B', verification: ['vitest: pass'], review: [], evidence: [] }));
mkdirSync(join(login, 'projects', '-wt-M-2'), { recursive: true });
writeFileSync(join(login, 'projects', '-wt-M-2', 's-two.jsonl'), says('AUTOPILOT_STAGE: 5/9 evidence\nCapturing the screenshots.'));
writeMoveHandoff(state, { key: 'M-2', session: 's-two', loginDir: login, from: 'studia', wip: { nothing: 'its worktree was clean' } });
const r2 = readHandoff(state, 'M-2').data;
t('an earlier handoff\'s criteria, lane and verification are kept', j([r2.criteria, r2.lane, r2.verification]), j([['AC1: it saves'], 'B', ['vitest: pass']]));
t('with no WIP commit it says why', renderHandoff({ key: 'M-2', stage: '5', data: r2, branch: 'b', worktree: wt, base: 'origin/main', commits: [] }).includes('No WIP commit was made (its worktree was clean).'), true);

// AC4: a transcript that cannot be read leaves today's WIP-only requeue, saying why.
const none = writeMoveHandoff(state, { key: 'M-3', session: 's-missing', loginDir: login, stage: '4/9', from: 'studia', wip: { sha } });
t('AC4 no transcript under the old login: no handoff, and why', j([none.ok, none.stage]), j([false, '4']));
t('AC4 the reason names the session and the folder', none.why.startsWith(`no transcript of its session s-missing under ${join(login, 'projects')}`), true);
mkdirSync(join(login, 'projects', '-wt-M-4'), { recursive: true });
writeFileSync(join(login, 'projects', '-wt-M-4', 's-empty.jsonl'), '{not json\n');
const empty = writeMoveHandoff(state, { key: 'M-4', session: 's-empty', loginDir: login, stage: '4/9', from: 'studia', wip: { sha } });
t('AC4 a transcript with nothing of its session in it: no handoff', j([empty.ok, /holds nothing of its session to hand on/.test(empty.why)]), j([false, true]));
mkdirSync(join(login, 'projects', '-wt-M-5'), { recursive: true });
writeFileSync(join(login, 'projects', '-wt-M-5', 's-early.jsonl'), says('AUTOPILOT_STAGE: 2/9 understand\nReading the code.'));
const early = writeMoveHandoff(state, { key: 'M-5', session: 's-early', loginDir: login, from: 'studia', wip: { sha } });
t('AC4 a session before Stage 3: no handoff, as no fresh session starts there', j([early.ok, early.why]), j([false, 'it was at Stage 2, before any stage a fresh session starts at']));
t('AC4 and none of these wrote a briefing', [readHandoff(state, 'M-3').ok, readHandoff(state, 'M-4').ok, readHandoff(state, 'M-5').ok].some(Boolean), false);

// AC3: the move's line names the stage, the WIP commit and whether a handoff was carried.
t('AC3 a move with a handoff', moveText({ stage: '4', wip: sha, handoff: true }), `at Stage 4, WIP ${sha.slice(0, 12)}, handoff carried from its transcript`);
t('AC3 a move without one says why, and that it starts from its WIP commit alone', moveText({ stage: '4', wip: sha, handoff: false, why: 'no transcript' }), `at Stage 4, WIP ${sha.slice(0, 12)}, no handoff carried (no transcript), so it starts from its WIP commit alone`);

// AC3: desk-q's row shows the move while its worker is at or before the stage it was moved at.
const mv = { from: 'studia', stage: '6', wip: sha, handoff: false, why: 'no transcript' };
t('AC3 desk-q shows a move carried to its stage', movedNote({ stage: '6/9', login_moved: { ...mv, handoff: true } }), ` · moved off login studia ${moveText({ ...mv, handoff: true })}`);
t('AC3 desk-q shows a move with no handoff while its fresh session redoes earlier stages', movedNote({ stage: '3/9', login_moved: mv }), ` · moved off login studia ${moveText(mv)}`);
t('AC3 desk-q stops showing it once its worker is past that stage', movedNote({ stage: '7/9', login_moved: mv }), '');
t('AC3 a move whose stage was never recorded shows at Stage 0 only', [movedNote({ stage: '0/9', login_moved: { ...mv, stage: null } }) !== '', movedNote({ stage: '3/9', login_moved: { ...mv, stage: null } })].join(' '), 'true ');
t('AC3 no move, nothing shown', movedNote({ stage: '6/9' }), '');

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
