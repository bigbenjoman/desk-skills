// The Levers screen (canvas docs/design/levers-pages, boards 1 to 6): Overview, Levers, one lever, Trends
// and Changes, under /levers. Each page is read from GET /api/levers/<page>, which serves the page's slice
// with its body drawn by the static page's own code (desk-ui-levers.mjs), so the two never disagree. The
// window draws the header, tabs and banner around it, and does what the static page's script
// (levers-page.mjs SCRIPT) does, which it must match: the range every chart follows (kept for the next
// visit), the Changes filters, Copy, and links between pages. The window is built from a copy of desk/ui
// alone, so it cannot import that script.
// It reads again on each new Levers build the change stream announces, and every minute, so its age moves.
// The window draws its own banner (Banner): late or out of date with Rebuild, which runs levers-view build
// through desk-ui's rebuild route, and a failed rebuild with Try again. A change levers undo reverses (the
// page marks it data-undo-repo) gets an Undo, which runs levers undo through the levers route.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Hold, ResourceStamp, Unanswered } from './loading.jsx';
import { readAgain } from './resources.js';
import { useRead } from './connection.jsx';
import { keep, kept } from './kept.js';
import { resultOf, WriteButton } from './system.jsx';
import { runLever, undoCommand, UndoOut } from './lever-decision.jsx';
import { decoded } from './words.js';
import './levers.css';

// The static page's key, so a range chosen in either is the one both open on.
export const RANGE_KEY = 'desk-levers-range';
// [the page, its path, its label, the width held for its count where it has one, so a count read later moves no tab].
const TABS = [['overview', '/levers', 'Overview'], ['levers', '/levers/levers', 'Levers', '2ch'], ['trends', '/levers/trends', 'Trends'], ['changes', '/levers/changes', 'Changes', '6ch']];
const MINUTE = 60_000;

// The page GET /api/levers/<page> names for a Desk path: /levers, /levers/levers, /levers/trends[/<repo>],
// /levers/changes[/<n>] or /levers/<lever>.
export function leversPage(path) {
  const [first = '', second = ''] = path.replace(/^\/levers\/?/, '').split('/').map(decoded);
  if (!first) return 'overview';
  if (first === 'levers') return first;
  if (first === 'trends') return second ? `trends-${second}` : first;
  if (first === 'changes') return /^[1-9]\d*$/.test(second) && second !== '1' ? `changes-${second}` : 'changes';
  return `lever-${first}`;
}

// Where a link in a page's body goes: a page of these as its Desk path and the anchor in it, or a web
// page to open in the browser. -> { to, hash } | { external } | null
export function linkTo(href) {
  if (/^https?:\/\//.test(href)) return { external: href };
  const [file, hash = ''] = href.split('#');
  const to = file === 'index.html' ? '/levers' : file === 'levers.html' ? '/levers/levers' : file === 'trends.html' ? '/levers/trends'
    : /^trends-(.+)\.html$/.test(file) ? `/levers/trends/${encodeURIComponent(file.slice(7, -5))}` : file === 'changes.html' ? '/levers/changes' : /^changes-(\d+)\.html$/.test(file) ? `/levers/changes/${file.slice(8, -5)}`
      : /^lever-(.+)\.html$/.test(file) ? `/levers/${encodeURIComponent(file.slice(6, -5))}` : null;
  return to ? { to, hash: decoded(hash) } : null;
}

function Skeleton({ why }) {
  return (
    <div className="pb" aria-busy="true" data-skeleton="">
      {why && <p className="note" role="status">{why}</p>}
      <div className="verdict"><Hold className="h-5 w-36" /><Hold className="h-4 w-4/5" /><Hold className="h-4 w-3/5" /></div>
      <div className="tiles">{[0, 1, 2, 3].map((i) => <div key={i} className="card tile"><Hold className="h-3.5 w-28" /><Hold className="mt-2 h-7 w-24" /><Hold className="mt-2 h-3 w-36" /></div>)}</div>
      <div className="card chart"><Hold className="h-3.5 w-44" /><Hold className="h-52" /></div>
    </div>
  );
}

// The body's behaviour, as the static page's script gives it: every chart in the kept range, the
// Changes filters, a style the window's policy will not apply from markup, and an anchor opened.
function useBody(ref, html, hash) {
  const [range, setRange] = useState(() => (kept('localStorage', RANGE_KEY) === 'wbr' ? 'wbr' : 'days'));
  // The Changes filters belong to the body they were picked on: a new body starts with none. Held with
  // that body rather than reset by an effect, so a pick made before the effect runs isn't undone by it.
  const [picked, setPicked] = useState({ html: null, kind: '', ba: false, repo: '' });
  const pick = picked.html === html ? picked : { html, kind: '', ba: false, repo: '' };
  const setPick = (f) => setPicked((x) => ({ ...f(x.html === html ? x : { kind: '', ba: false, repo: '' }), html }));
  // Before the body is painted: a view hidden or a bar sized a frame later moves everything under it.
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    // The page's markup carries a bar's width as a style attribute, which the CSP refuses from markup.
    for (const el of root.querySelectorAll('[style]')) el.style.cssText = el.getAttribute('style');
    for (const el of root.querySelectorAll('[data-range-view]')) el.hidden = el.getAttribute('data-range-view') !== range;
    for (const b of root.querySelectorAll('[data-range]')) b.setAttribute('aria-checked', String(b.getAttribute('data-range') === range));
    for (const b of root.querySelectorAll('[data-pick-kind]')) b.setAttribute('aria-pressed', String(b.getAttribute('data-pick-kind') === pick.kind));
    const only = root.querySelector('[data-only-ba]');
    if (only) only.checked = pick.ba;
    const repo = root.querySelector('[data-pick-repo]');
    if (repo) repo.value = pick.repo;
    const ces = [...root.querySelectorAll('.ce')];
    // A change to every repo names none, and every repo's filter keeps it.
    const outOfRepo = (el) => { const rs = (el.getAttribute('data-repos') ?? '').split(' ').filter(Boolean); return !!pick.repo && rs.length > 0 && !rs.includes(pick.repo); };
    for (const el of ces) el.hidden = !!((pick.kind && el.getAttribute('data-kind') !== pick.kind) || (pick.ba && !el.hasAttribute('data-ba')) || outOfRepo(el));
    const none = root.querySelector('.ch-none');
    if (none) none.hidden = ces.some((el) => !el.hidden);
  }, [ref, html, range, pick.kind, pick.ba, pick.repo]);
  useEffect(() => {
    const el = hash && ref.current?.querySelector(`[id="${CSS.escape(hash)}"]`);
    if (!el) return;
    for (let p = el; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true;
    el.scrollIntoView?.({ block: 'start' });
  }, [ref, html, hash]);
  const chooseRange = (want) => { setRange(want); keep('localStorage', RANGE_KEY, want); };
  return { chooseRange, setPick };
}

const WARN = <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /><path d="M12 9v4M12 17h.01" /></svg>;
const CRIT = <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 8v4M12 16h.01" /></svg>;

// The one banner under the tabs: a rebuild running, a rebuild that failed (the server's sentence for a
// failure the build records, else Desk's own run's), else the static page's banner (levers-page.mjs
// bannerHtml, as `banner_kind` names it) in the window's words: out of date or late, with Rebuild.
// `p` is the page as read, `rebuild` this window's run of levers-view build: { busy } or { failed, out }.
function Banner({ p, rebuild, run }) {
  if (rebuild?.busy) return <div role="status" aria-busy="true" className="banner warn" data-banner="rebuilding">{WARN}<span>Rebuilding Levers…</span></div>;
  const again = <span className="ba"><WriteButton variant="outline" onClick={run}>Try again</WriteButton></span>;
  if (p.failed) return <div role="alert" className="banner warn" data-banner="failed">{WARN}<span>{p.failed}</span>{again}</div>;
  if (rebuild?.failed) {
    return (
      <div role="alert" className="banner warn" data-banner="failed">
        {WARN}<span>Couldn’t rebuild Levers. Showing the last good build, from {p.built}.</span>{again}
        {rebuild.out && <pre className="m-0 w-full font-mono text-[12.5px] break-words whitespace-pre-wrap">{rebuild.out}</pre>}
      </div>
    );
  }
  if (p.banner_kind === 'old') {
    return (
      <div role="alert" className="banner crit" data-banner="old">
        {CRIT}<span>{`Built ${p.age.words}, so these numbers are out of date. Nothing has rebuilt Levers since ${p.built}.`}</span>
        <span className="ba"><WriteButton variant="primary" onClick={run}>Rebuild</WriteButton></span>
      </div>
    );
  }
  if (p.banner_kind === 'stale') {
    return (
      <div role="status" className="banner warn" data-banner="stale">
        {WARN}<span>{`Built ${p.age.words}. The supervisor may have stopped, so these numbers may be behind.`}</span>
        <span className="ba"><WriteButton variant="outline" onClick={run}>Rebuild</WriteButton></span>
      </div>
    );
  }
  return null;
}

function copyCommand(b) {
  const all = b.closest('.lv')?.querySelectorAll('[data-copy]') ?? [];
  const copied = () => { for (const x of all) { x.textContent = x === b ? 'Copied' : 'Copy'; x.setAttribute('aria-label', x === b ? 'Copied' : x.getAttribute('data-label')); } };
  // Where the clipboard refuses, the command is selected to copy by hand, as on the static page.
  const select = () => {
    const code = b.parentNode?.querySelector('code');
    if (!code) return;
    const r = document.createRange();
    r.selectNodeContents(code);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(b.getAttribute('data-copy')).then(copied, select);
  else select();
}

// A lever's badges as words, for the tooltip where a narrow window cuts them.
const badgeWords = (html) => [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('.badge')].map((b) => b.textContent).join(', ');

// The changes undone from Changes since a build, kept for the window's life (see Levers).
const GONE = { built: undefined, keys: new Set() };

const UNDO_BUTTON ='mt-2 inline-flex h-7 shrink-0 items-center rounded-md border border-border bg-background px-2.5 text-[13px] font-medium text-foreground';

export function Levers({ path, go, snapshot, get = (u, o) => fetch(u, o) }) {
  const page = leversPage(path);
  const [minute, setMinute] = useState(0);
  useEffect(() => { const t = setInterval(() => setMinute((n) => n + 1), MINUTE); return () => clearInterval(t); }, []);
  // This window's run of levers-view build, and its count, which reads the page again once one ends.
  const [rebuild, setRebuild] = useState(null);
  // An undo pressed on Changes: { command, phase: 'busy' } then resultOf's { command, phase, out, message }.
  const [undone, setUndone] = useState(null);
  // The changes undone since the build shown, by repo and lever: their Undo is gone until the next build,
  // on every page and after leaving Levers, as a second levers undo would reverse the first.
  const built = snapshot?.levers?.built?.as_of ?? null;
  if (GONE.built !== built) { GONE.built = built; GONE.keys = new Set(); }
  // Read again on each new build (the stream's home event moves its time) and every minute.
  const read = useRead(get, `/api/levers/${encodeURIComponent(page)}`, `${snapshot?.levers?.built?.as_of} ${minute} ${rebuild?.n ?? 0}`, "desk can't read the Levers pages.");
  const p = read?.body ?? null;
  const ref = useRef(null);
  const [hash, setHash] = useState('');
  const { chooseRange, setPick } = useBody(ref, p?.body, hash);
  // Each change levers undo reverses gets its Undo, but one undone on this body.
  const undoKey = (ce) => `${ce.getAttribute('data-undo-repo')}\t${ce.getAttribute('data-undo-lever')}`;
  useLayoutEffect(() => {
    for (const el of ref.current?.querySelectorAll('.ce[data-undo-repo] .cd') ?? []) {
      if (el.querySelector('[data-undo]') || GONE.keys.has(undoKey(el.closest('.ce')))) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = UNDO_BUTTON;
      b.setAttribute('data-undo', '');
      b.textContent = 'Undo this change';
      el.append(b);
    }
  }, [p?.body]);

  const post = (url, body) => get(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  // Either way the page is read again: a build that kept the last good one records why, which it then says.
  const runRebuild = async () => {
    if (rebuild?.busy) return;
    setRebuild((x) => ({ n: x?.n ?? 0, busy: true }));
    let res;
    try { res = await resultOf(await post('/api/levers/rebuild', {})); } catch { res = { phase: 'failed', message: "Desk couldn't reach its server, so nothing ran." }; }
    setRebuild((x) => (res.phase === 'done' ? { n: (x?.n ?? 0) + 1 } : { n: (x?.n ?? 0) + 1, failed: true, out: res.message }));
  };
  const undo = async (ce) => {
    const repo = ce.getAttribute('data-undo-repo');
    const lever = ce.getAttribute('data-undo-lever');
    const command = undoCommand(repo, lever);
    setUndone({ command, phase: 'busy' });
    const res = await runLever(get, snapshot, repo, { op: 'undo', lever });
    if (res.phase === 'done') {
      GONE.keys.add(undoKey(ce));
      for (const b of ref.current?.querySelectorAll('.ce[data-undo-repo] [data-undo]') ?? []) if (undoKey(b.closest('.ce')) === undoKey(ce)) b.remove();
    }
    setUndone({ command, ...res });
  };

  // Clicks in the body: a link between the pages opens in the window, a range or filter button sets it,
  // and Copy copies its command.
  const onClick = (e) => {
    const a = e.target.closest('a[href]');
    if (a) {
      const l = linkTo(a.getAttribute('href'));
      if (!l) return;
      e.preventDefault();
      if (l.external) { window.desk?.openExternal?.(l.external); return; }
      setHash(l.hash);
      if (l.to !== path) go(l.to);
      return;
    }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-undo')) {
      const ce = b.closest('[data-undo-repo]');
      if (ce && undone?.phase !== 'busy') undo(ce);
    } else if (b.hasAttribute('data-range')) chooseRange(b.getAttribute('data-range'));
    else if (b.hasAttribute('data-pick-kind')) setPick((x) => ({ ...x, kind: b.getAttribute('data-pick-kind') }));
    else if (b.hasAttribute('data-copy')) copyCommand(b);
  };
  // The filters' own change events, heard natively: React's onChange doesn't report a change from a
  // select or checkbox in markup it didn't create.
  useEffect(() => {
    const root = ref.current;
    if (!root) return undefined;
    const onChange = (e) => {
      if (e.target.matches('[data-only-ba]')) setPick((x) => ({ ...x, ba: e.target.checked }));
      else if (e.target.matches('[data-pick-repo]')) setPick((x) => ({ ...x, repo: e.target.value }));
    };
    root.addEventListener('change', onChange);
    return () => root.removeEventListener('change', onChange);
  });

  const tab = p?.tab ?? (page.startsWith('lever-') ? 'levers' : page.startsWith('changes') ? 'changes' : page.startsWith('trends') ? 'trends' : page);
  const count = p?.counts ?? {};
  // Only a build not yet written is a first build in progress; a page desk doesn't have, or a slice it
  // can't read, says so and is not busy.
  const unbuilt = read?.error && !p && read.code === 'unbuilt';
  const failed = read?.error && !p && !unbuilt;
  return (
    <main className="lv flex h-full min-h-0 flex-col overflow-auto" aria-label="Levers" data-age={p?.age.state}>
      <header className="ph">
        {p?.crumb ? (
          <div className="crumb">
            <a href="/levers/levers" onClick={(e) => { e.preventDefault(); go('/levers/levers'); }}>Levers</a><span aria-hidden="true">›</span><h1>{p.crumb.name}</h1>
            <span className="bs" title={badgeWords(p.crumb.badges)} dangerouslySetInnerHTML={{ __html: p.crumb.badges }} />
          </div>
        ) : <><h1>Levers</h1>{p?.sub && <span className="sub" title={p.sub}>{p.sub}</span>}</>}
        {/* One stamp: the page's build age, or in its place the read's own state (unanswered, Asking). */}
        <div className="end"><ResourceStamp url={`/api/levers/${encodeURIComponent(page)}`} aged={false}>
          {/* As wide as its longest, "Built Tue 29 Dec, 08:07 · 30 hours ago", so a newer age doesn't move it. */}
          {p ? <span className={`stamp inline-block${p.stamp_class}`} style={{ minWidth: '15rem' }} data-stamp="">{`Built ${p.built} · ${p.age.words}`}</span> : unbuilt && <span className="stamp">Building for the first time…</span>}
        </ResourceStamp></div>
      </header>
      <nav className="utabs" aria-label="Levers pages">
        {TABS.map(([k, to, label, wide]) => (
          <a key={k} href={to} data-place={to} className={k === tab ? 'on' : undefined} aria-current={k === tab ? 'page' : undefined} onClick={(e) => { e.preventDefault(); go(to); }}>
            {label}{wide && <span className="c" style={{ minWidth: wide }}>{count[k] && ` ${count[k]}`}</span>}
          </a>
        ))}
      </nav>
      {p && <Banner p={p} rebuild={rebuild} run={runRebuild} />}
      {p?.kept && <div role="status" className="inote warn-note mx-6 mt-4"><span>{p.kept.reason}</span></div>}
      {undone && <div className="mx-6 mt-4" data-undone={undone.phase}>
        {undone.phase === 'busy' ? <p role="status" className="text-[13px] font-semibold">Running {undone.command}…</p> : <UndoOut undo={undone} />}
      </div>}
      {!read && <Skeleton />}
      {unbuilt && <Skeleton why={read.error} />}
      {failed && (
        <div className="pb" data-problem={read.code ?? ''}>
          {/* A page desk doesn't have reads no differently again, so only an unread one offers Try again. */}
          <Unanswered error={read.error} retry={read.code === 'not_found' ? undefined : () => readAgain(read.url)} />
          {read.code === 'not_found' && (tab === 'changes'
            ? <a href="/levers/changes" onClick={(e) => { e.preventDefault(); go('/levers/changes'); }}>See the latest changes</a>
            : tab === 'trends' ? <a href="/levers/trends" onClick={(e) => { e.preventDefault(); go('/levers/trends'); }}>See every repo’s trends</a>
            : <a href="/levers/levers" onClick={(e) => { e.preventDefault(); go('/levers/levers'); }}>See every lever</a>)}
        </div>
      )}
      {/* The body is the static page's own markup, every value escaped where it is drawn. */}
      {p &&<div ref={ref} className="pb" data-body="" onClick={onClick} dangerouslySetInnerHTML={{ __html: p.body }} />}
    </main>
  );
}
