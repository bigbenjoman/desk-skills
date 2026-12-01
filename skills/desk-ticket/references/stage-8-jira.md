# desk-ticket Stage 8: Jira

Read at the start of Stage 8, and no other stage's file with it. The config, the gates (gate 2 and
the `JIRA` block), "Ask or take", the resume file and the red flags every stage shares are in
`../SKILL.md`, already loaded.

| # | Stage | What happens |
|---|---|---|
| 8 | Jira | A non-tracker ticket (a work id, an `issue-<n>` or a slug, with Tracker `none` or from before it changed: `desk-env ticket-kind <TICKET>` is not `tracker`): skip, and say so. Otherwise invoke `desk-jira`. Comment per §5 Ticket comment: root cause in one sentence, fix in one sentence, PR link. Nothing else; see "Jira comments" in the working-style reference. Transition to §4 Review state (`desk-env get review-state`; skip if it is `none`) by reading the available transitions, never a hardcoded name. |
