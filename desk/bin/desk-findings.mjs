#!/usr/bin/env node
// Desk's own defects, as the sessions that meet them report them, and the step that files them as
// issues in desk's home repo (the origin of the checkout desk installs from).
//
// The findings log, <state>/findings.jsonl, holds one JSON line per defect: what happened, its evidence
// (ticket, PR, pass line, file:line) and a suggested fix. A worker prints
// `DESK_FINDING: {"what": "…", "evidence": ["…"], "fix": "…"}` and the pass appends it when it harvests
// the run; the pass adds its own through addFindings; a batch session runs this file's `add`.
// (Review findings on a ticket's PR are findings.mjs's, a different log.)
//
// Under config §3 desk-file-findings, the filing step runs at most once a day, from the pass and the
// supervisor's idle tick: one headless call on §3b Worker models' text model groups the new findings by
// cause and judges each group against the home repo's matching issues, then each group is filed as a new
// issue or commented on the issue it matches. Every action is appended to <state>/findings-runs.jsonl
// as it is taken, so a run cut short never files a finding twice; desk-q shows the last run.
//
//   desk-findings.mjs add [--ticket <KEY>] '<json>'   record one finding (a batch session's)
//   desk-findings.mjs step                             the scheduled step, if due; prints JSON {lines, push}
//   desk-findings.mjs file [--approved]                file now, due or not (`--approved` stands in for §3 ask)
//   desk-findings.mjs status                           the last run and how many findings wait
import { readFileSync, appendFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PERM = 'desk-file-findings';
export const DAY_MS = 24 * 60 * 60 * 1000;
export const LINE = 'DESK_FINDING';
const MARK = 'DESK_FILING:';
const MODEL_TIMEOUT_MS = 5 * 60 * 1000;
const SEARCH_LIMIT = 5;

export const findingsPath = (dir) => join(dir, 'findings.jsonl');
export const runsPath = (dir) => join(dir, 'findings-runs.jsonl');

const readLines = (path) => {
  if (!existsSync(path)) return [];
  const out = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    try { const e = JSON.parse(line); if (e && typeof e === 'object') out.push(e); } catch { /* a torn line is not an entry */ }
  }
  return out;
};
const append = (path, entries) => {
  if (!entries.length) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
};
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// One `DESK_FINDING:` payload: {ok, finding: {what, evidence: [..], fix}} or {ok: false, why}.
export function parseFinding(raw) {
  let d;
  try { d = JSON.parse(String(raw ?? '').trim()); } catch { return { ok: false, why: 'not JSON' }; }
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, why: 'not a JSON object' };
  const what = clean(d.what), fix = clean(d.fix);
  const evidence = [].concat(d.evidence ?? []).map(clean).filter(Boolean);
  if (!what) return { ok: false, why: 'no what' };
  if (!evidence.length) return { ok: false, why: 'no evidence' };
  if (!fix) return { ok: false, why: 'no fix' };
  return { ok: true, finding: { what, evidence, fix } };
}

// A finding as its log entry. The id is its content and ticket, so one a pass reads again is not logged twice.
export function findingEntry({ finding, source, ticket = null, at = new Date().toISOString() }) {
  const id = createHash('sha256').update(JSON.stringify([ticket, finding.what, finding.evidence, finding.fix])).digest('hex').slice(0, 12);
  return { id, at, source, ticket, ...finding };
}

// Appends the entries the log does not already hold; returns those it appended.
export function addFindings(entries, dir) {
  const seen = new Set(readLines(findingsPath(dir)).map((e) => e.id));
  const fresh = entries.filter((e) => e?.id && !seen.has(e.id) && seen.add(e.id));
  append(findingsPath(dir), fresh);
  return fresh;
}

// A worker's `DESK_FINDING:` payloads (raw strings) as entries, and those that do not read, with why.
export function workerFindings(raws, { ticket, source = 'worker' }) {
  const entries = [], unreadable = [];
  for (const raw of raws) {
    const p = parseFinding(raw);
    if (p.ok) entries.push(findingEntry({ finding: p.finding, source, ticket }));
    else if (!unreadable.some((u) => u.raw === raw)) unreadable.push({ why: p.why, raw });
  }
  return { entries, unreadable };
}

// Every action and run the filing step recorded, oldest first.
export const readRuns = (dir) => readLines(runsPath(dir));
// The ids the step has filed or commented on.
const handledIds = (runs) => new Set(runs.filter((r) => r.kind === 'filed' || r.kind === 'commented').flatMap((r) => r.ids ?? []));
// The findings no run has filed or commented on yet.
export const waiting = (dir, runs = readRuns(dir)) => { const done = handledIds(runs); return readLines(findingsPath(dir)).filter((f) => f.id && !done.has(f.id)); };

// The last run with its actions: {at, repo, filed: [..], commented: [..], failed, left}, or null.
export function lastRun(dir) {
  const runs = readRuns(dir);
  const end = runs.findLast((r) => r.kind === 'run');
  if (!end) return null;
  const of = (k) => runs.filter((r) => r.run === end.run && r.kind === k);
  return { ...end, filed: of('filed'), commented: of('commented') };
}

// Whether the step is due at `now`: findings wait and no run ended in the last day.
export function due(dir, now = Date.now(), runs = readRuns(dir)) {
  const last = runs.findLast((r) => r.kind === 'run');
  if (last && now - Date.parse(last.at) < DAY_MS) return false;
  return waiting(dir, runs).length > 0;
}

// ---- grouping and matching ---------------------------------------------------------------------

const STOP = new Set(['that', 'this', 'with', 'from', 'when', 'what', 'they', 'their', 'then', 'than', 'into', 'were', 'which', 'while', 'have', 'does', 'only', 'never', 'every']);
// A search for issues like a finding: its longer words, the first six.
export const searchWords = (what) => [...new Set(String(what).toLowerCase().match(/[a-z][a-z0-9_.-]{3,}/g) ?? [])].filter((w) => !STOP.has(w)).slice(0, 6).join(' ');

export function filingPrompt(findings, candidates) {
  const fs = findings.map((f) => `- id ${f.id} (${f.source}${f.ticket ? `, ${f.ticket}` : ''}): ${f.what}\n  evidence: ${f.evidence.join('; ')}\n  suggested fix: ${f.fix}`).join('\n');
  const cs = candidates.length
    ? candidates.map((c) => `- #${c.number} [${c.state}] ${c.title}\n  ${clean(c.body).slice(0, 400)}`).join('\n')
    : '(none found)';
  return [
    'You file defects in desk, an autopilot for coding tickets, as issues in its own repo. Below are new findings sessions reported, and the existing issues a search turned up for them.',
    '',
    '## Findings', '', fs, '',
    '## Existing issues', '', cs, '',
    '## What to do', '',
    'Group the findings by cause: findings with the same root cause go in one group. For each group, decide whether an existing issue above already covers that cause.',
    '- If one does, give its number as `match` and a one-paragraph `comment` saying what the new findings add.',
    '- If none does, write a new issue: `title` (conventional-commit style, lower case, no ticket key), `what` (what happens, plain sentences), `acs` (numbered acceptance criteria a worker can verify, as an array of strings), `design` ("No UI." unless it changes a screen), `out_of_scope` and `verification` (the targeted test suites to run).',
    'Only match an issue listed above. Plain sentences, no em dashes.',
    '',
    `End your reply with one line, at the start of a line: \`${MARK} {"groups": [{"ids": ["<id>", ...], "match": <number>, "comment": "..."}, {"ids": [...], "title": "...", "what": "...", "acs": ["..."], "design": "...", "out_of_scope": "...", "verification": "..."}]}\`. A finding you leave out waits for the next run.`,
  ].join('\n');
}

// The model's groups, checked: each id a waiting finding's and used once, a match only a listed issue,
// a new issue only with a title, a what and criteria. -> {comments: [..], issues: [..], dropped: [why]}
export function checkGroups(payload, findings, candidates) {
  const known = new Map(findings.map((f) => [f.id, f]));
  const numbers = new Set(candidates.map((c) => c.number));
  const used = new Set();
  const comments = [], issues = [], dropped = [];
  for (const g of Array.isArray(payload?.groups) ? payload.groups : []) {
    const ids = [].concat(g?.ids ?? []).map(String).filter((id) => known.has(id) && !used.has(id));
    if (!ids.length) continue;
    if (g.match != null) {
      const n = Number(g.match);
      if (!numbers.has(n)) { dropped.push(`a group matched #${g.match}, which the search did not list`); continue; }
      ids.forEach((id) => used.add(id));
      comments.push({ number: n, ids, comment: clean(g.comment), findings: ids.map((id) => known.get(id)) });
      continue;
    }
    const acs = [].concat(g.acs ?? []).map(clean).filter(Boolean);
    if (!clean(g.title) || !clean(g.what) || !acs.length) { dropped.push('a new issue came back without a title, a what or criteria'); continue; }
    ids.forEach((id) => used.add(id));
    issues.push({ ids, title: clean(g.title), what: String(g.what).trim(), acs, design: clean(g.design) || 'No UI.',
      outOfScope: clean(g.out_of_scope) || 'Anything the findings below do not name.', verification: clean(g.verification) || 'The targeted suites for the files it changes. CI runs the full suite.',
      findings: ids.map((id) => known.get(id)) });
  }
  return { comments, issues, dropped };
}

const findingLine = (f) => `- ${f.what} (${[f.ticket, ...f.evidence].filter(Boolean).join('; ')}). Suggested fix: ${f.fix}`;
const markers = (fs) => fs.map((f) => `<!-- desk-finding:${f.id} -->`).join('\n');

// A new issue's body, in desk-skills' issue format, with the findings it came from under What happens.
export function issueBody(g) {
  return [
    '## What happens', '', g.what, '', `Reported by desk from ${g.findings.length} finding${g.findings.length === 1 ? '' : 's'}:`, ...g.findings.map(findingLine), '',
    '## Acceptance criteria', '', ...g.acs.map((a, i) => `${i + 1}. ${a.replace(/^\d+[.)]\s*/, '')}`), '',
    '## Design', '', g.design, '',
    '## Out of scope', '', g.outOfScope, '',
    '## Verification', '', g.verification, '',
    markers(g.findings),
  ].join('\n');
}

export function commentBody(g) {
  return [`desk met this again (${g.findings.length} finding${g.findings.length === 1 ? '' : 's'}):`, ...g.findings.map(findingLine), ...(g.comment ? ['', g.comment] : []), '', markers(g.findings)].join('\n');
}

// The issue number in `gh issue create`'s output (its URL), or null: the only place a filed number is read from.
export function createdNumber(out) {
  const url = String(out ?? '').trim().split('\n').pop().trim();
  const m = /^https:\/\/\S+\/issues\/(\d+)$/.exec(url);
  return m ? { number: Number(m[1]), url } : null;
}

// ---- the step ----------------------------------------------------------------------------------

const ghRun = (args, input) => {
  const r = spawnSync('gh', args, { encoding: 'utf8', input, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], timeout: 60_000 });
  return { ok: r.status === 0, out: String(r.stdout ?? '').trim(), err: `${r.stderr ?? ''}`.trim() || r.error?.message || `exit ${r.status}` };
};

// The defaults the step runs with: gh, the model call and the home repo. Tests pass their own.
export async function liveDeps() {
  const E = await import('./desk-env.mjs');
  const { callLogin } = await import('./call-login.mjs');
  const { markedResult } = await import('./decider.mjs');
  const { sourceCheckout } = await import('./maintenance.mjs');
  return {
    gh: ghRun,
    target: () => {
      const src = sourceCheckout();
      if (!src) return null;
      const r = spawnSync('git', ['-C', src, 'remote', 'get-url', 'origin'], { encoding: 'utf8' });
      return r.status === 0 ? E.ownerRepoFromUrl(r.stdout.trim()) : null;
    },
    // {payload} from the reply's DESK_FILING line, {error}, or {notRun} when no login may take the call.
    model: (prompt) => {
      const c = callLogin();
      if (c.refuse || c.wait) return { notRun: c.refuse || c.wait };
      let text = null;
      try { text = E.workerModels().text; } catch { /* unread row: the default model */ }
      const r = spawnSync('claude', ['-p', prompt, '--output-format', 'json', ...(text ? ['--model', text] : []), '--setting-sources', '', '--strict-mcp-config', '--tools', ''], {
        encoding: 'utf8', timeout: MODEL_TIMEOUT_MS, killSignal: 'SIGKILL', env: c.env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
      });
      if (r.status !== 0 && !r.stdout) return { error: `claude exited ${r.status ?? r.signal}` };
      // markedResult reads the last JSON line; --output-format json prints one.
      return markedResult(r.stdout, MARK);
    },
  };
}

// Files the waiting findings now. -> {lines, filed, commented, left}. `dir` is the state folder.
export function file(dir, { gh, model, target, now = () => new Date() }) {
  const findings = waiting(dir);
  if (!findings.length) return { lines: [], filed: [], commented: [], left: 0 };
  const run = now().toISOString();
  const at = () => now().toISOString();
  const end = (fields, lines) => { append(runsPath(dir), [{ run, at: at(), kind: 'run', ...fields }]); return lines; };
  const repo = target();
  if (!repo) return { lines: end({ repo: null, failed: ['no home repo: desk records no source checkout with an origin'], left: findings.length }, [`desk findings: ${findings.length} waiting, but desk records no source checkout with an origin to file them in`]), filed: [], commented: [], left: findings.length };

  const candidates = new Map();
  for (const f of findings) {
    const q = searchWords(f.what);
    if (!q) continue;
    const r = gh(['issue', 'list', '--repo', repo, '--state', 'all', '--search', q, '--limit', String(SEARCH_LIMIT), '--json', 'number,title,state,body']);
    if (!r.ok) return { lines: end({ repo, failed: [`issue search: ${r.err}`], left: findings.length }, [`desk findings: the issue search on ${repo} failed (${r.err}); the next run tries again`]), filed: [], commented: [], left: findings.length };
    try { for (const c of JSON.parse(r.out || '[]')) if (Number.isInteger(c?.number)) candidates.set(c.number, c); } catch { /* an unreadable result lists nothing */ }
  }
  const cands = [...candidates.values()];
  const m = model(filingPrompt(findings, cands));
  // No login may take the call now: nothing is recorded, so a later pass tries again.
  if (m.notRun) return { lines: [`desk findings: ${findings.length} waiting, not filed: ${m.notRun}`], filed: [], commented: [], left: findings.length };
  if (m.error) return { lines: end({ repo, failed: [`model call: ${m.error}`], left: findings.length, cost: m.cost ?? null }, [`desk findings: the grouping call failed (${m.error}); the next run tries again`]), filed: [], commented: [], left: findings.length };

  const { comments, issues, dropped } = checkGroups(m.payload, findings, cands);
  const filed = [], commented = [], failed = [...dropped];
  for (const g of comments) {
    const r = gh(['issue', 'comment', String(g.number), '--repo', repo, '--body-file', '-'], commentBody(g));
    if (!r.ok) { failed.push(`comment on #${g.number}: ${r.err}`); continue; }
    const rec = { run, at: at(), kind: 'commented', repo, number: g.number, url: r.out.split('\n').pop() || null, ids: g.ids };
    append(runsPath(dir), [rec]);
    commented.push(rec);
  }
  for (const g of issues) {
    const r = gh(['issue', 'create', '--repo', repo, '--title', g.title, '--body-file', '-'], issueBody(g));
    const made = r.ok ? createdNumber(r.out) : null;
    if (!made) { failed.push(`new issue "${g.title}": ${r.ok ? `no issue URL in the create output (${r.out.split('\n').pop()})` : r.err}`); continue; }
    const rec = { run, at: at(), kind: 'filed', repo, number: made.number, url: made.url, title: g.title, ids: g.ids };
    append(runsPath(dir), [rec]);
    filed.push(rec);
  }
  const left = findings.length - [...filed, ...commented].reduce((n, r) => n + r.ids.length, 0);
  const said = [...filed.map((r) => `filed #${r.number} ${r.title}`), ...commented.map((r) => `commented on #${r.number}`)];
  const lines = [`desk findings → ${repo}: ${said.length ? said.join(', ') : 'nothing filed'}${left ? `; ${left} left for the next run` : ''}`, ...failed.map((f) => `  not done: ${f}`)];
  end({ repo, filed: filed.length, commented: commented.length, failed, left, cost: m.cost ?? null }, lines);
  return { lines, filed, commented, left };
}

// The scheduled step: at most once a day, under §3 desk-file-findings. `perm` is the row's value.
// -> {lines, push}. At `ask` it files nothing and hands the person the command, once while it stands:
// `ask(text)` is asks.mjs addAsk's form, {added}.
export const ASK_TEXT = `desk has findings about itself waiting to be filed as issues in its home repo: run node ~/.claude/desk/bin/desk-findings.mjs file --approved in this repo to file them, or set config §3 ${PERM} to yes`;
export function step(dir, { perm, deps, now = () => new Date(), ask = () => ({ added: false }) }) {
  if (perm !== 'yes' && perm !== 'ask') return { lines: [], push: [] };
  if (!due(dir, now().getTime())) return { lines: [], push: [] };
  if (perm === 'ask') {
    const n = waiting(dir).length;
    return { lines: ask(ASK_TEXT)?.added ? [`desk findings: ${n} waiting; config §3 ${PERM} is ask, so needs-you has the command to file them`] : [], push: [] };
  }
  const r = file(dir, { ...deps, now });
  return { lines: r.lines, push: [] };
}

// The pass's and the supervisor's call: the step for this state folder, with a lock so two never overlap.
export async function runStep(dir) {
  const E = await import('./desk-env.mjs');
  let perm = 'no';
  try { perm = E.permission(PERM); } catch { return { lines: [], push: [] }; }
  if (perm !== 'yes' && perm !== 'ask') return { lines: [], push: [] };
  if (!due(dir)) return { lines: [], push: [] };
  const { tryLockFile, unlockFile } = await import('./dir-lock.mjs');
  const lockFile = join(dir, 'findings-filing.lock');
  if (tryLockFile(lockFile) !== true) return { lines: [], push: [] };
  try {
    const { addAsk } = await import('./asks.mjs');
    return step(dir, { perm, deps: await liveDeps(), ask: (text) => addAsk(dir, text) });
  } catch (e) {
    return { lines: [`desk findings: the filing step failed (${e.message}); the next run tries again`], push: [] };
  } finally { unlockFile(lockFile); }
}

// desk-q's line: the last run and what it did, and how many findings wait. [] with neither.
export function statusLines(dir, now = Date.now()) {
  const last = lastRun(dir);
  const n = waiting(dir).length;
  if (!last && !n) return [];
  const wait = n ? `${n} finding${n === 1 ? '' : 's'} waiting` : '';
  if (!last) return [`Desk findings: ${wait}, none filed yet`];
  const did = [...last.filed.map((r) => `filed #${r.number}`), ...last.commented.map((r) => `commented on #${r.number}`)];
  const hrs = Math.round((now - Date.parse(last.at)) / 3_600_000);
  const when = hrs < 1 ? 'under an hour ago' : hrs < 48 ? `${hrs}h ago` : `${Math.round(hrs / 24)}d ago`;
  return [`Desk findings: last filed ${when}${last.repo ? ` to ${last.repo}` : ''}: ${did.length ? did.join(', ') : 'nothing filed'}${last.failed?.length ? ` (${last.failed[0]})` : ''}${wait ? ` · ${wait}` : ''}`];
}

// ---- CLI ---------------------------------------------------------------------------------------
const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  const E = await import('./desk-env.mjs');
  const [cmd, ...rest] = process.argv.slice(2);
  const dir = E.stateDir();
  if (cmd === 'add') {
    const ti = rest.indexOf('--ticket');
    const ticket = ti >= 0 ? rest[ti + 1] : null;
    const raw = rest.filter((_, i) => ti < 0 || (i !== ti && i !== ti + 1))[0];
    if (ticket != null && !E.SAFE_ID.test(ticket)) { console.error(`--ticket wants a ticket key, not "${ticket}"`); process.exit(2); }
    const p = parseFinding(raw);
    if (!p.ok) { console.error(`desk-findings: ${p.why}. Usage: desk-findings.mjs add [--ticket <KEY>] '{"what": "…", "evidence": ["…"], "fix": "…"}'`); process.exit(2); }
    const e = findingEntry({ finding: p.finding, source: 'session', ticket });
    console.log(`${addFindings([e], dir).length ? 'recorded' : 'already recorded'}: finding ${e.id} in ${findingsPath(dir)}`);
  } else if (cmd === 'step') {
    console.log(JSON.stringify(await runStep(dir)));
  } else if (cmd === 'file') {
    const perm = E.permission(PERM);
    if (perm !== 'yes' && !(perm === 'ask' && rest.includes('--approved'))) {
      console.error(`config §3 ${PERM} is ${perm}: ${perm === 'ask' ? 'pass --approved to file now' : 'nothing is filed'}`);
      process.exit(perm === 'ask' ? 11 : 1);
    }
    const r = file(dir, await liveDeps());
    console.log(r.lines.length ? r.lines.join('\n') : 'desk findings: nothing waiting');
  } else if (cmd === 'status') {
    console.log(statusLines(dir).join('\n') || 'desk findings: none recorded');
  } else {
    console.error('usage: desk-findings.mjs add [--ticket <KEY>] \'<json>\' | step | file [--approved] | status');
    process.exit(2);
  }
}
