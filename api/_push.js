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

// Hosts de serviços de push conhecidos (Web Push). Qualquer outro destino é
// recusado: o servidor nunca faz requisição para URL arbitrária escolhida
// pelo cliente (correção A9 — SSRF / assinatura falsa).
const ALLOWED_PUSH_HOSTS = new Set([
  'fcm.googleapis.com', // Chrome/Android (FCM)
  'updates.push.services.mozilla.com', // Firefox
  'web.push.apple.com', // Safari/iOS
]);

export function isAllowedPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length === 0 || endpoint.length > 2048) {
    return false;
  }
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== '443') return false; // só a porta padrão do push
  const host = url.hostname.toLowerCase();
  if (ALLOWED_PUSH_HOSTS.has(host)) return true;
  // Edge/Windows: subdomínios de notify.windows.com (ex.: wns2-*.notify.windows.com)
  return host.endsWith('.notify.windows.com');
}

// ---------- Cota global de alertas (S2) ----------
// Toda saída de e-mail/push-admin passa por aqui (ou por deps.consumeAlertQuota
// em _notify, que usa o mesmo documento via _lib para e-mail/Telegram de
// pedido). Canais separados: spam de feedback/pedido criado NÃO consome a
// cota da confirmação de pagamento, que tem canal próprio e generoso —
// confirmação legítima nunca fica bloqueada atrás de flood.
// Limites por hora (janela deslizante):
export const ALERT_QUOTA_LIMITS = {
  payment: 180, // confirmação de pagamento / atenção pós-pagamento
  order: 60, // pedido criado (dinheiro aguardando, aguardando pagamento)
  feedback: 40, // feedback, avaliação e voto (e-mail + push somados)
  admin: 60, // demais push-admin
};
const ALERT_QUOTA_WINDOW_MS = 60 * 60 * 1000;

// Pura/testável: dado o histórico de hits, decide e devolve o novo histórico.
export function evaluateAlertQuota(hits, channel, now = Date.now()) {
  const limit = ALERT_QUOTA_LIMITS[channel] ?? ALERT_QUOTA_LIMITS.admin;
  const recent = (Array.isArray(hits) ? hits : []).filter(
    (t) => Number.isFinite(t) && now - t < ALERT_QUOTA_WINDOW_MS && t <= now
  );
  if (recent.length >= limit) return { ok: false, hits: recent, limit };
  return { ok: true, hits: [...recent, now], limit };
}

// Consome 1 slot do canal. Falha fechado para canais de spam; o canal
// 'payment' falha aberto (erro de infraestrutura não pode segurar a
// confirmação de um pagamento já conferido).
export async function consumeAlertQuota(channel = 'admin', db = null) {
  const safeChannel = ALERT_QUOTA_LIMITS[channel] ? channel : 'admin';
  try {
    const firestore = db || getDb();
    const ref = firestore.collection('alert_limits').doc('global_v2');
    return await firestore.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() || {} : {};
      const result = evaluateAlertQuota(data[safeChannel], safeChannel);
      if (!result.ok) return false;
      tx.set(ref, { [safeChannel]: result.hits, updatedAt: Date.now() }, { merge: true });
      return true;
    });
  } catch (err) {
    console.error('[alert-quota] erro:', err instanceof Error ? err.message : err);
    return safeChannel === 'payment';
  }
}

const PUSH_CONCURRENCY = 40; // paralelismo limitado do broadcast (N10)

// ---------- Validade do push (não entregar aviso velho) ----------
// Sem TTL explícito, a biblioteca web-push usa 4 SEMANAS: o serviço de
// push (FCM/APNs) guarda a mensagem enquanto o aparelho/navegador está
// fechado e entrega TUDO de uma vez ao reabrir — inclusive avisos de dias
// atrás (relato do Luan em 2027-01-02). Aviso de pedido/status só faz
// sentido recente: passado o TTL, o serviço descarta e nada chega.
// O payload leva sentAt + maxAgeMs para o service worker descartar
// também qualquer entrega atrasada que escape do TTL.
export const PUSH_TTL_SECONDS = {
  admin: 60 * 60, // pedido novo/pagamento/atenção/feedback: 1 h
  orderStatus: 2 * 60 * 60, // status do pedido ao cliente: 2 h
  default: 60 * 60, // nenhum chamador volta ao padrão de 4 semanas
};
const PUSH_MAX_AGE_GRACE_MS = 10 * 60 * 1000; // folga de trânsito/relógio

// Pura/testável: resolve o TTL (segundos) e monta o payload com carimbo.
export function resolvePushTtlSeconds(ttl) {
  if (ttl === null || ttl === undefined || ttl === '') return PUSH_TTL_SECONDS.default;
  const value = Number(ttl);
  return Number.isFinite(value) && value >= 0 ? value : PUSH_TTL_SECONDS.default;
}

export function buildPushPayload(payloadObj, { ttl, now = Date.now() } = {}) {
  const ttlSeconds = resolvePushTtlSeconds(ttl);
  return {
    ...payloadObj,
    sentAt: now,
    maxAgeMs: ttlSeconds * 1000 + PUSH_MAX_AGE_GRACE_MS,
  };
}

// Erro permanente da assinatura (chave/endpoint inválidos): apagar o
// documento para não envenenar os próximos envios (S7). 413 (payload) e
// erros transitórios (429/5xx/rede) NÃO apagam.
export function isPermanentPushError(err) {
  const status = Number(err?.statusCode || err?.status || 0);
  if (status === 404 || status === 410) return true;
  if (status === 400 || status === 401 || status === 403) {
    const detail = `${err?.body || ''} ${err?.message || ''}`.toLowerCase();
    return /invalid|vapid|key|subscription|sender|mismatch|unauthorized|forbidden/.test(detail);
  }
  return false;
}

function isUsableStoredSubscription(sub) {
  return Boolean(
    sub?.endpoint &&
      isAllowedPushEndpoint(sub.endpoint) &&
      /^[A-Za-z0-9_-]{40,200}$/.test(String(sub.keys?.p256dh || '')) &&
      /^[A-Za-z0-9_-]{10,100}$/.test(String(sub.keys?.auth || ''))
  );
}

// Envia com paralelismo limitado (pool de workers) e limpa assinaturas
// mortas/inválidas. ttl (segundos): quanto tempo o aviso vale com o
// aparelho offline — SEMPRE explícito, nunca o padrão de 4 semanas.
async function deliverPushToDocs(docs, payloadObj, { ttl } = {}) {
  const ttlSeconds = resolvePushTtlSeconds(ttl);
  const payload = JSON.stringify(buildPushPayload(payloadObj, { ttl: ttlSeconds }));
  const options = { timeout: 8000, TTL: ttlSeconds };
  let sent = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < docs.length) {
      const docSnap = docs[cursor];
      cursor += 1;
      const sub = docSnap.data()?.subscription;
      // Assinatura legada/forjada/inválida: nunca requisitar; remove.
      if (!isUsableStoredSubscription(sub)) {
        await docSnap.ref.delete().catch(() => {});
        continue;
      }
      try {
        await sendNotification(sub, payload, options);
        sent += 1;
      } catch (err) {
        if (isPermanentPushError(err)) {
          await docSnap.ref.delete().catch(() => {});
        }
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(PUSH_CONCURRENCY, docs.length) }, () => worker())
  );
  return sent;
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];

const shortFlavorName = (name) =>
  String(name || '')
    .replace(/^dindin\s+(gourmet\s+)?(de\s+)?/i, '')
    .trim() || String(name || 'dindin');

const joinNames = (names) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names.at(-1)}` : names[0] || '';

const isSimpleFlavor = (p) =>
  p && p.category !== 'Combos' && p.category !== 'Adicionais' && !p.components?.length;

// Aparelhos dos clientes (tudo que não é aparelho de administrador, podendo excluir quem acabou de comprar)
async function getClientSubscriptionDocs(db, { excludeGuestId = '' } = {}) {
  // Teto de leitura do broadcast: protege custo/tempo mesmo se houver
  // assinaturas falsas acumuladas de antes da correção A9.
  const snap = await db.collection('push_subscriptions').limit(2000).get();
  return snap.docs
    .sort((a, b) => Number(b.data()?.updatedAt || 0) - Number(a.data()?.updatedAt || 0))
    .filter((d) => {
      const data = d.data() || {};
      if (data.isAdmin === true) return false;
      if (excludeGuestId && data.guestId === excludeGuestId) return false;
      return true;
    });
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
    body: (id) => `Pedido ${id} entregue! Bom apetite — depois conta pra gente o que achou ⭐`,
  },
  Cancelado: {
    title: 'Pedido Cancelado',
    body: (id) => `O pedido ${id} foi cancelado. Qualquer dúvida, fale com a loja.`,
  },
};

// URL de clique da notificação de status. Na entrega flash que saiu pra
// entrega COM link de acompanhamento salvo, abre o site já pedindo o
// redirecionamento (?track=<pedido>): o site, autenticado como o dono,
// busca o pedido e redireciona para a corrida (Uber/99). O link em si
// NUNCA vai no payload do push. Sem link / agendada / retirada / outro
// status: abre a tela normal de pedidos, sem redirecionar.
// Destino de clique de cada notificação: direto ao assunto dela.
// Admin: pedido específico no painel / item de moderação.
// Cliente: pedido específico, produto específico ou avaliação do pedido.
export function adminOrderPushUrl(orderId) {
  return orderId
    ? `/admin?adminOrder=${encodeURIComponent(orderId)}`
    : '/admin';
}
export function adminModerationPushUrl(kind, itemId) {
  const section = kind === 'feedbacks' ? 'feedbacks' : 'reviews';
  return itemId
    ? `/admin?adminSection=${section}&adminItem=${encodeURIComponent(itemId)}`
    : `/admin?adminSection=${section}`;
}
export function productPushUrl(productId) {
  return productId ? `/?produto=${encodeURIComponent(productId)}` : '/';
}
// Encomenda de festa (kind ou itens mini-*) não entra no lembrete de
// avaliação de sabor.
export function isEncomendaOrder(order) {
  return (
    order?.kind === 'encomenda' ||
    (Array.isArray(order?.items) &&
      order.items.some((i) => String(i?.product?.id || '').startsWith('mini-')))
  );
}

export function reviewReminderPushUrl(orderId) {
  return orderId
    ? `/?reviews=1&orderId=${encodeURIComponent(orderId)}`
    : '/?reviews=1';
}

// Resolve o id do produto pelo nome exato (notificações antigas só trazem
// o nome). Sem correspondência, cai no cardápio (tela mais próxima).
async function findProductIdByName(db, name) {
  const clean = String(name || '').trim();
  if (!clean) return '';
  try {
    const snap = await db.collection('products').where('name', '==', clean).limit(1).get();
    return snap.empty ? '' : snap.docs[0].id;
  } catch {
    return '';
  }
}

export function orderStatusPushUrl(order, status) {
  const mode = order?.deliveryMode || order?.customer?.deliveryMode;
  const link = typeof order?.deliveryTrackingUrl === 'string' ? order.deliveryTrackingUrl.trim() : '';
  if (
    status === 'Saiu para Entrega' &&
    mode === 'flash' &&
    /^https?:\/\/[^\s]+$/i.test(link) &&
    order?.id
  ) {
    return `/?tab=orders&track=${encodeURIComponent(order.id)}`;
  }
  return order?.id ? `/?tab=orders&order=${encodeURIComponent(order.id)}` : '/?tab=orders';
}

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
    .limit(10)
    .get();

  if (subsSnap.empty) return { ok: true, sent: 0 };

  const pushUrl = orderStatusPushUrl({ ...order, id: orderId }, status);
  const sent = await deliverPushToDocs(
    subsSnap.docs,
    {
      title: copy.title,
      body:
        pushUrl.includes('track=')
          ? `O entregador já está a caminho com seu pedido ${orderId}! Toque para acompanhar a entrega.`
          : copy.body(orderId),
      url: pushUrl,
      tag: `order-${orderId}`,
    },
    { ttl: PUSH_TTL_SECONDS.orderStatus }
  );

  // Marca entrega para liberar e iniciar lembretes aleatórios e insistentes
  // de avaliação (encomenda/mini fica fora).
  if (status === 'Entregue' && order.reviewed !== true && !isEncomendaOrder(order)) {
    const now = Date.now();
    await db
      .collection('orders')
      .doc(orderId)
      .set(
        {
          deliveredAt: order.deliveredAt || now,
          reviewReminderNextAt: order.reviewReminderNextAt || now + 5 * 60 * 1000,
        },
        { merge: true }
      )
      .catch(() => {});
  }

  return { ok: true, sent };
}

export async function sendAdminPush({
  title,
  body,
  url = '/admin',
  tag = 'admin-alert',
  quotaChannel = 'admin',
}) {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  // Cota global antes de sair (S2): flood não vira flood de push no admin.
  if (!(await consumeAlertQuota(quotaChannel))) {
    return { ok: false, reason: 'cota_global', skipped: true };
  }

  const db = getDb();
  const subsSnap = await db
    .collection('push_subscriptions')
    .where('isAdmin', '==', true)
    .limit(20)
    .get();

  if (subsSnap.empty) return { ok: true, sent: 0 };

  const sent = await deliverPushToDocs(
    subsSnap.docs,
    {
      title,
      body,
      url,
      tag,
    },
    { ttl: PUSH_TTL_SECONDS.admin }
  );

  return { ok: true, sent };
}

// Texto do push de pedido novo ao admin (puro/testável). Encomenda nunca
// é anunciada como "pago integral" nem com o total como pago enquanto o
// pagamento/sinal não foi confirmado: aguardando mostra o devido agora.
export function buildAdminNewOrderPush(order, { event = 'created' } = {}) {
  const customerName = order.customer?.name || 'Cliente';
  const totalLabel = money(order.total);
  const payLabel =
    order.paymentMethod === 'cash'
      ? `Dinheiro${order.changeFor ? ` (troco p/ ${order.changeFor})` : ''}`
      : order.paymentMethod === 'pix'
        ? 'Pix'
        : 'Cartão';

  const isEncomenda = order.kind === 'encomenda';
  if (isEncomenda) {
    const enc = order.encomenda || {};
    const half = enc.payPlan === 'half';
    const totalCents =
      Math.round(Number(enc.totalCents) || 0) || Math.round(Number(order.total || 0) * 100);
    const dueNowCents =
      Math.round(Number(enc.dueNowCents) || 0) || (half ? Math.round(totalCents / 2) : totalCents);
    const paidCents = Math.max(0, Math.round(Number(enc.paidCents) || 0));
    const balanceCents = Math.max(0, totalCents - Math.max(paidCents, dueNowCents));
    const confirmed =
      event === 'paid' || order.paidVerified === true || (dueNowCents > 0 && paidCents >= dueNowCents);
    const festa = `Encomenda festa ${(enc.eventDate || '').split('-').reverse().join('/')} · ${enc.totalUnits || ''} minis`;
    if (confirmed) {
      const paidLabel = half
        ? `sinal de 50% pago (${money(dueNowCents / 100)}) · restante ${money(balanceCents / 100)} na entrega`
        : `pago integral (${money(totalCents / 100)})`;
      return {
        title: `🎉 Encomenda paga! ${order.id}`,
        body: `${customerName} — total ${totalLabel} (${payLabel} · ${festa} · ${paidLabel}).`,
      };
    }
    const dueLabel = half
      ? `sinal de 50% de ${money(dueNowCents / 100)}`
      : `pagamento integral de ${money(dueNowCents / 100)}`;
    return {
      title: `🎉 Nova Encomenda (Aguardando Pagamento) ${order.id}`,
      body: `${customerName} — total ${totalLabel} · aguardando ${dueLabel} (${payLabel} · ${festa}).`,
    };
  }

  const modeTag =
    order.deliveryMode === 'pickup'
      ? 'Retirada'
      : order.deliveryMode === 'scheduled'
        ? `Agendada ${(order.scheduledDate || '').split('-').reverse().join('/')} ${order.scheduledTime || ''}`.trim()
        : 'Flash Moto';

  let title = `Novo Pedido ${order.id}`;
  let body = `${customerName} — ${totalLabel} (${payLabel} · ${modeTag})`;

  if (event === 'paid') {
    title = `Pagamento Confirmado! ${order.id}`;
    body = `${customerName} — ${totalLabel} (Pago via ${payLabel} · ${modeTag}).`;
  } else if (order.paymentMethod !== 'cash') {
    title = `Novo Pedido (Aguardando Pagamento) ${order.id}`;
  } else {
    title = `Novo Pedido Recebido! ${order.id}`;
  }
  return { title, body };
}

export async function sendAdminNewOrderPush(order, { event = 'created' } = {}) {
  if (!order?.id) return { ok: false, reason: 'pedido_invalido' };
  const { title, body } = buildAdminNewOrderPush(order, { event });
  return sendAdminPush({
    title,
    body,
    url: adminOrderPushUrl(order.id),
    tag: `admin-order-${order.id}-${event}`,
    // Pagamento confirmado tem canal próprio (não bloqueia atrás de spam);
    // pedido criado usa o canal de pedidos.
    quotaChannel: event === 'paid' || order.needsAdminAttention ? 'payment' : 'order',
  });
}

// Prioridade na fila (regra do Luan): pedido esperando a loja há mais de
// 10 minutos. Clique cai direto naquele pedido na aba Pedidos do admin.
export async function sendAdminQueuePriorityPush(order, waitMinutes) {
  if (!order?.id) return { ok: false, reason: 'pedido_invalido' };
  const customerName = order.customer?.name || 'Cliente';
  const minutes = Math.max(11, Math.floor(Number(waitMinutes) || 0));
  const stateLabel =
    order.status === 'Aguardando Pagamento'
      ? 'dinheiro aguardando confirmação'
      : 'pago aguardando atendimento';
  return sendAdminPush({
    title: `⏰ Prioridade: pedido na fila há ${minutes} min`,
    body: `${order.id} — ${customerName} — ${money(order.total)} (${stateLabel}). Toque para abrir o pedido.`,
    url: adminOrderPushUrl(order.id),
    tag: `admin-order-${order.id}-queue-priority`,
    quotaChannel: 'admin',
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
    url: adminModerationPushUrl('feedbacks', id),
    tag: `admin-feedback-${id || 'novo'}${vote ? '-vote' : ''}`,
    quotaChannel: 'feedback',
  });
}

export async function sendAdminReviewPush({ id, orderId, name, rating, comment, items = [] }) {
  const author = name || 'Cliente';
  const stars = '★'.repeat(Math.max(1, Math.min(5, Number(rating) || 5)));
  const firstItem = Array.isArray(items) && items[0]?.productName ? ` (${items[0].productName})` : '';
  const snippet = String(comment || '').trim().slice(0, 90);
  return sendAdminPush({
    title: `Nova Avaliação ${stars} — ${author}`,
    body: `${orderId}${firstItem}: ${snippet}`,
    url: adminModerationPushUrl('reviews', id),
    tag: `admin-review-${orderId || 'nova'}`,
    quotaChannel: 'feedback',
  });
}

export async function sendRestockPush(flavors) {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  const db = getDb();
  const clients = await getClientSubscriptionDocs(db);
  // Um sabor só: clique abre aquele dindin. Vários: cardápio (assunto geral).
  const restockProductId =
    Array.isArray(flavors) && flavors.length === 1
      ? await findProductIdByName(db, flavors[0])
      : '';

  const names = flavors.map((f) => f.replace(/^dindin\s+(gourmet\s+)?(de\s+)?/i, ''));
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names.at(-1)}` : names[0];

  const sent = await deliverPushToDocs(
    clients,
    {
      title: 'Chegou dindin!',
      body: `Chegou dindin de ${list}`,
      url: productPushUrl(restockProductId),
      tag: 'restock',
    },
    { ttl: 12 * 60 * 60 }
  );

  return { ok: true, sent };
}

// Avisa imediatamente todos os clientes quando um sabor novo é cadastrado ou reativado para venda
export async function sendProductHighlightPush({ name, kind, isCombo = false }) {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  const cleanName = String(name || '').trim();
  if (!cleanName) return { ok: false, reason: 'nome_invalido' };

  const shortName = shortFlavorName(cleanName);
  const db = getDb();
  const clients = await getClientSubscriptionDocs(db);
  const highlightProductId = await findProductIdByName(db, cleanName);

  const isNew = kind === 'new';
  const title = isNew
    ? isCombo
      ? 'Novidade na loja!'
      : 'Sabor novo na loja!'
    : 'Disponível para venda!';
  const body = isNew
    ? isCombo
      ? `Novidade na loja: ${cleanName} acabou de entrar no cardápio! Venha conferir.`
      : `Sabor novo na loja: chegou o dindin de ${shortName}! Venha experimentar.`
    : isCombo
      ? `${cleanName} está disponível para venda! Dê uma olhada na loja para não perder a oportunidade!`
      : `O dindin de ${shortName} está disponível para venda! Dê uma olhada na loja para não perder a oportunidade!`;

  const sent = await deliverPushToDocs(
    clients,
    {
      title,
      body,
      url: productPushUrl(highlightProductId),
      tag: isNew ? 'new-product' : 'product-available',
    },
    { ttl: 12 * 60 * 60 }
  );

  return { ok: true, sent };
}

const LOW_STOCK_TITLES = ['Está acabando!', 'Corra, está acabando!', 'Últimas unidades!'];
const NEAR_END_LIMIT = 10; // até aqui o aviso diz "poucas unidades"
const LOW_STOCK_COOLDOWN_MS = 15 * 60 * 1000; // no máximo 1 broadcast a cada 15 min

// Chamado SEMPRE que um sabor perde unidades (compra ou saída manual do estoque).
// Lê o estoque atual dos sabores informados e avisa apenas OUTROS clientes (nunca o comprador do próprio pedido).
export async function sendLowStockPush({ productIds = [], excludeGuestId = '' } = {}) {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  const ids = Array.from(
    new Set((Array.isArray(productIds) ? productIds : []).filter((id) => typeof id === 'string' && id))
  ).slice(0, 30);
  if (ids.length === 0) return { ok: true, sent: 0, skipped: 'sem_sabores' };

  const db = getDb();
  const snaps = await Promise.all(ids.map((id) => db.collection('products').doc(id).get()));

  const flavors = [];
  for (const snap of snaps) {
    if (!snap.exists) continue;
    const p = snap.data() || {};
    if (!isSimpleFlavor(p) || !p.available) continue;
    flavors.push({
      id: snap.id,
      name: shortFlavorName(p.name),
      stock: Math.max(0, Math.floor(Number(p.stock) || 0)),
    });
  }
  if (flavors.length === 0) return { ok: true, sent: 0, skipped: 'sem_sabores' };

  const remaining = flavors.filter((f) => f.stock > 0);
  const soldOut = flavors.filter((f) => f.stock <= 0);
  const label = (f) => `${f.name} (${f.stock})`;
  const extra = (list, max = 3) =>
    list.length > max
      ? `${joinNames(list.slice(0, max).map(label))} e mais ${list.length - max}`
      : joinNames(list.map(label));

  let title;
  let body;

  if (remaining.length === 1) {
    const { name, stock } = remaining[0];
    title = pick(LOW_STOCK_TITLES);
    body =
      stock === 1
        ? `Resta só 1 unidade do dindin de ${name}! Peça o seu antes que acabe.`
        : stock <= NEAR_END_LIMIT
          ? pick([
              `Restam poucas unidades do dindin de ${name} (${stock}). Peça o seu antes que acabe!`,
              `Só restam ${stock} unidades do dindin de ${name}. Garanta o seu agora!`,
              `O dindin de ${name} está quase esgotando: restam ${stock}. Venha pedir o seu!`,
            ])
          : `Restam apenas ${stock} unidades do dindin de ${name}. Garanta o seu!`;
  } else if (remaining.length > 1) {
    title = pick(LOW_STOCK_TITLES);
    body = `Restam poucas unidades de: ${extra(remaining)}. Peça o seu antes que acabe!`;
  } else {
    title = 'Esgotou!';
    body = `O dindin de ${joinNames(soldOut.map((f) => f.name))} esgotou. Em breve teremos reposição!`;
  }

  if (remaining.length > 0 && soldOut.length > 0) {
    body += ` Esgotou: ${joinNames(soldOut.map((f) => f.name))}.`;
  }

  const clients = await getClientSubscriptionDocs(db, { excludeGuestId });
  if (clients.length === 0) return { ok: true, sent: 0 };

  // Cooldown global: sem isso, cada venda disparava um broadcast novo
  // ("poucas unidades" a todos, sem freio — médio da auditoria).
  const metaRef = db.collection('meta').doc('low_stock_push');
  const now = Date.now();
  const claimed = await db
    .runTransaction(async (tx) => {
      const snap = await tx.get(metaRef);
      const lastSentAt = Number(snap.data()?.lastSentAt || 0);
      if (now - lastSentAt < LOW_STOCK_COOLDOWN_MS) return false;
      tx.set(metaRef, { lastSentAt: now }, { merge: true });
      return true;
    })
    .catch(() => true); // se o controle falhar, não bloqueia o aviso
  if (!claimed) return { ok: true, sent: 0, skipped: 'cooldown' };

  const sent = await deliverPushToDocs(
    clients,
    {
      title,
      body,
      // Clique abre o dindin que está acabando (o primeiro ainda com
      // estoque; se esgotou tudo, o primeiro esgotado).
      url: productPushUrl((remaining[0] || soldOut[0])?.id),
      tag: 'low-stock',
    },
    { ttl: 6 * 60 * 60 }
  );

  return { ok: true, sent };
}

// ---------- Notificações pós-refeição (máximo 2 por dia) ----------
const REVIEW_START_HOUR = 8; // 08:00 (horário de Fortaleza/João Pessoa)
const REVIEW_END_HOUR = 21; // até 20:59
const PROMO_MAX_PER_DAY = 2;

// Horários padrão após café da manhã, almoço e janta (fuso America/Fortaleza)
const MEAL_SLOTS = [
  { id: 'breakfast', label: 'pós-café da manhã', startMinutes: 8 * 60 + 30, endMinutes: 10 * 60 + 30 },
  { id: 'lunch', label: 'pós-almoço', startMinutes: 13 * 60, endMinutes: 15 * 60 },
  { id: 'dinner', label: 'pós-janta', startMinutes: 20 * 60, endMinutes: 21 * 60 + 30 },
];

const MEAL_PLANS = [
  ['breakfast', 'lunch'],
  ['lunch', 'dinner'],
  ['breakfast', 'dinner'],
];

const MEAL_TITLES = {
  breakfast: [
    'Depois do café, que tal um docinho?',
    'Hora do dindin da manhã!',
    'Comece o dia mais doce!',
    'Dindins Gourmet | Sonho Realizado',
  ],
  lunch: [
    'Sobremesa depois do almoço?',
    'Bateu aquela vontade pós-almoço?',
    'Hora da sobremesa geladinha!',
    'Depois do almoço pede um dindin!',
  ],
  dinner: [
    'Sobremesa depois do jantar?',
    'Feche a noite com um dindin!',
    'Bateu vontade de doce à noite?',
    'Seu momento doce da noite chegou!',
  ],
};

const MEAL_BODIES = {
  breakfast: [
    'Depois do café da manhã, um dindin geladinho cai super bem. Peça já o seu!',
    'Já pensou em um dindin de {sabor} de sobremesa hoje? Venha pedir conosco!',
    'Café tomado! Agora só falta um dindin gourmet de {sabor} para adoçar sua manhã.',
    'Que tal garantir seus dindins para o dia todo? Temos {sabor} fresquinho esperando por você!',
  ],
  lunch: [
    'Depois do almoço, nada melhor que um dindin cremoso de sobremesa! Venha pedir o seu.',
    'Hora da sobremesa pós-almoço! Tem dindin de {sabor} geladinho esperando por você.',
    'Almoçou e bateu aquela vontade de doce? Peça agora seu dindin de {sabor}!',
    'Refresque sua tarde depois do almoço com um dindin gourmet de {sabor}!',
  ],
  dinner: [
    'Depois do jantar, você merece uma sobremesa! Peça seu dindin gourmet agora.',
    'Jantou e bateu vontade de doce? O dindin de {sabor} está te esperando!',
    'Feche a noite com chave de ouro: peça um dindin geladinho de {sabor}!',
    'Sobremesa da noite garantida! Temos dindin de {sabor} pronto para você.',
  ],
};

function getFortalezaClock(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = Number(map.hour);
  const minute = Number(map.minute);
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
  };
}

function getActiveMealSlot(minutesOfDay) {
  return (
    MEAL_SLOTS.find(
      (slot) => minutesOfDay >= slot.startMinutes && minutesOfDay < slot.endMinutes
    ) || null
  );
}

// Dispara no máximo 2 notificações por dia, sempre após os horários padrão de refeição
// (café da manhã, almoço e janta). Chamado pelo agendador (.github/workflows/promo-push.yml).
export async function sendPromoPush({ force = false } = {}) {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  const clock = getFortalezaClock();
  const activeSlot = getActiveMealSlot(clock.minutesOfDay);
  if (!force && !activeSlot) {
    return { ok: true, sent: 0, skipped: 'fora_da_janela_refeicao' };
  }

  const slot =
    activeSlot ||
    MEAL_SLOTS.find((s) => clock.minutesOfDay < s.endMinutes) ||
    MEAL_SLOTS[MEAL_SLOTS.length - 1];

  const db = getDb();
  const productsSnap = await db.collection('products').get();
  const flavors = productsSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() || {}) }))
    .filter((p) => isSimpleFlavor(p) && p.available && Number(p.stock) > 0)
    .map((p) => ({ id: p.id, name: shortFlavorName(p.name) }));

  // Sem nenhum sabor disponível não faz sentido chamar o cliente para pedir
  if (flavors.length === 0) return { ok: true, sent: 0, skipped: 'sem_estoque' };

  const clients = await getClientSubscriptionDocs(db);
  if (clients.length === 0) return { ok: true, sent: 0, skipped: 'sem_clientes' };

  const metaRef = db.collection('meta').doc('promo_push');
  const now = Date.now();
  let lastBody = '';

  if (!force) {
    const claim = await db.runTransaction(async (tx) => {
      const snap = await tx.get(metaRef);
      const meta = snap.exists ? snap.data() || {} : {};
      const sameDay = meta.dailyDate === clock.dateKey;
      const dailyCount = sameDay ? Number(meta.dailyCount || 0) : 0;
      const sentSlots = sameDay && Array.isArray(meta.sentSlots) ? meta.sentSlots : [];
      const plannedSlots =
        sameDay && Array.isArray(meta.plannedSlots) && meta.plannedSlots.length === PROMO_MAX_PER_DAY
          ? meta.plannedSlots
          : pick(MEAL_PLANS);

      if (dailyCount >= PROMO_MAX_PER_DAY) {
        return { ok: false, skipped: 'limite_diario' };
      }
      if (sentSlots.includes(slot.id)) {
        return { ok: false, skipped: 'janela_ja_enviada' };
      }

      const slotIndex = MEAL_SLOTS.findIndex((s) => s.id === slot.id);
      const remainingSlotsFromHere = MEAL_SLOTS.length - slotIndex;
      const remainingNeeded = PROMO_MAX_PER_DAY - dailyCount;

      // Segue o plano de 2 refeições do dia, mas compensa na(s) última(s) janela(s) se alguma anterior falhou
      if (!plannedSlots.includes(slot.id) && remainingSlotsFromHere > remainingNeeded) {
        if (!sameDay) {
          tx.set(
            metaRef,
            {
              dailyDate: clock.dateKey,
              dailyCount: 0,
              sentSlots: [],
              plannedSlots,
            },
            { merge: true }
          );
        }
        return { ok: false, skipped: 'fora_do_plano_diario' };
      }

      tx.set(
        metaRef,
        {
          dailyDate: clock.dateKey,
          dailyCount: dailyCount + 1,
          sentSlots: [...sentSlots, slot.id],
          plannedSlots,
          lastSentAt: now,
        },
        { merge: true }
      );
      return { ok: true, lastBody: meta.lastBody || '' };
    });

    if (!claim.ok) {
      return { ok: true, sent: 0, skipped: claim.skipped, meal: slot.id };
    }
    lastBody = claim.lastBody;
  } else {
    const meta = (await metaRef.get()).data() || {};
    lastBody = meta.lastBody || '';
  }

  let pool = MEAL_BODIES[slot.id] || MEAL_BODIES.lunch;
  const withoutRepeat = pool.filter((b) => b !== lastBody);
  if (withoutRepeat.length > 0) pool = withoutRepeat;
  const template = pick(pool);
  const promoFlavor = pick(flavors);
  const body = template.replace('{sabor}', promoFlavor.name);
  const title = pick(MEAL_TITLES[slot.id] || MEAL_TITLES.lunch);

  const sent = await deliverPushToDocs(
    clients,
    // Clique abre o dindin citado na promoção.
    { title, body, url: productPushUrl(promoFlavor.id), tag: 'promo' },
    { ttl: 2 * 60 * 60 }
  );

  if (!force && sent === 0) {
    // Libera a vaga se nenhum aparelho recebeu de fato
    await db
      .runTransaction(async (tx) => {
        const snap = await tx.get(metaRef);
        if (!snap.exists) return;
        const meta = snap.data() || {};
        if (meta.dailyDate !== clock.dateKey) return;
        const nextSentSlots = (Array.isArray(meta.sentSlots) ? meta.sentSlots : []).filter(
          (id) => id !== slot.id
        );
        tx.set(
          metaRef,
          {
            dailyCount: Math.max(0, Number(meta.dailyCount || 1) - 1),
            sentSlots: nextSentSlots,
          },
          { merge: true }
        );
      })
      .catch(() => {});
  } else {
    await metaRef.set({ lastBody: template }, { merge: true }).catch(() => {});
  }

  return { ok: true, sent, meal: slot.id, title, body };
}

// ---------- Lembretes aleatórios e insistentes de avaliação ----------
const REVIEW_FIRST_DELAY_MS = 5 * 60 * 1000; // 5 min após entrega para começar a cobrar
const REVIEW_MIN_GAP_MS = 20 * 60 * 1000;
const REVIEW_MAX_EXTRA_GAP_MS = 45 * 60 * 1000; // intervalo aleatório entre 20 min e 65 min
const REVIEW_MAX_ATTEMPTS = 10; // teto de lembretes por pedido (antes era sem fim)

const REVIEW_REMINDER_TITLES = [
  'Já provou seu dindin? ⭐',
  'Sua avaliação está pendente!',
  'Conta pra gente o que achou! 🍨',
  'De 1 a 5 estrelas, qual a sua nota?',
  'Ei! Ainda estamos esperando sua opinião ⭐',
  'Avalie o seu pedido na Sonho Realizado!',
  'Não esqueça de deixar suas 5 estrelas ⭐',
  'Como estava o seu dindin hoje?',
];

const REVIEW_REMINDER_BODIES = [
  'Ei, {nome}! Já saboreou {sabores}? Toque aqui e avalie seu pedido com estrelas e comentário ⭐',
  'Conta pra gente, {nome}! Que nota você dá para {sabores}? Leva só 10 segundos!',
  'Ainda não vimos sua avaliação de {sabores}, {nome}! Sua opinião ajuda outros clientes 🍨⭐',
  'Psiu, {nome}! Deixa sua nota de 1 a 5 estrelas para {sabores} do pedido {pedido}!',
  'Você pediu {sabores} e ainda não avaliou! Toque aqui para contar o que achou ⭐',
  'Estamos curiosos, {nome}: {sabores} estava irresistível? Deixe seu comentário!',
  'Lembrete amigo: avalie {sabores} agora e compartilhe sua experiência na Sonho Realizado ⭐',
  'Falta só a sua avaliação de {sabores}, {nome}! Toque para dar suas estrelas.',
  'O que achou de {sabores}? Avalie seu pedido {pedido} agora mesmo!',
  'Sua opinião vale muito para nós, {nome}! Avalie {sabores} em poucos segundos ⭐',
];

function summarizeOrderFlavors(order) {
  const items = Array.isArray(order?.items) ? order.items : [];
  const names = items
    .map((it) => shortFlavorName(it?.product?.name))
    .filter(Boolean);
  if (names.length === 0) return 'seus dindins';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} e ${names[1]}`;
  return `${names[0]}, ${names[1]} e mais`;
}

export async function sendReviewReminderPushes({ force = false } = {}) {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  const { hour } = getFortalezaClock();
  if (!force && (hour < REVIEW_START_HOUR || hour >= REVIEW_END_HOUR)) {
    return { ok: true, sent: 0, skipped: 'fora_do_horario' };
  }

  const db = getDb();
  const now = Date.now();
  const snap = await db.collection('orders').where('status', '==', 'Entregue').limit(500).get();

  const dueByGuest = new Map();
  for (const docSnap of snap.docs) {
    const order = docSnap.data() || {};
    const orderId = order.id || docSnap.id;
    const guestId = order.customer?.guestId;
    if (!guestId || order.reviewed === true || isEncomendaOrder(order)) continue;
    if (Number(order.reviewReminderCount || 0) >= REVIEW_MAX_ATTEMPTS) continue;

    const baseDeliveredAt = Number(order.deliveredAt || order.createdAtTimestamp || 0);
    const nextAt = Number(order.reviewReminderNextAt || (baseDeliveredAt + REVIEW_FIRST_DELAY_MS));
    if (!force && now < nextAt) continue;

    const list = dueByGuest.get(guestId) || [];
    list.push({ ref: docSnap.ref, orderId, ...order });
    dueByGuest.set(guestId, list);
  }

  if (dueByGuest.size === 0) {
    return { ok: true, sent: 0, pendingGuests: 0 };
  }

  let totalSent = 0;
  let notifiedGuests = 0;

  for (const [guestId, orders] of dueByGuest.entries()) {
    const subsSnap = await db
      .collection('push_subscriptions')
      .where('guestId', '==', guestId)
      .limit(10)
      .get();
    if (subsSnap.empty) continue;

    const target = pick(orders);
    const firstName =
      String(target.customer?.name || 'Cliente')
        .trim()
        .split(/\s+/)[0] || 'Cliente';
    const flavorsText = summarizeOrderFlavors(target);

    let pool = REVIEW_REMINDER_BODIES;
    const withoutRepeat = pool.filter((b) => b !== target.lastReviewReminderTemplate);
    if (withoutRepeat.length > 0) pool = withoutRepeat;
    const template = pick(pool);

    const title = pick(REVIEW_REMINDER_TITLES);
    const body = template
      .replace(/\{nome\}/g, firstName)
      .replace(/\{sabores\}/g, flavorsText)
      .replace(/\{pedido\}/g, target.orderId);

    // Claim atômico antes de enviar: execuções concorrentes do agendador não
    // duplicam o lembrete (só quem empurra o próximo horário envia).
    const nextDelay = REVIEW_MIN_GAP_MS + Math.floor(Math.random() * REVIEW_MAX_EXTRA_GAP_MS);
    const claimed = await db
      .runTransaction(async (tx) => {
        const snap = await tx.get(target.ref);
        if (!snap.exists) return false;
        const data = snap.data() || {};
        if (data.reviewed === true || isEncomendaOrder(data)) return false;
        if (Number(data.reviewReminderCount || 0) >= REVIEW_MAX_ATTEMPTS) return false;
        const nextAt = Number(
          data.reviewReminderNextAt ||
            Number(data.deliveredAt || data.createdAtTimestamp || 0) + REVIEW_FIRST_DELAY_MS
        );
        if (!force && now < nextAt) return false;
        tx.set(
          target.ref,
          {
            reviewReminderNextAt: now + nextDelay,
            reviewReminderCount: Number(data.reviewReminderCount || 0) + 1,
            lastReviewReminderTemplate: template,
          },
          { merge: true }
        );
        return true;
      })
      .catch(() => false);
    if (!claimed) continue;

    const sent = await deliverPushToDocs(
      subsSnap.docs,
      {
        title,
        body,
        url: reviewReminderPushUrl(target.orderId),
        tag: `review-reminder-${target.orderId}`,
      },
      { ttl: 4 * 60 * 60 }
    );

    if (sent > 0) {
      totalSent += sent;
      notifiedGuests += 1;
    }
  }

  return { ok: true, sent: totalSent, notifiedGuests, pendingGuests: dueByGuest.size };
}
