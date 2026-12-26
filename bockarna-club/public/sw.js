self.addEventListener('push', (event) => {
  const { title, body } = event.data.json();
  // iOS drops the subscription if a push does not show a notification.
  event.waitUntil(self.registration.showNotification(title, { body, icon: '/icon-192.png' }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: 'window' }).then(([open]) => (open ? open.focus() : clients.openWindow('/'))));
});
