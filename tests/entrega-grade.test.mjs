// Botões de entrega em grade de uma linha (pedido do Luan, 2027-01-02):
// flash, agendada e retirada em caixas lado a lado também no celular —
// em lista (grid-cols-1 no mobile) o pessoal se confundia. Regras intactas:
// frete grátis até 1 km só na agendada, flash a partir de R$ 5,00,
// retirada sem taxa, agendada desligada continua indisponível.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const app = read('src/App.tsx');
const encomenda = read('src/components/EncomendaPage.tsx');

const checkoutBlock = app.slice(
  app.indexOf('Como deseja receber?'),
  app.indexOf('{pickupMode ? (', app.indexOf('Como deseja receber?')),
);

test('checkout: 3 caixas em uma linha também no celular', () => {
  assert.match(checkoutBlock, /grid grid-cols-3/);
  assert.doesNotMatch(checkoutBlock, /grid-cols-1/);
  for (const mode of ['flash', 'scheduled', 'pickup']) {
    assert.match(checkoutBlock, new RegExp(`handleSelectDeliveryMode\\('${mode}'\\)`));
    assert.match(checkoutBlock, new RegExp(`aria-pressed=\\{deliveryMode === '${mode}'\\}`));
  }
});

test('checkout: regras e textos essenciais preservados nas caixas', () => {
  assert.match(checkoutBlock, /a partir de R\$ 5,00/);
  assert.match(checkoutBlock, /grátis até 1 km/);
  assert.match(checkoutBlock, /sem taxa de entrega/);
  // Agendada desligada: indisponível e não selecionável.
  assert.match(checkoutBlock, /disabled=\{loadingCep \|\| scheduledUnavailable\}/);
  assert.match(checkoutBlock, /Indisponível no momento/);
});

test('encomenda: flash e retirada em 2 caixas lado a lado', () => {
  const block = encomenda.slice(
    encomenda.indexOf('Entrega flash ou retirada'),
    encomenda.indexOf("fulfillment === 'flash' ? ("),
  );
  assert.match(block, /grid grid-cols-2/);
  assert.match(block, /a partir de R\$ 5,00/);
  assert.match(block, /sem taxa de entrega/);
});
