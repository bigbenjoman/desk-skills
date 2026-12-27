// GET /api/decisions?of=stages as the server gives it, for tests only: every repo, ticket, commit and attempt is made
// up. tests/test_desk_ui_models.mjs holds its fields to the server's own.
export const OPUS = 'claude/claude-opus-5-5@claude-code:high', SOL = 'codex/sol-6@codex:xhigh';
export const HEAD = 'c0ffee12'.repeat(5), OLD_HEAD = '0ddba115'.repeat(5);

export const stage = (activity, route, more = {}) => ({ activity, route, basis: route === 'software' ? 'deterministic' : route ? 'static_order' : 'hold', escalation: null, rejections: [], next_check: null, ...more });
export const REVIEWED = [
  stage('review', SOL, { rejections: [{ route: OPUS, reasons: ['self_review'] }] }),
  stage('refutation', null, { rejections: [{ route: OPUS, reasons: ['self_review'] }, { route: SOL, reasons: ['same_reviewer', 'allowance_exhausted'] }], next_check: { event: 'person-reviews', at: null } }),
];
// One that started on Claude at stage 4b, where the router would have had Codex review it.
export const record = (at, more = {}) => ({ id: 'r1', at, pass_at: at, repo: 'acme__web', ticket: 'B-9', stage: '4b', attempt: 'a7a7a7a7-0000', head: HEAD, policy_digest: '0123456789abcdef', facts_at: at,
  real: { verdict: 'started', reason: 'started', vendor: 'claude' }, configured: null, ran: { route: OPUS, asked: null, started_at: at, ended_at: at }, decisions: REVIEWED, latest: true, ...more });
export const stagesBody = (items, more = {}) => ({ state: 'current', asOf: items[0]?.at ?? null, observer: 'on', items, next: null, total: items.length, ...more });
