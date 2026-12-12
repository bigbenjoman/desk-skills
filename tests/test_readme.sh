#!/usr/bin/env bash
# suite: readme (README.md stays an accurate, short guide to desk)
# layer: L2
# DS-168. Runs against the real skills/, install.sh, bin/desk-jira and README.md, never a copy:
#   - every skills/<name>/ has a README table row with a description and a way to start it
#   - every command install.sh puts in ~/.local/bin has a README entry
#   - every relative link and #anchor in README.md, and in the docs/ pages it links to, resolves
#   - every desk-jira subcommand the README shows is in `desk-jira --help`
#   - README.md is 400 lines or fewer
# Scratch HOME only; nothing reads or writes your config.
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/test-readme.XXXXXX")"; trap 'rm -rf "$T"' EXIT
export HOME="$T/home"; mkdir -p "$HOME"
README="${README_FILE:-$SRC/README.md}"
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; [ -n "${out:-}" ] && echo "     $out"; fi; }

# AC3, AC4: a skill table row is "| `name` | description | start |", all three cells filled.
out=""
for d in "$SRC"/skills/*/; do
  n=$(basename "$d")
  row=$(grep -E "^\| \`$n\` \|" "$README" | head -1)
  cells=$(printf '%s' "$row" | awk -F'|' '{ ok=0; if (NF>=5 && $3 ~ /[^ ]/ && $4 ~ /[^ ]/) ok=1; print ok }')
  [ "$cells" = 1 ] || out="$out $n"
done
check "every skill has a README table row with a description and how to start it" '[ -z "$out" ]'
[ -z "$out" ] || echo "     missing or incomplete in the README skill table:$out"

# AC5: every command install.sh writes into ~/.local/bin.
cmds=$(grep -oE 'HOME/\.local/bin/[a-z][a-z-]*' "$SRC/install.sh" | sed 's|.*/||' | grep -v -- '-runner$' | sort -u)
cmds="$cmds $(grep -E '^[[:space:]]*for LV in ' "$SRC/install.sh" | sed 's/.*for LV in //; s/; do.*//')"
out=""
for c in $cmds; do
  grep -qF "\`$c\`" "$README" || grep -qE "(^|[^a-z-])$c([^a-z-]|$)" "$README" || out="$out $c"
done
check "every command install.sh puts in ~/.local/bin is in the README" '[ -z "$out" ] && [ -n "$cmds" ]'
[ -z "$out" ] || echo "     not in the README:$out"

# AC6: relative links and anchors, in the README and in the docs/ pages it links to (one hop).
out=$(python3 -I - "$README" "$SRC" <<'PY'
import os, re, sys
readme, src = sys.argv[1], sys.argv[2]
LINK = re.compile(r'(?<!!)\[[^\]]*\]\(([^)\s]+)\)|<a href="([^"]+)"|<img src="([^"]+)"')

def slug(h):
    h = re.sub(r'<[^>]+>', '', h).strip().lower()
    h = re.sub(r'[`*_]', '', h)
    h = re.sub(r'[^\w\- ]', '', h, flags=re.U)
    return h.replace(' ', '-')

def anchors(path):
    out, seen, fence = set(), {}, False
    for line in open(path, encoding='utf-8'):
        if line.startswith('```'): fence = not fence
        m = None if fence else re.match(r'#{1,6}\s+(.*)', line)
        if m:
            s = slug(m.group(1)); n = seen.get(s, 0); seen[s] = n + 1
            out.add(s if n == 0 else f'{s}-{n}')
    return out

def check(path, bad, queue):
    text = open(path, encoding='utf-8').read()
    text = re.sub(r'```.*?```', '', text, flags=re.S)
    for m in LINK.finditer(text):
        link = next(g for g in m.groups() if g)
        if re.match(r'(https?:|mailto:)', link): continue
        target, _, frag = link.partition('#')
        dest = path if not target else os.path.normpath(os.path.join(os.path.dirname(path), target))
        if not os.path.exists(dest):
            bad.append(f'{os.path.relpath(path, src)}: {link} (no such file)'); continue
        if frag and dest.endswith('.md') and frag not in anchors(dest):
            bad.append(f'{os.path.relpath(path, src)}: {link} (no such heading)')
        if target.endswith('.md') and dest not in queue and os.path.commonpath([dest, os.path.join(src, 'docs')]) == os.path.join(src, 'docs'):
            queue.append(dest)

bad, queue = [], []
check(readme, bad, queue)
for page in list(queue): check(page, bad, [page] + queue)
print('; '.join(sorted(set(bad))))
PY
) || out="the link checker crashed: $out"
check "every relative link and #anchor in the README and the docs pages it links to resolves" '[ -z "$out" ]'
[ -z "$out" ] || echo "     broken: $out"

# AC7: desk-jira subcommands the README shows are in `desk-jira --help`.
help=$("$SRC/bin/desk-jira" --help 2>&1)
subs=$(grep -oE 'desk-jira [a-z][a-z0-9-]*' "$README" | awk '{print $2}' | sort -u)
out=""
for s in $subs; do
  printf '%s\n' "$help" | grep -qE "^  $s( |$)" || out="$out $s"
done
check "every desk-jira subcommand in the README is in desk-jira --help" '[ -z "$out" ] && [ -n "$subs" ] && [ -n "$help" ]'
[ -z "$out" ] || echo "     not in desk-jira --help:$out"

# AC9: length.
lines=$(wc -l < "$README" | tr -d ' ')
out="$lines lines"
check "README is 400 lines or fewer" '[ "$lines" -le 400 ]'

echo "readme: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
