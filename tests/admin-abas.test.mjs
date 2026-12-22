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
  assert.match(panel, /flex flex-1 flex-nowrap gap-2 overflow-x-auto/);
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

test('abas no estilo grande do topo, sem botãozinho verde', () => {
  const panel = read('src/components/AdminPanel.tsx');
  // Pílula grande: altura de toque confortável, texto grande, borda.
  assert.match(panel, /const adminTabClass = \(active: boolean\)/);
  assert.match(panel, /min-h-11 px-5 py-2\.5 rounded-full text-sm sm:text-base font-bold/);
  // Selecionada: fundo escuro translúcido com borda clara no escuro.
  assert.match(panel, /bg-slate-800 text-white border-slate-800 dark:bg-slate-700\/80 dark:border-slate-300/);
  // Nada do formato pequeno com selecionada verde nas abas.
  assert.doesNotMatch(panel, /adminSection === '\w+' \? 'bg-emerald-500 text-white'/);
  // A fileira fica acima do card de controle, como as antigas abas do topo.
  assert.ok(
    panel.indexOf('aria-label="Abas da administração"') <
      panel.indexOf('bg-slate-800 text-white rounded-3xl'),
    'abas devem ficar acima do card',
  );
});

test('botão Ver a vitrine leva à loja do cliente em nova aba', () => {
  const panel = read('src/components/AdminPanel.tsx');
  assert.match(panel, /<span>Ver a vitrine<\/span>/);
  assert.match(panel, /href="\/"\s+target="_blank"\s+rel="noopener noreferrer"/);
  // Fora do tablist, para não confundir com aba.
  assert.ok(panel.indexOf('Ver a vitrine') > panel.indexOf('aria-label="Abas da administração"'));
});
