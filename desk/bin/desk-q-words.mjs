// The words desk-q reads as a view, or as a change to a ticket, repo or setting: each to what it names, for the
// one-shot command line and the screen's ":" prompt alike.
import { PARKS_DAYS, Usage, costWord, quotedWords, resolveRepo } from './desk-q-model.mjs';

const named = (words) => words.filter((a) => !a.startsWith('--'));
const unknownWords = (words, usage) => new Usage(`Unknown command "${named(words).join(' ')}". Try desk-q ${usage}.`);
// `--days=<n>`'s whole number of days, PARKS_DAYS without it.
function daysFlag(words) {
  const f = words.find((a) => a.startsWith('--days='));
  if (f == null) return PARKS_DAYS;
  const n = /^--days=(\d+)$/.exec(f)?.[1];
  if (!n || Number(n) < 1) throw new Usage(`${f} is not a number of days: give --days=<n>, n from 1.`);
  return Number(n);
}
// The view a ships or days word names.
const etaView = (word, slug) => ({ kind: word === 'days' ? 'days' : 'timeline', slug });
const etaWord = (word) => (repos, words) => {
  const [, repo, more] = named(words);
  if (more) throw unknownWords(words, `${word} [<repo>]`);
  return etaView(word, repo ? resolveRepo(repos, repo).id : null);
};

// What each first word that is not a repo's name opens or changes, given every word typed.
const WORDS = {
  costs(repos, words) {
    const [, supplier, more] = named(words);
    if (more) throw unknownWords(words, 'costs [<repo>]');
    return supplier ? { kind: 'costs', ...costWord(repos, supplier) } : { kind: 'costs' };
  },
  levers(repos, words) {
    if (named(words).length > 1) throw unknownWords(words, 'levers [--plain]');
    return { kind: 'levers' };
  },
  parks(repos, words) {
    const [, repo, more] = named(words);
    if (more) throw unknownWords(words, 'parks [<repo>] [--days=<n>]');
    return { kind: 'parks', slug: repo ? resolveRepo(repos, repo).slug : null, days: daysFlag(words) };
  },
  // `resolve <repo> <id> <option> [<text>]`: a needs-you item answered as /desk-needs-you records it.
  resolve(repos, words) {
    const [, repo, key, pick, ...more] = named(words);
    if (!pick) throw new Usage('Which item, and which option? desk-q resolve <repo> <id> <option> ["<text>"]: the id as the Queue shows it, the option by its number or name.');
    const r = resolveRepo(repos, repo);
    return { kind: 'resolve', slug: r.id, word: r.word, key, pick, text: more.join(' ').replace(/^"([\s\S]*)"$/, '$1') };
  },
  // `machine set <key>=<value>…`: values in this computer's machine profile, through desk-env machine set.
  machine(repos, words) {
    const [, verb, ...pairs] = named(words);
    if (verb?.toLowerCase() !== 'set' || !pairs.length || pairs.some((p) => !/^[^=\s]+=/.test(p))) {
      throw new Usage('Which value? desk-q machine set <key>=<value>, such as release-channel=early or memory-ceiling=12.');
    }
    return { kind: 'machine-set', pairs };
  },
  // `ships [<repo>]` and `days [<repo>]` read before a repo name, and `<repo> ships` after one.
  ships: etaWord('ships'),
  when: etaWord('when'),
  days: etaWord('days'),
};

// A verb of a repo's batch, and one of a ticket in its queue: each refused where there is none.
const ofBatch = (run) => (r, w) => {
  if (r.error) throw new Usage(`${r.name}: queue unreadable: ${r.error}`);
  if (!r.q) throw new Usage(`${r.name} has no batch yet.`);
  return run(r, w);
};
const ofTicket = (run) => ofBatch((r, w) => {
  if (!w.keyWord) throw new Usage(`Which ticket? desk-q ${r.word} ${w.verb} <KEY>${w.verb === 'move' ? ' <n>' : ''}.`);
  const key = [w.keyWord, w.keyWord.toUpperCase()].find((k) => r.q.tickets?.[k]);
  if (!key) throw new Usage(`${w.keyWord} isn't in ${r.name}'s queue.`);
  return run(r, { ...w, key });
});
const eta = (r, { verb, keyWord, unknown }) => { if (keyWord) throw unknown(); return etaView(verb, r.id); };
const step = ofTicket((r, { verb, key, extra, unknown }) => { if (extra.length) throw unknown(); return { kind: 'move', slug: r.id, key, verb }; });
// What each word after a repo's name opens or changes, given that repo and the words typed.
const REPO_WORDS = {
  show: ofTicket((r, { key, extra, unknown }) => { if (extra.length) throw unknown(); return { kind: 'ticket', slug: r.id, key }; }),
  up: step, down: step, top: step, bottom: step,
  move: ofTicket((r, { verb, key, extra }) => {
    if (extra.length !== 1) throw new Usage(`Which position? desk-q ${r.word} move ${key} <n>.`);
    return { kind: 'move', slug: r.id, key, verb, to: extra[0] };
  }),
  workers: ofBatch((r, { keyWord, extra, unknown }) => {
    if (keyWord == null) throw new Usage(`How many? desk-q ${r.word} workers <n>.`);
    if (extra.length) throw unknown();
    return { kind: 'workers', slug: r.id, n: keyWord };
  }),
  // The supervisor is the repo's, not its batch's, so a repo with no batch has one too.
  supervisor(r, { keyWord, extra }) {
    if (extra.length || (keyWord != null && !['on', 'off', 'install'].includes(keyWord.toLowerCase()))) throw new Usage(`On, off, install or its status? desk-q ${r.repo} supervisor [on|off|install].`);
    return { kind: 'supervisor', slug: r.slug, op: keyWord?.toLowerCase() ?? 'status' };
  },
  claim: ofBatch((r, { keyWord, extra }) => {
    if (!keyWord || extra.length !== 1) throw new Usage(`Which check, and for whom? desk-q ${r.word} claim <item> <session id or person>.`);
    return { kind: 'claim', slug: r.id, word: r.word, item: keyWord, who: extra[0] };
  }),
  // A config row is the repo's, so a repo with no batch has them too.
  set(r, { keyWord, extra }) {
    const values = quotedWords(extra);
    if (!keyWord || !values.length) throw new Usage(`Which row, and what value? desk-q ${r.repo} set <row> <value>: the row as desk-env ids names it, a value with spaces in double quotes, a list row's items one after another.`);
    return { kind: 'row-set', slug: r.slug, row: keyWord, values };
  },
  ships: eta, when: eta, days: eta,
};
// The verbs a refusal names: `when` is another word for `ships`.
const VERBS = Object.keys(REPO_WORDS).filter((v) => v !== 'when');

// These words as desk-q.mjs's SUBCOMMANDS lists them, '' being Home: null, since its main runs showView for
// each, which a table naming it would carry into every edit's test scope.
export const VIEW_WORDS = Object.fromEntries(['', ...Object.keys(WORDS), ...Object.keys(REPO_WORDS).map((w) => `<repo> ${w}`)].map((w) => [w, null]));

// What the words name: a view, or a move or workers change.
export function target(repos, words) {
  const [first, verb, keyWord, ...extra] = named(words);
  if (!first) return { kind: 'overview', all: words.includes('--all') };
  const word = first.toLowerCase();
  if (Object.hasOwn(WORDS, word)) return WORDS[word](repos, words);
  const r = resolveRepo(repos, first);
  if (!verb) return { kind: 'repo', slug: r.id };
  const unknown = () => new Usage(`Unknown command "${[verb, keyWord, ...extra].filter(Boolean).join(' ')}". Verbs: ${VERBS.join(', ')}.`);
  if (!Object.hasOwn(REPO_WORDS, verb)) throw unknown();
  return REPO_WORDS[verb](r, { verb, keyWord, extra, unknown });
}
