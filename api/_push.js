import { sendNotification, setVapidDetails } from 'web-push';
import { getDb } from './_lib.js';

const PUBLIC_KEY = (process.env.VITE_VAPID_PUBLIC_KEY || process.env.VAPID_PUBLIC_KEY || '').trim();
const PRIVATE_KEY = (process.env.VAPID_PRIVATE_KEY || '').trim();
const SUBJECT = (process.env.VAPID_SUBJECT || 'mailto:luanrawlison22@gmail.com').trim();

let configured = false;
function ensureVapid() {
  if (configured) return true;
  if (!PUBLIC_KEY || !PRIVATE_KEY) return false;
  setVapidDetails(SUBJECT, PUBLIC_KEY, PRIVATE_KEY);
  configured = true;
  return true;
}

const STATUS_COPY = {
  'Pedido Recebido': {
    title: 'Pedido Recebido!',
    body: (id) => `Seu pedido ${id} foi confirmado e já entrou na fila de preparo.`,
  },
  'Separado para Entrega': {
    title: 'Pedido Separado!',
    body: (id) => `Seus dindins do pedido ${id} já estão separados e embalados.`,
  },
  'Saiu para Entrega': {
    title: 'Saiu para Entrega!',
    body: (id) => `O entregador já está a caminho com seu pedido ${id}!`,
  },
  'Pronto para Retirada': {
    title: 'Pronto para Retirada!',
    body: (id) => `Seu pedido ${id} já está pronto para retirada no Cond. Bosque Tropical.`,
  },
  Entregue: {
    title: 'Pedido Entregue!',
    body: (id) => `Pedido ${id} entregue! Bom apetite e obrigado pela preferência.`,
  },
  Cancelado: {
    title: 'Pedido Cancelado',
    body: (id) => `O pedido ${id} foi cancelado. Qualquer dúvida, fale com a loja.`,
  },
};

export async function sendOrderStatusPush(orderId, status) {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  const copy = STATUS_COPY[status];
  if (!copy) return { ok: true, skipped: true };

  const db = getDb();
  const orderSnap = await db.collection('orders').doc(orderId).get();
  if (!orderSnap.exists) return { ok: false, reason: 'pedido_nao_encontrado' };

  const order = orderSnap.data() || {};
  const guestId = order.customer?.guestId;
  if (!guestId) return { ok: false, reason: 'sem_guest_id' };

  const subsSnap = await db
    .collection('push_subscriptions')
    .where('guestId', '==', guestId)
    .get();

  if (subsSnap.empty) return { ok: true, sent: 0 };

  const payload = JSON.stringify({
    title: copy.title,
    body: copy.body(orderId),
    url: '/?tab=orders',
    tag: `order-${orderId}`,
  });

  let sent = 0;
  for (const docSnap of subsSnap.docs) {
    const sub = docSnap.data()?.subscription;
    if (!sub?.endpoint) continue;
    try {
      await sendNotification(sub, payload);
      sent++;
    } catch (err) {
      // Remove assinatura expirada ou revogada pelo usuário
      if (err?.statusCode === 404 || err?.statusCode === 410) {
        await docSnap.ref.delete().catch(() => {});
      }
    }
  }

  return { ok: true, sent };
}
