// Só cuida das notificações. Não guarda páginas, mensagens nem fotos no aparelho.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('push', e => {
  let corpo = 'Nova mensagem';
  try { corpo = e.data.json().corpo || corpo; } catch { /* usa o texto padrão */ }
  e.waitUntil(self.registration.showNotification('Conversa', { body: corpo, icon: '/icone-180.png', tag: 'conversa', renotify: true }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => l.length ? l[0].focus() : self.clients.openWindow('/')));
});
