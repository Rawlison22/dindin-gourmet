import assert from 'node:assert/strict';
import test from 'node:test';

// Payload REAL do front (buildEncomendaPayload) alimentando o servidor real
// (placeEncomenda/confirmPaidOrder) — nunca payload copiado à mão.
import { buildEncomendaPayload } from '../src/services/encomenda.ts';
import { normalizeOrder, summarizeAccounting } from '../src/normalize.ts';
import { placeEncomenda, priceEncomenda } from '../api/_encomenda.js';
import { confirmPaidOrder, releaseOrder } from '../api/_stock.js';
import { buildAlert } from '../api/_messages.js';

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



const NOW = Date.parse('2026-12-28T15:00:00Z');
// Frete flash resolvido pelo servidor (calculateShippingOnServer) — nos
// testes entra como o place-order passa: feeCents + endereço resolvido.
const SHIPPING = {
  feeCents: 500,
  distanceKm: 0.8,
  cep: '58066126',
  street: 'Rua das Flores',
  neighborhood: 'Muçumago',
  city: 'João Pessoa - PB',
  flashEstimateMin: 5,
  flashEstimateMax: 7,
  trafficRatio: 1,
};

function baseDb() {
  const db = new FakeDb();
  db.seed('products/manga', { name: 'Manga', available: true, stock: 10, price: 3 });
  db.seed('settings/store', { open: true, scheduledDeliveryEnabled: true });
  return db;
}

function realPayload(overrides = {}) {
  const built = buildEncomendaPayload({
    name: 'Cliente Festa',
    whatsapp: '83999998888',
    eventDate: '2026-12-31',
    eventTime: '19:00',
    quantities: { manga: 10, oreo: 10 },
    boxOption: 'buy',
    boxQuantities: { media: 2 },
    tagText: 'Aniversário da Maria',
    fulfillment: 'flash',
    cep: '58066126',
    number: '123',
    street: 'Rua das Flores',
    neighborhood: 'Muçumago',
    city: 'João Pessoa - PB',
    complement: 'Casa azul',
    notes: 'Chegar gelado',
    payPlan: 'half',
    paymentMethod: 'pix',
    ...overrides,
  });
  return { ...built, orderId: 'PED-ENCOMENDA-TESTE1', idempotencyKey: 'PED-ENCOMENDA-TESTE1-chave' };
}

test('encomenda 50% Pix: total com frete flash, sinal, saldo e sem baixa de estoque', async () => {
  const db = baseDb();
  const order = await placeEncomenda(db, realPayload(), {
    guestId: 'guest-teste-1',
    now: NOW,
    shipping: SHIPPING,
  });
  assert.equal(order.kind, 'encomenda');
  assert.equal(order.total, 50); // 10x2,00 + 10x2,50 + frete flash R$ 5,00 (caixas a confirmar, fora)
  assert.equal(order.deliveryFee, 5);
  assert.equal(order.deliveryMode, 'flash');
  assert.equal(order.encomenda.deliveryFeeCents, 500);
  assert.equal(order.encomenda.dueNowCents, 2500);
  assert.equal(order.encomenda.balanceCents, 2500);
  assert.equal(order.encomenda.boxOption, 'buy');
  assert.deepEqual(order.encomenda.boxes, [
    { sizeId: 'media', name: 'Caixa média', quantity: 2, unitPriceCents: null },
  ]);
  assert.equal(order.encomenda.boxesPricePending, true);
  assert.equal(order.stockDebited, false);
  assert.equal(db.get('products/manga').stock, 10);
  assert.equal([...db.store.keys()].filter((k) => k.startsWith('stock_logs/')).length, 0);
  // normalize preserva a encomenda para cliente/admin
  const normalized = normalizeOrder(db.get(`orders/${order.id}`));
  assert.equal(normalized.kind, 'encomenda');
  assert.equal(normalized.encomenda.totalUnits, 20);
  assert.equal(normalized.encomenda.tagText, 'Aniversário da Maria');
  assert.equal(normalized.encomenda.fulfillment, 'flash');
  assert.equal(normalized.encomenda.boxes[0].quantity, 2);
});

test('webhook confirma pelo sinal de 50%, não pelo total', async () => {
  const db = baseDb();
  const order = await placeEncomenda(db, realPayload(), {
    guestId: 'guest-teste-1',
    now: NOW,
    shipping: SHIPPING,
  });
  const wrong = await confirmPaidOrder(db, order.id, { amountCents: 5000, paidAmountCents: 5000, now: NOW });
  assert.equal(wrong.outcome, 'amount_mismatch');
  const ok = await confirmPaidOrder(db, order.id, { amountCents: 2500, paidAmountCents: 2500, now: NOW });
  assert.equal(ok.outcome, 'confirmed');
  const saved = db.get(`orders/${order.id}`);
  assert.equal(saved.status, 'Pedido Recebido');
  assert.equal(saved.encomenda.paidCents, 2500);
  assert.equal(saved.encomenda.balanceCents, 2500);
  // contabilidade: recebido = sinal, saldo a receber
  const summary = summarizeAccounting([normalizeOrder(saved)], [], 0);
  assert.equal(summary.receivedTotal, 25);
  assert.equal(summary.receivableTotal, 25);
});

test('encomenda 100% cartão e dinheiro aguardando confirmação', async () => {
  const db = baseDb();
  const full = await placeEncomenda(
    db,
    { ...realPayload({ payPlan: 'full', paymentMethod: 'credit_card' }), orderId: 'PED-ENCOMENDA-FULL1', idempotencyKey: 'full-chave-1' },
    { guestId: 'guest-teste-1', now: NOW, shipping: SHIPPING }
  );
  assert.equal(full.encomenda.dueNowCents, 5000);
  assert.equal(full.encomenda.balanceCents, 0);
  const cash = await placeEncomenda(
    db,
    { ...realPayload({ paymentMethod: 'cash', fulfillment: 'pickup' }), orderId: 'PED-ENCOMENDA-CASH1', idempotencyKey: 'cash-chave-1' },
    { guestId: 'guest-teste-1', now: NOW }
  );
  assert.equal(cash.cashConfirmationPending, true);
  assert.equal(cash.deliveryMode, 'pickup');
  assert.equal(cash.deliveryFee, 0);
  assert.equal(cash.total, 45);
});

test('validações: mínimo, 5 em 5, até 4 sabores, data e endereço', async () => {
  assert.throws(() => priceEncomenda(realPayload({ quantities: { manga: 10 } }), { now: NOW }), /mínima de 20/);
  assert.throws(() => priceEncomenda(realPayload({ quantities: { manga: 12, oreo: 10 } }), { now: NOW }), /5 em 5/);
  assert.throws(
    () => priceEncomenda(realPayload({ quantities: { manga: 5, oreo: 5, pudim: 5, acerola: 5, tamarindo: 5 } }), { now: NOW }),
    /até 4 sabores/
  );
  assert.throws(() => priceEncomenda(realPayload({ eventDate: '2026-12-20' }), { now: NOW }), /já passou/);
  assert.throws(() => priceEncomenda(realPayload({ cep: '' }), { now: NOW }), /CEP/);
  assert.throws(() => priceEncomenda(realPayload({ number: '' }), { now: NOW }), /número/);
  assert.throws(() => priceEncomenda(realPayload({ street: '' }), { now: NOW }), /rua/);
  // caixas compradas sem tamanho/quantidade e tag sem compra
  assert.throws(
    () => priceEncomenda(realPayload({ boxQuantities: {} }), { now: NOW, shipping: SHIPPING }),
    /tamanho e a quantidade das caixas/
  );
  const devolucao = priceEncomenda(
    realPayload({ boxOption: 'return', boxQuantities: { grande: 3 } }),
    { now: NOW, shipping: SHIPPING }
  );
  assert.equal(devolucao.boxOption, 'return');
  assert.deepEqual(devolucao.boxes, []);
  assert.equal(devolucao.tagText, ''); // tag só com compra das caixas
  const db = baseDb();
  db.seed('settings/store', { open: false, closedMessage: 'Fechada hoje.' });
  await assert.rejects(
    () => placeEncomenda(db, realPayload(), { guestId: 'guest-teste-1', now: NOW, shipping: SHIPPING }),
    /Fechada hoje/
  );
});

test('idempotência, cancelamento sem devolver estoque e alerta do admin', async () => {
  const db = baseDb();
  const payload = realPayload();
  const first = await placeEncomenda(db, payload, { guestId: 'guest-teste-1', now: NOW, shipping: SHIPPING });
  const replay = await placeEncomenda(db, payload, { guestId: 'guest-teste-1', now: NOW, shipping: SHIPPING });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.id, first.id);
  const alert = buildAlert(first);
  assert.match(alert.subject, /Encomenda festa/);
  assert.match(alert.text, /sinal de 50%/);
  assert.match(alert.text, /Tag personalizada: Aniversário da Maria/);
  assert.match(alert.text, /Caixas personalizadas compradas: 2x Caixa média/);
  assert.match(alert.text, /Entrega Flash:/);
  const cancelled = await releaseOrder(db, first.id, 'cancel', { now: NOW });
  assert.equal(cancelled.ok, true);
  assert.equal(db.get('products/manga').stock, 10);
});

test('não ficar com as caixas: devolução obrigatória registrada, sem tag', async () => {
  const db = baseDb();
  const order = await placeEncomenda(
    db,
    {
      ...realPayload({ boxOption: 'return', fulfillment: 'pickup' }),
      orderId: 'PED-ENCOMENDA-DEVOLVE1',
      idempotencyKey: 'devolve-chave-1',
    },
    { guestId: 'guest-teste-1', now: NOW }
  );
  assert.equal(order.encomenda.boxOption, 'return');
  assert.deepEqual(order.encomenda.boxes, []);
  assert.equal(order.encomenda.tagText, '');
  assert.match(order.encomenda.boxReturnNotice, /devolução das caixas no mesmo estado/);
  const alert = buildAlert(order);
  assert.match(alert.text, /obrigatória a devolução das caixas no mesmo estado/);
  const normalized = normalizeOrder(db.get(`orders/${order.id}`));
  assert.equal(normalized.encomenda.boxOption, 'return');
  assert.match(normalized.encomenda.boxReturnNotice, /mesmo estado/);
});
