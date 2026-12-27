import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { fontsReady } from './loading.jsx';
import { restoreSaved } from './resources.js';
import { TrayApp } from './tray.jsx';
import './theme.css';

// Desk.app's menu-bar popover loads the same page as /?view=tray (tray.jsx). Both draw their first frame
// from what an earlier window saved (resources.js), so that copy is restored before they render, and in
// the window's own fonts, so no line re-flows once they load.
const tray = new URLSearchParams(window.location.search).get('view') === 'tray';
Promise.allSettled([restoreSaved(), fontsReady()]).then(() => {
  createRoot(document.getElementById('root')).render(<StrictMode>{tray ? <TrayApp /> : <App />}</StrictMode>);
  requestAnimationFrame(() => {
    performance.mark('desk:first-frame');
    // Desk.app keeps its window off screen until this. The next frame's callback runs once this one is drawn.
    requestAnimationFrame(() => window.desk?.firstFrame?.());
  });
});

// The service worker keeps the app and the last snapshot, so a reload still shows them while the
// server is down. On the load that registers it, the page and its files were fetched before it
// existed, so the page hands it their addresses to keep (public/sw.js).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const first = !navigator.serviceWorker.controller;
  navigator.serviceWorker.register('/sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then((registration) => {
      if (!first) return;
      const loaded = performance.getEntriesByType('resource').map((entry) => entry.name);
      registration.active?.postMessage({ keep: ['/', ...loaded] });
    })
    .catch(() => {});
}
