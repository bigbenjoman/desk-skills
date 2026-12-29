// suite: bench texts (the texts and field names a PR's hidden tests compare and its ticket does not give)
// layer: L1
// covers: desk/bin/bench-texts.mjs desk/bin/bench-lex.mjs desk/bin/bench-checks.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { comparedTexts, testNotes } from '../desk/bin/bench-texts.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const DEFS = "const t = (name, got, want) => { console.log(`FAIL ${name}`); };\ncheck(){ if eval \"$2\"; then :; else echo \"FAIL $1\"; fi; }\n";
// The texts of a file every line of which the PR added, after `kept` lines it did not.
const read = (file, body, ticket = '', kept = '', after = '') => {
  const from = kept.split('\n').length;
  return comparedTexts({ diff: `+++ b/${file}\n@@ -${from - 1},0 +${from},${body.split('\n').length} @@\n`, defs: DEFS, texts: { [file]: `${kept}${body}${after}` } }, ticket);
};
const show = ({ texts, patterns, names }) => JSON.stringify([texts, patterns, names]);
const js = (body, ...more) => show(read('tests/test_x.mjs', body, ...more));
const sh = (body, ...more) => show(read('tests/test_x.sh', body, ...more));

t('AC4 the text a check wants is listed', js("t('AC4 a blocker that is Done', rail(x),\n  'behind OUT-2: Done, waiting for its code to reach main.');"), '[["behind OUT-2: Done, waiting for its code to reach main."],[],[]]');
t('AC4 a text its ticket gives is not', js("t('n', f(), 'Done and merged');", 'It says Done\nand merged.'), '[[],[],[]]');
t('AC4 a field name is listed, and one the ticket gives is not', js("t('n', r.held_by === r.epic, true);", 'the `epic` field'), '[[],[],["held_by"]]');
t('a key in brackets is a name, or a text where it is a sentence', js("t('n', byKey['held-by'] && byText['all is well'], true);"), '[["all is well"],[],["held-by"]]');
t('a check the PR left alone is not read', js("t('n', f(), 'new text');", '', "t('old', f(), 'old text');\n"), '[["new text"],[],[]]');
t('comparisons inside a template and a list are read, a method and an input are not',
  js("t('n', `${/^\\s+\\^1/.test(row)} ${row.includes('moved up')} ${['one row', 'two rows'].every((s) => out.includes(s))} ${run(['--in put'])}`, 'true true true');"),
  '[["moved up","one row","two rows"],[],[]]');
t('a pattern with nothing special in it is a text, any other stays a pattern', js("t('n', /--set is required/.test(e) && /^Set v\\d+: kept/.test(out), true);"), '[["--set is required"],["^Set v\\\\d+: kept"],[]]');
t('the part a template fills in is …, and a constant of the file is followed', js("const WANT = 'All done here';\nt('n', f(), `${n} rows left`);\nt('m', g(), WANT);"), '[["… rows left","All done here"],[],[]]');
t('the keys of an object it wants are names', js("t('n', f(), { passed: 3, of_all: ok ? a : b });"), '[[],[],["passed","of_all"]]');
t('a helper that compares for itself: the sentences it is handed', js("t('n', shows(out, 'a whole sentence', 'x.json'), true);"), '[["a whole sentence"],[],[]]');

t('AC4 a shell check: what it greps for, compares with and reads',
  sh("check \"n\" \\\n  '[ \"$(field J-9 held_by)\" = \"E-1 only\" ] && echo \"$out\" | grep -q \"J-9: its own epic\" && jq -e \".blockers[0].key\" f.json'"),
  '[["J-9: its own epic","E-1 only"],[],["blockers","key","held_by"]]');
t('a grep pattern stays one, and -F is a text', sh("check \"n\" 'grep -q \"^advisory: .*unlink\" o && grep -qF \"a.b*\" o'"), '[["a.b*"],["^advisory: .*unlink"],[]]');
t('a helper given what it got and what it wants', sh('check "n" "$(run it)" "3 of $n rows"'), '[["3 of … rows"],[],[]]');
t('a file\'s own functions and variables are no field', sh("check \"n\" 'my_run && [ $my_var = 1 ] && my_file'", '', 'my_run() { :; }\nmy_file=x\n'), '[[],[],[]]');

// A check followed into what its file defines for it.
t('AC4 a table a loop takes a check through: the column it compares, not its inputs',
  js("for (const [name, input, waitsOn] of [\n  ['two tickets', 'an in put', 'waits on W-5, left in it'],\n  ['nothing', 'an in put', null],\n]) {\n  const says = (a) => (waitsOn ? a.lines.some((l) => l.includes(waitsOn)) : false);\n  t(`a ${name}`, says(ask(input)), true);\n}"),
  '[["waits on W-5, left in it"],[],["lines"]]');
t('AC4 a function of the file: the text it looks for', js("const due = (lines) => lines.some((l) => l.includes('is ready to archive'));\nt('n', due(r.lines), true);"), '[["is ready to archive"],[],["lines"]]');
t('AC4 a wrapper of a check helper: the text it is handed, not its name or what is got', js("const has = (name, text, part) => t(name, text.includes(part), true);\nhas('a name of it', run('in put'), 'moved to Done');"), '[["moved to Done"],[],[]]');
t('AC4 a pattern in a table', js("for (const [what, reply, why] of [['a limit', { error: 'hit the limit' }, /hit .* limit/]]) {\n  const r = run(reply);\n  t(what, why.test(r.why), true);\n}"), '[[],["hit .* limit"],["why"]]');
t('AC4 a row added to the table of a check the PR left alone counts, and its other rows do not',
  js("  ['new', 'the new row'],", '', "for (const [name, want] of [\n  ['old', 'the old row'],\n", '\n]) t(name, f(name), want);'), '[["the new row"],[],[]]');
t('AC4 a function that returns the text it wants, written as one expression or with a return',
  js("const lacks = (n) => `the ledger lacks ${n}`;\nfunction says(x) {\n  const input = 'an in put';\n  return x ? 'it is held' : 'it is free';\n}\nt('n', f(), lacks(2));\nt('m', g(), says(h));\nt('o', says(h).length, 3);"),
  '[["the ledger lacks …","it is held","it is free"],[],[]]');
t('AC4 every name of one declaration, and a list taken apart into names',
  js("const A = 'the first text', B = 'the second text', KEY = /no .* key/;\nconst [C, , D] = ['the third text', 'not used', 'the fourth text'];\nt('n', f(), A);\nt('m', out.includes(B) && KEY.test(out), true);\nt('o', g(), D);"),
  '[["the first text","the second text","the fourth text"],["no .* key"],[]]');
t('AC4 a table a callback goes through, by name or in place, frozen or spread',
  js("const MORE = [['more rows', 'in 3']];\nconst ROWS = Object.freeze([['a park', 'in 1'], ['a stop', 'in 2'], ...MORE]);\nROWS.forEach(([want, input], i) => t(`n ${i}`, classOf(input), want));\nt('m', [[['--in'], 'checked by the last pass']].map(([args, want]) => run(args).includes(want)).join(), 'true');\nObject.values({ x: { say: 'a said text', arg: 'in 4' } }).forEach(({ say, arg }) => t('o', f(arg), say));"),
  '[["a park","a stop","more rows","checked by the last pass","a said text"],[],[]]');
t('a row that cannot be taken apart is listed whole', js("for (const [i, [name, want]] of [['a name', 'the wanted text']].entries()) t(name, f(i), want);"), '[["a name","the wanted text"],[],[]]');
t('AC4 a shell function around a check helper: what it greps for in what it is handed',
  sh('says "n" "waiting for its code"', '', 'says(){ check "$1" "echo \\"\\$out\\" | grep -qF \\"$2\\""; }\n'), '[["waiting for its code"],[],[]]');
t('a function a quoted command calls is no check, wherever its closing brace stands',
  sh("check \"it's the same\" 'same \"$P\" where && same \"$C\" where'\nn=1\ncheck \"next\" 'grep -q \"a next text\" o'", '', 'same() { local d="$1"\n  [ "$d" = 1 ] || { echo no; return 1; }; }\nother() { check "$1" "$2"\n}\n'),
  '[["a next text"],[],[]]');
t('a list a jq filter compares with: its texts and keys', sh("check \"n\" 'jq -e \".held == [{by: \\\"E-1 only\\\", since: 3}]\" f.json'"), '[["E-1 only"],[],["by","since","held"]]');
t('a text inside another word of the ticket is not given by it', js("t('n', f(), 'held');\nt('m', g(), 'kept');", 'It is withheld, and kept.'), '[["held"],[],[]]');

// A real suite, every line of it read: a misread quote would run one check's text into the next check.
const real = read('tests/test_jira.sh', readFileSync(new URL('test_jira.sh', import.meta.url), 'utf8')).texts;
t('no text of a real shell suite runs into the check after it', JSON.stringify(real.filter((x) => /\n\s*check "|=…; rc=…/.test(x)).slice(0, 3)), '[]');
t('and its texts are read', real.length > 100, true);
// A spread of the JavaScript suites here, each whole: none may stop the reader, and nearly all compare a text.
const spread = readdirSync(new URL('.', import.meta.url)).filter((f) => /^test_.*\.mjs$/.test(f)).filter((f, i) => i % 40 === 0)
  .map((f) => read(`tests/${f}`, readFileSync(new URL(f, import.meta.url), 'utf8')).texts.length > 0);
t('real JavaScript suites are read to their end', spread.filter(Boolean).length >= spread.length * 0.7, true);

// A suite's own check helper is told by what it does, not by the word it prints for a failure.
const OWN = (word) => `const t = (name, got, want) => {\n  const g = JSON.stringify(got);\n  console.log(\`\${g === want ? 'ok  ' : '${word}'} \${name}\`);\n};\n`;
t('AC4 a suite whose own helper prints another word than the usual one is read',
  ['BAD ', 'NOT OK', '✗'].map((w) => js("t('n', f(), 'the wanted text');", '', OWN(w))).join(), Array(3).fill('[["the wanted text"],[],[]]').join());
t('AC4 and one under a name no other suite uses', js("verify('n', f(), 'the wanted text');", '', OWN('BAD ').replace('const t', 'const verify')), '[["the wanted text"],[],[]]');
t('a function that only prints what it is handed is no check helper', js("note('n', 'an in put');", '', 'const note = (name, more) => { console.log(name, more); };\n'), '[[],[],[]]');
const wrongWord = ['behaviours', 'graduation', 'whats_new', 'machine_load', 'review_cost_report', 'seat_report'].filter((s) => {
  const got = read(`tests/test_${s}.mjs`, readFileSync(new URL(`test_${s}.mjs`, import.meta.url), 'utf8'));
  return got.why || !got.texts.length;
});
t('AC4 the suites here whose helper prints BAD or NOT OK are read', wrongWord.join(), '');
const half = comparedTexts({ diff: '+++ b/tests/a.mjs\n@@ -0,0 +1,1 @@\n+++ b/tests/b.mjs\n@@ -0,0 +1,1 @@\n', defs: DEFS,
  texts: { 'tests/a.mjs': "t('n', f(), 'the wanted text');", 'tests/b.mjs': "t('n', f(), 'an unread text');\nconst t = (a, b, c) => { note(a, b, c); };" } }, '');
t('AC4 a file whose checks cannot be read is named, beside one that is read', `${half.texts} | ${half.why}`, 'the wanted text | no check the PR added or changed in tests/b.mjs could be read for the texts it compares');

const jest = read('src/x.test.ts', "expect(screen.getByText('Save changes')).toBeVisible();\nexpect(row.status).toEqual({ held_by: 'Nobody yet' });");
t('another runner\'s expect(…) statements are read', show(jest), '[["Save changes","Nobody yet"],[],["status","held_by"]]');
t('and pytest\'s asserts', show(read('tests/test_x.py', "assert out['held_by'] == 'Nobody yet'  # a note")), '[["Nobody yet"],[],["held_by"]]');
t('a file with no check it can read says so', /could be read/.test(read('tests/test_x.sh', 'grep -q new src.txt').why), true);

const notes = testNotes({ test_commands: [{ dir: '.', cmd: 'bash tests/run.sh' }], compared: { texts: ['a `quoted` word', 'two\nlines'], patterns: ['^a+'], names: ['held_by'] } });
t('AC5 the notes give the command and refuse the rest', notes.includes('- `bash tests/run.sh`') && /Any other form is refused/.test(notes), true);
t('AC4 the notes list every text, pattern and name', ['- ``a `quoted` word``', '- `"two\\nlines"`', '- `^a+`', '`held_by`'].every((s) => notes.includes(s)), true);
t('a task that records neither has no notes', testNotes({}), '');

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
console.log('all bench text checks passed');
