// suite: desk-q reach (every writing desk command has a desk-q action, a recorded exemption or an internal reason)
// layer: L1
// covers: tests/desk_commands.mjs desk/bin/desk-q-actions.mjs desk/bin/queue-commands.mjs
// covers-file: tests/desk_q_reach.covers
// (desk/bin/**: a pull request that adds or changes any desk command runs this suite, so the recurrence
// check fails on that pull request, not first on main.)
// Reads the repo's own files; writes nothing.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIONS, GROUPS } from '../desk/bin/desk-q-actions.mjs';
import { QUEUE_COMMANDS } from '../desk/bin/queue-commands.mjs';
import { COMMANDS, EXEMPT, INTERNAL } from './desk_commands.mjs';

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

t('queue.mjs is classified command for command', Object.keys(COMMANDS['queue.mjs']).sort(), Object.keys(QUEUE_COMMANDS).sort());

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
