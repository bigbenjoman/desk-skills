// Which repo raised a promise finding, as the ticket filed for it says and as triage reads it back. The
// finding's evidence is that repo's (its `<state>` paths), so a worker anywhere else cannot read it.
//
// promises.mjs findingsFor puts the repo's slug on the finding (`raised_in`). desk-findings.mjs writes it
// into the ticket: the slug where the tracker is private (Jira), a hash of it where it files publicly
// (GitHub issues). ticket-facts.mjs records what the ticket says, and intake.mjs, triage-rules.mjs and
// plan-batch.mjs keep the ticket out of any other repo's batch.
import { createHash } from 'node:crypto';

export const raisedHash = (slug) => createHash('sha256').update(String(slug)).digest('hex').slice(0, 12);

// The lines a filed ticket or comment carries for `findings`, one sentence and one marker a repo; [] with
// no promise finding among them. `isPrivate`: the tracker is private, so the slug itself may be written.
export function raisedLines(findings, { isPrivate = false } = {}) {
  return [...new Set(findings.map((f) => f.raised_in).filter(Boolean))].flatMap((slug) => {
    const name = isPrivate ? slug : raisedHash(slug);
    const where = isPrivate ? `repo \`${name}\`` : `the repo whose hash is \`${name}\``;
    return [`Raised in ${where} by desk's promises check: its evidence, and any \`<state>\` path, is that repo's.`, `<!-- desk-raised-in:${name} -->`];
  });
}

// The slugs or hashes a ticket's text carries. Jira's wiki markup escapes a marker's punctuation.
export const raisedIn = (text) => [...new Set([...String(text ?? '').replace(/\\/g, '').matchAll(/<!--\s*desk-raised-in:([\w.-]+)\s*-->/g)].map((m) => m[1]))];

// Why repo `slug` does not take the ticket of triage record or facts `rec`: its promise finding was raised
// in another repo. null where it was raised here, or the ticket carries none.
export function raisedElsewhere(rec, slug) {
  const others = (Array.isArray(rec?.raised_in) ? rec.raised_in : []).filter((r) => r !== slug && r !== raisedHash(slug));
  return others.length
    ? `its promise finding was raised in ${others.join(', ')}, not in ${slug}, so the evidence it names is not here: settle the flow in that repo, or, to work it here anyway, take the desk-raised-in line out of the ticket`
    : null;
}
