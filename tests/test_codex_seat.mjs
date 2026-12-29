// suite: DS-2107 a clean review that ran with no Codex seat merges nothing until Codex has read that head
// layer: L2
// covers: desk/bin/codex-seat.mjs desk/bin/shadow-items.mjs desk/bin/gate.mjs desk/bin/codex-login.mjs desk/bin/undraft.mjs desk/bin/review-threads.mjs desk/bin/fix-tries.mjs desk/bin/pass/undraft.mjs desk/bin/pass/fix-tries.mjs desk/bin/pass/pr-status.mjs desk/bin/shadow-review.mjs skills/desk-review/bin/verdict.mjs
// The review bodies are verdict.mjs's own. Scratch config, home, state and login only; no GitHub call.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { methodLine, render, validateResults } from '../skills/desk-review/bin/verdict.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('codex-seat-');
const [home, login, claude] = ['home', 'login', 'claude'].map((d) => join(T, d));
const SHADOW = join(home, '.desk-autopilot', 'acme__widgets', 'shadow-review.json');
for (const d of [login, claude, dirname(SHADOW), join(T, 'bin')]) mkdirSync(d, { recursive: true });
// A codex signed in while its login folder holds auth.json, which takes every flag desk passes.
writeFileSync(join(T, 'bin', 'codex'), `#!/bin/sh
[ "$1 $2" = "login status" ] && { [ -e "$CODEX_HOME/auth.json" ] || { echo "Not logged in"; exit 1; }; }
exit 0
`, { mode: 0o755 });
const signedIn = (yes) => (yes ? writeFileSync(join(login, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' })) : rmSync(join(login, 'auth.json')));
signedIn(true);
const config = (perm) => {
  const p = join(T, `config-${perm}.md`);
  writeFileSync(p, `## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`codex-review\` | Cross-vendor refutation | \`yes\` | \`${perm}\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | \`none\` |
| Codex review | \`finder=default:medium refuter=default:low timeout=600\` | \`finder=gpt-5.6-sol:medium refuter=gpt-5.6-sol:low timeout=10\` |
`);
  return p;
};
const subs = (name, reviews) => {
  const p = join(T, `${name}.md`);
  writeFileSync(p, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| codex | main | ${login} | default |\n| claude | rev | ${claude} | unused |\n\n| Repo | Coding | Reviews |\n|---|---|---|\n| acme__widgets | - | ${reviews} |\n`);
  return p;
};
const catalog = (...slugs) => writeFileSync(join(login, 'models_cache.json'), JSON.stringify({ models: slugs.map((slug) => ({ slug })) }));
const ON_CODEX = subs('codex-reviews', 'codex main'), ON_CLAUDE = subs('claude-reviews', 'claude rev');
// Set before desk's modules load, which read HOME once.
for (const k of Object.keys(process.env)) if (/^(?:DESK_|AUTOPILOT_|CODEX_)/.test(k)) delete process.env[k];
Object.assign(process.env, { PATH: `${join(T, 'bin')}:${process.env.PATH}`, HOME: home, DESK_HOME: join(T, 'desk'), DESK_CONFIG: config('yes'), DESK_REPO_OVERRIDE: 'acme/widgets', DESK_SUBSCRIPTIONS: ON_CODEX, DESK_AUTOPILOT_STATE: dirname(SHADOW), DESK_QUEUE: join(T, 'queue.json') });
const { verdictAtHead } = await import('../desk/bin/undraft.mjs');
const { driverReviewTry, fixBrief, seatTry } = await import('../desk/bin/fix-tries.mjs');
const { seatWait } = await import('../desk/bin/codex-login.mjs');
const { forgetReads } = await import('../desk/bin/desk-env.mjs');
const { statusOfView } = await import('../desk/bin/pass/pr-status.mjs');
const { decideUndraft } = await import('../desk/bin/pass/undraft.mjs');
const { readVerdict } = await import('../desk/bin/review-threads.mjs');
const { ALL_ZERO: CLEAN, driveFixTries, driveUndraft, fixReads, fixSnap, undraftSnap } = await import('./pass_steps_setup.mjs');

const HEAD = 'a'.repeat(40), OLD = 'b'.repeat(40);
const FAULT = "config fault: worker-policy.mjs refused the Codex call: the login's catalog does not list gpt-5.6-sol; arguments: exec";
const seats = (codex) => [{ role: 'correctness', vendor: 'claude', status: 'ran' }, ...(codex ? [{ role: 'codex', vendor: 'codex', status: 'ran' }] : [])];
const results = (codex, more = {}, sha = HEAD) => ({ sha, round: 1, gaps: 0, skipped_files: 0, seats: seats(codex), findings: [], ...more });
const post = (r, id = 'R1') => ({ id, author: { login: 'ben' }, submittedAt: '2026-12-29T11:10:00Z', commit: { oid: r.sha }, body: render(r) });
const without = post(results(false, { codex: { fault: FAULT } })), withSeat = post(results(true), 'R2');
const at = (...reviews) => verdictAtHead(reviews, 'ben', HEAD, CLEAN).v;

// ---- which reviews are held
t('AC2 a clean review with no Codex seat is not clean, for that alone', [at(without).clean, at(without).seat, /ran with no Codex seat/.test(at(without).why)], [false, true, true]);
t('AC2 one whose Codex seat ran is', at(withSeat).clean, true);
t('AC2 and so is the head once Codex has read it after one without', at(without, withSeat).clean, true);
t('AC2 under a plain-text clean row too', verdictAtHead([without], 'ben', HEAD, 'no findings').v.seat, true);
t('AC2 a review carried to the head from an older one is held as it was there', verdictAtHead([post(results(false, {}, OLD))], 'ben', HEAD, CLEAN, () => true).v.seat, true);
t('a review with findings and no Codex seat keeps its own reason', at(post(results(false, { findings: [{ id: 'F1', seat: 'correctness', severity: 'P1', where: 'a.js:1', result: 'CONFIRMED', refuted_by: 'claude' }] }))).why.includes('p1=1'), true);
const under = (vars, fn) => { const was = { ...process.env }; Object.assign(process.env, vars); try { return fn(); } finally { for (const k of Object.keys(vars)) if (k in was) process.env[k] = was[k]; else delete process.env[k]; } };
t('a repo reviewed on a Claude login is not held', under({ DESK_SUBSCRIPTIONS: ON_CLAUDE }, () => at(without).clean), true);
t('nor one whose codex-review is not yes', ['no', 'ask'].map((perm) => under({ DESK_CONFIG: config(perm) }, () => at(without).clean)), [true, true]);
t('nor one told to do without Codex', under({ AUTOPILOT_ALLOW_NO_CODEX: '1' }, () => at(without).clean), true);

// ---- the merge driver's read
const payload = (...nodes) => ({ data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes } } } } });
const cli = (...nodes) => JSON.parse(spawnSync('node', [join(BIN, 'review-threads.mjs'), 'verdict', '--handle', 'ben', '--clean', CLEAN, '--base', 'main', '--pr', '7'], { input: JSON.stringify(payload(...nodes)), encoding: 'utf8' }).stdout);
t('AC2 the merge driver reads it as not clean, and merges on the one with a Codex seat', [cli(without).clean, cli(without).seat, cli(without, withSeat).clean], [false, true, true]);

// ---- a session's own arming and merge, which gate.mjs may-arm goes before
const mayArm = (nodes, args, vars = {}) => {
  writeFileSync(join(T, 'pr.json'), JSON.stringify({ headRefOid: HEAD, reviews: nodes }));
  writeFileSync(join(T, 'bin', 'gh'), nodes ? `#!/bin/sh\ncat "${join(T, 'pr.json')}"\n` : '#!/bin/sh\necho "HTTP 502" >&2\nexit 1\n', { mode: 0o755 });
  const r = spawnSync('node', [join(BIN, 'gate.mjs'), 'may-arm', ...args], { env: { ...process.env, DESK_GITHUB_HANDLE: 'ben', ...vars }, encoding: 'utf8' });
  return [r.status, /ran with no Codex seat/.test(r.stderr)];
};
t('AC2 no session arms or merges a PR Codex has not read', [mayArm([without], ['7']), mayArm([without], ['7', '--merge'])], [[3, true], [3, true]]);
t('AC2 nor one with that review at an older head', mayArm([post(results(false, {}, OLD))], ['7', '--merge']), [3, true]);
t('and it may once Codex has', [mayArm([without, withSeat], ['7']), mayArm([without, withSeat], ['7', '--merge'])], [[0, false], [0, false]]);
t('or in a repo Codex does not review', mayArm([without], ['7', '--merge'], { DESK_CONFIG: config('no') }), [0, false]);
// A cloud ticket's review may be its session's, under the login that opened the PR.
const cloudQueue = (pr) => writeFileSync(join(T, 'queue.json'), JSON.stringify({ tickets: { 'T-1': { key: 'T-1', state: 'done', location: 'cloud', cloud: { pr, opener: 'cloud-bot' } } } }));
const byCloud = { ...without, author: { login: 'cloud-bot' } };
cloudQueue(7);
t('AC2 nor a cloud ticket\'s PR whose session reviewed it with no Codex', mayArm([byCloud], ['7', '--merge']), [3, true]);
cloudQueue(8);
t('that login\'s review of another PR is not read', mayArm([byCloud], ['7', '--merge']), [0, false]);
rmSync(join(T, 'queue.json'));
t('one whose reviews cannot be read is neither', mayArm(null, ['7', '--merge']), [1, false]);
t('a flag it does not know is refused', [['7', '--merged'], ['7', '--merge', '--repo'], ['7', '--merge', 'x', 'y']].map((a) => mayArm([withSeat], a)[0]), [1, 1, 1]);
// The command desk prints names its repo, and is run from anywhere.
t('AC2 the printed command, run in the PR\'s own repo, is held', mayArm([without], ['7', '--merge', '--repo', 'Acme/Widgets']), [3, true]);
t('and goes through once Codex has read it', mayArm([without, withSeat], ['7', '--merge', '--repo', 'acme/widgets']), [0, false]);
t('AC2 run in another repo\'s checkout it merges nothing, that repo not Codex\'s included', [{}, { DESK_CONFIG: config('no') }].map((vars) => mayArm([withSeat], ['7', '--merge', '--repo', 'acme/other'], vars)[0]), [1, 1]);
t('AC2 nor in a folder with no desk config', [['7', '--merge'], ['7', '--merge', '--repo', 'acme/widgets']].map((a) => mayArm([without], a, { DESK_CONFIG: join(T, 'none.md') })[0]), [1, 1]);
const BROKEN = join(T, 'broken.md');
writeFileSync(BROKEN, '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| nonsense | x |\n');
t('AC2 a config or subscriptions file that cannot be read holds, saying so', [{ DESK_CONFIG: join(T, 'none.md') }, { DESK_SUBSCRIPTIONS: BROKEN }].map((vars) => under(vars, () => { forgetReads(); const v = at(without); return [v.seat, /could not be read/.test(v.why), /could not be read/.test(seatWait(HEAD))]; })), [[true, true, true], [true, true, true]]);
forgetReads();
t('AC2 and no session merges past the second either', mayArm([without], ['7', '--merge'], { DESK_SUBSCRIPTIONS: BROKEN })[0], 1);

// ---- what the pass records of an open PR, which each line asking a person to merge it reads
const view = (more, ...reviews) => ({ state: 'OPEN', headRefOid: HEAD, reviews, ...more });
const status = (v) => statusOfView(v, 7, { handle: 'ben', cleanRow: () => CLEAN }).unseated ?? null;
t('AC2 an open PR whose clean review ran with no Codex seat is recorded so, until one has', [status(view({}, without)), status(view({}, without, withSeat)), status(view({ state: 'MERGED' }, without))], [at(without).why, null, null]);
t('and one a cloud session\'s login reviewed', statusOfView(view({}, byCloud), 7, { handle: 'ben', cleanRow: () => CLEAN, loginsOf: () => 'ben,cloud-bot' }).unseated, at(without).why);

// ---- when a review sent for it could run
catalog('gpt-reserve');
t('AC2 with no model to stand in, no review is sent', /no model that can stand in for gpt-5\.6-sol \(it lists gpt-reserve\)/.test(seatWait(HEAD)), true);
rmSync(join(login, 'models_cache.json'));
t('nor with the catalog unreadable', /catalog is unreadable/.test(seatWait(HEAD)), true);
catalog('gpt-6.1-sol');
t('and one is once a model can stand in', seatWait(HEAD), null);
signedIn(false);
t('AC2 none is sent while the reviews login is signed out', /is not signed in/.test(seatWait(HEAD)), true);
signedIn(true);
const slow = join(login, '.desk-slow-starts');
writeFileSync(slow, JSON.stringify({ count: 3, at: Date.now(), until: Date.now() + 600_000, slug: null }));
t('nor while it is held after slow starts', /is held until/.test(seatWait(HEAD)), true);
rmSync(slow);

// ---- a cloud session's PR, which its shadow review reads with Codex
const shadow = (item) => writeFileSync(SHADOW, JSON.stringify({ items: { 'T-1#7': { ticket: 'T-1', pr: 7, head: HEAD, ...item } } }));
shadow({ state: 'running' });
t('a head whose shadow review is under way waits for it', [at(without).seat, /local review of that head/.test(seatWait(HEAD))], [true, true]);
shadow({ state: 'logged', codex_at: HEAD });
t('AC2 one whose shadow review ran Codex at it is clean', at(without).clean, true);
shadow({ state: 'logged', codex_at: null });
t('AC2 one whose shadow review ran without Codex is not', [at(without).seat, seatWait(HEAD)], [true, null]);
rmSync(SHADOW);

// ---- the try a held head gets
const why = at(without).why;
const tk = (fix_tries = []) => ({ key: 'T-1', state: 'done', branch: 'fix/T-1', result: { pr: 7 }, fix_tries });
const first = seatTry(tk(), { pr: 7, head: HEAD, why });
t('a held head is reviewed again though it has a verdict', [first.call, first.fix.kind, first.fix.fresh, first.fix.try, first.fix.of], ['requeue', 'rereview', true, 1, 2]);
const made = { ...first.fix, at: '2026-12-29T12:00:00Z' };
t('twice at most, then it is the person\'s', [seatTry(tk([made]), { pr: 7, head: HEAD, why }).fix?.try, seatTry(tk([made, made]), { pr: 7, head: HEAD, why }).call], [2, 'stuck']);
t('and a wait spends none', seatTry(tk(), { pr: 7, head: HEAD, why, wait: 'nothing can run' }), { call: 'wait', why: `${why}: nothing can run` });
const ready = driverReviewTry(tk(), { pr: 7, head: HEAD, checks: [] }, { atHead: () => readVerdict(payload(without), { handle: 'ben', clean: CLEAN }), seatWait: () => null });
t('a ready PR the driver holds for it gets that try, marked ready', [ready.call, ready.fix.seat, ready.fix.ready], ['requeue', true, true]);
const brief = fixBrief({ ...tk(), fix: ready.fix });
t('its worker is told why, that what it finds goes to a fix worker, and when it is tried again', [brief.includes(why), /goes to a fix worker at the next pass/.test(brief), /A PR Codex has not read at its head after it gets one more review try/.test(brief)], [true, true, true]);

// ---- the pass's undraft step
const green = [{ name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }];
const draft = { headRefOid: HEAD, headRefName: 'fix/T-1', baseRefName: 'main', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', body: '', comments: [], statusCheckRollup: green };
const undraft = (reviews, live = reviews) => {
  const s = undraftSnap([{ t: tk(), s: { pr: 7, state: 'OPEN', isDraft: true, head: HEAD, base: 'main', checks: [] } }], { at: '2026-12-29T12:00:00.000Z', repo: 'acme/widgets' });
  Object.assign(s.reads, { seatWait });
  const { actions } = driveUndraft(decideUndraft, s, { 'pr-view': (a) => ({ ...draft, reviews: a.fresh ? live : reviews }) });
  return { readied: actions.some((a) => a.type === 'ready'), fix: actions.find((a) => a.type === 'apply-fix')?.fix ?? null };
};
let u = undraft([without]);
t('AC2 the pass leaves its draft in draft and sends the head for review', [u.readied, u.fix?.call, u.fix?.fix?.seat], [false, 'requeue', true]);
catalog('gpt-reserve');
u = undraft([without]);
t('AC2 and only waits while no model can stand in', [u.readied, u.fix?.call], [false, 'wait']);
catalog('gpt-6.1-sol');
signedIn(false);
t('AC2 and spends no try while the reviews login is signed out', undraft([without]).fix?.call, 'wait');
signedIn(true);
t('AC2 a review with a Codex seat posted since stops the try', undraft([without], [without, withSeat]).fix?.call, 'wait');
t('AC2 and with that one read, it leaves draft', undraft([without, withSeat]).readied, true);

// ---- the pass's fix tries step, on a PR out of draft
const fixTries = (live) => {
  const fb = (nodes) => ({ head: HEAD, decision: 'NONE', verdict: HEAD, review: null, resolve: [], left: [], late: [], payload: payload(...nodes) });
  const verdict = (p, carry, scope) => readVerdict(p, { handle: 'ben', clean: CLEAN, carry, scope });
  const reads = fixReads({ repo: 'acme/widgets', base: 'main', required: ['tests'], advisory: [], stateChecks: [] }, { accepted: () => [], settled: () => [], atHead: verdict, verdict, seatWait: () => seatWait(HEAD) });
  const s = fixSnap([[tk(), { pr: 7, state: 'OPEN', isDraft: false, head: HEAD, base: 'main', mergeable: 'MERGEABLE', mergeState: 'CLEAN', checks: [{ name: 'tests', status: 'completed', conclusion: 'success' }] }]],
    { handle: 'ben', gateReviewers: null, judgement: 'no', prReply: 'no', outage: null, sweepRedo: 'off', push: 'yes', at: '2026-12-29T12:00:00.000Z', clean: CLEAN });
  const { actions } = driveFixTries(s, { reads, feedback: (a) => fb(a.fresh ? live : [without]) });
  return actions.find((a) => a.type === 'apply')?.call ?? null;
};
t('AC2 a ready PR held for it is sent for review', [fixTries([without])?.call, fixTries([without])?.fix?.seat], ['requeue', true]);
t('AC2 but not once the live read has a Codex seat', fixTries([without, withSeat])?.call ?? 'none', 'none');

// ---- AC1: what the review's own text says of a model that stood in
const swapped = (fallback) => results(true, { codex: { fallback } });
const swap = 'codex model fallback: gpt-6.1-sol in place of gpt-5.6-sol, which its login does not serve';
t('AC1 the verdict and the PR body line name the swap', [render(swapped({ 'gpt-5.6-sol': 'gpt-6.1-sol' })).includes(swap), methodLine(swapped({ 'gpt-5.6-sol': 'gpt-6.1-sol' })).includes(swap)], [true, true]);
t('AC1 a fallback that names no swap is refused', [{}, 'gpt-6.1-sol', { a: 'a' }, { a: 'b c' }, null].map((f) => /^codex\.fallback is/.test(validateResults(swapped(f)) ?? '')), [true, true, true, true, true]);

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
