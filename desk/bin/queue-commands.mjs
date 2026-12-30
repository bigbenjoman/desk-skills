// The commands queue.mjs handles, each with the flags it reads. queue.mjs refuses any other command
// and prints its usage from this list; tests/test_queue_commands.mjs holds its switch equal to it.
// Imported without side effects (queue.mjs runs its command on import, so the list lives here).
export const QUEUE_COMMANDS = Object.freeze({
  init: ['--standing', '--if-batch'],
  add: [],
  adopt: ['--filed'],
  takeover: ['--filed'],
  admit: ['--by', '--hold', '--hold-outside', '--hold-merge', '--hold-spine', '--queued', '--until-release', '--approved-lane-c'],
  hold: ['--until', '--reason', '--for', '--by'],
  release: [],
  'backfill-holds': ['--dry-run'],
  set: ['--unless', '--if', '--merged'],
  local: ['--reason'],
  'set-batch': ['--if-promotion-pr'],
  'tap-merge': [],
  'approve-batch': ['--shown'],
  park: ['--claimed-by'],
  'clears-when': ['--check'],
  'gate-yes': [],
  requeue: ['--fresh', '--end-paused'],
  stop: ['--why', '--session'],
  handback: [],
  finish: ['--pr'],
  withdraw: [],
  'step-done': [],
  'follow-ran': [],
  approve: ['--relayed-from'],
  reject: [],
  front: ['--placed'],
  move: [],
  order: ['--placed'],
  transfer: ['--base', '--sibling', '--main-first', '--retarget', '--chain'],
  running: [],
  drop: ['--if-unclaimed'],
  'drop-worktree': [],
  merged: ['--pr', '--head', '--head-sha', '--base', '--by', '--elsewhere'],
  'next-pass': [],
  get: [],
  'merge-after': [],
  list: [],
  render: [],
  rebuild: [],
  watch: ['--interval', '--stages'],
});

export const queueUsage = () => `usage: queue.mjs ${Object.entries(QUEUE_COMMANDS)
  .map(([c, flags]) => [c, ...flags.map((f) => `[${f}]`)].join(' ')).join('|')}`;

// The refusal for a command not in the list (or none), naming every command it does handle.
export const unknownQueueCommand = (cmd) => `${cmd ? `unknown command "${cmd}"` : 'no command'}. ${queueUsage()}`;
