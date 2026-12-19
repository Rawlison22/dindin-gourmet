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
// pedido falso em dinheiro trave o estoque para sempre (A2). Para entrega
// agendada o prazo vai até 1h depois do horário agendado (ver cashExpiresAt).
export const CASH_TTL_MS = 2 * 60 * 60 * 1000;
export const MAX_ORDER_LINES = 50;
export const MAX_TOTAL_ITEMS = 100;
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
  const orderId = str(raw?.orderId, 40);
  if (!/^PED-[A-Za-z0-9]{3,20}$/.test(orderId)) throw new OrderError('Pedido inválido.');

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

  let changeForCents = null;
  if (paymentMethod === 'cash') {
    const parsed = parseChangeForCents(raw?.changeFor);
    if (!parsed.ok) throw new OrderError(parsed.error);
    changeForCents = parsed.cents;
  }

  return {
    orderId,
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

// Prazo para a loja confirmar um pedido em dinheiro. Agendada: até 1h depois
// do horário escolhido (nunca menos que CASH_TTL_MS a partir de agora).
export function cashExpiresAt({ deliveryMode, scheduledDate, scheduledTime } = {}, now = Date.now()) {
  let expires = now + CASH_TTL_MS;
  if (deliveryMode === 'scheduled' && scheduledDate && scheduledTime) {
    const slotMs = Date.parse(`${scheduledDate}T${scheduledTime}:00-03:00`);
    if (Number.isFinite(slotMs)) expires = Math.max(expires, slotMs + 60 * 60 * 1000);
  }
  return expires;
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

  return db.runTransaction(async (tx) => {
    // Idempotência: mesmo orderId + mesmo conteúdo devolve o pedido já criado
    // (sem debitar estoque/cupom de novo). Conteúdo diferente = conflito.
    const existingSnap = await tx.get(orderRef);
    if (existingSnap.exists) {
      const existing = existingSnap.data() || {};
      const same = existing.idempotencyHash === hash || legacySameOrder(existing, input);
      if (same && !['Cancelado', 'Expirado'].includes(existing.status)) {
        return { ...existing, id: input.orderId, idempotentReplay: true };
      }
      throw new OrderError('Número de pedido repetido. Tente de novo.', 'id_conflict');
    }

    const storeSnap = await tx.get(storeRef);
    if (storeSnap.exists && storeSnap.data()?.open === false) {
      const msg = str(storeSnap.data()?.closedMessage, 240) || 'A loja está fechada no momento para novos pedidos.';
      throw new OrderError(msg, 'store_closed');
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

    let subtotalCents = 0;
    let costSubtotalCents = 0;
    let hasCostData = false;
    const items = expandedLines.map(({ productId, quantity, product: p, components }) => {
      const price = Number(p.price);
      if (!Number.isFinite(price) || price < 0) {
        throw new OrderError('Um dos produtos está com preço inválido no momento.', 'unavailable');
      }
      const priceCents = Math.round(price * 100);
      subtotalCents += priceCents * quantity;
      // Custo interno (contabilidade): combo soma o custo dos componentes.
      // Nunca vai no snapshot do item nem na resposta ao cliente (A7).
      if (components) {
        let comboCostCents = 0;
        let complete = true;
        for (const comp of components) {
          const cp = productsById.get(comp.productId);
          if (!Number.isFinite(cp?.costPrice) || cp.costPrice < 0) {
            complete = false;
            break;
          }
          comboCostCents += Math.round(cp.costPrice * 100) * comp.quantity;
        }
        if (complete) {
          hasCostData = true;
          costSubtotalCents += comboCostCents * quantity;
        }
      } else if (Number.isFinite(p.costPrice) && p.costPrice > 0) {
        hasCostData = true;
        costSubtotalCents += Math.round(p.costPrice * 100) * quantity;
      }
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
      expiresAt: online ? now + PAYMENT_TTL_MS : cashExpiresAt(input, now),
      ...(online ? {} : { cashConfirmationPending: true }),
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
  const usageSnaps = [];
  if (couponRef) {
    for (const key of usageKeys) {
      if (typeof key === 'string' && key) {
        const ref = couponRef.collection('usages').doc(key);
        usageSnaps.push({ key, ref, snap: await tx.get(ref) });
      }
    }
  }
  return { demand, productSnaps, couponRef, couponSnap, usageSnaps };
}

export async function releaseOrder(db, orderId, mode, { now = Date.now() } = {}) {
  const ref = db.collection('orders').doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { ok: false, reason: 'not_found' };
    const o = snap.data() || {};
    if (o.stockReturned && ['Cancelado', 'Expirado'].includes(o.status)) {
      return { ok: true, status: o.status, already: true };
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
      if (o.status !== 'Aguardando Pagamento' || o.paidVerified) {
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
    tx.update(ref, {
      status: newStatus,
      ...(restock ? { stockReturned: true } : {}),
      ...(shouldReleaseCoupon ? { couponReleased: true } : {}),
      ...(newStatus === 'Cancelado'
        ? { cancelledBy: mode === 'admin' ? 'admin' : mode === 'link_failed' ? 'system' : 'customer', cancelledAt: now }
        : {}),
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
    return { ok: true, status: newStatus };
  });
}

// Confirma pagamento online em UMA transação relendo o estado atual (A4/A5/A6):
// - Aguardando Pagamento -> "Pedido Recebido";
// - Expirado -> re-debita estoque por componente e reconsome o cupom; se
//   faltar estoque, NÃO confirma: mantém "Expirado" com paidVerified +
//   needsAdminAttention/attentionReason para o admin resolver (reembolso ou
//   produção manual), e quem chama ainda alerta a loja;
// - Cancelado -> nunca ressuscita sozinho: marca needsAdminAttention;
// - valor pago divergente do total -> não confirma, marca atenção.
// Retorna { outcome, order, shortage? }.
export async function confirmPaidOrder(db, orderId, { paidAmountCents = null, now = Date.now() } = {}) {
  const ref = db.collection('orders').doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { outcome: 'not_found', order: null };
    const o = snap.data() || {};
    const order = { ...o, id: orderId };
    if (o.paymentMethod === 'cash') return { outcome: 'not_online', order };
    if (o.paidVerified && !['Cancelado', 'Expirado'].includes(o.status)) {
      return { outcome: 'already_paid', order };
    }

    const totalCents = Math.round(Number(o.total || 0) * 100);
    const paidAt = new Date(now).toISOString();
    if (paidAmountCents !== null && paidAmountCents !== undefined && Number(paidAmountCents) !== totalCents) {
      const patch = {
        needsAdminAttention: true,
        attentionReason: 'amount_mismatch',
        paidAmountCents: Number(paidAmountCents),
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
        ...(paidAmountCents != null ? { paidAmountCents: Number(paidAmountCents) } : {}),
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
          ...(paidAmountCents != null ? { paidAmountCents: Number(paidAmountCents) } : {}),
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

    const patch = {
      paidVerified: true,
      paidAt,
      ...(o.status === 'Aguardando Pagamento' || o.status === 'Expirado'
        ? { status: 'Pedido Recebido' }
        : {}),
      ...(o.status === 'Expirado' ? { paidAfterExpiry: true } : {}),
      ...(needsDebit ? { stockReturned: false, stockShortage: false } : {}),
      ...(needsCoupon ? { couponReleased: false } : {}),
      ...(couponConflict
        ? { needsAdminAttention: true, attentionReason: 'coupon_reconsume_conflict' }
        : { needsAdminAttention: false }),
      ...(paidAmountCents != null ? { paidAmountCents: Number(paidAmountCents) } : {}),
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
    const { expiresAt: _removed, ...patchView } = patch;
    return { outcome: 'confirmed', order: { ...order, ...patchView } };
  });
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
    // Query ideal: só vencidos. Exige índice composto (status + expiresAt);
    // se ele ainda não existir no Firestore, cai para a varredura abaixo.
    const snap = await db
      .collection('orders')
      .where('status', '==', 'Aguardando Pagamento')
      .where('expiresAt', '<=', now)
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
    docs = snap.docs.filter((doc) => {
      const d = doc.data() || {};
      return d.expiresAt && d.expiresAt <= now;
    });
  }
  let released = 0;
  for (const doc of docs) {
    const r = await releaseOrder(db, doc.id, 'expire', { now });
    if (r.ok && !r.already) released += 1;
  }
  return { released, scanned: docs.length };
}
