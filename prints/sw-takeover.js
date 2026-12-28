// Part of the service worker. A new version normally waits until the open app says it is safe to switch
// (src/lib/update.ts). Versions from before that existed can't say so, and would hold it back until every tab was
// closed, so if none of the newer ones has run on this device yet, take over straight away.
self.addEventListener('install', (e) => {
  e.waitUntil(caches.has('update-aware').then((aware) => (aware ? undefined : self.skipWaiting())))
})
