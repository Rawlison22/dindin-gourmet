// Encomenda para festa/evento (mini/baby, ~5 cm) — modalidade separada do
// carrinho comum: NÃO debita estoque de produtos, não usa cupom e o valor
// cobrado agora é 50% (sinal, restante na entrega) ou 100%, à escolha do
// cliente. Preços/regras informados pelo Luan (2026-12-26): fruta R$ 2,00,
// gourmet R$ 2,50, acima de 20 unidades 5 de cada sabor e 4 sabores, com
// tagzinha; caixa de isopor tem taxa (isenta ao devolver) e a entrega é à
// combinar — como os valores da caixa/entrega não foram tabelados, eles NÃO
// entram no total cobrado aqui; ficam registrados para a loja combinar.
import crypto from 'node:crypto';
import { OrderError, PAYMENT_TTL_MS, validateWhatsapp } from './_stock.js';

export const MINI_FLAVORS = [
  { id: 'acerola', name: 'Acerola', kind: 'fruta', priceCents: 200 },
  { id: 'manga', name: 'Manga', kind: 'fruta', priceCents: 200 },
  { id: 'tamarindo', name: 'Tamarindo', kind: 'fruta', priceCents: 200 },
  { id: 'delicia-de-abacaxi', name: 'Delícia de Abacaxi', kind: 'fruta', priceCents: 200 },
  { id: 'mousse-de-limao', name: 'Mousse de Limão', kind: 'fruta', priceCents: 200 },
  { id: 'mousse-de-maracuja', name: 'Mousse de Maracujá', kind: 'fruta', priceCents: 200 },
  { id: 'ninho-com-nutela', name: 'Ninho com Nutela', kind: 'gourmet', priceCents: 250 },
  { id: 'ninho-com-morango', name: 'Ninho com Morango', kind: 'gourmet', priceCents: 250 },
  { id: 'iogurte-com-morango', name: 'Iogurte com Morango', kind: 'gourmet', priceCents: 250 },
  { id: 'oreo', name: 'Oreo', kind: 'gourmet', priceCents: 250 },
  { id: 'pudim', name: 'Pudim', kind: 'gourmet', priceCents: 250 },
  { id: 'churros-com-doce-de-leite', name: 'Churros com Doce de Leite', kind: 'gourmet', priceCents: 250 },
];
const FLAVOR_BY_ID = new Map(MINI_FLAVORS.map((f) => [f.id, f]));
export const ENCOMENDA_MIN_UNITS = 20;
export const ENCOMENDA_MAX_UNITS = 1000;
export const ENCOMENDA_MAX_FLAVORS = 4;

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Valida e precifica a encomenda. Função pura (testável): devolve linhas,
// total e valor devido agora, ou lança OrderError com mensagem clara.
export function priceEncomenda(raw, { now = Date.now() } = {}) {
  const e = raw?.encomenda || {};
  const payPlan = e.payPlan === 'full' ? 'full' : e.payPlan === 'half' ? 'half' : null;
  if (!payPlan) throw new OrderError('Escolha pagar 50% agora ou o valor inteiro.');
  const paymentMethod = ['pix', 'credit_card', 'cash'].includes(raw?.paymentMethod)
    ? raw.paymentMethod
    : null;
  if (!paymentMethod) throw new OrderError('Forma de pagamento inválida.');

  const eventDate = str(e.eventDate, 10);
  const eventTime = str(e.eventTime, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
    throw new OrderError('Informe a data da festa/evento.');
  }
  if (eventTime && !/^\d{2}:\d{2}$/.test(eventTime)) {
    throw new OrderError('Informe o horário do evento no formato HH:MM ou deixe em branco.');
  }
  const eventMs = Date.parse(`${eventDate}T${eventTime || '12:00'}:00-03:00`);
  if (!Number.isFinite(eventMs) || eventMs < now - 60 * 60 * 1000) {
    throw new OrderError('A data da festa/evento já passou. Escolha uma data futura.');
  }
  if (eventMs > now + 365 * 24 * 60 * 60 * 1000) {
    throw new OrderError('Data muito distante. Fale com a loja para encomendas com mais de 1 ano.');
  }

  const rawFlavors = Array.isArray(e.flavors) ? e.flavors : [];
  const byId = new Map();
  for (const line of rawFlavors) {
    const flavor = FLAVOR_BY_ID.get(str(line?.flavorId, 60));
    const qty = Number(line?.quantity);
    if (!flavor || !Number.isInteger(qty) || qty < 0 || qty > ENCOMENDA_MAX_UNITS) {
      throw new OrderError('Sabor ou quantidade inválida na encomenda.');
    }
    if (qty === 0) continue;
    if (qty % 5 !== 0) {
      throw new OrderError(`${flavor.name}: a quantidade vai de 5 em 5 unidades.`);
    }
    byId.set(flavor.id, (byId.get(flavor.id) || 0) + qty);
  }
  const lines = [...byId.entries()].map(([id, quantity]) => ({
    flavor: FLAVOR_BY_ID.get(id),
    quantity,
  }));
  const totalUnits = lines.reduce((a, l) => a + l.quantity, 0);
  if (lines.length === 0 || totalUnits < ENCOMENDA_MIN_UNITS) {
    throw new OrderError(`Encomenda mínima de ${ENCOMENDA_MIN_UNITS} mini dindins.`);
  }
  if (totalUnits > ENCOMENDA_MAX_UNITS) {
    throw new OrderError('Quantidade acima do limite por encomenda. Fale com a loja.');
  }
  if (lines.length > ENCOMENDA_MAX_FLAVORS) {
    throw new OrderError(`Escolha até ${ENCOMENDA_MAX_FLAVORS} sabores por encomenda.`);
  }

  const fulfillment = e.fulfillment === 'delivery' ? 'delivery' : e.fulfillment === 'pickup' ? 'pickup' : null;
  if (!fulfillment) throw new OrderError('Escolha entrega ou retirada da encomenda.');
  const address = str(e.address, 240);
  const complement = str(e.complement, 80);
  if (fulfillment === 'delivery' && address.length < 8) {
    throw new OrderError('Informe o endereço de entrega da encomenda.');
  }

  const totalCents = lines.reduce((a, l) => a + l.flavor.priceCents * l.quantity, 0);
  const dueNowCents = payPlan === 'full' ? totalCents : Math.round(totalCents / 2);
  return {
    payPlan,
    paymentMethod,
    eventDate,
    eventTime,
    lines,
    totalUnits,
    totalCents,
    dueNowCents,
    balanceCents: totalCents - dueNowCents,
    fulfillment,
    address,
    complement,
    tagText: str(e.tagText, 80),
    styrofoamBox: e.styrofoamBox === true,
    notes: str(e.notes, 300),
  };
}

// Cria a encomenda na coleção orders (kind:'encomenda'), sem tocar em
// produtos/estoque/cupom. Idempotente por orderId + hash do conteúdo.
export async function placeEncomenda(db, raw, { guestId, now = Date.now() } = {}) {
  const orderId = str(raw?.orderId, 48);
  if (!/^PED-[A-Za-z0-9_-]{3,40}$/.test(orderId)) throw new OrderError('Pedido inválido.');
  const idempotencyKey = str(raw?.idempotencyKey, 128);
  if (idempotencyKey && !/^[A-Za-z0-9_:-]{8,128}$/.test(idempotencyKey)) {
    throw new OrderError('Pedido inválido.');
  }
  const name = str(raw?.customer?.name, 120);
  const whatsapp = validateWhatsapp(raw?.customer?.whatsapp);
  if (!name) throw new OrderError('Preencha seu nome.');
  if (!whatsapp.ok) throw new OrderError(whatsapp.error);
  if (!/^[A-Za-z0-9_-]{3,64}$/.test(String(guestId || ''))) {
    throw new OrderError('Sessão inválida. Recarregue a página e tente de novo.');
  }
  const priced = priceEncomenda(raw, { now });
  const hash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        kind: 'encomenda',
        guestId,
        whatsapp: whatsapp.digits,
        lines: priced.lines.map((l) => [l.flavor.id, l.quantity]).sort(),
        eventDate: priced.eventDate,
        eventTime: priced.eventTime,
        payPlan: priced.payPlan,
        paymentMethod: priced.paymentMethod,
        fulfillment: priced.fulfillment,
      })
    )
    .digest('hex');
  const idempotencyKeyHash = idempotencyKey
    ? crypto.createHash('sha256').update(idempotencyKey).digest('hex')
    : '';
  const orderRef = db.collection('orders').doc(orderId);
  const storeRef = db.collection('settings').doc('store');
  const idempotencyRef = idempotencyKeyHash
    ? db.collection('idempotency_keys').doc(idempotencyKeyHash)
    : null;
  const online = priced.paymentMethod !== 'cash';

  return db.runTransaction(async (tx) => {
    if (idempotencyRef) {
      const keySnap = await tx.get(idempotencyRef);
      if (keySnap.exists) {
        const keyData = keySnap.data() || {};
        if (keyData.payloadHash !== hash || !keyData.orderId) {
          throw new OrderError(
            'Esta encomenda já foi enviada com dados diferentes. Confira em Meus Pedidos antes de tentar de novo.',
            'id_conflict'
          );
        }
        const priorSnap = await tx.get(db.collection('orders').doc(String(keyData.orderId)));
        if (!priorSnap.exists || ['Cancelado', 'Expirado'].includes(priorSnap.data()?.status)) {
          throw new OrderError(
            'Esta encomenda já foi encerrada. Gere uma nova para tentar de novo.',
            'id_conflict'
          );
        }
        return { ...priorSnap.data(), id: String(keyData.orderId), idempotentReplay: true };
      }
    }
    const existingSnap = await tx.get(orderRef);
    if (existingSnap.exists) {
      const existing = existingSnap.data() || {};
      if (existing.idempotencyHash === hash && !['Cancelado', 'Expirado'].includes(existing.status)) {
        return { ...existing, id: orderId, idempotentReplay: true };
      }
      throw new OrderError(
        'Número de pedido repetido ou já encerrado. Gere um novo pedido para tentar de novo.',
        'id_conflict'
      );
    }
    const storeSnap = await tx.get(storeRef);
    if (storeSnap.exists && storeSnap.data()?.open === false) {
      const msg = str(storeSnap.data()?.closedMessage, 240) || 'A loja está fechada no momento.';
      throw new OrderError(msg, 'store_closed');
    }

    const items = priced.lines.map(({ flavor, quantity }) => ({
      product: {
        id: `mini-${flavor.id}`,
        name: `Mini ${flavor.name} (${flavor.kind === 'fruta' ? 'fruta' : 'gourmet'})`,
        description: 'Mini dindin de encomenda para festa/evento (~5 cm)',
        price: flavor.priceCents / 100,
        image: '',
        available: true,
        category: 'Encomenda',
      },
      quantity,
    }));
    const order = {
      id: orderId,
      kind: 'encomenda',
      customer: {
        guestId,
        name,
        whatsapp: whatsapp.formatted,
        cep: '',
        street: priced.fulfillment === 'delivery' ? priced.address : 'Retirada no local — Cond. Bosque Tropical',
        neighborhood: priced.fulfillment === 'delivery' ? '' : 'Muçumago',
        city: 'João Pessoa - PB',
        number: priced.fulfillment === 'delivery' ? '' : 'Retirada',
        complement: priced.complement,
        distanceKm: 0,
        pickup: priced.fulfillment === 'pickup',
        deliveryMode: priced.fulfillment === 'pickup' ? 'pickup' : 'scheduled',
        scheduledDate: priced.eventDate,
        ...(priced.eventTime ? { scheduledTime: priced.eventTime } : {}),
      },
      items,
      subtotal: priced.totalCents / 100,
      deliveryFee: 0,
      deliveryMode: priced.fulfillment === 'pickup' ? 'pickup' : 'scheduled',
      scheduledDate: priced.eventDate,
      ...(priced.eventTime ? { scheduledTime: priced.eventTime } : {}),
      total: priced.totalCents / 100,
      paymentMethod: priced.paymentMethod,
      status: 'Aguardando Pagamento',
      createdAt: new Date(now).toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'America/Fortaleza',
      }),
      createdAtTimestamp: now,
      stockDebited: false,
      idempotencyHash: hash,
      ...(idempotencyKeyHash ? { idempotencyKeyHash } : {}),
      // Online: o link do sinal/total vence como um pedido comum; vencido sem
      // pagar, expira sem devolver estoque (não houve baixa). Dinheiro: a loja
      // confirma o recebimento do sinal — prazo maior que o do pedido comum,
      // porque encomenda é para data futura e não trava estoque.
      expiresAt: online ? now + PAYMENT_TTL_MS : now + 24 * 60 * 60 * 1000,
      ...(online
        ? { checkoutLinkState: 'pending' }
        : { cashConfirmationPending: true, cashConfirmBy: now + 24 * 60 * 60 * 1000 }),
      encomenda: {
        eventDate: priced.eventDate,
        eventTime: priced.eventTime,
        totalUnits: priced.totalUnits,
        flavors: priced.lines.map(({ flavor, quantity }) => ({
          flavorId: flavor.id,
          name: flavor.name,
          kind: flavor.kind,
          unitPrice: flavor.priceCents / 100,
          quantity,
        })),
        tagText: priced.tagText,
        styrofoamBox: priced.styrofoamBox,
        fulfillment: priced.fulfillment,
        address: priced.address,
        complement: priced.complement,
        notes: priced.notes,
        payPlan: priced.payPlan,
        totalCents: priced.totalCents,
        dueNowCents: priced.dueNowCents,
        balanceCents: priced.balanceCents,
        paidCents: 0,
      },
    };
    if (idempotencyRef) {
      tx.create(idempotencyRef, { orderId, payloadHash: hash, createdAtTimestamp: now });
    }
    tx.create(orderRef, order);
    return order;
  });
}
