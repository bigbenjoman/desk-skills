// Everything a page in Desk's window can ask of the main process, and nothing else: the Dock badge, a
// notification, a GitHub or Jira link in the browser, deep links into the app and the routes notifications
// name (to preload), its first frame, the unreachable
// card's Try now, the app's memory and Restart Desk, and the menu-bar popover's buttons. The main process checks who is asking. No
// Electron object reaches the page.
// CommonJS, because a sandboxed preload cannot be an ES module.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desk', {
  badge: (count) => ipcRenderer.invoke('desk:badge', count),
  notify: (note) => ipcRenderer.invoke('desk:notify', { title: note?.title, body: note?.body }),
  openExternal: (url) => ipcRenderer.invoke('desk:open-external', url),
  // Later links are sent as they come; the one that opened or woke Desk is waiting, so it is asked for.
  onDeepLink: (fn) => {
    if (typeof fn !== 'function') return;
    ipcRenderer.on('desk:deep-link', (_e, route) => fn(route));
    Promise.resolve(ipcRenderer.invoke('desk:deep-link')).then((route) => { if (typeof route === 'string') fn(route); }, () => {});
  },
  // The route each notification shown names, as it shows, so the window can preload it before a click.
  onPreload: (fn) => {
    if (typeof fn !== 'function') return;
    ipcRenderer.on('desk:preload', (_e, route) => { if (typeof route === 'string') fn(route); });
  },
  // The page's first frame is drawn, so its window can come on screen.
  firstFrame: () => ipcRenderer.invoke('desk:first-frame'),
  startServer: () => ipcRenderer.invoke('desk:start-server'),
  // Health's: the memory the app holds, in MB, and Restart Desk once the server has accepted its restart
  // (false when the server never went, so the app stays open).
  memory: () => ipcRenderer.invoke('desk:memory'),
  restart: () => ipcRenderer.invoke('desk:restart'),
  // Settings · App's theme and density, and Settings · Notifications, kept in the app's own preferences file.
  prefs: () => ipcRenderer.invoke('desk:prefs-get'),
  setPref: (key, value) => ipcRenderer.invoke('desk:prefs-set', { [key]: value }),
  // The menu-bar popover's: Desk's window to the front (on an Inbox route), Start it, and Esc.
  trayOpen: (route) => ipcRenderer.invoke('desk:tray-open', typeof route === 'string' ? route : null),
  trayStart: () => ipcRenderer.invoke('desk:tray-start'),
  trayClose: () => ipcRenderer.invoke('desk:tray-close'),
});
