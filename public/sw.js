self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Recebe a notificação push mesmo com o app/navegador fechado
self.addEventListener('push', (event) => {
  let data = {
    title: 'Dindins Gourmet | Sonho Realizado',
    body: 'O status do seu pedido foi atualizado!',
    url: '/?tab=orders',
    tag: 'order-status',
  };

  if (event.data) {
    try {
      data = { ...data, ...event.data.json() };
    } catch {
      data.body = event.data.text();
    }
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      lang: 'pt-BR',
      icon: '/icon-192.png',
      badge: '/favicon-32.png',
      tag: data.tag,
      renotify: true,
      vibrate: [200, 100, 200],
      data: { url: data.url || '/?tab=orders' },
    })
  );
});

// Ao tocar na notificação, leva direto ao assunto dela (pedido no painel,
// produto, avaliação, acompanhamento...). Com o app já aberto em outra
// tela, navega a aba existente para a rota certa e foca; se navegar
// falhar, abre uma nova janela na rota — nunca só foca a tela principal.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetPath = event.notification.data?.url || '/?tab=orders';
  const fullUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      const sameOrigin = clientsList.filter((client) => {
        try {
          return new URL(client.url).origin === self.location.origin;
        } catch {
          return false;
        }
      });
      for (const client of sameOrigin) {
        if ('navigate' in client) {
          try {
            const navigated = await client.navigate(fullUrl);
            if (navigated && 'focus' in navigated) return navigated.focus();
            if ('focus' in client) return client.focus();
          } catch {
            // tenta o próximo cliente / abrir janela nova
          }
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(fullUrl);
      }
      const first = sameOrigin[0];
      if (first && 'focus' in first) return first.focus();
    })()
  );
});
