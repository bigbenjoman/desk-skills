// Every action desk-q takes, with its key, what it acts on and the desk commands it runs. The `?`
// screen lists them by group, and tests/test_desk_q_reach.mjs holds every writing desk command to one
// of them, or to a recorded exemption (tests/desk_commands.mjs). Imported without side effects.
//
// An action: { id, group, key, does, runs }. `key` is what the person presses (or types after `:`,
// or in a shell, as written); `runs` names each writing command it goes through as tests/desk_commands.mjs
// keys it, `<script> <subcommand>`, [] for one that changes only desk-q's own screen.

export const GROUPS = Object.freeze([
  ['ticket', 'A ticket'],
  ['repo', 'A repo'],
  ['computer', 'This computer'],
  ['setting', 'A setting'],
  ['screen', 'Moving around'],
]);

export const ACTIONS = Object.freeze([
  // A ticket
  { id: 'move', group: 'ticket', key: 'shift+↑↓', does: 'move the selected ticket up or down the spawn order, on a Queue or its own screen', runs: ['queue.mjs move'] },
  { id: 'top', group: 'ticket', key: 't b', does: 'move the selected ticket to the top or the bottom of the spawn order', runs: ['queue.mjs move'] },
  { id: 'move-to', group: 'ticket', key: ':<repo> move <KEY> <n>', does: 'move a ticket to position n', runs: ['queue.mjs move'] },
  { id: 'resolve', group: 'ticket', key: 'n', does: 'answer the selected needs-you item with one of its options, or its question in your words', runs: ['needs-you.mjs record'] },
  { id: 'requeue', group: 'ticket', key: 'r', does: 'requeue the selected ticket, on a Queue or its own screen, and show its new state', runs: ['queue.mjs requeue'] },
  { id: 'park', group: 'ticket', key: 'p', does: 'park the selected ticket on the question you type', runs: ['queue.mjs park'] },
  { id: 'resume', group: 'ticket', key: 'u', does: 'resume the selected ticket: a capacity hold is released, a park requeued', runs: ['queue.mjs release', 'queue.mjs requeue'] },
  { id: 'drop', group: 'ticket', key: 'x', does: 'drop the selected ticket from its batch, after you confirm', runs: ['queue.mjs drop'] },
  { id: 'move-batch', group: 'ticket', key: 'm', does: 'move the selected ticket to another batch of its repo, after you confirm', runs: ['queue.mjs transfer'] },
  { id: 'set', group: 'ticket', key: 'e', does: 'set a field of the selected ticket (levers, priority or notes) and show the value read back', runs: ['queue.mjs set'] },
  { id: 'admit', group: 'ticket', key: 'i', does: "on a repo's Queue, admit tickets by their keys (tab puts them at the front), with intake's progress as it runs", runs: ['intake.mjs admit', 'queue.mjs front'] },
  { id: 'resolve-typed', group: 'ticket', key: ':resolve <repo> <id> <option>', does: 'answer a needs-you item by its id, the option by number or name', runs: ['needs-you.mjs record'] },
  { id: 'claim', group: 'ticket', key: 'k', does: 'on a Queue, claim the selected check after merge for a session or a person, typed after : (:<repo> claim <item> <session id or person>)', runs: ['needs-you.mjs claim'] },
  // A repo
  { id: 'workers', group: 'repo', key: '+ −', does: "one more or one fewer worker for the batch, on its Queue (:<repo> workers <n> sets a number)", runs: ['queue.mjs set-batch'] },
  { id: 'supervisor', group: 'repo', key: 's', does: "turn the selected repo's supervisor on or off, on Home (:<repo> supervisor on|off)", runs: ['supervisor.mjs install', 'supervisor.mjs uninstall'] },
  { id: 'supervisor-install', group: 'repo', key: 's', does: "on a repo's Queue, install its supervisor and this computer's GitHub mirror where they are not, or say why not and how to retry (:<repo> supervisor install)", runs: ['run-by.mjs ensure'] },
  { id: 'set-row', group: 'repo', key: ':<repo> set <row> <value>', does: "change a row of the repo's desk config, or add it, checked against the row's form first and keeping the previous copy as config.md.bak", runs: ['desk-env-cli.mjs row set'] },
  { id: 'repo-subscription', group: 'repo', key: 'enter c r', does: 'on a repo row on Usage, choose the subscription it codes on (enter or c) or its reviewer (r); u undoes', runs: ['desk-env-cli.mjs subscription set'] },
  { id: 'unblock-map', group: 'repo', key: 'w', does: "on a repo's own screen, see why nothing is running: its unblock map opens in the browser, rebuilt first when it is due", runs: [] },
  // This computer
  { id: 'usage', group: 'computer', key: '6', does: "open Usage, which checks this computer's logins: an old subscriptions file is migrated, and each signed-in folder is listed, unused", runs: ['desk-env-cli.mjs logins migrate', 'desk-env-cli.mjs logins pin'] },
  { id: 'use-for', group: 'computer', key: 'c r', does: 'on a subscription row on Usage, make it the coding or the reviews default; u undoes', runs: ['desk-env-cli.mjs subscription default', 'desk-env-cli.mjs logins default', 'desk-env-cli.mjs logins set'] },
  { id: 'model', group: 'computer', key: 'm', does: 'on Usage, choose the model an OpenCode Go subscription codes with', runs: ['desk-env-cli.mjs subscription model'] },
  { id: 'add', group: 'computer', key: 'a', does: 'on Usage, add a Claude, Codex or OpenCode Go subscription', runs: ['desk-env-cli.mjs subscription add', 'desk-env-cli.mjs logins set', 'desk-env-cli.mjs logins pin', 'desk-env-cli.mjs logins remove'] },
  { id: 'fallback-order', group: 'computer', key: 'o', does: 'on Usage, choose where new coding work goes when Claude is full: turn the fallback on or off, and order OpenCode Go and Codex or leave one out; u undoes', runs: ['desk-env-cli.mjs subscription fallback'] },
  { id: 'remove', group: 'computer', key: 'x', does: "on Usage, remove the selected subscription from this computer's list, after you confirm", runs: ['desk-env-cli.mjs logins remove', 'desk-env-cli.mjs subscription remove'] },
  { id: 'use-fully', group: 'computer', key: 'f', does: "on Usage, use the Claude coding default fully until its 7-day window resets, past its usage pacing, keeping the previous machine profile; f again ends it now", runs: ['desk-env-cli.mjs machine set'] },
  { id: 'sign-in', group: 'computer', key: 'y', does: 'on Usage, copy the command that signs the selected login in', runs: [] },
  { id: 'machine-set', group: 'computer', key: ':machine set <key>=<value>', does: "set a value in this computer's machine profile, such as release-channel or memory-ceiling, keeping the previous copy", runs: ['desk-env-cli.mjs machine set'] },
  { id: 'rollback', group: 'computer', key: 'desk-q rollback <commit>', does: 'in a shell, roll desk back to an earlier release (--unpin follows the channel again)', runs: ['desk-q.mjs rollback'] },
  // A setting
  { id: 'opt-in', group: 'setting', key: 'o', does: "on What's new, switch the selected setting on or off: on its own row for this computer, on a repo's row under it in that repo's config (desk-q whats-new on <setting> in a shell)", runs: ['desk-env-cli.mjs machine set', 'desk-env-cli.mjs repo set', 'desk-q.mjs whats-new on'] },
  { id: 'edit', group: 'setting', key: 'e', does: "on What's new, start the command that sets the selected setting, for you to finish with its value: on a repo's row under it, or on a repo's screen, in that repo's config, else in this computer's machine profile", runs: ['desk-env-cli.mjs machine set', 'desk-env-cli.mjs row set'] },
  { id: 'levers', group: 'setting', key: 'v', does: 'open the Levers page, on Home, rebuilding it first when it is due', runs: [] },
  // Moving around
  { id: 'select', group: 'screen', key: '↑↓', does: 'select a row, or scroll a screen with none', runs: [] },
  { id: 'open', group: 'screen', key: 'enter', does: 'open the selected repo, epic or ticket', runs: [] },
  { id: 'back', group: 'screen', key: 'esc', does: 'go back to the screen before', runs: [] },
  { id: 'view', group: 'screen', key: '←→ 1–7 tab', does: 'change view: Queue, Timeline, By day, Epics, Costs, Usage, What\'s new (w the Timeline, but on a repo\'s own screen its map)', runs: [] },
  { id: 'all', group: 'screen', key: 'a', does: 'on Home, show or hide the repos with no batch', runs: [] },
  { id: 'parked-dates', group: 'screen', key: 'c', does: 'date tickets waiting on you as if answered at the next check-in', runs: [] },
  { id: 'scale', group: 'screen', key: 'z', does: "change the Timeline's scale", runs: [] },
  { id: 'warnings', group: 'screen', key: 'h H', does: "on Home, hide the warnings for a day, or show every hidden one again", runs: [] },
  { id: 'details', group: 'screen', key: 'd', does: "on Home, show or hide each note's details", runs: [] },
  { id: 'unfold', group: 'screen', key: 'a y f', does: "on a ticket's screen, show its blockers, why its lane or its files in full", runs: [] },
  { id: 'log', group: 'screen', key: 'l', does: "on a ticket's screen, show the end of its worker's log", runs: [] },
  { id: 'open-out', group: 'screen', key: 'o g', does: "open the ticket in Jira or its PR in the browser, or a supplier's bill on Costs", runs: [] },
  { id: 'command', group: 'screen', key: ':', does: 'type a command, as desk-q takes it in a shell', runs: ['desk-q.mjs', 'desk-q.mjs resolve', 'desk-q.mjs machine set',
    ...['up', 'down', 'top', 'bottom', 'move', 'workers', 'supervisor on', 'supervisor off', 'supervisor install', 'claim', 'set'].map((w) => `desk-q.mjs <repo> ${w}`)] },
  { id: 'help', group: 'screen', key: '?', does: 'show or hide this list', runs: [] },
  { id: 'restart', group: 'screen', key: 'R', does: 'restart on the installed release, when one newer than this desk-q is installed', runs: [] },
  { id: 'quit', group: 'screen', key: 'q', does: 'quit', runs: [] },
]);

// The `?` screen's lines at `width` columns: each group's heading, then each action's key in a column
// KEY_W wide and what it does beside it, wrapped under itself. A key wider than the column takes a line
// of its own. -> [{ heading } | { key, does } | { blank }], `key` '' on a wrapped line.
export const KEY_W = 14;
export function helpLines(width, actions = ACTIONS) {
  const room = Math.max(20, width - KEY_W - 4);
  return GROUPS.flatMap(([g, label], i) => {
    const mine = actions.filter((a) => a.group === g);
    if (!mine.length) return [];
    return [...(i ? [{ blank: true }] : []), { heading: label }, ...mine.flatMap((a) => {
      const own = a.key.length > KEY_W;
      return [...(own ? [{ key: a.key, does: '' }] : []), ...wrapWords(a.does, room).map((d, j) => ({ key: j || own ? '' : a.key, does: d }))];
    })];
  });
}

// Words joined into lines of at most `w` columns; a word longer than `w` has a line of its own.
function wrapWords(text, w) {
  const out = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + 1 + word.length > w) { out.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  return [...out, line];
}
