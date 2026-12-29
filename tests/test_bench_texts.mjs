// suite: bench texts (the texts and field names a PR's hidden tests compare and its ticket does not give)
// layer: L1
// covers: desk/bin/bench-texts.mjs desk/bin/bench-checks.mjs
import { comparedTexts, testNotes } from '../desk/bin/bench-texts.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const DEFS = "const t = (name, got, want) => { console.log(`FAIL ${name}`); };\ncheck(){ if eval \"$2\"; then :; else echo \"FAIL $1\"; fi; }\n";
// The texts of a file every line of which the PR added, after `kept` lines it did not.
const read = (file, body, ticket = '', kept = '') => {
  const from = kept.split('\n').length;
  return comparedTexts({ diff: `+++ b/${file}\n@@ -${from - 1},0 +${from},${body.split('\n').length} @@\n`, defs: DEFS, texts: { [file]: `${kept}${body}` } }, ticket);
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

const jest = read('src/x.test.ts', "expect(screen.getByText('Save changes')).toBeVisible();\nexpect(row.status).toEqual({ held_by: 'Nobody yet' });");
t('another runner\'s expect(…) statements are read', show(jest), '[["Save changes","Nobody yet"],[],["held_by","status"]]');
t('and pytest\'s asserts', show(read('tests/test_x.py', "assert out['held_by'] == 'Nobody yet'  # a note")), '[["Nobody yet"],[],["held_by"]]');
t('a file with no check it can read says so', /could be read/.test(read('tests/test_x.sh', 'grep -q new src.txt').why), true);

const notes = testNotes({ test_commands: ['bash tests/run.sh'], compared: { texts: ['a `quoted` word', 'two\nlines'], patterns: ['^a+'], names: ['held_by'] } });
t('AC5 the notes give the command and refuse the rest', notes.includes('- `bash tests/run.sh`') && /Any other form is refused/.test(notes), true);
t('AC4 the notes list every text, pattern and name', ['- ``a `quoted` word``', '- `"two\\nlines"`', '- `^a+`', '`held_by`'].every((s) => notes.includes(s)), true);
t('a task that records neither has no notes', testNotes({}), '');

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
console.log('all bench text checks passed');
