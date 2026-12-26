// What a pass is given and what the snapshot says of it, for tests only: every repo, ticket and login is made up.
const MIN = 60_000;

// The snapshot's fallback_chain as fallback-chain.mjs gives it: the order on, OpenCode Go then Codex, Claude in use.
export const fallbackChain = ({ state = {}, ...more } = {}) => ({ on: true, order: ['go', 'codex'], problem: null,
  vendors: [{ vendor: 'go', label: 'OpenCode Go', usable: true, why: null }, { vendor: 'codex', label: 'Codex', usable: true, why: null }],
  state: { active: null, since: null, claude_back_at: null, hold: null, skipped: [], updated_at: null, ...state }, ...more });
// The same with the subscription each vendor runs on.
const [GO, CODEX] = fallbackChain().vendors;
export const CHAIN = fallbackChain({ vendors: [{ ...GO, subscription: { n: 3, name: 'plus' } }, { ...CODEX, subscription: { n: 2, name: 'pro' } }] });

// The passes of `incident`, which is tests/fixtures/zero-start-incident.json: `record(more)` is what passRecord
// (pass-decisions.mjs) is given for it, and `passes` holds each case as [that, when it is read].
export function incidentPasses(incident) {
  const now = Date.parse(incident.at), { hold } = incident, reset = hold.resetsAt * 1000;
  const kindOf = (t) => (t.resume ? 'resume' : t.handoff ? 'handoff' : t.fix ? 'fix' : 'new');
  const record = (more = {}) => ({ at: incident.at, repo: 'acme__shop', everyMs: incident.every_ms, binding: 'usage', tickets: [],
    candidates: incident.tickets.map((t) => { const [stage, , wait] = incident.expected[t.key]; return { key: t.key, kind: kindOf(t), verdict: 'held', reason: wait ? 'usage' : 'no-login', stage, stage_wait: wait, pool: { vendor: 'claude', login: 'login-a' } }; }),
    usageHold: { ...hold, reading: { ...hold.reading, at: Date.parse(hold.reading.at) }, seen: now }, fallback: { decision: 'codex', skipped: [{ vendor: 'go', reason: 'limited' }] }, ...more });
  return { record, passes: {
    incident: [record(), now], missed: [record(), reset + 12 * MIN],
    empty: [record({ candidates: [], usageHold: null, fallback: null }), now],
    disputed: [record({ candidates: [], usageHold: { vendor: 'go', type: 'seven_day', resetsAt: hold.resetsAt, login: { name: 'plus' }, seen: now, reading: { seven_day: { utilization: 0.4, resetsAt: hold.resetsAt }, five_hour: null, at: now - MIN, none: [] } } }), now],
  } };
}
