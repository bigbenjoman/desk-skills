// Duplicate Jira field-line repairs shared by writers that must fail closed on every other field.
// Field-backed body copies are redundant with Jira's fields; duplicate design hand-off lines keep
// the last value. Code and noformat blocks are never treated as fields.
import { sections } from './desk-design.mjs';

export const REPAIRABLE_FIELD_LINES = ['Status', 'Priority', 'Size', 'Claude Design', 'Design ref'];
const FIELD_BACKED = REPAIRABLE_FIELD_LINES.filter((_, i) => i < 3);
const DESIGN_FIELDS = REPAIRABLE_FIELD_LINES.filter((_, i) => i >= 3);

const LEAD = String.raw`^\s*(?:(?:[*#>|+-]|h[1-6]\.|bq\.)\s*)*[*_]*`;
const FIELD = new RegExp(`${LEAD}([A-Za-z][A-Za-z0-9 -]*?)[*_]*\\s*([:=])\\s*(.*?)\\s*$`, 'i');
const PRIORITY = new RegExp(`${LEAD}(P[0-4])[*_]*(?:\\s*(?::|=|\\\\?-)\\s*(.*)|\\s*)$`, 'i');
const normal = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();

function candidates(text) {
  const designLines = new Set((sections(text).find((s) => /^design\b/i.test(s.name))?.lines ?? []).map((l) => l.n));
  const out = [];
  let block = null;
  String(text ?? '').split('\n').forEach((text, index) => {
    const opening = text.match(/^\s*\{(code|noformat)[^}]*\}/i);
    if (block) {
      if (text.toLowerCase().includes(`{${block}}`)) block = null;
      return;
    }
    if (opening) {
      const kind = opening[1].toLowerCase();
      if (!text.slice(opening[0].length).toLowerCase().includes(`{${kind}}`)) block = kind;
      return;
    }
    const m = text.match(FIELD);
    const p = text.match(PRIORITY);
    if (!m && !p) return;
    const name = p?.[1] ?? m[1].replace(/[*_]/g, '').trim();
    const separator = p ? ':' : m[2];
    const key = normal(name);
    const kind = key === 'status' ? 'Status' : key === 'size' ? 'Size'
      : /^(?:[a-z]+ )?priority$/.test(key) || /^p[0-4]$/.test(key) ? 'Priority'
        : key === 'claude design' ? 'Claude Design' : key === 'design ref' ? 'Design ref' : null;
    const fieldBacked = FIELD_BACKED.includes(kind);
    const design = designLines.has(index + 1) && DESIGN_FIELDS.includes(kind);
    const allowed = fieldBacked || design;
    if (separator === '=' && !allowed) return;
    if (/^https?$/.test(key) && m?.[3].startsWith('//')) return;
    out.push({ index, text, name, key, allowed, fieldBacked });
  });
  return out;
}

// -> {text, removed: [{name, text}], blocked: [field]}; blocked leaves the input untouched.
export function repairDuplicateFieldLines(text) {
  const found = candidates(text);
  const groups = new Map();
  for (const line of found) {
    if (!groups.has(line.key)) groups.set(line.key, []);
    groups.get(line.key).push(line);
  }
  const remove = new Set();
  const blocked = [];
  for (const lines of groups.values()) {
    if (lines.every((l) => l.fieldBacked)) {
      for (const l of lines) remove.add(l.index);
      continue;
    }
    if (lines.length < 2) continue;
    if (lines.some((l) => !l.allowed)) { blocked.push(lines[0].name); continue; }
    for (const l of lines.slice(0, -1)) remove.add(l.index);
  }
  if (blocked.length) return { text, removed: [], blocked: [...new Set(blocked)] };
  const lines = String(text ?? '').split('\n');
  return {
    text: lines.filter((_, i) => !remove.has(i)).join('\n'),
    removed: found.filter((l) => remove.has(l.index)).map(({ name, text }) => ({ name, text })),
    blocked: [],
  };
}
