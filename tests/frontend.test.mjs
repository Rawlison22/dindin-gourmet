// Testes das funções puras do front (node:test, sem dependências novas).
// Rode com: node --test tests/frontend.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  feeForMode,
  formatKm,
  isValidWhatsappBR,
  maskCep,
  maskWhatsappBR,
  matchesSearch,
  normalizeSearchText,
  parseMoneyBR,
  quoteSnapshotKey,
  SHIPPING_RULES,
} from '../src/services/shippingService.ts';
import { lowStockLabel } from '../src/stock.ts';

test('regra de frete: Flash sempre cobra, retirada sem taxa', () => {
  assert.equal(SHIPPING_RULES.freeRadiusKm, 1);
  assert.equal(SHIPPING_RULES.flashExtraBase, 5);
  const quote = { normalFee: 0, flashFee: 5 };
  assert.equal(feeForMode(quote, 'scheduled'), 5); // legado nunca grátis
  assert.equal(feeForMode(quote, 'flash'), 5);
  assert.equal(feeForMode(quote, 'pickup'), 0);
  assert.equal(feeForMode({ normalFee: 4, flashFee: 9 }, 'flash'), 9);
});

test('snapshot da cotação muda com CEP, número, modalidade e endereço', () => {
  const base = {
    cep: '58064-000',
    number: '33',
    deliveryMode: 'flash',
    street: 'Rua A',
    neighborhood: 'Muçumago',
    city: 'João Pessoa - PB',
  };
  assert.equal(quoteSnapshotKey(base), quoteSnapshotKey({ ...base, cep: '58064000' }));
  assert.notEqual(quoteSnapshotKey(base), quoteSnapshotKey({ ...base, number: '34' }));
  assert.notEqual(quoteSnapshotKey(base), quoteSnapshotKey({ ...base, deliveryMode: 'scheduled' }));
  assert.notEqual(quoteSnapshotKey(base), quoteSnapshotKey({ ...base, street: 'Rua B' }));
  assert.notEqual(quoteSnapshotKey(base), quoteSnapshotKey({ ...base, cep: '58065-000' }));
});

test('busca sem acento e com vários termos', () => {
  assert.equal(normalizeSearchText('Maracujá'), 'maracuja');
  assert.ok(matchesSearch('maracuja', 'Dindin de Maracujá', 'cremoso'));
  assert.ok(matchesSearch('ninho nutella', 'Ninho com Nutella', ''));
  assert.ok(!matchesSearch('ninho morango', 'Ninho com Nutella', ''));
  assert.ok(matchesSearch('', 'Qualquer'));
});

test('WhatsApp BR: máscara e validação DDD + 9 dígitos', () => {
  assert.equal(maskWhatsappBR('83999998888'), '(83) 99999-8888');
  assert.equal(maskWhatsappBR('+55 83 99999-8888'), '(83) 99999-8888');
  assert.equal(maskWhatsappBR('83'), '(83');
  assert.ok(isValidWhatsappBR('(83) 99999-8888'));
  assert.ok(isValidWhatsappBR('5583999998888'));
  assert.ok(!isValidWhatsappBR('12345678'));
  assert.ok(!isValidWhatsappBR('(83) 88888-8888')); // celular precisa começar com 9
  assert.ok(!isValidWhatsappBR('(20) 99999-8888')); // DDD inexistente
  assert.ok(!isValidWhatsappBR('(83) 9999-8888')); // faltando dígito
});

test('CEP com máscara', () => {
  assert.equal(maskCep('58064000'), '58064-000');
  assert.equal(maskCep('58064'), '58064');
});

test('troco: parse monetário brasileiro', () => {
  assert.equal(parseMoneyBR('50'), 50);
  assert.equal(parseMoneyBR('50,00'), 50);
  assert.equal(parseMoneyBR('R$ 50,00'), 50);
  assert.equal(parseMoneyBR('1.000,00'), 1000);
  assert.equal(parseMoneyBR('1.000'), 1000);
  assert.equal(parseMoneyBR(''), null);
  assert.equal(parseMoneyBR('abc'), null);
  assert.equal(parseMoneyBR('50 reais'), null);
  assert.equal(parseMoneyBR('-50'), null);
});

test('distância e estoque com concordância/formatação', () => {
  assert.equal(formatKm(0), '0 km');
  assert.equal(formatKm(1.26), '1,3 km');
  assert.equal(lowStockLabel(1), 'Última 1 unidade');
  assert.equal(lowStockLabel(3), 'Últimas 3 unidades');
});
