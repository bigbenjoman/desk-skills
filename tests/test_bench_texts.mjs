// suite: bench texts (the texts and field names a PR's hidden tests compare and its ticket does not give)
// layer: L1
// budget: 50 DS-2124 (24 to 47 CPU s over the 6 CI runs since it landed, 41 at p90, 2026-12-30, x 1.2)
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
  return /^no check/.test(got.why) || !got.texts.length;
});
t('AC4 the suites here whose helper prints BAD or NOT OK are read', wrongWord.join(), '');
const half = comparedTexts({ diff: '+++ b/tests/a.mjs\n@@ -0,0 +1,1 @@\n+++ b/tests/b.mjs\n@@ -0,0 +1,1 @@\n', defs: DEFS,
  texts: { 'tests/a.mjs': "t('n', f(), 'the wanted text');", 'tests/b.mjs': "t('n', f(), 'an unread text');\nconst t = (a, b, c) => { note(a, b, c); };" } }, '');
t('AC4 a file whose checks cannot be read is named, beside one that is read', `${half.texts} | ${half.why}`, 'the wanted text | no check the PR added or changed in tests/b.mjs could be read for the texts it compares');

// A helper that loops over the texts it is handed, one around assert, and a condition apart from its check.
const HOLDS = 'const holds = (c, ...said) => [c?.call, said.every((x) => briefOf(c).includes(x))];\n';
t('AC4 a helper whose callback goes through the texts it is handed',
  js("t('n', j(holds(run('in put'), 'the first text', 'a second text')), j(['requeue', true]));", '', HOLDS), '[["the first text","a second text","requeue"],[],["call"]]');
t('AC4 and one with a loop over its list, in a constant',
  js("t('n', ordered(ask, ['the first text', 'a second text']), true);", '', 'const ordered = (text, parts) => { let at = -1; for (const p of parts) { const i = text.indexOf(p, at + 1); if (i < 0) return p; at = i; } return true; };\n'),
  '[["the first text","a second text"],[],[]]');
t('AC4 a function around assert, whatever it is called', js("saysNow('its name', refusal('in put'), 'the first text', `for ${m}`);", '',
  'const saysNow = (what, got, ...parts) => { assert.equal(got[0], HOLD, what); for (const p of parts) assert.ok(got[1].includes(p), `${what}: ${p}`); };\n'), '[["the first text","for …"],[],[]]');
t('an assert\'s message is no text of the output, and what it wants is', js("assert.equal(f('in put'), 'the wanted text', 'its message');\nassert.ok(out.includes('a part of it'), 'its message');\nassert.match(out, /no .* key/);"),
  '[["the wanted text","a part of it"],["no .* key"],[]]');
t('AC4 a text in a list, a call that reshapes it, or a choice of two', js("t('n', ['one state', 'two states'].includes(r.kept_as), true);\nt('m', g() === JSON.stringify(['a said text']), true);\nt('o', out.includes(ok ? 'all is well' : 'it is not'), true);"),
  '[["one state","two states","a said text","all is well","it is not"],[],["kept_as"]]');
t('AC4 a name set again stands for its new value', js("let hit = false;\nhit = out.includes('the wanted text');\nt('n', hit, true);"), '[["the wanted text"],[],[]]');
const ELSE = (cond) => `${cond}; then\n  ok "n"\nelse bad "n: $out"; fi`;
const BAD = 'bad(){ echo "FAIL $1"; }\n';
const shBad = (body, kept = '') => show(comparedTexts({ diff: `+++ b/tests/test_x.sh\n@@ -${kept.split('\n').length},0 +${kept.split('\n').length + 1},${body.split('\n').length} @@\n`, defs: DEFS + BAD, texts: { 'tests/test_x.sh': `${BAD}${kept}${body}` } }, ''));
t('AC4 a shell check on the else line of its if', shBad(ELSE('if [ "$rc" -eq 1 ] && grep -qF "$BT/x.sh: declares no layer" <<< "$out"')), '[["…/x.sh: declares no layer"],[],[]]');
t('AC4 with an if closed before it, an elif and a loop between', shBad('if grep -qF "the first text" o; then\n  if grep -qF "not of this check" o; then ok a; fi\nelif grep -qF "a second text" o; then ok b\nelse while read -r l; do\n  bad "n"; done; fi').includes('not of this'), false);
t('and both of its conditions are read', shBad('if grep -qF "the first text" o; then ok a\nelif grep -qF "a second text" o; then ok b\nelse while read -r l; do\n  bad "n"; done; fi'), '[["a second text","the first text"],[],[]]');
t('AC4 the arms of a case above it', shBad('case "$out" in\n  *"the wanted text"*|held*) ok "n" ;;\n  *) bad "n" ;;\nesac'), '[["the wanted text","held"],[],[]]');
t('AC4 every part of a glob, and every pattern of one grep', sh("check \"n\" '[[ \"$out\" == *\"$H\"*\"the first text\"*\"a second text\"* ]] && grep -q -e \"a third text\" -e \"a fourth text\" o'"), '[["a third text","a fourth text","the first text","a second text"],[],[]]');
t('AC4 a command held in a variable', sh("same='[ \"$out\" = \"the wanted text\" ]'\ncheck \"n\" \"$same\""), '[["the wanted text"],[],[]]');
t('AC4 a table whose rows hold what compares', js("const CASES = [\n  ['a name', (s) => s.includes('the first text')],\n  ['b name', (s) => s.includes('a second text')],\n];\nfor (const [name, ok] of CASES) t(name, ok(now), true);"), '[["the first text","a second text"],[],[]]');
t('AC4 a condition on the line before', shBad('grep -qF "the wanted text" o ||\n  bad "n"'), '[["the wanted text"],[],[]]');
t('AC4 a variable set from a command: what that command looks for', sh("n=$(grep -cF 'the wanted text' o)\ngot=$(jq -r .held_by f)\ncheck \"n\" '[ \"$n\" = 1 ] && [ \"$got\" = \"$n\" ]'"), '[["the wanted text"],[],["held_by"]]');

// What cannot be told is named by its line, though the rest of its file is read.
const named = (body, kept) => read('tests/test_x.mjs', body, '', kept).why;
t('AC4 a check whose text only reaches a comparison through a call is named',
  named("t('n', near('the wanted text'), 'yes');\nt('m', f(), 'read');", 'const near = (x) => (score(x, out) === best ? "yes" : "no");\n'), 'these checks may compare a text that could not be read: tests/test_x.mjs:2');
t('and one where nothing at all could be read', named("t('n', f(), WANTED);\nt('m', f(), 'read');"), 'these checks may compare a text that could not be read: tests/test_x.mjs:1');
t('a check that is read whole is not', named("t('n', f(), 'the wanted text');"), undefined);
// A sentence a check holds and the reader does not list is never passed over, whatever else is read there.
const MAY = (file, n) => `these checks may compare a text that could not be read: ${file}:${n}`;
t('AC4 a sentence compared in a form not known is named, beside texts that are read',
  [named("t('n', [out.within('an unread text'), f()], [true, 'read']);"),
    named("t('n', [cut(doc), f()], ['the wanted text', 1]);", "const cut = (d) => d.replaceAll('an unread text', '');\n"),
    named("t('n', [mark, f()], ['', 'the wanted text']);", "let mark = '';\nmark = strip(doc, 'an unread text');\n")].join('|'),
  [MAY('tests/test_x.mjs', 1), MAY('tests/test_x.mjs', 2), MAY('tests/test_x.mjs', 3)].join('|'));
const shNamed = (body, kept, ticket) => read('tests/test_x.sh', body, ticket, kept).why;
t('AC4 and in a shell check, its functions, its variables and the commands that set them',
  [shNamed('check "n" \'jq -e "(.why | ltrim(\\"an unread text\\")) == null and .n == 1" f && grep -q "a read text" o\''),
    shNamed('check "n" \'odd && grep -q "a read text" o\'', 'odd(){ [ "$(tool "an unread text")" ]; }\n'),
    shNamed('check "n" \'tool "$x" && grep -q "a read text" o\'', 'x="an unread text"\n'),
    shNamed('check "n" \'[ "$x" = "a read text" ]\'', "x=$(tool 'an unread text')\n")].join('|'),
  [1, 2, 2, 2].map((n) => MAY('tests/test_x.sh', n)).join('|'));
t('a sentence the ticket gives, or another check lists, is not', [shNamed('check "n" \'[ "$(tool "a given text")" = 1 ] && grep -q "a read text" o\'', '', 'It prints a given text.'),
  shNamed('check "n" \'[ "$(tool "a read text")" = 1 ] && grep -q "one more text" o\'\ncheck "m" \'grep -q "a read text" o\'')].join(), ',');
t('nor what the code under test is given, itself or through a function of the file',
  [named("import { decide } from '../desk/bin/decide.mjs';\nimport * as MOD from '../desk/bin/ask.mjs';\nconst { ask } = MOD;\nconst row = { why: 'an in put' };\nconst run = (x, more) => decide({ x, ...more });\nt('n', [decide('in put one', row), ask('in put two'), run('in put three', row)], 'the wanted text');"),
    shNamed('out=$(node "$B/queue.mjs" say "an in put")\ncheck "n" \'[ "$out" = "a read text" ]\'')].join(), ',');
t('but what a helper beside the test is given is named, and a command that compares',
  [named("import { near } from './helpers.mjs';\nt('n', [near('an unread text'), f()], [1, 'the wanted text']);"),
    // Its module's name is split: test_scope_sections.mjs takes a file holding it whole for one that starts processes.
    named("import { spawnSync } from 'node:child" + "_process';\nt('n', [spawnSync('jq', ['-e', '.why == \"an unread text\"', p]).status, f()], [0, 'the wanted text']);"),
    shNamed('check "n" \'node "$S/near.mjs" "an unread text" && grep -q "a read text" o\'', 'S="$(cd "$(dirname "$0")" && pwd)"\n')].join('|'),
  [MAY('tests/test_x.mjs', 2), MAY('tests/test_x.mjs', 2), MAY('tests/test_x.sh', 2)].join('|'));
t('nor a check\'s name, an assert\'s message or what is printed or thrown', [named("const f = (x) => { if (!x) throw new Error('it is not there'); console.log('it is there'); return x; };\nt('a name of it', f(1), 'the wanted text');\nassert.equal(f(2), 'one more text', 'its own message');"),
  shNamed('check "a name of it" \'both\'', 'both(){ check "a name in it" "grep -q \\"the wanted text\\" o"; }\n')].join(), ',');

// A program quoted in a shell check.
t('AC4 a jq filter with escaped quotes: what it compares with, looks for and tests',
  sh('check "n" \'jq -e "select(.held_by == \\"E-1 only\\") | (.why | contains(\\"the first text\\") and startswith(\\"a second text\\")) and (.said | test(\\"^no .* key\\"; \\"i\\"))" f.json\''),
  '[["E-1 only","the first text","a second text"],["^no .* key"],["held_by","why","said"]]');
t('AC4 a text with quotes of its own, and a part the shell puts in', sh('check "n" \'jq -e ".why | contains(\\"red on \\\\\\"Lint\\\\\\" for $K\\")" f\''), '[["red on \\"Lint\\" for …"],[],["why"]]');
t('AC4 a filter in a function of the file, or in single quotes', sh("check \"n\" 'waits && [ \"$(asks)\" = 1 ]'", '', "waits(){ jq -e '.waiting[] | test(\"base sync\")' f; }\nasks(){ jq '.asks[] | select(.text | startswith(\"it is covered\"))' f; }\n"),
  '[["base sync","it is covered"],[],["waiting","asks","text"]]');
t('AC4 what a quoted JavaScript program compares', sh('check "n" \'node -e "process.exit(l.caller === \\"the first text\\" && /a second text/.test(l.why) && l.at[\\"a key\\"] ? 0 : 1)" f\'').startsWith('[["the first text","a key","a second text"],[],'), true);
t('AC4 the lines sed and awk take', sh('check "n" \'sed -n "/^WAITING ON YOU:/,\\$p" o | awk "/^It is parked/,0" | grep -q "a text"\''), '[["a text"],["^WAITING ON YOU:","^It is parked"],[]]');
t('AC4 a text a document is split at', js("const part = doc.split('**The heading.**')[1]?.split(' ## ')[0] ?? '';\nt('n', part.includes('a said text'), true);"), '[["**The heading.**","a said text"],[],[]]');

// A wanted text written by a command, or in a file, and what sed looks for.
t('AC4 a text a printf writes, its format and what it is given', sh('check "n" \'[ "$out" = "$(printf "1:Size: M\\n4:%s\\n" "Status: Done")" ] && [ "$x" = "$(echo "all is well")" ]\''),
  JSON.stringify([['1:Size: M\n4:…\n', 'Status: Done', 'all is well'], [], []]));
t('AC4 one in a glob, a grep, a variable, or a string of its own kind', sh("want=$(printf 'the first text')\ncheck \"n\" '[ \"$out\" = \"$want\" ] && [[ \"$out\" == *\"$(printf \"a second text\")\"* ]] && grep -qF \"$(printf \"a third text\")\" o'\ncheck \"m\" \"$(run it)\" $'two\\nlines of it'"),
  JSON.stringify([['the first text', 'a second text', 'a third text', 'two\nlines of it'], [], []]));
t('a text around a quoted command is read to its end', sh('check "n" \'[ "$out" = "$(cd "$SD" && pwd -P)/kept in it" ]\''), '[["…/kept in it"],[],[]]');
t('a printf handed to a program is its input, and is still in the prompt', read('tests/test_x.sh', 'check "n" \'[ "$(printf "an in put" | node "$B/x.mjs")" = "a read text" ]\'').held?.join(), 'an in put');
const WANTED_FILE = 'printf \'%s\\n\' "import {" "  B as z," > "$T/fixed.mjs"\ncat > "$T/want.txt" <<\'EOF\'\nthe wanted lines\nEOF\n';
t('AC4 a file a check compares: what the test wrote to it', sh('check "n" \'diff "$T/fixed.mjs" "$T/out.mjs" >/dev/null && last | cmp -s - "${T}/want.txt" && [ "$(cat "$T/want.txt")" = "$out" ]\'', '', WANTED_FILE),
  JSON.stringify([['the wanted lines\n', 'import {', '  B as z,'], [], []]));
t('AC4 and through a function of the file that is handed its name', sh('check "n" \'same want\'', '', `${WANTED_FILE}same(){ cmp -s "$T/$1.txt" "$T/$1.out"; }\n`), '[["the wanted lines\\n"],[],[]]');
const unchanged = read('tests/test_x.sh', 'check "n" \'cmp -s "$T/in.md" "$T/out.md"\'', '', 'printf "an in put" > "$T/in.md"\nnode "$B/x.mjs" "$T/in.md" > "$T/out.md"\n');
t('AC4 a file that is also an input is in the prompt as one', JSON.stringify([unchanged.texts, unchanged.held]), '[[],["an in put"]]');
t('AC4 a file the test does not write out names its check', shNamed('check "n" \'cmp -s "$T/a" "$T/b" && grep -q "a read text" o\''), MAY('tests/test_x.sh', 1));
t('AC4 what sed looks for in a substitution, whatever its delimiter, and a line it takes', sh("f=$(sed -n \"s/.*All of it is in \\(.*\\): judge.*/\\1/p\" o)\ncheck \"n\" 'sed -n -e \"s|^a/b \\(.*\\) kept|\\1|p\" -e \"\\\\,the next text,p\" o | grep -q x && [ -f \"$f\" ]'"),
  JSON.stringify([['x', 'the next text'], ['.*All of it is in \\(.*\\): judge.*', '^a/b \\(.*\\) kept'], []]));
t('a sed script that cannot be read is kept whole, and its check named', JSON.stringify(((r) => [r.held, r.why])(read('tests/test_x.sh', 'check "n" \'sed -n "s/an unread text/p" o | grep -q "a read text"\''))), JSON.stringify([['s/an unread text/p'], MAY('tests/test_x.sh', 1)]));
t('AC4 a text put in by sed, and one in a form not known, are in the prompt too', JSON.stringify([read('tests/test_x.sh', 'check "n" \'sed "s/x/a put in text/" o | grep -q "a read text"\'').held, read('tests/test_x.mjs', "t('n', [out.within('an unread text'), f()], [true, 'read']);").held]), '[["a put in text"],["an unread text"]]');

t('AC4 a file a check reads with cat, head or $(<…), each its own', sh('check "n" \'[ "$(cat "$T/a")" = "$out" ] && [ "$(head -n 1 "$T/b")" = "$out" ] && [ "$(< "$T/c")" = "$out" ]\'', '', 'printf "the first text" > "$T/a"\nprintf "a second text" > "$T/b"\nprintf "a third text" > "$T/c"\n'),
  '[["the first text","a second text","a third text"],[],[]]');

// Every other word a check holds is in the prompt, so no form of check has to be known for it to get there.
const wordsIn = (file) => (body, kept, ticket) => (read(file, body, ticket, kept).words ?? []).sort().join();
const shWords = wordsIn('tests/test_x.sh'), jsWords = wordsIn('tests/test_x.mjs');
t('AC4 a field or a word a shell check hands a function, whether or not this file defines it',
  shWords('check "n" \'[ "$(field D-2 state)" = "running" ] && [ "$(oq K-1 park.claim.session | wc -l)" = 1 ] && ! allows WebSearch && denied_line worker-web-read unset && lc_ok A\'', 'lc_ok(){ [ "$(lc .lane)" = "$1" ]; }\n'),
  '.lane,A,D-2,K-1,WebSearch,park.claim.session,state,unset,worker-web-read');
t('AC4 one in quotes, one in a variable, one a loop gives, and what a function is handed inside another check',
  shWords('for k in held waiting; do check "n" \'has "ready" && kept "$x" "$k"\'; done\nsays "m" "$(field D-2 state)" running', 'x=parked\nsays(){ check "$1" "[ \\"\\$2\\" = \\"\\$3\\" ]"; }\n'),
  'D-2,held,parked,ready,running,state,waiting');
t('AC4 the one a function falls back on', shWords('check "n" \'at D-2 >/dev/null\'', 'at(){ jq -r ".rows | get(\\"${2:-state}\\")" f; }\n'), 'D-2,f,state');
t('AC4 a field in a quoted program that nothing marks as one', shWords('check "n" \'jq -e "{state, by: \\$k} | has_all" f.json\''), 'by,f.json,state');
t('AC4 a text that is no sentence stands with those', read('tests/test_x.sh', 'check "n" \'has "$M/out" "* one"\'').held?.join(), '* one');
t('a command, its options, a redirect, a check\'s name and a word the ticket gives are none', shWords('check "name" \'! grep -q "x y" o 2>/dev/null && FLAG=1 my_run --json state >out\'', 'my_run(){ :; }\n', 'its state'), '--json,o');
t('AC4 the fields a JavaScript check takes out of a record by a pattern, or hands a helper',
  jsWords("import { near } from './helpers.mjs';\nconst { state, task: { by: who } } = run(x);\nfor (const { lane } of r.rows) t('n', [state, who, lane], [1, 2, 3]);\nt('m', near(r, 'held', { kind: 'x1' }) && r.rows.every(({ size }) => size > 1), true);\nt('o', r.env.MY_FLAG, 1);"),
  'MY_FLAG,by,env,held,kind,lane,size,state,task,x1');
t('what the code under test is given is none', jsWords("import { decide } from '../desk/bin/decide.mjs';\nt('n', decide({ kind: 'fast' }, 'slow'), 3);"), '');

// Every suite here, against a second, rough reading of its lines: each text a comparison on them plainly holds.
const FAILS = readdirSync(new URL('.', import.meta.url)).filter((f) => /\.(?:mjs|sh)$/.test(f)).map((f) => [f, readFileSync(new URL(f, import.meta.url), 'utf8')]);
const allDefs = FAILS.flatMap(([, text]) => text.split('\n').filter((l) => /FAIL/.test(l))).join('\n');
const ROUGH = { mjs: [/\.(?:includes|startsWith|endsWith|indexOf|split)\('([^'\\]+)'/g, /[!=]== '([^'\\]+)'/g], sh: [/\bgrep(?: -\w+)* (?:-- )?'([^'\\]+)'/g, /\bgrep(?: -\w+)* (?:-- )?"([^"$\\]+)"/g, /\*"([^"$\\]+)"\*/g, / = "([^"$\\]+)" \]/g, /\bgrep [^|]*-e "([^"$\\]+)"/g, /\b(?:contains|startswith|endswith|test|index)\(\\?"([^"$\\]+)\\?"/g, /[=!]= *\\"([^"$\\]+)\\"/g, /"\$\((?:printf|echo) "([^"$\\%]+)/g, /\\n([^"$\\%]+)"[^|]*\)" \]/g, /\bsed -nE? ["']s\/[.*^]*([^"'$\\/[(.*]+)/g] };
const CHECK = /^\s*(?:t\(|check ")|\b(?:ok|bad) "/;
const lost = [], texts = {};
// The words a check's line hands a function: `$(field D-2 state)`, `&& lc_ok A`.
const HANDED = [/\$\(([a-z]\w*)((?: [\w.-]+)+)(?= *[|)])/g, /(?:&& |! )([a-z]\w*)((?: [\w.-]+)+)(?= (?:&&|\|\|)|'$)/g];
const COMMAND = /^(?:\[|test|jq|e?grep|sed|awk|cat|wc|ls|cd|head|tail|sort|tr|cut|git|echo|printf|node|bash|sh|date|basename|dirname|find|stat|env|local|export|set|unset|return|exit|for|case|sleep|kill|wait|rm|mkdir|touch|command|time|if|while|until|true|false|seq|diff|cmp|timeout)$/;
const lostWords = [];
let unsure = 0, checks = 0, saidChars = 0, heldChars = 0, wordChars = 0, handed = 0;
for (const [f, text] of FAILS.filter(([f]) => f.startsWith('test_'))) {
  const got = comparedTexts({ diff: `+++ b/${f}\n@@ -0,0 +1,${text.split('\n').length} @@\n`, defs: allDefs, texts: { [f]: text } }, '');
  const all = [...got.texts, ...got.patterns].join('\n');
  text.split('\n').forEach((l, i) => {
    if (CHECK.test(l)) for (const re of ROUGH[f.split('.').pop()]) for (const [, x] of l.matchAll(re)) if (/\p{L}\s+\S*\p{L}/u.test(x.replace(/\b(?:true|false|null|undefined)\b/g, '')) && !all.includes(x)) lost.push(`${f}:${i + 1} ${x}`);
  });
  const every = new Set([...got.texts, ...got.patterns, ...got.names, ...(got.held ?? []), ...(got.words ?? [])]);
  if (f.endsWith('.sh')) text.split('\n').forEach((l, i, all) => {
    // A check's command often stands on the line after its name.
    if (CHECK.test(l) || (/\\$/.test(all[i - 1] ?? '') && CHECK.test(all[i - 1]))) for (const re of HANDED) for (const [, fn, args] of l.matchAll(re)) if (!COMMAND.test(fn)) for (const x of args.trim().split(' ')) if (/\p{L}/u.test(x) && !/^(?:true|false|null)$/.test(x)) { handed++; if (!every.has(x)) lostWords.push(`${f}:${i + 1} ${x}`); }
  });
  wordChars +=(got.words ?? []).join('').length;
  texts[f] = [...got.texts, ...got.patterns];
  saidChars += texts[f].join('').length;
  heldChars += (got.held ?? []).join('').length;
  const m = /could not be read: (\S+)/.exec(got.why ?? '');
  if (m) unsure += m[1].split(',').length;
  checks += text.split('\n').filter((l) => CHECK.test(l)).length;
}
t('most checks of the real suites are not named', unsure < checks / 2 || `${unsure} of ${checks}`, true);
t('and what they hold beside the texts read stays the shorter list', heldChars < saidChars || `${heldChars} characters held, ${saidChars} read`, true);
t('so does the list of its other words', wordChars < saidChars || `${wordChars} characters of words, ${saidChars} read`, true);
t('AC4 no check of a real shell suite loses a word it hands a function', `${lostWords.length} ${lostWords.slice(0, 20).join('\n')}`, '0 ');
t('and that reading finds a great many', handed > 1000 || handed, true);
t('AC4 no check of a real suite loses a text a comparison on its line holds', lost.slice(0, 20).join('\n'), '');
const SAID = {
  'test_worker_policy.mjs': ['expected OpenCode Go plus', 'it asked for Claude c2', 'or Claude c1, where DS-1 started'],
  'test_pass_fix_tries.mjs': ['the pager drops its last row', 'change nothing for them and do not park on them', 'the retry cap is left', 'only the person can settle it'],
  'test_desk_setup_subscription.mjs': ['Saves one row to `<CONFIG>`', '2. `Pin to <email>`, one per subscription'],
  'test_lint.sh': ['…/test_nolayer.sh: declares no layer', '…/bare.sh:1: mktemp -d with no template', '…/near_marked.sh:1: mktemp -d with no template', "} from '../a.mjs';", '  B as z,'],
  'test_self_review_growth.mjs': ['naming that row', '**Split** otherwise: file one follow-up ticket'],
  // Programs quoted in shell checks, and texts a document is split at.
  'test_pass_spawns.sh': ['deferred: past soft deadline — starting workers'],
  'test_pass_fixes.sh': ['To reverse it, override it here with merge: the session that asked reads the override', 'still red on "Lint"', 'main is still red on ', '^WAITING ON YOU:'],
  'test_pass_fixes_drafts.sh': ['accept AC3 as built, as the review recommends'],
  'test_pass_spawns_screenshots.sh': ['To reverse it, override it here with one column', 'two columns', '.*All it printed is in \\(.*\\): judge.*'],
  'test_pass_spawns_settlements.sh': ['^10 passes in a row .*MX-2 \\(behind MX-1 on src/a.ts\\)', '## Summary\nMakes p.'],
  'test_pass_spawns_cloud.sh': ['no tokens', 'Done.\n\nPreview: https://preview.example/63', 'Done.\n\n<!-- desk-commit: none -->\n\nCloses #901'],
  'test_pass_tracker.sh': ['Approval required', 'Review gate', 'search key in (J-1, J-2) 2 --fields=issuelinks,parent --json\nsearch key in (X-9, J-2) 2 --fields=resolution,resolutiondate,updated --json'],
  'test_pass_tracker_merge.sh': ['desk-jira transition DD-8', 'already fixed by PR #3011, but PR #3011 is open, not merged', 'is not on main', 'FX-5 was already fixed by PR #3010', 'jira-close is'],
  'test_cross_repo_children.sh': ['admit it there with cd …/studia-web'],
  'test_merge_driver_approval.sh': ['T-36 (an adopted PR', 'is still To Do', 'desk-jira transition T-36', 'none\tconfig §3 autopilot-merge is "no"'],
  // Texts a printf writes, in the other suites that want one.
  'test_batch_e2e_spine.sh': ['preflight …\nworker …'],
  'test_desk_config_file.sh': ['Lint\nUnit tests'],
  'test_desk_lines.sh': ['two\nthree'],
  'test_install_skips.sh': ['local my-vm\nOCI ghcr.io/cirruslabs/macos-sonoma-base:latest', ".*claude mcp add-json --scope user playwright '\\(.*\\)'$"],
  'test_jira.sh': ['1:Size: M\n4:Status: Done', '^wrote \\(.*\\): the Task sections of ticket-template.md$'],
  'test_merge_driver_holds.sh': ['…/hold-check-191-…-plan-read'],
  'test_merge_driver_second_rerun.sh': ['20610\tbuild'],
  'test_pass_other_repo.sh': ['…,…/studia-web,admit SV-3986 --by pass --json --assign no,null,null'],
  'test_setup_worktree_branch.sh': ['?? .claude/CLAUDE.md\n?? AGENTS.md\n?? CLAUDE.md\n?? apps/api/CLAUDE.md\n?? vendor/skill/AGENTS.md'],
  'test_setup_worktree_install.sh': ['pnpm install\nuv install'],
  'test_triage.sh': ['fix-thing\t1\tA'],
  'test_worktree_db_apps.sh': ['migrate …\nseed …\nmigrate …\nseed …', 'migrate widgets_t_2\nseed widgets_t_2\nmigrate widgets_t_2_apps_portal', 'migrate widgets_t_3\nseed widgets_t_3', 'migrate widgets_t_2_apps_portal\nseed widgets_t_2_apps_portal', 'migrate …\nseed …', './apps/portal/packages/db\tm1'],
  'test_intake.sh': ['h2. Design\nNo UI.', 'discard null\ndiscard moved to standing\ndiscard not needed now\ndiscard moved to standing\nedit null\nedit null\ndiscard null\nedit null',
    'it changes the spine, which is already filed as E-11: edit E-11 in Jira, then answer start\nE-7', '_Context: under E-30_\n\n## Outcome\nThe specs land first.',
    "admitted OB by ben into batch b1 (lane A, size S)\nadmitted OC by ben into batch b1 (lane A, size S)\nadmitted OA by ben into batch b1 (lane A, size S), held behind OC\nthe supervisor's next tick picks them up",
    "R is already in batch b1 (running)\nadmitted OD by ben into batch b1 (lane A, size S)\nnot admitted OE: triage failed: triage: claude exited 1: fix it and run /desk-admit OE again\nthe supervisor's next tick picks it up",
    'triage: SL-4 made 0 model calls', 'admitted SL-3 by ben into batch b1 (lane A, size S), held behind SL-2', 'started feature batch SC-1 on feat/SC-1-lines, beside the standing batch',
    'start without OUT-23', 'start /desk-autopilot H-31 in a session', 'start /desk-autopilot H-31', 'settle why V-4 could not join batch V-1, then /desk-admit V-4: lane C: needs a plan', 'CV-1 is already covered', 'CV-4 is already covered'],
  'test_base_sync_push.sh': ['base sync', 'BASE GATE'],
  'test_base_lint_pass.sh': ['acme/widgets baseline lint on feat/x'],
  'test_supervisor.sh': ['spawn loop', 'PRODUCTION BROKEN'],
  'test_pass_workers.sh': ['acme/widgets standing P-910', 'acme/widgets standing M-4', 'worker M-4'],
  'test_health.sh': ['health.mjs startEngine', 'docker did not answer'],
  'test_launch_guard.sh': ['health.mjs startEngine', 'docker did not answer', 'installed release', '/win/Docker Desktop.exe'],
  'test_harness.sh': ['Bash(gh pr merge *--auto*)', 'Bash(gh pr merge *--match-head-commit=*)', 'Bash(gh pr merge *--repo*--repo*)'],
  'test_triage_claude.sh': ['work 1 nokey\nwork 1 nokey','Bash(git commit:*)', '^Read.*[.]env'],
  'test_worker_contract.mjs': ['**Some refusals no setting unlocks.**', 'When the call parks, or `desk-ticket` says stop and wait for anything else:', '**A park asking for a file**'],
  'test_sentry_config.mjs': ['### Sentry'],
  'test_clerk_capture.mjs': ['\n## Signed in with a sign-in token (Clerk)\n'],
  'test_key_scan.mjs': ['a key committed in the repo'],
  'test_drift_asks.mjs': ['set it to /desk-setup'],
  'test_fix_tries.mjs': ['Its unresolved review threads:', 'The findings'],
  'test_levers_page.mjs': ['<section class="verdict"'],
};
t('AC4 real helpers that loop over their texts, conditions on an if line, tables of functions, quoted programs and split texts are read',
  Object.entries(SAID).flatMap(([f, want]) => want.filter((x) => !texts[f].includes(x)).map((x) => `${f}: ${x}`)).join('\n'), '');

const jest = read('src/x.test.ts', "expect(screen.getByText('Save changes')).toBeVisible();\nexpect(row.status).toEqual({ held_by: 'Nobody yet' });");
t('another runner\'s expect(…) statements are read', show(jest), '[["Save changes","Nobody yet"],[],["status","held_by"]]');
t('and pytest\'s asserts', show(read('tests/test_x.py', "assert out['held_by'] == 'Nobody yet'  # a note")), '[["Nobody yet"],[],["held_by"]]');
t('a file with no check it can read says so', /could be read/.test(read('tests/test_x.sh', 'grep -q new src.txt').why), true);

const notes = testNotes({ test_commands: [{ dir: '.', cmd: 'bash tests/run.sh' }], compared: { texts: ['a `quoted` word', 'two\nlines'], patterns: ['^a+'], names: ['held_by'], held: ['an unplaced text'], words: ['state'] } });
t('AC5 the notes give the command and refuse the rest', notes.includes('- `bash tests/run.sh`') && /Any other form is refused/.test(notes), true);
t('AC4 the notes list every text, pattern and name', ['- ``a `quoted` word``', '- `"two\\nlines"`', '- `^a+`', '`held_by`', '- `an unplaced text`', 'only an input to a test: `state`.'].every((s) => notes.includes(s)), true);
t('a task that records neither has no notes', testNotes({}), '');

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
console.log('all bench text checks passed');
