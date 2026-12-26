// The words desk-q reads as a view, or as a change to a ticket, repo or setting: each to what it names, for the
// one-shot command line and the screen's ":" prompt alike; and the views --json prints.
import { costsJson, homeJson, repoJson, ticketJson, unblockJson, usageViewJson } from './desk-q-json.mjs';
import { PARKS_DAYS, Usage, costCheck, costWord, quotedWords, repoPlace, resolveRepo } from './desk-q-model.mjs';
import { pick } from './subcommands.mjs';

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

const whichValue = () => new Usage('Which value? desk-q machine set <key>=<value>, such as release-channel=early or memory-ceiling=12.');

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
  'machine set'(repos, words) {
    const pairs = named(words).slice(2);
    if (!pairs.length || pairs.some((p) => !/^[^=\s]+=/.test(p))) throw whichValue();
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
// A supervisor word. The supervisor is the repo's, not its batch's, so a repo with no batch has one too.
const supervisorWord = (op) => (r, { rest }) => {
  if (rest.length) throw new Usage(`On, off, install or its status? desk-q ${r.repo} supervisor [on|off|install].`);
  return { kind: 'supervisor', slug: r.slug, op };
};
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
  supervisor: supervisorWord('status'), 'supervisor on': supervisorWord('on'), 'supervisor off': supervisorWord('off'),
  'supervisor install': supervisorWord('install'),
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
// The verbs a refusal names, without the words nested below one: `when` is another word for `ships`.
const VERBS = Object.keys(REPO_WORDS).filter((v) => v !== 'when' && !v.includes(' '));

const JSON_USAGE = 'Which view? desk-q --json home [--all] | repo <repo> | ticket <repo> <KEY> | usage | costs [<repo>] | unblock <repo>.';
// A --json view that takes `least` to `most` words after its own.
const jsonView = (least, most, build) => (repos, rest, run) => {
  if (rest.length < least || rest.length > most) throw new Usage(JSON_USAGE);
  return build(repos, rest, run);
};
// What each view of --json is built by, given the words after it and the run's { argv, now, costWith }.
const JSON_WORDS = {
  home: jsonView(0, 0, (repos, _, { argv, now }) => homeJson(repos, { all: argv.includes('--all'), now })),
  repo: jsonView(1, 1, (repos, [repo], { now }) => repoJson(repos, repoPlace(repos, resolveRepo(repos, repo).id), { now })),
  ticket: jsonView(2, 2, (repos, [repo, key], { now }) => {
    const t = target(repos, [repo, 'show', key]);
    if (t.kind !== 'ticket') throw new Usage(JSON_USAGE);
    return ticketJson(repos.find((x) => x.id === t.slug), t.key, { now });
  }),
  usage: jsonView(0, 0, (repos, _, { now }) => usageViewJson(repos, { now })),
  costs: jsonView(0, 1, (repos, rest, { now, costWith }) => {
    const v = target(repos, ['costs', ...rest]);
    costCheck(costWith, now);
    return costsJson(repos, v, { now });
  }),
  unblock: jsonView(1, 1, (repos, [repo], { now }) => unblockJson(resolveRepo(repos, repo).slug, { now })),
};
export function jsonCommand(repos, argv, now, costWith) {
  const [view, ...rest] = named(argv);
  const { run } = pick(JSON_WORDS, view ? [view.toLowerCase()] : []);
  if (!run) throw new Usage(JSON_USAGE);
  return JSON.stringify(run(repos, rest, { argv, now, costWith }), null, 2);
}

// These words as desk-q.mjs's SUBCOMMANDS lists them, '' being Home: null, since its main runs showView for
// each, which a table naming it would carry into every edit's test scope.
const under = (first, table) => Object.keys(table).map((w) => `${first} ${w}`);
export const VIEW_WORDS = Object.fromEntries(['', ...Object.keys(WORDS), ...under('<repo>', REPO_WORDS), ...under('--json', JSON_WORDS)].map((w) => [w, null]));

// What the words name: a view, or a move or workers change.
export function target(repos, words) {
  const [first, verb, keyWord, ...extra] = named(words);
  if (!first) return { kind: 'overview', all: words.includes('--all') };
  const { run } = pick(WORDS, [first, verb ?? ''].map((w) => w.toLowerCase()));
  if (run) return run(repos, words);
  if (first.toLowerCase() === 'machine') throw whichValue();
  const r = resolveRepo(repos, first);
  if (!verb) return { kind: 'repo', slug: r.id };
  const unknown = () => new Usage(`Unknown command "${[verb, keyWord, ...extra].filter(Boolean).join(' ')}". Verbs: ${VERBS.join(', ')}.`);
  // The word after a verb is read in any case, the verb as typed.
  const asked = pick(REPO_WORDS, [verb, ...(keyWord == null ? [] : [keyWord.toLowerCase()]), ...extra]);
  if (!asked.run) throw unknown();
  return asked.run(r, { verb, keyWord, extra, rest: asked.rest, unknown });
}
