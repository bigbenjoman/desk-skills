// How a desk script finds what a command line asks for. A script with subcommands exports SUBCOMMANDS, a
// table of each one's words ('machine set') to what it runs, and dispatches from it alone, so
// tests/test_desk_q_reach.mjs reads from that table what the script accepts and compares it with
// tests/desk_commands.mjs. A script that runs on import keeps its table in <script>-commands.mjs.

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
