// Testes da segunda auditoria (front): troco com frete, alias nutella,
// parseMoneyBR, CSV, normalização defensiva, idempotência e contabilidade.
// Rode com: node --test tests/frontend2.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addressQuoteKey,
  formatBRL,
  matchesSearch,
  parseMoneyBR,
} from '../src/services/shippingService.ts';
import {
  accountingBucket,
  escapeCsvCell,
  expandedUnits,
  hashPayload,
  newOrderId,
  normalizeCart,
  normalizeOrder,
  normalizeOrders,
  normalizePendingAttempt,
  normalizeProducts,
  normalizeProfile,
  resolveAttemptOrderId,
  sanitizeCsvCell,
  summarizeAccounting,
  validateChangeFor,
} from '../src/normalize.ts';
import { allowedNextStatuses, isPaidOrder } from '../src/orderStatus.ts';
import { checkCart } from '../src/stock.ts';

test('troco valida contra o TOTAL com frete, não o subtotal', () => {
  // Subtotal 40 + frete 10 = total 50: troco para 45 é insuficiente.
  assert.match(validateChangeFor(45, 50, false, formatBRL), /menor que o total com frete/);
  assert.equal(validateChangeFor(50, 50, false, formatBRL), null);
  assert.equal(validateChangeFor(100, 50, false, formatBRL), null);
  assert.match(validateChangeFor(100, 40, true, formatBRL), /Calcule o frete primeiro/);
  assert.equal(validateChangeFor(null, 50, false, formatBRL), null);
});

test('busca "nutella" encontra "Nutela" via alias (sem renomear no banco)', () => {
  assert.ok(matchesSearch('nutella', 'Ninho com Nutela', 'cremoso'));
  assert.ok(matchesSearch('nutela', 'Ninho com Nutella', ''));
  assert.ok(matchesSearch('ninho nutella', 'Ninho com Nutela', ''));
  assert.ok(!matchesSearch('nutella morango', 'Ninho com Nutela', ''));
});

test('parseMoneyBR: milhar brasileiro', () => {
  assert.equal(parseMoneyBR('1.000,00'), 1000);
  assert.equal(parseMoneyBR('1.234.567,89'), 1234567.89);
  assert.equal(parseMoneyBR('6,50'), 6.5);
  assert.equal(parseMoneyBR('50'), 50);
  assert.equal(parseMoneyBR('abc'), null);
});

test('CSV sanitizado contra fórmula (=, +, -, @)', () => {
  assert.equal(sanitizeCsvCell('=HYPERLINK("http://x")'), '\'=HYPERLINK("http://x")');
  assert.equal(sanitizeCsvCell('+2+2'), "'+2+2");
  assert.equal(sanitizeCsvCell('-2+2'), "'-2+2");
  assert.equal(sanitizeCsvCell('@SUM(A1:A9)'), "'@SUM(A1:A9)");
  assert.equal(sanitizeCsvCell('\t=cmd'), "'\t=cmd");
  assert.equal(sanitizeCsvCell('Maria'), 'Maria');
  assert.equal(sanitizeCsvCell('-1,50'), '-1,50'); // número puro continua número
  assert.equal(escapeCsvCell('a"b'), '"a""b"');
  assert.equal(escapeCsvCell('=1+1'), '"\'=1+1"');
});

test('normalização: produto malformado não apaga a loja', () => {
  const list = normalizeProducts([
    null,
    'lixo',
    { id: '1', price: '6,50' }, // sem nome, preço string
    { id: '2', name: 'Morango', price: 6, stock: '3', available: true },
    { name: 'Sem id', price: 5 },
    { id: '3', name: 'Preço inválido', price: 'abc' },
    { id: '2', name: 'Duplicado', price: 9 },
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].name, 'Dindin sem nome');
  assert.equal(list[0].price, 6.5);
  assert.equal(list[1].stock, 3);
  assert.deepEqual(normalizeProducts('não-array'), []);
});

test('normalização: carrinho salvo [null] e perfil {} não quebram', () => {
  assert.deepEqual(normalizeCart([null, undefined, 42]), []);
  const cart = normalizeCart([
    { product: { id: '1', name: 'Ninho', price: 7 }, quantity: 2 },
    { product: { id: '1', name: 'Ninho', price: 7 }, quantity: 1 },
    { product: null, quantity: 5 },
  ]);
  assert.equal(cart.length, 1);
  assert.equal(cart[0].quantity, 3);
  const profile = normalizeProfile({});
  assert.equal(profile.name, '');
  assert.equal(profile.city, 'João Pessoa - PB');
  assert.equal(profile.guestId, '');
  assert.equal(normalizeProfile(null).whatsapp, '');
  // guestId salvo nunca é lido de volta (S1)
  assert.equal(normalizeProfile({ guestId: 'CLI-ABC', name: 'Ana' }).guestId, '');
});

test('normalização: pedido com items não-array e totais string', () => {
  const order = normalizeOrder({
    id: 'PED-1',
    items: 'não-array',
    total: '25,00',
    status: 'Em Preparo',
    paymentMethod: 'pix',
    customer: null,
  });
  assert.equal(order.items.length, 0);
  assert.equal(order.total, 25);
  assert.equal(order.status, 'Separado para Entrega');
  assert.equal(order.customer.name, '');
  assert.equal(normalizeOrder(null), null);
  assert.equal(normalizeOrder({ items: [] }), null); // sem id
  assert.equal(normalizeOrders([order, order, null]).length, 1);
});

test('orderId cripto forte: PED- + 16 chars, sem colisão óbvia', () => {
  const ids = new Set(Array.from({ length: 200 }, () => newOrderId()));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.match(id, /^PED-[0-9A-Z]{16}$/);
});

test('hash/idempotência: mesmo payload reusa ID, payload diferente conflita', () => {
  const payload = { items: [{ productId: '1', quantity: 2 }], paymentMethod: 'pix', total: 20 };
  const sameReordered = { total: 20, paymentMethod: 'pix', items: [{ quantity: 2, productId: '1' }] };
  assert.equal(hashPayload(payload), hashPayload(sameReordered));
  const hash = hashPayload(payload);
  const pending = { orderId: 'PED-ABCDEFGHIJKLMNOP', hash, createdAt: 1 };
  assert.deepEqual(resolveAttemptOrderId(pending, hash, () => 'PED-NOVO'), {
    orderId: 'PED-ABCDEFGHIJKLMNOP',
    reused: true,
    conflict: false,
  });
  const conflict = resolveAttemptOrderId(pending, hashPayload({ ...payload, total: 21 }), () => 'PED-NOVO');
  assert.equal(conflict.conflict, true);
  assert.equal(resolveAttemptOrderId(null, hash, () => 'PED-NOVO').orderId, 'PED-NOVO');
  // Pendência restaurada do armazenamento é normalizada
  assert.equal(normalizePendingAttempt(pending).orderId, 'PED-ABCDEFGHIJKLMNOP');
  assert.equal(normalizePendingAttempt({ orderId: 'PED-CURTO', hash: 'x' }), null);
  assert.equal(normalizePendingAttempt(null), null);
});

test('cotação reusável entre modalidades: chave é do endereço', () => {
  const base = { cep: '58064-000', number: '33', street: 'Rua A', neighborhood: 'Muçumago', city: 'João Pessoa - PB' };
  assert.equal(addressQuoteKey(base), addressQuoteKey({ ...base, cep: '58064000' }));
  assert.notEqual(addressQuoteKey(base), addressQuoteKey({ ...base, number: '34' }));
});

test('transições válidas do admin (N7)', () => {
  const base = normalizeOrder({
    id: 'PED-1', items: [], total: 10, customer: {}, paymentMethod: 'pix',
    status: 'Aguardando Pagamento',
  });
  assert.deepEqual(allowedNextStatuses(base), ['Cancelado']); // pix não pago não confirma
  const cash = { ...base, paymentMethod: 'cash', cashConfirmationPending: true };
  assert.deepEqual(allowedNextStatuses(cash), ['Pedido Recebido', 'Cancelado']);
  const delivered = { ...base, status: 'Entregue' };
  assert.deepEqual(allowedNextStatuses(delivered), []); // Entregue não volta
  const received = { ...base, status: 'Pedido Recebido' };
  assert.ok(!allowedNextStatuses(received).includes('Entregue'));
  assert.equal(isPaidOrder({ ...base, paidVerified: true }), true);
  assert.equal(isPaidOrder(base), false);
});

test('contabilidade: recebido x a receber x atenção, combo conta componentes', () => {
  const combo = {
    id: 'combo', name: 'Combo', description: '', price: 20, available: true, stock: 0,
    components: [{ productId: 'a', quantity: 2 }, { productId: 'b', quantity: 1 }],
  };
  const products = [
    combo,
    { id: 'a', name: 'A', description: '', price: 7, costPrice: 2, available: true, stock: 10 },
    { id: 'b', name: 'B', description: '', price: 7, costPrice: 3, available: true, stock: 10 },
  ];
  const mk = (patch) =>
    normalizeOrder({
      id: patch.id, customer: {}, items: [{ product: combo, quantity: 1 }],
      subtotal: 20, deliveryFee: 5, total: 25, createdAtTimestamp: 1000, ...patch,
    });
  const paid = mk({ id: 'PED-1', paymentMethod: 'pix', status: 'Pedido Recebido' });
  const waitingCash = mk({ id: 'PED-2', paymentMethod: 'cash', status: 'Aguardando Pagamento', cashConfirmationPending: true });
  const attention = mk({ id: 'PED-3', paymentMethod: 'pix', status: 'Cancelado', needsAdminAttention: true, paidVerified: true });
  const cancelled = mk({ id: 'PED-4', paymentMethod: 'pix', status: 'Cancelado' });
  assert.equal(accountingBucket(paid), 'received');
  assert.equal(accountingBucket(waitingCash), 'receivable');
  assert.equal(accountingBucket(attention), 'attention');
  assert.equal(accountingBucket(cancelled), 'ignored');
  assert.equal(expandedUnits(paid, products), 3);
  const summary = summarizeAccounting([paid, waitingCash, attention, cancelled], products, 0);
  assert.equal(summary.receivedTotal, 25);
  assert.equal(summary.receivableTotal, 25);
  assert.equal(summary.attentionTotal, 25);
  assert.equal(summary.unitsSold, 6); // 2 pedidos x 3 componentes
  assert.equal(summary.totalCost, 14); // (2*2+3) x 2 pedidos
});

test('mensagem de estoque do combo é clara (componente e quantidades)', () => {
  const products = [
    { id: 'a', name: 'Ninho com Nutela', description: '', price: 7, available: true, stock: 1 },
    {
      id: 'combo', name: 'Combo Duo', description: '', price: 12, available: true, stock: 0,
      components: [{ productId: 'a', quantity: 2 }],
    },
  ];
  const check = checkCart([{ productId: 'combo', quantity: 1 }], products);
  assert.equal(check.ok, false);
  assert.match(check.message, /precisa de 2 un\. de Ninho com Nutela, mas restam só 1/);
});
