<!-- desk-review:local -->
<!-- desk-review:verdict v=1 sha=70f4ed5fdf55a58a8f6aadba0d22210e74665df4 p0=2 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex-cross round=9 -->
**desk-review, round 9, fix range 4a3c33e..70f4ed5: not clean: 2 P0 outstanding at `70f4ed5`** · codex read the diff cold · refuted cross-vendor
<!-- desk-review:carried v=1 p2=0 since=4a3c33ea40c1744a931450b9a0eb78848ea59415 -->
<!-- desk-review:method v=1 fallback=0 -->
<!-- desk-review:rests-on v=1 files=["desk/bin/batch-state.mjs","desk/bin/desk-q-model.mjs","desk/bin/failure-class.mjs","desk/bin/park-cause.mjs","desk/bin/pass.mjs","desk/bin/queue-writer.mjs","desk/bin/stuck-time.mjs","skills/desk-autopilot/references/ask-or-take.md","skills/desk-autopilot/references/autopilot-worker-contract.md","skills/desk-review/references/review-bar.md","tests/test_park_cause.mjs"] -->
Range read: the branch only grew since 4a3c33e: 1 new commit

```
branch feat/issue-1920-parks-by-cause-report → main · round 9 · fix range 4a3c33e..70f4ed5 · bar: default@70f4ed5 · lena + mira + simplicity + Bea + codex cold · learned: none yet
fix try 2: rounds 7 (4310a1c) and 8 (4a3c33e) ran locally on this try's earlier commits and were fixed before this push; this is the try's third and last round
cross-vendor: codex refuted 3 Claude findings (all CONFIRMED), Claude refuted 1 codex finding (CONFIRMED, merged as a duplicate)

P0 (2)
 desk/bin/park-cause.mjs:94   the product-owner veto counts a user only as a possessive, after for/of, or before without; a user as a clause's subject, or before a comma, is missed, so product questions read as human capability
                              (also raised as T1 by the tests seat and X1 by codex cold: duplicates)
 desk/bin/park-cause.mjs:95   client and tenant in the possessive, and "from the … page", still veto the worker's own credential, so it reads as a product decision

REQUIREMENT GAPS (0)  issue-1920
```

Round 6's two P0s are fixed at this head for every case round 6 named, all pinned through `newPark` in `tests/test_park_cause.mjs`: a tool, the push or an env var now counts only as the subject opening a refused or lacking clause (`SIDE_LACK`), an env var only when secret-shaped (`ENV_LACK`), and a third-party credential lacked and then asked for ("can you add it?") is the worker's own (`lackThenSupply`). Round 7 found that a bare imperative read as a request, that a screen's "API key field" read as a secret, and that "git push denied" with no verb was missed. Round 8 found that the product-word veto fired on "OAuth client secret" and "project settings". Both rounds were fixed before this push. The two P0s above are the edges of that veto. Three rounds is this try's ceiling, and autopilot-judgement is `yes`, so these go to the next fix try rather than a park.

Simplicity and requirements seats: no findings. Every seat notes that this is the fourth round in a row on the same product-versus-worker boundary in the question-text fallback. Each narrowing of one side has reopened a nearby wording on the other. The worker's structured `lacks` field already outranks the text (`desk/bin/park-cause.mjs:125`). A person may want to decide whether the text fallback should stop guessing and give `other` on wordings it cannot settle.

### F1 (P0) `desk/bin/park-cause.mjs:94`

`PRODUCTS` treats a product user as the lack's owner only in three positions: a possessive (`user's`), `for/of [the] users`, or `users without / with no / have no`. And `lackThenSupply` (`:105`) cuts the sentence at the last comma before the lack. These product questions now read as human capability:

- "When a user returns after a week, their session has expired: could you refresh it silently?" (the comma drops "a user")
- "If a customer is missing an API key, can you generate one?" (a user as subject, T1 by the tests seat)
- "When the user is not signed in, can you re-authenticate them silently?" (T1)
- "For customers, the API key is missing: can you add it?" (X1, codex cold)

Suggested direction (the seats agree): treat any user word in the lack's sentence as its owner, except where it only modifies a credential noun (a negative lookahead such as `PEOPLE(?!s?\s+(?:[\w-]+\s+)?(?:tokens?|secrets?|keys?|ids?)\b)`, which keeps "Slack user token" and "OAuth client secret" as the worker's own), and do not cut at commas. Accept `them` after re-authenticate or sign in only as the product's users, never as the person. Pin the four questions above as product decisions through `newPark`.

### F2 (P0) `desk/bin/park-cause.mjs:95`

Round 8's finding is only partly fixed. `PEOPLE` still holds `client` and `tenant`, so "The OAuth client's secret is missing: can you add it?" and "The Azure tenant's token has expired: can you re-issue it?" are vetoed by the possessive. The `from the … page|screen|tab|…` branch (`:96`) still reads where a credential lives as a screen part, so "The SendGrid API key is missing from the Vercel settings page: can you add it?" is vetoed too. Each becomes a product decision.

Suggested direction: take `client` and `tenant` out of `PEOPLE` (at least from its possessive and `for/of` forms), and drop the `from the … page` branch, since the pinned "The API key field is missing from the settings page" is already vetoed by the `${SECRET}\s+fields?` branch. Pin both questions as human capability (`secrets`).

