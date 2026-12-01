/* Orange Dog app helper: lets phones and computers install the site as an app.
   It never saves an old copy of the website, so updates always show up right away. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
