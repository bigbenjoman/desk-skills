#!/usr/bin/env bash
# suite: pass: spawns (screenshot captures and uploads, follow-step checkers, the ledger levers, asks, worker models)
# layer: L3
# budget: 390 DS-1858 (324 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
# pass.mjs on drafts under review whose screenshots are missing or waiting: capture tries and uploads
# (crashed, throttled, signed out, the PR page changed, or saved with no marker). Then follow-step
# checkers on merged tickets, a config row the pass cannot read, the ledger and ledger-record levers,
# the ask ledger, question handling, and the worker-model lever. The fifth of five parts of the old
# tests/test_pass_spawns.sh, after it, tests/test_pass_spawns_cloud.sh, tests/test_pass_spawns_recovery.sh
# and tests/test_pass_spawns_files.sh. Runs the real pass.mjs, queue.mjs, harvest.mjs, batch-state.mjs,
# briefing.mjs, ticket-facts.mjs and answer.mjs with stub claude, gh, desk-jira, upload-images,
# setup-worktree and spawn-worker (tests/pass_setup.sh, via tests/pass_spawns_setup.sh). Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_spawns_setup.sh
. "$(dirname "$0")/pass_spawns_setup.sh"
# The cases below start where the opening sections left the suite: X-1's batch with its running X-9,
# which the worker-model cases free so that their three tickets fit under the repo's worker cap.
spawns_after_opening

# ---- Screenshots on drafts under review: capture tries and uploads. PRs are fr_gh's, each made by frx
# (tests/pass_setup.sh). Each worker started is a line in $T/spawns.
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; else echo "\$1 \${AUTOPILOT_TASK:-}" >> "$T/spawns"; echo "[spawn] ticket=\$1"; fi
EOF
printf '#!/bin/sh\necho %s\n' "'[{\"sessionId\": \"live-1\"}]'" > "$T/stub/claude"
fr_gh; config_r

# ---- DS-379: a clean, green draft whose body has `_drag <file>_` cells with no screenshot file goes to a
# capture worker, once; still missing after it, the person gets the screens and why. dragbody <n> <body>.
dragbody(){ node -e 'const fs = require("fs"); const [f, b] = process.argv.slice(1); const j = JSON.parse(fs.readFileSync(f, "utf8")); j.body = b; fs.writeFileSync(f, JSON.stringify(j));' "$T/fr/$1.json" "$2"; }
node -e 'const fs = require("fs"); const [a, b] = process.argv.slice(1); const row = "| `pr-ready` | Undraft PRs | `yes` | `yes` |";
  fs.writeFileSync(b, fs.readFileSync(a, "utf8").replace(row, `${row}\n| \`pr-images\` | Upload PR screenshots | \`yes\` | \`yes\` |`));' "$T/config-r.md" "$T/config-s.md"
export DESK_CONFIG="$T/config-s.md" DESK_QUEUE="$T/queue-s.json" DESK_AUTOPILOT_STATE="$T/state-s"
mkdir -p "$T/state-s/logs" "$T/state-s/images/S-3"; : > "$T/state-s/images/S-3/s-3-after.png"
q init s; q set-batch concurrency=5
for k in 1 2 3; do q add "S-$k"; q set "S-$k" state=done lane=A "branch=fix/S-$k" "result.pr=76$k" images_uploaded=none; frx "76$k" "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody "76$k" "Before | After
_drag s-$k-before.png_ | _drag s-$k-after.png_"; done
q set S-2 'fix_tries=[{"try":1,"head":"'"$H1"'","kind":"capture","what":"take 2 screenshot(s) never taken"}]' \
  'fix={"try":1,"of":1,"pr":762,"head":"'"$H1"'","kind":"capture","what":"take 2","files":["s-2-before.png","s-2-after.png"],"finished":"x"}' \
  'result.summary=pr=762 jira=Done said=s-2-before.png: the page needs a signed-in admin; s-2-after.png: same'
# S-3: its worker took both, but config §3 pr-images was not yes when it finished. While the row stays
# at ask (this first pass, config-a) they wait for the person; at yes (the next pass) the pass uploads them.
: > "$T/state-s/images/S-3/s-3-before.png"; q set S-3 images_uploaded=null images_reported=true
node -e 'const fs = require("fs"); const [a, b] = process.argv.slice(1);
  fs.writeFileSync(b, fs.readFileSync(a, "utf8").replace(/^\| `pr-images` .*$/m, "| `pr-images` | Upload PR screenshots | `yes` | `ask` |"));' "$T/config-s.md" "$T/config-a.md"
: > "$T/spawns"; : > "$T/uploads"; : > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-a.md" node "$B/pass.mjs" 2>&1)
check "DS-379 AC1 cells with no screenshot file send the draft to a capture worker, naming the files" \
  '[ "$(field S-1 state)" = "\"triaged\"" ] && [ "$(field S-1 fix | jq -c "[.kind, .pr, .files]")" = "[\"capture\",761,[\"s-1-before.png\",\"s-1-after.png\"]]" ] && echo "$out" | grep -qF "capture try: S-1 requeued for PR #761 — take 2 screenshot(s) never taken: s-1-before.png, s-1-after.png"'
check "DS-379 AC1 and nothing is put to the person, and it is not undrafted" \
  '! echo "$out" | grep -q "S-1: DRAFT" && [ "$(field S-1 stuck)" = null ] && ! grep -q "^pr ready 761" "$T/gh-calls"'
check "DS-379 AC1 the capture try is not one of the fix tries" '[ "$(field S-1 fix_tries | jq -c "[.[].kind]")" = "[\"capture\"]" ]'
check "DS-379 AC3 still missing after the capture try, it is the person's, naming each screen and why" \
  '[ "$(field S-2 state)" = "\"done\"" ] && [ "$(field S-2 stuck.why | jq -r .)" = "2 screenshot(s) still not taken after a capture try: s-2-before.png, s-2-after.png; the capture try said: s-2-before.png: the page needs a signed-in admin; s-2-after.png: same" ] && echo "$out" | grep -qF "S-2: STUCK — PR #762: 2 screenshot(s) still not taken"'
check "DS-379 AC4 screenshots taken but not approved for upload wait for the person while the row is ask" \
  '[ "$(field S-3 state)" = "\"done\"" ] && [ "$(field S-3 fix)" = null ] && ! grep -q "^763 " "$T/uploads" && echo "$out" | grep -qF "S-3: DRAFT — PR #763 stays draft: 2 screenshot cell(s) left: s-3-before.png, s-3-after.png, whose files are saved, but config §3 pr-images leaves their upload to a person"'
: > "$T/upload-fills"; out=$(node "$B/pass.mjs" 2>&1); rm -f "$T/upload-fills"
check "DS-2013 once the row is yes, the pass uploads the screenshots that waited for approval, with nothing for the person" \
  '[ "$(grep -c "^763 $T/state-s/images/S-3/*$" "$T/uploads")" = 1 ] && [ "$(field S-3 images_uploaded)" = true ] && ! echo "$out" | grep -q "S-3: DRAFT"'
check "DS-379 AC1 the capture worker's task is to take them and print AUTOPILOT_IMAGES" \
  'grep -q "^S-1 .*Your task is the capture try on PR #761.*print AUTOPILOT_IMAGES" "$T/spawns" && grep -q "^- s-1-after.png$" "$T/state-s/briefings/S-1.md"'
# Its worker took both: the next pass uploads them into the body (the stub swaps the cells) and undrafts it.
mkdir -p "$T/state-s/images/S-1"; : > "$T/state-s/images/S-1/s-1-before.png"; : > "$T/state-s/images/S-1/s-1-after.png"
said1='[all taken] each at 1440 px wide, signed in as the seeded admin with the demo workspace selected, the onboarding banner dismissed and the side panel open, so the before and after frames line up row for row in the body'
say "AUTOPILOT_IMAGES: $T/state-s/images/S-1/" "AUTOPILOT_DONE: pr=761 jira=Done said=$said1" > "$T/state-s/logs/S-1.log"
q set S-1 state=running session_id=gone; dragbody 761 "Before | After
<img alt=\"s-1-before\" src=\"https://github.com/user-attachments/assets/1\"> | <img alt=\"s-1-after\" src=\"https://github.com/user-attachments/assets/2\">"
: > "$T/uploads"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-379 AC2 what the capture worker took is uploaded into the PR's body, and it leaves draft" \
  'grep -qx "761 $T/state-s/images/S-1/" "$T/uploads" && [ "$(field S-1 images_uploaded)" = true ] && grep -q "^pr ready 761" "$T/gh-calls"'
check "DS-379 AC3 what a capture worker said is kept whole, past the summary's 200 characters, even opening with a bracket" \
  '[ "$(field S-1 state)" = "\"done\"" ] && [ "$(field S-1 result.done.said | jq -r .)" = "$said1" ] &&[ "$(field S-1 result.summary | jq -r . | wc -c | tr -d " ")" -le 201 ]'

# ---- DS-492: an upload that leaves cells goes to whatever fills them, with nothing put to the person,
# and a body with no cell left leaves draft however the upload ended.
: > "$T/spawns"
mixed='Before | After
<img alt="s-4-before" src="https://github.com/user-attachments/assets/4"> | _drag s-4-after.png_

```evidence
s-4-after.png | after | /x | 1280
```'
printf '| Evidence workflow | `pr-evidence.yml` |\n' >> "$T/config-s.md"
q add S-4; q set S-4 state=running session_id=gone lane=A branch=fix/S-4 result.pr=764; frx 764 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 764 "$mixed"
mkdir -p "$T/state-s/images/S-4"; : > "$T/state-s/images/S-4/s-4-before.png"
say "AUTOPILOT_IMAGES: $T/state-s/images/S-4/" "AUTOPILOT_DONE: pr=764 jira=Done" > "$T/state-s/logs/S-4.log"
printf '%s\n' '[upload] done: 1 image(s) in the body, 1 placeholder(s) left' > "$T/upload-left"
: > "$T/uploads"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-492 AC1 what is on disk is uploaded and what the workflow takes is started, in one pass" \
  'grep -qx "764 $T/state-s/images/S-4/" "$T/uploads" && [ "$(field S-4 images_uploaded)" = "\"partial\"" ] && grep -q "^workflow run pr-evidence.yml --repo acme/widgets --ref main -f pr=764$" "$T/gh-calls"'
check "DS-492 AC1 and nothing is put to the person while it runs" \
  '[ "$(field S-4 undraft.call)" = "\"evidence\"" ] && ! echo "$out" | grep -q "S-4: DRAFT" && ! echo "$out" | grep -q "S-4: image upload" && ! grep -q "^pr ready 764" "$T/gh-calls"'
check "DS-492 AC1 the upload is reported as advanced, naming the cells left for the undraft step" \
  'echo "$out" | grep -qF "S-4 images → #764, 1 cell(s) left for the undraft step"'
rm -f "$T/upload-left"
dragbody 764 "Before | After
<img alt=\"s-4-before\" src=\"https://github.com/user-attachments/assets/4\"> | <img alt=\"s-4-after\" src=\"https://github.com/user-attachments/assets/5\">"
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-492 AC2 every cell filled, the next pass takes it out of draft though the upload was partial" \
  '[ "$(field S-4 images_uploaded)" = "\"partial\"" ] && grep -q "^pr ready 764" "$T/gh-calls"'
# S-5: an upload that matched no cell at all is partial, and never a person's: its cell goes to the undraft step.
q add S-5; q set S-5 state=running session_id=gone lane=A branch=fix/S-5 result.pr=765; frx 765 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 765 "_drag s-5.png_"
mkdir -p "$T/state-s/images/S-5"; : > "$T/state-s/images/S-5/other.png"
say "AUTOPILOT_IMAGES: $T/state-s/images/S-5/" "AUTOPILOT_DONE: pr=765 jira=Done" > "$T/state-s/logs/S-5.log"
printf '%s\n' '[upload] uploaded, but found no _drag placeholders matching the files' > "$T/upload-left"
out=$(node "$B/pass.mjs" 2>&1); rm -f "$T/upload-left"
check "DS-492 an upload that matched no cell is partial, never re-uploaded, and not put to the person" \
  '[ "$(field S-5 images_uploaded)" = "\"partial\"" ] && echo "$out" | grep -q "S-5: image upload to PR #765 placed no image: none of its files matches a cell in the body — .*nothing is re-uploaded, and any cell left goes to the undraft step$" && ! echo "$out" | grep -q "INCOMPLETE"'
# S-5 stays running with a session the registry does not list, left running only while its log is
# under two minutes old (advance.mjs FRESH_LOG_MS), so it is resumed or parked at whichever run the
# machine's speed takes it past that age, and compare_pass.sh's same-tree replay differs on it. Its
# check is done: it leaves the queue.
q drop S-5
# S-9: every before/after pair is byte for byte the same, so the body has no table: nothing to upload,
# images_uploaded=none, and nothing for the person.
q add S-9; q set S-9 state=running session_id=gone lane=A branch=fix/S-9 result.pr=769; frx 769 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 769 "No visual change: every before/after pair is identical."
mkdir -p "$T/state-s/images/S-9"; for v in desktop mobile; do printf 'same-%s' "$v" > "$T/state-s/images/S-9/before-$v.png"; printf 'same-%s' "$v" > "$T/state-s/images/S-9/after-$v.png"; done
say "AUTOPILOT_IMAGES: $T/state-s/images/S-9/" "AUTOPILOT_DONE: pr=769 jira=Done" > "$T/state-s/logs/S-9.log"
ups=$(grep -c . "$T/uploads" 2>/dev/null || echo 0)
out=$(node "$B/pass.mjs" 2>&1)
check "identical before/after pairs record images_uploaded=none, with no upload and nothing for the person" \
  '[ "$(field S-9 images_uploaded)" = "\"none\"" ] && [ "$(grep -c . "$T/uploads" 2>/dev/null || echo 0)" = "$ups" ] && ! echo "$out" | grep -q "S-9.*INCOMPLETE\|S-9: image upload"'
# S-6: an evidence workflow that cannot start asks for it to be run, never for an upload.
q add S-6; q set S-6 state=done lane=A branch=fix/S-6 result.pr=766 images_uploaded=none; frx 766 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 766 "$mixed"
: > "$T/wf-refuse-766"; out=$(node "$B/pass.mjs" 2>&1); rm -f "$T/wf-refuse-766"
check "DS-492 an evidence workflow that could not start asks for its run, not an upload" \
  'echo "$out" | grep -qF "S-6: DRAFT — PR #766 stays draft: its evidence workflow \`pr-evidence.yml\` could not start: HTTP 502: Bad Gateway. Run \`gh workflow run pr-evidence.yml -f pr=766\`" && ! echo "$out" | grep "S-6: DRAFT" | grep -q upload'
# S-7: the person's done recorded no cell left (undraft `filled`, its capture stuck cleared): the next
# pass undrafts it. S-8, the same but put back to draft by a person, stays held.
for k in 7 8; do q add "S-$k"; q set "S-$k" state=done lane=A "branch=fix/S-$k" "result.pr=76$k" images_uploaded=none stuck=null \
  'fix_tries=[{"try":1,"head":"'"$H1"'","kind":"capture","what":"take 1"}]' 'undraft={"call":"filled","why":"no screenshot cell is left in its body","action":null,"pr":76'"$k"'}'
  frx "76$k" "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody "76$k" 'Before | After
<img alt="a" src="https://github.com/user-attachments/assets/7"> | <img alt="b" src="https://github.com/user-attachments/assets/8">'; done
printf '2026-11-06T10:00:00Z\tben\n' > "$T/fr/768.events"
: > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-492 AC4 a draft the person's done recorded as filled is taken out of draft by the next pass" \
  'grep -q "^pr ready 767" "$T/gh-calls" && [ "$(field S-7 undraft.call)" = "\"ready\"" ]'
check "DS-492 AC4 negative control: put back to draft by a person, it stays held" \
  '! grep -q "^pr ready 768" "$T/gh-calls" && [ "$(field S-8 undraft.call)" = "\"held\"" ]'

# ---- DS-429: an upload that crashes keeps its whole output and is tried once more by a later pass,
# from the directory it was given, before its cells go to the person naming the saved log.
# P-1: a finished worker whose upload crashes; its fix round's log names no screenshots.
q add P-1; q set P-1 state=running session_id=gone lane=A branch=fix/P-1 result.pr=771; frx 771 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 771 '_drag p-1.png_'
mkdir -p "$T/state-s/images/P-1"; : > "$T/state-s/images/P-1/p-1.png"
say "AUTOPILOT_IMAGES: $T/state-s/images/P-1/" "AUTOPILOT_DONE: pr=771 jira=Done" > "$T/state-s/logs/P-1.log"
# P-2: its upload already crashed once, on its own PR: the retry crashes too, and that is the last try.
q add P-2; q set P-2 state=done lane=A branch=fix/P-2 result.pr=772 'upload_crash={"pr":772,"dir":"'"$T/state-s/images/P-2/"'","tries":1,"log":"x"}'
frx 772 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 772 '_drag p-2.png_'; mkdir -p "$T/state-s/images/P-2"; : > "$T/state-s/images/P-2/p-2.png"
# P-3: its upload crashed once, but its body has no cell left (the crash came after the uploader's edit).
q add P-3; q set P-3 state=done lane=A branch=fix/P-3 result.pr=773 'upload_crash={"pr":773,"dir":"'"$T/state-s/images/P-3/"'","tries":1,"log":"x"}'
frx 773 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 773 '<img alt="p-3" src="https://github.com/user-attachments/assets/3">'; mkdir -p "$T/state-s/images/P-3"; : > "$T/state-s/images/P-3/p-3.png"
# P-5: its upload crashed once, and its retry finds the shared browser profile in use.
q add P-5; q set P-5 state=done lane=A branch=fix/P-5 result.pr=775 'upload_crash={"pr":775,"dir":"'"$T/state-s/images/P-5/"'","tries":1,"log":"x"}'
frx 775 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 775 '_drag p-5.png_'; mkdir -p "$T/state-s/images/P-5"; : > "$T/state-s/images/P-5/p-5.png"; : > "$T/upload-busy-775"
: > "$T/upload-crash"; : > "$T/uploads"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-429 a crashed upload whose body has no cell left is not uploaded again, and its record is cleared" \
  '! grep -q "^773 " "$T/uploads" && [ "$(field P-3 upload_crash)" = null ] && [ "$(field P-3 images_uploaded)" = true ]'
check "DS-429 the shared profile in use spends no try, and its cells wait for the next pass" \
  'grep -q "^775 " "$T/uploads" && [ "$(field P-5 upload_crash.tries)" = 1 ] && [ "$(field P-5 upload_crash.busy)" = true ] && [ "$(field P-5 undraft.call)" = "\"wait\"" ]'
check "DS-429 AC1 a crashed upload's whole output is saved, not just its last two lines" \
  'grep -q "^Error: profile locked$" "$T/state-s/images/P-1.upload.log" && grep -q "^Node.js v22.23.1$" "$T/state-s/images/P-1.upload.log"'
check "DS-429 AC1 and the failure line names that file" \
  'echo "$out" | grep -qF "P-1: image upload to PR #771 crashed (try 1 of 2), and the next pass tries it again; its whole output is saved in $T/state-s/images/P-1.upload.log"'
check "DS-429 a crash with a retry to come is not put to the person" \
  '[ "$(field P-1 undraft.call)" = "\"wait\"" ] && ! echo "$out" | grep -q "P-1: DRAFT" && ! grep -q "^pr ready 771" "$T/gh-calls"'
check "DS-429 a pass tries an upload once: the retry step does not run it again" '[ "$(grep -c "^771 " "$T/uploads")" = 1 ]'
check "DS-429 AC3 a retry that crashes too spends the tries, naming the saved log" \
  'grep -qx "772 $T/state-s/images/P-2/" "$T/uploads" && [ "$(field P-2 upload_crash.tries)" = 2 ] && echo "$out" | grep -qF "P-2: image upload to PR #772 crashed (try 2 of 2), and its cells go to the undraft step"'
check "DS-429 AC3 once spent, the person's item says the upload crashed and where its output is" \
  '[ "$(field P-2 undraft.call)" = "\"person\"" ] && echo "$out" | grep -qF "P-2: DRAFT — PR #772 stays draft: 1 screenshot cell(s) left: p-2.png, and desk'"'"'s upload of them crashed on 2 tries; its output is saved in $T/state-s/images/P-2.upload.log"'
# P-1 goes back to a fix worker, whose round's log has no AUTOPILOT_IMAGES line (the spawn clears images_dir).
rm -f "$T/upload-crash"; : > "$T/upload-fills"
q set P-1 state=running session_id=gone images_dir=null images_uploaded=null; say "AUTOPILOT_DONE: pr=771 jira=Done" > "$T/state-s/logs/P-1.log"
# P-4: its upload crashed on every try, and a later round (a capture worker's) names its screenshots again.
q add P-4; q set P-4 state=running session_id=gone lane=A branch=fix/P-4 result.pr=774 'upload_crash={"pr":774,"dir":"'"$T/state-s/images/P-4/"'","tries":2,"log":"x"}'
frx 774 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 774 '_drag p-4.png_'; mkdir -p "$T/state-s/images/P-4"; : > "$T/state-s/images/P-4/p-4.png"
say "AUTOPILOT_IMAGES: $T/state-s/images/P-4/" "AUTOPILOT_DONE: pr=774 jira=Done" > "$T/state-s/logs/P-4.log"
: > "$T/uploads"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-429 AC2 a later pass tries the crashed upload again from the ticket's images folder" \
  'grep -qx "771 $T/state-s/images/P-1/" "$T/uploads" && [ "$(field P-1 images_uploaded)" = true ] && [ "$(field P-1 upload_crash)" = null ]'
check "DS-429 AC4 every cell filled by the retry, it is not put to the person and leaves draft" \
  '! echo "$out" | grep -q "P-1: DRAFT" && grep -q "^pr ready 771" "$T/gh-calls"'
check "DS-429 AC3 a spent upload is not tried again" '! grep -q "^772 " "$T/uploads" && [ "$(field P-2 undraft.call)" = "\"person\"" ]'
check "DS-429 a round that names its screenshots is uploaded though earlier tries were spent" \
  'grep -qx "774 $T/state-s/images/P-4/" "$T/uploads" && [ "$(field P-4 upload_crash)" = null ] && grep -q "^pr ready 774" "$T/gh-calls"'
rm -f "$T/upload-fills" "$T/upload-busy-775"

# ---- DS-675: the saved GitHub login expired: no upload is attempted and none goes to the person PR by
# PR; once it is signed in, the next pass uploads what waited.
signed="$(cat "$T/profile.github-session.json")"
printf '{"user":"t","cookies":[{"name":"user_session","domain":"github.com","expires":1}],"origins":[]}\n' > "$T/profile.github-session.json"
q add P-6; q set P-6 state=running session_id=gone lane=A branch=fix/P-6 result.pr=776; frx 776 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 776 '_drag p-6.png_'
mkdir -p "$T/state-s/images/P-6"; : > "$T/state-s/images/P-6/p-6.png"
say "AUTOPILOT_IMAGES: $T/state-s/images/P-6/" "AUTOPILOT_DONE: pr=776 jira=Done" > "$T/state-s/logs/P-6.log"
: > "$T/uploads"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-675 AC1 an expired login: the pass attempts no upload and spends no try" '! grep -q "^776 " "$T/uploads" && [ "$(field P-6 upload_crash)" = null ]'
check "DS-675 AC1 it waits in the queue naming the sign-in, and is not put to the person" \
  'echo "$out" | grep -qF "P-6 images → #776 wait in the machine'"'"'s upload queue: the GitHub login in $T/profile.github-session.json expired" && echo "$out" | grep -qF "until it is signed in: node ~/.claude/desk/bin/github-signin.mjs" && ! echo "$out" | grep -q "P-6: DRAFT"'
printf '%s\n' "$signed" > "$T/profile.github-session.json"
: > "$T/uploads"; : > "$T/upload-fills"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-675 AC2 signed in again, the next pass uploads what waited" 'grep -qx "776 $T/state-s/images/P-6/" "$T/uploads" && [ "$(field P-6 images_uploaded)" = true ]'
rm -f "$T/upload-fills"

# ---- DS-790: GitHub's PR page changed (exit 7 naming it): the upload spends no try, the PR stays in
# draft and is not put to the person, and no later upload runs till desk is installed again.
q add P-7; q set P-7 state=running session_id=gone lane=A branch=fix/P-7 result.pr=777; frx 777 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 777 '_drag p-7.png_'
mkdir -p "$T/state-s/images/P-7"; : > "$T/state-s/images/P-7/p-7.png"; : > "$T/upload-page-777"
say "AUTOPILOT_IMAGES: $T/state-s/images/P-7/" "AUTOPILOT_DONE: pr=777 jira=Done" > "$T/state-s/logs/P-7.log"
: > "$T/uploads"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-790 AC1 a page change spends no try and leaves the job in the queue" 'grep -q "^777 " "$T/uploads" && [ "$(field P-7 upload_crash)" = null ] && grep -qE "\"key\": ?\"P-7\"" "$T/desk/upload-queue.json"'
# #1982 AC2 reverses DS-790 AC3's hold: the PR leaves draft, saying its screenshots are queued with the
# upload broken, while the job stays queued for an install with a fix. (config-s has no pr-edit, so the
# body note is said as not written, and that holds no draft: no pass could write it.)
check "#1982 AC2 the PR leaves draft past the broken uploader, its job still queued, and is not put to the person" \
  'grep -q "^pr ready 777" "$T/gh-calls" && echo "$out" | grep -qF "P-7 images → #777 wait in the machine'"'"'s upload queue: desk'"'"'s screenshot uploader is broken: GitHub'"'"'s PR page changed" && echo "$out" | grep -qF "undraft: PR #777 (P-7) leaves draft with its screenshots queued: upload broken (" && echo "$out" | grep -qF "its body could not be given the names of the screenshots queued (config §3" && ! echo "$out" | grep -q "P-7: DRAFT"'
: > "$T/uploads"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-790 AC3 the next pass under the same install tries no upload and spends no try" '! grep -q "^777 " "$T/uploads" && [ "$(field P-7 upload_crash)" = null ] && grep -qE "\"key\": ?\"P-7\"" "$T/desk/upload-queue.json"'
# With pr-edit granted, the draft needs its body read for that note before it leaves draft, and gh fails that read alone.
node -e 'const fs = require("fs"); const [a, b] = process.argv.slice(1); const row = "| `pr-ready` | Undraft PRs | `yes` | `yes` |";
  fs.writeFileSync(b, fs.readFileSync(a, "utf8").replace(row, `${row}\n| \`pr-edit\` | Edit PR bodies | \`yes\` | \`yes\` |`));' "$T/config-s.md" "$T/config-e.md"
frx 777 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 777 '_drag p-7.png_'; q set P-7 undraft=null pr_status=null pr_unread=null
mv "$T/stub/gh" "$T/stub/gh-ok"
printf '#!/bin/sh\ncase "$*" in "pr view 777 "*"--json body") echo "HTTP 502: Bad Gateway" >&2; exit 1 ;; esac\nexec "%s" "$@"\n' "$T/stub/gh-ok" > "$T/stub/gh"; chmod +x "$T/stub/gh"
: > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-e.md" node "$B/pass.mjs" 2>&1); mv "$T/stub/gh-ok" "$T/stub/gh"
check "DS-1961 AC3 a draft whose body cannot be read for its queued screenshots stays draft and is kept as unread, with that read's reason" \
  '! grep -q "^pr ready 777" "$T/gh-calls" && echo "$out" | grep -qF "PR #777 (P-7) stays draft for now" && [ "$(field P-7 pr_unread.pr)" = 777 ] && [ "$(field P-7 pr_unread.why)" = "\"HTTP 502: Bad Gateway\"" ]'
# desk installed again with the fix: the install the pause recorded is no longer the one installed.
rm -f "$T/upload-page-777"; : > "$T/upload-fills"
node -e 'const f = process.argv[1]; const q = JSON.parse(require("fs").readFileSync(f, "utf8")); q.page.install = "/an/earlier/release/bin"; require("fs").writeFileSync(f, JSON.stringify(q))' "$T/desk/upload-queue.json"
: > "$T/uploads"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-790 AC4 installed again and the composer found: what waited is uploaded" 'grep -qE "^777 $T/state-s/images/P-7/?$" "$T/uploads" && [ "$(field P-7 images_uploaded)" = true ]'
check "DS-790 AC4 and the pause clears" 'grep -qE "\"page\": ?null" "$T/desk/upload-queue.json"'
rm -f "$T/upload-fills"

# ---- DS-674: a crash that filled cells spends no try, and a throttled stop spends none and waits for
# its retry_after. UC-1: one filled crash already recorded, three cells left, and each retry fills one
# then crashes. UC-2: one try spent, and its retry is throttled.
q add UC-1; q set UC-1 state=done lane=A branch=fix/UC-1 result.pr=791 'upload_crash={"pr":791,"dir":"'"$T/state-s/images/UC-1/"'","tries":1,"log":"x","filled":1}'
frx 791 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 791 '_drag uc-1a.png_ _drag uc-1b.png_ _drag uc-1c.png_'; mkdir -p "$T/state-s/images/UC-1"; for f in a b c; do : > "$T/state-s/images/UC-1/uc-1$f.png"; done
q add UC-2; q set UC-2 state=done lane=A branch=fix/UC-2 result.pr=792 'upload_crash={"pr":792,"dir":"'"$T/state-s/images/UC-2/"'","tries":1,"log":"x"}'
frx 792 "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody 792 '_drag uc-2.png_'; mkdir -p "$T/state-s/images/UC-2"; : > "$T/state-s/images/UC-2/uc-2.png"
: > "$T/upload-fillcrash-791"; echo 2099-01-01T00:00:00.000Z > "$T/upload-throttle-792"
: > "$T/uploads"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-674 AC1 a crash that filled a cell spends no try, and its cells wait rather than go to the person" \
  'grep -qx "791 $T/state-s/images/UC-1/" "$T/uploads" && [ "$(field UC-1 upload_crash.tries)" = 1 ] && [ "$(field UC-1 upload_crash.filled)" = 1 ] && [ "$(field UC-1 undraft.call)" = "\"wait\"" ] && echo "$out" | grep -qF "UC-1: image upload to PR #791 crashed after filling 1 cell(s), so it spends no try (1 of 2 spent), and the next pass tries it again"'
check "DS-674 AC3 a throttled upload spends no try and its cells wait for the back-off" \
  'grep -qx "792 $T/state-s/images/UC-2/" "$T/uploads" && [ "$(field UC-2 upload_crash.tries)" = 1 ] && [ "$(field UC-2 upload_crash.throttled)" = "\"2099-01-01T00:00:00.000Z\"" ] && [ "$(field UC-2 undraft.call)" = "\"wait\"" ] && echo "$out" | grep -qF "UC-2 images → #792 wait: GitHub'"'"'s rate limit throttled the upload, so it is tried again after 2099-01-01T00:00:00.000Z without counting a try"'
# UC-2's throttle set the machine's upload back-off (DS-673), so inside it no upload is tried, UC-1's included.
: > "$T/uploads"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-674 AC3 a throttled upload is not tried again before its retry_after, nor is any other inside the back-off" \
  '! grep -q "^792 " "$T/uploads" && ! grep -q "^791 " "$T/uploads" && [ "$(field UC-2 undraft.call)" = "\"wait\"" ] && [ "$(field UC-1 undraft.call)" = "\"wait\"" ] && ! echo "$out" | grep -q "UC-[12]: DRAFT"'
# The back-off ends: the queue's and UC-2's retry_after both lie in the past.
rm -f "$T/upload-throttle-792"; : > "$T/upload-fills"
node -e 'const f = process.argv[1]; const q = JSON.parse(require("fs").readFileSync(f, "utf8")); q.backoff.until = "2020-01-01T00:00:00.000Z"; require("fs").writeFileSync(f, JSON.stringify(q))' "$T/desk/upload-queue.json"
q set UC-2 'upload_crash={"pr":792,"dir":"'"$T/state-s/images/UC-2/"'","tries":1,"log":"x","throttled":"2020-01-01T00:00:00.000Z"}'
: > "$T/uploads"; out=$(node "$B/pass.mjs" 2>&1); rm -f "$T/upload-fills" "$T/upload-fillcrash-791"
check "DS-674 AC1 after a second crash that filled a cell, the next pass tries the upload again" \
  'grep -qx "791 $T/state-s/images/UC-1/" "$T/uploads" && [ "$(field UC-1 upload_crash.tries)" = 1 ] && [ "$(field UC-1 undraft.call)" = "\"wait\"" ] && ! echo "$out" | grep -q "UC-1: DRAFT"'
check "DS-674 AC3 once its retry_after has passed, the throttled upload is tried again" \
  'grep -qx "792 $T/state-s/images/UC-2/" "$T/uploads" && [ "$(field UC-2 upload_crash)" = null ] && [ "$(field UC-2 images_uploaded)" = true ]'

# ---- KAN-629: screenshots saved in the ticket's briefed directory by a worker that never printed
# AUTOPILOT_IMAGES are uploaded from that directory, not left to the person as files desk holds.
# K-1: a finished round with no marker; its body has the cell. K-2: the same, but its cells were filled
# by an earlier round's upload. K-3: a running worker with no marker yet. K-4: done before this fix, its
# draft's cells still left. K-5: done, its earlier upload partial (assets already on GitHub).
for k in 1 2 3 4 5; do mkdir -p "$T/state-s/images/K-$k"; : > "$T/state-s/images/K-$k/k-$k.png"; frx "78$k" "$H1" "$H1" 'p0=0 p1=0 p2=0'; dragbody "78$k" "_drag k-$k.png_"; done
dragbody 782 '<img alt="k-2" src="https://github.com/user-attachments/assets/2">'
for k in 1 2; do q add "K-$k"; q set "K-$k" state=running session_id=gone lane=A "branch=fix/K-$k"; say "AUTOPILOT_DONE: pr=78$k jira=Done" > "$T/state-s/logs/K-$k.log"; done
q add K-3; q set K-3 state=running session_id=live-1 lane=A branch=fix/K-3 result.pr=783 log_bytes=0; say "working" > "$T/state-s/logs/K-3.log"
q add K-4; q set K-4 state=done lane=A branch=fix/K-4 result.pr=784
q add K-5; q set K-5 state=done lane=A branch=fix/K-5 result.pr=785 images_uploaded=partial
: > "$T/upload-fills"; : > "$T/uploads"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "KAN-629 a finished round with no AUTOPILOT_IMAGES uploads the briefed screenshot directory" \
  'grep -qx "781 $T/state-s/images/K-1" "$T/uploads" && [ "$(field K-1 images_uploaded)" = true ] && ! echo "$out" | grep -q "K-1: DRAFT"'
check "KAN-629 negative control: a body with no cell left is not uploaded again from that directory" \
  '! grep -q "^782 " "$T/uploads" && [ "$(field K-2 images_uploaded)" = null ]'
check "KAN-629 negative control: a running worker with no marker may still be capturing, so nothing is uploaded" \
  '! grep -q "^783 " "$T/uploads" && [ "$(field K-3 images_uploaded)" = null ]'
check "KAN-629 a done draft whose cells desk holds the files for goes to the pass's upload, not the person" \
  'grep -qx "784 $T/state-s/images/K-4" "$T/uploads" && [ "$(field K-4 undraft.call)" = "\"upload\"" ] && [ "$(field K-4 images_uploaded)" = true ] && ! echo "$out" | grep -q "K-4: DRAFT"'
check "KAN-629 a partial upload is never sent again, and its cells stay with the person as before" \
  '! grep -q "^785 " "$T/uploads" && [ "$(field K-5 undraft.call)" = "\"person\"" ] && echo "$out" | grep -qF "K-5: DRAFT — PR #785 stays draft: 1 screenshot cell(s) left: k-5.png, whose files desk holds but could not put in the body"'
check "KAN-629 one upload a pass: the undraft step does not send K-1 again" '[ "$(grep -c "^781 " "$T/uploads")" = 1 ]'
: > "$T/uploads"; : > "$T/gh-calls"; out=$(node "$B/pass.mjs" 2>&1)
check "KAN-629 its cells filled, the next pass takes it out of draft with no second upload" \
  'grep -q "^pr ready 784" "$T/gh-calls" && ! grep -q "^784 " "$T/uploads"'
rm -f "$T/upload-fills"
for k in 1 2 3 4 5; do q set "K-$k" state=done session_id=null; dragbody "78$k" "no cell"; done

# DS-798: a merged ticket's follow step that only reads CI goes to a follow-step checker the pass starts,
# and the next pass records what it found, settles a step it passed and says so on the PR. The checker is
# the claude stub answering a prompt that opens as a follow-step checker's: FS-2's step fails, any other passes.
node -e 'const fs = require("fs"); const [src, dst] = process.argv.slice(1); fs.writeFileSync(dst, fs.readFileSync(src, "utf8").replace(/^(\| `pr-images` .*)$/m, "$1\n| `pr-self-review-comment` | Post the review | `yes` | `yes` |"))' "$T/config.md" "$T/config-fs.md"
cp "$T/stub/claude" "$T/claude-before-fs"
cat > "$T/stub/claude" <<EOF
#!/bin/sh
case "\$1 \$2" in
  "-p You are the autopilot follow-step checker for "*)
    printf '%s\n' "\$2" >> "$T/follow-prompts"
    case "\$2" in *"FS-2's PR"*) r=fail ;; *"FS-4's PR"*) r=broken; [ -e "$T/fs4-pending" ] && r=pending ;; *"FS-5's PR"*) r=unchecked ;; *) r=pass ;; esac
    $NODE -e 'const r = process.argv[1]; console.log(JSON.stringify({ type: "result", total_cost_usd: 0.03, result: "FOLLOW_RESULT: " + JSON.stringify({ steps: [{ n: 0, result: r, found: r === "pass" ? "run 9 is green" : r === "broken" ? "the a11y scan crashed loading, 0 pages scanned" : "run 9 failed lint", evidence: "https://github.com/acme/widgets/actions/runs/9", ...(r === "broken" ? { source: "E2E (advisory) › a11y scan", issue: 812 } : {}), ...(r === "unchecked" ? { tried: "gh run view 9: denied" } : {}) }] }) }))' "\$r"
    exit 0 ;;
esac
exec "$T/claude-before-fs" "\$@"
EOF
chmod +x "$T/stub/claude"
cat > "$T/stub/gh" <<EOF
#!/bin/sh
echo "\$*" >> "$T/gh-calls"
case "\$*" in
  "pr list "*) echo '[]' ;;
  "pr comment "*) exit 0 ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$T/stub/gh"
CI_STEP='{"step":"the CI run on main for the merge commit is green","row":null}'
PAGE_STEP='{"step":"check the page loads","row":null}'
fs_merged(){ q add "$1"; q set "$1" state=done result.pr="$2" merged_at=2026-11-20T09:00:00Z "pr_status={\"pr\":$2,\"state\":\"MERGED\",\"merged_at\":\"2026-11-20T09:00:00Z\",\"checks\":[]}" "$3"; }
q init fs
fs_merged FS-1 801 "follow_on=[$CI_STEP,$PAGE_STEP]"
fs_merged FS-2 802 "follow_on=[$CI_STEP]"
fs_merged FS-3 803 "follow_on=[$PAGE_STEP]"
fs_merged FS-4 804 "follow_on=[$CI_STEP]"
: > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-fs.md" node "$B/pass.mjs" 2>&1)
check "DS-798 AC1 once the merge is recorded, the pass starts a follow-step checker on each ticket's step that only reads CI" \
  'echo "$out" | grep -qF "FS-1 follow steps: a follow-step checker started" && [ "$(field FS-1 follow_run.steps | jq -c "[.[].step]")" = "[\"the CI run on main for the merge commit is green\"]" ] && [ "$(field FS-2 follow_run.steps | jq length)" = 1 ]'
check "DS-798 AC4 a ticket with no step a checker can run gets none" '[ "$(field FS-3 follow_run)" = null ] && ! echo "$out" | grep -qF "FS-3 follow steps"'
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do [ "$(grep -l FOLLOW_RESULT "$DESK_AUTOPILOT_STATE"/follow/FS-*.json 2>/dev/null | grep -vc settings)" -ge 3 ] && break; sleep 0.2; done
: > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-fs.md" node "$B/pass.mjs" 2>&1)
check "DS-798 AC1 the next pass records the step it passed and settles it, leaving the person's step" \
  '[ "$(field FS-1 follow_run)" = null ] && [ "$(field FS-1 follow_checks | jq -c "[.[] | [.result, .evidence, .pr]]")" = "[[\"pass\",\"https://github.com/acme/widgets/actions/runs/9\",801]]" ] && [ "$(field FS-1 follow_on)" = "[$PAGE_STEP]" ]'
check "DS-798 AC1 and says what it found on the ticket's PR" \
  'grep -q "^pr comment 801 --repo acme/widgets --body A desk follow-step checker ran the step FS-1 left" "$T/gh-calls" && echo "$out" | grep -qF "FS-1 follow steps: its follow-step checker passed 1 and failed 0; said on PR #801"'
check "#1318 a comment whose ticket keeps a step open (FS-1's page check) does not say nothing is left" \
  'grep -qF "Its other follow steps are still open: needs-you lists each one a person has to take." "$T/gh-calls" && ! grep -qF "Nothing is left for a person." "$T/gh-calls"'
check "DS-798 AC2 a step it failed is recorded with what it found and the run URL, and stays a follow step" \
  '[ "$(field FS-2 follow_checks | jq -c "[.[] | [.result, .found]]")" = "[[\"fail\",\"run 9 failed lint\"]]" ] && [ "$(field FS-2 follow_on | jq length)" = 1 ] && [ "$(field FS-2 follow_on_done)" = null ] && echo "$out" | grep -qF "FS-2 follow steps: its follow-step checker passed 0 and failed 1, each listed in needs-you"'
check "#1318 a step whose evidence source ran and produced nothing is recorded broken, with the step that broke and its issue, and stays a follow step" \
  '[ "$(field FS-4 follow_checks | jq -c "[.[] | [.result, .source, .issue]]")" = "[[\"broken\",\"E2E (advisory) › a11y scan\",812]]" ] && [ "$(field FS-4 follow_on | jq length)" = 1 ] && echo "$out" | grep -qF "FS-4 follow steps: its follow-step checker passed 0 and failed 0, and found the evidence source of 1 broken, ran but produced nothing to judge: E2E (advisory) › a11y scan (#812); listed in needs-you and checked again later"'
check "DS-798 a step a checker ran is not run again" \
  ': > "$T/follow-prompts"; DESK_CONFIG="$T/config-fs.md" node "$B/pass.mjs" >/dev/null 2>&1; [ ! -s "$T/follow-prompts" ] && [ "$(field FS-2 follow_run)" = null ]'
# #1318: six hours on, the broken step is checked again. Still broken as it was, it is not said on the
# PR again; a re-check that finds the run still going keeps it broken, on the same cadence.
fs4_recheck(){
  q set FS-4 "follow_checks=$(field FS-4 follow_checks | jq -c '.[0].at = "2026-11-20T00:00:00.000Z"')"
  n=0; for f in "$DESK_AUTOPILOT_STATE"/follow/FS-4-*.json; do case "$f" in *settings*|*'*'*) ;; *) n=$((n+1)) ;; esac; done
  DESK_CONFIG="$T/config-fs.md" node "$B/pass.mjs" >/dev/null 2>&1
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do [ "$(grep -l FOLLOW_RESULT "$DESK_AUTOPILOT_STATE"/follow/FS-4-*.json 2>/dev/null | grep -vc settings)" -gt "$n" ] && break; sleep 0.2; done
  : > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-fs.md" node "$B/pass.mjs" 2>&1)
}
fs4_recheck
check "#1318 a step still broken as it was is checked again and not said on the PR again" \
  '[ "$(field FS-4 follow_checks | jq -c "[.[] | .result]")" = "[\"broken\"]" ] && [ "$(field FS-4 follow_checks | jq -r ".[0].at")" != 2026-11-20T00:00:00.000Z ] && ! grep -q "^pr comment 804" "$T/gh-calls" && echo "$out" | grep -qF "FS-4 follow steps: its follow-step checker passed 0 and failed 0, and found the evidence source of 1 broken"'
: > "$T/fs4-pending"; fs4_recheck; rm -f "$T/fs4-pending"
check "#1318 a re-check that finds the run still going keeps the step broken, with its source and issue" \
  '[ "$(field FS-4 follow_checks | jq -c "[.[] | [.result, .source, .issue]]")" = "[[\"broken\",\"E2E (advisory) › a11y scan\",812]]" ] && [ "$(field FS-4 follow_checks | jq -r ".[0].at")" != 2026-11-20T00:00:00.000Z ]'
# #1599: a checker that could not read a step's evidence records it unchecked, with what it tried; the
# next pass runs it once more, and only a second unchecked is retried (needs-you lists it then).
fs5_run(){
  n=0; for f in "$DESK_AUTOPILOT_STATE"/follow/FS-5-*.json; do case "$f" in *settings*|*'*'*) ;; *) n=$((n+1)) ;; esac; done
  DESK_CONFIG="$T/config-fs.md" node "$B/pass.mjs" >/dev/null 2>&1
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do [ "$(grep -l FOLLOW_RESULT "$DESK_AUTOPILOT_STATE"/follow/FS-5-*.json 2>/dev/null | grep -vc settings)" -gt "$n" ] && break; sleep 0.2; done
  : > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-fs.md" node "$B/pass.mjs" 2>&1)
}
fs_merged FS-5 805 "follow_on=[$CI_STEP]"
fs5_run
check "#1599 AC3 a step whose evidence the checker could not read is recorded unchecked with what it tried, not failed, and not said on the PR yet" \
  '[ "$(field FS-5 follow_checks | jq -c "[.[] | [.result, .tried, .retried]]")" = "[[\"unchecked\",\"gh run view 9: denied\",null]]" ] && ! grep -q "^pr comment 805" "$T/gh-calls" && echo "$out" | grep -qF "FS-5 follow steps: its follow-step checker passed 0 and failed 0, 1 it could not check, run again on the next pass"'
fs5_run
check "#1599 AC3 the next pass runs it once more; unchecked again, it is retried, said on the PR as could not check, and listed" \
  '[ "$(field FS-5 follow_checks | jq -c "[.[] | [.result, .retried]]")" = "[[\"unchecked\",true]]" ] && grep -q "^pr comment 805 " "$T/gh-calls" && grep -qF "**couldn'"'"'t check**: the CI run on main" "$T/gh-calls" && echo "$out" | grep -qF "1 it could not check a second time, listed in needs-you"'
check "#1599 AC3 and is not run a third time" \
  ': > "$T/follow-prompts"; DESK_CONFIG="$T/config-fs.md" node "$B/pass.mjs" >/dev/null 2>&1; [ ! -s "$T/follow-prompts" ]'
# DS-2024: a checker that gave no verdict (FS-6) is tried once more, one whose login was refused (FS-7)
# records nothing, and a step naming a desk report (FS-8) has the report run before its checker starts.
cp "$T/stub/claude" "$T/claude-fs"
cat > "$T/stub/claude" <<EOF
#!/bin/sh
case "\$1 \$2" in
  "-p You are the autopilot follow-step checker for "*"FS-6's PR"*) printf '%s\n' "\$2" >> "$T/follow-prompts"; cat "$S/fixtures/follow-no-verdict.json"; exit 0 ;;
  "-p You are the autopilot follow-step checker for "*"FS-7's PR"*) printf '%s\n' "\$2" >> "$T/follow-prompts"; cat "$S/fixtures/follow-login-refused.json"; exit 1 ;;
  "-p You are the autopilot follow-step checker for "*"FS-8's PR"*) printf '%s\n' "\$2" > "$T/fs8-prompt" ;;
esac
exec "$T/claude-fs" "\$@"
EOF
chmod +x "$T/stub/claude"
# The scratch bin's link goes first: writing through it would write the real script.
rm -f "$T/desk/bin/phase0-report.mjs"
cat > "$T/desk/bin/phase0-report.mjs" <<EOF
import { existsSync } from 'node:fs';
const t = setInterval(() => { if (existsSync('$T/fs8-go')) { clearInterval(t); console.log('spent in the window: 5', process.argv.slice(2).join(' ')); } }, 50);
EOF
fs_pass(){ : > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-fs.md" node "$B/pass.mjs" 2>&1); }
fs_wait(){ for i in $(seq 1 60); do eval "$1" && return 0; sleep 0.2; done; return 1; }
fs_ended(){ fs_wait "! ps -o args= -p $(field "$1" follow_run.pid) 2>/dev/null | grep -q $1-"; }
fs_merged FS-6 806 "follow_on=[$CI_STEP]"
fs_merged FS-7 807 "follow_on=[$CI_STEP]"
fs_merged FS-8 808 'follow_on=[{"step":"run phase0-report --days 7: its spent in the window line is there","row":null}]'
fs_pass
check "DS-2024 AC4 a step naming a desk report has the report started on its own, and no checker yet" \
  '[ "$(field FS-8 follow_run.report)" = "\"phase0-report --days 7\"" ] && [ ! -e "$T/fs8-prompt" ] && echo "$out" | grep -qF "FS-8 follow steps: phase0-report --days 7 started"'
fs_ended FS-6; fs_ended FS-7; fs_pass
check "DS-2024 AC1 a checker that ended with no result line leaves its step not checked, not failed, and nothing said on the PR" \
  '[ "$(field FS-6 follow_checks | jq -c "[.[] | [.result, .retried]]")" = "[[\"unchecked\",null]]" ] && [ "$(field FS-6 follow_run)" = null ] && ! grep -q "^pr comment 806" "$T/gh-calls"'
check "DS-2024 AC2 a checker whose login was refused leaves nothing on the step, and the login is noted" \
  '[ "$(field FS-7 follow_checks)" = null ] && [ "$(field FS-7 follow_run)" = null ] && echo "$out" | grep -qF "was refused (Claude Code refused the login before any call" && [ "$(jq length "$DESK_AUTOPILOT_STATE/refused-logins.json")" = 1 ]'
check "DS-2024 AC4 while the report runs its checker does not start" '[ "$(field FS-8 follow_run.report)" = "\"phase0-report --days 7\"" ] && [ ! -e "$T/fs8-prompt" ]'
: > "$T/fs8-go"; fs_ended FS-8; fs_pass
check "DS-2024 AC2 a later pass starts another checker" '[ "$(field FS-7 follow_run.steps | jq length)" = 1 ]'
fs_wait '[ -s "$T/fs8-prompt" ]'
check "DS-2024 AC4 once it has ended the checker starts, told where its output is" \
  '[ "$(field FS-8 follow_run.report)" = null ] && f=$(sed -n "s/.*All it printed is in \(.*\): judge.*/\1/p" "$T/fs8-prompt") && [ "$(cat "$f")" = "spent in the window: 5 --days 7" ]'
fs_ended FS-6; fs_ended FS-8
# follow-prompts holds every checker's prompt since FS-6 to FS-8 merged.
check "DS-2024 AC4 only the checker of a step naming a report is told desk has run one" \
  'grep -qF "FS-6'"'"'s PR" "$T/follow-prompts" && grep -qF "FS-7'"'"'s PR" "$T/follow-prompts" && [ "$(grep -F "desk has already run" "$T/follow-prompts" | cut -d, -f1)" = "desk has already run phase0-report --days 7 for these steps" ]'
fs_pass
check "DS-2024 AC6 a second run with no verdict is the last, and says could not check on the PR" \
  '[ "$(field FS-6 follow_checks | jq -c "[.[] | [.result, .retried]]")" = "[[\"unchecked\",true]]" ] && grep -q "^pr comment 806 " "$T/gh-calls" && grep -qF "**couldn'"'"'t check**: the CI run on main" "$T/gh-calls"'
check "DS-2024 AC4 and what the checker found on the report is recorded" '[ "$(field FS-8 follow_on_done)" != null ] && [ "$(field FS-8 follow_checks | jq -r ".[0].result")" = pass ]'
# AC5: a report past its hour is stopped by the next pass; AC7: a step an older release failed for want
# of a verdict is run once more.
rm -f "$T/fs8-go"; fs_merged FS-9 809 'follow_on=[{"step":"run phase0-report --days 7: its spent in the window line is there","row":null}]'
fs_merged FS-10 810 "follow_on=[$CI_STEP]"
q set FS-10 'follow_checks=[{"step":"the CI run on main for the merge commit is green","row":null,"pr":810,"result":"fail","found":"the follow-step checker gave no FOLLOW_RESULT: line","evidence":"/x","at":"2026-11-20T10:00:00.000Z"}]'
fs_pass
check "DS-2024 AC7 a step recorded failed only for want of a result line is run once more" '[ "$(field FS-10 follow_run.steps | jq length)" = 1 ]'
fs9=$(field FS-9 follow_run.pid)
q set FS-9 "follow_run=$(field FS-9 follow_run | jq -c '.started = (now - 3660 | todate)')"
fs_pass
check "DS-2024 AC5 a report past 60 minutes is stopped, and its step not checked, naming the report and the time" \
  'fs_wait "! ps -p $fs9 >/dev/null 2>&1" && [ "$(field FS-9 follow_run)" = null ] && field FS-9 follow_checks | jq -r ".[0] | .result + \" \" + .found" | grep -qx "unchecked phase0-report --days 7 was stopped after 61 minutes, unfinished"'
q set FS-9 follow_on_done=2026-11-20T10:00:00Z
# DS-2030: a step marked as needing a desk session gets one, one at a time, where the sandbox its scripts
# run in is (macOS's, not already inside one, or bwrap where it may run); elsewhere, and where §3 autopilot-workers is not yes, none.
SESSION_STEP='{"step":"stop a running worker and check the next pass resumes it","row":null,"session":true}'
fs_ended FS-10; fs_pass
fs_merged FS-11 811 "follow_on=[$SESSION_STEP]"
fs_merged FS-12 812 "follow_on=[$SESSION_STEP]"
sed 's/^\(| `autopilot-workers` .*\)| `yes` |$/\1| `no` |/' "$T/config-fs.md" > "$T/config-fs-no.md"
out=$(DESK_CONFIG="$T/config-fs-no.md" node "$B/pass.mjs" 2>&1)
check "DS-2030 AC8 no desk session starts where §3 autopilot-workers is not yes" \
  'grep -q "^| .autopilot-workers. .*| .no. |$" "$T/config-fs-no.md" && [ "$(field FS-11 follow_run)" = null ] && ! echo "$out" | grep -qF "a desk session started"'
fs_pass
if case "$(uname)" in Darwin) sandbox-exec -p '(version 1)(allow default)' /usr/bin/true;; *) bwrap --ro-bind / / --unshare-pid --unshare-net --unshare-ipc --dev /dev --proc /proc /usr/bin/true;; esac 2>/dev/null; then
  check "DS-2030 AC1 AC6 the pass starts one desk session, and none for a second ticket" \
    '[ "$(field FS-11 follow_run.session)" = true ] && [ "$(field FS-12 follow_run)" = null ] && echo "$out" | grep -qF "FS-11 follow steps: a desk session started" && [ -d "$DESK_AUTOPILOT_STATE/follow-scratch" ]'
  fs_ended FS-11; fs_pass
  check "DS-2030 AC3 the next pass records its verdict, says it on the PR and starts the second ticket's" \
    '[ "$(field FS-11 follow_checks | jq -c "[.[] | [.result, .session]]")" = "[[\"pass\",true]]" ] && [ "$(field FS-11 follow_on_done)" != null ] && grep -q "^pr comment 811 --repo acme/widgets --body A desk session took a step FS-11 left" "$T/gh-calls" && [ "$(field FS-12 follow_run.session)" = true ]'
  check "DS-2030 AC2 and its scratch folder is gone" '! ls "$DESK_AUTOPILOT_STATE/follow-scratch" | grep -q "^FS-11-"'
  fs_ended FS-12; fs_pass
else
  check "DS-2030 with no sandbox here no desk session starts" '[ "$(field FS-11 follow_run)" = null ] && [ "$(field FS-12 follow_run)" = null ]'
fi
# DS-2029: with §3 jira-create yes, FS-2's failed step gets one Bug, waits on it, is checked again once it
# is done, and failing again gets no second one.
node -e 'const fs = require("fs"); const [src, dst] = process.argv.slice(1); fs.writeFileSync(dst, fs.readFileSync(src, "utf8").replace(/^(\| `pr-images` .*)$/m, "$1\n| `jira-create` | Create a ticket | `yes` | `yes` |").replace(/^(\| Tracker .*)$/m, "$1\n| Jira project | `T` |"))' "$T/config-fs.md" "$T/config-ff.md"
cp "$T/stub/desk-jira" "$T/jira-before-ff"
cat > "$T/stub/desk-jira" <<EOF
#!/bin/sh
case "\$1 \$2" in
  "search "*) echo '{"issues":[]}'; exit 0 ;;
  "create Bug") echo "\$3" >> "$T/ff-created"; cat "\$4" > "$T/ff-body"; echo "created T-90"; exit 0 ;;
  "get T-90") printf '{"key":"T-90","fields":{"status":{"statusCategory":{"key":"%s"}}}}\n' "\$(cat "$T/ff-status")"; exit 0 ;;
esac
exec "$T/jira-before-ff" "\$@"
EOF
chmod +x "$T/stub/desk-jira"
echo new > "$T/ff-status"; : > "$T/ff-created"
ff_pass(){ : > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-ff.md" node "$B/pass.mjs" 2>&1); }
ff_pass
check "DS-2029 AC1 a step a checker failed has one Bug filed with the step, what was found, the run and the merged PR" \
  '[ "$(wc -l < "$T/ff-created" | tr -d " ")" = 1 ] && grep -qF "the CI run on main for the merge commit is green" "$T/ff-body" && grep -qF "run 9 failed lint" "$T/ff-body" && grep -qF "https://github.com/acme/widgets/actions/runs/9" "$T/ff-body" && grep -qF "https://github.com/acme/widgets/pull/802" "$T/ff-body" && [ "$(field FS-2 follow_fixes | jq -r ".[0].key")" = T-90 ] && echo "$out" | grep -qF "FS-2 follow steps: T-90 filed for 1 failed step(s)"'
ff_pass
check "DS-2029 AC2 while it is open the step waits on it, with no checker and no second Bug" \
  '[ "$(field FS-2 follow_waits | jq -c "[.[0].cond.ticket, .[0].result]")" = "[\"T-90\",\"waiting\"]" ] && [ "$(field FS-2 follow_run)" = null ] && [ "$(wc -l < "$T/ff-created" | tr -d " ")" = 1 ]'
echo "done" > "$T/ff-status"; ff_pass
check "DS-2029 AC3 once it is done the pass checks the step again" '[ "$(field FS-2 follow_run.steps | jq length)" = 1 ]'
fs_ended FS-2; ff_pass
check "DS-2029 AC4 failing again, the step is recorded failed for the person and no second Bug is filed" \
  '[ "$(field FS-2 follow_checks | jq -c "[.[].result]")" = "[\"fail\"]" ] && [ "$(wc -l < "$T/ff-created" | tr -d " ")" = 1 ]'
cp "$T/jira-before-ff" "$T/stub/desk-jira"
# DS-2027: a step naming a §4 Live reads entry has its command run in the pass's own checkout, then a checker
# judge what it printed. FS-14 names an entry the row lacks and FS-15 a paid one, and nothing runs for either.
git init -q --bare -b main "$T/fs-origin.git"; git -C "$T/repo" remote add origin "$T/fs-origin.git"; git -C "$T/repo" push -q origin main 2>/dev/null
{ cat "$T/config-fs.md"; printf '\n## 4. Tracker, tools and team\n\n| Field | Value |\n|---|---|\n| Live reads | `nightly-log: sh %s/nightly.sh` `chat [£0.10/call, £2/day]: sh %s/nightly.sh` |\n' "$T" "$T"; } > "$T/config-fs-reads.md"
printf 'pwd >> "%s/nightly-ran"; echo "row for jo@example.com exported"\n' "$T" > "$T/nightly.sh"
read_step(){ printf '{"step":"the nightly log shows the export ran","row":null,"live_read":"%s"}' "$1"; }
reads_pass(){ : > "$T/gh-calls"; out=$(DESK_CONFIG="$T/config-fs-reads.md" node "$B/pass.mjs" 2>&1); }
fs_merged FS-13 813 "follow_on=[$(read_step nightly-log)]"
fs_merged FS-14 814 "follow_on=[$(read_step gone)]"
fs_merged FS-15 815 "follow_on=[$(read_step chat)]"
reads_pass; fs_ended FS-13
check "DS-2027 AC1 the pass runs the entry's command from its clean checkout of the default branch" \
  '[ "$(cat "$T/nightly-ran")" = "$(cd "$DESK_AUTOPILOT_STATE/live-read-checkout" && pwd -P)" ] && [ "$(field FS-13 follow_run.live_read.name)" = "\"nightly-log\"" ] && echo "$out" | grep -qF "FS-13 follow steps: live read nightly-log started"'
check "DS-2027 AC5 AC6 and nothing for an entry the row lacks or a paid one" '[ "$(field FS-14 follow_run)" = null ] && [ "$(field FS-15 follow_run)" = null ]'
: > "$T/follow-prompts"; reads_pass; fs_ended FS-13
check "DS-2027 AC1 then a checker starts on what it printed" \
  'f=$(sed -n "s/.*All it printed is in \(.*\): judge.*/\1/p" "$T/follow-prompts") && [ "$(cat "$f")" = "row for jo@example.com exported" ] && [ "$(field FS-13 follow_run.report)" = null ]'
reads_pass
check "DS-2027 AC2 AC8 its verdict settles the step, and the PR is told the entry and the time, never what was found" \
  '[ "$(field FS-13 follow_on_done)" != null ] && [ "$(field FS-13 follow_checks | jq -c "[.[] | [.result, .read.name]]")" = "[[\"pass\",\"nightly-log\"]]" ] && grep -q "^pr comment 813 " "$T/gh-calls" && grep -qE "Judged on live read .nightly-log., read [0-9-]+ [0-9:]+ UTC" "$T/gh-calls" && ! grep -qE "run 9 is green|jo@example" "$T/gh-calls"'
check "DS-2027 AC8 nor is it in the queue or anywhere under the state directory, which other checkers may read" \
  '! field FS-13 follow_checks | grep -q "run 9 is green" && ! grep -rqF "row for jo@example.com exported" "$DESK_AUTOPILOT_STATE"'
git -C "$T/repo" remote remove origin
rm -f "$T/desk/bin/phase0-report.mjs"; link_bin "$B" "$T/desk/bin"
cp "$T/claude-before-fs" "$T/stub/claude"

# ---- DS-843 AC4: a config row the pass cannot read stops it before it starts any worker.
# A §4 Evidence workflow row naming `none` beside a workflow is a config error, and the pass uses the
# row only after its spawns.
export DESK_QUEUE="$T/queue-771.json" DESK_AUTOPILOT_STATE="$T/state-771"; mkdir -p "$T/state-771/logs"
{ cat "$T/config.md"; printf '\n## 4. Tracker, tools and team\n\n| Field | Value |\n|---|---|\n| Evidence workflow | `none` `x.yml` |\n'; } > "$T/config-771.md"
q init c771; q set-batch concurrency=1
q add C-1; q set C-1 state=triaged branch=fix/C-1
out=$(DESK_CONFIG="$T/config-771.md" node "$B/pass.mjs" 2>&1); rc=$?
check "DS-843 AC4 an unreadable Evidence workflow row stops the pass with its error before any spawn" \
  '[ $rc -eq 11 ] && echo "$out" | grep -q "pass.mjs crashed: .*Evidence workflow" && ! echo "$out" | grep -q "spawned" && [ "$(field C-1 state)" = "\"triaged\"" ] && [ "$(field C-1 session_id)" = null ]'
jout=$(DESK_CONFIG="$T/config-771.md" node "$B/pass.mjs" --json 2>/dev/null)
check "DS-843 AC4 and its JSON error names no spawned ticket" \
  'echo "$jout" | jq -e ".status == \"error\" and (has(\"spawned\") | not)" >/dev/null'

# ---- DS-893: with the ledger lever on, a pass's spawn (its state=running write, made as queue.mjs)
# appends a spawned event naming the pass; with the ledger's lock held past its wait, the queue is still
# written and the pass's report names the missed append. The queue sits in a folder of its own, so the
# log beside it is this case's alone.
export DESK_QUEUE="$T/lg/queue.json" DESK_AUTOPILOT_STATE="$T/state-lg"; mkdir -p "$T/lg" "$T/state-lg/logs"
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `ledger` |\n'; } > "$T/config-lg.md"
q init lg; q set-batch concurrency=2
q add LG-1; q set LG-1 state=triaged lane=A branch=fix/LG-1
out=$(DESK_CONFIG="$T/config-lg.md" node "$B/pass.mjs" 2>&1)
check "DS-893 AC2 with the ledger lever on, a pass's spawn is a spawned event naming the pass" \
  '[ "$(field LG-1 state)" = "\"running\"" ] && [ "$(jq -sc "[.[] | select(.key == \"LG-1\" and .type == \"spawned\") | .by.proc]" "$T/lg/ledger/events.jsonl")" = "[\"pass\"]" ]'
# DS-894: the pass then compares queue.json with the queue rebuilt from the log, and its metrics line
# records the counts. lgm is the last pass's [differences, missed appends].
lgm(){ tail -1 "$T/state-lg/passes.jsonl" | jq -c "[.ledger_diffs, .ledger_missed]"; }
check "DS-894 AC1/AC4 a batch with no log, seeded by the pass's writes, matches it: no difference line, and the metrics record zero" \
  '! echo "$out" | grep -q "differ between queue.json" && [ "$(lgm)" = "[0,0]" ]'
jq '.tickets["LG-1"].lane = "Z"' "$T/lg/queue.json" > "$T/lg/q.tmp" && mv "$T/lg/q.tmp" "$T/lg/queue.json"
out=$(DESK_CONFIG="$T/config-lg.md" node "$B/pass.mjs" 2>&1)
check "DS-894 AC2 a field written past the queue store: the report names the ticket and field, and the metrics count it" \
  'echo "$out" | grep -q "ledger: 1 field(s) differ between queue.json and the queue rebuilt from the log, 0 missed append(s) this pass: LG-1 lane" && [ "$(lgm)" = "[1,0]" ]'
DESK_CONFIG="$T/config-lg.md" q add LG-2; DESK_CONFIG="$T/config-lg.md" q set LG-2 state=triaged lane=A branch=fix/LG-2
mkdir "$T/lg/ledger/.lock"; echo $$ > "$T/lg/ledger/.lock/pid"
out=$(DESK_CONFIG="$T/config-lg.md" node "$B/pass.mjs" 2>&1); rm -rf "$T/lg/ledger/.lock"
check "DS-893 AC10 the ledger locked past its wait: the spawn is still recorded, and the report names the missed append" \
  '[ "$(field LG-2 state)" = "\"running\"" ] && echo "$out" | grep -q "ledger: 1 missed append" && ! jq -e "select(.key == \"LG-2\" and .type == \"spawned\")" "$T/lg/ledger/events.jsonl" >/dev/null'
check "DS-894 AC5 the pass whose spawn missed its append counts it, and names the field it left unrecorded" \
  'echo "$out" | grep -qE "ledger: [1-9][0-9]* field\(s\) differ between queue.json and the queue rebuilt from the log, [1-9][0-9]* missed append\(s\) this pass: LG-1 lane, LG-2 " && [ "$(lgm | jq ".[0] > 1 and .[1] > 0")" = true ] && DESK_CONFIG="$T/config-lg.md" node "$B/queue.mjs" rebuild | grep -q "^LG-2 state: queue.json \"running\", rebuilt \"triaged\""'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-894 AC7 with the lever off, no difference line and no difference count" \
  '! echo "$out" | grep -q "differ between queue.json" && [ "$(tail -1 "$T/state-lg/passes.jsonl" | jq "has(\"ledger_diffs\") or has(\"ledger_missed\")")" = false ]'

# ---- DS-905: with the ledger and ledger-record levers on, a pass's writes go to the log first and
# queue.json records the log's position; a queue.json deleted is rebuilt from the log by the next pass,
# which says so. The record lever alone is ignored, and the pass says it needs the ledger lever.
export DESK_QUEUE="$T/rec/queue.json" DESK_AUTOPILOT_STATE="$T/state-rec"; mkdir -p "$T/rec" "$T/state-rec/logs"
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `ledger ledger-record` |\n'; } > "$T/config-rec.md"
{ cat "$T/config.md"; printf '\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `ledger-record` |\n'; } > "$T/config-reconly.md"
q init rec; q set-batch concurrency=2
q add RC-1; q set RC-1 state=triaged lane=A branch=fix/RC-1
out=$(DESK_CONFIG="$T/config-rec.md" node "$B/pass.mjs" 2>&1)
check "DS-905 AC1 in record mode a pass's spawn is a spawned event, and queue.json records the log position it holds" \
  '[ "$(field RC-1 state)" = "\"running\"" ] && jq -e "select(.key == \"RC-1\" and .type == \"spawned\")" "$T/rec/ledger/events.jsonl" >/dev/null && [ "$(jq .ledger_seq "$T/rec/queue.json")" = "$(tail -1 "$T/rec/ledger/events.jsonl" | jq .seq)" ] && ! echo "$out" | grep -q "differ between queue.json"'
rm "$T/rec/queue.json"
out=$(DESK_CONFIG="$T/config-rec.md" node "$B/pass.mjs" 2>&1)
check "DS-905 AC2 a deleted queue.json is rebuilt from the log by the next pass, which says so and stops for the batch fields" \
  '[ "$(field RC-1 state)" = "\"running\"" ] && [ "$(field RC-1 branch)" = "\"fix/RC-1\"" ] && echo "$out" | grep -q "ledger: queue.json was missing, so it was rebuilt from the log at .* (1 ticket(s)).*the pass stops until they are set again"'
out=$(DESK_CONFIG="$T/config-rec.md" node "$B/pass.mjs" 2>&1)
check "DS-905 every pass after the rebuild stops too, until the batch fields are set again" \
  'echo "$out" | grep -q "the pass stops until they are set again"'
q set-batch concurrency=2 rebuilt_from_log=null
out=$(DESK_CONFIG="$T/config-rec.md" node "$B/pass.mjs" 2>&1)
check "DS-905 and once they are, the pass runs" \
  '! echo "$out" | grep -q "the pass stops until" && [ "$(jq .rebuilt_from_log "$T/rec/queue.json")" = "null" ]'
out=$(DESK_CONFIG="$T/config-reconly.md" node "$B/pass.mjs" 2>&1)
check "DS-905 AC6 the record lever without the ledger lever is ignored, and the pass says it needs the ledger lever" \
  'echo "$out" | grep -q "ledger: the ledger-record lever is ignored: it needs the ledger lever on as well"'

# ---- the ask ledger: with the ledger lever on, the first worker after a park's requeue acts on its
# answer, on a plain spawn and a handoff's alike; a production-broken park pushed now is an ask presented
# by push; the pass's own take of a recommended option answers its ask by default. A pass again writes
# nothing twice, and with the lever off nothing is written. The batch is made with the lever on, so its
# ledger names it from the start, as a batch run with the lever on has.
AK_CONFIG="$DESK_CONFIG"; export DESK_CONFIG="$T/config-lg.md"
export DESK_QUEUE="$T/ak/queue.json" DESK_AUTOPILOT_STATE="$T/state-ak"; mkdir -p "$T/ak" "$T/state-ak/logs" "$T/state-ak/handoffs"
q init ak; q set-batch concurrency=4
q add AK-1; q set AK-1 state=triaged lane=A branch=fix/AK-1 'prev_park={"question":"which copy?","since":"2026-11-20T10:00:00Z","requeued_at":"2026-11-20T11:00:00Z","round":2}'
q add AK-2; q set AK-2 state=parked lane=A branch=fix/AK-2 'park={"kind":"question","question":"PRODUCTION BROKEN: checkout returns 500","since":"2026-11-20T09:00:00Z"}'
git -C "$T/repo" worktree add -q -b fix/AK-6 "$T/wt/AK-6"
q add AK-6; q set AK-6 state=triaged lane=A branch=fix/AK-6 "worktree=$T/wt/AK-6" handoff=pending handoff_stage=4b 'prev_park={"question":"which width?","since":"2026-11-20T08:00:00Z","round":1}'; hfile AK-6 4b "typecheck: pass"
AKQ='AK-5: widen this PR to cover the CSV export too (recommended), or split the export into a follow-up?'
q add AK-5; q set AK-5 state=parked lane=A "park={\"kind\":\"question\",\"question\":\"$AKQ\",\"since\":\"2026-11-20T07:00:00Z\",\"recommends\":{\"question\":\"Widen this PR, or split?\",\"options\":[\"widen this PR\",\"split it into a follow-up\"],\"chose\":\"widen this PR\",\"category\":\"scope\"}}"
out=$(CLAUDE_CODE_SESSION_ID=sess-pass node "$B/pass.mjs" 2>&1)
akev(){ jq -sc "[.[] | select(.type | startswith(\"ask_\")) | [.type, .key, .data.ask, (.data.round // .data.via // .data.by // .data.kind)]]" "$T/ak/ledger/events.jsonl"; }
has(){ akev | jq -e "any(. == $1)" >/dev/null; }
# AK-1 and AK-5 (requeued by the take) both wait on a plain spawn; the repo's shared cap may leave room
# for one, so each that started is checked, and one must have.
plain(){ local n=0
  if [ "$(field AK-1 state)" = "\"running\"" ]; then has "[\"ask_acted\",\"AK-1\",\"AK-1:2026-11-20T10:00:00Z\",2]" || return 1; n=1; fi
  if [ "$(field AK-5 state)" = "\"running\"" ]; then has "[\"ask_acted\",\"AK-5\",\"AK-5:2026-11-20T07:00:00Z\",1]" || return 1; n=1; fi
  [ "$n" = 1 ]; }
check "ask ledger: a plain spawn after a park's requeue acts on its ask, with the park's round" 'plain'
check "ask ledger: so does a requeued ticket's handoff spawn" \
  'echo "$out" | grep -q "AK-6 fresh session from Stage 4b (handed off)" && has "[\"ask_acted\",\"AK-6\",\"AK-6:2026-11-20T08:00:00Z\",1]"'
check "ask ledger: a production-broken park pushed now is raised and presented by push" \
  'echo "$out" | grep -q "PUSH: AK-2: PRODUCTION BROKEN" && has "[\"ask_raised\",\"AK-2\",\"AK-2:2026-11-20T09:00:00Z\",\"question\"]" && has "[\"ask_presented\",\"AK-2\",\"AK-2:2026-11-20T09:00:00Z\",\"push\"]"'
check "ask ledger: the pass's take of a recommended option raises its ask and answers it by default, with no session" \
  'echo "$out" | grep -qF "AK-5: took the recommended option" && has "[\"ask_raised\",\"AK-5\",\"AK-5:2026-11-20T07:00:00Z\",\"question\"]" && has "[\"ask_answered\",\"AK-5\",\"AK-5:2026-11-20T07:00:00Z\",\"default\"]" && [ "$(jq -sc "[.[] | select(.type == \"ask_answered\") | .data.session]" "$T/ak/ledger/events.jsonl")" = "[null]" ]'
check "ask ledger: the pass measures each ask's tokens: a raise no worker log wrote is complete false, with no figures" \
  '[ "$(jq -sc "[.[] | select(.type == \"ask_tokens\" and .key == \"AK-2\") | [.data.step, .data.source, .data.input, .data.complete]]" "$T/ak/ledger/events.jsonl")" = "[[\"raise\",\"log\",null,false]]" ]'
n=$(akev | jq length)
out=$(node "$B/pass.mjs" 2>&1)
check "ask ledger: the next pass, pushing it again, writes nothing twice" '[ "$n" -ge 6 ] && [ "$(akev | jq length)" = "$n" ]'
export DESK_CONFIG="$AK_CONFIG"
export DESK_QUEUE="$T/ak-off/queue.json" DESK_AUTOPILOT_STATE="$T/state-ak-off"; mkdir -p "$T/ak-off" "$T/state-ak-off/logs"
q init akoff; q set-batch concurrency=2
q add AK-3; q set AK-3 state=triaged lane=A branch=fix/AK-3 'prev_park={"question":"which copy?","since":"2026-11-20T10:00:00Z","round":1}'
q add AK-4; q set AK-4 state=parked lane=A branch=fix/AK-4 'park={"kind":"question","question":"PRODUCTION BROKEN: login fails","since":"2026-11-20T09:00:00Z"}'
out=$(node "$B/pass.mjs" 2>&1)
check "ask ledger: with the lever off, the same spawn and push as with it on write no ledger and the pass reports nothing of it" \
  '[ "$n" -ge 6 ] && [ "$(field AK-3 state)" = "\"running\"" ] && echo "$out" | grep -q "PUSH: AK-4: PRODUCTION BROKEN" && [ ! -e "$T/ak-off/ledger" ] && ! echo "$out" | grep -q "ask ledger"'

# ---- question handling: on the batched arm, a park's recommended call desk may not take for the worker
# applies by default at the first check-in after a digest listed it; never before a digest has, nor with
# the lever off, nor for a product call. QH-1 to QH-3 were listed at 09:00Z five days ago, so a check-in
# has passed since; QH-5 was listed just now. Whichever path raises an ask first, it carries the arm.
export DESK_CONFIG="$T/config-lg.md" DESK_QUEUE="$T/qh/queue.json" DESK_AUTOPILOT_STATE="$T/state-qh"; mkdir -p "$T/qh" "$T/state-qh/logs"
q init qh; q set-batch concurrency=1
qh_pin(){ printf 'levers={"set":[],"values":{"question-handling":"%s"},"at":"2026-11-20T00:00:00Z"}' "$1"; }
qh_park(){ q add "$1"; q set "$1" state=parked lane=A "park={\"kind\":\"question\",\"question\":\"$1: two columns or one?\",\"since\":\"2026-11-20T07:00:00Z\",\"recommends\":{\"question\":\"Two columns or one?\",\"options\":[\"two columns\",\"one column\"],\"chose\":\"two columns\",\"category\":\"$2\"}}" "${@:3}"; }
qh_park QH-1 design "$(qh_pin batched)"; qh_park QH-2 design; qh_park QH-3 product "$(qh_pin batched)"; qh_park QH-4 design "$(qh_pin batched)"; qh_park QH-5 design "$(qh_pin batched)"
q add QH-6; q set QH-6 state=parked lane=A 'park={"kind":"question","question":"PRODUCTION BROKEN: search returns 500","since":"2026-11-20T08:00:00Z"}' "$(qh_pin one-at-a-time)"
node --input-type=module -e "
import { queueDifference } from '$B/queue-ledger.mjs';
import { recordAsks } from '$B/ask-ledger.mjs';
queueDifference('$DESK_QUEUE', { seed: true });
const listed = (key, at) => recordAsks('$DESK_QUEUE', [{ step: 'presented', key, since: '2026-11-20T07:00:00Z', via: 'digest', ref: 'page.md' }], { on: true, now: new Date(at) });
for (const k of ['QH-1', 'QH-2', 'QH-3']) listed(k, '2026-11-20T09:00:00Z');
listed('QH-5', new Date().toISOString());"
out=$(node "$B/pass.mjs" 2>&1)
qh_raised(){ jq -sc "[.[] | select(.type == \"ask_raised\" and .key == \"$1\") | [.data.arm, .data.blocking]]" "$T/qh/ledger/events.jsonl"; }
check "question handling: a batched-arm design call a digest listed applies its recommendation by default at the next check-in, and is requeued" \
  '[ "$(field QH-1 state)" != "\"parked\"" ] && [ "$(field QH-1 auto_answered.chose)" = "\"two columns\"" ] && grep -q "^two columns. This was the option the last worker recommended .* listed it and nobody answered it by the next check-in, so desk applied it by default" "$T/state-qh/briefings/QH-1.md" && echo "$out" | grep -qF "QH-1: nobody answered its design call by the check-in after the digest listed it, so its recommended option (\"two columns\") applied by default"'
check "question handling: it is logged as a decision taken by default, saying how to reverse it" \
  'jq -e "select(.ticket == \"QH-1\" and .source == \"default\" and .chose == \"two columns\" and (.question | test(\"To reverse it, override it here with one column\")))" "$T/state-qh/decisions.jsonl" >/dev/null'
check "question handling: and its ask is answered by default in the ticket ledger, raised by the take with its arm" \
  '[ "$(jq -sc "[.[] | select(.type == \"ask_answered\" and .key == \"QH-1\") | .data.by]" "$T/qh/ledger/events.jsonl")" = "[\"default\"]" ] && [ "$(qh_raised QH-1)" = "[[\"batched\",true]]" ]'
check "question handling: never before a digest has listed it, nor before the check-in after the digest that did" \
  '[ "$(field QH-4 state)" = "\"parked\"" ] && [ "$(field QH-5 state)" = "\"parked\"" ] && ! grep -q "QH-[45]" "$T/state-qh/decisions.jsonl"'
check "question handling: with the lever off, and for a product call, nothing applies by default" \
  '[ "$(field QH-2 state)" = "\"parked\"" ] && [ "$(field QH-3 state)" = "\"parked\"" ] && [ "$(field QH-2 auto_answered)" = null ] && ! grep -q "QH-[23]" "$T/state-qh/decisions.jsonl"'
check "question handling: a production-broken park raised by the pass's own push carries its arm" \
  'echo "$out" | grep -q "PUSH: QH-6: PRODUCTION BROKEN" && [ "$(qh_raised QH-6 | jq -c "map(.[0])")" = "[\"one-at-a-time\"]" ]'
export DESK_CONFIG="$AK_CONFIG"

# ---- DS-1036: a ticket the worker-model lever drew a model for starts on it; a model the CLI cannot
# start on (the preflight's MODEL check fails) runs the worker on the row's model, and the start says so.
export DESK_QUEUE="$T/queue-wm.json" DESK_AUTOPILOT_STATE="$T/state-wm"; mkdir -p "$T/state-wm/logs"
cat > "$T/desk/bin/setup-worktree.sh" <<EOF
mkdir -p "$T/wt/\$2"; echo "[setup-worktree] worktree=$T/wt/\$2"; echo "[setup-worktree] branch=\$3"
EOF
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then
  echo "\$1 model=\${AUTOPILOT_MODEL:-} drawn=\${AUTOPILOT_MODEL_DRAWN:-} finder=\${AUTOPILOT_FINDER_MODEL:-} drawn_finder=\${AUTOPILOT_FINDER_DRAWN:-}" >> "$T/wm-preflights"
  # WM-5's drawn finder fails beside a boundary check, so the preflight does not call it drawn-only.
  if [ "\$1" = WM-5 ]; then echo "[preflight] \$1"; echo "  W_OUT  OK       FAIL (wanted BLOCKED)"; echo "  FINDER-DRAWN  FAIL     (the CLI did not answer on haiku)"; exit 1; fi
  if [ "\${AUTOPILOT_FINDER_DRAWN:-}" = haiku ]; then echo "[preflight] \$1"; echo "  FINDER-DRAWN  FAIL     (the CLI did not answer on haiku)"; echo "[preflight] drawn-only: every failure is a model a lever drew"; exit 1; fi
  if [ "\$1" = WM-2 ] && [ "\${AUTOPILOT_MODEL:-}" = sonnet ]; then echo "[preflight] \$1"; echo "  MODEL  FAIL     (no check answered on --model \$AUTOPILOT_MODEL)"; echo "[preflight] drawn-only: every failure is a model a lever drew"; exit 1; fi
  echo "[preflight] pass"; exit 0
fi
echo "\$1 model=\${AUTOPILOT_MODEL:-} fallback=\${AUTOPILOT_MODEL_FALLBACK:-}\${AUTOPILOT_FINDER_FALLBACK:+ finder_fallback=\$AUTOPILOT_FINDER_FALLBACK}" >> "$T/wm-spawns"
echo "\$1 why=\${AUTOPILOT_MODEL_FALLBACK_WHY:-}" >> "$T/wm-whys"; echo "[spawn] ticket=\$1"
EOF
: > "$T/wm-spawns"; : > "$T/wm-preflights"; : > "$T/wm-whys"
# The repo's worker cap is 3 and X-1's running X-9 holds one: free it, so WM-1 to WM-3 all start, and
# start WM-4 in a pass of its own once they are done.
DESK_QUEUE="$X1Q" q set X-9 state=done session_id=null
q init wm; q set-batch concurrency=3
wm_pin(){ printf 'levers={"set":[%s],"arms":{"worker-model":"%s"},"trial_ids":{},"values":{"worker-model":"%s"},"at":"2026-11-27T00:00:00Z"}' "$2" "$1" "$1"; }
q add WM-1; q set WM-1 state=triaged lane=A branch=feat/WM-1 "$(wm_pin sonnet '"worker-model"')"
q add WM-2; q set WM-2 state=triaged lane=A branch=feat/WM-2 "$(wm_pin sonnet '"worker-model"')"
q add WM-3; q set WM-3 state=triaged lane=A branch=feat/WM-3 "$(wm_pin config '')"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1036 AC2 a ticket that drew sonnet starts on sonnet, and its queue entry names it" \
  'grep -qx "WM-1 model=sonnet fallback=" "$T/wm-spawns" && [ "$(field WM-1 model)" = "\"sonnet\"" ] && [ "$(field WM-1 model_fallback)" = null ]'
check "DS-1036 a ticket on config starts on the row's model" 'grep -qx "WM-3 model=opus fallback=" "$T/wm-spawns" && [ "$(field WM-3 model)" = "\"opus\"" ]'
check "DS-1036 AC5 a drawn model the CLI cannot start on: the worker runs on the row's model, and its start names the model it drew" \
  'grep -qx "WM-2 model=opus fallback=sonnet" "$T/wm-spawns" && [ "$(field WM-2 state)" = "\"running\"" ] && [ "$(field WM-2 model)" = "\"opus\"" ] && [ "$(field WM-2 model_fallback)" = "\"sonnet\"" ] && echo "$out" | grep -q "WM-2 .*model=opus (the worker-model lever drew sonnet, which the CLI could not start on)"'
check "DS-1036 the drawn model's preflight tells spawn-worker.sh it was drawn, so a rejection is not the preflight lever's step; the baseline's retry does not" \
  'grep -qx "WM-2 model=sonnet drawn=1 finder= drawn_finder=" "$T/wm-preflights" && grep -qx "WM-2 model=opus drawn= finder= drawn_finder=" "$T/wm-preflights" && grep -qx "WM-3 model=opus drawn= finder= drawn_finder=" "$T/wm-preflights"'
# DS-1259: each start attempt leaves one launch evidence line (model-router-evidence.mjs).
launch(){ jq -c "$2" "$T/state-wm/workers/$1.launch.jsonl"; }
check "DS-1259 AC1 a fresh start that drew sonnet records its attempt, session, routes and outcome" \
  '[ "$(launch WM-1 "[.v, .kind, .routes, .outcome, .fallback, (.attempt | length > 0), .session]")" = "[1,\"fresh\",{\"configured\":\"opus\",\"drawn\":\"sonnet\",\"preflight\":\"sonnet\"},\"spawned\",\"none\",true,$(field WM-1 session_id)]" ]'
check "DS-1259 AC1 a forced fallback records the drawn route, the preflight-selected one and why" \
  '[ "$(launch WM-2 "[.routes, .outcome, .fallback]")" = "[{\"configured\":\"opus\",\"drawn\":\"sonnet\",\"preflight\":\"opus\"},\"spawned\",{\"from\":\"sonnet\",\"reason\":\"model_rejected\"}]" ]'
# AC4: the same three starts again with capture off, then with a sink that cannot be written: the
# preflights and spawns they make are the same as with capture on. Sorted, as starts overlap and each
# stub writes its own line.
wm_trace(){ sort "$T/wm-preflights"; sort "$T/wm-spawns"; sort "$T/wm-whys"; }
trace_on=$(wm_trace)
wm_again(){ for k in WM-1 WM-2 WM-3; do q set "$k" state=triaged session_id=null; done; : > "$T/wm-spawns"; : > "$T/wm-preflights"; : > "$T/wm-whys"; }
wm_again; lines_before=$(cat "$T/state-wm/workers/"*.launch.jsonl | wc -l)
DESK_LAUNCH_EVIDENCE=off node "$B/pass.mjs" >/dev/null 2>&1; trace_off=$(wm_trace)
check "DS-1259 AC4 with capture off the draw, preflights and launch arguments are the same, and nothing is recorded" \
  '[ -n "$trace_on" ] && [ "$trace_off" = "$trace_on" ] && [ "$(cat "$T/state-wm/workers/"*.launch.jsonl | wc -l)" = "$lines_before" ]'
wm_again; mv "$T/state-wm/workers" "$T/state-wm/workers.kept"; : > "$T/state-wm/workers"
node "$B/pass.mjs" >/dev/null 2>&1; trace_nosink=$(wm_trace)
rm -f "$T/state-wm/workers"; mv "$T/state-wm/workers.kept" "$T/state-wm/workers"
check "DS-1259 AC4 with the sink unwritable the draw, preflights and launch arguments are the same" '[ "$trace_nosink" = "$trace_on" ]'
# DS-1260 AC2: the shadow observer (model-router-observe.mjs) on, with its store unavailable: the pass
# neither runs nor waits on it, so the same starts make the same draw, preflights and launches.
mkdir -p "$T/usage-obs"; : > "$T/usage-obs/model-router-observer"
printf '{"shadow":"on","approval":{"provider":"opencode-go","origin":"https://opencode.ai","projection_version":1,"approved_at":"2026-12-01T00:00:00Z","revoked_at":null},"key_file":"router.key","deadline_ms":120000,"request_limit_per_day":5,"billing":{"limits_verified":true,"overage":false,"shares_quota_with_workers":false},"observe":{"activated_at":"2026-01-01T00:00:00Z","until":null,"retention_days":7}}' > "$T/usage-obs/model-router.json"
# Its policy prices each plan's allowance and ranks routes by cost, and puts another route than the row's first.
obs_policy=$(node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const [f, bin] = process.argv.slice(1), s = JSON.parse(readFileSync(f, "utf8"));
  const route = (provider, model, harness) => ({ provider, model, harness, effort: "high", tools: ["bash"], data_handling: "no-training", evidence: { verified_at: "2026-12-01T00:00:00.000Z", expires_at: "2099-01-01T00:00:00.000Z" } });
  s.router = { requirements: { harnesses: ["claude-code", "codex"], tools: ["bash"], context_tokens: 200000, data_handling: ["no-training"] }, threshold: 0.6, allowance: { reserve: 0.4 },
    candidates: [route("claude", "claude-haiku-5-5", "claude-code"), route("claude", "claude-opus-5-5", "claude-code")],
    economics: { value_of_time_gbp_per_hour: 0, allowance_rate: 1, order: ["claude/claude-haiku-5-5@claude-code:high"], data_handling: { claude: "no-training" } } };
  writeFileSync(f, JSON.stringify(s));
  const { loadPolicy } = await import(`${bin}/model-router.mjs`), { dirname } = await import("node:path");
  console.log(loadPolicy(dirname(f)).invalid ?? "sound");' "$T/usage-obs/model-router.json" "$B" 2>&1)
wm_again; DESK_USAGE_DIR="$T/usage-obs" node "$B/pass.mjs" >/dev/null 2>&1; trace_obs=$(wm_trace)
check "DS-1260 AC2 with observation on, a policy that prices and ranks routes, and its store unavailable, the draw, preflights and launch arguments are the same" \
  '[ "$obs_policy" = sound ] && [ "$trace_obs" = "$trace_on" ] && [ -f "$T/usage-obs/model-router-observer" ] && [ ! -e "$T/usage-obs/model-router-requests.jsonl" ]'
for k in WM-1 WM-2 WM-3; do q set "$k" state=done session_id=null; done
fm_pin='levers={"set":["finder-model"],"arms":{"finder-model":"haiku"},"trial_ids":{},"values":{"finder-model":"haiku"},"at":"2026-11-27T00:00:00Z"}'
q add WM-4; q set WM-4 state=triaged lane=A branch=feat/WM-4 "$fm_pin"
q add WM-5; q set WM-5 state=triaged lane=A branch=feat/WM-5 "$fm_pin"
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1036 AC5 a drawn finder model the CLI cannot start on: proved beside the row's, then the finders run on the row's, and the start says so" \
  'grep -qx "WM-4 model=opus drawn= finder= drawn_finder=haiku" "$T/wm-preflights" && [ "$(grep -c "^WM-4 model=opus drawn= finder= drawn_finder=$" "$T/wm-preflights")" = 1 ] && grep -qx "WM-4 model=opus fallback= finder_fallback=haiku" "$T/wm-spawns" && [ "$(field WM-4 finder_fallback)" = "\"haiku\"" ] && [ "$(field WM-1 finder_fallback)" = null ] && echo "$out" | grep -q "WM-4 .*the finder-model lever drew haiku, which the CLI could not start on"'
check "DS-1036 a drawn finder model failing beside another check is no fallback: the preflight's failure stands and nothing starts" \
  '[ "$(grep -c "^WM-5 " "$T/wm-preflights")" = 1 ] && ! grep -q "^WM-5 " "$T/wm-spawns" && [ "$(field WM-5 state)" != "\"running\"" ] && [ "$(field WM-5 finder_fallback)" = null ]'
check "DS-1259 AC1 a failed preflight is an attempt's outcome, with no session" '[ "$(launch WM-5 "[.outcome, .session]")" = "[\"preflight_failed\",null]" ]'
# DS-1200: an endpoint value whose endpoint cannot be used (no providers file in this scratch HOME, so
# no key file) is refused before any preflight on it, and the start runs on the row's model.
for k in WM-4 WM-5; do q set "$k" state=done session_id=null; done
q add WM-6; q set WM-6 state=triaged lane=A branch=feat/WM-6 "$(wm_pin opencode-go/kimi-k3.1-pro '"worker-model"')"
# The repo's config §3 opencode-go row names the model (DS-1452), so the refusal is the endpoint's own.
node -e 'const fs = require("fs"); const [src, dst] = process.argv.slice(1); fs.writeFileSync(dst, fs.readFileSync(src, "utf8").replace(/^(\| `pr-images` .*)$/m, "$1\n| `opencode-go` | The OpenCode Go models that may be sent repo content | `no` | `kimi-k3.1-pro eu zero-retention` |"))' "$DESK_CONFIG" "$T/config-wm6.md"
out=$(DESK_CONFIG="$T/config-wm6.md" node "$B/pass.mjs" 2>&1)
check "DS-1200 AC3 an endpoint value its endpoint refuses: the start runs on the row's model, never preflighted on the endpoint, and its start record says why" \
  'grep -qx "WM-6 model=opus fallback=opencode-go/kimi-k3.1-pro" "$T/wm-spawns" && ! grep -q "^WM-6 model=opencode-go" "$T/wm-preflights" && [ "$(field WM-6 model_fallback)" = "\"opencode-go/kimi-k3.1-pro\"" ] && grep -q "^WM-6 why=there is no providers file at " "$T/wm-whys" && echo "$out" | grep -q "WM-6 .*model=opus (the worker-model lever drew opencode-go/kimi-k3.1-pro, whose endpoint refused the start: there is no providers file at "'
check "DS-1259 AC5 an endpoint refusal is recorded as a code, never its reason in words, which names a path" \
  '[ "$(launch WM-6 "[.routes.drawn, .routes.preflight, .fallback]")" = "[\"opencode-go/kimi-k3.1-pro\",\"opus\",{\"from\":\"opencode-go/kimi-k3.1-pro\",\"reason\":\"endpoint_refused\"}]" ] && ! grep -q "providers file" "$T/state-wm/workers/WM-6.launch.jsonl"'
# A ticket with a draft PR behind it that starts at Stage 0 again is no fresh local build.
q set WM-6 state=done session_id=null
q add WM-7; q set WM-7 state=triaged lane=A branch=feat/WM-7 draft_pr=97
node "$B/pass.mjs" >/dev/null 2>&1
check "DS-1259 AC3 a Stage 0 start with a draft PR behind it is recorded as restarted, not fresh" \
  '[ "$(launch WM-7 "[.kind, .outcome]")" = "[\"restarted\",\"spawned\"]" ]'

echo "pass: $PASS passed, $FAIL failed"; rm -rf "$T"; [ "$FAIL" -eq 0 ]
