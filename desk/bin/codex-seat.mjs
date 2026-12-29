// Whether a clean desk-review still owes its PR a Codex read: in a repo whose reviews Codex runs, a review with
// no Codex seat merges nothing until one has read the diff at that head. The undraft, the merge driver and the
// fix tries all ask it through undraft.mjs verdictAtHead. codex-login.mjs seatWait says when a review sent for
// it would only end the same way.
import { parseVerdict } from '../templates/scripts/desk/review-gate.mjs';
import * as E from './desk-env.mjs';
import { numbered, readSubscriptions, repoRole, withBenchGo } from './logins.mjs';
import { shadowItems } from './shadow-items.mjs';

// The kind of subscription a repo's reviews role `role` (logins.mjs repoRole) is on, also where its pin names
// none (a pin by email is a Claude account's): Codex unless something says otherwise.
export function reviewerKind(role, subs) {
  const pin = role.pin ?? subs.reviewer;
  return role.sub?.tool ?? (pin?.email ? 'claude' : pin?.kind ?? 'codex');
}

// Whether Codex runs this repo's reviews: its config §3 codex-review is `yes` and its reviews subscription is a
// Codex one.
export function codexReviews() {
  try {
    if (E.permission('codex-review') !== 'yes') return false;
    const subs = withBenchGo(readSubscriptions(E.subscriptionsPath()), E.benchGoKeyFile());
    const role = repoRole(subs, E.repoSlug(), 'reviews', numbered(subs));
    return reviewerKind(role, subs) === 'codex';
  } catch { return false; }
}

// Whether the desk-review `body` says, as verdict.mjs words its heading, that Codex did not read the diff.
export const codexUnread = (body) => /\bcodex did not read the diff\b/.test(parseVerdict(String(body ?? ''))?.heading ?? '');

// This repo's shadow reviews of `head`, each a local review of a cloud session's PR.
export const shadowsAt = (head) => Object.values(shadowItems(E.repoSlug())).filter((i) => i.head === head);

// Why the clean desk-review `body`, posted at `sha`, holds its PR for want of a Codex seat, or null. A shadow
// review whose Codex seat read that head counts as one, and AUTOPILOT_ALLOW_NO_CODEX accepts a review without.
export function seatMissing(body, sha) {
  if (!codexUnread(body) || process.env.AUTOPILOT_ALLOW_NO_CODEX || !codexReviews()) return null;
  if (shadowsAt(sha).some((i) => i.codex_at === sha)) return null;
  return `its clean review at ${String(sha).slice(0, 9)} ran with no Codex seat, and config §3 codex-review is yes, so it merges only once Codex has read that head`;
}
