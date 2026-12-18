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

const PUSH_BATCH_SIZE = 20;

// Envia em lotes paralelos (importante para avisos enviados a todos os clientes).
// ttl (segundos): quanto tempo o aviso ainda vale se o aparelho estiver desligado/sem internet.
async function deliverPushToDocs(docs, payloadObj, { ttl } = {}) {
  const payload = JSON.stringify(payloadObj);
  const options = { timeout: 8000, ...(ttl ? { TTL: ttl } : {}) };
  let sent = 0;

  for (let i = 0; i < docs.length; i += PUSH_BATCH_SIZE) {
    const batch = docs.slice(i, i + PUSH_BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (docSnap) => {
        const sub = docSnap.data()?.subscription;
        if (!sub?.endpoint) return false;
        try {
          await sendNotification(sub, payload, options);
          return true;
        } catch (err) {
          // Remove assinatura expirada ou revogada pelo usuário
          if (err?.statusCode === 404 || err?.statusCode === 410) {
            await docSnap.ref.delete().catch(() => {});
          }
          return false;
        }
      })
    );
    sent += results.filter(Boolean).length;
  }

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

// Aparelhos dos clientes (tudo que não é aparelho de administrador)
async function getClientSubscriptionDocs(db) {
  const snap = await db.collection('push_subscriptions').get();
  return snap.docs.filter((d) => d.data()?.isAdmin !== true);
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

  // Marca entrega para liberar e iniciar lembretes aleatórios e insistentes de avaliação
  if (status === 'Entregue' && order.reviewed !== true) {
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

export async function sendAdminReviewPush({ orderId, name, rating, comment, items = [] }) {
  const author = name || 'Cliente';
  const stars = '★'.repeat(Math.max(1, Math.min(5, Number(rating) || 5)));
  const firstItem = Array.isArray(items) && items[0]?.productName ? ` (${items[0].productName})` : '';
  const snippet = String(comment || '').trim().slice(0, 90);
  return sendAdminPush({
    title: `Nova Avaliação ${stars} — ${author}`,
    body: `${orderId}${firstItem}: ${snippet}`,
    url: '/?reviews=1',
    tag: `admin-review-${orderId || 'nova'}`,
  });
}

export async function sendRestockPush(flavors) {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  const snap = await getDb().collection('push_subscriptions').get();
  const clients = snap.docs.filter((d) => d.data()?.isAdmin !== true);

  const names = flavors.map((f) => f.replace(/^dindin\s+(gourmet\s+)?(de\s+)?/i, ''));
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names.at(-1)}` : names[0];

  const sent = await deliverPushToDocs(
    clients,
    {
      title: 'Chegou dindin!',
      body: `Chegou dindin de ${list}`,
      url: '/',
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
  const clients = await getClientSubscriptionDocs(getDb());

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
      url: '/',
      tag: isNew ? 'new-product' : 'product-available',
    },
    { ttl: 12 * 60 * 60 }
  );

  return { ok: true, sent };
}

const LOW_STOCK_TITLES = ['Está acabando!', 'Corra, está acabando!', 'Últimas unidades!'];
const NEAR_END_LIMIT = 10; // até aqui o aviso diz "poucas unidades"

// Chamado SEMPRE que um sabor perde unidades (compra ou saída manual do estoque).
// Lê o estoque atual dos sabores informados e avisa todos os clientes com notificações ativas.
export async function sendLowStockPush({ productIds = [] } = {}) {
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

  const clients = await getClientSubscriptionDocs(db);
  const sent = await deliverPushToDocs(
    clients,
    { title, body, url: '/', tag: 'low-stock' },
    { ttl: 6 * 60 * 60 }
  );

  return { ok: true, sent };
}

// ---------- Promoções aleatórias ao longo do dia ----------
const PROMO_START_HOUR = 8; // 08:00 (horário de Fortaleza/João Pessoa)
const PROMO_END_HOUR = 21; // até 20:59
const PROMO_MIN_GAP_MS = 60 * 60 * 1000; // no mínimo 1h entre promoções

const PROMO_TITLES = [
  'Venha pedir o seu dindin conosco!',
  'Bateu aquela vontade?',
  'Hora do dindin!',
  'Seu momento doce chegou!',
  'Dindins Gourmet | Sonho Realizado',
  'Que tal um docinho gelado?',
  'Chegou a hora de se mimar!',
  'O dindin está te esperando!',
];

const PROMO_BODIES = [
  'Venha pedir o seu dindin conosco! Geladinho, cremoso e feito com carinho.',
  'Que tal adoçar o seu dia com um dindin gourmet? Faça seu pedido!',
  'Bateu aquela vontade de algo geladinho? Peça já o seu dindin!',
  'O dindin perfeito está esperando por você. Venha pedir o seu!',
  'Dia quente pede dindin gelado. Venha pedir o seu conosco!',
  'Seu momento doce está a um toque de distância. Peça o seu dindin!',
  'Hoje tem dindin fresquinho! Garanta o seu antes que acabe.',
  'Um dindin cai bem a qualquer hora. Venha pedir o seu!',
  'Presenteie você mesmo: peça um dindin gourmet agora!',
  'Chame a família e peça dindins para todo mundo. Venha pedir conosco!',
  'Já provou os nossos sabores hoje? Venha pedir o seu dindin!',
  'Dê uma pausa no dia e saboreie um dindin gourmet. Peça já o seu!',
  'Tem dindin de {sabor} esperando por você. Venha pedir o seu!',
  'Que tal um dindin de {sabor} agora? Peça conosco!',
  'Está com vontade de doce? O dindin de {sabor} está pronto para você!',
  'Dindin de {sabor} geladinho te chamando. Venha pedir o seu conosco!',
];

const hourInFortaleza = (date = new Date()) =>
  Number(
    new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hourCycle: 'h23',
      timeZone: 'America/Fortaleza',
    }).format(date)
  );

// Dispara uma mensagem promocional ALEATÓRIA para todos os clientes com notificações ativas.
// Chamado várias vezes ao dia por um agendador externo (veja .github/workflows/promo-push.yml).
export async function sendPromoPush({ force = false } = {}) {
  if (!ensureVapid()) return { ok: false, reason: 'vapid_nao_configurado' };

  const hour = hourInFortaleza();
  if (!force && (hour < PROMO_START_HOUR || hour >= PROMO_END_HOUR)) {
    return { ok: true, sent: 0, skipped: 'fora_do_horario' };
  }

  const db = getDb();
  const metaRef = db.collection('meta').doc('promo_push');
  const meta = (await metaRef.get()).data() || {};
  if (!force && meta.lastSentAt && Date.now() - meta.lastSentAt < PROMO_MIN_GAP_MS) {
    return { ok: true, sent: 0, skipped: 'intervalo_minimo' };
  }

  const productsSnap = await db.collection('products').get();
  const flavors = productsSnap.docs
    .map((d) => d.data() || {})
    .filter((p) => isSimpleFlavor(p) && p.available && Number(p.stock) > 0)
    .map((p) => shortFlavorName(p.name));

  // Sem nenhum sabor disponível não faz sentido chamar o cliente para pedir
  if (flavors.length === 0) return { ok: true, sent: 0, skipped: 'sem_estoque' };

  let pool = PROMO_BODIES;
  const withoutRepeat = pool.filter((b) => b !== meta.lastBody);
  if (withoutRepeat.length > 0) pool = withoutRepeat;
  const template = pick(pool);
  const body = template.replace('{sabor}', pick(flavors));
  const title = pick(PROMO_TITLES);

  const clients = await getClientSubscriptionDocs(db);
  const sent = await deliverPushToDocs(
    clients,
    { title, body, url: '/', tag: 'promo' },
    { ttl: 2 * 60 * 60 }
  );

  await metaRef.set({ lastSentAt: Date.now(), lastBody: template }, { merge: true });
  return { ok: true, sent, title, body };
}

// ---------- Lembretes aleatórios e insistentes de avaliação ----------
const REVIEW_FIRST_DELAY_MS = 5 * 60 * 1000; // 5 min após entrega para começar a cobrar
const REVIEW_MIN_GAP_MS = 20 * 60 * 1000;
const REVIEW_MAX_EXTRA_GAP_MS = 45 * 60 * 1000; // intervalo aleatório entre 20 min e 65 min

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

  const hour = hourInFortaleza();
  if (!force && (hour < PROMO_START_HOUR || hour >= PROMO_END_HOUR)) {
    return { ok: true, sent: 0, skipped: 'fora_do_horario' };
  }

  const db = getDb();
  const now = Date.now();
  const snap = await db.collection('orders').where('status', '==', 'Entregue').get();

  const dueByGuest = new Map();
  for (const docSnap of snap.docs) {
    const order = docSnap.data() || {};
    const orderId = order.id || docSnap.id;
    const guestId = order.customer?.guestId;
    if (!guestId || order.reviewed === true) continue;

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

    const sent = await deliverPushToDocs(
      subsSnap.docs,
      {
        title,
        body,
        url: `/?reviews=1&orderId=${encodeURIComponent(target.orderId)}`,
        tag: `review-reminder-${target.orderId}`,
      },
      { ttl: 4 * 60 * 60 }
    );

    if (sent > 0) {
      totalSent += sent;
      notifiedGuests += 1;
      const nextDelay = REVIEW_MIN_GAP_MS + Math.floor(Math.random() * REVIEW_MAX_EXTRA_GAP_MS);
      await target.ref
        .set(
          {
            reviewReminderNextAt: now + nextDelay,
            reviewReminderCount: Number(target.reviewReminderCount || 0) + 1,
            lastReviewReminderTemplate: template,
          },
          { merge: true }
        )
        .catch(() => {});
    }
  }

  return { ok: true, sent: totalSent, notifiedGuests, pendingGuests: dueByGuest.size };
}
