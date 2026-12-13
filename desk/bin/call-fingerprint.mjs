// The fingerprint a control-plane call records of its inputs beside its verdict, so two calls given the
// same ones can be told, and the count of verdicts that repeat (control-plane-report.mjs). It only counts:
// no call is skipped or answered from an earlier one.
import { createHash } from 'node:crypto';

// The version of what a fingerprint covers, recorded with it: two of different versions are never matched.
// Raise it with any change to deciderInputs or timeless, or to what the decider's prompt tells it to do
// (decider.mjs deciderPrompt), which the fingerprint does not read.
export const FINGERPRINT_VERSION = 1;

const UNIT = '(?:s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|weeks?)\\b';
const SPAN = `\\d+(?:\\.\\d+)? ?${UNIT}(?: ?\\d+ ?${UNIT})*`;
const CLOCK = [
  [/\b\d{4}-\d\d-\d\d(?:[T ]\d\d[:-]\d\d(?:[:-]\d\d(?:[.-]\d+)?)?(?: ?(?:Z|UTC)\b|[+-]\d\d:?\d\d)?)?/g, '<time>'],
  [/\b(at|by|from|since|until) \d\d?:\d\d(?::\d\d)?\b/g, '$1 <time>'],
  // An age by the words a pass gives one (`push for 47 minutes`), or by the start time after it.
  [new RegExp(`\\b((?:idle|parked|running|waited|waiting)(?: for)?|(?:failing|green|push|red) for) ${SPAN}`, 'g'), '$1 <age>'],
  [new RegExp(`\\bfor ${SPAN}(?=, since\\b)`, 'g'), 'for <age>'],
  [new RegExp(`\\b${SPAN} (after|ago|later|old)\\b`, 'g'), '<age> $1'],
];
// `text` with each time, date and age in it blanked, as a pass rewords those while nothing else changes. A
// limit it names (`within 24 hours`, `keep logs for 30 days`) stays. For text a pass writes or a park asks,
// never what the person answered or a condition to read, where the date is the point.
export const timeless = (text) => CLOCK.reduce((s, [re, to]) => s.replace(re, to), String(text ?? '').trim());

// The text of an item (decider.mjs deciderItems) without its ageing marker, which is how long it has been parked.
const textOf = (i) => timeless(i.plain ?? i.text);
// Items in one order whatever order a pass listed them in. Not by id: a line with no class has its whole
// text in its id, ages included.
const byItem = (i) => JSON.stringify([i.ticket, i.kind, textOf(i)]);
export const inOrder = (items) => [...items].sort((a, b) => (byItem(a) < byItem(b) ? -1 : byItem(a) > byItem(b) ? 1 : 0));

// What a decider's verdict rests on: the items as its prompt gives them, less their ids, the recovery
// rules, and what it may do (config §3 rows, the batches it may move a ticket to, and its state folder,
// the one batch it acts on). The pass report is left out, with when each thing was listed, parked or
// answered, and so is what the session reads for itself with its tools, which is not known when it starts.
export function deciderInputs({ state = null, items, rules, webRead = false, targets = [], judgement = null }) {
  return {
    items: inOrder(items).map((i) => ({
      ticket: i.ticket, kind: i.kind, lane: i.lane ?? null, state: i.state ?? null, base: i.base ?? null, text: textOf(i),
      clears: i.clears ?? null, restate: i.restate ?? null,
      gate: i.gate ? { asked: !!i.gate.asked, why: timeless(i.gate.why) } : null,
      questions: i.questions ?? [],
      prev: i.prev?.question ? { round: i.round ?? null, question: timeless(i.prev.question) } : null,
      answers: (i.answers ?? []).map((a) => a.text),
    })),
    rules: String(rules ?? '').trim(),
    may: { state, judgement: judgement === 'yes', webRead: !!webRead, targets: targets.map((b) => `${b.word} ${b.base}`).sort() },
  };
}

// What a decider call records of its inputs: { fingerprint, fingerprint_version }.
export const deciderFingerprint = (call) => ({
  fingerprint: createHash('sha256').update(JSON.stringify(deciderInputs(call))).digest('hex').slice(0, 16), // cut-ok: a hash
  fingerprint_version: FINGERPRINT_VERSION,
});

// The calls `calls` ({ caller, at, fingerprint, version, verdict }) made in `window`, counted per caller:
//   first      no earlier call of the caller's had its fingerprint at its version
//   repeats    one had, in the window or before it, and of those:
//     same       its verdict is the latest earlier one's
//     changed    it is not
//     unjudged   it or every earlier one left no verdict, so there is nothing to compare
//   unknown    it recorded no fingerprint or no version, so nothing says whether it repeats
export function repeatVerdicts(calls, { from, to }) {
  const out = new Map();
  const verdicts = new Map();
  for (const c of [...calls].sort((a, b) => a.at - b.at)) {
    const told = c.fingerprint != null && c.version != null;
    const key = JSON.stringify([c.caller, c.version, c.fingerprint]);
    const verdict = c.verdict == null ? null : JSON.stringify(c.verdict);
    const repeat = told && verdicts.has(key);
    const last = repeat ? verdicts.get(key) : null;
    if (told) verdicts.set(key, verdict ?? last);
    if (!(c.at >= from && c.at < to)) continue;
    if (!out.has(c.caller)) out.set(c.caller, { caller: c.caller, calls: 0, first: 0, repeats: 0, same: 0, changed: 0, unjudged: 0, unknown: 0 });
    const n = out.get(c.caller);
    n.calls += 1;
    if (!told) n.unknown += 1;
    else if (!repeat) n.first += 1;
    else {
      n.repeats += 1;
      n[verdict == null || last == null ? 'unjudged' : verdict === last ? 'same' : 'changed'] += 1;
    }
  }
  return [...out.values()];
}
