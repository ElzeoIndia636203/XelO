/* global self */
// Minimal PWA service worker for XeIO (/app) installability.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', () => {
  // Network passthrough so auth, Supabase RPCs, and live lab state stay fresh.
});

self.addEventListener('push', (event) => {
  if (!event.data) return;
  let data = { title: 'XeIO Notification', body: '', url: '/app' };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    data.body = event.data.text();
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'XeIO', {
      body: data.body || '',
      tag: 'xeio-critical',
      data: { url: data.url || '/app' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/app';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          if ('navigate' in client) return client.navigate(targetUrl);
          return client;
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});
