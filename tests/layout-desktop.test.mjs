import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

test('desktop: containers largos só a partir de lg (mobile/tablet intactos)', () => {
  // base continua max-w-4xl; o alargamento é só lg:
  assert.match(app, /max-w-4xl lg:max-w-7xl mx-auto px-3 sm:px-4 lg:px-8 pt-3/);
  assert.match(app, /<main[\s\S]{0,600}className="max-w-4xl lg:max-w-7xl/);
  assert.match(app, /max-w-4xl lg:max-w-7xl mx-auto grid grid-cols-3/);
});

test('desktop: grade de produtos com 4 colunas em lg, 2/3 abaixo', () => {
  assert.match(app, /grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4/);
});

test('desktop: checkout em coluna única centralizada, resumo no final', () => {
  // Luan (2027-01-02): pagamento/resumo não vai na direita no PC;
  // fica no final da lista, em sequência, sem coluna lateral.
  assert.match(app, /checkout-form space-y-4 lg:space-y-6 w-full lg:max-w-3xl lg:mx-auto/);
  assert.doesNotMatch(app, /lg:grid-cols-\[minmax\(0,1fr\)_24rem\]|lg:col-start-2|lg:sticky/);
  assert.doesNotMatch(css, /\.checkout-form > \[role='alert'\]/);
});

test('regras da loja preservadas no layout novo', () => {
  // Textos do banner moram em homeDeliveryBanner (normalize.ts): só Flash
  // e Retirada (agendada removida em 2027-01-02); o App só renderiza.
  const normalize = readFileSync(new URL('../src/normalize.ts', import.meta.url), 'utf8');
  assert.match(normalize, /Entrega Flash ou Retirada/);
  assert.doesNotMatch(normalize, /Entrega agendada/);
  assert.match(normalize, /a partir de R\$ 5,00/);
  assert.match(normalize, /Muçumago, João Pessoa\/PB/);
  assert.match(app, /\{deliveryBanner\.title\}/);
});
