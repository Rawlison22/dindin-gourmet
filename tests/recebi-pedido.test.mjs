// "Recebi meu pedido" (2026-12-22): cliente confirma a entrega ALÉM do link
// de acompanhamento, que continua obrigatório na flash. Servidor confere
// dono + estado; admin é avisado com clique direto no pedido.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  confirmOrderReceivedByCustomer,
  updateOrderStatusAdmin,
} from '../api/_stock.js';
import { adminOrderPushUrl } from '../api/_push.js';
import { normalizeOrder } from '../src/normalize.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const NOW = 1_800_000_000_000;

function fakeDb(orders) {
  const store = new Map(Object.entries(structuredClone(orders)));
  return {
    store,
    collection: () => ({
      doc: (id) => ({ id }),
    }),
    async runTransaction(fn) {
      const tx = {
        async get(ref) {
          const data = store.get(ref.id);
          return { exists: data !== undefined, data: () => structuredClone(data) };
        },
        update(ref, patch) {
          store.set(ref.id, { ...store.get(ref.id), ...structuredClone(patch) });
        },
      };
      return fn(tx);
    },
  };
}

const baseOrder = (over = {}) => ({
  status: 'Saiu para Entrega',
  deliveryMode: 'flash',
  deliveryTrackingUrl: 'https://m.uber.com/go/share?share_token=abc',
  customer: { name: 'Cliente', guestId: 'guest-dono' },
  total: 9,
  ...over,
});

test('dono confirma flash a caminho: vira Entregue registrado como customer', async () => {
  const db = fakeDb({ 'PED-1': baseOrder() });
  const res = await confirmOrderReceivedByCustomer(db, 'PED-1', 'guest-dono', { now: NOW });
  assert.equal(res.status, 'Entregue');
  assert.equal(res.alreadyConfirmed, false);
  const saved = db.store.get('PED-1');
  assert.equal(saved.status, 'Entregue');
  assert.equal(saved.deliveredBy, 'customer');
  assert.equal(saved.customerConfirmedAt, NOW);
  assert.equal(saved.deliveredAt, NOW);
  assert.ok(saved.reviewReminderNextAt > NOW);
  // Link de acompanhamento continua salvo (não é removido).
  assert.match(saved.deliveryTrackingUrl, /uber\.com/);
});

test('agendada a caminho também confirma; retirada não', async () => {
  const db = fakeDb({
    'PED-AG': baseOrder({ deliveryMode: 'scheduled', deliveryTrackingUrl: undefined }),
    'PED-RET': baseOrder({ status: 'Pronto para Retirada', deliveryMode: 'pickup' }),
  });
  const res = await confirmOrderReceivedByCustomer(db, 'PED-AG', 'guest-dono', { now: NOW });
  assert.equal(res.status, 'Entregue');
  await assert.rejects(
    confirmOrderReceivedByCustomer(db, 'PED-RET', 'guest-dono', { now: NOW }),
    (err) => err.code === 'not_out_for_delivery'
  );
  assert.equal(db.store.get('PED-RET').status, 'Pronto para Retirada');
});

test('outro cliente não marca pedido alheio; sem sessão também não', async () => {
  const db = fakeDb({ 'PED-1': baseOrder() });
  await assert.rejects(
    confirmOrderReceivedByCustomer(db, 'PED-1', 'guest-outro', { now: NOW }),
    (err) => err.code === 'not_owner'
  );
  await assert.rejects(
    confirmOrderReceivedByCustomer(db, 'PED-1', '', { now: NOW }),
    (err) => err.code === 'not_owner'
  );
  assert.equal(db.store.get('PED-1').status, 'Saiu para Entrega');
});

test('pedido que não saiu / cancelado / finalizado não muda', async () => {
  for (const status of ['Pedido Recebido', 'Separado para Entrega', 'Cancelado', 'Expirado']) {
    const db = fakeDb({ 'PED-1': baseOrder({ status }) });
    await assert.rejects(
      confirmOrderReceivedByCustomer(db, 'PED-1', 'guest-dono', { now: NOW }),
      (err) => err.code === 'not_out_for_delivery',
      status
    );
    assert.equal(db.store.get('PED-1').status, status);
  }
});

test('idempotente: confirmar de novo não muda nada', async () => {
  const db = fakeDb({ 'PED-1': baseOrder() });
  await confirmOrderReceivedByCustomer(db, 'PED-1', 'guest-dono', { now: NOW });
  const again = await confirmOrderReceivedByCustomer(db, 'PED-1', 'guest-dono', {
    now: NOW + 60_000,
  });
  assert.equal(again.alreadyConfirmed, true);
  assert.equal(db.store.get('PED-1').customerConfirmedAt, NOW);
});

test('link da flash continua obrigatório ao sair para entrega (servidor)', async () => {
  const db = fakeDb({
    'PED-F': baseOrder({ status: 'Separado para Entrega', deliveryTrackingUrl: undefined }),
  });
  await assert.rejects(
    updateOrderStatusAdmin(db, 'PED-F', 'Saiu para Entrega', { now: NOW }),
    (err) => err.code === 'invalid_tracking_url'
  );
  assert.equal(db.store.get('PED-F').status, 'Separado para Entrega');
});

test('notificação do admin cai direto naquele pedido', () => {
  assert.equal(adminOrderPushUrl('PED-1'), '/admin?adminOrder=PED-1');
  const endpoint = read('api/order-status.js');
  assert.match(endpoint, /action === 'customer-received'/);
  assert.match(endpoint, /getVerifiedGuestId\(req\)/);
  assert.match(endpoint, /url: adminOrderPushUrl\(body\.orderId\)/);
  assert.match(endpoint, /Cliente confirmou a entrega/);
});

test('front: botão Recebi além do acompanhar, com confirmação e erro na tela', () => {
  const app = read('src/App.tsx');
  assert.match(app, /Acompanhe sua entrega/);
  assert.match(app, /'Recebi meu pedido'/);
  assert.match(app, /order\.status === 'Saiu para Entrega'/);
  assert.match(app, /confirmOrderReceivedOnServer\(order\.id\)/);
  assert.match(app, /window\.confirm\(`Você já recebeu o pedido/);
  assert.match(app, /window\.alert\(/);
  const service = read('src/services/orderService.ts');
  assert.match(service, /action: 'customer-received'/);
});

test('admin: flash a caminho há +60min entra em Precisa de atenção', () => {
  const panel = read('src/components/AdminPanel.tsx');
  assert.match(panel, /isStaleFlashOrder/);
  assert.match(panel, /60 \* 60 \* 1000/);
  assert.match(panel, /Entrega flash a caminho há mais de 1 hora/);
  assert.match(panel, /Cliente confirmou o recebimento/);
});

test('normalize preserva statusUpdatedAt/deliveredBy para o admin enxergar', () => {
  const order = normalizeOrder({
    id: 'PED-1',
    status: 'Saiu para Entrega',
    statusUpdatedAt: NOW,
    deliveredBy: 'customer',
    customerConfirmedAt: NOW,
    customer: { name: 'Cliente' },
    items: [],
    total: 3,
  });
  assert.equal(order.statusUpdatedAt, NOW);
  assert.equal(order.deliveredBy, 'customer');
  assert.equal(order.customerConfirmedAt, NOW);
});
