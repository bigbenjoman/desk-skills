// The subcommands desk-env's command line (desk-env-cli.mjs) takes, nested words included ('machine set'),
// each by its words. It refuses a first word that is not here, and reads a later one as a subcommand only
// where it is here, so a new one does nothing until it is listed. tests/test_desk_env_commands.mjs holds its
// switch equal to the first words, and tests/test_desk_q_reach.mjs holds tests/desk_commands.mjs equal to
// those and to the nested words its branches ask for. Imported without side effects (desk-env-cli.mjs runs its command on import, so the list lives here).
const WORDS = [
  'where', 'list', 'cmds', 'required-fields', 'get', 'review-cmd', 'verdict-logins',
  'levers', 'levers freeze', 'levers thaw',
  'lines', 'batch-base', 'ticket-kind', 'ticketless-label', 'tracker-change', 'branch-check', 'perm-or-unset', 'perm', 'config',
  'merge-grant', 'key', 'model', 'effort', 'budget', 'ids', 'paths', 'take-batch', 'identity', 'git-author',
  'sentry', 'sentry api',
  'mem', 'mem avail', 'mem used', 'mem rss', 'mem status', 'mem watch',
  'heavy', 'test-scope', 'lint-scope', 'workspace-test', 'baseline', 'uuid', 'default-mode', 'unset', 'show', 'drift', 'forced', 'add-row',
  'row set',
  'port-in-use', 'ports',
  'machine get', 'machine why', 'machine wslconfig', 'machine wslconfig set', 'machine calibrate', 'machine detect', 'machine propose',
  'machine write', 'machine set',
  'repo set',
  'diff',
  'costs detect', 'costs propose', 'costs write', 'costs show',
  'logins list', 'logins check', 'logins set', 'logins default', 'logins remove', 'logins pin', 'logins fee', 'logins migrate',
  'subscription', 'subscription list', 'subscription set', 'subscription default', 'subscription add', 'subscription remove',
  'subscription models', 'subscription model', 'subscription plan', 'subscription account', 'subscription owner', 'subscription fallback', 'subscription cloud-trust',
  'lease', 'preview-slot', 'hold', 'hold off', 'hold status', 'tree-status', 'light-seats', 'seats', 'promises',
];
export const SUBCOMMANDS = Object.freeze(Object.fromEntries(WORDS.map((w) => [w, w])));

// The first word of each.
export const DESK_ENV_COMMANDS = Object.freeze([...new Set(WORDS.map((w) => w.split(' ')[0]))]);
