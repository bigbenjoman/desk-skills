# Check-out style

## A worked example

A real check-out, with the people, company and ticket keys replaced. The user's own previous
check-out sets their voice; this one shows the register the conventions aim at: plain,
problem-first, and specific about stakes and who needs to act.

```text
Check-out

Triage P1s with Sam, Priya, Alex & Jo
Check-in with Jo on UX in flight - focus on multiple 1-2-1 bookings

Two security problems on the admin portal, both live on main right now, plus an email fault that's been quietly breaking things.

The portal middleware can be bypassed with a URL suffix. The company-domain check runs in middleware before every portal page, but any URL containing .js, .css or .png anywhere in it skips middleware entirely, so the check never runs. An outside account with any service grant reaches real data. Live on main now; my branch didn't cause it, I found it fixing something else. PR #1425, waiting on approval.
Google-only sign-in is a security control, not presentation. The portal offers Apple, Microsoft and email sign-in that shouldn't exist. Hiding the buttons isn't the fix: no company Google account behind the session, no portal. ABC-1750 and ABC-1751. Built it twice: the first version leaned on the auth provider's "last sign-in method", which describes the device rather than the session and so proves nothing about how you logged in. Three reviewers found the same P0 independently. Scrapped and rebuilt client-side.
Created a fix, split into 3 PRs and running adversarial reviews. WIP.

Every transactional email we send was failing DKIM (the signature that proves the mail is really from us), so failures drift towards spam. The DKIM records were proxied at the DNS provider, so the CNAMEs never resolved. The email provider reported "valid" throughout, which is why nobody caught it. Fixed and verified. ABC-1756 takes DMARC to enforcement (telling providers to actually reject failures), due 5 Oct.
Three separate things moved under the launch-readiness ticket ABC-1700:
Booking reminders went out an hour late for anyone outside UK time. ABC-1700: 3 PRs merged (#1430, #1433, #1437), reminders now follow the attendee's timezone.
The nightly import timed out on large schools, so their timetables went stale. ABC-1700: #1441 (merged), it now runs in batches of 500.
Staff couldn't see who had cancelled a session. ABC-1700: #1444 (in review).
Payment code could merge with one approval. Branch protection on the payments paths now needs two, in effect since 15:00.

Parked BIMI to ~March 2027 (ABC-1747): that's our logo showing next to the sender name in Gmail. It needs a Mark Certificate, which requires twelve months of provable continuous logo use. [...] We can't buy that evidence window, only start it. ABC-1756 is not parked with it.
The review bot's API budget is exhausted: $10.06 against $10. Failing on every PR since ~17:15, repo-wide, until someone raises the cap. Not the usual flake we ignore. @Sam Taylor
Three PRs need a human approval: #1425, #1422, #1398 (protected paths and size). All substantive CI passes on every one; everything red is a gate. #1398 has a real gitleaks hit: two candidate secrets that need triaging rather than waving through. And #1048 has been open 11 days for a 24-line change.
Raised 6 tickets and moved 17 off me, Jo and Chen onto Priya and Alex. ABC-1420 dropped P1→P2: the vetting integration is offline for launch. ABC-1200 reopened as a regression.

Side project (internal agent framework) - The first version was too large and bloated and after A/B testing I've had to go back to first principles and break it down into the component pieces. [...] Almost every verify round also found written claims that went further than the code does, so a lot of the effort went into making those match the code.
```

## What makes it work

- **Meetings first, one line each, with who.** "Triage P1s with Sam, Priya, Alex & Jo."
  No times, no rundown of the meeting.
- **The problem comes before the fix, in terms a non-engineer can follow.** "The portal
  middleware can be bypassed with a URL suffix", then the mechanism, then the consequence
  ("reaches real data"), then the state ("PR #1425, waiting on approval").
- **One item per outcome, not per ticket.** ABC-1700 carried three different changes, so it is
  three items, each naming the ticket, each with its own problem, change and state.
  `references/items.md` says when to split and how to rank.
- **A change with no ticket is still an item.** The branch-protection setting has no key, and gets
  its own line with when it took effect, read from the setting itself.
- **Counts, not lists.** "3 PRs merged (#1430, #1433, #1437)" rather than a key per line; a large
  group gives its count and the few numbers worth opening.
- **Jargon gets explained inline, once.** "DKIM (the signature that proves the mail is really
  from us)". "BIMI: that's our logo showing next to the sender name in Gmail".
- **Say why nobody caught it, when that's the interesting part.** "The email provider reported
  'valid' throughout".
- **Be honest about dead ends.** "Built it twice… Scrapped and rebuilt". A reversal is
  worth reporting because it tells reviewers what not to suggest.
- **Asks are explicit and addressed**: `@Sam Taylor`, with the number that makes it
  urgent ("$10.06 against $10").
- **Housekeeping is one line of counts**, plus only the moves someone would care about
  (priority drops, reopened regressions).
- **Side projects go last**, in a paragraph, with scale ("about 280 commits", "eight of its
  milestones").
- **It's plain text.** No headings and no bold; bullets are optional, and blank lines separate
  the groups. Slack renders it as typed, and a file destination reads the same.

## Conventions

The team's own previous posts (in the §4 Check-out destination channel or file) win over anything
here. Where there are none to read:

- Headers vary ("Check out", "Check-out", "Monday check-out"). Keep the user's own form; the
  default is `Check-out`. A day goes in only when posting on a later day than the work, and it is
  the day the work happened: `Check-out (Friday)`. Never a window qualifier such as
  `(since yesterday's post)`: every check-out starts where the last one ended.
- Status suffixes a team reads at a glance: `(merged)`, `(in review)`, `(raised)`,
  `(investigated, no code change)`, `(on hold pending ABC-nnn)`, `(not started)`.
- Tickets by their key (§4 Ticket key pattern), and PRs as `#1234` next to their ticket:
  `ABC-1688 (#1380)`. With no tracker, PR numbers alone.
- Name people by first name as the team does (§4 People, and how they sign their own messages).
  Use `@Full Name` only on a real ask.

## Don'ts

- Don't write "Worked on X" with no outcome. Say what changed or what was found.
- Don't give a count over a different window from the post's. "17 more fixes merged" since midnight
  in a post that covers the evening before too is wrong; count from the previous post.
- Don't give everyone's merged PRs as the user's. A merged-PR count is the user's own, the `mine`
  figure in the GitHub collector's *Merged PRs in the window*: "35 more PRs merged" reads as their
  work when 16 were. Everyone's figure goes in only with words saying it includes others ("35 in
  all, 16 mine"). Write "more" only when the previous post's count had the same author scope; where
  it counted everyone's, or it is unclear whose, give the count without "more".
- Don't count or estimate tickets raised from a listing. **A count of tickets raised is the
  collectors' number**: the Jira collector's `Raised in the window: N (M already Done)` per project,
  or with §4 Tracker `none` the GitHub collector's count of issues opened (say they are issues).
  Where no collector printed one (a §3 row not `yes`, Tracker unset), the post gives no figure. Under
  **Check before posting**, name the query it printed and the window.
- Don't take when a setting changed from a plan. Read it: one already applied is "now", not
  "from tomorrow".
- Don't describe a ticket as the user last left it. Read its status and every PR naming its key
  as you write it: a teammate's fix since then makes an ask in it moot.
- Don't credit a change to the latest deploy. Name the first release the collector gave for it,
  and on `no release data` make no release claim.
- Don't list every ticket key raised in bulk triage.
- Don't use em-dashes as connectors; use a spaced hyphen ` - `, a colon or a full stop.
- Don't use reflexive hedges like "I think" or "possibly". State real uncertainty once, with what
  would settle it, or leave the claim out and put it with its source in the checklist under the
  draft.
- Don't include anything personal, HR, pay or investor-confidential, from a meeting, a DM, a
  private channel or a transcript, and don't quote other people's DMs.
- Don't use emoji, apart from the odd one the team already uses in its own posts. Most posts
  barely use them.
