// Pedido do admin: item combo mantém o nome e mostra logo abaixo o que vem
// nele (orderItemComboDescription), para separar sem ir olhar a vitrine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { orderItemComboDescription } from '../src/stock.ts';

const catalog = [
  { id: 'oreo', name: 'Oreo', price: 3.5, available: true, stock: 5 },
  { id: 'nutela', name: 'Ninho com Nutela', price: 3.5, available: true, stock: 5 },
  { id: 'pudim', name: 'Pudim', price: 4, available: true, stock: 5 },
  { id: 'limao', name: 'Mousse de Limão', price: 3.5, available: true, stock: 9 },
  { id: 'maracuja', name: 'Mousse de Maracujá', price: 3.5, available: true, stock: 9 },
  {
    id: 'combo-chocolatras',
    name: 'Combo Chocolatras Anônimos',
    price: 10,
    available: true,
    category: 'Combos',
    components: [
      { productId: 'oreo', quantity: 1 },
      { productId: 'nutela', quantity: 1 },
      { productId: 'pudim', quantity: 1 },
    ],
  },
];

test('combo do snapshot do pedido mostra os sabores que vêm nele', () => {
  const item = {
    quantity: 1,
    product: {
      id: 'combo-chocolatras',
      name: 'Combo Chocolatras Anônimos',
      price: 10,
      available: true,
      category: 'Combos',
      // Snapshot que o servidor grava no pedido, já com o nome dos sabores.
      components: [
        { productId: 'oreo', quantity: 1, name: 'Oreo' },
        { productId: 'nutela', quantity: 1, name: 'Ninho com Nutela' },
        { productId: 'pudim', quantity: 1, name: 'Pudim' },
      ],
    },
  };
  assert.equal(
    orderItemComboDescription(item, catalog),
    'Vem: 1x Oreo, 1x Ninho com Nutela, 1x Pudim'
  );
});

test('mais de 1 combo mostra o total a separar e o que vai em cada combo', () => {
  const item = {
    quantity: 2,
    product: {
      id: 'combo-que-calor',
      name: 'Combo QUE CALOR É ESSE!!',
      price: 13,
      available: true,
      category: 'Combos',
      components: [
        { productId: 'limao', quantity: 2, name: 'Mousse de Limão' },
        { productId: 'maracuja', quantity: 2, name: 'Mousse de Maracujá' },
      ],
    },
  };
  assert.equal(
    orderItemComboDescription(item, catalog),
    'Vem: 4x Mousse de Limão, 4x Mousse de Maracujá ' +
      '(por combo: 2x Mousse de Limão, 2x Mousse de Maracujá)'
  );
});

test('pedido antigo sem snapshot resolve a composição pelo cadastro atual', () => {
  const item = {
    quantity: 3,
    product: {
      id: 'combo-chocolatras',
      name: 'Combo Chocolatras Anônimos',
      price: 10,
      available: true,
      category: 'Combos',
    },
  };
  assert.equal(
    orderItemComboDescription(item, catalog),
    'Vem: 3x Oreo, 3x Ninho com Nutela, 3x Pudim ' +
      '(por combo: 1x Oreo, 1x Ninho com Nutela, 1x Pudim)'
  );
});

test('snapshot manda mesmo se o combo saiu do cadastro (nome gravado no pedido)', () => {
  const item = {
    quantity: 1,
    product: {
      id: 'combo-excluido',
      name: 'Combo Antigo',
      price: 9,
      available: true,
      category: 'Combos',
      components: [{ productId: 'sabor-excluido', quantity: 2, name: 'Sabor Antigo' }],
    },
  };
  assert.equal(orderItemComboDescription(item, catalog), 'Vem: 2x Sabor Antigo');
});

test('combo sem composição resolvível avisa em vez de sumir; item simples não mostra nada', () => {
  const comboOrfao = {
    quantity: 1,
    product: { id: 'combo-sumiu', name: 'Combo Sumiu', price: 9, available: true, category: 'Combos' },
  };
  assert.equal(
    orderItemComboDescription(comboOrfao, catalog),
    'Vem: composição não encontrada no cadastro atual'
  );

  const simples = {
    quantity: 2,
    product: { id: 'oreo', name: 'Oreo', price: 3.5, available: true },
  };
  assert.equal(orderItemComboDescription(simples, catalog), null);
});

test('admin mantém o nome do combo e a descrição logo abaixo no card do pedido', () => {
  const panel = readFileSync(new URL('../src/components/AdminPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /orderItemComboDescription\(item, products\)/);
  // Nome do item continua na linha principal, descrição vem depois dela.
  const nameAt = panel.indexOf('{item.quantity}x {item.product.name}');
  const descriptionAt = panel.indexOf('{comboDescription && (');
  assert.ok(nameAt > 0 && descriptionAt > nameAt);
});
