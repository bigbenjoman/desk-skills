// The subcommands supervisor.mjs takes, each with the flags it reads. supervisor.mjs refuses any other word
// and prints its usage from this list. Imported without side effects (supervisor.mjs runs its command on
// import, so the list lives here).
export const SUBCOMMANDS = Object.freeze({
  install: ['--interval <s>', '--reload'],
  uninstall: [],
  status: [],
  tick: ['--foreground'],
});

export const supervisorUsage = () => `usage: supervisor.mjs ${Object.entries(SUBCOMMANDS)
  .map(([c, flags]) => [c, ...flags.map((f) => `[${f}]`)].join(' ')).join(' | ')}`;
