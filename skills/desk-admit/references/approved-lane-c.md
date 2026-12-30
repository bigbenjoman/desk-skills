# Admitting an approved lane C ticket (`--approved-lane-c`)

Use it when the user approves working a lane C ticket in the batch, most often a bug whose cause is
not known yet: "yes, let a worker debug it", "run #1880 in the batch". Never on your own judgement:
the approval is the user's, and it goes on the ticket before the ticket is admitted.

1. Add the approval to the ticket's `Decisions` section, dated today, in this form (`desk-jira`, under
   §3 `jira-edit`; a GitHub issue through `gh issue edit` under §3 `gh-issue-edit`; any other ticket,
   its ticket file):

   ```
   * <yyyy-mm-dd> <who>: Approved to run in the batch as lane C.
   ```

   A line that names no one, sets a condition ("approved once …") or approves something else is not
   read as the approval, nor is one a later entry takes back.
2. Admit it:

   ```bash
   node ~/.claude/desk/bin/intake.mjs admit <TICKET> --by <who> --approved-lane-c
   ```

Every other check is the same (ownership, design, lint, open questions, size, blockers). The ticket
joins the batch for a debugging worker: its briefing has it reproduce the bug, find the cause and only
then fix it, and each of its sessions may spend up to $40 in place of config §3b "Autopilot per-worker
budget (USD)". It runs on this computer, as a cloud session takes no cap. It parks only on a question
for the user (a choice between fixes, or evidence it cannot get), and the answer sends it back to a
worker. The queue and `desk-q` show it as lane B, as they show a lane C ticket handed back to a worker.

- **`its approval line is missing`**: the Decisions section holds no such line. Ask the user whether
  they approve it; on yes, do step 1, then step 2 again.
- **`this one is lane D`**: the flag never admits lane D. Follow the `lane D` row of step 2 in
  `SKILL.md`.
- A lane A, B or E ticket named in the same call is admitted as it would be without the flag.
