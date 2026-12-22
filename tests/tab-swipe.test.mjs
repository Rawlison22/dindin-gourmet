// Gesto de arrastar entre as abas do cliente (pedido do Luan em
// 2026-12-22): direita→esquerda avança (Início → Carrinho → Pedidos),
// esquerda→direita volta; página acompanha o dedo, completa ou volta
// conforme distância/velocidade; só nas páginas principais das abas.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import {
  CLIENT_TAB_ORDER,
  neighborTab,
  resistedOffset,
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
