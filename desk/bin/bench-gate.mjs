// The bench gate: a model lever's value that names an endpoint model (`<provider>/<model>` on a provider
// with no meter of its own, e.g. opencode-go/kimi-k3.1-pro) reaches live tickets only once it has passed
// the bench, and only while its provider's allowance guard has room.
//
// Its input is bench-results.jsonl in the desk usage dir, one line per report bench-report.mjs wrote
// (resultsLine). A model's bench row is its arm in the newest line that ran it. The row passes when
// that report's baseline arm (lineBaseline) ran the same tasks, and the model's £ per accepted task is no
// more than the baseline arm's while its pass rate (accepted of every run accepted, rejected or failed)
// is no lower: a run that failed, a timeout included, counts against it.
// Any figure missing on either side is not a pass, and the row says which.
//
// A model that has passed is still drawn only while its allowance has room: on OpenCode Go, the
// bench's own ledger of the model's allowance against its monthly limit in the report's plan table,
// under the machine's cap and reserve (bench-quota.mjs goGate); on Vercel Token Pass, the credit Vercel
// reports, read with the bench's key, over the reserve (token-pass-usage.mjs creditWhy). A provider with
// no guard desk can read is never drawn.
import { GO, TOKEN_PASS, accountFor, armVendor, benchLines, goGate, goLimit, goUse, ledgerPath, metered, quotaSettings, readLedger, readTokenPassCredit } from './bench-quota.mjs';
import { chooseBaseline, loadPlans, money as gbp, resultsPath } from './bench-report.mjs';
import { benchKeyFile, readResults } from './usage-files.mjs';
import { splitModel } from './endpoint-subscriptions.mjs';
import { creditWhy } from './token-pass-usage.mjs';

const lower = (s) => String(s ?? '').toLowerCase();
const pct = (x) => `${Math.round(x * 100)}%`;

// Whether a lever value names an endpoint model.
export const isEndpointModel = (v) => typeof v === 'string' && splitModel(v).provider != null && !metered(armVendor({ model: v }));

// The results file's lines, oldest first (usage-files.mjs).
export { readResults };

// An arm's pass rate: accepted of accepted, rejected and failed. A line without the counts keeps the
// pass_rate it was written with.
export function passRate(a) {
  const n = [a.accepted, a.rejected, a.failed];
  if (!n.every(Number.isFinite)) return a.pass_rate ?? null;
  const of = n[0] + n[1] + n[2];
  return of ? a.accepted / of : null;
}

// A results line's baseline arm and why: the one it names, else the one bench-report.mjs would choose
// from its arms (a line written before several arms on Claude got one names none).
//   -> { baseline: <arm> | null, why: string | null }
export const lineBaseline = (line) => (line.baseline ? { baseline: line.baseline, why: line.baseline_why ?? null } : chooseBaseline(line.arms));

// The model's bench row and whether it passes.
//   -> { passed, why, report: <results line> | null, arm: <its arm> | null, base: <baseline arm> | null }
export function benchStanding(model, rows) {
  const line = [...rows].reverse().find((r) => r.arms.some((a) => lower(a.model) === lower(model)));
  if (!line) return { passed: false, why: `no bench report has run ${model}`, report: null, arm: null, base: null };
  const arm = line.arms.find((a) => lower(a.model) === lower(model));
  const chosen = lineBaseline(line);
  const base = chosen.baseline ? line.arms.find((a) => a.arm === chosen.baseline) ?? null : null;
  const out = (why) => ({ passed: !why, why, report: line, arm, base });
  if (!base) return out(`its bench report ${line.report} has no baseline arm${chosen.why ? `: ${chosen.why}` : ''}`);
  const armRate = passRate(arm);
  const baseRate = passRate(base);
  if (armRate == null) return out(`no run of it was scored in ${line.report}`);
  if (baseRate == null) return out(`no run of the baseline arm ${base.arm} was scored in ${line.report}`);
  if (arm.gbp_per_task == null) return out(`its £ per accepted task reads ${arm.per_task ?? 'not recorded'}`);
  if (base.gbp_per_task == null) return out(`the baseline arm ${base.arm}'s £ per accepted task reads ${base.per_task ?? 'not recorded'}`);
  const tasks = (a) => (Array.isArray(a.ran) ? [...a.ran].sort().join('\n') : null);
  if (tasks(arm) == null || tasks(arm) !== tasks(base)) return out(`it and the baseline arm ${base.arm} did not run the same tasks in ${line.report}`);
  if (arm.gbp_per_task > base.gbp_per_task) return out(`its £ per accepted task, ${gbp(arm.gbp_per_task)}, is more than the baseline arm ${base.arm}'s ${gbp(base.gbp_per_task)}`);
  if (armRate < baseRate) return out(`its pass rate, ${pct(armRate)}, is below the baseline arm ${base.arm}'s ${pct(baseRate)}`);
  return out(null);
}

// The model's monthly limit from the plan table of the bench report that ran it, with the arm in the
// bench's own spelling of the model, so the ledger is read under the key the bench wrote.
//   -> { arm, limit } | { arm, why }
export function standingLimit(model, standing, plansOf = loadPlans) {
  const arm = { name: standing.arm.arm, model: standing.arm.model ?? model };
  return { arm, ...goLimit(plansOf(standing.report.plans), arm) };
}

// Why a model that passed the bench may not be drawn now for its allowance, or null.
export function allowanceWhy(model, standing, opts) {
  return allowanceCheck(model, standing, opts)?.why ?? null;
}

// The same check, saying whether the allowance is full or could not be read. A Token Pass model's
// credit is read by `credit` (bench-quota.mjs readTokenPassCredit) with the key in `tokenPassKey`.
//   -> null | { why, unreadable }
export function allowanceCheck(model, standing, { ledger = ledgerPath(), settings = null, plansOf = loadPlans, env = process.env, now = Date.now(),
  credit = readTokenPassCredit, tokenPassKey = benchKeyFile(TOKEN_PASS) } = {}) {
  const cannot = (why) => ({ why, unreadable: true });
  const vendor = armVendor({ model });
  if (vendor === TOKEN_PASS) {
    const c = credit(tokenPassKey);
    const why = creditWhy(c);
    return why ? { why, ...(c.state !== 'accepted' || c.credit.remaining == null ? { unreadable: true } : {}) } : null;
  }
  if (vendor !== GO) return cannot(`${vendor} has no allowance guard desk can read`);
  let s = settings;
  try { s ??= quotaSettings(); } catch (e) { return cannot(e.message); }
  const { arm, ...l } = standingLimit(model, standing, plansOf);
  const account = accountFor(GO, env, arm);
  if (l.why) return cannot(`the allowance of ${account.name} cannot be read: ${l.why}`);
  // Only the bench key's spend: a repo's own Go subscription key fills its own windows (go-usage.mjs).
  const use = goUse(benchLines(readLedger(ledger)), account, l.limit, now);
  const why = goGate({ account, use, settings: s });
  return why ? { why, unreadable: !!use.unknown } : null;
}

// A check of lever values, reading its files once: (value) -> null where the value may be drawn, else
// { kind: 'bench' | 'endpoint' | 'allowance', why }, an allowance that could not be read carrying
// `unreadable: true`. A value naming no endpoint model is always null.
// `endpointWhy` (value) -> why | null, where given, is why a worker could not start on its endpoint
// (worker-endpoint.mjs: its key file missing or open to others). A value still waiting on the bench
// carries it as `endpoint_why`.
export function endpointGate({ rows = null, results = resultsPath(), endpointWhy = null, ...opts } = {}) {
  const memo = new Map();
  let read = rows;
  return (value) => {
    if (!isEndpointModel(value)) return null;
    if (!memo.has(value)) {
      read ??= readResults(results);
      const st = benchStanding(value, read);
      const ep = endpointWhy?.(value) ?? null;
      const a = st.passed && !ep ? allowanceCheck(value, st, opts) : null;
      memo.set(value, !st.passed ? { kind: 'bench', why: `waiting on the bench: ${st.why}`, ...(ep ? { endpoint_why: ep } : {}) } : ep ? { kind: 'endpoint', why: ep }
        : a ? { kind: 'allowance', why: a.why, ...(a.unreadable ? { unreadable: true } : {}) } : null);
    }
    return memo.get(value);
  };
}
