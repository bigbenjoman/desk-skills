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
// command quoted as refused or denied is named as quoted.
const LACKED = [
  [/\bgh workflow run\b|\bworkflow[- _]dispatch\b/i, () => 'workflow dispatch (gh workflow run)'],
  [/§3 `?([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`?/, (m) => `§3 ${m[1]}`],
  [/`([^`\n]{1,60})`[^.\n]{0,40}?\b(?:refused|denied|not (?:allowed|granted|permitted))\b/i, (m) => m[1].trim()],
  [/\b(?:refused|denied|not (?:allowed|granted|permitted))\b[^.\n`]{0,30}?`([^`\n]{1,60})`/i, (m) => m[1].trim()],
  [/\bpython3?\b[^.\n]{0,40}?\b(?:refused|denied|not (?:allowed|granted|permitted))\b|\b(?:refused|denied)\b[^.\n]{0,30}?\bpython3?\b/i, () => 'python'],
  [/\b(?:secrets?|credentials?|api[- ]keys?|tokens?)\b[^.\n]{0,60}?\b(?:missing|lack|needed|needs|required|not set|refused|denied|unset)\b|\b(?:no|missing|needs?|lacks?|without)\b[^.\n]{0,20}?\b(?:secrets?|credentials?|api[- ]keys?)\b/i, () => 'secrets'],
  [/\bsign(?:ed)?[- ]?in\b|\blog(?:ged)?[- ]?in\b|\bnot (?:signed|logged) in\b|\bre-?auth(?:enticate)?\b/i, () => 'sign-in'],
  [/\b(?:live|interactive) (?:Claude )?session\b/i, () => 'a live Claude session'],
];
const CAPABILITY = /\b(?:not granted|does not grant|denied|refused|not (?:allowed|permitted)|permission)\b/i;

// The capability a park's question names as lacking, or null where it names none.
export function lackedOf(question) {
  const q = String(question ?? '');
  for (const [re, name] of LACKED) {
    const m = re.exec(q);
    if (m) return name(m);
  }
  return null;
}

const DUPLICATE = /\bduplicate[sd]?\b|\bsuperseded\b|\balready (?:done|fixed|merged|shipped|covered)\b|\bcovered by (?:PR\s*#?\d+|#\d+|[A-Z][A-Z0-9]*-\d+)/i;
const DISK = /\bENOSPC\b|\bno space left\b|\bdisk (?:full|floor|space)\b|\bout of disk\b|\/tmp\b|\btmpfs\b/i;
const FIX_CAP = /\bout of fix tries\b|\bfix[- ]tr(?:y|ies)\b[^.\n]{0,40}?\b(?:cap|limit|spent|used up|exhausted|ran out)\b/i;
const APPROVAL = /\bapprov(?:e|al|ed|ing)\b|\bsign[- ]?off\b|\bsigned off\b/i;
const CI = /\bCI\b|\bchecks? (?:pending|running|queued|still running)\b|\bwait(?:s|ing)? (?:on|for) (?:CI|the checks?|run \d+)\b|\bred on (?:the )?(?:base|default branch|main)\b/i;

// A park's cause and, for a human-capability one, what it lacked: { cause, lacks } (lacks null for any
// other cause, or where nothing names it). `park` is its record or what it is written from:
// { question, kind, class, lacks } (`lacks` the worker's own, which wins over the question's text).
export function parkCauseOf(park) {
  const q = String(park?.question ?? '');
  const own = typeof park?.lacks === 'string' && park.lacks.trim() ? park.lacks.trim() : null;
  const cause = own ? HUMAN_CAPABILITY
    : asksApproval(q) ? 'approval'
      : DUPLICATE.test(q) ? 'duplicate or superseded'
        : DISK.test(q) ? 'disk or tmp'
          : FIX_CAP.test(q) ? 'fix-try cap'
            : lackedOf(q) || CAPABILITY.test(q) ? HUMAN_CAPABILITY
              : APPROVAL.test(q) ? 'approval'
                : park?.class === 'base red' || CI.test(q) ? 'CI'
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
