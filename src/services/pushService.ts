import { auth } from '../firebase';
import type { OrderStatus } from '../types';

const VAPID_PUBLIC_KEY = (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim() || '';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    Boolean(VAPID_PUBLIC_KEY)
  );
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return await navigator.serviceWorker.ready;
  } catch (err) {
    console.warn('[push] Falha ao registrar Service Worker:', err);
    return null;
  }
}

async function getOrCreateBrowserSubscription(): Promise<PushSubscription | null> {
  const reg = await registerServiceWorker();
  if (!reg || !reg.pushManager) return null;

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    });
  }
  return sub;
}

// A assinatura é vinculada pelo servidor à sessão do cookie assinado;
// guestId não é mais enviado no corpo (correção A9). Os parâmetros guestId
// das funções públicas são mantidos só por compatibilidade com o App.
async function postSubscribe(sub: PushSubscription): Promise<Response> {
  return fetch('/api/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'subscribe',
      subscription: sub.toJSON(),
    }),
  });
}

async function saveSubscriptionOnServer(sub: PushSubscription): Promise<boolean> {
  let res = await postSubscribe(sub);
  if (res.status === 401) {
    // Sem cookie de sessão ainda: pede ao servidor para emitir e tenta de novo
    await fetch('/api/device-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }).catch(() => null);
    res = await postSubscribe(sub);
  }
  return res.ok;
}

async function saveAdminSubscriptionOnServer(sub: PushSubscription): Promise<boolean> {
  const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
  if (!token) return false;
  const res = await fetch('/api/push', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      action: 'subscribe-admin',
      subscription: sub.toJSON(),
    }),
  });
  return res.ok;
}

export async function enablePushForGuest(
  _guestId?: string
): Promise<'granted' | 'denied' | 'unsupported' | 'error'> {
  if (!isPushSupported()) return 'unsupported';

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return 'denied';

    const sub = await getOrCreateBrowserSubscription();
    if (!sub) return 'error';

    const saved = await saveSubscriptionOnServer(sub);
    if (!saved) {
      console.warn('[push] Servidor não salvou a assinatura push.');
      return 'error';
    }

    return 'granted';
  } catch (err) {
    console.warn('[push] Erro ao ativar notificações:', err);
    return 'error';
  }
}

export async function enablePushForAdmin(
  _guestId?: string
): Promise<'granted' | 'denied' | 'unsupported' | 'error'> {
  if (!isPushSupported()) return 'unsupported';

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return 'denied';

    const sub = await getOrCreateBrowserSubscription();
    if (!sub) return 'error';

    const saved = await saveAdminSubscriptionOnServer(sub);
    if (!saved) {
      console.warn('[push] Servidor não salvou a assinatura push do administrador.');
      return 'error';
    }

    return 'granted';
  } catch (err) {
    console.warn('[push] Erro ao ativar notificações do administrador:', err);
    return 'error';
  }
}

// Cliente desligou as notificações no menu: remove a assinatura do
// servidor e do navegador. A permissão do navegador continua como está
// (quem decide ela é o navegador); religar cria assinatura nova.
export async function disablePushForGuest(): Promise<boolean> {
  try {
    const reg = await registerServiceWorker();
    const sub = await reg?.pushManager?.getSubscription();
    if (sub?.endpoint) {
      await fetch('/api/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unsubscribe', endpoint: sub.endpoint }),
      }).catch(() => null);
      await sub.unsubscribe().catch(() => false);
    }
    return true;
  } catch {
    return false;
  }
}

// Re-sincroniza silenciosamente se o cliente já deu permissão antes
export async function syncExistingPushSubscription(_guestId?: string): Promise<void> {
  if (!isPushSupported() || Notification.permission !== 'granted') return;
  // Cliente desligou no menu: não recria a assinatura sozinho.
  try {
    if (localStorage.getItem('dindin_notif_enabled') === 'off') return;
  } catch {
    // ignore
  }
  try {
    const sub = await getOrCreateBrowserSubscription();
    if (!sub) return;
    await saveSubscriptionOnServer(sub);
  } catch {
    // silencioso
  }
}

// Re-sincroniza silenciosamente a assinatura do administrador quando logado e com permissão
export async function syncAdminPushSubscription(_guestId?: string): Promise<void> {
  if (!isPushSupported() || Notification.permission !== 'granted') return;
  try {
    const sub = await getOrCreateBrowserSubscription();
    if (!sub) return;
    await saveAdminSubscriptionOnServer(sub);
  } catch {
    // silencioso
  }
}

// Remove a marcação de admin deste aparelho quando o administrador clica em "Sair"
export async function unregisterAdminPushSubscription(): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
    if (!token) return;
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = await reg?.pushManager?.getSubscription();
    if (!sub?.endpoint) return;
    await fetch('/api/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        action: 'unsubscribe-admin',
        endpoint: sub.endpoint,
      }),
    });
  } catch {
    // silencioso
  }
}

// Chamado pelo painel Admin sempre que alterar o status de um pedido
export async function sendPushStatusUpdate(orderId: string, status: OrderStatus): Promise<void> {
  try {
    const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
    const res = await fetch('/api/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        action: 'notify-status',
        orderId,
        status,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      console.warn('[push] Falha ao enviar push do admin:', res.status, data);
    }
  } catch (err) {
    console.warn('[push] Erro de rede ao enviar push:', err);
  }
}

// Avisa os clientes que chegaram novos sabores (chamado ao salvar o estoque)
export async function sendRestockPush(flavors: string[]): Promise<boolean> {
  try {
    const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
    const res = await fetch('/api/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ action: 'notify-restock', flavors }),
    });
    const data = await res.json().catch(() => null);
    return res.ok && data?.ok === true;
  } catch (err) {
    console.warn('[push] Erro ao avisar sobre reposição:', err);
    return false;
  }
}

// Avisa os clientes quando um sabor novo entra na loja ou é marcado como disponível para venda
export async function sendProductHighlightPush(
  name: string,
  kind: 'new' | 'available',
  isCombo = false
): Promise<boolean> {
  try {
    const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
    const res = await fetch('/api/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ action: 'notify-product', name, kind, isCombo }),
    });
    const data = await res.json().catch(() => null);
    return res.ok && data?.ok === true;
  } catch (err) {
    console.warn('[push] Erro ao avisar sobre produto disponível:', err);
    return false;
  }
}

// Pede ao servidor para avisar os clientes que restam poucas unidades dos sabores que perderam estoque
export async function checkLowStockPush(productIds: string[]): Promise<void> {
  if (productIds.length === 0) return;
  try {
    const token = auth?.currentUser ? await auth.currentUser.getIdToken() : '';
    await fetch('/api/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ action: 'check-low-stock', productIds }),
    });
  } catch (err) {
    console.warn('[push] Erro ao avisar sobre poucas unidades:', err);
  }
}
