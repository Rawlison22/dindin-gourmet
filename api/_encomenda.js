// Encomenda para festa/evento (mini/baby, ~5 cm) — modalidade separada do
// carrinho comum: NÃO debita estoque de produtos, não usa cupom e o valor
// cobrado agora é 50% (sinal, restante na entrega) ou 100%, à escolha do
// cliente. Preços/regras informados pelo Luan (2026-12-26): fruta R$ 2,00,
// gourmet R$ 2,50, acima de 20 unidades 5 de cada sabor e 4 sabores.
// Caixas (correção do Luan em 2026-12-28): "Não quero ficar com as caixas"
// = devolução obrigatória no mesmo estado; "Quero caixas personalizadas" =
// compra, escolhendo tamanho (pequena/média/grande) e quantidade, e só aí a
// tag personalizada fica disponível. Valores das caixas personalizadas
// aprovados pelo Luan em 2026-12-28, com personalização inclusa: pequena
// R$ 39,90, média R$ 49,90, grande R$ 69,90 (mesma tabela em
// src/services/encomenda.ts), somando no total/sinal/saldo. Entrega só
// flash (mesmo cálculo do dindin normal, recalculado no servidor em
// place-order.js e passado como shipping) ou retirada sem taxa.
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
export const BOX_SIZES = [
  { id: 'pequena', name: 'Caixa pequena', priceCents: 3990 },
  { id: 'media', name: 'Caixa média', priceCents: 4990 },
  { id: 'grande', name: 'Caixa grande', priceCents: 6990 },
];
const BOX_BY_ID = new Map(BOX_SIZES.map((b) => [b.id, b]));
export const BOX_RETURN_NOTICE =
  'É obrigatória a devolução das caixas no mesmo estado em que foram entregues.';
export const ENCOMENDA_MIN_UNITS = 20;
export const ENCOMENDA_MAX_UNITS = 1000;
export const ENCOMENDA_MAX_FLAVORS = 4;
// Teto de caixas compradas: por tamanho e no total (soma dos tetos dos
// tamanhos). Linhas duplicadas do mesmo tamanho somam ANTES do teto.
export const ENCOMENDA_MAX_BOXES_PER_SIZE = 200;
export const ENCOMENDA_MAX_BOXES_TOTAL = ENCOMENDA_MAX_BOXES_PER_SIZE * BOX_SIZES.length;
// Teto da foto de referência (data URL): ~195 KB de imagem, bem abaixo do
// limite de 1 MB do documento da encomenda no Firestore.
export const REFERENCE_IMAGE_MAX_CHARS = 260_000;

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Valida e precifica a encomenda. Função pura (testável): devolve linhas,
// total e valor devido agora, ou lança OrderError com mensagem clara.
export function priceEncomenda(raw, { now = Date.now(), shipping = null } = {}) {
  const e = raw?.encomenda || {};
  const payPlan = e.payPlan === 'full' ? 'full' : e.payPlan === 'half' ? 'half' : null;
  if (!payPlan) throw new OrderError('Escolha pagar 50% agora ou o valor inteiro.');
  // Encomenda só no Pix ou cartão (regra do Luan, 2026-12-28): dinheiro é
  // recusado aqui no servidor, mesmo vindo de payload direto/página antiga.
  if (raw?.paymentMethod === 'cash') {
    throw new OrderError('Encomenda só aceita Pix ou cartão. Escolha Pix ou cartão para continuar.');
  }
  const paymentMethod = ['pix', 'credit_card'].includes(raw?.paymentMethod)
    ? raw.paymentMethod
    : null;
  if (!paymentMethod) throw new OrderError('Forma de pagamento inválida. Escolha Pix ou cartão.');

  const eventDate = str(e.eventDate, 10);
  const eventTime = str(e.eventTime, 5);
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(eventDate);
  if (!dateMatch) {
    throw new OrderError('Informe a data da festa/evento.');
  }
  // Data que não existe no calendário (31/02) é recusada: Date.parse
  // normalizaria para março em silêncio.
  const [year, month, day] = dateMatch.slice(1).map(Number);
  const roundTrip = new Date(Date.UTC(year, month - 1, day));
  if (
    roundTrip.getUTCFullYear() !== year ||
    roundTrip.getUTCMonth() !== month - 1 ||
    roundTrip.getUTCDate() !== day
  ) {
    throw new OrderError('Essa data não existe. Confira o dia da festa/evento.');
  }
  if (eventTime) {
    const timeMatch = /^(\d{2}):(\d{2})$/.exec(eventTime);
    if (!timeMatch || Number(timeMatch[1]) > 23 || Number(timeMatch[2]) > 59) {
      throw new OrderError('Horário inválido. Informe o horário do evento no formato HH:MM (00:00 a 23:59) ou deixe em branco.');
    }
  }
  const eventMs = Date.parse(`${eventDate}T${eventTime || '12:00'}:00-03:00`);
  // Sem horário, a festa de HOJE vale até o fim do dia (não vence ao meio-dia).
  const eventDeadlineMs = eventTime
    ? eventMs + 60 * 60 * 1000
    : Date.parse(`${eventDate}T23:59:59-03:00`);
  if (!Number.isFinite(eventMs) || eventDeadlineMs < now) {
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

  // Caixas: comprar personalizadas libera tamanho/quantidade e a tag;
  // não ficar com elas = devolução obrigatória no mesmo estado.
  // Payload antigo (styrofoamBox boolean, sem boxOption) cai em devolução;
  // boxOption presente mas desconhecido é recusado, nunca vira devolução
  // em silêncio (o cliente pode ter escolhido comprar as caixas).
  if (
    e.boxOption !== undefined &&
    e.boxOption !== null &&
    e.boxOption !== '' &&
    e.boxOption !== 'buy' &&
    e.boxOption !== 'return'
  ) {
    throw new OrderError('Escolha se quer ficar com as caixas personalizadas ou devolvê-las.');
  }
  const boxOption = e.boxOption === 'buy' ? 'buy' : 'return';
  const boxes = [];
  let boxesCents = 0;
  let boxesPricePending = false;
  if (boxOption === 'buy') {
    const bySize = new Map();
    for (const line of Array.isArray(e.boxes) ? e.boxes : []) {
      const size = BOX_BY_ID.get(str(line?.sizeId, 30));
      const qty = Number(line?.quantity);
      if (!size || !Number.isInteger(qty) || qty < 0 || qty > ENCOMENDA_MAX_BOXES_PER_SIZE) {
        throw new OrderError('Tamanho ou quantidade de caixa inválida.');
      }
      if (qty === 0) continue;
      bySize.set(size.id, (bySize.get(size.id) || 0) + qty);
    }
    // Duplicadas somam: o teto vale para o total por tamanho e para o
    // total de caixas, não por linha do payload.
    let totalBoxes = 0;
    for (const [id, quantity] of bySize) {
      if (quantity > ENCOMENDA_MAX_BOXES_PER_SIZE) {
        throw new OrderError(
          `Quantidade de ${BOX_BY_ID.get(id).name.toLowerCase()} acima do limite por encomenda. Fale com a loja.`
        );
      }
      totalBoxes += quantity;
    }
    if (totalBoxes > ENCOMENDA_MAX_BOXES_TOTAL) {
      throw new OrderError('Quantidade de caixas acima do limite por encomenda. Fale com a loja.');
    }
    for (const [id, quantity] of bySize) {
      const size = BOX_BY_ID.get(id);
      boxes.push({ size, quantity });
      if (size.priceCents == null) boxesPricePending = true;
      else boxesCents += size.priceCents * quantity;
    }
    if (boxes.length === 0) {
      throw new OrderError('Escolha o tamanho e a quantidade das caixas personalizadas.');
    }
  }
  // Tag personalizada só com compra das caixas.
  const tagText = boxOption === 'buy' ? str(e.tagText, 80) : '';
  // Foto de referência da personalização (opcional, só com caixas
  // personalizadas): o cliente envia data URL comprimida no aparelho
  // (Storage inativo; nenhum segredo envolvido). O servidor valida tipo,
  // tamanho e assinatura real do arquivo — nada de URL externa nem HTML.
  let referenceImage = '';
  if (boxOption === 'buy' && typeof e.referenceImage === 'string' && e.referenceImage.trim()) {
    const candidate = e.referenceImage.trim();
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(candidate);
    if (!match || candidate.length > REFERENCE_IMAGE_MAX_CHARS) {
      throw new OrderError(
        'A foto de referência está inválida ou grande demais. Envie uma foto JPG ou PNG menor, ou remova a foto para continuar.'
      );
    }
    const bytes = Buffer.from(match[2].slice(0, 24), 'base64');
    const signatureOk =
      match[1] === 'jpeg'
        ? bytes[0] === 0xff && bytes[1] === 0xd8
        : match[1] === 'png'
          ? bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
          : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    if (!signatureOk) {
      throw new OrderError(
        'A foto de referência está inválida. Envie uma foto JPG ou PNG, ou remova a foto para continuar.'
      );
    }
    referenceImage = candidate;
  }

  // Entrega só flash (mesma base do dindin normal) ou retirada.
  // 'delivery' é o formato antigo do payload: trata como flash.
  const fulfillment =
    e.fulfillment === 'flash' || e.fulfillment === 'delivery'
      ? 'flash'
      : e.fulfillment === 'pickup'
        ? 'pickup'
        : null;
  if (!fulfillment) throw new OrderError('Escolha entrega flash ou retirada da encomenda.');
  // Complemento é do endereço de entrega: na retirada não vai para o pedido.
  const complement = fulfillment === 'flash' ? str(e.complement, 80) : '';
  let deliveryFeeCents = 0;
  let distanceKm = 0;
  let address = '';
  let cep = '';
  let number = '';
  let street = '';
  let neighborhood = '';
  let city = '';
  let flashEstimateMin;
  let flashEstimateMax;
  let trafficRatio;
  if (fulfillment === 'flash') {
    cep = str(e.cep, 12).replace(/\D/g, '');
    number = str(e.number, 20);
    street = str(e.street, 160);
    neighborhood = str(e.neighborhood, 100);
    city = str(e.city, 100);
    // Payload antigo só tinha endereço livre: aceita como rua para não
    // quebrar cliente com a página antiga em cache (frete vem do servidor).
    if (!street && str(e.address, 240).length >= 8) street = str(e.address, 240);
    if (cep.length !== 8 && !shipping) {
      throw new OrderError('Informe o CEP da entrega flash da encomenda.');
    }
    if (!number && !shipping) throw new OrderError('Informe o número do endereço de entrega.');
    if (!street && !shipping) throw new OrderError('Informe a rua da entrega da encomenda.');
    if (shipping) {
      // Frete e endereço resolvidos pelo servidor (calculateShippingOnServer,
      // mesma base do checkout normal) — nunca o valor declarado pelo cliente.
      deliveryFeeCents = Math.max(0, Math.round(Number(shipping.feeCents) || 0));
      distanceKm = Math.round((Number(shipping.distanceKm) || 0) * 10) / 10;
      cep = str(shipping.cep, 12).replace(/\D/g, '') || cep;
      street = str(shipping.street, 160) || street;
      neighborhood = str(shipping.neighborhood, 100) || neighborhood;
      city = str(shipping.city, 100) || city;
      if (Number.isFinite(Number(shipping.flashEstimateMin))) {
        flashEstimateMin = Number(shipping.flashEstimateMin);
      }
      if (Number.isFinite(Number(shipping.flashEstimateMax))) {
        flashEstimateMax = Number(shipping.flashEstimateMax);
      }
      if (Number.isFinite(Number(shipping.trafficRatio))) {
        trafficRatio = Number(shipping.trafficRatio);
      }
    }
    address = [street, number].filter(Boolean).join(', ');
  }

  const itemsCents = lines.reduce((a, l) => a + l.flavor.priceCents * l.quantity, 0);
  const totalCents = itemsCents + boxesCents + deliveryFeeCents;
  const dueNowCents = payPlan === 'full' ? totalCents : Math.round(totalCents / 2);
  return {
    payPlan,
    paymentMethod,
    eventDate,
    eventTime,
    lines,
    totalUnits,
    itemsCents,
    boxesCents,
    boxesPricePending,
    deliveryFeeCents,
    totalCents,
    dueNowCents,
    balanceCents: totalCents - dueNowCents,
    fulfillment,
    address,
    cep,
    number,
    street,
    neighborhood,
    city,
    distanceKm,
    flashEstimateMin,
    flashEstimateMax,
    trafficRatio,
    complement,
    tagText,
    referenceImage,
    boxOption,
    boxes,
    notes: str(e.notes, 300),
  };
}

// Cria a encomenda na coleção orders (kind:'encomenda'), sem tocar em
// produtos/estoque/cupom. Idempotente por orderId + hash do conteúdo.
export async function placeEncomenda(db, raw, { guestId, now = Date.now(), shipping = null } = {}) {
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
  const priced = priceEncomenda(raw, { now, shipping });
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
        boxOption: priced.boxOption,
        boxes: priced.boxes.map((b) => [b.size.id, b.quantity]).sort(),
        tagText: priced.tagText,
        referenceImageHash: priced.referenceImage
          ? crypto.createHash('sha256').update(priced.referenceImage).digest('hex')
          : '',
        cep: priced.cep,
        number: priced.number,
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
        cep: priced.cep,
        street:
          priced.fulfillment === 'flash'
            ? priced.street
            : 'Retirada no local — Cond. Bosque Tropical',
        neighborhood: priced.fulfillment === 'flash' ? priced.neighborhood : 'Muçumago',
        city: priced.city || 'João Pessoa - PB',
        number: priced.fulfillment === 'flash' ? priced.number : 'Retirada',
        complement: priced.complement,
        distanceKm: priced.distanceKm,
        pickup: priced.fulfillment === 'pickup',
        deliveryMode: priced.fulfillment,
        scheduledDate: priced.eventDate,
        ...(priced.eventTime ? { scheduledTime: priced.eventTime } : {}),
      },
      items,
      subtotal: priced.itemsCents / 100,
      deliveryFee: priced.deliveryFeeCents / 100,
      deliveryMode: priced.fulfillment,
      ...(priced.flashEstimateMin !== undefined
        ? { flashEstimateMin: priced.flashEstimateMin }
        : {}),
      ...(priced.flashEstimateMax !== undefined
        ? { flashEstimateMax: priced.flashEstimateMax }
        : {}),
      ...(priced.trafficRatio !== undefined ? { trafficRatio: priced.trafficRatio } : {}),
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
      // Pix/cartão: o link do sinal/total vence como um pedido comum;
      // vencido sem pagar, expira sem devolver estoque (não houve baixa).
      expiresAt: now + PAYMENT_TTL_MS,
      checkoutLinkState: 'pending',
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
        ...(priced.referenceImage ? { referenceImage: priced.referenceImage } : {}),
        boxOption: priced.boxOption,
        boxes: priced.boxes.map(({ size, quantity }) => ({
          sizeId: size.id,
          name: size.name,
          quantity,
          unitPriceCents: size.priceCents,
        })),
        boxesCents: priced.boxesCents,
        boxesPricePending: priced.boxesPricePending,
        ...(priced.boxOption === 'return' ? { boxReturnNotice: BOX_RETURN_NOTICE } : {}),
        fulfillment: priced.fulfillment,
        address: priced.address,
        cep: priced.cep,
        number: priced.number,
        street: priced.street,
        neighborhood: priced.neighborhood,
        city: priced.city,
        distanceKm: priced.distanceKm,
        deliveryFeeCents: priced.deliveryFeeCents,
        complement: priced.complement,
        notes: priced.notes,
        payPlan: priced.payPlan,
        itemsCents: priced.itemsCents,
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
