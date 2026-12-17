import { sendNotification, setVapidDetails } from 'web-push';
import { getDb } from './_lib.js';
import { money } from './_messages.js';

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

async function deliverPushToDocs(docs, payloadObj) {
  const payload = JSON.stringify(payloadObj);
  let sent = 0;

  for (const docSnap of docs) {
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

  return sent;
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

  const sent = await deliverPushToDocs(subsSnap.docs, {
    title: copy.title,
    body: copy.body(orderId),
    url: '/?tab=orders',
    tag: `order-${orderId}`,
  });

  return { ok: true, sent };
}

export async function sendAdminPush({ title, body, url = '/?tab=admin', tag = 'admin-alert' }) {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  const db = getDb();
  const subsSnap = await db
    .collection('push_subscriptions')
    .where('isAdmin', '==', true)
    .get();

  if (subsSnap.empty) return { ok: true, sent: 0 };

  const sent = await deliverPushToDocs(subsSnap.docs, {
    title,
    body,
    url,
    tag,
  });

  return { ok: true, sent };
}

export async function sendAdminNewOrderPush(order, { event = 'created' } = {}) {
  if (!order?.id) return { ok: false, reason: 'pedido_invalido' };

  const customerName = order.customer?.name || 'Cliente';
  const totalLabel = money(order.total);
  const payLabel =
    order.paymentMethod === 'cash'
      ? `Dinheiro${order.changeFor ? ` (troco p/ ${order.changeFor})` : ''}`
      : order.paymentMethod === 'pix'
        ? 'Pix'
        : 'Cartão';

  let title = `Novo Pedido ${order.id}`;
  let body = `${customerName} — ${totalLabel} (${payLabel})`;

  if (event === 'paid') {
    title = `Pagamento Confirmado! ${order.id}`;
    body = `${customerName} — ${totalLabel} (Pago via ${payLabel}).`;
  } else if (order.paymentMethod !== 'cash') {
    title = `Novo Pedido (Aguardando Pagamento) ${order.id}`;
  } else {
    title = `Novo Pedido Recebido! ${order.id}`;
  }

  return sendAdminPush({
    title,
    body,
    url: '/?tab=admin',
    tag: `admin-order-${order.id}-${event}`,
  });
}

export async function sendAdminFeedbackPush({
  id,
  name,
  rating,
  issues = [],
  vote,
}) {
  const author = name || 'Cliente';
  let title = `Novo Feedback (${rating ?? '-'}/10)`;
  let body = `${author}${Array.isArray(issues) && issues.length > 0 ? `: ${issues[0]}` : ' enviou um relatório no site.'}`;
  if (vote === 'yes') {
    title = 'Problema Persistente Confirmado';
    body = `Um cliente confirmou que o erro relatado por ${author} ainda está acontecendo.`;
  } else if (vote === 'no') {
    title = 'Cliente respondeu: Não';
    body = `Um cliente informou que não está mais com o problema relatado por ${author}.`;
  }

  return sendAdminPush({
    title,
    body,
    url: '/?tab=admin',
    tag: `admin-feedback-${id || 'novo'}${vote ? '-vote' : ''}`,
  });
}

export async function sendRestockPush(flavors) {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  const snap = await getDb().collection('push_subscriptions').get();
  const clients = snap.docs.filter((d) => d.data()?.isAdmin !== true);

  const names = flavors.map((f) => f.replace(/^dindin\s+(gourmet\s+)?(de\s+)?/i, ''));
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names.at(-1)}` : names[0];

  const sent = await deliverPushToDocs(clients, {
    title: 'Chegou dindin!',
    body: `Chegou dindin de ${list}`,
    url: '/',
    tag: 'restock',
  });

  return { ok: true, sent };
}

const LOW_STOCK_LIMIT = 5; // mesmo limite do selo "Últimas" na loja

// Avisa uma única vez quando um sabor fica com poucas unidades; libera novo aviso quando for reposto
export async function sendLowStockPush() {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  const db = getDb();
  const products = await db.collection('products').get();
  const flavors = [];

  for (const docSnap of products.docs) {
    const p = docSnap.data() || {};
    if (p.category === 'Combos' || p.category === 'Adicionais' || p.components?.length) continue;
    const stock = Number(p.stock || 0);
    const ref = db.collection('low_stock_alerts').doc(docSnap.id);
    if (stock > LOW_STOCK_LIMIT) {
      await ref.delete();
    } else if (stock > 0 && p.available) {
      try {
        await ref.create({ at: Date.now() }); // falha se esse sabor já foi avisado
        flavors.push(p.name);
      } catch (err) {
        if (err?.code !== 6) throw err; // 6 = já existe
      }
    }
  }

  if (flavors.length === 0) return { ok: true, sent: 0 };

  const subs = await db.collection('push_subscriptions').get();
  const clients = subs.docs.filter((d) => d.data()?.isAdmin !== true);
  const names = flavors.map((f) => f.replace(/^dindin\s+(gourmet\s+)?(de\s+)?/i, ''));
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names.at(-1)}` : names[0];

  const sent = await deliverPushToDocs(clients, {
    title: 'Está acabando!',
    body: `Poucas unidades de ${list}. Peça o seu antes que acabe!`,
    url: '/',
    tag: 'low-stock',
  });

  return { ok: true, sent };
}
