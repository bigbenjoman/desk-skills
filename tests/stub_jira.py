import base64, errno, json, os, re, sys, time
from urllib.parse import urlparse, parse_qs
DELAY = float(sys.argv[3]) if len(sys.argv) > 3 and sys.argv[3] else 0
# Optional fixture file (argv[4]): {"issues": {KEY: {...fields...}}, "children": {KEY: [KEY, ...]},
# "page_size": n, "link_readback": "normal"|"drop", "remotelinks": {KEY: [...]}, "remotelink_fail": [KEY],
# "page_fault": {KEY: "repeat"|"missing"|"endless"}, "edit_drop": [field], "fields": [field list GET /field
# answers], "unlink_readback": "normal"|"keep", "projects": {KEY: id}, "create_seq": n,
# "changelogs": {KEY: [history]} (with it, GET changelog and comment answer), "create_fail": [summary],"create_drop": {summary: [field]} (fields a create leaves empty: [] for a list, else null), "search": [KEY] (what any search but `parent =` or `key in (...)` returns; `key in` answers its own keys),
# "createmeta": {type: {field id: createmeta field}} (GET createmeta answers for those types), "stamp_created": true (each create
# gets a `created` time, and a `created >=` search returns every issue with one)}. Issue links posted are kept in memory, on both
# issues, the way Jira shows them: the other side, from each issue's point of view. A DELETE of a
# link id removes it from both.
FIX = {"issues": {}, "children": {}}
if len(sys.argv) > 4:
    with open(sys.argv[4]) as f:
        FIX = json.load(f)
from http.server import BaseHTTPRequestHandler, HTTPServer
GOOD = "Basic " + base64.b64encode(b"me@example.com:good-token").decode()
LOG = sys.argv[2]
LINK_TYPES = [{"id": "10000", "name": "Blocks", "inward": "is blocked by", "outward": "blocks"},
              {"id": "10001", "name": "Cloners", "inward": "is cloned by", "outward": "clones"},
              {"id": "10002", "name": "Duplicate", "inward": "is duplicated by", "outward": "duplicates"},
              {"id": "10003", "name": "Relates", "inward": "relates to", "outward": "relates to"}]
NEXT_ID = [10000]

def issue(key):
    i = FIX["issues"].get(key)
    if i is None:
        return None
    f = dict(i)
    f.setdefault("summary", key)
    f.setdefault("status", {"name": "To Do", "statusCategory": {"key": "new"}})
    f.setdefault("issuetype", {"name": "Task", "subtask": False, "hierarchyLevel": 0})
    f.setdefault("issuelinks", [])
    return {"key": key, "fields": f, "names": i.get("_names", {})}

def brief(key):
    i = issue(key)
    return {"key": key, "fields": {k: i["fields"][k] for k in ("summary", "status", "issuetype")}} if i else {"key": key}

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def handle_any(self):
        n = int(self.headers.get("Content-Length") or 0)
        data = self.rfile.read(n).decode("utf-8", "replace") if n else ""
        authed = self.headers.get("Authorization") == GOOD
        with open(LOG, "a") as f:
            f.write(json.dumps({"path": self.path, "method": self.command, "authed": authed, "body": data}) + "\n")
        path = urlparse(self.path).path
        if path.startswith("/rest/api/3/myself"):
            time.sleep(DELAY)
            return self._send(200, {"accountId": "abc", "displayName": "Me", "emailAddress": "me@example.com"}) if authed else self._send(401, {"errorMessages": ["unauthorized"]})
        if path == "/rest/api/3/field" and self.command == "GET":
            return self._send(200, FIX.get("fields", []))
        m = re.match(r"/rest/api/3/project/([A-Z][A-Z0-9]*)$", path)
        if m and self.command == "GET":
            pid = FIX.get("projects", {}).get(m.group(1))
            return self._send(200, {"id": pid, "key": m.group(1)}) if pid else self._send(404, {"errorMessages": ["No project could be found with key '%s'." % m.group(1)]})
        if path.startswith("/rest/api/3/search/jql"):
            if not authed:
                return self._send(200, {"issues": []})  # Jira's anonymous behaviour
            body = json.loads(data or "{}")
            m = re.match(r"\s*parent\s*=\s*([A-Z][A-Z0-9]*-[0-9]+)", body.get("jql", ""))
            if m:
                kids = FIX["children"].get(m.group(1), [])
                size = FIX.get("page_size") or body.get("maxResults") or 50
                start = int(body.get("nextPageToken") or 0)
                page = [issue(k) for k in kids[start:start + size] if issue(k)]
                res = {"issues": page, "isLast": start + size >= len(kids)}
                if not res["isLast"]:
                    res["nextPageToken"] = str(start + size)
                # Paging faults: the first token again, no token before the last page, or never last.
                fault = FIX.get("page_fault", {}).get(m.group(1))
                if fault == "repeat" and start > 0:
                    res = {"issues": page, "isLast": False, "nextPageToken": str(size)}
                elif fault == "missing" and not res["isLast"]:
                    del res["nextPageToken"]
                elif fault == "endless":
                    res = {"issues": [], "isLast": False, "nextPageToken": str(start + 1)}
                return self._send(200, res)
            m = re.match(r"\s*key\s+in\s*\(([^)]*)\)", body.get("jql", ""), re.I)
            if m:
                keys = [k.strip() for k in m.group(1).split(",") if k.strip()]
                return self._send(200, {"issues": [issue(k) for k in keys if issue(k)], "isLast": True})
            if FIX.get("stamp_created") and re.search(r"\bcreated\s*>=", body.get("jql", "")):
                return self._send(200, {"issues": [issue(k) for k, i in FIX["issues"].items() if i.get("created")], "isLast": True})
            if "search" in FIX:
                return self._send(200, {"issues": [issue(k) for k in FIX["search"] if issue(k)], "isLast": True})
            return self._send(200, {"issues": [{"key": "KAN-1", "fields": {"summary": "s", "status": {"name": "To Do"}, "priority": {"name": "High"}}}]})
        if path == "/rest/api/2/issue/createmeta" and self.command == "GET" and "createmeta" in FIX:
            q = parse_qs(urlparse(self.path).query)
            want = [t.lower() for t in q.get("issuetypeNames", [])]
            types = [{"name": n, "fields": f} for n, f in FIX["createmeta"].items() if not want or n.lower() in want]
            return self._send(200, {"projects": [{"key": q.get("projectKeys", [""])[0], "issuetypes": types}]})
        m = re.match(r"/rest/api/[23]/issue/([A-Z][A-Z0-9]*-[0-9]+)/remotelink$", path)
        if m and self.command == "GET":
            if not authed or m.group(1) in FIX.get("remotelink_fail", []):
                return self._send(500, {"errorMessages": ["remote links unavailable"]})
            return self._send(200, FIX.get("remotelinks", {}).get(m.group(1), []))
        m = re.match(r"/rest/api/3/issue/([A-Z][A-Z0-9]*-[0-9]+)/(changelog|comment)$", path)
        if m and self.command == "GET" and "changelogs" in FIX:
            return self._send(200, {"values": FIX["changelogs"].get(m.group(1), []), "isLast": True, "comments": []})
        m = re.match(r"/rest/api/[23]/issue/([A-Z][A-Z0-9]*-[0-9]+)/assignee$", path)
        if m and self.command == "PUT":
            # Kept so a read-back sees it, unless the key is in "assign_drop" (an assignment that does
            # not stick); only the stub's own account resolves to a display name.
            if m.group(1) not in FIX.get("assign_drop", []):
                a = json.loads(data or "{}").get("accountId")
                FIX["issues"].setdefault(m.group(1), {})["assignee"] = {"accountId": a, "displayName": "Me" if a == "abc" else a} if a else None
            return self._send(204, {})
        m = re.match(r"/rest/api/[23]/issue/([A-Z][A-Z0-9]*-[0-9]+)$", path)
        if m and self.command == "GET":
            if not authed:
                return self._send(404, {"errorMessages": ["nope"]})
            i = issue(m.group(1))
            if i and "renderedFields" in parse_qs(urlparse(self.path).query).get("expand", [""])[0]:
                # Jira's wiki renderer, as far as a read-back counts it: -text- is strikethrough.
                d = i["fields"].get("description") or ""
                i["renderedFields"] = {"description": "<p>" + re.sub(r"(?<![\w\\-])-(\S[^-\n]*?\S|\S)-(?![\w-])", r"<del>\1</del>", d) + "</p>"}
            return self._send(200, i) if i else self._send(404, {"errorMessages": ["Issue does not exist"]})
        if m and self.command == "PUT":
            # Kept so a read-back sees it, except fields named in "edit_drop", which a project ignores.
            fields = json.loads(data or "{}").get("fields", {})
            i = FIX["issues"].setdefault(m.group(1), {})
            i.update({k: v for k, v in fields.items() if k not in FIX.get("edit_drop", [])})
            return self._send(204, {})
        if path in ("/rest/api/3/issueLinkType", "/rest/api/2/issueLinkType") and self.command == "GET":
            return self._send(200, {"issueLinkTypes": LINK_TYPES})
        if path in ("/rest/api/3/issueLink", "/rest/api/2/issueLink") and self.command == "POST":
            body = json.loads(data or "{}")
            inward, outward = body["inwardIssue"]["key"], body["outwardIssue"]["key"]
            t = next((t for t in LINK_TYPES if t["name"] == body["type"]["name"]), None)
            if t is None:
                return self._send(404, {"errorMessages": ["No issue link type with name '%s' found." % body["type"]["name"]]})
            # "inward blocks outward": outward shows "is blocked by inward" (an inwardIssue entry),
            # inward shows "blocks outward" (an outwardIssue entry).
            if FIX.get("link_readback") != "drop":
                NEXT_ID[0] += 1
                FIX["issues"].setdefault(outward, {}).setdefault("issuelinks", []).append(
                    {"id": str(NEXT_ID[0]), "type": t, "inwardIssue": brief(inward)})
                FIX["issues"].setdefault(inward, {}).setdefault("issuelinks", []).append(
                    {"id": str(NEXT_ID[0]), "type": t, "outwardIssue": brief(outward)})
            return self._send(201, {})
        m = re.match(r"/rest/api/[23]/issueLink/([0-9]+)$", path)
        if m and self.command == "DELETE":
            # Gone from both sides, unless "unlink_readback" is "keep" (a delete that did not stick).
            hit = False
            for i in FIX["issues"].values():
                before = i.get("issuelinks", [])
                kept = [l for l in before if l.get("id") != m.group(1)]
                hit = hit or len(kept) != len(before)
                if FIX.get("unlink_readback") != "keep":
                    i["issuelinks"] = kept
            return self._send(204, {}) if hit else self._send(404, {"errorMessages": ["No issue link with id '%s' exists." % m.group(1)]})
        if path == "/rest/api/2/issue" and self.command == "POST":
            # Kept so a read-back sees it; only the stub's own account resolves to a display name.
            # Every create is KAN-99, unless "create_seq" numbers them from that value up; a summary
            # in "create_fail" gets a 400.
            f = dict(json.loads(data or "{}").get("fields", {}))
            if f.get("summary") in FIX.get("create_fail", []):
                return self._send(400, {"errorMessages": [], "errors": {"summary": "rejected by the stub"}})
            for k in FIX.get("create_drop", {}).get(f.get("summary"), []):
                f[k] = [] if isinstance(f.get(k), list) else None
            a = f.get("assignee")
            f["assignee"] = dict(a, displayName="Me") if isinstance(a, dict) and a.get("accountId") == "abc" else a
            if FIX.get("stamp_created"):
                f["created"] = time.strftime("%Y-%m-%dT%H:%M:%S.000+0000", time.gmtime())
            key = "KAN-99"
            if "create_seq" in FIX:
                key = "KAN-%d" % FIX["create_seq"]
                FIX["create_seq"] += 1
            FIX.setdefault("issues", {})[key] = f
            return self._send(201, {"id": "1", "key": key})
        if "/comment" in self.path and self.command == "POST":
            return self._send(201, {"id": "10"})
        self._send(404, {"errorMessages": ["nope"]})
    do_GET = do_POST = do_PUT = do_DELETE = handle_any
# A taken port falls back to a free one. With STUB_READY set, the port it listens on is written
# there once it accepts connections, so a suite waits for the file rather than sleeping.
try:
    server = HTTPServer(("127.0.0.1", int(sys.argv[1])), H)
except OSError as e:
    if e.errno != errno.EADDRINUSE:
        raise
    server = HTTPServer(("127.0.0.1", 0), H)
if os.environ.get("STUB_READY"):
    with open(os.environ["STUB_READY"] + ".tmp", "w") as f:
        f.write(str(server.server_address[1]))
    os.replace(os.environ["STUB_READY"] + ".tmp", os.environ["STUB_READY"])
server.serve_forever()
