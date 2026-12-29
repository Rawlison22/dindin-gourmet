// Topo do admin em um nível só de abas (pedidos do Luan em 2026-12-22):
// Painel da loja, Pedidos, Produtos, Cupons, Contabilidade, Moderação e
// Estoque de produção lado a lado; sem a linha/botão amarelo "Abrir
// estoque de produção". O card de controle é o conteúdo da aba Painel.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('sete abas lado a lado no topo, na ordem pedida, com contadores', () => {
  const panel = read('src/components/AdminPanel.tsx');
  const labels = [
    '<span>Painel da loja</span>',
    'Pedidos ({adminActiveOrders.length})',
    'Produtos ({products.length})',
    'Cupons ({coupons.length})',
    '<span>Contabilidade</span>',
    '<span>Moderação</span>',
    '<span>Estoque de produção</span>',
  ];
  let last = -1;
  for (const label of labels) {
    const idx = label.includes('Sair') ? panel.lastIndexOf('Sair') : panel.indexOf(label);
    assert.ok(idx > last, `aba fora de ordem ou ausente: ${label}`);
    last = idx;
  }
  // Uma fileira só, rolável na horizontal no celular.
  assert.match(panel, /role="tablist" aria-label="Abas da administração"/);
  assert.match(panel, /flex flex-nowrap gap-2 overflow-x-auto/);
  for (const sec of ['panel', 'orders', 'products', 'coupons', 'accounting', 'moderation', 'production']) {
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

test('produção é aba do painel; controles ficam na aba Painel da loja', () => {
  const app = read('src/App.tsx');
  const panel = read('src/components/AdminPanel.tsx');
  // Conteúdo da produção (chunk lazy) entra como aba do painel.
  assert.match(app, /const ProductionPage = lazy/);
  assert.match(app, /productionContent=\{/);
  assert.match(panel, /adminSection === 'production' \|\| adminSwipeNeighbor === 'production'/);
  // Link antigo /admin?secao=producao abre direto na aba de produção.
  assert.match(app, /get\('secao'\) === 'producao'/);
  assert.match(app, /initialSection=\{initialAdminSection\}/);
  // Card de controle + alertas só dentro da aba Painel da loja.
  assert.match(panel, /adminSection === 'panel' \|\| adminSwipeNeighbor === 'panel'/);
  const panelTab = panel.indexOf("adminSection === 'panel' || adminSwipeNeighbor === 'panel'");
  const message = panel.indexOf("adminSection === 'production' || adminSwipeNeighbor === 'production'");
  for (const label of ['Loja ABERTA para pedidos', 'Entrega agendada DISPONÍVEL', 'Alertas do administrador', '>\n              Sair']) {
    const idx = label.includes('Sair') ? panel.lastIndexOf('Sair') : panel.indexOf(label);
    assert.ok(idx > panelTab && idx < message, `${label} fora da aba Painel`);
  }
  // Destino de notificação continua mandando na aba (pedido/moderação).
  assert.match(panel, /setAdminSection\('orders'\)/);
  assert.match(panel, /setAdminSection\('moderation'\)/);
});

test('abas no estilo grande do topo, sem botãozinho verde', () => {
  const panel = read('src/components/AdminPanel.tsx');
  // Pílula grande: altura de toque confortável, texto grande, borda.
  assert.match(panel, /const adminTabClass = \(active: boolean\)/);
  assert.match(panel, /min-h-11 px-5 py-2\.5 rounded-full text-sm sm:text-base font-bold/);
  // Selecionada: fundo escuro translúcido com borda clara no escuro.
  assert.match(panel, /bg-slate-800 text-white border-slate-800 dark:bg-slate-700\/80 dark:border-slate-300/);
  // Nada do formato pequeno com selecionada verde nas abas.
  assert.doesNotMatch(panel, /adminSection === '\w+' \? 'bg-emerald-500 text-white'/);
  // A fileira fica acima do conteúdo, como as antigas abas do topo.
  assert.ok(
    panel.indexOf('aria-label="Abas da administração"') <
      panel.indexOf('bg-slate-800 text-white rounded-3xl'),
    'abas devem ficar acima do card',
  );
  // Aba inicial continua Pedidos (notificação manda na aba certa).
  assert.match(panel, /initialSection = 'orders'/);
});

test('botão Ver a vitrine fica no cabeçalho do admin, não ao lado das abas', () => {
  const app = read('src/App.tsx');
  const panel = read('src/components/AdminPanel.tsx');
  // No cabeçalho (só na entrada do admin), nova aba, fora do tablist.
  assert.match(app, /adminEntry && \([\s\S]*?<span>Ver a vitrine<\/span>/);
  assert.match(app, /href="\/"\s+target="_blank"\s+rel="noopener noreferrer"/);
  assert.ok(app.indexOf('Ver a vitrine') < app.indexOf('</header>'));
  // Nada de botão fixo quebrando a fila de abas.
  assert.doesNotMatch(panel, /Ver a vitrine/);
  assert.match(panel, /className="flex flex-nowrap gap-2 overflow-x-auto/);
});

test('notificação sempre cai no local certo, mesmo com a aba Painel nova', () => {
  const panel = read('src/components/AdminPanel.tsx');
  // Pedido novo/atenção: aba Pedidos, rolado e destacado naquele pedido.
  assert.match(panel, /if \(notificationTarget\.orderId\) \{[\s\S]*?setAdminSection\('orders'\)/);
  assert.match(panel, /`admin-order-\$\{notificationTarget\.orderId\}`/);
  // Avaliação/feedback: aba Moderação, no item.
  assert.match(panel, /else if \(notificationTarget\.section\) \{[\s\S]*?setAdminSection\('moderation'\)/);
  assert.match(panel, /`admin-moderation-\$\{notificationTarget\.itemId\}`/);
  // A aba Painel nunca é destino de notificação.
  assert.doesNotMatch(panel, /notificationTarget[\s\S]{0,200}setAdminSection\('panel'\)/);
});


test('contador da aba Pedidos conta só ativos; finalizado/cancelado sai', () => {
  const panel = read('src/components/AdminPanel.tsx');
  const status = read('src/orderStatus.ts');
  // Aba usa a lista ativa (não o total gerado).
  assert.match(panel, /Pedidos \(\{adminActiveOrders\.length\}\)/);
  assert.doesNotMatch(panel, /Pedidos \(\{ordersToShowInAdmin\.length\}\)/);
  // Ativo = não final; finalizados têm contador próprio.
  assert.match(panel, /const adminActiveOrders = ordersToShowInAdmin\.filter\(\(o\) => !isFinalStatus\(o\.status\)\);/);
  assert.match(panel, /Pedidos finalizados \(\{adminFinishedOrders\.length\}\)/);
  assert.match(status, /status === 'Entregue' \|\| status === 'Cancelado' \|\| status === 'Expirado'/);
});
