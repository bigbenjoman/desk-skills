// `desk-q delta <repo>`: what changed in a repo's batches since this caller's last call, one line per
// change, and nothing at all when nothing changed, so a session watching a batch spends no context on
// a quiet one. The changes it names: a ticket that parked, a needs-you item that is new, a PR whose
// checks turned red or green, and a batch that went idle (nothing left a pass can move).
// Each caller's last view is kept in the repo's state folder as delta/<caller>.json, the caller being
// --session <id>, else CLAUDE_CODE_SESSION_ID, else `default`, so two sessions never take each
// other's changes. The first call records the view and prints nothing.
// loop-tick.mjs paces a session's /loop on the same view (deltaSnapshot).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { prStatusOf } from './batch-state.mjs';
import { repoStateOf } from './desk-env.mjs';
import { evaluateGate } from './gate.mjs';
import { followCheckText, itemKey, needsCount } from './needs-you.mjs';
import { Usage, groupOf, loadRepos, repoPlace, resolveRepo } from './desk-q-model.mjs';

export const DELTA_DIR = 'delta';

// A PR's checks as the fix tries read them (evaluateGate): 'red', 'green', or 'pending'; null with no PR.
function ciOf(t, ctx) {
  const ps = prStatusOf(t);
  if (!ps) return null;
  const g = evaluateGate(ps.checks ?? [], { required: ctx?.required ?? [], advisory: ctx?.advisory ?? [] });
  return g.failing.length ? 'red' : g.state === 'pass' ? 'green' : 'pending';
}

// What a delta compares, for a repo's place (all its batches) or one batch:
//   tickets  { key: { state, pr, ci, question } }   needs  { id: text }   batches  { name: 'idle' | 'moving' }
export function deltaSnapshot(r) {
  const tickets = {}, batches = {};
  for (const b of (r.batches ?? [r]).filter((x) => x.q)) {
    const rows = [...(b.rows ?? []), ...(b.prs ?? [])];
    for (const x of rows) {
      tickets[x.t.key] = { state: x.t.state ?? null, pr: x.t.result?.pr ?? null, ci: ciOf(x.t, b.ctx), question: x.t.park?.question ?? null };
    }
    // Idle as a pass reads it: every ticket merged, parked or failed, so each row left needs the person.
    batches[b.batch ?? b.q.batch ?? 'standing'] = rows.every((x) => groupOf(x.k) === 'needs') ? 'idle' : 'moving';
  }
  if (!Object.keys(batches).length) return { tickets, needs: {}, batches };
  const nc = needsCount(r);
  const needs = {};
  for (const x of nc.rows) needs[x.t.key] = x.t.state ?? '';
  for (const { t, item } of nc.items) needs[`${itemKey(t, item)} ${item.kind ?? ''}`.trim()] = followCheckText(item) || '';
  return { tickets, needs, batches };
}

// The lines for what changed from `was` to `now`. A ticket row newly under Needs you because it parked
// or its PR turned red is said once, by that change, not again as a needs-you item.
export function deltaLines(was, now) {
  if (!was) return [];
  const out = [], said = new Set();
  for (const [key, t] of Object.entries(now.tickets)) {
    const w = was.tickets?.[key];
    if (t.state === 'parked' && w?.state !== 'parked') {
      said.add(key);
      out.push(`${key}: parked${t.question ? `: ${t.question}` : ''}`);
    }
    if (t.pr != null && ['red', 'green'].includes(t.ci) && !(w?.pr === t.pr && w?.ci === t.ci)) {
      said.add(key);
      out.push(`${key}: PR #${t.pr} turned ${t.ci}`);
    }
  }
  for (const [id, text] of Object.entries(now.needs)) {
    if (id in (was.needs ?? {}) || said.has(id)) continue;
    out.push(`needs you: ${id}${text ? `: ${text}` : ''}`);
  }
  for (const [name, s] of Object.entries(now.batches)) {
    if (s === 'idle' && was.batches?.[name] !== 'idle') out.push(`batch ${name} went idle`);
  }
  return out;
}

const callerOf = (session) => String(session || 'default').replace(/[^A-Za-z0-9._-]/g, '-');
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
function writeJson(f, v) {
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(`${f}.tmp`, JSON.stringify(v));
  renameSync(`${f}.tmp`, f);
}

// `delta <repo> [--session <id>]` -> { code, text }: text '' when nothing changed.
export function deltaCommand(argv, { now = Date.now(), session = process.env.CLAUDE_CODE_SESSION_ID } = {}) {
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--session') { session = argv[++i]; if (!session) throw new Usage('--session wants a session id.'); } else if (argv[i].startsWith('--')) throw new Usage(`Unknown option ${argv[i]}. desk-q delta <repo> [--session <id>].`);
    else words.push(argv[i]);
  }
  const [, word, extra] = words;
  if (!word || extra) throw new Usage('Which repo? desk-q delta <repo> [--session <id>].');
  const repos = loadRepos(now, word);
  const r = repoPlace(repos, resolveRepo(repos, word).id);
  if (r.error) throw new Usage(`${r.name}: queue unreadable: ${r.error}`);
  const snap = deltaSnapshot(r);
  const file = join(repoStateOf((r.batches?.[0] ?? r).stateDir), DELTA_DIR, `${callerOf(session)}${r.batch ? `.${r.batch}` : ''}.json`);
  const lines = deltaLines(readJson(file)?.snap ?? null, snap);
  writeJson(file, { at: new Date(now).toISOString(), snap });
  return { code: 0, text: lines.join('\n') };
}
