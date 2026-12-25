// Repairs a Jira description before a writer sends it. The Status, Priority and Size copies desk-jira
// refuses are removed: `facts` is the line numbers `desk-jira facts` printed, so desk-jira stays the one
// place that decides them. In the Design section, a repeated hand-off line with the same value keeps
// its last copy, and any other repeated line there is refused, naming its label.
import { canonicalUrl, claudeDesignLinks, sections } from './desk-design.mjs';

const HANDOFF_LINES = ['Claude Design', 'Design ref'];
export const REPAIRABLE_FIELD_LINES = ['Status', 'Priority', 'Size', ...HANDOFF_LINES];
const handoffLine = new Set(HANDOFF_LINES.map((l) => l.toLowerCase()));

const LABELLED = /^\s*(?:(?:[*#>|+-]|h[1-6]\.|bq\.)\s*)*[*_]*([A-Za-z][A-Za-z0-9 -]*?)[*_]*\s*:[*_\s]*(.*?)\s*$/;
const valueOf = (key, value) => {
  // Every link on the line: a line holding two links repeats only a line holding the same two.
  if (key === 'claude design') { const urls = [...new Set(claudeDesignLinks(value).map(canonicalUrl))].sort(); return urls.length ? urls.join(' ') : value; }
  if (key === 'design ref') return refsOf(value) ?? value;
  return value;
};
// Every ref in a value, wherever it sits: words end at a space, bracket, brace, pipe or asterisk, and lose
// the markup and punctuation around them (a design's name is a ticket key, so it ends in neither). Null,
// so the whole value is compared, when it holds no ref, or one that may be only part of a name: markup
// that closes just before it, or opens or runs on just after it (`refs/desk/designs/DS-{1,2}`).
const refsOf = (value) => {
  const text = value.replace(/\\(?=[^A-Za-z0-9\s])/g, '');
  const refs = new Set();
  for (const { 0: word, index } of text.matchAll(/[^\s|[\]{}()<>*]+/g)) {
    if (!/(?<![\p{L}\p{N}])refs\//iu.test(word)) continue;
    const ref = word.replace(/^[^\p{L}\p{N}/]+|[^\p{L}\p{N}/-]+$/gu, '');
    const whole = !/^\/|[/-]$/.test(ref) && !/[\]})>]$/.test(text.slice(0, index)) && /^[\]})>*]*(?:$|[\s|.,;:!?'"])/.test(text.slice(index + word.length));
    if (!whole) return null;
    refs.add(ref);
  }
  return refs.size ? [...refs].sort().join(' ') : null;
};

// `desk-jira facts` output ("<line>:<text>" per line) -> its line numbers.
export const factLineNumbers = (out) => String(out ?? '').split('\n').map((l) => /^(\d+):/.exec(l)?.[1]).filter(Boolean).map(Number);

// -> {text, removed: [{name, text}], blocked: [label], pending}; a blocked repair leaves the text as it
// was, and `pending` counts the lines it would otherwise remove.
export function repairDuplicateFieldLines(text, facts = []) {
  const lines = String(text ?? '').split('\n');
  const remove = new Set(facts.map((n) => n - 1).filter((i) => i >= 0 && i < lines.length));
  // Repeats are looked for in what is left once the refused lines are out: one of them can be a heading
  // (`h3. Priority: P1`) that splits the Design section. kept[n - 1] is line n's index in <lines>.
  const kept = lines.map((_, i) => i).filter((i) => !remove.has(i));
  const groups = new Map();
  let block = null;
  for (const { n, text: line } of sections(kept.map((i) => lines[i]).join('\n')).find((s) => /^design\b/i.test(s.name))?.lines ?? []) {
    if (block) { if (line.toLowerCase().includes(`{${block}}`)) block = null; continue; }
    const open = line.match(/^\s*\{(code|noformat)[^}]*\}/i);
    if (open) { if (!line.slice(open[0].length).toLowerCase().includes(`{${open[1].toLowerCase()}}`)) block = open[1].toLowerCase(); continue; }
    const m = LABELLED.exec(line);
    if (!m) continue;
    const name = m[1].trim().replace(/\s+/g, ' ');
    const key = name.toLowerCase();
    // A hand-off label with nothing after it heads the lines below, so it repeats no other line.
    if (handoffLine.has(key) && !m[2]) continue;
    const id = `${key}\n${valueOf(key, m[2])}`;
    if (!groups.has(id)) groups.set(id, { name, allowed: handoffLine.has(key), at: [] });
    groups.get(id).at.push(kept[n - 1]);
  }
  const blocked = [...new Set([...groups.values()].filter((g) => g.at.length > 1 && !g.allowed).map((g) => g.name))];
  for (const g of groups.values()) if (g.allowed) for (const i of g.at.slice(0, -1)) remove.add(i);
  if (blocked.length) return { text: String(text ?? ''), removed: [], blocked, pending: remove.size };
  const removed = [...remove].sort((a, b) => a - b).map((i) => ({ name: LABELLED.exec(lines[i])?.[1].trim() ?? '', text: lines[i] }));
  return { text: lines.filter((_, i) => !remove.has(i)).join('\n'), removed, blocked: [], pending: remove.size };
}
