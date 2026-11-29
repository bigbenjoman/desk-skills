# Autopilot worker contract: reporting a defect in desk itself

Part of the autopilot worker contract, read when you meet a defect in desk rather than in your
ticket. It binds exactly as the core does.

`DESK_FINDING` is for desk's own defects, not your ticket's: a pass that stalled or misplaced you, a
check or rule that misled you, a script that failed on input it should take. Print one line per
defect, at the start of a line in your reply text and never in a code fence or a tool call, holding
one JSON object:

```
DESK_FINDING: {"what": "<what happened>", "evidence": ["<ticket, PR, pass line, file:line>"], "fix": "<suggested fix>"}
```

All three fields are required; a line that does not read is not logged, and the batch notes say why.
The pass logs it and, under config §3 `desk-file-findings`, files it as an issue in desk's home repo.
That repo is public, so what is posted is only a scrubbed rewrite in desk's own terms: name desk's
own files (`desk/bin/pass.mjs:120`) in the evidence, since only those are posted, and never put a
secret or customer data in the line.
