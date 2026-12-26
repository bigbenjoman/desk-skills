// suite: desk-q reach (every writing desk command has a desk-q action, a recorded exemption or an internal reason)
// layer: L2
// covers: tests/desk_commands.mjs desk/bin/desk-q-actions.mjs desk/bin/queue-commands.mjs desk/bin/subcommands.mjs
// covers-file: tests/desk_q_reach.covers
// (desk/bin/**: a pull request that adds or changes any desk command runs this suite, so the recurrence
// check fails on that pull request, not first on main.)
// Reads the repo's own files and writes only a scratch directory.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFile, spawnSync } from 'node:child_process';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { ACTIONS, GROUPS } from '../desk/bin/desk-q-actions.mjs';
import { QUEUE_COMMANDS } from '../desk/bin/queue-commands.mjs';
import { pick } from '../desk/bin/subcommands.mjs';
import { COMMANDS, EXEMPT, INTERNAL } from './desk_commands.mjs';
import { scratch } from './scratch.mjs';

// The tickets that add desk-q's missing actions: on a ticket, on a repo or this computer, on a setting.
const EXEMPT_TICKETS = ['DS-1501', 'DS-1502', 'DS-1498'];

const keyOf = (script, sub) => (sub ? `${script} ${sub}` : script);

// The commands under `bin`, as paths relative to it: every .mjs that starts with a #! line or reads its
// command line (names process's argv), every .sh and every file with no extension, in the folders below too.
const isCommand = (src) => src.startsWith('#!') || src.includes(`process.${'argv'}`);
function cliScripts(bin) {
  const out = [];
  const walk = (dir, rel) => {
    for (const f of readdirSync(dir).sort()) {
      const p = join(dir, f), r = rel ? `${rel}/${f}` : f;
      if (statSync(p).isDirectory()) walk(p, r);
      else if (extname(f) === '.mjs' ? isCommand(readFileSync(p, 'utf8')) : ['.sh', ''].includes(extname(f))) out.push(r);
    }
  };
  walk(bin, '');
  return out;
}

// How each writing subcommand is reached. -> { unreached, twice, stray, unknownRuns }, each a list of keys:
// writing subcommands reached no way, or more than one; exemptions or internal reasons naming no writing
// subcommand; commands an action runs that are no writing subcommand.
function reach({ commands = COMMANDS, actions = ACTIONS, exempt = EXEMPT, internal = INTERNAL } = {}) {
  const writes = Object.entries(commands).flatMap(([f, subs]) => Object.entries(subs).filter(([, k]) => k === 'write').map(([s]) => keyOf(f, s)));
  const known = new Set(writes);
  const ran = new Set(actions.flatMap((a) => a.runs));
  const ways = (k) => [ran.has(k), Object.hasOwn(exempt, k), Object.hasOwn(internal, k)].filter(Boolean).length;
  return {
    unreached: writes.filter((k) => ways(k) === 0),
    twice: writes.filter((k) => ways(k) > 1),
    stray: [...Object.keys(exempt), ...Object.keys(internal)].filter((k) => !known.has(k)),
    unknownRuns: [...ran].filter((k) => !known.has(k)),
  };
}

// The words a script that runs on import asks its command line for, given the `words` its sibling lists: it
// prints them under --subcommands (subcommands.mjs asker), and the nested ones under their first word.
const run = promisify(execFile);
async function asked(file, words, home) {
  const env = { ...process.env, HOME: home };
  delete env.DESK_AUTOPILOT_WORKER; // a worker is refused before some branches ask
  const under = [...new Set(words.filter((w) => w.includes(' ')).map((w) => w.split(' ')[0]))];
  const outs = await Promise.all([[], ...under.map((w) => [w])].map((a) => run(process.execPath, [file, ...a, '--subcommands'], { env, timeout: 60000 }).catch((e) => e)));
  const [top, ...nested] = outs.map((r) => [...String(r.stdout ?? '').matchAll(/^subcommand: (.+)$/gm)].map((m) => m[1]));
  return { top, nested: nested.flat() };
}
// Its words pick which settings its one run writes, so no branch is any one's alone.
const ONE_RUN = 'worker-settings.mjs';

// The subcommands `script` accepts, read from what it runs: the SUBCOMMANDS table it exports and dispatches
// from; where it runs on import, the words its branches ask for, and its sibling <script>-commands.mjs's list
// for those another suite holds equal to them (desk-env-cli.mjs's first words, test_desk_env_commands.mjs);
// and for a bash script what it prints under --subcommands. -> { words } ('' for a run with none named), null
// for a script with no table, which does one thing, or { why } where its table cannot be read.
const HAS_TABLE = /^export const SUBCOMMANDS\b/m;
async function accepted(bin, script, src = readFileSync(join(bin, script), 'utf8')) {
  if (script === 'queue.mjs') return { words: Object.keys(QUEUE_COMMANDS) };
  if (extname(script) !== '.mjs') {
    if (!/^SUBCOMMANDS=/m.test(src)) return null;
    const r = spawnSync('bash', [join(bin, script), '--subcommands'], { encoding: 'utf8' });
    return r.status === 0 ? { words: r.stdout.split('\n').filter(Boolean) } : { why: `--subcommands exited ${r.status}: ${r.stderr.trim()}` };
  }
  const sibling = script.replace(/\.mjs$/, '-commands.mjs');
  const from = existsSync(join(bin, sibling)) ? sibling : HAS_TABLE.test(src) ? script : null;
  if (!from) return null;
  let words;
  try { words = Object.keys((await import(pathToFileURL(join(bin, from)).href)).SUBCOMMANDS); }
  catch (e) { return { why: `${from} could not be imported: ${e.message}` }; }
  if (from === script || script === ONE_RUN) return { words };
  const S = scratch('reach-home-');
  const { top, nested } = await asked(join(bin, script), words, S);
  rmSync(S, { recursive: true, force: true });
  if (!top.length && !nested.length) return { why: 'it printed no subcommands under --subcommands' };
  return { words: [...(top.length ? top : words.filter((w) => !w.includes(' '))), ...nested] };
}

// Where the registry and the scripts disagree. -> { unclassified, gone, unread }: subcommands a script
// accepts that the registry lacks; ones the registry lists that its script no longer accepts; tables that
// cannot be read.
async function drift(bin, commands) {
  const out = { unclassified: [], gone: [], unread: [] };
  for (const [script, subs] of Object.entries(commands)) {
    if (!existsSync(join(bin, script))) continue;
    const src = readFileSync(join(bin, script), 'utf8');
    const got = await accepted(bin, script, src);
    if (got?.why) { out.unread.push(`${script}: ${got.why}`); continue; }
    const words = got?.words ?? [''];
    out.unclassified.push(...words.filter((w) => !Object.hasOwn(subs, w)).map((w) => keyOf(script, w)));
    out.gone.push(...Object.keys(subs).filter((w) => !words.includes(w)).map((w) => keyOf(script, w)));
  }
  return out;
}

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bin = join(root, 'desk/bin');

// AC1: every command under desk/bin is in the registry, and the registry names no file that is gone.
const found = cliScripts(bin);
t('the command scripts under desk/bin are found', found.length > 150, true);
t('a script with a #! line and no arguments is a command too', found.includes('move-batch.mjs'), true);
t('AC1 every command under desk/bin is classified (add it to COMMANDS in tests/desk_commands.mjs)', found.filter((f) => !COMMANDS[f]), []);
t('the registry names only commands that are there', Object.keys(COMMANDS).filter((f) => !found.includes(f)), []);

// Every script's registry entry equals what the script dispatches from.
const d = await drift(bin, COMMANDS);
t('DS-1523 every table of subcommands can be read', d.unread, []);
t('DS-1523 AC1 every subcommand a script accepts is classified (add it to its entry in tests/desk_commands.mjs)', d.unclassified, []);
t('DS-1523 AC2 every subcommand the registry lists is one its script still accepts (remove it from tests/desk_commands.mjs)', d.gone, []);

// The same check on scripts of its own: one that gains a subcommand and one that loses one, each kind.
{
  const S = scratch('reach-');
  mkdirSync(join(S, 'sub'));
  const file = (name, text) => writeFileSync(join(S, name), text);
  const tables = (words) => `export const SUBCOMMANDS = { ${words.map((w) => `'${w}': () => {}`).join(', ')} };\n`;
  file('gains.mjs', tables(['go', 'new-one', 'set deep']));
  file('loses.mjs', `// it once took 'dropped'\n${tables(['go'])}`);
  file('sub/first.mjs', tables(['go']));
  file('broken.mjs', `${tables(['go'])}throw new Error('no');\n`);
  // It runs on import, and its list still holds 'kept', whose branch is gone.
  file('runs.mjs', `import { asker } from '${pathToFileURL(join(bin, 'subcommands.mjs')).href}';
const cmd = process.${'argv'}[2], is = asker(cmd, { print: cmd === '--subcommands' });
if (is('go') || is('more')) console.log('ran'); else process.exitCode = 2;\n`);
  file('runs-commands.mjs', tables(['go', 'more', 'kept']));
  file('mute.mjs', 'process.exitCode = 2;\n');
  file('mute-commands.mjs', tables(['go']));
  file('shell.sh', 'SUBCOMMANDS="go extra"\n[ "$1" != --subcommands ] || { printf \'%s\\n\' $SUBCOMMANDS; exit 0; }\nexit 2\n');
  const got = await drift(S, {
    'gains.mjs': { go: 'read' }, 'loses.mjs': { go: 'read', dropped: 'write' }, 'sub/first.mjs': { '': 'read' },
    'broken.mjs': { go: 'read' }, 'runs.mjs': { go: 'read', kept: 'read' }, 'mute.mjs': { go: 'read' }, 'shell.sh': { go: 'read', less: 'read' },
  });
  t('DS-1523 AC1 a subcommand a classified script gains is named, a nested, a one-purpose script\'s first, a branch\'s and a bash one too', got.unclassified,
    ['gains.mjs new-one', 'gains.mjs set deep', 'sub/first.mjs go', 'runs.mjs more', 'shell.sh extra']);
  t('DS-1523 AC2 a subcommand its script lost is named, though its words are still in the script\'s text or its list', got.gone,
    ['loses.mjs dropped', 'sub/first.mjs', 'runs.mjs kept', 'shell.sh less']);
  t('DS-1523 a table that cannot be read is named', got.unread.map((l) => l.split(':')[0]), ['broken.mjs', 'mute.mjs']);
  rmSync(S, { recursive: true, force: true });
}
// How a script finds its subcommand: the longest words listed, else its own '' entry, and never an
// inherited name.
{
  const table = { '': 'none', set: 'set', 'set deep': 'deep' };
  t('pick takes the longest words the table lists', pick(table, ['set', 'deep', 'x']), { name: 'set deep', run: 'deep', rest: ['x'] });
  t('pick gives a word the table lacks to its entry for none', pick(table, ['--flag', 'x']), { name: '', run: 'none', rest: ['--flag', 'x'] });
  t('pick runs nothing where the table has neither', pick({ set: 'set' }, ['constructor']).run === undefined, true);
}

// AC1, the recurrence check: a writing subcommand with neither a desk-q action nor an exemption fails, named.
const r = reach();
t('AC1 every writing subcommand has a desk-q action, an exemption naming its ticket, or an internal reason (tests/desk_commands.mjs)', r.unreached, []);
t('a writing subcommand is reached one way only', r.twice, []);
t('every exemption and internal reason names a writing subcommand in the registry', r.stray, []);
t('every command an action runs is a writing subcommand in the registry', r.unknownRuns, []);
t('an exemption gives its reason and the ticket that removes it',
  Object.entries(EXEMPT).filter(([, e]) => !EXEMPT_TICKETS.includes(e.ticket) || !(e.why ?? '').trim()).map(([k]) => k), []);
t('an internal subcommand gives its reason', Object.entries(INTERNAL).filter(([, why]) => !String(why).trim()).map(([k]) => k), []);
t('the check fails a writing subcommand nothing reaches, naming it',
  reach({ commands: { 'x.mjs': { go: 'write', look: 'read' } }, actions: [], exempt: {}, internal: {} }).unreached, ['x.mjs go']);

// AC2: what desk-q cannot reach yet waits on the tickets that add its actions.
t('AC2 each exemption names DS-1498, DS-1501 or DS-1502', [...new Set(Object.values(EXEMPT).map((e) => e.ticket))].every((k) => ['DS-1498', 'DS-1501', 'DS-1502'].includes(k)), true);
t('AC2 the commands the split tickets name are exempt under them',
  ['queue.mjs hold', 'needs-you.mjs move', 'batch.mjs start'].map((k) => EXEMPT[k]?.ticket ?? null), ['DS-1501', 'DS-1501', 'DS-1502']);
t('the claim, supervisor install, machine value and config row commands are desk-q actions, no longer exempt',
  ['needs-you.mjs claim', 'run-by.mjs ensure', 'desk-env-cli.mjs machine set', 'desk-env-cli.mjs row set'].map((k) => [Object.hasOwn(EXEMPT, k), ACTIONS.some((a) => a.runs.includes(k))]),
  [[false, true], [false, true], [false, true], [false, true]]);
// DS-1501: desk-q's ticket actions reach what it named, so none of them is exempt any longer.
const ticketCmds = ['intake.mjs admit', 'queue.mjs front', 'queue.mjs requeue', 'queue.mjs park', 'queue.mjs release', 'queue.mjs drop', 'queue.mjs transfer', 'queue.mjs set'];
t('DS-1501 AC5 the ticket actions\' commands are run by a desk-q action and exempt no longer',
  ticketCmds.filter((k) => Object.hasOwn(EXEMPT, k) || !ACTIONS.some((a) => a.runs.includes(k))), []);

// AC3's list: every action is in a group, has a key and says what it does.
t('AC3 every action is in one of the groups, with a key and what it does',
  ACTIONS.filter((a) => !GROUPS.some(([g]) => g === a.group) || !a.key || !a.does).map((a) => a.id), []);
t('AC3 every action id is its own', ACTIONS.length, new Set(ACTIONS.map((a) => a.id)).size);

console.log(fails ? `${fails} FAILED` : 'all desk-q reach checks passed');
process.exit(fails ? 1 : 0);
