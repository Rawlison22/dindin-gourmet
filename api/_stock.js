import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { MAX_DELIVERY_DISTANCE_KM, validateScheduledWindow } from './_shipping.js';

export class OrderError extends Error {
  constructor(message, code = 'invalid') {
    super(message);
    this.code = code;
  }
}

const PAYMENTS = ['pix', 'credit_card', 'cash'];
export const PAYMENT_TTL_MS = 15 * 60 * 1000;
// Pedido em dinheiro nasce "Aguardando Pagamento" (aguardando confirmação da
// loja) com expiração: se o admin não confirmar (mover para "Pedido Recebido")
// dentro do prazo, o sweep expira e devolve estoque/cupom. Isso impede que um
// pedido falso em dinheiro trave o estoque para sempre (A2/D2). O prazo é de
// no máximo CASH_TTL_MS a partir da criação, MESMO para entrega agendada para
// daqui a dias: confirmar é ato da loja, não depende da data de entrega.
export const CASH_TTL_MS = 2 * 60 * 60 * 1000;
export const MAX_ORDER_LINES = 50;
export const MAX_TOTAL_ITEMS = 100;
// Dinheiro não tem pagamento conferido: teto menor que o geral para um pedido
// falso travar menos estoque (D2/N3). Online continua até MAX_TOTAL_ITEMS.
export const MAX_CASH_ITEMS = 50;
const MAX_DEMAND_UNITS = 500;

export const normalizeCouponCode = (v) =>
  typeof v === 'string'
    ? v.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24)
    : '';

// DDDs brasileiros válidos.
const VALID_DDDS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35,
  37, 38, 41, 42, 43, 44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64,
  65, 66, 67, 68, 69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88,
  89, 91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

// Valida WhatsApp brasileiro de verdade: 10-11 dígitos (com DDD válido),
// celular de 11 dígitos começando com 9. Aceita prefixo +55 e 0 de operadora.
// Retorna { ok, digits (só DDD+número), formatted } ou { ok:false, error }.
export function validateWhatsapp(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    digits = digits.slice(2);
  }
  if (digits.startsWith('0') && (digits.length === 11 || digits.length === 12)) {
    digits = digits.slice(1);
  }
  const fail = { ok: false, error: 'Informe um WhatsApp válido com DDD (ex.: (83) 99999-9999).' };
  if (digits.length !== 10 && digits.length !== 11) return fail;
  const ddd = Number(digits.slice(0, 2));
  if (!VALID_DDDS.has(ddd)) return fail;
  const subscriber = digits.slice(2);
  if (digits.length === 11 && !subscriber.startsWith('9')) return fail;
  if (digits.length === 10 && !/^[2-9]/.test(subscriber)) return fail;
  if (/^(\d)\1+$/.test(subscriber)) return fail;
  const formatted =
    digits.length === 11
      ? `(${digits.slice(0, 2)}) ${subscriber.slice(0, 5)}-${subscriber.slice(5)}`
      : `(${digits.slice(0, 2)}) ${subscriber.slice(0, 4)}-${subscriber.slice(4)}`;
  return { ok: true, digits, formatted };
}

export const normalizeWhatsappDigits = (value) => {
  const r = validateWhatsapp(value);
  return r.ok ? r.digits : '';
};

// Troco: vazio = não precisa; senão precisa ser valor numérico positivo
// ("50", "50,00", "R$ 50,00", "1.000,00"). A conferência troco >= total é
// feita em placeOrder, quando o total final é conhecido.
export function parseChangeForCents(value) {
  if (value === null || value === undefined || value === '') {
    return { ok: true, cents: null };
  }
  let cents = null;
  if (typeof value === 'number') {
    if (Number.isFinite(value) && value > 0) cents = Math.round(value * 100);
  } else if (typeof value === 'string') {
    const s = value.trim().replace(/^R\$\s*/i, '').replace(/\s+/g, '');
    if (s === '') return { ok: true, cents: null };
    if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) {
      cents = Math.round(Number(s.replace(/\./g, '').replace(',', '.')) * 100);
    } else if (/^\d+([.,]\d{1,2})?$/.test(s)) {
      cents = Math.round(Number(s.replace(',', '.')) * 100);
    }
  }
  if (!cents || cents <= 0 || cents > 100000) {
    return { ok: false, error: 'Informe o valor do troco só com números (ex.: R$ 50,00) ou deixe em branco.' };
  }
  return { ok: true, cents };
}

const moneyLabel = (n) => `R$ ${Number(n || 0).toFixed(2).replace('.', ',')}`;
const paymentName = (m) => (m === 'pix' ? 'Pix' : m === 'credit_card' ? 'Cartão' : m === 'cash' ? 'Dinheiro' : 'Pedido');

// Chaves de uso "1 por cliente": guestId VERIFICADO (cookie assinado, nunca o
// declarado no corpo — quem chama garante) + WhatsApp normalizado (só dígitos
// com DDD). Trocar um dos dois não zera o limite se o outro se repetir.
export function couponCustomerUsageKeys({ guestId, whatsapp } = {}) {
  const keys = [];
  const g = typeof guestId === 'string' ? guestId.trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) : '';
  if (g) keys.push(`g_${g}`);
  const digits = normalizeWhatsappDigits(whatsapp);
  if (digits) keys.push(`w_${digits}`);
  return Array.from(new Set(keys));
}

const isComboProduct = (p) => Array.isArray(p?.components) && p.components.length > 0;

// Expande as linhas do carrinho em demanda por produto simples: combo vira os
// componentes (somando com avulsos do mesmo sabor). Função pura (testável).
// lines: [{ productId, quantity }]; productsById: Map ou objeto id -> produto.
// Lança OrderError se produto indisponível ou combo sem components válidos.
export function expandDemand(lines, productsById) {
  const get = (id) =>
    productsById instanceof Map ? productsById.get(id) : productsById?.[id];
  const demand = new Map(); // productId -> { quantity, viaName, viaCombo }
  const expandedLines = [];
  let totalUnits = 0;

  const addDemand = (productId, quantity, viaName, viaCombo) => {
    totalUnits += quantity;
    if (totalUnits > MAX_DEMAND_UNITS) {
      throw new OrderError('Quantidade acima do limite por pedido. Divida em dois pedidos ou fale com a loja.');
    }
    const cur = demand.get(productId);
    if (cur) cur.quantity += quantity;
    else demand.set(productId, { quantity, viaName, viaCombo });
  };

  for (const line of lines) {
    const product = get(line.productId);
    if (!product || !product.available) {
      throw new OrderError('Um dos produtos não está mais disponível.', 'unavailable');
    }
    const hasComponentsField = product.components !== undefined && product.components !== null;
    if (!hasComponentsField) {
      addDemand(line.productId, line.quantity, product.name || 'Dindin', false);
      expandedLines.push({ productId: line.productId, quantity: line.quantity, product, components: null });
      continue;
    }
    // Produto com campo components é combo: precisa de composição válida.
    if (!Array.isArray(product.components) || product.components.length === 0) {
      throw new OrderError(
        `${product.name || 'Combo'}: combo sem composição válida no momento. Escolha outro item ou fale com a loja.`,
        'unavailable'
      );
    }
    const snapshot = [];
    const perComponent = new Map();
    for (const comp of product.components) {
      const compId = typeof comp?.productId === 'string' ? comp.productId.trim() : '';
      const compQty = Number(comp?.quantity);
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(compId) || !Number.isInteger(compQty) || compQty < 1 || compQty > 99) {
        throw new OrderError(
          `${product.name || 'Combo'}: combo sem composição válida no momento. Escolha outro item ou fale com a loja.`,
          'unavailable'
        );
      }
      perComponent.set(compId, (perComponent.get(compId) || 0) + compQty);
    }
    for (const [compId, compQty] of perComponent) {
      const compProduct = get(compId);
      if (!compProduct || !compProduct.available || isComboProduct(compProduct) || compId === line.productId) {
        throw new OrderError(
          `${product.name || 'Combo'}: um dos dindins do combo não está mais disponível.`,
          'unavailable'
        );
      }
      snapshot.push({ productId: compId, quantity: compQty, name: compProduct.name || 'Dindin' });
      addDemand(compId, compQty * line.quantity, product.name || 'Combo', true);
    }
    expandedLines.push({ productId: line.productId, quantity: line.quantity, product, components: snapshot });
  }
  return { demand, expandedLines };
}

// Demanda de estoque de um pedido já gravado (devolução/reclaim), usando o
// snapshot de components da linha. Pedidos antigos sem snapshot caem no
// próprio product.id (comportamento anterior).
export function demandFromOrderLines(items) {
  const demand = new Map();
  const add = (id, qty) => {
    if (typeof id === 'string' && id && Number.isFinite(qty) && qty > 0) {
      demand.set(id, (demand.get(id) || 0) + qty);
    }
  };
  for (const line of Array.isArray(items) ? items : []) {
    const qty = Number(line?.quantity);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const comps = line?.product?.components;
    if (Array.isArray(comps) && comps.length > 0) {
      let valid = true;
      for (const c of comps) {
        if (!c?.productId || !Number.isInteger(Number(c.quantity)) || Number(c.quantity) < 1) {
          valid = false;
          break;
        }
      }
      if (valid) {
        for (const c of comps) add(c.productId, Number(c.quantity) * qty);
        continue;
      }
    }
    add(line?.product?.id, qty);
  }
  return demand;
}
function buildOrderStockLog(order, { direction, reason, pickup = false, now = Date.now() }) {
  const c = order.customer || {};
  const isPickup = Boolean(
    pickup ||
      c.pickup ||
      c.number === 'Retirada' ||
      String(c.street || '').startsWith('Retirada no local')
  );
  const items = (Array.isArray(order.items) ? order.items : [])
    .filter((line) => line?.product && Number(line?.quantity) > 0)
    .map((line) => {
      const unitPrice = Number(line.product.price || 0);
      const quantity = Number(line.quantity || 0);
      return {
        productId: line.product.id || '',
        productName: line.product.name || 'Dindin',
        quantity,
        unitPrice,
        lineTotal: Math.round(unitPrice * quantity * 100) / 100,
      };
    });

  const totalUnits = items.reduce((acc, item) => acc + item.quantity, 0);
  const itemsSubtotal = Number(order.subtotal ?? items.reduce((a, b) => a + b.lineTotal, 0));
  const fee = isPickup ? 0 : Number(order.deliveryFee || 0);
  const hasShipping = !isPickup && fee > 0;
  const deliveryMode =
    order.deliveryMode ||
    c.deliveryMode ||
    (isPickup ? 'pickup' : 'flash');
  const scheduleTag =
    deliveryMode === 'scheduled' && (order.scheduledDate || c.scheduledDate)
      ? ` · Agendada ${(order.scheduledDate || c.scheduledDate).split('-').reverse().join('/')} ${order.scheduledTime || c.scheduledTime || ''}`.trim()
      : deliveryMode === 'flash'
        ? ' · Flash Moto'
        : '';
  const dist = Number.isFinite(c.distanceKm) ? ` · ${c.distanceKm} km` : '';
  const shippingNote = isPickup
    ? 'Não (Retirada no local)'
    : hasShipping
      ? `Sim (${moneyLabel(fee)}${dist}${scheduleTag})`
      : `Não (Frete grátis${dist}${scheduleTag})`;

  let reasonLabel = `Saída por pedido (${paymentName(order.paymentMethod)})`;
  if (reason === 'order_cancelled') {
    reasonLabel = 'Entrada por pedido cancelado (devolução ao estoque)';
  } else if (reason === 'order_expired') {
    reasonLabel = 'Entrada por pedido expirado (devolução ao estoque)';
  } else if (reason === 'order_reclaimed') {
    reasonLabel = `Saída por pagamento confirmado após expiração (${paymentName(order.paymentMethod)})`;
  }

  return {
    direction,
    reason,
    reasonLabel,
    totalUnits,
    items,
    orderId: order.id,
    customerName: c.name || 'Cliente',
    paymentMethod: order.paymentMethod || 'pix',
    orderStatus: order.status || '',
    itemsSubtotal: Math.round(itemsSubtotal * 100) / 100,
    ...(Number(order.discount) > 0 ? { discount: Math.round(Number(order.discount) * 100) / 100 } : {}),
    ...(order.couponCode ? { couponCode: order.couponCode } : {}),
    hasShipping,
    shippingFee: Math.round(fee * 100) / 100,
    shippingNote,
    totalCost: Math.round((order.total ?? itemsSubtotal + fee) * 100) / 100,
    createdAt: new Date(now).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'America/Fortaleza',
    }),
    createdAtTimestamp: now,
  };
}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v, min, max, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const slimImage = (img) =>
  typeof img === 'string' && /^https?:\/\//.test(img) && img.length <= 500 ? img : '';

function validateInput(raw, now = Date.now()) {
  const c = raw?.customer || {};
  const pickup = Boolean(raw?.pickup || c.pickup);
  const orderId = str(raw?.orderId, 48);
  // Aceita o formato novo do front (PED- + 12+ chars cripto, D3/N4) e o
  // legado curto, para replay de pedido já criado não quebrar.
  if (!/^PED-[A-Za-z0-9_-]{3,40}$/.test(orderId)) throw new OrderError('Pedido inválido.');
  // Chave de idempotência opaca opcional (D3/N4): o front persiste a mesma
  // chave entre retries do mesmo checkout; só o hash é gravado.
  const idempotencyKey = str(raw?.idempotencyKey, 128);
  // Aceita ':' como separador: o front já publicado gera `${orderId}:${hash}`
  // e clientes com a página em cache precisam continuar pedindo.
  if (idempotencyKey && !/^[A-Za-z0-9_:-]{8,128}$/.test(idempotencyKey)) {
    throw new OrderError('Pedido inválido.');
  }

  const rawItems = Array.isArray(raw?.items) ? raw.items : [];
  if (rawItems.length === 0) throw new OrderError('Carrinho vazio.');
  if (rawItems.length > MAX_ORDER_LINES) {
    throw new OrderError(`Carrinho com itens demais (máximo de ${MAX_ORDER_LINES} linhas).`);
  }
  const qty = new Map();
  let totalItems = 0;
  for (const it of rawItems) {
    const id = str(it?.productId ?? it?.product?.id, 100);
    const q = Number(it?.quantity);
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || !Number.isInteger(q) || q < 1 || q > 99) {
      throw new OrderError('Item inválido no carrinho.');
    }
    totalItems += q;
    qty.set(id, (qty.get(id) || 0) + q);
  }
  if (totalItems > MAX_TOTAL_ITEMS) {
    throw new OrderError(
      `Pedido com itens demais (máximo de ${MAX_TOTAL_ITEMS} unidades). Divida em dois pedidos ou fale com a loja.`
    );
  }

  const whatsapp = validateWhatsapp(c.whatsapp);
  if (!whatsapp.ok) throw new OrderError(whatsapp.error);

  const cepDigits = String(c.cep || '').replace(/\D/g, '').slice(0, 8);
  const rawMode = raw?.deliveryMode || c.deliveryMode;
  const deliveryMode = pickup ? 'pickup' : rawMode === 'scheduled' ? 'scheduled' : 'flash';
  let scheduledDate = '';
  let scheduledTime = '';
  if (deliveryMode === 'scheduled') {
    const sched = validateScheduledWindow(
      raw?.scheduledDate || c.scheduledDate,
      raw?.scheduledTime || c.scheduledTime,
      now
    );
    if (!sched.ok) throw new OrderError(sched.error, 'invalid_schedule');
    scheduledDate = sched.scheduledDate;
    scheduledTime = sched.scheduledTime;
  }

  const distanceKm = pickup ? 0 : Number(c.distanceKm);
  if (!pickup && (!Number.isFinite(distanceKm) || distanceKm < 0 || distanceKm > MAX_DELIVERY_DISTANCE_KM)) {
    throw new OrderError(
      `Entregamos até ${MAX_DELIVERY_DISTANCE_KM} km da loja. Para esse endereço, escolha retirada no local.`,
      'out_of_area'
    );
  }
  const deliveryFeeRaw = pickup ? 0 : Number(raw?.deliveryFee);
  if (!Number.isFinite(deliveryFeeRaw) || deliveryFeeRaw < 0 || deliveryFeeRaw > 200) {
    throw new OrderError('Frete inválido. Recalcule a entrega e tente novamente.');
  }

  const customer = {
    guestId: str(c.guestId, 64),
    name: str(c.name, 120),
    whatsapp: whatsapp.formatted,
    cep: cepDigits,
    street: pickup
      ? str(c.street, 160) || 'Retirada no local — Cond. Bosque Tropical'
      : str(c.street, 160),
    neighborhood: pickup ? str(c.neighborhood, 100) || 'Muçumago' : str(c.neighborhood, 100),
    city: pickup ? str(c.city, 100) || 'João Pessoa - PB' : str(c.city, 100),
    number: pickup ? str(c.number, 20) || 'Retirada' : str(c.number, 20),
    complement: str(c.complement, 80),
    distanceKm: Math.round(distanceKm * 10) / 10,
    deliveryMode,
    ...(scheduledDate ? { scheduledDate } : {}),
    ...(scheduledTime ? { scheduledTime } : {}),
  };

  if (!/^[A-Za-z0-9_-]{3,64}$/.test(customer.guestId) || !customer.name) {
    throw new OrderError('Preencha seu nome e número de WhatsApp.');
  }
  if (!pickup && (!customer.number || customer.cep.length !== 8)) {
    throw new OrderError('Preencha nome, WhatsApp, CEP e número.');
  }
  if (!pickup && !customer.street) {
    throw new OrderError('Informe a rua da entrega (ou escolha retirada no local).');
  }

  const paymentMethod = PAYMENTS.includes(raw?.paymentMethod) ? raw.paymentMethod : null;
  if (!paymentMethod) throw new OrderError('Forma de pagamento inválida.');
  if (paymentMethod === 'cash' && totalItems > MAX_CASH_ITEMS) {
    throw new OrderError(
      `Pedido em dinheiro com itens demais (máximo de ${MAX_CASH_ITEMS} unidades). Divida em dois pedidos, pague online ou fale com a loja.`
    );
  }

  let changeForCents = null;
  if (paymentMethod === 'cash') {
    const parsed = parseChangeForCents(raw?.changeFor);
    if (!parsed.ok) throw new OrderError(parsed.error);
    changeForCents = parsed.cents;
  }

  return {
    orderId,
    idempotencyKey,
    qty,
    totalItems,
    customer,
    whatsappDigits: whatsapp.digits,
    pickup,
    deliveryMode,
    scheduledDate,
    scheduledTime,
    flashEstimateMin:
      deliveryMode === 'flash' && Number.isFinite(Number(raw?.flashEstimateMin))
        ? Math.round(num(raw.flashEstimateMin, 0, 500) * 100) / 100
        : undefined,
    flashEstimateMax:
      deliveryMode === 'flash' && Number.isFinite(Number(raw?.flashEstimateMax))
        ? Math.round(num(raw.flashEstimateMax, 0, 500) * 100) / 100
        : undefined,
    trafficRatio:
      deliveryMode === 'flash' && Number.isFinite(Number(raw?.trafficRatio))
        ? Math.round(num(raw.trafficRatio, 1, 2) * 100) / 100
        : undefined,
    paymentMethod,
    deliveryFeeCents: Math.round(deliveryFeeRaw * 100),
    changeForCents,
    couponCode: normalizeCouponCode(raw?.couponCode),
  };
}

// Prazo para a loja confirmar um pedido em dinheiro (D2): no máximo
// CASH_TTL_MS a partir da criação, independente da data agendada — pedido
// falso agendado para daqui a 14 dias não trava estoque por 14 dias. Se o
// horário agendado é próximo e 1h após ele vence antes das 2h, vale esse
// prazo mais curto (a entrega já passou).
export function cashExpiresAt({ deliveryMode, scheduledDate, scheduledTime } = {}, now = Date.now()) {
  let expires = now + CASH_TTL_MS;
  if (deliveryMode === 'scheduled' && scheduledDate && scheduledTime) {
    const slotMs = Date.parse(`${scheduledDate}T${scheduledTime}:00-03:00`);
    if (Number.isFinite(slotMs)) expires = Math.min(expires, slotMs + 60 * 60 * 1000);
  }
  return expires;
}

// Custo interno do pedido (D6). costById: Map/objeto productId -> custo
// unitário em reais (já resolvido: product_costs privado ou costPrice
// legado), ou undefined/null quando desconhecido. Combo soma os componentes;
// se faltar componente mas o combo tiver custo próprio conhecido, usa ele.
// Soma parcial NUNCA é completa: costComplete só é true se toda linha tem
// custo conhecido. Função pura (testável).
export function computeCostSubtotalCents(expandedLines, costById) {
  const get = (id) => (costById instanceof Map ? costById.get(id) : costById?.[id]);
  const known = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  let costSubtotalCents = 0;
  let hasCostData = false;
  let costComplete = true;
  for (const { productId, quantity, components } of expandedLines || []) {
    if (components && components.length > 0) {
      let comboCents = 0;
      let comboKnown = true;
      let comboPartial = false;
      for (const comp of components) {
        const c = get(comp.productId);
        if (!known(c)) {
          comboKnown = false;
          continue;
        }
        comboPartial = true;
        comboCents += Math.round(c * 100) * comp.quantity;
      }
      if (comboKnown) {
        hasCostData = true;
        costSubtotalCents += comboCents * quantity;
      } else if (known(get(productId))) {
        hasCostData = true;
        costSubtotalCents += Math.round(get(productId) * 100) * quantity;
      } else {
        costComplete = false;
        if (comboPartial) {
          hasCostData = true;
          costSubtotalCents += comboCents * quantity;
        }
      }
    } else if (known(get(productId))) {
      hasCostData = true;
      costSubtotalCents += Math.round(get(productId) * 100) * quantity;
    } else {
      costComplete = false;
    }
  }
  return { costSubtotalCents, hasCostData, costComplete };
}

// Conferência de valor do payment_check (D1/N5): `amount` é o valor do
// pedido e precisa bater com o total; `paid_amount` pode ser MAIOR (juros do
// parcelado repassados ao cliente) e confirma; pago MENOR que o total é
// divergência. Sem nenhum valor na resposta, não bloqueia (compatibilidade),
// mas quem chama registra que o valor não foi conferido.
export function evaluatePaymentAmount({ totalCents, amountCents = null, paidAmountCents = null } = {}) {
  const amount = amountCents == null ? null : Number(amountCents);
  const paid = paidAmountCents == null ? null : Number(paidAmountCents);
  if (amount !== null && (!Number.isFinite(amount) || amount !== totalCents)) {
    return { ok: false, reason: 'amount_mismatch', amountVerified: true };
  }
  if (paid !== null && (!Number.isFinite(paid) || paid < totalCents)) {
    return { ok: false, reason: 'amount_mismatch', amountVerified: true };
  }
  return { ok: true, amountVerified: amount !== null || paid !== null };
}

// Normaliza o método efetivo pago (capture_method da InfinitePay) para o
// vocabulário da loja, sem apagar o método escolhido na tela (N5).
export function normalizeCaptureMethod(value) {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!v) return null;
  if (v.includes('pix')) return 'pix';
  if (v.includes('credit') || v.includes('card') || v.includes('cart')) return 'credit_card';
  if (v.includes('debit') || v.includes('debito') || v.includes('débito')) return 'credit_card';
  return null;
}

function paymentDetailPatch(o, { paidAmountCents, amountCents, installments, captureMethod } = {}) {
  const patch = {};
  if (paidAmountCents != null && Number.isFinite(Number(paidAmountCents))) {
    patch.paidAmountCents = Number(paidAmountCents);
  }
  if (amountCents != null && Number.isFinite(Number(amountCents))) {
    patch.paymentAmountCents = Number(amountCents);
  }
  const inst = Number(installments);
  if (Number.isInteger(inst) && inst >= 1 && inst <= 24) patch.installments = inst;
  if (typeof captureMethod === 'string' && captureMethod.trim()) {
    patch.captureMethod = captureMethod.trim().slice(0, 40);
    const effective = normalizeCaptureMethod(captureMethod);
    if (effective) patch.effectivePaymentMethod = effective;
  }
  return patch;
}

// Impressão digital do conteúdo do pedido para idempotência: mesmo orderId +
// mesmo conteúdo devolve o pedido existente (resposta perdida não duplica).
// Frete/distância ficam de fora (podem variar no recálculo por trânsito).
function idempotencyHash(input) {
  const payload = {
    items: [...input.qty.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    guestId: input.customer.guestId,
    whatsapp: input.whatsappDigits,
    paymentMethod: input.paymentMethod,
    couponCode: input.couponCode,
    deliveryMode: input.deliveryMode,
    scheduledDate: input.scheduledDate,
    scheduledTime: input.scheduledTime,
    cep: input.customer.cep,
    number: input.customer.number,
    changeForCents: input.changeForCents,
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function legacySameOrder(existing, input) {
  if (!existing || existing.idempotencyHash) return false;
  const sameItems =
    Array.isArray(existing.items) &&
    existing.items.length === input.qty.size &&
    existing.items.every((line) => input.qty.get(line?.product?.id) === Number(line?.quantity));
  return Boolean(
    sameItems &&
      existing.paymentMethod === input.paymentMethod &&
      existing.customer?.guestId === input.customer.guestId &&
      normalizeWhatsappDigits(existing.customer?.whatsapp) === input.whatsappDigits
  );
}
export function computeCouponDiscountCents(coupon, { subtotalCents, deliveryFeeCents, online = false, now = Date.now() }) {
  if (!coupon || coupon.active !== true) {
    throw new OrderError('Cupom inválido ou desativado.', 'invalid_coupon');
  }
  if (coupon.expiresAt && Number(coupon.expiresAt) < now) {
    throw new OrderError('Este cupom já expirou.', 'invalid_coupon');
  }
  const maxUses = Number(coupon.maxUses || 0);
  const usedCount = Number(coupon.usedCount || 0);
  if (maxUses > 0 && usedCount >= maxUses) {
    throw new OrderError('Este cupom atingiu o limite de usos.', 'invalid_coupon');
  }
  const minSubtotalCents = Math.round(Math.max(0, Number(coupon.minSubtotal || 0)) * 100);
  if (minSubtotalCents > 0 && subtotalCents < minSubtotalCents) {
    throw new OrderError(
      `Este cupom exige pedido mínimo de ${moneyLabel(minSubtotalCents / 100)}.`,
      'invalid_coupon'
    );
  }

  let rawDiscountCents = 0;
  const val = Number(coupon.value || 0);
  if (coupon.type === 'percent') {
    const pct = Math.min(100, Math.max(0, val));
    rawDiscountCents = Math.round((subtotalCents * pct) / 100);
  } else if (coupon.type === 'fixed') {
    rawDiscountCents = Math.round(Math.max(0, val) * 100);
  } else if (coupon.type === 'free_shipping') {
    rawDiscountCents = Math.max(0, deliveryFeeCents);
  } else if (coupon.type === 'shipping_percent' || coupon.type === 'shipping_fixed') {
    if (deliveryFeeCents <= 0) {
      throw new OrderError(
        'Este cupom aplica desconto apenas no frete. Calcule o frete com taxa antes de aplicar.',
        'invalid_coupon'
      );
    }
    if (coupon.type === 'shipping_percent') {
      const pct = Math.min(100, Math.max(0, val));
      rawDiscountCents = Math.min(deliveryFeeCents, Math.round((deliveryFeeCents * pct) / 100));
    } else {
      rawDiscountCents = Math.min(deliveryFeeCents, Math.round(Math.max(0, val) * 100));
    }
  } else {
    throw new OrderError('Tipo de cupom inválido.', 'invalid_coupon');
  }

  const grossCents = subtotalCents + deliveryFeeCents;
  const minTotalCents = online ? 100 : 0;
  const maxDiscountCents = Math.max(0, grossCents - minTotalCents);
  return Math.min(rawDiscountCents, maxDiscountCents);
}

export async function placeOrder(db, raw, { now = Date.now() } = {}) {
  const input = validateInput(raw, now);
  const online = input.paymentMethod !== 'cash';
  const hash = idempotencyHash(input);
  const orderRef = db.collection('orders').doc(input.orderId);
  const storeRef = db.collection('settings').doc('store');
  const couponRef = input.couponCode ? db.collection('coupons').doc(input.couponCode) : null;
  // Chave de idempotência opaca (D3): documento próprio ligando o hash da
  // chave ao pedido criado, na mesma transação. Retry com a mesma chave e o
  // mesmo conteúdo devolve o pedido existente mesmo se o orderId mudar;
  // mesma chave com conteúdo diferente é conflito claro, sem vazar o pedido.
  const idempotencyKeyHash = input.idempotencyKey
    ? crypto.createHash('sha256').update(input.idempotencyKey).digest('hex')
    : '';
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
            'Este checkout já foi enviado com dados diferentes. Confira em Meus Pedidos antes de tentar de novo.',
            'id_conflict'
          );
        }
        const priorSnap = await tx.get(db.collection('orders').doc(String(keyData.orderId)));
        if (!priorSnap.exists) {
          throw new OrderError(
            'Este checkout já foi enviado. Confira em Meus Pedidos antes de tentar de novo.',
            'id_conflict'
          );
        }
        const prior = priorSnap.data() || {};
        if (['Cancelado', 'Expirado'].includes(prior.status)) {
          throw new OrderError(
            'Este pedido já foi encerrado. Gere um novo pedido para tentar de novo.',
            'id_conflict'
          );
        }
        return { ...prior, id: String(keyData.orderId), idempotentReplay: true };
      }
    }
    // Idempotência: mesmo orderId + mesmo conteúdo devolve o pedido já criado
    // (sem debitar estoque/cupom de novo). Conteúdo diferente = conflito.
    const existingSnap = await tx.get(orderRef);
    if (existingSnap.exists) {
      const existing = existingSnap.data() || {};
      const same = existing.idempotencyHash === hash || legacySameOrder(existing, input);
      const sameKey =
        !idempotencyKeyHash ||
        !existing.idempotencyKeyHash ||
        existing.idempotencyKeyHash === idempotencyKeyHash;
      if (same && sameKey && !['Cancelado', 'Expirado'].includes(existing.status)) {
        return { ...existing, id: input.orderId, idempotentReplay: true };
      }
      throw new OrderError(
        'Número de pedido repetido ou já encerrado. Gere um novo pedido para tentar de novo.',
        'id_conflict'
      );
    }

    const storeSnap = await tx.get(storeRef);
    if (storeSnap.exists && storeSnap.data()?.open === false) {
      const msg = str(storeSnap.data()?.closedMessage, 240) || 'A loja está fechada no momento para novos pedidos.';
      throw new OrderError(msg, 'store_closed');
    }
    // Interruptor do painel: entrega agendada desligada pelo dono (ele faz
    // as entregas agendadas). Campo ausente = disponível, como sempre.
    // Recusa ANTES de qualquer baixa de estoque/cupom, com mensagem clara;
    // flash e retirada seguem normais.
    if (
      input.deliveryMode === 'scheduled' &&
      storeSnap.exists &&
      storeSnap.data()?.scheduledDeliveryEnabled === false
    ) {
      throw new OrderError(
        'A entrega agendada está indisponível no momento. Escolha a Entrega Flash ou a retirada no local, ou fale com a loja.',
        'scheduled_unavailable'
      );
    }

    const couponSnap = couponRef ? await tx.get(couponRef) : null;
    if (couponRef && !couponSnap?.exists) {
      throw new OrderError('Cupom não encontrado.', 'invalid_coupon');
    }
    const couponData = couponSnap?.data() || null;
    const isOnePerCustomer = Boolean(couponRef && couponData?.onePerCustomer === true);
    const usageKeys = isOnePerCustomer
      ? couponCustomerUsageKeys({
          guestId: input.customer.guestId,
          whatsapp: input.whatsappDigits,
        })
      : [];
    const usageRefs = usageKeys.map((k) => couponRef.collection('usages').doc(k));
    for (const uRef of usageRefs) {
      if ((await tx.get(uRef)).exists) {
        throw new OrderError(
          'Você já utilizou este cupom (limite de 1 uso por cliente).',
          'invalid_coupon'
        );
      }
    }

    // Lê os produtos das linhas e, para combos, também os componentes.
    const entries = [...input.qty.entries()];
    const productsById = new Map();
    const productRefs = new Map();
    const readProduct = async (id) => {
      if (productsById.has(id)) return;
      const ref = db.collection('products').doc(id);
      const snap = await tx.get(ref);
      productRefs.set(id, snap.ref ?? ref);
      productsById.set(id, snap.exists ? snap.data() : null);
    };
    for (const [id] of entries) await readProduct(id);
    for (const [id] of entries) {
      const p = productsById.get(id);
      if (Array.isArray(p?.components)) {
        for (const comp of p.components) {
          const compId = typeof comp?.productId === 'string' ? comp.productId.trim() : '';
          if (/^[A-Za-z0-9_-]{1,100}$/.test(compId)) await readProduct(compId);
        }
      }
    }

    const { demand, expandedLines } = expandDemand(
      entries.map(([productId, quantity]) => ({ productId, quantity })),
      productsById
    );

    // Valida estoque pela demanda expandida (combo debita dos componentes,
    // somando avulsos do mesmo sabor) — tudo na mesma transação.
    for (const [productId, need] of demand) {
      const p = productsById.get(productId);
      const stock = Number.isFinite(p?.stock) ? p.stock : 0;
      if (stock <= 0) {
        throw new OrderError(`${need.viaName}: Estoque zerado, favor aguardar reposição.`, 'out_of_stock');
      }
      if (stock < need.quantity) {
        throw new OrderError(
          need.viaCombo
            ? `${need.viaName}: sem estoque suficiente de ${p?.name || 'um dos sabores'} (restam ${stock}).`
            : `${need.viaName}: restam apenas ${stock} unidade(s) em estoque.`,
          'out_of_stock'
        );
      }
    }

    // Custo interno (D6): lê a coleção privada product_costs na MESMA
    // transação (admin usa service account, independe das regras públicas),
    // com fallback para o costPrice legado do documento público enquanto a
    // migração não termina. Combo soma componentes; soma parcial grava
    // costComplete:false. Nunca vai no snapshot nem na resposta (A7).
    const costById = new Map();
    for (const [productId, p] of productsById) {
      const costSnap = await tx.get(db.collection('product_costs').doc(productId));
      const privateCost = costSnap.exists ? costSnap.data()?.costPrice : undefined;
      if (typeof privateCost === 'number' && Number.isFinite(privateCost) && privateCost >= 0) {
        costById.set(productId, privateCost);
      } else if (typeof p?.costPrice === 'number' && Number.isFinite(p.costPrice) && p.costPrice >= 0) {
        costById.set(productId, p.costPrice);
      }
    }
    const { costSubtotalCents, hasCostData, costComplete } = computeCostSubtotalCents(
      expandedLines,
      costById
    );

    let subtotalCents = 0;
    const items = expandedLines.map(({ productId, quantity, product: p, components }) => {
      const price = Number(p.price);
      if (!Number.isFinite(price) || price < 0) {
        throw new OrderError('Um dos produtos está com preço inválido no momento.', 'unavailable');
      }
      const priceCents = Math.round(price * 100);
      subtotalCents += priceCents * quantity;
      return {
        product: {
          id: productId,
          name: p.name,
          description: p.description || '',
          price: priceCents / 100,
          image: slimImage(p.image),
          available: true,
          ...(typeof p.category === 'string' ? { category: p.category } : {}),
          ...(components ? { components } : {}),
        },
        quantity,
      };
    });

    let discountCents = 0;
    if (couponSnap?.exists) {
      discountCents = computeCouponDiscountCents(couponSnap.data(), {
        subtotalCents,
        deliveryFeeCents: input.deliveryFeeCents,
        online,
        now,
      });
    }

    const totalCents = Math.max(0, subtotalCents + input.deliveryFeeCents - discountCents);
    if (online && totalCents < 100) {
      throw new OrderError('Pedido online mínimo de R$ 1,00. Adicione mais um item ou pague em dinheiro.');
    }
    if (input.changeForCents !== null && input.changeForCents < totalCents) {
      throw new OrderError(
        `O troco precisa ser para um valor igual ou maior que o total (${moneyLabel(totalCents / 100)}).`
      );
    }

    const order = {
      id: input.orderId,
      customer: input.customer,
      items,
      subtotal: subtotalCents / 100,
      deliveryFee: input.deliveryFeeCents / 100,
      deliveryMode: input.deliveryMode,
      ...(input.scheduledDate ? { scheduledDate: input.scheduledDate } : {}),
      ...(input.scheduledTime ? { scheduledTime: input.scheduledTime } : {}),
      ...(input.flashEstimateMin !== undefined ? { flashEstimateMin: input.flashEstimateMin } : {}),
      ...(input.flashEstimateMax !== undefined ? { flashEstimateMax: input.flashEstimateMax } : {}),
      ...(input.trafficRatio !== undefined ? { trafficRatio: input.trafficRatio } : {}),
      ...(discountCents > 0
        ? {
            discount: discountCents / 100,
            couponCode: input.couponCode,
            ...(usageKeys.length > 0 ? { couponCustomerKeys: usageKeys } : {}),
          }
        : {}),
      ...(hasCostData ? { costSubtotal: costSubtotalCents / 100 } : {}),
      costComplete,
      total: totalCents / 100,
      paymentMethod: input.paymentMethod,
      // Dinheiro também nasce aguardando: é a confirmação da loja (admin move
      // para "Pedido Recebido") que encerra a expiração. Ver CASH_TTL_MS.
      status: 'Aguardando Pagamento',
      createdAt: new Date(now).toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'America/Fortaleza',
      }),
      createdAtTimestamp: now,
      stockDebited: true,
      idempotencyHash: hash,
      ...(idempotencyKeyHash ? { idempotencyKeyHash } : {}),
      expiresAt: online ? now + PAYMENT_TTL_MS : cashExpiresAt(input, now),
      ...(online
        ? { checkoutLinkState: 'pending' }
        : { cashConfirmationPending: true, cashConfirmBy: cashExpiresAt(input, now) }),
      ...(input.changeForCents !== null
        ? { changeFor: moneyLabel(input.changeForCents / 100) }
        : {}),
    };

    for (const [productId, need] of demand) {
      const p = productsById.get(productId);
      tx.update(productRefs.get(productId), { stock: Number(p.stock) - need.quantity });
    }
    if (couponRef && discountCents > 0) {
      tx.update(couponRef, { usedCount: FieldValue.increment(1) });
      for (const uRef of usageRefs) {
        tx.set(uRef, { orderId: input.orderId, createdAtTimestamp: now });
      }
      // Marcador de uso por pedido (D7): mesmo sem onePerCustomer, fica o
      // vínculo cupom<->pedido para rename/delete não orfanarem o uso.
      tx.set(couponRef.collection('usages').doc(`o_${input.orderId}`), {
        orderId: input.orderId,
        createdAtTimestamp: now,
      });
    }
    if (idempotencyRef) {
      tx.create(idempotencyRef, {
        orderId: input.orderId,
        payloadHash: hash,
        createdAtTimestamp: now,
      });
    }
    tx.create(orderRef, order);
    tx.create(
      db.collection('stock_logs').doc(),
      buildOrderStockLog(order, {
        direction: 'out',
        reason: 'order_placed',
        pickup: input.pickup,
        now,
      })
    );
    return order;
  });
}

// Lê (dentro da transação) produtos da demanda + cupom/usages do pedido.
async function readDemandAndCoupon(db, tx, order) {
  const demand = demandFromOrderLines(order.items);
  const productSnaps = new Map();
  for (const productId of demand.keys()) {
    const ref = db.collection('products').doc(productId);
    const snap = await tx.get(ref);
    productSnaps.set(productId, { ref: snap.ref ?? ref, exists: snap.exists, data: snap.exists ? snap.data() : null });
  }
  const couponRef =
    order.couponCode && Number(order.discount) > 0
      ? db.collection('coupons').doc(String(order.couponCode))
      : null;
  const couponSnap = couponRef ? await tx.get(couponRef) : null;
  const usageKeys = Array.isArray(order.couponCustomerKeys) ? order.couponCustomerKeys : [];
  // Inclui o marcador por pedido (o_<orderId>, D7) além das chaves 1/cliente.
  const allUsageKeys = order.id ? [...usageKeys, `o_${order.id}`] : usageKeys;
  const usageSnaps = [];
  if (couponRef) {
    for (const key of allUsageKeys) {
      if (typeof key === 'string' && key) {
        const ref = couponRef.collection('usages').doc(key);
        usageSnaps.push({ key, ref, snap: await tx.get(ref) });
      }
    }
  }
  return { demand, productSnaps, couponRef, couponSnap, usageSnaps };
}

// Valor já pago de uma encomenda (sinal de 50% ou integral), em centavos.
// Dinheiro confirmado pelo admin também conta: o sinal está com a loja e
// cancelar gera reembolso desse valor, não do total da encomenda.
export function encomendaPaidCents(order) {
  if (order?.kind !== 'encomenda') return 0;
  const paid = Number(order.encomenda?.paidCents);
  return Number.isFinite(paid) && paid > 0 ? Math.round(paid) : 0;
}

function refundAmountFor(order) {
  const encPaid = encomendaPaidCents(order);
  if (encPaid > 0) return encPaid;
  if (!order?.paidVerified) return null;
  return Number(order.paidAmountCents) > 0
    ? Number(order.paidAmountCents)
    : Math.round(Number(order.total || 0) * 100);
}

export async function releaseOrder(db, orderId, mode, { now = Date.now() } = {}) {
  const ref = db.collection('orders').doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { ok: false, reason: 'not_found' };
    const o = snap.data() || {};
    if (o.stockReturned && ['Cancelado', 'Expirado'].includes(o.status)) {
      return {
        ok: true,
        status: o.status,
        already: true,
        needsAdminAttention: Boolean(o.needsAdminAttention),
        attentionReason: o.attentionReason || null,
        order: { ...o, id: orderId },
      };
    }

    // Cliente tentando cancelar pedido já pago (D4): não cancela sozinho,
    // mas gera atenção de reembolso para a loja resolver — antes era um
    // "não pode cancelar" sem ninguém ficar sabendo.
    if (mode === 'cancel' && refundAmountFor(o) !== null && o.status !== 'Entregue') {
      const refundAmountCents = refundAmountFor(o);
      const alreadyFlagged =
        o.needsAdminAttention && o.attentionReason === 'refund_pending';
      if (!alreadyFlagged) {
        tx.update(ref, {
          needsAdminAttention: true,
          attentionReason: 'refund_pending',
          attentionAmountCents: refundAmountCents,
          attentionAt: now,
          refundPendingAmountCents: refundAmountCents,
          refundPendingAt: now,
          refundRequestedBy: 'customer',
        });
      }
      return {
        ok: false,
        reason: 'paid_refund_pending',
        needsAdminAttention: true,
        attentionReason: 'refund_pending',
        refundAmountCents,
        attentionAlreadyFlagged: alreadyFlagged,
        order: {
          ...o,
          id: orderId,
          needsAdminAttention: true,
          attentionReason: 'refund_pending',
          attentionAmountCents: refundAmountCents,
          refundPendingAmountCents: refundAmountCents,
        },
      };
    }

    let newStatus;
    if (mode === 'cancel') {
      if (o.status !== 'Aguardando Pagamento' || o.paidVerified) {
        return { ok: false, reason: 'not_cancellable' };
      }
      newStatus = 'Cancelado';
    } else if (mode === 'expire') {
      // Só expira se realmente venceu (online ou dinheiro não confirmado).
      if (
        o.status !== 'Aguardando Pagamento' ||
        o.paidVerified ||
        !(o.expiresAt && o.expiresAt <= now)
      ) {
        return { ok: false, reason: 'not_expired' };
      }
      newStatus = 'Expirado';
    } else if (mode === 'admin') {
      if (o.status === 'Entregue') return { ok: false, reason: 'delivered' };
      newStatus = 'Cancelado';
    } else if (mode === 'link_failed') {
      // D8: se um link já foi criado (ou pode ter sido), ele continua
      // pagável — falha posterior NUNCA cancela nem devolve o estoque.
      if (
        o.status !== 'Aguardando Pagamento' ||
        o.paidVerified ||
        o.checkoutUrl ||
        o.checkoutLinkState === 'created'
      ) {
        return { ok: false, reason: 'not_cancellable' };
      }
      newStatus = 'Cancelado';
    } else {
      return { ok: false, reason: 'invalid_mode' };
    }

    const restock = o.stockDebited === true && o.stockReturned !== true;
    const shouldReleaseCoupon = Boolean(
      o.couponCode && Number(o.discount) > 0 && !o.couponReleased
    );
    const { demand, productSnaps, couponRef, couponSnap, usageSnaps } =
      await readDemandAndCoupon(db, tx, o);

    if (restock) {
      for (const [productId, quantity] of demand) {
        const p = productSnaps.get(productId);
        if (p?.exists) {
          const cur = Number.isFinite(p.data?.stock) ? p.data.stock : 0;
          tx.update(p.ref, { stock: cur + quantity });
        }
      }
    }
    if (shouldReleaseCoupon && couponRef) {
      if (couponSnap?.exists) {
        const curUsed = Number(couponSnap.data()?.usedCount || 0);
        tx.update(couponRef, { usedCount: Math.max(0, curUsed - 1) });
      }
      for (const { ref: uRef, snap: uSnap } of usageSnaps) {
        // Só apaga o uso se ele ainda pertence a este pedido.
        if (uSnap.exists && (!uSnap.data()?.orderId || uSnap.data().orderId === orderId)) {
          tx.delete(uRef);
        }
      }
    }
    // Cancelar pedido pago (D4): gera atenção de reembolso com valor, em vez
    // de sumir da contabilidade. Cupom renomeado/excluído no meio (D7): o
    // uso não some em silêncio, vira atenção para a loja corrigir o contador.
    const refundAmountCents = newStatus === 'Cancelado' ? refundAmountFor(o) : null;
    const couponOrphaned = Boolean(shouldReleaseCoupon && couponRef && !couponSnap?.exists);
    const attentionPatch =
      refundAmountCents !== null
        ? {
            needsAdminAttention: true,
            attentionReason: 'refund_pending',
            attentionAmountCents: refundAmountCents,
            attentionAt: now,
            refundPendingAmountCents: refundAmountCents,
            refundPendingAt: now,
            refundRequestedBy: mode === 'admin' ? 'admin' : mode,
          }
        : couponOrphaned
          ? {
              needsAdminAttention: true,
              attentionReason: 'coupon_missing_on_release',
              attentionAt: now,
              couponReleaseOrphaned: true,
            }
          : {};
    tx.update(ref, {
      status: newStatus,
      ...(restock ? { stockReturned: true } : {}),
      ...(shouldReleaseCoupon ? { couponReleased: true } : {}),
      ...(newStatus === 'Cancelado'
        ? { cancelledBy: mode === 'admin' ? 'admin' : mode === 'link_failed' ? 'system' : 'customer', cancelledAt: now }
        : {}),
      ...attentionPatch,
      releasedAt: now,
    });
    if (restock && demand.size > 0) {
      const reason = mode === 'expire' ? 'order_expired' : 'order_cancelled';
      tx.create(
        db.collection('stock_logs').doc(),
        buildOrderStockLog({ ...o, id: orderId, status: newStatus }, {
          direction: 'in',
          reason,
          now,
        })
      );
    }
    return {
      ok: true,
      status: newStatus,
      needsAdminAttention: Boolean(attentionPatch.needsAdminAttention || o.needsAdminAttention),
      attentionReason: attentionPatch.attentionReason || o.attentionReason || null,
      ...(refundAmountCents !== null ? { refundAmountCents } : {}),
      order: { ...o, id: orderId, status: newStatus, ...attentionPatch },
    };
  });
}

// Confirma pagamento online em UMA transação relendo o estado atual (A4/A5/A6):
// - Aguardando Pagamento -> "Pedido Recebido";
// - Expirado -> re-debita estoque por componente e reconsome o cupom; se
//   faltar estoque, NÃO confirma: mantém "Expirado" com paidVerified +
//   needsAdminAttention/attentionReason para o admin resolver (reembolso ou
//   produção manual), e quem chama ainda alerta a loja;
// - Cancelado -> nunca ressuscita sozinho: marca needsAdminAttention;
// - valor divergente -> não confirma, marca atenção. `amount` precisa bater
//   com o total; `paid_amount` maior (juros do parcelado) confirma, menor
//   diverge (D1). installments/capture_method são gravados quando presentes,
//   sem apagar o método escolhido na tela (N5).
// Retorna { outcome, order, shortage? }.
export async function confirmPaidOrder(
  db,
  orderId,
  { paidAmountCents = null, amountCents = null, installments = null, captureMethod = null, manualBy = null, now = Date.now() } = {}
) {
  const ref = db.collection('orders').doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { outcome: 'not_found', order: null };
    const o = snap.data() || {};
    const order = { ...o, id: orderId };
    if (o.paymentMethod === 'cash') return { outcome: 'not_online', order };
    const details = paymentDetailPatch(o, { paidAmountCents, amountCents, installments, captureMethod });
    if (o.paidVerified && !['Cancelado', 'Expirado'].includes(o.status)) {
      // Replay: só completa detalhes que faltavam (método efetivo/parcelas).
      const missing = Object.fromEntries(
        Object.entries(details).filter(([k]) => o[k] === undefined)
      );
      if (Object.keys(missing).length > 0) tx.update(ref, missing);
      return { outcome: 'already_paid', order: { ...order, ...missing } };
    }

    const totalCents = Math.round(Number(o.total || 0) * 100);
    // Encomenda: o link cobra o devido agora (50% ou 100%), não o total.
    const expectedCents =
      o.kind === 'encomenda' && Number(o.encomenda?.dueNowCents) > 0
        ? Number(o.encomenda.dueNowCents)
        : totalCents;
    const paidAt = new Date(now).toISOString();
    // Confirmação manual (Pix direto na chave da loja, fora do InfinitePay):
    // o valor conferido pelo admin é o esperado do pedido/encomenda.
    if (manualBy) { paidAmountCents = expectedCents; amountCents = expectedCents; }
    const evaluation = evaluatePaymentAmount({ totalCents: expectedCents, amountCents, paidAmountCents });
    if (!evaluation.ok) {
      const patch = {
        needsAdminAttention: true,
        attentionReason: 'amount_mismatch',
        attentionAmountCents:
          paidAmountCents != null ? Number(paidAmountCents) : Number(amountCents),
        attentionAt: now,
        ...details,
        ...(o.status === 'Expirado' || o.status === 'Cancelado' ? { paidAfterExpiry: true } : {}),
      };
      tx.update(ref, patch);
      return { outcome: 'amount_mismatch', order: { ...order, ...patch } };
    }

    if (o.status === 'Cancelado') {
      const patch = {
        paidVerified: true,
        paidAt,
        paidAfterExpiry: true,
        needsAdminAttention: true,
        attentionReason: 'paid_after_cancellation',
        attentionAmountCents:
          paidAmountCents != null ? Number(paidAmountCents) : expectedCents,
        attentionAt: now,
        paymentAmountVerified: evaluation.amountVerified,
        ...details,
      };
      tx.update(ref, patch);
      return { outcome: 'needs_attention', order: { ...order, ...patch } };
    }

    const needsDebit = o.stockDebited === true && o.stockReturned === true;
    const needsCoupon = Boolean(o.couponReleased && o.couponCode && Number(o.discount) > 0);
    const { demand, productSnaps, couponRef, couponSnap, usageSnaps } =
      needsDebit || needsCoupon
        ? await readDemandAndCoupon(db, tx, o)
        : { demand: new Map(), productSnaps: new Map(), couponRef: null, couponSnap: null, usageSnaps: [] };

    if (needsDebit) {
      let shortage = false;
      for (const [productId, quantity] of demand) {
        const p = productSnaps.get(productId);
        const cur = p?.exists && Number.isFinite(p.data?.stock) ? p.data.stock : 0;
        if (!p?.exists || cur < quantity) shortage = true;
      }
      if (shortage) {
        const patch = {
          paidVerified: true,
          paidAt,
          paidAfterExpiry: true,
          stockShortage: true,
          needsAdminAttention: true,
          attentionReason: 'paid_after_expiry_stock_shortage',
          attentionAmountCents:
            paidAmountCents != null ? Number(paidAmountCents) : expectedCents,
          attentionAt: now,
          paymentAmountVerified: evaluation.amountVerified,
          ...details,
        };
        tx.update(ref, patch);
        return { outcome: 'needs_attention', shortage: true, order: { ...order, ...patch } };
      }
      for (const [productId, quantity] of demand) {
        const p = productSnaps.get(productId);
        tx.update(p.ref, { stock: Number(p.data.stock) - quantity });
      }
    }

    // Reconsome o cupom devolvido na expiração (usedCount + usages 1/cliente).
    let couponConflict = false;
    if (needsCoupon && couponRef) {
      if (couponSnap?.exists) {
        tx.update(couponRef, { usedCount: FieldValue.increment(1) });
      } else {
        couponConflict = true;
      }
      for (const { ref: uRef, snap: uSnap } of usageSnaps) {
        if (!uSnap.exists || uSnap.data()?.orderId === orderId) {
          tx.set(uRef, { orderId, createdAtTimestamp: now });
        } else {
          couponConflict = true; // uso já tomado por outro pedido: admin decide
        }
      }
    }

    // Atenção anterior só é limpa se era a divergência que este pagamento
    // resolveu; refund_pending/cupom órfão continuam visíveis (D5).
    const clearAttention =
      !couponConflict &&
      (!o.needsAdminAttention || o.attentionReason === 'amount_mismatch');
    const patch = {
      paidVerified: true,
      paidAt,
      paymentAmountVerified: evaluation.amountVerified,
      ...(manualBy
        ? {
            manualPaymentConfirmed: true,
            manualPaymentConfirmedBy: String(manualBy).slice(0, 80),
            manualPaymentConfirmedAt: now,
            manualPaymentExpectedCents: expectedCents,
            paymentSource: 'manual_pix',
            paidAmountCents: expectedCents,
            paymentAmountCents: expectedCents,
          }
        : { paymentSource: 'infinitepay' }),
      ...(o.status === 'Aguardando Pagamento' || o.status === 'Expirado'
        ? { status: 'Pedido Recebido' }
        : {}),
      ...(o.status === 'Expirado' ? { paidAfterExpiry: true } : {}),
      ...(needsDebit ? { stockReturned: false, stockShortage: false } : {}),
      ...(needsCoupon ? { couponReleased: false } : {}),
      ...(o.kind === 'encomenda'
        ? {
            encomenda: {
              ...(o.encomenda || {}),
              paidCents: expectedCents,
              balanceCents: Math.max(0, totalCents - expectedCents),
              paidAt,
            },
          }
        : {}),
      ...(couponConflict
        ? {
            needsAdminAttention: true,
            attentionReason: 'coupon_reconsume_conflict',
            attentionAmountCents: expectedCents,
            attentionAt: now,
          }
        : clearAttention
          ? { needsAdminAttention: false, attentionReason: FieldValue.delete() }
          : {}),
      ...details,
      expiresAt: FieldValue.delete(),
    };
    tx.update(ref, patch);
    if (needsDebit && demand.size > 0) {
      tx.create(
        db.collection('stock_logs').doc(),
        buildOrderStockLog({ ...o, id: orderId, status: patch.status || o.status }, {
          direction: 'out',
          reason: 'order_reclaimed',
          now,
        })
      );
    }
    const { expiresAt: _removed, attentionReason: _reason, ...patchView } = patch;
    const orderView = { ...order, ...patchView };
    if (clearAttention) delete orderView.attentionReason;
    else if (patch.attentionReason) orderView.attentionReason = patch.attentionReason;
    delete orderView.expiresAt;
    return { outcome: 'confirmed', order: orderView };
  });
}

// Confirmação manual de recebimento pelo admin (2026-12-29): cliente pagou
// direto na chave Pix da loja porque o código do InfinitePay não chegou.
// Vale igual ao webhook — reusa confirmPaidOrder (mesma transação, estoque,
// cupom, encomenda sinal/saldo e contabilidade via paidVerified) e os dois
// caminhos não duplicam: quem confirmar primeiro vence, o outro vira
// already_paid sem mexer em nada. Encomenda com sinal já pago e saldo aberto
// confirma o saldo. Cancelado/expirado/dinheiro não confirma por aqui.
export async function confirmManualPayment(db, orderId, { by = 'admin', now = Date.now() } = {}) {
  const ref = db.collection('orders').doc(orderId);
  const snap = await ref.get();
  if (!snap.exists) throw new OrderError('Pedido não encontrado.', 'not_found');
  const o = snap.data() || {};
  if (o.paymentMethod === 'cash') {
    throw new OrderError('Pedido em dinheiro se confirma pelo botão "Confirmar pedido".', 'cash_order');
  }
  if (['Cancelado', 'Expirado'].includes(o.status)) {
    throw new OrderError(`Pedido ${o.status.toLowerCase()} não pode ter pagamento confirmado por aqui. Fale com o cliente.`, 'terminal_order');
  }
  // Saldo da encomenda (sinal já confirmado, saldo na entrega pago via Pix direto)
  if (o.kind === 'encomenda' && o.paidVerified && Number(o.encomenda?.balanceCents) > 0) {
    return db.runTransaction(async (tx) => {
      const s2 = await tx.get(ref);
      if (!s2.exists) throw new OrderError('Pedido não encontrado.', 'not_found');
      const cur = s2.data() || {};
      const balance = Number(cur.encomenda?.balanceCents) || 0;
      if (balance <= 0) return { outcome: 'already_paid', order: { ...cur, id: orderId } };
      const totalCents = Math.round(Number(cur.total || 0) * 100);
      const patch = {
        encomenda: { ...(cur.encomenda || {}), paidCents: totalCents, balanceCents: 0, balancePaidAt: new Date(now).toISOString() },
        manualBalanceConfirmed: true,
        manualBalanceConfirmedBy: String(by).slice(0, 80),
        manualBalanceConfirmedAt: now,
        manualBalanceExpectedCents: balance,
      };
      tx.update(ref, patch);
      return { outcome: 'balance_confirmed', expectedCents: balance, order: { ...cur, id: orderId, ...patch } };
    });
  }
  if (o.paidVerified) return { outcome: 'already_paid', order: { ...o, id: orderId } };
  if (o.status !== 'Aguardando Pagamento') {
    throw new OrderError(`Pedido em "${o.status}" não está aguardando pagamento.`, 'not_awaiting_payment');
  }
  const result = await confirmPaidOrder(db, orderId, { manualBy: by, now });
  if (result.outcome === 'not_found') throw new OrderError('Pedido não encontrado.', 'not_found');
  if (result.outcome === 'amount_mismatch' || result.outcome === 'needs_attention') {
    throw new OrderError('Não foi possível confirmar: pagamento/estoque divergente. Confira o pedido antes de entregar.', result.outcome);
  }
  const expectedCents =
    o.kind === 'encomenda' && Number(o.encomenda?.dueNowCents) > 0
      ? Number(o.encomenda.dueNowCents)
      : Math.round(Number(o.total || 0) * 100);
  return { ...result, expectedCents };
}

// Compatibilidade: re-debita estoque devolvido (sem mexer em status/cupom).
// O fluxo de pagamento usa confirmPaidOrder, que faz tudo numa transação só.
export async function reclaimStock(db, orderId, { now = Date.now() } = {}) {
  const ref = db.collection('orders').doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { shortage: false };
    const o = snap.data() || {};
    if (!(o.stockDebited === true && o.stockReturned === true)) return { shortage: false };
    const { demand, productSnaps } = await readDemandAndCoupon(db, tx, o);
    let shortage = false;
    for (const [productId, quantity] of demand) {
      const p = productSnaps.get(productId);
      const cur = p?.exists && Number.isFinite(p.data?.stock) ? p.data.stock : 0;
      if (!p?.exists || cur < quantity) shortage = true;
    }
    if (shortage) {
      tx.update(ref, { stockShortage: true, needsAdminAttention: true, attentionReason: 'paid_after_expiry_stock_shortage' });
      return { shortage: true };
    }
    for (const [productId, quantity] of demand) {
      const p = productSnaps.get(productId);
      tx.update(p.ref, { stock: Number(p.data.stock) - quantity });
    }
    tx.update(ref, { stockReturned: false, stockShortage: false });
    if (demand.size > 0) {
      tx.create(
        db.collection('stock_logs').doc(),
        buildOrderStockLog({ ...o, id: orderId }, { direction: 'out', reason: 'order_reclaimed', now })
      );
    }
    return { shortage: false };
  });
}

export async function sweepExpired(db, { now = Date.now(), limit = 50 } = {}) {
  let docs;
  try {
    // Query ideal: só vencidos, mais antigos primeiro (D9). Exige índice
    // composto (status + expiresAt); sem ele, cai para a varredura abaixo.
    const snap = await db
      .collection('orders')
      .where('status', '==', 'Aguardando Pagamento')
      .where('expiresAt', '<=', now)
      .orderBy('expiresAt', 'asc')
      .limit(limit)
      .get();
    docs = snap.docs;
  } catch (err) {
    console.warn('sweepExpired: query composta indisponível, usando varredura', err?.message || err);
    const snap = await db
      .collection('orders')
      .where('status', '==', 'Aguardando Pagamento')
      .limit(200)
      .get();
    docs = snap.docs
      .filter((doc) => {
        const d = doc.data() || {};
        return d.expiresAt && d.expiresAt <= now;
      })
      .sort((a, b) => Number(a.data()?.expiresAt || 0) - Number(b.data()?.expiresAt || 0))
      .slice(0, limit);
  }
  let released = 0;
  let errors = 0;
  for (const doc of docs) {
    // Pedido "veneno" não aborta os demais (D9).
    try {
      const r = await releaseOrder(db, doc.id, 'expire', { now });
      if (r.ok && !r.already) released += 1;
    } catch (err) {
      errors += 1;
      console.error('sweepExpired: pedido falhou, seguindo os demais', doc.id, err?.message || err);
    }
  }
  return { released, scanned: docs.length, errors };
}

// ---- Prioridade na fila: pedido esperando a loja há mais de 10 min ----
// Regra do Luan (2026-12-22): pedido criado e há mais de 10 minutos na fila
// sem a loja agir entra em "Precisa de atenção" no admin e dispara UMA
// notificação de prioridade. "Na fila" = aguardando a loja:
// - dinheiro aguardando confirmação ("Aguardando Pagamento" + cash), ou
// - pago/confirmado aguardando atendimento ("Pedido Recebido").
// Pix/cartão aguardando pagamento NÃO entra (quem falta agir é o cliente).
// Agendada já confirmada também não: a ação dela é à noite, no horário;
// dinheiro agendado aguardando confirmação entra, porque confirmar é ato
// da loja e o pedido expira sem isso. Cancelado/expirado/entregue e
// estados já avançados nunca disparam.
export const QUEUE_PRIORITY_MS = 10 * 60 * 1000;
export const QUEUE_PRIORITY_CLAIM_KEY = 'queue_priority_push';

export function isQueueWaitingOrder(order) {
  if (!order || typeof order !== 'object') return false;
  if (order.kind === 'encomenda') return false; // festa é para data futura, não fila do dia
  if (order.status === 'Aguardando Pagamento') {
    return order.paymentMethod === 'cash' || order.cashConfirmationPending === true || order.paidVerified === true;
  }
  if (order.status === 'Pedido Recebido') {
    return order.deliveryMode !== 'scheduled';
  }
  return false;
}

export function queueWaitMs(order, now = Date.now()) {
  const created = Number(order?.createdAtTimestamp || 0);
  if (!Number.isFinite(created) || created <= 0) return 0;
  return Math.max(0, now - created);
}

export function isQueuePriorityOrder(order, now = Date.now()) {
  return isQueueWaitingOrder(order) && queueWaitMs(order, now) > QUEUE_PRIORITY_MS;
}

// Varredura oportunista (sem cron no plano atual): chamada junto do
// sweep-expired, que o site já dispara ao abrir e o admin repete a cada
// minuto com o painel aberto. Para cada pedido na fila há >10 min, faz o
// claim em transação (relê o estado: se avançou/cancelou, não dispara) e
// só então chama notify(order, waitMinutes). Falha no envio libera o
// claim para a próxima varredura tentar de novo — nunca marca como
// enviado sem ter enviado, e nunca dispara duas vezes.
export async function sweepQueuePriority(db, { now = Date.now(), limit = 20, notify } = {}) {
  const statuses = ['Aguardando Pagamento', 'Pedido Recebido'];
  const snaps = await Promise.all(
    statuses.map((status) =>
      db.collection('orders').where('status', '==', status).limit(200).get()
    )
  );
  const candidates = snaps
    .flatMap((snap) => snap.docs)
    .map((doc) => ({ id: doc.id, data: doc.data() || {} }))
    .filter(({ data }) => isQueuePriorityOrder(data, now) && !data.notified?.[QUEUE_PRIORITY_CLAIM_KEY])
    .sort((a, b) => Number(a.data.createdAtTimestamp || 0) - Number(b.data.createdAtTimestamp || 0))
    .slice(0, limit);

  let notified = 0;
  let failed = 0;
  for (const { id } of candidates) {
    try {
      const ref = db.collection('orders').doc(id);
      const claimedOrder = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return null;
        const data = snap.data() || {};
        if (!isQueuePriorityOrder(data, now) || data.notified?.[QUEUE_PRIORITY_CLAIM_KEY]) {
          return null;
        }
        tx.set(
          ref,
          {
            notified: { [QUEUE_PRIORITY_CLAIM_KEY]: true },
            queuePriorityNotifiedAt: now,
          },
          { merge: true }
        );
        return { ...data, id };
      });
      if (!claimedOrder) continue;
      const waitMinutes = Math.floor(queueWaitMs(claimedOrder, now) / 60000);
      const result = typeof notify === 'function' ? await notify(claimedOrder, waitMinutes) : { ok: true };
      if (result?.ok) {
        notified += 1;
      } else {
        failed += 1;
        await ref
          .set(
            {
              notified: { [QUEUE_PRIORITY_CLAIM_KEY]: FieldValue.delete() },
              queuePriorityNotifiedAt: FieldValue.delete(),
            },
            { merge: true }
          )
          .catch(() => {});
      }
    } catch (err) {
      failed += 1;
      console.error('sweepQueuePriority: pedido falhou, seguindo os demais', id, err?.message || err);
    }
  }
  return { notified, failed, scanned: candidates.length };
}

// ---- Cupom: renomear/excluir sem orfanar uso pendente (D7) ----
// Pedido pendente = aguardando pagamento/confirmação ou precisando de
// atenção: release/reconsume ainda vão procurar o código gravado nele.
function couponPendingOrders(snap) {
  return (snap?.docs || []).filter((doc) => {
    const o = doc.data() || {};
    return o.status === 'Aguardando Pagamento' || o.needsAdminAttention === true;
  });
}

async function assertCouponHasNoPendingOrders(db, code) {
  const snap = await db.collection('orders').where('couponCode', '==', code).limit(500).get();
  const pending = couponPendingOrders(snap);
  if (pending.length > 0) {
    throw new OrderError(
      `Cupom ${code} tem ${pending.length} pedido(s) pendente(s) (${pending
        .slice(0, 3)
        .map((d) => d.id)
        .join(', ')}). Aguarde concluir/expirar ou resolva a atenção antes de renomear/excluir.`,
      'coupon_in_use'
    );
  }
}

export async function renameCouponGuarded(db, fromRaw, toRaw, { now = Date.now() } = {}) {
  const from = normalizeCouponCode(fromRaw);
  const to = normalizeCouponCode(toRaw);
  if (!from || !to || from === to) throw new OrderError('Informe códigos de cupom válidos e diferentes.');
  await assertCouponHasNoPendingOrders(db, from);
  const sourceRef = db.collection('coupons').doc(from);
  const targetRef = db.collection('coupons').doc(to);
  // Usages pré-lidos (query não roda dentro da transação no padrão atual) e
  // reconferidos um a um; usedCount mudando no meio aborta.
  const [sourcePre, usagesSnap] = await Promise.all([
    sourceRef.get(),
    sourceRef.collection('usages').limit(200).get(),
  ]);
  if (!sourcePre.exists) throw new OrderError(`Cupom ${from} não encontrado.`, 'invalid_coupon');
  if (usagesSnap.size >= 200) {
    throw new OrderError('Cupom com usos demais para renomear com segurança. Crie um cupom novo.');
  }
  const preUsedCount = Math.max(0, Number(sourcePre.data()?.usedCount || 0));
  return db.runTransaction(async (tx) => {
    const [sourceSnap, targetSnap, ...usageSnaps] = await Promise.all([
      tx.get(sourceRef),
      tx.get(targetRef),
      ...usagesSnap.docs.map((d) => tx.get(d.ref)),
    ]);
    if (!sourceSnap.exists) throw new OrderError(`Cupom ${from} não encontrado.`, 'invalid_coupon');
    if (targetSnap.exists) throw new OrderError(`Já existe um cupom com o código ${to}.`);
    const source = sourceSnap.data() || {};
    if (Math.max(0, Number(source.usedCount || 0)) !== preUsedCount) {
      throw new OrderError('O cupom foi usado durante a renomeação. Tente novamente.');
    }
    tx.set(targetRef, { ...source, renamedFrom: from, renamedAt: now });
    for (const usage of usageSnaps) {
      if (!usage.exists) continue;
      tx.set(targetRef.collection('usages').doc(usage.id), usage.data());
      tx.delete(usage.ref);
    }
    tx.delete(sourceRef);
    return { ok: true, from, to };
  });
}

export async function deleteCouponGuarded(db, codeRaw) {
  const code = normalizeCouponCode(codeRaw);
  if (!code) throw new OrderError('Informe um código de cupom válido.');
  await assertCouponHasNoPendingOrders(db, code);
  const ref = db.collection('coupons').doc(code);
  const [preSnap, usagesSnap] = await Promise.all([
    ref.get(),
    ref.collection('usages').limit(200).get(),
  ]);
  if (!preSnap.exists) throw new OrderError(`Cupom ${code} não encontrado.`, 'invalid_coupon');
  if (usagesSnap.size >= 200) {
    throw new OrderError('Cupom com usos demais para excluir com segurança. Desative o cupom em vez de excluir.');
  }
  const preUsedCount = Math.max(0, Number(preSnap.data()?.usedCount || 0));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new OrderError(`Cupom ${code} não encontrado.`, 'invalid_coupon');
    if (Math.max(0, Number(snap.data()?.usedCount || 0)) !== preUsedCount) {
      throw new OrderError('O cupom foi usado durante a exclusão. Tente novamente.');
    }
    for (const usage of usagesSnap.docs) tx.delete(usage.ref);
    tx.delete(ref);
    return { ok: true, code };
  });
}

// ---------- Status do pedido pelo admin + link de acompanhamento ----------
// Espelho da máquina de estados do front (src/orderStatus.ts, N7): o servidor
// confere de novo, então painel antigo/adulterado não pula etapa nem marca
// entregue sem pagamento. Cancelamento NÃO passa por aqui (é o
// /api/cancel-order, que devolve estoque/cupom e marca reembolso).
export const TRACKING_LINK_REQUIRED_MESSAGE =
  'Cole o link de acompanhamento da viagem (Uber, 99 ou outro serviço) para marcar como "Saiu pra entrega".';
export const TRACKING_LINK_INVALID_MESSAGE =
  'Link inválido: cole o endereço completo de acompanhamento, começando com https:// (ex.: link da Uber ou da 99).';

// Mesmo critério do front (src/services/deliveryTracking.ts): URL http/https
// completa, sem espaços nem credenciais embutidas.
export function validateTrackingUrl(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return { ok: false, error: TRACKING_LINK_REQUIRED_MESSAGE };
  if (text.length > 2000 || /\s/.test(text)) {
    return { ok: false, error: TRACKING_LINK_INVALID_MESSAGE };
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, error: TRACKING_LINK_INVALID_MESSAGE };
  }
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    !parsed.hostname.includes('.') ||
    parsed.username ||
    parsed.password
  ) {
    return { ok: false, error: TRACKING_LINK_INVALID_MESSAGE };
  }
  return { ok: true, url: parsed.toString() };
}

const orderDeliveryMode = (o) =>
  o?.deliveryMode === 'scheduled' || o?.deliveryMode === 'pickup' || o?.deliveryMode === 'flash'
    ? o.deliveryMode
    : o?.customer?.deliveryMode === 'scheduled' || o?.customer?.deliveryMode === 'pickup'
      ? o.customer.deliveryMode
      : o?.customer?.pickup === true || o?.customer?.number === 'Retirada'
        ? 'pickup'
        : 'flash';

export function allowedAdminNextStatuses(order) {
  const pickup = orderDeliveryMode(order) === 'pickup';
  switch (order?.status) {
    case 'Aguardando Pagamento': {
      const canConfirm =
        order.paymentMethod === 'cash' || order.cashConfirmationPending || order.paidVerified;
      return canConfirm ? ['Pedido Recebido', 'Cancelado'] : ['Cancelado'];
    }
    case 'Pedido Recebido':
      return pickup ? ['Pronto para Retirada', 'Cancelado'] : ['Separado para Entrega', 'Cancelado'];
    case 'Separado para Entrega':
      return pickup ? ['Pronto para Retirada', 'Cancelado'] : ['Saiu para Entrega', 'Cancelado'];
    case 'Saiu para Entrega':
      return ['Entregue', 'Cancelado'];
    case 'Pronto para Retirada':
      return ['Entregue', 'Cancelado'];
    default:
      return [];
  }
}

// Atualiza o status (admin já autenticado por quem chama). Entrega FLASH
// saindo pra entrega exige link de acompanhamento válido: sem link (nem
// colado agora nem já salvo no pedido) o status NÃO muda. Com o pedido já
// em "Saiu para Entrega", a mesma chamada com link novo só corrige o link.
// Agendada/retirada nunca pedem nem gravam link.
export async function updateOrderStatusAdmin(db, orderId, nextStatus, { trackingUrl, now = Date.now() } = {}) {
  const ref = db.collection('orders').doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new OrderError('Pedido não encontrado.', 'not_found');
    const order = snap.data() || {};
    const mode = orderDeliveryMode(order);
    const isFlash = mode === 'flash';

    // Correção do link com o pedido já a caminho: status não muda.
    if (nextStatus === order.status) {
      if (nextStatus === 'Saiu para Entrega' && isFlash && trackingUrl !== undefined) {
        const validated = validateTrackingUrl(trackingUrl);
        if (!validated.ok) throw new OrderError(validated.error, 'invalid_tracking_url');
        tx.update(ref, { deliveryTrackingUrl: validated.url, statusUpdatedAt: now });
        return { ok: true, status: nextStatus, deliveryTrackingUrl: validated.url };
      }
      return { ok: true, status: nextStatus, deliveryTrackingUrl: order.deliveryTrackingUrl || undefined };
    }

    if (nextStatus === 'Cancelado') {
      throw new OrderError('Use o cancelamento do pedido para devolver os itens ao estoque.', 'use_cancel');
    }
    if (!allowedAdminNextStatuses(order).includes(nextStatus)) {
      throw new OrderError(
        `Transição inválida: pedido em "${order.status}" não pode ir para "${nextStatus}".`,
        'invalid_transition'
      );
    }

    const patch = { status: nextStatus, statusUpdatedAt: now };
    if (nextStatus === 'Saiu para Entrega' && isFlash) {
      const candidate =
        trackingUrl !== undefined && String(trackingUrl).trim()
          ? trackingUrl
          : order.deliveryTrackingUrl;
      const validated = validateTrackingUrl(candidate);
      if (!validated.ok) throw new OrderError(validated.error, 'invalid_tracking_url');
      patch.deliveryTrackingUrl = validated.url;
    }
    if (nextStatus === 'Entregue') {
      patch.deliveredAt = now;
      patch.deliveredBy = 'admin';
      // Entregue quita o saldo da encomenda (inclusive Pix/cartão 50%):
      // o restante é recebido na entrega e a contabilidade fecha.
      if (order.kind === 'encomenda') {
        const totalCents =
          Math.round(Number(order.encomenda?.totalCents) || 0) ||
          Math.round(Number(order.total || 0) * 100);
        patch.encomenda = {
          ...(patch.encomenda || order.encomenda || {}),
          paidCents: totalCents,
          balanceCents: 0,
          settledAt: now,
        };
        patch.cashConfirmationPending = FieldValue.delete();
        patch.cashConfirmBy = FieldValue.delete();
        patch.expiresAt = FieldValue.delete();
      }
    }
    tx.update(ref, patch);
    return {
      ok: true,
      status: nextStatus,
      deliveryTrackingUrl: patch.deliveryTrackingUrl || order.deliveryTrackingUrl || undefined,
    };
  });
}

// Cliente confirma "Recebi meu pedido" (pedido do Luan em 2026-12-22, ALÉM
// do link de acompanhamento, que continua obrigatório na flash). Só o dono
// (guestId verificado do cookie assinado, conferido aqui dentro da
// transação), só com o pedido exatamente em "Saiu para Entrega" (flash ou
// agendada a caminho; retirada não), idempotente se já foi confirmado pelo
// cliente, nunca reabre cancelado/finalizado. Registra deliveredBy/customer.
export async function confirmOrderReceivedByCustomer(db, orderId, guestId, { now = Date.now() } = {}) {
  const ref = db.collection('orders').doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new OrderError('Pedido não encontrado.', 'not_found');
    const order = snap.data() || {};
    const ownerGuestId = order.customer?.guestId;
    if (!guestId || !ownerGuestId || ownerGuestId !== guestId) {
      throw new OrderError('Não foi possível confirmar este pedido.', 'not_owner');
    }
    if (order.status === 'Entregue' && order.deliveredBy === 'customer') {
      return { ok: true, status: 'Entregue', alreadyConfirmed: true, order: { ...order, id: orderId } };
    }
    if (order.status !== 'Saiu para Entrega' || orderDeliveryMode(order) === 'pickup') {
      throw new OrderError(
        'Este pedido ainda não saiu para entrega, então não dá para confirmar o recebimento.',
        'not_out_for_delivery'
      );
    }
    const patch = {
      status: 'Entregue',
      statusUpdatedAt: now,
      deliveredAt: now,
      deliveredBy: 'customer',
      customerConfirmedAt: now,
    };
    if (order.kind === 'encomenda') {
      // Entregue quita o saldo também na confirmação do cliente.
      const totalCents =
        Math.round(Number(order.encomenda?.totalCents) || 0) ||
        Math.round(Number(order.total || 0) * 100);
      patch.encomenda = {
        ...(order.encomenda || {}),
        paidCents: totalCents,
        balanceCents: 0,
        settledAt: now,
      };
    }
    // Encomenda/mini não entra no lembrete de avaliação de sabor.
    const isEncomenda =
      order.kind === 'encomenda' ||
      (Array.isArray(order.items) &&
        order.items.some((i) => String(i?.product?.id || '').startsWith('mini-')));
    if (!isEncomenda && order.reviewed !== true && !order.reviewReminderNextAt) {
      patch.reviewReminderNextAt = now + 5 * 60 * 1000;
    }
    tx.update(ref, patch);
    return { ok: true, status: 'Entregue', alreadyConfirmed: false, order: { ...order, ...patch, id: orderId } };
  });
}
