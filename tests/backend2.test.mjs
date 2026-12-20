import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildAttentionAlert,
  checkRateLimit,
  extractPaymentDetails,
  notifyAdminAttention,
  recordRateLimitHit,
  shouldCancelAfterLinkFailure,
  verifyIdTokenWithRevocation,
} from '../api/_lib.js';
import {
  cashExpiresAt,
  computeCostSubtotalCents,
  confirmPaidOrder,
  deleteCouponGuarded,
  evaluatePaymentAmount,
  placeOrder,
  releaseOrder,
  renameCouponGuarded,
  sweepExpired,
} from '../api/_stock.js';

// ---------- Firestore falso em memória (só o que _stock/_lib usam) ----------
const clone = (v) => (v === undefined ? undefined : structuredClone(v));

function resolvePatch(existing, patch) {
  const out = { ...(existing || {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    const kind = v?.constructor?.name;
    if (kind === 'DeleteTransform') delete out[k];
    else if (kind === 'NumericIncrementTransform') out[k] = Number(out[k] || 0) + v.operand;
    else out[k] = clone(v);
  }
  return out;
}

class FakeDocRef {
  constructor(db, path) {
    this.db = db;
    this.path = path;
    this.id = path.split('/').at(-1);
  }
  collection(name) {
    return new FakeCollection(this.db, `${this.path}/${name}`);
  }
  async get() {
    return this.db.snapshot(this);
  }
  async set(data, opts) {
    this.db.write(this.path, data, opts);
  }
  async update(patch) {
    this.db.write(this.path, patch, { merge: true });
  }
  async delete() {
    this.db.store.delete(this.path);
  }
}

class FakeQuery {
  constructor(db, path, { wheres = [], order = null, limitN = null } = {}) {
    this.db = db;
    this.path = path;
    this.wheres = wheres;
    this.order = order;
    this.limitN = limitN;
  }
  where(field, op, value) {
    return new FakeQuery(this.db, this.path, {
      wheres: [...this.wheres, { field, op, value }],
      order: this.order,
      limitN: this.limitN,
    });
  }
  orderBy(field, dir = 'asc') {
    return new FakeQuery(this.db, this.path, {
      wheres: this.wheres,
      order: { field, dir },
      limitN: this.limitN,
    });
  }
  limit(n) {
    return new FakeQuery(this.db, this.path, {
      wheres: this.wheres,
      order: this.order,
      limitN: n,
    });
  }
  async get() {
    const prefix = `${this.path}/`;
    let docs = [...this.db.store.entries()]
      .filter(([path]) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
      .map(([path, data]) => ({ path, data }));
    for (const { field, op, value } of this.wheres) {
      docs = docs.filter(({ data }) => {
        if (op === '==') return data[field] === value;
        if (op === '<=') return data[field] <= value;
        if (op === '>=') return data[field] >= value;
        return true;
      });
    }
    if (this.order) {
      const { field, dir } = this.order;
      docs.sort((a, b) => (a.data[field] - b.data[field]) * (dir === 'desc' ? -1 : 1));
    }
    if (this.limitN != null) docs = docs.slice(0, this.limitN);
    const snaps = docs.map(({ path }) => this.db.snapshot(new FakeDocRef(this.db, path)));
    return { docs: snaps, size: snaps.length, empty: snaps.length === 0 };
  }
}

class FakeCollection extends FakeQuery {
  doc(id) {
    const docId = id || `auto-${++this.db.seq}`;
    return new FakeDocRef(this.db, `${this.path}/${docId}`);
  }
}

class FakeDb {
  constructor() {
    this.store = new Map();
    this.seq = 0;
    this.failTxGetPaths = new Set();
  }
  collection(name) {
    return new FakeCollection(this, name);
  }
  snapshot(ref) {
    const data = this.store.get(ref.path);
    return {
      exists: data !== undefined,
      id: ref.id,
      ref,
      data: () => clone(data),
    };
  }
  write(path, data, opts) {
    if (opts?.merge) this.store.set(path, resolvePatch(this.store.get(path), data));
    else this.store.set(path, resolvePatch({}, data));
  }
  seed(path, data) {
    this.store.set(path, clone(data));
    return this;
  }
  get(path) {
    return clone(this.store.get(path));
  }
  async runTransaction(fn) {
    const tx = {
      get: async (refOrQuery) => {
        if (refOrQuery instanceof FakeDocRef) {
          if (this.failTxGetPaths.has(refOrQuery.path)) throw new Error('poison');
          return this.snapshot(refOrQuery);
        }
        return refOrQuery.get();
      },
      create: (ref, data) => {
        if (this.store.has(ref.path)) throw new Error(`already exists: ${ref.path}`);
        this.write(ref.path, data);
      },
      set: (ref, data, opts) => this.write(ref.path, data, opts),
      update: (ref, patch) => this.write(ref.path, patch, { merge: true }),
      delete: (ref) => this.store.delete(ref.path),
    };
    return fn(tx);
  }
}

const NOW = Date.parse('2026-12-19T15:00:00Z'); // 12:00 em Fortaleza

function baseDb() {
  const db = new FakeDb();
  db.seed('products/maracuja', { name: 'Maracujá', available: true, stock: 100, price: 6 });
  db.seed('products/ninho', { name: 'Ninho', available: true, stock: 100, price: 7 });
  db.seed('products/combo', {
    name: 'Combo',
    available: true,
    stock: 0,
    price: 25,
    components: [
      { productId: 'maracuja', quantity: 2 },
      { productId: 'ninho', quantity: 1 },
    ],
  });
  return db;
}

function payload(overrides = {}) {
  return {
    orderId: 'PED-ABCDEFGHIJKL',
    items: [{ productId: 'maracuja', quantity: 2 }],
    paymentMethod: 'pix',
    pickup: true,
    deliveryMode: 'pickup',
    deliveryFee: 0,
    customer: {
      guestId: 'guest-123456',
      name: 'Cliente Teste',
      whatsapp: '(83) 99999-1234',
      pickup: true,
    },
    ...overrides,
  };
}

// ---------- D1/N5: parcelado ----------
test('payment_check: amount e paid_amount são campos diferentes (parcelado)', () => {
  const details = extractPaymentDetails({
    amount: 1000,
    paid_amount: 1010,
    installments: 3,
    capture_method: 'credit_card',
  });
  assert.deepEqual(details, {
    amountCents: 1000,
    paidAmountCents: 1010,
    installments: 3,
    captureMethod: 'credit_card',
  });
  // Decimal em reais continua convertido; *_cents tem prioridade.
  assert.equal(extractPaymentDetails({ amount: 10.5 }).amountCents, 1050);
  assert.equal(extractPaymentDetails({ paid_amount_cents: 1010, paid_amount: 9 }).paidAmountCents, 1010);
});

test('evaluatePaymentAmount: paid maior confirma, menor diverge, amount confere', () => {
  assert.equal(evaluatePaymentAmount({ totalCents: 1000, amountCents: 1000, paidAmountCents: 1010 }).ok, true);
  assert.equal(evaluatePaymentAmount({ totalCents: 1000, paidAmountCents: 1010 }).ok, true);
  assert.equal(evaluatePaymentAmount({ totalCents: 1000, amountCents: 1000, paidAmountCents: 999 }).ok, false);
  assert.equal(evaluatePaymentAmount({ totalCents: 1000, amountCents: 900, paidAmountCents: 1000 }).ok, false);
  assert.equal(evaluatePaymentAmount({ totalCents: 1000 }).ok, true);
});

test('parcelado com juros confirma e grava método efetivo sem apagar o escolhido', async () => {
  const db = baseDb();
  const order = await placeOrder(db, payload(), { now: NOW }); // total R$ 12,00, pix escolhido
  const result = await confirmPaidOrder(db, order.id, {
    amountCents: 1200,
    paidAmountCents: 1236,
    installments: 3,
    captureMethod: 'credit_card',
    now: NOW + 1000,
  });
  assert.equal(result.outcome, 'confirmed');
  const saved = db.get(`orders/${order.id}`);
  assert.equal(saved.status, 'Pedido Recebido');
  assert.equal(saved.paidVerified, true);
  assert.equal(saved.paymentMethod, 'pix'); // escolhido preservado
  assert.equal(saved.effectivePaymentMethod, 'credit_card');
  assert.equal(saved.captureMethod, 'credit_card');
  assert.equal(saved.installments, 3);
  assert.equal(saved.paidAmountCents, 1236);
  assert.equal(saved.paymentAmountCents, 1200);
});

test('pago menor que o total vira divergência, não confirma', async () => {
  const db = baseDb();
  const order = await placeOrder(db, payload(), { now: NOW });
  const result = await confirmPaidOrder(db, order.id, {
    amountCents: 1200,
    paidAmountCents: 1100,
    captureMethod: 'pix',
    now: NOW + 1000,
  });
  assert.equal(result.outcome, 'amount_mismatch');
  const saved = db.get(`orders/${order.id}`);
  assert.equal(saved.status, 'Aguardando Pagamento');
  assert.notEqual(saved.paidVerified, true);
  assert.equal(saved.needsAdminAttention, true);
  assert.equal(saved.attentionReason, 'amount_mismatch');
  assert.equal(saved.attentionAmountCents, 1100);
  assert.equal(saved.effectivePaymentMethod, 'pix');
});

// ---------- D2/N3: dinheiro ----------
test('dinheiro agendado distante expira em 2h da criação, não na entrega', () => {
  const distant = cashExpiresAt(
    { deliveryMode: 'scheduled', scheduledDate: '2026-12-25', scheduledTime: '19:00' },
    NOW
  );
  assert.equal(distant, NOW + 2 * 60 * 60 * 1000);
  // Agendado próximo: 1h após o horário, se for mais curto que 2h.
  const near = cashExpiresAt(
    { deliveryMode: 'scheduled', scheduledDate: '2026-12-19', scheduledTime: '19:00' },
    Date.parse('2026-12-19T21:30:00Z') // 18:30 Fortaleza
  );
  assert.equal(near, Date.parse('2026-12-19T19:00:00-03:00') + 60 * 60 * 1000);
  assert.equal(cashExpiresAt({ deliveryMode: 'flash' }, NOW), NOW + 2 * 60 * 60 * 1000);
});

test('pedido em dinheiro agendado nasce com prazo de confirmação de 2h', async () => {
  const db = baseDb();
  const order = await placeOrder(
    db,
    payload({
      paymentMethod: 'cash',
      pickup: false,
      deliveryMode: 'scheduled',
      scheduledDate: '2026-12-25',
      scheduledTime: '19:00',
      deliveryFee: 0,
      customer: {
        guestId: 'guest-123456',
        name: 'Cliente Teste',
        whatsapp: '(83) 99999-1234',
        cep: '58066126',
        street: 'Rua Rosa Mística',
        neighborhood: 'Muçumago',
        city: 'João Pessoa - PB',
        number: '33',
        distanceKm: 0.5,
        deliveryMode: 'scheduled',
        scheduledDate: '2026-12-25',
        scheduledTime: '19:00',
      },
    }),
    { now: NOW }
  );
  assert.equal(order.expiresAt, NOW + 2 * 60 * 60 * 1000);
  assert.equal(order.cashConfirmBy, order.expiresAt);
  assert.equal(order.cashConfirmationPending, true);
});

test('teto de itens em dinheiro é menor que o online', async () => {
  const db = baseDb();
  await assert.rejects(
    placeOrder(
      db,
      payload({ paymentMethod: 'cash', items: [{ productId: 'maracuja', quantity: 51 }] }),
      { now: NOW }
    ),
    /dinheiro.*50/i
  );
  const online = await placeOrder(
    db,
    payload({ items: [{ productId: 'maracuja', quantity: 51 }] }),
    { now: NOW }
  );
  assert.equal(online.status, 'Aguardando Pagamento');
});

// ---------- D3/N4: idempotência ----------
test('replay mesmo orderId+payload devolve existente sem duplicar reserva', async () => {
  const db = baseDb();
  const first = await placeOrder(db, payload(), { now: NOW });
  const replay = await placeOrder(db, payload(), { now: NOW + 5000 });
  assert.equal(replay.id, first.id);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(db.get('products/maracuja').stock, 98); // debitou uma vez só
});

test('mesmo orderId com payload diferente é conflito claro', async () => {
  const db = baseDb();
  await placeOrder(db, payload(), { now: NOW });
  await assert.rejects(
    placeOrder(db, payload({ items: [{ productId: 'maracuja', quantity: 3 }] }), { now: NOW }),
    (err) => err.code === 'id_conflict'
  );
  assert.equal(db.get('products/maracuja').stock, 98);
});

test('chave de idempotência opaca: retry com outro orderId devolve o mesmo pedido', async () => {
  const db = baseDb();
  const key = 'checkout-key-1234567890';
  const first = await placeOrder(db, payload({ idempotencyKey: key }), { now: NOW });
  const replay = await placeOrder(
    db,
    payload({ orderId: 'PED-ZYXWVUTSRQPO', idempotencyKey: key }),
    { now: NOW + 5000 }
  );
  assert.equal(replay.id, first.id);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(db.get('products/maracuja').stock, 98);
  await assert.rejects(
    placeOrder(
      db,
      payload({
        orderId: 'PED-OUTRO1234567',
        idempotencyKey: key,
        items: [{ productId: 'ninho', quantity: 1 }],
      }),
      { now: NOW }
    ),
    (err) => err.code === 'id_conflict'
  );
});

test('regressão 20/12: chave do front `${orderId}:${hash}` não dá "Pedido inválido"', async () => {
  // O front publicado gerava a chave com ':' e o servidor recusava todo
  // pedido real. Servidor aceita ':' (cache) e '-' (front novo).
  for (const sep of [':', '-']) {
    const db = baseDb();
    const orderId = 'PED-ABCDEFGHIJKL';
    const key = `${orderId}${sep}0123456789abcdef`;
    const order = await placeOrder(db, payload({ orderId, idempotencyKey: key }), { now: NOW });
    assert.equal(order.id, orderId);
    const replay = await placeOrder(db, payload({ orderId, idempotencyKey: key }), {
      now: NOW + 5000,
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(db.get('products/maracuja').stock, 98);
  }
});

// ---------- D6: custo ----------
test('custo migrado (product_costs) + combo soma componentes, completo', async () => {
  const db = baseDb();
  db.seed('product_costs/maracuja', { costPrice: 2.5 });
  db.seed('product_costs/ninho', { costPrice: 3 });
  const order = await placeOrder(
    db,
    payload({ items: [{ productId: 'combo', quantity: 2 }, { productId: 'ninho', quantity: 1 }] }),
    { now: NOW }
  );
  // combo: (2*2,50 + 3,00)=8,00 x2 = 16,00; ninho avulso 3,00 => 19,00
  assert.equal(order.costSubtotal, 19);
  assert.equal(order.costComplete, true);
});

test('custo parcial não é completo; legado é fallback', async () => {
  const db = baseDb();
  db.seed('products/maracuja', { name: 'Maracujá', available: true, stock: 100, price: 6, costPrice: 2 });
  // ninho sem custo em lugar nenhum
  const order = await placeOrder(
    db,
    payload({ items: [{ productId: 'maracuja', quantity: 1 }, { productId: 'ninho', quantity: 1 }] }),
    { now: NOW }
  );
  assert.equal(order.costSubtotal, 2);
  assert.equal(order.costComplete, false);
  const pure = computeCostSubtotalCents(
    [{ productId: 'combo', quantity: 1, components: [{ productId: 'maracuja', quantity: 2 }] }],
    new Map([['maracuja', 2.5]])
  );
  assert.deepEqual(pure, { costSubtotalCents: 500, hasCostData: true, costComplete: true });
});

// ---------- D4/D5/D8: cancelamento, atenção, link ----------
test('admin cancelar pedido pago gera refund_pending com valor', async () => {
  const db = baseDb();
  const order = await placeOrder(db, payload(), { now: NOW });
  await confirmPaidOrder(db, order.id, { amountCents: 1200, paidAmountCents: 1200, now: NOW });
  const result = await releaseOrder(db, order.id, 'admin', { now: NOW + 1000 });
  assert.equal(result.ok, true);
  assert.equal(result.attentionReason, 'refund_pending');
  assert.equal(result.refundAmountCents, 1200);
  const saved = db.get(`orders/${order.id}`);
  assert.equal(saved.status, 'Cancelado');
  assert.equal(saved.needsAdminAttention, true);
  assert.equal(saved.refundPendingAmountCents, 1200);
  assert.equal(db.get('products/maracuja').stock, 100); // estoque devolvido
});

test('cliente cancelar pedido pago gera atenção sem cancelar sozinho', async () => {
  const db = baseDb();
  const order = await placeOrder(db, payload(), { now: NOW });
  await confirmPaidOrder(db, order.id, { amountCents: 1200, paidAmountCents: 1236, now: NOW });
  const result = await releaseOrder(db, order.id, 'cancel', { now: NOW + 1000 });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'paid_refund_pending');
  assert.equal(result.refundAmountCents, 1236);
  const saved = db.get(`orders/${order.id}`);
  assert.equal(saved.status, 'Pedido Recebido');
  assert.equal(saved.attentionReason, 'refund_pending');
});

test('link_failed nunca cancela pedido com link já criado (D8)', async () => {
  const db = baseDb();
  const order = await placeOrder(db, payload(), { now: NOW });
  db.seed(`orders/${order.id}`, { ...db.get(`orders/${order.id}`), checkoutUrl: 'https://pay.example/x', checkoutLinkState: 'created' });
  const result = await releaseOrder(db, order.id, 'link_failed', { now: NOW });
  assert.equal(result.ok, false);
  assert.equal(db.get(`orders/${order.id}`).status, 'Aguardando Pagamento');
  assert.equal(db.get('products/maracuja').stock, 98);
  assert.equal(shouldCancelAfterLinkFailure({ isReplay: true, order: {}, error: { definitive: true } }), false);
  assert.equal(shouldCancelAfterLinkFailure({ isReplay: false, order: {}, error: { definitive: false } }), false);
  assert.equal(shouldCancelAfterLinkFailure({ isReplay: false, order: {}, error: { definitive: true } }), true);
  assert.equal(
    shouldCancelAfterLinkFailure({ isReplay: false, order: { checkoutUrl: 'x' }, error: { definitive: true } }),
    false
  );
});

test('alerta de atenção: texto correto e claim próprio por motivo', async () => {
  const claims = new Set();
  const pushes = [];
  const emails = [];
  const deps = {
    claim: async (id, key) => {
      const k = `${id}:${key}`;
      if (claims.has(k)) return false;
      claims.add(k);
      return true;
    },
    release: async (id, key) => claims.delete(`${id}:${key}`),
    consumeAlertQuotaChannel: async () => true,
    sendAttentionEmail: async (msg) => {
      emails.push(msg);
      return { ok: true };
    },
  };
  const sendAdminPush = async (opts) => {
    pushes.push(opts);
    return { ok: true };
  };
  const order = {
    id: 'PED-ABCDEFGHIJKL',
    total: 12,
    customer: { name: 'Cliente' },
    needsAdminAttention: true,
    attentionReason: 'amount_mismatch',
    attentionAmountCents: 1100,
  };
  const first = await notifyAdminAttention(deps, order, { sendAdminPush });
  assert.deepEqual(first.sent.sort(), ['attention_email', 'attention_push']);
  assert.match(pushes[0].title, /divergente/i);
  assert.doesNotMatch(pushes[0].title, /Pagamento Confirmado/);
  // Replay do mesmo motivo não repete.
  const replay = await notifyAdminAttention(deps, order, { sendAdminPush });
  assert.deepEqual(replay.sent, []);
  // Motivo novo avisa de novo.
  const refund = { ...order, attentionReason: 'refund_pending', attentionAmountCents: 1200 };
  const second = await notifyAdminAttention(deps, refund, { sendAdminPush });
  assert.equal(second.sent.length, 2);
  assert.match(buildAttentionAlert(refund).title, /Reembolso pendente/);
});

// ---------- D7: cupom ----------
test('renomear/excluir cupom com pedido pendente é bloqueado; sem pendente migra', async () => {
  const db = baseDb();
  db.seed('coupons/BEMVINDO', { type: 'percent', value: 10, active: true, usedCount: 1 });
  const order = await placeOrder(db, payload({ couponCode: 'BEMVINDO' }), { now: NOW });
  assert.equal(db.get('coupons/BEMVINDO').usedCount, 2);
  assert.ok(db.get(`coupons/BEMVINDO/usages/o_${order.id}`), 'marcador de uso por pedido');
  await assert.rejects(renameCouponGuarded(db, 'BEMVINDO', 'NOVO10'), (err) => err.code === 'coupon_in_use');
  await assert.rejects(deleteCouponGuarded(db, 'BEMVINDO'), (err) => err.code === 'coupon_in_use');
  // Pedido conclui (expira): uso devolvido e rename libera migrando usages.
  await releaseOrder(db, order.id, 'expire', { now: NOW + 16 * 60 * 1000 });
  assert.equal(db.get('coupons/BEMVINDO').usedCount, 1);
  const renamed = await renameCouponGuarded(db, 'BEMVINDO', 'NOVO10');
  assert.equal(renamed.ok, true);
  assert.equal(db.get('coupons/BEMVINDO'), undefined);
  assert.equal(db.get('coupons/NOVO10').usedCount, 1);
});

test('cupom sumido no release vira atenção, não silêncio', async () => {
  const db = baseDb();
  db.seed('coupons/SOME', { type: 'fixed', value: 1, active: true, usedCount: 0 });
  const order = await placeOrder(db, payload({ couponCode: 'SOME' }), { now: NOW });
  db.store.delete('coupons/SOME');
  const result = await releaseOrder(db, order.id, 'cancel', { now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.attentionReason, 'coupon_missing_on_release');
  assert.equal(db.get(`orders/${order.id}`).needsAdminAttention, true);
});

// ---------- D9: sweep ----------
test('sweep ordenado por expiresAt e pedido veneno não aborta os demais', async () => {
  const db = baseDb();
  const mk = (id, expiresAt) =>
    db.seed(`orders/${id}`, {
      id,
      status: 'Aguardando Pagamento',
      paymentMethod: 'pix',
      total: 6,
      items: [{ product: { id: 'maracuja', name: 'Maracujá', price: 6 }, quantity: 1 }],
      customer: { guestId: 'g1', name: 'C', whatsapp: '(83) 99999-1234' },
      stockDebited: true,
      expiresAt,
    });
  mk('PED-VENENO', NOW - 3000);
  mk('PED-BOM1', NOW - 2000);
  mk('PED-BOM2', NOW - 1000);
  db.failTxGetPaths.add('orders/PED-VENENO');
  const firstOnly = await sweepExpired(db, { now: NOW, limit: 1 });
  assert.equal(firstOnly.scanned, 1); // o mais antigo primeiro
  assert.equal(firstOnly.errors, 1);
  const rest = await sweepExpired(db, { now: NOW, limit: 50 });
  assert.equal(rest.released, 2);
  assert.equal(db.get('orders/PED-BOM1').status, 'Expirado');
  assert.equal(db.get('orders/PED-BOM2').status, 'Expirado');
});

// ---------- N2: rate limit ----------
test('rate limit: peek não consome, record conta só criado, fail-closed opcional', async () => {
  const db = new FakeDb();
  const key = 'place-order:wa:83999991234';
  for (let i = 0; i < 5; i++) {
    const peek = await checkRateLimit(db, key, { limit: 2, windowMs: 3600_000, now: NOW, record: false });
    assert.equal(peek.ok, true);
  }
  await recordRateLimitHit(db, key, { windowMs: 3600_000, now: NOW });
  await recordRateLimitHit(db, key, { windowMs: 3600_000, now: NOW });
  const blocked = await checkRateLimit(db, key, { limit: 2, windowMs: 3600_000, now: NOW, record: false });
  assert.equal(blocked.ok, false);

  const broken = {
    collection: () => ({ doc: () => ({}) }),
    runTransaction: async () => {
      throw new Error('firestore down');
    },
  };
  assert.equal((await checkRateLimit(broken, 'k', { limit: 1, windowMs: 1000 })).ok, true);
  const closed = await checkRateLimit(broken, 'k', { limit: 1, windowMs: 1000, failClosed: true });
  assert.equal(closed.ok, false);
  assert.equal(closed.degraded, true);
});

// ---------- N12: revogação ----------
test('verifyIdToken com checkRevoked; revogado não cai em fallback', async () => {
  const calls = [];
  const auth = {
    verifyIdToken: async (token, checkRevoked) => {
      calls.push(checkRevoked);
      return { uid: 'admin' };
    },
  };
  await verifyIdTokenWithRevocation(auth, 'tok');
  assert.deepEqual(calls, [true]);

  const revoked = {
    verifyIdToken: async () => {
      const err = new Error('revoked');
      err.code = 'auth/id-token-revoked';
      throw err;
    },
  };
  await assert.rejects(verifyIdTokenWithRevocation(revoked, 'tok'), /revoked/);

  let fallbackCalls = 0;
  const oldSdk = {
    verifyIdToken: async (token, checkRevoked) => {
      fallbackCalls += 1;
      if (checkRevoked) throw new TypeError('checkRevoked not supported');
      return { uid: 'admin' };
    },
  };
  assert.equal((await verifyIdTokenWithRevocation(oldSdk, 'tok')).uid, 'admin');
  assert.equal(fallbackCalls, 2);
});
