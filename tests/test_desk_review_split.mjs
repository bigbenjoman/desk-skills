// suite: desk-review split (a core of 20 KB or less, and each phase's rules in its own file)
// layer: L1
// covers: skills/** docs/** README.md
// tests/fixtures/desk-review-before-split.md is desk-review's SKILL.md as one file. Every heading,
// table row and paragraph of it must still be in the core or one reference file, the core must name
// the file for each phase, and every citation of a desk-review section must still find it.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAP } from './skill_size.mjs';
import { norm, walk } from './split_check.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const skill = join(root, 'skills/desk-review');
const refs = join(skill, 'references');
const core = readFileSync(join(skill, 'SKILL.md'), 'utf8');
const read = (f) => (f === 'SKILL.md' ? core : readFileSync(join(refs, f), 'utf8'));
const phaseFiles = readdirSync(refs).filter((f) => /^phase-.*\.md$/.test(f)).sort();
const files = ['SKILL.md', ...phaseFiles];
const before = readFileSync(join(root, 'tests/fixtures/desk-review-before-split.md'), 'utf8');

// AC1: the core is within the size check's cap (tests/skill_size.mjs, the static stage's check), and
// the file before the split was not.
const within = (s) => Buffer.byteLength(s) <= CAP;
t('AC1 the size check fails one byte over', within('x'.repeat(CAP + 1)), false);
t('AC1 and the file before the split would have failed it', within(before), false);

// AC3: the core's table names a file for every phase, each exists and holds that phase's heading,
// and no phase file on disk goes unnamed.
const PHASES = ['0', '1', '2', '3', '4', '5', '6', '7'];
const table = new Map([...core.matchAll(/^\| (\d) \| [^|]+ \| `references\/(phase-[\w-]+\.md)`/gm)].map((m) => [m[1], m[2]]));
t('AC3 the core table lists every phase', JSON.stringify([...table.keys()]), JSON.stringify(PHASES));
t('AC3 the phase files on disk are the ones the core names', JSON.stringify(phaseFiles), JSON.stringify([...table.values()].sort()));
for (const [n, f] of table) {
  t(`AC3 phase ${n}'s file ${f} exists`, existsSync(join(refs, f)), true);
  if (existsSync(join(refs, f))) t(`AC3 ${f} holds the "## Phase ${n}:" heading`, new RegExp(`^## Phase ${n}: `, 'm').test(read(f)), true);
}
const named = [...core.matchAll(/`references\/([\w.-]+\.md)`/g)].map((m) => m[1]);
t(`AC3 the core names reference files (${new Set(named).size})`, new Set(named).size >= 10, true);
t('AC3 every reference file the core names exists', JSON.stringify(named.filter((f) => !existsSync(join(refs, f)))), '[]');
t('AC3 a phase file that cannot be read stops the review', core.includes('**A phase file you cannot read stops the review.**'), true);

// AC2: each heading, table row and paragraph of the old file is in exactly one file, word for word:
// the static stage's check (tests/split_cases.mjs).
const lines = (f) => read(f).split('\n');

// DS-176 AC1: concurrent reviews share a scratchpad, so no skill or doc names a fixed path for a
// brief or the results file, and desk-review names a per-run one for each.
const docs = [...walk(join(root, 'skills')), ...walk(join(root, 'docs')), join(root, 'README.md')];
for (const fixed of ['desk-review-codex-brief.txt', 'desk-review-claude-brief.txt', 'desk-review-results.json']) {
  const naming = docs.filter((p) => readFileSync(p, 'utf8').includes(fixed));
  t(`DS-176 AC1 no skill or doc names the fixed path ${fixed}`, JSON.stringify(naming.map((p) => p.slice(root.length + 1))), '[]');
}
t('DS-176 AC1 Phase 3 writes the brief to a per-run path', read('phase-3-find.md').includes('<scratchpad>/desk-review-codex-brief-<run>.txt'), true);
t('DS-176 AC1 Phase 3 gives a Claude seat\'s brief a per-run path', read('phase-3-find.md').includes('`desk-review-<seat>-brief-<run>.txt`'), true);
t('DS-176 AC1 the core writes the results to a per-run path', core.includes('<scratchpad>/desk-review-results-<run>.json'), true);

// AC4: a citation of a desk-review section still finds it.
const sources = [...walk(join(root, 'skills')), ...walk(join(root, 'docs')), join(root, 'README.md')];
const label = (p) => `${basename(dirname(p))}/${basename(p)}`;
// Another skill or doc citing a desk-review phase by number: the core's table lists it.
let byPhase = 0;
for (const p of sources.filter((p) => !p.startsWith(skill + '/'))) {
  for (const m of norm(readFileSync(p, 'utf8')).matchAll(/desk-review`?(?:'s)? Phases? (\d)/g)) { byPhase++; t(`AC4 ${label(p)} cites desk-review Phase ${m[1]}: the core lists it`, table.has(m[1]), true); }
}
t(`AC4 the citations by phase were read (${byPhase})`, byPhase >= 3, true);
// Inside desk-review: a moved section is cited by its file, never as "SKILL.md Phase N".
const own = walk(skill);
for (const p of own) t(`AC4 ${label(p)} cites no phase as "SKILL.md Phase N"`, /SKILL\.md Phase \d/.test(norm(readFileSync(p, 'utf8'))), false);
// Every phase file another desk-review file names exists.
let byFile = 0;
for (const p of own) for (const m of readFileSync(p, 'utf8').matchAll(/(phase-\d-[\w-]+\.md)/g)) { byFile++; t(`AC4 ${label(p)} names ${m[1]}: it exists`, existsSync(join(refs, m[1])), true); }
t(`AC4 the citations by phase file were read (${byFile})`, byFile >= 15, true);
// A gotchas.md#anchor resolves to a heading of gotchas.md.
const slug = (h) => h.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-');
const anchors = new Set(readFileSync(join(refs, 'gotchas.md'), 'utf8').split('\n').filter((l) => /^#+ /.test(l)).map((l) => slug(l.replace(/^#+ /, ''))));
let byAnchor = 0;
for (const p of [...own, ...sources]) for (const m of readFileSync(p, 'utf8').matchAll(/gotchas\.md#([\w-]+)/g)) { byAnchor++; t(`AC4 ${label(p)} cites gotchas.md#${m[1]}: the heading exists`, anchors.has(m[1]), true); }
t(`AC4 the gotchas.md anchors were read (${byAnchor})`, byAnchor >= 5, true);
// A section named in italics inside desk-review (*Which review bar*, *The verdict*…) that names one
// of its own headings is in exactly one file.
const allHeadings = files.flatMap((f) => lines(f).filter((l) => /^#{2,3} /.test(l)).map((l) => l.replace(/^#+ /, '')));
const SECTIONS = ['Which review bar', 'Round 2 and above', 'Every seat\'s prompt', 'The verdict', 'Phases'];
for (const s of SECTIONS) {
  const cites = own.filter((p) => readFileSync(p, 'utf8').includes(`*${s}*`)).length;
  t(`AC4 *${s}* is cited inside desk-review (${cites})`, cites >= 1, true);
  t(`AC4 *${s}* is the start of exactly one heading`, allHeadings.filter((h) => h.startsWith(s)).length, 1);
}
// The old file's "(Phase 7)" and "(Phase 3, item 1)" pointers stay word for word (AC2), so they
// reach their section through the forwarding line of the phase file they name.
const FORWARDS = [
  ['phase-7-post.md', 'The verdict', /\(Phase 7\)/],
  ['phase-3-find.md', 'Every seat\'s prompt', /\(Phase 3, item 1\)/],
];
for (const [f, s, ptr] of FORWARDS) {
  const ptrs = phaseFiles.filter((p) => ptr.test(norm(read(p)))).length;
  t(`AC4 the old ${ptr.source.replace(/\\/g, '')} pointers are read (${ptrs})`, ptrs >= 1, true);
  t(`AC4 ${f} forwards to the core's *${s}*`, norm(read(f)).includes(`the core's *${s}*`), true);
}

// DS-1935: every documented probe is the finder's and refuter's own call, so it cannot pass where they
// fail. A bare `codex exec` left in these files would have to skip codex's trusted-directory check (DS-427).
const CODEX_DOCS = [
  ...phaseFiles.map((f) => join(refs, f)),
  join(root, 'skills/desk-autopilot/references/worker-contract-stage-3.md'),
  join(root, 'skills/desk-ticket/references/stage-4b-self-review.md'),
];
const codexCalls = CODEX_DOCS.flatMap((p) => readFileSync(p, 'utf8').split('\n').filter((l) => /^\s*codex exec /.test(l)).map((l) => [label(p), l.trim()]));
const probes = CODEX_DOCS.filter((p) => readFileSync(p, 'utf8').split('\n').some((l) => /^\s*node \S+(?: bin>)?\/codex-exec\.mjs review 'Reply with exactly: CODEX_OK'$/.test(l))).map(label);
t('DS-1935 AC2 the three documented probes run through codex-exec.mjs review', probes.length, 3);
for (const [f, l] of codexCalls) t(`DS-427 AC2 ${f}: "${l.slice(0, 50)}…" carries --skip-git-repo-check`, l.startsWith('codex exec --sandbox read-only --skip-git-repo-check '), true);
// DS-857 AC5: the finder and refuter calls run through codex-exec.mjs review, which sets those flags
// itself and ends the call at a timeout.
const reviewCalls = ['phase-3-find.md', 'phase-4-refute.md'].filter((f) => read(f).split('\n').some((l) => /^node <desk bin>\/codex-exec\.mjs review (?:--base origin\/<base> )?'/.test(l)));
t('DS-857 AC5 the lever-off finder and refuter calls are codex-exec.mjs review', reviewCalls.join(' '), 'phase-3-find.md phase-4-refute.md');

// DS-584: the requirements seat tags a gap code when a settled call, its own text, a same-review
// P0/P1 fix or a later-merged ticket settles it; a person gap names the seat's pick.
const req = norm(read('phase-5-requirements.md'));
t('DS-584 AC1 Bea reads the PR body\'s Decisions taken and the triage record\'s decided entries', req.includes('each line of the PR body\'s `### Decisions taken` section') && req.includes('the triage record\'s `decided` list'), true);
t('DS-584 AC1 a gap a settled call covers is code', req.includes('- a gap a settled call covers;'), true);
t('DS-584 AC2 a gap a later-merged ticket forces is code, named in an engineering decision', req.includes('a ticket merged after this one\'s triage added') && req.includes('`Engineering decision: keep <TICKET>\'s <behaviour>; <TICKET> merged after this ticket\'s triage`'), true);
t('DS-584 AC3 a gap whose text names its code change is code', req.includes('- a gap whose own `gap:` text names the code change that closes it;'), true);
t('DS-584 AC4 a gap caused by a same-review P0 or P1 fix is code', req.includes('- a gap that exists only because of the fix for a P0 or P1 found in this same review;'), true);
t('DS-584 AC5 a deployed-build check stays the person\'s call', req.includes('`settled_by` is `person` only when') && req.includes('can pass only on a deployed build'), true);
const personLine = /`- PERSON'S CALL · AC\d: "<criterion>" — [^`]+\. Recommended: <option>`/;
t('DS-584 AC5 the PERSON\'S CALL line format ends with the seat\'s Recommended pick', personLine.test(req), true);
t('DS-584 AC5 the report example carries a Recommended pick', /PERSON'S CALL · AC4: .*\. Recommended: \S/.test(read('phase-6-report.md')), true);
// DS-596: a gap a worker's own logged decision caused is code; reversing the decision closes it.
t('DS-596 AC3 a worker\'s logged call amends a criterion only by picking a reading', req.includes('A call this ticket\'s worker logged amends a criterion only by choosing between its readings, or by keeping a later-merged ticket\'s behaviour (below): any other that leaves a criterion unmet as worded amends nothing, and the gap is the worker\'s to close.'), true);
t('DS-596 AC3 a gap a decision this ticket\'s worker logged caused is code, unless the decision keeps a later-merged ticket\'s behaviour', req.includes('- a gap whose cause is a decision this ticket\'s worker logged, which reversing that decision closes, unless the decision keeps a later-merged ticket\'s behaviour (next);'), true);
t('DS-596 the later-merged-ticket decision still settles its gap on the next round', req.includes('so the next round reads it as a settled call'), true);
t('DS-596 AC4 a gap only the person can close is still person', req.includes('`settled_by` is `person` only when no change the ticket allows can close the gap'), true);
// A criterion about every instance of something gets one gap listing every site the seat can find, not a sample.
t('an "every X" criterion\'s gap names every missed site it can find, each as file:line, not a sample', req.includes('gets one gap naming **every site the diff misses that you can find**, each as `file:line`, never a sample'), true);
t('and says how it searched the reviewed tree', req.includes('search the reviewed tree for the thing itself (`git grep` at `<TIP>`) and say in the gap how you searched'), true);
// DS-2056: its places are listed apart from its text too, unless the row is off, and never bound a later round.
t('DS-2056 AC1 the search and every place go in the results file\'s places list', req.includes('`search:` (the one search that found them, on one line) and `places:` (every place, one `file:line` each)') && req.includes('puts them in the results file\'s `places` list'), true);
t('DS-2056 AC7 with the row off the list is left out', req.includes('unless `desk-env get gap-places` (config §3b "Review: gap place lists") prints `off`: then leave the list out'), true);
t('DS-2056 AC6 a later round checks the whole criterion again, places outside the list included', req.includes('On every later round Bea measures the whole criterion again at `<TIP>`, with a search of her own: places outside the last round\'s list included'), true);

// DS-834: every finder's brief, codex's too, carries one paragraph sending it to where a
// server-set value it branches on is set, and to say so rather than guess when that is not here.
const find = read('phase-3-find.md');
const trace = find.match(/^- \*\*Tracing a server-set value\.\*\*[\s\S]*?\n((?:  >.*\n)+)/m);
const tracePara = trace ? norm(trace[1].replace(/^  > ?/gm, '')) : '';
t('DS-834 AC1 a third exception traces a server-set value', norm(find).includes('with three exceptions**, all for claims'), true);
t('DS-834 AC1 the paragraph sends the finder to where the value is set', tracePara.includes('read where that value is set, the endpoint, handler or service that assigns it, at the reviewed revision'), true);
t('DS-834 AC1 and has it name that file in FILES READ', tracePara.includes('Name that file in FILES READ'), true);
t('DS-834 AC1 every Claude finder\'s prompt carries it word for word', norm(find).includes('Every Claude finder\'s prompt, the simplicity finder\'s included, then carries the paragraph under *Tracing a server-set value* (below), word for word'), true);
t('DS-834 AC2 a diff that branches on no such value reads as before', /^Where the diff branches on a value an API or server state sets/.test(tracePara) && norm(find).includes('a diff that branches on no such value reads exactly as before'), true);
t('DS-834 AC3 an unread source is a PREMISE at the branching line, and no other finding rests on it', tracePara.includes('report that as a `FINDING` with `severity: PREMISE` at the changed line that branches on the value, titled `source not read: <value>: <why>`, and raise no other finding that rests on what the source sets'), true);
t('DS-834 AC3 the report lists it under UNPROVEN PREMISES', norm(find).includes('The `PREMISE` is reported under `UNPROVEN PREMISES` (Phase 6) like any other'), true);
t('DS-834 AC4 the codex brief carries the same paragraph', norm(find).includes('After it, the brief carries the *Tracing a server-set value* paragraph (below), word for word.'), true);
t('DS-834 the do-not-survey rule stays in the codex brief', norm(find.replace(/^ *> ?/gm, '')).includes('Do not survey the repository.'), true);

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
