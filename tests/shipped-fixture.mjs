// The shipments a fixture machine's trends read (desk/bin/shipments.mjs shippedRows), from the per-ticket rows
// the test already writes as lever evidence, for a test about how a figure is worked out or drawn rather than
// about which records it comes from.
//
//   import { shippedFrom } from './shipped-fixture.mjs'
//   V.buildView({ …, shippedInputs: shippedFrom(files) })   // files: { '<slug>/levers-evidence/<f>.jsonl': body }
export function shippedFrom(files) {
  const bySlug = new Map();
  for (const [path, body] of Object.entries(files)) {
    const slug = /^([^/]+)\/levers-evidence\/[^/]+\.jsonl$/.exec(path)?.[1];
    if (!slug) continue;
    if (!bySlug.has(slug)) bySlug.set(slug, new Map());
    for (const line of String(body).split('\n').filter((l) => l.trim())) {
      const row = JSON.parse(line);
      bySlug.get(slug).set(row.key, row);
    }
  }
  return (r) => {
    const every = [...(bySlug.get(r.slug)?.values() ?? [])];
    const rows = every.filter((x) => x.merged_at);
    return { rows, admissions: rows.length, admitted: every.map((x) => ({ key: x.key, at: x.admitted_at })), gaps: [], errors: [] };
  };
}
