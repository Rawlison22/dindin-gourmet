self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Fetch handler (critério de instalação do Chrome no Android/desktop):
// rede direta, sem cache — a loja precisa de dado fresco (estoque, pedido)
// e o escopo "/" cobre loja e /admin sem um atropelar o outro.
// NUNCA interceptar vídeo/áudio nem pedidos com Range nem outra origem:
// o Safari/iOS quebra a reprodução ("Unable to play media") quando o
// service worker responde aos pedidos parciais (206) da mídia — foi o que
// parou todos os vídeos da vitrine (Cloudinary) na galeria e no painel.
// Mídia vai direto do navegador para a rede, sem passar por aqui.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.headers.has('range')) return;
  if (request.destination === 'video' || request.destination === 'audio') return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  event.respondWith(fetch(request));
});

// Recebe a notificação push mesmo com o app/navegador fechado.
// Aviso velho NÃO dispara: o servidor carimba sentAt + maxAgeMs em todo
// push e usa TTL curto, então o serviço de push descarta o que venceu
// com o aparelho fechado. Se mesmo assim algo atrasado chegar (ou um
// aviso antigo, de antes do carimbo, que ficou na fila do serviço),
// descarta em silêncio — abrir o site não pode despejar notificações
// de dias atrás de uma vez. A tela/contadores atualizam sozinhos.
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

  const sentAt = Number(data.sentAt);
  const maxAgeMs = Number(data.maxAgeMs);
  if (!Number.isFinite(sentAt) || sentAt <= 0) return; // fila antiga, sem carimbo
  if (Number.isFinite(maxAgeMs) && maxAgeMs > 0 && Date.now() - sentAt > maxAgeMs) return;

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
// produto, avaliação, acompanhamento...). Loja e administração são dois
// apps instaláveis no mesmo domínio: a notificação do admin reutiliza a
// janela do admin e a do cliente, a da loja — nunca navega o outro app
// por cima. Sem janela da mesma área aberta, abre uma nova na rota.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetPath = event.notification.data?.url || '/?tab=orders';
  const targetUrl = new URL(targetPath, self.location.origin);
  const fullUrl = targetUrl.href;
  const targetIsAdmin = targetUrl.pathname.replace(/\/+$/, '') === '/admin';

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
      const sameArea = sameOrigin.filter((client) => {
        try {
          const clientIsAdmin =
            new URL(client.url).pathname.replace(/\/+$/, '') === '/admin';
          return clientIsAdmin === targetIsAdmin;
        } catch {
          return false;
        }
      });
      for (const client of sameArea) {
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
      const first = sameArea[0];
      if (first && 'focus' in first) return first.focus();
    })()
  );
});
