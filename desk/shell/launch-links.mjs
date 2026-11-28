// macOS sends the desk:// link that starts Desk as open-url while the app launches. Electron runs an
// ES module entry's imports before the app is ready, but not always the entry's own body, so main.mjs
// imports this to catch that link before it calls run(); run() then takes it and every later one.
import electron from 'electron';

const early = [];
let take = (url) => early.push(url);
electron.app.on('open-url', (e, url) => { e.preventDefault(); take(url); });

export function onOpenUrl(fn) {
  take = fn;
  for (const url of early.splice(0)) fn(url);
}
