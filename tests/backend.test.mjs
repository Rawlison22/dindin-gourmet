import assert from 'node:assert/strict';
import test from 'node:test';

import {
  cashExpiresAt,
  couponCustomerUsageKeys,
  demandFromOrderLines,
  expandDemand,
  parseChangeForCents,
  validateWhatsapp,
} from '../api/_stock.js';
import {
  isValidCalendarDate,
  shippingPricing,
  validateScheduledWindow,
} from '../api/_shipping.js';

const products = new Map([
  ['maracuja', { name: 'Maracujá', available: true, stock: 10, price: 6 }],
  ['ninho', { name: 'Ninho com Nutella', available: true, stock: 5, price: 7 }],
  [
    'combo',
    {
      name: 'Combo Bora Provar',
      available: true,
      stock: 0, // combo não tem estoque próprio
      price: 25,
      components: [
        { productId: 'maracuja', quantity: 2 },
        { productId: 'ninho', quantity: 1 },
      ],
    },
  ],
]);

test('combo expande componentes somando avulsos do mesmo sabor', () => {
  const { demand, expandedLines } = expandDemand(
    [
      { productId: 'combo', quantity: 3 },
      { productId: 'maracuja', quantity: 2 },
    ],
    products
  );
  assert.equal(demand.get('maracuja').quantity, 8); // 3*2 do combo + 2 avulsos
  assert.equal(demand.get('ninho').quantity, 3);
  assert.equal(demand.has('combo'), false); // nunca debita do próprio combo
  const comboLine = expandedLines.find((l) => l.productId === 'combo');
  assert.deepEqual(comboLine.components, [
    { productId: 'maracuja', quantity: 2, name: 'Maracujá' },
    { productId: 'ninho', quantity: 1, name: 'Ninho com Nutella' },
  ]);
});

test('produto simples não quebra e debita dele mesmo', () => {
  const { demand, expandedLines } = expandDemand([{ productId: 'ninho', quantity: 2 }], products);
  assert.equal(demand.get('ninho').quantity, 2);
  assert.equal(expandedLines[0].components, null);
});

test('combo sem components válidos é erro claro', () => {
  const broken = new Map(products);
  broken.set('combo-vazio', { name: 'Combo Vazio', available: true, stock: 0, price: 10, components: [] });
  broken.set('combo-invalido', {
    name: 'Combo Inválido',
    available: true,
    stock: 0,
    price: 10,
    components: [{ productId: 'nao-existe', quantity: 1 }],
  });
  broken.set('combo-aninhado', {
    name: 'Combo Aninhado',
    available: true,
    stock: 0,
    price: 10,
    components: [{ productId: 'combo', quantity: 1 }],
  });
  for (const id of ['combo-vazio', 'combo-invalido', 'combo-aninhado']) {
    assert.throws(() => expandDemand([{ productId: id, quantity: 1 }], broken), /combo/i);
  }
});

test('demanda de devolução/reclaim usa snapshot de components', () => {
  const demand = demandFromOrderLines([
    {
      product: {
        id: 'combo',
        components: [
          { productId: 'maracuja', quantity: 2 },
          { productId: 'ninho', quantity: 1 },
        ],
      },
      quantity: 2,
    },
    { product: { id: 'maracuja' }, quantity: 1 },
  ]);
  assert.equal(demand.get('maracuja'), 5);
  assert.equal(demand.get('ninho'), 2);
  assert.equal(demand.has('combo'), false);
});

test('WhatsApp brasileiro válido é normalizado', () => {
  assert.deepEqual(validateWhatsapp('(83) 99999-1234'), {
    ok: true,
    digits: '83999991234',
    formatted: '(83) 99999-1234',
  });
  assert.equal(validateWhatsapp('+55 83 99999-1234').digits, '83999991234');
  assert.equal(validateWhatsapp('83 3333-4444').ok, true); // fixo 10 dígitos
});

test('WhatsApp inválido é recusado', () => {
  for (const bad of ['abcdefgh', '12345678', '(00) 99999-1234', '(83) 89999-1234', '99999-1234', '']) {
    assert.equal(validateWhatsapp(bad).ok, false, bad);
  }
});

test('chaves de cupom 1/cliente usam guestId + WhatsApp normalizado', () => {
  assert.deepEqual(
    couponCustomerUsageKeys({ guestId: 'CLI-ABC', whatsapp: '+55 (83) 99999-1234' }),
    ['g_CLI-ABC', 'w_83999991234']
  );
  assert.deepEqual(couponCustomerUsageKeys({ whatsapp: 'abcdefgh' }), []);
});

test('troco: vazio ok, valor numérico parseado, texto recusado', () => {
  assert.deepEqual(parseChangeForCents(''), { ok: true, cents: null });
  assert.deepEqual(parseChangeForCents(undefined), { ok: true, cents: null });
  assert.equal(parseChangeForCents('R$ 50,00').cents, 5000);
  assert.equal(parseChangeForCents('50').cents, 5000);
  assert.equal(parseChangeForCents('1.000,00').cents, 100000);
  assert.equal(parseChangeForCents(20.5).cents, 2050);
  assert.equal(parseChangeForCents('cinquenta').ok, false);
  assert.equal(parseChangeForCents('0').ok, false);
  assert.equal(parseChangeForCents('-50').ok, false);
});

test('Flash sempre cobra (mínimo R$ 5); modo antigo não ganha frete grátis', () => {
  assert.equal(shippingPricing(0.5, 'scheduled').fee, 5);
  assert.equal(shippingPricing(1, 'scheduled').fee, 5);
  assert.equal(shippingPricing(0.5, 'flash').fee, 5);
  assert.equal(shippingPricing(0, 'flash').fee, 5);
  assert.equal(shippingPricing(3, 'scheduled').fee, 9); // legado = preço Flash
  assert.equal(shippingPricing(3, 'flash').fee, 9); // 4 + base 5
});

test('data agendada inexistente ou passada é recusada', () => {
  assert.equal(isValidCalendarDate('2026-02-31'), false);
  assert.equal(isValidCalendarDate('2026-02-28'), true);
  // 2026-12-19 12:00 em Fortaleza (UTC-3)
  const now = Date.parse('2026-12-19T15:00:00Z');
  assert.equal(validateScheduledWindow('2026-02-31', '19:00', now).ok, false);
  assert.equal(validateScheduledWindow('2026-12-18', '19:00', now).ok, false);
  assert.equal(validateScheduledWindow('2026-12-19', '19:00', now).ok, true);
  assert.equal(validateScheduledWindow('2026-12-20', '18:00', now).ok, false);
});

test('pedido em dinheiro expira se a loja não confirmar', () => {
  const now = Date.parse('2026-12-19T15:00:00Z');
  assert.equal(cashExpiresAt({ deliveryMode: 'flash' }, now), now + 2 * 60 * 60 * 1000);
  const scheduled = cashExpiresAt(
    { deliveryMode: 'scheduled', scheduledDate: '2026-12-20', scheduledTime: '19:00' },
    now
  );
  // D2: agendado distante NÃO trava estoque por dias: teto de 2h p/ confirmar.
  assert.equal(scheduled, now + 2 * 60 * 60 * 1000);
  const soon = cashExpiresAt(
    { deliveryMode: 'scheduled', scheduledDate: '2026-12-19', scheduledTime: '13:00' },
    now
  );
  assert.equal(soon, Date.parse('2026-12-19T13:00:00-03:00') + 60 * 60 * 1000);
});
