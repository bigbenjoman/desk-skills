// The subcommands worker-settings.mjs takes, each with the options it cannot write a settings file without.
// worker-settings.mjs refuses any other word. Imported without side effects (worker-settings.mjs writes its
// file on import, so the list lives here).
export const SUBCOMMANDS = Object.freeze({
  worker: ['out', 'ticket', 'wt'],
  triage: ['out', 'policy'],
});
