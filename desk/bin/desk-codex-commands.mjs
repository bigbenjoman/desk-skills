// The roles desk-codex.mjs takes as its first word, each with what cdAndPrompt (codex-exec.mjs) reads after
// --cd: a --base, and whether a prompt. desk-codex.mjs refuses any other word. Imported without side
// effects (desk-codex.mjs runs its role on import, so the list lives here).
export const SUBCOMMANDS = Object.freeze({
  probe: { prompt: false },
  finder: { base: true },
  refuter: {},
  settings: { base: true, prompt: false },
});
