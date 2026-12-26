// suite: What's new: the list of behaviour settings shipped since desk-q's view was last opened, and its opt-in
// layer: L2
// covers: desk/bin/whats-new.mjs desk/bin/desk-q.mjs desk/bin/desk-q-model.mjs desk/bin/desk-env.mjs desk/bin/behaviours.mjs
// The list against the registry and a seen record, the plain table `desk-q whats-new` prints, the opt-in
// `desk-q whats-new on <setting>` writing the machine profile with a backup and a read-back, a repo
// setting read from the machine profile, and the view in the full-screen desk-q (7, o and enter), under
// a throwaway HOME, DESK_HOME, DESK_CONFIG_ROOT and DESK_MACHINE.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => {
  const g = JSON.stringify(got); const w = JSON.stringify(want);
  if (g !== w) fails++;
  console.log(`${g === w ? 'ok  ' : 'BAD '} ${name}${g === w ? '' : `: got ${g}, want ${w}`}`);
};

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-whats-new-');
const env = { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_SKILLS_DIR: join(T, 'skills') };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'DESK_SUBSCRIPTION', 'COLORFGBG', 'COLORTERM', 'NO_COLOR', 'DESK_AUTOPILOT_WORKER']) delete process.env[k];
Object.assign(process.env, env);
for (const d of [env.HOME, env.DESK_LOCK_DIR, env.DESK_USAGE_DIR]) mkdirSync(d, { recursive: true });
const PROFILE = '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `2 / 3` | x |\n';
writeFileSync(env.DESK_MACHINE, PROFILE);
// One repo set up, with a queue, so desk-q's screen has a place to open on.
const slug = 'acme__solo';
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
const repoConfig = (rows = '') => writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
  `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`3100\` |\n${rows}`);
repoConfig();
mkdirSync(join(env.DESK_HOME, 'repos', slug), { recursive: true });
writeFileSync(join(env.DESK_HOME, 'repos', slug, 'queue.json'), JSON.stringify({ version: 1, batch: 'solo', concurrency: 2, tickets: { 'S-1': { key: 'S-1', state: 'triaged' } } }));

const W = await import(join(BIN, 'whats-new.mjs'));
const { BEHAVIOURS, behaviourOf } = await import(join(BIN, 'behaviours.mjs'));
const { whatsNewParts } = await import(join(BIN, 'desk-q-model.mjs'));
const { localDay } = await import(join(BIN, 'machine.mjs'));
const TODAY = localDay();
const SEEN = join(env.DESK_HOME, 'whats-new.json');
const cli = (bin, args, cwd = T) => { const r = spawnSync(process.execPath, [join(BIN, bin), ...args], { encoding: 'utf8', cwd, env: process.env }); return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() }; };
const deskQ = (...args) => cli('desk-q.mjs', args);
const deskEnv = (...args) => cli('desk-env-cli.mjs', args, join(T, 'home'));

// ---- AC1, AC3: the list
const rows = [
  { name: 'old-one', where: 'machine', what: 'an old thing', shipped: '2026-10-01', default: 'off', isNew: false },
  { name: 'b-new', where: 'repo', what: 'a new thing', shipped: '2026-12-02', default: 'off', isNew: true },
  { name: 'a-new', where: 'machine', what: 'another new thing', shipped: '2026-12-02', default: 'off', isNew: true },
];
t('never opened: every setting is listed, newest first, then by name', W.newRows({}, rows).map((r) => r.name), ['a-new', 'b-new', 'old-one']);
t('opened before: only what was not in the registry then', W.newRows({ opened: '2026-12-02', known: ['old-one'], seen: {} }, rows).map((r) => r.name), ['a-new', 'b-new']);
t('a setting an update brings after the view was opened is listed, though it shipped before that day', W.newRows({ opened: '2026-12-05', known: ['old-one', 'a-new'], seen: {} }, rows).map((r) => r.name), ['b-new']);
t('a seen setting is not listed', W.newRows({ opened: '2026-11-01', known: ['old-one'], seen: { 'a-new': '2026-12-03' } }, rows).map((r) => r.name), ['b-new']);
t('a record with no known list lists every unseen setting', W.newRows({ opened: '2026-12-05', seen: { 'a-new': '2026-12-03' } }, rows).map((r) => r.name), ['b-new', 'old-one']);
t('no record reads as never opened', W.readSeen(SEEN), { opened: null, known: null, seen: {} });
writeFileSync(SEEN, '{not json');
t('an unreadable record reads as never opened', W.readSeen(SEEN), { opened: null, known: null, seen: {} });
W.markOpened(SEEN, '2026-12-01', rows.slice(0, 1)); W.markSeen(SEEN, 'a-new', '2026-12-03');
t('markOpened and markSeen keep each other', W.readSeen(SEEN), { opened: '2026-12-01', known: ['old-one'], seen: { 'a-new': '2026-12-03' } });
W.markOpened(SEEN, '2026-12-04', rows);
t('a later open adds the settings there are then', W.readSeen(SEEN).known, ['old-one', 'b-new', 'a-new']);
t('and the next look lists nothing but what comes after', W.newRows(W.readSeen(SEEN), [...rows, { ...rows[0], name: 'late', shipped: '2026-11-15' }]).map((r) => r.name), ['late']);

const listed = W.withValues(rows.slice(0, 2), (n) => ({ value: n === 'b-new' ? 'on' : 'off', source: n === 'b-new' ? 'machine config' : 'default' }), () => []);
const parts = whatsNewParts(listed, { since: '2026-12-01' });
const text = (l) => (typeof l === 'string' ? l : l.line);
t('the table\'s columns are SETTING, WHAT IT DOES, SHIPPED and HERE', text(parts.rows[0]).replace(/ +/g, ' ').trim(), 'SETTING WHAT IT DOES SHIPPED HERE');
t('a row reads its name, what it does, the day it shipped and on or off here', parts.rows.slice(1).map((r) => text(r).replace(/ +/g, ' ').trim()),
  ['old-one an old thing 2026-10-01 off (default)', 'b-new a new thing 2026-12-02 on (machine profile)']);
t('the head says since when', text(parts.head[0]), 'Behaviour settings shipped since you last looked, on 2026-12-01.');
t('each row carries its setting, for o and enter', parts.rows.slice(1).map((r) => r.id), ['setting old-one', 'setting b-new']);
t('nothing new says so', text(whatsNewParts([], { since: '2026-12-01' }).head[0]), 'Nothing new since you last looked, on 2026-12-01.');
const narrow = whatsNewParts(W.withValues([{ ...rows[0], what: 'x'.repeat(200) }], () => ({ value: 'off', source: 'default' })), { width: 80 });
t('in the terminal a long line is cut to the width', narrow.rows.slice(1).every((r) => r.line.length <= 80 && r.line.includes('…')), true);
const longName = whatsNewParts(W.withValues([{ ...rows[0], name: 'a-setting-named-past-the-column' }], () => ({ value: 'off', source: 'default' })), { width: 80 });
t('a setting name is never cut, as whats-new on takes it whole', longName.rows[1].line.startsWith('  a-setting-named-past-the-column  '), true);
t('the detail names where it is set and where its value comes from', W.detailText({ ...rows[1], value: 'on', source: 'machine config' }).split('\n')[1].startsWith('A repo setting. o sets it in this computer\'s machine profile'), true);

// ---- the plain section, through the CLI
writeFileSync(SEEN, '');
let r = deskQ('whats-new', '--plain');
const lines = r.out.split('\n');
t('desk-q whats-new prints a What\'s new heading over the table', [r.code, lines[0], lines[2]], [0, "What's new", 'Every behaviour setting desk has, and its value here.']);
t('it lists every registry setting the first time, each once', BEHAVIOURS.every((b) => lines.filter((l) => l.startsWith(`  ${b.name} `)).length === 1), true);
t('a setting\'s line is whole in plain text', lines.find((l) => l.startsWith('  person-use '))?.includes(BEHAVIOURS.find((b) => b.name === 'person-use').what), true);
t('printing it records nothing', readFileSync(SEEN, 'utf8'), '');
t('a bad use exits 2', [['off', 'job-tokens'], ['on'], ['on', 'job-tokens', 'person-use']].map((a) => deskQ('whats-new', ...a).code), [2, 2, 2]);

// ---- AC1, AC3: the opt-in, with its backup and read-back
r = deskQ('whats-new', 'on', 'job-tokens');
t('on: exits 0 and says where it saved and where the previous copy is', [r.code, r.out], [0, `✓ job-tokens is on here. Saved in ${env.DESK_MACHINE}, the previous copy kept as ${env.DESK_MACHINE}.bak.`]);
t('on: the profile reads it on', deskEnv('machine', 'get', 'job-tokens').out, 'on');
t('on: the backup is the profile as it was before', readFileSync(`${env.DESK_MACHINE}.bak`, 'utf8'), PROFILE);
t('on: it is marked seen', W.readSeen(SEEN).seen['job-tokens'], TODAY);
t('on: the list no longer has it', deskQ('whats-new').out.split('\n').some((l) => l.startsWith('  job-tokens ')), false);
t('on again: already on, nothing written', [deskQ('whats-new', 'on', 'job-tokens').out, readFileSync(`${env.DESK_MACHINE}.bak`, 'utf8') === PROFILE], ['job-tokens is already on here.', true]);
t('on: a name that is not a setting is refused', [deskQ('whats-new', 'on', 'quiet-merges').code, deskQ('whats-new', 'on', 'quiet-merges').err.startsWith('quiet-merges is not a behaviour setting.')], [1, true]);

// A repo setting goes in the machine profile too, and every repo whose config leaves it unset reads it.
r = deskQ('whats-new', 'on', 'borrow-idle');
t('on a repo setting: it is written to the machine profile', [r.code, deskEnv('machine', 'get', 'borrow-idle').out], [0, 'on']);
const inRepo = (...args) => spawnSync(process.execPath, [join(BIN, 'desk-env-cli.mjs'), ...args], { encoding: 'utf8', cwd: T, env: { ...process.env, DESK_CONFIG: join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md') } }).stdout.trim();
t('a repo that leaves it unset reads the machine\'s value', inRepo('get', 'borrow-idle'), 'on');
t('desk-env diff says it comes from the machine config', inRepo('diff').split('\n').some((l) => /^borrow-idle +on +\(default off; from machine config\)$/.test(l)), true);
repoConfig('| Borrow idle workers | `off` | `off` |\n');
t('a repo that sets it keeps its own value', inRepo('get', 'borrow-idle'), 'off');
repoConfig();
t('machine set refuses a repo setting that is not on or off', [deskEnv('machine', 'set', 'borrow-idle=maybe').code, deskEnv('machine', 'set', 'borrow-idle=maybe').err], [1, 'nothing written: `borrow-idle` is "maybe": want on or off']);

// ---- DS-1461: HERE reads each configured repo's value and its source, as desk-env diff there does
const E = await import(join(BIN, 'desk-env.mjs'));
const duo = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__duo', 'config.md');
mkdirSync(dirname(duo), { recursive: true });
const duoConfig = (rows = '') => writeFileSync(duo, `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n${rows}`);
duoConfig();
const hereFor = (name) => W.withValues([behaviourOf(name)])[0];
t('AC2: a repo setting only the machine profile sets reads its value in every repo', hereFor('borrow-idle').here, 'on in all repos (machine profile)');
repoConfig('| Borrow idle workers | `off` | `off` |\n');
t('AC1: repos that differ each read their own value and source', [hereFor('borrow-idle').here, hereFor('borrow-idle').value], ['on in duo (machine profile); off in solo (repo config)', 'mixed']);
duoConfig('| Propose candidates for a free slot | `off` | `on` |\n');
t('AC1: a setting one repo sets reads on there, from its repo config', hereFor('slot-candidates').here, 'on in duo (repo config); off in solo (default)');
repoConfig('| Propose candidates for a free slot | `off` | `on` |\n');
t('AC1: repos that agree read one value, in all repos', [hereFor('slot-candidates').here, hereFor('slot-candidates').value], ['on in all repos (repo config)', 'on']);
t('a machine setting reads the machine profile, named as such', hereFor('job-tokens').here, 'on (machine profile)');
t('with no repo configured, a repo setting reads the machine profile', W.hereOf({ value: 'off', source: 'default' }, []).here, 'off (default)');
// AC4: every setting's value in the tab is the one desk-env diff prints in that repo.
const diffIn = (config) => {
  const out = spawnSync(process.execPath, [join(BIN, 'desk-env-cli.mjs'), 'diff'], { encoding: 'utf8', cwd: T, env: { ...process.env, DESK_CONFIG: config } }).stdout;
  return Object.fromEntries(out.split('\n').map((l) => /^(\S+) +(\S+) +\(default /.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]));
};
const tab = W.withValues(BEHAVIOURS);
const disagree = [];
for (const { slug: s, config } of E.configuredRepos()) {
  const diff = diffIn(config);
  for (const b of BEHAVIOURS) {
    const want = diff[b.name] ?? b.default;
    const got = b.where === 'repo' ? E.repoBehaviours(b.name).find((x) => x.slug === s).value : tab.find((x) => x.name === b.name).value;
    if (got !== want) disagree.push(`${s} ${b.name}: tab ${got}, diff ${want}`);
  }
}
t('AC4: the tab and desk-env diff agree on every setting in every repo', disagree, []);
// AC3: how to turn one on, here and in one repo.
const how = whatsNewParts(W.withValues([behaviourOf('slot-candidates'), behaviourOf('person-use')]), { width: 140 }).foot.map(text).join('\n');
t('AC3: the foot says o turns a setting on for this computer', how.includes('  o (or desk-q whats-new on <setting>) turns a setting on for this computer, in its machine profile.'), true);
t('AC3: and names the row to edit for one repo', /^ {4}slot-candidates +§3b Propose candidates for a free slot$/m.test(how), true);
t('AC3: a machine setting gets no repo row', how.includes('person-use'), false);
t('AC3: the detail names the repo row too', W.detailText(hereFor('slot-candidates')).includes('To set it in one repo, edit §3b Propose candidates for a free slot in that repo\'s desk config, or run desk-env repo set <repo> slot-candidates=on|off.'), true);

// ---- the tab lists every setting below what is new, and a repo's row under a setting its config sets
const tabAll = W.withValues(BEHAVIOURS);
const seenTab = whatsNewParts([], { width: 140, since: '2026-12-09', all: tabAll });
t('DS-1498 AC1: with nothing new, the tab says so', text(seenTab.head[0]), 'Nothing new since you last looked, on 2026-12-09.');
t('DS-1498 AC1: and still lists every setting below it, each once', BEHAVIOURS.every((b) => seenTab.rows.filter((x) => x.id === `setting ${b.name}`).length === 1), true);
const subAt = seenTab.rows.findIndex((x) => x.id === 'setting slot-candidates');
t('DS-1498 AC1: each repo whose config sets a repo setting has a row right under it, with its value from that config',
  seenTab.rows.slice(subAt + 1, subAt + 3).map((x) => [x.id, x.line.replace(/ +/g, ' ').trim()]),
  [['setting slot-candidates in acme__duo', '└ in duo on (repo config)'], ['setting slot-candidates in acme__solo', '└ in solo on (repo config)']]);
t('DS-1498 AC1: a setting no repo config sets has no repo row', seenTab.rows.some((x) => x.repo && x.setting.name !== 'slot-candidates'), false);
const newTab = whatsNewParts(W.withValues([behaviourOf('person-use')]), { width: 140, since: '2026-12-09', all: tabAll });
t('DS-1498 AC1: what is new comes first, then every setting',
  [text(newTab.head[0]), newTab.rows.findIndex((x) => x.id === 'new person-use') < newTab.rows.findIndex((x) => x.id === 'setting person-use')],
  ['Behaviour settings shipped since you last looked, on 2026-12-09.', true]);
const tabFoot = seenTab.foot.map(text).join('\n').replace(/\s+/g, ' ');
t('DS-1498 AC3: the foot names o and what it switches', tabFoot.includes('o switches the selected setting on or off. On a setting\'s own row it sets this computer\'s machine profile'), true);
t('DS-1498 AC3: and the commands that do the same from a shell', ['desk-env machine set <setting>=on|off', 'desk-env repo set <repo> <setting>=on|off'].every((c) => tabFoot.includes(c)), true);
t('DS-1498 AC2: o on a setting\'s own row switches its machine profile value', [W.switchTo({ machine: { value: 'off' } }), W.switchTo({ machine: { value: 'on' } })], ['on', 'off']);
t('DS-1498 AC2: o on a repo\'s row switches that repo\'s value', W.switchTo({ machine: { value: 'off' } }, { value: 'on' }), 'off');
t('DS-1498 AC2: a repo row runs desk-env repo set, a setting\'s own row machine set',
  [W.switchArgs('slot-candidates', 'off', 'acme__duo'), W.switchArgs('slot-candidates', 'off')], [['repo', 'set', 'acme__duo', 'slot-candidates=off'], ['machine', 'set', 'slot-candidates=off']]);

// desk-env repo set: the repo's row, a backup and the read-back.
const duoWas = readFileSync(duo, 'utf8');
r = deskEnv('repo', 'set', 'duo', 'slot-candidates=off');
t('DS-1498 AC2: repo set writes that repo\'s row and says where the previous copy is', [r.code, r.out], [0, `wrote ${duo} (previous copy: ${duo}.bak)`]);
t('DS-1498 AC2: the backup is the config as it was', readFileSync(`${duo}.bak`, 'utf8'), duoWas);
t('DS-1498 AC2: the row keeps its other cells', readFileSync(duo, 'utf8').includes('| Propose candidates for a free slot | `off` | `off` |'), true);
const duoNow = E.repoBehaviours('slot-candidates').find((x) => x.slug === 'acme__duo');
t('DS-1498 AC2: that repo now reads it off, from its config, and the other repo is untouched',
  [duoNow.value, duoNow.source, E.repoBehaviours('slot-candidates').find((x) => x.slug === 'acme__solo').value], ['off', 'repo config', 'on']);
t('DS-1498 AC2: the read-back names the repo and the backup', W.switchResult('slot-candidates', 'off', r, { slug: 'acme__duo' }).said,
  `✓ slot-candidates is off in duo. Saved in ${duo}, the previous copy kept as ${duo}.bak.`);
t('DS-1498 AC2: a write the config does not read back is not switched', W.switchResult('slot-candidates', 'on', { code: 0, out: '', err: '' }, { slug: 'acme__duo' }).said,
  "Not turned on: duo's config reads slot-candidates as off after the write.");
r = deskEnv('repo', 'set', 'acme__duo', 'borrow-idle=on');
t('DS-1498 AC2: a row the config lacks is added from the template', [r.code, E.repoBehaviours('borrow-idle').find((x) => x.slug === 'acme__duo').source], [0, 'repo config']);
t('repo set refuses a machine setting', [deskEnv('repo', 'set', 'duo', 'person-use=on').code, deskEnv('repo', 'set', 'duo', 'person-use=on').err.startsWith('desk-env repo set: "person-use" is not a repo setting')], [4, true]);
t('repo set refuses a value other than on or off', deskEnv('repo', 'set', 'duo', 'slot-candidates=maybe').err, 'desk-env repo set: `slot-candidates` is "maybe": want on or off');
t('repo set refuses a repo with no config', deskEnv('repo', 'set', 'nowhere', 'slot-candidates=on').err.startsWith('desk-env repo set: no repo config for "nowhere"'), true);
t('repo set takes a repo and one setting', deskEnv('repo', 'set', 'duo').code, 2);
const asWorker = spawnSync(process.execPath, [join(BIN, 'desk-env-cli.mjs'), 'repo', 'set', 'duo', 'slot-candidates=on'], { encoding: 'utf8', cwd: join(T, 'home'), env: { ...process.env, DESK_AUTOPILOT_WORKER: '1' } });
t('repo set is refused to an autopilot worker, and writes nothing', [asWorker.status, E.repoBehaviours('slot-candidates').find((x) => x.slug === 'acme__duo').value], [4, 'off']);
rmSync(dirname(duo), { recursive: true });
repoConfig();

// The read-back: a write that exits 0 but leaves the row off, and a write that fails, are not on.
t('read-back: a profile that does not read on after the write is not turned on', W.optInResult('person-use', { code: 0, out: '', err: '' }).said, `Not turned on: ${env.DESK_MACHINE} reads person-use as unset after the write.`);
t('read-back: a write that exits 1 says why, and marks nothing seen', [W.optInResult('person-use', { code: 1, out: '', err: 'nothing written: `person-use` is "x": want on or off' }).said, 'person-use' in W.readSeen(SEEN).seen],
  ['Not turned on: `person-use` is "x": want on or off', false]);

// ---- AC1: the view in desk-q, 7 after Usage
const Q = await import(join(BIN, 'desk-q.mjs'));
const { PassThrough } = await import('node:stream');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const DOWN = '\x1b[B';
function open(columns = 140, opts = {}) {
  process.env.NO_COLOR = '1';
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns, rows: 60, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  const ui = Q.interactive({ input, output, exit() {}, refreshMs: 600000, probeMs: 600000, probeWith: async () => ({ ran: true }), loginsWith: (a, done) => done({ code: 0, out: '{"logins":[]}', err: '' }), ...opts });
  const frame = () => output.buf.split('\x1b[H').at(-1).split('\r\n').map((l) => plain(l.replace(/\x1b\[J$/, '').replace(/\x1b\[K$/, '')));
  const press = async (k) => { input.write(k); await sleep(20); };
  const until = async (pred) => { for (let i = 0; i < 500 && !pred(frame()); i++) await sleep(20); return frame(); };
  return { frame, press, until, done() { ui.finish(0); delete process.env.NO_COLOR; } };
}
writeFileSync(SEEN, JSON.stringify({ opened: null, seen: {} }));
writeFileSync(env.DESK_MACHINE, PROFILE);
repoConfig('| Propose candidates for a free slot | `off` | `on` |\n');
const S = open();
await sleep(20);
await S.press('7');
let f = S.frame();
t("7 opens What's new, its tab after Usage", f[1], "1 Queue  2 Timeline  3 By day  4 Epics  5 Costs  6 Usage  7 What's new");
t('its table has the four columns', f.some((l) => /^ {2}SETTING +WHAT IT DOES +SHIPPED +HERE$/.test(l)), true);
t('the keys read o switch on or off · e set a value · enter details', f.at(-1), "↑↓ select · ←→ or 1–7 view · o switch on or off · e set a value · enter details · : command · ? help · q quit");
t('opening it records today', W.readSeen(SEEN).opened, TODAY);
const first = f.find((l) => l.startsWith('›'));
t('the first setting is selected', !!first && BEHAVIOURS.some((b) => first.slice(2).startsWith(`${b.name} `)), true);
// person-use: a machine setting, off here.
for (let i = 0; i < 20 && !S.frame().find((l) => l.startsWith('›'))?.slice(2).startsWith('person-use '); i++) await S.press(DOWN);
t('person-use reads off here', S.frame().find((l) => l.startsWith('›'))?.trimEnd().endsWith(' off (default)'), true);
await S.press('\r');
t('enter shows what it does and where its value comes from', S.frame().some((l) => l.startsWith(`person-use, shipped ${BEHAVIOURS.find((b) => b.name === 'person-use').shipped}:`)), true);
await S.press('o');
f = await S.until((x) => x.some((l) => l.startsWith('✓ person-use is on here.')));
// The message wraps at the terminal's width (the scratch path is long), so read it joined.
const saidAt = f.findIndex((l) => l.startsWith('✓ person-use is on here.'));
t('o turns it on, saying where the previous copy is', f.slice(saidAt, saidAt + 4).join(' ').replace(/\s+/g, ' ').includes(`Saved in ${env.DESK_MACHINE}, the previous copy kept as ${env.DESK_MACHINE}.bak.`), true);
t('o: the row now reads on', f.find((l) => l.startsWith('›'))?.trimEnd().endsWith(' on (machine profile)'), true);
t('o: the profile holds it, and the backup the profile before', [deskEnv('machine', 'get', 'person-use').out, readFileSync(`${env.DESK_MACHINE}.bak`, 'utf8')], ['on', PROFILE]);
t('o: it is marked seen', W.readSeen(SEEN).seen['person-use'], TODAY);
t('the row stays listed for the rest of the session', S.frame().some((l) => l.slice(2).startsWith('person-use ')), true);
await S.press('o');
f = await S.until((x) => x.some((l) => l.startsWith('✓ person-use is off here.')));
t('DS-1498 AC2: o again switches it off, read back', [f.find((l) => l.startsWith('›'))?.trimEnd().endsWith(' off (machine profile)'), deskEnv('machine', 'get', 'person-use').out], [true, 'off']);
// DS-1502 AC3: e starts the command that sets the selected machine setting, for the person to finish.
await S.press('e');
t('DS-1502 AC3 e types machine set <setting>= after :', S.frame().some((l) => l.startsWith(':machine set person-use=')), true);
await S.press('maybe');
await S.press('\r');
f = await S.until((x) => x.some((l) => l.includes('nothing written')));
t('DS-1502 AC3 a value the setting does not take is refused naming what it wants, and nothing is written',
  `${f.some((l) => l.includes('nothing written: `person-use` is "maybe": want on or off'))} ${deskEnv('machine', 'get', 'person-use').out}`, 'true off');
await S.press('e');
await S.press('on');
await S.press('\r');
f = await S.until((x) => x.some((l) => l.trim().startsWith('person-use: on')));
t('DS-1502 AC3 a value it takes is written, with the previous copy kept, and read back',
  `${f.join('').replace(/\s+/g, '').includes(`(previouscopy:${env.DESK_MACHINE}.bak)`)} ${f.some((l) => l.trim().startsWith('person-use: on'))} ${deskEnv('machine', 'get', 'person-use').out}`, 'true true on');
// A repo's row under slot-candidates: o sets that repo's config.
const soloConfig = join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md');
for (let i = 0; i < 40 && !S.frame().find((l) => l.startsWith('›'))?.includes('└ in solo'); i++) await S.press('\x1b[A');
t('DS-1498 AC1: solo\'s row under slot-candidates reads on, from its config', S.frame().find((l) => l.startsWith('›'))?.trimEnd().endsWith(' on (repo config)'), true);
await S.press('o');
f = await S.until((x) => x.some((l) => l.startsWith('✓ slot-candidates is off in solo.')));
t('DS-1498 AC2: o on a repo\'s row switches it in that repo\'s config and reads it back',
  [f.find((l) => l.startsWith('›'))?.trimEnd().endsWith(' off (repo config)'), E.repoBehaviours('slot-candidates').find((x) => x.slug === slug).value, existsSync(`${soloConfig}.bak`)], [true, 'off', true]);
t('DS-1498 AC2: the machine profile is left alone', deskEnv('machine', 'get', 'slot-candidates').code, 3);
// DS-1502 AC3: e on a repo's row starts that repo's set, not the machine profile's.
await S.press('e');
t('DS-1502 AC3 e on a repo\'s row types <repo> set <setting> after :', S.frame().some((l) => l.startsWith(':solo set slot-candidates ')), true);
S.done();
// DS-1526: with reads held, as bin/desk-q opens the screen, the switch's own frame shows what it wrote.
// desk-env machine set runs as a child process, so its write reaches no file this process holds: the
// frame that says the setting is on must already read it on.
{
  writeFileSync(SEEN, JSON.stringify({ opened: null, seen: {} }));
  // DS-1502 AC3's e checks above leave person-use on: start this block from off, written to the profile.
  t('DS-1526 person-use starts off', [deskEnv('machine', 'set', 'person-use=off').code, deskEnv('machine', 'get', 'person-use').out], [0, 'off']);
  const H = open(140, { holdsReads: true });
  await sleep(20);
  await H.press('7');
  for (let i = 0; i < 20 && !H.frame().find((l) => l.startsWith('›'))?.slice(2).startsWith('person-use '); i++) await H.press(DOWN);
  t('DS-1526 with reads held, person-use reads off', H.frame().find((l) => l.startsWith('›'))?.trimEnd().endsWith(' off (machine profile)'), true);
  await H.press('o');
  f = await H.until((x) => x.some((l) => l.startsWith('✓ person-use is on here.') || l.startsWith('Not turned')));
  t('DS-1526 with reads held, the frame that says it is on shows its row on', f.find((l) => l.startsWith('›'))?.trimEnd().endsWith(' on (machine profile)'), true);
  await H.press('o');
  f = await H.until((x) => x.some((l) => l.startsWith('✓ person-use is off here.') || l.startsWith('Not turned')));
  t('DS-1526 and the frame that says it is off shows its row off', f.find((l) => l.startsWith('›'))?.trimEnd().endsWith(' off (machine profile)'), true);
  H.done();
}
repoConfig();
// Opening the view knew every setting there is, so the next look lists none of them.
t('opening it records every setting there is as known', W.readSeen(SEEN).known, BEHAVIOURS.map((b) => b.name));
const after = deskQ('whats-new').out.split('\n');
t('the next look lists no setting that was there when it was opened', BEHAVIOURS.filter((b) => after.some((l) => l.startsWith(`  ${b.name} `))).map((b) => b.name), []);
t('and says since when', after[2], `Nothing new since you last looked, on ${TODAY}.`);
t('no stray backup beside the record', existsSync(`${SEEN}.bak`), false);

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
