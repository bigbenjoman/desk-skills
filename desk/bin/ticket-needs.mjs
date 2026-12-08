// What verifying a ticket needs beyond its code, from its triage record: a browser for its Stage 5
// screenshots (`renders`, or lane D), a database (`needs_db`), and the §4 Local services it names
// (`needs_services`). Where it runs (cloud-worker.mjs placement) and whether its worktree pulls Git LFS
// files (lfs.mjs lfsNeeded) both read it here. -> { browser, db, services: [name] }
export function ticketNeeds(rec) {
  return {
    browser: rec?.lane === 'D' || rec?.renders === true,
    db: rec?.needs_db === true,
    services: Array.isArray(rec?.needs_services) ? [...new Set(rec.needs_services.map((s) => String(s ?? '').trim()).filter(Boolean))] : [],
  };
}
