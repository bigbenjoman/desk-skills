// suite: design hand-off on Jira (design-backfill.mjs, run by desk-design migrate)
// layer: L2
// Each unfinished ticket a published design serves gets its Claude Design link and its boards' screens
// on Jira, written through a stand-in desk-jira that answers with the recorded response in
// fixtures/design-backfill/jira-get.json. Designs are trees in scratch git repos; migrate runs against
// a local bare remote. No browser: the tracked screens are files, and the render is a stand-in.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { backfill, designAttached, handoffAsk, linkLine, refLine, withDesignLines } from '../desk/bin/design-backfill.mjs';
import { handoffs, migrate, summaryOf } from '../desk/bin/design-migrate.mjs';
import { designSection } from '../desk/bin/desk-design.mjs';
import { repairDuplicateFieldLines, REPAIRABLE_FIELD_LINES } from '../desk/bin/jira-field-repairs.mjs';
import { scratch } from './scratch.mjs';

Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const T = scratch('desk-design-backfill-');
const put = (p, s) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); };
const git = (r, ...a) => execFileSync('git', ['-C', r, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const RECORDED = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/design-backfill/jira-get.json'), 'utf8')).fields;
const ME = RECORDED.assignee.accountId;
const OPEN = { name: 'In Progress', statusCategory: { key: 'indeterminate' } };
const clone = (x) => JSON.parse(JSON.stringify(x));
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

// A stand-in desk-jira over the recorded response: each ticket starts as it, open, with the overrides given.
function fakeJira(tickets) {
  const store = new Map(Object.entries(tickets).map(([k, o]) => [k, { ...clone(RECORDED), status: OPEN, ...o }]));
  const calls = [];
  let next = 20000;
  return {
    calls, store,
    read: (k) => (store.has(k) ? clone(store.get(k)) : null),
    // desk-jira facts stands in as: every line opening with a Status, Priority or Size label.
    facts: (text) => text.split('\n').flatMap((l, i) => (/^(?:status|priority|size):/i.test(l) ? [i + 1] : [])),
    edit: (k, text) => { calls.push(['edit', k]); store.get(k).description = text; },
    comment: (k, text) => { calls.push(['comment', k, text]); },
    attach: (k, files) => {
      calls.push(['attach', k, ...files.map((f) => basename(f))]);
      for (const f of files) store.get(k).attachment.push({ id: String(next++), filename: basename(f), mimeType: 'image/png', size: readFileSync(f).length });
    },
  };
}

// A design folder committed in repo <r>: its tree, as migrate hands it to backfill.
const R = join(T, 'designs');
execFileSync('git', ['init', '-q', '-b', 'main', R]);
const board = (name, width) => ({ name, width, file: `${name.toLowerCase()}.html` });
function design(name, { url = `https://claude.ai/design/p/${name}`, version = '3', tickets, boards = [board('Home', 390), board('Cart', 1280)], screens = true, drawn = true }) {
  const at = join(R, name);
  put(join(at, 'source.json'), JSON.stringify({ url, version, kind: 'canvas', boards, tickets }));
  for (const b of boards) put(join(at, b.file), `<p>${b.name}</p>`);
  if (screens) {
    const images = boards.map((b) => ({ board: b.name, screen: b.name.toLowerCase(), width: b.width, drawn, file: `screens/${b.name.toLowerCase()}@${b.width}.png` }));
    for (const s of images) put(join(at, s.file), PNG);
    put(join(at, 'screens/screens.json'), JSON.stringify({ version, images }));
  }
  git(R, 'add', '-A'); git(R, 'commit', '-q', '-m', name);
  const tree = git(R, 'rev-parse', `HEAD:${name}`);
  return { name, ref: `refs/desk/designs/${name}`, tip: tree, copies: [{ branch: 'main', tree }] };
}
const keyN = (n) => `DS-${n}`;
const ask = [];
const fileAsk = (a) => { ask.push(a); return `needs-you: ask:${ask.length} recorded`; };
const said = [];
const say = (l) => said.push(l);
const run = (o) => backfill({ root: R, repo: 'o/r', ticket: () => ({ state: 'open' }), perms: { edit: 'yes', others: 'no', comment: 'yes' }, me: ME, projects: ['DS'], renderDir: () => { throw new Error('no render expected'); }, fileAsk, say, ...o });

// A folder of 53 tickets, three naming boards, every fifth finished.
const tickets53 = Array.from({ length: 53 }, (_, i) => ({ key: keyN(i + 1), boards: i < 3 ? ['Home'] : [] }));
tickets53[1].boards = ['Home', 'Cart'];
const F = design('F53', { tickets: tickets53 });
const finished = new Set(tickets53.filter((_, i) => (i + 1) % 5 === 0).map((x) => x.key));
const j1 = fakeJira(Object.fromEntries(tickets53.map((x) => [x.key, {}])));
const before2 = clone(j1.store.get('DS-2').attachment);
const r1 = await run({ designs: [F], jira: j1, ticket: (k) => (finished.has(k) ? { state: 'finished', at: '2026-11-01' } : { state: 'open' }) });
const written = new Set(j1.calls.map((c) => c[1]));
t('53 tickets: only the unfinished ones are written', `${written.size} ${[...finished].some((k) => written.has(k))} ${r1.written.length}`, '43 false 43');
t('AC5: a finished ticket is not even read for writing', [...finished].every((k) => j1.store.get(k).description === RECORDED.description), true);
const d1 = designSection(j1.store.get('DS-1').description);
t('AC1: the Design section gains the artifact link', d1.includes(linkLine('https://claude.ai/design/p/F53')), true);
t('AC1: the link goes at the end of the Design section, before Out of scope', j1.store.get('DS-1').description.indexOf('Claude Design:') < j1.store.get('DS-1').description.indexOf('h2. Out of scope'), true);
t('AC2: one screen per board the ticket names, at its drawn width', j1.calls.filter((c) => c[0] === 'attach' && ['DS-1', 'DS-2'].includes(c[1])).map((c) => c.slice(1).join(' ')).join(' | '), 'DS-1 design-F53@home@390.png | DS-2 design-F53@home@390.png design-F53@cart@1280.png');
t('AC2: screens come from the tracked drawn-width renders, no render run', r1.written.find((w) => w.key === 'DS-1').wrote.join(', '), 'the Claude Design link, 1 screen (tracked)');
t('AC3: a ticket naming no boards gets the link and the design ref line, and no screens', `${designSection(j1.store.get('DS-4').description).includes(refLine('refs/desk/designs/F53', 'F53'))} ${j1.calls.some((c) => c[0] === 'attach' && c[1] === 'DS-4')}`, 'true false');
t('AC3: a ticket with boards gets no ref line', designSection(j1.store.get('DS-1').description).includes('Design ref:'), false);
t('AC4: the other attachment is still there, unchanged', JSON.stringify(j1.store.get('DS-2').attachment.filter((a) => !a.filename.startsWith('design-'))), JSON.stringify(before2));
t('AC4: the rest of the description is kept', j1.store.get('DS-4').description.replace(`\n${linkLine('https://claude.ai/design/p/F53')}\n${refLine('refs/desk/designs/F53', 'F53')}`, ''), RECORDED.description);
t('a clean run files no needs-you item', ask.length, 0);

// AC8: a second run writes nothing.
const callsBefore = j1.calls.length;
const r2 = await run({ designs: [F], jira: j1, ticket: (k) => (finished.has(k) ? { state: 'finished', at: '2026-11-01' } : { state: 'open' }) });
t('AC8: a re-run writes nothing', `${j1.calls.length - callsBefore} ${r2.written.length} ${r2.skipped.filter((s) => s.why === 'already handed off').length}`, '0 0 43');
t('AC8: screens attached by hand under the design\'s name count as there', designAttached('F53', [{ filename: 'design-F53@home@390.png' }]), true);

// AC6: jira-edit not yes, another's ticket, an unassigned one, a failed render, a failed write.
ask.length = 0;
const G = design('G', { tickets: [{ key: 'DS-60', boards: ['Home'] }, { key: 'DS-61', boards: [] }, { key: 'DS-62', boards: [] }], screens: false });
const j2 = fakeJira({ 'DS-60': {}, 'DS-61': { assignee: { accountId: 'someone', displayName: 'Sam' } }, 'DS-62': { assignee: null } });
const r3 = await run({ designs: [G], jira: j2, perms: { edit: 'no', others: 'no' } });
t('AC6: jira-edit not yes writes nothing and names each ticket with its reason', `${j2.calls.length} ${r3.failed.map((f) => `${f.key}:${f.why}`).join(' | ')}`, '0 DS-60:config §3 jira-edit is "no" | DS-61:config §3 jira-edit is "no" | DS-62:config §3 jira-edit is "no"');
t('AC6: one needs-you item for the repo, naming each ticket and its link', `${ask.length} ${['DS-60', 'DS-61', 'DS-62', 'https://claude.ai/design/p/G'].every((s) => ask[0].text.includes(s))}`, '1 true');
t('AC6: the item carries the contract needs-you asks for', ['blocked', 'why', 'recommendation', 'ifSilent'].every((k) => handoffAsk(r3.failed, 'o/r')[k]), true);
ask.length = 0;
const r4 = await run({ designs: [G], jira: j2, perms: { edit: 'yes', others: 'ask' }, renderDir: async () => { throw new Error('board "Home" painted nothing'); } });
t('AC6: someone else\'s and an unassigned ticket under jira-others ask are not written', `${r4.failed.find((f) => f.key === 'DS-61')?.why} | ${r4.failed.find((f) => f.key === 'DS-62')?.why}`, 'it is assigned to Sam, and config §3 jira-others is "ask" | it is unassigned, and config §3 jira-others is "ask"');
t('AC6: a failed render names the reason, and says the link went on before it', r4.failed.find((f) => f.key === 'DS-60')?.why, 'its screens could not be rendered (board "Home" painted nothing); the Claude Design link went on before it');
t('AC6: still one needs-you item', ask.length, 1);
ask.length = 0;
const j3 = fakeJira({ 'DS-70': {} });
j3.attach = () => { throw new Error('desk-jira attach failed (413 too large)'); };
const H = design('H', { tickets: [{ key: 'DS-70', boards: ['Cart'] }] });
const r5 = await run({ designs: [H], jira: j3 });
t('AC6: a failed attach is named', r5.failed[0]?.why, 'desk-jira attach failed (413 too large); the Claude Design link went on before it');
ask.length = 0;

// A board the tracked renders lack: the ref's copy is rendered, once for the design.
let renders = 0;
const K = design('K', { tickets: [{ key: 'DS-80', boards: ['Cart'] }, { key: 'DS-81', boards: ['Cart'] }], screens: false });
const j4 = fakeJira({ 'DS-80': {}, 'DS-81': {} });
const r6 = await run({ designs: [K], jira: j4, renderDir: async (at) => {
  renders++;
  put(join(at, 'screens/cart@1280.png'), PNG);
  put(join(at, 'screens/screens.json'), JSON.stringify({ version: '3', images: [{ board: 'Cart', screen: 'cart', width: 1280, drawn: true, file: 'screens/cart@1280.png' }] }));
} });
t('AC2: with no tracked renders the screens are rendered, once per design', `${renders} ${r6.written.map((w) => w.wrote.join(', ')).join(' | ')}`, '1 the Claude Design link, 1 screen (rendered) | the Claude Design link, 1 screen (rendered)');

// A tracked copy whose board is rendered only at a width it was not drawn for: rendered instead.
const W = design('W', { tickets: [{ key: 'DS-85', boards: ['Cart'] }], drawn: false });
const j5 = fakeJira({ 'DS-85': {} });
const r7 = await run({ designs: [W], jira: j5, renderDir: async (at) => {
  put(join(at, 'screens/cart@1280.png'), PNG);
  put(join(at, 'screens/screens.json'), JSON.stringify({ version: '3', images: [{ board: 'Cart', screen: 'cart', width: 1280, drawn: true, file: 'screens/cart@1280.png' }] }));
} });
t('AC2: a tracked render at a non-drawn width is not used; the board is rendered', r7.written[0]?.wrote.join(', '), 'the Claude Design link, 1 screen (rendered)');

// No Jira project configured: no ticket is known to be the repo's, so none is written.
const jp = fakeJira({ 'DS-90': {}, 'SV-90': {} });
const P = design('P', { tickets: [{ key: 'DS-90', boards: [] }, { key: 'SV-90', boards: [] }] });
const r8 = await run({ designs: [P], jira: jp, projects: [] });
t('an empty projects list writes nothing and names config §4 Jira project', `${jp.calls.length} ${r8.failed.map((f) => `${f.key}:${f.why}`).join(' | ')} ${ask.length}`, '0 DS-90:config §4 Jira project is unset | SV-90:config §4 Jira project is unset 1');
ask.length = 0;

// AC9: two Jira sites; each repo writes only its own project's tickets, to its own site.
const M = design('M', { tickets: [{ key: 'DS-90', boards: [] }, { key: 'SV-90', boards: [] }] });
const siteDS = fakeJira({ 'DS-90': {} });
const siteSV = fakeJira({ 'SV-90': {} });
await run({ designs: [M], jira: siteDS, projects: ['DS'] });
await run({ designs: [M], jira: siteSV, projects: ['SV'] });
t('AC9: each site gets only its own project\'s tickets', `${siteDS.calls.map((c) => c[1]).join(' ')} | ${siteSV.calls.map((c) => c[1]).join(' ')}`, 'DS-90 | SV-90');
t('AC9: a ticket of another project is named, not filed as a failure', `${said.some((l) => l.includes('nothing written to SV-90, which is not in this repo\'s Jira project (DS)'))} ${ask.length}`, 'true 0');

// withDesignLines: a markdown text with no Design section gets one before Out of scope.
t('withDesignLines: a new Design heading before Out of scope, always wiki h2 (Jira descriptions are wiki markup)', withDesignLines('## Outcome\nx\n\n## Out of scope\n* y', ['L']), '## Outcome\nx\n\nh2. Design\nL\n\n## Out of scope\n* y');
t('withDesignLines: with no later section, at the end', withDesignLines('h2. Outcome\nx\n', ['L']), 'h2. Outcome\nx\n\nh2. Design\nL');
t('the repair allow-list is exported for other Jira writers', REPAIRABLE_FIELD_LINES.join(', '), 'Status, Priority, Size, Claude Design, Design ref');
const withDesign = (lines, head = '') => `${head}${RECORDED.description.replace('h2. Design\n', `h2. Design\n${lines.join('\n')}\n`)}`;
const codeFields = withDesign(['{code}', 'Owner: Ada', 'Owner: Ada', '{code}']);
const codeRepair = repairDuplicateFieldLines(codeFields, []);
t('repeated lines inside a code block are neither repaired nor refused', `${codeRepair.text === codeFields} ${codeRepair.removed.length} ${codeRepair.blocked.length}`, 'true 0 0');
t('only the lines desk-jira names are removed outside the Design section', repairDuplicateFieldLines('Size: M\nNote: a\nNote: a\nStatus: x', [4]).text, 'Size: M\nNote: a\nNote: a');

// AC1, AC2: the lines desk-jira refuses go; a repeated design line keeps its last copy; another design's lines stay.
const dupLink = linkLine('https://claude.ai/design/p/DUP');
const staleLink = 'Claude Design: https://claude.ai/design/p/OTHER';
const oldRef = 'Design ref: refs/desk/designs/DUP on origin';
const duplicateText = withDesign([staleLink, oldRef, dupLink, dupLink, refLine('refs/desk/designs/DUP', 'DUP')], 'Size: S\nPriority: P1\n');
const jd = fakeJira({ 'DS-110': { description: duplicateText } });
const rd = await run({ designs: [design('DUP', { tickets: [{ key: 'DS-110', boards: [] }] })], jira: jd });
const repaired = jd.store.get('DS-110').description;
const lines = (prefix) => designSection(repaired).split('\n').filter((l) => l.startsWith(prefix)).join('|');
t('AC1: the lines desk-jira refuses are removed and the hand-off finishes', `${rd.written.length} ${/^(Size|Priority):/m.test(repaired)} ${jd.calls.filter((c) => c[0] === 'edit').length}`, '1 false 1');
t('AC1: a repeated design ref keeps its last line', lines('Design ref:'), refLine('refs/desk/designs/DUP', 'DUP'));
t('AC1: a repeated link goes, and another design\'s link stays', lines('Claude Design:'), `${staleLink}|${dupLink}`);
const repairComments = jd.calls.filter((c) => c[0] === 'comment');
t('AC2: one one-line comment names each line removed', `${repairComments.length} ${repairComments[0]?.[2].split('\n').length} ${['Size: S', 'Priority: P1', oldRef, dupLink].every((l) => repairComments[0]?.[2].includes(JSON.stringify(l)))}`, '1 1 true');
t('AC2: the hand-off says it removed lines and commented', rd.written[0]?.wrote.join(', '), 'the removal of 4 lines, a comment naming what was removed');

// A line desk-jira lets through (a first-line Size where config names no Size field) is kept.
const jk = fakeJira({ 'DS-113': { description: `Size: M\n${RECORDED.description}` } });
await run({ designs: [design('KEEP', { tickets: [{ key: 'DS-113', boards: [] }] })], jira: { ...jk, facts: () => [] } });
t('a Size line desk-jira does not refuse stays', `${jk.store.get('DS-113').description.startsWith('Size: M\n')} ${jk.calls.filter((c) => c[0] === 'comment').length}`, 'true 0');

// One ticket in two designs keeps both links and refs, and a second run writes nothing.
const jt = fakeJira({ 'DS-112': {} });
const both = [design('TWOA', { tickets: [{ key: 'DS-112', boards: [] }] }), design('TWOB', { tickets: [{ key: 'DS-112', boards: [] }] })];
await run({ designs: both, jira: jt });
const twoCalls = jt.calls.length;
const rt = await run({ designs: both, jira: jt });
t('a ticket in two designs keeps both links and refs', ['TWOA', 'TWOB'].every((n) => designSection(jt.store.get('DS-112').description).includes(linkLine(`https://claude.ai/design/p/${n}`)) && designSection(jt.store.get('DS-112').description).includes(`refs/desk/designs/${n}`)), true);
t('a ticket in two designs: the second run writes nothing', `${jt.calls.length - twoCalls} ${rt.skipped.length}`, '0 2');

// AC3: a repeated line in the Design section that is not on the allow-list parks, naming it, before any write.
ask.length = 0;
const jb = fakeJira({ 'DS-111': { description: withDesign(['Figma: https://figma.com/f/1', 'Figma: https://figma.com/f/1']) } });
const rb = await run({ designs: [design('BAD', { tickets: [{ key: 'DS-111', boards: [] }] })], jira: jb });
t('AC3: a repeated line off the allow-list parks, naming it, without a write', `${jb.calls.length} ${rb.failed[0]?.why} ${ask.length}`, '0 its Design section repeats Figma, which is not on the repair allow-list (Status, Priority, Size, Claude Design, Design ref) 1');
ask.length = 0;
const jnote = fakeJira({ 'DS-114': { description: `Note: a\nNote: a\n${withDesign(['Figma: https://figma.com/f/1', 'Figma: https://figma.com/f/2'])}` } });
const rn = await run({ designs: [design('NOTE', { tickets: [{ key: 'DS-114', boards: [] }] })], jira: jnote });
t('a label repeated outside the Design section, or with two values, does not park', `${rn.written.length} ${rn.failed.length}`, '1 0');

// A comment that fails after the edit: the ask carries its text, since a rerun has nothing left to repair.
const jc = fakeJira({ 'DS-115': { description: `Size: S\n${RECORDED.description}` } });
const rc = await run({ designs: [design('CMT', { tickets: [{ key: 'DS-115', boards: [] }] })], jira: { ...jc, comment: () => { throw new Error('desk-jira comment failed (503)'); } } });
t('AC2: a failed comment names the text to post and that the removal went on', `${rc.failed[0]?.why.includes('post it by hand: design hand-off: removed a description line that copies a Jira field or repeats a Design line: "Size: S"')} ${rc.failed[0]?.why.endsWith('; the removal of a line, the Claude Design link and a line naming refs/desk/designs/CMT went on before it')}`, 'true true');

// config §3 jira-comment decides the comment by itself: at yes it is posted, else its text is the person's to
// post and the rest of the hand-off still goes on.
{
  const at = async (comment, n) => {
    const key = `DS-${n}`, j = fakeJira({ [key]: { description: `Size: S\n${RECORDED.description}` } });
    const r = await run({ designs: [design(`PERM${n}`, { tickets: [{ key, boards: ['Home'] }] })], jira: j, perms: { edit: 'yes', others: 'no', comment } });
    return { r, calls: j.calls.map((c) => c[0]).join(' ') };
  };
  const NOTE = 'design hand-off: removed a description line that copies a Jira field or repeats a Design line: "Size: S"';
  ask.length = 0;
  const yes = await at('yes', 140);
  t('jira-comment yes: the comment is posted and nothing is asked', `${yes.calls} | ${yes.r.failed.length} ${ask.length}`, 'edit comment attach | 0 0');
  for (const [perm, n] of [['ask', 141], ['no', 142], [undefined, 143]]) {
    ask.length = 0;
    const { r, calls } = await at(perm, n);
    t(`jira-comment ${perm ?? 'unset'}: no comment is posted, and the screens still go on`, calls, 'edit attach');
    t(`jira-comment ${perm ?? 'unset'}: the needs-you item names the row, its value and the text to post by hand`, `${ask.length} ${ask[0]?.text.includes(`config §3 jira-comment is "${perm ?? 'unset'}"; the comment naming the lines removed is not posted, so post it by hand: ${NOTE}; `)}`, '1 true');
    t(`jira-comment ${perm ?? 'unset'}: it says what did go on`, r.failed[0]?.why.endsWith('; the removal of a line, the Claude Design link and 1 screen (tracked) went on before it'), true);
  }
  ask.length = 0;
}

// A read-back that fails after the edit: the lines are gone, so the ask still carries the comment's text.
const jr = fakeJira({ 'DS-116': { description: `Size: S\n${RECORDED.description}` } });
const rr = await run({ designs: [design('BACK', { tickets: [{ key: 'DS-116', boards: [] }] })], jira: { ...jr, read: (k) => (jr.calls.some((c) => c[0] === 'edit') ? null : jr.read(k)) } });
t('AC2: a read-back failing after the edit names the comment to post by hand', `${rr.failed[0]?.why.startsWith('written, but its Design section reads back without https://claude.ai/design/p/BACK')} ${rr.failed[0]?.why.includes('post it by hand: design hand-off: removed a description line that copies a Jira field or repeats a Design line: "Size: S"')} ${jr.calls.filter((c) => c[0] === 'comment').length}`, 'true true 0');
const jf = fakeJira({ 'DS-117': { description: `Size: S\n${RECORDED.description}` } });
const rf = await run({ designs: [design('FACT', { tickets: [{ key: 'DS-117', boards: [] }] })], jira: { ...jf, read: (k) => { if (jf.calls.some((c) => c[0] === 'edit')) throw new Error('desk-jira get failed (503)'); return jf.read(k); } } });
t('AC2: a read-back that throws after the edit names the comment to post by hand', `${rf.failed[0]?.why.includes('desk-jira get failed (503)')} ${rf.failed[0]?.why.includes('post it by hand: design hand-off: removed')}`, 'true true');
const jh = fakeJira({ 'DS-124': { description: `Size: S\n${RECORDED.description}` } });
const rh = await run({ designs: [design('HELD', { tickets: [{ key: 'DS-124', boards: [] }] })], jira: { ...jh, edit: (k) => { jh.calls.push(['edit', k]); } } });
t('an edit that reads back unwritten asks for no comment', `${rh.failed[0]?.why} | ${jh.calls.map((c) => c[0]).join(' ')}`, 'written, but its description reads back with the lines removed still in it | edit');

// An edit that throws: desk-jira edit reads back after its write, so it can fail with the lines already gone.
const BYHAND = 'post it by hand: design hand-off: removed a description line that copies a Jira field or repeats a Design line: "Size: S"';
const editThrows = async (name, key, { lands, unread = false }) => {
  const j = fakeJira({ [key]: { description: `Size: S\n${RECORDED.description}` } });
  let threw = false;
  const failing = { ...j, edit: (k, text) => { if (lands) j.edit(k, text); threw = true; throw new Error('desk-jira edit failed (503)'); }, read: (k) => (unread && threw ? null : j.read(k)) };
  const d = design(name, { tickets: [{ key, boards: [] }] });
  const r = await run({ designs: [d], jira: failing });
  return { j, d, why: r.failed[0]?.why ?? '' };
};
const landed = await editThrows('LAND', 'DS-119', { lands: true });
t('AC2: an edit that lands and then throws names the comment to post by hand, and the removal', landed.why, `desk-jira edit failed (503), though its description was written; the comment naming the lines removed is not posted, so ${BYHAND}; the removal of a line went on before it`);
const unlanded = await editThrows('NOLAND', 'DS-120', { lands: false });
t('an edit that throws without landing asks for no comment', unlanded.why, 'desk-jira edit failed (503)');
const again = await run({ designs: [unlanded.d], jira: unlanded.j });
t('AC2: its rerun repairs the ticket and comments', `${again.written.length} ${unlanded.j.calls.map((c) => c[0]).join(' ')}`, '1 edit comment');
const unread = await editThrows('UNREAD', 'DS-121', { lands: true, unread: true });
t('AC2: an edit that throws and cannot be read back names the comment, on a condition', unread.why, `desk-jira edit failed (503), and whether it was written could not be checked (Jira could not return DS-121); if the lines this comment names are gone from the description, ${BYHAND}`);

// AC1: a ticket already holding this design's link and ref, one of them twice, is repaired though the
// hand-off has no line of its own to add; a second run then has nothing to write.
const onlyLink = linkLine('https://claude.ai/design/p/ONLY');
const onlyRef = refLine('refs/desk/designs/ONLY', 'ONLY');
const ONLY = design('ONLY', { tickets: [{ key: 'DS-122', boards: [] }, { key: 'DS-123', boards: ['Home'] }] });
const jo = fakeJira({
  'DS-122': { description: withDesign([onlyLink, onlyRef, onlyLink, onlyRef]) },
  'DS-123': { description: withDesign([onlyLink, onlyLink]), attachment: [{ id: '1', filename: 'design-ONLY@home@390.png' }] },
});
const ro = await run({ designs: [ONLY], jira: jo });
t('AC1: a repeated design line alone is repaired, with its comment', `${ro.written.map((w) => `${w.key}: ${w.wrote.join(', ')}`).join(' | ')} | ${jo.calls.map((c) => c[0]).join(' ')}`, 'DS-122: the removal of 2 lines, a comment naming what was removed | DS-123: the removal of a line, a comment naming what was removed | edit comment edit comment');
t('AC1: the last copy of each repeated design line is kept', `${jo.store.get('DS-122').description === withDesign([onlyLink, onlyRef])} ${jo.store.get('DS-123').description === withDesign([onlyLink])}`, 'true true');
const onlyCalls = jo.calls.length;
const ro2 = await run({ designs: [ONLY], jira: jo });
t('AC1: the run after that repair writes nothing', `${jo.calls.length - onlyCalls} ${ro2.skipped.map((s) => s.why).join(', ')}`, '0 already handed off, already handed off');

// A refused line that is itself a heading splits the Design section: taking it out exposes a repeated link,
// so the one edit removes both and the one comment names both, whether the edit succeeds or lands and throws.
const splitFacts = (text) => text.split('\n').flatMap((l, i) => (/^h3\. Priority:/.test(l) ? [i + 1] : []));
const split = (name, key, description, edit) => {
  const j = fakeJira({ [key]: { description } });
  return { j, go: () => run({ designs: [design(name, { tickets: [{ key, boards: ['Home'] }] })], jira: { ...j, facts: splitFacts, ...(edit ? { edit: edit(j) } : {}) } }) };
};
const HEADING = 'h3. Priority: P1';
const splitLink = linkLine('https://claude.ai/design/p/SPLIT');
const sp = split('SPLIT', 'DS-125', withDesign([splitLink, HEADING, splitLink]));
const rsp = await sp.go();
t('AC1, AC2: a link repeated across a refused heading goes with it, in one edit and one comment', `${rsp.written.length} ${sp.j.store.get('DS-125').description === withDesign([splitLink])} ${sp.j.calls.map((c) => c[0]).join(' ')} ${[splitLink, HEADING].every((l) => sp.j.calls[1]?.[2].includes(JSON.stringify(l)))}`, '1 true edit comment attach true');
const throwLink = linkLine('https://claude.ai/design/p/SPLITTHROW');
const st = split('SPLITTHROW', 'DS-126', withDesign([throwLink, HEADING, throwLink]), (j) => (k, text) => { j.edit(k, text); throw new Error('desk-jira edit failed (503)'); });
const rst = await st.go();
t('AC2: the same edit landing and then throwing names both lines in the comment to post by hand', `${rst.failed[0]?.why.startsWith('desk-jira edit failed (503), though its description was written')} ${[throwLink, HEADING].every((l) => rst.failed[0]?.why.includes(JSON.stringify(l)))}`, 'true true');
const underLink = linkLine('https://claude.ai/design/p/UNDER');
const un = split('UNDER', 'DS-127', withDesign([HEADING, underLink]));
await un.go();
t('a link under a refused heading is not added again, and the comment names only the heading', `${un.j.store.get('DS-127').description === withDesign([underLink])} ${un.j.calls[1]?.[2].includes('Claude Design:')}`, 'true false');

// AC3: with no line to add, a repeated design line beside a repeated line off the allow-list parks, with
// and without screens to send. One whose only repeat is off the list is already handed off.
ask.length = 0;
const mixLink = linkLine('https://claude.ai/design/p/MIX');
const mixRef = refLine('refs/desk/designs/MIX', 'MIX');
const figma = 'Figma: https://figma.com/f/1';
const jx = fakeJira({
  'DS-128': { description: withDesign([mixLink, mixLink, mixRef, figma, figma]) },
  'DS-129': { description: withDesign([mixLink, mixLink, figma, figma]) },
  'DS-130': { description: withDesign([mixLink, mixRef, figma, figma]) },
});
const rx = await run({ designs: [design('MIX', { tickets: [{ key: 'DS-128', boards: [] }, { key: 'DS-129', boards: ['Home'] }, { key: 'DS-130', boards: [] }] })], jira: jx });
t('AC3: a repeated design line beside a repeated off-list line parks, naming it, with and without screens to send', `${jx.calls.length} ${rx.failed.map((f) => `${f.key} ${f.why.startsWith('its Design section repeats Figma, which is not on the repair allow-list')}`).join(' ')} ${ask.length}`, '0 DS-128 true DS-129 true 1');
t('a handed-off ticket repeating only an off-list line is left as it is', rx.skipped.map((s) => `${s.key} ${s.why}`).join(', '), 'DS-130 already handed off');
ask.length = 0;

// AC3: a ticket whose only repeat is off the list, and which needs only screens, parks before any is
// attached, whether it has none of them or some. With every screen on it, it is already handed off.
const owedLink = linkLine('https://claude.ai/design/p/OWED');
const owed = { description: withDesign([owedLink, figma, figma]) };
const shot = (name) => ({ id: name, filename: `design-OWED@${name}.png` });
const jw = fakeJira({
  'DS-131': owed,
  'DS-132': { ...owed, attachment: [shot('home@390')] },
  'DS-133': { ...owed, attachment: [shot('home@390'), shot('cart@1280')] },
});
const rw = await run({ designs: [design('OWED', { tickets: ['DS-131', 'DS-132', 'DS-133'].map((key) => ({ key, boards: ['Home', 'Cart'] })) })], jira: jw });
t('AC3: a ticket owed only screens, its one repeat off the list, parks naming it with nothing attached', `${jw.calls.length} ${rw.written.length} ${rw.failed.map((f) => `${f.key} ${f.why.startsWith('its Design section repeats Figma, which is not on the repair allow-list')}`).join(' ')} ${ask.length}`, '0 0 DS-131 true DS-132 true 1');
t('the same ticket with every screen attached is already handed off', rw.skipped.map((s) => `${s.key} ${s.why}`).join(', '), 'DS-133 already handed off');
ask.length = 0;

// A repair on a ticket already carrying some screens: the screens render only after the edit.
const SOME = design('SOME', { tickets: [{ key: 'DS-118', boards: ['Home', 'Cart'] }], screens: false });
const js = fakeJira({ 'DS-118': { description: `Size: S\n${withDesign([linkLine('https://claude.ai/design/p/SOME')])}`, attachment: [{ id: '1', filename: 'design-SOME@home@390.png' }] } });
const rs = await run({ designs: [SOME], jira: js, renderDir: async (at) => {
  js.calls.push(['render', 'DS-118']);
  const images = [['Home', 390], ['Cart', 1280]].map(([b, width]) => ({ board: b, screen: b.toLowerCase(), width, drawn: true, file: `screens/${b.toLowerCase()}@${width}.png` }));
  for (const s of images) put(join(at, s.file), PNG);
  put(join(at, 'screens/screens.json'), JSON.stringify({ version: '3', images }));
} });
t('a repair with screens still to send renders them after its edit', `${js.calls.map((c) => c[0]).join(' ')} | ${rs.written[0]?.wrote.join(', ')}`, 'edit comment render attach | the removal of a line, a comment naming what was removed, 1 screen (rendered)');

// A Claude Design line holding two links is not a repeat of a line holding one of them.
const twoLinks = 'Claude Design: https://claude.ai/design/p/A https://claude.ai/design/p/B';
const oneLink = 'Claude Design: https://claude.ai/design/p/A';
const twoRepair = repairDuplicateFieldLines(withDesign([twoLinks, oneLink]), []);
t('a line holding two design links is kept beside a line holding one of them', `${twoRepair.removed.length} ${twoRepair.text.includes(twoLinks)}`, '0 true');
t('a line holding the same two design links twice keeps its last copy', repairDuplicateFieldLines(withDesign([twoLinks, oneLink, twoLinks]), []).removed.map((l) => l.text).join('|'), twoLinks);

// A label with its colon inside the emphasis: the closing marker is no part of the value.
const removedFrom = (rows) => repairDuplicateFieldLines(withDesign(rows), []).removed.map((l) => l.text).join('|');
for (const [label, name] of [['*Design ref:*', 'bold'], ['**Design ref:**', 'double bold'], ['_Design ref:_', 'italic'], ['*Design ref*:', 'bold, colon outside']]) {
  const [refA, refB] = ['A', 'B'].map((n) => `${label} refs/desk/designs/${n}`);
  t(`two different design refs under one label are both kept (${name})`, removedFrom([refA, refB]), '');
  const twice = [`${refA} first`, refB, `${refA} last`];
  t(`the same design ref twice under one label keeps its last copy (${name})`, repairDuplicateFieldLines(withDesign(twice), []).text === withDesign(twice.slice(1)), true);
}
t('a bold-label design ref repeats the same ref under a plain label', removedFrom(['*Design ref:* refs/desk/designs/A', 'Design ref: refs/desk/designs/A']), '*Design ref:* refs/desk/designs/A');
t('two design refs sharing only their first word are both kept', removedFrom(['Design ref: [the design|https://x.test/A]', 'Design ref: [the design|https://x.test/B]']), '');
t('a line holding two refs is kept beside a line holding one of them', removedFrom(['Design ref: refs/desk/designs/A refs/desk/designs/B', 'Design ref: refs/desk/designs/A']), '');
const [bareA, bareB] = ['A', 'B'].map((n) => `refs/desk/designs/${n}`);
for (const [name, wrap] of [['{{ }}', (r) => `{{${r}}}`], ['( )', (r) => `(${r})`], ['* *', (r) => `*${r}*`], ['[text|ref]', (r) => `[the old one|${r}]`], ['_ _', (r) => `_${r}_`], ['a trailing full stop', (r) => `${r}.`]]) {
  const both = `Design ref: ${bareA} and ${wrap(bareB)}`;
  t(`a second ref in ${name} is kept beside a line holding only the first`, `${removedFrom([both, `Design ref: ${bareA}`])}|${removedFrom([`Design ref: ${bareA}`, both])}`, '|');
  t(`a second ref in ${name} is the ref it wraps`, removedFrom([both, `Design ref: ${bareB} ${bareA}`]), both);
  t(`a lone ref in ${name} repeats the bare ref, and no other`, `${removedFrom([`Design ref: ${wrap(bareA)}`, `Design ref: ${bareA}`])}|${removedFrom([`Design ref: ${wrap(bareA)}`, `Design ref: ${bareB}`])}`, `Design ref: ${wrap(bareA)}|`);
}
for (const [one, two] of [['{{A}}', '{{B}}'], ['{A,B}', '{A,C}'], ['DS-{1,2}', 'DS-{3,4}'], ['DS-{{1}}', 'DS-{{2}}'], ['DS-*1*', 'DS-*2*'], ['DS-(1)', 'DS-(2)'], ['DS-1{0,1}', 'DS-1{2,3}'], ['DS-1*0*', 'DS-1*1*'], ['DS- 1', 'DS- 2']]) {
  t(`two refs whose names run into markup are both kept (${one}, ${two})`, removedFrom([`Design ref: refs/desk/designs/${one}`, `Design ref: refs/desk/designs/${two}`]), '');
}
t('two refs whose names start before their markup closes are both kept', removedFrom(['Design ref: {{refs/desk/designs/DS-1}}0', 'Design ref: {{refs/desk/designs/DS-1}}1']), '');
t('two refs on paths that start in markup are both kept', removedFrom(['Design ref: {{one}}/refs/desk/designs/A', 'Design ref: {{two}}/refs/desk/designs/A']), '');
t('two refs differing past an escaped character are both kept', removedFrom(['Design ref: refs/desk/designs/DS\\-1', 'Design ref: refs/desk/designs/DS\\-2']), '');
t('links to the same ref in two repos are both kept', removedFrom(['Design ref: [a|https://x.test/one/refs/heads/A]', 'Design ref: [a|https://x.test/two/refs/heads/A]']), '');
t('a design label with its value on the next line is not a repeat', removedFrom(['*Design ref:*', 'refs/desk/designs/A', '*Design ref:*', 'refs/desk/designs/B']), '');
ask.length = 0;

// migrate: AC6 the folder is deleted though its ticket could not be written; AC7 a repo migrated before.
const origin = join(T, 'origin.git');
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
const A = join(T, 'a');
execFileSync('git', ['clone', '-q', origin, A], { stdio: 'ignore' });
put(join(A, 'README.md'), 'x\n');
put(join(A, 'docs/design/NEW/source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/NEW', version: '1', tickets: [{ key: 'DS-100', boards: [] }] }));
put(join(A, 'docs/design/NEW/board.html'), '<p>new</p>');
git(A, 'add', '-A'); git(A, 'commit', '-q', '-m', 'designs'); git(A, 'push', '-q', 'origin', 'main');
// OLDREF: published before this shipped; no branch tracks it.
put(join(T, 'old/source.json'), JSON.stringify({ url: 'https://claude.ai/design/p/OLDREF', version: '2', tickets: [{ key: 'DS-101', boards: [] }, { key: 'DS-102', boards: [] }] }));
put(join(T, 'old/board.html'), '<p>old</p>');
execFileSync('git', ['-C', A, '--work-tree', join(T, 'old'), 'add', '-A'], { env: { ...process.env, GIT_INDEX_FILE: join(T, 'old.index') } });
const oldT = execFileSync('git', ['-C', A, 'write-tree'], { encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: join(T, 'old.index') } }).trim();
const oldC = git(A, 'commit-tree', oldT, '-m', 'design: OLDREF');
git(A, 'push', '-q', 'origin', `${oldC}:refs/desk/designs/OLDREF`);
const gh = { openPrs: () => [], create: () => 7, edit: () => {}, close: () => {} };
const STATES = { 'DS-100': { state: 'open' }, 'DS-101': { state: 'open' }, 'DS-102': { state: 'finished', at: '2026-10-01' } };
const ticket = (k) => STATES[k] ?? { state: 'unknown', why: `Jira could not return ${k}` };
const jm = fakeJira({ 'DS-100': {}, 'DS-101': {}, 'DS-102': {} });
const mig = (perms) => migrate({ root: A, dir: 'docs/design', defaultBranch: 'main', visibility: 'private', ticket, check: () => ({ ok: true }), gh, now: Date.parse('2026-12-09'),
  backfill: (designs, s) => backfill({ root: A, repo: 'o/r', designs, ticket, jira: jm, perms, me: ME, projects: ['DS'], renderDir: () => { throw new Error('no render'); }, fileAsk, say: s }) });
const m1 = await mig({ edit: 'no', others: 'no' });
t('AC6: a folder whose ticket cannot be written is still deleted once its ref is confirmed', `${m1.prs[0]?.deleted.join(',')} ${m1.backfill.failed.map((f) => f.key).join(',')}`, 'NEW DS-100,DS-101');
t('AC6: migrate prints the ticket, the reason and the link', m1.lines.some((l) => l === 'hand-off: not written to DS-100 (config §3 jira-edit is "no"); its Claude Design link is https://claude.ai/design/p/NEW'), true);
t('AC6: one needs-you item for the repo', ask.length, 1);
t('the summary names the tickets not written', summaryOf('o/r', m1).line.endsWith('hand-offs: 0 ticket(s) written, not written to DS-100, DS-101'), true);
const m2 = await mig({ edit: 'yes', others: 'no' });
t('AC7: a design ref no branch tracks is backfilled to its unfinished tickets', `${jm.calls.map((c) => c[1]).sort().join(' ')} ${designSection(jm.store.get('DS-101').description).includes('refs/desk/designs/OLDREF')}`, 'DS-100 DS-101 true');
t('AC5: the ref\'s finished ticket is not written', jm.calls.some((c) => c[1] === 'DS-102'), false);
t('handoffs: the counts in words', handoffs(m2.backfill), 'hand-offs: 2 ticket(s) written');
// AC7 alone: the default branch tracks nothing, origin holds the refs.
git(A, 'rm', '-q', '-r', 'docs/design'); git(A, 'commit', '-q', '-m', 'migrated'); git(A, 'push', '-q', 'origin', 'main');
const jn = fakeJira({ 'DS-100': {}, 'DS-101': {}, 'DS-102': {} });
const m3 = await migrate({ root: A, dir: 'docs/design', defaultBranch: 'main', visibility: 'private', ticket, check: () => ({ ok: true }), gh, now: Date.parse('2026-12-09'),
  backfill: (designs, s) => backfill({ root: A, repo: 'o/r', designs, ticket, jira: jn, perms: { edit: 'yes', others: 'no' }, me: ME, projects: ['DS'], renderDir: () => { throw new Error('no render'); }, fileAsk, say: s }) });
t('AC7: a repo already migrated gets every ref\'s unfinished tickets backfilled', `${m3.folders} ${jn.calls.map((c) => c[1]).sort().join(' ')}`, '0 DS-100 DS-101');
t('AC7: its summary is nothing to migrate, with the hand-offs', summaryOf('o/r', m3).line.endsWith('so nothing was pushed or opened; hand-offs: 2 ticket(s) written'), true);
t('migrate with no backfill given has no backfill result', (await migrate({ root: A, dir: 'docs/design', defaultBranch: 'main', visibility: 'private', ticket, check: () => ({ ok: true }), gh })).backfill, undefined);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
