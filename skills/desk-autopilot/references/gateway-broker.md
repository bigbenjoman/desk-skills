# Autopilot worker contract: the `gateway-broker` host action

Part of the Stage 3 file's "A host step desk has a handler for", read when your ticket needs a live
model fixture. It binds exactly as the core does.

**A live model fixture is the `gateway-broker` host action's**, where the row switches it on: commit
the request's JSON input (`{"messages": [...]}`, text only) first, then park as
`host action gateway-broker {"model": "<id>", "max_tokens": <n>, "purpose": "record", "cents": <n>, "input": "<path at your head>"}`.
Purpose is `record`, `refresh` or, on a ticket with a live-behaviour criterion, `live`. Reserve
enough cents for every byte of the input file as a token plus `max_tokens` out at the model's price, or it
is refused unmade. Copy the response from the returned fixture into your tests' fixtures and replay it.
