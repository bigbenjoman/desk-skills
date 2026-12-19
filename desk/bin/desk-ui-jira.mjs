// The desk app's Jira tab, read by desk-ui.mjs: a ticket as Jira has it now, fetched with the repo's own
// desk-jira sign-in from its checkout, so the token stays in desk-jira and never reaches this process's
// answer. Only the fields named here reach the window; Jira's rendered HTML is rebuilt from an allow-list
// of tags (sanitiseHtml), with every attribute dropped but a link's https href.
//   makeJiraReader({ jira, now }) -> { read(ticket, repo) }
// `ticket` is desk-q-model.mjs ticketPageJson's; `repo` is { name, tracker, gh, priority, at() }: `gh` its
// GitHub repo (desk-q-model.mjs ghRepoOf), `priority` the Jira field its §4 Priority names (candidates.mjs
// priorityOf), and at() its checkout as { cwd, env } (desk-q-model.mjs checkoutOf), which may throw. A
// read less than 30 s old is answered from the cache without running desk-jira.
import { JIRA_KEY } from './desk-env.mjs';
import { execOut } from './desk-ui-ticket.mjs';
import { cached } from './desk-ui-timing.mjs';

const JIRA_TTL_MS = 30 * 1000;
const JIRA_TIMEOUT_MS = 30 * 1000;
const COMMENTS_SHOWN = 5;
const FIELDS = 'summary,status,issuetype,assignee,description,updated';

// desk-jira in the repo's checkout.
const runJira = (args, { cwd, env }) => execOut('desk-jira', args, { cwd, env, timeout: JIRA_TIMEOUT_MS });

// ---- the sanitiser ---------------------------------------------------------------------------

const KEEP = new Set(['p', 'br', 'hr', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins', 'sub', 'sup', 'small', 'code', 'pre', 'tt', 'kbd',
  'blockquote', 'q', 'cite', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'span', 'div', 'a']);
const VOID = new Set(['br', 'hr']);
// Tags whose content is dropped with them, as none of it is text to read.
const DROP = new Set(['script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'noscript', 'noembed', 'template',
  'textarea', 'select', 'svg', 'math', 'title', 'head', 'xmp', 'plaintext', 'applet']);
const TOKEN = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<[!?][^>]*>?|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|</g;
const ENTITY = /&(?!(?:#[0-9]{1,7}|#x[0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});)/g;
const text = (s) => s.replace(ENTITY, '&amp;').replace(/>/g, '&gt;');
const NAMED = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', colon: ':', sol: '/', tab: '\t', newline: '\n' };
const decode = (s) => s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);?/g, (m, e) => {
  if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
});
const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// A link's href as the window may follow it: https only, a site-relative one resolved against the
// Jira site; anything else (javascript:, data:, a protocol-relative //host) is no link.
function hrefOf(attrs, site) {
  const m = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attrs);
  if (!m) return null;
  // Control characters and spaces are dropped as a browser does before it reads the scheme.
  const raw = decode(m[1] ?? m[2] ?? m[3] ?? '').replace(/[\u0000- \u007f]+/g, '');
  let url;
  try { url = raw.startsWith('/') && !raw.startsWith('//') && site ? new URL(raw, `https://${site}`) : new URL(raw); } catch { return null; }
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
}

// Whether a link stays a link: github.com or the ticket's own Jira site. That is a subset of what
// Desk.app's browser bridge opens (desk/shell/app.mjs externalUrl: github.com or any configured repo's
// Jira site), so every link kept here opens; the bridge's own check stays the gate, in its own process.
const opens = (href, site) => { const h = new URL(href).host; return h === 'github.com' || (!!site && h === site); };

// Jira's rendered HTML as the window may draw it: the allowed tags with no attributes but an <a>'s
// https href, every other tag gone (with its content, for DROP), comments gone, and text kept as text.
// An https link the bridge would not open is its text with the URL after it, to copy.
export function sanitiseHtml(html, site = null) {
  const s = String(html ?? '');
  let out = '', last = 0, m, shown = null;
  const flush = () => { if (shown) out += ` (${escAttr(shown)})`; shown = null; };
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(s))) {
    out += text(s.slice(last, m.index));
    last = TOKEN.lastIndex;
    const [whole, close, rawName, attrs = ''] = m;
    if (whole === '<') { out += '&lt;'; continue; }
    if (!rawName) continue; // a comment, CDATA, doctype or processing instruction
    const name = rawName.toLowerCase();
    if (DROP.has(name)) {
      if (close || /\/\s*$/.test(attrs)) continue;
      const end = new RegExp(`</${name}\\s*>`, 'ig');
      end.lastIndex = last;
      const e = end.exec(s);
      last = e ? end.lastIndex : s.length;
      TOKEN.lastIndex = last;
      continue;
    }
    if (!KEEP.has(name)) continue;
    if (close) {
      if (name === 'a' && shown) flush();
      else if (!VOID.has(name)) out += `</${name}>`;
      continue;
    }
    if (name === 'a') {
      flush();
      const href = hrefOf(attrs, site);
      if (href && !opens(href, site)) { shown = href; continue; }
      out += href ? `<a href="${escAttr(href)}" rel="noreferrer">` : '<a>';
      continue;
    }
    out += `<${name}>`;
  }
  out += text(s.slice(last));
  flush();
  return out;
}

// sanitiseHtml's output as plain text: a line per block, a list item as `- `, every tag gone and its
// entities read.
function plainText(html) {
  return decode(String(html ?? '')
    .replace(/<br>/g, '\n').replace(/<hr>/g, '\n---\n').replace(/<li>/g, '\n- ')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|pre|blockquote|dt|dd|table|caption|ul|ol|dl)>/g, '\n').replace(/<\/t[dh]>/g, ' ')
    .replace(/<[^>]*>/g, ''))
    .split('\n').map((l) => l.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// A ticket the Jira tab reads (fromJira's issue) as the text a conversation is seeded with: the same
// fields the tab shows, in the same order.
export function jiraQuote(issue) {
  const facts = [issue.type, issue.status, issue.priority && `priority ${issue.priority}`, issue.assignee && `assigned to ${issue.assignee}`,
    issue.updated && `updated ${issue.updated}`].filter(Boolean).join(' · ');
  const comments = issue.comments.map((c) => `${c.author}${c.at ? `, ${c.at}` : ''}:\n${plainText(c.html)}`);
  return [`${issue.key}: ${issue.summary}`, facts, issue.url, plainText(issue.description_html) || '(no description)',
    ...(comments.length ? [`Comments, newest first (${comments.length} of ${issue.comments_total}):`, ...comments] : [])].filter(Boolean).join('\n\n');
}

// ---- the reader ------------------------------------------------------------------------------

const asNone = (t, repo) => {
  const n = /^issue-([0-9]+)$/.exec(t.key)?.[1];
  return { state: 'none', text: `${repo.name} has no Jira site set, so tickets link to GitHub issues.`,
    issue: n && repo.gh ? { number: Number(n), url: `https://github.com/${repo.gh}/issues/${n}` } : null };
};
// A read Jira refused or could not find, which a token Jira did not accept also gives: an anonymous
// read of an issue is a 404 (desk-jira's get checks the sign-in first for this reason).
const REFUSED = /^HTTP 40[134] from /m;
// What a failed desk-jira run says, as the tab says it. Its stderr is read here and never sent;
// `signin` is the stderr of desk-jira whoami's sign-in check, run after a refused read, else ''.
function failed(ran, t, repo, signin = '') {
  const err = ran.stderr;
  if (/^HTTP 401 from /m.test(err) || /authentication failed/.test(signin)) {
    return { state: 'auth', text: `Jira didn't accept ${repo.name}'s token. Run /desk-setup to add a new one.` };
  }
  if (/^no (?:token|email) for /m.test(err)) return { state: 'auth', text: `desk-jira has no Jira sign-in for ${repo.name}. Run /desk-setup to add one.` };
  if (/^no Jira site for |^Tracker is none for /m.test(err)) return asNone(t, repo);
  if (REFUSED.test(err)) return { state: 'error', text: `Jira has no ${t.key}, or ${repo.name}'s Jira sign-in can't see it.` };
  return { state: 'error', text: `Jira isn't answering, so ${t.key} can't be read. Try Refresh in a minute.` };
}

// A user's, status's or option's name; a custom priority field's option is a `value`.
const nameOf = (x) => (x && typeof x === 'object' ? String(x.displayName ?? x.name ?? x.value ?? '') || null : null);
const siteOf = (browse) => /^https:\/\/([^/]+)\/browse\/$/.exec(browse ?? '')?.[1] ?? null;

// The issue and its newest comments, as the tab shows them: only the fields named here.
function fromJira(t, repo, issue, comments) {
  const f = issue.fields ?? {}, r = issue.renderedFields ?? {};
  const site = siteOf(t.jira_browse);
  const list = (Array.isArray(comments.comments) ? comments.comments : []).slice(0, COMMENTS_SHOWN).map((c) => ({
    author: nameOf(c.author) ?? 'Someone', at: typeof c.created === 'string' ? c.created : null,
    html: sanitiseHtml(c.renderedBody ?? '', site) }));
  return { key: String(issue.key ?? t.key), type: nameOf(f.issuetype), status: nameOf(f.status), priority: nameOf(f[repo.priority]), assignee: nameOf(f.assignee),
    summary: String(f.summary ?? ''), description_html: sanitiseHtml(r.description ?? '', site), updated: typeof f.updated === 'string' ? f.updated : null,
    comments: list, comments_total: Number.isInteger(comments.total) ? comments.total : list.length, url: `${t.jira_browse}${t.key}` };
}

export function makeJiraReader({ jira = runJira, now = Date.now } = {}) {
  const cache = new Map(); // `<repo name>#<KEY>` -> { at, issue }

  // { status, body }: body.state is ok, none, auth or error, with `text` for all but ok.
  async function read(t, repo) {
    if (!t.jira_browse || repo.tracker === 'none') return { status: 200, body: asNone(t, repo) };
    if (!JIRA_KEY.test(t.key)) return { status: 200, body: { state: 'error', text: `${t.key} is not a Jira key, so it has no Jira ticket.` } };
    const id = `${repo.name}#${t.key}`;
    const hit = cache.get(id);
    const held = !!hit && now() - hit.at < JIRA_TTL_MS;
    cached(held);
    if (held) return { status: 200, body: shaped(hit) };
    let at;
    try { at = repo.at(); } catch (e) { return { status: 200, body: { state: 'error', text: e.message } }; }
    const key = encodeURIComponent(t.key);
    const [issueRun, commentRun] = await Promise.all([
      jira(['api', `api/2/issue/${key}?fields=${FIELDS},${repo.priority}&expand=renderedFields`], at),
      jira(['api', `api/2/issue/${key}/comment?orderBy=-created&maxResults=${COMMENTS_SHOWN}&expand=renderedBody`], at),
    ]);
    const bad = [issueRun, commentRun].find((x) => x.exit !== 0);
    if (bad) {
      console.error(`desk-ui: desk-jira api ${id} exited ${bad.exit}`);
      // desk-jira api does not check the sign-in, so a refused read is told from a refused token by whoami, which does.
      const signin = REFUSED.test(bad.stderr) && !/^HTTP 401 from /m.test(bad.stderr) ? (await jira(['whoami'], at)).stderr : '';
      return { status: 200, body: failed(bad, t, repo, signin) };
    }
    let issue;
    try { issue = fromJira(t, repo, JSON.parse(issueRun.stdout), JSON.parse(commentRun.stdout)); }
    catch { console.error(`desk-ui: desk-jira api ${id} answered with no JSON`); return { status: 200, body: failed({ stderr: '' }, t, repo) }; }
    const entry = { at: now(), issue };
    cache.set(id, entry);
    return { status: 200, body: shaped(entry) };
  }
  const shaped = ({ at, issue }) => ({ state: 'ok', issue, as_of: new Date(at).toISOString() });

  return { read };
}
