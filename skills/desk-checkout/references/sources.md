# desk-checkout sources

Every source a check-out reads, what it's good for, and the per-repo §3 row that allows it. The
collectors are in `scripts/`. Run each with the same `--day` (and `--since`, `--since-for`) so they all
cover one window. Each applies every repo's own row and lists what it skipped. For an `ask` row, ask
the user once, then re-run with the flag the note names (`--include <slug>`, `--include-others <slug>`).

| Source | How | Permission (per repo) | What it's good for |
|---|---|---|---|
| **Jira** | `jira_activity.py`: REST through `desk-jira api` for each in-scope repo whose §4 Tracker is `jira` | `read-own-work` | Tickets raised (and `Raised in the window: N (M already Done)` per project, with the JQL it ran), status moves with the account that made each and when, reassignments, field changes, the user's comments, and what others did to their tickets the same day |
| **GitHub PRs** | `github_activity.py` via `gh` | `read-own-work`; everyone's merged count needs `read-others` | PRs opened, merged, closed or pushed to, each merged one with the first release that carried it and when (the repo's published GitHub releases, else §4 Production, else §4 Deploy workflow; `no release data` where it has none of them), with review decision and failing checks for open ones (a red §4 State check with its reason, and any §4 Merge holds path the person merges); reviews given; merged counts per repo, yours and everyone's |
| **GitHub issues** | `github_activity.py`, the same run | `read-own-work` | Issues the user opened, closed or commented on in the window, grouped by repo, then by label (or the title's `prefix:`, else a `#NNNN` or title word shared with another issue, else `other`). Each gives number, title, state, and created or closed time. With §4 Tracker `none` these are the repo's tickets, and the issues the user opened in the window are counted per repo, with the search it ran |
| **Work logs** | `worklog_activity.py`: the files or globs in each in-scope repo's §3b **Check-out work logs** row (default `none`) | `read-own-work` | Work done outside PRs and tickets that the user wrote down: entries on timestamped lines (`- HH:MM …` under a date heading, or ISO date-times), or a file's last lines when it has no times and was modified in the window |
| **Desk's own records** | `worklog_activity.py`, the same run, from `~/.config/desk/repos/<slug>/` and `~/.desk-autopilot/<slug>/` | `read-own-work` | Settings and calls desk recorded itself, one fact each with its source: config rows changed (each `config.md.bak*` written in the window, diffed against the next copy), lever changes (`levers.jsonl`), logged decisions (`decisions.jsonl`, the repo's and each batch's) and needs-you items answered (the check-in digest's `answered.json`) |
| **Claude Code** | `claude_activity.py` over every Claude login's `projects/*/*.jsonl` | `read-transcripts` | The *why* and the story: what they were chasing, what got found, work that never became a PR |
| **Claude Code, a session's work and outputs** | `claude_activity.py`, from each session's `<session id>/subagents/` folder and its tool results | `read-transcripts` | How big each session's work was: `work:` gives its own tool calls, the subagents (`subagents/*.jsonl`) and workflow agents (`subagents/workflows/<run>/`) it ran in the window, and how many of those files could not be parsed; `outputs:` names the artifact links it published, the tickets it created and the PRs it opened, its agents' included, read from those tools' results: an artifact is a call to any tool whose name holds `Artifact` (not a read, list or the like) or an artifact link in any other tool's result (a `desk-jira create --check` dry run creates nothing). Sessions in a scope are listed largest work first, and past `--max-prompts` its `asked:` lines are the prompts followed by the most work, and its last. Agent transcripts are read for their count and outputs only, and no token count, cost or usage figure is printed: a reply's lines naming one are dropped |
| **Claude Code, long sessions** | `claude_activity.py --window-turns` | `read-transcripts` | Use it when a session ran through the window (an orchestrator, or a session kept open all day): one whose activity spans more than half the window, or whose prompts and replies pass `--turn-threshold` characters (default 40000), is listed turn by turn, each prompt with Claude's final reply (cut at `--reply-chars`, default 500), instead of only its end. Without it such a session loses everything before its last replies |
| **Claude Code, still running** | `claude_activity.py`, every run | `read-transcripts` | A session whose transcript was last written to within the current repo's §3b **Check-out: still running (minutes)** (default `15`, `0` marks none) is marked `still running (last activity HH:MM)`, and its latest replies up to now (`--tail`, default 6; past the window's end when it ends before now) are printed in full in place of `ended with`: the draft reports that work as in progress, not finished. A session that loads desk-checkout from the window's start on is never marked |
| **Claude Code, a cut session** | `claude_activity.py`, every run | `read-transcripts` | A session is cut where desk-checkout itself loads (a Skill call naming it, or its body from its own directory; never another skill that only mentions it), and its block opens with `cut at HH:MM: desk-checkout loaded here (<how>)`; the previous check-out's drafting session gets one `cut: session <id> … drafted the previous check-out` line under the heading instead. On a session that drafted no check-out that cut is wrong and its later work is missing: name it under **Check before posting** |
| **Claude Code, one session's end** | `claude_activity.py --session <8-char id> --tail 4` | `read-transcripts` | The last replies of a session in full, for the two or three that carry the day's main items: the root cause, the status, the drafted announcement |
| **Claude Code, a session's records** | `claude_activity.py`, a `records:` line per session, also in `--session` | `read-transcripts` | The record files a session wrote (`Write`, `Edit`) or named by a path with a slash in its replies, in the window: notes and data files (`.md`, `.txt`, `.json`, `.jsonl`, `.csv`, `.tsv`, `.yaml`, `.log`), each with `written` or `named` and its time, every one. Only files inside the session's directory are listed, never under a hidden one there or in a configured repo other than the session's own; any other is counted as outside and never read (`references/current-state.md`). A figure a session gave is checked against these and its latest reply, the later winning (step 3). A session with none gets no line, and `--session` says `none named or written` |
| **Calendar** | Google Calendar connector | `read-calendar` | The candidate meetings |
| **Meeting notes** | Gmail connector, Gemini notes | `read-calendar` | Decisions and actions from each meeting, and whether the user spoke |
| **Slack** | Slack connector | `read-slack-public`; DMs and private channels need `read-slack-own` | What they already announced, asks they made, and their previous check-out |
| **Peer sessions** | `ListAgents`, then one read-only `SendMessage` question to each peer session (`references/peer-sessions.md`) | `ask-peer-sessions`, of the repo the check-out is written from; unset reads as `no` | Leads only: settings changed, measurements and decisions made in another live session that left no PR, ticket or commit. Each is checked against what it cites before it goes in |

To run every collector once, in one call, with the window from the previous check-out (`W=` when
none was found):

```bash
S=~/.claude/skills/desk-checkout/scripts; D=auto; W="--since <its ISO time> --since-for <its day>"
python3 $S/jira_activity.py --day $D $W; python3 $S/github_activity.py --day $D $W
python3 $S/worklog_activity.py --day $D $W; python3 $S/claude_activity.py --day $D $W --window-turns
```

**Side projects.** To keep tooling (a skills repo, an internal framework) apart as a side
project, set `DESK_CHECKOUT_SIDE_REPOS` (comma-separated `owner/repo`) and
`DESK_CHECKOUT_SIDE_ROOTS` (comma-separated directories) in your shell or the `env` block of
`~/.claude/settings.json`. The collectors then mark that work as a side project.

**Searches that hit the cap.** GitHub's search returns at most 1000 results. Each search pages to
that, and `github_activity.py` lists any search cut short under **Searches cut short**, with how many
it found. A count from a capped search is a lower bound. Say so under **Check before posting**.

**Rate limits.** A `gh` call GitHub rate-limits waits and retries for up to about 3 minutes. A search
still limited then is skipped, and its section says so with the limit and when to retry; only the
search of the user's own PRs ends the run. Name a skipped section under **Check before posting**.
