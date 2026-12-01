// Why a ticket parked, as one of a few causes desk can act on, and for a park that needed a human
// capability (a secret, a command the worker is refused, a sign-in), what the worker lacked. Each park
// record carries both from when it is written (queue-writer.mjs newPark). The lacked capability is the
// one the worker named in its park file's `lacks` where it set one; otherwise it is read from the
// park's question, which is all a park written before that field has.
import { asksApproval } from './batch-state.mjs';

export const HUMAN_CAPABILITY = 'human capability';
export const PARK_CAUSES = Object.freeze([HUMAN_CAPABILITY, 'product decision', 'disk or tmp', 'duplicate or superseded', 'approval', 'CI',
  'fix-try cap', 'dependency wait', 'other']);

// What a question says the worker lacked, the first that matches, as the name the report shows. A
// command quoted as refused or denied is named as quoted. Each has a level (parkCauseOf):
// - `strong`: a refusal, or a command or §3 worker row only a refusal parks on, enough alone to make
//   the park a human capability, even ahead of a call the person is asked for;
// - `lack`: a secret, a sign-in or a session phrased as missing or needed, which no product question
//   about the thing itself says, so it makes one once the question asks for no call;
// - `word`: the bare thing (a login, an API key), which a product question may hold too, so it makes
//   one only where the park is not the person's call or the worker speaks of itself.
const SECRET = String.raw`\b(?:secrets?|credentials?|api[- ]keys?|tokens?)\b`;
const LACKED = [
  [/\bgh workflow run\b/i, () => 'workflow dispatch (gh workflow run)', 'strong'],
  [/\bworkflow[- _]dispatch\b/i, () => 'workflow dispatch (gh workflow run)', 'word'],
  [/§3 `?([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`?/, (m) => `§3 ${m[1]}`, 'strong'],
  [/`?\b(worker-[a-z0-9]+(?:-[a-z0-9]+)*)\b`?[^.\n]{0,20}?(?:\((?:no|ask)\)|\bis (?:no|ask|not yes)\b|\bnot granted\b)/, (m) => `§3 ${m[1]}`, 'strong'],
  [/`([^`\n]{1,60})`[^.\n]{0,40}?\b(?:refused|denied|not (?:allowed|granted|permitted))\b/i, (m) => m[1].trim(), 'strong'],
  [/\b(?:refused|denied|not (?:allowed|granted|permitted))\b[^.\n`]{0,30}?`([^`\n]{1,60})`/i, (m) => m[1].trim(), 'strong'],
  [/\bpython3?\b[^.\n]{0,40}?\b(?:refused|denied|not (?:allowed|granted|permitted))\b|\b(?:refused|denied)\b[^.\n]{0,30}?\bpython3?\b/i, () => 'python', 'strong'],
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

// A park's cause and, for a human-capability one, what it lacked: { cause, lacks } (lacks null for any
// other cause, or where nothing names it). `park` is its record or what it is written from:
// { question, kind, class, lacks } (`lacks` the worker's own, which wins over the question's text).
// From the text alone, only a strong match (a refused command quoted, gh workflow run, a §3 key or
// worker row) makes a human capability ahead of a call the person is asked for. Once the question asks
// for no call, refusal words or a lack phrased as one make it a human capability on their own, whatever
// its class (parkClass classes any refusal and any question ending in ? a missing decision). A bare
// word (a login, an API key) makes one only in a park not classed a missing decision, or where the
// worker speaks of itself.
export function parkCauseOf(park) {
  const q = String(park?.question ?? '');
  const own = typeof park?.lacks === 'string' && park.lacks.trim() ? park.lacks.trim() : null;
  const weak = REFUSAL.test(q) || firstLacked(q, 'lack') != null
    || (firstLacked(q, 'word') != null && (WORKER.test(q) || park?.class !== 'missing decision'));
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

// The cause of a park interval stuck-time recorded before intervals carried one, from its stuck cause
// (`park: <kind> (<class>)`), read as a park of that kind and class with no question; null for a stuck
// cause that is not a park's kind.
export const causeOfStuck = (stuck) => {
  const m = /^park: ([^(]*?)(?: \((.*)\))?$/.exec(String(stuck ?? ''));
  if (!m) return null;
  return parkCauseOf({ question: '', kind: m[1], class: m[2] ?? null }).cause;
};
