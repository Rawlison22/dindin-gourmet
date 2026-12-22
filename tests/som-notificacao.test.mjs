// Som de notificação personalizado do Luan (piano ~2,15s): asset no site,
// preferência sem som não toca, alertas do admin e da loja usam ele.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, existsSync, statSync } from 'node:fs';

import {
  NOTIFICATION_SOUND_URL,
  shouldPlayNotificationSound,
} from '../src/services/notificationSound.ts';
import { notificationSoundMp3 } from '../build/notification-sound-data.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('asset do som existe e é um MP3 de verdade', () => {
  assert.equal(NOTIFICATION_SOUND_URL, '/sounds/notificacao.mp3');
  const bytes = Buffer.from(notificationSoundMp3, 'base64');
  assert.ok(bytes.length > 10000, 'mp3 com tamanho plausível');
  // Cabeçalho ID3 ou frame MPEG (0xFF 0xFB/0xF3/0xF2).
  const isId3 = bytes.subarray(0, 3).toString('latin1') === 'ID3';
  const isFrame = bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
  assert.ok(isId3 || isFrame, 'assinatura de MP3');
  // Cópia pública local (o build gera a mesma a partir do base64).
  const pub = new URL('../public/sounds/notificacao.mp3', import.meta.url);
  if (existsSync(pub)) assert.equal(statSync(pub).size, bytes.length);
  // Plugin do Vite grava o MP3 no dist e serve no dev.
  const vite = read('vite.config.ts');
  assert.match(vite, /notification-sound-data\.ts/);
  assert.match(vite, /'sounds', 'notificacao\.mp3'/);
  assert.match(vite, /audio\/mpeg/);
});

test('preferência sem som não toca; com som toca', () => {
  assert.equal(shouldPlayNotificationSound(false), false);
  assert.equal(shouldPlayNotificationSound(true), true);
  const svc = read('src/services/notificationSound.ts');
  assert.match(svc, /if \(!shouldPlayNotificationSound\(enabled\)/);
});

test('pré-carrega e destrava na primeira interação', () => {
  const svc = read('src/services/notificationSound.ts');
  assert.match(svc, /audio\.preload = 'auto'/);
  assert.match(svc, /'pointerdown', 'touchend', 'keydown'/);
  assert.match(svc, /navigator\.vibrate\?\.\(\[200, 100, 200\]\)/);
  // App inicializa (loja e admin são o mesmo App).
  assert.match(read('src/App.tsx'), /initNotificationSound\(\)/);
});

test('alertas usam o som personalizado respeitando a preferência', () => {
  const admin = read('src/components/AdminPanel.tsx');
  // Pedido novo no admin: som do Luan + vibração, só se ligado no painel.
  assert.match(admin, /playNotificationSound\(soundEnabled, \{ vibrate: true \}\)/);
  assert.doesNotMatch(admin, /playNewOrderChime/);
  // Loja do cliente: preferência do menu dos três tracinhos.
  assert.match(read('src/App.tsx'), /playNotificationSound\(notifSound\)/);
  // Sem gambiarra de som em push com app fechado (som do sistema).
  assert.doesNotMatch(read('public/sw.js'), /notificacao\.mp3/);
});
