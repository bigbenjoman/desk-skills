// suite: github relay (the CloudFormation template's handler verifies webhooks and publishes trimmed hints; the template's schedule, alarms, concurrency and queue roles; cfn-lint)
// layer: L2
// covers: infra/github-relay/relay.yaml tests/fixtures/github_relay/payloads.json
// The template's inline handler runs in-process against stub AWS SDK clients, fed GitHub's recorded
// deliveries (tests/fixtures/github_relay/payloads.json), signed, unsigned and wrongly signed. The
// template is read with a parser for the block YAML it is written in, and linted with cfn-lint where it
// is installed; DESK_REQUIRE_CFN_LINT=1 (CI) makes a missing cfn-lint a failure.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(HERE, '..', 'infra', 'github-relay', 'relay.yaml');
const PAYLOADS = JSON.parse(readFileSync(join(HERE, 'fixtures', 'github_relay', 'payloads.json'), 'utf8'));

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// ---- the block YAML the template is written in ---------------------------------------------------
// Block mappings and sequences, plain and quoted scalars, flow sequences, `|` literals and the short
// intrinsic tags (!Ref, !GetAtt, !Sub, ...). Enough for relay.yaml; cfn-lint reads it in full.
function splitFlow(s) {
  const out = []; let depth = 0, q = '', cur = '';
  for (const c of s) {
    if (q) { if (c === q) q = ''; cur += c; continue; }
    if (c === "'" || c === '"') q = c;
    if (c === '[') depth++;
    if (c === ']') depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function scalar(s) {
  s = s.replace(/\s+#.*$/, '').trim();
  const tag = /^!(\w+)\s+(.*)$/.exec(s);
  if (tag) {
    const v = scalar(tag[2]);
    if (tag[1] === 'Ref') return { Ref: v };
    if (tag[1] === 'GetAtt' && typeof v === 'string') { const i = v.indexOf('.'); return { 'Fn::GetAtt': [v.slice(0, i), v.slice(i + 1)] }; }
    return { [`Fn::${tag[1]}`]: v };
  }
  if (s.startsWith('[') && s.endsWith(']')) return splitFlow(s.slice(1, -1)).map(scalar);
  if (s.startsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  if (s.startsWith('"')) return JSON.parse(s);
  if (s === 'true' || s === 'false') return s === 'true';
  if (s === 'null' || s === '~' || s === '') return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}
const KEY = /^('[^']*'|"[^"]*"|[^\s'"![{#]\S*?):(?:\s+(.*)|)$/;
function parseYaml(text) {
  const src = text.split('\n');
  let i = 0;
  const ind = (s) => s.length - s.trimStart().length;
  const skip = () => { while (i < src.length && /^\s*(#.*)?$/.test(src[i])) i++; };
  const isItem = (s) => /^-(\s|$)/.test(s.trimStart());
  function node() { skip(); return isItem(src[i]) ? seq(ind(src[i])) : map(ind(src[i])); }
  function value(rest, at) {
    if (rest === undefined || rest === '') {
      skip();
      if (i < src.length && (ind(src[i]) > at || (ind(src[i]) === at && isItem(src[i])))) return node();
      return null;
    }
    if (/^\|[-+]?$/.test(rest)) {
      const body = [];
      while (i < src.length && (src[i].trim() === '' || ind(src[i]) > at)) body.push(src[i++]);
      while (body.length && body[body.length - 1].trim() === '') body.pop();
      const cut = Math.min(...body.filter((l) => l.trim()).map(ind));
      return body.map((l) => l.slice(cut)).join('\n') + (rest === '|-' ? '' : '\n');
    }
    return scalar(rest);
  }
  function map(at) {
    const out = {};
    for (;;) {
      skip();
      if (i >= src.length || ind(src[i]) !== at || isItem(src[i])) return out;
      const m = KEY.exec(src[i].trim());
      if (!m) throw new Error(`relay.yaml line ${i + 1}: not a mapping entry: ${src[i].trim()}`);
      i++;
      out[scalar(m[1])] = value(m[2], at);
    }
  }
  function seq(at) {
    const out = [];
    for (;;) {
      skip();
      if (i >= src.length || ind(src[i]) !== at || !isItem(src[i])) return out;
      const rest = src[i].trim().replace(/^-\s*/, '');
      if (rest && KEY.test(rest)) { src[i] = ' '.repeat(at + 2) + rest; out.push(map(at + 2)); continue; }
      i++;
      out.push(value(rest, at));
    }
  }
  return node();
}

const text = readFileSync(TEMPLATE, 'utf8');
const tpl = parseYaml(text);
const R = tpl.Resources;
const loop = R['Fn::ForEach::MachineQueues'];
const perMachine = loop[2];

// AWS::LanguageExtensions refuses a ForEach loop named like a parameter ("UniqueLoopName 'Machines'
// conflicts with a parameter with the same name"), which made the first deploy roll back.
const loopNames = Object.keys(R).concat(Object.keys(tpl.Outputs || {})).filter((k) => k.startsWith('Fn::ForEach::')).map((k) => k.slice('Fn::ForEach::'.length));
t('no ForEach loop shares a parameter name', loopNames.filter((n) => n in (tpl.Parameters || {})), []);

// The template's resources for machines, ForEach expanded: ${Machine} in keys and strings, and
// Ref Machine, replaced, as AWS::LanguageExtensions does.
function expand(machines) {
  const sub = (v, m) => {
    if (typeof v === 'string') return v.replaceAll('${Machine}', m);
    if (Array.isArray(v)) return v.map((x) => sub(x, m));
    if (v && typeof v === 'object') {
      if (v.Ref === 'Machine') return m;
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [sub(k, m), sub(x, m)]));
    }
    return v;
  };
  const out = Object.fromEntries(Object.entries(R).filter(([k]) => !k.startsWith('Fn::ForEach::')));
  for (const m of machines) Object.assign(out, sub(perMachine, m));
  return out;
}

// ---- the handler, run against stub AWS SDK clients -----------------------------------------------
const SECRET = 'relay-test-secret';
const dir = scratch('github-relay-');
const stub = (name, body) => {
  const d = join(dir, 'node_modules', '@aws-sdk', name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'index.js'), body);
};
stub('client-sns', `class PublishCommand { constructor(input) { this.input = input; } }
class SNSClient { async send(c) { globalThis.relayStub.published.push(c.input); return { MessageId: 'm' }; } }
module.exports = { SNSClient, PublishCommand };`);
stub('client-secrets-manager', `class GetSecretValueCommand { constructor(input) { this.input = input; } }
class SecretsManagerClient { async send(c) { globalThis.relayStub.secretReads.push(c.input.SecretId); return { SecretString: globalThis.relayStub.secret }; } }
module.exports = { SecretsManagerClient, GetSecretValueCommand };`);
const code = R.RelayFunction.Properties.Code.ZipFile;
writeFileSync(join(dir, 'index.js'), code);
globalThis.relayStub = { published: [], secretReads: [], secret: SECRET };
process.env.TOPIC_ARN = 'arn:aws:sns:eu-west-2:111122223333:github-relay-hints';
process.env.SECRET_ARN = 'arn:aws:secretsmanager:eu-west-2:111122223333:secret:github-webhook';
const { handler } = createRequire(join(dir, 'index.js'))('./index.js');

const sign = (body, key = SECRET) => `sha256=${createHmac('sha256', key).update(body).digest('hex')}`;
const delivery = (event, body, sig, more = {}) => ({
  requestContext: { http: { method: 'POST' } },
  headers: { 'x-github-event': event, 'x-github-delivery': `d-${event}`, ...(sig === undefined ? {} : { 'x-hub-signature-256': sig }) },
  body, isBase64Encoded: false, ...more,
});
async function send(key, sig = 'good') {
  const event = key.split(' ')[0];
  const body = JSON.stringify(PAYLOADS[key]);
  const header = sig === 'good' ? sign(body) : sig === 'none' ? undefined : sig === 'wrong' ? sign(body, 'not-the-secret') : sig;
  const before = globalThis.relayStub.published.length;
  const r = await handler(delivery(event, body, header));
  return { status: r.statusCode, published: globalThis.relayStub.published.slice(before) };
}
const hintOf = (pub) => JSON.parse(pub.Message);
const withoutAt = (h) => { const { at, ...rest } = h; return rest; };
const HINT_KEYS = ['delivery', 'event', 'action', 'repo', 'installation', 'prs', 'head_sha', 'check', 'conclusion', 'ref', 'after', 'default_branch', 'merged', 'merge_commit', 'at'];

// Each machine queue's subscription, as the template declares it: raw delivery to its own queue, and
// a message-attribute filter taking a hint whose repo is in Repos, or a heartbeat.
const MACHINES = ['mac', 'wsl'];
const subscriptions = () => Object.entries(expand(MACHINES)).filter(([, r]) => r.Type === 'AWS::SNS::Subscription')
  .map(([id, r]) => [id, r.Properties]);
const FILTER = { $or: [{ repo: { Ref: 'Repos' } }, { event: ['heartbeat'] }] };
t('every machine queue subscribes to the hint topic with the repo-or-heartbeat filter', subscriptions(), MACHINES.map((m) => [`Subscription${m}`, {
  TopicArn: { Ref: 'HintTopic' }, Protocol: 'sqs', Endpoint: { 'Fn::GetAtt': [{ 'Fn::Sub': `Queue${m}` }, 'Arn'] },
  RawMessageDelivery: true, FilterPolicyScope: 'MessageAttributes', FilterPolicy: FILTER }]));

// AC1: a missing or wrong signature answers 401 and publishes nothing, for every event kind.
for (const key of Object.keys(PAYLOADS).filter((k) => k !== '_source')) {
  for (const sig of ['none', 'wrong', 'sha256=zz', 'sha1=abc']) {
    const r = await send(key, sig);
    t(`AC1 ${key}, signature ${sig}: 401 and nothing published`, [r.status, r.published.length], [401, 0]);
  }
}
{
  const body = JSON.stringify(PAYLOADS['check_run completed.payload.json']);
  const r = await handler(delivery('check_run', body, sign(`${body} `)));
  t('AC1 a signature over another body: 401', r.statusCode, 401);
}

// AC2: a signed check_run completed publishes one hint, which every machine queue whose filter
// names the repo gets, with no body or comment text.
{
  const r = await send('check_run completed.payload.json');
  t('AC2 check_run completed: 202, one publish', [r.status, r.published.length], [202, 1]);
  const h = hintOf(r.published[0]);
  t('AC2 the hint carries the delivery id, event, action, repo, installation, PRs, head SHA, check and conclusion', withoutAt(h), {
    delivery: 'd-check_run', event: 'check_run', action: 'completed', repo: 'Codertocat/Hello-World', installation: null, prs: [2],
    head_sha: 'ec26c3e57ca3a959ca5aad62de7213c562f8c821', check: 'Octocoders-linter', conclusion: 'success',
    ref: null, after: null, default_branch: null, merged: null, merge_commit: null });
  t('AC2 the hint is stamped with when it was received', !Number.isNaN(Date.parse(h.at)), true);
  t('AC2 the publish goes to the hint topic with event and repo attributes', [r.published[0].TopicArn, r.published[0].MessageAttributes],
    [process.env.TOPIC_ARN, { event: { DataType: 'String', StringValue: 'check_run' }, repo: { DataType: 'String', StringValue: 'Codertocat/Hello-World' } }]);
}

// The other event kinds: each hint keeps the mirror's field names, and none carries body or comment text.
const TEXT = ['This is a pretty simple change', 'Update the README', 'Maybe you should use more emoji', 'Initial commit', 'Anything added dilutes',
  'You are totally right', 'Spelling error in the README', 'accidently spelled'];
const published = {};
for (const key of Object.keys(PAYLOADS).filter((k) => k !== '_source')) {
  const r = await send(key);
  published[key] = r;
  for (const pub of r.published) {
    t(`AC2 ${key}: the hint holds no body, title, comment or commit text`, TEXT.filter((s) => pub.Message.includes(s)), []);
    t(`AC2 ${key}: the hint has exactly the mirror's fields`, Object.keys(hintOf(pub)), HINT_KEYS);
  }
}
const one = (key) => (published[key].published.length === 1 ? withoutAt(hintOf(published[key].published[0])) : published[key].published.length);
t('check_suite completed: published, with the app as its check', [published['check_suite completed.payload.json'].status, one('check_suite completed.payload.json')], [202, {
  delivery: 'd-check_suite', event: 'check_suite', action: 'completed', repo: 'Codertocat/Hello-World', installation: null, prs: [2],
  head_sha: 'ec26c3e57ca3a959ca5aad62de7213c562f8c821', check: 'octocoders-linter', conclusion: 'success',
  ref: null, after: null, default_branch: null, merged: null, merge_commit: null }]);
t('status: published, with its context and state', one('status with-installation.payload.json'), {
  delivery: 'd-status', event: 'status', action: null, repo: 'Codertocat/Hello-World', installation: 1, prs: [],
  head_sha: '6113728f27ae82c7b1a177c8d03f9e96e0adf246', check: 'default', conclusion: 'success',
  ref: null, after: null, default_branch: null, merged: null, merge_commit: null });
t('pull_request closed unmerged: merged false, no merge commit', one('pull_request closed.payload.json'), {
  delivery: 'd-pull_request', event: 'pull_request', action: 'closed', repo: 'Codertocat/Hello-World', installation: 1, prs: [2],
  head_sha: 'ec26c3e57ca3a959ca5aad62de7213c562f8c821', check: null, conclusion: null,
  ref: null, after: null, default_branch: null, merged: false, merge_commit: null });
{
  const merged = structuredClone(PAYLOADS['pull_request closed.payload.json']);
  merged.pull_request.merged = true;
  const body = JSON.stringify(merged);
  const before = globalThis.relayStub.published.length;
  await handler(delivery('pull_request', body, sign(body)));
  const h = hintOf(globalThis.relayStub.published[before]);
  t('pull_request closed merged: merged true, with the merge commit', [h.merged, h.merge_commit], [true, 'c4295bd74fb0f4fda03689c3df3f2803b658fd85']);
}
t('pull_request_review submitted: published for its PR', one('pull_request_review submitted.payload.json').prs, [2]);
t('pull_request_review_comment created: published for its PR', one('pull_request_review_comment created.payload.json').prs, [2]);
t('push to the default branch: published with ref, after and default branch', (({ ref, after, default_branch }) => ({ ref, after, default_branch }))(one('push with-new-branch.payload.json')),
  { ref: 'refs/heads/master', after: '6113728f27ae82c7b1a177c8d03f9e96e0adf246', default_branch: 'master' });
t('push of a tag: 204, nothing published', [published['push with-installation.payload.json'].status, published['push with-installation.payload.json'].published.length], [204, 0]);
t('ping: 204, nothing published', [published['ping with-app_id.payload.json'].status, published['ping with-app_id.payload.json'].published.length], [204, 0]);
t('DS-1273 issue_comment on an issue: 204, nothing published', [published['issue_comment created.with-installation.payload.json'].status, published['issue_comment created.with-installation.payload.json'].published.length], [204, 0]);
{
  // The recorded comment, on a pull request: GitHub sets the issue's pull_request to the PR's links.
  const onPr = structuredClone(PAYLOADS['issue_comment created.with-installation.payload.json']);
  onPr.issue.pull_request = { url: 'https://api.github.com/repos/Codertocat/Hello-World/pulls/1', html_url: 'https://github.com/Codertocat/Hello-World/pull/1', merged_at: null };
  const body = JSON.stringify(onPr);
  const before = globalThis.relayStub.published.length;
  const r = await handler(delivery('issue_comment', body, sign(body)));
  const pubs = globalThis.relayStub.published.slice(before);
  t('DS-1273 AC1 issue_comment on a pull request: published for its PR, with the mirror\'s fields and no comment text', [r.statusCode, pubs.length, pubs.map((p) => withoutAt(hintOf(p))), pubs.map((p) => Object.keys(hintOf(p))), TEXT.filter((s) => pubs.some((p) => p.Message.includes(s)))], [202, 1, [{
    delivery: 'd-issue_comment', event: 'issue_comment', action: 'created', repo: 'Codertocat/Hello-World', installation: 1, prs: [1],
    head_sha: null, check: null, conclusion: null, ref: null, after: null, default_branch: null, merged: null, merge_commit: null }], [HINT_KEYS], []]);
}
t('DS-1273 issues labeled: published for the repo alone', [published['issues labeled.payload.json'].status, one('issues labeled.payload.json')], [202, {
  delivery: 'd-issues', event: 'issues', action: 'labeled', repo: 'Codertocat/Hello-World', installation: null, prs: [],
  head_sha: null, check: null, conclusion: null, ref: null, after: null, default_branch: null, merged: null, merge_commit: null }]);

// AC3: a signed check_run created publishes nothing.
t('AC3 check_run created: 204, nothing published', [published['check_run created.payload.json'].status, published['check_run created.payload.json'].published.length], [204, 0]);

{
  const body = JSON.stringify(PAYLOADS['check_run completed.payload.json']);
  const before = globalThis.relayStub.published.length;
  const r = await handler(delivery('check_run', Buffer.from(body).toString('base64'), sign(body), { isBase64Encoded: true }));
  t('a base64-encoded body is verified over its decoded bytes', [r.statusCode, globalThis.relayStub.published.length - before], [202, 1]);
  const bad = await handler(delivery('check_run', 'not json', sign('not json')));
  t('a signed body that is not JSON: 400', bad.statusCode, 400);
  const get = await handler({ ...delivery('check_run', body, sign(body)), requestContext: { http: { method: 'GET' } } });
  t('a GET: 405', get.statusCode, 405);
  t('the webhook secret is read once, at cold start, from the configured secret', globalThis.relayStub.secretReads, [process.env.SECRET_ARN]);
}

// AC4: a 5-minute schedule invokes the handler, which publishes a heartbeat every queue accepts.
{
  const rules = Object.values(R).filter((r) => r.Type === 'AWS::Events::Rule');
  t('AC4 one rule, every 5 minutes, enabled, targeting the relay', rules.map((r) => [r.Properties.ScheduleExpression, r.Properties.State, r.Properties.Targets.map((x) => x.Arn)]),
    [['rate(5 minutes)', 'ENABLED', [{ 'Fn::GetAtt': ['RelayFunction', 'Arn'] }]]]);
  t('AC4 EventBridge may invoke the relay, from that rule only', Object.values(R).filter((r) => r.Type === 'AWS::Lambda::Permission' && r.Properties.Principal === 'events.amazonaws.com')
    .map((r) => [r.Properties.Action, r.Properties.SourceArn]), [['lambda:InvokeFunction', { 'Fn::GetAtt': ['HeartbeatRule', 'Arn'] }]]);
  const before = globalThis.relayStub.published.length;
  const r = await handler({ version: '0', id: 'e', 'detail-type': 'Scheduled Event', source: 'aws.events', time: '2026-12-16T12:00:00Z', resources: [], detail: {} });
  const pubs = globalThis.relayStub.published.slice(before);
  t('AC4 the scheduled invocation publishes one heartbeat', [r, pubs.length, pubs.map((p) => Object.keys(hintOf(p)))], [{ heartbeat: true }, 1, [['event', 'at']]]);
  t('AC4 the heartbeat carries only the event attribute', pubs[0].MessageAttributes, { event: { DataType: 'String', StringValue: 'heartbeat' } });
  t('AC4 every machine queue\'s filter takes event heartbeat whatever its repos', subscriptions().map(([, p]) => p.FilterPolicy.$or.filter((f) => !('repo' in f))),
    MACHINES.map(() => [{ event: ['heartbeat'] }]));
}

// AC5: cfn-lint passes and no resource name holds an em dash.
{
  const names = [];
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) { names.push(k); if (/Name$/.test(k) && typeof v === 'string') names.push(v); if (/Name$/.test(k) && v?.['Fn::Sub']) names.push(v['Fn::Sub']); walk(v); }
  };
  walk(tpl.Resources);
  t('AC5 no logical id or resource name holds an em dash', names.filter((n) => n.includes('—')), []);
  t('AC5 the template holds no em dash anywhere', text.includes('—'), false);
  const lint = spawnSync('cfn-lint', [TEMPLATE], { encoding: 'utf8' });
  if (lint.error?.code === 'ENOENT') {
    if (process.env.DESK_REQUIRE_CFN_LINT === '1') t('AC5 cfn-lint: DESK_REQUIRE_CFN_LINT=1 needs cfn-lint', 'not installed', 'installed');
    else console.log('skip AC5 cfn-lint: not installed here (CI runs it)');
  } else {
    t('AC5 cfn-lint passes', [lint.status, `${lint.stdout}${lint.stderr}`.trim()], [0, '']);
  }
}

// AC6: alarms on Lambda errors and dead-letter depth, a reserved concurrency of 5, and a queue role
// allowed only to receive, delete and read attributes on its own queue.
{
  const fn = R.RelayFunction.Properties;
  t('AC6 reserved concurrency 5', fn.ReservedConcurrentExecutions, 5);
  const alarms = Object.entries(expand(['mac'])).filter(([, r]) => r.Type === 'AWS::CloudWatch::Alarm').map(([id, r]) => [id, r.Properties]);
  const shape = (p) => [p.Namespace, p.MetricName, p.Dimensions, p.Threshold, p.ComparisonOperator, p.AlarmActions];
  t('AC6 an alarm on the relay\'s Lambda errors, to the alarm topic', alarms.filter(([id]) => id === 'RelayErrorsAlarm').map(([, p]) => shape(p)),
    [['AWS/Lambda', 'Errors', [{ Name: 'FunctionName', Value: { Ref: 'RelayFunction' } }], 1, 'GreaterThanOrEqualToThreshold', [{ Ref: 'AlarmTopic' }]]]);
  t('AC6 an alarm on each machine\'s dead-letter queue depth, to the alarm topic', alarms.filter(([id]) => id === 'DeadLetterAlarmmac').map(([, p]) => shape(p)),
    [['AWS/SQS', 'ApproximateNumberOfMessagesVisible', [{ Name: 'QueueName', Value: { 'Fn::GetAtt': [{ 'Fn::Sub': 'DeadLettermac' }, 'QueueName'] } }], 1, 'GreaterThanOrEqualToThreshold', [{ Ref: 'AlarmTopic' }]]]);
  const res = expand(MACHINES);
  t('each machine queue sends to its own dead-letter queue', MACHINES.map((m) => res[`Queue${m}`].Properties.RedrivePolicy.deadLetterTargetArn), MACHINES.map((m) => ({ 'Fn::GetAtt': [{ 'Fn::Sub': `DeadLetter${m}` }, 'Arn'] })));
  for (const m of MACHINES) {
    const role = res[`QueueRole${m}`].Properties;
    const stmts = role.Policies.flatMap((p) => p.PolicyDocument.Statement);
    t(`AC6 ${m}'s queue role: only receive, delete and read attributes, on its own queue`, [role.ManagedPolicyArns ?? [], stmts.map((s) => [s.Effect, s.Action, s.Resource])],
      [[], [['Allow', ['sqs:ReceiveMessage', 'sqs:DeleteMessage', 'sqs:GetQueueAttributes'], { 'Fn::GetAtt': [{ 'Fn::Sub': `Queue${m}` }, 'Arn'] }]]]);
    const trust = role.AssumeRolePolicyDocument.Statement;
    t(`${m}'s queue role is assumed through Roles Anywhere, by its own certificate only`, trust.map((s) => [s.Principal, s.Condition]), [[{ Service: 'rolesanywhere.amazonaws.com' },
      { ArnEquals: { 'aws:SourceArn': { Ref: 'TrustAnchorArn' } }, StringEquals: { 'aws:PrincipalTag/x509Subject/CN': m } }]]);
  }
  t('the function URL is public (the signature is the gate), with both invoke permissions', [R.RelayUrl.Properties.AuthType,
    Object.values(R).filter((r) => r.Type === 'AWS::Lambda::Permission' && r.Properties.Principal === '*').map((r) => r.Properties.Action)],
  ['NONE', ['lambda:InvokeFunctionUrl', 'lambda:InvokeFunction']]);
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
