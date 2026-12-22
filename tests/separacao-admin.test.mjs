// Separação cliente × administrador (pedido do Luan em 2026-12-21):
// loja do cliente sem nenhum rastro de admin; entrada /admin com login de
// sempre e tudo junto (painel completo + estoque de produção como seção);
// notificações do admin apontam para /admin mantendo o destino ao assunto;
// links antigos (?tab=admin, #admin, /producao) redirecionam sem quebrar.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { adminModerationPushUrl, adminOrderPushUrl } from '../api/_push.js';
import { parseAdminNotificationTarget } from '../src/services/notificationTarget.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('entrada /admin separada; cliente não carrega painel/produção no início', () => {
  const main = read('src/main.tsx');
  // Admin só na rota /admin; loja é a entrada padrão.
  assert.match(main, /pathname === '\/admin'/);
  assert.match(main, /adminEntry=\{adminEntry\}/);
  // App entra lazy: painel e produção são chunks próprios dentro dele,
  // carregados só quando a seção do admin abre.
  assert.match(main, /lazy\(\(\) => import\('\.\/App\.tsx'\)/);
  const app = read('src/App.tsx');
  assert.match(app, /const AdminPanel = lazy/);
  assert.match(app, /const ProductionPage = lazy/);
  const vercel = JSON.parse(read('vercel.json'));
  assert.ok(vercel.rewrites.some((r) => r.source === '/admin' && r.destination === '/admin.html'));
});

test('loja do cliente sem botão, aba ou login de administrador', () => {
  const app = read('src/App.tsx');
  assert.doesNotMatch(app, /Área do Administrador/);
  assert.doesNotMatch(app, /Acesso Administrativo/);
  assert.doesNotMatch(app, /setActiveTab\('admin'\)/);
  // Login e painel só renderizam na entrada do admin.
  assert.match(app, /adminEntry && !adminUnlocked/);
  assert.match(app, /adminEntry && adminUnlocked/);
  // Barra inferior da loja só no cliente.
  assert.match(app, /\{!adminEntry && \(/);
});

test('admin junta painel completo e produção como seção, login de sempre', () => {
  const app = read('src/App.tsx');
  // Abas em um nível só no topo do painel (2026-12-22), produção inclusa.
  assert.doesNotMatch(app, /Painel da loja/);
  assert.match(app, /<ProductionPage embedded \/>/);
  assert.match(app, /productionContent=\{/);
  const panel = read('src/components/AdminPanel.tsx');
  assert.match(panel, /Estoque de produção/);
  assert.doesNotMatch(panel, /Abrir estoque de produção/);
  // Mesmo login: e-mail/senha do admin via Firebase Auth, sem mudar fluxo.
  assert.match(app, /signInWithEmailAndPassword\(auth, adminEmail\.trim\(\), adminPassword\)/);
  assert.match(app, /Acesso do Administrador/);
  // Seção inicial pode vir da URL (/admin?secao=producao).
  assert.match(app, /get\('secao'\) === 'producao'/);
});

test('links antigos redirecionam para /admin preservando o destino', () => {
  const main = read('src/main.tsx');
  assert.match(main, /params\.get\('tab'\) === 'admin'/);
  assert.match(main, /window\.location\.hash === '#admin'/);
  assert.match(main, /pathname === '\/producao'/);
  for (const key of ['adminOrder', 'adminSection', 'adminItem']) {
    assert.match(main, new RegExp(`'${key}'`));
  }
  assert.match(main, /window\.location\.replace\(`\/admin/);
});

test('notificações do admin apontam para /admin, direto ao assunto', () => {
  assert.equal(adminOrderPushUrl('PED-ABC123'), '/admin?adminOrder=PED-ABC123');
  assert.equal(adminOrderPushUrl(''), '/admin');
  assert.equal(adminModerationPushUrl('reviews', 'rev1'), '/admin?adminSection=reviews&adminItem=rev1');
  assert.equal(adminModerationPushUrl('feedbacks', ''), '/admin?adminSection=feedbacks');
  // O app interpreta o destino novo e o antigo (?tab=admin) do mesmo jeito.
  assert.deepEqual(parseAdminNotificationTarget('?adminOrder=PED-ABC123'), { orderId: 'PED-ABC123' });
  assert.deepEqual(parseAdminNotificationTarget('?tab=admin&adminOrder=PED-ABC123'), { orderId: 'PED-ABC123' });
  // Nenhuma URL de admin sobra apontando para a loja do cliente.
  for (const file of ['api/_push.js', 'api/_lib.js']) {
    assert.doesNotMatch(read(file), /tab=admin/, file);
  }
});

// ---------- Menu hambúrguer + drawer de configurações do cliente ----------
import { notificationPrefState } from '../src/services/customerPrefs.ts';

test('drawer: três tracinhos no lugar de tema/WhatsApp, desliza da direita', () => {
  const app = read('src/App.tsx');
  assert.match(app, /aria-label="Abrir configurações"/);
  assert.match(app, /<Menu className="w-4 h-4" \/>/);
  // WhatsApp e tema saíram do cabeçalho do cliente (ficam dentro do drawer).
  assert.doesNotMatch(app, /WhatsApp da loja/);
  assert.match(app, /role="dialog"/);
  assert.match(app, /aria-label="Configurações"/);
  assert.match(app, /translate-x-full/);
  assert.match(app, /transition-transform duration-300/);
  assert.match(app, /e\.key === 'Escape'/);
  // WhatsApp em bolinha no final da aba lateral.
  assert.match(app, /mt-auto[\s\S]{0,400}Falar com a loja no WhatsApp/);
  assert.match(app, /rounded-full bg-emerald-500/);
});

test('preferências: tema, som e notificações salvos e aplicados', () => {
  const app = read('src/App.tsx');
  assert.match(app, /readBoolPref\(NOTIF_SOUND_KEY, true\)/);
  assert.match(app, /writeBoolPref\(NOTIF_ENABLED_KEY, false\)/);
  assert.match(app, /playNotificationSound\(notifSound\)/);
  assert.match(app, /disablePushForGuest\(\)/);
  const prefs = read('src/services/customerPrefs.ts');
  assert.match(prefs, /dindin_notif_sound/);
  assert.match(prefs, /dindin_notif_enabled/);
  // Desligar remove a assinatura no servidor (só a própria, sessão verificada).
  const pushApi = read('api/push.js');
  assert.match(pushApi, /action === 'unsubscribe'/);
  // Sync silencioso não recria assinatura de quem desligou.
  const pushService = read('src/services/pushService.ts');
  assert.match(pushService, /dindin_notif_enabled'\) === 'off'/);
});

test('estado das notificações nunca finge que ligou', () => {
  assert.equal(notificationPrefState('granted', true), 'on');
  assert.equal(notificationPrefState('granted', false), 'off');
  assert.equal(notificationPrefState('denied', true), 'blocked');
  assert.equal(notificationPrefState('denied', false), 'blocked');
  assert.equal(notificationPrefState('default', true), 'ask');
  assert.equal(notificationPrefState('default', false), 'off');
  assert.equal(notificationPrefState('unsupported', true), 'unsupported');
  const app = read('src/App.tsx');
  assert.match(app, /bloqueadas nas configurações do navegador/);
});
