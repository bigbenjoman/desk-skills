#!/usr/bin/env python3
"""Summarise Claude Code sessions active on the check-out day.

Reads <folder>/projects/*/*.jsonl for every Claude login's config folder, ~/.claude
first, and prints one compact block per session: repo, branches, its work (its own tool calls, and
the subagents and workflow agents it ran, counted from the files in its <session id>/subagents/ folder,
never read beyond that), what it produced (artifact links, tickets and PRs, read from the results of
the tools that made them), what the human asked, and how the session ended. Sessions in a scope are
listed largest work first, and a session with more prompts than --max-prompts shows the ones followed
by the most work, and its last. No token count, cost or usage figure is printed. A batch's headless sessions fold into one line per ticket
instead: its key (from the branch name, else the most-mentioned), the stages reached and the
session count. The output is evidence for a check-out, not the check-out itself, so it stays terse.

A session that loads the desk-checkout skill (a Skill call naming it, bare or plugin-prefixed, or
its body from its own directory; never another skill whose arguments or body only mention it) is
cut off at that point, and its block says where and how, so the drafting session never reports
itself and needs no session ID. When the window starts at a
previous check-out, the session that drafted that one (its skill load the last before the
post, on the post's day) is cut off at its load too, and named in one line under the heading.

Every session under those folders is considered, whatever repo it ran in. Its scope
comes from the per-repo desk configs (see desk_repos.py): a session whose directory is under
a configured repo's §2 Primary repo root or Worktrees directory takes that repo's scope
(this check-out, other desk repo), the current repo's checkout counts as this check-out
even unconfigured, directories in DESK_CHECKOUT_SIDE_ROOTS (comma-separated) are side
projects, and anything else is marked not work for this check-out. Ticket keys are found
with each in-scope repo's §4 Ticket key pattern.

A session in a configured repo is summarised only when that repo's §3 read-transcripts is
`yes` (or `ask` and passed with --include <slug>); a session in no configured repo follows
the current repo's row. A session that moved between repos is judged by the last one it was in in the
window, and what it did in a repo that withholds it is left out, its block saying so.

A session whose transcript was last written to within the current repo's §3b "Check-out: still
running (minutes)" (read with `desk-env get`; unset is its default, 15) is still running: its block
says "still running (last activity HH:MM)" and, in place of how it ended, prints its latest replies
up to now in full, as --session --tail does (read past the window's end when it ends before now, a
check-out written the morning after), so its latest state reaches the draft as work in progress. A
session that loads the desk-checkout skill from the window's start on is never marked: what follows
the load is the check-out itself.

Every source and its permission: references/sources.md.

Usage:
  claude_activity.py [--day auto|today|yesterday|<weekday>|YYYY-MM-DD] [--include <slug>]
  claude_activity.py --session <id-prefix> [--tail 6]   # the last substantive replies, in full
  claude_activity.py --window-turns [--turn-threshold 40000] [--reply-chars 500]

--window-turns: a long session (its activity spans more than half the window, or its prompts and
replies in the window pass --turn-threshold characters) is listed turn by turn, each prompt the person
typed in the window with Claude's final reply to it (long replies cut at --reply-chars), in place of
its first and last prompts and how it ended. Other sessions are listed as usual. Use it when one
session ran through the day (an orchestrator, or a session kept open), where the end alone loses
everything before its last replies.
"""
import argparse
import glob
import json
import os
import re
import sys
from collections import Counter
from datetime import datetime, time, timedelta

sys.dont_write_bytecode = True  # a __pycache__ in the installed skill reads as a user edit to install.sh
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import window  # noqa: E402
import desk_repos  # noqa: E402

HOME = os.path.expanduser("~")
NOISE_PREFIXES = (
    "<task-notification",
    "<command-",
    "<local-command",
    "<system-reminder",
    "Another Claude session sent a message",
    "Caveat:",
    "[Request interrupted",
)
# Harness failures and auth prompts: they say nothing about the work.
HOUSEKEEPING = re.compile(
    r"API Error|Please run /login|ENOTFOUND|Authentication failed|rate limit|Credit balance|context (?:is|at) \d+%",
    re.I,
)
# A usage-limit, cost or token figure in Claude's reply: never printed, so no block names one.
USAGE = re.compile(r"usage limit|limit reached|hit your limit|resets \d|Total cost|\d[\d.,]*[kKM]? tokens\b", re.I)
EDIT_TOOLS = {"Edit", "Write", "NotebookEdit", "MultiEdit"}
# A record file: a notes, findings or data file a session keeps, by its extension. A session's
# records are the ones it wrote with a file tool or named by path (with a slash) in its replies.
RECORD_EXT = r"(?:md|markdown|txt|json|jsonl|csv|tsv|ya?ml|log)"
RECORD_FILE = re.compile(r"\." + RECORD_EXT + r"$", re.I)
RECORD_PATH = re.compile(r"(?<![\w/.~:@-])((?:~|\.{1,2})?/?(?:[\w.~-]+/)+[\w.-]+\." + RECORD_EXT + r")(?![\w/])", re.I)
PR_IN_COMMAND = re.compile(r"gh pr (?:merge|ready|view|edit|checks|review|comment|close)\s+(?:-\S+\s+\S+\s+)*#?(\d{3,5})\b")
PR_URL = re.compile(r"github\.com/[\w.-]+/[\w.-]+/pull/(\d+)")
SELF_MARKER = "desk-checkout"
SKILL_BASE = re.compile(r"\s*Base directory for this skill:\s*(\S+)")
# What a session produced, read from the result of the tool call that made it.
ARTIFACT_URL = re.compile(r"https://claude\.ai/(?:code/)?artifact/[\w-]+")
# An artifact tool action or name part that only looks at artifacts, or removes one: never a publish.
ARTIFACT_LOOK = re.compile(r"(?:^|[^a-z])(?:read|list|get|view|search|open|pin|unpin|delete|remove|download|quickstart|comments?)(?:[^a-z]|$)")
ANY_KEY = re.compile(r"\b[A-Z][A-Z0-9]+-\d+\b")
ISSUE_URL = re.compile(r"github\.com/[\w.-]+/[\w.-]+/issues/(\d+)")
TICKET_TOOL = re.compile(r"(?:^|_)create_?(?:jira_?)?(?:issue|ticket|work_?item)s?$", re.I)
TICKET_CMD = re.compile(r"\b(?:desk-jira\s+create(?:-batch)?|jira\s+issue\s+create|acli\s+jira\s+workitem\s+create|gh\s+issue\s+create)\b")
PR_TOOL = re.compile(r"(?:^|_)create_?pull_?request$", re.I)
PR_CMD = re.compile(r"\bgh\s+pr\s+create\b")
# gh api on a repo's pulls collection with fields or a POST: a PR opened through the REST API.
PR_API = re.compile(r"\bgh\s+api\b[^\n|;&]*?\brepos/\S+?/pulls(?![\w/])[^\n|;&]*?(?:-X\s*POST|--method[\s=]POST|\s-[fF]\s|--(?:raw-)?field|--input)")
HEADLESS = ("sdk-cli", "sdk-ts", "sdk-py")


def triage_openings():
    """How triage.sh's two passes open their prompts, from desk/bin/triage-openings.json (cache-report.mjs
    reads it too); none when it cannot be read, so no session reads as triage."""
    path = desk_repos.desk_file("triage-openings.json")
    try:
        with open(path, encoding="utf-8") as fh:
            return tuple(json.load(fh)["openings"])
    except (TypeError, OSError, ValueError, KeyError):
        return ()


# How an autopilot batch opens each session's prompt: triage's passes, then a worker's (a fix try's
# carries its task after the opening).
TRIAGE_OPENINGS = triage_openings()
WORKER_OPENING = "Follow the autopilot worker contract"
# A batch ticket in a repo with no tracker: issue-<n>, in the branch (fix/issue-12-x) or the prompt.
ISSUE_IN_BRANCH = re.compile(r"(?:^|/)issue-(\d+)(?=-|$)")
ISSUE_KEY = re.compile(r"\bissue-(\d+)\b")

# Filled in main(): every configured repo, the current one, and the side-project roots.
REPOS, CURRENT, SIDE_ROOTS = [], None, ()
TICKET_RES = []


def entry_time(entry):
    ts = entry.get("timestamp")
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def human_text(entry):
    """Return the text a human typed, or None for tool results and harness noise."""
    if entry.get("type") != "user" or entry.get("isMeta") or entry.get("isSidechain"):
        return None
    content = (entry.get("message") or {}).get("content")
    if isinstance(content, list):
        parts = [c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text"]
        if not parts:
            return None
        content = "\n".join(parts)
    if not isinstance(content, str):
        return None
    text = content.strip()
    if not text or text.startswith(NOISE_PREFIXES) or HOUSEKEEPING.search(text[:300]):
        return None
    # "eta", "try again", "askuser": steering, not a statement of the work.
    if len(text) < 15 and "\n" not in text:
        return None
    text = re.sub(r"</?pasted_content[^>]*>", "", text)
    return " ".join(text.split())


def assistant_parts(entry):
    if entry.get("type") != "assistant" or entry.get("isSidechain"):
        return None, []
    content = (entry.get("message") or {}).get("content") or []
    texts, tools = [], []
    for c in content if isinstance(content, list) else []:
        if c.get("type") == "text" and c.get("text", "").strip():
            texts.append(c["text"].strip())
        elif c.get("type") == "tool_use":
            tools.append(c)
    text = "\n".join(texts) or None
    if text and HOUSEKEEPING.search(text[:300]) and len(text) < 400:
        text = None
    if text and USAGE.search(text):
        text = "\n".join(l for l in text.splitlines() if not USAGE.search(l)).strip() or None  # only its lines
    return text, tools


def loads_self(entry):
    """How this entry loads the desk-checkout skill, or None: a Skill call naming it, bare or
    plugin-prefixed, or a skill body from its own directory. Another skill whose arguments or body
    only mention desk-checkout is not a load."""
    content = (entry.get("message") or {}).get("content") or []
    if entry.get("type") == "assistant" and isinstance(content, list):
        for c in content:
            if isinstance(c, dict) and c.get("type") == "tool_use" and c.get("name") == "Skill":
                skill = str((c.get("input") or {}).get("skill") or "").strip()
                if skill.lstrip("/").split(":")[-1] == SELF_MARKER:
                    return f"the Skill tool loaded {skill}"
    if entry.get("type") == "user":
        texts = [content] if isinstance(content, str) else \
            [c.get("text") or "" for c in content if isinstance(c, dict) and c.get("type") == "text"]
        for text in texts:
            m = SKILL_BASE.match(text)
            if m and re.split(r"[\\/]", m.group(1).rstrip("/\\"))[-1] == SELF_MARKER:
                return f"its skill body from {m.group(1)}"
    return None


def shorten(text, limit):
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def repo_label(cwd):
    if not cwd:
        return "?"
    rel = cwd.replace(HOME, "~")
    rel = re.sub(r"/\.claude/worktrees/([^/]+)", r" (worktree \1)", rel)
    rel = re.sub(r"-worktrees/([^/]+)", r" (worktree \1)", rel)
    return rel


_scope_cache = {}


def scope_and_repo(cwd):
    """(scope, Repo or None) for a session directory: this / side / other / none."""
    if cwd in _scope_cache:
        return _scope_cache[cwd]
    repo = desk_repos.repo_for_path(cwd, REPOS, CURRENT)
    if repo is not None:
        out = (repo.scope, repo)
    elif cwd and desk_repos.under(os.path.realpath(cwd), SIDE_ROOTS):
        out = ("side", None)
    else:
        out = ("none", None)
    _scope_cache[cwd] = out
    return out


def in_scope(cwd):
    return bool(cwd) and scope_and_repo(cwd)[0] == "this"


def scope_suffix(cwd):
    sc = scope_and_repo(cwd)[0]
    return "" if sc == "this" else ", " + desk_repos.SCOPE_LABELS[sc]


def output_kind(tool):
    """"artifact", "ticket" or "pr" for a tool call that publishes an artifact, creates a tracker
    ticket or opens a PR; "url" for any other call, whose result counts only for an artifact link it
    names; None for a call that only looks at artifacts (a read, list or the like), whose result
    counts for nothing."""
    name, args = tool.get("name") or "", tool.get("input") or {}
    if "artifact" in name.lower():
        # Any tool whose name holds Artifact (the built-in one, a prefixed or MCP one) publishes,
        # but for an action or name that only reads, lists, opens or removes, or an asset upload.
        action = str(args.get("action") or "")
        if ARTIFACT_LOOK.search(action) or ARTIFACT_LOOK.search(name.lower().replace("artifact", " ")) \
                or args.get("asset"):
            return None
        return "artifact"
    if name == "Bash":
        cmd = args.get("command") or ""
        if TICKET_CMD.search(cmd):
            return None if re.search(r"\s--check\b", cmd) else "ticket"  # desk-jira's dry run creates nothing
        if PR_CMD.search(cmd) or (PR_API.search(cmd) and not re.search(r"(?:-X\s*|--method[\s=])GET\b", cmd)):
            return "pr"
        return "url"
    if PR_TOOL.search(name):
        return "pr"
    if TICKET_TOOL.search(name):
        return "ticket"
    return "url"


def result_text(block):
    content = block.get("content")
    if isinstance(content, list):
        return "\n".join(c.get("text", "") for c in content if isinstance(c, dict))
    return content if isinstance(content, str) else ""


def outputs_in(kind, text, error=False):
    """The artifact links, ticket keys or PR numbers (as #n) a tool result names. A failed result
    names none, but for the `created <KEY>` lines of a ticket create that failed after making them
    (desk-jira's read-back, or a later create-batch row)."""
    if error and kind != "ticket":
        return []
    if kind in ("artifact", "url"):  # any other tool's result counts for the artifact link it names
        return ARTIFACT_URL.findall(text)[:1]
    if kind == "pr":
        found = PR_URL.findall(text) or re.findall(r'"number"\s*:\s*(\d+)', text)
        return ["#" + n for n in found[:1]]
    # A ticket: the keys a create says it made, else the first key the result names, else a GitHub issue.
    for rx in TICKET_RES + [ANY_KEY]:
        made = r"\bcreated\s+" if error else r'(?:\bcreated\s+|"key"\s*:\s*")'
        keys = [m.group(1) for m in re.finditer(made + "(" + rx.pattern + ")", text)]
        if keys:
            return list(dict.fromkeys(keys))
    if error:
        return []
    for rx in TICKET_RES + [ANY_KEY]:
        m = rx.search(text)
        if m:
            return [m.group(0)]
    return ["issue-" + n for n in ISSUE_URL.findall(text)[:1]]


def read_jsonl(path):
    """A JSONL file's entries (JSON objects) and whether it parsed: a file none of whose non-empty
    lines is a JSON object, or that cannot be opened, did not."""
    entries, lines = [], 0
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if not line.strip():
                    continue
                lines += 1
                try:
                    entry = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(entry, dict):
                    entries.append(entry)
    except OSError:
        return [], False
    return entries, bool(entries) or lines == 0


def in_window(path, entries, since, until):
    """The entries of a file in [since, until), each with its time. A file whose lines carry no
    timestamp takes its mtime for all of them."""
    timed = [(entry_time(e), e) for e in entries]
    if entries and not any(t for t, _ in timed):
        mtime = datetime.fromtimestamp(os.path.getmtime(path)).astimezone()
        timed = [(mtime, e) for e in entries]
    return [(t, e) for t, e in timed if t and since <= t < until]


def note_outputs(entry, made, outputs):
    """Record the output-making tool calls of an entry in `made` (by tool_use id), and add to
    `outputs` what the results of earlier ones name."""
    content = (entry.get("message") or {}).get("content")
    if not isinstance(content, list):
        return
    for c in content:
        if not isinstance(c, dict):
            continue
        if entry.get("type") == "assistant" and c.get("type") == "tool_use" and c.get("id"):
            kind = output_kind(c)
            if kind:
                made[c["id"]] = kind
        elif entry.get("type") == "user" and c.get("type") == "tool_result":
            kind = made.pop(c.get("tool_use_id"), None)
            for out in outputs_in(kind, result_text(c), bool(c.get("is_error"))) if kind else ():
                item = ("artifact" if kind == "url" else kind, out)
                if item not in outputs:
                    outputs.append(item)


def read_agents(path, since, until):
    """The subagents and workflow agents a session ran in [since, until), and what they produced, from
    the folder beside its transcript: <id>/subagents/*.jsonl, and per workflow run
    <id>/subagents/workflows/<run>/ its agent transcripts (its journal's distinct agent ids when it has
    none). A file counts when a line of it falls in the window, at its first such line; its outputs
    are read as the session's own are. A file that cannot be parsed is skipped and counted."""
    folder = os.path.join(path[:-6], "subagents")
    out = {"subagents": 0, "runs": 0, "workflow_agents": 0, "skipped": 0, "starts": [], "outputs": []}

    def active(f):
        entries, ok = read_jsonl(f)
        if not ok:
            out["skipped"] += 1
            return None, []
        inside = in_window(f, entries, since, until)
        return (min(t for t, _ in inside) if inside else None), inside

    def agent(f):
        start, inside = active(f)
        made = {}
        for _, e in inside:
            if not e.get("cwd") or readable(e["cwd"])[0]:
                note_outputs(e, made, out["outputs"])
        return start

    for f in sorted(glob.glob(os.path.join(folder, "*.jsonl"))):
        start = agent(f)
        if start:
            out["subagents"] += 1
            out["starts"].append(start)
    for run in sorted(glob.glob(os.path.join(folder, "workflows", "*", ""))):
        journal = os.path.join(run, "journal.jsonl")
        agents = [f for f in sorted(glob.glob(os.path.join(run, "**", "*.jsonl"), recursive=True)) if f != journal]
        starts = list(filter(None, map(agent, agents)))
        n = len(starts)
        jstart, jlines = active(journal) if os.path.exists(journal) else (None, [])
        if not n and jstart:
            n = len({str(e.get("agentId") or e.get("agent_id")) for _, e in jlines if e.get("agentId") or e.get("agent_id")})
        if starts or jstart:
            out["runs"] += 1
            out["workflow_agents"] += n
            out["starts"] += starts or [jstart] * n
    return out


def work_size(s):
    a = s["agents"]
    return sum(s["tools"].values()) + a["subagents"] + a["workflow_agents"]


SECTION_ROW = "checkout-section-share"


def section_share():
    """(share, note): the current repo's §3b Check-out section share as a whole percent, read through
    `desk-env get --json` (its value, else the default the schema declares for it), with a note naming
    where it came from; share None, and the note why, where it cannot be read."""
    cmd = desk_repos.desk_env_cmd()
    if not cmd or CURRENT is None or not CURRENT.config_path:
        return None, "no desk config for this repo"
    out, _ = desk_repos._run(cmd + ["get", "--json", SECTION_ROW], {"DESK_CONFIG": CURRENT.config_path, "DESK_SLUG": CURRENT.slug})
    try:
        row = json.loads(out or "")["rows"][SECTION_ROW]
    except (ValueError, KeyError, TypeError):
        return None, f"desk-env get {SECTION_ROW} printed no row"
    if row.get("errors"):
        return None, "; ".join(str(e.get("error", e)) if isinstance(e, dict) else str(e) for e in row["errors"])
    raw, note = (row.get("value"), "set") if row.get("set") else (row.get("default"), "unset, its default")
    if not re.fullmatch(r"\d+", str(raw or "").strip()):
        return None, f"{SECTION_ROW} reads {raw!r}, not a whole number"
    if int(str(raw).strip()) > 100:
        return None, f"{SECTION_ROW} reads {raw}, over 100"
    return int(str(raw).strip()), note


def section_line(sessions):
    """The line under the session blocks that says how big an item's work must be for a section."""
    share, note = section_share()
    label = "config §3b Check-out section share"
    if share is None:
        return f"section share: not read ({note}); every item keeps one bullet"
    total = sum(work_size(s) for s in sessions if scope_and_repo(s["cwd"])[0] == "this")
    if share == 0 or not total:
        why = "0% turns sections off" if share == 0 else "no work for this check-out in the window"
        return f"section share: {share}% ({label}, {note}); {why}, so every item keeps one bullet"
    need = -(-total * share // 100)  # rounded up: an item reaches the share only with at least this much
    return (f"section share: {share}% ({label}, {note}) of this check-out's work in the window, {total} "
            f"(the sum of its sessions' work: lines), is {need}; an item whose sessions' work sums to {need} "
            f"or more gets a section, every other item one bullet")


def readable(cwd):
    """(ok, note): a configured repo's own §3 read-transcripts decides; a directory in no configured
    repo follows the current repo's row."""
    return desk_repos.allowed(scope_and_repo(cwd)[1] or CURRENT, "read-transcripts")


def read_session(path, since, until, drafting_from=None):
    """One session's activity in [since, until). With drafting_from, also its last skill load in
    [drafting_from, since) as "drafted": main() works out from those which session drafted the
    previous check-out. An entry made in a directory that is not readable is left out, the note
    saying why kept in "withheld"."""
    s = {
        "id": os.path.basename(path)[:-6], "cwd": None, "branches": Counter(), "prompts": [],
        "texts": [], "tools": Counter(), "commits": [], "prs": set(), "tickets": Counter(),
        "first": None, "last": None, "entrypoint": None, "drafted": None, "turns": [],
        "prompt_times": [], "prompt_work": [], "outputs": [], "made": {}, "records": {}, "outside": set(),
        "path": path, "loaded_self": False, "running": None, "cut": None, "withheld": set(),
    }
    cut = until
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                continue
            when = entry_time(entry)
            if when is None:
                continue
            if drafting_from is not None and drafting_from <= when < since and loads_self(entry) \
                    and in_scope(entry.get("cwd")):
                s["drafted"] = when  # only a load for this check-out, not another repo's
            if when >= since and loads_self(entry):
                s["loaded_self"] = True  # a check-out drafted here, in the window or after it: never still running
            if not (since <= when < until):
                continue
            how = loads_self(entry)
            if how:
                cut = when
                s["cut"] = (when, how)
                break  # everything after this is the check-out being drafted
            s["cwd"] = entry.get("cwd") or s["cwd"]
            s["entrypoint"] = entry.get("entrypoint") or s["entrypoint"]
            prompt = human_text(entry)
            text, tools = assistant_parts(entry)
            ok, note = readable(s["cwd"])
            if not ok:
                if prompt or text or tools:
                    s["withheld"].add(note)
                continue
            if entry.get("gitBranch") and entry["gitBranch"] != "HEAD":
                s["branches"][entry["gitBranch"]] += 1
            if prompt:
                s["prompts"].append(prompt)
                s["prompt_times"].append(when)
                s["prompt_work"].append(0)
                s["turns"].append({"when": when, "prompt": prompt, "reply": None})
            if text:
                s["texts"].append((when, text))
                for named in RECORD_PATH.findall(text):
                    note_record(s, named, "named", when)
                if not s["turns"]:
                    s["turns"].append({"when": when, "prompt": None, "reply": None})  # a turn begun before the window
                s["turns"][-1]["reply"] = text  # the last text before the next prompt is the turn's final reply
            for tool in tools:
                name = tool.get("name", "?")
                s["tools"][name] += 1
                if name in EDIT_TOOLS:
                    args = tool.get("input") or {}
                    target = str(args.get("file_path") or args.get("notebook_path") or "")
                    if RECORD_FILE.search(target):
                        note_record(s, target, "written", when)
                if s["prompt_work"]:
                    s["prompt_work"][-1] += 1
                if name == "Bash":
                    cmd = (tool.get("input") or {}).get("command", "")
                    m = re.search(r"git commit[^\n]*?-m\s+[\"']([^\"'\n]{1,120})", cmd)
                    if m:
                        s["commits"].append(m.group(1))
                    s["prs"].update(PR_IN_COMMAND.findall(cmd))
            if not entry.get("isSidechain"):
                note_outputs(entry, s["made"], s["outputs"])
            for blob in filter(None, [prompt, text]):
                if not in_scope(s["cwd"]):
                    break  # a session elsewhere relaying this team's news must not merge into its items
                for rx in TICKET_RES:
                    s["tickets"].update(m.group(0) for m in rx.finditer(blob))
                s["prs"].update(PR_URL.findall(blob))
            if prompt or text or tools:
                # Span covers substantive events only, so a late /login error doesn't stretch it.
                s["first"] = s["first"] or when
                s["last"] = when
    s["agents"] = read_agents(path, since, cut)
    for out in s["agents"]["outputs"]:  # what its agents produced is the session's output too
        if out not in s["outputs"]:
            s["outputs"].append(out)
    for start in s["agents"]["starts"]:
        # An agent is work of the prompt it ran after.
        i = sum(1 for t in s["prompt_times"] if t <= start) - 1
        if i >= 0:
            s["prompt_work"][i] += 1
    return s


def note_record(s, path, how, when):
    """Note a record file the session wrote or named, keeping its latest time and how; a write
    outranks a naming. A relative path is the session's, read against its directory. A record
    outside that directory, under a hidden one in it, or in a configured repo other than the
    session's own, is only counted: it may be another repo's, under that repo's own §3 rows,
    or a credentials file a reply happened to name, so it is never listed to be read."""
    cwd = os.path.realpath(s["cwd"]) if s["cwd"] else None
    full = os.path.realpath(os.path.join(cwd or "", os.path.expanduser(path)))
    if not cwd or os.path.commonpath([cwd, full]) != cwd \
            or any(part.startswith(".") for part in os.path.relpath(full, cwd).split(os.sep)) \
            or desk_repos.repo_for_path(full, REPOS, CURRENT) is not scope_and_repo(s["cwd"])[1]:
        s["outside"].add(full)
        return
    old = s["records"].get(full)
    if old and old[0] == "written" and how == "named":
        how = "written"
    s["records"][full] = (how, when)


def records_line(s):
    """The records: line, every record file listed, the latest last, or None when it names none."""
    if not s["records"] and not s["outside"]:
        return None
    recs = sorted(s["records"].items(), key=lambda kv: kv[1][1])
    parts = [f"{p} ({how} {when.astimezone():%H:%M})" for p, (how, when) in recs]
    if s["outside"]:
        parts.append(f"{len(s['outside'])} outside the session's directory, not listed")
    return "records: " + ", ".join(parts)


def work_line(s):
    """The work: line: its own tool calls, and the subagents and workflow agents it ran."""
    a = s["agents"]
    parts = [f"{sum(s['tools'].values())} tool calls"]
    if a["subagents"]:
        parts.append(f"{a['subagents']} subagent{'s' if a['subagents'] != 1 else ''}")
    if a["runs"]:
        parts.append(f"{a['workflow_agents']} workflow agent{'s' if a['workflow_agents'] != 1 else ''} "
                     f"in {a['runs']} workflow run{'s' if a['runs'] != 1 else ''}")
    line = "work: " + ", ".join(parts)
    if a["skipped"]:
        line += f" ({a['skipped']} agent file{'s' if a['skipped'] != 1 else ''} skipped: not parseable)"
    return line


def picked_prompts(s, limit):
    """Up to `limit` prompts: the last, and those followed by the most work before the next prompt,
    in time order, as indexes."""
    n = len(s["prompts"])
    if n <= limit:
        return list(range(n))
    ranked = sorted(range(n - 1), key=lambda i: (-s["prompt_work"][i], i))[: max(limit - 1, 0)]
    return sorted(ranked) + [n - 1]


def is_long(s, since, until, threshold):
    """True for a session whose activity spans more than half the window, or whose prompts and replies
    in it pass `threshold` characters."""
    span = (s["last"] - s["first"]) if s["first"] and s["last"] else timedelta(0)
    size = sum(len(p) for p in s["prompts"]) + sum(len(t) for _, t in s["texts"])
    return span > (until - since) / 2 or size > threshold


def batch_stage(s):
    """Which batch stage a headless session ran, read from its first prompt."""
    first = s["prompts"][0] if s["prompts"] else ""
    if first.startswith(TRIAGE_OPENINGS):
        return "triage"
    if first.startswith(WORKER_OPENING):
        return "fix try" if "Your task is " in first else "worker"
    return "batch"


def batch_ticket(s):
    """The ticket a headless session folds under: the one in its branch name, else its most-mentioned.
    A repo with no ticket key pattern names its batch tickets issue-<n>, so that form counts too.
    A triage session runs in the person's main checkout (triage.sh cds there), so its branch is that
    checkout's, not the triaged ticket's: it folds under the ticket its opening names instead."""
    if not in_scope(s["cwd"]):
        return None
    triage = batch_stage(s) == "triage"
    if triage:
        first = s["prompts"][0]
        opening = next(o for o in TRIAGE_OPENINGS if first.startswith(o))
        for word in first[len(opening):].split(maxsplit=1)[:1]:  # "… ticket <KEY> in …"
            word = word.rstrip(".,:;")
            if any(rx.fullmatch(word) for rx in TICKET_RES) or ISSUE_KEY.fullmatch(word):
                return word
    branches = [] if triage else s["branches"].most_common()
    for branch, _ in branches:
        for rx in TICKET_RES:
            m = rx.search(branch)
            if m:
                return m.group(0)
        m = ISSUE_IN_BRANCH.search(branch)
        if m:
            return f"issue-{m.group(1)}"
    if s["tickets"]:
        return s["tickets"].most_common(1)[0][0]
    issues = Counter(f"issue-{n}" for p in s["prompts"] for n in ISSUE_KEY.findall(p))
    return issues.most_common(1)[0][0] if issues else None


def claude_folders():
    """Every Claude login's config folder: ~/.claude, each one the subscriptions file lists, those
    under ~/.claude-logins, and this session's own CLAUDE_CONFIG_DIR, each once."""
    dirs = [os.path.join(HOME, ".claude")]
    cmd = desk_repos.desk_env_cmd()
    out, rc = desk_repos._run(cmd + ["logins", "list", "--json"]) if cmd else (None, 1)
    if rc == 0 and out:
        try:
            dirs += [os.path.expanduser(l["folder"]) for l in json.loads(out)["logins"] if l.get("tool") == "claude"]
        except (ValueError, KeyError, TypeError):
            pass
    dirs += sorted(glob.glob(os.path.join(HOME, ".claude-logins", "*")))
    if os.environ.get("CLAUDE_CONFIG_DIR"):
        dirs.append(os.environ["CLAUDE_CONFIG_DIR"])
    seen = []
    for d in dirs:
        r = os.path.realpath(d)
        if os.path.isdir(r) and r not in seen:
            seen.append(r)
    return seen


def find_files(since):
    files = [f for d in claude_folders() for f in glob.glob(os.path.join(d, "projects/*/*.jsonl"))]
    return [f for f in files if os.path.getmtime(f) >= since.timestamp()]


STILL_RUNNING_ROW = "checkout-still-running"


def still_running_minutes(repo):
    """(minutes, note): the repo's §3b Check-out: still running (minutes), read with desk-env get. Unset,
    or not a whole number, is the row's own default from the schema. (None, note) when it cannot be
    read at all (no desk-env, no config), so no session is marked and the output says why."""
    cmd = desk_repos.desk_env_cmd()
    if not cmd or repo is None or not repo.config_path:
        return None, f"§3b {STILL_RUNNING_ROW} not read (no desk config for this repo): no session marked still running"
    out, rc = desk_repos._run(cmd + ["get", "--json", STILL_RUNNING_ROW],
                              {"DESK_CONFIG": repo.config_path, "DESK_SLUG": repo.slug})
    try:
        row = json.loads(out)["rows"][STILL_RUNNING_ROW]
    except (TypeError, ValueError, KeyError):
        return None, f"§3b {STILL_RUNNING_ROW} not read (desk-env get exit {rc}): no session marked still running"
    value = row.get("parsed") if row.get("set") and not row.get("errors") else None
    if value is None:
        try:
            value = int(row.get("default"))
        except (TypeError, ValueError):
            return None, f"§3b {STILL_RUNNING_ROW} has no default: no session marked still running"
    return value, ""


def mark_running(s, minutes, now):
    """Set s["running"] to the transcript's last write when it falls within `minutes` of now. A session
    that loaded the desk-checkout skill from the window's start on is the check-out being drafted, so
    it is never marked."""
    if not minutes or s["loaded_self"]:
        return
    try:
        last = datetime.fromtimestamp(os.path.getmtime(s["path"])).astimezone()
    except OSError:
        return
    if now - last <= timedelta(minutes=minutes):
        s["running"] = last


def print_latest(s, n):
    """A still-running session's latest replies up to now, in full as --tail prints them."""
    texts = s.get("latest") or s["texts"]
    print(f"latest replies ({min(n, len(texts))}, in full; still running, so this work is in progress, not finished):")
    for when, text in texts[-n:]:
        print(f"  [{when.astimezone():%H:%M}] {text[:2500]}")


def print_withheld(s):
    for note in sorted(s["withheld"]):
        print(f"(part of this session withheld: {note})")


def tail_mode(prefix, since, until, n):
    matches = [f for f in find_files(since) if os.path.basename(f).startswith(prefix)]
    if not matches:
        print(f"No session starting {prefix} active in the window.")
        return
    s = read_session(matches[0], since, until)
    ok, note = readable(s["cwd"])
    if not ok:
        print(f"Session {s['id'][:8]} withheld: {note}")
        return
    print(f"# Session {s['id']} — {repo_label(s['cwd'])}, last {n} substantive replies\n")
    print_withheld(s)
    print((records_line(s) or "records: none named or written in the window") + "\n")
    for when, text in s["texts"][-n:]:
        print(f"## {when.astimezone().strftime('%H:%M')}\n{text[:2500]}\n")


def main():
    global REPOS, CURRENT, SIDE_ROOTS, TICKET_RES
    ap = argparse.ArgumentParser()
    window.add_day_argument(ap)
    desk_repos.add_include_argument(ap)
    ap.add_argument("--session", help="print one session's last replies in full instead")
    ap.add_argument("--tail", type=int, default=6)
    ap.add_argument("--prompt-chars", type=int, default=280)
    ap.add_argument("--max-prompts", type=int, default=8)
    ap.add_argument("--window-turns", action="store_true",
                    help="list a long session's turns in the window: each prompt with Claude's final reply")
    ap.add_argument("--turn-threshold", type=int, default=40000,
                    help="characters of prompts and replies in the window that make a session long")
    ap.add_argument("--reply-chars", type=int, default=500)
    args = ap.parse_args()
    since, until = window.resolve(args.day, since=args.since, since_for=args.since_for)
    REPOS, CURRENT = desk_repos.load_all(args.include)
    SIDE_ROOTS = desk_repos.side_roots()
    TICKET_RES = [r.ticket_regex for r in REPOS if r.scope == "this" and r.ticket_regex]

    if args.session:
        tail_mode(args.session, since, until, args.tail)
        return

    # A window that starts at a previous check-out: the session that drafted it is the one whose
    # skill load for this check-out came last before the post, from the post's own day on. It is
    # cut at that load, as this session is at its own, so it is housekeeping from there; earlier
    # loads are left alone, since a session that drafted a morning check-out may have done real
    # work later. Candidates are every transcript touched since that day began, so a drafting
    # session closed before its draft was posted still counts.
    previous = since != until - timedelta(days=1)
    drafting_from = datetime.combine(since.date(), time.min).astimezone() if previous else None
    read = [read_session(path, since, until, drafting_from) for path in find_files(drafting_from or since)]
    minutes, running_note = still_running_minutes(CURRENT)
    now = datetime.now().astimezone()
    for s in read:
        mark_running(s, minutes, now)
        if s["running"] and until <= now:
            # The window ended before now (a check-out the morning after): its latest replies are read up to now.
            later = read_session(s["path"], since, now + timedelta(seconds=1))
            s["latest"], s["withheld"] = later["texts"], later["withheld"]
    drafted = [s for s in read if s["drafted"]]
    drafter = max(drafted, key=lambda s: s["drafted"]) if drafted else None

    sessions, workers, withheld, batch, unjoined, dropped = [], [], {}, {}, 0, None
    for s in read:
        ok, note = readable(s["cwd"])
        if not ok and (s["first"] or s["withheld"]):
            withheld[note] = withheld.get(note, 0) + 1
        if not ok or not s["first"]:
            continue
        if s is drafter:
            dropped = s
            continue
        # A session with no tool calls and one short prompt is a probe ("reply with just OK").
        if not s["tools"] and sum(len(p) for p in s["prompts"]) < 60:
            continue
        headless = s["entrypoint"] in HEADLESS
        # Headless preflight/triage workers with almost no tool use are autopilot plumbing.
        preflight = s["texts"] and re.match(r"\s*W_IN=", s["texts"][-1][1])
        if headless and (sum(s["tools"].values()) < 3 or preflight):
            workers.append(s)
            continue
        if headless:
            # A batch's sessions are evidence for their ticket, never items: one line per ticket.
            key = batch_ticket(s)
            if key:
                batch.setdefault(key, []).append(s)
            else:
                unjoined += 1
            continue
        sessions.append(s)
    # In each scope, the session that did the most work in the window first.
    sessions.sort(key=lambda s: (desk_repos.SCOPE_ORDER[scope_and_repo(s["cwd"])[0]], -work_size(s), s["first"]))

    tz = since.astimezone().tzname() or "local time"
    print(f"# Claude Code activity, {window.label(since, until)} ({tz}) — {len(sessions)} sessions\n")
    if dropped:
        print(f"cut: session {dropped['id'][:8]} ({repo_label(dropped['cwd'])}) drafted the previous check-out, "
              f"desk-checkout loaded at {dropped['drafted'].astimezone():%H:%M}, so nothing it did since is read\n")
    if not sessions and not batch:
        print("No Claude Code activity in the window.")
    for s in sessions:
        scope = scope_suffix(s["cwd"])
        edits = sum(n for t, n in s["tools"].items() if t in EDIT_TOOLS)
        span = f"{s['first'].astimezone():%H:%M}–{s['last'].astimezone():%H:%M}"
        running = f", still running (last activity {s['running']:%H:%M})" if s["running"] else ""
        print(f"## {repo_label(s['cwd'])}  [{span}, interactive{scope}, session {s['id'][:8]}{running}]")
        if s["cut"]:
            print(f"cut at {s['cut'][0].astimezone():%H:%M}: desk-checkout loaded here ({s['cut'][1]}), "
                  "so nothing after it is read")
        print_withheld(s)
        if s["branches"]:
            print("branches: " + ", ".join(b for b, _ in s["branches"].most_common(4)))
        if s["tickets"]:
            print("tickets mentioned: " + ", ".join(t for t, _ in s["tickets"].most_common(8)))
        print(work_line(s))
        print(f"tool calls: {sum(s['tools'].values())} (file edits {edits}, bash {s['tools'].get('Bash', 0)})")
        if s["outputs"]:
            labels = {"artifact": "artifact", "ticket": "ticket", "pr": "PR"}
            print("outputs: " + ", ".join(f"{labels[k]} {o}" for k, o in s["outputs"]))
        if records_line(s):
            print(records_line(s))
        if s["commits"]:
            print("commits: " + " | ".join(shorten(c, 90) for c in s["commits"][:6]))
        if s["prs"]:
            print("PRs acted on: " + ", ".join("#" + p for p in sorted(s["prs"])))
        if args.window_turns and is_long(s, since, until, args.turn_threshold):
            print(f"turns in the window ({len(s['turns'])}; a long session, so each prompt with Claude's final reply):")
            for turn in s["turns"]:
                asked = shorten(turn["prompt"], args.prompt_chars) if turn["prompt"] else "(continued from before the window)"
                print(f"  - {turn['when'].astimezone():%H:%M} asked: {asked}")
                if turn["reply"]:
                    print(f"    replied: {shorten(turn['reply'], args.reply_chars)}")
            if s["running"] and (s.get("latest") or s["texts"]):
                print_latest(s, args.tail)
            print()
            continue
        prompts = s["prompts"]
        if prompts:
            print("asked:")
            if len(prompts) > args.max_prompts:
                picked = picked_prompts(s, args.max_prompts)
                print(f"  ({len(prompts)} prompts; {len(picked)} shown in time order, picked by the work that followed: "
                      f"the {len(picked) - 1} followed by the most tool calls and agents before the next prompt, and the last)")
                prompts = [prompts[i] for i in picked]
            for p in prompts:
                print("  - " + shorten(p, args.prompt_chars))
        if s["running"] and (s.get("latest") or s["texts"]):
            print_latest(s, args.tail)
        elif s["texts"]:
            print("ended with: " + shorten(s["texts"][-1][1], 600))
        print()
    if batch:
        print(f"## Headless batch sessions, one line per ticket ({sum(map(len, batch.values()))} sessions)")
        order = ["triage", "worker", "fix try", "batch"]
        for key in sorted(batch, key=lambda k: min(s["first"] for s in batch[k])):
            stages = sorted({batch_stage(s) for s in batch[key]}, key=order.index)
            n = len(batch[key])
            print(f"- {key}: {', '.join(stages)} ({n} session{'s' if n > 1 else ''})")
        print()
    print(section_line(sessions))
    if unjoined:
        print(f"({unjoined} headless session{'s' if unjoined > 1 else ''} naming no ticket omitted)")
    if workers:
        print(f"({len(workers)} short headless autopilot/preflight sessions omitted)")
    for note, n in sorted(withheld.items()):
        print(f"({n} session{'s' if n > 1 else ''} withheld: {note})")
    if running_note:
        print(f"({running_note})")


if __name__ == "__main__":
    sys.exit(main())
