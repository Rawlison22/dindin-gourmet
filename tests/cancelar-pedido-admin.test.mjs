// Regressão 2026-12-21: cancelar no painel um pedido em dinheiro
// "Aguardando confirmação da loja" fechava o diálogo sem erro e o pedido
// continuava em andamento (estoque não voltava). Causa: depois do modal do
// painel, o App pedia um segundo window.confirm — que no navegador do dono
// não aparece e retorna falso em silêncio. Estes testes cobrem o servidor
// (releaseOrder modo admin) e a fiação do front (sem segundo confirm, erro
// propagado e diálogo que não fecha fingindo sucesso).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { buildCheckoutPayload } from '../src/services/checkoutPayload.ts';
import { homeDeliveryBanner, normalizeStoreSettings } from '../src/normalize.ts';
import { confirmPaidOrder, placeOrder, releaseOrder } from '../api/_stock.js';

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


const NOW = Date.parse('2026-12-21T22:05:00Z'); // 19:05 em Fortaleza

function baseDb() {
  const db = new FakeDb();
  db.seed('products/manga', { name: 'Manga', available: true, stock: 7, price: 3 });
  return db;
}

let seq = 0;
function cashFlashPayload(paymentMethod = 'cash') {
  seq += 1;
  const built = buildCheckoutPayload({
    profile: {
      guestId: '',
      name: 'Teste QA',
      whatsapp: '83999991234',
      cep: '58066126',
      street: 'Rua Rosa Mística',
      neighborhood: 'Muçumago',
      city: 'João Pessoa - PB',
      number: '33',
      complement: 'Bloco B, apto 202',
      distanceKm: 0.5,
    },
    deliveryMode: 'flash',
    items: [{ productId: 'manga', quantity: 1 }],
    deliveryFee: 5,
    distanceKm: 0.5,
    paymentMethod,
  });
  return {
    ...built,
    orderId: `PED-CANCEL${String(seq).padStart(5, '0')}`,
    idempotencyKey: `PED-CANCEL${String(seq).padStart(5, '0')}-chave`,
    customer: { ...built.customer, guestId: 'guest-123456' },
  };
}

test('admin cancela dinheiro aguardando confirmação: cancela e devolve estoque', async () => {
  const db = baseDb();
  const order = await placeOrder(db, cashFlashPayload(), { now: NOW });
  const created = db.get(`orders/${order.id}`);
  assert.equal(created.status, 'Aguardando Pagamento');
  assert.equal(created.paymentMethod, 'cash');
  assert.equal(created.cashConfirmationPending, true);
  assert.equal(db.get('products/manga').stock, 6); // debitou 1

  const result = await releaseOrder(db, order.id, 'admin', { now: NOW + 1000 });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'Cancelado');
  const saved = db.get(`orders/${order.id}`);
  assert.equal(saved.status, 'Cancelado');
  assert.equal(saved.cancelledBy, 'admin');
  assert.equal(saved.stockReturned, true);
  assert.equal(db.get('products/manga').stock, 7); // estoque voltou
});

test('cancelar de novo é idempotente: estoque volta uma única vez', async () => {
  const db = baseDb();
  const order = await placeOrder(db, cashFlashPayload(), { now: NOW });
  await releaseOrder(db, order.id, 'admin', { now: NOW + 1000 });
  assert.equal(db.get('products/manga').stock, 7);

  const again = await releaseOrder(db, order.id, 'admin', { now: NOW + 2000 });
  assert.equal(again.ok, true);
  assert.equal(again.already, true);
  assert.equal(again.status, 'Cancelado');
  assert.equal(db.get('products/manga').stock, 7); // não devolveu de novo
});

test('admin cancela nos demais estados canceláveis, sem regressão', async () => {
  for (const status of [
    'Pedido Recebido',
    'Separado para Entrega',
    'Saiu para Entrega',
    'Pronto para Retirada',
  ]) {
    const db = baseDb();
    const order = await placeOrder(db, cashFlashPayload(), { now: NOW });
    db.seed(`orders/${order.id}`, { ...db.get(`orders/${order.id}`), status });
    const result = await releaseOrder(db, order.id, 'admin', { now: NOW + 1000 });
    assert.equal(result.ok, true, status);
    assert.equal(db.get(`orders/${order.id}`).status, 'Cancelado', status);
    assert.equal(db.get('products/manga').stock, 7, status);
  }
});

test('admin não cancela entregue; pedido pago cancelado gera reembolso pendente', async () => {
  const db = baseDb();
  const delivered = await placeOrder(db, cashFlashPayload(), { now: NOW });
  db.seed(`orders/${delivered.id}`, {
    ...db.get(`orders/${delivered.id}`),
    status: 'Entregue',
  });
  const refused = await releaseOrder(db, delivered.id, 'admin', { now: NOW + 1000 });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, 'delivered');
  assert.equal(db.get(`orders/${delivered.id}`).status, 'Entregue');
  assert.equal(db.get('products/manga').stock, 6); // nada devolvido

  const paid = await placeOrder(db, cashFlashPayload('pix'), { now: NOW });
  await confirmPaidOrder(db, paid.id, {
    amountCents: 800,
    paidAmountCents: 800,
    now: NOW + 500,
  });
  const result = await releaseOrder(db, paid.id, 'admin', { now: NOW + 1000 });
  assert.equal(result.ok, true);
  assert.equal(result.attentionReason, 'refund_pending');
  assert.equal(db.get(`orders/${paid.id}`).status, 'Cancelado');
  // 7 - 1 (entregue, não devolve) - 1 (pago) + 1 (devolução do pago) = 6.
  assert.equal(db.get('products/manga').stock, 6);
});

// ---------- Fiação do front (a causa raiz era aqui) ----------

const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const adminSource = readFileSync(
  new URL('../src/components/AdminPanel.tsx', import.meta.url),
  'utf8'
);

test('cancelar no painel não pede segundo window.confirm', () => {
  const start = appSource.indexOf('const updateOrderStatus');
  const end = appSource.indexOf('const openEditTrackingLink');
  assert.ok(start >= 0 && end > start);
  const updateStatus = appSource.slice(start, end);
  assert.doesNotMatch(updateStatus, /window\.confirm\(/);
  assert.match(updateStatus, /cancelOrderOnServer\(orderId, 'admin'\)/);
});

test('falha ao atualizar status propaga erro (não volta como sucesso)', () => {
  const start = appSource.indexOf('const updateOrderStatus');
  const end = appSource.indexOf('const openEditTrackingLink');
  const updateStatus = appSource.slice(start, end);
  // fail() mostra no painel E relança para o modal/pop-up não fechar.
  assert.match(updateStatus, /const fail = \(message: string\): never/);
  assert.match(updateStatus, /throw new Error\(message\)/);
  assert.match(updateStatus, /fail\(\s*err instanceof Error/);
});

test('modal do painel fica aberto com o erro quando a ação falha', () => {
  assert.match(adminSource, /const \[confirmError, setConfirmError\]/);
  assert.match(adminSource, /role="alert"[\s\S]{0,200}\{confirmError\}/);
  // Fecha só no sucesso; no catch guarda o erro e mantém o diálogo.
  assert.match(
    adminSource,
    /\.then\(\(\) => dialog\.onConfirm\(\)\)\s*\.then\(\(\) => setConfirmDialog\(null\)\)\s*\.catch\(\(err\) => \{/
  );
  assert.match(adminSource, /setConfirmError\(message\)/);
});

test('modal de cancelar avisa reembolso quando o pedido está pago', () => {
  assert.match(adminSource, /isPaidOrder\(order\)\s*\?\s*`Cancelar o pedido PAGO/);
  assert.match(adminSource, /REEMBOLSADO ao cliente/);
});

test('banner da página inicial segue o interruptor da agendada', () => {
  const on = homeDeliveryBanner(true);
  assert.match(on.title, /Frete GRÁTIS até 1 km na entrega agendada/);

  const off = homeDeliveryBanner(false);
  assert.match(off.badge, /indisponível no momento/);
  assert.doesNotMatch(`${off.badge} ${off.title} ${off.detail}`, /GRÁTIS|grátis/);
  assert.match(off.title, /Entrega Flash/);
  assert.match(off.detail, /sempre cobra/);

  // O interruptor vem do settings/store: só false explícito desliga.
  assert.equal(
    normalizeStoreSettings({ scheduledDeliveryEnabled: false }).scheduledDeliveryEnabled,
    false
  );
  assert.equal(normalizeStoreSettings({}).scheduledDeliveryEnabled, true);
  // E o App usa o banner condicionado, não texto fixo.
  assert.match(appSource, /const deliveryBanner = homeDeliveryBanner\(!scheduledUnavailable\)/);
  assert.match(appSource, /\{deliveryBanner\.title\}/);
});
