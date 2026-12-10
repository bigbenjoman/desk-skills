// suite: desk-q reach (every writing desk command has a desk-q action, a recorded exemption or an internal reason)
// layer: L1
// covers: desk/bin/desk-commands.mjs desk/bin/desk-q-actions.mjs desk/bin/queue-commands.mjs
// Reads the repo's own files; writes nothing.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIONS, GROUPS } from '../desk/bin/desk-q-actions.mjs';
import { COMMANDS, EXEMPT, EXEMPT_TICKETS, INTERNAL, cliScripts, reach } from '../desk/bin/desk-commands.mjs';
import { QUEUE_COMMANDS } from '../desk/bin/queue-commands.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bin = join(root, 'desk/bin');

// AC1: every command under desk/bin is in the registry, and the registry names no file that is gone.
const found = cliScripts(bin);
t('the command scripts under desk/bin are found', found.length > 150, true);
t('AC1 every command under desk/bin is classified (add it to COMMANDS in desk/bin/desk-commands.mjs)', found.filter((f) => !COMMANDS[f]), []);
t('the registry names only commands that are there', Object.keys(COMMANDS).filter((f) => !found.includes(f)), []);

// A subcommand the registry names is a word its script's source still holds.
const gone = Object.entries(COMMANDS).flatMap(([f, subs]) => {
  const src = readFileSync(join(bin, f), 'utf8');
  return Object.keys(subs).filter((s) => s && !s.split(' ').every((w) => src.includes(w))).map((s) => `${f} ${s}`);
});
t('every subcommand the registry names is still in its script', gone, []);
t('queue.mjs is classified command for command', Object.keys(COMMANDS['queue.mjs']).sort(), Object.keys(QUEUE_COMMANDS).sort());

// AC1, the recurrence check: a writing subcommand with neither a desk-q action nor an exemption fails, named.
const r = reach();
t('AC1 every writing subcommand has a desk-q action, an exemption naming its ticket, or an internal reason (desk/bin/desk-commands.mjs)', r.unreached, []);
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
  ['intake.mjs admit', 'queue.mjs requeue', 'queue.mjs park', 'queue.mjs set', 'queue.mjs drop', 'needs-you.mjs claim', 'run-by.mjs ensure'].map((k) => EXEMPT[k]?.ticket ?? null),
  ['DS-1501', 'DS-1501', 'DS-1501', 'DS-1501', 'DS-1501', 'DS-1502', 'DS-1502']);

// AC3's list: every action is in a group, has a key and says what it does.
t('AC3 every action is in one of the groups, with a key and what it does',
  ACTIONS.filter((a) => !GROUPS.some(([g]) => g === a.group) || !a.key || !a.does).map((a) => a.id), []);
t('AC3 every action id is its own', ACTIONS.length, new Set(ACTIONS.map((a) => a.id)).size);

console.log(fails ? `${fails} FAILED` : 'all desk-q reach checks passed');
process.exit(fails ? 1 : 0);
