// Which checks GitHub itself requires to merge into a branch, as against the config's §4 Required checks,
// and the checks a repo's PRs run that it does not: the pass asks it of a draft an outage holds
// (pass/undraft.mjs), and `desk-env drift` prints the rest as its NOTREQUIRED line. Imported, never run.
import { isNone } from './config-schema.mjs';
import { ghCall } from './desk-ci.mjs';
import { driftValues } from './desk-env.mjs';
import { isAdvisory, normaliseRollup } from './gate.mjs';

const TIMEOUT_MS = 20_000;
const RULES_PAGE = 100;
// How many of the repo's latest PRs say which checks run on one: a check a path filter skips is on only some.
const PRS_READ = 20;
const read = (path) => ghCall(path, { timeout: TIMEOUT_MS });

// The checks required on `branch` of `repo`, by a ruleset or by classic protection. The branch's own
// summary is read for the second, as its protection endpoint needs admin rights.
// -> { names: [check] } | { unread: why }
export function requiredByGitHub(repo, branch, api = read) {
  try {
    const at = encodeURIComponent(branch);
    const rules = api(`repos/${repo}/rules/branches/${at}?per_page=${RULES_PAGE}`);
    if (!Array.isArray(rules)) return { unread: 'GitHub gave no list of rules' };
    if (rules.length >= RULES_PAGE) return { unread: `it has ${RULES_PAGE} or more rules, and desk reads one page` };
    const b = api(`repos/${repo}/branches/${at}`);
    if (typeof b?.protected !== 'boolean' || (b.protected && !b.protection)) return { unread: 'GitHub did not say how the branch is protected' };
    const classic = b.protection?.required_status_checks;
    return { names: [...new Set([
      ...rules.filter((r) => r.type === 'required_status_checks').flatMap((r) => r.parameters?.required_status_checks ?? []).map((c) => c.context),
      ...(classic?.contexts ?? []), ...(classic?.checks ?? []).map((c) => c.context),
    ].filter(Boolean))] };
  } catch (e) {
    return { unread: String(e?.message ?? e).trim().split('\n').pop() };
  }
}

// requiredByGitHub for `repo`, each branch read once.
export function requiredReader(repo, api = read) {
  const seen = new Map();
  return (branch) => {
    if (!seen.has(branch)) seen.set(branch, requiredByGitHub(repo, branch, api));
    return seen.get(branch);
  };
}

const PR_CHECKS = `query($owner:String!,$name:String!,$base:String!){repository(owner:$owner,name:$name){pullRequests(last:${PRS_READ},baseRefName:$base){nodes{commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{__typename ... on CheckRun{name conclusion checkSuite{workflowRun{workflow{name}}}} ... on StatusContext{context}}}}}}}}}}}`;
// The checks that ran on the repo's latest PRs into `branch`, as gate.mjs normaliseRollup gives them. One
// skipped ran nothing, and may carry its matrix's name unfilled.
export function prChecks(repo, branch, api = ghCall) {
  const [owner, name] = repo.split('/');
  const got = api('graphql', { method: 'POST', body: { query: PR_CHECKS, variables: { owner, name, base: branch } }, timeout: TIMEOUT_MS });
  return normaliseRollup((got?.data?.repository?.pullRequests?.nodes ?? [])
    .flatMap((p) => p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [])
    .map((c) => ({ ...c, workflowName: c.checkSuite?.workflowRun?.workflow?.name })))
    .filter((c) => c.conclusion !== 'skipped');
}

// The checks that run on PRs into the repo's default branch that GitHub's rules for it do not require and
// §4 Advisory checks does not name: -> { branch, names, configured }, `configured` those §4 Required checks
// names, or null with none, or where GitHub cannot be read, which is unknown and so no drift.
export function notRequired(parsed, { required = requiredByGitHub, checks = prChecks } = {}) {
  const row = (id) => { const v = driftValues(parsed, id); return !v || isNone(v) ? [] : [].concat(v); };
  const [repo] = row('gh-repo'), [branch = 'main'] = row('default-branch');
  if (!repo) return null;
  const rules = required(repo, branch);
  if (rules.unread != null) return null;
  let ran;
  try { ran = checks(repo, branch); } catch { return null; }
  const advisory = new Set(row('advisory-checks')), own = new Set(row('required-checks'));
  const names = [...new Set(ran.filter((c) => !rules.names.includes(c.name) && !isAdvisory(c, advisory)).map((c) => c.name))].sort();
  return names.length ? { branch, names, configured: names.filter((n) => own.has(n)) } : null;
}

const quoted = (names) => names.map((n) => `"${n}"`).join(', ');
export function notRequiredLine({ branch, names, configured }) {
  const one = names.length === 1;
  return `NOTREQUIRED ${quoted(names)} ${one ? 'runs' : 'run'} on PRs, but GitHub's rules for ${branch} do not require ${one ? 'it' : 'them'} and §4 Advisory checks does not name ${one ? 'it' : 'them'}, `
    + `so ${one ? 'it holds' : 'any of them holds'} a PR in draft and unmerged while red, an outage included: list ${one ? 'it' : 'each that should not'} under §4 Advisory checks${one ? ' if it should not' : ''}`
    + `${configured.length ? ` (§4 Required checks names ${quoted(configured)}: take ${configured.length === 1 ? 'it' : 'each'} out of that row first)` : ''}`;
}
