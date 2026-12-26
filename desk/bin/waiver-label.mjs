// The label a repo's own workflows or instructions name in place of a ticket key, while its §4
// Ticketless PR label is `none`: `desk-env drift` prints it as a WAIVER line. Imported, never run.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isNone } from './config-schema.mjs';
import { driftValues } from './desk-env.mjs';
import { localWorkflows } from './workflow-yaml.mjs';

// A label whose name says what it waives (`no-jira`, `skip-ticket-check`), as a whole word that is no
// variable or step output (`skip-ticket=`, `$SKIP_JIRA`).
const WAIVER_NAME = /(?<![\w./:$-]|\$\{)(?:no|skip|without|ignore|bypass|exempt)[-_](?:jira|ticket)(?:[-_](?:key|id|ref|check|needed|required))?(?![\w/:-]|\.\w|\s*=(?!=))/gi;
// Any other label, quoted beside the word: `'internal' label`, `labelled "internal"`.
const QUOTED_LABEL = /(["'`])([\w][\w .:/-]*?)\1\s+label\b|\blabel(?:l?ed)?\s+(?:as\s+|with\s+)?(["'`])([\w][\w .:/-]*?)\3/gi;
// What a sentence must then say of it: that it waives the key, or is the other way out of a missing one.
const WAIVES_KEY = /\b(?:waiv|exempt|skip|bypass)\w*\s+(?:(?:from\s+)?(?:the|a|this)\s+)?(?:[\w-]+\s+)?(?:key|ticket)\b/i;
const MISSING_KEY = /\b(?:no|missing|without|must (?:contain|include|have)|needs?|requires?)\b[^.\n]{0,40}\b(?:key|ticket)\b/i;
const OR_LABEL = /\bor\s+(?:apply|add|use|set|put)\b/i;
// A sentence that tells the reader not to use the label it goes on to name.
const FORBIDS = /\b(?:never|do not|don't|must not)\s+(?:use|apply|add|set|put)\b[^.;,]*$/i;

// The labels a text names as waiving the ticket key, in order, each once. A workflow is read by the
// line; markdown (`prose`) by the paragraph or list item, whose sentences may wrap.
export function waiverLabelsIn(text, { prose = false } = {}) {
  const chunks = prose
    ? String(text).split(/\n\s*\n|\n(?=\s*(?:[-*+]|\d+\.|\||#)\s?)/).map((c) => c.replace(/\s+/g, ' '))
    : String(text).split(/\r?\n/);
  const out = [];
  const add = (label) => { if (!out.includes(label)) out.push(label); };
  for (const chunk of chunks) {
    if (!/label/i.test(chunk)) continue;
    const sentences = chunk.split(/(?<=[.!?])\s+/);
    sentences.forEach((s, i) => {
      const allowed = (m) => !FORBIDS.test(s.slice(0, m.index));
      for (const m of s.matchAll(WAIVER_NAME)) if (allowed(m)) add(m[0]);
      if (!WAIVES_KEY.test(s) && !(OR_LABEL.test(s) && MISSING_KEY.test(`${sentences[i - 1] ?? ''} ${s}`))) return;
      for (const m of s.matchAll(QUOTED_LABEL)) if (allowed(m)) add(m[2] ?? m[4]);
    });
  }
  return out;
}

// Each such label in the checkout at `root`, with the first file naming it, the workflows' before the
// instruction files': -> [{ label, file }]. [] where the row is set, or §4 Tracker is `none`, which
// leaves no key to waive.
export function unsetWaiver(parsed, root) {
  const row = driftValues(parsed, 'ticketless-label');
  if ((row && !isNone(row)) || isNone(driftValues(parsed, 'tracker') ?? '')) return [];
  const named = driftValues(parsed, 'repo-instructions');
  const docs = new Set(['CLAUDE.md', ...(named && !isNone(named) ? named : [])]);
  const read = (file) => { try { return [{ file, text: readFileSync(join(root, file), 'utf8'), prose: true }]; } catch { return []; } };
  const out = [];
  for (const { file, text, prose } of [...localWorkflows(root), ...[...docs].flatMap(read)]) {
    for (const label of waiverLabelsIn(text, { prose })) if (!out.some((x) => x.label === label)) out.push({ label, file });
  }
  return out;
}

export const waiverLine = (found) => `WAIVER   §4 Ticketless PR label is none, but ${found.map((f) => `${f.file} names \`${f.label}\``).join(' and ')} as a label that waives the ticket key, `
  + `so a PR desk opens with no key fails that gate: set the row to ${found.map((f) => `\`${f.label}\``).join(' or ')}`;
