// Prioridade na fila (regra do Luan, 2026-12-22): pedido criado e há mais
// de 10 minutos esperando a loja entra em "Precisa de atenção" e dispara
// UMA notificação de prioridade ao admin, com clique direto no pedido.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  QUEUE_PRIORITY_MS,
  isQueuePriorityOrder,
  isQueueWaitingOrder,
  sweepQueuePriority,
} from '../api/_stock.js';
import { adminOrderPushUrl } from '../api/_push.js';
import { isQueuePriorityOrder as isQueuePriorityFront, queueWaitMinutes } from '../src/orderStatus.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const NOW = 1_800_000_000_000;
const MIN = 60_000;

const order = (over = {}) => ({
  status: 'Aguardando Pagamento',
  paymentMethod: 'cash',
  cashConfirmationPending: true,
  deliveryMode: 'flash',
  createdAtTimestamp: NOW - 11 * MIN,
  customer: { name: 'Cliente', guestId: 'g1' },
  total: 9,
  ...over,
});

test('critério: dinheiro aguardando confirmação há >10 min entra; até 10 min não', () => {
  assert.equal(isQueuePriorityOrder(order(), NOW), true);
  assert.equal(isQueuePriorityOrder(order({ createdAtTimestamp: NOW - 10 * MIN }), NOW), false);
  assert.equal(isQueuePriorityOrder(order({ createdAtTimestamp: NOW - 9 * MIN }), NOW), false);
  assert.equal(QUEUE_PRIORITY_MS, 10 * MIN);
});

test('critério: pago aguardando atendimento entra; agendada confirmada não', () => {
  const paid = order({ status: 'Pedido Recebido', paymentMethod: 'pix', paidVerified: true, cashConfirmationPending: undefined });
  assert.equal(isQueuePriorityOrder(paid, NOW), true);
  assert.equal(isQueuePriorityOrder({ ...paid, deliveryMode: 'pickup' }, NOW), true);
  // Agendada já confirmada: a ação é à noite, não é prioridade de fila.
  assert.equal(isQueuePriorityOrder({ ...paid, deliveryMode: 'scheduled' }, NOW), false);
  // Dinheiro agendado aguardando confirmação entra (confirmar é ato da loja).
  assert.equal(isQueuePriorityOrder(order({ deliveryMode: 'scheduled' }), NOW), true);
});

test('critério: quem falta agir é o cliente ou estados avançados/finais não entram', () => {
  // Pix/cartão aguardando pagamento: loja não tem o que fazer.
  assert.equal(isQueueWaitingOrder(order({ paymentMethod: 'pix', cashConfirmationPending: undefined })), false);
  assert.equal(isQueueWaitingOrder(order({ paymentMethod: 'credit_card', cashConfirmationPending: undefined })), false);
  for (const status of ['Separado para Entrega', 'Saiu para Entrega', 'Pronto para Retirada', 'Entregue', 'Cancelado', 'Expirado']) {
    assert.equal(isQueuePriorityOrder(order({ status }), NOW), false, status);
  }
  // Sem timestamp de criação não inventa prioridade.
  assert.equal(isQueuePriorityOrder(order({ createdAtTimestamp: undefined }), NOW), false);
});

test('front espelha o critério do servidor e conta os minutos', () => {
  const cases = [
    order(),
    order({ status: 'Pedido Recebido', paymentMethod: 'pix', paidVerified: true }),
    order({ status: 'Pedido Recebido', deliveryMode: 'scheduled' }),
    order({ paymentMethod: 'pix', cashConfirmationPending: undefined }),
    order({ status: 'Cancelado' }),
    order({ createdAtTimestamp: NOW - 5 * MIN }),
  ];
  for (const c of cases) {
    assert.equal(isQueuePriorityFront(c, NOW), isQueuePriorityOrder(c, NOW));
  }
  assert.equal(queueWaitMinutes(order(), NOW), 11);
});

// Firestore falso mínimo: where/limit/get, doc set merge (com delete
// aninhado) e transação com get/set.
function fakeDb(orders) {
  const store = new Map(Object.entries(structuredClone(orders)));
  const mergeInto = (existing, patch) => {
    const out = { ...(existing || {}) };
    for (const [k, v] of Object.entries(patch || {})) {
      if (v?.constructor?.name === 'DeleteTransform') delete out[k];
      else if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object') {
        out[k] = mergeInto(out[k], v);
      } else out[k] = structuredClone(v);
    }
    return out;
  };
  const docRef = (id) => ({
    id,
    async set(patch, opts) {
      store.set(id, opts?.merge ? mergeInto(store.get(id), patch) : structuredClone(patch));
    },
  });
  return {
    store,
    collection: () => ({
      doc: docRef,
      where: (field, _op, value) => ({
        limit: () => ({
          async get() {
            const docs = [...store.entries()]
              .filter(([, data]) => data[field] === value)
              .map(([id, data]) => ({ id, data: () => structuredClone(data) }));
            return { docs, size: docs.length, empty: docs.length === 0 };
          },
        }),
      }),
    }),
    async runTransaction(fn) {
      const tx = {
        async get(ref) {
          const data = store.get(ref.id);
          return { exists: data !== undefined, data: () => structuredClone(data) };
        },
        set(ref, patch, opts) {
          store.set(ref.id, opts?.merge ? mergeInto(store.get(ref.id), patch) : structuredClone(patch));
        },
      };
      return fn(tx);
    },
  };
}

test('varredura dispara uma vez só por pedido e marca o claim', async () => {
  const db = fakeDb({ 'PED-1': order(), 'PED-2': order({ createdAtTimestamp: NOW - 30 * MIN }) });
  const calls = [];
  const notify = async (o, waitMinutes) => {
    calls.push([o.id, waitMinutes]);
    return { ok: true, sent: 1 };
  };
  const first = await sweepQueuePriority(db, { now: NOW, notify });
  assert.equal(first.notified, 2);
  // Mais antigo primeiro.
  assert.deepEqual(calls, [['PED-2', 30], ['PED-1', 11]]);
  assert.equal(db.store.get('PED-1').notified.queue_priority_push, true);
  assert.equal(db.store.get('PED-1').queuePriorityNotifiedAt, NOW);
  // Segunda varredura: nada de spam.
  const second = await sweepQueuePriority(db, { now: NOW + 5 * MIN, notify });
  assert.equal(second.notified, 0);
  assert.equal(calls.length, 2);
});

test('falha no envio libera o claim e a próxima varredura tenta de novo', async () => {
  const db = fakeDb({ 'PED-1': order() });
  const fail = await sweepQueuePriority(db, { now: NOW, notify: async () => ({ ok: false, reason: 'cota_global' }) });
  assert.equal(fail.notified, 0);
  assert.equal(fail.failed, 1);
  assert.equal(db.store.get('PED-1').notified?.queue_priority_push, undefined);
  const retry = await sweepQueuePriority(db, { now: NOW + MIN, notify: async () => ({ ok: true, sent: 1 }) });
  assert.equal(retry.notified, 1);
});

test('pedido que avançou/cancelou não dispara; recentes e pix não disparam', async () => {
  const db = fakeDb({
    'PED-AVANCOU': order({ status: 'Separado para Entrega' }),
    'PED-CANCELOU': order({ status: 'Cancelado' }),
    'PED-RECENTE': order({ createdAtTimestamp: NOW - 3 * MIN }),
    'PED-PIX': order({ paymentMethod: 'pix', cashConfirmationPending: undefined }),
  });
  let calls = 0;
  const res = await sweepQueuePriority(db, { now: NOW, notify: async () => { calls += 1; return { ok: true }; } });
  assert.equal(res.notified, 0);
  assert.equal(calls, 0);
});

test('destino da notificação: direto naquele pedido no admin', () => {
  assert.equal(adminOrderPushUrl('PED-1'), '/admin?adminOrder=PED-1');
  const push = read('api/_push.js');
  assert.match(push, /sendAdminQueuePriorityPush/);
  assert.match(push, /Prioridade: pedido na fila há/);
  assert.match(push, /url: adminOrderPushUrl\(order\.id\)/);
});

test('gatilho oportunista e visual no admin estão ligados', () => {
  const sweep = read('api/sweep-expired.js');
  assert.match(sweep, /sweepQueuePriority/);
  assert.match(sweep, /sendAdminQueuePriorityPush/);
  const panel = read('src/components/AdminPanel.tsx');
  assert.match(panel, /isQueuePriority\(o\)/);
  assert.match(panel, /Na fila há \{queueWaitMinutes\(order, nowTs\)\} min — prioridade/);
  // Admin aberto repete a varredura a cada minuto junto do relógio.
  assert.match(panel, /sweepExpiredOnServer\(\)/);
  // Aviso de flash +60min continua existindo, sem duplicar o da fila.
  assert.match(panel, /isStaleFlashOrder/);
});
