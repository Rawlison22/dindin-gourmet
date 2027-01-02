// Notificações antigas despejadas ao reabrir (relato do Luan em
// 2027-01-02): aparelho que ficou dias sem abrir o site recebia todas as
// notificações pendentes de uma vez. Causa: push do admin e de status
// sem TTL explícito caía no padrão da biblioteca web-push (4 semanas),
// então o serviço de push guardava tudo e entregava ao reabrir.
// Correção: TTL curto em todo envio, carimbo sentAt/maxAgeMs no payload,
// service worker descartando aviso velho/sem carimbo e som do painel só
// para pedido realmente novo e recente.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  PUSH_TTL_SECONDS,
  buildPushPayload,
  resolvePushTtlSeconds,
} from '../api/_push.js';
import { shouldAlertNewOrders } from '../src/services/notificationSound.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('TTL de push é curto, nunca o padrão de 4 semanas', () => {
  assert.ok(PUSH_TTL_SECONDS.admin <= 60 * 60, 'admin expira em até 1 h');
  assert.ok(PUSH_TTL_SECONDS.orderStatus <= 2 * 60 * 60, 'status expira em até 2 h');
  assert.ok(PUSH_TTL_SECONDS.default <= 60 * 60, 'padrão também é curto');
  // Chamador que esquecer o TTL não volta ao padrão da biblioteca.
  assert.equal(resolvePushTtlSeconds(undefined), PUSH_TTL_SECONDS.default);
  assert.equal(resolvePushTtlSeconds(null), PUSH_TTL_SECONDS.default);
  assert.notEqual(resolvePushTtlSeconds(undefined), 2419200);
  assert.equal(resolvePushTtlSeconds(7200), 7200);
});

test('payload leva carimbo de envio e validade para o service worker', () => {
  const now = 1_800_000_000_000;
  const payload = buildPushPayload(
    { title: 'Novo Pedido', url: '/admin?adminOrder=PED-1' },
    { ttl: PUSH_TTL_SECONDS.admin, now }
  );
  assert.equal(payload.sentAt, now);
  assert.ok(payload.maxAgeMs >= PUSH_TTL_SECONDS.admin * 1000);
  assert.ok(payload.maxAgeMs <= PUSH_TTL_SECONDS.admin * 1000 + 15 * 60 * 1000);
  assert.equal(payload.url, '/admin?adminOrder=PED-1', 'destino do clique preservado');
});

test('todo envio passa TTL explícito (admin e status inclusive)', () => {
  const push = read('api/_push.js');
  assert.match(push, /const options = \{ timeout: 8000, TTL: ttlSeconds \}/);
  assert.match(push, /\{ ttl: PUSH_TTL_SECONDS\.admin \}/);
  assert.match(push, /\{ ttl: PUSH_TTL_SECONDS\.orderStatus \}/);
  assert.doesNotMatch(push, /\.\.\.\(ttl \? \{ TTL: ttl \} : \{\}\)/);
});

function loadPushHandler() {
  const handlers = {};
  const shown = [];
  const self = {
    location: { origin: 'https://dindin-gourmets.vercel.app' },
    addEventListener: (type, fn) => {
      handlers[type] = fn;
    },
    skipWaiting: () => {},
    clients: { claim: () => {}, matchAll: async () => [] },
    registration: {
      showNotification: (title, options) => {
        shown.push({ title, options });
        return Promise.resolve();
      },
    },
  };
  vm.runInNewContext(read('public/sw.js'), {
    self,
    URL,
    fetch: async () => ({ ok: true }),
    Date,
    console,
  });
  assert.equal(typeof handlers.push, 'function');
  assert.equal(typeof handlers.notificationclick, 'function', 'clique continua tratado');
  return { handler: handlers.push, shown };
}

function dispatchPush(handler, payload) {
  handler({
    data: { json: () => payload, text: () => JSON.stringify(payload) },
    waitUntil: () => {},
  });
}

test('service worker NÃO exibe notificação antiga ao reabrir', () => {
  const { handler, shown } = loadPushHandler();
  const threeDaysAgo = Date.now() - 3 * 24 * 60 * 60 * 1000;
  dispatchPush(handler, {
    title: 'Novo Pedido PED-ANTIGO',
    body: 'pedido de dias atrás',
    url: '/admin?adminOrder=PED-ANTIGO',
    tag: 'admin-order-PED-ANTIGO-created',
    sentAt: threeDaysAgo,
    maxAgeMs: 60 * 60 * 1000,
  });
  assert.equal(shown.length, 0, 'aviso vencido é descartado em silêncio');
});

test('service worker descarta aviso antigo da fila, sem carimbo', () => {
  const { handler, shown } = loadPushHandler();
  dispatchPush(handler, {
    title: 'Novo Pedido PED-FILA',
    body: 'ficou na fila do serviço de push',
    url: '/admin?adminOrder=PED-FILA',
    tag: 'admin-order-PED-FILA-created',
  });
  assert.equal(shown.length, 0);
});

test('service worker exibe notificação nova, com destino direto ao assunto', () => {
  const { handler, shown } = loadPushHandler();
  dispatchPush(handler, {
    title: 'Novo Pedido PED-NOVO',
    body: 'pedido de agora',
    url: '/admin?adminOrder=PED-NOVO',
    tag: 'admin-order-PED-NOVO-created',
    sentAt: Date.now() - 30 * 1000,
    maxAgeMs: 60 * 60 * 1000,
  });
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, 'Novo Pedido PED-NOVO');
  assert.equal(shown[0].options.data.url, '/admin?adminOrder=PED-NOVO');
});

test('som do painel: abrir com pedidos antigos é silencioso, pedido novo toca', () => {
  const now = Date.now();
  const oldOrder = { id: 'PED-ANTIGO', createdAtTimestamp: now - 3 * 24 * 60 * 60 * 1000 };
  const newOrder = { id: 'PED-NOVO', createdAtTimestamp: now - 60 * 1000 };

  // Primeira carga do painel nunca toca.
  assert.equal(shouldAlertNewOrders(null, [oldOrder, newOrder], now), false);
  // Lista carregando depois de dias sem abrir: só pedidos antigos, silêncio.
  assert.equal(shouldAlertNewOrders(new Set(), [oldOrder], now), false);
  // Pedido realmente novo com o painel aberto: toca.
  assert.equal(shouldAlertNewOrders(new Set([oldOrder.id]), [oldOrder, newOrder], now), true);
  // Pedido já conhecido não toca de novo.
  assert.equal(
    shouldAlertNewOrders(new Set([oldOrder.id, newOrder.id]), [oldOrder, newOrder], now),
    false
  );
});
