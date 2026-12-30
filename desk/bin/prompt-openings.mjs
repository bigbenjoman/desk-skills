// How desk's headless control-plane prompts start, each used by the script that writes the prompt and by
// cache-report.mjs callerOf (and control-plane-report.mjs, for Codex's), which tell a session's caller
// from it. The decider's is decider.mjs DECIDER_OPENING and triage's are triage-openings.json. No
// imports, so any script can read it.
export const FOLLOW_OPENING = 'You are the autopilot follow-step checker for ';
export const INVESTIGATOR_OPENING = 'You are desk\'s Sentry investigator for ';
export const JUDGE_OPENING = 'You are judging a disputed code review finding on pull request #';
export const MISSES_OPENING = 'Classify each code review finding below into exactly one kind from this list: ';
export const EPIC_DRAFT_OPENING = 'You are drafting the feature plan for epic ';
export const EPIC_EDIT_OPENING = 'You are applying the person\'s edit to the plan for epic ';
export const DIAGNOSIS_OPENING = 'Diagnose only: change no file, run nothing that writes, propose no patch.';
// Triage's semantic checks (triage-checker.mjs), the request, which names the ticket, after it.
export const SEMANTIC_OPENING = 'Read-only semantic check. ';
// The whole prompt of a Codex probe.
export const CODEX_PROBE_PROMPT = 'Reply with exactly: CODEX_OK';
// What goes before the state folder a prompt names, which control-plane-records.mjs reads back to find the
// session's record. Triage's prompt names its ticket alone (control-plane-records.mjs codexTriageRecord).
export const DECIDER_STATE = 'files in the batch state directory';
export const FOLLOW_STATE = 'desk\'s state and logs under ';
// Its counterpart for a follow-step checker of a live read, which names that read's own folder alone.
export const FOLLOW_READS = 'this live read\'s files under ';
