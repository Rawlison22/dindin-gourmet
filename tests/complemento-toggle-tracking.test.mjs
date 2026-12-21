import assert from 'node:assert/strict';
import test from 'node:test';

// Funções REAIS do front que montam o pedido (nunca payload copiado à mão —
// foi assim que o incidente "pedido inválido" de 2026-12-20 passou).
import { buildCheckoutPayload } from '../src/services/checkoutPayload.ts';
import {
  parseTrackOrderId,
  requiresTrackingLink,
  trackingRedirectUrl,
  trackingUrlForCustomer,
  validateTrackingUrl,
} from '../src/services/deliveryTracking.ts';
import {
  parseAdminNotificationTarget,
  parseGuestOrderTarget,
} from '../src/services/notificationTarget.ts';
import { normalizeOrder, normalizeStoreSettings } from '../src/normalize.ts';
import {
  placeOrder,
  updateOrderStatusAdmin,
  validateTrackingUrl as validateTrackingUrlServer,
} from '../api/_stock.js';
import {
  adminModerationPushUrl,
  adminOrderPushUrl,
  orderStatusPushUrl,
  productPushUrl,
  reviewReminderPushUrl,
} from '../api/_push.js';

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


const NOW = Date.parse('2026-12-21T15:00:00Z'); // 12:00 em Fortaleza

function baseDb(settings) {
  const db = new FakeDb();
  db.seed('products/manga', { name: 'Manga', available: true, stock: 10, price: 3 });
  if (settings) db.seed('settings/store', settings);
  return db;
}

const profile = {
  guestId: '',
  name: 'Cliente Teste',
  whatsapp: '83999991234',
  cep: '58066126',
  street: 'Rua Rosa Mística',
  neighborhood: 'Muçumago',
  city: 'João Pessoa - PB',
  number: '33',
  complement: 'Bloco B, apto 202',
  distanceKm: 0.5,
};

let seq = 0;
function realPayload(mode, overrides = {}) {
  seq += 1;
  const built = buildCheckoutPayload({
    profile: { ...profile, ...(overrides.profile || {}) },
    deliveryMode: mode,
    scheduledDate: '2026-12-22',
    scheduledTime: '19:00',
    items: [{ productId: 'manga', quantity: 2 }],
    deliveryFee: mode === 'flash' ? 5 : 0,
    distanceKm: 0.5,
    paymentMethod: 'pix',
  });
  return {
    ...built,
    orderId: `PED-TESTE${String(seq).padStart(6, '0')}`,
    idempotencyKey: `PED-TESTE${String(seq).padStart(6, '0')}-chave`,
    customer: { ...built.customer, guestId: 'guest-123456' },
  };
}

// ---------- 1) Complemento ----------
test('complemento: payload real flash com complemento é aceito e salvo', async () => {
  const db = baseDb();
  const payload = realPayload('flash');
  assert.equal(payload.customer.complement, 'Bloco B, apto 202');
  const order = await placeOrder(db, payload, { now: NOW });
  assert.equal(db.get(`orders/${order.id}`).customer.complement, 'Bloco B, apto 202');
  assert.equal(db.get('products/manga').stock, 8);
});

test('complemento: payload real agendada com complemento é aceito e salvo', async () => {
  const db = baseDb();
  const order = await placeOrder(db, realPayload('scheduled'), { now: NOW });
  const saved = db.get(`orders/${order.id}`);
  assert.equal(saved.customer.complement, 'Bloco B, apto 202');
  assert.equal(saved.scheduledDate, '2026-12-22');
  assert.equal(saved.scheduledTime, '19:00');
});

test('complemento: sem complemento (vazio) não bloqueia flash nem agendada', async () => {
  for (const mode of ['flash', 'scheduled']) {
    const db = baseDb();
    const order = await placeOrder(
      db,
      realPayload(mode, { profile: { complement: '   ' } }),
      { now: NOW }
    );
    assert.equal(db.get(`orders/${order.id}`).customer.complement, '');
  }
});

test('complemento: pedido antigo sem o campo (página em cache) é aceito', async () => {
  for (const mode of ['flash', 'scheduled']) {
    const db = baseDb();
    const payload = realPayload(mode);
    delete payload.customer.complement;
    const order = await placeOrder(db, payload, { now: NOW });
    assert.equal(db.get(`orders/${order.id}`).customer.complement, '');
  }
});

test('complemento: retirada limpa o complemento', () => {
  const payload = realPayload('pickup');
  assert.equal(payload.customer.complement, '');
  assert.equal(payload.deliveryFee, 0);
});

// ---------- 2) Toggle da entrega agendada ----------
test('toggle: settings ausente/malformado = agendada disponível (padrão)', () => {
  assert.equal(normalizeStoreSettings(null).scheduledDeliveryEnabled, true);
  assert.equal(normalizeStoreSettings({}).scheduledDeliveryEnabled, true);
  assert.equal(
    normalizeStoreSettings({ open: true, closedMessage: 'x' }).scheduledDeliveryEnabled,
    true
  );
  assert.equal(
    normalizeStoreSettings({ open: true, scheduledDeliveryEnabled: 'sim' })
      .scheduledDeliveryEnabled,
    true
  );
  assert.equal(
    normalizeStoreSettings({ open: true, scheduledDeliveryEnabled: false })
      .scheduledDeliveryEnabled,
    false
  );
  assert.equal(
    normalizeStoreSettings({ open: true, scheduledDeliveryEnabled: true })
      .scheduledDeliveryEnabled,
    true
  );
});

test('toggle ligado (agendada desligada): servidor recusa agendada com mensagem clara, sem pedido nem baixa de estoque', async () => {
  const db = baseDb({ open: true, closedMessage: 'x', scheduledDeliveryEnabled: false });
  await assert.rejects(placeOrder(db, realPayload('scheduled'), { now: NOW }), (err) => {
    assert.equal(err.code, 'scheduled_unavailable');
    assert.match(err.message, /entrega agendada está indisponível/i);
    return true;
  });
  assert.equal(db.get('products/manga').stock, 10);
  assert.equal([...db.store.keys()].filter((k) => k.startsWith('orders/')).length, 0);
});

test('toggle desligado/ausente: agendada funciona como hoje', async () => {
  for (const settings of [undefined, { open: true, closedMessage: 'x' }, { open: true, closedMessage: 'x', scheduledDeliveryEnabled: true }]) {
    const db = baseDb(settings);
    const order = await placeOrder(db, realPayload('scheduled'), { now: NOW });
    assert.equal(db.get(`orders/${order.id}`).deliveryMode, 'scheduled');
  }
});

test('toggle ligado: flash e retirada seguem normais', async () => {
  const db = baseDb({ open: true, closedMessage: 'x', scheduledDeliveryEnabled: false });
  const flash = await placeOrder(db, realPayload('flash'), { now: NOW });
  assert.equal(db.get(`orders/${flash.id}`).deliveryMode, 'flash');
  const pickup = await placeOrder(db, realPayload('pickup'), { now: NOW });
  assert.equal(db.get(`orders/${pickup.id}`).deliveryMode, 'pickup');
});

// ---------- 3) Link de acompanhamento da flash ----------
function seedOrder(db, overrides = {}) {
  const order = {
    id: 'PED-FLASH1',
    status: 'Separado para Entrega',
    deliveryMode: 'flash',
    customer: { guestId: 'guest-123456', name: 'Cliente', deliveryMode: 'flash' },
    items: [],
    total: 6,
    ...overrides,
  };
  db.seed(`orders/${order.id}`, order);
  return order;
}

test('link: validar URL (front e servidor concordam)', () => {
  for (const validate of [validateTrackingUrl, validateTrackingUrlServer]) {
    assert.equal(validate('https://m.uber.com/tracking/abc').ok, true);
    assert.equal(validate('  https://99app.com/viagem/xyz  ').url, 'https://99app.com/viagem/xyz');
    for (const bad of ['', '   ', 'uber.com/abc', 'javascript:alert(1)', 'ftp://x.com/a', 'https://sem-ponto/a', 'https://exa mple.com', null, 42]) {
      const res = validate(bad);
      assert.equal(res.ok, false, String(bad));
      assert.ok(res.error.length > 10);
    }
  }
});

test('link: flash sem link NÃO muda para saiu pra entrega', async () => {
  const db = baseDb();
  seedOrder(db);
  await assert.rejects(
    updateOrderStatusAdmin(db, 'PED-FLASH1', 'Saiu para Entrega', { now: NOW }),
    (err) => {
      assert.equal(err.code, 'invalid_tracking_url');
      assert.match(err.message, /link de acompanhamento/i);
      return true;
    }
  );
  assert.equal(db.get('orders/PED-FLASH1').status, 'Separado para Entrega');
  assert.equal(db.get('orders/PED-FLASH1').deliveryTrackingUrl, undefined);
});

test('link: flash com URL inválida é recusada com mensagem clara e status intacto', async () => {
  const db = baseDb();
  seedOrder(db);
  await assert.rejects(
    updateOrderStatusAdmin(db, 'PED-FLASH1', 'Saiu para Entrega', {
      trackingUrl: 'não é link',
      now: NOW,
    }),
    /link.*inválido|cole o link/i
  );
  assert.equal(db.get('orders/PED-FLASH1').status, 'Separado para Entrega');
});

test('link: flash com link válido muda, salva e expõe ao cliente dono', async () => {
  const db = baseDb();
  seedOrder(db);
  const result = await updateOrderStatusAdmin(db, 'PED-FLASH1', 'Saiu para Entrega', {
    trackingUrl: 'https://m.uber.com/tracking/abc',
    now: NOW,
  });
  assert.equal(result.deliveryTrackingUrl, 'https://m.uber.com/tracking/abc');
  const saved = db.get('orders/PED-FLASH1');
  assert.equal(saved.status, 'Saiu para Entrega');
  assert.equal(saved.deliveryTrackingUrl, 'https://m.uber.com/tracking/abc');
  // Botão do cliente (função real da tela de acompanhamento)
  assert.equal(trackingUrlForCustomer(saved), 'https://m.uber.com/tracking/abc');
  assert.equal(requiresTrackingLink(saved, 'Saiu para Entrega'), true);
});

test('link: admin corrige o link depois; inválido mantém o antigo', async () => {
  const db = baseDb();
  seedOrder(db, { status: 'Saiu para Entrega', deliveryTrackingUrl: 'https://m.uber.com/errado' });
  const fixed = await updateOrderStatusAdmin(db, 'PED-FLASH1', 'Saiu para Entrega', {
    trackingUrl: 'https://99app.com/certo',
    now: NOW,
  });
  assert.equal(fixed.deliveryTrackingUrl, 'https://99app.com/certo');
  await assert.rejects(
    updateOrderStatusAdmin(db, 'PED-FLASH1', 'Saiu para Entrega', {
      trackingUrl: 'lixo',
      now: NOW,
    }),
    /inválido/i
  );
  assert.equal(db.get('orders/PED-FLASH1').deliveryTrackingUrl, 'https://99app.com/certo');
  assert.equal(db.get('orders/PED-FLASH1').status, 'Saiu para Entrega');
});

test('link: agendada e retirada não pedem nem mostram link', async () => {
  const db = baseDb();
  seedOrder(db, { id: 'PED-AGEND1', deliveryMode: 'scheduled', customer: { deliveryMode: 'scheduled' } });
  const res = await updateOrderStatusAdmin(db, 'PED-AGEND1', 'Saiu para Entrega', {
    trackingUrl: 'https://m.uber.com/nao-deve-salvar',
    now: NOW,
  });
  assert.equal(res.status, 'Saiu para Entrega');
  assert.equal(db.get('orders/PED-AGEND1').deliveryTrackingUrl, undefined);
  assert.equal(trackingUrlForCustomer(db.get('orders/PED-AGEND1')), null);

  seedOrder(db, { id: 'PED-RETIRA1', deliveryMode: 'pickup', status: 'Separado para Entrega', customer: { deliveryMode: 'pickup' } });
  await assert.rejects(
    updateOrderStatusAdmin(db, 'PED-RETIRA1', 'Saiu para Entrega', { now: NOW }),
    /não pode ir/i
  );
  const ready = await updateOrderStatusAdmin(db, 'PED-RETIRA1', 'Pronto para Retirada', { now: NOW });
  assert.equal(ready.status, 'Pronto para Retirada');
  assert.equal(trackingUrlForCustomer(db.get('orders/PED-RETIRA1')), null);
});

test('link: cliente só vê botão na flash a caminho com link; antigo sem link não quebra', () => {
  const base = { deliveryMode: 'flash', customer: { deliveryMode: 'flash' } };
  assert.equal(trackingUrlForCustomer({ ...base, status: 'Separado para Entrega', deliveryTrackingUrl: 'https://m.uber.com/a' }), null);
  assert.equal(trackingUrlForCustomer({ ...base, status: 'Entregue', deliveryTrackingUrl: 'https://m.uber.com/a' }), null);
  assert.equal(trackingUrlForCustomer({ ...base, status: 'Saiu para Entrega' }), null);
  assert.equal(trackingUrlForCustomer({ ...base, status: 'Saiu para Entrega', deliveryTrackingUrl: 'javascript:x' }), null);
  assert.equal(normalizeOrder({ id: 'PED-ANTIGO', items: [], customer: {} }).deliveryTrackingUrl, undefined);
  assert.equal(
    normalizeOrder({ id: 'PED-NOVO', items: [], customer: {}, deliveryTrackingUrl: ' https://m.uber.com/a ' }).deliveryTrackingUrl,
    'https://m.uber.com/a'
  );
});

// ---------- 4) Clique na notificação "saiu pra entrega" ----------
test('notificação saiu: push leva ?track= só na flash com link, sem vazar o link', () => {
  const flash = { id: 'PED-FLASH1', deliveryMode: 'flash', deliveryTrackingUrl: 'https://m.uber.com/segredo' };
  const url = orderStatusPushUrl(flash, 'Saiu para Entrega');
  assert.equal(url, '/?tab=orders&track=PED-FLASH1');
  assert.ok(!url.includes('uber'));
  // Sem link / agendada / retirada / outro status: tela do pedido, sem redirect
  assert.equal(orderStatusPushUrl({ id: 'PED-FLASH1', deliveryMode: 'flash' }, 'Saiu para Entrega'), '/?tab=orders&order=PED-FLASH1');
  assert.equal(orderStatusPushUrl({ ...flash, deliveryMode: 'scheduled' }, 'Saiu para Entrega'), '/?tab=orders&order=PED-FLASH1');
  assert.equal(orderStatusPushUrl({ ...flash, deliveryMode: 'pickup' }, 'Pronto para Retirada'), '/?tab=orders&order=PED-FLASH1');
  assert.equal(orderStatusPushUrl(flash, 'Entregue'), '/?tab=orders&order=PED-FLASH1');
});

test('notificação saiu: site redireciona só dono flash a caminho com link', () => {
  const mine = [{
    id: 'PED-FLASH1',
    deliveryMode: 'flash',
    status: 'Saiu para Entrega',
    customer: { deliveryMode: 'flash' },
    deliveryTrackingUrl: 'https://m.uber.com/abc',
  }];
  assert.equal(parseTrackOrderId('?tab=orders&track=PED-FLASH1'), 'PED-FLASH1');
  assert.equal(parseTrackOrderId('?tab=orders'), null);
  assert.equal(parseTrackOrderId('?track=../etc'), null);
  assert.equal(trackingRedirectUrl(mine, 'PED-FLASH1'), 'https://m.uber.com/abc');
  // Pedido de outra pessoa / inexistente / sem link / outro status: sem redirect
  assert.equal(trackingRedirectUrl(mine, 'PED-OUTRO'), null);
  assert.equal(trackingRedirectUrl([], 'PED-FLASH1'), null);
  assert.equal(trackingRedirectUrl([{ ...mine[0], deliveryTrackingUrl: undefined }], 'PED-FLASH1'), null);
  assert.equal(trackingRedirectUrl([{ ...mine[0], status: 'Entregue' }], 'PED-FLASH1'), null);
  assert.equal(trackingRedirectUrl([{ ...mine[0], deliveryMode: 'scheduled' }], 'PED-FLASH1'), null);
  assert.equal(trackingRedirectUrl(mine, null), null);
});

// ---------- 5) Destino de clique de todas as notificações ----------
test('destinos: admin vai ao pedido / moderação; cliente ao pedido/produto/avaliação', () => {
  // Admin: pedido novo, aguardando pagamento, pago, atenção de pagamento
  assert.equal(adminOrderPushUrl('PED-ABC123'), '/?tab=admin&adminOrder=PED-ABC123');
  assert.equal(adminOrderPushUrl(''), '/?tab=admin');
  // Admin: nova avaliação e novo feedback/voto -> item na moderação
  assert.equal(adminModerationPushUrl('reviews', 'rev1'), '/?tab=admin&adminSection=reviews&adminItem=rev1');
  assert.equal(adminModerationPushUrl('feedbacks', 'fb1'), '/?tab=admin&adminSection=feedbacks&adminItem=fb1');
  assert.equal(adminModerationPushUrl('reviews', ''), '/?tab=admin&adminSection=reviews');
  // Cliente: reposição, sabor novo/disponível, últimas unidades, promo do sabor
  assert.equal(productPushUrl('manga'), '/?produto=manga');
  assert.equal(productPushUrl(''), '/');
  // Cliente: lembrete de avaliação do pedido
  assert.equal(reviewReminderPushUrl('PED-ABC123'), '/?reviews=1&orderId=PED-ABC123');
  // Cliente: status do pedido
  assert.equal(
    orderStatusPushUrl({ id: 'PED-ABC123', deliveryMode: 'scheduled' }, 'Separado para Entrega'),
    '/?tab=orders&order=PED-ABC123'
  );
});

test('destinos: app interpreta os parâmetros (fechado, outra tela, pós-login)', () => {
  assert.deepEqual(parseAdminNotificationTarget('?tab=admin&adminOrder=PED-ABC123'), { orderId: 'PED-ABC123' });
  assert.deepEqual(
    parseAdminNotificationTarget('?tab=admin&adminSection=feedbacks&adminItem=fb1'),
    { section: 'feedbacks', itemId: 'fb1' }
  );
  assert.deepEqual(parseAdminNotificationTarget('?tab=admin&adminSection=reviews'), {
    section: 'reviews',
    itemId: undefined,
  });
  assert.equal(parseAdminNotificationTarget('?tab=admin'), null);
  assert.equal(parseAdminNotificationTarget('?adminOrder=../../x'), null);
  assert.equal(parseGuestOrderTarget('?tab=orders&order=PED-ABC123'), 'PED-ABC123');
  assert.equal(parseGuestOrderTarget('?tab=orders'), null);
});
