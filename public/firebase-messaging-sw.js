/* Lookout FCM Web Push Service Worker (CONTRACT v1.0 §5) */
/* Handles background push alerts and replaces notifications by alertId tag. */

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = { notification: { title: 'Lookout alert', body: event.data.text() } };
  }

  const data = payload.data || {};
  const notification = payload.notification || {};
  const kind = data.kind || 'alert';
  const homeId = data.homeId || '';
  const alertId = data.alertId || '';
  const severity = data.severity || 'check_in';
  const tag = alertId ? `lookout-alert-${alertId}` : `lookout-${kind}`;

  // Acknowledgement/resolution cancels the existing alarm instead of replacing
  // it with a new generic "safety alert". Image-only updates need no new banner.
  if (kind === 'alert_update') {
    if (data.status && data.status !== 'open') {
      event.waitUntil(self.registration.getNotifications({ tag }).then((notifications) => {
        for (const notification of notifications) notification.close();
      }));
    }
    return;
  }

  const title = notification.title || 'Lookout safety alert';
  const body = notification.body || 'Open Lookout to view details.';
  const targetUrl =
    homeId && alertId
      ? `/home/${encodeURIComponent(homeId)}/alerts/${encodeURIComponent(alertId)}`
      : homeId
        ? `/home/${encodeURIComponent(homeId)}`
        : '/';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/brand/lookout-icon.png',
      tag,
      renotify: kind === 'alert',
      silent: kind === 'alert_update' || severity === 'info',
      requireInteraction: kind === 'alert' && severity === 'urgent',
      data: { url: targetUrl, homeId, alertId, kind },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});
