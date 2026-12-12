// desk-jira's Design rule (ticket-lint.mjs), with no import, so desk-findings.mjs can draft a Design
// section the lint passes without loading the lint's own imports.

// Prose only: monospace, code spans and URLs say nothing about the ticket's own state.
export const prose = (s) => s.replace(/\{\{.*?\}\}/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/\b(?:https?|mailto):[^\s|\]]+/gi, ' ');
// A line saying the change has no UI.
export const NO_UI = /^\W*no ui\b/i;
// A Design section line saying the change only prints to a terminal: as good as "No UI.".
export const TERMINAL_ONLY = /^\W*(?:terminal|cli|command[- ]line)(?: output)? only\b/i;

// Whether a Design section's own lines pass the lint's design rule: a "No UI." or terminal-only line,
// or a link.
export const designPasses = (lines) => lines.some((l) => NO_UI.test(prose(l)) || TERMINAL_ONLY.test(prose(l)) || /https?:\/\//i.test(l));
