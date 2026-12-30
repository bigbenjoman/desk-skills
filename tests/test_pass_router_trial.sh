#!/usr/bin/env bash
# suite: pass: the router trial (an approved review repair on its route, its control, one on another model stopped)
# layer: L3
# covers: desk/bin/pass/router-trial-run.mjs desk/bin/pass/router-live-run.mjs desk/bin/pass.mjs desk/bin/model-router-pilot.mjs
# The real pass.mjs over a trial signed by a key made here, with stub claude, gh, setup-worktree and spawn-worker
# (tests/pass_setup.sh). The stub worker writes what it was started with, and the log a session would. Scratch HOME only.
# check() evals its condition string, so the variables it reads look unused to shellcheck.
# shellcheck disable=SC2034
# shellcheck source=pass_setup.sh
. "$(dirname "$0")/pass_setup.sh"
pick_up
export DESK_USAGE_DIR="$T/usage" DESK_QUEUE="$T/queue-rt.json" DESK_AUTOPILOT_STATE="$T/state-rt"
mkdir -p "$DESK_USAGE_DIR/model-router-pilot" "$T/state-rt/logs" "$T/state-rt/triage"
SHA40=$(printf 'd%.0s' {1..40})
printf '{ "commit": "%s", "dirty": false, "at": "2026-11-28T10:00:00Z", "from": null }\n' "$SHA40" > "$DESK_HOME/installed.json"
# The login's allowance, read a moment ago with room left: a route whose allowance nobody read does not qualify.
printf '{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":0.1,"resetsAt":%s},"seven_day":{"utilization":0.1,"resetsAt":%s}}}}\n' \
  "$(( $(date +%s) + 3600 ))" "$(( $(date +%s) + 86400 ))" > "$DESK_USAGE_DIR/probe.log"

# RT-1 is the plan's repair and RT-2 its control; RT-3's repair is in no plan, and RT-4 is a second pilot.
q init rt; q set-batch concurrency=3
for k in RT-1 RT-2 RT-3 RT-4; do
  git -C "$T/repo" worktree add -q -b "fix/$k" "$T/wt/$k" 2>/dev/null
  GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z git -C "$T/wt/$k" commit -q --allow-empty -m "$k"
  printf '{"ticket":"%s","summary":"s","files_in_scope":["src/list-%s.ts"]}' "$k" "$k" > "$T/state-rt/triage/$k.json"
  q add "$k"; q set "$k" state=done
done
ready(){ q set "$1" state=triaged lane=A "branch=fix/$1" "worktree=$T/wt/$1" "fix={\"try\":1,\"of\":2,\"pr\":5${1#RT-},\"kind\":\"review\",\"at\":\"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)\",\"what\":\"a P1 review finding\"}"; }
for k in RT-1 RT-2 RT-3; do ready $k; done
# RT-1 is also an approved lane C ticket, whose own cap is $40 wherever no trial sets one.
q set RT-1 'approved_lane_c={"by":"ben","at":"2026-12-29T10:00:00Z","line":"2026-12-29 Ben: Approved to run in the batch as lane C."}'

cat > "$T/plan.mjs" <<EOF
import { generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const { planDigest } = await import('$B/model-router-report.mjs'), { stable } = await import('$B/desk-ci.mjs'), { repoSlug } = await import('$B/desk-env.mjs');
const usage = process.env.DESK_USAGE_DIR, out = join(usage, 'model-router-pilot'), at = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const head = (k) => execFileSync('git', ['-C', '$T/wt/' + k, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const put = (f, v) => writeFileSync(f, JSON.stringify(v)), CODEX = 'codex/gpt-6.1-sol@codex:medium', route = process.argv[2] === 'codex' ? CODEX : 'claude/claude-sonnet-5-6@claude-code:high';
const body = { v: 1, repo: repoSlug(), activity: 'repairs', frozen_at: at(-2), route, control_route: 'claude/claude-opus-5-6@claude-code:high',
  cases: [{ ticket: 'RT-1', head: head('RT-1'), control: 'RT-2' }, { ticket: 'RT-4', head: head('RT-4'), control: 'RT-5' }], limits: { attempt_usd: 4, total_usd: 20, retries: 0 },
  thresholds: { min_pairs: 2, quality_min_diff: 0, throughput_min_ratio: 1, cost_max_ratio: 1, abort: { failed_attempts: 2, unknown_costs: 2 } } };
const plan = { ...body, digest: planDigest(body) }, k = generateKeyPairSync('ed25519');
const a = { v: 1, plan_digest: plan.digest, repo: plan.repo, activity: plan.activity, repo_revision: '$SHA40', approved_by: 'Owner', approved_at: at(-1), expires_at: at(24), revoked_at: null, cap_usd: 20, adapter: 'desk-worker' };
put(join(out, 'plan.json'), plan);
put(join(out, 'approvers.json'), { Owner: k.publicKey.export({ type: 'spki', format: 'pem' }) });
put(join(out, 'approval.json'), { ...a, signature: sign(null, Buffer.from(stable(a)), k.privateKey).toString('base64') });
const evidence = { verified_at: at(-24), expires_at: at(240) }, c = { provider: 'claude', harness: 'claude-code', effort: 'high', tools: ['bash', 'edit'], data_handling: 'no-training', evidence };
put(join(usage, 'model-router.json'), { router: { requirements: { harnesses: ['claude-code', 'codex'], tools: ['bash', 'edit'], context_tokens: 200000, data_handling: ['no-training'] },
  candidates: [{ ...c, model: 'claude-opus-5-6' }, { ...c, model: 'claude-sonnet-5-6' }, { ...c, provider: 'codex', model: 'gpt-6.1-sol', harness: 'codex', effort: 'medium' }], activities: { repairs: { routes: [route] } } } });
EOF
node "$T/plan.mjs" || { echo "FAIL the plan could not be made"; exit 1; }
LEDGER="$DESK_USAGE_DIR/model-router-pilot/paid/ledger.jsonl"

# RT-1's session names Sonnet 5.7, not the approved 5.6: still running, as its log is this fresh.
cat > "$T/desk/bin/spawn-worker.sh" <<EOF
if [ "\$3" = preflight ]; then echo "[preflight] pass"; echo "[preflight] cost=0.25 turns=1"; exit 0; fi
echo "\$1 trial=\${AUTOPILOT_ROUTER_TRIAL:-} model=\${AUTOPILOT_MODEL:-} effort=\${AUTOPILOT_EFFORT:-} budget=\${AUTOPILOT_BUDGET_USD:-}" >> "$T/rt-starts"
printf '{"type":"desk_spawn","session":"%s","stage":"task","model":"m","effort":"e","at":"%s"}\n{"type":"system","subtype":"init","session_id":"%s","model":"claude-sonnet-5-7"}\n' "\$3" "\$(date -u +%Y-%m-%dT%H:%M:%SZ)" "\$3" >> "\$DESK_AUTOPILOT_STATE/logs/\$1.log"
echo "[spawn] ticket=\$1"
EOF
# What the last pass said of ticket $1's start: the report puts every start on one line.
said(){ echo "$out" | grep '^spawned: ' | tr '|' '\n' | grep -E "(^spawned:)? *$1 port="; }
: > "$T/rt-starts"; out=$(node "$B/pass.mjs" 2>&1)
check "DS-2083 AC1 the approved repair starts on its route, at its effort and under its limit less its preflight, not under an approved lane C cap" 'grep -qx "RT-1 trial=pilot model=claude-sonnet-5-6 effort=high budget=3.35" "$T/rt-starts" && echo "$out" | grep -qF "(router trial attempt RT-1.pilot.1.build)"'
check "DS-2083 AC1 and the ledger has its reservation and its session" '[ "$(jq -r "select(.kind == \"launch\") | .session" "$LEDGER")" = "$(field RT-1 session_id | tr -d \")" ] && [ "$(jq -c "select(.kind == \"reserve\") | .usd" "$LEDGER")" = 4 ]'
check "DS-2083 AC2 its control starts on the configured model, at its route's effort, recorded with its pair" 'grep -qx "RT-2 trial=control model=opus effort=high budget=" "$T/rt-starts" && [ "$(jq -r "select(.kind == \"control\") | .ticket + \" \" + .pair" "$LEDGER")" = "RT-2 RT-1" ]'
check "DS-2083 AC4 a repair in no plan starts as it always did, with nothing said of the trial" 'grep -qE "^RT-3 trial= model=[a-z]+ effort= budget=$" "$T/rt-starts" && said RT-3 | grep -q "model=" && ! said RT-3 | grep -q "router trial"'

for k in RT-2 RT-3; do q set $k state=done; done; ready RT-4
out=$(node "$B/pass.mjs" 2>&1)
check "DS-2083 AC5 the attempt whose session named another model is stopped, and its repair starts again on the configured model, under its approved lane C cap" 'echo "$out" | grep -q "RT-1: router trial attempt RT-1.pilot.1.build ran on another model" && [ "$(grep -c "^RT-1 " "$T/rt-starts")" = 2 ] && tail -n 2 "$T/rt-starts" | grep -qE "^RT-1 trial= model=opus effort= budget=40$"'
check "DS-2083 AC5 and no new attempt starts: the next named repair runs as usual, saying why" 'grep -qE "^RT-4 trial= model=opus effort= budget=$" "$T/rt-starts" && said RT-4 | grep -q "named in the router trial, started as usual: .*ran claude-sonnet-5-7" && [ "$(grep -c "\"kind\":\"reserve\"" "$LEDGER")" = 1 ]'

# Live routing over the same pass: the approval levers.mjs route writes, made here on a made-up report.
LIVE="$DESK_USAGE_DIR/model-router-live"
rm -r "$DESK_USAGE_DIR/model-router-pilot"
cat > "$T/live.mjs" <<EOF
const { approveLive, endLive } = await import('$B/model-router-live.mjs'), { repoSlug } = await import('$B/desk-env.mjs');
const plan = { digest: 'd', repo: repoSlug(), activity: 'repairs', arm: 'control', route: 'claude/claude-sonnet-5-6@claude-code:high', control_route: 'claude/claude-opus-5-6@claude-code:high', thresholds: { abort: { failed_attempts: 2, unknown_costs: 9 } } };
if (process.argv[2] === 'off') endLive({ repo: plan.repo });
else approveLive({ repo: plan.repo, activity: 'repairs', cap_usd: 50, report: { verdict: 'ready_for_decision', blocks: [], plan } });
EOF
sed 's|"activities":{"repairs":{"routes":\[[^]]*\]}}|"activities":{"repairs":{"routes":["claude/claude-opus-5-6@claude-code:high","claude/claude-sonnet-5-6@claude-code:high"]}}|' "$DESK_USAGE_DIR/model-router.json" > "$T/policy.json" && mv "$T/policy.json" "$DESK_USAGE_DIR/model-router.json"
only(){ for k in RT-1 RT-2 RT-3 RT-4; do q set $k state=done; done; : > "$T/rt-starts"; ready "$1"; }
only RT-3; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1909 AC1 with no approval a repair starts on the configured model" 'grep -qE "^RT-3 trial= model=opus effort= budget=$" "$T/rt-starts" && [ ! -e "$LIVE" ]'
node "$T/live.mjs" on; only RT-3; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1909 AC2 approved, a repair starts on the route the router chose" 'grep -qx "RT-3 trial=live model=claude-sonnet-5-6 effort=high budget=" "$T/rt-starts" && said RT-3 | grep -q "(live routing chose claude/claude-sonnet-5-6@claude-code:high)"'
check "DS-1909 AC6 its start is one decision: one line, and the launch record drew that model with no fallback" '[ "$(jq -r "select(.kind == \"start\") | .session" "$LIVE/paid/ledger.jsonl")" = "$(field RT-3 session_id | tr -d \")" ] && [ "$(tail -n 1 "$T/state-rt/workers/RT-3.launch.jsonl" | jq -c "[.routes.drawn, .routes.preflight, .fallback]")" = "[\"claude-sonnet-5-6\",\"claude-sonnet-5-6\",\"none\"]" ]'
# Its session named Sonnet 5.7, as the stub's all do.
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1909 AC4 its session named another model, so it is stopped and the repair starts on the next approved route" 'echo "$out" | grep -q "RT-3: live routing started it on claude/claude-sonnet-5-6@claude-code:high and its session ran claude-sonnet-5-7" && tail -n 1 "$T/rt-starts" | grep -qx "RT-3 trial=live model=claude-opus-5-6 effort=high budget="'
out=$(node "$B/pass.mjs" 2>&1)
check "DS-1909 AC5 at the limit of failed starts it is off, and the repair starts on the configured model" 'echo "$out" | grep -q "live routing: off for repairs in .*quality limit" && tail -n 1 "$T/rt-starts" | grep -qE "^RT-3 trial= model=opus effort= budget=$"'
node "$T/live.mjs" on; node "$T/live.mjs" off; only RT-2; out=$(node "$B/pass.mjs" 2>&1)
check "DS-1909 AC5 turned off by hand, new repairs start on the configured model" 'grep -qE "^RT-2 trial= model=opus effort= budget=$" "$T/rt-starts"'

# A trial of Codex in the same folder, on this computer's Codex login: its settings, model catalog, a reading of its
# allowance from a session a moment ago, and a codex that says it is signed in. The repo still codes on Claude.
CX="$HOME/.codex"; mkdir -p "$CX/sessions/2026/12/30" "$DESK_USAGE_DIR/model-router-pilot"
printf 'model = "gpt-6.1-sol"\n' > "$CX/config.toml"; echo '{"auth_mode":"chatgpt"}' > "$CX/auth.json"
echo '{"models":[{"slug":"gpt-6.1-sol","context_window":400000}]}' > "$CX/models_cache.json"
printf '{"timestamp":"%s","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":10,"window_minutes":10080,"resets_at":%s}}}}\n' \
  "$(ago 60)" "$(( $(date +%s) + 86400 ))" > "$CX/sessions/2026/12/30/rollout-1.jsonl"
printf '#!/bin/sh\ncase "$1" in mcp) echo "[]" ;; --version) echo "codex-cli 0.177.4" ;; *) echo "Logged in" ;; esac\n' > "$T/stub/codex"; chmod +x "$T/stub/codex"
sed "s/^| \`pr-images\`.*/&\n| \`codex-review\` | Send diffs to Codex | \`yes\` | \`yes\` |/" "$T/config.md" > "$T/config-cx.md"
export DESK_CONFIG="$T/config-cx.md"
sed "s|^echo \"\\\$1 trial=.*|&\necho \"\$1 codex=\${AUTOPILOT_CODEX_HOME:-} fix=\${AUTOPILOT_CODEX_FIX:-}\" >> \"$T/rt-codex\"|" "$T/desk/bin/spawn-worker.sh" > "$T/spawn-cx.sh" && mv "$T/spawn-cx.sh" "$T/desk/bin/spawn-worker.sh"
node "$T/plan.mjs" codex || { echo "FAIL the Codex plan could not be made"; exit 1; }
: > "$T/rt-codex"; only RT-1; out=$(node "$B/pass.mjs" 2>&1)
check "DS-2092 AC1 with no Claude-only report a Codex plan starts nothing: the repair starts as usual, saying which report is missing" 'grep -q "^RT-1 trial= model=opus" "$T/rt-starts" && said RT-1 | grep -q "started as usual: .*no finished report of a trial with Claude on both sides is kept in .*/model-router-pilot/reports" && [ ! -s "$LEDGER" ]'
node --input-type=module -e "const { pilotDir, writeReport } = await import('$B/router-codex.mjs'); const c = 'claude/claude-opus-5-6@claude-code:high';
writeReport(pilotDir(), { verdict: 'blocked', plan: { digest: 'c'.repeat(16), route: c, control_route: c } }, { stamp: '', now: Date.now() });"
: > "$T/rt-codex"; only RT-1; out=$(node "$B/pass.mjs" 2>&1)
check "DS-2092 AC2 with one, the approved repair starts on Codex as a fix-up of its PR, under its limit less its preflight" 'grep -qx "RT-1 trial=pilot model=gpt-6.1-sol effort=medium budget=3.35" "$T/rt-starts" && grep -qx "RT-1 codex=$CX fix=51" "$T/rt-codex" && said RT-1 | grep -q "Codex.*(codex exec).*(router trial attempt RT-1.pilot.1.build)"'
check "DS-2092 AC2 recorded as a trial attempt on that route, its session on the Codex login" '[ "$(jq -r "select(.kind == \"reserve\") | .route" "$LEDGER")" = "codex/gpt-6.1-sol@codex:medium" ] && [ "$(field RT-1 login.codex.folder)" = "\"$CX\"" ]'
# Its log says its session ran Sonnet, as the stub's all do.
ready RT-4; out=$(node "$B/pass.mjs" 2>&1)
check "DS-2092 AC3 its log names another model, so it is stopped and no new attempt starts" 'echo "$out" | grep -q "RT-1: router trial attempt RT-1.pilot.1.build ran on another model" && grep -qE "^RT-4 trial= model=opus" "$T/rt-starts" && grep -qx "RT-4 codex= fix=" "$T/rt-codex" && [ "$(grep -c "\"kind\":\"reserve\"" "$LEDGER")" = 1 ]'

echo "pass: $PASS passed, $FAIL failed"; [ "$FAIL" -eq 0 ]
