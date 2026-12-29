// Gesto de arrastar entre as abas do cliente (pedido do Luan em
// 2026-12-22): direita→esquerda avança (Início → Carrinho → Pedidos),
// esquerda→direita volta; página acompanha o dedo, completa ou volta
// conforme distância/velocidade; só nas páginas principais das abas.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import {
  CLIENT_TAB_ORDER,
  SWIPE_PAGE_GAP_PX,
  neighborSide,
  neighborTab,
  neighborTranslateX,
  resistedOffset,
  swipeCompleteOffset,
  swipeDecision,
} from '../src/services/tabSwipe.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('ordem das abas é a da barra inferior: Início, Carrinho, Pedidos', () => {
  assert.deepEqual(CLIENT_TAB_ORDER, ['shop', 'cart', 'orders']);
  // Arrastar para a esquerda (dx<0) avança; para a direita (dx>0) volta.
  assert.equal(neighborTab('shop', -50), 'cart');
  assert.equal(neighborTab('cart', -50), 'orders');
  assert.equal(neighborTab('orders', 50), 'cart');
  assert.equal(neighborTab('cart', 50), 'shop');
  // Nas pontas não avança além.
  assert.equal(neighborTab('shop', 50), null);
  assert.equal(neighborTab('orders', -50), null);
  assert.equal(neighborTab('cart', 0), null);
});

test('página acompanha o dedo; nas pontas oferece resistência', () => {
  assert.equal(resistedOffset('shop', -80), -80);
  assert.equal(resistedOffset('cart', 80), 80);
  const resisted = resistedOffset('shop', 80);
  assert.ok(resisted > 0 && resisted < 80);
  assert.equal(resistedOffset('orders', -400), -90);
});

test('soltar completa por distância ou velocidade; curto e devagar volta', () => {
  const width = 390;
  assert.equal(swipeDecision('shop', -100, -0.1, width), 'cart');
  assert.equal(swipeDecision('cart', 100, 0.1, width), 'shop');
  assert.equal(swipeDecision('orders', 100, 0.1, width), 'cart');
  // Arrasto curto mas rápido completa.
  assert.equal(swipeDecision('shop', -40, -0.6, width), 'cart');
  // Curto e devagar: volta para a aba atual.
  assert.equal(swipeDecision('shop', -40, -0.1, width), null);
  assert.equal(swipeDecision('cart', 30, 0.05, width), null);
  // Velocidade contra a direção do arrasto não completa.
  assert.equal(swipeDecision('shop', -40, 0.6, width), null);
  // Nas pontas nunca troca, nem com força.
  assert.equal(swipeDecision('shop', 200, 1, width), null);
  assert.equal(swipeDecision('orders', -200, -1, width), null);
});

test('gesto só nas páginas principais: trava com drawer, detalhe e modal', () => {
  const app = read('src/App.tsx');
  assert.match(app, /const swipeBlocked =/);
  assert.match(app, /drawerOpen \|\|/);
  assert.match(app, /!!selectedProductId \|\|/);
  assert.match(app, /isFeedbackOpen \|\|/);
  assert.match(app, /isReviewsOpen \|\|/);
  assert.match(app, /showIosInstallHelp/);
  assert.match(app, /adminEntry \|\|/);
  // Não briga com formulário, carrossel horizontal nem borda do iOS.
  assert.match(app, /input, textarea, select/);
  assert.match(app, /scrollWidth > node\.clientWidth/);
  assert.match(app, /SWIPE_EDGE_PX/);
  // Rolagem vertical ganha do gesto; horizontal acompanha o dedo.
  assert.match(app, /Math\.abs\(dx\) > Math\.abs\(dy\) \* 1\.2/);
  assert.match(app, /setSwipeOffset\(resistedOffset\(swipe\.tab, dx\)\)/);
  assert.match(app, /touchAction: 'pan-y'/);
  // Só toque: nenhum handler de mouse, clique do desktop intacto.
  assert.doesNotMatch(app, /onMouseDown.*swipe|swipe.*onMouseDown/);
});

test('vizinha nasce ao lado da atual e acompanha o dedo (sem tela branca)', () => {
  // Arrastando para a esquerda no Início: Carrinho entra pela direita,
  // encostado na página atual (100% + respiro) e seguindo o offset.
  assert.equal(neighborSide('shop', 'cart'), 1);
  assert.equal(
    neighborTranslateX('shop', 'cart', -80),
    `translateX(calc(100% + ${SWIPE_PAGE_GAP_PX - 80}px))`
  );
  // Arrastando para a direita no Carrinho: Início entra pela esquerda.
  assert.equal(neighborSide('cart', 'shop'), -1);
  assert.equal(
    neighborTranslateX('cart', 'shop', 80),
    `translateX(calc(-100% + ${-SWIPE_PAGE_GAP_PX + 80}px))`
  );
  // Sem vizinha (pontas) ou aba não vizinha: nada renderiza ao lado.
  assert.equal(neighborTranslateX('shop', null, 80), undefined);
  assert.equal(neighborSide('shop', 'orders'), null);
  // Completar: atual sai a largura inteira + respiro, vizinha ocupa o lugar.
  assert.equal(swipeCompleteOffset('shop', 'cart', 390), -(390 + SWIPE_PAGE_GAP_PX));
  assert.equal(swipeCompleteOffset('orders', 'cart', 390), 390 + SWIPE_PAGE_GAP_PX);
  assert.equal(swipeCompleteOffset('shop', null, 390), 0);
});

test('App renderiza a vizinha durante o arrasto e completa sem salto', () => {
  const app = read('src/App.tsx');
  // As três páginas principais renderizam também como vizinha do slide.
  assert.match(app, /activeTab === 'shop' \|\| swipeNeighbor === 'shop'/);
  assert.match(app, /activeTab === 'cart' \|\| swipeNeighbor === 'cart'/);
  assert.match(app, /activeTab === 'orders' \|\| swipeNeighbor === 'orders'/);
  // Vizinha posicionada ao lado, sem receber toque, recortada na trilha.
  assert.match(app, /neighborTranslateX\(activeTab as ClientTab, tab, swipeOffset\)/);
  assert.match(app, /pointerEvents: 'none'/);
  assert.match(app, /overflow-x-clip/);
  // Completar usa a largura da página; voltar limpa a vizinha no fim.
  assert.match(app, /swipeCompleteOffset\(swipe\.tab, target, pageWidth\)/);
  assert.match(app, /setSwipeNeighbor\(neighborTab\(swipe\.tab, dx\)\)|const neighbor = neighborTab\(swipe\.tab, dx\)/);
  // Quem desliza são as páginas, não mais o <main> sobre o fundo branco.
  assert.doesNotMatch(app, /transform: swipeOffset \? `translateX/);
});

test('toque rápido durante a animação não reverte a aba nem clica na página anterior', () => {
  const app = read('src/App.tsx');
  // O destino da animação fica guardado e é assentado se um toque
  // chegar no meio dela — nunca cancelado de volta para a aba anterior.
  assert.match(app, /swipePendingRef = useRef<\{ target: ClientTab \| null \} \| null>\(null\)/);
  assert.match(app, /swipePendingRef\.current = \{ target \}/);
  assert.match(app, /const pendingTarget = swipePendingRef\.current\?\.target \?\? null/);
  assert.match(app, /if \(pendingTarget\) \{\s+swipeCompletedRef\.current = true;\s+setActiveTab\(pendingTarget\);/);
  // O clique do toque rápido é suprimido no documento inteiro
  // (página saindo, barra inferior e cabeçalho), não só no <main>.
  assert.match(app, /suppressClickUntilRef\.current = Date\.now\(\) \+ 450/);
  assert.match(app, /el\.addEventListener\('click', onClickCapture, \{ capture: true \}\)/);
  assert.match(app, /el\.removeEventListener\('click', onClickCapture, \{ capture: true \}\)/);
  // Durante a animação, a página atual/saindo não recebe toque.
  assert.match(app, /pointerEvents: swipeAnimating \? 'none' : undefined/);
  // Os timeouts de conclusão e de retorno limpam o destino pendente.
  assert.equal((app.match(/swipePendingRef\.current = null/g) || []).length, 3);
});

// Deslize entre as abas do admin (pedido do Luan em 2026-12-29): mesmo
// gesto da vitrine, ordem Painel → Pedidos → Produtos → Cupons →
// Contabilidade → Moderação → Estoque de produção, ida e volta.
import {
  ADMIN_TAB_ORDER,
  neighborInOrder,
  neighborTranslateXInOrder,
  resistedOffsetInOrder,
  swipeCompleteOffsetInOrder,
  swipeDecisionInOrder,
} from '../src/services/tabSwipe.ts';

test('admin: ordem das abas e vizinhas ida e volta', () => {
  assert.deepEqual(ADMIN_TAB_ORDER, [
    'panel',
    'orders',
    'products',
    'coupons',
    'accounting',
    'moderation',
    'production',
  ]);
  // Arrastar para a esquerda avança na ordem; para a direita volta.
  assert.equal(neighborInOrder(ADMIN_TAB_ORDER, 'panel', -50), 'orders');
  assert.equal(neighborInOrder(ADMIN_TAB_ORDER, 'orders', -50), 'products');
  assert.equal(neighborInOrder(ADMIN_TAB_ORDER, 'products', 50), 'orders');
  assert.equal(neighborInOrder(ADMIN_TAB_ORDER, 'production', 50), 'moderation');
  // Pontas não passam além.
  assert.equal(neighborInOrder(ADMIN_TAB_ORDER, 'panel', 50), null);
  assert.equal(neighborInOrder(ADMIN_TAB_ORDER, 'production', -50), null);
  // Resistência nas pontas, dedo acompanhado no meio.
  assert.equal(resistedOffsetInOrder(ADMIN_TAB_ORDER, 'orders', -80), -80);
  assert.equal(resistedOffsetInOrder(ADMIN_TAB_ORDER, 'production', -400), -90);
  // Soltar completa por distância/velocidade; curto e devagar volta.
  assert.equal(swipeDecisionInOrder(ADMIN_TAB_ORDER, 'panel', -100, -0.1, 390), 'orders');
  assert.equal(swipeDecisionInOrder(ADMIN_TAB_ORDER, 'orders', 100, 0.1, 390), 'panel');
  assert.equal(swipeDecisionInOrder(ADMIN_TAB_ORDER, 'orders', -40, -0.1, 390), null);
  assert.equal(swipeDecisionInOrder(ADMIN_TAB_ORDER, 'production', -200, -1, 390), null);
  // Vizinha ao lado acompanhando o dedo, sem tela branca.
  assert.equal(
    neighborTranslateXInOrder(ADMIN_TAB_ORDER, 'orders', 'products', -80),
    `translateX(calc(100% + ${SWIPE_PAGE_GAP_PX - 80}px))`
  );
  assert.equal(
    swipeCompleteOffsetInOrder(ADMIN_TAB_ORDER, 'orders', 'panel', 390),
    390 + SWIPE_PAGE_GAP_PX
  );
});

test('admin: gesto desligado com modal e sem brigar com rolagem/campos', () => {
  const panel = read('src/components/AdminPanel.tsx');
  // Trava com confirmação e card de produto abertos, e qualquer modal.
  assert.match(panel, /const adminSwipeBlocked = !!confirmDialog \|\| !!productDraft/);
  assert.match(panel, /document\.querySelector\('\[role="dialog"\], \.safe-modal-overlay'\)/);
  // Não começa em campo, fileira de abas nem rolagem horizontal própria.
  assert.match(panel, /\[role="tablist"\]/);
  assert.match(panel, /scrollWidth > node\.clientWidth/);
  assert.match(panel, /touchAction: 'pan-y'/);
  assert.match(panel, /Math\.abs\(dx\) > Math\.abs\(dy\) \* 1\.2/);
  // Todas as sete seções renderizam também como vizinha do slide.
  for (const tab of ADMIN_TAB_ORDER) {
    assert.match(
      panel,
      new RegExp(`adminSection === '${tab}' \\|\\| adminSwipeNeighbor === '${tab}'`)
    );
  }
  // Vizinha inerte e sem toque; toque rápido assenta no destino e o
  // clique dele é suprimido no documento inteiro.
  assert.match(panel, /inert: tab === adminSwipeNeighbor/);
  assert.match(panel, /adminSuppressClickUntilRef\.current = Date\.now\(\) \+ 450/);
  assert.match(panel, /el\.addEventListener\('click', onClickCapture, \{ capture: true \}\)/);
  assert.match(panel, /if \(pendingTarget\) \{\s+setAdminSection\(pendingTarget\);/);
  // Aba selecionada entra na vista da fileira sem rolar a página.
  assert.match(panel, /data-admin-tab=/);
  assert.match(panel, /list\.scrollTo\(/);
});
