// Why a ticket parked, as one of a few causes desk can act on, and for a park that needed a human
// capability (a secret, a command the worker is refused, a sign-in), what the worker lacked. Each park
// record carries both from when it is written (queue-writer.mjs newPark). The lacked capability is the
// one the worker named in its park file's `lacks` where it set one; otherwise it is read from the
// park's question, which is all a park written before that field has.
import { asksApproval } from './batch-state.mjs';
import { reviewWaitOf } from './review-wait.mjs';

export const HUMAN_CAPABILITY = 'human capability';
// A review waiting on its repo's reviews subscription, at its limit or signed out (review-wait.mjs).
export const REVIEW_WAIT = 'reviews subscription';
export const PARK_CAUSES = Object.freeze([HUMAN_CAPABILITY, 'product decision', 'disk or tmp', 'duplicate or superseded', 'approval', 'CI',
  'fix-try cap', 'dependency wait', REVIEW_WAIT, 'other']);

// What a question says the worker lacked, the first that matches, as the name the report shows. A
// command quoted as refused or denied is named as quoted. Each has a level (parkCauseOf):
// - `strong`: a refusal, or a command or §3 worker row only a refusal parks on, enough alone to make
//   the park a human capability, even ahead of a call the person is asked for;
// - `lack`: a secret, a sign-in or a session phrased as missing or expired, which counts as refusal
//   words do: once the question asks for no call, in a statement, or in a question where the worker
//   speaks of itself, names its own side as what is refused or lacking, or asks the person to supply
//   what it lacks (parkCauseOf);
// - `word`: the bare thing (a login, an API key), which a product question may hold too, so it makes
//   one only where the park is not the person's call, or the worker speaks as above.
const SECRET = String.raw`\b(?:secrets?|credentials?|api[- ]keys?|tokens?)\b`;
// A secret-shaped environment variable (a key, token, secret or password) not set: never any upper-case
// name, which a product question holds too ("Subscriptions in PAST_DUE …", "NEXT_PUBLIC_BANNER_TEXT is empty").
const ENV_LACK = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?)\b[^.\n]{0,30}?\b(?:not set|unset|missing|empty|blank)\b/;
const LACKED = [
  [/\bgh workflow run\b/i, () => 'workflow dispatch (gh workflow run)', 'strong'],
  [/\bworkflow[- _]dispatch\b/i, () => 'workflow dispatch (gh workflow run)', 'word'],
  [/§3 `?([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`?/, (m) => `§3 ${m[1]}`, 'strong'],
  [/`?\b(worker-[a-z0-9]+(?:-[a-z0-9]+)*)\b`?[^.\n]{0,20}?(?:\((?:no|ask)\)|\bis (?:no|ask|not yes)\b|\bnot granted\b)/, (m) => `§3 ${m[1]}`, 'strong'],
  [/`([^`\n]{1,60})`[^.\n]{0,40}?\b(?:refused|denied|not (?:allowed|granted|permitted))\b/i, (m) => m[1].trim(), 'strong'],
  [/\b(?:refused|denied|not (?:allowed|granted|permitted))\b[^.\n`]{0,30}?`([^`\n]{1,60})`/i, (m) => m[1].trim(), 'strong'],
  [/\bpython3?\b[^.\n]{0,40}?\b(?:refused|denied|not (?:allowed|granted|permitted))\b|\b(?:refused|denied)\b[^.\n]{0,30}?\bpython3?\b/i, () => 'python', 'strong'],
  [ENV_LACK, () => 'secrets', 'lack'],
  [new RegExp(`${SECRET}[^.\\n]{0,60}?\\b(?:missing|lacking|not set|refused|denied|unset)\\b|\\b(?:no|missing|lacks?|lacking|without)\\b[^.\\n]{0,20}?${SECRET}`, 'i'), () => 'secrets', 'lack'],
  [new RegExp(`${SECRET}[^.\\n]{0,60}?\\b(?:needed|needs|required)\\b|\\bneeds?\\b[^.\\n]{0,20}?${SECRET}`, 'i'), () => 'secrets', 'word'],
  [/\bnot (?:signed|logged) in\b|\bre-?auth(?:enticate)?\b|\bauth login\b|\b(?:session|login|token) (?:has )?expired\b/i, () => 'sign-in', 'lack'],
  [/\bsign(?:ed)?[- ]?in\b|\blog(?:ged)?[- ]?in\b/i, () => 'sign-in', 'word'],
  [/\b(?:needs?|requires?|lacks?|without) an? (?:live|interactive) (?:Claude )?session\b/i, () => 'a live Claude session', 'lack'],
  [/\b(?:live|interactive) (?:Claude )?session\b/i, () => 'a live Claude session', 'word'],
];
// Refusal wording: a step the worker was refused, whatever it names. Never the bare word permission,
// which a product question about user permissions holds.
const REFUSAL = /\b(?:not granted|does not grant|denied|refused|not (?:allowed|permitted))\b|\black(?:s|ing)? (?:the )?permissions?\b|\bno permission\b/i;

const firstLacked = (q, only = null) => {
  for (const [re, name, level] of LACKED) {
    if (only && level !== only) continue;
    const m = re.exec(q);
    if (m) return name(m);
  }
  return null;
};

// The capability a park's question names as lacking, or null where it names none.
export const lackedOf = (question) => firstLacked(String(question ?? ''));

const DUPLICATE = /\bduplicate[sd]?\b|\bsuperseded\b|\balready (?:done|fixed|merged|shipped|covered)\b|\bcovered by (?:PR\s*#?\d+|#\d+|[A-Z][A-Z0-9]*-\d+)/i;
const DISK = /\bENOSPC\b|\bno space left\b|\bdisk (?:full|floor|space)\b|\bout of disk\b|\/tmp\b|\btmpfs\b/i;
const FIX_CAP = /\bout of fix tries\b|\bfix[- ]tr(?:y|ies)\b[^.\n]{0,40}?\b(?:cap|limit|spent|used up|exhausted|ran out)\b/i;
const APPROVAL = /\bapprov(?:e|al|ed|ing)\b|\bsign[- ]?off\b|\bsigned off\b/i;
// A question asking the person for a call: it opens as one, or names a product, design or copy call.
const CALL = /^\s*(?:should|which|what|do (?:we|you)|does|would|how should|is it (?:ok|okay|fine))\b|\b(?:product|design|copy|legal|pricing) (?:call|decision|question|ruling)\b/i;
const CI = /\bCI\b|\bchecks? (?:pending|running|queued|still running)\b|\bwait(?:s|ing)? (?:on|for) (?:CI|the checks?|run \d+)\b|\bred on (?:the )?(?:base|default branch|main)\b/i;

// The question speaks from the worker's side: of itself, its host or its worktree. Never a bare I, me,
// my or here, which a product question holds too ("Keep remember-me on the login page?").
const WORKER = /\bI(?:'m|'ve| am| was| have| need| lack| cannot| can't| could not| couldn't| do not| don't)\b|\b(?:to|for) me\b|\bmy (?:env(?:ironment)?|worktree|permission mode|settings|session|shell|sandbox|host)\b|\bthis (?:host|machine|worktree|worker|session)\b/i;

// A clause whose subject is the worker's side (a tool it runs, its push, its worktree or env), opening
// the clause and then said to be refused or lacking: "gh is not logged in", "The push was refused",
// "gh auth token has expired", "git push denied". Only as the clause's subject: a product question
// naming one elsewhere ("Could guests who are not allowed to deploy see the Vercel button?", "Show the
// push notification prompt to visitors not logged in?") is about the product's users, not the worker.
const BOUNDARY = String.raw`[.:;,!?\n—–]|\s-\s`;
const SIDE_LACK = new RegExp(String.raw`(?:^|${BOUNDARY})\s*(?:the |my |our |this )?` +
  String.raw`(?:gh|git|docker|codex|pnpm|npm|yarn|bun|uv|pip|psql|aws|gcloud|vercel|desk-jira|desk-env|push(?!\s+notifications?\b)|pushing|worktree|runner|sandbox|shell|env(?:ironment)?(?: file)?|\.env)\b` +
  String.raw`[^.:;,!?\n—–]{0,30}?\b(?:(?:is|was|are|were|has|have|had|got|gets)(?: (?:been|still|now))*\s+)?` +
  String.raw`(?:not (?:signed in|logged in|authenticated|granted|allowed|permitted|set)|refused|denied|missing|expired|unset|blank|empty)\b`, 'i');
// After a lack (a secret or sign-in missing or expired), a later clause asking the person, as you or
// please, to supply it: "the STRIPE api key is missing: can you add it?", "The Sentry auth token has
// expired: can you re-issue it?". Only a verb that supplies a credential, with it or the credential as
// its object, or a sign-in of the person's own. A bare imperative is an option a product question
// offers ("…, generate one automatically or show an error?"), never a request.
const SUPPLY = new RegExp(String.raw`^[^.:;,!?\n—–]*?(?:${BOUNDARY})\s*(?:(?:can|could|would|will) you (?:please )?|please )` +
  String.raw`(?:(?:add|set|provide|grant|re-?issue|rotate|renew|refresh|regenerate|generate|create|share|paste|put|give me)\s+` +
  String.raw`(?:it|one|them|that|a new one|(?:the|a|my|a new) (?:new )?(?:[\w-]+ ){0,2}(?:keys?|tokens?|secrets?|credentials?|passwords?))\b` +
  String.raw`|(?:sign|log)(?: me)? (?:back )?in\b|re-?auth(?:enticate)?\b)`, 'i');
// A lack that is the product's: a user of the product owning it ("When a user's token has expired",
// "for customers", "users without an API key"), or the thing lacked a screen's part ("The API key field
// is missing from the settings page"). Only in those positions: "OAuth client secret", "the Azure
// tenant's token" or "missing from the Vercel settings page" name the worker's own credential, so a
// client or tenant is never a product user here, and where a credential lives is never a screen part.
const PEOPLE = String.raw`(?:user|customer|visitor|guest|member|merchant|subscriber)`;
const PRODUCTS = new RegExp(String.raw`\b${PEOPLE}(?:'s|’s|s'|s’)(?=\s)|\b(?:for|of) (?:the |our |a |all |new )?${PEOPLE}s?\b|\b${PEOPLE}s? (?:without|with no|have no|has no|lacking)\b` +
  String.raw`|${SECRET}\s+(?:fields?|inputs?|buttons?|columns?|tabs?|sections?|links?|labels?|banners?|modals?|dialogs?|forms?)\b`, 'i');
// A product user as a clause's subject ("When a user returns after a week, …", "If a customer is
// missing an API key, …", "users cannot pay") or before a comma ("For customers, the API key is
// missing"), read across the sentence's commas. Never a user word naming a credential ("the Slack user
// token", "the API key for the test user") or a noun's modifier ("The customer portal's key").
const OWNER = new RegExp(String.raw`(?:(?:^|,)\s*|\b(?:when|if|once|after|before|while|unless|until|whenever|because|since)\s+)` +
  String.raw`(?:(?:the|a|an|our|each|every|any|all|some|new|existing)\s+)?${PEOPLE}s?\b(?!['’]|\s+(?:[\w-]+\s+)?(?:keys?|tokens?|secrets?|credentials?|passwords?|ids?|portals?)\b)` +
  String.raw`|\b${PEOPLE}s?\s*,`, 'i');
const lackThenSupply = (q) => LACKED.some(([re, , level]) => {
  if (level !== 'lack') return false;
  const m = re.exec(q);
  if (!m) return false;
  const end = m.index + m[0].length;
  const s = SUPPLY.exec(q.slice(end));
  if (!s) return false;
  const before = q.slice(0, m.index);
  const cut = (chars) => Math.max(...[...chars].map((c) => before.lastIndexOf(c))) + 1;
  const upto = end + s[0].length;
  return !PRODUCTS.test(q.slice(cut('.:;,!?\n'), upto)) && !OWNER.test(q.slice(cut('.:;!?\n'), upto));
});
// A park's own words end at its tail of steps not reached.
const NOT_REACHED = /\s*\bNot reached:[\s\S]*$/i;

// A park's cause and, for a human-capability one, what it lacked: { cause, lacks } (lacks null for any
// other cause, or where nothing names it). `park` is its record or what it is written from:
// { question, kind, class, lacks } (`lacks` the worker's own, which wins over the question's text).
// From the text alone, only a strong match (a refused command quoted, gh workflow run, a §3 key or
// worker row) makes a human capability ahead of a call the person is asked for. Once the question asks
// for no call, refusal words or a lack phrased as one make it a human capability in a statement, or in
// a question (ending in ?, its Not reached tail aside) where the worker speaks of itself, opens a clause
// with its own side refused or lacking, or follows a lack by asking the person to supply it: never by
// the class, as parkClass classes any refusal and any question a missing decision.
// So "Could guests who are not allowed to edit see the Edit button?" stays a product decision, and
// "gh is not logged in, can you sign in?" is a human capability. A bare word (a login, an API key)
// makes one only in a statement not classed a missing decision, or where the worker speaks as above.
export function parkCauseOf(park) {
  const q = String(park?.question ?? '');
  const own = typeof park?.lacks === 'string' && park.lacks.trim() ? park.lacks.trim() : null;
  const asked = /\?\s*$/.test(q.replace(NOT_REACHED, ''));
  const speaks = WORKER.test(q) || SIDE_LACK.test(q) || ENV_LACK.test(q) || lackThenSupply(q);
  const weak = ((REFUSAL.test(q) || firstLacked(q, 'lack') != null) && (!asked || speaks))
    || (firstLacked(q, 'word') != null && (speaks || (!asked && park?.class !== 'missing decision')));
  // desk-codex's own question for a review waiting on its subscription is typed before any wording
  // check reads it: its "signed in" or "limit" words are the subscription's, not the worker's lack.
  if (!own && reviewWaitOf(park)) return { cause: REVIEW_WAIT, lacks: null };
  const cause = own ? HUMAN_CAPABILITY
    : asksApproval(q) ? 'approval'
      : DUPLICATE.test(q) ? 'duplicate or superseded'
        : DISK.test(q) ? 'disk or tmp'
          : FIX_CAP.test(q) ? 'fix-try cap'
            : firstLacked(q, 'strong') ? HUMAN_CAPABILITY
              : APPROVAL.test(q) ? 'approval'
                : park?.class === 'base red' ? 'CI'
                  : CALL.test(q) ? 'product decision'
                    : weak ? HUMAN_CAPABILITY
                      : CI.test(q) ? 'CI'
                        : ['hold', 'date'].includes(park?.kind) || park?.class === 'dependency wait' ? 'dependency wait'
                          : park?.class === 'missing decision' ? 'product decision'
                            : 'other';
  return { cause, lacks: cause === HUMAN_CAPABILITY ? own ?? lackedOf(q) : null };
}

// A park's kind and class from its stuck cause (stuck-time.mjs's `park: <kind> (<class>)`), class null
// where it names none; null for a stuck cause that is not a park's.
export const parkOfStuck = (stuck) => {
  const m = /^park: ([^(]*?)(?: \((.*)\))?$/.exec(String(stuck ?? ''));
  return m ? { kind: m[1], class: m[2] ?? null } : null;
};
// The cause of a park interval stuck-time recorded before intervals carried one, from its stuck cause,
// read as a park of that kind and class with no question; null for a stuck cause that is not a park's kind.
export const causeOfStuck = (stuck) => {
  const p = parkOfStuck(stuck);
  return p ? parkCauseOf({ question: '', ...p }).cause : null;
};
