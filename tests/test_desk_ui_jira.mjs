// suite: desk-ui Jira tab reads (the ticket as Jira has it from a stubbed desk-jira, sanitised; no site; a refused token; the 30 s cache)
// layer: L1
// covers: desk/bin/desk-ui.mjs desk/bin/desk-ui-jira.mjs desk/bin/desk-q-model.mjs desk/bin/batch-state.mjs
// The server in this process on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT and a free port, with a
// stub in place of desk-jira that counts its calls. The issue and comment fixtures keep the shapes of real
// `desk-jira api api/2/issue/DS-725?…&expand=renderedFields` and `desk-jira api api/2/issue/DS-733/comment?…`
// answers, recorded 2026-11-28.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-jira-');
const HOME = join(T, 'home');
// A Jira-token-shaped value desk-jira's environment, output and errors carry: none may reach a response.
const JIRA_TOKEN = ['ATATT3xFfGF0', 'Kq8'.repeat(20)].join('');
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), JIRA_API_TOKEN: JIRA_TOKEN });
mkdirSync(HOME, { recursive: true });
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const TOKEN = ['tok', 'e5'.repeat(30)].join('');
mkdirSync(process.env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });

// studia-web, on Jira; studia-zendesk, with no Jira site, its tickets GitHub issues.
const WEB = 'acme__studia-web', ZEN = 'acme__studia-zendesk', SITE = 'jira.example.net';
const repoConfig = (slug, dir, tools) => {
  mkdirSync(join(T, dir), { recursive: true });
  mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${join(T, dir)}\` |\n\n`
    + '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n\n'
    + `## 4. Tools\n\n| Field | Value |\n|---|---|\n${tools}`);
};
repoConfig(WEB, 'web', `| GitHub repo | \`acme/studia-web\` |\n| Tracker | \`jira\` |\n| Jira site | \`${SITE}\` |\n`);
repoConfig(ZEN, 'zen', '| GitHub repo | `acme/studia-zendesk` |\n| Tracker | `none` |\n| Jira site | `none` |\n');

const GATE = 'Shipped in #2699: the basket total now rounds once, at the end.';
const queue = (slug, tickets) => {
  mkdirSync(join(process.env.DESK_HOME, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_HOME, 'repos', slug, 'queue.json'), JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets }));
};
queue(WEB, {
  'SV-3844': { key: 'SV-3844', state: 'running' },
  'SV-3845': { key: 'SV-3845', state: 'parked', park: { question: 'Post the Jira comment? awaiting approval', approve: { kind: 'jira-comment', target: 'SV-3845', body: GATE } } },
  'SV-3846': { key: 'SV-3846', state: 'running' },
});
queue(ZEN, { 'issue-212': { key: 'issue-212', state: 'queued' } });

// The real shapes: DS-725's issue with its renderedFields, and DS-733's comment page.
const DESCRIPTION = '<p>Totals are off by a penny. See <a href="/browse/SV-3801" class="issue-link" data-issue-key="SV-3801">SV-3801</a>'
  + ' <span class="jira-issue-macro" data-jira-key="SV-3801"><img class="icon" src="https://jira.example.net/images/icons/bug.svg">SV-3801</span>.</p>'
  + '<script>window.stolen = document.cookie</script><p onclick="alert(1)">Repro <a href="javascript:alert(1)">here</a>.</p>';
const issue = (key, more = {}) => ({
  expand: 'renderedFields,names,schema,operations,editmeta,changelog,versionedRepresentations', id: '10725', self: `https://${SITE}/rest/api/2/issue/10725`, key,
  fields: { summary: 'Basket total rounds each line, not the order', issuetype: { self: 'x', id: '10001', name: 'Bug', subtask: false },
    status: { self: 'x', name: 'In Progress', id: '3', statusCategory: { key: 'indeterminate' } }, priority: { self: 'x', name: 'High', id: '2' },
    assignee: { self: 'x', accountId: '5b10a2844c20165700ede21g', emailAddress: 'someone@example.net', displayName: 'Ben Lavender' },
    description: 'Totals are off by a penny.', updated: '2026-11-28T09:12:03.120+0000', customfield_10099: JIRA_TOKEN },
  renderedFields: { description: DESCRIPTION, updated: 'Today 9:12 AM' },
  ...more,
});
const comment = (n) => ({ self: `https://${SITE}/rest/api/2/issue/10725/comment/${20000 + n}`, id: String(20000 + n),
  author: { self: 'x', accountId: '5b10', displayName: `Reviewer ${n}`, active: true }, body: `comment ${n}`,
  renderedBody: `<p>comment ${n}</p>`, updateAuthor: { displayName: `Reviewer ${n}` }, created: `2026-11-27T1${n}:27:57.741+0000`, updated: `2026-11-27T1${n}:27:57.741+0000`, jsdPublic: true });
const commentPage = (total) => ({ startAt: 0, maxResults: 5, total, comments: Array.from({ length: Math.min(total, 5) }, (_, i) => comment(9 - i)) });

// The desk-jira stub: `answer(args)` decides each call; every call is counted with where it ran.
const calls = [];
let answer = () => ({ exit: 1, stdout: '', stderr: 'unset' });
const jira = async (args, at) => { calls.push({ args, cwd: at.cwd }); return answer(args); };
const ok = (key, total = 8) => (args) => ({ exit: 0, stdout: JSON.stringify(args[1].includes('/comment') ? commentPage(total) : issue(key)), stderr: '' });
let now = Date.parse('2026-11-28T10:07:00Z');

const { makeServer } = await import('../desk/bin/desk-ui.mjs');
const { sanitiseHtml } = await import('../desk/bin/desk-ui-jira.mjs');
const PORT = await freePort();
const server = makeServer({ p: PORT, log: () => {}, jira: { jira, now: () => now } });
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
const call = (method, path, opts) => callPort(PORT, method, path, opts);
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: `http://127.0.0.1:${PORT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const signed = { Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const texts = [];
const get = async (path) => { const r = await call('GET', path, { headers: signed }); texts.push(r.text); return { status: r.status, text: r.text, body: (() => { try { return JSON.parse(r.text); } catch { return null; } })() }; };
const api = (slug, key, rest = '/jira') => `/api/repos/${slug}/tickets/${key}${rest}`;

// ---- the route is a signed-in window's only
t('the Jira read needs the window signed in', (await call('GET', api(WEB, 'SV-3844'))).status, 401);
t('a ticket in no batch is a 404, and runs no desk-jira', [(await get(api(WEB, 'SV-9999'))).status, calls.length], [404, 0]);

// ---- AC1: SV-3844's type, status, priority, assignee, summary, description, the last 5 comments, the link and the time
answer = ok('SV-3844');
const web = await get(api(WEB, 'SV-3844'));
const i1 = web.body.issue;
t('AC1 it reads from Jira now, with the fetch time', [web.status, web.body.state, web.body.as_of], [200, 'ok', new Date(now).toISOString()]);
t('AC1 the type, status, priority, assignee and summary', [i1.key, i1.type, i1.status, i1.priority, i1.assignee, i1.summary],
  ['SV-3844', 'Bug', 'In Progress', 'High', 'Ben Lavender', 'Basket total rounds each line, not the order']);
t('AC1 the last 5 comments, newest first, of 8', [i1.comments.length, i1.comments_total, i1.comments[0].author, i1.comments[0].html, i1.comments[0].at],
  [5, 8, 'Reviewer 9', '<p>comment 9</p>', '2026-11-27T19:27:57.741+0000']);
t('AC1 the link opens the ticket in Jira', i1.url, `https://${SITE}/browse/SV-3844`);
t('AC1 desk-jira ran twice, read only, in the repo\'s checkout', calls.map((c) => [c.args[0], c.args[1].split('?')[0], c.cwd]),
  [['api', 'api/2/issue/SV-3844', join(T, 'web')], ['api', 'api/2/issue/SV-3844/comment', join(T, 'web')]]);
t('AC1 the comments are asked for newest first, 5 of them, rendered', calls[1].args[1], 'api/2/issue/SV-3844/comment?orderBy=-created&maxResults=5&expand=renderedBody');
t('AC1 the description is Jira\'s rendered HTML, its site-relative link resolved', i1.description_html.includes(`<a href="https://${SITE}/browse/SV-3801" rel="noreferrer">SV-3801</a>`), true);
t('only the fields the tab shows are sent', Object.keys(i1).sort(),
  ['assignee', 'comments', 'comments_total', 'description_html', 'key', 'priority', 'status', 'summary', 'type', 'updated', 'url']);
t('no email address Jira holds is sent', web.text.includes('someone@example.net'), false);

// ---- AC2: the script tag is not in the page, and nothing in the HTML runs
t('AC2 the script tag and its text are gone', [/<script/i.test(i1.description_html), i1.description_html.includes('stolen')], [false, false]);
t('AC2 no event handler or javascript: link is kept', [/onclick|javascript:/i.test(web.text), i1.description_html.includes('<p>Repro <a>here</a>.</p>')], [false, true]);
t('AC2 the rest of the description is kept as text', i1.description_html,
  `<p>Totals are off by a penny. See <a href="https://${SITE}/browse/SV-3801" rel="noreferrer">SV-3801</a> <span>SV-3801</span>.</p><p>Repro <a>here</a>.</p>`);

// ---- the sanitiser, case by case
const S = (html) => sanitiseHtml(html, SITE);
t('a javascript: href, entity-encoded and with control characters, is no link', [S('<a href="java&#x09;script:alert(1)">x</a>'), S('<a href="&#106;avascript:alert(1)">x</a>'), S('<a href=" javascript:alert(1)">x</a>')],
  ['<a>x</a>', '<a>x</a>', '<a>x</a>']);
t('data:, http: and protocol-relative hrefs are no link', [S('<a href="data:text/html,x">x</a>'), S('<a href="http://evil.example/">x</a>'), S('<a href="//evil.example/">x</a>')], ['<a>x</a>', '<a>x</a>', '<a>x</a>']);
t('an https href on GitHub or the Jira site is kept, its quotes escaped', [S('<a href=\'https://github.com/?q="a"\'>x</a>'), S(`<a href="https://${SITE}/wiki/x">x</a>`)],
  ['<a href="https://github.com/?q=%22a%22" rel="noreferrer">x</a>', `<a href="https://${SITE}/wiki/x" rel="noreferrer">x</a>`]);
t('an https href Desk.app would not open is its text with the URL after it', [S('<p>See <a href="https://docs.example/a?b=1&amp;c=2">the doc</a>.</p>'), S('<a href="https://x.example/">x')],
  ['<p>See the doc (https://docs.example/a?b=1&amp;c=2).</p>', 'x (https://x.example/)']);
t('a site-relative href is resolved against the Jira site', S('<a href="/browse/SV-1">x</a>'), `<a href="https://${SITE}/browse/SV-1" rel="noreferrer">x</a>`);
t('with no site a relative href is no link', sanitiseHtml('<a href="/browse/SV-1">x</a>'), '<a>x</a>');
t('every attribute but a link\'s href is dropped', S('<p onclick="x()" style="color:red" class="c"><b onmouseover=y()>b</b></p>'), '<p><b>b</b></p>');
t('a nested <scr<script>ipt> leaves no script tag', /<script/i.test(S('<scr<script>ipt>alert(1)</script>')), false);
t('an unclosed script drops everything after it', S('<p>a</p><script>alert(1)'), '<p>a</p>');
t('comments, CDATA and doctypes are gone', S('a<!-- <script>x</script> -->b<![CDATA[<img src=x onerror=y>]]>c<!DOCTYPE html>d'), 'abcd');
t('tags not on the list are gone, their text kept', S('<img src=x onerror=alert(1)><font color=red>t</font><form><input value=v></form>'), 't');
t('iframes, styles and svgs go with their content', S('<iframe src="https://x">i</iframe><style>p{}</style><svg><script>x</script></svg>k'), 'k');
t('a stray < and > are kept as text', S('a < b > c'), 'a &lt; b &gt; c');
t('an attribute value holding > does not end the tag early', S('<p title="a>b<script>x()</script>">t</p>'), '<p>t</p>');

// ---- the 30 s cache
const before = calls.length;
now += 20_000;
await get(api(WEB, 'SV-3844'));
t('inside 30 s the server answers from its cache without running desk-jira', calls.length - before, 0);
now += 11_000;
await get(api(WEB, 'SV-3844'));
t('once 30 s have passed it reads Jira again', calls.length - before, 2);

// ---- AC3: a parked JIRA COMMENT gate block, its text verbatim on the ticket read
const parked = (await get(api(WEB, 'SV-3845', ''))).body;
t('AC3 the ticket read carries the write its park waits on, verbatim', parked.approve, { kind: 'jira-comment', target: 'SV-3845', body: GATE });
t('a ticket not parked carries none', (await get(api(WEB, 'SV-3844', ''))).body.approve, null);

// ---- AC4: studia-zendesk has no Jira site
const ran4 = calls.length;
const zen = (await get(api(ZEN, 'issue-212'))).body;
t('AC4 a repo with no Jira site says so, with the issue link, and runs no desk-jira',
  [zen.state, zen.text, zen.issue, calls.length - ran4],
  ['none', 'studia-zendesk has no Jira site set, so tickets link to GitHub issues.', { number: 212, url: 'https://github.com/acme/studia-zendesk/issues/212' }, 0]);

// ---- AC5: the token refused
answer = () => ({ exit: 1, stdout: '', stderr: `HTTP 401 from GET api/2/issue/SV-3846?fields=summary: {"errorMessages":["Client must be authenticated"],"token":"${JIRA_TOKEN}"}\n` });
const refused = (await get(api(WEB, 'SV-3846'))).body;
t('AC5 a refused token says so, and how to fix it', [refused.state, refused.text], ['auth', "Jira didn't accept studia-web's token. Run /desk-setup to add a new one."]);
// desk-jira api does not check the sign-in, and Jira reads an anonymous issue read as a 404: whoami, which does, tells the two apart.
const ranAuth = calls.length;
const whoami = (stderr) => (args) => (args[0] === 'whoami'
  ? { exit: stderr ? 1 : 0, stdout: stderr ? '' : 'Ben <b@x>', stderr }
  : { exit: 1, stdout: '', stderr: `HTTP ${args[1].includes('/comment') ? 404 : 403} from GET ${args[1]}\n` });
answer = whoami(`desk-jira: authentication failed for ${SITE} as b@x (HTTP 401). Check the token in /x/jira-token.\n`);
now += 31_000;
t('AC5 a 403 or 404 read whose sign-in check fails is a refused token', [(await get(api(WEB, 'SV-3846'))).body.state, calls.slice(ranAuth).map((c) => c.args[0])], ['auth', ['api', 'api', 'whoami']]);
answer = whoami('');
now += 31_000;
t('a 403 or 404 read with a sign-in Jira accepts is a ticket it can\'t see', (await get(api(WEB, 'SV-3846'))).body,
  { state: 'error', text: "Jira has no SV-3846, or studia-web's Jira sign-in can't see it." });
answer = () => ({ exit: 1, stdout: '', stderr: 'HTTP 503 from GET api/2/issue/SV-3846: Service Unavailable\n' });
now += 31_000;
t('Jira not answering says so, and to try again', (await get(api(WEB, 'SV-3846'))).body, { state: 'error', text: "Jira isn't answering, so SV-3846 can't be read. Try Refresh in a minute." });
answer = () => ({ exit: 0, stdout: '<html>Atlassian sign-in</html>', stderr: '' });
t('an answer that is not JSON reads as Jira not answering', (await get(api(WEB, 'SV-3846'))).body.state, 'error');
const failedRead = calls.length;
await get(api(WEB, 'SV-3846'));
t('a failed read is not cached: the next read runs desk-jira again', calls.length - failedRead, 2);

// ---- the reader on its own: the repo's own priority field, and its own GitHub repo for an issue's link
const { makeJiraReader } = await import('../desk/bin/desk-ui-jira.mjs');
const asked = [];
const custom = makeJiraReader({ now: () => now, jira: async (args) => {
  asked.push(args[1]);
  const body = args[1].includes('/comment') ? commentPage(0) : issue('SV-1', {});
  if (!args[1].includes('/comment')) body.fields.customfield_10300 = { self: 'x', value: 'P2', id: '10091' };
  return { exit: 0, stdout: JSON.stringify(body), stderr: '' };
} });
const repoOf = (more) => ({ name: 'studia-web', tracker: 'jira', gh: 'acme/studia-web', priority: 'priority', at: () => ({ cwd: T, env: {} }), ...more });
const cf = (await custom.read({ key: 'SV-1', jira_browse: `https://${SITE}/browse/` }, repoOf({ priority: 'customfield_10300' }))).body;
t('a repo whose §4 Priority names a custom field shows that field\'s value', [cf.issue.priority, asked[0].includes('fields=summary,status,issuetype,assignee,description,updated,customfield_10300&')], ['P2', true]);
const elsewhere = (await custom.read({ key: 'issue-7', jira_browse: null, gh_repo: 'acme/other' }, repoOf({ name: 'studia-zendesk', tracker: 'none', gh: 'acme/studia-zendesk' }))).body;
t('the issue link is the repo\'s own GitHub repo, not its PR\'s', elsewhere.issue.url, 'https://github.com/acme/studia-zendesk/issues/7');

// ---- AC6: no Jira token in any response
t('AC6 no response carries the Jira token', [texts.length > 10, texts.filter((s) => s.includes(JIRA_TOKEN)).length], [true, 0]);

server.close();
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
