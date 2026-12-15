// A worker moved off a login at its usage limit (pass/advance.mjs decideUsageLimit, queue.mjs requeue
// --end-paused) cannot write its own handoff: handoff.mjs write needs a call on the login that is out.
// Its fresh session's handoff briefing is built here instead, from the stopped session's transcript,
// read from the old login's projects folder, so nothing runs on that login: the stage it was in, its
// work-in-progress commit and the files in it, its last messages, its task list, and the last command
// it ran with its result. Where the transcript cannot be read the requeue goes on as before, from the
// WIP commit alone, and says why.
import { transcriptOf } from './claims.mjs';
import { clipText } from './cut-text.mjs';
import {
  HANDOFF_STAGES,
  STAGE_ORDER,
  handoffPath,
  readHandoff,
  roundStage,
} from './handoff.mjs';
import {
  markersIn,
  saidIn,
  tailText,
} from './harvest.mjs';
import { resultsIn } from './log-tool-calls.mjs';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// How much of the transcript's end is read: the last messages, commands and task list are there.
const TAIL_BYTES = 16 * 1024 * 1024;
// The last assistant messages handed on, and how long each, and a command's result, may be.
export const SAID = 3;
const SAID_CHARS = 1500;
const RESULT_CHARS = 1500;
const COMMAND_CHARS = 600;

// The end of a text, at most n units, starting on a whole character.
const tailOf = (s, n) => (s.length > n ? `…${s.slice(-(n - 1)).replace(/^[\uDC00-\uDFFF]/, '')}` : s);

// The stage one assistant content block marks, read through harvest's one reading of markers ("4", "4b"),
// or null.
function stageIn(c) {
  let stage = null;
  for (const [k, v] of markersIn([saidIn(c) ?? ''])) {
    const s = k === 'AUTOPILOT_STAGE' ? /^(4b|\d)(?:\/9)?\b/i.exec(v.trim())?.[1] : null;
    if (s) stage = s.toLowerCase();
  }
  return stage;
}

// The transcript's last `limit` bytes, a first line the cut split dropped.
function tailRead(path, limit = TAIL_BYTES) {
  const size = statSync(path).size;
  const text = tailText(path, limit, size);
  return size > limit ? text.slice(text.indexOf('\n') + 1) : text;
}

// What a stopped session's transcript (Claude Code's JSONL) says, read from its main chain only:
//   -> { stage, said, tasks, last }: the stage its last AUTOPILOT_STAGE line names ("4", "4b") or null;
//      its last SAID assistant messages, oldest first; its task list, as the last TodoWrite left it or as
//      TaskCreate and TaskUpdate built it, each { status, text }; and the last Bash command it ran, as
//      { command, result, error }, `result` null where none came back before it stopped.
export function transcriptDigest(text) {
  let stage = null;
  const said = [];
  let todos = null;
  const tasks = [];
  let last = null;
  const results = new Map();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e?.isSidechain) continue;
    const content = e?.message?.content;
    if (!Array.isArray(content)) continue;
    if (e.type === 'user') {
      for (const r of resultsIn(e)) if (r.id) results.set(r.id, { text: r.text, error: r.failed });
      continue;
    }
    if (e.type !== 'assistant') continue;
    for (const c of content) {
      stage = stageIn(c) ?? stage;
      if (c?.type === 'text' && String(c.text ?? '').trim()) {
        said.push(String(c.text).trim());
      } else if (c?.type === 'tool_use') {
        const input = c.input ?? {};
        if (c.name === 'Bash') {
          last = { id: c.id, command: String(input.command ?? '') };
        } else if (c.name === 'TodoWrite' && Array.isArray(input.todos)) {
          todos = input.todos.map((x) => ({ status: String(x?.status ?? 'pending'), text: String(x?.content ?? x?.activeForm ?? '') })).filter((x) => x.text);
        } else if (c.name === 'TaskCreate' && input.subject) {
          tasks.push({ status: 'pending', text: String(input.subject) });
        } else if (c.name === 'TaskUpdate' && input.status) {
          // Task ids count up from 1 in the order the session created them.
          const at = Number(input.taskId) - 1;
          if (tasks[at]) tasks[at].status = String(input.status);
        }
      }
    }
  }
  const got = last ? results.get(last.id) : null;
  return {
    stage,
    said: said.slice(-SAID).map((s) => clipText(s, SAID_CHARS)),
    tasks: todos ?? tasks,
    last: last ? { command: clipText(last.command, COMMAND_CHARS), result: got ? tailOf(got.text.trim(), RESULT_CHARS) : null, error: !!got?.error } : null,
  };
}

// The files commit `sha` changed in worktree `wt`, or [] where git cannot say.
export function commitFiles(wt, sha) {
  if (!sha || !wt || !existsSync(wt)) return [];
  try {
    return execFileSync('git', ['-C', wt, 'diff-tree', '--no-commit-id', '--name-only', '-r', sha], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n').filter(Boolean);
  } catch { return []; }
}

// The handoff briefing for ticket `key`'s fresh session after its worker was moved off login `from`
// (a name) at its usage limit, written to its handoff path. `session` is the stopped session, `loginDir`
// the old login's config folder, whose projects folder holds its transcript; `stage` the stage the pass
// last recorded for it, read where the transcript names none; `wip` requeue's commit of its worktree
// (queue.mjs commitStopped's result) with `files` the files in it. An earlier handoff's criteria, lane,
// verification, review and evidence are kept; with none, the session reads them from the ticket.
//   -> { ok: true, path, stage, transcript } | { ok: false, why, stage }
export function writeMoveHandoff(stateDir, { key, session, loginDir, stage = null, from, wip = null, files = [], at = new Date().toISOString(), roots = null }) {
  const was = roundStage(stage);
  if (!session) return { ok: false, why: 'no session was recorded for it', stage: was };
  const projects = roots ?? [join(loginDir ?? '', 'projects')];
  const tr = (loginDir || roots) ? transcriptOf(session, projects) : null;
  if (!tr) return { ok: false, why: `no transcript of its session ${session} under ${projects.join(' or ')}`, stage: was };
  let digest;
  try { digest = transcriptDigest(tailRead(tr.path)); } catch (e) { return { ok: false, why: `its transcript ${tr.path} could not be read (${e.message})`, stage: was }; }
  const at0 = digest.stage ?? was;
  if (!digest.said.length && !digest.last && !digest.tasks.length) return { ok: false, why: `its transcript ${tr.path} holds nothing of its session to hand on`, stage: at0 };
  if (!HANDOFF_STAGES[at0]) return { ok: false, why: `it was at Stage ${at0 ?? 'unknown'}, before any stage a fresh session starts at`, stage: at0 };
  const prior = readHandoff(stateDir, key);
  const p = prior.ok ? prior.data : null;
  const data = {
    ticket: key,
    stage: at0,
    criteria: p?.criteria ?? [`Not handed on: read them from ${key} at the start of Stage ${at0}`],
    lane: p?.lane ?? 'not recorded: read it from your resume file',
    verification: p?.verification ?? [],
    review: p?.review ?? [],
    evidence: p?.evidence ?? [],
    moved: { from, session, transcript: tr.path, at, wip: wip?.sha ? { sha: wip.sha, files } : null, wip_note: wip?.sha ? null : wip?.nothing ?? wip?.error ?? null,
      said: digest.said, tasks: digest.tasks, last: digest.last },
  };
  const path = handoffPath(stateDir, key);
  mkdirSync(join(stateDir, 'handoffs'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
  return { ok: true, path, stage: at0, transcript: tr.path };
}

// A move's line, for the pass's report and desk-q: the stage, the WIP commit and whether a handoff was
// carried. `m` is the ticket's login_moved record.
export function moveText(m) {
  if (!m) return '';
  const wip = m.wip ? `WIP ${String(m.wip).slice(0, 12)}` : 'no WIP commit'; // cut-ok: a commit sha
  const alone = m.wip ? ', so it starts from its WIP commit alone' : '';
  return `at Stage ${m.stage ?? '?'}, ${wip}, ${m.handoff ? 'handoff carried from its transcript' : `no handoff carried (${m.why ?? 'not recorded'})${alone}`}`;
}

// What desk-q's running row adds for ticket `t` moved off a login at its usage limit, or '': shown while
// its worker is at or before the stage it was moved at, since a fresh session with no handoff carried
// starts again earlier. A move whose stage was never recorded shows while its worker is at Stage 0.
export function movedNote(t) {
  const m = t?.login_moved;
  if (!m) return '';
  const at = STAGE_ORDER.indexOf(String(t.stage ?? '').split('/')[0]);
  const was = m.stage == null ? 0 : STAGE_ORDER.indexOf(String(m.stage));
  return at >= 0 && at <= was ? ` · moved off login ${m.from} ${moveText(m)}` : '';
}

// The login part of desk-q's running row for ticket `t`, or '': a worker started on the fallback login
// (fallback-login.mjs) says which, a cloud session the account it started under, then movedNote.
export function loginNote(t) {
  const cl = t?.stage === 'cloud' ? t.cloud?.login : null;
  return `${t?.login?.fallback ? ` · on fallback ${t.login.email ?? t.login.name}` : cl ? ` · on ${cl.email ?? `login ${cl.name}`}` : ''}${movedNote(t)}`;
}
