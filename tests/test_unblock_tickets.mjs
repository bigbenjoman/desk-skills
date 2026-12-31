// suite: unblock pass on tickets (DS-1815: refused candidates given criteria or asked about, colliding counters filed, repeated fields repaired)
// layer: L2
// budget: 60 DS-1815 (each case runs the real step, and one a real admit, over a fixture repo)
// covers: desk/bin/unblock-backlog.mjs desk/bin/unblock-counters.mjs desk/bin/unblock-fields.mjs desk/bin/unblock-acts.mjs desk/bin/jira-writer.mjs desk/bin/jira-field-repairs.mjs
// The step runs from a scratch bin whose triage.sh is a fake, over a fixture queue, a scratch git repo and a
// stand-in desk-jira that keeps its tickets in a file. Nothing touches your real ~/.claude, state, Jira or GitHub.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const REAL = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('unblock-tickets-'), SLUG = 'acme__loom';
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'deskhome');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
for (const k of ['DESK_CONFIG', 'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_BATCH', 'DESK_STATE', 'DESK_SLUG', 'DESK_REPO_ROOT', 'DESK_REPO_DIR', 'DESK_DEFAULT_BRANCH']) delete process.env[k];
Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', DESK_REPO_OVERRIDE: 'acme/loom' });
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const state = join(process.env.HOME, '.desk-autopilot', SLUG), queueDir = join(process.env.DESK_HOME, 'repos', SLUG), conf = join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG);
const main = join(T, 'repo'), fakes = join(T, 'fakes'), bin = join(T, 'bin');
for (const d of [join(state, 'triage'), queueDir, conf, main, fakes, bin]) mkdirSync(d, { recursive: true });
const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));

// ---- the stand-ins -------------------------------------------------------------------------------
// The scripts that find a neighbour by their own path are copies, so they run the fake triage.sh.
for (const f of ['unblock-pass.mjs', 'unblock-acts.mjs', 'unblock-backlog.mjs', 'intake.mjs', 'epic-plan.mjs']) copyFileSync(join(REAL, f), join(bin, f));
writeFileSync(join(bin, 'triage.sh'), `#!/bin/sh\necho "$1 fills=$DESK_TRIAGE_FILLS" >> "${T}/triage.calls"\nif [ -f "${T}/recs/$1.limit" ]; then cat "${T}/recs/$1.limit"; exit 3; fi\ncp "${T}/recs/$1.json" "${state}/triage/$1.json"\n`, { mode: 0o755 });
for (const f of readdirSync(REAL)) if (f !== 'triage.sh' && !existsSync(join(bin, f))) symlinkSync(join(REAL, f), join(bin, f));
const store = join(T, 'jira.json'), calls = join(T, 'jira.calls');
writeFileSync(join(fakes, 'desk-jira'), `#!${process.execPath}
const fs = require('fs');
// The lines the real desk-jira refuses in a description file, as its facts prints them, asked once for each
// text under each config.
const facts = (f) => {
  const kept = ${JSON.stringify(join(T, 'facts.'))} + require('crypto').createHash('sha256').update(fs.readFileSync(f)).update(fs.readFileSync(${JSON.stringify(join(conf, 'config.md'))})).digest('hex');
  if (!fs.existsSync(kept)) fs.writeFileSync(kept, realFacts(f));
  return fs.readFileSync(kept, 'utf8');
};
const realFacts = (f) => require('child_process').execFileSync(${JSON.stringify(join(REAL, '..', '..', 'bin', 'desk-jira'))}, ['facts', f], { encoding: 'utf8', env: { ...process.env, DESK_ENV_MJS: ${JSON.stringify(join(REAL, 'desk-env.mjs'))} } });
const [cmd, key, ...rest] = process.argv.slice(2), S = JSON.parse(fs.readFileSync(${JSON.stringify(store)}, 'utf8'));
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n');
const save = () => fs.writeFileSync(${JSON.stringify(store)}, JSON.stringify(S));
const die = (m) => { console.error('desk-jira: ' + m); process.exit(1); };
if (S.down?.includes(cmd)) die('HTTP 503 from Jira');
if (cmd === 'get') { const f = S.tickets[key]; if (!f) die('HTTP 404'); console.log(JSON.stringify({ key, fields: f })); }
else if (cmd === 'search') {
  const keys = /^key in \\(([^)]*)\\)/.exec(key), like = /summary ~ ("(?:[^"\\\\]|\\\\.)*")/.exec(key);
  // An exact phrase finds a dotted file name only as it is written, as Jira does.
  const phrase = like && JSON.parse(like[1]).replace(/^"|"$/g, '');
  console.log(JSON.stringify({ issues: Object.entries(S.tickets).filter(([k, f]) => (keys ? keys[1].split(', ').includes(k) : f.summary.includes(phrase))).map(([k, f]) => ({ key: k, fields: { summary: f.summary, updated: f.updated } })) }));
} else if (cmd === 'facts') process.stdout.write(facts(key));
else if (cmd === 'edit') { for (const a of rest) if (a.startsWith('description=@') && facts(a.slice(13)).trim()) die('refused: a field line'); if (S.downAfterEdit) S.down = ['get']; for (const a of rest) { const [, f, v] = /^([^=]+)=([^]*)$/.exec(a); S.tickets[key][f] = v.startsWith('@') ? fs.readFileSync(v.slice(1), 'utf8') : { value: v }; } S.tickets[key].updated += '+'; save(); if (S.editDies) die('the read-back failed'); console.log('updated ' + key); }
else if (cmd === 'comment') { (S.comments ??= []).push([key, rest[0]]); save(); }
else if (cmd === 'lint') { const bare = !/acceptance criteria/i.test(S.tickets[key].description); console.log(JSON.stringify(bare ? [{ severity: 'blocking', rule: 'criteria', message: 'no acceptance criteria' }] : [])); process.exit(bare ? 1 : 0); }
else if (cmd === 'create') { const k = 'LOOM-' + (900 + Object.keys(S.tickets).length); S.tickets[k] = { summary: rest[0], description: fs.readFileSync(rest[1], 'utf8'), updated: 'u', args: rest.slice(2), type: key }; save(); console.log('created ' + k); }
`, { mode: 0o755 });
const ghIssues = join(T, 'gh.issues.json'), ghCalls = join(T, 'gh.calls');
writeFileSync(join(fakes, 'gh'), `#!/bin/sh\ncase "$*" in "pr list"*) echo "[]" ;; "issue list"*) cat "${ghIssues}" ;; "issue create"*) echo "$*" >> "${ghCalls}"; echo https://github.com/acme/loom/issues/7 ;; *) exit 1 ;; esac\n`, { mode: 0o755 });
process.env.PATH = `${fakes}:${process.env.PATH}`;

const ME = 'me-1';
const config = ({ mode = 'on', edit = 'yes', create = 'yes', others = 'no', tracker = 'jira', size = 'customfield_1', generated = 'none' } = {}) => writeFileSync(join(conf, 'config.md'), `## 0. This repo

| Field | Value |
|---|---|
| GitHub repo | \`acme/loom\` |

## 1. You

| Field | Value |
|---|---|
| Jira account id | \`${ME}\` |

## 2. Paths

| Field | Value |
|---|---|
| Primary repo root | \`${main}\` |

## 3. Permissions

| Key | Your setting |
|---|---|
| \`autopilot-workers\` | \`yes\` |
| \`jira-edit\` | \`${edit}\` |
| \`jira-comment\` | \`yes\` |
| \`jira-create\` | \`${create}\` |
| \`gh-issue-create\` | \`yes\` |
| \`jira-others\` | \`${others}\` |

## 3b. Cost and autonomy

| Field | Your setting |
|---|---|
| Unblock pass | \`${mode}\` |
| Batches run by | \`supervisor\` |
| Autopilot worker concurrency | \`2 / 2\` |
| Propose candidates for a free slot | \`on\` |
| Admit candidates for a free slot | \`on\` |

## 4. Services

| Field | Value |
|---|---|
| Generated files | \`${generated}\` |
| Tracker | \`${tracker}\` |
| Jira project | \`LOOM\` |
| Ticket key pattern | \`LOOM-[0-9]+\` |
| Priority | \`customfield_2\` \`P0\` \`P1\` \`P2\` |
| Priorities only you set | \`P0\` |
| Size field | \`${size}\` |
`);
const queue = (tickets) => writeFileSync(join(queueDir, 'queue.json'), JSON.stringify({ version: 1, batch: 'b1', supervised: true, concurrency: 2, tickets: Object.fromEntries(Object.entries(tickets).map(([k, v]) => [k, { key: k, added_at: ago(9), ...v }])) }));
const parked = { state: 'parked', park: { question: 'Which colour?', since: ago(1) } };
const jira = (tickets, more = {}) => { writeFileSync(store, JSON.stringify({ tickets: Object.fromEntries(Object.entries(tickets).map(([k, f]) => [k, { summary: k, updated: 'u1', status: { name: 'To Do' }, assignee: { accountId: ME }, customfield_1: { value: 'M' }, customfield_2: { value: 'P1' }, ...f }])), ...more })); rmSync(calls, { force: true }); };
const ledgerFile = join(state, 'unblock-ledger.jsonl');
const ledger = () => (existsSync(ledgerFile) ? readFileSync(ledgerFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const did = () => ledger().filter((e) => e.result).map((e) => `${e.result} ${e.root.replace(`:${SLUG}`, '')}`);
const sent = (cmd) => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((c) => c[0] === cmd) : []);
const reset = () => { for (const f of [ledgerFile, 'asks.json', 'unblock-fields.json', 'unblock-counters.json', 'candidate-admit.json', 'cache'].map((f) => (f.startsWith('/') ? f : join(state, f)))) rmSync(f, { recursive: true, force: true }); rmSync(join(process.env.HOME, '.desk-autopilot', 'unblock'), { recursive: true, force: true }); };
const step = () => {
  const r = spawnSync(process.execPath, [join(bin, 'unblock-pass.mjs'), 'step'], { cwd: main, encoding: 'utf8' });
  try { return JSON.parse(r.stdout); } catch { return { status: r.status, out: `${r.stdout}${r.stderr}` }; }
};
// The day a failed try rests has passed.
const nextDay = () => writeFileSync(ledgerFile, ledger().map((e) => `${JSON.stringify({ ...e, at: ago(25) })}\n`).join(''));

const git = (...a) => execFileSync('git', ['-C', main, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (f, s) => { mkdirSync(dirname(join(main, f)), { recursive: true }); writeFileSync(join(main, f), s); };
execFileSync('git', ['init', '-q', '-b', 'main', main]);

// ---- AC4: a repeated field ------------------------------------------------------------------------
{
  const text = 'Size: M\n\nh2. Outcome\nA loom.\n* Size: 44px on a phone\n\nh2. Design\nClaude Design: https://claude.ai/design/p/one\nClaude Design: https://claude.ai/design/p/one\n';
  const clean = 'Size: M\n\nh2. Outcome\nA loom.\n\nh2. Design\nClaude Design: https://claude.ai/design/p/one\nClaude Design: https://claude.ai/design/p/one\n';
  const desc = (k) => json(store).tickets[k].description;
  config({ mode: 'report' });
  queue({ 'LOOM-1': parked });
  jira({ 'LOOM-1': { description: clean } });
  const said = step();
  t('DS-1815 AC4 at report the repair is only said', [said.lines?.[0], desc('LOOM-1') === clean, sent('comment').length, did()], ["would do: remove the repeated field lines from LOOM-1's description", true, 0, []]);

  reset(); config();
  jira({ 'LOOM-1': { description: clean } });
  step();
  t('DS-1815 AC4 a copy of a set field goes, and a repeated design line keeps its last', desc('LOOM-1').trim(), 'h2. Outcome\nA loom.\n\nh2. Design\nClaude Design: https://claude.ai/design/p/one');
  t('DS-1815 AC4 the ticket gets one comment naming what went', json(store).comments, [['LOOM-1', 'unblock pass: removed description lines that copy a Jira field or repeat a Design line: "Size: M", "Claude Design: https://claude.ai/design/p/one"']]);
  t('DS-1815 AC4 and the ledger one line', did(), ['cleared field:LOOM-1']);
  step(); step();
  t('DS-1815 AC4 it is made once, and Jira is not asked again within the quarter hour', [did().length, sent('edit').length, sent('search').length], [1, 1, 1]);

  reset();
  jira({ 'LOOM-1': { description: text } });
  step();
  step();
  t('DS-1815 AC4 a line in the ticket\'s own words ("Size: 44px") leaves the whole ticket alone, and that is said once', [did(), desc('LOOM-1') === text, ledger()[0]?.detail], [['failed field-held:LOOM-1'], true, 'desk-jira sends no description holding "* Size: 44px on a phone", which is the ticket\'s own words']);
  const [link] = clean.split('\n').slice(-2), design = `h2. Outcome\nA loom.\n\nh2. Design\n${link}\n${link}\n`;
  for (const [what, more, why] of [['a heading that opens with a priority', '\nh3. P1: the rule\nText.\n', /holding "h3\. P1: the rule"/], ['a repeated design line desk may not tidy', 'Note: a\nNote: a\n', /^its Design section also repeats Note, /]]) {
    reset();
    jira({ 'LOOM-1': { description: `${design}${more}` } });
    step();
    t(`DS-1815 AC4 so does ${what}`, [did(), sent('edit').length, why.test(ledger()[0]?.detail)], [['failed field-held:LOOM-1'], 0, true]);
  }
  reset(); config({ size: 'none' });
  jira({ 'LOOM-1': { description: 'Size: M\n\nh2. Outcome\nA loom.\nSize: M\n' } });
  step();
  t('DS-1815 AC4 with no Size field a repeated Size line goes and the first stays', [did(), desc('LOOM-1').trim()], [['cleared field:LOOM-1'], 'Size: M\n\nh2. Outcome\nA loom.']);
  config();
  for (const [why, over, want] of [['whose Size field is unset', { customfield_1: null }, ['failed field-held:LOOM-1']], ['someone else has', { assignee: { accountId: 'other', displayName: 'Sam' } }, []]]) {
    reset();
    jira({ 'LOOM-1': { description: clean, ...over } });
    step();
    t(`DS-1815 AC4 nor is a ticket ${why} written to`, [did(), sent('edit').length], [want, 0]);
  }
  reset();
  queue({ 'LOOM-1': { state: 'running', running_at: ago(0.1) } });
  jira({ 'LOOM-1': { description: clean } });
  step();
  t('DS-1815 AC4 nor one a worker is on', [did(), sent('get').length], [[], 0]);
  reset(); queue({ 'LOOM-1': parked }); config({ edit: 'ask' });
  step();
  t('DS-1815 AC4 nor any where §3 jira-edit is not yes', [did(), sent('search').length], [[], 0]);

  reset(); config();
  jira({ 'LOOM-1': { description: clean } }, { editDies: true });
  step();
  t('DS-1815 AC4 an edit that landed though desk-jira failed after it is still commented', [did(), json(store).comments?.length], [['cleared field:LOOM-1'], 1]);
  reset();
  jira({ 'LOOM-1': { description: clean } }, { down: ['comment'] });
  step();
  t('DS-1815 AC4 a comment that fails is a failed repair, with its text to post', [did(), /post this on it by hand: unblock pass: removed/.test(ledger()[0]?.detail)], [['failed field:LOOM-1'], true]);
  reset();
  jira({ 'LOOM-1': { description: clean } }, { downAfterEdit: true });
  step();
  t('DS-1815 AC4 so is one that cannot be read back', [did(), /if the lines this comment names are gone from its description, post it by hand: unblock pass: removed/.test(ledger()[0]?.detail)], [['failed field:LOOM-1'], true]);
}

// ---- AC3: two open PRs on one counter or generated file -------------------------------------------
{
  const { changedCounters, bodyOf } = await import('../desk/bin/unblock-counters.mjs');
  const { lintTicket } = await import('../desk/bin/ticket-lint.mjs');
  t('DS-1815 AC3 a counter is a named version line whose number changes', ['-script_version: 79\n+script_version: 80', '-  "schemaVersion": 4,\n+  "schemaVersion": 5,', '-const REVISION = 7;\n+const REVISION = 8;', '-SCHEMA_VERSION: int = 4\n+SCHEMA_VERSION: int = 5'].map((d) => changedCounters(d)), [['script_version'], ['schemaVersion'], ['const REVISION'], ['SCHEMA_VERSION']]);
  t('DS-1815 AC3 or the number alone in a file named for one, but not a tool\'s pin', ['pkg/VERSION', 'src/notes.txt', '.python-version'].map((f) => changedCounters('-1.4.2\n+1.4.3', f)), [['VERSION'], [], []]);
  t('DS-1815 AC3 no other number is, nor a line only added or left at its number', ['-timeout: 5\n+timeout: 6', '+version: 3', '-version: 3 # old\n+version: 3', '--- a/version: 1\n+++ b/version: 2'].map((d) => changedCounters(d)), [[], [], [], []]);
  for (const c of [{ kind: 'counter', names: ['script_version'] }, { kind: 'generated', names: [] }]) {
    const f = lintTicket({ key: 'LOOM-9', type: 'Task', text: bodyOf({ file: 'src/a.yml', base: 'main', prs: [11, 12], ...c }, '2026-12-25'), size: 'S' }, { keyPattern: 'LOOM-[0-9]+' });
    t(`DS-1815 AC3 the ${c.kind} ticket passes ticket lint`, f.map((x) => x.message), []);
  }

  const base = { 'src/script.yml': 'script_version: 79\nname: hello\n', 'src/types.gen.ts': 'export type A = 1;\n', 'src/marked.ts': 'export const m = 1;\n', 'src/top.json': '// This file was generated by codegen\n{}\n', 'src/plain.ts': 'export const p = 1;\n', 'pnpm-lock.yaml': 'lockfileVersion: 9\n', '.gitattributes': 'src/marked.ts linguist-generated\n' };
  for (const [f, s] of Object.entries(base)) put(f, s);
  git('add', '-A'); git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const branch = (name, files, from = 'main') => { git('checkout', '-q', '-B', name, from); for (const [f, s] of Object.entries(files)) put(f, s); git('add', '-A'); git('commit', '-qm', name); const sha = git('rev-parse', 'HEAD'); git('checkout', '-q', 'main'); return sha; };
  const all = (n) => ({ 'src/script.yml': `script_version: 80\nname: hello ${n}\n`, 'src/types.gen.ts': `export type A = ${n};\n`, 'src/marked.ts': `export const m = ${n};\n`, 'src/top.json': `// This file was generated by codegen\n{"n":${n}}\n`, 'src/plain.ts': `export const p = ${n};\n`, 'pnpm-lock.yaml': `lockfileVersion: 10\n# ${n}\n` });
  const one = branch('one', all(11)), two = branch('two', all(12)), three = branch('three', { 'src/script.yml': 'script_version: 79\nname: other\n' });
  const { collisions } = await import('../desk/bin/unblock-counters.mjs');
  const pr = (number, head, into = 'main') => ({ number, head, base: into });
  t('DS-1815 AC3 the files two PRs into one base collide on: marked, named or headed as generated, or a shared counter', collisions(main, [pr(11, one), pr(12, two), pr(13, three)]).map((c) => `${c.kind} ${c.file} ${c.names} ${c.prs}`).sort(),
    ['counter src/script.yml script_version 11,12', 'generated src/marked.ts  11,12', 'generated src/top.json  11,12', 'generated src/types.gen.ts  11,12']);
  t('DS-1815 AC3 a PR that changes the counter\'s file but not its number is no collision', collisions(main, [pr(11, one), pr(13, three)]), []);
  git('update-ref', 'refs/remotes/origin/feat', 'refs/remotes/origin/main');
  t('DS-1815 AC3 nor are two PRs into different bases', collisions(main, [pr(11, one), pr(12, two, 'feat')]), []);

  // The step: one PR a batch records, the other only in the passes' kept list.
  const counterA = branch('ca', { 'src/script.yml': 'script_version: 80\nname: a\n' }), counterB = branch('cb', { 'src/script.yml': 'script_version: 80\nname: b\n' });
  const lists = join(state, 'cache', 'pr-lists', 'acme__loom.json');
  const kept = (...prs) => { mkdirSync(dirname(lists), { recursive: true }); writeFileSync(lists, JSON.stringify({ open: { value: { prs: prs.map(([number, headRefOid]) => ({ number, headRefOid, baseRefName: 'main', isCrossRepository: false })) }, at: new Date().toISOString() } })); };
  const done = (state_) => queue({ 'LOOM-2': { state: 'done', result: { pr: 21 }, pr_status: { pr: 21, state: state_, head: counterA, base: 'main', at: ago(0.1) } } });
  const filed = () => Object.entries(json(store).tickets).filter(([, f]) => f.type).map(([, f]) => [f.type, f.summary, f.args]);
  const mine = () => did().filter((x) => x.includes('counter:'));
  reset(); config({ mode: 'report' }); done('OPEN'); kept([22, counterB]); jira({});
  t('DS-1815 AC3 at report the ticket is only said', [step().lines?.filter((l) => l.includes('at merge time')), filed()], [['would do: file a ticket to renumber src/script.yml at merge time, which #21 and #22 change'], []]);
  config({ mode: 'report', generated: 'src/script.yml' }); rmSync(ledgerFile);
  t('DS-1815 AC3 a file §4 Generated files names is generated, whatever was found before the row did', step().lines?.filter((l) => l.includes('at merge time')), ['would do: file a ticket to regenerate src/script.yml at merge time, which #21 and #22 change']);
  reset(); config(); done('OPEN'); kept([22, counterB]); jira({});
  step();
  t('DS-1815 AC3 at on one ticket is filed, with a size and the highest priority below the top that is desk\'s to set', [filed(), mine()], [[['Task', 'Renumber the version in src/script.yml at merge time', ['customfield_1=S', 'customfield_2=P1']]], ['cleared counter:src/script.yml']]);
  const counterC = branch('cc', { 'src/script.yml': 'script_version: 81\nname: c\n' });
  nextDay(); kept([22, counterB], [23, counterC]);
  step();
  t('DS-1815 AC3 once per file: a third PR on another day files none', [filed().length, mine().length], [1, 1]);
  rmSync(ledgerFile);
  step();
  t('DS-1815 AC3 nor does a ledger that has lost the line, as Jira still has the ticket', [filed().length, mine(), /already asks for it$/.test(ledger().find((e) => e.kind === 'counter')?.detail)], [1, ['cleared counter:src/script.yml'], true]);
  reset(); done('MERGED'); kept([21, counterA], [22, counterB]); jira({});
  step();
  t('DS-1815 AC3 a PR a batch knows has merged counts for nothing', [filed(), mine()], [[], []]);
  reset(); config({ create: 'ask' }); done('OPEN'); kept([22, counterB]); jira({});
  step(); step();
  t('DS-1815 AC3 at jira-create ask nothing is filed, and it is said once a day', [filed(), mine(), ledger().find((e) => e.kind === 'counter')?.detail], [[], ['failed counter:src/script.yml'], 'nothing filed: config §3 jira-create is "ask"']);
  config(); nextDay(); step();
  t('DS-1815 AC3 a failed try is made again the next day', [filed().length, mine().at(-1)], [1, 'cleared counter:src/script.yml']);

  // A repo whose tickets are GitHub issues.
  const created = () => (existsSync(ghCalls) ? readFileSync(ghCalls, 'utf8').trim().split('\n').length : 0);
  const [, title] = filed()[0];
  config({ tracker: 'none' });
  for (const [what, issues, want] of [['has one with that title gets no second', JSON.stringify([{ title, url: 'https://github.com/acme/loom/issues/3' }]), [0, ['cleared counter:src/script.yml'], 'https://github.com/acme/loom/issues/3 already asks for it']],
    ['cannot be searched gets none', 'not json', [0, ['failed counter:src/script.yml'], 'whether it has a ticket already could not be read (gh did not return JSON)']],
    ['has none gets one', '[]', [1, ['cleared counter:src/script.yml'], 'filed https://github.com/acme/loom/issues/7 for #21 and #22']]]) {
    reset(); done('OPEN'); kept([22, counterB]); writeFileSync(ghIssues, issues);
    step();
    t(`DS-1815 AC3 a GitHub repo that ${what}`, [created(), mine(), ledger().find((e) => e.kind === 'counter')?.detail], want);
  }
}

// ---- AC1 and AC2: a free slot whose candidates were refused ---------------------------------------
{
  const recs = join(T, 'recs');
  mkdirSync(recs, { recursive: true });
  const lint = [{ severity: 'blocking', rule: 'criteria', message: 'no acceptance criteria' }];
  const rec = (key, more = {}, dir = recs) => writeFileSync(join(dir, `${key}.json`), JSON.stringify({ ticket: key, type: 'Task', lane: 'A', lane_reason: 'small', branch: `feat/${key}`, files_in_scope: ['src/plain.ts'], unknowns: [], unreserved: [], decided: [], size: 'S', blockers: [], lint, renders: true, drafted_criteria: ['Given a warp, when it is threaded, then the loom_state shows it'], ...more }));
  const refused = (list) => writeFileSync(join(state, 'candidate-admit.json'), JSON.stringify({ at: ago(0.1), admitted: null, refused: Object.entries(list).map(([key, why]) => ({ key, why })), why: 'none passed', passed_over: {}, design_waits: {} }));
  const asks = () => (existsSync(join(state, 'asks.json')) ? json(join(state, 'asks.json')).asks : []);
  const triaged = () => (existsSync(join(T, 'triage.calls')) ? readFileSync(join(T, 'triage.calls'), 'utf8').trim().split('\n') : []);
  const desc = (k) => json(store).tickets[k].description;
  const BARE = 'no Acceptance criteria', text = 'h2. Outcome\nThe loom weaves.\n\nh2. Design\nhttps://www.figma.com/design/abc\n';
  const fresh = () => { reset(); config(); queue({ 'LOOM-1': parked }); rmSync(join(T, 'triage.calls'), { force: true }); rmSync(join(state, 'triage'), { recursive: true }); mkdirSync(join(state, 'triage')); };
  const root = (k) => did().filter((x) => x.endsWith(`regroom:${k}`));

  fresh(); config({ mode: 'report' });
  rec('LOOM-6'); refused({ 'LOOM-6': BARE }); jira({ 'LOOM-1': { description: '' }, 'LOOM-6': { description: text } });
  t('DS-1815 AC1 at report it is only said, with no triage run', [step().lines?.[0], triaged(), desc('LOOM-6') === text], ['would do: write the criteria triage drafts into LOOM-6 and admit it: lets 1 start (LOOM-6)', [], true]);

  fresh(); rec('LOOM-6'); refused({ 'LOOM-6': BARE });
  step();
  t('DS-1815 AC1 the criteria triage drafted are written into the Jira ticket, marked as drafted by desk', desc('LOOM-6').split('\n').slice(6), ['h2. Acceptance criteria', '_Drafted by desk from the proposal: reviewed like any other criteria._', '* AC1: Given a warp, when it is threaded, then the loom\\_state shows it', '', 'h2. Out of scope', 'None.', '']);
  t('DS-1815 AC1 and it is admitted by the real admit into the standing batch', [json(join(queueDir, 'queue.json')).tickets['LOOM-6']?.state, root('LOOM-6'), ledger().find((e) => e.kind === 'regroom')?.detail], ['triaged', ['cleared regroom:LOOM-6'], 'its criteria were written and it was admitted']);
  t('DS-1815 AC1 triage is told a Jira ticket\'s criteria are filled, so no rule refuses it first', triaged(), ['LOOM-6 fills=criteria']);

  // The ticket's own criteria, with no labels: numbered as they stand, their markup kept.
  const OWN = 'Given {{foo_bar}} and [the page|https://x.example/a-b], when it opens, then *it* shows a\\-b';
  fresh(); rec('LOOM-6'); refused({ 'LOOM-6': 'no acceptance criteria section, but 1 Given/When/Then criteria' }); jira({ 'LOOM-1': { description: '' }, 'LOOM-6': { description: `h2. Outcome\nThe loom weaves.\n* ${OWN}\n\nh2. Design\nhttps://www.figma.com/design/abc\n` } });
  step();
  t('DS-1815 AC1 criteria the ticket has with no labels are numbered as written, not escaped', desc('LOOM-6').split('\n').filter((l) => l.includes('foo')), [`* AC1: ${OWN}`]);

  // §3 jira-others: a ticket that is not the person's is not written to unasked.
  for (const [who, assignee] of [['no one', null], ['someone else', { accountId: 'other', displayName: 'Sam' }]]) {
    fresh(); rec('LOOM-6'); refused({ 'LOOM-6': BARE }); jira({ 'LOOM-1': { description: '' }, 'LOOM-6': { description: text, assignee } });
    step();
    t(`DS-1815 AC1 at jira-others no a ticket assigned to ${who} is not written to`, [desc('LOOM-6') === text, sent('edit').length, root('LOOM-6')], [true, 0, ['failed regroom:LOOM-6']]);
  }
  fresh(); config({ others: 'yes' }); rec('LOOM-6'); refused({ 'LOOM-6': BARE }); jira({ 'LOOM-1': { description: '' }, 'LOOM-6': { description: text, assignee: null } });
  step();
  t('DS-1815 AC1 at jira-others yes it is', /AC1: Given a warp/.test(desc('LOOM-6')), true);

  // The normal rules still refuse it: a lane C ticket.
  fresh(); rec('LOOM-6', { lane: 'C', lane_reason: 'needs a plan' }); refused({ 'LOOM-6': BARE }); jira({ 'LOOM-1': { description: '' }, 'LOOM-6': { description: text } });
  step(); step();
  t('DS-1815 AC1 one the admit refuses for another reason keeps its criteria, is not admitted, and is not tried again that day', [/AC1: Given a warp/.test(desc('LOOM-6')), json(join(queueDir, 'queue.json')).tickets['LOOM-6'] ?? null, root('LOOM-6'), triaged().length, /^its criteria were written, but it was not admitted: lane C/.test(ledger().find((e) => e.kind === 'regroom')?.detail)], [true, null, ['failed regroom:LOOM-6'], 1, true]);

  // Its triage stopped at the usage limit: nothing refused it, so the next step tries it again.
  fresh(); writeFileSync(join(recs, 'LOOM-6.limit'), 'triage stopped at the weekly usage limit, which resets at 2027-01-15 08:00 UTC\n');
  refused({ 'LOOM-6': BARE }); jira({ 'LOOM-1': { description: '' }, 'LOOM-6': { description: text } });
  step(); step();
  t('DS-1815 AC1 one whose triage a usage limit stopped is not recorded as failed, and is tried again', [root('LOOM-6'), triaged().length], [[], 2]);
  rmSync(join(recs, 'LOOM-6.limit'));

  // An open question that is no reserved topic, only one triage had no recommendation for.
  const NAME = 'Which of two names?';
  fresh(); rec('LOOM-6', { unknowns: [NAME], unreserved: [NAME] }); refused({ 'LOOM-6': BARE }); jira({ 'LOOM-1': { description: '' }, 'LOOM-6': { description: text } });
  step();
  t('DS-1815 AC1 a question on no reserved topic keeps no criteria out', [/AC1: Given a warp/.test(desc('LOOM-6')), asks().length], [true, 0]);

  // A triage that finds a reserved question writes nothing, and the next tick asks.
  const PRICE = 'What does a bolt cost? (recommended: £4)';
  const plain = 'h2. Outcome\nThe loom weaves.\n';
  fresh(); rec('LOOM-6', { unknowns: [PRICE], renders: false, lint: [...lint, { severity: 'blocking', rule: 'design', message: 'no design link and no "No UI." line' }] }); refused({ 'LOOM-6': BARE }); jira({ 'LOOM-1': { description: '' }, 'LOOM-6': { description: plain } });
  step();
  t('DS-1815 AC2 nor is the Design section of one that shows nothing', [desc('LOOM-6') === plain, sent('edit').length, root('LOOM-6')], [true, 0, ['failed regroom:LOOM-6']]);
  fresh(); rec('LOOM-6', { unknowns: [PRICE] }); refused({ 'LOOM-6': BARE }); jira({ 'LOOM-1': { description: '' }, 'LOOM-6': { description: text } });
  step();
  t('DS-1815 AC2 with a reserved question open nothing is written to the ticket', [desc('LOOM-6') === text, sent('edit').length, root('LOOM-6')], [true, 0, ['failed regroom:LOOM-6']]);
  rec('LOOM-7', { unknowns: ['Is the new wording legal?'], lint: [], drafted_criteria: null }, join(state, 'triage'));
  refused({ 'LOOM-6': BARE, 'LOOM-7': 'not admitted LOOM-7: open question(s): Is the new wording legal?', 'LOOM-8': 'blocker LOOM-3 is not Done' });
  step();
  t('DS-1815 AC2 the refused tickets with one go into a single needs-you item', asks().map((a) => [a.text, a.until, a.settles]), [[`Refused for a free slot on a question only you settle: LOOM-6: ${PRICE}; LOOM-7: Is the new wording legal?`, ['LOOM-6', 'LOOM-7'], 'admit']]);
  t('DS-1815 AC2 with the draft as its recommendation', asks()[0]?.recommendation, 'answer each on its ticket, taking the option it recommends where it names one, and take the criteria desk drafted as its Acceptance criteria (LOOM-6: AC1: Given a warp, when it is threaded, then the loom_state shows it), then run /desk-admit LOOM-6 LOOM-7');
  step();
  t('DS-1815 AC2 and it is put there once', [asks().length, did().filter((x) => x === 'raised backlog-asks').length], [1, 1]);
  rec('LOOM-9', { unknowns: ['Who signs the contract?'], lint: [] }, join(state, 'triage'));
  refused({ 'LOOM-6': BARE, 'LOOM-7': 'open question(s): Is the new wording legal?', 'LOOM-9': 'open question(s): Who signs the contract?' });
  step();
  t('DS-1815 AC2 a new one replaces the item with one that names them all', [asks().length, asks()[0]?.until], [1, ['LOOM-6', 'LOOM-7', 'LOOM-9']]);

  // DS-2126: a put-off of the item holds for its tickets when another is refused, whether the run still lists
  // them (the day they were refused) or leaves them out.
  const LEGAL = 'open question(s): Is the new wording legal?', SIGNS = 'open question(s): Who signs the contract?';
  const offItem = (id) => { const r = spawnSync(process.execPath, [join(REAL, 'needs-you.mjs'), 'record', SLUG, `ask:${id}`, 'not-now'], { cwd: main, encoding: 'utf8' }); return r.status === 0 ? 'put off' : `${r.stdout}${r.stderr}`; };
  for (const [what, both] of [['still listed', true], ['left out', false]]) {
    fresh(); rmSync(join(state, 'not-now.jsonl'), { force: true });
    rec('LOOM-7', { unknowns: ['Is the new wording legal?'], lint: [] }, join(state, 'triage'));
    rec('LOOM-9', { unknowns: ['Who signs the contract?'], lint: [] }, join(state, 'triage'));
    refused({ 'LOOM-7': LEGAL });
    step();
    const [first] = asks();
    t(`DS-2126 the item on one refused ticket is put off (${what})`, [first?.until, offItem(first?.id)], [['LOOM-7'], 'put off']);
    refused({ ...(both ? { 'LOOM-7': LEGAL } : {}), 'LOOM-9': SIGNS });
    step(); step();
    t(`DS-2126 AC1 with it ${what}, another refused gets an item of its own and the put-off one stays`, asks().map((a) => [a.id === first?.id, a.until]), [[true, ['LOOM-7']], [false, ['LOOM-9']]]);
    if (!both) continue;
    const reg = join(state, 'not-now.jsonl');
    writeFileSync(reg, readFileSync(reg, 'utf8').trim().split('\n').map((l) => `${JSON.stringify({ ...JSON.parse(l), deadline: ago(1) })}\n`).join(''));
    step();
    t('DS-2126 AC3 once the put-off ends one item names both again', asks().map((a) => a.until), [['LOOM-7', 'LOOM-9']]);
  }
  rmSync(join(state, 'not-now.jsonl'), { force: true });

  // What it leaves alone.
  fresh(); rec('LOOM-6', { drafted_criteria: [] }, join(state, 'triage')); rec('LOOM-5', { type: 'Epic' }, join(state, 'triage'));
  refused({ 'LOOM-4': `${BARE}; open PR #5`, 'LOOM-5': BARE, 'LOOM-6': BARE });
  step();
  t('DS-1815 AC1 one with a PR open, an epic, and one with no testable outcome are left to the person', [triaged(), did()], [[], []]);
  fresh(); rec('LOOM-5', { type: 'Epic' }); refused({ 'LOOM-5': BARE }); jira({ 'LOOM-1': { description: '' }, 'LOOM-5': { description: text } });
  step();
  t('DS-1815 AC1 an epic a rule refused, so with no record, has no batch started', [existsSync(join(queueDir, 'batches')), desc('LOOM-5') === text, ledger().find((e) => e.kind === 'regroom')?.detail], [false, true, 'it was not admitted: an epic: admitting it starts its feature batch, which the unblock pass never does: /desk-admit LOOM-5 starts it']);
  fresh(); rec('LOOM-6'); refused({ 'LOOM-6': BARE }); queue({ 'LOOM-1': { state: 'running', running_at: ago(0.1) }, 'LOOM-2': { state: 'running', running_at: ago(0.1) } });
  step();
  t('DS-1815 AC1 with no slot free nothing is done', [triaged(), did()], [[], []]);
}

// ---- one part failing keeps no other back ---------------------------------------------------------
{
  reset(); config(); queue({ 'LOOM-1': parked }); jira({ 'LOOM-1': { description: 'Size: M\n\nh2. Outcome\nA loom.\n' } });
  mkdirSync(join(state, 'unblock-fields.json'));
  const r = step();
  t('a part that cannot be looked at is named, and the step goes on', [r.lines?.length, r.lines?.[0]?.startsWith('repeated ticket fields could not be looked at: ')], [1, true]);
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exitCode = fails ? 1 : 0;
