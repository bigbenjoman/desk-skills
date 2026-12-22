#!/usr/bin/env bash
# suite: syntax and shellcheck (every shell script and .mjs)
# layer: L2
# budget: 170 DS-1858 (140 CPU s at p90 over 52 CI runs, 2026-12-20 to 12-22)
# Every tracked desk script, one file at a time: `bash -n` on each shell script (by extension or
# shebang), `node --check` on each .mjs, and, when it is installed, `shellcheck -S warning` on each
# shell script. DESK_REQUIRE_SHELLCHECK=1 (CI, and an autopilot worker's run) makes a missing shellcheck a failure. Every suite's CPU
# budget line names a ticket and stays under the cap.
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"
SH="${BASH:-bash}"
PASS=0; FAIL=0
ok(){ PASS=$((PASS+1)); echo "ok   $1"; }
bad(){ FAIL=$((FAIL+1)); echo "FAIL $1"; }
cd "$SRC" || exit 1

shells=(); mjs=()
while IFS= read -r f; do
  case "$f" in
    *.mjs) mjs+=("$f") ;;
    *.sh) shells+=("$f") ;;
    *) head -n 1 "$f" | grep -qE '^#!.*[/ ](ba)?sh( |$)' && shells+=("$f") ;;
  esac
done < <(git ls-files)
[ "${#shells[@]}" -gt 0 ] && [ "${#mjs[@]}" -gt 0 ] || { bad "no scripts found by git ls-files"; exit 1; }

for f in "${shells[@]}"; do
  if out=$("$SH" -n "$f" 2>&1); then ok "bash -n $f"; else bad "bash -n $f: ${out%%$'\n'*}"; fi
done
for f in "${mjs[@]}"; do
  if out=$(node --check "$f" 2>&1); then ok "node --check $f"; else bad "node --check $f: ${out%%$'\n'*}"; fi
done

# A suite's `# budget: N <ticket>` line (`//` in .mjs, in its first ten lines; run.sh reads it with
# suite_env.sh's budget_of) names the ticket that answers for it and stays at or under BUDGET_CAP CPU
# seconds. The cap holds the pull-request figure: a `(main M)` after N, the budget of a main push or a
# local run, is uncapped but must be a whole number. budget_problem prints what is wrong with file
# $1's, or nothing. A budget line past the first ten lines is refused too: budget_of never reads it, so
# the suite would be held to the default budget instead of its own.
# shellcheck source=suite_env.sh
. "$S/suite_env.sh"
BUDGET_CAP=930 # 600 again once DS-1857 splits the five suites over it
budget_problem(){ local l n
  l=$(head -n 10 "$1" | grep -m 1 -E '^(#|//) budget:') || {
    l=$(grep -n -m 1 -E '^(#|//) budget:' "$1") && echo "its budget line is on line ${l%%:*}, past the first ten lines budget_of reads: ${l#*:}"
    return 0; }
  n=$(budget_of "$1" pr)
  if [ -z "$n" ]; then echo "its budget line has no whole number of CPU seconds: $l"
  elif printf '%s\n' "$l" | grep -qE '^(#|//) budget: [0-9]+ \(main' && [ -z "$(budget_main_of "$1")" ]; then
    echo "its budget line's main figure is no whole number of CPU seconds: $l"
  elif ! printf '%s\n' "$l" | grep -qE '(^|[^A-Za-z0-9])[A-Z][A-Z0-9]+-[0-9]+'; then echo "its budget line names no ticket key: $l"
  elif [ "$((10#$n))" -gt "$BUDGET_CAP" ]; then echo "its budget of $n CPU seconds is over the cap of $BUDGET_CAP"
  fi; }
# The check itself, on fixture suites, then on every tracked suite.
BT="$(mktemp -d "${TMPDIR:-/tmp}/desk-test.XXXXXX")"; trap 'rm -rf "$BT"' EXIT
printf '#!/usr/bin/env bash\n# budget: 200\n' > "$BT/test_nokey.sh"
printf '// suite: x\n// budget: 1000 DS-1 compare_pass\n' > "$BT/test_over.mjs"
printf '#!/usr/bin/env bash\n# budget: 400 DS-12 the stub server\n' > "$BT/test_fine.sh"
printf '#!/usr/bin/env bash\n# budget: lots DS-12\n' > "$BT/test_nonumber.sh"
case "$(budget_problem "$BT/test_nokey.sh")" in *"names no ticket key"*) ok "budget: a line with no ticket key is refused" ;; *) bad "budget: a line with no ticket key is not refused" ;; esac
case "$(budget_problem "$BT/test_over.mjs")" in *"over the cap of $BUDGET_CAP"*) ok "budget: a budget over the cap is refused" ;; *) bad "budget: a budget over the cap is not refused" ;; esac
case "$(budget_problem "$BT/test_nonumber.sh")" in *"no whole number"*) ok "budget: a line with no number is refused" ;; *) bad "budget: a line with no number is not refused" ;; esac
[ -z "$(budget_problem "$BT/test_fine.sh")" ] && ok "budget: a keyed line under the cap passes" || bad "budget: a keyed line under the cap is refused"
printf '#!/usr/bin/env bash\n# budget: 60 (main 1500) DS-942 the full replay\n' > "$BT/test_main.sh"
printf '#!/usr/bin/env bash\n# budget: 1000 (main 1500) DS-942\n' > "$BT/test_main_over.sh"
printf '#!/usr/bin/env bash\n# budget: 60 (main lots) DS-942\n' > "$BT/test_main_nonumber.sh"
for e in pull_request push ''; do
  [ -z "$(GITHUB_EVENT_NAME="$e" budget_problem "$BT/test_main.sh")" ] && ok "DS-942 AC1 budget ($e): a main figure over the cap passes, the cap holding the pull-request figure" || bad "DS-942 AC1 budget ($e): a main figure over the cap is refused"
done
case "$(budget_problem "$BT/test_main_over.sh")" in *"budget of 1000 CPU seconds is over the cap of $BUDGET_CAP"*) ok "DS-942 AC2 budget: a pull-request figure over the cap is refused beside a main one" ;; *) bad "DS-942 AC2 budget: a pull-request figure over the cap is not refused beside a main one" ;; esac
case "$(budget_problem "$BT/test_main_nonumber.sh")" in *"main figure is no whole number"*) ok "DS-942 budget: a main figure that is no number is refused" ;; *) bad "DS-942 budget: a main figure that is no number is not refused" ;; esac
printf '#!/usr/bin/env bash\n#\n#\n#\n#\n#\n#\n#\n#\n#\n# budget: 60 DS-942\n' > "$BT/test_late.sh"
case "$(budget_problem "$BT/test_late.sh")" in *"on line 11, past the first ten lines"*) ok "issue-1598 budget: a budget line past the first ten lines is refused" ;; *) bad "issue-1598 budget: a budget line past the first ten lines is not refused" ;; esac
printf '#!/usr/bin/env bash\n# suite: x\n' > "$BT/test_nobudget.sh"
[ -z "$(budget_problem "$BT/test_nobudget.sh")" ] && ok "issue-1598 budget: a suite with no budget line passes" || bad "issue-1598 budget: a suite with no budget line is refused"
for f in tests/test_*.sh tests/test_*.mjs; do
  [ -f "$f" ] || continue
  p=$(budget_problem "$f"); if [ -z "$p" ]; then ok "budget $f"; else bad "budget $f: $p"; fi
done

# Every suite declares exactly one test layer, L1, L2 or L3, in a `# layer:` line (`//` in .mjs) in its
# first ten lines: scope_sections.mjs --layers names each suite whose line is missing, doubled or unknown.
printf '#!/usr/bin/env bash\n# suite: x\n' > "$BT/test_nolayer.sh"
printf '// suite: x\n// layer: L1\n' > "$BT/test_layered.mjs"
out=$(node "$S/scope_sections.mjs" --layers "$BT/test_nolayer.sh" "$BT/test_layered.mjs" 2>&1); rc=$?
if [ "$rc" -eq 1 ] && grep -qF "$BT/test_nolayer.sh: declares no layer" <<< "$out" && ! grep -qF test_layered.mjs <<< "$out"; then
  ok "DS-985 AC2 layer: a suite with no layer line fails and is named"
else bad "DS-985 AC2 layer: a suite with no layer line is not refused by name (rc $rc): $out"; fi
if out=$(node "$S/scope_sections.mjs" --layers 2>&1); then ok "layer: every suite declares one"
else while IFS= read -r l; do bad "layer $l"; done <<< "$out"; fi

# Imports (tests/import_order.mjs): a named import of two or more names lists one name per line with a
# trailing comma, the names and the statements in code-point order. Each check fails on a made-up bad
# input and passes on a good one. The static stage (tests/static_checks.mjs) holds the real files to it.
IO="$S/import_order.mjs"
printf '%s\n' "import { a, b } from './a.mjs';" > "$BT/names_line.mjs"
printf '%s\n' "import {" "  b," "  a," "} from './a.mjs';" > "$BT/names_order.mjs"
printf '%s\n' "import {" "  a," "  b" "} from './a.mjs';" > "$BT/names_comma.mjs"
printf '%s\n' "import { x } from './b.mjs';" "import { y } from './a.mjs';" > "$BT/paths_order.mjs"
printf '%s\n' "import {" "  B as z," "  a," "} from '../a.mjs';" "import { y } from './a.mjs';" "import { readFileSync } from 'node:fs';" > "$BT/good.mjs"
printf '%s\n' "import { x } from './b.mjs';" "import './z.mjs';" "import { y } from './a.mjs';" > "$BT/side_effect.mjs"
out=$(node "$IO" "$BT/names_line.mjs" 2>&1); rc=$?
[ "$rc" -eq 1 ] && grep -qF "$BT/names_line.mjs:1: 2 names not one per line" <<< "$out" && ok "imports: two names on one line fail, naming the file and line" || bad "imports: two names on one line are not refused by file and line (rc $rc): $out"
out=$(node "$IO" "$BT/names_order.mjs" 2>&1); rc=$?
[ "$rc" -eq 1 ] && grep -qF "$BT/names_order.mjs:3: names out of order in the import from './a.mjs': a goes before b" <<< "$out" && ok "imports: names out of order fail" || bad "imports: names out of order are not refused (rc $rc): $out"
out=$(node "$IO" "$BT/names_comma.mjs" 2>&1); rc=$?
[ "$rc" -eq 1 ] && grep -qF "$BT/names_comma.mjs:3: no trailing comma" <<< "$out" && ok "imports: a last name with no trailing comma fails" || bad "imports: a last name with no trailing comma is not refused (rc $rc): $out"
out=$(node "$IO" "$BT/paths_order.mjs" 2>&1); rc=$?
[ "$rc" -eq 1 ] && grep -qF "$BT/paths_order.mjs:2: import from './a.mjs' comes after './b.mjs'" <<< "$out" && ok "imports: statements out of module-path order fail, naming the file and both paths" || bad "imports: statements out of module-path order are not refused (rc $rc): $out"
out=$(node "$IO" "$BT/good.mjs" "$BT/side_effect.mjs" 2>&1) && [ -z "$out" ] && ok "imports: names one per line and statements in order pass, and nothing is ordered across a side-effect import" || bad "imports: a well-ordered file is refused: $out"
printf '%s\n' "// head" "import { y, B as z } from './a.mjs';" "// for x" "import { x } from './a.mjs'" "" "import { a, b } from '../a.mjs';" "const k = 1;" > "$BT/fix.mjs"
printf '%s\n' "// head" "import {" "  a," "  b," "} from '../a.mjs';" "import {" "  B as z," "  y," "} from './a.mjs';" "// for x" "import { x } from './a.mjs'" "const k = 1;" > "$BT/fixed.mjs"
if node "$IO" --fix "$BT/fix.mjs" && diff "$BT/fixed.mjs" "$BT/fix.mjs" >/dev/null && node "$IO" "$BT/fix.mjs" >/dev/null; then ok "imports: --fix writes the shape the check holds a file to"
else bad "imports: --fix does not write the checked shape: $(diff "$BT/fixed.mjs" "$BT/fix.mjs")"; fi

# A suite makes its temp dir with a template under ${TMPDIR:-/tmp}. macOS's mktemp -d with no
# template ignores $TMPDIR and lands under /var/folders, outside the TMPDIR run.sh's stray guard scans,
# so a merge driver a suite leaks there is never found. bare_mktemp prints file:line for each bare use.
# A line that means to call it bare, such as run.sh's probe of whether a bare mktemp -d honours TMPDIR
# (a template would hide the answer), says so with a "# bare-mktemp: probe" comment and its reason.
bare_mktemp(){ grep -nHE -e 'mktemp -d[[:space:]]*($|[);&|])' "$@" | while IFS= read -r l; do
  f=${l%%:*}; r=${l#*:}; case "${r#*:}" in *'# bare-mktemp: probe'*) continue ;; esac
  echo "$f:${r%%:*}: mktemp -d with no template (use mktemp -d \"\${TMPDIR:-/tmp}/<name>.XXXXXX\")"; done; }
printf 'T="$(mktemp %s)"\n' -d > "$BT/bare.sh"
printf 'T="$(mktemp %s "${TMPDIR:-/tmp}/x.XXXXXX")"\n' -d > "$BT/templated.sh"
out=$(bare_mktemp "$BT/bare.sh")
if grep -qF "$BT/bare.sh:1: mktemp -d with no template" <<< "$out"; then ok "DS-1336 AC3 mktemp: a bare mktemp -d fails, naming the file and line"
else bad "DS-1336 AC3 mktemp: a bare mktemp -d is not refused by file and line: $out"; fi
[ -z "$(bare_mktemp "$BT/templated.sh")" ] && ok "DS-1336 mktemp: a mktemp -d with a template under TMPDIR passes" || bad "DS-1336 mktemp: a templated mktemp -d is refused"
printf 'T="$(mktemp %s)" # bare-mktemp: probe, the bare call is what is under test\n' -d > "$BT/marked.sh"
printf 'T="$(mktemp %s)" # bare-mktemp is fine here\n' -d > "$BT/near_marked.sh"
[ -z "$(bare_mktemp "$BT/marked.sh")" ] && ok "mktemp: a bare mktemp -d marked '# bare-mktemp: probe' passes" || bad "mktemp: a bare mktemp -d marked as a probe is refused"
out=$(bare_mktemp "$BT/bare.sh" "$BT/near_marked.sh")
if grep -qF "$BT/bare.sh:1: mktemp -d with no template" <<< "$out" && grep -qF "$BT/near_marked.sh:1: mktemp -d with no template" <<< "$out"; then ok "mktemp: an unmarked bare mktemp -d still fails, as does one whose comment is not the probe marker"
else bad "mktemp: an unmarked bare mktemp -d passes beside the marker: $out"; fi
if out=$(bare_mktemp "$S"/*.sh "$S"/*.mjs "$S"/lib/*.sh) && [ -z "$out" ]; then ok "DS-1336 AC2 mktemp: no suite makes a temp dir with a bare mktemp -d"
else while IFS= read -r l; do bad "mktemp $l"; done <<< "$out"; fi

if command -v shellcheck >/dev/null 2>&1; then
  for f in "${shells[@]}"; do
    if out=$(shellcheck -S warning -f gcc "$f" 2>&1); then ok "shellcheck $f"
    else while IFS= read -r l; do bad "shellcheck $l"; done <<< "$out"; fi
  done
elif [ "${DESK_REQUIRE_SHELLCHECK:-}" = 1 ]; then
  bad "shellcheck is not installed and DESK_REQUIRE_SHELLCHECK=1"
else
  echo "SKIP shellcheck: not installed (brew install shellcheck, or apt-get install shellcheck)"
fi

echo "lint: $PASS passed, $FAIL failed"; [ "$FAIL" -eq 0 ]
