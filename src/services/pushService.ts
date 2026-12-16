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

async function saveSubscriptionOnServer(guestId: string, sub: PushSubscription): Promise<boolean> {
  const res = await fetch('/api/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'subscribe',
      guestId,
      subscription: sub.toJSON(),
    }),
  });
  return res.ok;
}

export async function enablePushForGuest(
  guestId: string
): Promise<'granted' | 'denied' | 'unsupported' | 'error'> {
  if (!isPushSupported()) return 'unsupported';

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return 'denied';

    const reg = await registerServiceWorker();
    if (!reg || !reg.pushManager) return 'error';

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }

    const saved = await saveSubscriptionOnServer(guestId, sub);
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

// Re-sincroniza silenciosamente se o cliente já deu permissão antes
export async function syncExistingPushSubscription(guestId: string): Promise<void> {
  if (!isPushSupported() || Notification.permission !== 'granted') return;
  try {
    const reg = await registerServiceWorker();
    if (!reg?.pushManager) return;

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }
    await saveSubscriptionOnServer(guestId, sub);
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
