// The Codex diagnosis a Fable escalation try's brief carries (fix-tries.mjs escalationStep, issue-1924):
// one diagnose-only Codex run, read-only so it makes no edits, over what the stalled try was sent for
// (its review findings or its failing checks) and the PR's diff, asked for the root cause and nothing
// else. It runs through codex-exec.mjs's review form (`codex exec --sandbox read-only`, at
// ~/.codex/config.toml's model and effort, ended at config §3b Codex review's timeout) in the try's
// worktree, so it reads the diff there. pass.mjs runs it once per try as the worker starts and keeps it
// on the try (`diagnosis`: { text } or { why }), where fixBrief quotes it.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// What Codex is asked, from fix try `f`: its findings or its failing checks, and where the diff is.
export function diagnosisPrompt(f) {
  const base = f.base ? `origin/${f.base}` : 'origin/HEAD';
  const what = f.kind === 'review'
    ? ['The review findings an earlier fix try did not clear:', ...(f.findings ?? []).map((x) => `- ${x.sev}: ${x.text}`)]
    : ['The checks still red after an earlier fix try:', ...(f.checks ?? []).map((c) => `- ${c.name}${c.url ? `: ${c.url}` : ''}`), ...(f.lines ?? []).map((x) => `  ${x.name}: ${x.line}`)];
  return ['Diagnose only: change no file, run nothing that writes, propose no patch.',
    `A fix try on PR #${f.pr} in this worktree made no progress on what follows. Read it and the PR's diff (\`git diff $(git merge-base ${base} HEAD) HEAD\`), and say what the root cause is: the file and line, why it fails, and why a fix of the symptom would not hold. Be brief.`,
    '', ...what].join('\n');
}
// Runs the diagnosis in `cwd`. `run` stands in for spawnSync in tests. -> { text } | { why }
export function diagnose(f, cwd, { run = spawnSync } = {}) {
  const r = run(process.execPath, [join(HERE, 'codex-exec.mjs'), 'review', '--cd', cwd, diagnosisPrompt(f)], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const text = String(r?.stdout ?? '').trim();
  if (r?.status === 0 && text) return { text };
  const err = String(r?.stderr ?? r?.error?.message ?? '').trim().split('\n').pop();
  return { why: err || `codex-exec exited ${r?.status ?? 'without a status'}` };
}
