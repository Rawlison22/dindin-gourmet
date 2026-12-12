// Estoque contábil: tudo acontece dentro de transações do Firestore, então dois clientes
// comprando ao mesmo tempo nunca passam do que existe em estoque.

export class OrderError extends Error {
  constructor(message, code = 'invalid') {
    super(message);
    this.code = code;
  }
}

const PAYMENTS = ['pix', 'credit_card', 'cash'];
export const PAYMENT_TTL_MS = 15 * 60 * 1000; // prazo para pagar Pix/cartão

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v, min, max, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const slimImage = (img) => (typeof img === 'string' && /^https?:\/\//.test(img) && img.length <= 500 ? img : '');

function validateInput(raw) {
  const c = raw?.customer || {};
  const orderId = str(raw?.orderId, 40);
  if (!/^PED-[A-Za-z0-9]{3,20}$/.test(orderId)) throw new OrderError('Pedido inválido.');

  const qty = new Map();
  for (const it of Array.isArray(raw?.items) ? raw.items.slice(0, 50) : []) {
    const id = str(it?.productId, 100);
    const q = Math.floor(Number(it?.quantity));
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || !(q >= 1 && q <= 99)) throw new OrderError('Item inválido no carrinho.');
    qty.set(id, (qty.get(id) || 0) + q);
  }
  if (qty.size === 0) throw new OrderError('Carrinho vazio.');

  const customer = {
    guestId: str(c.guestId, 40),
    name: str(c.name, 120),
    whatsapp: str(c.whatsapp, 30),
    cep: String(c.cep || '').replace(/\D/g, '').slice(0, 8),
    street: str(c.street, 160),
    neighborhood: str(c.neighborhood, 100),
    city: str(c.city, 100),
    number: str(c.number, 20),
    complement: str(c.complement, 80),
    distanceKm: Math.round(num(c.distanceKm, 0, 100) * 10) / 10,
  };
  if (!customer.guestId || !customer.name || customer.whatsapp.length < 8 || !customer.number || customer.cep.length !== 8) {
    throw new OrderError('Preencha nome, WhatsApp, CEP e número.');
  }
  const paymentMethod = PAYMENTS.includes(raw?.paymentMethod) ? raw.paymentMethod : null;
  if (!paymentMethod) throw new OrderError('Forma de pagamento inválida.');

  return {
    orderId,
    qty,
    customer,
    paymentMethod,
    deliveryFeeCents: Math.round(num(raw?.deliveryFee, 0, 200) * 100),
    changeFor: paymentMethod === 'cash' ? str(raw?.changeFor, 30) : '',
  };
}

// Cria o pedido E debita o estoque na mesma transação (ou nada acontece).
export async function placeOrder(db, raw, { now = Date.now() } = {}) {
  const input = validateInput(raw);
  const online = input.paymentMethod !== 'cash';
  const orderRef = db.collection('orders').doc(input.orderId);

  return db.runTransaction(async (tx) => {
    if ((await tx.get(orderRef)).exists) throw new OrderError('Número de pedido repetido. Tente de novo.', 'id_conflict');

    const entries = [...input.qty.entries()];
    const snaps = [];
    for (const [id] of entries) snaps.push(await tx.get(db.collection('products').doc(id))); // leituras antes das escritas

    const items = [];
    let subtotalCents = 0;
    entries.forEach(([id, quantity], i) => {
      const snap = snaps[i];
      const p = snap.exists ? snap.data() : null;
      if (!p || !p.available) throw new OrderError('Um dos produtos não está mais disponível.', 'unavailable');
      const stock = Number.isFinite(p.stock) ? p.stock : 0;
      if (stock <= 0) throw new OrderError(`${p.name}: Estoque zerado, favor aguardar reposição.`, 'out_of_stock');
      if (stock < quantity) {
        throw new OrderError(`${p.name}: restam apenas ${stock} unidade(s) em estoque.`, 'out_of_stock');
      }
      const priceCents = Math.round(p.price * 100); // preço SEMPRE do banco, nunca do navegador
      subtotalCents += priceCents * quantity;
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
          },
          quantity,
        },
      });
    });

    const order = {
      id: input.orderId,
      customer: input.customer,
      items: items.map((i) => i.line),
      subtotal: subtotalCents / 100,
      deliveryFee: input.deliveryFeeCents / 100,
      total: (subtotalCents + input.deliveryFeeCents) / 100,
      paymentMethod: input.paymentMethod,
      status: online ? 'Aguardando Pagamento' : 'Pedido Recebido',
      createdAt: new Date(now).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Fortaleza' }),
      createdAtTimestamp: now,
      stockDebited: true,
      ...(online ? { expiresAt: now + PAYMENT_TTL_MS } : {}),
      ...(input.changeFor ? { changeFor: input.changeFor } : {}),
    };

    for (const i of items) tx.update(i.ref, { stock: i.newStock });
    tx.create(orderRef, order);
    return order;
  });
}

// Devolve os itens ao estoque (uma única vez por pedido) e fecha o pedido.
// modos: cancel (cliente), expire (prazo do pagamento acabou), admin, link_failed
export async function releaseOrder(db, orderId, mode, { now = Date.now() } = {}) {
  const ref = db.collection('orders').doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { ok: false, reason: 'not_found' };
    const o = snap.data();
    if (o.stockReturned || ['Cancelado', 'Expirado'].includes(o.status)) return { ok: true, status: o.status, already: true };

    let newStatus;
    if (mode === 'cancel') {
      if (o.status !== 'Aguardando Pagamento' || o.paidVerified) return { ok: false, reason: 'not_cancellable' };
      newStatus = 'Cancelado';
    } else if (mode === 'expire') {
      if (o.status !== 'Aguardando Pagamento' || o.paidVerified || !(o.expiresAt && o.expiresAt < now)) {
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

    // só devolve se este pedido realmente debitou estoque (pedidos antigos não debitaram)
    const restock = o.stockDebited === true;
    const lines = restock ? o.items || [] : [];
    const psnaps = [];
    for (const line of lines) psnaps.push(await tx.get(db.collection('products').doc(line.product.id)));

    lines.forEach((line, i) => {
      const p = psnaps[i];
      if (p.exists) tx.update(p.ref ?? db.collection('products').doc(line.product.id), { stock: (Number.isFinite(p.data().stock) ? p.data().stock : 0) + line.quantity });
    });
    tx.update(ref, { status: newStatus, ...(restock ? { stockReturned: true } : {}), releasedAt: now });
    return { ok: true, status: newStatus };
  });
}

// Pagamento caiu DEPOIS de o pedido ter expirado/cancelado: tira o estoque de novo.
export async function reclaimStock(db, orderId) {
  const ref = db.collection('orders').doc(orderId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { shortage: false };
    const o = snap.data();
    if (!(o.stockDebited === true && o.stockReturned === true)) return { shortage: false };

    const lines = o.items || [];
    const psnaps = [];
    for (const line of lines) psnaps.push(await tx.get(db.collection('products').doc(line.product.id)));

    let shortage = false;
    lines.forEach((line, i) => {
      const p = psnaps[i];
      if (!p.exists) return;
      const cur = Number.isFinite(p.data().stock) ? p.data().stock : 0;
      if (cur < line.quantity) shortage = true;
      tx.update(p.ref ?? db.collection('products').doc(line.product.id), { stock: Math.max(0, cur - line.quantity) });
    });
    tx.update(ref, { stockReturned: false, ...(shortage ? { stockShortage: true } : {}) });
    return { shortage };
  });
}

// Libera o estoque de pedidos Pix/cartão que passaram do prazo e ninguém pagou.
export async function sweepExpired(db, { now = Date.now() } = {}) {
  const snap = await db.collection('orders').where('status', '==', 'Aguardando Pagamento').limit(50).get();
  let released = 0;
  for (const doc of snap.docs) {
    const d = doc.data();
    if (d.expiresAt && d.expiresAt < now) {
      const r = await releaseOrder(db, doc.id, 'expire', { now });
      if (r.ok && !r.already) released += 1;
    }
  }
  return { released };
}
