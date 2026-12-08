// The checks a skill split shares: a SKILL.md moved into a core and reference files must keep every
// heading, table row and paragraph of the file before the split, each in exactly one of the new files.
// The static stage (tests/static_checks.mjs) runs checkSplit on each split tests/split_cases.mjs lists,
// passing its own assertion function, so the lines it prints are its own.
//
//   checkSplit({ t, label, before, files, read, headings, minRows, rewritten, depth, shared })
//
// `before` is the old file's text, `files` the new files' names, `read(f)` a file's text. `headings`
// is how many the old file had and `minRows` the fewest table body rows it may have, so a fixture that
// stops being read fails rather than passing with nothing to check. checkSize, stepTable and
// paragraphs are the AC1 size check, the core's step table and the paragraph split, for a suite that
// checks those too.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PROSE_OPT_OUT } from './prose_check.mjs';
import { CAP, UNSPLIT } from './skill_size.mjs';

export const norm = (s) => s.replace(/\s+/g, ' ').trim();

// A file's paragraphs, normalised: blank-line blocks, with each list item its own, and tables left out.
export const paragraphs = (text) => text.split(/\n[ \t]*\n|\n(?=[ \t]*(?:[-*]|\d+\.) )/).filter((p) => !/^\|/.test(p.trimStart())).map(norm).filter(Boolean);

// The bound is a real one, and the skill is off the size check's allow-list. That the core is within
// the 20,480 bytes is the static stage's check (tests/static_checks.mjs).
export function checkSize({ t, name, before }) {
  const within = (s) => Buffer.byteLength(s) <= CAP;
  t('AC1 the size check fails one byte over', within('x'.repeat(CAP + 1)), false);
  t('AC1 and the file before the split would have failed it', within(before), false);
  t(`AC1 ${name} is off UNSPLIT`, UNSPLIT.includes(name), false);
}

// The core's step table: for each step, the sections it moved (in *italics*) and the one file to read.
export const stepTable = (core) => [...core.matchAll(/^\| ([^|]+) \| ([^|]+) \| `references\/([\w.-]+\.md)` \|$/gm)]
  .map((m) => ({ step: m[1], sections: [...m[2].matchAll(/\*([^*]+)\*/g)].map((x) => x[1]), file: m[3] }));

// Every file under a directory whose name ends with one of the extensions.
export const walk = (d, exts = ['.md']) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name), exts) : exts.some((x) => e.name.endsWith(x)) ? [join(d, e.name)] : []));

// The fixtures stay frozen, so a heading, table row or paragraph a later ticket rewrote is named by
// text only it holds: [ticket, text, how many of the old file's paragraphs and table rows hold it].
export const rewrittenBy = (rewritten, s) => rewritten.find(([, x]) => norm(s).includes(x));
export function checkRewritten({ t, label, rewritten, items }) {
  for (const [key, s, n] of rewritten) t(`${label} ${key} rewrote ${n} of the old file: ${s}`, items.filter((p) => norm(p).includes(s)).length, n);
}

// A prose check opt-out (tests/prose_check.mjs) annotates a line for that check and is no part of its
// text, so a split reads each file without them. One in a code span is text, as the check reads it.
const OPT_OUT_OR_SPAN = new RegExp(`(\`+)[^\`]*?\\1|[ \\t]*${PROSE_OPT_OUT.source}`, 'g');
export const withoutOptOuts = (s) => s.replace(OPT_OUT_OR_SPAN, (m, span) => (span ? m : ''));

// `depth` is the deepest heading level counted (desk-autopilot's old file has a `####`), and `shared`
// lists paragraphs that may be in more than one file because the text is a substring of another
// paragraph (desk-review's bare "Then:", which ends a Phase 7 paragraph as well).
export function checkSplit({ t, label, before, files, read: readRaw, headings: headingCount, minRows, rewritten = [], depth = 3, shared = [] }) {
  const read = (f) => withoutOptOuts(readRaw(f));
  const lines = (f) => read(f).split('\n').map((l) => l.trim());
  const kept = (s) => !rewrittenBy(rewritten, s);
  const headings = before.split('\n').filter((l) => new RegExp(`^#{1,${depth}} `).test(l));
  t(`${label} the old file has its ${headingCount} headings`, headings.length, headingCount);
  for (const h of headings.filter(kept)) t(`${label} "${h}" is in exactly one file`, files.filter((f) => lines(f).includes(h)).length, 1);

  // A header or separator row repeats in every file that holds part of its table, so only body rows
  // must be in exactly one.
  const all = before.split('\n').map((l) => l.trim());
  const rows = all.filter((l) => /^\|/.test(l));
  const header = new Set(all.flatMap((l, i) => (/^\|/.test(l) && /^\|[-| ]+\|$/.test(all[i + 1] || '') ? [l] : [])));
  const body = rows.filter((r) => !header.has(r) && !/^\|[-| ]+\|$/.test(r));
  t(`${label} the old file's table rows are read (${body.length} body rows)`, body.length >= minRows, true);
  for (const r of rows.filter(kept)) {
    const n = files.filter((f) => lines(f).includes(r)).length;
    if (body.includes(r)) t(`${label} row "${r.slice(0, 60)}" is in exactly one file`, n, 1);
    else t(`${label} header "${r.slice(0, 40)}" is in a file`, n >= 1, true);
  }

  // Word for word, whitespace aside: the split moves text, it does not reword it, and it does not
  // leave a copy behind.
  const after = files.map((f) => norm(read(f)));
  checkRewritten({ t, label, rewritten, items: [...paragraphs(before), ...body] });
  const paras = paragraphs(before).filter(kept);
  const counts = paras.map((p) => after.filter((a) => a.includes(p)).length);
  const dropped = paras.filter((_, i) => counts[i] === 0);
  // A heading is counted line by line above; as a substring, "# x" is also inside every "## x".
  const twice = paras.filter((p, i) => counts[i] > 1 && !/^#{1,6} /.test(p) && !shared.includes(p));
  t(`${label} every paragraph of the old file survives the split (${paras.length} read)`, dropped.length, 0);
  for (const p of dropped) console.log(`     dropped: ${p.slice(0, 120)}`);
  t(`${label} and each is in exactly one file`, twice.map((p) => p.slice(0, 80)).join(' / '), '');
}
