// An epic admitted with no session (/desk-admit, standing intake): its feature batch is started
// beside the standing batch and handed to the supervisor, its children are triaged there, its plan
// (the spine and the owner table, in feature mode) is drafted headless, and the plan goes to the
// person as one needs-you item. The batch then waits: the epic is parked in it with a feature-plan
// park, and every child is admitted held behind the epic, so nothing spawns until it is answered.
// The supervisor acts on the answer (actOnPlan): start, an edit applied before it starts, or discard.
//
// startEpic is the /desk-autopilot epic flow's Stages 0 to 2 (desk-autopilot's epic-batch.md and
// feature-mode.md) with the person's plan approval moved to needs-you. Anything that fails before the
// batch is handed over discards it (batch.mjs discard), so a refusal leaves nothing behind.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { FEATURE_PLAN_PREFIX, readQueue, planPark, callsLeft, modelCallsOf, ticketFinished } from './batch-state.mjs';
import { listBatches, markStart, startMark, clearStartMark, settleStarted } from './batches.mjs';
import { markedResult, answers } from './decider.mjs';
import { NOT_NOW } from './not-now.mjs';
import { admissionRefusal, workflowsCache } from './gate.mjs';
import { callLogin } from './call-login.mjs';
import { fixedClaude, outsideText } from './claude-policy.mjs';
import { clipText as cut } from './cut-text.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { priorityOf } from './candidates.mjs';
import { EPIC_DRAFT_OPENING, EPIC_EDIT_OPENING } from './prompt-openings.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DRAFT_TIMEOUT_MS = 10 * 60 * 1000;
export const DRAFT_BUDGET_USD = 3;
export const RESULT_MARK = 'PLAN_RESULT:';
// The epic's queue lane: no headless worker takes it (queue.mjs requeue refuses any lane but A, B, D, E).
export const EPIC_LANE = 'epic';
// The longest epic or child text the drafter is given, each.
const TEXT_MAX = 8000;

const readJson = (path, fallback) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; } };
const lastLine = (r) => `${r.stderr ?? ''}${r.stdout ?? ''}${r.error?.message ?? ''}`.trim().split('\n').pop() || `exited ${r.status ?? r.signal}`;
export const elapsed = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`; };
// The progress line for a triage of `key` that left record `rec`, or none, and took `ms`.
export const triageDone = (key, rec, ms) => `triage: done ${key} ${rec ? `lane ${rec.lane ?? '?'}` : 'no record'} (${elapsed(ms)})`;

// The environment that points queue.mjs, triage.sh, expand-parent and plan-batch at batch `epic`.
function batchEnv(epic) {
  const { DESK_DEFAULT_BRANCH: _pinned, DESK_QUEUE: _q, DESK_AUTOPILOT_STATE: _s, ...env } = process.env;
  const p = E.batchPaths(E.repoSlug(), epic);
  return { ...env, DESK_BATCH: epic, DESK_QUEUE: p.queue, DESK_AUTOPILOT_STATE: p.state };
}
const run = (cmd, args, env, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', env, maxBuffer: 64 << 20, ...opts });
const node = (script, args, env) => run(process.execPath, [join(HERE, script), ...args], env);
// A run that leaves the event loop free, so what else is in flight can say it finished: a promise of
// its result, as spawnSync gives it.
function runLater(cmd, args, env, opts = {}) {
  return new Promise((resolve) => {
    const out = { stdout: '', stderr: '' };
    const c = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    c.stdout?.setEncoding('utf8').on('data', (d) => { out.stdout += d; });
    c.stderr?.setEncoding('utf8').on('data', (d) => { out.stderr += d; });
    c.on('error', (error) => resolve({ ...out, status: null, error }));
    c.on('close', (status, signal) => resolve({ ...out, status, signal }));
  });
}
export const triageRun = (key, env) => runLater(join(HERE, 'triage.sh'), [key], env);

// The wait before an epic child's failed triage is run again.
const retryEnv = process.env.DESK_TRIAGE_RETRY_MS;
export const TRIAGE_RETRY_MS = retryEnv != null && retryEnv !== '' && Number(retryEnv) >= 0 ? Number(retryEnv) : 60_000;

// What a triage.sh run `t` that left no record failed on, from how it ended and its last stderr line:
// 'timeout', 'auth', 'lint' (its record was refused as malformed) or 'unknown'.
export function triageErrorClass(t) {
  const line = String(t?.stderr ?? '').trim().split('\n').pop() ?? '';
  if (t?.signal || [124, 137].includes(t?.status) || /\btimed? ?out\b/i.test(line)) return 'timeout';
  if (/\b(401|403)\b|\blog ?in\b|\bsign(ed)? (it )?in\b|unauthori[sz]ed|authenticat/i.test(line)) return 'auth';
  if (/malformed|\blint\b/i.test(line)) return 'lint';
  return 'unknown';
}

// The children a start of the epic triaged in full, in its state's triage/kept.json ({KEY: {base, at}}),
// whose records a later start of the same epic reuses. Only a triage.sh run that exited 0 is listed, so
// a record it had not finished or had refused is never reused; one triaged on another base, or longer
// ago than KEPT_TRIAGE_MS (its assignee or text may have changed since), is triaged again.
const KEPT = 'kept.json';
export const KEPT_TRIAGE_MS = 6 * 60 * 60 * 1000;

// A start killed before its hand-over (the supervisor's intake timeout) never reaches its own discard,
// so the next intake finds its start mark (batches.mjs markStart) left behind by a pid that has exited.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Settles each named batch whose start was cut off, by whose start it was. An epic's feature batch is
// discarded: it would otherwise read as live and refuse every later epic, and its branch and children
// are the start's to take back. One that names no epic was started by admit --base or transfer --base
// (batches.mjs batchOnBase) and is never discarded, which would remove a ticket already admitted into it
// and could delete a branch the person had before it: it is handed to the supervisor if it holds a
// ticket, and removed, leaving its branch, if it holds none (batches.mjs settleStarted).
// -> [{batch, epic, text}], one per batch found, `epic` true for an epic's.
export function clearAbandoned() {
  let all;
  try { all = listBatches().filter((b) => b.name); } catch { return []; /* outside a repo there are none */ }
  const out = [];
  for (const b of all) {
    const m = startMark(b);
    if (!m || alive(m.pid)) continue;
    let q = null;
    try { q = readQueue(b.queue); } catch { /* unreadable: batch.mjs discard says so, and removes nothing */ }
    // Cut off after the hand-over: the batch is whole, and only the mark is left.
    if (q?.supervised === true) { clearStartMark(b); continue; }
    if (q && !q.epic) {
      const s = settleStarted(b);
      const cut = `batch ${b.name}'s start${q?.base ? ` on ${q.base}` : ''} was cut off (pid ${m.pid})`;
      out.push({ batch: b.name, epic: false, text: s.handed ? `${cut} before it was handed to the supervisor: it holds ${s.handed.join(' ')}, so it is handed to the supervisor now`
        : s.removed ? `${cut} before it took a ticket: it is removed${q?.base ? `, and ${q.base} is left as it was` : ''}`
          : `${cut} before it was handed to the supervisor, and it is not handed over now (${s.why}): queue.mjs --batch ${b.name} set-batch supervised=true hands it over` });
      continue;
    }
    const d = node('batch.mjs', ['discard', b.name, '--keep-triage'], batchEnv(b.name));
    out.push({ batch: b.name, epic: true, text: `feature batch ${b.name}'s start was cut off (pid ${m.pid}) before it was handed to the supervisor: ${d.status === 0 ? 'discarded' : `not discarded (${lastLine(d)})`}` });
  }
  return out;
}

// The feature branch on origin, cut from origin/<default> and pushed under §3 git-push when it is not
// there yet: null, or why not.
function ensureBranch(branch) {
  const git = (args) => execFileSync('git', ['-C', E.repoRoot(), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const def = E.configValue('default-branch') || 'main';
  try {
    if (git(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`])) return null;
    const grant = E.permission('git-push');
    if (grant !== 'yes') return `its feature branch ${branch} is not on origin, and pushing it needs config §3 ${E.permissionKey('git-push')} to be "yes" (it is "${grant}"): push it (git push origin origin/${def}:refs/heads/${branch}) and admit it again`;
    git(['fetch', '-q', 'origin', def]);
    git(['push', '-q', 'origin', `origin/${def}:refs/heads/${branch}`]);
    return null;
  } catch (e) {
    // git's own last line, after any pre-push hook's lines: the hook says why it refused, git does not.
    const err = String(e.stderr || e.message).trim().split('\n');
    const said = [...err.filter((l) => l.startsWith('pre-push: ')), err.pop()];
    return `its feature branch ${branch} could not be read or pushed (${[...new Set(said)].join(' ')})`;
  }
}

// Why no child PR into `base` could ever go green, or null (gate.mjs admissionRefusal). batch.mjs start
// asked it with no child branch; this asks again with them, for a push trigger filtered by branch.
function untriggeredOn(base, branches) {
  let required = [];
  try { required = [].concat(E.configValues('required-checks') ?? []).filter((c) => c && !E.isNone(c)); } catch { return null; }
  return admissionRefusal(base, { required, branches, defaultBranch: E.configValue('default-branch') || 'main', repo: E.ghRepo(), cache: workflowsCache(E.cacheDir) });
}

// ---- what a drafted spine files as ---------------------------------------------------------------
// A draft is its summary, then `Name: value` header lines, then the ticket's body. The headers say how
// it is filed (its type, its required fields, what it blocks), so none of them reaches the description.

// The names that are always headers, whatever the repo's fields. Any other `Name: text` line is the body's.
const FILING_KEY = /^(summary|title|type|issue type|parent|assignee|impact|repository|blocks|size|labels|(\w+ )?priority)$/;
const SUMMARY_KEY = /^(summary|title)$/;
const LABELLED = /^\*{0,2}[A-Za-z0-9][^:]*:/;
const CONTEXT_LINE = /^[*_]{0,2}context[*_]{0,2}\s*:/i;
// The ticket template's opening lines: the body's in any repo, and never a summary.
const TEMPLATE_OPENING = /^[*_]{0,2}(blocked by|context)[*_]{0,2}\s*:/i;
const NO_VALUE = /^(|none|n\/a|tbd|todo|unknown|[-—–?]+|<.*>)$/i;
const ISSUE_KEY = /\b[A-Z][A-Z0-9_]*-\d+\b/g;

// `line` as a header whose name `known` accepts: {key, value}, or null. A field's name may hold a colon.
function headerOf(line, known) {
  for (let i = line.indexOf(':'); i >= 0; i = line.indexOf(':', i + 1)) {
    const key = line.slice(0, i).replace(/\*/g, '').trim().toLowerCase();
    if (known(key)) return { key, value: line.slice(i + 1).replace(/\*/g, '').trim() };
  }
  return null;
}

// A draft's parts: {summary, type, headers: [{key, value}], blocks: [KEY], body, lines, headerLines}. `keys`
// are the lower-case names of the fields this spine carries, headers as well as the filing ones. With no
// `size` among them a `Size:` line belongs to the body, as its first line, where triage reads it. `lines`
// is the trimmed draft's lines, and `headerLines` [{line, key, value}] the ones taken as headers, by index.
export function parseDraft(draft, { keys = [] } = {}) {
  const lines = String(draft).trim().split('\n');
  const sizeField = keys.includes('size');
  const known = (k) => FILING_KEY.test(k) || keys.includes(k);
  const headers = [];
  const headerLines = [];
  const taken = new Set();
  let sizeLine = null;
  // Reads headers from line `from`, past any other labelled line, up to the first line of prose: where it stopped.
  const walk = (from) => {
    let i = from;
    for (; i < lines.length; i++) {
      const l = lines[i].trim();
      if (!l) continue;
      const h = headerOf(l, known);
      if (h) {
        taken.add(i);
        headerLines.push({ line: i, ...h });
        if (h.key === 'size' && !sizeField) sizeLine = l; else headers.push(h);
      } else if (CONTEXT_LINE.test(l) || !LABELLED.test(l)) break;
    }
    return i;
  };
  const next = walk(0);
  let summary = headers.find((h) => SUMMARY_KEY.test(h.key))?.value;
  if (summary == null) {
    // The first line no header took. A `##` after headers is the body's first section, so the draft has no summary.
    const at = lines.findIndex((l, i) => l.trim() && !taken.has(i) && !TEMPLATE_OPENING.test(l.trim()));
    summary = at < 0 || (at > 0 && /^##/.test(lines[at].trim())) ? '' : lines[at];
    if (summary) {
      taken.add(at);
      if (at >= next) walk(at + 1);
    }
  }
  const clean = String(summary).trim().replace(/^#+\s*/, '').replace(/^(summary|title)\s*:\s*/i, '').replace(/\*\*/g, '').trim();
  const type = headers.find((h) => h.key === 'type' || h.key === 'issue type')?.value;
  return {
    summary: clean,
    type: type || 'Story',
    headers,
    blocks: [...new Set(headers.filter((h) => h.key === 'blocks').flatMap((h) => h.value.match(ISSUE_KEY) ?? []))],
    body: [...(sizeLine ? [sizeLine] : []), ...lines.filter((_, i) => !taken.has(i))].join('\n').trim(),
    lines,
    headerLines,
  };
}

// The §4 Size field's id, or null.
const sizeFieldId = () => E.jiraSizeFieldId();

// The fields a spine of `type` (of any type, with none named) is filed with: its §4 Required fields and the
// §4 Size field, which create's lint asks of every ticket.
const spineFields = (type) => [...new Set([...E.requiredFields(type).need, sizeFieldId()].filter(Boolean))];

// Jira's names for fields and the values it allows on `type`, or on any type with none named:
// {names: {id: name}, allowed: {id: [value]}, why}. `why` says the names could not be read. The allowed
// values are only ever a help to whoever is asked.
function fieldCatalog(type, env) {
  const names = {};
  const allowed = {};
  const f = run('desk-jira', ['fields'], env);
  if (f.status === 0) for (const l of String(f.stdout).split('\n')) { const [id, name] = l.split('\t'); if (id && name) names[id] = name; }
  const m = run('desk-jira', ['meta', ...(type ? [type] : [])], env);
  if (m.status === 0) {
    for (const l of String(m.stdout).split('\n')) {
      const a = /^\s*(\S+) \((.+)\) allows: (.*)$/.exec(l);
      if (a) { names[a[1]] ??= a[2]; allowed[a[1]] = a[3].split(', ').filter(Boolean); }
    }
  }
  return { names, allowed, why: f.status === 0 ? null : lastLine(f) };
}

// Whether the §4 row naming a field holds `id`.
const rowNames = (row, id) => { try { return String(E.configValue(row) ?? '').split(/[,\s]+/).includes(id); } catch { return false; } };

// How `id` is written in a draft: each header key that names it.
function fieldKeys(id, catalog) {
  return [id, catalog.names[id], rowNames('jira-size-field', id) && 'size', rowNames('jira-priority', id) && 'priority']
    .filter(Boolean).map((k) => k.toLowerCase());
}

// §4 Priorities only you set, lower-cased: none for a `none` row or one that cannot be read, as desk-jira
// reads it.
const userOnly = () => { try { return E.userOnlyPriorities(); } catch { return []; } };

// The field desk-jira guards with that row: §4 Priority's custom field, else Jira's own priority.
const priorityField = () => {
  if (process.env.JIRA_PRIORITY_FIELD) return process.env.JIRA_PRIORITY_FIELD;
  try { return priorityOf(E.configValues('jira-priority')).field; } catch { return 'priority'; }
};

// Whether `text` holds `word` as a whole word, in any case.
const holdsWord = (text, word) => new RegExp(`(^|[^\\w-])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(String(text ?? ''));

// Whether the person's `edit` explicitly asks to set the priority to `value`, a §4 Priorities only you
// set value, so that it is their approval of it. Nothing approves by default: only an imperative that
// asks, in one clause on its own, to set the field to the value does. A wording this does not take only
// means the value is taken out and the person is asked for it again, while one it wrongly took would
// file a priority only they set that they never gave. So the edit must:
// - hold a clause (split at sentence ends, commas, "then" and "and") that is, whole, a setting verb
//   on the priority field, the spine or "it", with the value: "set the priority to P0", "change Launch
//   Priority to P0", "make it P0", "use P0 for the priority", optionally followed by where ("… on the
//   spine"). A mention or a description of the value ("P0", "Launch Priority: P0", "its Launch
//   Priority is P0") asks for nothing, and neither does "start the epic";
// - be otherwise made only of clauses that start the batch ("then start the batch");
// - and hold no negation, reversal or doubt word anywhere ("do not", "cancel the change to P0", "undo",
//   "revert", "P0?", "if"), name no other of the field's `values` ("P1 or P0"), and have those `values`
//   known (Jira's list, else §4 Priority's names): with none, another value the edit names cannot be
//   seen, so nothing is approved.
const NEGATION = /\b(?:not|no|never|none|nor|neither|nothing|nobody|nowhere|without|except|excluding|avoid|instead|rather|but|cannot|can't|won't|don't|doesn't|didn't|isn't|aren't|shouldn't|mustn't|undo|undone|revert|reverted|reverse|reversed|cancel|cancelled|canceled|roll|rollback|retract|withdraw|scrap|discard|drop|remove|delete|clear|back|off|lower|demote|ignore|skip|forget|old|previous|former|current|was|were|had|wrong|mistake|mistaken|oops|actually|wait)\b|n't\b|n['’]t\b/i;
const DOUBT = /\?|\b(?:if|once|when|whenever|unless|until|after|before|should|could|would|might|may|maybe|perhaps|whether|later|suggest\w*|consider\w*|propos\w*)\b/i;
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LEAD = /^(?:(?:edit|ok|okay|yes|please|then|and|so)\b[:,]?\s*)+/i;
// Never "its": "set its priority to P0" may mean the parent epic's.
const DET = '(?:(?:the|this)\\s+)?';
// Only the spine (or its draft) is the target: "the epic's priority is P0" reports the parent's.
const PLACE = '(?:spine|draft)';
const FOLLOW = /^(?:start|run|launch|begin|kick off|go)(?:\s+(?:the|this|it))?(?:\s+(?:batch|plan|work))?(?:\s+now)?$/i;
// `field` is the priority field's name ("Launch Priority"); the field slot is that name or "priority",
// never another field's name ("Release Priority") or a free word ("rejected priority: P0").
export const asksFor = (edit, value, values = [], field = '') => {
  const text = String(edit ?? '').trim();
  const v = String(value ?? '').trim();
  if (!v || !values.length) return false;
  if (NEGATION.test(text) || DOUBT.test(text)) return false;
  if (values.some((o) => o.toLowerCase() !== v.toLowerCase() && holdsWord(text, o))) return false;
  const name = String(field ?? '').trim().split(/\s+/).filter(Boolean).map(escapeRe).join('\\s+');
  const FIELD = `(?:${name ? `${name}|` : ''}priority)`;
  const OBJ = `(?:it|this|${DET}${PLACE}(?:['’]s)?(?:\\s+${FIELD})?|${DET}${FIELD})`;
  const WHERE = `(?:\\s+(?:on|for|in)\\s+${DET}${PLACE})?`;
  const q = `["'“‘]?${escapeRe(v)}["'”’]?`;
  // Imperatives only: a verb that sets, its object, and the value. No form is a bare value or a description.
  const assign = new RegExp(`^(?:(?:set|change|move|raise|bump|update)\\s+${OBJ}\\s+(?:to|as|at)\\s+${q}|(?:make|mark)\\s+${OBJ}\\s+(?:as\\s+)?${q}|use\\s+${q}\\s+(?:for|as)\\s+${DET}(?:${PLACE}(?:['’]s)?\\s+)?${FIELD})${WHERE}$`, 'i');
  const clauses = text.split(/[.;!\n,]+|\s+(?=(?:then|and)\b)/i).map((c) => c.trim().replace(LEAD, '').trim()).filter(Boolean);
  return clauses.some((c) => assign.test(c)) && clauses.every((c) => assign.test(c) || FOLLOW.test(c));
};

// One required field, for a person or a drafter to read. The drafter is never offered a value of §4
// Priorities only you set; the person's own edit may give one (`withUserOnly`), as their answer is
// that row's approval.
function fieldLine(id, catalog, { withUserOnly = false } = {}) {
  const name = catalog.names[id];
  let values = catalog.allowed[id] ?? [];
  if (!withUserOnly && id === priorityField()) {
    const top = userOnly();
    values = values.filter((v) => !top.includes(v.toLowerCase()));
  }
  return `${name ? `${name} (${id})` : id}${values.length ? `, one of ${values.join(', ')}` : ''}`;
}

// The §4 Priorities only you set value `spine` (readSpine) carries, as written, or null.
const topValue = (spine) => {
  const v = spine.fields.map((f) => f.split('=')).find(([id]) => id === priorityField())?.slice(1).join('=').trim();
  return v && userOnly().includes(v.toLowerCase()) ? v : null;
};

// What filing `draft` sends, and what it lacks: its parts, plus {fields: [`id=value`], missing: [line]}.
// Reads Jira only where the repo has fields to carry. The draft's type decides which it needs, and a field
// line can come before its Type line, so every type's names are known to the one parse.
function readSpine(draft, env) {
  const any = spineFields();
  if (!any.length) return { ...parseDraft(draft), fields: [], missing: [], invalid: [], unread: null };
  const catalog = fieldCatalog(null, env);
  const keys = any.flatMap((id) => fieldKeys(id, catalog));
  const parsed = parseDraft(draft, { keys });
  const fields = [];
  const absent = [];
  const invalid = [];
  let forType = null;
  const typeCatalog = () => (forType ??= fieldCatalog(parsed.type, env));
  // A placeholder such as `None` is a value where Jira offers it as one.
  const offered = (id, v) => (typeCatalog().allowed[id] ?? []).some((a) => a.toLowerCase() === v.toLowerCase());
  for (const id of spineFields(parsed.type)) {
    const named = fieldKeys(id, catalog);
    const value = parsed.headers.find((h) => named.includes(h.key) && h.value && (!NO_VALUE.test(h.value) || offered(id, h.value)))?.value;
    if (value) fields.push(`${id}=${value}`);
    else absent.push(id);
    const allowed = value ? typeCatalog().allowed[id] ?? [] : [];
    if (allowed.length && !offered(id, value)) invalid.push(`${typeCatalog().names[id] ?? catalog.names[id] ?? id} has no value ${value}: it accepts ${allowed.join(', ')}`);
  }
  // Asked of the person, who may give a value only they set.
  return { ...parsed, fields, missing: absent.map((id) => fieldLine(id, typeCatalog(), { withUserOnly: true })), invalid, unread: catalog.why };
}

// `draft` without a header giving a §4 Priorities only you set value, so the person is asked for it: the
// drafter may not choose one, nor an editor the person's edit did not ask to. Only a line the draft's
// header walk took is dropped (parseDraft, read as readSpine reads it), never a body line that reads alike.
function withoutTop(draft, env) {
  const top = userOnly();
  const any = spineFields();
  if (!top.length || !any.includes(priorityField())) return draft;
  const catalog = fieldCatalog(null, env);
  const named = fieldKeys(priorityField(), catalog);
  const p = parseDraft(draft, { keys: any.flatMap((id) => fieldKeys(id, catalog)) });
  const drop = new Set(p.headerLines.filter((h) => named.includes(h.key) && top.includes(h.value.toLowerCase())).map((h) => h.line));
  return drop.size ? p.lines.filter((_, i) => !drop.has(i)).join('\n') : draft;
}

// What the person is asked when a spine lacks a field it must carry.
const missingText = (spine) => `its spine has no value for ${spine.missing.join('; ')} (config §4 Required fields${sizeFieldId() ? ' and Size field' : ''}${spine.unread ? `, and Jira's field names could not be read: ${spine.unread}` : ''}): answer with an edit naming each`;

// The drafter's or editor's section on the fields the spine must carry, opening with `lead`; empty where
// it must carry none.
const DRAFT_FIELDS = 'Write each as its own `Name: value` header line, by the name or id given here. Where the epic has a value for a field the spine shares, such as a priority, use it. Leave out any you cannot work out: the person is asked for it. Do not guess.';
const EDIT_FIELDS = 'A field the edit gives a value for goes in the draft as its own `Name: value` header line, by the name or id given here. Where a field lists its values, a value not among them is one the field does not have: apply none of the edit, and say so naming the values listed.';
function fieldsSection(lead, env, opts) {
  const need = spineFields('Story');
  const all = [...new Set([...need, ...spineFields('Task')])];
  if (!all.length) return [];
  const catalog = fieldCatalog(need.length ? 'Story' : 'Task', env);
  return [
    '## The fields the spine must carry',
    '',
    lead,
    '',
    ...all.map((id) => `- ${fieldLine(id, catalog, opts)}`),
    '',
  ];
}

// The drafter's prompt: the epic, its numbered criteria and each child, and the feature.json shape.
export function draftPrompt({ epic, epicText, criteria, children, fields = [] }) {
  return [
    `${EPIC_DRAFT_OPENING}${epic}, headless: nobody is reading, and you cannot ask anything. The person approves your draft afterwards, so draft what you would recommend.`,
    '',
    'Draft two things:',
    '- the spine: one dedicated ticket, as it would be filed in the desk ticket template, that lands one strict expected-fail acceptance spec per criterion id below, each titled with its id, plus the shared contracts the children need. Nothing is filed yet. Its first line is the summary, then any header lines, then the body. The headers set how it is filed and do not reach its description: `Type: <Story or Task>` (a Story when left out) and `Blocks: <KEY>, <KEY>` for the tickets it must land before.',
    '- the owner table: for each criterion id, the one child whose PR makes its spec pass. Where several children contribute, the owner is the one that completes it, and the rest are its contributors. A criterion that cannot be written as a test goes under untestable, with why.',
    'Use only the criterion ids and child keys given below.',
    '',
    `## The epic ${epic}`,
    '',
    cut(String(epicText ?? '').trim(), TEXT_MAX) || '(its text could not be read)',
    '',
    '## Its numbered criteria',
    '',
    ...(criteria ?? []).map((c) => `- ${c.id}: ${c.text}`),
    '',
    '## Its children',
    '',
    ...children.map((c) => `- ${c.key}: ${c.summary ?? '(no summary)'}${c.files?.length ? ` (files: ${c.files.join(', ')})` : ''}`),
    '',
    ...fields,
    '## Your answer',
    '',
    `End your reply with one line, at the start of a line: \`${RESULT_MARK} {"draft": "<the spine ticket>", "owners": {"<id>": "<KEY>"}, "contributors": {"<id>": ["<KEY>"]}, "untestable": {"<id>": {"why": "<why>"}}}\`.`,
  ].join('\n');
}

// A spine and owner table as a headless session gave it: {draft, owners, contributors, untestable}, or
// null when it has no draft or no owner table.
const planShape = (p) => (typeof p?.draft !== 'string' || !p.draft.trim() || typeof p.owners !== 'object' || !p.owners ? null
  : { draft: p.draft, owners: p.owners, contributors: p.contributors ?? {}, untestable: p.untestable ?? {} });

// The drafter's plan from its JSON output: {draft, owners, contributors, untestable} or {why}.
export function readDraft(text) {
  const { cost, error, payload: p } = markedResult(text, RESULT_MARK);
  if (error) return { why: `the drafter's answer has ${error}` };
  const s = planShape(p);
  return s ? { ...s, cost } : { why: 'the drafter gave no spine draft or owner table' };
}

// One headless session with no tools, answering `prompt`: the spawn result. It runs on the login new
// work starts on (call-login.mjs), at its limit too. A subscription no login here is signed in to runs
// none: `refused` is the failed result the caller reports, and nothing falls back to the caller's login.
const headlessArgs = (prompt) => ['-p', outsideText(prompt), '--output-format', 'json', '--setting-sources', '', '--strict-mcp-config',
  '--permission-mode', 'dontAsk', '--tools', '', '--max-budget-usd', String(DRAFT_BUDGET_USD)];
const headlessCall = (env) => {
  const c = callLogin({ env, fixed: true });
  return c.refuse ? { env: null, refused: { status: 1, stdout: '', stderr: `not run: ${c.refuse}` } } : { env: c.env, refused: null };
};
export const headlessEnv = (env) => headlessCall(env).env;
const headless = (claude, prompt, env) => {
  const c = headlessCall(env);
  if (c.refused) return c.refused;
  const call = fixedClaude(headlessArgs(prompt), c.env);
  return run(claude, call.args, call.env, { timeout: DRAFT_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
};

// One headless session drafts the plan: {plan} or {why}, with `called` 1 when the model was called, else 0.
async function draft({ epic, state, children, env, claude }) {
  const epicText = run('desk-jira', ['get', epic], env);
  const expansion = readJson(join(state, 'expansion.json'), {});
  const prompt = draftPrompt({ epic, epicText: epicText.status === 0 ? epicText.stdout : '', criteria: expansion.criteria, children, fields: fieldsSection(DRAFT_FIELDS, env) });
  writeFileSync(join(state, 'plan-draft.prompt.md'), prompt);
  const c = headlessCall(env);
  const called = c.refused ? 0 : 1;
  const call = c.refused ? null : fixedClaude(headlessArgs(prompt), c.env);
  const r = c.refused ?? await runLater(claude, call.args, call.env, { timeout: DRAFT_TIMEOUT_MS });
  if (r.error || r.status !== 0) return { why: `the plan drafter failed (${lastLine(r)})`, called };
  const p = readDraft(r.stdout);
  return p.why ? { ...p, called } : { plan: { epic, spine: null, draft: withoutTop(p.draft, env), owners: p.owners, contributors: p.contributors, untestable: p.untestable }, cost: p.cost, called };
}

// plan-batch's verdict on the children, in the batch: {message, needs_person} or {why}.
function planOf(children, env) {
  const r = node('plan-batch.mjs', ['--json', ...children], env);
  try { const v = JSON.parse(r.stdout); return v.status === 'error' ? { why: `plan-batch refused: ${v.message}` } : v; }
  catch { return { why: `plan-batch failed (${lastLine(r)})` }; }
}
// Whether plan-batch wants a feature plan for the epic, and the questions it puts on the epic itself
// (an owner table it cannot use).
const wantsSpine = (v, epic) => (v.needs_person ?? []).some((n) => n.ticket === epic && n.why === 'feature_plan');
const epicQuestions = (v, epic) => (v.needs_person ?? []).filter((n) => n.ticket === epic && n.why === 'question').map((n) => n.detail);
// The children plan-batch asks to assign to the person (§3 jira-assign-self, or gh-issue-edit, at `ask`):
// the person's start is that answer (startPlan seeds with --assign yes), so the plan says so
// once, in a line for the plan file, or ''.
export function assignNote(v, epic) {
  const keys = [...new Set((v.needs_person ?? []).filter((n) => n.ticket !== epic && n.why === 'question' && String(n.detail).includes('--assign yes')).map((n) => n.ticket))];
  return keys.length ? `\nStarting it assigns ${keys.join(', ')} to you, as no one has ${keys.length === 1 ? 'it' : 'them'}: your start is the answer to the assign question above.\n` : '';
}

// queue.mjs in the batch `env` names: -> (args) => null, or why it refused.
const queueIn = (env) => (args) => { const r = node('queue.mjs', args, env); return r.status === 0 ? null : lastLine(r); };

// The plan the person reads before answering, in the batch's state folder.
export const planFile = (state) => join(state, 'plan.md');

// The park the epic waits on in its batch: the person reads the plan and answers it in needs-you.
export const planQuestion = (epic, n, path, feature, ask = null) => `${FEATURE_PLAN_PREFIX}: ${feature ? 'the spine and owner table' : 'the plan'} for ${epic} ${feature ? 'are' : 'is'} drafted, with ${n} ${n === 1 ? 'child' : 'children'} held behind it${ask ? `, but ${ask}` : ''}: read ${path}, then ${ask ? 'edit or discard it' : 'start, edit or discard it'}`;

// Starts epic `key`'s feature batch, triaged rec `rec` (its `branch` is the feature branch), and leaves
// its plan for the person. -> {batch, children, lines} or {why}; a `why` has left no batch behind, and
// carries `limited`, the child's triage.sh run, when that triage stopped at a usage limit (exit 3).
// `say` is called with each of `lines` as it happens, and as each child's triage starts and ends.
// Either carries `model_calls`, the model calls it made (each child's triage, the plan draft), 0 or unset
// when it made none.
// A child whose triage fails is run once more after TRIAGE_RETRY_MS, and a second failure is refused
// naming its triageErrorClass.
export async function startEpic(key, rec, { by = 'hand', claude = 'claude', say = () => {} } = {}) {
  const branch = rec?.branch;
  if (!branch) return { why: `its triage record names no branch for the feature batch: run /desk-autopilot ${key}` };
  const noBranch = ensureBranch(branch);
  if (noBranch) return { why: noBranch };
  const env = batchEnv(key);
  const state = env.DESK_AUTOPILOT_STATE;
  const st = node('batch.mjs', ['start', key, branch], env);
  if (st.status !== 0) return { why: lastLine(st).replace(/^batch: /, '') };
  markStart({ state });
  const lines = [];
  const tell = (line) => { lines.push(line); say(line); };
  tell(`started feature batch ${key} on ${branch}, beside the standing batch`);
  // Every model call this start makes (each child's triage, the plan draft): `model_calls` on what it returns.
  let calls = 0;
  // The children's triage records outlive the discard, so admitting the epic again triages only the rest.
  const discard = (why) => {
    const d = node('batch.mjs', ['discard', key, '--keep-triage'], env);
    return { why: `${why}; batch ${key} ${d.status === 0 ? 'discarded' : `not discarded (${lastLine(d)})`}`, model_calls: calls };
  };

  const ex = node('expand-parent.mjs', [key], env);
  if (ex.status === 3) return discard(`nothing is open under ${key}`);
  if (ex.status !== 0) return discard(`expand-parent failed (${lastLine(ex)})`);
  const children = ex.stdout.split('\n').map((s) => s.trim()).filter((s) => E.SAFE_ID.test(s));
  if (!children.length) return discard(`expand-parent named no children of ${key}`);

  const recs = {};
  const keptPath = join(state, 'triage', KEPT);
  const keptList = readJson(keptPath, {});
  for (const c of children) {
    const recPath = join(state, 'triage', `${c}.json`);
    const k = keptList[c];
    const kept = k?.base === branch && Date.now() - Date.parse(k.at) < KEPT_TRIAGE_MS ? readJson(recPath, null) : null;
    if (kept) {
      say(`triage: kept ${c}'s record from an earlier start of batch ${key}`);
      recs[c] = kept;
      continue;
    }
    // Unlisted before triage.sh replaces the record, so a run that then fails leaves nothing listed.
    if (k) { delete keptList[c]; writeJsonAtomic(keptPath, keptList); }
    let t, r;
    for (let tries = 1; ; tries += 1) {
      const began = Date.now();
      say(`triage: started ${c} in batch ${key}`);
      // eslint-disable-next-line no-await-in-loop
      t = await triageRun(c, env);
      r = t.status === 0 ? readJson(recPath, null) : null;
      calls += modelCallsOf(r, callsLeft(state, c)) ?? 0;
      say(triageDone(c, r, Date.now() - began));
      // A usage limit does not lift in a minute, so it is never retried.
      if (r || t.status === 3 || tries > 1) break;
      say(`triage: ${c} failed (${triageErrorClass(t)}), so it is tried once more in ${elapsed(TRIAGE_RETRY_MS)}`);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((res) => { setTimeout(res, TRIAGE_RETRY_MS); });
    }
    if (!r) {
      if (t.status === 3) return { ...discard(`child ${c} could not be triaged (${lastLine(t)})`), limited: t };
      return discard(`child ${c} could not be triaged, twice (${triageErrorClass(t)}: ${t.status === 0 ? 'triage wrote no record' : lastLine(t)})`);
    }
    keptList[c] = { base: branch, at: new Date().toISOString() };
    writeJsonAtomic(keptPath, keptList);
    recs[c] = r;
  }
  const never = untriggeredOn(branch, children.map((c) => recs[c].branch ?? null));
  if (never) return discard(never);

  let v = planOf(children, env);
  if (v.why) return discard(v.why);
  const wantsPlan = wantsSpine(v, key);
  let ask = null;
  if (wantsPlan) {
    const d = await draft({ epic: key, state, env, claude, children: children.map((c) => ({ key: c, summary: recs[c].summary, files: recs[c].files_in_scope })) });
    calls += d.called ?? 0;
    if (d.why) return discard(d.why);
    writeFileSync(join(state, 'feature.json'), `${JSON.stringify(d.plan, null, 2)}\n`);
    tell(`drafted ${key}'s spine and owner table headless${d.cost != null ? ` ($${d.cost.toFixed(2)})` : ''}`);
    v = planOf(children, env);
    if (v.why) return discard(v.why);
    const spine = readSpine(d.plan.draft, env);
    if (spine.missing.length) ask = missingText(spine);
  }

  const planPath = planFile(state);
  mkdirSync(state, { recursive: true });
  writeFileSync(planPath, `# The plan for ${key}\n\n${[].concat(v.message ?? []).join('\n')}\n${assignNote(v, key)}${ask ? `\nBefore it can start, ${ask}.\n` : ''}`);
  const q = queueIn(env);
  // A child parked for its own reason (a lane C or D park, a size) keeps that park, its hold beside it.
  const admit = (c) => q(['admit', c, '--by', by, '--hold', key]);
  const why = q(['add', key, 'Epic', EPIC_LANE])
    ?? q(['park', key, planQuestion(key, children.length, planPath, wantsPlan, ask)])
    ?? children.reduce((w, c) => w ?? admit(c), null)
    ?? q(['set-batch', 'supervised=true']);
  if (why) return discard(`its batch could not be written (${why})`);
  clearStartMark({ state });
  tell(`${key}'s ${children.length} ${children.length === 1 ? 'child is' : 'children are'} held behind it, and its plan waits for you in /desk-needs-you; the batch is handed to the supervisor`);
  return { batch: key, children, lines, model_calls: calls };
}

// ---- the person's answer to the plan -------------------------------------------------------------
// The supervisor reads it on each tick, before the batch's pass. A start files the spine (feature
// mode) and seeds the batch as the /desk-autopilot epic flow's Stage 3 does; an edit is applied as it
// stands and the batch starts, with no second round, unless it cannot be applied cleanly, which asks
// again naming why; a discard removes the batch (batch.mjs discard), which releases the children.

export const EDIT_MARK = 'PLAN_EDIT:';
const START_WORDS = /^(start|start it|approve|approved|yes|go|ok|okay)[.!]?$/i;
const DISCARD_WORDS = /^(discard|discard it|reject|rejected|no)[.!]?$/i;
// "discard" or "reject" and then a reason: "discard: moved to standing".
const DISCARD_WITH = /^(?:discard(?: it)?|reject(?:ed)?)\b[\s:;,.!()–—-]*([\s\S]*)$/i;
// The reason given with a discard, or null: a reason naming one of the batch's `children` is an edit
// dropping that child ("discard DS-12"), not a discard of the whole plan.
export const discardReason = (text, children = []) => {
  const m = DISCARD_WITH.exec(String(text ?? '').trim());
  const why = m?.[1].trim();
  return why && !children.some((c) => holdsWord(why, c)) ? why : null;
};
// What an answer asks for: 'start', 'discard', or 'edit' (anything else).
export const answerKind = (text, children = []) => {
  const s = String(text ?? '').trim();
  return START_WORDS.test(s) ? 'start' : DISCARD_WORDS.test(s) || discardReason(s, children) ? 'discard' : 'edit';
};

// The park asked again when an answer could not be carried out: the needs-you plan item, naming why.
export const replanQuestion = (epic, why, path) => `${FEATURE_PLAN_PREFIX}: the plan for ${epic} was not started, because ${why}: read ${path}, then start, edit or discard it`;

// The editor's prompt: the plan as it stands, the children, and the person's edit, verbatim.
export function editPrompt({ epic, edit, planText, plan, children, fields = [] }) {
  return [
    `${EPIC_EDIT_OPENING}${epic}, headless: nobody is reading, and you cannot ask anything.`,
    'Apply the edit exactly as it stands and change nothing else. If any part of it cannot be applied to this plan as it is written (it names a criterion or a child the plan does not have, contradicts itself, or asks for something the plan does not hold), apply none of it and say which part, and why.',
    '',
    '## The plan as the person read it',
    '',
    cut(String(planText ?? '').trim(), TEXT_MAX) || '(the plan file could not be read)',
    '',
    '## The spine and owner table (feature.json)',
    '',
    plan ? JSON.stringify({ draft: plan.draft, owners: plan.owners ?? {}, contributors: plan.contributors ?? {}, untestable: plan.untestable ?? {} }, null, 2)
      : '(none: this batch runs as an ordinary epic batch, so the only edit the plan holds is which children it builds)',
    '',
    '## Its children',
    '',
    ...children.map((c) => `- ${c}`),
    '',
    ...fields,
    '## The edit',
    '',
    cut(String(edit).trim(), TEXT_MAX),
    '',
    '## Your answer',
    '',
    `End your reply with one line, at the start of a line: \`${EDIT_MARK} {"plan": ${plan ? '{"draft": "<the spine ticket>", "owners": {"<id>": "<KEY>"}, "contributors": {"<id>": ["<KEY>"]}, "untestable": {"<id>": {"why": "<why>"}}}' : 'null'}, "drop": ["<KEY of a child the batch no longer builds>"]}\`, or, when the edit cannot be applied, \`${EDIT_MARK} {"cannot": "<the part that cannot be applied, and why>"}\`.`,
  ].join('\n');
}

// The editor's answer: {plan, drop}, {cannot} for an edit it could not apply, or {why} when it failed.
export function readEdit(text, { children, plan }) {
  const { error, payload: p } = markedResult(text, EDIT_MARK);
  if (error) return { why: `the plan editor's answer has ${error}` };
  if (typeof p?.cannot === 'string' && p.cannot.trim()) return { cannot: p.cannot.trim() };
  const drop = Array.isArray(p?.drop) ? p.drop.map(String) : [];
  const stray = drop.filter((k) => !children.includes(k));
  if (stray.length) return { cannot: `it drops ${stray.join(', ')}, which ${stray.length === 1 ? 'is not a child' : 'are not children'} of this batch` };
  if (!plan) return p?.plan ? { cannot: 'this batch has no spine or owner table to change' } : { plan: null, drop };
  const s = planShape(p?.plan);
  if (!s) return { why: 'the plan editor gave no spine draft or owner table' };
  // A spine already filed is in Jira: its draft here is no longer what the batch builds from.
  if (plan.spine && s.draft.trim() !== String(plan.draft).trim()) return { cannot: `it changes the spine, which is already filed as ${plan.spine}: edit ${plan.spine} in Jira, then answer start` };
  return { plan: { ...plan, ...s }, drop };
}

// Why the spine's Blocks links may not be written, or null (§3 jira-edit covers `desk-jira link`).
function linkRefusal(blocks) {
  if (!blocks.length) return null;
  const grant = E.permission('jira-edit');
  return grant === 'yes' ? null : `linking its spine to ${blocks.join(', ')} needs config §3 ${E.permissionKey('jira-edit')} to be "yes" (it is "${grant}")`;
}

// Files the drafted spine under the epic (desk-jira's gate, §3 jira-create): {key} or {why}. Everything
// that can refuse it without Jira is asked first, so a refusal leaves nothing filed.
// `approved` ({value, said}): the §4 Priorities only you set value the person's own edit gave, and
// their words, passed as --approved when the spine carries that value.
function fileSpine({ epic, state, env, draft, approved }) {
  const grant = E.permission('jira-create');
  if (grant !== 'yes') return { why: `filing its spine needs config §3 ${E.permissionKey('jira-create')} to be "yes" (it is "${grant}")` };
  const spine = readSpine(draft, env);
  if (spine.missing.length) return { why: missingText(spine) };
  const given = topValue(spine);
  const yes = given && approved?.value && given.toLowerCase() === String(approved.value).toLowerCase()
    ? ['--approved', `set to ${given} by the person's answer to the plan for ${epic} in /desk-needs-you: ${cut(String(approved.said ?? '').replace(/\s+/g, ' ').trim(), 300)}`] : [];
  if (!spine.summary) return { why: 'its spine draft has no summary line' };
  const noLink = linkRefusal(spine.blocks);
  if (noLink) return { why: noLink };
  // A draft cannot change once its spine is filed, so a Blocks key that cannot be read is caught here.
  for (const other of spine.blocks) {
    const g = run('desk-jira', ['get', other], env);
    if (g.status !== 0) return { why: `its spine draft blocks ${other}, which could not be read (${lastLine(g)})` };
  }
  const file = join(state, 'spine.md');
  writeFileSync(file, `${spine.body || spine.summary}\n`);
  // desk-jira sends a body only from inside the repo, $DESK_STATE or a temp dir.
  const r = run('desk-jira', ['create', spine.type, spine.summary, file, `parent=${epic}`, ...spine.fields, ...yes], { ...env, DESK_STATE: state });
  const key = E.createdJiraKey(r.stdout);
  // A key printed is a spine filed, even where a step after it failed (recording an approval on it):
  // kept, so the next start does not file a second one, and the failure is said.
  // The failure is stderr's last line: stdout ends on what desk-jira read back of the filed spine.
  const failed = String(r.stderr ?? '').trim().split('\n').pop() || lastLine(r);
  if (key) return r.status === 0 ? { key } : { key, note: `its spine ${key} was filed, though desk-jira then failed: ${failed.replace(/^desk-jira: /, '')}` };
  return { why: `filing its spine was refused (${lastLine(r)})` };
}

// Links the filed spine to each ticket its draft's Blocks line names: null, or why not. Run on every
// start: desk-jira link leaves a link already there alone, so one cut short is finished by the next.
function linkSpine({ spine, env, draft }) {
  const { blocks } = readSpine(draft, env);
  const refused = linkRefusal(blocks);
  if (refused) return refused;
  for (const other of blocks) {
    const r = run('desk-jira', ['link', spine, 'Blocks', other], env);
    if (r.status !== 0) return `its spine ${spine} is filed, but its Blocks link to ${other} was refused (${lastLine(r)}): put the links right in Jira, then answer start`;
  }
  return null;
}

// Seeds the batch with `children` (and, in feature mode, the spine, filed first) and takes the epic out
// of it: -> {lines} or {why}. A note fileSpine left on the filed spine (an approval it could not record)
// is kept in feature.json beside the key until it is said, on whichever answer this start gives, as a
// start cut short after filing never files again.
function startPlan(args) {
  const r = seedPlan(args);
  const path = join(args.state, 'feature.json');
  const plan = readJson(path, null);
  const note = plan?.spine_note;
  if (!note) return r;
  const { spine_note: _said, ...rest } = plan;
  writeFileSync(path, `${JSON.stringify(rest, null, 2)}\n`);
  return r.why ? { why: `${r.why}; ${note}` } : { ...r, lines: [r.lines[0], note, ...r.lines.slice(1)] };
}

function seedPlan({ epic, state, env, children }) {
  let v = planOf(children, env);
  if (v.why) return v;
  // Asked before the spine is filed, so a plan that cannot start leaves nothing in Jira.
  const unsettled = (w) => { const qs = epicQuestions(w, epic); return qs.length ? { why: `plan-batch has questions on its owner table: ${qs.join('; ')}` } : null; };
  const early = unsettled(v);
  if (early) return early;
  let spine = null;
  if (wantsSpine(v, epic)) {
    const path = join(state, 'feature.json');
    const plan = readJson(path, null);
    if (!plan?.draft) return { why: `it has no drafted spine in ${path}` };
    spine = plan.spine;
    // Filed once: a start that stops after filing finds its key here next time.
    if (!spine) {
      const f = fileSpine({ epic, state, env, draft: plan.draft, approved: plan.approved });
      if (f.why) return f;
      spine = f.key;
      writeFileSync(path, `${JSON.stringify({ ...plan, spine, ...(f.note ? { spine_note: f.note } : {}) }, null, 2)}\n`);
    }
    const unlinked = linkSpine({ spine, env, draft: plan.draft });
    if (unlinked) return { why: unlinked };
    if (!readJson(join(state, 'triage', `${spine}.json`), null)) {
      const t = run(join(HERE, 'triage.sh'), [spine], env);
      if (t.status !== 0 || !readJson(join(state, 'triage', `${spine}.json`), null)) return { why: `its spine ${spine} could not be triaged (${t.status === 0 ? 'triage wrote no record' : lastLine(t)})` };
    }
    v = planOf([spine, ...children], env);
    if (v.why) return v;
  }
  const late = unsettled(v);
  if (late) return late;
  // The person's start answers plan-batch's one assign question as well: the plan they approved
  // said starting assigns its unassigned children to them (assignNote). At §3 `no` it assigns nothing.
  const seed = node('plan-batch.mjs', ['--json', '--assign', 'yes', ...(spine ? [spine] : []), ...children], { ...env, AUTOPILOT_WRITE_QUEUE: '1' });
  let sv = null;
  try { sv = JSON.parse(seed.stdout); } catch { /* reported below */ }
  if (!sv || sv.status === 'error') return { why: `plan-batch did not seed it (${sv?.message ?? lastLine(seed)})` };
  const q = queueIn(env);
  // A child plan-batch made runnable still carries the epic's hold park, which nothing reads once it is
  // triaged; it is cleared so the queue says what the ticket waits on.
  const after = readQueue(env.DESK_QUEUE);
  const stale = Object.values(after.tickets ?? {}).filter((t) => t.key !== epic && t.state === 'triaged' && t.park);
  // A child the seed took out of this queue while still asking the person about it (one its own repo
  // refused to admit, say) has no park of its own for needs-you or the digest to read, so the epic stays,
  // parked on those asks, rather than leaving the queue with them unread. No worker takes an epic.
  const away = (sv.needs_person ?? []).filter((n) => n.ticket !== epic && children.includes(n.ticket) && !after.tickets?.[n.ticket]);
  const keys = [...new Set(away.map((n) => n.ticket))];
  const ask = keys.length ? `${epic}'s feature batch started without ${keys.join(', ')}, which ${keys.length === 1 ? 'needs' : 'need'} you: ${away.map((n) => n.detail).join('; ')}. Once settled, take ${epic} out of this queue: no worker has work on it` : null;
  const why = stale.reduce((w, t) => w ?? q(['set', t.key, 'park=null']), null) ?? (ask ? q(['park', epic, ask]) : q(['drop', epic]));
  if (why) return { why: `its queue could not be written (${why})` };
  return { lines: [`${epic}'s feature batch started on ${after.base ?? 'its feature branch'}${spine ? `, with its spine ${spine} first` : ''}: ${children.length} ${children.length === 1 ? 'child' : 'children'} seeded by plan-batch`,
    ...(ask ? [`${epic} stays parked for you in /desk-needs-you: ${ask}`] : [])] };
}

// Applies an edit to the plan, then starts the batch: -> {lines} or {why} (asked again).
function editPlan({ epic, state, env, children, edit, claude }) {
  const path = join(state, 'feature.json');
  const before = readJson(path, null);
  const plan = before?.draft ? before : null;
  let planText = '';
  try { planText = readFileSync(planFile(state), 'utf8'); } catch { /* the prompt says so */ }
  const prompt = editPrompt({ epic, edit, planText, plan, children, fields: plan ? fieldsSection(EDIT_FIELDS, env, { withUserOnly: true }) : [] });
  writeFileSync(join(state, 'plan-edit.prompt.md'), prompt);
  const r = headless(claude, prompt, env);
  if (r.error || r.status !== 0) return { why: `your edit was not applied: the plan editor failed (${lastLine(r)})` };
  const e = readEdit(r.stdout, { children, plan });
  if (e.why) return { why: `your edit was not applied: ${e.why}` };
  if (e.cannot) return { why: `your edit could not be applied: ${e.cannot}` };
  const kept = children.filter((c) => !e.drop.includes(c));
  if (!kept.length) return { why: 'your edit could not be applied: it leaves no child to build' };
  if (e.plan) {
    const spine = readSpine(e.plan.draft, env);
    if (spine.invalid.length) return { why: `your edit could not be applied: ${spine.invalid.join('; ')}` };
    // A priority only the person sets is approved by their own edit only when the edit changed the
    // spine's priority to it and explicitly asks to set it (asksFor). One already there keeps an earlier edit's approval of that
    // same value. Any other such value (left by an earlier editor, or by a plan drafted before the
    // drafter lost it: withoutTop) is taken out of the draft, so the person is asked for it, and any
    // other approval is dropped. A mention or description of the value approves nothing, nor does an
    // edit that names it to refuse or undo it, or beside another of the field's values.
    const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
    const top = topValue(spine);
    const old = readSpine(plan.draft, env);
    const had = old.fields.map((f) => f.split('=')).find(([id]) => id === priorityField())?.slice(1).join('=').trim() ?? null;
    // The field's values as Jira lists them, else as §4 Priority names them; with neither, none, and
    // asksFor approves nothing.
    const catalog = top ? fieldCatalog(spine.type, env) : null;
    const listed = catalog?.allowed[priorityField()] ?? [];
    const named = () => { try { return priorityOf(E.configValues('jira-priority')).names; } catch { return []; } };
    const values = listed.length ? listed : top ? named() : [];
    const set = top && !same(top, had) && asksFor(edit, top, values, catalog.names[priorityField()]);
    const keep = top && same(top, had) && same(plan.approved?.value, top);
    if (set) e.plan.approved = { value: top, said: String(edit) };
    else if (!keep) {
      delete e.plan.approved;
      if (top && !plan.spine) e.plan.draft = withoutTop(e.plan.draft, env);
    }
    writeFileSync(path, `${JSON.stringify(e.plan, null, 2)}\n`);
  }
  const v = planOf(kept, env);
  const qs = v.why ? [v.why] : epicQuestions(v, epic);
  if (qs.length) {
    if (e.plan) writeFileSync(path, `${JSON.stringify(before, null, 2)}\n`);
    return { why: `your edit could not be applied cleanly: ${qs.join('; ')}` };
  }
  const q = queueIn(env);
  const dropped = e.drop.reduce((w, c) => w ?? q(['drop', c]), null);
  if (dropped) return { why: `your edit could not be applied: its queue could not be written (${dropped})` };
  writeFileSync(planFile(state), `# The plan for ${epic}\n\n${[].concat(v.message ?? []).join('\n')}\n${assignNote(v, epic)}\nEdited on your answer: ${edit}\n`);
  const s = startPlan({ epic, state, env, children: kept });
  const did = `your edit to ${epic}'s plan was applied${e.drop.length ? `, and ${e.drop.join(', ')} left the batch` : ''}`;
  return s.why ? { why: `${did}, but ${s.why}` } : { lines: [did, ...s.lines] };
}

// Removes the batch on the person's word (`said`: what the discard says, after "discarded"):
// -> {lines, gone} or {why}.
function discardPlan({ name, env, children, said = 'on your answer to its plan' }) {
  const q = queueIn(env);
  const sup = q(['set-batch', 'supervised=false']);
  if (sup) return { why: `discarding it was refused (${sup})` };
  const d = node('batch.mjs', ['discard', name], env);
  if (d.status !== 0) {
    q(['set-batch', 'supervised=true']);
    return { why: `discarding it was refused (${lastLine(d).replace(/^batch: /, '')})` };
  }
  const freed = children.length ? `; ${children.join(', ')} ${children.length === 1 ? 'is' : 'are'} released: no batch holds ${children.length === 1 ? 'it' : 'them'}, and /desk-admit or intake can take ${children.length === 1 ? 'it' : 'each'} again` : '';
  return { gone: true, lines: [...d.stdout.trim().split('\n').filter(Boolean), `discarded ${said}${freed}`] };
}

// The answer waiting on batch `b`'s plan: {q, epic, last}, or null when there is none to act on.
function pendingAnswer(b) {
  let q;
  try { q = readQueue(b.queue); } catch { return null; /* the batch's own tick reports it */ }
  const epic = q.epic ?? b.name;
  const t = q.tickets?.[epic];
  if (q.supervised !== true || !planPark(t)) return null;
  const last = answers(b.state, { ticket: epic, at: t.park.since }).pop();
  // "not now" puts the item off (not-now.mjs): nothing to act on.
  return !last || NOT_NOW.test(last.text) ? null : { q, epic, last };
}

// A batch whose plan waits on the person and whose children have all been moved out (queue.mjs
// transfer, noted on the epic as moved_out) or finished: {q, epic, moved}, or null.
function emptiedPlan(b) {
  let q;
  try { q = readQueue(b.queue); } catch { return null; }
  const epic = q.epic ?? b.name;
  const t = q.tickets?.[epic];
  if (q.supervised !== true || !planPark(t) || !Array.isArray(t.moved_out) || !t.moved_out.length) return null;
  return Object.values(q.tickets).some((o) => o.key !== epic && !ticketFinished(o)) ? null : { q, epic, moved: t.moved_out };
}

// Where the moved children went: "DS-2, DS-3 to the standing batch (on main)".
const movedTo = (moved) => {
  const by = new Map();
  for (const m of moved) {
    const to = `${m.to ?? 'another batch'}${m.base ? ` (on ${m.base})` : ''}`;
    by.set(to, [...(by.get(to) ?? []), m.key]);
  }
  return [...by].map(([to, keys]) => `${keys.join(', ')} to ${to}`).join('; ');
};

// Closes the plan of a batch emptied by transfers: discards it, saying where its children went. Should
// the discard be refused, the plan is asked again naming why, and the note is cleared so the next tick
// does not try again; the person's discard answer then settles it.
function closeEmptied(b, lock) {
  const none = { acted: null, lines: [], gone: false };
  if (!lock.take()) return none;
  try {
    const e = emptiedPlan(b);
    if (!e) return none;
    const env = batchEnv(b.name);
    const where = movedTo(e.moved);
    lock.drop();
    const r = discardPlan({ name: b.name, env, children: [], said: `by itself: every child left its plan (${where})` });
    if (!r.why) return { acted: 'discard', lines: [`${e.epic}: its plan item closed, with no child left to build: ${where}`, ...r.lines], gone: true };
    const q = queueIn(env);
    const p = q(['park', e.epic, replanQuestion(e.epic, `every child was moved out (${where}), but ${r.why}`, planFile(b.state))]) ?? q(['set', e.epic, 'moved_out=null']);
    return { acted: 'asked', gone: false, lines: [`${e.epic}: every child left its plan (${where}), but ${r.why}; ${p ? `and asking again failed (${p})` : 'asked again in /desk-needs-you'}`] };
  } finally { lock.drop(); }
}

// Acts on the person's answer to the plan of feature batch `b` ({name, queue, state}), if one came since
// the epic parked, or closes a plan every child was moved out of: -> {acted: null | 'start' | 'edit' |
// 'discard' | 'asked', lines, gone}. `gone`: the batch's folders are removed, so its lines belong in
// the standing batch's log. `lock` is the batch's run lock: take() -> whether it was taken, drop(). It
// is held from reading the answer to re-parking, so a tick that overlaps this one (an edit runs for
// minutes) does not act on the same answer, and dropped before a discard, which refuses a batch any
// run holds.
export function actOnPlan(b, { claude = 'claude', lock = { take: () => true, drop: () => {} } } = {}) {
  const none = { acted: null, lines: [], gone: false };
  if (!b?.name) return none;
  if (emptiedPlan(b)) return closeEmptied(b, lock);
  if (!pendingAnswer(b) || !lock.take()) return none;
  try {
    // Read again under the lock: a run that held it may have acted on the answer since.
    const a = pendingAnswer(b);
    if (!a) return none;
    const { q, epic, last } = a;
    const env = batchEnv(b.name);
    const children = Object.keys(q.tickets).filter((k) => k !== epic);
    const kind = answerKind(last.text, children);
    const reason = kind === 'discard' ? discardReason(last.text, children) : null;
    if (kind === 'discard') lock.drop();
    const r = kind === 'discard' ? discardPlan({ name: b.name, env, children, ...(reason ? { said: `on your answer to its plan (${reason})` } : {}) })
      : kind === 'start' ? startPlan({ epic, state: b.state, env, children })
        : editPlan({ epic, state: b.state, env, children, edit: last.text, claude });
    if (!r.why) return { acted: kind, lines: r.lines, gone: r.gone === true };
    // Parked again with why: a new needs-you item, and an answer to it is newer than this park.
    const p = queueIn(env)(['park', epic, replanQuestion(epic, r.why, planFile(b.state))]);
    return { acted: 'asked', gone: false, lines: [`${epic}: your answer to its plan was not carried out, because ${r.why}; ${p ? `and asking again failed (${p})` : 'asked again in /desk-needs-you'}`] };
  } finally { lock.drop(); }
}
