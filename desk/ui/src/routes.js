// The screens the frame can open, in the sidebar's order, each with its ⌘ shortcut (screen-spec §2.3, §13).
// A screen's sidebar item, shortcut and any button that opens it are drawn only once ROUTES holds it:
// each screen's story adds its `id: Component` there. A screen is given { path, go, snapshot, get, routes }.
import { Conversations } from './conversations.jsx';
import { Inbox } from './inbox.jsx';
import { Settings } from './settings.jsx';
import { Health } from './health.jsx';
import { Levers, leversPage } from './levers.jsx';
import { Decisions } from './decisions.jsx';
import { Models } from './models.jsx';
import { TicketPage } from './ticket.jsx';
import { ReposRoute } from './repos.jsx';
import { Usage } from './usage.jsx';
import { Workers } from './workers.jsx';
import { decoded } from './words.js';

// The name a Queue id reads as: `owner__desk-skills` is desk-skills, `owner__desk-skills:DS-631` desk-skills:DS-631.
export const queueName = (id) => {
  let s = id;
  try { s = decodeURIComponent(id); } catch { /* keep it as it came */ }
  return s.includes('__') ? s.slice(s.indexOf('__') + 2) : s;
};

export const SCREENS = [
  { id: 'inbox', path: '/inbox', label: 'Inbox', key: '1', icon: 'inbox' },
  // /repos is the Repos table; /repos/<id> one repo's or batch's Queue, titled by its name; /repos/<slug>/map
  // that repo's unblock map (mapPath).
  { id: 'repos', path: '/repos', label: 'Repos', key: '2', icon: 'folder',
    title: (path) => (path === '/repos' ? 'Repos' : mapAt(path) ? `${queueName(path.split('/')[2])} · Unblock map` : `${queueName(path.slice('/repos/'.length))} · Queue`) },
  { id: 'workers', path: '/workers', label: 'Workers', key: '3', icon: 'cpu', title: (path) => (path.split('/')[3] ? `${decodeURIComponent(path.split('/')[3])} · Live` : 'Workers') },
  { id: 'conversations', path: '/conversations', label: 'Conversations', key: '4', icon: 'message-square' },
  { id: 'usage', path: '/usage', label: 'Usage & costs', key: '5', icon: 'chart-column' },
  // /models is the ranked catalogue, /models/efforts and /models/local its other views, /models/compare sets the
  // models ticked in it side by side, /models/routing says why each waiting ticket has not started, and
  // /models/performance is what your own attempts came to. Its shortcut is the next one free, so the screens after
  // it keep theirs.
  { id: 'models', path: '/models', label: 'Models', key: '9', icon: 'layers' },
  // /levers is the Overview; /levers/levers, /levers/trends[/<repo>] and /levers/changes[/<n>] its other tabs, and
  // /levers/<lever> one lever's page, titled by its name.
  { id: 'levers', path: '/levers', label: 'Levers', key: '6', icon: 'settings-2',
    title: (path) => (leversPage(path).startsWith('lever-') ? leversPage(path).slice(6) : 'Levers') },
  { id: 'health', path: '/health', label: 'Health', key: '7', icon: 'activity' },
  { id: 'decisions', path: '/decisions', label: 'Decisions', key: '8', icon: 'square-check' },
  { id: 'settings', path: '/settings', label: 'Settings', key: ',', icon: 'rings' },
];

// The pages a link opens rather than the sidebar: a ticket's is /t/<repo>/<KEY>[/<tab>], titled by its key.
export const PAGES = [
  { id: 'ticket', path: '/t', label: 'Ticket', title: (path) => ticketAt(path)?.key ?? 'Ticket' },
];

// The ticket page, Repos, Models and Conversations are read when a screen draws, not as this module loads:
// each imports this, directly or through the frame.
export const ROUTES = { inbox: Inbox, get repos() { return ReposRoute; }, workers: Workers, usage: Usage, get models() { return Models; }, levers: Levers, health: Health, decisions: Decisions, settings: Settings, get conversations() { return Conversations; }, get ticket() { return TicketPage; } };

// The screen `path` opens, among those `routes` holds, or null.
export const screenAt = (path, routes) =>
  [...SCREENS, ...PAGES].find((s) => routes[s.id] && (path === s.path || path.startsWith(`${s.path}/`))) ?? null;

// Where a desk:// link's route opens (the main process has checked it against the route table): the
// route, or the Inbox where Desk has no such screen yet.
export const linkTarget = (route, routes) => (typeof route === 'string' && screenAt(route, routes) ? route : '/inbox');

// The sidebar screens `routes` holds, in order, Settings apart: what the sidebar, the rail and the
// palette's Go to commands list.
export const shownScreens = (routes) => SCREENS.filter((s) => routes[s.id] && s.id !== 'settings');

// Where one conversation is, and, where it was opened from an Inbox item, that item's id: in the path, so
// going back and a reload both keep it.
export const conversationPath = (id, item = null) => `/conversations/${encodeURIComponent(id)}${item ? `/from/${encodeURIComponent(item)}` : ''}`;

// Where one Inbox item opens, by its id.
export const itemPath = (id) => `/inbox/${encodeURIComponent(id)}`;

// Where a ticket's page is, for a repo named `repo` (the snapshot's repos[].name).
export const ticketPath = (repo, key) => `/t/${encodeURIComponent(repo)}/${encodeURIComponent(key)}`;

// Where a ticket's Inbox item opens, for a repo whose slug is `slug`: the Inbox selects its production
// break first, then its parked item, then any of its items (inbox.jsx).
export const inboxItemPath = (slug, key) => `/inbox/${encodeURIComponent(slug)}/${encodeURIComponent(key)}/parked`;

// Where a running ticket's worker is, for a repo named `repo` (the snapshot's repos[].name).
export const workerPath = (repo, key) => `/workers/${encodeURIComponent(repo)}/${encodeURIComponent(key)}`;

// Where the Inbox opens filtered to one repo, named `repo` (the snapshot's repos[].name).
export const inboxRepoPath = (repo) => `/inbox/repo/${encodeURIComponent(repo)}`;

// Where the Inbox opens on the group of asks that holds the unblock map's root `id`.
export const inboxRootPath = (id) => `/inbox/root/${encodeURIComponent(id)}`;

// Where the unblock map of the repo whose slug is `slug` opens: at its top, at the root `at`, or at the table of
// every held ticket (MAP_ITEMS).
export const MAP_ITEMS = 'all';
export const mapPath = (slug, at = null) => `/repos/${encodeURIComponent(slug)}/map${at ? `/${encodeURIComponent(at)}` : ''}`;
// mapPath read back, { slug, at }, or null for any other path.
export function mapAt(path) {
  const m = /^\/repos\/([^/]+)\/map(?:\/([^/]+))?$/.exec(path);
  return m && { slug: decoded(m[1]), at: m[2] ? decoded(m[2]) : null };
}

// The ticket page `path` is, as { repo, key, tab }, or null where it is not one: ticketPath read back.
export function ticketAt(path) {
  const [, t, repo, key, tab = 'overview'] = path.split('/').map(decoded);
  return t === 't' && repo && key ? { repo, key, tab } : null;
}
