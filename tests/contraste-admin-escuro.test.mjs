import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

function luminance([r, g, b]) {
  const f = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function contrast(fg, bg) {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}
const blend = (fg, alpha, bg) => fg.map((v, i) => Math.round(v * alpha + bg[i] * (1 - alpha)));

const CARD = hex('#1e293b'); // .dark .bg-white
const SLATE100 = hex('#334155'); // .dark .bg-slate-100

test('escuro: card "Em atenção" (vermelho) tem fundo e texto próprios legíveis', () => {
  assert.match(css, /\.dark \.bg-red-50 \{ background-color: rgba\(239, 68, 68, 0\.15\); \}/);
  assert.match(css, /\.dark \.text-red-700 \{ color: #fdb4b4; \}/);
  assert.match(css, /\.dark \.text-red-600 \{ color: #fca5a5; \}/);
  const tint = blend(hex('#ef4444'), 0.15, CARD);
  assert.ok(contrast(hex('#fdb4b4'), tint) >= 7);
  assert.ok(contrast(hex('#fca5a5'), tint) >= 6.5);
});

test('escuro: selos índigo e textos com opacidade não escapam das regras', () => {
  assert.match(css, /\.dark \.bg-indigo-100 \{ background-color: rgba\(99, 102, 241, 0\.22\); \}/);
  assert.match(css, /\.dark \.text-indigo-800,\s*\.dark \.text-indigo-700 \{ color: #c7d2fe; \}/);
  assert.match(css, /\.dark \.text-emerald-700\\\/80 \{ color: #a7f3d0; \}/);
  assert.match(css, /\.dark \.text-rose-500 \{ color: #fda4af; \}/);
  assert.ok(contrast(hex('#c7d2fe'), blend(hex('#6366f1'), 0.22, CARD)) >= 7);
  assert.ok(contrast(hex('#fda4af'), CARD) >= 7);
});

test('escuro: texto secundário com folga, legível até sobre fundo slate-100', () => {
  // Dono achou o tom anterior (#a8b8cc) apagado nos textos pequenos do
  // painel: secundário sobe um degrau, mirando bem acima do AA (4.5:1)
  assert.match(css, /\.dark \.text-slate-600 \{ color: #d7e1ee; \}/);
  assert.match(css, /\.dark \.text-slate-500 \{ color: #c2d2e4; \}/);
  assert.match(css, /\.dark \.text-slate-400 \{ color: #c2d2e4; \}/);
  assert.match(css, /\.dark \.placeholder-slate-400::placeholder \{ color: #c2d2e4; \}/);
  assert.match(css, /\.dark \.placeholder-slate-300::placeholder \{ color: #cbd5e1; \}/);
  assert.ok(contrast(hex('#c2d2e4'), SLATE100) >= 6.5);
  assert.ok(contrast(hex('#c2d2e4'), CARD) >= 9);
  assert.ok(contrast(hex('#d7e1ee'), CARD) >= 10);
  // hierarquia: secundário continua abaixo do título (#f1f5f9)
  assert.ok(luminance(hex('#c2d2e4')) < luminance(hex('#f1f5f9')));
});

test('escuro: descrições coloridas dos cards da contabilidade com folga', () => {
  // descrição sob "Recebido" (emerald-700/80, 10px) sobre o tint esmeralda
  const emeraldTint = blend(hex('#10b981'), 0.14, CARD);
  assert.ok(contrast(hex('#a7f3d0'), emeraldTint) >= 9);
  assert.match(css, /\.dark \.text-emerald-800,\s*\.dark \.text-emerald-700,\s*\.dark \.text-emerald-600 \{ color: #86efc4; \}/);
  assert.ok(contrast(hex('#86efc4'), emeraldTint) >= 8);
  // "A receber"/"Total em Fretes" (amber-700) e "Lucro Estimado" (blue-800)
  assert.match(css, /\.dark \.text-amber-700,\s*\.dark \.text-amber-600,\s*\.dark \.text-amber-500 \{ color: #fcd34d; \}/);
  assert.ok(contrast(hex('#fcd34d'), blend(hex('#f59e0b'), 0.14, CARD)) >= 7.5);
  assert.match(css, /\.dark \.text-blue-800 \{ color: #a8cdfd; \}/);
  assert.ok(contrast(hex('#a8cdfd'), blend(hex('#3b82f6'), 0.15, CARD)) >= 7);
  // "Descontos / Cupons" (rose-600) sobre o tint rosa
  assert.match(css, /\.dark \.text-rose-600 \{ color: #fda4af; \}/);
  assert.ok(contrast(hex('#fda4af'), blend(hex('#f43f5e'), 0.15, CARD)) >= 6.5);
});

test('escuro: botões coloridos com texto branco passam de 4.5:1', () => {
  assert.match(css, /\.dark \.bg-emerald-500,\s*\.dark \.bg-emerald-600 \{ background-color: #047857; \}/);
  assert.match(css, /\.dark \.bg-rose-500 \{ background-color: #e11d48; \}/);
  assert.match(css, /\.dark \.bg-red-500 \{ background-color: #dc2626; \}/);
  for (const bg of ['#047857', '#065f46', '#e11d48', '#be123c', '#dc2626']) {
    assert.ok(contrast(hex('#ffffff'), hex(bg)) >= 4.5, bg);
  }
});
