import assert from 'node:assert/strict';
import test from 'node:test';

// Payload REAL do front (buildEncomendaPayload) alimentando o servidor real
// (placeEncomenda/confirmPaidOrder) — nunca payload copiado à mão.
import { readFileSync } from 'node:fs';
import { BOX_SIZES, buildEncomendaPayload, encomendaTotals } from '../src/services/encomenda.ts';
import { normalizeOrder, summarizeAccounting } from '../src/normalize.ts';
import { deliveryDistanceError } from '../src/services/shippingService.ts';
import { isPaidOrder, isQueuePriorityOrder } from '../src/orderStatus.ts';
import { placeEncomenda, priceEncomenda } from '../api/_encomenda.js';
import {
  confirmOrderReceivedByCustomer,
  confirmPaidOrder,
  releaseOrder,
  updateOrderStatusAdmin,
} from '../api/_stock.js';
import { buildAlert } from '../api/_messages.js';
import { buildAdminNewOrderPush, isEncomendaOrder } from '../api/_push.js';

const readSource = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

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

test('caixas personalizadas: valores aprovados somam; devolução não cobra caixa', () => {
  // Aprovados pelo Luan em 2026-12-28, personalização inclusa.
  assert.deepEqual(BOX_SIZES.map((b) => [b.id, b.priceCents]), [
    ['pequena', 3990],
    ['media', 4990],
    ['grande', 6990],
  ]);
  const buy = encomendaTotals({ manga: 20 }, 'buy', { pequena: 1, media: 1, grande: 1 }, 0);
  assert.equal(buy.boxesCents, 3990 + 4990 + 6990);
  assert.equal(buy.boxesPricePending, false);
  assert.equal(buy.totalCents, 4000 + 3990 + 4990 + 6990);
  const ret = encomendaTotals({ manga: 20 }, 'return', { pequena: 1, media: 1, grande: 1 }, 0);
  assert.equal(ret.boxesCents, 0);
  assert.equal(ret.totalCents, 4000);
  const page = readSource('src/components/EncomendaPage.tsx');
  assert.match(page, /personalização inclusa/);
  const admin = readSource('src/components/AdminPanel.tsx');
  assert.match(admin, /unitPriceCents/);
});

test('encomenda 50% Pix: total com frete flash, sinal, saldo e sem baixa de estoque', async () => {
  const db = baseDb();
  const order = await placeEncomenda(db, realPayload(), {
    guestId: 'guest-teste-1',
    now: NOW,
    shipping: SHIPPING,
  });
  assert.equal(order.kind, 'encomenda');
  assert.equal(order.total, 149.8); // 10x2,00 + 10x2,50 + 2 caixas médias personalizadas 2x49,90 + frete flash R$ 5,00
  assert.equal(order.deliveryFee, 5);
  assert.equal(order.deliveryMode, 'flash');
  assert.equal(order.encomenda.deliveryFeeCents, 500);
  assert.equal(order.encomenda.dueNowCents, 7490);
  assert.equal(order.encomenda.balanceCents, 7490);
  assert.equal(order.encomenda.boxOption, 'buy');
  assert.deepEqual(order.encomenda.boxes, [
    { sizeId: 'media', name: 'Caixa média', quantity: 2, unitPriceCents: 4990 },
  ]);
  assert.equal(order.encomenda.boxesPricePending, false);
  assert.equal(order.encomenda.boxesCents, 9980);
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
  const wrong = await confirmPaidOrder(db, order.id, { amountCents: 14980, paidAmountCents: 14980, now: NOW });
  assert.equal(wrong.outcome, 'amount_mismatch');
  const ok = await confirmPaidOrder(db, order.id, { amountCents: 7490, paidAmountCents: 7490, now: NOW });
  assert.equal(ok.outcome, 'confirmed');
  const saved = db.get(`orders/${order.id}`);
  assert.equal(saved.status, 'Pedido Recebido');
  assert.equal(saved.encomenda.paidCents, 7490);
  assert.equal(saved.encomenda.balanceCents, 7490);
  // contabilidade: recebido = sinal, saldo a receber
  const summary = summarizeAccounting([normalizeOrder(saved)], [], 0);
  assert.equal(summary.receivedTotal, 74.9);
  assert.equal(summary.receivableTotal, 74.9);
});

test('encomenda 100% cartão; dinheiro é recusado no servidor', async () => {
  const db = baseDb();
  const full = await placeEncomenda(
    db,
    { ...realPayload({ payPlan: 'full', paymentMethod: 'credit_card' }), orderId: 'PED-ENCOMENDA-FULL1', idempotencyKey: 'full-chave-1' },
    { guestId: 'guest-teste-1', now: NOW, shipping: SHIPPING }
  );
  assert.equal(full.encomenda.dueNowCents, 14980);
  assert.equal(full.encomenda.balanceCents, 0);
  // Dinheiro na encomenda: recusado mesmo via payload direto (regra do
  // Luan, 2026-12-28) e nada é gravado. O pedido normal em dinheiro
  // continua aceito (coberto em backend2/cancelar-pedido-admin).
  assert.throws(
    () => priceEncomenda(realPayload({ paymentMethod: 'cash', fulfillment: 'pickup' }), { now: NOW }),
    /só aceita Pix ou cartão/
  );
  await assert.rejects(
    placeEncomenda(
      db,
      { ...realPayload({ paymentMethod: 'cash', fulfillment: 'pickup' }), orderId: 'PED-ENCOMENDA-CASH1', idempotencyKey: 'cash-chave-1' },
      { guestId: 'guest-teste-1', now: NOW }
    ),
    /só aceita Pix ou cartão/
  );
  assert.equal(db.get('orders/PED-ENCOMENDA-CASH1'), undefined);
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

// ---------- Varredura 2026-12-28: regressões ----------

test('inputs da encomenda em 16px (text-base), sem zoom ao focar no celular', () => {
  const page = readSource('src/components/EncomendaPage.tsx');
  assert.match(page, /const inputCls =\n {2}'[^']*text-base leading-5/);
  assert.doesNotMatch(page, /const inputCls =\n {2}'[^']*text-sm/);
});

test('front da encomenda só oferece Pix e cartão, sem botão dinheiro', () => {
  const page = readSource('src/components/EncomendaPage.tsx');
  assert.doesNotMatch(page, /'cash'|Dinheiro|Banknote/);
  assert.match(page, /label: 'Pix'/);
  assert.match(page, /label: 'Cartão'/);
  assert.match(page, /Encomenda só no Pix ou cartão/);
});

test('Pix 50%: Entregue quita o saldo também no online', async () => {
  const db = baseDb();
  const order = await placeEncomenda(
    db,
    { ...realPayload(), orderId: 'PED-ENCOMENDA-PIXENTREGA', idempotencyKey: 'pixentrega-1' },
    { guestId: 'guest-teste-1', now: NOW, shipping: SHIPPING }
  );
  await confirmPaidOrder(db, order.id, { amountCents: 7490, paidAmountCents: 7490, now: NOW });
  await updateOrderStatusAdmin(db, order.id, 'Separado para Entrega', { now: NOW });
  await updateOrderStatusAdmin(db, order.id, 'Saiu para Entrega', {
    now: NOW,
    trackingUrl: 'https://example.com/acompanhar/123',
  });
  await updateOrderStatusAdmin(db, order.id, 'Entregue', { now: NOW });
  const saved = db.get(`orders/${order.id}`);
  assert.equal(saved.encomenda.paidCents, 14980);
  assert.equal(saved.encomenda.balanceCents, 0);
  const summary = summarizeAccounting([normalizeOrder(saved)], [], 0);
  assert.equal(summary.receivedTotal, 149.8);
  assert.equal(summary.receivableTotal, 0);
});

test('cancelar com sinal Pix pago gera atenção de reembolso pelo sinal', async () => {
  const db = baseDb();
  const mk = async (id, key) => {
    const o = await placeEncomenda(
      db,
      {
        ...realPayload({ paymentMethod: 'pix', fulfillment: 'pickup' }),
        orderId: id,
        idempotencyKey: key,
      },
      { guestId: 'guest-teste-1', now: NOW }
    );
    await confirmPaidOrder(db, o.id, { amountCents: 7240, paidAmountCents: 7240, now: NOW });
    return o;
  };
  // Admin cancela: cancela + reembolso do sinal (72,40), não do total.
  const byAdmin = await mk('PED-ENCOMENDA-CANADMIN', 'canadmin-1');
  const cancelled = await releaseOrder(db, byAdmin.id, 'admin', { now: NOW });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.refundAmountCents, 7240);
  let saved = db.get(`orders/${byAdmin.id}`);
  assert.equal(saved.status, 'Cancelado');
  assert.equal(saved.needsAdminAttention, true);
  assert.equal(saved.attentionReason, 'refund_pending');
  assert.equal(saved.attentionAmountCents, 7240);
  assert.equal(saved.refundPendingAmountCents, 7240);
  // Contabilidade da atenção usa o sinal.
  const summary = summarizeAccounting([normalizeOrder(saved)], [], 0);
  assert.equal(summary.attentionTotal, 72.4);

  // Cliente tenta cancelar: não cancela sozinho, gera a mesma atenção.
  const byCustomer = await mk('PED-ENCOMENDA-CANCLIENTE', 'cancliente-1');
  const refused = await releaseOrder(db, byCustomer.id, 'cancel', { now: NOW });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'paid_refund_pending');
  assert.equal(refused.refundAmountCents, 7240);
  saved = db.get(`orders/${byCustomer.id}`);
  assert.equal(saved.status, 'Pedido Recebido');
  assert.equal(saved.attentionAmountCents, 7240);
});

test('data inexistente e horário inválido são recusados; hoje sem horário vale até o fim do dia', () => {
  assert.throws(
    () => priceEncomenda(realPayload({ eventDate: '2027-02-31' }), { now: NOW, shipping: SHIPPING }),
    /data não existe/
  );
  assert.throws(
    () => priceEncomenda(realPayload({ eventDate: '2027-04-31' }), { now: NOW, shipping: SHIPPING }),
    /data não existe/
  );
  assert.throws(
    () => priceEncomenda(realPayload({ eventTime: '24:00' }), { now: NOW, shipping: SHIPPING }),
    /Horário inválido/
  );
  assert.throws(
    () => priceEncomenda(realPayload({ eventTime: '19:60' }), { now: NOW, shipping: SHIPPING }),
    /Horário inválido/
  );
  // 23h de Fortaleza do dia da festa, sem horário: ainda aceito.
  const lateToday = Date.parse('2026-12-29T02:00:00Z'); // 2026-12-28 23:00 -03
  const ok = priceEncomenda(realPayload({ eventDate: '2026-12-28', eventTime: '' }), {
    now: lateToday,
    shipping: SHIPPING,
  });
  assert.equal(ok.eventDate, '2026-12-28');
  // Ontem sem horário: passou.
  assert.throws(
    () =>
      priceEncomenda(realPayload({ eventDate: '2026-12-27', eventTime: '' }), {
        now: lateToday,
        shipping: SHIPPING,
      }),
    /já passou/
  );
});

test('caixas duplicadas somam respeitando o teto e boxOption inválido recusa', () => {
  const withBoxes = (boxes, boxOption = 'buy') => {
    const payload = realPayload();
    payload.encomenda.boxes = boxes;
    payload.encomenda.boxOption = boxOption;
    return payload;
  };
  const summed = priceEncomenda(
    withBoxes([
      { sizeId: 'media', quantity: 120 },
      { sizeId: 'media', quantity: 80 },
    ]),
    { now: NOW, shipping: SHIPPING }
  );
  assert.deepEqual(
    summed.boxes.map((b) => [b.size.id, b.quantity]),
    [['media', 200]]
  );
  assert.throws(
    () =>
      priceEncomenda(
        withBoxes([
          { sizeId: 'media', quantity: 150 },
          { sizeId: 'media', quantity: 100 },
        ]),
        { now: NOW, shipping: SHIPPING }
      ),
    /acima do limite/
  );
  assert.throws(
    () => priceEncomenda(withBoxes([{ sizeId: 'media', quantity: 2 }], 'comprar'), { now: NOW, shipping: SHIPPING }),
    /Escolha se quer ficar com as caixas/
  );
  // Legado sem boxOption continua caindo em devolução.
  const legacy = realPayload();
  delete legacy.encomenda.boxOption;
  assert.equal(priceEncomenda(legacy, { now: NOW, shipping: SHIPPING }).boxOption, 'return');
});

test('complemento não vai no payload nem no pedido em retirada', async () => {
  const payload = realPayload({ fulfillment: 'pickup', complement: 'Apto 101' });
  assert.equal(payload.encomenda.complement, '');
  const priced = priceEncomenda(
    { ...payload, encomenda: { ...payload.encomenda, complement: 'Apto 101' } },
    { now: NOW }
  );
  assert.equal(priced.complement, '');
  const flash = priceEncomenda(realPayload({ complement: 'Apto 101' }), {
    now: NOW,
    shipping: SHIPPING,
  });
  assert.equal(flash.complement, 'Apto 101');
});

test('push do admin não diz pago integral/total como pago sem confirmação', async () => {
  const db = baseDb();
  const awaitingFull = await placeEncomenda(
    db,
    {
      ...realPayload({ payPlan: 'full', paymentMethod: 'pix' }),
      orderId: 'PED-ENCOMENDA-PUSHFULL',
      idempotencyKey: 'pushfull-1',
    },
    { guestId: 'guest-teste-1', now: NOW, shipping: SHIPPING }
  );
  let push = buildAdminNewOrderPush(awaitingFull, { event: 'created' });
  assert.doesNotMatch(push.title + push.body, /pago integral/i);
  assert.match(push.body, /aguardando pagamento integral de R\$ 149,80/);

  const pixHalf = await placeEncomenda(
    db,
    {
      ...realPayload({ paymentMethod: 'pix', fulfillment: 'pickup' }),
      orderId: 'PED-ENCOMENDA-PUSHPIX',
      idempotencyKey: 'pushpix-1',
    },
    { guestId: 'guest-teste-1', now: NOW }
  );
  push = buildAdminNewOrderPush(pixHalf, { event: 'created' });
  assert.doesNotMatch(push.title + push.body, /pago|dinheiro/i);
  assert.match(push.body, /aguardando sinal de 50% de R\$ 72,40/);

  const paidHalf = { ...awaitingFull, encomenda: { ...awaitingFull.encomenda, payPlan: 'half', dueNowCents: 7490, paidCents: 7490 }, paidVerified: true };
  push = buildAdminNewOrderPush(paidHalf, { event: 'paid' });
  assert.match(push.body, /sinal de 50% pago \(R\$ 74,90\)/);
  assert.match(push.body, /restante R\$ 74,90 na entrega/);
});

test('encomenda fora da fila do admin no front e sem lembrete de avaliação', async () => {
  const old = NOW - 60 * 60 * 1000;
  const enc = normalizeOrder({
    id: 'PED-X',
    kind: 'encomenda',
    status: 'Aguardando Pagamento',
    paymentMethod: 'pix',
    paidVerified: true,
    createdAtTimestamp: old,
    total: 45,
    customer: { name: 'Cliente' },
    items: [{ product: { id: 'mini-manga', name: 'Mini Manga', price: 2 }, quantity: 20 }],
    encomenda: { totalCents: 4500, dueNowCents: 2250, balanceCents: 2250, paidCents: 2250, payPlan: 'half', fulfillment: 'pickup', eventDate: '2026-12-31', totalUnits: 20, flavors: [] },
  });
  assert.equal(isQueuePriorityOrder(enc, NOW), false);
  assert.equal(isPaidOrder(enc), true); // sinal já pago
  assert.equal(isEncomendaOrder(enc), true);
  assert.equal(isEncomendaOrder({ items: [{ product: { id: 'mini-oreo' } }] }), true);
  assert.equal(isEncomendaOrder({ items: [{ product: { id: 'manga' } }] }), false);

  // "Recebi meu pedido" numa encomenda flash: quita e não agenda avaliação.
  const db = baseDb();
  const order = await placeEncomenda(
    db,
    { ...realPayload(), orderId: 'PED-ENCOMENDA-RECEBI', idempotencyKey: 'recebi-1' },
    { guestId: 'guest-teste-1', now: NOW, shipping: SHIPPING }
  );
  await confirmPaidOrder(db, order.id, { amountCents: 7490, paidAmountCents: 7490, now: NOW });
  await updateOrderStatusAdmin(db, order.id, 'Separado para Entrega', { now: NOW });
  await updateOrderStatusAdmin(db, order.id, 'Saiu para Entrega', {
    now: NOW,
    trackingUrl: 'https://example.com/acompanhar/456',
  });
  await confirmOrderReceivedByCustomer(db, order.id, 'guest-teste-1', { now: NOW });
  const saved = db.get(`orders/${order.id}`);
  assert.equal(saved.status, 'Entregue');
  assert.equal(saved.encomenda.paidCents, 14980);
  assert.equal(saved.encomenda.balanceCents, 0);
  assert.equal(saved.reviewReminderNextAt, undefined);
});

test('fallback de frete respeita o teto de 30 km', () => {
  assert.equal(deliveryDistanceError(30), null);
  assert.match(deliveryDistanceError(30.1), /Entregamos até 30 km/);
  const shipping = readSource('src/services/shippingService.ts');
  assert.match(shipping, /const distanceError = deliveryDistanceError\(distanceKm\)/);
});

test('front da encomenda: 50%, cotação, validação, Enter, safe-area e retry', () => {
  const page = readSource('src/components/EncomendaPage.tsx');
  // Botão 50% sempre com valores do plano 50%.
  assert.match(page, /halfDueCents/);
  assert.match(page, /formatBRL\(halfDueCents \/ 100\)\} para confirmar/);
  // Cotação: chave do endereço mesclado, descarte de resposta velha,
  // CEP inexistente avisado, CEP/número marcados ao calcular.
  assert.match(page, /addressQuoteKey\(\{ cep, number, \.\.\.merged \}\)/);
  assert.match(page, /addressQuoteKey\(addressRef\.current\) !== snapshot/);
  assert.match(page, /CEP não encontrado\. Confira os números/);
  assert.match(page, /errors\.cep = 'Informe o CEP da entrega/);
  assert.match(page, /reconcileAddressFieldErrors/);
  assert.match(page, /lastLookupCepRef/);
  // Validação: rola até a mensagem da seção, sem focar botão; 5º sabor
  // visível na seção; banner limpa ao corrigir.
  assert.match(page, /data-enc-error=/);
  assert.match(page, /el instanceof HTMLInputElement \|\| el instanceof HTMLTextAreaElement/);
  assert.match(page, /flavorNotice/);
  assert.match(page, /Você já escolheu/);
  // Enter não envia, safe-area no topo, duplo clique com ref.
  assert.match(page, /e\.key === 'Enter'/);
  assert.match(page, /safe-modal-overlay/);
  assert.match(page, /submittingRef\.current/);

  const app = readSource('src/App.tsx');
  // Retry idempotente com tentativa pendente própria + limpar ?encomenda=1.
  assert.match(app, /PENDING_ENCOMENDA_KEY/);
  assert.match(app, /resolveAttemptOrderId\(pending, hash, newOrderId\)/);
  assert.match(app, /encomendaSubmittingRef/);
  assert.match(app, /params\.delete\('encomenda'\)/);
  // Lembrete de avaliação fora da encomenda/mini-*.
  assert.match(app, /o\.kind !== 'encomenda'/);
  assert.match(app, /startsWith\('mini-'\)/);

  // E-mail da encomenda online passa pela cota global como o fluxo normal.
  const placeOrder = readSource('api/place-order.js');
  const encBlock = placeOrder.slice(
    placeOrder.indexOf("rawBody?.action === 'place-encomenda'"),
    placeOrder.indexOf('// ---- Criação de pedido ----')
  );
  assert.match(encBlock, /consumeAlertQuota\('order'\)/);
});

// ---------- Foto de referência da personalização (2026-12-29) ----------

// JPEG mínimo válido (assinatura FF D8 FF) em data URL, como o front envia
// depois de comprimir no aparelho.
const REF_JPEG =
  'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]).toString('base64');

test('foto de referência: opcional, só com caixas personalizadas, chega no admin', async () => {
  const db = baseDb();
  const order = await placeEncomenda(
    db,
    {
      ...realPayload({ referenceImage: REF_JPEG }),
      orderId: 'PED-ENCOMENDA-FOTO1',
      idempotencyKey: 'foto-chave-1',
    },
    { guestId: 'guest-teste-1', now: NOW, shipping: SHIPPING }
  );
  assert.equal(order.encomenda.referenceImage, REF_JPEG);
  // Pix/sinal intactos com a foto junto
  assert.equal(order.encomenda.dueNowCents, 7490);
  const normalized = normalizeOrder(db.get(`orders/${order.id}`));
  assert.equal(normalized.encomenda.referenceImage, REF_JPEG);
  // Alerta avisa que há foto, sem embutir a imagem no e-mail
  const alert = buildAlert(order);
  assert.match(alert.text, /Foto de referência da personalização: enviada pelo cliente/);
  assert.doesNotMatch(alert.text, /data:image/);
  // Admin mostra a foto com download; tela oferece upload só na caixa comprada
  const admin = readSource('src/components/AdminPanel.tsx');
  assert.match(admin, /Foto de referência da personalização/);
  assert.match(admin, /download=\{`foto-referencia-/);
  const page = readSource('src/components/EncomendaPage.tsx');
  assert.match(page, /Foto de referência da personalização \(opcional\)/);
  assert.match(page, /base no tema das caixas/);
  assert.match(page, /accept="image\/\*"/);
  assert.match(page, /processReferencePhoto/);
  // Sem foto também fecha (opcional) e devolução descarta a foto
  const semFoto = priceEncomenda(realPayload(), { now: NOW, shipping: SHIPPING });
  assert.equal(semFoto.referenceImage, '');
  const devolucao = priceEncomenda(
    realPayload({ boxOption: 'return', fulfillment: 'pickup', referenceImage: REF_JPEG }),
    { now: NOW }
  );
  assert.equal(devolucao.referenceImage, '');
  assert.equal(realPayload({ boxOption: 'return', referenceImage: REF_JPEG }).encomenda.referenceImage, '');
});

test('foto de referência inválida/grande é recusada com erro claro, sem gravar', async () => {
  const db = baseDb();
  // URL externa, HTML disfarçado e assinatura errada não entram
  for (const bad of [
    'https://exemplo.com/foto.jpg',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'data:image/jpeg;base64,' + Buffer.from('nao-e-jpeg!!').toString('base64'),
    'data:image/jpeg;base64,' + 'A'.repeat(300_000),
  ]) {
    assert.throws(
      () => priceEncomenda(realPayload({ referenceImage: bad }), { now: NOW, shipping: SHIPPING }),
      /foto de referência/
    );
  }
  await assert.rejects(
    placeEncomenda(
      db,
      {
        ...realPayload({ referenceImage: 'https://exemplo.com/foto.jpg' }),
        orderId: 'PED-ENCOMENDA-FOTO2',
        idempotencyKey: 'foto-chave-2',
      },
      { guestId: 'guest-teste-1', now: NOW, shipping: SHIPPING }
    ),
    /foto de referência/
  );
  assert.equal(db.get('orders/PED-ENCOMENDA-FOTO2'), undefined);
  // normalize também descarta foto malformada vinda do banco
  const normalized = normalizeOrder({
    id: 'PED-X',
    kind: 'encomenda',
    customer: {},
    items: [],
    encomenda: { boxOption: 'buy', referenceImage: 'data:text/html;base64,AAAA', totalCents: 1, dueNowCents: 1, balanceCents: 0 },
  });
  assert.equal(normalized.encomenda.referenceImage, undefined);
});
