// How a desk script's subcommands are read by tests/test_desk_q_reach.mjs, which compares them with
// tests/desk_commands.mjs. A script exports SUBCOMMANDS, a table of each one's words ('machine set') to what
// it runs, and dispatches from it alone: by its own lookup where each is one word, by pick where one is
// nested or the script also runs with none named. A script that runs on import lists its words in
// <script>-commands.mjs instead, and its branches ask for them through asker.

// The table's entry for the words `argv` starts with, the longest that match: { name, run, rest }, `rest`
// the arguments after them. Where none match, name is '', run the table's own '' entry (undefined where it
// has none, for the caller to refuse) and rest all of argv.
export function pick(table, argv) {
  for (let n = Math.min(3, argv.length); n > 0; n--) {
    const name = argv.slice(0, n).join(' ');
    if (name && Object.hasOwn(table, name)) return { name, run: table[name], rest: argv.slice(n) };
  }
  return { name: '', run: Object.hasOwn(table, '') ? table[''] : undefined, rest: argv };
}

// `is(word)`, which each branch of a script asks before it runs: whether `asked` is its word. With `print`
// (the command line's --subcommands, which is no branch's word) every branch is asked and none runs, and the
// words they asked for are printed on exit, so what is read is the branches and not a list beside them.
// `under` is the word they are nested below.
export function asker(asked, { print = false, under = '' } = {}) {
  const words = new Set();
  if (print) process.on('exit', () => { for (const w of words) console.log(`subcommand: ${under ? `${under} ` : ''}${w}`); });
  return (word) => { words.add(word); return word === asked; };
}
