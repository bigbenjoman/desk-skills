// A desk-review seat's answer, read: its FINDING blocks (skills/desk-review/SKILL.md "Every seat's prompt")
// or NO FINDINGS. The one parser of that format.
const FIELDS = ['severity', 'file', 'title', 'detail', 'evidence', 'suggested_fix'];

// "<path>:<line>" or "<path>:<start>-<end>", repo-relative. -> { file, line, end }, line null when it names none
export function findingPlace(text, wt = null) {
  const s = String(text ?? '').replace(/`/g, '').trim();
  const m = /^(.*?):(\d+)(?:-(\d+))?$/.exec(s);
  const relative = (p) => (wt && p.startsWith(`${wt}/`) ? p.slice(wt.length + 1) : p).replace(/^\.\//, '');
  if (!m) return { file: relative(s), line: null, end: null };
  return { file: relative(m[1]), line: Number(m[2]), end: Number(m[3] ?? m[2]) };
}

const FILES_READ = /^[\s`*_>-]*FILES READ[`*_\s]*:[`*_\s]*(.*)$/i;
// An entry that is no one path: a glob, a brace list, a folder, an ellipsis or words.
const LOOSE = /[*?{}…]|\.\.\.|\/$|\S\s+\S/;
// The files a seat's answer says it opened, from its FILES READ line. -> { files, exact }, `exact` false where
// an entry is no one path, so the list may stand for files it does not name; null with no such line, or an empty one.
export function filesRead(text, wt = null) {
  const list = String(text ?? '').split('\n').map((l) => FILES_READ.exec(l)?.[1]).findLast((l) => l != null)
    ?.replace(/`/g, '').replace(/\*\*\s*$/, '').split(',').map((e) => e.trim()).filter(Boolean);
  if (!list?.length) return null;
  const files = list.map((e) => findingPlace(e.split(/\s/)[0].replace(/\.$/, ''), wt).file);
  return { files: /^none\.?$/i.test(list.join()) ? [] : files, exact: !list.some((e) => LOOSE.test(e)) };
}

// A seat's answer. -> { findings } ([] for NO FINDINGS), or null when it holds neither form.
export function parseFindings(text, wt = null) {
  const lines = String(text).split('\n');
  const blocks = [];
  let cur = null, field = null;
  for (const raw of lines) {
    const l = raw.trim();
    if (/^[`*#\s]*FINDING[`*:\s]*$/.test(l)) { cur = {}; blocks.push(cur); field = null; continue; }
    if (/^FILES READ:/i.test(l)) { cur = null; continue; }
    if (!cur) continue;
    const m = /^([a-z_]+):\s*(.*)$/.exec(l);
    if (m && FIELDS.includes(m[1])) { field = m[1]; cur[field] = m[2]; } else if (field && l && !/^`+$/.test(l)) cur[field] += `\n${l}`;
  }
  if (!blocks.length) return lines.some((l) => /^[`*\s]*NO FINDINGS[`*.\s]*$/.test(l)) ? { findings: [] } : null;
  return { findings: blocks.map((b) => ({ severity: b.severity ?? null, ...findingPlace(b.file, wt), title: b.title ?? null, detail: b.detail ?? null, evidence: b.evidence ?? null, suggested_fix: b.suggested_fix ?? null })) };
}
