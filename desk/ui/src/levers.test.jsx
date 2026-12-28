// The Levers screen over a real Levers build: tests/levers-fixture.mjs, run in Node, writes the slices,
// the static pages rendered from the same view, and desk-ui's own answer (desk/bin/desk-ui-levers.mjs) to
// each GET /api/levers/<page>, so the screen and the static page are compared on the same fixture.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { HistoryScreen } from './history.jsx';
import { Levers, leversPage, linkTo, RANGE_KEY } from './levers.jsx';
import { MergeAndParking } from './repos.jsx';
import { client } from './resources.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const NOW = Date.parse('2026-12-29T08:07:00.000Z'); // the fixture's build
const ROOT = `${process.cwd()}/../..`; // the checkout, from desk/ui
let OUT;

beforeAll(() => {
  OUT = mkdtempSync(join(tmpdir(), 'levers-ui-'));
  execFileSync(process.execPath, [`${ROOT}/tests/levers-fixture.mjs`, OUT], { env: { ...process.env, HOME: join(OUT, 'home') }, stdio: 'pipe' });
}, 60_000);

afterEach(() => { cleanup(); localStorage.clear(); });

// desk-ui's answer to GET /api/levers/<page>, `suffix` '@old' for 30 hours after the build.
const answer = (page, suffix = '') => { try { return JSON.parse(readFileSync(join(OUT, 'api', `${page}${suffix}.json`), 'utf8')); } catch { return { status: 404, json: { error: { message: 'No such Levers page.' } } }; } };
// The server's answer to each read, by URL.
const server = (over = {}, suffix = '') => vi.fn(async (url) => {
  if (over[url]) return over[url]();
  const m = /^\/api\/levers\/([^?]+)$/.exec(url);
  if (!m) return json({ error: { message: 'No such route.' } }, 404);
  const r = answer(decodeURIComponent(m[1]), suffix);
  return json(r.json, r.status);
});
const open = async (path, get = server(), go = vi.fn()) => {
  const r = render(<Levers path={path} go={go} snapshot={{ levers: { built: { as_of: new Date(NOW).toISOString() } } }} get={get} />);
  await waitFor(() => expect(document.querySelector('[data-body], [data-skeleton]')).toBeTruthy());
  await act(async () => {}); // the body's effects, as a person sees it
  return { go, get, ...r };
};
const body = () => document.querySelector('[data-body]');
const staticMain = (file) => readFileSync(join(OUT, 'pages', file), 'utf8').split('<main id="page-body" class="pb">\n')[1].split('\n</main>')[0];
const text = (html) => { const d = document.createElement('div'); d.innerHTML = html; return d.textContent.replace(/\s+/g, ' ').trim(); };
// Markup as the DOM holds it, so the page's file and the screen's body compare alike: parsed and written
// back (`hidden` as `hidden=""`, `&#39;` as `'`), without the hidden and style attributes the screen
// sets as the static page's script does, and without the Undo buttons the window adds to a change the page
// marks data-undo-repo (the Undo tests below cover those).
const markup = (html) => {
  const d = document.createElement('div');
  d.innerHTML = html;
  for (const el of d.querySelectorAll('[hidden], [style]')) { el.removeAttribute('hidden'); el.removeAttribute('style'); }
  for (const b of d.querySelectorAll('button[data-undo]')) b.remove();
  return d.innerHTML;
};

describe('Levers', () => {
  it('AC1 /levers opens the Overview with the Overview, Levers, Trends and Changes tabs', async () => {
    await open('/levers');
    const tabs = [...document.querySelectorAll('.utabs a')].map((a) => a.textContent);
    expect(tabs).toEqual(['Overview', `Levers ${answer('overview').json.levers}`, 'Trends', 'Changes 7 days']);
    expect(document.querySelector('.utabs a[aria-current="page"]').textContent).toBe('Overview');
    expect(document.querySelector('[data-stamp]').textContent).toBe('Built 08:07 · 3 min ago');
  });

  it('AC2 AC10 AC16 the Overview draws what the static Overview draws, number for number and word for word', async () => {
    await open('/levers');
    expect(markup(body().innerHTML)).toBe(markup(staticMain('index.html')));
    expect(text(body().innerHTML)).toBe(text(staticMain('index.html')));
    const tiles = [...body().querySelectorAll('.tile .lb')].map((x) => x.textContent);
    expect(tiles).toEqual(['Cost per ticket', 'Tokens per ticket', 'Time per ticket', 'Fix tries per ticket']);
    expect(body().querySelectorAll('.chart [data-range-view="days"] .mkg').length).toBeLessThanOrEqual(5);
    expect(body().querySelector('details.fold .t').textContent).toBe('How desk decides');
    expect(body().querySelector('details.fold').open).toBe(false);
  });

  it('AC4 AC5 AC6 AC7 every other page is the static page’s own body', async () => {
    for (const [path, file] of [['/levers/levers', 'levers.html'], ['/levers/preflight', 'lever-preflight.html'], ['/levers/trends', 'trends.html'], ['/levers/changes', 'changes.html']]) {
      await open(path);
      expect(markup(body().innerHTML)).toBe(markup(staticMain(file)));
      cleanup();
    }
  });

  it('AC5 a lever’s page carries its name and status in the crumb, under the Levers tab', async () => {
    await open('/levers/preflight');
    expect(document.querySelector('.crumb h1').textContent).toBe('preflight');
    expect(document.querySelector('.crumb .badge').textContent).toMatch(/^Kept/);
    expect(document.querySelector('.utabs a[aria-current="page"]').textContent).toMatch(/^Levers/);
  });

  it('DS-1883 AC1 a lever that is off shows its mode in each repo when it opens, apart from what was measured, and changes nothing', async () => {
    const { get } = await open('/levers/effort');
    const sections = [...body().querySelectorAll('h2')].map((h) => h.textContent);
    expect(sections.indexOf('Mode')).toBeGreaterThan(-1);
    expect(sections.indexOf('Mode')).toBeLessThan(sections.indexOf('Measured results'));
    const modes = [...within(body()).getByRole('region', { name: 'Mode' }).querySelectorAll('tr[data-mode]')];
    expect(modes.map((r) => r.getAttribute('data-mode')).sort()).toEqual(['ai-agents', 'desk-skills', 'studia-web']);
    for (const r of modes) {
      expect(r.querySelector('.badge').textContent).toBe('Off · eligible, not drawing');
      expect(r.lastElementChild.textContent).toBe('Its levers row does not name trial:effort.');
    }
    expect(within(body()).getByRole('region', { name: 'Measured results' }).textContent).toContain('Nothing measured yet.');
    expect(get.mock.calls.filter(([, o]) => o?.method && o.method !== 'GET')).toEqual([]);
  });

  it('DS-1883 a tested lever keeps its figures out of its mode', async () => {
    await open('/levers/preflight');
    const mode = within(body()).getByRole('region', { name: 'Mode' });
    expect(mode.querySelector('[data-mode="desk-skills"] .badge').textContent).toBe('Kept · fingerprint');
    expect(mode.textContent).not.toMatch(/\$/);
    expect(within(body()).getByRole('region', { name: 'Measured results' }).textContent).toMatch(/Cost per ticket\$16\.80 on/);
  });

  it('AC14 one range drives every chart, and the choice is kept for the next visit', async () => {
    await open('/levers/trends');
    const shown = () => [...body().querySelectorAll('[data-range-view]')].filter((v) => !v.hidden).map((v) => v.getAttribute('data-range-view'));
    expect(new Set(shown())).toEqual(new Set(['days']));
    fireEvent.click(body().querySelector('[data-range="wbr"]'));
    expect(new Set(shown())).toEqual(new Set(['wbr']));
    expect(body().querySelector('[data-range="wbr"]').getAttribute('aria-checked')).toBe('true');
    expect(localStorage.getItem(RANGE_KEY)).toBe('wbr');
    cleanup();
    await open('/levers');
    expect(new Set(shown())).toEqual(new Set(['wbr']));
  });

  it('DS-2033 AC2 the repo control opens one repo’s trends in the window, under the Trends tab', async () => {
    const { go } = await open('/levers/trends');
    const control = within(body()).getByRole('navigation', { name: 'Repo' });
    expect([...control.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['All repos', 'ai-agents', 'studia-web', 'desk-skills']);
    expect(control.querySelector('[aria-current="page"]').textContent).toBe('All repos');
    fireEvent.click(within(control).getByText('ai-agents'));
    expect(go).toHaveBeenCalledWith('/levers/trends/ai-agents');
    cleanup();
    await open('/levers/trends/ai-agents');
    expect(markup(body().innerHTML)).toBe(markup(staticMain('trends-ai-agents.html')));
    expect(document.querySelector('.utabs a[aria-current="page"]').textContent).toBe('Trends');
    expect(within(body()).getByRole('navigation', { name: 'Repo' }).querySelector('[aria-current="page"]').textContent).toBe('ai-agents');
    expect(within(body()).getByRole('region', { name: 'Cost per ticket' }).textContent).toContain('Leaves out 1 of 9 tickets: 1 whose cost desk couldn’t read in full.');
  });

  it('AC15 weeks and months before desk’s data starts are labelled, never drawn as 0', async () => {
    await open('/levers/trends');
    expect(body().querySelector('[data-range-view="wbr"] .tnote')?.textContent).toMatch(/^no data before/);
  });

  it('AC7 the kind filter shows only that kind of change', async () => {
    await open('/levers/changes');
    const visible = () => [...body().querySelectorAll('.ce')].filter((x) => !x.hidden).map((x) => x.getAttribute('data-kind'));
    expect(new Set(visible()).size).toBeGreaterThan(1);
    fireEvent.click(body().querySelector('[data-pick-kind="pr"]'));
    expect(new Set(visible())).toEqual(new Set(['pr']));
  });

  it('AC7 the repo filter shows only that repo’s changes, as on board 6', async () => {
    await open('/levers/changes');
    const pickRepo = body().querySelector('select[data-pick-repo]');
    expect([...pickRepo.options].map((o) => o.textContent)).toEqual(['All repos', 'ai-agents', 'desk-skills']);
    const visible = () => [...body().querySelectorAll('.ce')].filter((x) => !x.hidden);
    const all = visible().length;
    fireEvent.change(pickRepo, { target: { value: 'ai-agents' } });
    expect(visible().length).toBeGreaterThan(0);
    expect(visible().length).toBeLessThan(all);
    // A change to every repo names none and stays; every other one is ai-agents'.
    expect(visible().every((x) => ['', 'ai-agents'].includes(x.getAttribute('data-repos')))).toBe(true);
    fireEvent.click(body().querySelector('[data-pick-kind="pr"]'));
    expect(visible().length).toBe(0);
    expect(body().querySelector('.ch-none').hidden).toBe(false);
    fireEvent.change(pickRepo, { target: { value: '' } });
    expect(visible().length).toBeGreaterThan(0);
  });

  it('AC8 (D) missing number: the tile shows “—” and why, never 0, as the static Overview does', async () => {
    await open('/levers', server({ '/api/levers/overview': () => json(answer('overview', '@missing').json) }));
    expect(markup(body().innerHTML)).toBe(markup(staticMain('index@missing.html')));
    const tile = [...body().querySelectorAll('.tile')].find((t) => t.querySelector('.lb').textContent === 'Cost per ticket');
    expect(tile.querySelector('.v').textContent).toBe('—');
    expect(tile.querySelector('.st').textContent).toBe('Not recorded');
    expect(tile.querySelector('.cmp').textContent).toMatch(/so desk shows none rather than a guess\.$/);
    expect(tile.textContent).not.toMatch(/\$0\.00|\b0\b/);
  });

  it('AC8 (F) empty: no repo enrolled says nothing is tested, naming the repos and the setting, its tiles with no number yet', async () => {
    await open('/levers', server({ '/api/levers/overview': () => json(answer('overview', '@empty').json) }));
    expect(markup(body().innerHTML)).toBe(markup(staticMain('index@empty.html')));
    const head = body().querySelector('.verdict h2').textContent;
    expect(head).toMatch(/^No lever trial is running in .+ and .+: trials start once a repo’s Phase 0 levers row \(config §3b\) names auto, at .+\.$/);
    for (const repo of ['desk-skills', 'ai-agents', 'studia-web']) expect(head).toContain(repo);
    expect(body().querySelector('.verdict p').textContent).toMatch(/^With auto, desk tests the levers the row doesn’t name on half of new tickets/);
    expect([...body().querySelectorAll('.tiles .tile .st')].map((t) => t.textContent)).toEqual(Array(4).fill('No number yet'));  });

  it('a link between the pages opens it in the window', async () => {
    const { go } = await open('/levers');
    fireEvent.click(body().querySelector('a.tile'));
    expect(go).toHaveBeenCalledWith('/levers/trends');
    expect(linkTo('lever-failure-class.html#decide-x')).toEqual({ to: '/levers/failure-class', hash: 'decide-x' });
    expect(linkTo('changes-2.html')).toEqual({ to: '/levers/changes/2', hash: '' });
    expect([leversPage('/levers'), leversPage('/levers/changes/2'), leversPage('/levers/codex')]).toEqual(['overview', 'changes-2', 'lever-codex']);
  });

  it('AC8 (E) with no build yet, the page’s shape, never a bare spinner, and why', async () => {
    const get = server({ '/api/levers/overview': () => json({ error: { code: 'unbuilt', message: 'view.json isn’t there, and desk has no earlier copy to show.' } }, 503) });
    await open('/levers', get);
    expect(document.querySelector('[data-skeleton] .tiles')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('view.json isn’t there, and desk has no earlier copy to show.');
    expect(document.querySelector('.stamp').textContent).toBe('Building for the first time…');
  });

  it('a lever desk doesn’t have, or a slice it can’t read, says so and is not a build in progress', async () => {
    for (const [path, url, code, message, link, to] of [
      ['/levers/gone', '/api/levers/lever-gone', 'not_found', 'desk has no lever named gone.', 'See every lever', '/levers/levers'],
      ['/levers/changes/9', '/api/levers/changes-9', 'not_found', 'desk has no page 9 of changes.', 'See the latest changes', '/levers/changes'],
      ['/levers', '/api/levers/overview', 'failed', 'Levers couldn’t build: The build ran out of time after 2 minutes.'],
      ['/levers/trends', '/api/levers/trends', 'unread', 'trends.json couldn’t be read (Unexpected end of JSON input), and desk has no earlier copy to show.']]) {
      const go = vi.fn();
      render(<Levers path={path} go={go} snapshot={{ levers: { built: { as_of: new Date(NOW).toISOString() } } }} get={server({ [url]: () => json({ error: { code, message } }, code === 'not_found' ? 404 : 503) })} />);
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(code === 'not_found' ? message : `${message} Try again`));
      expect(document.querySelector('[data-skeleton], [aria-busy="true"]')).toBeNull();
      expect(document.querySelector('.stamp')).toBeNull();
      const back = link ? screen.getByText(link) : null;
      expect(document.querySelectorAll('[data-problem] a').length).toBe(link ? 1 : 0);
      if (back) { fireEvent.click(back); expect(go).toHaveBeenCalledWith(to); }
      cleanup();
    }
  });

  it('AC13 a slice desk can’t read shows the last good copy and says why', async () => {
    const r = answer('trends');
    const get = server({ '/api/levers/trends': () => json({ ...r.json, kept: { reason: 'trends.json isn’t there, so this is the last copy desk read.' } }) });
    await open('/levers/trends', get);
    expect(screen.getByText('trends.json isn’t there, so this is the last copy desk read.')).toBeTruthy();
    expect(markup(body().innerHTML)).toBe(markup(staticMain('trends.html')));
  });

  it('DS-712 AC1 a build under an hour old: no banner, and the age beside the title', async () => {
    await open('/levers');
    expect(document.querySelector('[data-banner]')).toBeNull();
    expect(document.querySelector('[data-stamp]').textContent).toBe('Built 08:07 · 3 min ago');
  });

  it('DS-712 AC2 built 3 hours ago: the amber banner, with Rebuild', async () => {
    await open('/levers', server({}, '@stale'));
    const b = document.querySelector('.banner.warn[data-banner="stale"]');
    expect(b.querySelector('span').textContent).toBe('Built 3 hours ago. The supervisor may have stopped, so these numbers may be behind.');
    expect(within(b).getByRole('button', { name: 'Rebuild' })).toBeTruthy();
  });

  it('AC8 (B) DS-712 AC3 out of date: the red banner with Rebuild as the primary button, and the page greyed', async () => {
    await open('/levers', server({}, '@old'));
    const b = document.querySelector('.banner.crit[data-banner="old"]');
    expect(b.querySelector('span').textContent).toBe('Built 30 hours ago, so these numbers are out of date. Nothing has rebuilt Levers since Tue 29 Dec, 08:07.');
    expect(within(b).getByRole('button', { name: 'Rebuild' }).className).toMatch(/bg-primary/);
    expect(document.querySelector('main.lv').getAttribute('data-age')).toBe('old');
  });

  it('DS-712 AC4 Rebuild runs levers-view build, says so while it runs, then shows the new build', async () => {
    let finish;
    let rebuilt = false;
    const get = server({
      '/api/levers/rebuild': () => new Promise((r) => { finish = () => { rebuilt = true; r(json({ exit: 0, stdout: 'levers-view: wrote view.json\n', stderr: '' })); }; }),
      '/api/levers/overview': () => { const a = answer('overview', rebuilt ? '' : '@stale'); return json(a.json, a.status); },
    });
    await open('/levers', get);
    fireEvent.click(within(document.querySelector('[data-banner]')).getByRole('button', { name: 'Rebuild' }));
    await waitFor(() => expect(document.querySelector('[data-banner="rebuilding"]').textContent).toBe('Rebuilding Levers…'));
    const post = get.mock.calls.find(([u]) => u === '/api/levers/rebuild');
    expect([post[1].method, post[1].body]).toEqual(['POST', '{}']);
    await act(async () => finish());
    await waitFor(() => expect(document.querySelector('[data-banner]')).toBeNull());
    expect(document.querySelector('[data-stamp]').textContent).toBe('Built 08:07 · 3 min ago');
  });

  it('DS-712 AC5 a rebuild that couldn’t read a line keeps the last good build and says which, with Try again', async () => {
    const sentence = 'Couldn’t rebuild Levers. Line 214 of lever-evals.jsonl in studia-web can’t be read. Showing the last good build, from 05:12.';
    const get = server({ '/api/levers/overview': () => json({ ...answer('overview', '@stale').json, failed: sentence }) });
    await open('/levers', get);
    const b = document.querySelector('[data-banner="failed"]');
    expect(b.querySelector('span').textContent).toBe(sentence);
    expect(within(b).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('DS-712 a rebuild the command fails: the last good build stays, with the command’s error as written', async () => {
    const get = server({ '/api/levers/rebuild': () => json({ exit: 1, stdout: '', stderr: 'levers-view: another Levers build held the lock' }, 500) }, '@stale');
    await open('/levers', get);
    fireEvent.click(within(document.querySelector('[data-banner]')).getByRole('button', { name: 'Rebuild' }));
    await waitFor(() => expect(document.querySelector('[data-banner="failed"]')).toBeTruthy());
    expect(document.querySelector('[data-banner="failed"] span').textContent).toBe('Couldn’t rebuild Levers. Showing the last good build, from 08:07.');
    expect(document.querySelector('[data-banner="failed"] pre').textContent).toBe('levers-view: another Levers build held the lock');
  });

  it('DS-1883 AC3 after a refresh that failed, coming back to the page never reads as a new build', async () => {
    // The command fails, or it ends well and the page then can't be read again.
    for (const [exit, status] of [[1, 500], [0, 200]]) {
      let ran = false;
      const get = server({
        '/api/levers/rebuild': () => { ran = true; return json({ exit, stdout: '', stderr: exit ? 'levers-view: no room' : '' }, status); },
        '/api/levers/overview': () => { if (ran) throw new Error('down'); return json(answer('overview', '@stale').json); },
      });
      client.clear();
      const view = await open('/levers', get);
      fireEvent.click(within(document.querySelector('[data-banner]')).getByRole('button', { name: 'Rebuild' }));
      const still = async () => {
        await waitFor(() => expect(document.querySelector('.ph .end').textContent).toMatch(/did not answer/));
        expect(document.querySelector('[data-banner]').getAttribute('data-banner')).toMatch(/^(failed|stale)$/);
        expect(document.querySelector('main.lv').textContent).not.toMatch(/Rebuilding|Rebuilt|min ago/);
      };
      await still();
      view.unmount();
      await open('/levers', get);
      await still();
      cleanup();
    }
  });

  it('DS-712 AC11 a keep desk made has its undo on Changes, which runs levers undo and shows its output', async () => {
    const get = server({ '/api/repos/acme__desk-skills/levers': () => json({ exit: 0, stdout: 'levers: undone\n', stderr: '' }) });
    render(<Levers path="/levers/changes" go={vi.fn()} snapshot={{ levers: { built: { as_of: new Date(NOW).toISOString() } }, repos: [{ name: 'desk-skills', slug: 'acme__desk-skills' }] }} get={get} />);
    await waitFor(() => expect(document.querySelector('[data-undo]')).toBeTruthy());
    const ce = document.querySelector('[data-undo]').closest('[data-undo-repo]');
    expect(ce.getAttribute('data-undo-repo')).toBe('desk-skills');
    const leverName = ce.getAttribute('data-undo-lever');
    fireEvent.click(ce.querySelector('[data-undo]'));
    await waitFor(() => expect(document.querySelector('[data-undone="done"]')).toBeTruthy());
    // Undone, the change's Undo is gone until the next build: a second levers undo would reverse the first.
    expect(ce.querySelector('[data-undo]')).toBeNull();
    const call = get.mock.calls.find(([u]) => u === '/api/repos/acme__desk-skills/levers');
    expect(JSON.parse(call[1].body)).toEqual({ op: 'undo', lever: leverName });
    expect(document.querySelector('[data-undone] span').textContent).toBe(`Ran levers undo desk-skills ${leverName}`);
    expect(document.querySelector('[data-undone] pre').textContent).toBe('levers: undone');
    // Leaving Changes and coming back on the same build brings no Undo back for it.
    cleanup();
    render(<Levers path="/levers/changes" go={vi.fn()} snapshot={{ levers: { built: { as_of: new Date(NOW).toISOString() } }, repos: [{ name: 'desk-skills', slug: 'acme__desk-skills' }] }} get={get} />);
    await waitFor(() => expect(document.querySelector(`[data-undo-repo="desk-skills"][data-undo-lever="${leverName}"] .cd`)).toBeTruthy());
    await act(async () => {});
    expect(document.querySelector(`[data-undo-repo="desk-skills"][data-undo-lever="${leverName}"] [data-undo]`)).toBeNull();
  });

  it('AC11 a new build on the stream reads the page again', async () => {
    const get = server();
    const { rerender } = await open('/levers', get);
    const reads = get.mock.calls.filter(([u]) => u === '/api/levers/overview').length;
    rerender(<Levers path="/levers" go={vi.fn()} snapshot={{ levers: { built: { as_of: new Date(NOW + 60_000).toISOString() } } }} get={get} />);
    await waitFor(() => expect(get.mock.calls.filter(([u]) => u === '/api/levers/overview').length).toBe(reads + 1));
  });

  it('the static page’s styles are present, with old data at full contrast', () => {
    const src = readFileSync(`${ROOT}/desk/bin/levers-page.mjs`, 'utf8');
    const css = src.split('const CSS = `')[1].split('`;')[0];
    const mine = readFileSync(`${process.cwd()}/src/levers.css`, 'utf8');
    const own = /^(:root|@media \(prefers-color-scheme|\*|body|a\{|h1,|\[hidden\]|\[id\]|\.page\{|#age-banner|body\[)/;
    const missing = css.split('\n').filter((l) => l && !own.test(l) && l !== '}' && !l.startsWith('@media (max-width')).filter((l) => !mine.includes(l));
    expect(missing).toEqual([]);
  });

  it('DS-1851 AC2: the header keeps to one line, and what a narrow window cuts is whole in its tooltip', async () => {
    // jsdom does no layout, so the rules are read as written: the window's own, after the static page's.
    const css = readFileSync(`${process.cwd()}/src/levers.css`, 'utf8').split("/* The window's own")[1];
    for (const rule of ['.ph{flex-wrap:nowrap}', '.ph .sub{min-width:0;overflow:hidden;', '.ph .end{flex:none;']) expect(css).toContain(rule);
    await open('/levers');
    expect(document.querySelector('.ph .sub').title).toBe(answer('overview').json.sub);
    cleanup();
    await open('/levers/preflight');
    const badges = document.querySelector('.crumb .bs');
    expect(badges.title).toBe([...badges.querySelectorAll('.badge')].map((b) => b.textContent).join(', '));
    expect(badges.title).toMatch(/^Kept/);
  });

  it('old data is drawn at full contrast with the stylesheet loaded', async () => {
    const sheet = document.createElement('style');
    sheet.textContent = readFileSync(`${process.cwd()}/src/levers.css`, 'utf8');
    document.head.append(sheet);
    try {
      await open('/levers', server({}, '@old'));
      const body = document.querySelector('main.lv[data-age="old"] [data-body]');
      expect(body).toBeTruthy();
      for (const el of [document.querySelector('main.lv'), body]) expect(['', '1']).toContain(getComputedStyle(el).opacity);
      // The static page's greying rule, loaded too, is seen, so the check above can fail.
      const greyed = document.createElement('style');
      greyed.textContent = '[data-age="old"] .pb{opacity:.45}';
      document.head.append(greyed);
      expect(getComputedStyle(body).opacity).toBe('0.45');
      greyed.remove();
    } finally { sheet.remove(); }
  });
});

describe('DS-1879 AC2: back gives focus to the control left, though its figure moved while away', () => {
  // Leaves `path` with focus on what `pick` finds, comes back to the page as `change` leaves it, and gives
  // what `pick` finds then. `change` edits the parsed body, and the rest of the answer.
  const back = async (path, pick, change) => {
    const page = leversPage(path);
    const entry = { values: {} };
    const show = async (get) => {
      client.clear();
      render(<div><HistoryScreen entry={entry}><Levers path={path} go={vi.fn()} snapshot={{}} get={get} /></HistoryScreen></div>);
      await waitFor(() => expect(body()).toBeTruthy());
      await act(async () => {});
    };
    await show(server());
    const left = pick();
    const words = left.textContent;
    act(() => left.focus());
    expect(document.activeElement).toBe(left);
    cleanup();
    const json2 = structuredClone(answer(page).json);
    const doc = document.createElement('div');
    doc.innerHTML = json2.body;
    change(doc, json2);
    json2.body = doc.innerHTML;
    await show(server({ [`/api/levers/${page}`]: () => json(json2) }));
    return { words, now: pick() };
  };

  it('an Overview tile, whose three neighbours lead to the same page', async () => {
    for (const n of [0, 2]) {
      const { words, now } = await back('/levers', () => body().querySelectorAll('a.tile')[n], (doc) => {
        for (const v of doc.querySelectorAll('.tile .v')) v.textContent = '$99.99';
        // A link to the same page drawn before the tiles must not take the focus.
        doc.prepend(Object.assign(document.createElement('a'), { href: 'trends.html', textContent: 'See it by day' }));
      });
      expect(now.textContent).not.toBe(words);
      expect(document.activeElement).toBe(now);
      cleanup();
    }
  });

  it('a Last 5 changes row, though a newer change pushed it down', async () => {
    let id;
    const row = () => (id ? body().querySelector(`a.li[href$="${id}"]`) : body().querySelectorAll('a.li')[1]);
    const { words, now } = await back('/levers', () => { const a = row(); id ??= a.getAttribute('href').split('#')[1]; return a; }, (doc) => {
      const first = doc.querySelector('a.li');
      const newer = first.cloneNode(true);
      newer.setAttribute('href', 'changes.html#change-newer');
      newer.setAttribute('data-place', 'change-newer');
      first.before(newer);
      for (const ef of doc.querySelectorAll('a.li .ef')) ef.textContent = '$1.23 after · 3 of 7 days so far';
    });
    expect(now.textContent).not.toBe(words);
    expect(document.activeElement).toBe(now);
  });

  it('the Levers and Changes tabs', async () => {
    for (const [path, k, count] of [['/levers', 'levers', '88'], ['/levers', 'changes', '6 days']]) {
      const { words, now } = await back(path, () => document.querySelector(`.utabs a[href="/levers/${k}"]`), (_, r) => { r.counts = { ...r.counts, [k]: count }; });
      expect(now.textContent).not.toBe(words);
      expect(document.activeElement).toBe(now);
      cleanup();
    }
  });

  it('a kind filter on Changes', async () => {
    const { words, now } = await back('/levers/changes', () => body().querySelector('[data-pick-kind="pr"]'), (doc) => { doc.querySelector('[data-pick-kind="pr"] .c').textContent = '999'; });
    expect(now.textContent).not.toBe(words);
    expect(document.activeElement).toBe(now);
  });

  it('a change’s See link, never the same link in a newer change', async () => {
    let id;
    const link = () => {
      const ce = id ? document.getElementById(id) : [...body().querySelectorAll('details.ce')].find((el) => el.querySelector('.cd a.lnk'));
      id = ce.id;
      return ce.querySelector('.cd a.lnk');
    };
    const { now } = await back('/levers/changes', link, (doc) => {
      const newer = doc.querySelector(`[id="${id}"]`).cloneNode(true);
      newer.id = 'change-newer';
      doc.querySelector('details.ce').before(newer);
    });
    expect(document.getElementById('change-newer').querySelector('.cd a.lnk').textContent).toBe(now.textContent);
    expect(document.activeElement).toBe(now);
  });
});

describe('Repos · merge time and parking (AC9)', () => {
  it('two folds, closed on load with their headlines', async () => {
    render(<MergeAndParking snapshot={{}} get={server()} />);
    const folds = await screen.findAllByRole('group');
    expect(folds.map((f) => f.open)).toEqual([false, false]);
    expect([...document.querySelectorAll('[data-fold] [data-line]')].map((x) => x.textContent)).toEqual([
      'desk-skills: desk’s own work takes 2.3h at the median, over 66 merged PRs',
      'desk-skills this week: 20h parked over 5 tickets, 80% of it held on purpose',
    ]);
    const row = document.querySelector('[data-fold="merge"] tr[data-repo="desk-skills"]');
    expect(row.textContent).toBe('desk-skills662.3h · 5.5h8m · 11m5m · 19m');
  });
});
