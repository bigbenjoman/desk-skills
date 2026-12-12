# Cloud session fixtures

Recorded by Ben Lavender on 2026-10-28 with Claude Code 2.1.312, copied verbatim from DS-124's
Verification section. `tests/test_cloud_worker.mjs` reads them.

- `created.txt`: `claude --cloud "DS-124 recording"`, run under `script` so it had a TTY. It returns
  at once. The description is also the session's first prompt.
- `print-refused.txt`: `claude -p "..." --cloud "<description>"`. A new cloud session cannot be
  started in print mode.
- `send-json.json`: `claude -p "<msg>" --cloud <session-id> --output-format json`. It queues the
  message and does not wait for the reply.
- `stream-json-refused.txt`: `claude -p "<msg>" --cloud <session-id> --output-format stream-json`.
- `send-ended.txt` (issue-1743): `claude -p "<msg>" --cloud <session-id> --output-format json` sent
  on 2026-11-28 to the ended issue-1743 session, as the orchestrator recorded it: stdout's JSON with
  `ok` false and an empty `error`, then stderr's `Error: failed to send message to cloud session
  <id>:` with an empty reason. An ended session answers this way, not with "not found" or a 404.
- `created-no-tty.txt`: `claude --cloud "<description>"` started exactly as `startCloud` does on
  macOS (`script -q /dev/null claude --cloud …`, stdin closed, no TTY of its own). Recorded by
  Ben's session on 2026-10-30 with Claude Code 2.1.314, raw bytes as `script` returned them. Two
  things differ from `created.txt`: the output carries `ESC 7`/`ESC 8` (save/restore cursor),
  `ESC ( B` and `SI`, which `clean()` strips; and the session title (`No-TTY recording`) is the
  CLI's own summary, not the description passed in.
- `trust-dialog.txt` and `external-imports.txt` (issue-1642): the two first-run prompts a start
  waits on when its login has not answered them for the checkout, as the captured output of a start
  that timed out ends. Not raw recordings: rebuilt by hand with terminal noise around the prompts'
  wording from the 27 Nov reports, for `firstRunPrompt` to read.

- `mode-refused.txt` (DS-1220): what a Claude Code that does not take `--permission-mode` with
  `--cloud` would print to stderr, for the refused-flag path (`startCloud`'s `modeRefused`). Not a recording: written by hand in
  the form the CLI's option parser prints for an unknown option. The success path of a start passing `--permission-mode auto` reads `created.txt`.

No route found gives a cloud session's tokens or cost: `claude --teleport <session-id>` replays the
conversation, but `/cost` then shows only local turns, and no local transcript is written.
- `prompt-no-review.txt`: `cloudPrompt`'s brief for a fixture ticket (K-1, no repo rules) as `main`
  wrote it before issue-1555, generated from that commit's `cloud-worker.mjs`, with step 4's
  desk-commit wording as it is now. A brief with no desk-review must still equal it.
