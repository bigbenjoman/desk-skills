// A requirement gap only the person's own comment can accept: one a review tags as the person's call
// (desk-review phase-5-requirements.md) whose recommendation is to accept it. A PR comment or review
// from the §1 GitHub handle naming its criterion and accepting it is what settles it ("A gap the person
// accepted"), so no default, decider or worker applies it for them: the person is given a ready comment
// to post themselves, and the next pass that reads one from their handle sends the PR to a worker that
// records the acceptance in the review's verdict (fix-tries.mjs gapsFix).
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

// The tag a review puts on a gap only the person can settle.
export const personsCall = (gap) => /PERSON['’]S CALL/.test(String(gap ?? ''));
// Words that accept a gap. "acceptance" is not one: an acceptance test is a change a worker makes.
const ACCEPTS = /\baccept(?:s|ed|ing)?\b/i;

// The option a tagged gap ends with (`Recommended: <option>`), or null where it names none. Only the
// bold around the label and the emphasis around the whole option go: the option is kept as written.
export function recommendedOf(gap) {
  const s = String(gap ?? '');
  const at = [...s.matchAll(/\bRecommended:/gi)].at(-1);
  const option = !at ? '' : s.slice(at.index + at[0].length).replace(/^(\*\*|__)/, '').trim()
    .replace(/\s*\.$/, '').replace(/^(\*\*|__|[*_`])(.+)\1$/, '$2').trim();
  return option && !/^(none|no recommendation|n\/a)\b/i.test(option) ? option : null;
}

// Whether a gap a review lists is one only the person's own comment can accept.
export const acceptOnly = (gap) => personsCall(gap) && ACCEPTS.test(recommendedOf(gap) ?? '');

// The option a question marks as its pick: its `Recommended: <option>`, else the option written just
// before "(recommended)", as a park's question puts it.
const pickOf = (text) => recommendedOf(text) ?? /([^,;:?()]+)\(recommended\)/i.exec(String(text ?? ''))?.[1].trim() ?? null;
// Talk of accepting, "acceptance" included, but not an acceptance test or the acceptance criteria.
const ACCEPT_TALK = /\baccept(?:s|ed|ing|ance)?\b(?!\s+(?:tests?|specs?|criteri))/i;
// A pick that only says yes to what the question proposes, so the question's own words say what it does.
const BARE_YES = /^(?:yes|y|ok|okay|post(?: it)?|go(?: ahead)?|approve|proceed|confirm|do it)\b/i;
// Whether a question (an ask, a park, a pass line) puts such a gap's acceptance up as its pick: it names
// a review gap (or a criterion on a PR), and `chose` (by default, the text's own pick) accepts it, or
// only says yes to a question about accepting it ("Post the acceptance of gap AC2 for the person?" yes).
export function acceptCall(text, chose = pickOf(text)) {
  const s = String(text ?? ''), c = String(chose ?? '').trim();
  const gap = personsCall(s) || /\b(?:requirement|review) gaps?\b/i.test(s) || (/\bAC\s?\d+\b/i.test(s) && /\bPR\b|pull request|#\d+/i.test(s));
  return gap && (ACCEPTS.test(c) || (ACCEPT_TALK.test(s) && BARE_YES.test(c)));
}

// A tagged gap's parts: its criterion's label (`AC2`), the criterion it quotes, and what is open.
export function gapParts(gap) {
  const s = String(gap ?? '').replace(/^[\s>*-]*/, '').replace(/^PERSON['’]S CALL\s*[·:-]?\s*/, '');
  const ac = /\bAC\s?(\d+)\b/i.exec(s);
  const criterion = /"([^"]+)"|“([^”]+)”/.exec(s);
  const rest = s.replace(/\s*Recommended:.*$/is, '');
  const dash = rest.search(/\s[—–]\s/);
  return {
    ac: ac ? `AC${ac[1]}` : null,
    criterion: criterion ? (criterion[1] ?? criterion[2]) : null,
    open: (dash < 0 ? '' : rest.slice(dash + 3)).replace(/\s+/g, ' ').trim().replace(/[.;]$/, '') || null,
  };
}

// What a comment names a gap by: its label, else its criterion.
const nameOf = (p) => p.ac ?? (p.criterion ? `"${p.criterion}"` : null);
// Whether a gap has a label or a quoted criterion, so a comment on the PR can name it.
export const nameable = (gap) => nameOf(gapParts(gap)) != null;
// A gap as a line names it: its label (AC3, DoD2), else its quoted criterion.
export const gapName = (gap) => nameOf(gapParts(gap)) ?? 'a gap';
// The ticket's Decisions entry text for gaps desk accepted itself (agentSettles) on PR #n. It reads as a
// scope ruling whatever names the gaps, so a gap named by its quoted criterion gets its entry too.
export const agentRuling = (gaps, n) => `${gaps.map(gapName).join(', ')} accepted as built on PR #${n}, on the review's recommendation: a scope ruling desk settled (DS-1460)`;
// Whether `body` names `gap`, by its label or its quoted criterion.
const names = (gap, body) => {
  const p = gapParts(gap);
  return !!((p.ac && new RegExp(`\\b${p.ac.replace(/(\d+)$/, '\\s?$1')}\\b`, 'i').test(body)) || (p.criterion && body.includes(p.criterion)));
};
// desk's own reviews and replies, which post under the same handle and quote each gap.
const deskReview = (body) => /^\s*<!-- desk-review/.test(body);
const by = (x, me) => String(x?.author?.login ?? '').toLowerCase() === me;
// The gaps of `gaps` that a comment or review by `handle` names at any time, whatever it says: accepted,
// refused, asked about or answered through desk-needs-you. desk's own reviews and replies are not the
// person's words. `items` as acceptanceOn takes them.
export function spokenFor(gaps, items, { handle }) {
  const me = String(handle ?? '').toLowerCase();
  const said = (items ?? []).filter((x) => by(x, me) && !deskReview(String(x?.body ?? ''))).map((x) => String(x.body));
  return me ? gaps.filter((g) => said.some((body) => names(g, body))) : [];
}

// The comment the person posts to accept `gaps`, naming each one's criterion.
export function acceptComment(gaps) {
  const lines = gaps.map(gapParts).map((p) => `- ${[p.ac, p.criterion ? `"${p.criterion}"` : null].filter(Boolean).join(': ') || 'the gap'}`);
  return [`I accept ${gaps.length === 1 ? 'this requirement gap as it stands' : 'these requirement gaps as they stand'} on this PR:`, ...lines].join('\n');
}

// The lines of a PR's body naming each gap's criterion label, keyed by label (`AC2`), at most three
// each: the evidence already on the PR (acceptNeed, grantComment).
export function evidenceIn(body, gaps) {
  const acs = [...new Set(gaps.map((g) => gapParts(g).ac).filter(Boolean))];
  const lines = String(body ?? '').split(/\r?\n/).map((l) => l.replace(/^[\s>*|#-]+/, '').replace(/\s*\|\s*/g, ' | ').trim()).filter((l) => l && !/^<!--/.test(l));
  return Object.fromEntries(acs.map((ac) => [ac, lines.filter((l) => new RegExp(`\\b${ac.replace(/(\d+)$/, '\\s?$1')}\\b`, 'i').test(l)).slice(0, 3)])); // cut-ok: a list of lines
}

// Text quoted inside the comment, so acceptanceOn reads none of it as the person's own words: its quote
// marks made plain, on one line, wrapped in curly quotes.
const quoted = (s) => `“${String(s).replace(/["“”]/g, "'").replace(/\s+/g, ' ').trim()}”`;
// The acceptance desk posts as the §1 GitHub handle under config §3 accept-review-gaps: the ready comment
// (acceptComment), with what the review found for each gap and the PR body's lines naming its criterion
// (`evidence`, evidenceIn) quoted under it, and a last line saying desk posted it under that row. It
// quotes only what is already on the PR. `footer` is that last line: GRANTED, or AGENT_SETTLED.
export function grantComment(gaps, evidence = {}, footer = GRANTED) {
  const [head, ...lines] = acceptComment(gaps).split('\n');
  const each = gaps.map(gapParts).flatMap((p, i) => {
    const ev = (p.ac && evidence[p.ac]) || [];
    return [lines[i], ...(p.open ? [`  - The review found: ${quoted(p.open)}`] : []), ...(ev.length ? [`  - The PR's evidence for it: ${ev.map(quoted).join('; ')}`] : [])];
  });
  return [head, ...each, '', footer].join('\n');
}
// grantComment's last line, which marks a comment as desk's post under the grant, whichever account it
// went up under.
export const GRANTED = "Posted by desk under this repo's config §3 accept-review-gaps, which lets it accept a review gap the review recommends accepting.";
// The last line of the acceptance desk posts with config §3 accept-review-gaps unset, for a gap whose
// settling needs nothing only the person has (agentSettles). DS-1460.
export const AGENT_SETTLED = "Posted by desk: the review recommends accepting this gap and settling it needs no access, money, legal or product call beyond the ticket's text, so desk settled it as recommended (config §3 accept-review-gaps is unset; set it to no to have these come to you).";
// Whether a comment is one desk posted accepting gaps, under the grant or on its own recommendation.
export const deskAccepted = (body) => String(body ?? '').includes(GRANTED) || String(body ?? '').includes(AGENT_SETTLED);
// How the first line ends in the comment desk-needs-you posts for a ruling on a PR's review gaps, the
// person's own or the decider's take (needs-you.mjs prComment): desk wrote that comment either way.
export const VIA_NEEDS_YOU = 'recorded through desk-needs-you';
// How the PR comments desk-needs-you posts on open review feedback end (feedback-options.mjs): accepting a
// finding with no thread as built, and handing the feedback to a reviewer. Desk wrote each, whoever picked it.
export const ACCEPT_TEXT = 'Accepted as built: the person read this finding and is keeping the code as it is. Recorded through desk-needs-you.';
export const HAND_END = 'Handed to you through desk-needs-you: your review settles it.';

// What a gap can name that only the person has, past the ask categories (decisions.mjs askCategoryIn:
// money, legal, production keys and credentials, customer copy, facts only they hold): access to
// something, or a product call. Broad on purpose, as ASK_TERMS is: a false match costs one question.
const PERSON_ONLY = /\baccess\b|\bproduct[- ](?:calls?|decisions?|owners?|managers?|questions?|sign[- ]?off)\b|\bsign[- ]?off\b/i;
// Whether desk may settle an accepting gap (acceptOnly) on the review's own recommendation, with no
// grant: it names no ask category and nothing else only the person has (PERSON_ONLY). `askIn` is
// decisions.mjs askCategoryIn, passed in so this file stays free of its imports. DS-1460 AC1, AC3.
export const agentSettles = (gap, askIn) => acceptOnly(gap) && !askIn(gap) && !PERSON_ONLY.test(String(gap ?? ''));

// That comment as one command the person runs: `gh pr comment`, its body single-quoted for the shell.
export const acceptCommand = (pr, repo, gaps) => `gh pr comment ${pr} --repo ${repo} --body '${acceptComment(gaps).replace(/'/g, `'\\''`)}'`;

// Everything the person needs to accept `gaps` on PR `pr` of `repo`, in one place: the PR, the criteria
// to name, the evidence already on it and the ready command. The evidence is what the review found for
// each gap and, where `evidence` (needs-you.mjs prEvidence) has them, the PR body's lines naming its
// criterion; then where on the PR the rest is.
export function acceptNeed(pr, repo, gaps, evidence = {}) {
  const url = `https://github.com/${repo}/pull/${pr}`;
  const each = gaps.map(gapParts).map((p) => {
    const lines = (p.ac && evidence[p.ac]) || [];
    return `${nameOf(p) ?? 'a gap'}${p.ac && p.criterion ? ` ("${p.criterion}")` : ''}${p.open ? `, where the review found: ${p.open}` : ''}${lines.length ? `, and the PR's evidence for it: ${lines.map((l) => `"${l}"`).join(', ')}` : ''}`;
  });
  return `${each.join('; ')}. Only your own comment can accept ${gaps.length === 1 ? 'it' : 'them'}, so desk applies no default; the rest of the evidence is in the PR body's Testing and Evidence sections on ${url} and its checks on ${url}/checks. ` +
    `Post this yourself: ${acceptCommand(pr, repo, gaps)}; the next pass then sends the PR to a worker that records it.`;
}

// A line that accepts, as the ready comment opens ("I accept these requirement gaps …"): "I accept",
// "Accepted" or "Accepting" starting a line. A worker's note that a gap is "left for the person to
// accept" is not one.
const ACCEPT_LINE = /^[\s>*-]*(?:I\s+(?:hereby\s+|also\s+)?accept|I(?:['’]m| am) accepting|Accept(?:ed|ing))\b/im;
// Words that withdraw or limit an acceptance: no script reads a comment holding one, so it stays the
// person's to settle. A criterion quoted in the comment is the ticket's words, not the person's.
const unquoted = (body) => body.replace(/"[^"\n]*"|“[^”\n]*”/g, '');
const REFUSES = /\b(?:not|never|no longer|cannot)\s+(?:\w+\s+){0,2}accept|n['’]t\s+(?:\w+\s+){0,2}accept|\breject|\b(?:but|except)\s+(?:not|for)\b|\bnot\s+(?:yet\b|AC\s?\d)/i;
// Whether an answer accepts a gap by its criterion's label (AC2, DoD1). Such an answer is the person's
// ruling on that criterion wherever it comes from (answer.mjs recordDecision), so it reaches the ticket's
// Decisions, where the next review reads the gap as settled. The entry keeps the answer's words and
// settles every label in them, so free text is never read as one: an answer counts only when every line
// is one of the exact shapes below, with nothing else said. Any remark, limit or condition ("for now",
// "except:", "AC3 fails") leaves it in the briefing, where --decision still records it. DS-1689.
//   I accept AC2[, AC3 and DoD1] [as built] [on this PR][.]        (also "Accepted", "Accepting")
//   I accept these requirement gaps as they stand on this PR:       (acceptComment's first line, or
//   - AC2: "the criterion"                                          "Accepted:", "I accept the following:")
//   - "AC3: the criterion"                                          then bullets naming labels only
const LABEL = /\b(?:AC|DoD)\s?\d+\b/i;
const LABELS = new RegExp(LABEL.source, 'gi');
// A quote holds the ticket's words, not the person's: it reads as the labels inside it, in its quote
// marks, so `"AC2: the badge"` is `"AC2"`, `"the badge"` is `""` and `"AC2 matches AC1"` is `"AC2 AC1"`,
// which no shape takes.
const quotesAsLabels = (s) => s.replace(/"([^"\n]*)"|“([^”\n]*)”/g, (_, a, b) => `"${((a ?? b).match(LABELS) ?? []).join(' ')}"`);
// One accepted label: bare, bare with its criterion quoted after a colon, or the one label of a quote.
const ITEM = `(?:${LABEL.source}(?:\\s*:\\s*"")?|"${LABEL.source}")`;
const RUN = `(${ITEM}(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+|\\s*[&/]\\s*)${ITEM})*)`;
const OPEN = '^[\\s>*-]*(?:I\\s+(?:hereby\\s+|also\\s+)?accept|I(?:[\'’]m| am) accepting|Accept(?:ed|ing))\\b\\s*:?\\s*';
const WHICH = '(?:(?:the|this|these|both)\\s+)?(?:following\\b\\s*)?(?:(?:requirement|review)\\s+)?(?:(?:gaps?|criteri(?:on|a))\\b\\s*)?';
const HOW = '(?:\\s*(?:as\\s+(?:built|is|shipped|delivered|recommended|it\\s+(?:is|stands)|they\\s+(?:are|stand))|(?:on|for|in)\\s+(?:this\\s+PR|(?:PR\\s*)?#\\d+))\\b)*';
const ACCEPTS_LINE = new RegExp(`${OPEN}${WHICH}${RUN}${HOW}\\s*[.!]?\\s*$`, 'i');
const LEADS_LINE = new RegExp(`${OPEN}${WHICH}${HOW}\\s*:\\s*$`, 'i');
const BULLET_LINE = new RegExp(`^[\\s>]*[-*]\\s+${RUN}\\s*$`, 'i');
// The labels an answer accepts, upper-cased, once each, or none unless every line is a shape above.
export function acceptedLabels(text) {
  const s = quotesAsLabels(String(text ?? ''));
  if (REFUSES.test(s)) return [];
  const accepted = new Set();
  let list = false;
  for (const line of s.split(/\r?\n/)) {
    if (!line.trim()) { list = false; continue; }
    const m = (list && BULLET_LINE.exec(line)) || ACCEPTS_LINE.exec(line);
    if (m) {
      for (const l of m[1].match(LABELS)) accepted.add(l.replace(/\s+/g, '').toUpperCase());
      if (!BULLET_LINE.test(line)) list = false;
      continue;
    }
    if (!LEADS_LINE.test(line)) return [];
    list = true;
  }
  return [...accepted];
}
// And the entry, the answer on one line (decisions-change.mjs answerEntry), settles no other label:
// `namedIn` reads its labels as the review will (decisions-change.mjs criteriaNamed), passed in so this
// file stays free of that import.
export function acceptsByLabel(text, namedIn) {
  const accepted = acceptedLabels(text);
  return accepted.length > 0 && namedIn(String(text ?? '').replace(/\s+/g, ' ')).every((c) => accepted.includes(c));
}
// The person's acceptance of any of `gaps` on the PR: the newest comment or review by `handle` posted
// after `since` (the review that listed the gaps) with a line that accepts (ACCEPT_LINE), no words that
// refuse (REFUSES), and a gap's criterion named, by its label or its quoted text. `items`: the PR's comments and reviews as `gh pr view --json comments,reviews`
// gives them. -> { by, at, url, body, gaps } (the gaps it names), or null.
export function acceptanceOn(gaps, items, { handle, since = null }) {
  let found = null;
  for (const a of acceptancesOn(gaps, items, { handle, since })) if (!found || !(Date.parse(found.at) >= Date.parse(a.at))) found = a;
  return found;
}
// Every such acceptance, in the order `items` holds them: acceptanceOn's newest is one of them. The gaps
// any of them names are accepted, so none of those goes to a fix try (fix-tries.mjs acceptedGaps).
export function acceptancesOn(gaps, items, { handle, since = null }) {
  const me = String(handle ?? '').toLowerCase();
  if (!me || !gaps.length) return [];
  const after = Date.parse(since ?? '');
  const found = [];
  for (const x of items ?? []) {
    const at = x?.createdAt ?? x?.submittedAt ?? null;
    const body = String(x?.body ?? '');
    if (!by(x, me) || !ACCEPT_LINE.test(body) || REFUSES.test(unquoted(body)) || deskReview(body)) continue;
    if (!Number.isNaN(after) && !(Date.parse(at ?? '') > after)) continue;
    const these = gaps.filter((g) => names(g, body));
    if (these.length) found.push({ by: x.author.login, at, url: x.url ?? null, body, gaps: these });
  }
  return found;
}

// The person's acceptance as the answer a gaps fix carries (fix-tries.mjs gapsFix): their words, and
// where they are, so the worker's `accepted` entry links them. Which gaps the words accept is the
// worker's reading, as with any gaps call: desk claims none for them.
export const acceptedAnswer = (a) => `${a.body.trim()}\n\n(Posted on the PR by ${a.by} at ${a.at}${a.url ? `: ${a.url}` : ''}. Record as accepted only the gaps these words accept.)`;

// ---- A gap on a ticket done on an open PR: a measurement (PERSON'S CALL · MEASURE) or any other call.
// Its one route that records the answer and moves the PR on is needs-you's: it posts the answer on the
// PR and requeues a worker on the PR that records it (needs-you.mjs gapsAnswer). answer.mjs keeps an
// answer in the briefing or a ticket file no worker on the PR acts on, and queue.mjs requeue restarts
// the ticket, so both name this route instead.

// The env needs-you sets on the answer.mjs it runs itself (digest.mjs answer), so answer.mjs records it
// rather than naming the route it is already on.
export const ANSWER_VIA_ENV = 'DESK_ANSWER_VIA';
// A value for a double-quoted shell word.
const dq = (s) => String(s).replace(/(["\\$`])/g, '\\$1');
// The route as one command for `key` in `repo` (the repo word needs-you lists, `<repo>` when unknown).
export const answerRoute = (key, text = '<answer>', repo = '<repo>') => `node ~/.claude/desk/bin/needs-you.mjs record ${repo} ${key} answer "${dq(text)}"`;
// How the person's call reaches a ticket done on PR `pr` held on review gaps (`held`: fix-tries.mjs
// gapsOnOpenPr), for a refusal to name: gaps only their own comment accepts take that comment (the next
// pass reads it from the PR); any other takes needs-you's answer. `repo` is the GitHub `owner/name`,
// which needs-you takes as the repo word too; `text` the answer given, where there is one.
export function gapsRoute(key, pr, held, { repo = null, text } = {}) {
  if (held.route === 'accept') {
    return `its gaps all recommend accepting them, which only the person's own comment on the PR does: post it from their GitHub account with ${acceptCommand(pr, repo ?? '<owner>/<repo>', held.gaps)}; the next pass reads it and sends the PR to a worker that records it`;
  }
  return `answer them with ${answerRoute(key, text, repo ?? undefined)}, which posts the answer on the PR and requeues a worker on it that records it`
    + (held.draft ? `. Where needs-you lists PR #${pr}'s gaps as ones only the person's own comment accepts, post the ready comment it gives instead` : '');
}
// Evidence a measurement is met by: a run's URL, or a figure.
export const measureEvidence = (s) => /\bhttps?:\/\/\S+|\d/.test(String(s ?? ''));
// The answer recording measured criterion `ac` met by `evidence`, as a worker on the PR records it.
export const measuredAnswer = (ac, evidence) => `${ac}: met. Measured: ${String(evidence).replace(/\s+/g, ' ').trim()}. Record ${ac} as met in the review's verdict, citing this measurement, and undraft once nothing else holds the PR.`;

// accept-gaps.mjs measure <repo> <TICKET> <AC> ["<evidence>"]: a measurement gap on a ticket done on
// an open PR. With evidence (a run URL or figures) it records the criterion met through the route above
// and exits with its code; without, it names that route and exits 11 (EXIT.SHOW_PERSON).
export function measureCommand([repo, key, ac, ...rest], run) {
  const evidence = rest.join(' ').trim();
  if (!repo || !key || !/^(AC|DoD)\s?\d+$/i.test(ac ?? '')) return { code: 11, err: 'usage: accept-gaps.mjs measure <repo> <TICKET> <AC> ["<evidence: a run URL, figures>"]' };
  if (!measureEvidence(evidence)) {
    return { code: 11, err: `${key}: no evidence for ${ac} (a run URL or figures), so nothing was recorded. A measurement gap is not accepted by a comment: record what it measured with ${answerRoute(key, `${ac}: met. Measured: <run URL>, <figures>`, repo)}, which posts it on the PR and requeues a worker that records ${ac} as met.` };
  }
  return run(['record', repo, key, 'answer', measuredAnswer(ac, evidence)]);
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
// What each subcommand runs.
export const SUBCOMMANDS = {
  measure: (args) => measureCommand(args, (a) => spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'needs-you.mjs'), ...a], { stdio: 'inherit' })),
};
if (isMain()) {
  const [cmd, ...args] = process.argv.slice(2);
  const r = Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd](args)
    : { code: 11, err: 'usage: accept-gaps.mjs measure <repo> <TICKET> <AC> ["<evidence: a run URL, figures>"]' };
  if (r.err) console.error(r.err);
  process.exit(r.code ?? r.status ?? 11);
}
