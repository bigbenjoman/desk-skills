#!/usr/bin/env python3
"""Summarise the authenticated GitHub user's pull-request and issue activity on the check-out day.

Uses the `gh` CLI (already authenticated), so no token handling here. Lists PRs you
opened, merged, closed or pushed to, and other people's PRs you reviewed, across every
repo. Open PRs carry their review decision and check state, which is what "waiting on
approval" claims need, the reason each red §4 State check gives, and any §4 Merge holds path that
leaves the merge to the person (both read against that repo's own config). For each repo it also counts the PRs merged in the window, yours and
everyone's (the latter only for a configured repo whose own §3 read-others is `yes`, or `ask`
and passed with --include-others <slug>), so a post's merged count says whose PRs it means.

Each merged PR of yours names the first release that carried it and that release's time, where a
release is read in this order, each source used only where the one before has no records at all: the
repo's own published GitHub releases, read straight from the repo (the first that holds the merge),
then §4 Production (the first successful GitHub deployment to a production environment that holds it,
as ship-times.mjs reads it), then §4 Deploy workflow (the first successful run of that workflow on §0
Default branch that holds it). A repo with no published release and neither row set says "no release
data", and a check-out makes no release claim for that PR.

Issues are listed too: those you opened, closed or commented on in the window, in every repo read,
grouped by scope, then repo, then label (or, with none, the title's `prefix:`, else a `#NNNN` or a
title word shared with another such issue, else `other`). On a repo whose §4 Tracker is `none` they
are its tickets, and for each such repo the issues you opened in the window are counted ("Raised in
the window: N GitHub issues (M already closed)", with the search it ran). Every search pages through up to the API's 1000 results, and a list cut short there
says so.

A gh call GitHub rate-limits (HTTP 403 or 429 naming its primary or secondary limit) waits, as
Retry-After or the limit's reset says, else with exponential backoff, for up to about 3 minutes, then
fails naming the limit and when to retry. Only the search of your own PRs ends the run on that; any
other search that fails is skipped, and its section says so and why.

Rows are grouped by scope (see desk_repos.py): this check-out (the current repo and any
configured desk repo sharing its §4 Check-out destination), side projects
(DESK_CHECKOUT_SIDE_REPOS, comma-separated owner/repo), other configured desk repos, and
work that is not for this check-out. A configured repo is read only when its own §3
read-own-work is `yes` (or `ask` and passed with --include <slug>).

Every source and its permission: references/sources.md.

Usage:
  github_activity.py [--day auto|today|yesterday|<weekday>|YYYY-MM-DD] [--include <slug>]
                     [--include-others <slug>]
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from urllib.parse import quote

sys.dont_write_bytecode = True  # a __pycache__ in the installed skill reads as a user edit to install.sh
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import window  # noqa: E402
import desk_repos  # noqa: E402


class GhFailed(Exception):
    """A gh call that failed for good; str() says why (for a rate limit: which, and when to retry)."""


# A rate-limited call waits and retries: Retry-After (or a primary limit's reset) when the response
# gives one, else exponential backoff from BACKOFF_BASE seconds, for up to BACKOFF_TOTAL in all. The
# DESK_GH_BACKOFF_* variables override both (tests).
BACKOFF_BASE = float(os.environ.get("DESK_GH_BACKOFF_BASE") or 10)
BACKOFF_TOTAL = float(os.environ.get("DESK_GH_BACKOFF_TOTAL") or 180)


def split_headers(text):
    """(headers, body) of `gh api -i` output; headers is {} when there is no header block."""
    if not text.startswith("HTTP/"):
        return {}, text
    head, _, body = text.replace("\r\n", "\n").partition("\n\n")
    headers = {}
    for line in head.split("\n")[1:]:
        key, sep, value = line.partition(":")
        if sep:
            headers[key.strip().lower()] = value.strip()
    return headers, body


def rate_limit(text):
    """'secondary' or 'primary' when a failed call's output says GitHub rate-limited it (HTTP 403 or
    429), else None. gh prints the API's message with the status, e.g. `gh: You have exceeded a
    secondary rate limit ... (HTTP 403)` or `gh: API rate limit exceeded for user ID 1. (HTTP 403)`."""
    low = text.lower()
    if not any(s in low for s in ("http 403", "http 429", " 403 ", " 429 ")):
        return None
    if "secondary rate limit" in low or "abuse detection" in low:
        return "secondary"
    return "primary" if "rate limit" in low else None


def wait_for(headers, kind):
    """Seconds until a rate-limited call may retry, as the response says, or None when it does not."""
    try:
        if headers.get("retry-after"):
            return max(0.0, float(headers["retry-after"]))
        if kind == "primary" and headers.get("x-ratelimit-reset"):
            return max(0.0, float(headers["x-ratelimit-reset"]) - time.time())
    except ValueError:
        pass
    return None


def primary_reset():
    """Seconds until the soonest exhausted primary limit resets, from `gh api rate_limit` (which does
    not count against it), or None."""
    out = subprocess.run(["gh", "api", "rate_limit"], capture_output=True, text=True)
    try:
        res = json.loads(out.stdout).get("resources", {}).values() if out.returncode == 0 else []
        resets = [r["reset"] for r in res if isinstance(r, dict) and r.get("remaining") == 0 and r.get("reset")]
    except (ValueError, AttributeError, KeyError):
        return None
    return max(0.0, min(resets) - time.time()) if resets else None


def gh_call(*args, headers=False):
    """stdout of `gh <args>` (with headers=True, `gh api -i`, as (headers, body)); raises GhFailed.
    A rate-limited call waits and retries (see BACKOFF_*) before it fails, and its failure names the
    limit and when to retry."""
    argv = ["gh", *args] + (["-i"] if headers else [])
    waited, attempt = 0.0, 0
    while True:
        out = subprocess.run(argv, capture_output=True, text=True)
        hdrs, body = split_headers(out.stdout) if headers else ({}, out.stdout)
        if out.returncode == 0:
            return (hdrs, body) if headers else body
        kind = rate_limit(f"{out.stderr}\n{out.stdout}")
        if kind is None:
            raise GhFailed((out.stderr.strip().splitlines() or [f"gh exited {out.returncode}"])[-1])
        # A zero wait (Retry-After: 0, or a reset already past) never adds to `waited`, so it backs
        # off as if the response named none; otherwise the budget would never end the retries.
        told = wait_for(hdrs, kind) or None
        delay = told if told is not None else BACKOFF_BASE * 2 ** attempt
        if waited + delay > BACKOFF_TOTAL:
            if told is None:
                told = primary_reset() if kind == "primary" else 60.0  # GitHub: wait at least a minute
            at = datetime.now() + timedelta(seconds=told or 0) if told is not None else None
            when = f"retry after {at:%H:%M:%S} (in {round(told)}s)" if at else "retry once `gh api rate_limit` shows it reset"
            raise GhFailed(f"GitHub's {kind} rate limit, still hit after {attempt + 1} tries over {round(waited)}s; {when}")
        print(f"gh: GitHub's {kind} rate limit; waiting {delay:g}s, then retrying", file=sys.stderr)
        time.sleep(delay)
        waited += delay
        attempt += 1


def gh(*args):
    """stdout of `gh <args>`, or None when it fails (after any rate-limit retries)."""
    try:
        return gh_call(*args)
    except GhFailed:
        return None


def parse_time(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


SEARCH_CAP = 1000  # the search API returns no result past the 1000th


def search_all(query, required=True):
    """(items, total, capped): every page of a search, up to the API's cap. capped is True when the
    search found more than it returns (past the cap, or results GitHub marked incomplete). A failed
    page (after any rate-limit retries) stops a required search; otherwise it returns (None, 0, why)."""
    items, total, capped = [], 0, False
    for page in range(1, SEARCH_CAP // 100 + 1):
        try:
            _, raw = gh_call("api", "-X", "GET", "search/issues", "-f", f"q={query}", "-f", "per_page=100",
                             "-f", f"page={page}", headers=True)
            data = json.loads(raw)
        except (GhFailed, ValueError) as e:
            why = str(e) if isinstance(e, GhFailed) else "unreadable response"
            if required:
                raise SystemExit(f"gh search failed for {query!r}: {why}")
            return None, 0, why
        got = data.get("items", [])
        items += got
        total = max(total, data.get("total_count") or 0)
        capped = capped or bool(data.get("incomplete_results"))
        if len(got) < 100:
            break
    capped = capped or total > len(items)
    return items, max(total, len(items)), capped


def search(query):
    return search_all(query)[0]


def cap_note(found, total, capped):
    return f" (capped: {found} of {total} found)" if capped else ""


def merged_counts(repo, login, since, until, day, everyone):
    """(mine, all, cap note) PRs merged into repo in the window; all is None when not everyone's are
    read. A failed search gives why, a string, instead."""
    query = f"is:pr is:merged repo:{repo} merged:>={day}" + ("" if everyone else f" author:{login}")
    items, found, capped = search_all(query, required=False)
    if items is None:
        return capped
    mine = total = 0
    for pr in items:
        merged_at = (pr.get("pull_request") or {}).get("merged_at")
        if merged_at and since <= parse_time(merged_at) < until:
            total += 1
            mine += (pr.get("user") or {}).get("login") == login
    return mine, (total if everyone else None), cap_note(len(items), found, capped)


_STATE_CHECKS = {}


def state_checks(cfg):
    """The names of a configured repo's §4 State checks, as gate.mjs reads the row; empty when the
    repo has no config or the row does not parse."""
    if cfg is None:
        return frozenset()
    if cfg.slug not in _STATE_CHECKS:
        out = desk_repos.run_for(cfg, "gate.mjs", "state")
        _STATE_CHECKS[cfg.slug] = frozenset(line.split("\t")[0] for line in (out or "").splitlines() if line.strip())
    return _STATE_CHECKS[cfg.slug]


def failure_reason(repo, check, cfg):
    """Why a failing check is red: a status's own description, else the first failure its job
    annotated, as gate.mjs gives a state check's why (`gate.mjs why`), or None."""
    if check.get("description"):
        return check["description"].strip()
    job = re.search(r"/job/(\d+)", check.get("detailsUrl") or "")
    out = job and desk_repos.run_for(cfg, "gate.mjs", "why", job.group(1), "--repo", repo)
    return (out or "").strip() or None


def merge_holds(repo, number, cfg, login):
    """`merge hold: <files>, the person merges it` for an open PR whose files fall under a §4 Merge holds
    item that leaves its merge to a person (gate.mjs held, the merge driver's test, merging as the repo's
    §1 GitHub handle, else `login`), "merge holds not checked" when that could not be read, else None."""
    holds = (cfg.get("merge-holds") or "").strip() if cfg else ""
    if not holds or holds.lower() == "none":
        return None
    handle = (cfg.get("github-handle") or "").strip()
    merger = handle if handle and handle.lower() != "none" and not handle.startswith("TODO") else login
    raw = desk_repos.run_for(cfg, "gate.mjs", "held", str(number), "--repo", repo, *(["--merger", merger] if merger else []))
    try:
        held = json.loads(raw)["holds"]
    except (TypeError, ValueError, KeyError):
        return "merge holds not checked (gate.mjs held could not read the PR)"
    files = list(dict.fromkeys(f for h in held for f in h.get("files") or [h.get("glob") or "?"]))
    if not files:
        return None
    named = ", ".join(files[:3]) + (f" and {len(files) - 3} more" if len(files) > 3 else "")
    return f"merge hold: {named}, the person merges it"


def pr_state(repo, number, cfg=None, login=None):
    """Review decision and a one-word check summary for an open PR, with the reason each red §4 State
    check gives and any merge hold."""
    raw = gh("pr", "view", str(number), "-R", repo, "--json", "reviewDecision,statusCheckRollup,isDraft")
    if not raw:
        return ""
    data = json.loads(raw)
    stated = state_checks(cfg)
    failing = {}
    for c in data.get("statusCheckRollup") or []:
        if (c.get("conclusion") or c.get("state") or "").upper() in ("FAILURE", "ERROR", "TIMED_OUT", "CANCELLED"):
            name = c.get("name") or c.get("context") or "?"
            why = failure_reason(repo, c, cfg) if name in stated else None
            if why or name not in failing:
                failing[name] = f"{name} ({why})" if why else name
    pending = any((c.get("status") or "").upper() in ("IN_PROGRESS", "QUEUED", "PENDING") for c in data.get("statusCheckRollup") or [])
    checks = f"failing: {', '.join(failing[n] for n in sorted(failing))}" if failing else ("checks running" if pending else "checks green")
    review = (data.get("reviewDecision") or "no review decision").lower().replace("_", " ")
    hold = merge_holds(repo, number, cfg, login)
    return f"{'draft, ' if data.get('isDraft') else ''}{review}, {checks}" + (f"; {hold}" if hold else "")


def unset(value):
    """True for a config value that is unset, `none` or a TODO."""
    v = (value or "").strip().strip("`")
    return not v or re.match(r"(none|todo)\b", v, re.I) is not None


SLACK = timedelta(hours=1)  # clock slack: nothing made this long before the merge can hold it
RELEASE_PAGES = 10


def pages(path, rows_of, older):
    """Rows of a newest-first GitHub list, page by page, until a short page or one whose last row
    `older` says is from before the merge; raises GhFailed, also past RELEASE_PAGES pages."""
    out = []
    for page in range(1, RELEASE_PAGES + 1):
        rows = rows_of(json.loads(gh_call("api", f"{path}{'&' if '?' in path else '?'}per_page=100&page={page}") or "null"))
        out += rows
        if len(rows) < 100 or older(rows[-1]):
            return out
    raise GhFailed(f"more than {RELEASE_PAGES} pages of {path.split('?')[0]}")


def holds(repo, merge_sha, head):
    """Whether commit or tag `head` contains merge_sha, read from GitHub's compare; raises GhFailed."""
    data = json.loads(gh_call("api", f"repos/{repo}/compare/{merge_sha}...{quote(head, safe='')}") or "{}")
    return data.get("status") in ("ahead", "identical")


def first_release(repo, number, merged_at, cfg):
    """The first release holding a merged PR (see the module docstring for the order):
    `first release <name> at <time>`, `no release yet (<why>)`, `release not read (<why>)`, or
    `no release data` where the repo publishes no release and its config defines none."""
    get = (lambda k: cfg.get(k)) if cfg else (lambda k: None)
    prod, workflow = get("production"), get("deploy-workflow")
    merged = parse_time(merged_at)
    since = merged - SLACK
    try:
        # The repo's own releases, newest first: the list runs back past the merge, so an empty one
        # means the repo publishes none and the config's sources are read instead.
        rows = [r for r in pages(f"repos/{repo}/releases", lambda r: r or [],
                                 lambda r: bool(r.get("published_at")) and parse_time(r["published_at"]) < since)
                if not r.get("draft") and r.get("published_at")]
        if not rows and unset(prod) and unset(workflow):
            return "no release data"
        pr = json.loads(gh_call("api", f"repos/{repo}/pulls/{number}") or "{}")
        merge_sha = pr.get("merge_commit_sha")
        if not merge_sha:
            return "release not read (no merge commit is known for it)"
        found = None
        if rows:
            source = "no published GitHub release holds it"
            cands = sorted((r for r in rows if parse_time(r["published_at"]) >= since), key=lambda r: r["published_at"])
            found = next(((r["tag_name"], r["published_at"]) for r in cands if holds(repo, merge_sha, r["tag_name"])), None)
            return release_line(found, source)
        if not unset(prod):
            # Read as the post-merge watch reads it (ship-times.mjs: deployment records on a
            # production environment, a rollback is not live), so the two never disagree.
            raw = desk_repos.run_for(cfg, "ship-times.mjs", "first", repo, str(number), merged_at, merge_sha, timeout=180)
            got = json.loads(raw) if raw else {"state": "unread", "why": "ship-times.mjs could not run"}
            if got.get("state") == "unread":
                return f"release not read ({got.get('why')})"
            source = got.get("why") or "no production deployment holds it"
            dep = got.get("deployment") or {}
            found = (f"{dep.get('environment') or 'production'} deployment of {str(dep.get('sha'))[:7]}", got["at"]) if got.get("state") == "live" else None
            # Only a repo with no production deployment record at all falls through to its deploy
            # workflow: one that has them (a rollback included) is answered by them.
            if found or got.get("recorded", True) or unset(workflow):
                return release_line(found, source)
        if not unset(workflow):
            branch = (get("default-branch") or "main").strip("`")
            source = f"no successful {workflow} run on {branch} holds it"
            rows = pages(f"repos/{repo}/actions/workflows/{quote(workflow.strip('`'), safe='')}/runs?branch={quote(branch, safe='')}&status=success",
                         lambda r: (r or {}).get("workflow_runs") or [], lambda r: parse_time(r["created_at"]) < since)
            cands = sorted((r for r in rows if parse_time(r["created_at"]) >= since), key=lambda r: r["updated_at"])
            found = next(((f"{workflow.strip('`')} run #{r.get('run_number', r.get('id'))} ({r['head_sha'][:7]})", r["updated_at"])
                          for r in cands if holds(repo, merge_sha, r["head_sha"])), None)
        return release_line(found, source)
    except (GhFailed, ValueError, KeyError, TypeError) as e:
        return f"release not read ({str(e) or type(e).__name__})"


def release_line(found, source):
    """A release `(name, time)` as its line, or `no release yet (<source>)` where none was found."""
    if not found:
        return f"no release yet ({source})"
    return f"first release {found[0]} at {parse_time(found[1]).astimezone():%-d %b %H:%M}"


def my_commits_in_window(repo, number, login, since, until):
    raw = gh("api", f"repos/{repo}/pulls/{number}/commits", "--paginate")
    count = 0
    for c in json.loads(raw or "[]"):
        author = (c.get("author") or {}).get("login")
        date = ((c.get("commit") or {}).get("committer") or {}).get("date")
        message = (c.get("commit") or {}).get("message", "")
        if author == login and date and since <= parse_time(date) < until and not message.startswith("Merge "):
            count += 1
    return count


def my_comments(repo, number, login, since, until):
    raw = gh("api", f"repos/{repo}/issues/{number}/comments", "--paginate")
    return sum(
        1 for c in json.loads(raw or "[]")
        if (c.get("user") or {}).get("login") == login and c.get("created_at")
        and since <= parse_time(c["created_at"]) < until
    )


def closer(repo, number):
    raw = gh("api", f"repos/{repo}/issues/{number}")
    return ((json.loads(raw) if raw else {}).get("closed_by") or {}).get("login")


def theme(issue):
    """An issue's own group within its repo: its first label, else its title's short `prefix:`, else
    None (themes() then looks at the repo's other issues)."""
    labels = sorted(lbl.get("name", "") for lbl in issue.get("labels") or [] if isinstance(lbl, dict) and lbl.get("name"))
    if labels:
        return f"label: {labels[0]}"
    head, sep, _ = (issue.get("title") or "").partition(":")
    head = head.strip().strip("[]()")
    return f"theme: {head}" if sep and head and len(head) <= 40 else None


# Title words too common to name a theme. Words under four letters are never one.
STOPWORDS = set("""
    about after again also always another because been before being cannot could does doesn done
    each even every from have instead into just last like make makes many more most much must never
    next once only other over same says should since some still such than that their them then
    there these they this those through under until upon very want when where which while will with
    without would your issue issues fails failed failing error wrong work works runs
""".split())


def themes(issues):
    """{number: theme} for one repo's issues. One with neither a label nor a `prefix:` falls back to a
    `#NNNN` it shares with another such issue (a reference in its title or body, or its own number
    referenced by another), then to a title word it shares with another, then to `theme: other`."""
    out = {it["number"]: theme(it) for it in issues}
    rest = [it for it in issues if out[it["number"]] is None]
    refs = {}
    for it in rest:
        found = {int(n) for n in re.findall(r"#(\d+)\b", f"{it.get('title') or ''}\n{it.get('body') or ''}")}
        refs[it["number"]] = found | {it["number"]}
    shared = Counter(n for ns in refs.values() for n in ns)
    words = {it["number"]: {w for w in re.findall(r"[a-z][a-z0-9-]{3,}", (it.get("title") or "").lower()) if w not in STOPWORDS}
             for it in rest}
    for it in rest:
        best = sorted((n for n in refs[it["number"]] if shared[n] > 1), key=lambda n: (-shared[n], n))
        if best:
            out[it["number"]] = f"theme: #{best[0]}"
    left = [it for it in rest if out[it["number"]] is None]
    common = Counter(w for it in left for w in words[it["number"]])
    for it in left:
        best = sorted((w for w in words[it["number"]] if common[w] > 1), key=lambda w: (-common[w], w))
        out[it["number"]] = f"theme: {best[0]}" if best else "theme: other"
    return out


def my_reviews(repo, number, login, since, until):
    raw = gh("api", f"repos/{repo}/pulls/{number}/reviews", "--paginate")
    return [
        r["state"].lower().replace("_", " ")
        for r in json.loads(raw or "[]")
        if (r.get("user") or {}).get("login") == login and r.get("submitted_at")
        and since <= parse_time(r["submitted_at"]) < until
    ]


def main():
    ap = argparse.ArgumentParser()
    window.add_day_argument(ap)
    desk_repos.add_include_argument(ap)
    ap.add_argument("--include-others", action="append", default=[], metavar="SLUG",
                    help="count everyone's merged PRs in a repo whose §3 read-others is `ask`, after the user agreed")
    args = ap.parse_args()
    repos, _current = desk_repos.load_all(args.include)
    skipped = set()
    start, end = window.resolve(args.day, since=args.since, since_for=args.since_for)
    since, until = start.astimezone(timezone.utc), end.astimezone(timezone.utc)
    login = (gh("api", "user", "-q", ".login") or "").strip()
    day = (start.astimezone(timezone.utc)).strftime("%Y-%m-%d")  # search is date-granular; filter below

    def within(ts):
        return bool(ts) and since <= parse_time(ts) < until

    def scope(repo):
        """Scope of an owner/repo, or None when that repo's own config does not allow reading it."""
        sc, cfg = desk_repos.scope_for_repo_name(repo, repos)
        ok, note = desk_repos.allowed(cfg, "read-own-work")
        if not ok:
            skipped.add(note)
            return None
        return sc

    def describe(pr):
        repo = pr["repository_url"].split("repos/")[1]
        sc = scope(repo)
        if sc is None:
            return None
        merged_at = (pr.get("pull_request") or {}).get("merged_at")
        events = []
        if within(pr["created_at"]):
            events.append("opened")
        if within(merged_at):
            events.append("merged")
            events.append(first_release(repo, pr["number"], merged_at, desk_repos.scope_for_repo_name(repo, repos)[1]))
        elif pr["state"] == "closed" and within(pr.get("closed_at")):
            events.append("closed unmerged")
        elif pr["state"] == "open":
            pushed = my_commits_in_window(repo, pr["number"], login, since, until)
            if pushed:
                events.append(f"{pushed} commit{'s' if pushed > 1 else ''} pushed")
            if events:
                events.append(pr_state(repo, pr["number"], desk_repos.scope_for_repo_name(repo, repos)[1], login))
        if not events:
            return None  # touched only by bots, CI, title edits or branch syncs
        return sc, f"- {repo}#{pr['number']} {pr['title']} — {'; '.join(events)}"

    caps = []
    mine, found, capped = search_all(f"is:pr author:{login} updated:>={day}")
    if capped:
        caps.append(f"your PRs{cap_note(len(mine), found, capped)}")
    with ThreadPoolExecutor(max_workers=8) as pool:
        rows = [r for r in pool.map(describe, mine) if r]

    reviewed, found, capped = search_all(f"is:pr reviewed-by:{login} -author:{login} updated:>={day}", required=False)
    reviews_skipped = capped if reviewed is None else None
    if reviewed is None:
        reviewed = []
    elif capped:
        caps.append(f"PRs you reviewed{cap_note(len(reviewed), found, capped)}")

    def describe_review(pr):
        repo = pr["repository_url"].split("repos/")[1]
        sc = scope(repo)
        if sc is None:
            return None
        states = my_reviews(repo, pr["number"], login, since, until)
        if not states:
            return None
        author = (pr.get("user") or {}).get("login", "?")
        label = "" if sc == "this" else f" [{desk_repos.SCOPE_LABELS[sc]}]"
        return f"- {repo}#{pr['number']} {pr['title']} (by {author}) — you: {', '.join(states)}{label}"

    with ThreadPoolExecutor(max_workers=8) as pool:
        reviews = [r for r in pool.map(describe_review, reviewed) if r]

    side = [s.strip() for s in os.environ.get("DESK_CHECKOUT_SIDE_REPOS", "").split(",") if s.strip()]
    names = {n.lower(): n for n in side + [r.gh_repo for r in repos if r.gh_repo]}.values()

    def describe_merged(repo):
        sc = scope(repo)
        if sc is None:
            return None
        # read-others has its own consent, never --include's; a repo with no desk config has no row.
        everyone, note = desk_repos.allowed(desk_repos.scope_for_repo_name(repo, repos)[1], "read-others",
                                            include=args.include_others, flag="--include-others", unconfigured=False)
        if note:
            skipped.add(note)
        counts = merged_counts(repo, login, since, until, day, everyone)
        label = "" if sc == "this" else f" [{desk_repos.SCOPE_LABELS[sc]}]"
        if isinstance(counts, str):
            return sc, f"- {repo}: skipped, not counted ({counts}){label}"
        mine, total, capped = counts
        rest = f"{total} all" if total is not None else f"all not counted ({note or 'no desk config'})"
        return sc, f"- {repo}: {mine} mine / {rest}{capped}{label}"

    # Issues: yours that moved, others' you commented on, and others' closed in a repo read (kept
    # only where you closed them). Each search pages to the cap and says when it was cut short.
    issue_rows = {}
    for what, query in [("your issues", f"is:issue author:{login} updated:>={day}"),
                        ("issues you commented on", f"is:issue commenter:{login} -author:{login} updated:>={day}")] + [
            (f"issues closed in {r}", f"is:issue repo:{r} -author:{login} closed:>={day}") for r in sorted(names, key=str.lower) if scope(r) is not None]:
        found_items, found, capped = search_all(query, required=False)
        if found_items is None:
            caps.append(f"{what}: skipped, not read ({capped})")
            continue
        if capped:
            caps.append(f"{what}{cap_note(len(found_items), found, capped)}")
        for it in found_items:
            if "pull_request" in it:
                continue  # `is:issue` returns none, but a PR is never listed as an issue
            issue_rows.setdefault(it["repository_url"].split("repos/")[1].lower() + f"#{it['number']}", it)

    def hm(ts):
        t = parse_time(ts).astimezone()
        return t.strftime("%H:%M") if within(ts) else t.strftime("%-d %b %H:%M")

    def describe_issue(it):
        repo = it["repository_url"].split("repos/")[1]
        sc = scope(repo)
        if sc is None:
            return None
        mine_ = (it.get("user") or {}).get("login") == login
        events = []
        if mine_ and within(it.get("created_at")):
            events.append("opened")
        if it.get("state") == "closed" and within(it.get("closed_at")):
            by = closer(repo, it["number"])
            if by == login:
                events.append("closed")
            elif mine_:
                events.append(f"closed by {by or 'someone else'}")
        if it.get("comments"):
            n = my_comments(repo, it["number"], login, since, until)
            if n:
                events.append(f"commented{f' ×{n}' if n > 1 else ''}")
        if not any(not e.startswith("closed by") for e in events):
            return None  # nothing you did in the window
        when = f"closed {hm(it['closed_at'])}" if it.get("state") == "closed" and it.get("closed_at") else f"created {hm(it['created_at'])}"
        line = f"- #{it['number']} {it['title']} [{it.get('state', '?')}, {when}] — you: {', '.join(events)}"
        return sc, repo, it, it["number"], line

    with ThreadPoolExecutor(max_workers=8) as pool:
        issues = [r for r in pool.map(describe_issue, issue_rows.values()) if r]
    themed = {}
    for repo in {r[1] for r in issues}:
        themed.update({(repo, n): th for n, th in themes([r[2] for r in issues if r[1] == repo]).items()})
    issues = [(sc, repo, themed[(repo, n)], n, line) for sc, repo, _, n, line in issues]

    # Tickets raised, for a repo whose §4 Tracker is none: its GitHub issues are its tickets, so they are
    # counted as the Jira collector counts a project's (the figure a post gives, never an estimate).
    def raised_issues(cfg):
        if scope(cfg.gh_repo) is None:
            return None
        iso = "%Y-%m-%dT%H:%M:%S+00:00"
        query = f"is:issue repo:{cfg.gh_repo} author:{login} created:{since:{iso}}..{until:{iso}}"
        found_items, found, capped = search_all(query, required=False)
        if found_items is None:
            return f"- {cfg.gh_repo}: not counted ({capped}); query: {query}"
        rows_ = [it for it in found_items if "pull_request" not in it and within(it.get("created_at"))]
        closed = sum(1 for it in rows_ if it.get("state") == "closed")
        return (f"- {cfg.gh_repo}: Raised in the window: {len(rows_)} GitHub issues ({closed} already closed)"
                f"{cap_note(len(found_items), found, capped)}; query: {query}")

    trackerless = sorted((r for r in repos if r.scope in ("this", "side") and r.config_path and r.tracker == "none" and r.gh_repo),
                         key=lambda r: (desk_repos.SCOPE_ORDER[r.scope], r.gh_repo.lower()))
    raised = [line for line in map(raised_issues, trackerless) if line]

    with ThreadPoolExecutor(max_workers=8) as pool:
        merged = sorted((r for r in pool.map(describe_merged, sorted(names, key=str.lower)) if r), key=lambda r: desk_repos.SCOPE_ORDER[r[0]])

    print(f"# GitHub activity for {login}, {window.label(start, end)}\n")
    for group in sorted(desk_repos.SCOPE_ORDER, key=desk_repos.SCOPE_ORDER.get):
        items = [line for g, line in rows if g == group]
        if items:
            print(f"## {desk_repos.SCOPE_LABELS[group]} PRs ({len(items)})")
            print("\n".join(items) + "\n")
    if not rows:
        print("No PRs of yours moved in the window.\n")
    for group in sorted(desk_repos.SCOPE_ORDER, key=desk_repos.SCOPE_ORDER.get):
        items = [r for r in issues if r[0] == group]
        if not items:
            continue
        print(f"## {desk_repos.SCOPE_LABELS[group]} issues ({len(items)})")
        for repo in sorted({r[1] for r in items}, key=str.lower):
            in_repo = [r for r in items if r[1] == repo]
            print(f"### {repo} ({len(in_repo)})")
            for th in sorted({r[2] for r in in_repo}, key=lambda x: (x == "theme: other", x)):
                rows_ = sorted((r for r in in_repo if r[2] == th), key=lambda r: r[3])
                print(f"#### {th} ({len(rows_)})")
                print("\n".join(r[4] for r in rows_))
        print()
    if not issues:
        print("No issues you opened, closed or commented on in the window.\n")
    print(f"## Reviews you gave ({len(reviews)})")
    print(f"skipped, not read ({reviews_skipped})" if reviews_skipped else "\n".join(reviews) if reviews else "none")
    print("\n## Merged PRs in the window, by author (yours / everyone's)")
    print("\n".join(line for _, line in merged) if merged else "none")
    if raised:
        print("\n## Tickets raised in the window, as GitHub issues (§4 Tracker none)")
        print("\n".join(raised))
    if caps:
        print("\n## Searches cut short")
        print("\n".join(f"- {c}" for c in caps))
    if skipped:
        print("\n## Skipped by permission")
        print("\n".join(f"- {n}" for n in sorted(skipped)))


if __name__ == "__main__":
    sys.exit(main())
