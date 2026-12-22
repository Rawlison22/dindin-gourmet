// Loja fechada (pedido do Luan em 2026-12-22): popup sobrepondo tudo na
// loja do cliente, app desfocado atrás, sem nada para confirmar e sem
// como fechar — só reabrindo. No admin nunca (é lá que ele reabre).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import {
  normalizeStoreSettings,
  storeClosedOverlayVisible,
} from '../src/normalize.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const app = read('src/App.tsx');

test('fechada mostra o overlay no cliente; aberta não mostra', () => {
  assert.equal(storeClosedOverlayVisible({ open: false }, false), true);
  assert.equal(storeClosedOverlayVisible({ open: true }, false), false);
});

test('admin nunca vê o overlay, mesmo com a loja fechada', () => {
  assert.equal(storeClosedOverlayVisible({ open: false }, true), false);
  assert.equal(storeClosedOverlayVisible({ open: true }, true), false);
});

test('settings ausente/malformado = aberta, sem overlay (como sempre)', () => {
  for (const raw of [null, undefined, {}, { open: 'sim' }, { closedMessage: 'x' }]) {
    assert.equal(storeClosedOverlayVisible(normalizeStoreSettings(raw), false), false);
  }
  // Reabrir (open volta a true) some sozinho: mesma função, novo estado.
  assert.equal(
    storeClosedOverlayVisible(normalizeStoreSettings({ open: false }), false),
    true
  );
  assert.equal(
    storeClosedOverlayVisible(normalizeStoreSettings({ open: true }), false),
    false
  );
});

test('overlay bloqueia tudo: tela cheia, blur, z acima dos modais, sem botão', () => {
  const start = app.indexOf('data-testid="loja-fechada-overlay"');
  assert.ok(start > 0, 'overlay presente no App');
  const block = app.slice(app.lastIndexOf('{storeClosedOverlay && (', start), start + 1800);
  // Renderizado só pelo estado (some ao reabrir, sem recarregar).
  assert.match(block, /\{storeClosedOverlay && \(/);
  // Tela cheia sobre tudo, fundo escurecido + blur (fallback é o escurecido).
  assert.match(block, /fixed inset-0 z-\[90\]/);
  assert.match(block, /bg-slate-950\/60 backdrop-blur-md/);
  // Acessibilidade: alertdialog modal rotulado, foco preso no aviso.
  assert.match(block, /role="alertdialog"/);
  assert.match(block, /aria-modal="true"/);
  assert.match(block, /aria-labelledby="loja-fechada-titulo"/);
  assert.match(block, /tabIndex=\{-1\}/);
  // Mesmo padrão amarelo do print: card marrom/âmbar, alerta, textos.
  assert.match(block, /border-amber-500\/70 bg-\[#2a1e05\]/);
  assert.match(block, /AlertTriangle/);
  assert.match(block, /Loja temporariamente fechada/);
  assert.match(block, /closedMessage/);
  // Sem nada para confirmar: nenhum botão nem fechamento no overlay.
  assert.doesNotMatch(block, /<button/);
  assert.doesNotMatch(block, /onClose|setStoreClosed|Fechar|Confirmar|Entendi/);
});

test('não fecha por toque, Esc ou gesto; rolagem do fundo travada', () => {
  // Toque/clique capturado e anulado; gesto entre abas desligado fechada.
  assert.match(app, /storeClosedOverlay \|\|\s*\n\s*drawerOpen/);
  assert.match(app, /onTouchMoveCapture=\{\(e\) => e\.preventDefault\(\)\}/);
  // Esc/Tab não fecham: foco volta para o aviso; body sem rolagem.
  assert.match(app, /e\.key === 'Tab' \|\| e\.key === 'Escape'/);
  assert.match(app, /document\.body\.style\.overflow = 'hidden'/);
  // Reatividade: settings em tempo real (onSnapshot), sem recarregar.
  assert.match(app, /subscribeStoreSettings\(/);
});

test('servidor continua recusando pedido com a loja fechada', () => {
  const stock = read('api/_stock.js');
  assert.match(stock, /open === false/);
  assert.match(stock, /store_closed/);
});
