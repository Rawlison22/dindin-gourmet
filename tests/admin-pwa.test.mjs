// Dois apps instaláveis no mesmo domínio (pedido do Luan em 2026-12-22:
// ele não conseguia adicionar o /admin à tela inicial do iPhone como app
// separado, porque o manifest único tinha start_url "/" e o atalho abria
// a loja). Loja e administração têm HTML, manifest e título próprios.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const readJson = (path) => JSON.parse(read(path));

test('manifest da loja continua sendo o da loja (start_url /)', () => {
  const manifest = readJson('public/manifest.webmanifest');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.match(manifest.name, /Dindins Gourmet/);
  assert.ok(manifest.icons.length >= 2);
});

test('manifest do admin é próprio: start_url e scope /admin, nome diferenciado', () => {
  const manifest = readJson('public/admin-manifest.webmanifest');
  assert.equal(manifest.id, '/admin');
  assert.equal(manifest.start_url, '/admin');
  assert.equal(manifest.scope, '/admin');
  assert.equal(manifest.short_name, 'Admin Dindins');
  assert.match(manifest.name, /Admin/);
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.length >= 2);
  // Diferente do manifest da loja em identidade e destino.
  const loja = readJson('public/manifest.webmanifest');
  assert.notEqual(manifest.start_url, loja.start_url);
  assert.notEqual(manifest.short_name, loja.short_name);
});

test('/admin serve HTML próprio com manifest e título do admin (sem troca via JS)', () => {
  const adminHtml = read('admin.html');
  assert.match(adminHtml, /<link rel="manifest" href="\/admin-manifest\.webmanifest" \/>/);
  assert.doesNotMatch(adminHtml, /href="\/manifest\.webmanifest"/);
  assert.match(adminHtml, /name="apple-mobile-web-app-title" content="Admin Dindins"/);
  assert.match(adminHtml, /<title>Administração \| Dindins Gourmet<\/title>/);
  assert.match(adminHtml, /name="apple-mobile-web-app-capable" content="yes"/);
  // Mesmo app React por baixo (login/painel/produção de sempre).
  assert.match(adminHtml, /src="\/src\/main\.tsx"/);

  const lojaHtml = read('index.html');
  assert.match(lojaHtml, /<link rel="manifest" href="\/manifest\.webmanifest" \/>/);
  assert.doesNotMatch(lojaHtml, /admin-manifest/);
  assert.match(lojaHtml, /name="apple-mobile-web-app-title" content="Dindins Gourmet/);
});

test('build gera os dois HTMLs e o rewrite /admin aponta para o do admin', () => {
  const vite = read('vite.config.ts');
  assert.match(vite, /main: path\.resolve\(rootDir, 'index\.html'\)/);
  assert.match(vite, /admin: path\.resolve\(rootDir, 'admin\.html'\)/);
  const vercel = readJson('vercel.json');
  assert.ok(
    vercel.rewrites.some((r) => r.source === '/admin' && r.destination === '/admin.html'),
    'rewrite /admin -> /admin.html',
  );
  // Link antigo de produção continua caindo na entrada do admin via main.
  assert.ok(
    vercel.rewrites.some((r) => r.source === '/producao' && r.destination === '/index.html'),
    'rewrite /producao preservado',
  );
});

test('ícone do admin é diferente do da loja (logo com selo ADMIN)', () => {
  const manifest = readJson('public/admin-manifest.webmanifest');
  assert.deepEqual(
    manifest.icons.filter((i) => i.purpose === 'any').map((i) => i.src),
    ['/admin-icon-192.png', '/admin-icon-512.png'],
  );
  const adminHtml = read('admin.html');
  assert.match(adminHtml, /rel="apple-touch-icon" sizes="180x180" href="\/admin-apple-touch-icon\.png"/);
  // Loja continua com os ícones dela, intocados.
  const loja = readJson('public/manifest.webmanifest');
  assert.deepEqual(
    loja.icons.filter((i) => i.purpose === 'any').map((i) => i.src),
    ['/icon-192.png', '/icon-512.png'],
  );
  assert.match(read('index.html'), /href="\/apple-touch-icon\.png"/);
  // PNGs do admin são gravados no build a partir do base64 versionado.
  const vite = read('vite.config.ts');
  assert.match(vite, /adminIconsPlugin/);
  assert.match(vite, /admin-icon-512\.png/);
  const data = read('build/admin-icons-data.ts');
  for (const name of ['adminIcon512', 'adminIcon192', 'adminAppleTouchIcon']) {
    assert.match(data, new RegExp(`export const ${name}`));
  }
});

test('drawer de configurações legível no tema escuro', () => {
  const css = read('src/index.css');
  // Selecionado verde (Receber/Com som): texto e borda claros no escuro.
  assert.match(css, /\.dark \.text-emerald-900,/);
  assert.match(css, /\.dark \.border-emerald-300 \{ border-color: rgba\(16, 185, 129, 0\.45\); \}/);
  // Botão "Escuro" selecionado em indigo, sem sumir no fundo do drawer.
  const app = read('src/App.tsx');
  assert.match(app, /bg-indigo-600 border-indigo-500 text-white dark:bg-indigo-500\/25/);
  assert.doesNotMatch(app, /bg-slate-800 border-slate-600 text-white/);
});

test('clique em notificação reutiliza a janela da mesma área (admin × loja)', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /targetIsAdmin/);
  assert.match(sw, /clientIsAdmin === targetIsAdmin/);
  assert.match(sw, /for \(const client of sameArea\)/);
  // Sem janela da mesma área, abre nova na rota do destino.
  assert.match(sw, /openWindow\(fullUrl\)/);
});

test('instalável no Android/PC: critérios do Chrome nos dois manifests', () => {
  for (const [path, id] of [['public/manifest.webmanifest', '/'], ['public/admin-manifest.webmanifest', '/admin']]) {
    const m = readJson(path);
    assert.equal(m.id, id, path);
    assert.ok(m.name && m.short_name && m.short_name.length <= 13, path);
    assert.ok(m.start_url.startsWith(m.scope), path);
    assert.ok(['standalone', 'fullscreen', 'minimal-ui'].includes(m.display), path);
    assert.equal(m.prefer_related_applications, false, path);
    for (const purpose of ['any', 'maskable']) {
      const sizes = m.icons.filter((i) => i.purpose === purpose).map((i) => i.sizes);
      assert.ok(sizes.includes('192x192') && sizes.includes('512x512'), `${path} ${purpose}`);
    }
  }
  // Ícones maskable gravados no build a partir do base64 versionado.
  const vite = read('vite.config.ts');
  for (const f of ['icon-maskable-512.png', 'admin-icon-maskable-512.png']) assert.match(vite, new RegExp(f.replace('.', '\\.')));
  const data = read('build/maskable-icons-data.ts');
  for (const name of ['storeMaskable512', 'adminMaskable512']) assert.match(data, new RegExp(`export const ${name}`));
});

test('service worker com fetch handler e botão Instalar app nos dois lados', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /addEventListener\('fetch'/);
  // Fetch handler só para GET da própria origem (instalabilidade), sem
  // interceptar mídia/Range/outra origem — isso quebrava os vídeos da
  // vitrine no Safari/iOS (ver tests/video-sw.test.mjs).
  assert.match(sw, /event\.respondWith\(fetch\(request\)\)/);
  assert.match(sw, /request\.headers\.has\('range'\)/);
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  const app = read('src/App.tsx');
  // Loja: botão dentro do menu dos três tracinhos; some já instalado.
  assert.match(app, /aria-label="Instalar aplicativo"/);
  assert.match(app, /const showInstallButton = !isStandalone/);
  // Admin: instalar fica no cabeçalho (mesmo botão showInstallButton),
  // não ao lado da fila de abas.
  assert.match(app, /adminEntry && \([\s\S]*?Ver a vitrine/);
  const panel = read('src/components/AdminPanel.tsx');
  assert.doesNotMatch(panel, /Instalar app/);
});
