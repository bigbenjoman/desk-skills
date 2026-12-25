// The 41 boards of the approved Dispatch reference (approved-v3), each with the Desk screen and the state that answers
// it, and the reference's own renders. The reference stays off GitHub, since this repo is public: only its shape and
// the hash of its manifest are here. compare_approved_boards.mjs compares the two; test_approved_boards.mjs checks
// every board's labels, names and keyboard focus.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pngSize } from '../desk/bin/stitch-boards.mjs';
import { HANG, LEVERS_BUILT, NOW, RESET, SESSION } from './approved-data.mjs';

const MIN = 60_000;
export const THEMES = ['light', 'dark'];
// Each size the boards were drawn at, by its width.
export const SIZES = [{ width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 900, height: 800 }];

const press = (name) => (page) => page.getByRole('button', { name, exact: true }).click();
const wrong = (id, more) => ({ wrong: { [id]: more } });
const at = (ms) => new Date(ms).toISOString();

// { id, at, shows, state?, act? }: the reference's name for the board, the Desk path it opens, words that are on the
// screen only once it is drawn in that state, what the server answers differently (approved-data.mjs `answer`), and
// what a person does to reach the state. `state.now` is the window's clock, NOW unless given.
export const BOARDS = [
  { id: 'baseline', at: '/usage/subscriptions', shows: 'login-c@acme.example', state: { seven: true } },
  { id: 'catalogue', at: '/models', shows: 'Pro 5 at Medium' },
  { id: 'mine', at: '/models', shows: 'Pro 5 at Medium', act: (page) => page.getByLabel('Which models').selectOption('mine') },
  { id: 'detail', at: '/models', shows: 'Provider routes', act: press('Pro 5 · Medium, route details') },
  { id: 'compare', at: '/models', shows: 'Pareto', act: async (page) => {
    for (const name of ['Pro 5', 'Astra 6', 'Sol 6']) await page.getByLabel(`Compare ${name}`, { exact: true }).check();
    await press('Compare (3)')(page);
  } },
  { id: 'routing', at: '/models/routing', shows: 'is disputed', state: { pass: 'disputed' } },
  { id: 'incident', at: '/models/routing', shows: '0 workers · 14 ready', state: { ready: [8, 6], running: 0 } },
  { id: 'corrected', at: '/models/routing', shows: 'is disputed', state: { pass: 'disputed', running: 0 } },
  { id: 'idle', at: '/models/routing', shows: 'missed wake', state: { pass: 'missed', ready: [8, 6], running: 0, now: RESET + 12 * MIN } },
  { id: 'empty', at: '/models/routing', shows: 'legitimate idle', state: { pass: 'empty', ready: [0, 0], running: 0 } },
  { id: 'performance', at: '/models/performance', shows: 'Unique acceptances / attempts' },
  { id: 'small', at: '/models/performance', shows: '3 attempts', state: { attempts: 3 } },
  { id: 'usage', at: '/usage/subscriptions', shows: 'plus@acme.example' },
  { id: 'sources', at: '/models/sources', shows: 'Source registry' },
  { id: 'repos', at: '/repos', shows: '14 ready across 2 queues' },
  { id: 'repos-desk', at: '/repos/acme__alpha', shows: 'AL-16' },
  { id: 'repos-studia', at: '/repos/acme__beta', shows: 'BE-5' },
  { id: 'ticket', at: '/t/alpha/AL-1', shows: 'Reconcile the weekly usage window' },
  { id: 'workers', at: '/workers', shows: 'BE-2' },
  { id: 'workers-1', at: '/workers/alpha/AL-1', shows: 'The window now reads one snapshot.' },
  { id: 'inbox', at: '/inbox', shows: 'BE-5' },
  { id: 'conversations', at: `/conversations/${SESSION}`, shows: 'Ticket threads' },
  { id: 'levers', at: '/levers', shows: 'Cost per ticket', state: { now: LEVERS_BUILT + 3 * MIN } },
  { id: 'health', at: '/health', shows: 'The weekly allowance is spent' },
  { id: 'decisions', at: '/decisions', shows: 'Question 1' },
  { id: 'settings', at: '/settings', shows: 'Theme' },
  { id: 'usage-usage', at: '/usage', shows: 'Tokens by day' },
  { id: 'usage-bills', at: '/usage/bills', shows: 'Charged $40.00' },
  // The feed's 13 states, over the catalogue.
  { id: 'loading', at: '/models', shows: 'Loading model scores…', state: { models: HANG } },
  { id: 'none', at: '/models', shows: '0 models', act: (page) => page.getByLabel('Find a model').fill('nothing like it') },
  { id: 'missing', at: '/models', shows: 'No coding scores yet', state: { models: 'absent' } },
  { id: 'offline', at: '/models', shows: 'the provider is offline', state: wrong('codex', { status: 'offline', code: 'timeout' }) },
  { id: 'limit', at: '/models', shows: 'limiting requests (429)', state: wrong('gateway', { status: 'limited', retry_at: at(NOW + 16 * MIN) }) },
  { id: 'stale', at: '/models', shows: 'the reading expired', state: wrong('quota:claude', { status: 'stale', until: at(NOW - 18 * MIN) }) },
  { id: 'auth', at: '/models', shows: 'refused Desk’s sign-in', state: wrong('claude', { status: 'refused', code: 'auth' }) },
  { id: 'kept', at: '/models', shows: 'Showing the last good copy', act: async (page, server) => { await page.getByText('Pro 5 at Medium').waitFor(); await server.quiet(); server.fail('/api/models'); await press('Refresh')(page); } },
  { id: 'unread', at: '/models', shows: 'no reading', state: wrong('quota:claude', { status: 'unread', short: 1, good_at: null, until: null }) },
  { id: 'price', at: '/models', shows: 'Price changed: Astra 6', state: { change: { 'Astra 6': { route: { price_changed_at: at(NOW - 60 * MIN) } } } } },
  { id: 'retired', at: '/models', shows: 'Retired: Sol 6', state: { change: { 'Sol 6': { model: { lifecycle: 'retired' } } } } },
  { id: 'failed', at: '/models', shows: 'the feed’s format changed', state: wrong('claude', { status: 'failed', code: 'invalid_schema' }) },
  { id: 'success', at: '/models', shows: 'Refresh complete.', act: press('Refresh') },
];
export const caseName = ({ board, width, theme }) => `${board} · ${width} · ${theme}`;
// All 246: every board at every size in both themes.
export const CASES = BOARDS.flatMap((b) => SIZES.flatMap(({ width }) => THEMES.map((theme) => ({ board: b.id, width, theme }))));

// ---- the reference -------------------------------------------------------------------------------------
// The SHA-256 of approved-v3's SHA256SUMS, which holds the hash of each of its files: one byte changed in a render,
// or a manifest rewritten to match it, is refused.
export const APPROVED = '9d80926018580005f5b98fc4c401a2b561c7f8c5b3918c0a26a2cb1c1d55523a';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const refuse = (why) => { throw Object.assign(new Error(why), { code: 'reference' }); };

// approved-v3's renders under `dir`, checked against its manifest: Map of "<board>-<width>-<theme>" to its path. They
// are in renders-v3/ there, and beside the manifest in a worker's fixtures folder.
export function openReference(dir, { manifest = APPROVED } = {}) {
  const sums = join(dir, 'SHA256SUMS');
  if (!existsSync(sums)) refuse(`no approved reference in ${dir}: it has no SHA256SUMS`);
  const text = readFileSync(sums);
  if (sha(text) !== manifest) refuse(`its SHA256SUMS is not the approved one (its hash is ${sha(text)})`);
  const want = new Map(String(text).split('\n').filter(Boolean).map((l) => [l.slice(66), l.slice(0, 64)]));
  return new Map(CASES.map(({ board, width, theme }) => {
    const name = `${board}-${width}-${theme}`, listed = `renders-v3/${name}.png`;
    const path = [join(dir, listed), join(dir, `${name}.png`)].find(existsSync);
    if (!path) refuse(`${name}.png is missing`);
    if (sha(readFileSync(path)) !== want.get(listed)) refuse(`${name}.png is not the approved render`);
    return [name, path];
  }));
}

// The catalogue's own reference is catalogue-v4: three views at two widths in both themes, and three states. Each has
// the state that answers it here. A render says which it is by its name and its width.
export const V4 = [
  { id: 'loading', named: /load/i, once: true, board: { at: '/models', shows: 'Loading model scores…', state: { models: HANG } } },
  { id: 'no-scores', named: /no[-_ ]?scores?/i, once: true, board: { at: '/models', shows: 'No coding scores yet', state: { models: 'absent' } } },
  { id: 'out-of-date', named: /stale|out[-_ ]?of[-_ ]?date|old/i, once: true, board: { at: '/models', shows: 'These scores are 9 days old.', state: { days: 9 } } },
  { id: 'efforts', named: /effort|ladder/i, board: { at: '/models/efforts', shows: 'Not measured' } },
  { id: 'local', named: /local|agents/i, board: { at: '/models/local', shows: 'Passes' } },
  { id: 'ranked', named: /ranked|main|catalogue/i, board: { at: '/models', shows: 'Pro 5 at Medium' } },
];
const V4_WIDTHS = [1280, 900];
// Its 15 renders in `dir`: [{ view, width, theme, path }]. Anything but exactly those is refused, naming what differs.
export function openCatalogue(dir) {
  const from = existsSync(join(dir, 'renders')) ? join(dir, 'renders') : dir;
  if (!existsSync(from)) refuse(`no catalogue-v4 reference in ${dir}`);
  const found = readdirSync(from).filter((f) => f.endsWith('.png')).sort().map((file) => {
    const path = join(from, file), px = pngSize(readFileSync(path), file).width;
    const view = V4.find((v) => v.named.test(file)), width = V4_WIDTHS.find((w) => px === w || px === 2 * w);
    if (!view || !width) refuse(`${file} (${px} px wide) is none of catalogue-v4's renders`);
    return { view: view.id, width, theme: /dark/i.test(file) ? 'dark' : 'light', path };
  });
  const have = (view, width, theme) => found.filter((f) => f.view === view && (!width || (f.width === width && f.theme === theme))).length;
  const want = V4.flatMap((v) => (v.once ? [[v.id]] : V4_WIDTHS.flatMap((w) => THEMES.map((t) => [v.id, w, t]))));
  const off = want.filter((w) => have(...w) !== 1).map((w) => `${w.join(' ')}: ${have(...w)}`);
  if (off.length) refuse(`catalogue-v4 has one render of each view, but found ${off.join(', ')}`);
  return found;
}
