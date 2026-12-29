// suite: levers evaluate job (the daily evaluation in a process of its own: started once, printed once, stopped, failed, tried again)
// layer: L2
// covers: desk/bin/levers-evaluate-job.mjs desk/bin/levers-evaluate.mjs desk/bin/log-fingerprints.mjs
// The real job over one repo's two tickets in a scratch HOME. A gh that does not answer while $T/block is
// there, nor to the TERM its time limit sends, holds an evaluation part way, once it has read both tickets'
// worker logs.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (fn, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(50); } return null; };

const T = scratch('levers-evaluate-job-');
const HOME = join(T, 'home');
const SLUG = 'acme__widgets';
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'none.md'), PATH: `${join(T, 'bin')}:${process.env.PATH}` });
// A zone where it is about midday, so no run crosses into another day.
const ahead = 12 - new Date().getUTCHours();
process.env.TZ = `Etc/GMT${ahead < 0 ? '+' : '-'}${Math.abs(ahead)}`;
const state = join(HOME, '.desk-autopilot', SLUG);
const levers = join(HOME, '.desk-autopilot', 'levers');
const block = join(T, 'block');
const calls = join(T, 'gh-calls');
for (const d of [join(state, 'logs'), join(T, 'bin'), join(T, 'config', 'repos', SLUG), join(T, 'deskhome', 'repos', SLUG)]) mkdirSync(d, { recursive: true });
writeFileSync(join(T, 'bin', 'gh'), `#!/bin/sh\ntrap '' TERM\necho "$*" >> "${calls}"\nwhile [ -e "${block}" ]; do sleep 0.1; done\necho '[]'\n`);
chmodSync(join(T, 'bin', 'gh'), 0o755);
writeFileSync(join(T, 'config', 'repos', SLUG, 'config.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `auto` |\n');

const DAY = 86_400_000;
const ago = (days) => new Date(Math.floor((Date.now() - days * DAY) / 1000) * 1000);
const ticket = (key, arm) => ({ key, state: 'done', added_at: ago(10).toISOString(), spawned_at: ago(9).toISOString(), merged_at: ago(5).toISOString(), session_id: `s-${key}`, branch: `fix/${key}`,
  levers: { set: arm === 'on' ? ['wrappers'] : [], arms: { wrappers: arm }, trial_ids: { wrappers: `${SLUG}/wrappers/initial` } } });
writeFileSync(join(T, 'deskhome', 'repos', SLUG, 'queue.json'), JSON.stringify({ version: 1, tickets: { 'W-1': ticket('W-1', 'on'), 'W-2': ticket('W-2', 'off') } }));
// A worker log giving `usd`, always of one size and time, so only reading it again tells two apart.
const written = ago(5);
const log = (key, usd) => {
  const file = join(state, 'logs', `${key}.log`);
  writeFileSync(file, `${JSON.stringify({ type: 'desk_spawn', session: `s-${key}`, at: ago(9).toISOString() })}\n${JSON.stringify({ type: 'result', session_id: `s-${key}`, total_cost_usd: usd })}\n`);
  utimesSync(file, written, written);
};
log('W-1', 3); log('W-2', 4);

const jsonl = (file) => { try { return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const { evaluationStep } = await import('../desk/bin/levers-evaluate-job.mjs');
const { evaluateDue, repoRows } = await import('../desk/bin/levers-evaluate.mjs');
const job = () => JSON.parse(readFileSync(join(levers, 'evaluate-job.json'), 'utf8'));
const ended = () => until(() => { try { return JSON.parse(readFileSync(join(levers, 'evaluate-job.result.json'), 'utf8')).id === job().id; } catch { return false; } });
const asked = () => { try { return readFileSync(calls, 'utf8').trim().split('\n').length; } catch { return 0; } };
const STARTED = 'levers evaluate: started, in a process of its own';
const HOUR = 3_600_000;
// A pass that prints the step's lines, and one in a process of its own that ends before it has.
const step = (o) => { const s = evaluationStep(o); s.delivered(); return s.lines; };
const cutShort = () => new Promise((done) => {
  let out = '';
  const p = spawn(process.execPath, ['--input-type=module', '-e', `const { evaluationStep } = await import(${JSON.stringify(new URL('../desk/bin/levers-evaluate-job.mjs', import.meta.url).href)}); for (const l of evaluationStep().lines) console.log(l);`], { stdio: ['ignore', 'pipe', 'inherit'] });
  p.stdout.on('data', (d) => { out += d; });
  p.on('close', () => done(out.split('\n').filter(Boolean)));
});

// Two batches' passes at once.
writeFileSync(block, '');
t('AC1 a pass past its soft deadline starts none', [step({ start: false }), existsSync(join(levers, 'evaluate-job.json'))], [[], false]);
const passes = await Promise.all([cutShort(), cutShort()]);
t('AC2 of two passes at once, one starts the evaluation', passes.flat().filter((l) => l === STARTED).length, 1);
await until(asked);
const first = job();
t('AC1 the passes ended while it is still out', [existsSync(block), existsSync(join(levers, 'evaluate-job.result.json'))], [true, false]);
const during = evaluationStep();
t('AC2 a later pass says it is running and starts no other', [during.lines.length, /^levers evaluate: running in a process of its own, for \d+m so far$/.test(during.lines[0]), job().id === first.id, asked()], [1, true, true, 1]);
t('AC3 and asks for another pass within minutes, to print how it ends', Date.parse(during.next) - Date.now() < HOUR / 6, true);

// Stopped part way, after it read both tickets.
process.kill(-first.pid, 'SIGKILL');
await until(() => { try { process.kill(first.pid, 0); return false; } catch { return true; } });
const reads = join(levers, 'logs', `evaluate-reads.${SLUG}.jsonl`);
t('AC4 one stopped part way leaves the tickets it had read', jsonl(reads).map((r) => r.id).sort(), [`${SLUG}||W-1`, `${SLUG}||W-2`]);
const names = (lines) => [lines.length, /^levers evaluate: failed: its process stopped before it finished \(what it printed is in .*evaluate-job\.log\)\. It is tried again after an hour$/.test(lines[0])];
t('AC5 the next pass names what became of it', names(await cutShort()), [1, true]);
const found = Date.parse(job().failed);
const told = evaluationStep();
t('AC5 one that ended before it printed that leaves it to the next', names(told.lines), [1, true]);
t('AC5 which alone prints it', evaluationStep().lines, []);
told.delivered();
t('AC5 said once, and not tried again within the hour', [step({ now: found }), step({ now: found + HOUR - 1000 }), job().id === first.id], [[], [], true]);
t('AC5 a pass is asked for once the hour is over', [told.next, evaluationStep({ now: found }).next].map(Date.parse), [found + HOUR, found + HOUR]);

// Tried again: W-1's log now gives other dollars at the same size and time.
log('W-1', 9);
rmSync(block);
t('AC5 after the hour it is', step({ now: found + HOUR }), [STARTED]);
await ended();
const lines = step();
t('AC3 the next pass prints its lines', [/^levers evaluate: \d+ lever row\(s\) across 1 repo\(s\); no change$/.test(lines[0]), lines.some((l) => l.startsWith('  wrappers in widgets: ')), lines.some((l) => l.startsWith('  unattributed '))], [true, true, true]);
t('AC3 once, and no other starts that day', [step(), step(), evaluationStep().next, jsonl(join(levers, 'pooled-evals.jsonl')).filter((p) => p.lever === null).length], [[], [], null, 1]);
const evals = () => jsonl(join(state, 'lever-evals.jsonl'));
const ran = evals();
const evidence = jsonl(join(state, ran.find((x) => x.lever === 'wrappers').evidence_file));
t('AC4 a ticket read before the stop was not read again', evidence.map((r) => [r.key, r.log_cost]).sort(), [['W-1', 3], ['W-2', 4]]);

// AC6: the same history evaluated in this process as of the same moment, with nothing kept and the day's rows
// and record gone, as a repo with rows of today is not evaluated again.
log('W-1', 3);
{
  for (const f of [join(levers, 'pooled-evals.jsonl'), join(state, 'lever-evals.jsonl')]) rmSync(f);
  const plain = evaluateDue({ now: Date.parse(ran[0].at), rowsFor: ({ memo: _memo, ...o }) => repoRows(o) });
  const again = evals();
  // Each field that differs, but for when a row was written and how old its inputs were then.
  const differs = ran.flatMap((x, i) => [...new Set([...Object.keys(x), ...Object.keys(again[i] ?? {})])]
    .filter((k) => !['at', 'inputs_age_s'].includes(k) && JSON.stringify(x[k]) !== JSON.stringify(again[i]?.[k])).map((k) => `${x.lever}.${k}`));
  t('AC6 its lever rows and decisions are those of an evaluation that keeps nothing', [plain.status, ran.length > 1, again.length === ran.length, differs], ['ran', true, true, []]);
}

// One that fails: the day's record cannot be written.
rmSync(join(levers, 'pooled-evals.jsonl'));
mkdirSync(join(levers, 'pooled-evals.jsonl'));
t('AC5 a day with no evaluation recorded starts one', step(), [STARTED]);
await ended();
const failed = step({ start: false });
t('AC5 a late pass still names a failure', [failed.length, /^levers evaluate: failed: EISDIR.*\. It is tried again after an hour$/.test(failed[0])], [1, true]);
t('AC5 which is not tried again within the hour', step({ now: Date.parse(job().failed) + HOUR - 1 }), []);

console.log(fails ? `${fails} check(s) failed` : 'levers evaluate job: all checks passed');
process.exit(fails ? 1 : 0);
