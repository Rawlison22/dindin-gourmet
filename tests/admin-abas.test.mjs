// Topo do admin em um nível só de abas (pedido do Luan em 2026-12-22, com
// print): Pedidos, Produtos, Cupons, Contabilidade, Moderação e Estoque de
// produção lado a lado; sem o nível "Painel da loja | Estoque de produção"
// e sem a linha/botão amarelo "Abrir estoque de produção".
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('seis abas lado a lado no topo, na ordem pedida, com contadores', () => {
  const panel = read('src/components/AdminPanel.tsx');
  const labels = [
    'Pedidos ({ordersToShowInAdmin.length})',
    'Produtos ({products.length})',
    'Cupons ({coupons.length})',
    '<span>Contabilidade</span>',
    '<span>Moderação</span>',
    '<span>Estoque de produção</span>',
  ];
  let last = -1;
  for (const label of labels) {
    const idx = panel.indexOf(label);
    assert.ok(idx > last, `aba fora de ordem ou ausente: ${label}`);
    last = idx;
  }
  // Uma fileira só, rolável na horizontal no celular.
  assert.match(panel, /role="tablist" aria-label="Abas da administração"/);
  assert.match(panel, /flex flex-nowrap gap-2 overflow-x-auto/);
  for (const sec of ['orders', 'products', 'coupons', 'accounting', 'moderation', 'production']) {
    assert.match(panel, new RegExp(`aria-selected=\\{adminSection === '${sec}'\\}`), sec);
    assert.match(panel, new RegExp(`setAdminSection\\('${sec}'\\)`), sec);
  }
});

test('sem nível Painel/Produção e sem botão amarelo de produção', () => {
  const app = read('src/App.tsx');
  const panel = read('src/components/AdminPanel.tsx');
  assert.doesNotMatch(app, /Painel da loja/);
  assert.doesNotMatch(app, /Seções da administração/);
  assert.doesNotMatch(panel, /Abrir estoque de produção/);
  assert.doesNotMatch(panel, /Estoque de produção \(insumos e receitas\)/);
  assert.doesNotMatch(panel, /onOpenProduction/);
});

test('produção é aba do painel; controles da loja seguem visíveis', () => {
  const app = read('src/App.tsx');
  const panel = read('src/components/AdminPanel.tsx');
  // Conteúdo da produção (chunk lazy) entra como aba do painel.
  assert.match(app, /const ProductionPage = lazy/);
  assert.match(app, /productionContent=\{/);
  assert.match(panel, /\{adminSection === 'production' && productionContent\}/);
  // Link antigo /admin?secao=producao abre direto na aba de produção.
  assert.match(app, /get\('secao'\) === 'producao'/);
  assert.match(app, /initialSection=\{initialAdminSection\}/);
  // Controles acessíveis acima do conteúdo de qualquer aba.
  for (const label of ['Loja ABERTA para pedidos', 'Entrega agendada DISPONÍVEL', 'Alertas do administrador', 'Sair']) {
    assert.match(panel, new RegExp(label), label);
  }
  // Destino de notificação continua mandando na aba (pedido/moderação).
  assert.match(panel, /setAdminSection\('orders'\)/);
  assert.match(panel, /setAdminSection\('moderation'\)/);
});
