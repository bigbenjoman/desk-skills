// When the model router may use Codex, from the files its pilot and live routing keep:
//   a trial of a Codex route   once a Claude-only trial has a finished report, whatever its verdict (claudeReported)
//   live routing onto Codex    once a trial of that very route has a report that passes (codexPassed)
//   a Codex worker's start     while one of the two holds an attempt or an approval for it (codexGranted), which
//                              worker-policy.mjs asks in a repo that codes on Claude
// Reports are kept as <the pilot's folder>/reports/<plan digest>.json, { v, stamp, saved_at, report }, so one outlives the plan
// it is of: `report` is model-router-pilot.mjs pilotReport's, and `stamp` what it was worked out from (saveReport).
// Few imports, as worker-policy.mjs, which most of desk reaches, reads this.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './dir-lock.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { usageDir } from './usage-files.mjs';

const VERSION = 1;
export const pilotDir = () => join(usageDir(), 'model-router-pilot');
export const liveDir = () => join(usageDir(), 'model-router-live');
export const onCodex = (route) => /^codex\//.test(route);
const onClaude = (route) => /^claude\//.test(route);

const read = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const reportsDir =(out) => join(out, 'reports');
const reportFile = (out, digest) => join(reportsDir(out), `${digest}.json`);
// The report kept of the plan with `digest`, or null.  -> { v, stamp, saved_at, report }
export function readReport(out, digest) {
  const kept = read(reportFile(out, digest));
  return kept?.v === VERSION && kept.report?.plan?.digest === digest ? kept : null;
}
export const writeReport = (out, report, { stamp, now }) => writeJsonAtomic(reportFile(out, report.plan.digest), { v: VERSION, stamp, saved_at: new Date(now).toISOString(), report }, { mode: 0o600, sync: true });

// Whether a trial with Claude on both sides has a finished report in pilot folder `out`.
export function claudeReported(out) {
  let names = [];
  try { names = readdirSync(reportsDir(out)); } catch { /* none is kept */ }
  return names.filter((f) => f.endsWith('.json')).some((f) => {
    const plan = readReport(out, f.slice(0, -'.json'.length))?.report.plan;
    return !!plan && [plan.route, plan.control_route].every(onClaude);
  });
}
// Whether the plan with `digest` was a trial of Codex route `route` whose report passes.
export function codexPassed(out, { digest, route }) {
  const report = readReport(out, digest)?.report;
  return report?.verdict === 'ready_for_decision' && report.plan.route === route;
}

// Why live routing's approval `a` is over, by its ledger's `rows`: a person turned it off, or a limit ended it. Null while it stands.
export function approvalOver(a, rows) {
  if (a.revoked_at !== null) return `it was turned off at ${a.revoked_at}`;
  const stop = rows.find((r) => r.kind === 'stop' && r.approved_at === a.approved_at);
  return stop ? `${stop.type}: ${stop.why}` : null;
}

const modelOf = (route) => /^codex\/([^@]+)@/.exec(route)[1];
// The Codex models a worker of repo `slug` may start on for the router now: the trial's while an attempt of its plan is
// reserved and not settled, for `ticket` alone where one is given, and live routing's while its approval stands.  -> [model]
export function codexGranted(slug, ticket = null) {
  const pilot = pilotDir(), out = [], plan = read(join(pilot, 'plan.json')), approval = read(join(liveDir(), 'approval.json'));
  if (plan?.repo === slug && onCodex(plan.route)) {
    const rows = jsonlRows(join(pilot, 'paid', 'ledger.jsonl')), closed = new Set(rows.filter((r) => ['settle', 'launch_void'].includes(r.kind)).map((r) => r.attempt_id));
    if (rows.some((r) => r.kind === 'reserve' && r.plan_digest === plan.digest && r.route === plan.route && (ticket === null || r.case === ticket) && !closed.has(r.attempt_id))) out.push(modelOf(plan.route));
  }
  if (approval?.repo === slug && Array.isArray(approval.routes) && !approvalOver(approval, jsonlRows(join(liveDir(), 'paid', 'ledger.jsonl')))) {
    out.push(...approval.routes.filter((route) => onCodex(route) && codexPassed(pilot, { digest: approval.plan_digest, route })).map(modelOf));
  }
  return out;
}
