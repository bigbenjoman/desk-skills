// What /desk-admit writes into a ticket triage would refuse only for sections desk can write from the
// ticket itself: its own Given/When/Then criteria numbered AC1… where they carry no labels, else
// acceptance criteria triage drafted from its goal and proposal (its `drafted_criteria`), "No UI." where triage found nothing renders, and, with either, "None." under a
// missing Out of scope and the repo's test command under a missing Verification. intake.mjs admit
// writes them (a GitHub issue under config §3 gh-issue-edit, a ticket file always), lints the ticket
// again and admits it on that. A Jira ticket (fillJira) gets "No UI." and its companions the same way,
// and the size triage judged where §4 Size field is set, under §3 jira-edit; criteria only for the unblock
// pass (unblock-backlog.mjs), which asks for them where no question is on a reserved topic. The free-slot
// admit (candidates.mjs) writes a design link borrowed from a sibling ticket the same way (borrowDesign).
import { sections } from './desk-design.mjs';
import * as E from './desk-env.mjs';
import { SIZES } from './desk-q-eta.mjs';
import { writeRefusal } from './jira-field-repairs.mjs';
import {
  CRITERIA,
  designRoot,
  lintTicket,
  unlabelledCriteria,
  withoutLines,
} from './ticket-lint.mjs';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export const DRAFTED_NOTE = 'Drafted by desk from the proposal: reviewed like any other criteria.';
const NO_DESIGN = /^no design link and no "No UI\." line/;

const blocking = (rec, rule, re = null) => (rec.lint ?? []).some((f) => f.severity === 'blocking' && f.rule === rule && (!re || re.test(f.message)));
// Whether /desk-admit may fill lint finding `f` from triage's record for a ticket of `kind` (desk-env
// ticketKind's), so a rule run before triage (triage-rules.mjs) leaves it for the model: a GitHub issue's
// or a ticket file's criteria and design (fillTicket), and a Jira ticket's missing "No UI." line and, where
// §4 Size field (`sizeField`) is set, its unset Size, and with `criteria` its criteria (fillJira).
export function fillable(f, kind, { sizeField = null, criteria = false } = {}) {
  if (['issue', 'work-id', 'slug'].includes(kind)) return f?.rule === 'criteria' || f?.rule === 'design';
  if (kind !== 'tracker') return false;
  if (criteria && f?.rule === 'criteria') return true;
  return (f?.rule === 'design' && NO_DESIGN.test(String(f.message ?? ''))) || (f?.rule === 'size' && !!sizeField);
}
// Triage's drafted criteria: null where it drafted none (the ticket had criteria, or an older record),
// [] where the ticket's text states no testable outcome.
export const draftedCriteria = (rec) => (Array.isArray(rec?.drafted_criteria)
  ? rec.drafted_criteria.map((c) => String(c ?? '').replace(/^\W*(?:AC\d+\W*)?/i, '').trim()).filter(Boolean) : null);
// The Given/When/Then criteria lint found outside a criteria heading with no AC labels, as lint numbered
// them (ticket-lint.mjs), or null.
export const numberedCriteria = (rec) => {
  const f = (rec?.lint ?? []).find((x) => x.severity === 'blocking' && x.rule === 'criteria' && Array.isArray(x.numbered) && x.numbered.length);
  return f ? f.numbered.map((c) => String(c)) : null;
};
// Whether the ticket has no criteria and triage found no testable outcome in its text to draft them from.
export const noTestableOutcome = (rec) => blocking(rec, 'criteria') && !numberedCriteria(rec) && draftedCriteria(rec)?.length === 0;

// The files a ticket triage found renders nothing changes, as its reason says them (`: it changes a, b,
// c and 2 more`), or '' with none: the refusal line (intake.mjs) and the Design section written here.
export function changesClause(rec) {
  const files = (Array.isArray(rec.files_in_scope) ? rec.files_in_scope : []).filter((f) => typeof f === 'string');
  return files.length ? `: it changes ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''}` : '';
}
// The Design section's reason where triage found nothing renders.
export const noUiReason = (rec) => `No UI. Triage found nothing renders${changesClause(rec)}.`;

// The repo's test command, as Verification says it: §4 Unit tests' items, each in backticks; '' unset.
export function testCommand(read = (id) => E.configValues(id)) {
  let v;
  try { v = read('test-cmd'); } catch { return ''; }
  const items = [].concat(v ?? []).map((x) => String(x).trim()).filter((x) => x && !E.isNone(x));
  return items.map((x) => `\`${x}\``).join(' and ');
}

// The sections to write into `text` for triage record `rec`: [{name, body}], empty when the record's
// blocking findings hold neither a missing criteria section triage drafted, nor a missing design on a
// ticket that renders nothing.
// `criteria: false` leaves criteria to the person: only the Design section is drafted.
export function fillSections(rec, text, { test = testCommand(), criteria = true } = {}) {
  const have = new Set(sections(text).filter((s) => s.lines.some((l) => l.text.trim())).map((s) => s.name.toLowerCase()));
  const has = (re) => [...have].some((n) => re.test(n));
  const out = [];
  const drafted = criteria ? draftedCriteria(rec) : null;
  // Where lint refused the ticket for no criteria and its criteria section is still empty, criteria it
  // wrote as Given/When/Then with no AC labels are numbered and moved under that heading, in place of
  // any triage drafted. A ticket with filled criteria is never rewritten for them.
  const own = criteria && blocking(rec, 'criteria') && !has(CRITERIA) ? unlabelledCriteria(text) : [];
  const heading = sections(text).find((s) => CRITERIA.test(s.name))?.name.replace(/:/g, '').trim();
  if (own.length) {
    out.push({ name: heading || 'Acceptance criteria', body: own.map((c, i) => `- AC${i + 1}: ${c.text}`).join('\n'), drop: own.flatMap((c) => c.lines) });
  } else if (blocking(rec, 'criteria') && drafted?.length) {
    out.push({ name: 'Acceptance criteria', body: [`_${DRAFTED_NOTE}_`, ...drafted.map((c, i) => `- AC${i + 1}: ${c}`)].join('\n') });
  }
  if (rec.renders === false && blocking(rec, 'design', NO_DESIGN)) out.push({ name: 'Design', body: noUiReason(rec) });
  if (!out.length) return out;
  if (!has(/^out of scope\b/)) out.push({ name: 'Out of scope', body: 'None.' });
  if (!has(/^verification\b/) && test) out.push({ name: 'Verification', body: `${test}.` });
  return out;
}

// `text` with each section written: under its heading where the ticket has it empty, else appended. A
// section's `drop` lines (source line numbers) are taken out first. `wiki` (a Jira description) reads
// and writes `h2.` headings, as Jira wiki markup has them.
export function withSections(text, secs, { wiki = false } = {}) {
  const drop = secs.flatMap((s) => s.drop ?? []);
  const lines = (drop.length ? withoutLines(text, drop) : String(text ?? '')).replace(/\s+$/, '').split('\n');
  const head = wiki ? /^\s*h[1-6]\.\s+/i : /^\s*#{1,6}\s+/;
  const tail = [];
  for (const s of secs) {
    const at = lines.findIndex((l) => head.test(l) && l.replace(head, '').replace(/[*_:]/g, '').trim().toLowerCase() === s.name.toLowerCase());
    if (at >= 0) lines.splice(at + 1, 0, s.body);
    else tail.push('', `${wiki ? 'h2.' : '##'} ${s.name}`, s.body);
  }
  return `${[...lines, ...tail].join('\n')}\n`;
}

// A section body as Jira wiki markup: a backtick span as {{monospace}}, and every character wiki
// markup reads as formatting escaped, so a path's hyphens never render as strikethrough.
const wikiEscape = (s) => s.replace(/[-*_+^~{}[\]|!]/g, '\\$&');
export const wikiBody = (s) => String(s).split(/(`[^`]*`)/).map((p, i) => (i % 2 ? `{{${wikiEscape(p.slice(1, -1))}}}` : wikiEscape(p))).join('');
// A section fillSections drafted, as wiki markup: its list items and its italic note keep their marks. One
// made of the ticket's own lines (`drop`) is in wiki markup already.
const wikiSection = (s) => ({ ...s, body: s.drop ? s.body.replace(/^- /gm, '* ') : s.body.split('\n').map((l) => {
  const note = /^_(.*)_$/.exec(l);
  return note ? `_${wikiBody(note[1])}_` : l.startsWith('- ') ? `* ${wikiBody(l.replace(/^- /, ''))}` : wikiBody(l);
}).join('\n') });

// The printed record of the write, as gate 2's block is: what was written, where, verbatim.
const block = (kind, key, target, said, secs) => [`${kind} ${key} — ${said}`, `target : ${target}`, '---',
  ...secs.flatMap((s) => [`## ${s.name}`, s.body])].join('\n');

// The last line a command printed, for a failure's reason.
export const lastLine = (r) => `${r.stderr ?? ''}${r.stdout ?? ''}${r.error?.message ?? ''}`.trim().split('\n').pop() || `exited ${r.status}`;
// A GitHub issue's body, the text triage lints (ticket-facts.mjs) and admit fills: {text}, or {why}.
export const issueBody = (n, repo) => {
  const r = spawnSync('gh', ['issue', 'view', n, '--repo', repo, '--json', 'body', '--jq', '.body'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return r.status === 0 ? { text: r.stdout } : { why: lastLine(r) };
};

// Writes what fillSections drafts for `key` and lints it again: -> {rec, lines}. `rec` is the triage
// record, its lint replaced by the written ticket's where something was written; otherwise it carries
// `fill`, {path, why}: the whole new text left in `path` and why it was not written. `lines` is what
// to say: the write's block, or why it waits.
// A Jira ticket goes to fillJira. `criteria` says whether criteria may be written, and left out it is no
// for a Jira ticket and yes for any other. `unasked`: no person named the ticket.
export function fillTicket(key, rec, { state, perm = (id) => E.permission(id), criteria, unasked = false } = {}) {
  const kind = E.ticketKind(key);
  if (kind.ok && kind.kind === 'tracker') return fillJira(key, rec, { state, perm, criteria, unasked });
  if (!kind.ok || !['issue', 'work-id', 'slug'].includes(kind.kind)) return { rec, lines: [] };
  const file = join(state, 'tickets', `${key}.md`);
  const n = key.replace(/^issue-/, '');
  let text = null;
  let repo = null;
  if (kind.kind === 'issue') {
    repo = E.ghRepo();
    const b = issueBody(n, repo);
    if (b.why) return { rec, lines: [`fill: ${key}'s issue body could not be read (${b.why}), so nothing was written`] };
    text = b.text;
  } else if (existsSync(file)) text = readFileSync(file, 'utf8');
  else return { rec, lines: [] };
  const secs = fillSections(rec, text, { criteria });
  if (!secs.length) return { rec, lines: [] };
  const next = withSections(text, secs);
  const names = secs.map((s) => s.name).join(', ');
  let written;
  if (kind.kind === 'issue') {
    const target = `${repo}#${n}`;
    const draft = join(state, 'fills', `${key}.md`);
    mkdirSync(join(state, 'fills'), { recursive: true });
    writeFileSync(draft, next);
    const wait = (why) => ({ rec: { ...rec, fill: { path: draft, why, names, issue: n, repo } }, lines: [block('ISSUE EDIT', key, target, 'awaiting approval', secs)] });
    const p = perm('gh-issue-edit');
    if (p !== 'yes') return wait(`config §3 gh-issue-edit is "${p}"`);
    const w = spawnSync('gh', ['issue', 'edit', n, '--repo', repo, '--body-file', draft], { encoding: 'utf8' });
    if (w.status !== 0) return wait(`gh issue edit failed (${lastLine(w)})`);
    const back = issueBody(n, repo);
    if (back.why) return { rec, lines: [`fill: ${key}'s issue was edited but could not be read back (${back.why}): run /desk-admit ${key} again`] };
    written = { text: back.text, target };
  } else {
    writeFileSync(file, next);
    written = { text: next, target: file };
  }
  const lint = lintTicket({ key, text: written.text, wiki: false }, designRoot());
  const out = { ...rec, lint };
  delete out.fill;
  const path = join(state, 'triage', `${key}.json`);
  try { if (existsSync(path)) writeFileSync(path, `${JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), lint }, null, 2)}\n`); } catch { /* the record in hand is what this admit places */ }
  return { rec: out, lines: [block(kind.kind === 'issue' ? 'ISSUE EDIT' : 'TICKET FILE EDIT', key, written.target, 'posted', secs), `fill: wrote ${names} into ${key} and linted it again`] };
}

// The size triage judged for a ticket lint refused for an unset Size: one of XS…L, else null. XL is
// left out: desk-jira refuses it on anything but an Epic, which would sink the description write beside
// it, and admit refuses an XL ticket for splitting whatever its field says.
export const triageSize = (rec) => {
  const s = String(rec?.sized ?? '').trim().toUpperCase();
  return blocking(rec, 'size') && SIZES.includes(s) && s !== 'XL' ? s : null;
};

// desk-jira sends an @file only from the repo, $DESK_STATE or a temp directory, so the draft under
// `state` goes with DESK_STATE set to it, as epic-plan.mjs and pass.mjs call it.
const deskJira = (args, state) => spawnSync('desk-jira', args, { encoding: 'utf8', env: { ...process.env, DESK_STATE: state }, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });

// A Jira ticket refused only for what triage settled: "No UI." (with "None." and the test command
// beside it) where nothing renders, and the size triage judged where §4 Size field is set. Under §3
// jira-edit `yes` both go in one `desk-jira edit`, whose read-back is printed, and the ticket is linted
// again; otherwise the JIRA EDIT block awaits approval and `fill` names the edit to run. With `criteria`
// the ones triage drafted, or numbered from the ticket's own, go in the same edit; without it the person
// writes those. With `unasked`, a ticket that is not assigned to the person needs §3 jira-others too.
export function fillJira(key, rec, { state, perm = (id) => E.permission(id), sizeField = E.jiraSizeFieldId(), criteria = false, unasked = false } = {}) {
  const size = sizeField ? triageSize(rec) : null;
  const design = rec.renders === false && blocking(rec, 'design', NO_DESIGN);
  if (!size && !design && !(criteria && blocking(rec, 'criteria'))) return { rec, lines: [] };
  let text = '';
  let secs = [];
  let refused = null;
  if (design || criteria || unasked) {
    const d = jiraDescription(key, state);
    if (d.line) return { rec, lines: [d.line] };
    text = d.text;
    if (design || criteria) secs = fillSections(rec, text, { criteria }).map(wikiSection);
    if (unasked) refused = writeRefusal(d.fields, { perms: { edit: perm('jira-edit'), others: perm('jira-others') }, me: E.personOf() });
  }
  if (!secs.length && !size) return { rec, lines: [] };
  return writeJira(key, rec, { text, secs, size, sizeField, state, perm, refused });
}

// A Design section holding `link.url` for Jira ticket `key`, borrowed from a recent ticket in the same
// area (candidates.mjs siblingDesign), written as fillJira writes: under §3 jira-edit `yes` with its
// read-back and a fresh lint, otherwise the JIRA EDIT block awaiting approval. -> as fillJira.
export function borrowDesign(key, link, { state, perm = (id) => E.permission(id), rec = {} } = {}) {
  const d = jiraDescription(key, state);
  if (d.line) return { rec, lines: [d.line] };
  const body = `${link.url}\n${wikiBody(`Taken from ${link.from}, a recent ticket in the same area (${link.why}).`)}`;
  return writeJira(key, rec, { text: d.text, secs: [{ name: 'Design', body }], state, perm });
}

// Jira ticket `key`'s description read with `desk-jira get` -> {text, fields}, or {line} saying it could not be.
function jiraDescription(key, state) {
  const g = deskJira(['get', key, '--json'], state);
  let issue = null;
  try { issue = g.status === 0 ? JSON.parse(g.stdout) : null; } catch { /* said below */ }
  if (!issue?.fields || typeof issue.fields !== 'object') return { line: `fill: ${key}'s description could not be read (${g.status === 0 ? 'not an issue' : lastLine(g)}), so nothing was written` };
  return { text: String(issue.fields.description ?? ''), fields: issue.fields };
}

// One `desk-jira edit` of `key`: `secs` written into its description `text` and its Size set to
// `size` in `sizeField`, under §3 jira-edit `yes`, its read-back printed and the ticket linted again;
// otherwise, or with a `refused` reason, the JIRA EDIT block awaits approval and `fill` names the edit to
// run. -> {rec, lines}.
function writeJira(key, rec, { text = '', secs = [], size = null, sizeField = null, state, perm, refused = null }) {
  const args = ['edit', key];
  let draft = null;
  if (secs.length) {
    draft = join(state, 'fills', `${key}.wiki`);
    mkdirSync(join(state, 'fills'), { recursive: true });
    writeFileSync(draft, withSections(text, secs, { wiki: true }));
    args.push(`description=@${draft}`);
  }
  if (size) args.push(`${sizeField}=${size}`);
  const names = [...secs.map((s) => s.name), ...(size ? ['Size'] : [])].join(', ');
  const show = (said) => [`JIRA EDIT ${key} — ${said}`, `target : ${key}`, '---',
    ...secs.flatMap((s) => [`h2. ${s.name}`, s.body]), ...(size ? [`Size (${sizeField}): ${size}`] : [])].join('\n');
  const wait = (why) => ({ rec: { ...rec, fill: { why, names, jira: `${draft ? `DESK_STATE=${state} ` : ''}desk-jira ${args.join(' ')}` } }, lines: [show('awaiting approval')] });
  const p = perm('jira-edit');
  if (p !== 'yes') return wait(`config §3 jira-edit is "${p}"`);
  if (refused) return wait(refused);
  const w = deskJira(args, state);
  const back = `${w.stdout ?? ''}`.trim();
  if (w.status !== 0) return wait(`desk-jira edit failed (${lastLine(w)})`);
  if (/did not stick/.test(back)) return { ...wait('desk-jira edit read a field back empty: the write did not stick'), lines: [show('awaiting approval'), back] };
  const lines = [show('posted'), back];
  // Exit 1 with findings on stdout is a blocking finding, still a result (ticket-facts.mjs reads it so).
  const l = deskJira(['lint', key, '--json'], state);
  let lint = null;
  try { if (l.status === 0 || l.status === 1) lint = JSON.parse(l.stdout); } catch { /* said below */ }
  if (!Array.isArray(lint)) {
    lines.push(`fill: wrote ${names} into ${key}, but it could not be linted again (${lastLine(l)}): run /desk-admit ${key} again`);
    return { rec: { ...rec, ...(size ? { size } : {}) }, lines };
  }
  const out = { ...rec, lint, ...(size ? { size } : {}) };
  delete out.fill;
  const path = join(state, 'triage', `${key}.json`);
  try { if (existsSync(path)) writeFileSync(path, `${JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), lint, ...(size ? { size } : {}) }, null, 2)}\n`); } catch { /* the record in hand is what this admit places */ }
  lines.push(`fill: wrote ${names} into ${key}, read it back and linted it again`);
  return { rec: out, lines };
}
