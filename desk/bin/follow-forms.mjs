// The sentence forms a follow step may take to go to a read-only checker (follow-steps.mjs onlyReads).
//
// A step is a read only where the whole of it is one or more of these clauses, joined by a comma, a full
// stop, "and" or "then":
//   - a reading verb and what it reads: "read the tests run on main", "check nightly.yml passed twice"
//   - one of desk's reports, run: "run gate-report" (already the word desk-report here)
//   - a run or a record and what it shows: "the CI run on main is green", "its log reads 0 failed"
// each with an opening condition or not: "after the merge", "once the CI run is green".
//
// The forms are closed. Nothing is looked for that would refuse a step: a word or an order of words no
// form has is no read, and the step is the person's. So an order can only pass by being one of the forms,
// and widening them means adding a form, never an exception. Two rules keep an order out:
//   - what opens a clause with no reading verb is a thing led by a determiner, a count or its own name,
//     and the clause must go on to say what it showed ("one more nightly run on main" says nothing)
//   - no person or worker is ever the subject, so nobody is said to do anything.

// A form is a function of the words and a place in them, giving every place it can end.
const ends = (list) => [...new Set(list)];
const is = (re) => (w, i) => (i < w.length && re.test(w[i]) ? [i + 1] : []);
const word = (list) => is(new RegExp(`^(?:${list.split(' ').join('|')})$`, 'i'));
const seq = (...forms) => (w, i) => forms.reduce((at, form) => ends(at.flatMap((e) => form(w, e))), [i]);
const any = (...forms) => (w, i) => ends(forms.flatMap((form) => form(w, i)));
const opt = (form) => (w, i) => ends([i, ...form(w, i)]);
const many = (form) => (w, i) => {
  const seen = new Set([i]);
  for (const e of seen) for (const n of form(w, e)) seen.add(n); // a Set's loop reaches what it adds
  return [...seen];
};

// ---- names and numbers
const NUM = is(/^[$£]?\d[\d.,:/]*(?:%|m?s|[mhkx])?$/);
const COUNT = any(NUM, word('one two three four five six seven eight nine ten'));
const DATE = is(/^\d{4}-\d\d-\d\d(?:\.\.\d{4}-\d\d-\d\d)?$/);
const KEY = is(/^[A-Z][A-Z0-9]+-\d+$/); // a ticket, a criterion or a test: ADMIN-10
const SUITE = word('desk-suite');
const FILE = is(/^[\w~$./{}-]+\.(?:ya?ml|jsonl?|log|md|txt)$/);
const YML = is(/^[\w./-]+\.ya?ml$/);
const URL = is(/^https:\/\/github\.com\/[\w./#?=-]+$/);
const BRANCH = is(/^[a-z]+\/[\w./-]+$/);
const COLUMN = is(/^[a-z]+(?:_[a-z]+)+$/); // a field of a log: wait_calls
const NAMED = is(/^[A-Z][a-z]+$/); // a workflow's name: Journeys
const SHARD = seq(word('shard'), is(/^\d+\/\d+$/));
const BASE_TESTS = seq(word('base'), word('test tests'));
const CHECK_NAME = seq(any(BASE_TESTS, word('test tests lint build')), word('/'), word('test tests lint build'));

// ---- a run or a record
const FIRM = word('the its their a an every no');
const LOOSE = word('this that each all both any');
const ORDINAL = word('first next last latest previous same slowest');
const RUN = word('run runs job jobs check checks workflow workflows shard shards step steps test tests suite suites');
const RECORD = word('log logs output result results conclusion status line lines row rows column columns figure figures url report count total median average rate cost costs score scores value values hits failures errors cohort cohorts week weeks day days number p50 p90 p95 pane panes memory');
const OF_RUN = word('log logs output result results conclusion status url count rate');
const HEAD = any(seq(RUN, opt(any(OF_RUN, NUM, URL))), RECORD);
const ADJECTIVE = any(seq(word('scheduled nightly daily hourly weekly'), opt(NAMED)), word('ci e2e end-to-end github required status desk failed failing green red flagged workflow_dispatch repository_dispatch'));
const KIND = any(word('ci e2e workflow actions pr'), BASE_TESTS, YML);
// Words that are acts elsewhere ("build", "fix"), so one at most, and only after a determiner.
const ACT_NAME = word('test tests lint build release repair fix triage audit');
const OWNER = seq(opt(FIRM), many(any(ADJECTIVE, KIND)), opt(word('merge')), is(/^(?:worker|session|pr|run|job|check|workflow|shard|merge|commit|report|\d+|[A-Z][A-Z0-9]+-\d+)['’]s$/i));
const REPORT = seq(opt(word('the')), word('desk-report'), opt(word('report')), many(any(NUM, DATE)));
const HELD = seq(any(FIRM, OWNER), any(
  seq(opt(ORDINAL), opt(COUNT), opt(NAMED), many(ADJECTIVE), opt(ACT_NAME), many(KIND), HEAD, opt(CHECK_NAME)),
  word('pr failed-suites-line'),
  seq(word('merge'), word('commit')),
));
const COUNTED = seq(any(COUNT, seq(LOOSE, opt(COUNT))), many(ADJECTIVE), many(KIND), HEAD);
const OWN_NAME = any(KEY, SUITE, FILE, SHARD, seq(word('pr'), NUM), word('main it they'), REPORT);
const THING = any(HELD, COUNTED, OWN_NAME);
// What a reading verb or a preposition may take besides: with one before it, a bare noun is no order.
const BARE = any(seq(opt(COUNT), many(ADJECTIVE), many(KIND), HEAD), CHECK_NAME, BASE_TESTS, COLUMN);
const THE_MERGE = seq(word('the this its each every'), word('merge'), opt(seq(word('of for'), word('pr'), NUM)));

// ---- where, and how much
const AMOUNT = seq(
  many(word('about under over above below at least most less more fewer lower higher than no exactly')), COUNT,
  opt(word('ms mb s seconds minute minutes hour hours day days cycle cycles percent failed failing passed failures errors runs')),
  opt(seq(word('or'), word('less more fewer lower higher under'))),
);
const PLACE = any(
  seq(word('on of for from in at after since with against across over'), any(THING, BARE, BRANCH, DATE, THE_MERGE, word('github both each all'), seq(word('fix'), word('runs')))),
  seq(word('per'), word('ticket worker session run shard pr day week')),
  seq(word('under over above below with'), AMOUNT),
  word('twice again'),
);
const placed = (thing) => seq(thing, many(PLACE));

// ---- what it showed
const STATE = word('green red success successful failure done finished complete reconciled passed failed');
const STILL = word('still all both each now');
const SHOWED = seq(opt(STILL), any(
  seq(word('is are was were stays stayed'), opt(any(STILL, word('not'))), any(STATE, AMOUNT)),
  seq(opt(word('has have had')), opt(STILL), word('pass passes passed succeed succeeds succeeded fail fails failed finish finishes finished conclude concludes concluded'),
    opt(any(word('green red success successful successfully failure'), KEY, SUITE))),
  seq(word('reads shows says prints gives'), any(AMOUNT, STATE, seq(placed(THING), opt(STATE)))),
  seq(word('reports'), any(AMOUNT, STATE, seq(placed(THING), STATE))),
  seq(word('has have'), word('a an no'), opt(ADJECTIVE), any(RECORD, word('session sessions'))),
  seq(word('takes took scores scored'), AMOUNT),
  seq(word('opens opened draws drew'), word('in'), AMOUNT),
  seq(word('equals matches'), THING),
  seq(word('names'), SUITE),
), many(PLACE));
const SAYS = seq(placed(THING), SHOWED);
const SAYS_BARE = seq(placed(any(THING, BARE)), SHOWED);

// ---- clauses
const READ_THINGS = seq(placed(any(THING, BARE)), many(seq(word('and'), placed(THING))));
const READ = seq(opt(word('first next also')), any(
  seq(word('read check confirm verify'), any(READ_THINGS, seq(opt(word('that whether if')), SAYS_BARE))),
  seq(word('see'), word('whether if'), SAYS_BARE),
  seq(word('look'), word('at in for'), READ_THINGS),
  seq(word('count compare'), READ_THINGS),
  seq(word('run'), REPORT),
));
const WHEN = any(
  // "after this" may be the whole condition and an order follow it, so only its own merge or run goes on.
  seq(word('after since'), any(THE_MERGE, word('merging'), seq(word('this'), word('run')), seq(COUNT, word('day days week weeks')), placed(any(HELD, OWN_NAME)))),
  seq(any(word('once when after since if'), seq(word('as'), word('soon'), word('as'))), SAYS_BARE),
);
const BREAK = word(', \\.');
const CLAUSE = seq(many(seq(WHEN, many(BREAK))), any(READ, SAYS), many(WHEN));
const NEXT = any(
  seq(any(seq(BREAK, many(BREAK), opt(word('and but'))), word('and but')), CLAUSE),
  seq(many(BREAK), opt(word('and')), word('then'), READ), // "then" opens an order, so only a reading one
  seq(BREAK, SHARD, word('included')),
);
const STEP = seq(many(BREAK), CLAUSE, many(NEXT), many(BREAK));

// When a step is to be read, as "once this PR merges" or "when PR 81 is merged" says it.
const MERGED = /\b(?:once|when|after|since|as soon as)\s+(?:(?:this|the|its|it|pr|#?\d+)\s+){0,3}(?:(?:is|was|has(?:\s+been)?)\s+)?(?:merged|merges)\b(?!-)/gi;
// A GitHub read the checker may run, as the word desk-report. `desk-q` is not one: some of its forms write.
const GH_READ = /\bgh\s+(?:run\s+(?:list|view)|pr\s+(?:view|checks)|issue\s+(?:list|view))\b/gi;

// Whether step `text`, its reports and the names of its run already taken out (follow-steps.mjs wordsOf),
// is only the forms above. A symbol, or two sentences with no space between them, is a word no form has.
export function readsThroughout(text) {
  const words = text.replace(/`/g, ' ').replace(MERGED, ' , ').replace(GH_READ, ' desk-report ').replace(/\bfailed suites: line\b/g, 'failed-suites-line')
    .split(/\s+/).filter(Boolean).flatMap((w) => {
      const [, name, stop] = /^#?(.*?)([,;:.!]*)$/.exec(w);
      return [...(name ? [name] : []), ...(stop ? [/[.!]/.test(stop) ? '.' : ','] : [])];
    });
  return STEP(words, 0).includes(words.length);
}
