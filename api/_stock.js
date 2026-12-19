import { FieldValue } from 'firebase-admin/firestore';

export class OrderError extends Error {
  constructor(message, code = 'invalid') {
    super(message);
    this.code = code;
  }
}

const PAYMENTS = ['pix', 'credit_card', 'cash'];
export const PAYMENT_TTL_MS = 15 * 60 * 1000;
export const normalizeCouponCode = (v) =>
  typeof v === 'string'
    ? v.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24)
    : '';

export function couponCustomerUsageKeys({ guestId, whatsapp } = {}) {
  const keys = [];
  const g = typeof guestId === 'string' ? guestId.trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) : '';
  if (g) keys.push(`g_${g}`);
  let digits = String(whatsapp || '').replace(/\D/g, '');
  if (digits.startsWith('55') && digits.length >= 12) digits = digits.slice(2);
  digits = digits.replace(/^0+/, '');
  if (digits.length >= 8 && digits.length <= 13) keys.push(`w_${digits}`);
  return Array.from(new Set(keys));
}

const moneyLabel = (n) => `R$ ${Number(n || 0).toFixed(2).replace('.', ',')}`;
const paymentName = (m) => (m === 'pix' ? 'Pix' : m === 'credit_card' ? 'Cartão' : m === 'cash' ? 'Dinheiro' : 'Pedido');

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

function validateInput(raw) {
  const c = raw?.customer || {};
  const pickup = Boolean(raw?.pickup || c.pickup);
  const orderId = str(raw?.orderId, 40);
  if (!/^PED-[A-Za-z0-9]{3,20}$/.test(orderId)) throw new OrderError('Pedido inválido.');

  const qty = new Map();
  for (const it of Array.isArray(raw?.items) ? raw.items.slice(0, 50) : []) {
    const id = str(it?.productId ?? it?.product?.id, 100);
    const q = Math.floor(Number(it?.quantity));
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || !(q >= 1 && q <= 99)) {
      throw new OrderError('Item inválido no carrinho.');
    }
    qty.set(id, (qty.get(id) || 0) + q);
  }
  if (qty.size === 0) throw new OrderError('Carrinho vazio.');

  const cepDigits = String(c.cep || '').replace(/\D/g, '').slice(0, 8);
  const rawMode = raw?.deliveryMode || c.deliveryMode;
  const deliveryMode = pickup ? 'pickup' : rawMode === 'scheduled' ? 'scheduled' : 'flash';
  const scheduledDate = deliveryMode === 'scheduled' ? str(raw?.scheduledDate || c.scheduledDate, 16) : '';
  const scheduledTime = deliveryMode === 'scheduled' ? str(raw?.scheduledTime || c.scheduledTime, 10) : '';
  const customer = {
    guestId: str(c.guestId, 40),
    name: str(c.name, 120),
    whatsapp: str(c.whatsapp, 30),
    cep: cepDigits,
    street: pickup
      ? str(c.street, 160) || 'Retirada no local — Cond. Bosque Tropical'
      : str(c.street, 160),
    neighborhood: pickup ? str(c.neighborhood, 100) || 'Muçumago' : str(c.neighborhood, 100),
    city: pickup ? str(c.city, 100) || 'João Pessoa - PB' : str(c.city, 100),
    number: pickup ? str(c.number, 20) || 'Retirada' : str(c.number, 20),
    complement: str(c.complement, 80),
    distanceKm: pickup ? 0 : Math.round(num(c.distanceKm, 0, 100) * 10) / 10,
    deliveryMode,
    ...(scheduledDate ? { scheduledDate } : {}),
    ...(scheduledTime ? { scheduledTime } : {}),
  };

  if (!customer.guestId || !customer.name || customer.whatsapp.length < 8) {
    throw new OrderError('Preencha seu nome e número de WhatsApp.');
  }

  if (!pickup && (!customer.number || customer.cep.length !== 8)) {
    throw new OrderError('Preencha nome, WhatsApp, CEP e número.');
  }

  const paymentMethod = PAYMENTS.includes(raw?.paymentMethod) ? raw.paymentMethod : null;
  if (!paymentMethod) throw new OrderError('Forma de pagamento inválida.');

  return {
    orderId,
    qty,
    customer,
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
    deliveryFeeCents: pickup ? 0 : Math.round(num(raw?.deliveryFee, 0, 200) * 100),
    changeFor: paymentMethod === 'cash' ? str(raw?.changeFor, 30) : '',
    couponCode: normalizeCouponCode(raw?.couponCode),
  };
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
  const input = validateInput(raw);
  const online = input.paymentMethod !== 'cash';
  const orderRef = db.collection('orders').doc(input.orderId);
  const storeRef = db.collection('settings').doc('store');
  const couponRef = input.couponCode ? db.collection('coupons').doc(input.couponCode) : null;

  return db.runTransaction(async (tx) => {
    const storeSnap = await tx.get(storeRef);
    if (storeSnap.exists && storeSnap.data()?.open === false) {
      const msg = str(storeSnap.data()?.closedMessage, 240) || 'A loja está fechada no momento para novos pedidos.';
      throw new OrderError(msg, 'store_closed');
    }

    if ((await tx.get(orderRef)).exists) {
      throw new OrderError('Número de pedido repetido. Tente de novo.', 'id_conflict');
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
          whatsapp: input.customer.whatsapp,
        })
      : [];
    const usageRefs = isOnePerCustomer
      ? usageKeys.map((k) => couponRef.collection('usages').doc(k))
      : [];
    if (usageRefs.length > 0) {
      const usageSnaps = [];
      for (const uRef of usageRefs) usageSnaps.push(await tx.get(uRef));
      if (usageSnaps.some((s) => s.exists)) {
        throw new OrderError(
          'Você já utilizou este cupom (limite de 1 uso por cliente).',
          'invalid_coupon'
        );
      }
    }

    const entries = [...input.qty.entries()];
    const snaps = [];
    for (const [id] of entries) snaps.push(await tx.get(db.collection('products').doc(id)));

    const items = [];
    let subtotalCents = 0;
    let costSubtotalCents = 0;
    let hasCostData = false;
    entries.forEach(([id, quantity], i) => {
      const snap = snaps[i];
      const p = snap?.exists ? snap.data() : null;
      if (!p || !p.available) {
        throw new OrderError('Um dos produtos não está mais disponível.', 'unavailable');
      }
      const stock = Number.isFinite(p.stock) ? p.stock : 0;
      if (stock <= 0) {
        throw new OrderError(`${p.name}: Estoque zerado, favor aguardar reposição.`, 'out_of_stock');
      }
      if (stock < quantity) {
        throw new OrderError(`${p.name}: restam apenas ${stock} unidade(s) em estoque.`, 'out_of_stock');
      }
      const priceCents = Math.round(p.price * 100);
      subtotalCents += priceCents * quantity;
      if (Number.isFinite(p.costPrice) && p.costPrice > 0) {
        hasCostData = true;
        costSubtotalCents += Math.round(p.costPrice * 100) * quantity;
      }
      items.push({
        ref: snap.ref ?? db.collection('products').doc(id),
        newStock: stock - quantity,
        line: {
          product: {
            id,
            name: p.name,
            description: p.description || '',
            price: priceCents / 100,
            image: slimImage(p.image),
            available: true,
            ...(typeof p.category === 'string' ? { category: p.category } : {}),
            ...(Number.isFinite(p.costPrice) && p.costPrice >= 0 ? { costPrice: p.costPrice } : {}),
          },
          quantity,
        },
      });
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

    const order = {
      id: input.orderId,
      customer: input.customer,
      items: items.map((i) => i.line),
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
      status: online ? 'Aguardando Pagamento' : 'Pedido Recebido',
      createdAt: new Date(now).toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'America/Fortaleza',
      }),
      createdAtTimestamp: now,
      stockDebited: true,
      ...(online ? { expiresAt: now + PAYMENT_TTL_MS } : {}),
      ...(input.changeFor ? { changeFor: input.changeFor } : {}),
    };

    for (const i of items) tx.update(i.ref, { stock: i.newStock });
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

export async function releaseOrder(db, orderId, mode, { now = Date.now() } = {}) {
  const ref = db.collection('orders').doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { ok: false, reason: 'not_found' };
    const o = snap.data() || {};
    if (o.stockReturned || ['Cancelado', 'Expirado'].includes(o.status)) {
      return { ok: true, status: o.status, already: true };
    }

    let newStatus;
    if (mode === 'cancel') {
      if (o.status !== 'Aguardando Pagamento' || o.paidVerified) {
        return { ok: false, reason: 'not_cancellable' };
      }
      newStatus = 'Cancelado';
    } else if (mode === 'expire') {
      if (
        o.status !== 'Aguardando Pagamento' ||
        o.paidVerified ||
        !(o.expiresAt && o.expiresAt < now)
      ) {
        return { ok: false, reason: 'not_expired' };
      }
      newStatus = 'Expirado';
    } else if (mode === 'admin') {
      if (o.status === 'Entregue') return { ok: false, reason: 'delivered' };
      newStatus = 'Cancelado';
    } else if (mode === 'link_failed') {
      newStatus = 'Cancelado';
    } else {
      return { ok: false, reason: 'invalid_mode' };
    }

    const restock = o.stockDebited === true;
    const lines = restock && Array.isArray(o.items) ? o.items : [];
    const validLines = lines.filter((line) => line?.product?.id && Number(line?.quantity) > 0);
    const psnaps = [];
    for (const line of validLines) {
      psnaps.push(await tx.get(db.collection('products').doc(line.product.id)));
    }
    const shouldReleaseCoupon = Boolean(
      o.couponCode && Number(o.discount) > 0 && !o.couponReleased
    );
    const couponRefToRelease = shouldReleaseCoupon
      ? db.collection('coupons').doc(String(o.couponCode))
      : null;
    const couponSnapToRelease = couponRefToRelease ? await tx.get(couponRefToRelease) : null;

    validLines.forEach((line, i) => {
      const p = psnaps[i];
      if (p?.exists) {
        const cur = Number.isFinite(p.data()?.stock) ? p.data().stock : 0;
        tx.update(p.ref ?? db.collection('products').doc(line.product.id), {
          stock: cur + Number(line.quantity),
        });
      }
    });
    if (shouldReleaseCoupon && couponSnapToRelease?.exists) {
      const curUsed = Number(couponSnapToRelease.data()?.usedCount || 0);
      tx.update(couponRefToRelease, { usedCount: Math.max(0, curUsed - 1) });
      const usageKeys = Array.isArray(o.couponCustomerKeys) ? o.couponCustomerKeys : [];
      for (const key of usageKeys) {
        if (typeof key === 'string' && key) {
          tx.delete(couponRefToRelease.collection('usages').doc(key));
        }
      }
    }
    tx.update(ref, {
      status: newStatus,
      ...(restock ? { stockReturned: true } : {}),
      ...(shouldReleaseCoupon ? { couponReleased: true } : {}),
      releasedAt: now,
    });
    if (restock && validLines.length > 0) {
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

export async function reclaimStock(db, orderId) {
  const ref = db.collection('orders').doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { shortage: false };
    const o = snap.data() || {};
    if (!(o.stockDebited === true && o.stockReturned === true)) return { shortage: false };

    const lines = Array.isArray(o.items) ? o.items : [];
    const validLines = lines.filter((line) => line?.product?.id && Number(line?.quantity) > 0);
    const psnaps = [];
    for (const line of validLines) {
      psnaps.push(await tx.get(db.collection('products').doc(line.product.id)));
    }

    let shortage = false;
    validLines.forEach((line, i) => {
      const p = psnaps[i];
      if (!p?.exists) return;
      const cur = Number.isFinite(p.data()?.stock) ? p.data().stock : 0;
      const q = Number(line.quantity);
      if (cur < q) shortage = true;
      tx.update(p.ref ?? db.collection('products').doc(line.product.id), {
        stock: Math.max(0, cur - q),
      });
    });
    tx.update(ref, { stockReturned: false, ...(shortage ? { stockShortage: true } : {}) });
    if (validLines.length > 0) {
      tx.create(
        db.collection('stock_logs').doc(),
        buildOrderStockLog({ ...o, id: orderId }, {
          direction: 'out',
          reason: 'order_reclaimed',
          now: Date.now(),
        })
      );
    }
    return { shortage };
  });
}

export async function sweepExpired(db, { now = Date.now() } = {}) {
  const snap = await db
    .collection('orders')
    .where('status', '==', 'Aguardando Pagamento')
    .limit(50)
    .get();
  let released = 0;
  for (const doc of snap.docs) {
    const d = doc.data() || {};
    if (d.expiresAt && d.expiresAt < now) {
      const r = await releaseOrder(db, doc.id, 'expire', { now });
      if (r.ok && !r.already) released += 1;
    }
  }
  return { released };
}
