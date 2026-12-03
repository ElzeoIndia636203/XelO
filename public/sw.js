/* global self, URL */
// Minimal PWA service worker for XeIO (/app) installability.
function safeAppUrl(raw) {
  try {
    const parsed = new URL(String(raw || '/app'), self.location.origin);
    if (
      parsed.origin === self.location.origin &&
      (parsed.pathname === '/app' || parsed.pathname.startsWith('/app/'))
    ) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    // Fall back to /app on invalid URL
  }
  return '/app';
}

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
  const safeUrl = safeAppUrl(data.url);
  event.waitUntil(
    self.registration.showNotification(data.title || 'XeIO', {
      body: data.body || '',
      tag: 'xeio-critical',
      data: { url: safeUrl },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = safeAppUrl(event.notification.data && event.notification.data.url);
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
