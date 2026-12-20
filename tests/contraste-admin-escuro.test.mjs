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
  assert.match(css, /\.dark \.text-red-700 \{ color: #fca5a5; \}/);
  assert.match(css, /\.dark \.text-red-600 \{ color: #f87171; \}/);
  const tint = blend(hex('#ef4444'), 0.15, CARD);
  assert.ok(contrast(hex('#fca5a5'), tint) >= 4.5);
  assert.ok(contrast(hex('#f87171'), tint) >= 4.5);
});

test('escuro: selos índigo e textos com opacidade não escapam das regras', () => {
  assert.match(css, /\.dark \.bg-indigo-100 \{ background-color: rgba\(99, 102, 241, 0\.22\); \}/);
  assert.match(css, /\.dark \.text-indigo-800,\s*\.dark \.text-indigo-700 \{ color: #a5b4fc; \}/);
  assert.match(css, /\.dark \.text-emerald-700\\\/80 \{ color: #6ee7b7; \}/);
  assert.match(css, /\.dark \.text-rose-500 \{ color: #fb7185; \}/);
  assert.ok(contrast(hex('#a5b4fc'), blend(hex('#6366f1'), 0.22, CARD)) >= 4.5);
  assert.ok(contrast(hex('#fb7185'), CARD) >= 4.5);
});

test('escuro: texto secundário legível até sobre fundo slate-100', () => {
  assert.match(css, /\.dark \.text-slate-500 \{ color: #a8b8cc; \}/);
  assert.match(css, /\.dark \.text-slate-400 \{ color: #a8b8cc; \}/);
  assert.ok(contrast(hex('#a8b8cc'), SLATE100) >= 4.5);
  assert.ok(contrast(hex('#a8b8cc'), CARD) >= 4.5);
});

test('escuro: botões coloridos com texto branco passam de 4.5:1', () => {
  assert.match(css, /\.dark \.bg-emerald-500,\s*\.dark \.bg-emerald-600 \{ background-color: #047857; \}/);
  assert.match(css, /\.dark \.bg-rose-500 \{ background-color: #e11d48; \}/);
  assert.match(css, /\.dark \.bg-red-500 \{ background-color: #dc2626; \}/);
  for (const bg of ['#047857', '#065f46', '#e11d48', '#be123c', '#dc2626']) {
    assert.ok(contrast(hex('#ffffff'), hex(bg)) >= 4.5, bg);
  }
});
