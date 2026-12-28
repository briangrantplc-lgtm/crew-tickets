// Keeps the app's own files on the device so it opens with no signal.
// The Prints section (prints/) has its own copy of this and its own saved files on the device, so leave those alone.
// Database calls (Supabase) always go to the network; the app queues tickets itself when offline.
const CACHE = "lineworx-v22";
const FILES = ["./", "index.html", "styles.css", "app.js", "hours.js", "config.js", "vendor/supabase.js", "manifest.webmanifest", "icons/lx.svg", "icons/lx-192.png", "icons/lx-512.png", "icons/lx-180.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("lineworx-v") && k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  // Network first so updates show up right away; fall back to the saved copy offline.
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request).then(r => r || (u.pathname.includes("/prints/") ? Response.error() : caches.match("index.html")))));
});
