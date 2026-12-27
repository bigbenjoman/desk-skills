// What the undraft step does once pass/undraft.mjs has decided: the gate hold, the branch update, the
// outage rerun, the check builds and evidence runs, the reruns and cancels, and the evidence fixes.
// Each takes the pass context (pass/ctx.mjs) first and reads the pass's state from it at the call, by
// its pass.mjs name (MAIN, STATE, DRY, BIN and HEALTH as its main, state, dry, bin and health).
import {
  anyRunning,
  markReran,
  prepareTree,
  startBuild,
} from '../check-build.mjs';
import {
  evidenceRunArgs,
  fixTicket,
  readFixes,
  recordDispatch,
  writeFixes,
} from '../evidence.mjs';
import { mergeFixRows } from '../config-schema.mjs';
import { cutText } from '../cut-text.mjs';
import {
  cachedJob,
  jobsCache,
} from '../gate.mjs';
import { MISMATCH_WORDS } from '../health.mjs';
import { isProgress } from '../intake.mjs';
import {
  prepareCheckout,
  readsRunning,
} from '../live-read.mjs';
import {
  lowered,
  runnerWait,
  selfHosted,
} from '../offline-runners.mjs';
import {
  unlessFailed,
  unreadFailure,
} from '../read-cache.mjs';
import { whoseSteps } from '../step-owner.mjs';
import {
  mergedOnly,
  movedByBase,
  ownCommitsOnly,
  reviewCarries,
  reviewScope,
} from '../undraft.mjs';
import { decideEvidenceFailures } from './evidence-failures.mjs';
import { runSteps } from './run-phase.mjs';
import { undraftWrite } from './undraft.mjs';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// What git says about ticket t's PR head against the base (pass.mjs baseMoves, which says what each is
// for), fetched once for this head however many of these ask. The review-reuse lever is read per ticket.
export function baseMovesOf(ctx, t, head) {
  const reviewReuse = ctx.leverFor('review-reuse', t);
  const base = `origin/${ctx.DEFAULT_BRANCH}`;
  let got;
  const fetched = () => (got ??= !!t.branch && ctx.shOut('git', ['-C', ctx.main, 'fetch', '-q', 'origin', ctx.DEFAULT_BRANCH, t.branch]).ok);
  const git = (args) => ctx.shOut('git', ['-C', ctx.main, ...args]);
  return {
    carry: (sha, body) => fetched() && reviewCarries({ reuse: reviewReuse, from: sha, head, base, body, git }),
    scope: (sha, body) => reviewReuse && fetched() && reviewScope({ reuse: reviewReuse, from: sha, head, base, body, git }),
    baseMerge: (from) => fetched() && movedByBase({ from, head, base, git }),
    // Whether merges from the base alone moved the head since `from`, with no commit of its own.
    mergedOnly: (from) => fetched() && mergedOnly({ from, head, base, git }),
    // Whether the PR's own commits alone moved the head since `from`, with no merge.
    ownOnly: (from) => fetched() && ownCommitsOnly({ from, head, base, git }),
    // The base's name when it has commits the head lacks; null when the head has them or git cannot say.
    behind: () => {
      if (!fetched()) return null;
      const r = git(['rev-list', '--count', `${head}..${base}`]);
      return r.ok && Number(r.out) > 0 ? ctx.DEFAULT_BRANCH : null;
    },
  };
}

export function markGateHold(ctx, t, s, on) {
  if (!on) { if (t.gate_hold && !ctx.dry) { ctx.q('set', t.key, 'gate_hold=null'); t.gate_hold = null; } return; }
  const h = ctx.health.reviewer;
  if (!ctx.dry && (t.gate_hold?.item !== h.key || t.gate_hold?.head !== s.head)) {
    ctx.q('set', t.key, `gate_hold=${JSON.stringify({ item: h.key, head: s.head ?? null, why: h.why, at: t.gate_hold?.at ?? new Date().toISOString() })}`);
  }
  if (t.stuck && !ctx.dry) ctx.q('set', t.key, 'stuck=null');
  ctx.sayWait('step', `${t.key}: GATE — PR #${s.pr} is red only on its review gate, held by ${h.key}: ${h.why}. No review or fix try goes to it until that check passes${h.kind === 'mismatch' ? MISMATCH_WORDS : ''}`);
}
// Whose step a line on ticket t's PR is (step-owner.mjs whoseSteps), `stuck` its stuck fix call.
export const stepCause = (ctx, t, stuck = null) => whoseSteps(() => ctx.E.repoSlug(), () => ctx.queue().tickets, (key) => ctx.triageRec(key)).whoseStep(t, 'step', stuck);
// A PR's branch updated from its base (gh pr update-branch): a new head, so a new preview build, so it
// takes the branch's preview-build unit first. -> { wait } while another build holds it, else shOut's answer.
// Never where a base merge has fixes to run (formatOnMerge: §4 Format, or §4 Codegen for a check §4
// "Checks a format or codegen run fixes" maps to codegen; config-schema.mjs mergeFixRows): that merge
// lands on GitHub, so no fix run comes before it (DS-1503 AC2). The pass's fix tries send those to a
// worker's sync try instead (fix-tries.mjs formatSyncFix); any other caller gets a refusal saying so.
export const FORMAT_REFUSAL = 'a base merge here has fixes to run (§4 Format, or §4 Codegen for a check §4 "Checks a format or codegen run fixes" maps to codegen), so desk does not bring the base in with gh pr update-branch: a worker merges it, runs them and commits their fixes before it pushes';
export function formatOnMerge(E) {
  return mergeFixRows((id) => E.configValues(id)).length > 0;
}
export function updateBranch(ctx, t, pr, branch, head = null) {
  if (formatOnMerge(ctx.E)) return { ok: false, out: FORMAT_REFUSAL };
  const slot = branch ? ctx.previewSlot(t, branch) : {};
  if (slot.wait) return { wait: slot.wait };
  // Skipped on its confirming read, it is a wait, so nothing records it as tried at this head.
  const skip = ctx.UNREADS.next({ key: t.key, pr, type: 'update-branch' }, (unread) => ctx.facts.confirm('update-branch', pr, { head }, unread));
  if (skip) { ctx.freeSlot(slot); return { wait: `was skipped after its live read: ${skip}` }; }
  const r = ctx.shOut('gh', ['pr', 'update-branch', String(pr), '--repo', ctx.GH_REPO]);
  if (r.ok) ctx.keepSlot(slot, pr); else ctx.freeSlot(slot);
  return r;
}
export function readOutageHold(ctx) {
  try { const v = JSON.parse(readFileSync(ctx.OUTAGE_FILE, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
export function outageRerunRun(ctx, a) {
  if (ctx.dry) { ctx.out.push(`outage (dry run): would re-run run ${a.run} on PR #${a.pr} (${a.key}) for "${a.name}"`); return { ok: false, why: 'a dry run' }; }
  const perm = ctx.E.classPerm('ci-rerun');
  if (perm !== 'yes') return { ok: false, why: `config §3 ${ctx.E.classKey('ci-rerun')} is "${perm}"` };
  // A deploy or preview rerun is a preview build, so it takes the PR's preview-build unit first, as rerun.sh does.
  const slot = a.branch ? ctx.previewSlot(null, a.branch) : {};
  if (slot.wait) return { ok: false, wait: true, why: slot.wait };
  const r = ctx.shOut('gh', ['run', 'rerun', String(a.run), '--repo', ctx.GH_REPO, '--failed']);
  if (r.ok) { ctx.facts.wrote(a.pr); ctx.keepSlot(slot, a.pr); ctx.takenRerun(`reran run ${a.run} on PR #${a.pr} for "${a.name}"`, { pr: a.pr, ticket: a.key ?? null }); } else ctx.freeSlot(slot);
  return r.ok ? { ok: true } : { ok: false, why: r.out.split('\n').pop() };
}
export function saveUndraft(ctx, t, rec) {
  const w = undraftWrite(t, rec, { dry: ctx.dry, at: ctx.PASS_AT });
  if (w) ctx.q('set', w.key, ...w.fields);
}

// A draft red only on checks §4 Check builds names gets their build, on the host (check-build.mjs):
// run from the pass's clean checkout of origin's default branch, READ_CHECKOUT, never the ticket's
// worktree, with the PR's head given only as DESK_CHECK_HEAD and DESK_CHECK_TREE, the pass's clean
// checkout of it under TREE_DIR. Where either cannot be made, nothing runs and the draft is the person's.
// A checkout something still runs in is not moved: the build starts at a later pass. A ready PR's
// (`ready`, from its fix tries) is built the same way, and one that cannot start is the caller's to
// record stuck.
export function buildSays(t, n, ready) {
  return ready ? `fix tries: PR #${n} (${t.key}) is out of draft` : `undraft: PR #${n} (${t.key}) stays draft`;
}
export function startCheckBuild(ctx, t, n, head, c, rec, ready = false) {
  if (ctx.dry) { ctx.out.push(`${ready ? 'fix tries' : 'undraft'} (dry run): would run \`${c.command}\` for PR #${n} (${t.key}) at ${String(head).slice(0, 12)}: ${c.why}`); return rec; }
  const busy = buildBusy(ctx, n);
  if (busy) { ctx.out.push(`${buildSays(t, n, ready)}: ${c.why}; it starts once ${busy}`); return rec; }
  const dir = buildDir(ctx, t, n, head);
  let pid = null;
  let failed = dir.why ?? null;
  if (!failed) {
    try { pid = startBuild(ctx.BUILD_DIR, { n, head, command: c.command, checks: c.checks, cwd: ctx.READ_CHECKOUT, tree: dir.tree, base: dir.base }); } catch (e) { failed = e.message; }
  }
  if (!failed) {
    ctx.out.push(`${buildSays(t, n, ready)}: ${c.why} (started from the pass's clean checkout of origin/${ctx.READ_BRANCH} at ${dir.base.slice(0, 9)}, ${ctx.READ_CHECKOUT}, with DESK_CHECK_TREE ${dir.tree}; pid ${pid})`);
    return rec;
  }
  const why = `its check build \`${c.command}\` could not start: ${failed}`;
  const action = `run \`${c.command}\` at the head of #${n}, then re-run ${c.checks.map((x) => `"${x}"`).join(', ')}`;
  if (!ready) ctx.sayWait(stepCause(ctx, t), `${t.key}: DRAFT — PR #${n} stays draft: ${why}. ${action[0].toUpperCase()}${action.slice(1)}`);
  return { ...rec, call: 'person', act: 'checks', why, action, lead: `its check build \`${c.command}\` could not start: ${failed}` };
}
// A draft whose screenshot cells §4 Evidence workflow fills gets that workflow, on the default branch,
// once per head (evidence.mjs). Where it cannot start, the cells are the person's.
export function startEvidence(ctx, t, n, head, c, rec) {
  const cmd = evidenceRunArgs(c.workflow, ctx.GH_REPO, ctx.REPO_DEFAULT, n);
  if (ctx.dry) { ctx.out.push(`undraft (dry run): would run \`gh ${cmd.join(' ')}\` for PR #${n} (${t.key}): ${c.why}`); return rec; }
  const r = ctx.shOut('gh', cmd);
  if (r.ok) {
    const run = recordDispatch(ctx.EVIDENCE_DIR, n, head, { workflow: c.workflow, out: r.out, cells: c.cells ?? null });
    ctx.out.push(`undraft: PR #${n} (${t.key}) stays draft: ${c.why} (started ${run.url ?? 'its run'})`);
    return rec;
  }
  const why = `its evidence workflow \`${c.workflow}\` could not start: ${r.out.split('\n').pop()}`;
  const action = `run \`gh workflow run ${c.workflow} -f pr=${n}\``;
  ctx.sayWait(stepCause(ctx, t), `${t.key}: DRAFT — PR #${n} stays draft: ${why}. ${action[0].toUpperCase()}${action.slice(1)}`);
  return { ...rec, call: 'person', act: 'shots', why, action };
}
// Drafts whose evidence run failed, or filled no cell: decided in pass/evidence-failures.mjs, once every
// draft is read, so one failure is one fix. Each run's failed log is read into the snapshot (once a
// pass, cached); a run that succeeded has no failed log, so its key is the workflow alone.
export function settleEvidenceFailures(ctx, items) {
  const runLog = (id) => ctx.cached(`log:${id}`, () => unlessFailed(ctx.BASE_DISK, `run-log:${id}`, () => {
    const r = ctx.shOut('gh', ['run', 'view', String(id), '--repo', ctx.GH_REPO, '--log-failed'], { maxBuffer: 64 << 20 });
    return r.ok ? r.out : unreadFailure(r.code, r.out) ? undefined : null;
  }));
  const tOf = new Map(items.map((it) => [it.t.key, it.t]));
  runSteps({
    name: 'evidence failures',
    snapshot: () => ({
      ...ctx.baseSnapshot(), at: ctx.PASS_AT, dry: ctx.dry, fixes: readFixes(ctx.EVIDENCE_DIR),
      causeOf: (t) => stepCause(ctx, t), items: items.map((it) => ({ ...it, log: it.c.conclusion === 'failure' ? runLog(it.c.runId) : '' })),
    }),
    decide: decideEvidenceFailures,
    handlers: {
      ...ctx.OUT_HANDLERS,
      'save-undraft': (a) => saveUndraft(ctx, tOf.get(a.key), a.rec),
      'fix-state': (a) => evidenceFixState(ctx, a.fix),
      admit: (a) => admitFix(ctx, a.fix),
      file: (a) => fileEvidenceFix(ctx, a.group),
      'start-evidence': (a) => startEvidence(ctx, tOf.get(a.key), a.n, a.head, a.c, a.rec),
      'write-fixes': (a) => writeFixes(ctx.EVIDENCE_DIR, a.fixes),
    },
    report: ctx.report,
  });
}
// Where a fix ticket stands: { st, at }. done once it merged (at: when) or finished with no PR, gone
// once it failed, else open. One in no queue this pass reads is asked of the tracker: done there is
// done, and otherwise, or with no tracker to ask, it is lost (in no batch, so nothing works it).
export function evidenceFixState(ctx, key) {
  const ft = ctx.queue().tickets?.[key];
  if (ft) {
    if (ft.state === 'failed') return { st: 'gone' };
    return ft.merged_at || (ft.state === 'done' && ft.result?.pr == null) ? { st: 'done', at: ft.merged_at ?? null } : { st: 'open' };
  }
  if (ctx.onJira && ctx.E.ticketKind(key).kind === 'tracker') { try { return { st: ctx.clearsRead.ticket(key) === 'done' ? 'done' : 'lost' }; } catch { return { st: 'open' }; } }
  return { st: 'lost' };
}
// Files the fix for one failure (desk-jira's gate, §3 jira-create; with no tracker, a ticket file) and
// admits it: { fix, why } (why: it was filed but not admitted), or { why } when nothing was filed.
export function fileEvidenceFix(ctx, g) {
  const { E } = ctx;
  const { summary, body } = fixTicket(g, { repo: ctx.GH_REPO, base: ctx.REPO_DEFAULT });
  // A failure that comes back after its fix is filed again, so the id is this filing's, not the key's.
  const id = createHash('sha1').update(`${g.key}\n${ctx.PASS_AT}`).digest('hex').slice(0, 8);
  let fix;
  if (ctx.onJira) {
    const grant = E.permission('jira-create');
    if (grant !== 'yes') return { why: `filing it needs config §3 ${E.permissionKey('jira-create')} to be "yes" (it is "${grant}")` };
    mkdirSync(ctx.EVIDENCE_DIR, { recursive: true });
    // One body file per failure, rewritten on each try and removed once filed, so refused tries
    // leave one file, not one a pass.
    const file = join(ctx.EVIDENCE_DIR, `fix-${createHash('sha1').update(g.key).digest('hex').slice(0, 8)}.md`);
    // A workflow fix is small: S, in the §4 Size field, or the body's first line where there is none.
    const sized = E.jiraSized(body, 'S');
    writeFileSync(file, sized.body);
    // desk-jira sends a body only from inside $DESK_STATE (or the repo or a temp dir).
    const r = ctx.shOut('desk-jira', ['create', 'Bug', summary, file, ...sized.args], { env: { ...process.env, DESK_STATE: ctx.state } });
    fix = E.createdJiraKey(r.out);
    if (!r.ok || !fix) {
      // Every line it printed (a lint refusal's findings sit above its last line), and the body
      // file it was given wherever those lines do not name it (a Jira field error does not).
      const said = r.out.split('\n').map((l) => l.trim()).filter(Boolean).join(' / ');
      const quoted = said.length > 600 ? `${cutText(said, 600)}…` : said;
      return { why: `desk-jira create was refused (${quoted})${quoted.includes(file) ? '' : `; its body is ${file}`}` };
    }
    try { unlinkSync(file); } catch { /* already gone */ }
  } else {
    fix = `evidence-fix-${id}`;
    mkdirSync(join(ctx.state, 'tickets'), { recursive: true });
    writeFileSync(join(ctx.state, 'tickets', `${fix}.md`), `# ${fix}\n\nSource: the desk pass, from evidence run ${g.url ?? g.run}\n\n# ${summary}\n\n${body}`);
  }
  const a = admitFix(ctx, fix);
  return a.ok ? { fix } : { fix, why: a.why };
}
// Admitted unattended, as intakeAdmit is, and tried again every pass while it is refused: --assign no answers §3 jira-assign-self `ask` (at `yes`
// desk-jira create has already assigned the fix).
export function admitFix(ctx, key) {
  ctx.flushQueue();
  const r = ctx.shOut('node', [join(ctx.bin, 'intake.mjs'), 'admit', key, '--by', 'evidence', '--assign', 'no']);
  return r.ok ? { ok: true } : { ok: false, why: r.out.split('\n').filter((line) => !isProgress(line)).pop() };
}
// Why PR n's build cannot start yet, or null: the checkout it runs from is moved only while nothing
// runs in it (once a pass, shared with the live reads), and its own head's checkout only while no
// earlier build of the PR runs in that.
export function buildBusy(ctx, n) {
  if (anyRunning(ctx.BUILD_DIR, `${n}-`)) return `its build at an earlier head has finished`;
  if (!ctx.readCheckout && (readsRunning(ctx.READ_DIR) || anyRunning(ctx.BUILD_DIR))) return `the live read or check build still running in the pass's checkout ${ctx.READ_CHECKOUT} has finished`;
  return null;
}
// The two checkouts PR n's build at head needs: the pass's checkout of origin's default branch,
// brought there (once a pass), and the PR's own, TREE_DIR/<n>, reset to the head. { base (the
// default branch's commit), tree } or { why }.
export function buildDir(ctx, t, n, head) {
  ctx.readCheckout ??= prepareCheckout(ctx.READ_CHECKOUT, { origin: ctx.originUrl(), branch: ctx.READ_BRANCH });
  if (!ctx.readCheckout.ok) return { why: `the pass's checkout could not be brought to origin's ${ctx.READ_BRANCH}: ${ctx.readCheckout.why}` };
  const tree = join(ctx.TREE_DIR, String(n));
  const made = prepareTree(tree, { origin: ctx.originUrl(), seed: ctx.READ_CHECKOUT, head, branch: t.branch, base: ctx.READ_BRANCH });
  return made.ok ? { base: ctx.readCheckout.sha, tree } : { why: `a clean checkout of its head could not be made: ${made.why}` };
}
// A check build that succeeded: its checks' runs re-run with --failed, once per head. Not rerun.sh,
// whose cap and cooldown are for flaky runs: these were red for want of the build.
export function rerunBuilt(ctx, t, n, head, c, rec, ready = false) {
  if (ctx.dry) { ctx.out.push(`${ready ? 'fix tries' : 'undraft'} (dry run): would re-run run(s) ${c.runs.join(', ') || '(none)'} on PR #${n} (${t.key}): ${c.why}`); return rec; }
  const refused = c.runs.length ? [] : ['no run id was reported for it'];
  for (const id of c.runs) {
    const r = ctx.shOut('gh', ['run', 'rerun', id, '--repo', ctx.GH_REPO, '--failed']);
    if (!r.ok) refused.push(`run ${id}: ${r.out.split('\n').pop()}`);
    else { ctx.facts.wrote(n); ctx.takenRerun(`reran run ${id} on PR #${n} after its check build`, { pr: n, ticket: t.key }); }
  }
  markReran(ctx.BUILD_DIR, n, head, { ok: !refused.length, out: refused.join('; ') });
  if (!refused.length) {
    ctx.out.push(`${buildSays(t, n, ready)}: ${c.why} (run(s) ${c.runs.join(', ')})`);
    return rec;
  }
  const checks = c.checks.map((x) => `"${x}"`).join(', ');
  const why = `its check build ran at ${String(head).slice(0, 9)}, but the re-run of ${checks} was refused: ${refused.join('; ')}`;
  const action = `re-run ${checks} on #${n}`;
  if (!ready) ctx.sayWait(stepCause(ctx, t), `${t.key}: DRAFT — PR #${n} stays draft: ${why}. ${action[0].toUpperCase()}${action.slice(1)}`);
  return { ...rec, call: 'person', act: 'checks', why, action, lead: `its check build ran, but the re-run was refused: ${refused.join('; ')}` };
}

// A draft's cancelled or timed-out runs, re-run by the merge driver's own rerun (rerun.sh), so the
// driver and the pass keep one record, cap and cooldown per head.
// A ready PR's (c.ready: a state check that failed on a GitHub read error) goes the same way.
export function rerunDraft(ctx, t, n, head, c) {
  const r = ctx.shOut('bash', [join(ctx.bin, 'rerun.sh'), ctx.DRIVER_DIR, ctx.GH_REPO, String(n), head], { input: JSON.stringify({ gate: c.gate }), stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, RERUN_PERM: ctx.E.classPerm('ci-rerun') } });
  ctx.facts.wrote(n);
  const said = r.out.split('\n').filter(Boolean).join('; ');
  ctx.out.push(`${c.ready ? `fix tries: PR #${n} (${t.key}) is out of draft` : `undraft: PR #${n} (${t.key}) stays draft`}: ${c.why}${said ? ` (${said})` : ''}`);
}

// A draft's run that holds a check stuck pending past its limit: cancelled, so its check reads as
// cancelled and the next pass re-runs it (rerunDraft). The check is recorded at this head whether or
// not GitHub took the cancel, so a second expiry goes to the person rather than cancelling again.
export function cancelStuck(ctx, t, n, head, c, rec) {
  if (ctx.dry) { ctx.out.push(`undraft (dry run): would cancel run(s) ${c.runs.join(', ')} on PR #${n} (${t.key}): ${c.why}`); return rec; }
  const refused = [];
  for (const id of c.runs) {
    const r = ctx.shOut('gh', ['run', 'cancel', id, '--repo', ctx.GH_REPO]);
    if (!r.ok) refused.push(`run ${id}: ${r.out.split('\n').pop()}`);
    else ctx.facts.wrote(n);
  }
  try { mkdirSync(ctx.DRIVER_DIR, { recursive: true }); appendFileSync(join(ctx.DRIVER_DIR, `cancels-${n}-${head}`), `${c.checks.join('\n')}\n`); }
  catch (e) { ctx.out.push(`undraft: PR #${n} (${t.key}): its cancel could not be recorded (${e.message}), so the next expiry may cancel it again`); }
  ctx.out.push(`undraft: PR #${n} (${t.key}) stays draft: ${c.why}${refused.length ? `; the cancel was refused (${refused.join('; ')})` : ` (run(s) ${c.runs.join(', ')} cancelled)`}`);
  return refused.length ? { ...rec, why: `${c.why}; the cancel was refused (${refused.join('; ')})` } : rec;
}

// Whether check `c`'s job waits on an offline self-hosted runner (offline-runners.mjs runnerWait): its job
// from the gate's own cache, read again where that was kept before the check ended (its runner may have
// taken it since), and the repo's runners read once a pass, only for a self-hosted job.
export function checkRunnerWait(ctx, c) {
  const read = (args) => { const r = ctx.shOut('gh', args); if (!r.ok) throw new Error(r.out); return r.out; };
  const jobs = jobsCache(ctx.E.cacheDir);
  let job = cachedJob(jobs, ctx.GH_REPO, c.jobId, read);
  if (job && c.status === 'completed' && job.status !== 'completed') job = cachedJob({ get: () => undefined, set: (k, v) => jobs.set(k, v) }, ctx.GH_REPO, c.jobId, read);
  jobs.save();
  if (!job || !selfHosted(lowered(job.labels))) return null;
  return runnerWait(job, ctx.cached('runners', () => {
    try { return JSON.parse(read(['api', `repos/${ctx.GH_REPO}/actions/runners?per_page=100`])).runners.map((r) => ({ status: r.status, labels: lowered(r.labels) })); } catch { return null; }
  }));
}
// The reruns and cancels tried for `checks` at PR n's head, taken out of the driver's record.
export function forgetTries(ctx, n, head, checks) {
  for (const kind of ['reruns', 'reruns-ok', 'cancels']) {
    const file = join(ctx.DRIVER_DIR, `${kind}-${n}-${head}`);
    try { writeFileSync(file, readFileSync(file, 'utf8').split('\n').filter((l) => !checks.includes(l)).join('\n')); }
    catch (e) { if (e.code !== 'ENOENT') ctx.out.push(`undraft: PR #${n}: the tries of ${checks.join(', ')} while its runner was offline could not be cleared (${e.message}), so they still count`); }
  }
}
// The undraft step's handlers for a draft's reruns and cancels, and for the tries of either to drop.
export const rerunHandlers = (ctx) => ({
  'rerun-draft': (a) => rerunDraft(ctx, a.t, a.pr, a.head, a.c),
  'forget-tries': (a) => forgetTries(ctx, a.pr, a.head, a.checks),
  cancel: (a) => cancelStuck(ctx, a.t, a.pr, a.head, a.c, a.rec),
});

// A review's inline comments as fix-tries.mjs inlineFindings reads them, by the review's GraphQL node
// id (gh pr view's `id`), as { comments } or { comments: null, error }. The review is on PR `pr` of ticket `key`.
export function reviewComments(ctx, id, { key, pr }) {
  if (!id) return { comments: null, error: 'the review has no id' };
  const query = 'query($id: ID!) { node(id: $id) { ... on PullRequestReview { comments(first: 100) { nodes { path line originalLine body } } } } }';
  return ctx.UNREADS.next({ key, pr, type: 'review-comments' }, (unread) => {
    const r = ctx.shOut('gh', ['api', 'graphql', '-f', `query=${query}`, '-f', `id=${id}`, '--jq', '.data.node.comments.nodes']);
    let nodes;
    try { nodes = r.ok ? JSON.parse(r.out) : null; } catch { nodes = null; }
    if (Array.isArray(nodes)) return { comments: nodes.map((x) => ({ path: x.path, line: x.line ?? x.originalLine ?? null, body: x.body })) };
    const error = r.ok ? 'gh api graphql returned no comments list' : r.out.split('\n').pop();
    unread(error);
    return { comments: null, error };
  });
}
