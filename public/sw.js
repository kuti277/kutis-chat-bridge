// Shows a notification when the bridge says a message came, also while the messages screen is closed.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data.json(); } catch { /* an empty push still gets a notification */ }
  e.waitUntil(self.registration.showNotification(String(d.title || 'הודעה חדשה'), { body: String(d.body || ''), tag: String(d.wa || 'kcb'), renotify: true, icon: '/icon-192.png', badge: '/icon-192.png', dir: 'rtl', lang: 'he', data: { wa: String(d.wa || '') } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close(); const wa = e.notification.data?.wa || '';
  e.waitUntil((async () => {
    const page = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find((c) => new URL(c.url).pathname === '/m');
    if (page) { await page.focus(); page.postMessage({ wa }); } else await self.clients.openWindow(`/m#${encodeURIComponent(wa)}`);
  })());
});
