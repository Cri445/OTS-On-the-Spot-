const VERSION = "a1c002356d9c";
const FILES = ["./","./index.html","./apple-touch-icon.png","./assets/berlin-BVwj-DWs.bin","./assets/bricolage-grotesque-latin-ext-wght-normal-CcLUaPy7.woff2","./assets/bricolage-grotesque-latin-wght-normal-DLoelf7F.woff2","./assets/bricolage-grotesque-vietnamese-wght-normal-BUzh504Q.woff2","./assets/index-BjXSOZZa.js","./assets/index-DkWsXSJa.css","./assets/london-DzUH-imw.bin","./assets/new-york-BPoTguaU.bin","./assets/world-BCcXZee4.bin","./assets/zurich-yBh9hp2C.bin","./favicon.svg","./icon-192.png","./icon-512.png","./manifest.webmanifest"];
/*
 * The demo's own copy of itself, kept in the browser.
 *
 * Put on a web host as a folder, the demo already runs entirely in the page.
 * This service worker stores the page's files the first time it is visited, so
 * that it opens without a connection from then on, and a phone that has it on
 * its home screen starts it like an installed app. The map then falls back to
 * the real map that is bundled with the demo (src/lib/offline-map.ts).
 *
 * The build puts two lines above this text (see vite.demo.config.ts):
 *   VERSION  changes whenever any file of the demo changes
 *   FILES    every file of the demo, as addresses next to this one
 *
 * It is plain script on purpose: a service worker is fetched and run by the
 * browser on its own, outside the page and its bundle.
 */

const CACHE = `ots-demo-${VERSION}`;
// How long to wait for the network before opening the kept copy instead.
const PATIENCE_MS = 4000;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // Straight from the host, past the browser's own short-lived copies: a page kept from one version with scripts from another would not start.
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
      // Take over from an older copy at once; the page loads its files by name, so the two never mix.
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith('ots-demo-') && name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

/** The kept copy of a file, if there is one. */
function kept(request) {
  return caches.open(CACHE).then((cache) => cache.match(request, { ignoreSearch: true }));
}

/** Fetch a file and keep it for next time. */
function fetched(request) {
  return fetch(request).then((response) => {
    if (response.ok && response.type === 'basic') {
      const copy = response.clone();
      caches.open(CACHE).then((cache) => cache.put(request, copy));
    }
    return response;
  });
}

/** The page itself: the newest one when the host answers in time, the kept one otherwise. */
function page(request) {
  const fresh = fetched(request);
  const tooSlow = new Promise((resolve) => setTimeout(resolve, PATIENCE_MS, null));
  return Promise.race([fresh.catch(() => null), tooSlow]).then((response) => {
    if (response && response.ok) return response;
    return kept(request)
      .then((copy) => copy || kept('./index.html'))
      .then((copy) => copy || fresh);
  });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  // Map tiles and the address search belong to other sites: the browser asks them itself, and the app copes when they do not answer.
  if (new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(page(request));
    return;
  }
  // Everything else is named after its content, so a kept copy is never out of date.
  event.respondWith(kept(request).then((copy) => copy || fetched(request)));
});
