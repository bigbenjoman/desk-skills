#!/usr/bin/env bash
# suite: worker-settings (shell-script toolchain)
# layer: L2
# worker-settings.mjs and a shell-script toolchain: `bash|sh <repo-relative .sh path>` is allowed exactly
# and probed with `<shell> --version`; any other shell item (flags, a command string, an absolute or
# parent path, another shell) is still refused. Scratch HOME and repo only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
set -u
S="$(cd "$(dirname "$0")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
T="$(mktemp -d "${TMPDIR:-/tmp}/test-worker-settings.XXXXXX")"; mkdir -p "$T/home" "$T/state"
trap 'rm -rf "$T"' EXIT
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; : > "$GIT_CONFIG_GLOBAL"
git config --global user.email t@example.com; git config --global user.name t
unset DESK_CONFIG DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_DEFAULT_BRANCH DESK_SKILLS_DIR
export DESK_HOME="$SRC/desk" DESK_AUTOPILOT_STATE="$T/state" DESK_STATE="$T/state" DESK_QUEUE="$T/queue.json"
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }

git init -q -b main "$T/repo"; git -C "$T/repo" commit -q --allow-empty -m init
# settings <Unit tests row> -> $out (stdout+stderr), $rc, and $T/ws.json
CFG="$T/config.md"
settings(){
  mkdir -p "$(dirname "$CFG")"
  cat > "$CFG" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |

## 4. Toolchain
| Field | Value |
|---|---|
| Tracker | \`none\` |
| Package manager | ${PMROW:-\`none\`} |
| Command prefix | \`none\` |
| Install | ${INSTROW:-\`none\`} |
| Unit tests | $1 |
${2:-}
${3:-}
EOF
  rm -f "$T/ws.json"
  out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" \
    --branch fix/fix-thing --out "$T/ws.json" 2>&1); rc=$?
}
# triage settings from the config settings() last wrote -> $T/ws.json
triage(){
  rm -f "$T/ws.json"
  printf '{"root":"%s","folders":["%s"],"envFiles":[]}' "$T/repo" "$T/state/triage" > "$T/policy.json"
  out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" triage --policy "$T/policy.json" --out "$T/ws.json" 2>&1); rc=$?
}
perm3(){ printf '\n## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| `jira-transition` | Transition tickets | `yes` | `%s` |\n' "$1"; }
allows(){ jq -e --arg r "$1" '.permissions.allow | index($r)' "$T/ws.json" >/dev/null 2>&1; }

settings '`bash tests/run.sh`'
check "bash <repo script>: settings written"              '[ $rc -eq 0 ] && [ -f "$T/ws.json" ]'
check "bash <repo script>: exact command allowed"         'allows "Bash(bash tests/run.sh:*)"'
check "bash <repo script>: probed with bash --version"    '[[ "$out" == *"TOOLCHAIN_PROBE: bash --version"* ]] && allows "Bash(bash --version)"'
check "bash <repo script>: no wholesale bash rule"        '! allows "Bash(bash:*)"'
check "desk-env machine write denied, reads allowed"      'allows "Bash(desk-env:*)" && jq -e ".permissions.deny | index(\"Bash(desk-env machine write:*)\")" "$T/ws.json" >/dev/null'
check "desk-env machine set denied"                       'jq -e ".permissions.deny | index(\"Bash(desk-env machine set:*)\") and index(\"Bash(node $B/desk-env-cli.mjs machine set:*)\")" "$T/ws.json" >/dev/null'
check "desk-env costs write denied"                      'jq -e ".permissions.deny | index(\"Bash(desk-env costs write:*)\") and index(\"Bash(node $B/desk-env-cli.mjs costs write:*)\")" "$T/ws.json" >/dev/null'
check "desk-env logins set denied"                        'jq -e ".permissions.deny | index(\"Bash(desk-env logins set:*)\") and index(\"Bash(node $B/desk-env-cli.mjs logins set:*)\")" "$T/ws.json" >/dev/null'
check "DS-618 AC10 desk-env logins default denied"        'jq -e ".permissions.deny | index(\"Bash(desk-env logins default:*)\") and index(\"Bash(node $B/desk-env-cli.mjs logins default:*)\")" "$T/ws.json" >/dev/null'
check "desk-env logins remove denied"                   'jq -e ".permissions.deny | index(\"Bash(desk-env logins remove:*)\") and index(\"Bash(node $B/desk-env-cli.mjs logins remove:*)\")" "$T/ws.json" >/dev/null'
check "DS-619 AC12 desk-env subscription set denied"     'jq -e ".permissions.deny | index(\"Bash(desk-env subscription set:*)\") and index(\"Bash(node $B/desk-env-cli.mjs subscription set:*)\")" "$T/ws.json" >/dev/null'
check "desk-design save, status, check and copies allowed, not write" 'allows "Bash(node $B/desk-design.mjs save:*)" && allows "Bash(node $B/desk-design.mjs check:*)" && allows "Bash(node $B/desk-design.mjs status:*)" && allows "Bash(node $B/desk-design.mjs copies:*)" && allows "Bash(node $B/desk-design.mjs unshadow:*)" && allows "Bash(node $B/desk-design.mjs shadow:*)" && ! allows "Bash(node $B/desk-design.mjs write:*)" && ! allows "Bash(node $B/desk-design.mjs:*)"'
check "DS-1133 fix-tries.mjs --verify allowed, and nothing else of it" 'allows "Bash(node $B/fix-tries.mjs --verify:*)" && ! allows "Bash(node $B/fix-tries.mjs:*)"'
check "DS-593 handoff.mjs write allowed bare, for this ticket only, outside the node .. deny" 'allows "Bash($B/handoff.mjs write fix-thing *)" && ! allows "Bash(node $B/handoff.mjs write fix-thing *)" && ! jq -e ".permissions.allow[] | select(test(\"handoff.mjs write (?!fix-thing )\"))" "$T/ws.json" >/dev/null && ! jq -e ".permissions.deny[] | select(startswith(\"Bash($B/handoff.mjs\") or . == \"Bash(*..*)\")" "$T/ws.json" >/dev/null'
check "DS-2124 competing-pr.mjs allowed bare and through node, for this ticket only" 'allows "Bash($B/competing-pr.mjs fix-thing)" && allows "Bash(node $B/competing-pr.mjs fix-thing)" && ! jq -e ".permissions.allow[] | select(test(\"competing-pr.mjs(?! fix-thing\\\\))\"))" "$T/ws.json" >/dev/null'
check "DS-705 desk-wait allowed bare and through node, at the installed bin" 'allows "Bash($B/desk-wait.mjs:*)" && allows "Bash(node $B/desk-wait.mjs:*)"'
check "desk-design render allowed under the browser lock only" 'allows "Bash($B/with-lock.sh browser node $B/desk-design.mjs render:*)" && ! allows "Bash(node $B/desk-design.mjs render:*)"'
check "DS-382 desk-design compare allowed under the browser lock only" 'allows "Bash($B/with-lock.sh browser node $B/desk-design.mjs compare:*)" && ! allows "Bash(node $B/desk-design.mjs compare:*)"'
check "DS-676 stitch-boards allowed under the browser lock only" 'allows "Bash($B/with-lock.sh browser node $B/stitch-boards.mjs:*)" && ! allows "Bash(node $B/stitch-boards.mjs:*)"'
check "DS-339 AC1 the worker's resume file in the state dir is writable" 'allows "Edit(/$T/state/resume/fix-thing.json)" && ! allows "Edit(/$T/state/resume/**)"'
check "its review results folder in the state dir is writable, and no other ticket's" 'allows "Edit(/$T/state/reviews/fix-thing/**)" && ! allows "Edit(/$T/state/reviews/**)"'
check "DS-1089 AC1 review-misses.mjs allowed with any arguments, bare and through node" \
  'allows "Bash(node $B/review-misses.mjs:*)" && allows "Bash($B/review-misses.mjs:*)"'
check "review-fingerprint.mjs allowed with any arguments, bare and through node" \
  'allows "Bash(node $B/review-fingerprint.mjs:*)" && allows "Bash($B/review-fingerprint.mjs:*)"'
check "DS-1089 AC2 the Unit tests item runs under the test lock with its arguments, in each spelling" \
  'allows "Bash($B/with-lock.sh test bash tests/run.sh:*)" && allows "Bash($B/with-lock.sh test -- bash tests/run.sh:*)" && allows "Bash($B/with-lock.sh test --cwd . -- bash tests/run.sh:*)" && allows "Bash($B/with-lock.sh test --cwd $T/repo -- bash tests/run.sh:*)"'
check "DS-1089 AC2 the test lock probe is allowed exactly, in each spelling" \
  'allows "Bash($B/with-lock.sh test true)" && allows "Bash($B/with-lock.sh test -- true)" && allows "Bash($B/with-lock.sh test --cwd . -- true)" && allows "Bash($B/with-lock.sh test --cwd . true)" && allows "Bash($B/with-lock.sh test --cwd $T/repo -- true)" && ! allows "Bash($B/with-lock.sh test true:*)"'
check "DS-1089 AC3 no rule runs any command under the test lock" \
  '! jq -e ".permissions.allow[] | select(test(\"with-lock\\\\.sh test( --cwd [^ ]+)?( --)?( \\\\*|:\\\\*|\\\\*)\\\\)$\"))" "$T/ws.json" >/dev/null'
check "desk-review verdict.mjs allowed by path, not node"  'allows "Bash(node $HOME/.agents/skills/desk-review/bin/verdict.mjs:*)" && allows "Bash(node ~/.agents/skills/desk-review/bin/verdict.mjs:*)" && ! allows "Bash(node:*)"'
check "desk-review review-range.mjs allowed by path"  'allows "Bash(node $HOME/.agents/skills/desk-review/bin/review-range.mjs:*)" && allows "Bash(node ~/.agents/skills/desk-review/bin/review-range.mjs:*)"'
# runs <command>: some allow rule would let the worker run it, read as Claude Code reads a rule
# (`:*` and `*` match any rest), so a wider rule than the exact one counts too.
runs(){ jq -e --arg c "$1" '[.permissions.allow[] | select(startswith("Bash(") and endswith(")")) | .[5:-1]
  | sub(":\\*$"; "*") | gsub("(?<x>[.+?^${}()|\\[\\]\\\\])"; "\\\(.x)") | gsub("\\*"; ".*")
  | . as $p | select($c | test("^" + $p + "$"))] | length > 0' "$T/ws.json" >/dev/null; }
check "DS-1420 AC2 a worker may run review-range.mjs from desk-review's bin, both spellings" \
  'runs "node $HOME/.agents/skills/desk-review/bin/review-range.mjs HEAD~3" && runs "node ~/.agents/skills/desk-review/bin/review-range.mjs HEAD~3"'
check "DS-1420 AC2 and is still refused other scripts in that bin and the skills folder" \
  '! runs "node $HOME/.agents/skills/desk-review/bin/other.mjs" && ! runs "node ~/.agents/skills/desk-review/bin/other.mjs" && ! runs "node $HOME/.agents/skills/desk-ticket/bin/review-range.mjs"'

PMROW='`pnpm`' settings '`bash tests/run.sh`' '| Storybook | `apps/web: pnpm build-storybook` |'
check "DS-382 AC3 a Storybook item in a package directory runs under the browser lock" \
  '[ $rc -eq 0 ] && allows "Bash($B/with-lock.sh browser --cwd apps/web -- pnpm build-storybook:*)" && allows "Bash($B/with-lock.sh browser --cwd $T/repo/apps/web -- pnpm build-storybook:*)" \
     && ! allows "Bash($B/with-lock.sh nolock --cwd apps/web -- pnpm build-storybook:*)" && [[ "$out" != *CONFIG_WARN* ]]'
PMROW='`pnpm`' settings '`bash tests/run.sh`' '| Storybook | `pnpm build-storybook` |'
check "DS-382 AC3 a root Storybook item is never bare"     '[ $rc -eq 0 ] && allows "Bash($B/with-lock.sh browser pnpm build-storybook:*)" && ! allows "Bash(pnpm build-storybook:*)"'

settings '`sh scripts/check.sh`'
check "sh <repo script>: allowed and probed"             '[ $rc -eq 0 ] && allows "Bash(sh scripts/check.sh:*)" && [[ "$out" == *"TOOLCHAIN_PROBE: sh --version"* ]]'

check "no Pre-push checks row: no pre-push rule"          '! allows "Bash(bash scripts/desk/pre-push.sh --head)"'
settings '`bash tests/run.sh`' '| Pre-push checks | `bash tests/run.sh` |
| PR-description checks | `node scripts/check-pr-body.mjs` |'
check "pre-push row: desk-pr may run the script on HEAD"  '[ $rc -eq 0 ] && allows "Bash(bash scripts/desk/pre-push.sh --head)"'
check "pre-push rule is exact, not a prefix"              '! allows "Bash(bash scripts/desk/pre-push.sh --head:*)" && ! allows "Bash(bash scripts/desk/pre-push.sh:*)"'
check "PR-description check: allowed with a body file"    'allows "Bash(node scripts/check-pr-body.mjs:*)"'
settings '`bash tests/run.sh`' '| Pre-push checks | `none` |'
check "pre-push none: no pre-push rule"                   '[ $rc -eq 0 ] && ! allows "Bash(bash scripts/desk/pre-push.sh --head)"'
# DS-1604: every with-lock.sh command the Stage 4 contract names before a push, read from its paragraph
# with the installed bin spelled as this test's and each placeholder filled from the rows below.
STAGE4="$SRC/skills/desk-autopilot/references/worker-contract-stage-4.md"
contract_cmds(){ awk '/^\*\*Before you push, run the pre-push checks/,/^$/' "$STAGE4" | tr '\n' ' ' \
  | grep -oE '`~/\.claude/desk/bin/with-lock\.sh [^`]*`' | tr -d '`' \
  | sed -e "s#^~/\.claude/desk/bin#$B#" -e 's#<DIR>#.#' -e 's#<typecheck CMD>#pnpm typecheck#' -e 's#<CMD> <FILES>#pnpm lint src/a.ts#'; }
all_run(){ local n=0 c; while IFS= read -r c; do [ -n "$c" ] || continue; runs "$c" || { out="refused: $c"; return 1; }; n=$((n+1)); done; [ "$n" -ge "$1" ]; }
PMROW='`pnpm`' settings '`bash tests/run.sh`' '| Pre-push checks | `pnpm format:check` |
| Typecheck | `pnpm typecheck` |' '| Lint | `pnpm lint` |'
check "DS-1604 AC1 the pre-push script runs under the tsc lock, exactly, and bare" \
  '[ $rc -eq 0 ] && allows "Bash($B/with-lock.sh tsc -- bash scripts/desk/pre-push.sh --head)" && allows "Bash($B/with-lock.sh tsc bash scripts/desk/pre-push.sh --head)" \
     && allows "Bash($B/with-lock.sh tsc --cwd . -- bash scripts/desk/pre-push.sh --head)" \
     && allows "Bash(bash scripts/desk/pre-push.sh --head)" && ! runs "$B/with-lock.sh tsc -- bash scripts/desk/pre-push.sh --head; true" && ! runs "$B/with-lock.sh tsc -- bash scripts/desk/other.sh"'
check "DS-1604 AC3 every command the Stage 4 contract runs before a push is allowed, with the row set" \
  'all_run 3 < <(contract_cmds)'
PMROW='`pnpm`' settings '`bash tests/run.sh`' '| Typecheck | `pnpm typecheck` |' '| Lint | `pnpm lint` |'
check "DS-1604 AC2 AC4 with the row blank, the contract's typecheck then lint run under the tsc lock" \
  '[ $rc -eq 0 ] && all_run 2 < <(contract_cmds | grep -v "scripts/desk/pre-push.sh")'
PMROW='`pnpm`' settings '`bash tests/run.sh`' '| Pre-push checks | `pnpm format:check` `web: pnpm typecheck` |' '| Lint | `pnpm lint` |'
check "DS-398 AC3 each pre-push item allowed exactly as written" \
  '[ $rc -eq 0 ] && allows "Bash(pnpm format:check:*)" && allows "Bash($B/with-lock.sh tsc --cwd web -- pnpm typecheck:*)" && ! allows "Bash(pnpm typecheck:*)"'
check "a pre-push item naming typecheck takes the tsc lock, as pre-push.sh runs it" \
  '! allows "Bash($B/with-lock.sh nolock --cwd web -- pnpm typecheck:*)" && allows "Bash($B/with-lock.sh nolock --cwd . -- pnpm format:check:*)"'
check "DS-855 AC3 a root Lint item runs under the tsc lock, never nolock or bare" \
  'allows "Bash($B/with-lock.sh tsc --cwd . -- pnpm lint:*)" && allows "Bash($B/with-lock.sh tsc pnpm lint:*)" && ! allows "Bash($B/with-lock.sh nolock --cwd . -- pnpm lint:*)" && ! allows "Bash(pnpm lint:*)" && ! allows "Bash(pnpm run lint:*)"'
PMROW='`pnpm`' settings '`bash tests/run.sh`' '| Pre-push checks | `pnpm lint --max-warnings 0` |' '| Lint | `pnpm lint` |'
check "DS-855 a root pre-push item extending a Lint item takes tsc and has no bare form" \
  '[ $rc -eq 0 ] && allows "Bash($B/with-lock.sh tsc pnpm lint --max-warnings 0:*)" && ! allows "Bash(pnpm lint --max-warnings 0:*)" && ! allows "Bash(pnpm lint:*)"'
PMROW='`pnpm`' settings '`bash tests/run.sh`' '| Lint | `web: pnpm lint` |'
check "DS-855 AC3 a Lint item in a directory runs under the tsc lock, never nolock" \
  '[ $rc -eq 0 ] && allows "Bash($B/with-lock.sh tsc --cwd web -- pnpm lint:*)" && ! allows "Bash($B/with-lock.sh nolock --cwd web -- pnpm lint:*)"'
PMROW='`pnpm`' settings '`bash tests/run.sh`' '| Pre-push checks | `web: pnpm typecheck:portal` |' '| Typecheck | `web: pnpm typecheck` |'
check "a filtered typecheck no row lists takes the tsc lock, never nolock" \
  '[ $rc -eq 0 ] && allows "Bash($B/with-lock.sh tsc --cwd web -- pnpm typecheck:portal:*)" && ! allows "Bash($B/with-lock.sh nolock --cwd web -- pnpm typecheck:portal:*)"'
PMROW='`pnpm`' settings '`bash tests/run.sh` `api: pnpm test`' '| Pre-push checks | `web: pnpm typecheck` `api: pnpm test` |' '| Typecheck | `web: pnpm typecheck` |'
check "DS-398 AC3 a pre-push item another row lists runs only under that row's lock" \
  '[ $rc -eq 0 ] && allows "Bash($B/with-lock.sh tsc --cwd web -- pnpm typecheck:*)" && allows "Bash($B/with-lock.sh test --cwd api -- pnpm test:*)" \
     && ! allows "Bash($B/with-lock.sh nolock --cwd web -- pnpm typecheck:*)" && ! allows "Bash($B/with-lock.sh nolock --cwd api -- pnpm test:*)"'
PMROW='`pnpm`' settings '`api: pnpm test`' '| Pre-push checks | `web: pnpm run typecheck` `./api: pnpm test` `api: pnpm test --run` `web: pnpm lint` |' '| Typecheck | `web: pnpm typecheck` |'
check "DS-398 AC3 a twin, a ./ directory or added arguments never unlock a locked row's command" \
  '[ $rc -eq 0 ] && ! grep -qE "with-lock.sh nolock --cwd [^ ]*(web -- pnpm (run )?typecheck|api -- pnpm (run )?test)" "$T/ws.json" \
     && allows "Bash($B/with-lock.sh test --cwd api -- pnpm test --run:*)" && allows "Bash($B/with-lock.sh nolock --cwd web -- pnpm lint:*)"'
PMROW='`pnpm`' settings '`api: pnpm vitest run`' '| Pre-push checks | `api: pnpm vitest` `web: pnpm tsc` |' '| Typecheck | `web: pnpm tsc --noEmit` |'
check "DS-398 AC3 a pre-push item a locked row's item extends takes that row's lock" \
  '[ $rc -eq 0 ] && ! grep -qE "with-lock.sh nolock --cwd [^ ]*(api -- pnpm (run )?vitest|web -- pnpm (run )?tsc)" "$T/ws.json" \
     && allows "Bash($B/with-lock.sh test --cwd api -- pnpm vitest:*)" && allows "Bash($B/with-lock.sh tsc --cwd web -- pnpm tsc:*)"'
PMROW='`pnpm`' settings '`web: pnpm vitest run`' '| Pre-push checks | `web: pnpm vitest` |' '| E2E tests | `web: pnpm vitest --browser` |'
check "DS-398 AC3 a pre-push item two rows with different locks extend gets no wrapped form" \
  '[ $rc -eq 0 ] && ! grep -qE "with-lock.sh [a-z]+ --cwd [^ ]*web (-- )?pnpm (run )?vitest:" "$T/ws.json" \
     && allows "Bash($B/with-lock.sh test --cwd web -- pnpm vitest run:*)" && allows "Bash($B/with-lock.sh browser --cwd web -- pnpm vitest --browser:*)"'

# A Related tests row that is one script is allowed bare and under the test lock; the compound it replaced is not.
settings '`bash tests/run.sh`' '| Related tests | `bash tests/related.sh` |'
check "DS-395 AC1 related.sh row: allowed bare and under the test lock" \
  '[ $rc -eq 0 ] && allows "Bash(bash tests/related.sh:*)" && allows "Bash($B/with-lock.sh test bash tests/related.sh:*)" && allows "Bash($B/with-lock.sh test --cwd . -- bash tests/related.sh:*)"'
check "DS-395 AC1 related.sh row: no CONFIG_WARN"           '[[ "$out" != *CONFIG_WARN* ]]'
settings '`bash tests/run.sh`' "| Related tests | \`bash -c 'bash tests/run.sh \$(node tests/scope_sections.mjs --json)'\` |"
check "DS-395 the compound row warns and is not allowed"   '[ $rc -eq 0 ] && [[ "$out" == *"CONFIG_WARN: §4 Related tests item \"bash -c"*"is a compound or env-prefixed shell command"* ]] && ! jq -e ".permissions.allow[] | select(test(\"scope_sections\"))" "$T/ws.json" >/dev/null'

# A Timezone tests item runs only under the test lock with exactly its own zone, never as a TZ= prefix.
PMROW='`pnpm`' settings '`pnpm jest`' '| Timezone tests | `UTC: pnpm jest` `America/New_York: apps/web: pnpm jest` |'
check "DS-1605 AC2 each zone item runs under the test lock with --tz, in each spelling" \
  '[ $rc -eq 0 ] && [[ "$out" != *CONFIG_WARN* ]] && runs "$B/with-lock.sh test --tz UTC pnpm jest src/a.test.ts" && runs "$B/with-lock.sh test --tz UTC --cwd . -- pnpm jest" \
     && runs "$B/with-lock.sh test --tz America/New_York --cwd apps/web -- pnpm jest --maxWorkers=2" && runs "$B/with-lock.sh test --tz America/New_York --cwd $T/repo/apps/web -- pnpm jest"'
check "DS-1605 AC2 a zone runs only its own item, and never as a prefix or bare" \
  '! runs "$B/with-lock.sh test --tz Europe/London pnpm jest" && ! runs "$B/with-lock.sh test --tz America/New_York pnpm jest" \
     && ! runs "TZ=America/New_York pnpm jest" && ! runs "$B/with-lock.sh test --tz UTC pnpm test" && ! jq -e ".permissions.allow[] | select(test(\"^Bash\\\\(TZ=\"))" "$T/ws.json" >/dev/null'
PMROW='`pnpm`' settings '`pnpm jest`' '| Timezone tests | `Mars/Olympus: pnpm jest` `UTC: TZ=UTC pnpm jest` |'
check "DS-1605 an unknown zone or an env-prefixed item warns and is not allowed" \
  '[ $rc -eq 0 ] && [[ "$out" == *"CONFIG_WARN: §4 Timezone tests item \"Mars/Olympus: pnpm jest\""* ]] && [[ "$out" == *"item \"UTC: TZ=UTC pnpm jest\" is a compound or env-prefixed"* ]] && ! jq -e ".permissions.allow[] | select(test(\"--tz\"))" "$T/ws.json" >/dev/null'

# A workspace no §4 item runs is tested through test-scope's `desk-env workspace-test <dir>` suite line,
# which reads the workspace at run time, so one the worker adds after spawn runs too: it is allowed under
# the test lock as any suite line runs, and no per-workspace rule is written at spawn.
mkdir -p "$T/repo/apps/portal"
printf 'packages:\n  - apps/*\n' > "$T/repo/pnpm-workspace.yaml"
printf '{"name":"portal","scripts":{"test":"vitest run"}}' > "$T/repo/apps/portal/package.json"
PMROW='`pnpm`' settings '`apps/web: pnpm test`'
check "DS-495 desk-env workspace-test is allowed under the test lock; no spawn-time workspace rule" \
  '[ $rc -eq 0 ] && allows "Bash($B/with-lock.sh test --cwd . -- desk-env workspace-test:*)" && allows "Bash($B/with-lock.sh test desk-env workspace-test:*)" \
     && allows "Bash($B/with-lock.sh test --cwd $T/repo -- desk-env workspace-test:*)" && ! grep -q "nolock[^\"]*workspace-test" "$T/ws.json" && ! grep -q "cwd apps/portal" "$T/ws.json"'
rm -rf "$T/repo/apps" "$T/repo/pnpm-workspace.yaml"

# git rm and git mv inside the worktree; -C and --work-tree, which would reach outside it, stay denied
denies(){ jq -e --arg r "$1" '.permissions.deny | index($r)' "$T/ws.json" >/dev/null 2>&1; }
settings '`bash tests/run.sh`'
check "git rm and git mv allowed"                         'allows "Bash(git rm:*)" && allows "Bash(git mv:*)"'
check "git --work-tree still denied, -C only for this worktree" 'denies "Bash(git --work-tree*)" && ! denies "Bash(git -C*)" && allows "Bash(git -C $T/repo status:*)"'
check "no Codegen row: no codegen rule, no warning"       '[ $rc -eq 0 ] && ! allows "Bash(pnpm prisma generate:*)" && [[ "$out" != *Codegen* ]]'
ws_none=$(jq -S .permissions "$T/ws.json")
settings '`bash tests/run.sh`' '| Codegen | `none` |'
check "Codegen none: settings unchanged"                  '[ "$(jq -S .permissions "$T/ws.json")" = "$ws_none" ]'

settings '`bash tests/run.sh`' '| Codegen | `pnpm prisma generate` `apps/api: uv run gen-client` |'
check "Codegen: root item allowed exactly"                '[ $rc -eq 0 ] && allows "Bash(pnpm prisma generate:*)" && ! allows "Bash(pnpm:*)"'
check "Codegen: probed with --version"                    '[[ "$out" == *"TOOLCHAIN_PROBE: pnpm --version"* ]]'
check "Codegen: directory item runs nolock"               'allows "Bash($SRC/desk/bin/with-lock.sh nolock --cwd apps/api -- uv run gen-client:*)"'
check "Codegen: no lock taken"                            '! jq -e ".permissions.allow[] | select(test(\"with-lock.sh (test|tsc) .*prisma generate\"))" "$T/ws.json" >/dev/null'
PMROW='`bun`' settings '`bash tests/run.sh`' '| Dev server | `bun run --filter studia-web dev` `apps/portal/apps/web: bun run dev` |'
check "DS-437 AC2 each Dev server item is allowed, the second app's in its directory with the port after it" \
  '[ $rc -eq 0 ] && allows "Bash(bun run --filter studia-web dev:*)" && allows "Bash($B/with-lock.sh nolock --cwd apps/portal/apps/web -- bun run dev:*)" \
     && ! allows "Bash(bun run dev:*)" && [[ "$out" != *CONFIG_WARN* ]]'
settings '`bash tests/run.sh`' '| Codegen | `rm -rf generated` |'
check "Codegen: rm refused"                               '[ $rc -eq 0 ] && [[ "$out" == *"Codegen item \"rm -rf generated\" starts with rm"* ]] && ! allows "Bash(rm -rf generated:*)"'

# `none` beside another item is a note in backticks: refused with desk-env's message, never run as a command
settings '`bash tests/run.sh`' '| Lint | `none` `./install.sh` |'
check "mixed none row: refused, no settings written"      '[ $rc -ne 0 ] && [[ "$out" == *"FAIL: desk: config §4 \"Lint\" mixes \`none\` with other items"* ]] && [ ! -f "$T/ws.json" ]'

# desk-jira reads, transitions among them, whatever §3 jira-transition says; the transition itself only under yes
JIRA_READS='get search comments whoami fields children transitions where meta md2wiki api lint'
reads_ok(){ local s; for s in $JIRA_READS; do allows "Bash(desk-jira $s:*)" || return 1; done; }
settings '`bash tests/run.sh`' '' "$(perm3 yes)"
check "jira-transition yes: reads allowed"                '[ $rc -eq 0 ] && reads_ok'
check "jira-transition yes: transition allowed"           'allows "Bash(desk-jira transition:*)" && ! denies "Bash(desk-jira transition *)"'
check "desk-jira link never allowed"                      '! allows "Bash(desk-jira link:*)" && denies "Bash(desk-jira link:*)"'
check "desk-jira unlink never allowed"                    '! allows "Bash(desk-jira unlink:*)" && denies "Bash(desk-jira unlink:*)"'
settings '`bash tests/run.sh`' '' "$(perm3 ask)"
check "jira-transition ask: reads allowed"                '[ $rc -eq 0 ] && reads_ok'
check "jira-transition ask: transition denied"            'denies "Bash(desk-jira transition *)" && denies "Bash(desk-jira transition)" && ! allows "Bash(desk-jira transition:*)"'
check "jira-transition ask: CONFIG_DENIED names it"       '[[ "$out" == *jira-transition* ]]'

for item in 'bash -c tests/run.sh' 'bash' 'bash /abs/run.sh' 'bash ../run.sh' 'bash tests/../../x.sh' 'zsh tests/run.sh' 'bash tests/run.py' 'bash -x tests/run.sh'; do
  settings "\`$item\`"
  check "refused alone: $item" '[ $rc -ne 0 ] && [[ "$out" == *"no toolchain allow rule"* ]] && [ ! -f "$T/ws.json" ]'
  settings "\`$item\` \`bash tests/run.sh\`"
  check "refused beside a valid item: $item" \
    '[ $rc -eq 0 ] && [[ "$out" == *"\"$item\" starts with ${item%% *}, which is never allow-listed"* ]] && ! allows "Bash($item:*)" && ! allows "Bash($item)"'
done

# ---- the spellings workers actually run, matched against the generated rules ----------------------
# verdict <command> -> allow | refused | mixed. A `prefix:*` rule is matched both as a bare string prefix
# and as a word-bounded one, because which the harness applies has not been pinned down: a command
# counts as allowed only if it is allowed either way, and as refused only if it is refused either way.
# readable <path> -> allow | refused, for the Read tool: a Read deny wins; then a Read allow, the
# worktree, or an additional directory.
cat > "$T/match.mjs" <<'NODE'
import { readFileSync } from 'node:fs';
const [file, kind, subject] = process.argv.slice(2);
const p = JSON.parse(readFileSync(file, 'utf8')).permissions;
const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const glob = (pat, s) => new RegExp(`^${pat.split('*').map(esc).join('.*')}$`, 's').test(s) || (pat.endsWith(' *') && s === pat.slice(0, -2));
const inner = (r, tool) => (r.startsWith(`${tool}(`) && r.endsWith(')') ? r.slice(tool.length + 1, -1) : null);
if (kind === 'bash') {
  const hit = (r, bounded) => {
    const pat = inner(r, 'Bash'); if (pat == null) return false;
    if (pat.endsWith(':*') && !pat.slice(0, -2).includes('*')) {
      const pre = pat.slice(0, -2);
      return bounded ? subject === pre || subject.startsWith(`${pre} `) : subject.startsWith(pre);
    }
    return pat.includes('*') ? glob(pat, subject) : subject === pat;
  };
  const under = (bounded) => (p.deny.some((r) => hit(r, bounded)) ? 'deny' : p.allow.some((r) => hit(r, bounded)) ? 'allow' : 'none');
  const v = [under(false), under(true)];
  console.log(v.every((x) => x === 'allow') ? 'allow' : v.every((x) => x !== 'allow') ? 'refused' : 'mixed');
} else {
  const path = (r) => { const x = inner(r, 'Read'); return x && x.startsWith('//') ? x.slice(1) : null; };
  const denied = p.deny.map(path).filter(Boolean).some((pat) => glob(pat, subject));
  const granted = p.allow.map(path).filter(Boolean).some((pat) => glob(pat, subject))
    || [process.argv[5], ...p.additionalDirectories].some((d) => subject.startsWith(`${d}/`));
  console.log(!denied && granted ? 'allow' : 'refused');
}
NODE
verdict(){ node "$T/match.mjs" "$T/ws.json" bash "$1"; }
readable(){ node "$T/match.mjs" "$T/ws.json" read "$1" "$T/repo"; }
ok(){ local c; for c in "$@"; do [ "$(verdict "$c")" = allow ] || { out="not allowed: $c ($(verdict "$c"))"; return 1; }; done; }
no(){ local c; for c in "$@"; do [ "$(verdict "$c")" = refused ] || { out="not refused: $c ($(verdict "$c"))"; return 1; }; done; }

git -C "$T/repo" remote add origin https://github.com/acme/widgets.git
git -C "$T/repo" worktree add -q -b other "$T/other"
CREDS="$HOME/.config/desk/repos/acme__widgets"; CFG="$CREDS/config.md"
mkdir -p "$HOME/.claude/agents" "$CREDS"; : > "$HOME/.claude/agents/pr-expert.md"; : > "$CREDS/atlassian-token"
settings '`bash tests/run.sh` `sub: bash tests/sub.sh`' '| Typecheck | `bash tests/tc.sh` |' "$(perm3 ask)"
L="$B/with-lock.sh"; W="$T/repo"
check "spellings fixture: settings written"                           '[ $rc -eq 0 ] && [ -f "$T/ws.json" ]'
check "AC1 root test command: every with-lock spelling allowed" \
  'ok "$L test bash tests/run.sh" "$L test -- bash tests/run.sh" "$L test --cwd . -- bash tests/run.sh" "$L test --cwd . bash tests/run.sh" \
      "$L test bash tests/run.sh tests/test_jira.sh" "$L test --cwd $W -- bash tests/run.sh"'
check "AC1 the lock still has to wrap the configured command" 'no "$L test bash tests/other.sh" "$L test --cwd . -- rm -rf x"'
check "AC2 typecheck under the tsc lock allowed"           'ok "$L tsc bash tests/tc.sh" "$L tsc -- bash tests/tc.sh" "$L tsc --cwd . -- bash tests/tc.sh"'
check "AC3 sub-directory item at its absolute path allowed" 'ok "$L test --cwd $W/sub -- bash tests/sub.sh" "$L test --cwd $W/sub bash tests/sub.sh" "$L test --cwd sub -- bash tests/sub.sh"'
check "AC3 another worktree as --cwd refused"              'no "$L test --cwd $T/other/sub -- bash tests/sub.sh"'
check "AC4 git -C <own worktree> reads allowed"            'ok "git -C $W status" "git -C $W log --oneline origin/main..HEAD" "git -C $W diff --stat" "git -C $W branch --show-current"'
check "AC5 git -C <another worktree> refused"              'no "git -C $T/other status" "git -C $T/other log" "git -C ../other status" "git -C $W/../other status"'
check "a worker's git grep starts no program, however the option is written" 'no "git grep -O x" "git grep --open-files-in-pager=x y" "git grep --open=x y" "git grep --op=x y" && ok "git grep -n x"'
check "nor does a fetch or a push" 'no "git fetch --upload-pack=x origin" "git fetch --upl=x origin" "git fetch --upl x origin" "git fetch \"--upl=x\" origin" "git -C $W fetch --upl=x origin" "git push --rece=x origin fix/fix-thing" "git push --e=x origin fix/fix-thing" "git push --e x origin fix/fix-thing" && ok "git fetch origin" "git fetch --update-shallow origin"'
check "a push has its own deny rule for it, beside the exact pushes allowed" 'jq -e ".permissions.deny | index(\"Bash(git *--rece*)\")" "$T/ws.json" >/dev/null'
check "AC5 git -C <own worktree> push and config refused"  'no "git -C $W push origin fix/fix-thing" "git -C $W push" "git -C $W config user.name x" "git -C $W stash" "git -C $W grep -O x"'
check "AC6 jira-transition ask: transitions allowed"       'ok "desk-jira transitions DS-1"'
check "AC6 jira-transition ask: transition refused"        'no "desk-jira transition DS-1 Done" "desk-jira transition"'
check "AC7 desk-jira view allowed"                         'ok "desk-jira view DS-1"'
check "AC8 desk-jira --help and help allowed"              'ok "desk-jira --help" "desk-jira help"'
check "AC9 the repo desk config.md is readable"            '[ "$(readable "$CFG")" = allow ]'
check "AC10 the Jira token beside it is not"               '[ "$(readable "$CREDS/atlassian-token")" = refused ] && no "cat $CREDS/atlassian-token" "cat $CREDS/*" "rg . $CREDS" "head ~/.config/desk/repos/acme__widgets/atlassian-t*" "cat \$HOME/.config/desk/repos/acme__widgets/x"'
check "AC11 ~/.claude/agents can be listed and read"       '[ "$(readable "$HOME/.claude/agents/pr-expert.md")" = allow ] && ok "ls $HOME/.claude/agents"'
check "DS-340 AC2 the installed desk templates can be listed and read" \
  '[ "$(readable "$DESK_HOME/templates/.githooks/pre-push")" = allow ] && [ "$(readable "$DESK_HOME/templates/scripts/desk/pre-push.sh")" = allow ] && ok "ls $DESK_HOME/templates/scripts/desk"'
check "AC12 ./node_modules/.bin/<tool> allowed"            'ok "node_modules/.bin/prettier --check ." "$W/node_modules/.bin/prisma generate"'
check "DS-855 a lint binary runs only under the tsc lock"   'ok "$L tsc ./node_modules/.bin/eslint src" "$L tsc --cwd . -- node_modules/.bin/biome check" "$L tsc -- $W/node_modules/.bin/stylelint a.css" \
      && no "./node_modules/.bin/eslint src" "node_modules/.bin/oxlint" "$W/node_modules/.bin/stylelint a.css" "$L nolock ./node_modules/.bin/eslint src" "$L tsc ./node_modules/.bin/eslint ../x"'
check "AC12 suites and typechecks still need the lock"     'no "./node_modules/.bin/vitest run" "node_modules/.bin/tsc --noEmit" "$W/node_modules/.bin/jest" "./node_modules/.bin/playwright test" \
      "./node_modules/.bin/./vitest run" "node_modules/.bin//tsc" "node $W/node_modules/vitest/vitest.mjs run" "node $W/node_modules/.bin/vitest"'
check "AC12 no migrate or seed through node_modules"       'no "./node_modules/.bin/prisma migrate reset --force" "./node_modules/.bin/prisma db push" "node_modules/.bin/drizzle-kit push" \
      "./node_modules/.bin/./prisma migrate reset" "node $W/node_modules/prisma/build/index.js migrate reset --force"'
check "tsx scripts still run from the worktree"            'ok "node $W/node_modules/tsx/dist/cli.mjs scratch.ts" && no "node $W/node_modules/tsx/../vitest/vitest.mjs"'
check "AC12 the same with .. refused"                      'no "./node_modules/.bin/../../x" "./node_modules/.bin/eslint ../x" "$W/node_modules/.bin/../../../bin/sh"'
settings '`bash tests/run.sh`' '| Typecheck | `web: ./node_modules/.bin/tsc --noEmit --project ../tsconfig.json` |' '| Lint | `web: node_modules/.bin/eslint -c ../eslint.config.js .` |'
check "DS-855 the lint binaries .. deny leaves a configured directory item holding .. allowed" \
  'ok "$L tsc --cwd web -- ./node_modules/.bin/tsc --noEmit --project ../tsconfig.json" "$L tsc --cwd web -- node_modules/.bin/eslint -c ../eslint.config.js ." && no "$L tsc ./node_modules/.bin/eslint ../x" "$L tsc --cwd . -- node_modules/.bin/biome check ../x"'
check "#1039 that item's .. does not open the lint binary's own form to any .. argument" \
  'no "$L tsc --cwd web -- node_modules/.bin/eslint --fix ../../x" "$L tsc --cwd web node_modules/.bin/eslint ../x" "$L tsc --cwd web -- node_modules/.bin/eslint -c ../eslint.config.js . --fix ../x"'
settings '`bash tests/run.sh`' '| Lint | `node_modules/.bin/eslint --ignore-path ../.gitignore .` |'
check "#1039 a root Lint item holding .. runs, and the root lint binary still refuses any other .." \
  'ok "$L tsc node_modules/.bin/eslint --ignore-path ../.gitignore ." "$L tsc node_modules/.bin/eslint --ignore-path ../.gitignore . --fix src/a.ts" "$L tsc ./node_modules/.bin/eslint src/a.ts" \
      && no "$L tsc node_modules/.bin/eslint --fix ../other/x.ts" "$L tsc ./node_modules/.bin/eslint ../x" "$L tsc node_modules/.bin/eslint --ignore-path ../.gitignore . --fix ../other/x.ts"'
settings '`apps/web: bash tests/run.sh`' '| Dev server | `packages/app: bash dev.sh` |'
check "#1039 a lint binary runs under the tsc lock in each directory a §4 item names" \
  'ok "$L tsc --cwd packages/app -- ./node_modules/.bin/eslint src/a.ts" "$L tsc --cwd $W/packages/app node_modules/.bin/eslint src/a.ts" "$L tsc --cwd apps/web -- ./node_modules/.bin/biome check x.ts" \
      && no "$L nolock --cwd packages/app -- ./node_modules/.bin/eslint src/a.ts" "$L tsc --cwd packages/app -- ./node_modules/.bin/eslint ../x" "$L tsc --cwd packages/other -- ./node_modules/.bin/eslint a.ts"'
settings '`bash tests/run.sh` `sub: bash tests/sub.sh`' '| Typecheck | `bash tests/tc.sh` |' "$(perm3 ask)"
check "AC13 git check-ignore and range-diff allowed"       'ok "git check-ignore -v .claude/x.json" "git range-diff origin/main...HEAD"'
# okc <command>: every piece of a `;` / `&&` / `||` / `|` compound allowed, as the harness splits one.
okc(){ local c p; for c in "$@"; do while IFS= read -r p; do [ -z "$p" ] || ok "$p" || return 1; done < <(printf '%s\n' "$c" | perl -pe 's/\s*(;|&&|\|\||\|)\s*/\n/g'); done; }  # bash32: ok the |& is inside a perl regex, not a pipe
check "DS-398 AC1 a status check echoed after desk-env is allowed" 'okc "desk-env model finder; echo \"exit=\$?\"" "printf %s\\\\n x" "true" "git status && echo done"'
check "DS-398 AC1 a refused piece still sinks the compound" '! okc "echo x; rm -rf build" && no "rm -rf build"'
R=$(cd "$W" && pwd -P)
check "DS-398 AC4 git -C <own worktree> local writes allowed, by its real path too" \
  'ok "git -C $W add -A" "git -C $W commit -m x" "git -C $W restore a.txt" "git -C $W reset --soft HEAD~1" "git -C $R status" "git -C $R add a.txt" "git -C $R commit -m x"'
check "DS-398 AC4 git -C <another worktree> local writes refused" 'no "git -C $T/other add -A" "git -C $T/other commit -m x" "git -C ../other add ." "git -C $W/../other commit -m x"'
check "DS-398 AC4 git -C <own worktree> keeps every deny, by either spelling" \
  'no "git -C $W reset --hard" "git -C $R reset --hard" "git -C $R push origin fix/fix-thing" "git -C $R config user.name x" "git -C $R stash" "git -C $R -c core.hooksPath=x commit -m x"'
check "DS-398 AC5 desk-gh read allowed, gh api still refused" \
  'ok "desk-gh read graphql -f query=x" "$B/desk-gh.mjs read repos/acme/widgets" "node $B/desk-gh.mjs read graphql -f query=x" && no "desk-gh graphql" "gh api graphql -f query=x" "gh api repos/acme/widgets"'
ln -s "$T/repo" "$T/link"
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/link" --branch fix/fix-thing --out "$T/ws.json" 2>&1); rc=$?
check "DS-398 AC4 a symlinked --wt: git -C by the link or the real path" '[ $rc -eq 0 ] && ok "git -C $T/link status" "git -C $T/link commit -m x" "git -C $R status" "git -C $R add -A" && no "git -C $T/other status"'
unreadable(){ local f; for f in "$@"; do [ "$(readable "$f")" = refused ] || { out="readable: $f"; return 1; }; done; }
triage
check "triage: no tool is allowed by rule, and one hook decides every call" \
  '[ $rc -eq 0 ] && [ "$(jq -c .permissions.allow "$T/ws.json")" = "[]" ] && [ "$(jq -c "[.hooks | keys[], (.PreToolUse | length), .PreToolUse[0].matcher]" "$T/ws.json")" = "[\"PreToolUse\",1,\"*\"]" ] && jq -r ".hooks.PreToolUse[0].hooks[0].command" "$T/ws.json" | grep -q "triage-tool-check.mjs. .*policy.json. || exit 2$"'
check "triage: it opens the policy's folders alone" '[ "$(jq -c .permissions.additionalDirectories "$T/ws.json")" = "[\"$T/repo\",\"$T/state/triage\"]" ]'
check "triage: the refusals behind the hook are kept" \
  'denies "Bash(desk-jira transition *)" && denies "Bash(git push:*)" && denies "Bash(cat:*)" && [ "$(readable "$CREDS/atlassian-token")" = refused ] && [ "$(readable "$T/repo/.env")" = refused ] && no "git grep --open=x y" "git grep --op=x y" "git commit -m x"'
settings '`bash tests/run.sh`' '| Env files | `.env` `config/app.secrets` |'
check "DS-1179 AC2 the .env files in the worktree and main checkout are refused to the Read tool (by this suite's matcher)" \
  'unreadable "$T/repo/.env" "$T/repo/.env.local" "$T/repo/apps/web/.env.local" "$T/repo/apps/web/.env.development.local" "$T/repo/.env.production" "$T/repo/config/app.secrets"'
check "DS-1179 AC2 an env file anywhere else is denied to the Read tool" 'grep -qF "\"Read(//**/.env)\"" "$T/ws.json" && grep -qF "\"Read(//**/.env.*.local)\"" "$T/ws.json"'
check "DS-1179 AC2 an example env file stays readable"     '[ "$(readable "$T/repo/.env.example")" = allow ]'
check "DS-1144 AC3 the cloud and tool credential files an SDK falls back to are refused to the Read tool and to read commands" \
  'unreadable "$HOME/.aws/credentials" "$HOME/.aws/sso/cache/x.json" "$HOME/.config/gcloud/application_default_credentials.json" "$HOME/.azure/msal_token_cache.json" "$HOME/.kube/config" "$HOME/.docker/config.json" "$HOME/.netrc" "$HOME/.config/gh/hosts.yml" \
   && no "cat ~/.aws/credentials" "cat $HOME/.aws/config" "grep -r token $HOME/.config/gcloud" "head ~/.netrc"'
check "DS-1144 AC3 the Read denies are explicit, not only the absence of a grant (home is outside every granted directory here)" \
  'grep -qF "\"Read(/$HOME/.aws/**)\"" "$T/ws.json" && grep -qF "\"Read(/$HOME/.config/gcloud/**)\"" "$T/ws.json" && grep -qF "\"Read(/$HOME/.netrc)\"" "$T/ws.json" && grep -qF "\"Read(/$HOME/.config/gh/hosts.yml)\"" "$T/ws.json"'
check "DS-1179 AC2 the read commands are refused an argument naming an env file (by this suite's matcher)" \
  'no "cat .env" "cat $T/repo/.env" "grep -c PATRICK_AI_GATEWAY_API_KEY=. $T/repo/.env" "grep -o ^[A-Z_]*= .env" "rg KEY apps/web/.env.local" "head -5 ./.env" "cat \".env\"" "tail config/app.secrets" "rg --file=.env x"'
check "DS-1179 AC2 git diff --no-index, which prints any file, is refused" 'no "git diff --no-index .env /dev/null" "git diff --stat --no-index a b"'
check "DS-1179 AC2 code that names process.env is still searchable" 'ok "grep -rn process.env src" "rg process.env.FOO src/a.ts" "cat src/env.ts"'
settings '`bash tests/run.sh`' '' "$(perm3 yes)"
check "AC6 jira-transition yes: both allowed"             'ok "desk-jira transitions DS-1" "desk-jira transition DS-1 Done"'
check "jira-create unset: create and create-batch refused" 'no "desk-jira create Story s b.md" "desk-jira create-batch t.tsv"'
settings '`bash tests/run.sh`' '' "$(perm3 yes)
| \`jira-create\` | New tickets | \`yes\` | \`yes\` |"
check "jira-create yes: create and create-batch allowed"  'ok "desk-jira create Story s b.md" "desk-jira create-batch t.tsv"'
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" \
  --branch fix/fix-thing --out "$T/ws.json" --dry 2>&1); rc=$?
check "jira-create yes, dry run: create and create-batch refused" '[ $rc -eq 0 ] && no "desk-jira create Story s b.md" "desk-jira create-batch t.tsv"'

# ---- the §3 rows for dependency installs, screenshots and local services, and git reset ----
# rows3 <key>=<value> ... -> a §3 table holding just those rows
rows3(){ local kv; printf '\n## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n'
  for kv in "$@"; do printf '| `%s` | x | `ask` | `%s` |\n' "${kv%%=*}" "${kv#*=}"; done; }
SVC='| Local services | `typesense :8108` `mailpit` (the mail catcher) `search: 8108` |'
: > "$T/repo/compose.yaml"; UP="docker compose -f $T/repo/compose.yaml up -d --no-recreate --no-deps"
denied_line(){ [[ "$out" == *"CONFIG_DENIED: $1 ($2)"* ]]; }

PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC" "$(rows3 worker-dependency-install=yes worker-screenshots=yes worker-local-services=yes)"
check "rows yes: settings written, none of the three denied" '[ $rc -eq 0 ] && [[ "$out" != *worker-dependency-install* && "$out" != *worker-screenshots* && "$out" != *worker-local-services* ]]'
check "AC1 dependency-install yes: pnpm add and install with arguments" 'ok "pnpm add zod" "pnpm add -D vitest@3" "pnpm install --frozen-lockfile" "pnpm install"'
check "AC1 never global, another directory or a .. path"   'no "pnpm add -g typescript" "pnpm add zod -g" "pnpm add --global x" "pnpm add --dir ../other x" "pnpm add -C ../other x" "pnpm add file:../x" "pnpm -C ../other add x"'
check "AC1 remove and the one-off runners still refused"   'no "pnpm remove zod" "pnpm dlx cowsay" "pnpm exec tsc" "npx cowsay"'
check "AC3 screenshots yes: Playwright from the worktree under the browser lock" \
  'ok "$L browser node $W/node_modules/playwright/cli.js screenshot http://localhost:3551 a.png" "$L browser node ./shot.mjs" "$L browser node $W/shot.mjs" \
      "$L browser ./node_modules/.bin/playwright screenshot http://localhost:3551 a.png" "$L browser $W/node_modules/.bin/playwright test"'
check "AC3 Storybook and Python capture under the browser lock" \
  'ok "$L browser ./node_modules/.bin/storybook build" "$L browser node_modules/.bin/test-storybook --url http://localhost:6006" \
      "$L browser uv run python ./shot.py" "$L browser python3 $W/shot.py" "$L browser .venv/bin/python ./tools/shot.py"'
check "AC3 never outside the worktree or without the lock"  'no "$L browser node ../x.mjs" "$L browser node ./../x.mjs" "$L browser python3 /etc/x.py" "$L browser python3 ./a/../../x.py" \
      "$L browser node $T/other/shot.mjs" "$L browser python3 -c print" "node ./shot.mjs" "python3 ./shot.py" "./node_modules/.bin/playwright test"'
# DS-1755: every with-lock.sh browser command the Stage 3 commands file shows for a screenshot script,
# read from its bullet with the installed bin spelled as this test's.
STAGE3C="$SRC/skills/desk-autopilot/references/worker-contract-stage-3-commands.md"
shot_cmds(){ awk '/^- \*\*Screenshot and image scripts\*\*/,/^- \*\*A preview/' "$STAGE3C" | tr '\n' ' ' | tr -s ' ' \
  | grep -oE '`~/\.claude/desk/bin/with-lock\.sh browser [^`]*`' | tr -d '`' | sed -e "s#^~/\.claude/desk/bin#$B#" -e 's#<worktree>#'"$W"'#g' -e 's#<script>#shot#g'; }
all_ok(){ local n=0 c; while IFS= read -r c; do [ -n "$c" ] || continue; ok "$c" || return 1; n=$((n+1)); done; [ "$n" -ge 2 ] || { out="only $n contract commands read"; return 1; }; }
check "DS-1755 AC1 AC4 each screenshot command the Stage 3 contract shows is allowed, with and without --cwd" \
  '[ "$(shot_cmds | grep -c -- "--cwd")" -ge 1 ] && [ "$(shot_cmds | grep -vc -- "--cwd")" -ge 1 ] && all_ok < <(shot_cmds)'
check "DS-1755 AC1 every with-lock.sh spelling at the worktree root, for node, binaries and Python" \
  'ok "$L browser -- node ./shot.mjs" "$L browser --cwd . node ./shot.mjs" "$L browser --cwd . -- node ./shot.mjs" "$L browser --cwd $W -- node $W/shot.mjs" \
      "$L browser --cwd $W node ./shot.mjs" "$L browser --cwd . -- ./node_modules/.bin/playwright test" "$L browser --cwd . -- python3 ./shot.py"'
check "DS-1755 AC2 no other directory, no .., nothing outside the lock or beyond a script" \
  'no "$L browser --cwd apps/web -- node ./shot.mjs" "$L browser --cwd $T/other -- node ./shot.mjs" "$L browser --cwd .. -- node ./shot.mjs" \
      "$L browser --cwd . -- node ../x.mjs" "$L browser --cwd . -- node -e 1" "$L browser --cwd . -- cat .env" "$L browser --cwd . -- bash ./x.sh" \
      "$L browser -- node -e 1" "$L nolock --cwd . -- node ./shot.mjs" "$L test --cwd . -- node ./shot.mjs"'
check "DS-1755 AC2 a capture naming the credentials folder or an env file is refused, with and without --cwd" \
  'no "$L browser node ./shot.mjs $CREDS/atlassian-token" "$L browser --cwd . -- node ./shot.mjs ~/.config/desk/repos/acme__widgets/x" \
      "$L browser --cwd . -- node ./shot.mjs .env" "$L browser node ./shot.mjs apps/web/.env.local" "$L browser --cwd . -- python3 ./shot.py $W/.env"'
PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC
| Staging bypass token location | \`~/tokens/vercel-bypass\` |" "$(rows3 worker-screenshots=yes)"
check "DS-1755 AC2 AC3 the §4 Staging bypass token's own file is refused on a capture's command line" \
  '[ $rc -eq 0 ] && no "$L browser node ./shot.mjs ~/tokens/vercel-bypass" "$L browser --cwd . -- node ./shot.mjs $HOME/tokens/vercel-bypass" \
     "$L browser node ./shot.mjs \$HOME/tokens/vercel-bypass" "$L browser -- node ./shot.mjs \${HOME}/tokens/vercel-bypass" "$L browser node ./shot.mjs \"\$HOME\"/tokens/vercel-bypass" && ok "$L browser --cwd . -- node ./shot.mjs"'
PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC" "$(rows3 worker-dependency-install=yes worker-screenshots=yes worker-local-services=yes)"
check "AC5 local-services yes: compose up for a §4 entry, in the main checkout's project" 'ok "$UP typesense" "$UP mailpit"'
check "DS-873 AC1 an item written name: port is that service, with no warning" '[[ "$out" != *"§4 Local services item"* ]] && ok "$UP search"'
check "DS-873 AC2 an item written name :port is allow-listed as before" 'ok "$UP typesense" "docker-compose -f $T/repo/compose.yaml up -d --no-recreate --no-deps typesense"'
check "AC5 not the worktree's own project, another service or a recreate" 'no "docker compose up -d typesense" "docker compose up typesense" "$UP postgres" "$UP typesense postgres" \
      "$UP typesense --force-recreate" "docker compose -f compose.yaml up -d --no-recreate --no-deps typesense" "docker compose -f $W/../x.yaml up -d typesense"'
check "AC5 down, rm and run stay refused"                  'no "docker compose down" "docker compose down -v" "docker rm -f typesense" "docker run --rm alpine" "docker compose rm typesense" "docker compose run typesense sh"'
check "AC6 git reset --soft, mixed and on paths allowed"   'ok "git reset --soft HEAD~1" "git reset HEAD -- a.txt" "git reset a.txt" "git reset" "git reset --mixed HEAD~1"'
check "AC6 git reset --hard and --merge refused, abbreviated too" 'no "git reset --hard" "git reset --hard origin/main" "git reset -q --hard HEAD" "git reset --har" "git reset --merge" "git reset --me HEAD" "git -C $W reset --hard"'

PMROW='`uv`' settings '`bash tests/run.sh`' '' "$(rows3 worker-dependency-install=yes)"
check "AC1 uv: add and sync allowed"                       'ok "uv add httpx" "uv add --dev pytest" "uv sync" "uv sync --frozen"'
check "AC1 uv: not another project"                        'no "uv sync --directory ../other" "uv add --project ../other x" "uv pip install x"'

for v in ask no; do
  PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC" "$(rows3 worker-dependency-install=$v worker-screenshots=$v worker-local-services=$v)"
  check "AC2 dependency-install $v: refused, named"        'no "pnpm add zod" "pnpm install --frozen-lockfile" && denied_line worker-dependency-install $v'
  check "AC2 dependency-install $v: bare install still allowed" 'ok "pnpm install"'
  check "DS-2003 dependency-install $v: the worker runs neither desk's install nor an answer to its own park" \
    'no "node $B/dep-install.mjs add --pm pnpm -- zod" "node $B/answer.mjs X-1 yes" "node $B/queue.mjs set X-1 park.install={}"'
  check "AC4 screenshots $v: capture refused, named"       'no "$L browser node $W/node_modules/playwright/cli.js screenshot" "$L browser node ./shot.mjs" "$L browser ./node_modules/.bin/storybook build" "$L browser uv run python ./shot.py" && denied_line worker-screenshots $v'
  check "AC4 screenshots $v: desk-design render still allowed" 'ok "$L browser node $B/desk-design.mjs render docs/design/x"'
  check "DS-676 screenshots $v: stitch-boards still allowed" 'ok "$L browser node $B/stitch-boards.mjs /x/captures --out /x"'
  check "AC5 local-services $v: compose up refused, named" 'no "$UP typesense" "docker compose up -d typesense" && denied_line worker-local-services $v'
done
PMROW='`npm`' INSTROW='`npm install` `web: npm install`' settings '`bash tests/run.sh`'
check "AC2 a §4 Install row takes no package unless the row is yes" 'no "npm install lodash" "npm install --global typescript" "$L nolock --cwd web -- npm install lodash" && ok "npm install" "$L nolock --cwd web -- npm install"'
PMROW='`npm`' INSTROW='`npm install` `web: npm install`' settings '`bash tests/run.sh`' '' "$(rows3 worker-dependency-install=yes)"
check "AC1 a §4 Install row takes a package at yes, never global" 'ok "npm install lodash" "$L nolock --cwd web -- npm install" && no "npm install --global typescript" "npm install -g typescript" \
      "$L nolock --cwd web -- npm install --global typescript" "$L nolock --cwd web -- npm install lodash"'
PMROW='`uv`' settings '`bash tests/run.sh`' '' "$(rows3 worker-dependency-install=no)"
check "AC2 uv: sync refused when the row is not yes"       'no "uv sync" "uv add httpx" && denied_line worker-dependency-install no'

PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC"
check "AC8 none of the three rows: each treated as no, named unset" '[ $rc -eq 0 ] && denied_line worker-dependency-install unset && denied_line worker-screenshots unset && denied_line worker-local-services unset'
check "AC8 none of the three rows: all three refused"      'no "pnpm add zod" "$L browser node ./shot.mjs" "$UP typesense"'
check "AC6 git reset does not depend on any row"           'ok "git reset --soft HEAD~1" && no "git reset --hard"'

# ---- §3 worker-web-read: WebSearch and WebFetch, and nothing else new ----
PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC"
cp "$T/ws.json" "$T/ws-off.json"
check "web-read unset: neither tool allowed, both denied, named" '[ $rc -eq 0 ] && ! allows WebSearch && ! allows WebFetch && denies WebSearch && denies WebFetch && denied_line worker-web-read unset'
for v in ask no; do
  PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC" "$(rows3 worker-web-read=$v)"
  check "web-read $v: neither tool allowed, named"         '! allows WebSearch && ! allows WebFetch && denies WebSearch && denied_line worker-web-read $v'
done
PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC" "$(rows3 worker-web-read=TODO)"
check "web-read TODO: the row is there, so it is no, not unset" '! allows WebSearch && denies WebSearch && denied_line worker-web-read no'
PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC" "$(rows3 worker-web-read=yes)"
check "web-read yes: WebSearch and WebFetch allowed, not denied" '[ $rc -eq 0 ] && allows WebSearch && allows WebFetch && ! denies WebSearch && ! denies WebFetch && [[ "$out" != *worker-web-read* ]]'
check "web-read yes: the only allow rules added are the two tools" '[ "$(jq -c "[.permissions.allow[]] - $(jq -c .permissions.allow "$T/ws-off.json")" "$T/ws.json")" = "[\"WebSearch\",\"WebFetch\"]" ]'
check "issue-1381 AC2 web-read yes: a claude.ai link is still never fetched, its repo copy read instead" 'denies "WebFetch(domain:claude.ai)"'
PMROW='`pnpm`' settings '`bash tests/run.sh`' '| Local services | `Typesense on port 8108` |' "$(rows3 worker-local-services=yes)"
check "DS-873 AC3 an item with no service name warns, naming the form" '[ $rc -eq 0 ] && [[ "$out" == *"§4 Local services item \"Typesense on port 8108\" is not \`<service> [:<port>]\`"* ]] && no "$UP Typesense" "$UP typesense"'
: > "$T/repo/compose.override.yaml"
PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC" "$(rows3 worker-local-services=yes)"
check "local services: the main checkout's override file is merged in" 'ok "docker compose -f $T/repo/compose.yaml -f $T/repo/compose.override.yaml up -d --no-recreate --no-deps typesense" && no "$UP typesense"'
mv "$T/repo/compose.override.yaml" "$T/repo/docker-compose.override.yml"
PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC" "$(rows3 worker-local-services=yes)"
check "local services: an override from the other name family is merged in too" 'ok "docker compose -f $T/repo/compose.yaml -f $T/repo/docker-compose.override.yml up -d --no-recreate --no-deps typesense"'
mv "$T/repo/docker-compose.override.yml" "$T/repo/compose.override.yaml"
printf 'COMPOSE_FILE=compose.yaml:compose.dev.yaml\n' > "$T/repo/.env"
PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC" "$(rows3 worker-local-services=yes)"
check "local services: a stack picked by COMPOSE_FILE warns, nothing allowed" '[[ "$out" == *"COMPOSE_FILE"* ]] && ! jq -e ".permissions.allow[] | select(test(\"compose\"))" "$T/ws.json" >/dev/null'
rm -f "$T/repo/compose.yaml" "$T/repo/compose.override.yaml" "$T/repo/.env"
PMROW='`pnpm`' settings '`bash tests/run.sh`' "$SVC" "$(rows3 worker-local-services=yes)"
check "local services: no compose file in the main checkout warns, nothing allowed" '[ $rc -eq 0 ] && [[ "$out" == *"has no compose file"* ]] && no "$UP typesense"'
PMROW='`uv`' INSTROW='`uv sync --frozen`' settings '`bash tests/run.sh`' '' "$(rows3 worker-dependency-install=no)"
check "AC2 a uv Install row still runs with the row refused" 'ok "uv sync --frozen" && no "uv add httpx" "uv sync --frozen x" && denied_line worker-dependency-install no'
PMROW='`composer`' settings '`bash tests/run.sh`' '' "$(rows3 worker-dependency-install=yes)"
check "AC1 composer: require allowed, never another directory" 'ok "composer require monolog/monolog" && no "composer require x -d /abs/other" "composer require x --working-dir=/abs/other"'

# ---- §3 worker-workflow-dispatch and §4 Worker workflows: exact `gh workflow run` on the ticket's branch ----
WF='| Worker workflows | `e2e-manual.yml -f environment=staging -f suite=all` |'
RUN="gh workflow run e2e-manual.yml --ref fix/fix-thing -f environment=staging -f suite=all"
RUN_REPO="gh workflow run e2e-manual.yml --repo acme/widgets --ref fix/fix-thing -f environment=staging -f suite=all"
wf_rules(){ jq -c '[.permissions.allow[] | select(test("^Bash\\(gh workflow"))]' "$T/ws.json"; }
settings '`bash tests/run.sh`' "$WF" "$(rows3 worker-workflow-dispatch=yes)"
check "DS-349 AC1 dispatch yes: exactly the listed run on the ticket's branch, with --repo as a variant" \
  '[ $rc -eq 0 ] && [ "$(wf_rules)" = "[\"Bash($RUN)\",\"Bash($RUN_REPO)\"]" ] && ok "$RUN" "$RUN_REPO" && [[ "$out" != *worker-workflow-dispatch* ]]'
check "DS-349 AC1 dispatch yes: gh workflow is no longer denied" '! denies "Bash(gh workflow:*)"'
check "DS-349 AC2 an extra input is refused"               'no "$RUN -f environment=production" "$RUN_REPO -f environment=production" "$RUN -f suite=smoke"'
check "DS-349 AC2 a changed input is refused"              'no "gh workflow run e2e-manual.yml --ref fix/fix-thing -f environment=production -f suite=all"'
check "DS-349 AC3 a workflow not listed is refused"        'no "gh workflow run production-deploy.yml" "gh workflow run production-deploy.yml --ref fix/fix-thing" "gh workflow run e2e-manual.yml"'
check "DS-349 AC4 another ref is refused"                  'no "gh workflow run e2e-manual.yml --ref main -f environment=staging -f suite=all" "gh workflow run e2e-manual.yml --ref feat/epic -f environment=staging -f suite=all"'
check "DS-349 AC5 enable and disable are refused"          'no "gh workflow enable e2e-manual.yml" "gh workflow disable e2e-manual.yml" && denies "Bash(gh workflow enable:*)" && denies "Bash(gh workflow disable:*)"'
check "DS-349 the other gh denies stay"                    'denies "Bash(gh secret:*)" && denies "Bash(gh variable:*)" && denies "Bash(gh api:*)"'
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" --branch fix/fix-thing --out "$T/ws.json" --dry 2>&1); rc=$?
check "DS-349 a dry run starts no workflow"                '[ $rc -eq 0 ] && denies "Bash(gh workflow:*)" && no "$RUN" "$RUN_REPO"'
for v in ask no; do
  settings '`bash tests/run.sh`' "$WF" "$(rows3 worker-workflow-dispatch=$v)"
  check "DS-349 AC6 dispatch $v: no rule, gh workflow denied, named" '[ $rc -eq 0 ] && [ "$(wf_rules)" = "[]" ] && denies "Bash(gh workflow:*)" && no "$RUN" && denied_line worker-workflow-dispatch $v'
done
settings '`bash tests/run.sh`' "$WF"
check "DS-349 AC6 dispatch unset: treated as no, named unset" '[ "$(wf_rules)" = "[]" ] && denies "Bash(gh workflow:*)" && denied_line worker-workflow-dispatch unset'
settings '`bash tests/run.sh`' '| Worker workflows | `e2e-manual.yml -f environment=staging` `deploy.yml --ref main` `smoke.yml -f url=$(id)` `nightly.yml` |' "$(rows3 worker-workflow-dispatch=yes)"
check "DS-349 AC7 a malformed span warns by name and is skipped" \
  '[ $rc -eq 0 ] && [[ "$out" == *"Worker workflows item \"deploy.yml --ref main\" is not"* ]] && [[ "$out" == *"Worker workflows item \"smoke.yml -f url=\$(id)\" is not"* ]] && ! jq -e ".permissions.allow[] | select(test(\"deploy.yml|smoke.yml\"))" "$T/ws.json" >/dev/null'
check "DS-349 AC7 the valid spans still produce rules"     'ok "gh workflow run e2e-manual.yml --ref fix/fix-thing -f environment=staging" "gh workflow run nightly.yml --ref fix/fix-thing" && [ "$(wf_rules | jq length)" = 4 ]'
settings '`bash tests/run.sh`' '| Worker workflows | `deploy.yml --ref main` |' "$(rows3 worker-workflow-dispatch=yes)"
check "DS-349 no usable span: gh workflow stays denied, and a warning says so" '[ $rc -eq 0 ] && denies "Bash(gh workflow:*)" && [[ "$out" == *"names no usable workflow"* ]]'
# The default branch, or the batch base, as the worker's own branch gets no dispatch at all.
settings '`bash tests/run.sh`' "$WF" "$(rows3 worker-workflow-dispatch=yes)"
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" --branch main --out "$T/ws.json" 2>&1); rc=$?
check "DS-349 AC4 on the default branch: no rule, gh workflow denied" '[ $rc -eq 0 ] && [ "$(wf_rules)" = "[]" ] && denies "Bash(gh workflow:*)" && [[ "$out" == *"no branch of its own"* ]]'
printf '{"batch":"b","base":"feat/epic","tickets":{}}\n' > "$DESK_QUEUE"
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" --branch feat/epic --out "$T/ws.json" 2>&1); rc=$?
check "DS-349 AC4 on the batch base: no rule, gh workflow denied" '[ $rc -eq 0 ] && [ "$(wf_rules)" = "[]" ] && denies "Bash(gh workflow:*)"'
rm -f "$DESK_QUEUE"
# DS-1148: a `-f key=~<regex>` input runs through dispatch.mjs, which holds it to the regex, with the
# branch fixed by the rule; the literal-only entries keep their exact gh rules.
DSP="node $B/dispatch.mjs fix/fix-thing"
ds_rules(){ jq -c '[.permissions.allow[] | select(test("dispatch\\.mjs"))]' "$T/ws.json"; }
settings '`bash tests/run.sh`' '| Worker workflows | `e2e-manual.yml -f environment=staging -f suite=~all|smoke|@[a-z-]+` `nightly.yml` |' "$(rows3 worker-workflow-dispatch=yes)"
check "DS-1148 AC1 a regex entry: dispatch.mjs on its own branch, no warning" \
  '[ $rc -eq 0 ] && [ "$(ds_rules)" = "[\"Bash($DSP *)\"]" ] && ok "$DSP e2e-manual.yml -f environment=staging -f suite=@checkout" && [[ "$out" != *"Worker workflows item"* ]] && [[ "$out" != *"no workflow is allowed"* ]]'
check "DS-1148 AC1 the literal entry keeps its exact gh rules, the regex one has none" \
  'ok "gh workflow run nightly.yml --ref fix/fix-thing" && [ "$(wf_rules | jq length)" = 2 ] && no "gh workflow run e2e-manual.yml --ref fix/fix-thing -f environment=staging -f suite=smoke"'
check "DS-1148 dispatch.mjs on another branch is refused" 'no "node $B/dispatch.mjs main nightly.yml" "node $B/dispatch.mjs fix/other nightly.yml" "node $B/dispatch.mjs fix/fix-thing-2 nightly.yml"'
settings '`bash tests/run.sh`' '| Worker workflows | `e2e-manual.yml -f suite=~smoke` |' "$(rows3 worker-workflow-dispatch=yes)"
check "DS-1148 only regex entries: gh workflow itself stays denied" '[ $rc -eq 0 ] && [ "$(wf_rules)" = "[]" ] && denies "Bash(gh workflow:*)" && ok "$DSP e2e-manual.yml -f suite=smoke"'
settings '`bash tests/run.sh`' '| Worker workflows | `e2e-manual.yml -f suite=~(smoke` |' "$(rows3 worker-workflow-dispatch=yes)"
check "DS-1148 a regex that does not compile warns and allows nothing" '[ $rc -eq 0 ] && [[ "$out" == *"does not compile"* ]] && [ "$(ds_rules)" = "[]" ] && [[ "$out" == *"names no usable workflow"* ]]'
settings '`bash tests/run.sh`' '| Worker workflows | `e2e-manual.yml -f suite=~smoke` |' "$(rows3 worker-workflow-dispatch=no)"
check "DS-1148 dispatch no: no dispatch.mjs rule" '[ $rc -eq 0 ] && [ "$(ds_rules)" = "[]" ] && no "$DSP e2e-manual.yml -f suite=smoke"'
settings '`bash tests/run.sh`' '| Worker workflows | `e2e-manual.yml -f suite=~smoke` |' "$(rows3 worker-workflow-dispatch=yes)"
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" --branch fix/fix-thing --out "$T/ws.json" --dry 2>&1); rc=$?
check "DS-1148 a dry run dispatches nothing through dispatch.mjs" '[ $rc -eq 0 ] && no "$DSP e2e-manual.yml -f suite=smoke" && denies "Bash(node $B/dispatch.mjs:*)"'
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" --branch main --out "$T/ws.json" 2>&1); rc=$?
check "DS-1148 on the default branch: no dispatch.mjs rule" '[ $rc -eq 0 ] && [ "$(ds_rules)" = "[]" ]'

# ---- DS-549: §4 Evidence workflow, dispatched for the worker's own PR as the pass does it ----
EV='| Evidence workflow | `pr-evidence.yml` |'
# Through evidence.mjs dispatch, which checks the PR number and that the PR is the branch's own, so the
# rule is there from spawn, before any PR exists, and `gh workflow` itself starts no evidence run.
EVRUN="node $B/evidence.mjs dispatch fix/fix-thing 935"
GHEV="gh workflow run pr-evidence.yml --ref main -f pr=935"
ev_rules(){ jq -c '[.permissions.allow[] | select(test("evidence\\.mjs"))]' "$T/ws.json"; }
rm -f "$DESK_QUEUE"
settings '`bash tests/run.sh`' "$EV" "$(rows3 worker-workflow-dispatch=yes)"
check "DS-549 AC1 dispatch yes, no PR recorded yet: its evidence dispatch, fixed to its own branch" \
  '[ $rc -eq 0 ] && ok "$EVRUN" "node $B/evidence.mjs dispatch fix/fix-thing 7" && [ "$(ev_rules)" = "[\"Bash(node $B/evidence.mjs dispatch fix/fix-thing *)\"]" ] && [[ "$out" != *"no workflow is allowed"* ]] && [[ "$out" != *CONFIG_WARN*Evidence* ]]'
check "DS-549 AC1 another branch, or another evidence.mjs subcommand, is refused" \
  'no "node $B/evidence.mjs dispatch fix/other 935" "node $B/evidence.mjs dispatch fix/fix-thing-2 935" "node $B/evidence.mjs dispatch main 935" "node $B/evidence.mjs record 935" "node $B/evidence.mjs dispatch fix/fix-thing/../x 935"'
check "DS-549 AC1 gh workflow starts no evidence run itself, and stays denied" \
  '[ "$(wf_rules)" = "[]" ] && denies "Bash(gh workflow:*)" && no "$GHEV" "gh workflow run pr-evidence.yml --ref main -f pr=93*" "gh workflow enable pr-evidence.yml"'
printf '{"batch":"b","base":"feat/epic","tickets":{"fix-thing":{"key":"fix-thing","state":"done","draft_pr":935}}}\n' > "$DESK_QUEUE"
settings '`bash tests/run.sh`' "$EV" "$(rows3 worker-workflow-dispatch=yes)"
check "DS-549 AC1 in a batch with its own base: the same dispatch" '[ $rc -eq 0 ] && ok "$EVRUN"'
rm -f "$DESK_QUEUE"
settings '`bash tests/run.sh`' "$EV
$WF" "$(rows3 worker-workflow-dispatch=yes)"
check "DS-549 AC1 beside §4 Worker workflows: both allowed" '[ $rc -eq 0 ] && ok "$EVRUN" "$RUN" "$RUN_REPO" && ! denies "Bash(gh workflow:*)" && no "$GHEV"'
for v in ask no; do
  settings '`bash tests/run.sh`' "$EV" "$(rows3 worker-workflow-dispatch=$v)"
  check "DS-549 AC2 dispatch $v: the evidence dispatch is refused" '[ $rc -eq 0 ] && no "$EVRUN" && [ "$(ev_rules)" = "[]" ] && denies "Bash(gh workflow:*)" && denied_line worker-workflow-dispatch $v'
done
settings '`bash tests/run.sh`' "$EV"
check "DS-549 AC2 dispatch unset: the evidence dispatch is refused" 'no "$EVRUN" && denies "Bash(gh workflow:*)"'
settings '`bash tests/run.sh`' "$EV" "$(rows3 worker-workflow-dispatch=yes)"
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" --branch fix/fix-thing --out "$T/ws.json" --dry 2>&1); rc=$?
check "DS-549 a dry run starts no evidence workflow" '[ $rc -eq 0 ] && no "$EVRUN" && denies "Bash(node $B/evidence.mjs dispatch:*)"'
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" --branch main --out "$T/ws.json" 2>&1); rc=$?
check "DS-549 no branch of its own: no evidence workflow" '[ $rc -eq 0 ] && no "node $B/evidence.mjs dispatch main 935" && [ "$(ev_rules)" = "[]" ] && denies "Bash(gh workflow:*)"'
for label in none unset; do
  rows="$WF"; [ $label = none ] && rows="| Evidence workflow | \`none\` |
$WF"
  settings '`bash tests/run.sh`' "$rows" "$(rows3 worker-workflow-dispatch=yes)"
  check "DS-549 AC3 evidence $label: the allowed workflows are exactly §4 Worker workflows" \
    '[ $rc -eq 0 ] && [ "$(wf_rules)" = "[\"Bash($RUN)\",\"Bash($RUN_REPO)\"]" ] && [ "$(ev_rules)" = "[]" ] && no "$EVRUN"'
done
settings '`bash tests/run.sh`' '| Evidence workflow | `pr evidence.sh` |' "$(rows3 worker-workflow-dispatch=yes)"
check "DS-549 a malformed evidence row warns and allows nothing" '[ $rc -eq 0 ] && [[ "$out" == *"CONFIG_WARN: §4 Evidence workflow"* ]] && [ "$(ev_rules)" = "[]" ] && denies "Bash(gh workflow:*)"'

# ---- DS-550: §4 Preview database, provisioned for the worker's own PR through preview-db.mjs up ----
PDB='| Preview database | `create: neonctl branches create --name {db}` `migrate: pnpm db:migrate` `override: ./env.sh set {branch} {db}` `rebuild: ./env.sh redeploy {branch}` `delete: neonctl branches delete {db}` |'
PDBUP="node $B/preview-db.mjs up fix/fix-thing 935"
PDBCHECK="node $B/preview-db.mjs check $T/state/images/fix-thing"
pdb_rules(){ jq -c '[.permissions.allow[] | select(test("preview-db\\.mjs up"))]' "$T/ws.json"; }
settings '`bash tests/run.sh`' "$PDB" "$(rows3 worker-preview-db=yes)"
check "DS-550 AC1 preview-db yes: its own branch's up is allowed, fixed to that branch" \
  '[ $rc -eq 0 ] && ok "$PDBUP" && [ "$(pdb_rules)" = "[\"Bash(node $B/preview-db.mjs up fix/fix-thing *)\"]" ] && [[ "$out" != *"CONFIG_DENIED: worker-preview-db"* ]]'
check "DS-550 AC1 another branch, or another subcommand, is refused" \
  'no "node $B/preview-db.mjs up fix/other 935" "node $B/preview-db.mjs up main 935" "node $B/preview-db.mjs down 935" "node $B/preview-db.mjs up fix/fix-thing-2 935"'
check "DS-550 AC2 the error-page check is allowed on its own screenshots only" \
  'ok "$PDBCHECK" "$PDBCHECK/" && no "node $B/preview-db.mjs check $T/state/images/other" "node $B/preview-db.mjs check $T/state"'
for v in ask no; do
  settings '`bash tests/run.sh`' "$PDB" "$(rows3 worker-preview-db=$v)"
  check "DS-550 preview-db $v: up is refused and the row named" '[ $rc -eq 0 ] && no "$PDBUP" && [ "$(pdb_rules)" = "[]" ] && denied_line worker-preview-db $v'
done
settings '`bash tests/run.sh`' '' "$(rows3 worker-preview-db=yes)"
check "DS-550 AC5 no recipe: no up rule, and the row is not named" '[ $rc -eq 0 ] && no "$PDBUP" && [ "$(pdb_rules)" = "[]" ] && [[ "$out" != *"worker-preview-db"* ]]'
settings '`bash tests/run.sh`' '| Preview database | `create: neonctl branches create --name {name}` |' "$(rows3 worker-preview-db=yes)"
check "DS-550 a malformed recipe warns and allows no up" '[ $rc -eq 0 ] && [[ "$out" == *"CONFIG_WARN: §4 Preview database"* ]] && [ "$(pdb_rules)" = "[]" ]'
settings '`bash tests/run.sh`' "$PDB" "$(rows3 worker-preview-db=yes)"
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" --branch fix/fix-thing --out "$T/ws.json" --dry 2>&1); rc=$?
check "DS-550 a dry run provisions nothing" '[ $rc -eq 0 ] && no "$PDBUP" && denies "Bash(node $B/preview-db.mjs up:*)"'
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" --branch main --out "$T/ws.json" 2>&1); rc=$?
check "DS-550 no branch of its own: no up" '[ $rc -eq 0 ] && no "node $B/preview-db.mjs up main 935" && [ "$(pdb_rules)" = "[]" ]'

# ---- DS-390: a force-push the person approved once, and no rebase of a pushed branch without one ----
PUSH3="$(rows3 git-push=yes git-force-with-lease=ask)"
SHA=$(git -C "$T/repo" rev-parse HEAD)
LEASE="git push --force-with-lease=fix/fix-thing:$SHA origin fix/fix-thing"
grant_q(){ printf '{"batch":"b","tickets":{"fix-thing":{"key":"fix-thing","state":"triaged"%s}}}\n' "${1:+,\"grant\":$1}" > "$DESK_QUEUE"; }
GRANT="{\"step\":\"force-push\",\"branch\":\"fix/fix-thing\",\"lease\":\"$SHA\",\"at\":\"2026-11-01T00:00:00Z\"}"
git -C "$T/repo" update-ref refs/remotes/origin/fix/fix-thing "$SHA"
grant_q ''
settings '`bash tests/run.sh`' '' "$PUSH3"
cp "$T/ws.json" "$T/ws-nogrant.json"
check "DS-390 AC4 a pushed branch with lease ask: no rebase onto the base, merge allowed" \
  '[ $rc -eq 0 ] && no "git rebase origin/main" && ok "git merge origin/main" "git rebase --continue" "git rebase --abort"'
check "DS-390 AC5 no grant: the lease push is denied and named, as before" 'no "$LEASE" "git push --force-with-lease origin fix/fix-thing" && denied_line git-force-with-lease ask && [[ "$out" != *CONFIG_GRANT* ]]'
rm -f "$DESK_QUEUE"
settings '`bash tests/run.sh`' '' "$PUSH3"
check "DS-390 AC5 a queue with no grant gives the same settings as no queue at all" '[ "$(jq -S .permissions "$T/ws.json")" = "$(jq -S .permissions "$T/ws-nogrant.json")" ]'
grant_q "$GRANT"
settings '`bash tests/run.sh`' '' "$PUSH3"
check "DS-390 AC1 the grant allows exactly that push, for that branch and lease SHA" '[ $rc -eq 0 ] && ok "$LEASE" && [[ "$out" == *"CONFIG_GRANT: $LEASE"* ]] && ! denied_line git-force-with-lease ask'
check "DS-390 AC1 and nothing wider" 'no "git push --force-with-lease origin fix/fix-thing" "git push --force-with-lease=fix/fix-thing:$(printf b%.0s {1..40}) origin fix/fix-thing" \
  "git push --force-with-lease=main:$SHA origin main" "git push --force origin fix/fix-thing" "git push -f origin fix/fix-thing" "git push origin +fix/fix-thing" "$LEASE --force" "git -C $W ${LEASE#git }"'
check "DS-390 AC4 with the grant the pushed branch is still not rebased onto the base" 'no "git rebase origin/main" && ok "git merge origin/main"'
check "DS-390 AC1 the only allow rule added is the push, in each spelling of git" \
  '[ "$(jq -c "[.permissions.allow[]] - $(jq -c .permissions.allow "$T/ws-nogrant.json") | map(select(test(\"(git push|push-retry.mjs|push-retry.mjs --more) --force-with-lease=fix/fix-thing:$SHA origin fix/fix-thing\\\\)$\") | not))" "$T/ws.json")" = "[]" ] && allows "Bash($LEASE)"'
check "DS-496 push-retry runs the one-off lease, and no other" \
  'ok "node $B/push-retry.mjs ${LEASE#git push }" "node $B/push-retry.mjs --more ${LEASE#git push }" && no "node $B/push-retry.mjs --force-with-lease origin fix/fix-thing"'
# Spent: origin's branch moved off the lease, so the next settings leave the grant out.
git -C "$T/repo" commit -q --allow-empty -m pushed; git -C "$T/repo" update-ref refs/remotes/origin/fix/fix-thing HEAD
settings '`bash tests/run.sh`' '' "$PUSH3"
check "DS-390 AC2 once origin has moved off the lease, the grant is spent" 'no "$LEASE" && denied_line git-force-with-lease ask && [[ "$out" != *CONFIG_GRANT* ]] && no "git rebase origin/main"'
grant_q "${GRANT/fix\/fix-thing/fix\/other}"
settings '`bash tests/run.sh`' '' "$PUSH3"
check "DS-390 a grant for another branch allows nothing here" '[[ "$out" != *CONFIG_GRANT* ]] && no "git push --force-with-lease=fix/other:$SHA origin fix/other"'
rm -f "$DESK_QUEUE"
settings '`bash tests/run.sh`' '' "$(rows3 git-push=yes git-force-with-lease=yes)"
check "DS-390 AC4 lease yes: a pushed branch still rebases" 'ok "git rebase origin/main" "git push --force-with-lease origin fix/fix-thing"'
RETRY="node $B/push-retry.mjs"
check "DS-496 push-retry runs each push the worker may make, and --more each of them" \
  'ok "$RETRY origin fix/fix-thing" "$RETRY -u origin fix/fix-thing" "$RETRY --set-upstream origin fix/fix-thing" "$RETRY --force-with-lease origin fix/fix-thing" "$RETRY --more origin fix/fix-thing" "$RETRY --more --force-with-lease origin fix/fix-thing"'
check "DS-496 and nothing wider" 'no "$RETRY origin main" "$RETRY origin fix/other" "$RETRY --force origin fix/fix-thing" "$RETRY origin fix/fix-thing --force" "$RETRY" "$RETRY --more"'
settings '`bash tests/run.sh`' '' "$PUSH3"
check "DS-496 no lease grant: push-retry's lease form is refused, its plain form is not" 'no "$RETRY --force-with-lease origin fix/fix-thing" && ok "$RETRY origin fix/fix-thing"'
settings '`bash tests/run.sh`' '' "$(rows3 git-push=no)"
check "DS-496 no git-push grant: push-retry is refused too" 'no "$RETRY origin fix/fix-thing" "$RETRY --more origin fix/fix-thing"'
settings '`bash tests/run.sh`' '' "$(rows3 git-push=yes git-force-with-lease=yes)"
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket fix-thing --wt "$T/repo" --branch fix/fix-thing --out "$T/ws.json" --dry 2>&1); rc=$?
check "DS-496 a dry run: push-retry is refused in every form, whatever §3 grants" \
  '[ $rc -eq 0 ] && no "$RETRY origin fix/fix-thing" "$RETRY -u origin fix/fix-thing" "$RETRY --more origin fix/fix-thing" "$RETRY --force-with-lease origin fix/fix-thing" && [ "$(jq "[.permissions.allow[] | select(test(\"push-retry\"))] | length" "$T/ws.json")" = 0 ]'
git -C "$T/repo" update-ref -d refs/remotes/origin/fix/fix-thing
settings '`bash tests/run.sh`' '' "$PUSH3"
check "DS-390 AC4 a branch not on origin yet rebases, lease ask or not" 'ok "git rebase origin/main"'
# AC2 in git itself: the granted push goes once, and the same command is refused after it.
git init -q --bare "$T/o.git"; git clone -q "$T/o.git" "$T/lw" 2>/dev/null
git -C "$T/lw" checkout -q -b fix/x; git -C "$T/lw" commit -q --allow-empty -m a; git -C "$T/lw" push -q -u origin fix/x 2>/dev/null
L0=$(git -C "$T/lw" rev-parse HEAD); git -C "$T/lw" commit -q --amend --allow-empty -m b
git -C "$T/lw" push -q --force-with-lease="fix/x:$L0" origin fix/x 2>/dev/null; first=$?
git -C "$T/lw" commit -q --amend --allow-empty -m c
git -C "$T/lw" push -q --force-with-lease="fix/x:$L0" origin fix/x 2>/dev/null; second=$?
check "DS-390 AC2 git takes the granted push once and refuses it the second time" '[ $first -eq 0 ] && [ $second -ne 0 ]'

# ---- DS-431: §4 Worker read-only repos and Worker measuring commands ----
denies(){ jq -e --arg r "$1" '.permissions.deny | index($r)' "$T/ws.json" >/dev/null 2>&1; }
readable(){ jq -e --arg d "$1" '.permissions.additionalDirectories | index($d)' "$T/ws.json" >/dev/null 2>&1; }
CLONE="$HOME/.desk-autopilot/acme__widgets/ref/studia__web"
settings '`bash tests/run.sh`'; cp "$T/ws.json" "$T/ws-unset.json"; unset_out=$out
settings '`bash tests/run.sh`' "$(grep -E '^\| Worker (read-only repos|measuring commands) \|' "$SRC/desk-config.md")"
check "DS-431 AC4 the template's rows, left as they are, give settings identical to a config without them" 'diff -q "$T/ws.json" "$T/ws-unset.json" >/dev/null && [ "$out" = "$unset_out" ] && ! denies "Bash(git clone:*)"'
settings '`bash tests/run.sh`' '| Worker read-only repos | `studia/web` |
| Worker measuring commands | `python3 scripts/measure.py` `tools: python3 m.py --all` |'
check "DS-431 AC1 a listed clone is readable, and its path is named for the worker" 'readable "$CLONE" && [[ "$out" == *"CONFIG_READ_REPO: studia/web at $CLONE"* ]]'
check "DS-431 AC2 an edit to it is refused" 'denies "Edit(/$CLONE/**)" && ! allows "Edit(/$CLONE/**)"'
check "DS-431 AC3 a repo not listed gets no grant" '[ "$(jq "[.permissions.additionalDirectories[] | select(contains(\"/ref/\"))] | length" "$T/ws.json")" = 1 ]'
check "DS-431 AC6 git clone is refused, by name too" 'no "git clone https://github.com/studia/web" "git clone --depth 1 x y" "git -C $W clone x" && denies "Bash(git clone:*)"'
check "DS-431 git remote -v reads, and takes no subcommand" 'ok "git remote -v" && no "git remote -v add origin x" "git remote -v set-url origin x"'
check "DS-431 AC7 a measuring command runs, in its directory too" 'ok "python3 scripts/measure.py" "$L nolock --cwd tools -- python3 m.py --all"'
check "DS-431 AC8 a different script, or added arguments, are refused" \
  'no "python3 other.py" "python3 scripts/measure.py --more" "python3 -c print(1)" "python3 m.py --all" "python3" "$L browser python3 ./other.py"'
check "DS-431 AC8 python is not allowed by name" '! allows "Bash(python3:*)" && ! allows "Bash(python:*)"'
settings '`bash tests/run.sh`' '| Worker measuring commands | `python3 a.py; rm x` `python3 m*.py` `git status` |
| Worker read-only repos | `not a repo` `../up/web` |'
check "DS-431 an item that cannot be one exact rule, or is not owner/name, is skipped with a warning" \
  '[ $rc -eq 0 ] && [ "$(grep -c "CONFIG_WARN: §4 Worker measuring commands" <<<"$out")" = 3 ] && [ "$(grep -c "CONFIG_WARN: §4 Worker read-only repos" <<<"$out")" = 2 ] && [[ "$out" != *CONFIG_READ_REPO* ]] && no "python3 m1.py" "python3 a.py"'
# A base conflict fix worker is no ticket's, and the pass refreshes clones only for those.
settings '`bash tests/run.sh`' '| Worker read-only repos | `studia/web` |'
printf '{"base":"feat/x","tickets":{}}\n' > "$DESK_QUEUE"
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket base-feat-x --wt "$T/repo" --branch feat/x --out "$T/ws.json" 2>&1)
check "DS-431 a base conflict fix worker is granted no clone by name" '! readable "$CLONE" && [[ "$out" != *CONFIG_READ_REPO* ]]'
# DS-594: its worktree is on a detached HEAD, so its one push names HEAD, never the local branch.
settings '`bash tests/run.sh`' "$(rows3 batch-base-push=yes git-push=yes)"
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket base-feat-x --wt "$T/repo" --branch feat/x --out "$T/ws.json" 2>&1)
check "DS-594 a base fix worker may push HEAD to the base, and nothing else" \
  'ok "git push origin HEAD:refs/heads/feat/x" && no "git push origin feat/x" "git push origin HEAD:refs/heads/main" "git push origin HEAD" "git push --force origin HEAD:refs/heads/feat/x"'
rm -f "$DESK_QUEUE"
# DS-645 AC8: a blind audit (levers-audit.mjs) posts nothing, whatever §3 grants a ticket's worker.
WRITES='"desk-jira comment X-1 hi" "desk-jira transition X-1 Done" "desk-jira create x" "desk-jira edit X-1" "desk-jira attach X-1 f" "gh pr comment 1 --body x" "gh pr review 1 --comment" "gh pr create --draft" "gh pr edit 1"'
settings '`bash tests/run.sh`' "$(rows3 jira-comment=yes jira-transition=yes jira-create=yes jira-edit=yes pr-open=yes pr-edit=yes pr-self-review-comment=yes pr-reply=yes)"
check "DS-645 AC8 a ticket's worker has the tracker and PR writes §3 grants" "ok $WRITES"
out=$(cd "$T/repo" && DESK_CONFIG="$CFG" node "$B/worker-settings.mjs" worker --ticket audit.fix-thing --wt "$T/repo" --branch "" --out "$T/ws.json" 2>&1)
check "DS-645 AC8 an audit worker has none of them" "no $WRITES && [[ \"\$out\" == *'CONFIG_DENIED: jira-comment (an audit posts nothing)'* ]]"

# ---- a named batch's worker reads the repo's design snapshots ----
BATCH="$T/state/batches/b1"; mkdir -p "$BATCH" "$T/state/triage"
settings '`bash tests/run.sh`'; cp "$T/ws.json" "$T/ws-standing.json"; standing_out=$out
DESK_AUTOPILOT_STATE="$BATCH" DESK_STATE="$BATCH" settings '`bash tests/run.sh`'; cp "$T/ws.json" "$T/ws-batch-nodesigns.json"; nodesigns_out=$out
mkdir -p "$T/state/designs/EPIC-1"
DESK_AUTOPILOT_STATE="$BATCH" DESK_STATE="$BATCH" settings '`bash tests/run.sh`'
check "DS-608 AC1 a named batch's worker may read the repo's designs, and its path is named for the spawn" \
  'readable "$T/state/designs" && [[ "$out" == *"CONFIG_READ_DESIGNS: $T/state/designs"* ]]'
check "DS-608 AC1 an edit there is refused" 'denies "Edit(/$T/state/designs/**)" && ! allows "Edit(/$T/state/designs/**)"'
check "DS-608 AC2 nothing else under the repo state folder outside the batch is readable" \
  '[ "$(jq --arg s "$T/state" --arg b "$BATCH" "[.permissions.additionalDirectories[] | select(startswith(\$s) and (startswith(\$b) | not))] | length" "$T/ws.json")" = 1 ] && ! readable "$T/state" && ! readable "$T/state/triage"'
settings '`bash tests/run.sh`'
check "DS-608 AC3 a standing batch's worker is unchanged" 'diff -q "$T/ws.json" "$T/ws-standing.json" >/dev/null && [ "$out" = "$standing_out" ]'
rm -rf "$T/state/designs"
check "DS-608 AC4 with no designs folder, a named batch's worker gets no grant" \
  '[[ "$nodesigns_out" != *CONFIG_READ_DESIGNS* ]] && [ "$(jq "[.permissions.additionalDirectories[] | select(endswith(\"/designs\"))] | length" "$T/ws-batch-nodesigns.json")" = 0 ] && ! jq -e "[.permissions.deny[] | select(contains(\"/designs/\"))] | length > 0" "$T/ws-batch-nodesigns.json" >/dev/null'

settings '`bash tests/run.sh`' '| Worker measuring commands | `npm exec measure` |'
check "DS-431 a measuring command in a runner form is allowed, and the runner stays closed to anything else" 'ok "npm exec measure" && no "npm exec other" "npm exec measure --more"'
settings '`bash tests/run.sh`' '| Worker read-only repos | `studia/web` |' "$(rows3 pr-open=yes pr-edit=yes pr-reply=yes pr-self-review-comment=yes)"
check "DS-431 AC2 with gh writes granted, one naming the listed repo is refused, by flag or by URL, and its own repo still works" \
  'no "gh pr comment 1 --repo studia/web --body x" "gh pr create --draft --repo studia/web --head b" "gh pr review https://github.com/studia/web/pull/1 --comment" && ok "gh pr comment 1 --repo acme/widgets --body x" "gh pr create --draft --repo acme/widgets --head b"'
SQ="'"
check "DS-431 AC2 every way gh takes the listed repo's name is refused" \
  'no "gh pr edit 1 --repo=studia/web" "gh pr edit 1 --repo studia/web --title x" "gh pr comment 1 -R studia/web -b x" "gh pr comment 1 -Rstudia/web -b x" "gh pr comment 1 --repo \"studia/web\" -b x" "gh pr comment 1 -R ${SQ}studia/web${SQ} -b x" \
      "gh pr comment 1 -R=studia/web -b x" "gh pr review 1 -cR studia/web -b x" "gh pr review 1 -cRstudia/web -b x" "gh pr edit \"--repo=studia/web\" --title x" \
      "gh pr edit 1 --repo https://github.com/studia/web?x=1 --title y" "gh pr edit 1 --repo \"https://github.com/studia/web#x\" --title y" "gh pr edit 1 --repo https://github.com/studia/web.git/ --title y" \
      "gh pr comment 1 --repo github.com/studia/web -b x" "gh pr edit https://github.com/studia/web/pull/1 --title x" "gh pr edit \"https://github.com/studia/web\" --title x" "gh pr create --draft --repo https://github.com/studia/web.git --head b" "gh pr create --draft --repo git@github.com:studia/web.git --head b"'
check "DS-431 a title naming the listed repo still runs" 'ok "gh pr create --draft --repo acme/widgets --title \"measure studia/web exclusions\" --body-file b.md" "gh pr edit 1 --title \"from studia/web\""'
settings '`bash tests/run.sh`' '| Worker read-only repos | `acme/widget` `cme/widgets` |' "$(rows3 pr-open=yes pr-edit=yes pr-reply=yes pr-self-review-comment=yes)"
check "DS-431 AC2 a listed name inside this repo's own does not refuse its gh writes" \
  'ok "gh pr create --draft --repo acme/widgets --head b" "gh pr comment 1 --repo=acme/widgets -b x" "gh pr edit 1 -R acme/widgets --title x" "gh pr review https://github.com/acme/widgets/pull/1 --comment" "gh pr edit https://github.com/acme/widgets/pull/1 --title x" && no "gh pr edit 1 --repo acme/widget" "gh pr edit 1 --repo cme/widgets"'
settings '`bash tests/run.sh`' '| Worker read-only repos | `acme/widgets` |' "$(rows3 pr-open=yes pr-edit=yes pr-reply=yes pr-self-review-comment=yes)"
check "DS-431 AC2 a repo listing itself keeps its gh writes and is warned, and its clone stays read-only" \
  '[ $rc -eq 0 ] && [[ "$out" == *"CONFIG_WARN: §4 Worker read-only repos item \"acme/widgets\" is this repo"* ]] && ok "gh pr create --draft --repo acme/widgets --head b" "gh pr edit https://github.com/acme/widgets/pull/1 --title x" && denies "Edit(/$HOME/.desk-autopilot/acme__widgets/ref/acme__widgets/**)"'

# ---- DS-426: a §4 Live reads row is the pass's, run on the host; a worker's settings do not change with it
settings '`bash tests/run.sh`'; cp "$T/ws.json" "$T/ws-noreads.json"
settings '`bash tests/run.sh`' '| Live reads | `gateway-models: aws ssm get-parameter --name /gw/key --with-decryption` |'
check "DS-426 AC4 a Live reads row grants a worker nothing: its permissions are the same with and without it" \
  '[ $rc -eq 0 ] && [ "$(jq -S .permissions "$T/ws.json")" = "$(jq -S .permissions "$T/ws-noreads.json")" ]'
check "DS-426 AC4 and no allow rule names the entry, its command or aws" \
  '! jq -r ".permissions.allow[]" "$T/ws.json" | grep -qE "gateway-models|ssm|^Bash\(aws"'

# The memory lever (config §3b Phase 0 levers): on, auto-memory is off and the memory folder is neither
# granted nor writable; off, the folder is granted as before.
MEM="$HOME/.claude/projects/$(printf '%s' "$T/repo" | tr -c 'A-Za-z0-9' '-')/memory"; mkdir -p "$MEM"
lever3b(){ printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `%s` |\n' "$1"; }
settings '`bash tests/run.sh`' '' "$(lever3b memory)"
check "DS-452 AC1 memory lever on: auto-memory is off" '[ $rc -eq 0 ] && [ "$(jq -c .autoMemoryEnabled "$T/ws.json")" = false ]'
check "DS-452 AC1 memory lever on: the memory folder is not granted, and writing it is denied" '! readable "$MEM" && denies "Edit(/$MEM/**)"'
settings '`bash tests/run.sh`' '' "$(lever3b codex)"
check "DS-452 AC5 memory lever off: auto-memory is left as it is" '[ $rc -eq 0 ] && [ "$(jq -c .autoMemoryEnabled "$T/ws.json")" = null ]'
check "DS-452 AC5 memory lever off: the memory folder is granted, and not denied" 'readable "$MEM" && ! denies "Edit(/$MEM/**)"'
export CLAUDE_CONFIG_DIR="$HOME/.claude-logins/b"
settings '`bash tests/run.sh`' '' "$(lever3b codex)"
unset CLAUDE_CONFIG_DIR
check "DS-463 AC8 a worker on another login is granted the default login's memory folder" '[ $rc -eq 0 ] && readable "$MEM"'

# The codex lever, under §3 codex-review yes: on, desk-codex is allowed and a direct codex call may not
# pass a model, profile or output file; off, codex is allowed and denied as it always was.
settings '`bash tests/run.sh`' '' "$(rows3 codex-review=yes)"; cp "$T/ws.json" "$T/ws-codex-off.json"
check "DS-445 AC7 codex lever off: desk-codex is not allowed, and codex keeps its rules" \
  '[ $rc -eq 0 ] && no "desk-codex probe" && ok "codex exec --sandbox read-only --skip-git-repo-check '"'x'"'" "codex exec --sandbox read-only -m gpt-5 '"'x'"'" && no "codex exec --sandbox workspace-write '"'x'"'"'
check "DS-1933 AC3 codex lever off: a worker's settings allow the review's Codex call (test_codex_refusals.mjs runs it)" \
  'ok "node $B/codex-exec.mjs review '"'x'"'" "node $B/codex-exec.mjs review --cd $T/repo '"'x'"'"'
# Every bare probe install.sh and the skills give turns hooks off, and a worker may run it as written.
PROBES="$(cat "$SRC/install.sh" "$SRC"/skills/*/SKILL.md "$SRC"/skills/*/references/*.md | grep -oE 'codex exec [^"\]*\\?"Reply with exactly: CODEX_OK\\?"' | tr -d '\\')"
probesOk(){ local p; [ "$(grep -c . <<< "$PROBES")" = 3 ] || { out="found: $PROBES"; return 1; }
  while IFS= read -r p; do [[ "$p" == *" --disable hooks "* ]] && ok "$p" </dev/null || { out="not covered: $p"; return 1; }; done <<< "$PROBES"; }
check "DS-1927 AC5 codex lever off: every bare codex probe carries --disable hooks and is allowed" 'probesOk'
# A review's lever-off probe is codex-exec.mjs review, which turns hooks off itself; <desk bin> is this install's.
REVIEW_PROBES="$(cat "$SRC"/skills/*/references/*.md | grep -oE "/codex-exec\.mjs review 'Reply with exactly: CODEX_OK'")"
reviewProbesOk(){ local p; [ "$(grep -c . <<< "$REVIEW_PROBES")" = 4 ] || { out="found: $REVIEW_PROBES"; return 1; }
  while IFS= read -r p; do ok "node $B$p" </dev/null || return 1; done <<< "$REVIEW_PROBES"; }
check "DS-1935 AC2 codex lever off: every review probe is allowed as written" 'reviewProbesOk'
settings '`bash tests/run.sh`' "$(lever3b codex)" "$(rows3 codex-review=yes)"
check "DS-1927 AC5 codex lever on: the same" 'probesOk'
check "DS-445 AC6 codex lever on: every codex deny rule the lever off has is kept" \
  '[ $rc -eq 0 ] && jq -e --slurpfile off "$T/ws-codex-off.json" "(\$off[0].permissions.deny - .permissions.deny) == []" "$T/ws.json" >/dev/null'
check "DS-445 AC6 codex lever on: exactly the model, profile and output deny rules are added" \
  'jq -e --slurpfile off "$T/ws-codex-off.json" "[(.permissions.deny - \$off[0].permissions.deny)[] | sub(\"^Bash\\\\(.*codex\"; \"\")] | unique == ([\" * -m*)\", \" *--model*)\", \" * -p*)\", \" *--profile*)\", \" * -o*)\", \" *--output-last-message*)\", \" * -c*)\"] | sort)" "$T/ws.json" >/dev/null && denies "Bash(codex * -m*)"'
check "DS-445 codex lever on: the only allow rules added are desk-codex" \
  'jq -e --slurpfile off "$T/ws-codex-off.json" "(.permissions.allow - \$off[0].permissions.allow) | length > 0 and all(test(\"desk-codex\"))" "$T/ws.json" >/dev/null'
check "DS-445 codex lever on: desk-codex runs by name, installed path and module" \
  'ok "desk-codex probe" "desk-codex refuter '"'x'"'" "$HOME/.local/bin/desk-codex finder --cd $T/repo '"'x'"'" "node $B/desk-codex.mjs settings" "codex exec --sandbox read-only --skip-git-repo-check '"'x'"'"'
check "DS-445 AC6 codex lever on: a direct call with a model, profile, output file, config or other sandbox is refused" \
  'no "codex exec --sandbox read-only -m gpt-5 '"'x'"'" "codex exec --sandbox read-only --model=gpt-5 '"'x'"'" "codex exec --sandbox read-only -p fast '"'x'"'" \
      "codex exec --sandbox read-only --profile fast '"'x'"'" "codex exec --sandbox read-only -o out.txt '"'x'"'" "codex exec --sandbox read-only --output-last-message out.txt '"'x'"'" \
      "codex exec --sandbox read-only -c model=x '"'x'"'" "codex exec --sandbox read-only -cmodel=x '"'x'"'" "codex exec --sandbox workspace-write '"'x'"'"'
# The CODEX_HOME rule itself refuses each command, not a missing allow rule: under allow rules wide
# enough to admit it, it is refused while the rule is there and allowed once the rule is taken out.
codexHome(){ local c w="$T/ws-wide.json" o="$T/ws-wide-nodeny.json"
  jq '.permissions.allow += ["Bash(*desk-codex*)", "Bash(*codex exec --sandbox read-only*)", "Bash(export *)"]' "$T/ws.json" > "$w"
  jq '.permissions.deny -= ["Bash(*CODEX_HOME=*)"]' "$w" > "$o"
  no "$@" || return 1
  for c in "$@"; do
    [ "$(node "$T/match.mjs" "$w" bash "$c")" = refused ] && [ "$(node "$T/match.mjs" "$o" bash "$c")" = allow ] || { out="not refused by the CODEX_HOME rule: $c"; return 1; }
  done; }
check "DS-470 AC7 a codex call with a CODEX_HOME of the worker's own choosing is refused" \
  'codexHome "CODEX_HOME=$HOME/.codex-logins/b desk-codex probe" "env CODEX_HOME=/x desk-codex refuter '"'x'"'" \
      "export CODEX_HOME=/x" "CODEX_HOME=/x codex exec --sandbox read-only --skip-git-repo-check '"'x'"'" "CODEX_HOME=/x node $B/desk-codex.mjs finder '"'x'"'"'
settings '`bash tests/run.sh`' '' "$(rows3 codex-review=yes)"
check "DS-470 AC7 with the codex lever off too" 'codexHome "CODEX_HOME=/x codex exec --sandbox read-only '"'x'"'"'

# DS-576: the self-review posts through review-post.mjs, under §3 pr-self-review-comment, and a
# gh login variable in front of anything is refused by its own deny rule.
RP="42 --repo acme/widgets --body-file desk-review.md"
settings '`bash tests/run.sh`' '' "$(rows3 pr-self-review-comment=yes)"
check "DS-576 AC8 review-post.mjs is allowed by module and by node, granted" 'ok "node $B/review-post.mjs $RP" "$B/review-post.mjs $RP" "gh pr review $RP --comment"'
ghLogin(){ local c w="$T/ws-wide.json" o="$T/ws-wide-nodeny.json"
  jq '.permissions.allow += ["Bash(*gh pr review*)", "Bash(*review-post.mjs*)", "Bash(export *)"]' "$T/ws.json" > "$w"
  jq '.permissions.deny -= [.permissions.deny[] | select(test("^Bash\\(\\*(GH|GITHUB)_[A-Z_]*=\\*\\)$"))]' "$w" > "$o"
  no "$@" || return 1
  for c in "$@"; do
    [ "$(node "$T/match.mjs" "$w" bash "$c")" = refused ] && [ "$(node "$T/match.mjs" "$o" bash "$c")" = allow ] || { out="not refused by a gh login rule: $c"; return 1; }
  done; }
check "DS-576 AC8 a GH_CONFIG_DIR or gh token prefix is still refused" \
  'ghLogin "GH_CONFIG_DIR=/x gh pr review $RP --comment" "GH_TOKEN=x gh pr review $RP --comment" "env GITHUB_TOKEN=x gh pr review $RP --comment" \
      "GH_CONFIG_DIR=/x node $B/review-post.mjs $RP" "export GH_CONFIG_DIR=/x"'
settings '`bash tests/run.sh`' '' "$(rows3 pr-self-review-comment=no)"
check "DS-576 AC8 review-post.mjs is refused where §3 pr-self-review-comment is not yes" 'no "node $B/review-post.mjs $RP" "$B/review-post.mjs $RP"'

# DS-1548: a worker refreshes its PR body through pr-body.mjs, under §3 pr-edit: the swap writes the
# live body to a file with no shell redirect, and every step after it is already allowed.
PB="$T/repo/pr-body.md"
settings '`bash tests/run.sh`' '' "$(rows3 pr-edit=yes)"
check "DS-1548 AC2 pr-body.mjs swap and write are allowed where §3 pr-edit is yes" \
  'ok "node $B/pr-body.mjs swap 42 $T/repo/desk-section.md $PB --repo acme/widgets" "node $B/pr-body.mjs write 42 $PB --repo acme/widgets"'
check "DS-1548 AC5 the edit's other steps are allowed too" 'ok "node $B/closing-keywords.mjs $PB" "gh pr view 42 --repo acme/widgets --json body"'
settings '`bash tests/run.sh`' '' "$(rows3 pr-edit=no)"
check "DS-1548 AC2 pr-body.mjs is refused where §3 pr-edit is not yes" 'no "node $B/pr-body.mjs swap 42 $T/repo/desk-section.md $PB" "node $B/pr-body.mjs write 42 $PB"'
# pr-body.mjs runs gh pr edit itself, so a §4 Worker read-only repo is refused on its command line too.
settings '`bash tests/run.sh`' '| Worker read-only repos | `studia/web` |' "$(rows3 pr-edit=yes)"
check "DS-1548 pr-body.mjs naming a §4 Worker read-only repo is refused, and this repo's own still runs" \
  'no "node $B/pr-body.mjs write 42 $PB --repo studia/web" "node $B/pr-body.mjs swap 42 $T/repo/desk-section.md $PB --repo studia/web" "node $B/pr-body.mjs write --repo studia/web 42 $PB" && ok "node $B/pr-body.mjs write 42 $PB --repo acme/widgets"'

# issue-1559: desk-review's desk-script calls read `node <desk bin>/<script>`, and a worker resolves
# <desk bin> to the desk bin path (no CLAUDE_PLUGIN_ROOT in a worker). Each call so resolved is allowed
# where its row is granted. The `${CLAUDE_PLUGIN_ROOT:-…}` spelling never is: Claude Code refuses a
# command holding `${` whatever the rules say.
DESK_BIN_CALLS=()
while IFS= read -r l; do DESK_BIN_CALLS+=("${l//<desk bin>/$B}"); done < <(grep -h '^node <desk bin>/' "$SRC"/skills/desk-review/references/*.md)
settings '`bash tests/run.sh`' '' "$(rows3 pr-self-review-comment=yes codex-review=yes)"
check "issue-1559 desk-review's four <desk bin> calls are read (${#DESK_BIN_CALLS[@]})" '[ "${#DESK_BIN_CALLS[@]}" -eq 4 ]'
check "issue-1559 each <desk bin> call, resolved, is allowed to a worker" 'ok "${DESK_BIN_CALLS[@]}"'

# Workers drop the repo's .claude/settings.local.json, so a §5 AI attribution of forbidden turns
# Claude Code's trailer off in the worker's own settings.
attr5(){ printf '\n## 5. Conventions\n| Field | Value |\n|---|---|\n| AI attribution | %s |\n' "$1"; }
settings '`bash tests/run.sh`' '' "$(attr5 '`forbidden`')"
check "DS-610 AC1 forbidden: attribution has empty commit and PR text and no session URL" \
  '[ $rc -eq 0 ] && [ "$(jq -c .attribution "$T/ws.json")" = "{\"commit\":\"\",\"pr\":\"\",\"sessionUrl\":false}" ]'
settings '`bash tests/run.sh`' '' "$(attr5 '`allowed`')"
check "DS-610 AC2 allowed: no attribution key" '[ $rc -eq 0 ] && [ "$(jq -c .attribution "$T/ws.json")" = null ]'
settings '`bash tests/run.sh`' '' "$(attr5 '`TODO` (`forbidden` or `allowed`)')"
check "DS-610 AC3 TODO: no attribution key" '[ $rc -eq 0 ] && [ "$(jq -c .attribution "$T/ws.json")" = null ]'
settings '`bash tests/run.sh`'
check "DS-610 AC3 unset: no attribution key" '[ $rc -eq 0 ] && [ "$(jq -c .attribution "$T/ws.json")" = null ]'

# DS-1503 AC2 (fix try 5): where a base merge has fixes to run (config-schema.mjs mergeFixRows), a
# ticket's worker may not bring the base in with gh pr update-branch, whatever §3 pr-update-branch says.
upd3(){ printf '\n## 3. Permissions\n| Key | Capability | Recommended | Your setting |\n|---|---|---|---|\n| `pr-update-branch` | Update branch | `yes` | `yes` |\n'; }
denies(){ jq -e --arg r "$1" '.permissions.deny | index($r)' "$T/ws.json" >/dev/null 2>&1; }
settings '`bash tests/run.sh`' '' "$(upd3)"
check "DS-1503 no fix rows set: §3 pr-update-branch yes still grants gh pr update-branch" '[ $rc -eq 0 ] && allows "Bash(gh pr update-branch:*)"'
settings '`bash tests/run.sh`' '| Format | `node fmt.mjs --fix` |' "$(upd3)"
check "DS-1503 AC2 §4 Format set: gh pr update-branch denied though §3 says yes, and no CONFIG_DENIED line for it" \
  '[ $rc -eq 0 ] && ! allows "Bash(gh pr update-branch:*)" && denies "Bash(gh pr update-branch:*)" && [[ "$out" != *"CONFIG_DENIED: "*"update-branch"* ]]'
settings '`bash tests/run.sh`' '| Codegen | `node gen.mjs` |
| Checks a format or codegen run fixes | `Static checks: codegen` |' "$(upd3)"
check "DS-1503 AC2 §4 Codegen set and a check mapped to codegen: gh pr update-branch denied" '[ $rc -eq 0 ] && ! allows "Bash(gh pr update-branch:*)" && denies "Bash(gh pr update-branch:*)"'
settings '`bash tests/run.sh`' '| Codegen | `node gen.mjs` |' "$(upd3)"
check "DS-1503 §4 Codegen set but no check mapped to codegen: gh pr update-branch still granted" '[ $rc -eq 0 ] && allows "Bash(gh pr update-branch:*)"'

echo "worker-settings: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
