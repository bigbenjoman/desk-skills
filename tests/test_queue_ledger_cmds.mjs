// suite: queue ledger commands (with the ledger lever on, every queue.mjs command that writes the queue appends what it changed, naming itself)
// layer: L2
// budget: 60 DS-893
// The writing commands test_queue_ledger.mjs does not run: each run as a process
// against its own fixture queue whose ledger sits beside it, with the lever on, a stub gh on PATH for
// those that read GitHub. Each case checks the command succeeded, the events it appended, and that
// every one names `queue.mjs <command>` as the writer.
import { mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const B = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-qledger-cmds-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
const SLUG = 'acme__widgets';
const ON = join(T, 'config-on.md');
writeFileSync(ON, '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n\n'
  + '## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `ledger` |\n\n'
  // No tracker, so a slug such as adopt's is a usable key.
  + '## 4. Project\n| Field | Value |\n|---|---|\n| Tracker | `none` |\n');
const HOME = join(T, 'home');
const STATE = join(T, 'state');
const REPO = join(T, 'repo');
mkdirSync(HOME);
mkdirSync(join(STATE, 'triage'), { recursive: true });
const git = (...a) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
execFileSync('git', ['init', '-q', '-b', 'main', REPO]);
git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');

// gh: `pr view <n>` prints $GH_DIR/pr-<n>.json (exit 1 when there is none), `pr ready` succeeds, and
// `pr list --state merged` prints $GH_DIR/prs-merged.json where there is one; any other read finds nothing.
const BIN = join(T, 'bin');
mkdirSync(BIN);
writeFileSync(join(BIN, 'gh'), '#!/usr/bin/env bash\n'
  + 'if [ "$1 $2" = "pr view" ]; then f="$GH_DIR/pr-$3.json"; [ -f "$f" ] || { echo "no pull requests found for #$3" >&2; exit 1; }; cat "$f"; exit 0; fi\n'
  + 'if [ "$1 $2" = "pr ready" ]; then exit 0; fi\n'
  + 'case "$*" in "pr list"*"--state merged"*) [ -f "$GH_DIR/prs-merged.json" ] && { cat "$GH_DIR/prs-merged.json"; exit 0; } ;; esac\n'
  + 'echo "[]"\n');
chmodSync(join(BIN, 'gh'), 0o755);
const pr = (n, fields) => writeFileSync(join(T, `pr-${n}.json`), JSON.stringify({ number: n, isCrossRepository: false, ...fields }));

const ENV = { ...process.env, HOME, PATH: `${BIN}:${process.env.PATH}`, GH_DIR: T, DESK_CONFIG: ON, DESK_HOME: join(T, 'desk'),
  DESK_REPO_DIR: REPO, DESK_REPO_ROOT: REPO, DESK_AUTOPILOT_STATE: STATE, DESK_GITHUB_HANDLE: 'me', DESK_STOP_GRACE_MS: '400',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
Object.assign(process.env, { HOME, DESK_CONFIG: ON, DESK_HOME: ENV.DESK_HOME, DESK_REPO_DIR: REPO, DESK_REPO_ROOT: REPO });
const { read: readLog } = await import('../desk/bin/ticket-ledger.mjs');
const { queueDifference } = await import('../desk/bin/queue-ledger.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
const write = (f, q) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, `${JSON.stringify(q, null, 2)}\n`); };
const tk = (key, more = {}) => ({ key, type: 'Task', lane: 'A', state: 'triaged', park: null, result: null, ...more });
const triage = (key, rec, dir = STATE) => write(join(dir, 'triage', `${key}.json`), { ticket: key, type: 'Task', lane: 'A', size: 'S', files_in_scope: [], blockers: [], ...rec });
const shape = (evs) => evs.map((e) => `${e.type} ${e.key}`).join(', ');
const by = (evs) => [...new Set(evs.map((e) => e.by.proc))].join(' ');
// The typed events alone: a command that also changes other fields appends a legacy_set beside them.
const typed = (evs) => shape(evs.filter((e) => e.type !== 'legacy_set'));

// queue.mjs <args> on queue `f`, after `q0` is written there: { r, f, evs }, evs being what it appended
// past the seeding a first write to the log makes.
let n = 0;
const run = (q0, args, { file, env = {} } = {}) => {
  const f = file ?? join(T, `q${++n}`, 'queue.json');
  if (q0) write(f, { version: 1, batch: 'b', ...q0 });
  const at = readLog(dirname(f)).events.length;
  const r = spawnSync(process.execPath, [join(B, 'queue.mjs'), ...args], { encoding: 'utf8', env: { ...ENV, DESK_QUEUE: f, ...env } });
  const evs = readLog(dirname(f)).events.slice(at).filter((e) => e.type !== 'seeded');
  if (r.status !== 0) console.log(`     queue.mjs ${args.join(' ')} exited ${r.status}: ${r.stdout}${r.stderr}`);
  return { r, f, evs, said: `${shape(evs)} / ${by(evs)}` };
};

// admit: a triaged ticket joins from its triage record.
{
  triage('AD-1', {});
  const { r, evs } = run({ tickets: {} }, ['admit', 'AD-1']);
  t('AC3 admit: admitted, then triaged', `${r.status} ${typed(evs)} / ${by(evs)}`, '0 admitted AD-1, triaged AD-1 / queue.mjs admit');
}

// DS-896 AC5: admit --hold: a ticket new to the log admitted behind blockers is a held event naming
// them, and no legacy event for held_by.
{
  triage('AH-1', {});
  const { r, f, evs } = run({ tickets: { 'AH-2': tk('AH-2'), 'AH-3': tk('AH-3') } }, ['admit', 'AH-1', '--hold', 'AH-2,AH-3']);
  const held = evs.find((e) => e.type === 'held');
  t('DS-896 AC5 admit --hold: admitted, parked, then held behind its blockers', `${r.status} ${typed(evs)} / ${held?.data.by.join('|')}`, '0 admitted AH-1, parked AH-1, held AH-1 / AH-2|AH-3');
  t('DS-896 AC5 and no legacy event for its blockers', evs.some((e) => e.type === 'legacy_set' && 'held_by' in e.data.fields), false);
  t('DS-896 AC5 queue.json keeps held_by beside the list', `${read(f).tickets['AH-1'].held_by} ${JSON.stringify(read(f).tickets['AH-1'].holds)}`, 'AH-2|AH-3 ["AH-2","AH-3"]');
}

// adopt: an open PR with no ticket joins as a done ticket on it.
{
  pr(51, { state: 'OPEN', headRefName: 'fix/flaky', baseRefName: 'main', title: 'Fix the flaky spec', author: { login: 'me' } });
  const { r, said } = run({ tickets: {} }, ['adopt', 'fix-flaky', '51']);
  t('AC3 adopt: admitted, then its fields, the done state among them', `${r.status} ${said}`, '0 admitted fix-flaky, legacy_set fix-flaky / queue.mjs adopt');
}

// backfill-holds: a size park with no held_by gains the hold its triage record's blocker gives it.
{
  triage('BF-1', { size: 'L', blockers: [{ key: 'BF-2', category: 'new' }] });
  triage('BF-2', {});
  const { r, evs, said } = run({ tickets: { 'BF-1': tk('BF-1', { state: 'parked', park: { question: 'size L — split it before batching', since: 'x' } }), 'BF-2': tk('BF-2') } }, ['backfill-holds']);
  t('AC3 backfill-holds: the hold it adds, as a held event', `${r.status} ${said} ${evs[0]?.data.by} ${'held_by' in (evs[1]?.data.fields ?? {})}`, '0 held BF-1, legacy_set BF-1 / queue.mjs backfill-holds BF-2 false');
}

// clears-when: a park gains the condition that clears it.
{
  const { r, said } = run({ tickets: { 'CW-1': tk('CW-1', { state: 'parked', park: { question: 'merge the other PR first', since: 'x' } }) } }, ['clears-when', 'CW-1', 'pr', '12', 'merged']);
  t('AC3 clears-when: its park, with the condition', `${r.status} ${said}`, '0 legacy_set CW-1 / queue.mjs clears-when');
}

// stop: a running ticket's worker is ended and the ticket held.
{
  const wt = join(T, 'wt', 'ST-1');
  git('worktree', 'add', '-q', '-b', 'fix/ST-1', wt);
  const worker = spawn('bash', ['-c', 'sleep 300 & wait', 'x', 'claude', '-p', 'x', '--session-id', 's-ST-1'], { detached: true, stdio: 'ignore' });
  const { r, evs, said } = run({ tickets: { 'ST-1': tk('ST-1', { state: 'running', session_id: 's-ST-1', branch: 'fix/ST-1', worktree: wt, stage: '4/9' }) } }, ['stop', 'ST-1']);
  try { process.kill(-worker.pid, 'SIGKILL'); } catch { /* ended by stop */ }
  t('AC3 stop: parked, then the fields it cleared', `${r.status} ${said}`, '0 parked ST-1, legacy_set ST-1 / queue.mjs stop');
  t('DS-895 AC5 stop: the parked event is of kind stopped, and no legacy event holds the park',
    `${evs[0]?.data.kind} ${evs.some((e) => e.type === 'legacy_set' && 'park' in e.data.fields)}`, 'stopped false');
  let stops = {};
  try { stops = JSON.parse(readFileSync(join(STATE, 'worker-stops.json'), 'utf8')); } catch { /* not written */ }
  t('issue-1614 AC1 stop: records the stop, its time and the pids it ended, where the memory watch reads it',
    `${Number.isFinite(stops['ST-1']?.at)} ${stops['ST-1']?.pids?.includes(worker.pid)}`, 'true true');
}

// handback: a lane C park whose session step the person did goes back to a worker at Stage 4b.
{
  const wt = join(T, 'wt', 'HB-1');
  git('worktree', 'add', '-q', '-b', 'fix/HB-1', wt);
  // Built, so it goes back at Stage 4b rather than from the start (DS-1198).
  execFileSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'built']);
  const { r, evs } = run({ tickets: { 'HB-1': tk('HB-1', { lane: 'C', state: 'parked', park: { question: 'lane C: needs a person to pick the copy', since: 'x' }, branch: 'fix/HB-1', worktree: wt }) } }, ['handback', 'HB-1', 'picked the copy']);
  t('AC3 handback: requeued, triaged, then lane B and Stage 4b', `${r.status} ${typed(evs)} / ${by(evs)} ${evs.at(-1)?.data.fields?.lane} ${evs.at(-1)?.data.fields?.handoff_stage}`, '0 requeued HB-1, triaged HB-1 / queue.mjs handback B 4b');
}

// finish: a parked ticket whose last step the orchestrator finished is recorded done on its PR.
{
  pr(61, { state: 'OPEN', isDraft: true, headRefName: 'fix/FN-1', baseRefName: 'main' });
  const { r, evs, said } = run({ tickets: { 'FN-1': tk('FN-1', { state: 'parked', park: { question: 'push the branch', since: 'x' }, branch: 'fix/FN-1' }) } }, ['finish', 'FN-1', '--pr', '61']);
  t('AC3 finish: done on its PR', `${r.status} ${said} ${evs[0]?.data.pr ?? evs[0]?.data.fields?.result?.pr}`, '0 finished FN-1, legacy_set FN-1 / queue.mjs finish 61');
}

// step-done: the person ran the step no worker can, and the ticket goes back to a worker.
{
  const { r, evs } = run({ tickets: { 'SD-1': tk('SD-1', { state: 'parked', park: { question: 'run the migration on staging', since: 'x', session_step: { step: 'run the migration on staging' } } }) } }, ['step-done', 'SD-1']);
  t('AC3 step-done: requeued, then triaged', `${r.status} ${typed(evs)} / ${by(evs)}`, '0 requeued SD-1, triaged SD-1 / queue.mjs step-done');
}

// follow-ran: the person ran a merged ticket's follow-on step.
{
  const { r, evs, said } = run({ tickets: { 'FR-1': tk('FR-1', { state: 'done', result: { pr: 7 }, merged_at: '2026-11-20T10:00:00.000Z', follow_on: [{ step: 'check staging' }] }) } },
    ['follow-ran', 'FR-1', JSON.stringify([{ step: 'check staging' }]), '2026-11-21T10:00:00.000Z']);
  t('AC3 follow-ran: the step settled', `${r.status} ${said} ${evs[0]?.data.fields?.follow_on_done}`, '0 legacy_set FR-1 / queue.mjs follow-ran 2026-11-21T10:00:00.000Z');
}

// approve: a feature spine whose specs passed is approved and done. This config grants neither the
// undraft nor the merge, so it exits 11 (for the person to do both) after its write.
{
  const { r, evs, said } = run({ tickets: { 'SP-1': tk('SP-1', { state: 'parked', park: { question: 'spine awaiting approval: its specs passed', since: 'x' }, spine_check: { ok: true }, result: { pr: 70 } }) } }, ['approve', 'SP-1']);
  t('AC3 approve: finished, then approved', `${r.status} ${said} ${evs.at(-1)?.data.fields?.approved}`, '11 finished SP-1, legacy_set SP-1 / queue.mjs approve true');
}

// reject: a spine's specs sent back: requeued for a new worker.
{
  const { r, evs } = run({ tickets: { 'RJ-1': tk('RJ-1', { state: 'parked', park: { question: 'spine specs incomplete: no spec for AC2', since: 'x' }, result: { pr: 71 }, branch: 'fix/RJ-1' }) } }, ['reject', 'RJ-1', 'add a spec for AC2']);
  t('AC3 reject: requeued, then triaged', `${r.status} ${typed(evs)} / ${by(evs)}`, '0 requeued RJ-1, triaged RJ-1 / queue.mjs reject');
}

// front and order change the spawn order, which is the queue's key order and no ticket's field: the
// queue is written, and the log, which records tickets, gains nothing for the order. front also marks
// the ticket it moved `fronted` until it starts, and that field is logged.
{
  const { r, f, evs } = run({ tickets: { 'FT-1': tk('FT-1'), 'FT-2': tk('FT-2') } }, ['front', 'FT-2']);
  t('AC3 front: the queue is reordered, and only the mark on the ticket it moved is appended', `${r.status} ${Object.keys(read(f).tickets).join(' ')} ${read(f).version} ${evs.length} ${evs[0]?.ticket ?? evs[0]?.key} ${evs[0]?.data?.fields?.fronted}`, '0 FT-2 FT-1 2 1 FT-2 true');
  const o = run(null, ['order', 'FT-1', 'FT-2'], { file: f });
  t('AC3 order: the same', `${o.r.status} ${Object.keys(read(f).tickets).join(' ')} ${read(f).version} ${o.evs.length}`, '0 FT-1 FT-2 3 0');
}

// merged: the merge driver records a ticket's merge time.
{
  const { r, f, evs, said } = run({ tickets: { 'MG-1': tk('MG-1', { state: 'done', result: { pr: 80 } }) } }, ['merged', 'MG-1', '2026-11-21T09:00:00.000Z']);
  t('AC3 merged: its merge time', `${r.status} ${said} ${evs[0]?.data.fields?.merged_at}`, '0 legacy_set MG-1 / queue.mjs merged 2026-11-21T09:00:00.000Z');
  // DS-899 AC4: an older caller's merge, given no PR, is accepted and kept with its PR missing.
  t('DS-899 AC4 a merge given no PR is accepted, saying its PR is missing', `${r.status} ${r.stdout.includes("MG-1's merge is recorded with its PR missing")}`, '0 true');
  t('DS-899 AC4 and its merge record names no PR', JSON.stringify(read(f).tickets['MG-1'].merge), '{"by":null,"pr":null,"head_sha":null,"base":null,"at":"2026-11-21T09:00:00.000Z"}');
  t('DS-899 AC6 the queue rebuilt from the log is queue.json', queueDifference(f).diffs.length, 0);
}

// DS-899 AC2: the merge driver's record names who merged which PR at which head onto which base: one
// merged event, dated the merge, and no legacy event for merge or merged_at.
{
  const SHA = 'abc123def4567890abc123def4567890abc123de';
  const { r, f, evs } = run({ tickets: { 'MG-2': tk('MG-2', { state: 'done', result: { pr: 81 } }) } },
    ['merged', 'MG-2', '2026-11-21T09:05:00Z', '--pr', '81', '--head', 'fix/MG-2', '--head-sha', SHA, '--base', 'main', '--by', 'merge-driver acme__widgets']);
  const m = evs.find((e) => e.type === 'merged');
  t('DS-899 AC2 merged: one merged event, then the write\'s stamp', `${r.status} ${typed(evs)} / ${by(evs)}`, '0 merged MG-2 / queue.mjs merged');
  t('DS-899 AC2 naming who, the PR, the head and the base, at the merge time', JSON.stringify([m?.data, m?.at]), JSON.stringify([{ by: 'merge-driver acme__widgets', pr: 81, head_sha: SHA, base: 'main' }, '2026-11-21T09:05:00.000Z']));
  t('DS-899 AC2 and no legacy event for the merge fields', evs.some((e) => e.type === 'legacy_set' && ['merge', 'merged_at'].some((k) => k in e.data.fields)), false);
  t('DS-899 AC6 the queue rebuilt from the log is queue.json', queueDifference(f).diffs.length, 0);
  // Merged again (a ticket requeued, done and merged a second time): merged_at keeps the first.
  const again = run(null, ['merged', 'MG-2', '2026-11-22T10:00:00Z', '--pr', '82', '--head-sha', SHA, '--base', 'main', '--by', 'merge-driver acme__widgets'], { file: f });
  t('DS-899 AC6 a second merge is a merged event and the rebuild still matches', `${typed(again.evs)} ${read(f).tickets['MG-2'].merged_at} ${queueDifference(f).diffs.length}`, 'merged MG-2 2026-11-21T09:05:00.000Z 0');
  // The pass, finding the PR merged, records it again naming no PR: the driver's record stands.
  const pass = run(null, ['merged', 'MG-2', '2026-11-22T11:00:00Z'], { file: f });
  t('a later merge naming no PR keeps the recorded merge, and says nothing is missing',
    `${pass.r.status} ${read(f).tickets['MG-2'].merge.pr} ${read(f).tickets['MG-2'].merge.head_sha === SHA} ${pass.r.stdout.includes('PR missing')} ${queueDifference(f).diffs.length}`, '0 82 true false 0');
  const bad = run(null, ['merged', 'MG-2', '--pr', '81', '--head-sha', 'not-a-sha'], { file: f });
  t('a head that is no commit SHA is refused', `${bad.r.status} ${bad.r.stderr.includes('usage: queue.mjs merged')}`, '11 true');
}

// DS-899 AC6: a parked ticket finished on its PR, then merged: the rebuild matches queue.json throughout.
{
  pr(62, { state: 'OPEN', isDraft: false, headRefName: 'fix/FM-1', baseRefName: 'main' });
  const { f, evs } = run({ tickets: { 'FM-1': tk('FM-1', { state: 'parked', park: { question: 'push the branch', since: 'x' }, branch: 'fix/FM-1', handoff_stage: '7' }) } }, ['finish', 'FM-1', '--pr', '62']);
  t('DS-899 AC5 finish: the finished event holds the done fields, no legacy event does', `${typed(evs)} ${Object.keys(evs[0]?.data.fields ?? {}).sort().join(',')} ${evs.some((e) => e.type === 'legacy_set' && Object.keys(e.data.fields).some((k) => k !== 'updated_at'))}`,
    'finished FM-1 handoff_stage,park,result false');
  t('DS-899 AC6 after finish, the rebuild matches', queueDifference(f).diffs.length, 0);
  run(null, ['merged', 'FM-1', '2026-11-21T11:00:00Z', '--pr', '62', '--head-sha', 'abc1234', '--base', 'main', '--by', 'merge-driver acme__widgets'], { file: f });
  t('DS-899 AC6 after its merge, the rebuild matches', queueDifference(f).diffs.length, 0);
}

// transfer: a ticket moved from a named batch to the standing batch arrives there as moved, naming
// both batches, in the repo's one log.
{
  const DESK_HOME = join(T, 'xfer-desk');
  const repoDir = join(DESK_HOME, 'repos', SLUG);
  const named = join(repoDir, 'batches', 'E-2', 'queue.json');
  const namedState = join(HOME, '.desk-autopilot', SLUG, 'batches', 'E-2');
  write(join(repoDir, 'queue.json'), { version: 1, batch: 'standing-1', supervised: true, tickets: { 'S-1': tk('S-1', { state: 'running' }) } });
  write(named, { version: 1, batch: 'E-2', base: 'feat/e-2', supervised: true, tickets: { 'X-1': tk('X-1'), 'X-2': tk('X-2') } });
  triage('X-1', {}, namedState);
  // The repo's slug from the override, its batches under this DESK_HOME; the repo root stays, for the
  // worktrees folder transfer looks in.
  const env = { ...ENV, DESK_QUEUE: named, DESK_HOME, DESK_REPO_OVERRIDE: 'acme/widgets', DESK_MACHINE: join(T, 'none.md'), DESK_AUTOPILOT_STATE: namedState };
  delete env.DESK_REPO_DIR;
  const at = readLog(repoDir).events.length;
  const r = spawnSync(process.execPath, [join(B, 'queue.mjs'), 'transfer', 'X-1', 'standing'], { encoding: 'utf8', env });
  if (r.status !== 0) console.log(`     queue.mjs transfer exited ${r.status}: ${r.stdout}${r.stderr}`);
  const evs = readLog(repoDir).events.slice(at).filter((e) => e.type !== 'seeded');
  const moved = evs.find((e) => e.type === 'moved');
  t('AC3 transfer: moved, naming both batches', `${r.status} ${shape(evs)} / ${by(evs)} ${moved?.data.from}>${moved?.data.to}`, '0 moved X-1, legacy_set X-1 / queue.mjs transfer E-2>standing');
}

// DS-1990: transfer --chain moves a ticket and the unstarted ones held behind it, from the standing batch to
// batch E-2 on feat/e-2, where the blocker X-1 of the front, A-1, has merged.
{
  const GH = join(T, 'chain-gh');
  mkdirSync(GH);
  writeFileSync(join(GH, 'prs-merged.json'), JSON.stringify([{ number: 7, state: 'MERGED', title: 'X-1', headRefName: 'feat/X-1', baseRefName: 'feat/e-2', mergedAt: '2026-12-01T10:00:00Z' }]));
  const { readQueue, readQueueSeen } = await import('../desk/bin/batch-state.mjs');
  const { queueWriter } = await import('../desk/bin/queue-writer.mjs');
  git('update-ref', 'refs/remotes/origin/main', 'main');
  const WT = join(T, 'chain-wt');
  const added = (key) => `2026-12-01T09:00:00.${String(key.charCodeAt(0)).padStart(3, '0')}Z`;
  const held = (key, by, more = {}) => tk(key, { state: 'parked', held_by: by, park: { question: `held by orchestrator: blocked by ${by.split('|').join(', ')}`, kind: 'hold' }, added_at: added(key), ...more });
  const front = (more = {}) => held('A-1', 'X-1', { held_outside: 'X-1', ...more });
  const open = (...keys) => ({ blockers: keys.map((key) => ({ key, category: 'indeterminate', type: 'Story' })) });
  let c = 0;
  // A repo whose standing batch holds `tickets`, each with its triage record (`recs`, else its holds as its Jira blockers).
  const setUp = (tickets, recs = {}) => {
    const home = join(T, `chain-${++c}`), DESK_HOME = join(home, 'desk');
    const repoDir = join(DESK_HOME, 'repos', SLUG), src = join(repoDir, 'queue.json'), dst = join(repoDir, 'batches', 'E-2', 'queue.json');
    const state = join(home, '.desk-autopilot', SLUG);
    write(src, { version: 1, batch: 'standing-1', supervised: true, tickets: Object.fromEntries(tickets.map((x) => [x.key, x])) });
    write(dst, { version: 1, batch: 'E-2', base: 'feat/e-2', supervised: true, tickets: { 'S-1': tk('S-1', { state: 'running' }) } });
    for (const x of tickets) triage(x.key, { ...open(...String(x.held_by ?? '').split('|').filter(Boolean)), ...recs[x.key] }, state);
    const env = { ...ENV, HOME: home, GH_DIR: GH, DESK_HOME, DESK_REPO_OVERRIDE: 'acme/widgets', DESK_MACHINE: join(T, 'none.md'), DESK_WORKTREES_DIR: WT };
    delete env.DESK_REPO_DIR;
    delete env.DESK_AUTOPILOT_STATE;
    const q = (args, more = {}) => { const r = spawnSync(process.execPath, [join(B, 'queue.mjs'), ...args], { encoding: 'utf8', env: { ...env, ...more } }); return { code: r.status, signal: r.signal, out: `${r.stdout}${r.stderr}` }; };
    const both = () => `${readFileSync(src, 'utf8')}${readFileSync(dst, 'utf8')}`;
    return { src, dst, q, both, move: (...more) => q(['transfer', 'A-1', 'E-2', '--chain', ...more]) };
  };
  const line = (x) => (x ? `${x.state} ${x.held_by} ${x.held_outside ?? null}` : 'gone');

  // B-1 sits ahead of A-1 in the queue, D-1 is held behind both B-1 and C-1, and L-1 stays.
  {
    const x = setUp([held('B-1', 'A-1', { collides_with: 'C-1' }), front(), held('C-1', 'A-1', { collides_with: 'B-1', merge_order: 'B-1' }), held('D-1', 'B-1|C-1'), tk('L-1', { merge_order: 'A-1', collides_with: 'A-1' })], { 'L-1': open('A-1') });
    const r = x.move();
    if (r.code !== 0) console.log(`     ${r.out}`);
    const there = read(x.dst), here = read(x.src);
    t('DS-1990 AC1 the front moves free to start, the next held behind it', `${r.code} ${line(there.tickets['A-1'])} / ${line(there.tickets['B-1'])}`, '0 triaged null null / parked A-1 null');
    t('DS-1990 AC1 in one write of each queue', `${there.version} ${here.version}`, '2 2');
    t('DS-1990 AC1 none of them stays, and the rest does', Object.keys(here.tickets).join(' '), 'L-1');
    t('DS-1990 they keep their order', Object.keys(there.tickets).join(' '), 'S-1 B-1 A-1 C-1 D-1');
    t('DS-1990 AC2 a ticket held behind two of them keeps both holds', `${line(there.tickets['C-1'])} / ${line(there.tickets['D-1'])}`, 'parked A-1 null / parked B-1|C-1 null');
    t('DS-1990 AC2 so do their merge order and shared files', `${there.tickets['C-1'].merge_order} ${there.tickets['C-1'].collides_with} ${there.tickets['B-1'].collides_with}`, 'B-1 B-1 C-1');
    t('DS-1990 a ticket left behind merges only once its blocker that moved lands', `${here.tickets['L-1'].merge_after} ${here.tickets['L-1'].merge_order} ${here.tickets['L-1'].collides_with}`, 'A-1 null null');
    t('DS-1990 the output names each', ['B-1', 'C-1', 'D-1'].every((k) => r.out.includes(`${k}, held behind it, moved with it`)), true);
  }

  // Without the flag, a ticket held behind it still refuses the move, naming the flag.
  {
    const x = setUp([front(), held('B-1', 'A-1')]);
    const was = x.both();
    const r = x.q(['transfer', 'A-1', 'E-2']);
    t('DS-1990 without --chain nothing moves, and the refusal names it', `${r.code} ${r.out.includes('B-1 is held behind A-1 in this batch: release it first, or move them together with --chain')} ${x.both() === was}`, '11 true true');
  }

  // AC3: one of the chain that cannot go keeps them all, named with why.
  const foreign = { branch: 'feat/B-1', result: { pr: 9 }, pr_status: { pr: 9, state: 'OPEN', branch: 'feat/B-1', author: 'someone' } };
  git('worktree', 'add', '-q', '-b', 'feat/U-1', join(WT, 'U-1'), 'main');
  writeFileSync(join(WT, 'U-1', 'scratch.txt'), 'unsaved');
  for (const [what, last, why] of [
    ['running', held('B-1', 'A-1', { state: 'running', park: null }), 'it is running: stop its worker first'],
    ['with unsaved work', held('U-1', 'A-1'), 'holds work cut from main (uncommitted changes or untracked files)'],
    ['with a PR desk did not open', held('B-1', 'A-1', foreign), 'its PR #9 was opened by someone, not by me'],
    ['held by a person until a condition', held('B-1', 'A-1', { held_until: 'time 2027-01-01T00:00:00Z', held_reason: 'after launch' }), 'it is held until time 2027-01-01T00:00:00Z (after launch)'],
    ['held by a person for capacity', tk('B-1', { state: 'parked', added_at: added('B-1'), park: { question: 'held for capacity: later', kind: 'capacity', held_for: 'later', holder: 'ben', until_release: true, held_by: 'A-1' } }), 'it is held by ben until released: later'],
    ['claimed by a session', held('B-1', 'A-1', { park: { question: 'held by orchestrator: blocked by A-1', kind: 'hold', claim: { session: 's' } } }), 'it is claimed by a session'],
    ['parked on a question', held('B-1', 'A-1', { park: { question: 'which copy?', kind: 'question' } }), 'it is parked: which copy?'],
    ['a worker started', held('B-1', 'A-1', { spawned_at: added('B-1') }), 'a worker has already started it'],
  ]) {
    const x = setUp([front(), held('M-1', 'A-1'), last], { 'B-1': open('A-1') });
    const was = x.both();
    const r = x.move();
    t(`DS-1990 AC3 one ${what} keeps the whole chain, named with why`, `${r.code} ${r.out.includes(last.key)} ${r.out.includes(why) || r.out} ${x.both() === was}`, '11 true true true');
  }

  // AC4: a blocker that stays in the first batch holds it from outside the new one.
  {
    const x = setUp([front(), held('B-1', 'A-1|K-1'), tk('K-1')]);
    const r = x.move();
    t('DS-1990 AC4 one that also waits on a ticket that stays is held behind both, that one from outside', `${r.code} ${line(read(x.dst).tickets['B-1'])} ${Object.keys(read(x.src).tickets)}`, '0 parked A-1|K-1 K-1 K-1');
  }

  // AC5: the move killed between its two writes, as a crash would leave it.
  {
    const KILL = join(T, 'kill-second-write.mjs');
    writeFileSync(KILL, "import fs from 'node:fs';\nimport { syncBuiltinESMExports } from 'node:module';\nconst rename = fs.renameSync;\nlet n = 0;\n"
      + "fs.renameSync = (a, b) => { if (String(b).endsWith('/queue.json') && ++n === 2) process.kill(process.pid, 'SIGKILL'); return rename(a, b); };\nsyncBuiltinESMExports();\n");
    const x = setUp([front(), held('B-1', 'A-1'), tk('L-1', { merge_order: 'A-1', added_at: added('L-1') })], { 'L-1': open('A-1') });
    const keys = (q) => Object.keys(q.tickets).join(' ');
    const seenBefore = keys(readQueueSeen(x.src));
    const w = queueWriter(x.src);
    const r = x.q(['transfer', 'A-1', 'E-2', '--chain'], { NODE_OPTIONS: `--import ${KILL}` });
    t('DS-1990 AC5 a move killed between its writes leaves the tickets in both files', `${r.signal} ${keys(read(x.src))} / ${keys(read(x.dst))}`, 'SIGKILL A-1 B-1 L-1 / S-1 A-1 B-1');
    t('DS-1990 AC5 a read of either queue finds each in the new batch only', `${keys(readQueue(x.src))} / ${keys(readQueue(x.dst))}`, 'L-1 / S-1 A-1 B-1');
    t('DS-1990 AC5 so does a reader that had parsed the queue before', `${seenBefore} / ${keys(readQueueSeen(x.src))}`, 'A-1 B-1 L-1 / L-1');
    t('DS-1990 AC5 and the writer a pass opened before it', keys(w.view()), 'L-1');
    t('DS-1990 AC5 the one left behind still merges only once its blocker lands', readQueue(x.src).tickets['L-1'].merge_after, 'A-1');
    const got = x.q(['get', 'A-1']);
    t('DS-1990 AC5 a command about one finds it in one batch', `${got.code} ${got.out.includes('"state": "triaged"')}`, '0 true');
    const set = x.q(['set', 'L-1', 'note=x']);
    t('DS-1990 AC5 the next command there writes it so', `${set.code} ${keys(read(x.src))} ${read(x.src).tickets['L-1'].merge_after}`, '0 L-1 A-1');
    // Moved back, that move cut off too: each queue's copy now records a move, and the later one holds.
    const back = x.q(['transfer', 'A-1', 'standing', '--chain'], { NODE_OPTIONS: `--import ${KILL}` });
    t('DS-1990 AC5 a move back cut off leaves the tickets in both files', `${back.signal} ${keys(read(x.src))} / ${keys(read(x.dst))}`, 'SIGKILL L-1 A-1 B-1 / S-1 A-1 B-1');
    t('DS-1990 AC5 tickets moved back stay where they went', `${keys(readQueue(x.src))} / ${keys(readQueue(x.dst))}`, 'L-1 A-1 B-1 / S-1');
    // The same admission on both sides, as a ticket moved with its PR keeps: only the moves' times tell them apart.
    const src = read(x.src), dst = read(x.dst);
    src.tickets['A-1'].added_at = dst.tickets['A-1'].added_at = added('A-1');
    write(x.src, src);
    write(x.dst, dst);
    t('DS-1990 AC5 and so does one admitted once, moved both ways', `${keys(readQueue(x.src))} / ${keys(readQueue(x.dst))}`, 'L-1 A-1 B-1 / S-1');
    const { otherQueues } = await import('../desk/bin/borrow.mjs');
    t('DS-1990 AC5 a listing of every queue finds each ticket once', otherQueues({ home: dirname(dirname(dirname(x.src))) }).map((o) => keys(o.q)).join(' / '), 'L-1 A-1 B-1 / S-1');  }
}

console.log(fails ? `${fails} failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
