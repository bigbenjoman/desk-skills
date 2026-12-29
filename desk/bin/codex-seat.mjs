// Whether a clean desk-review still owes its PR a Codex read: in a repo whose reviews Codex runs, a review with
// no Codex seat merges nothing until one has read the diff at that head. The undraft, the merge driver and the
// fix tries all ask it through undraft.mjs verdictAtHead. codex-login.mjs seatWait says when a review sent for
// it would only end the same way.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseVerdict } from '../templates/scripts/desk/review-gate.mjs';
import * as E from './desk-env.mjs';
import { numbered, readSubscriptions, repoRole, withBenchGo } from './logins.mjs';

// The kind of subscription a repo's reviews role `role` (logins.mjs repoRole) is on, also where its pin names
// none (a pin by email is a Claude account's): Codex unless something says otherwise.
export function reviewerKind(role, subs) {
  const pin = role.pin ?? subs.reviewer;
  return role.sub?.tool ?? (pin?.email ? 'claude' : pin?.kind ?? 'codex');
}

// Whether Codex runs the reviews of repo `slug`, this one by default: its config §3 codex-review is `yes` and its
// reviews subscription is a Codex one.   -> { sub: that subscription, or null for the caller's own login } | null
export function codexReviews(slug = null) {
  try {
    if ((slug ? E.repoPermission(slug, 'codex-review') : E.permission('codex-review')) !== 'yes') return null;
    const subs = withBenchGo(readSubscriptions(E.subscriptionsPath()), E.benchGoKeyFile());
    const role = repoRole(subs, slug ?? E.repoSlug(), 'reviews', numbered(subs));
    return reviewerKind(role, subs) === 'codex' ? { sub: subs.exists ? role.sub : null } : null;
  } catch { return null; }
}

// Whether the desk-review `body` says, as verdict.mjs words its heading, that Codex did not read the diff.
export const codexUnread = (body) => /\bcodex did not read the diff\b/.test(parseVerdict(String(body ?? ''))?.heading ?? '');

// The repo's shadow reviews (shadow-review.mjs), each a local review of a cloud session's PR.
export function shadowsAt(head, slug = null) {
  try {
    const items = JSON.parse(readFileSync(join(E.batchPaths(slug ?? E.repoSlug()).state, 'shadow-review.json'), 'utf8')).items;
    return Object.values(items ?? {}).filter((i) => i.head === head);
  } catch { return []; }
}

// Why the clean desk-review `body`, posted at `sha`, holds its PR for want of a Codex seat, or null. A shadow
// review whose Codex seat read that head counts as one, and AUTOPILOT_ALLOW_NO_CODEX accepts a review without.
export function seatMissing(body, sha, slug = null) {
  if (!codexUnread(body) || process.env.AUTOPILOT_ALLOW_NO_CODEX || !codexReviews(slug)) return null;
  if (shadowsAt(sha, slug).some((i) => i.codex_at === sha)) return null;
  return `its clean review at ${String(sha).slice(0, 9)} ran with no Codex seat, and config §3 codex-review is yes, so it merges only once Codex has read that head`;
}
