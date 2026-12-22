import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import {
  adminAppleTouchIcon,
  adminIcon192,
  adminIcon512,
} from './build/admin-icons-data.ts';
import {
  adminMaskable192,
  adminMaskable512,
  storeMaskable192,
  storeMaskable512,
} from './build/maskable-icons-data.ts';
import { notificationSoundMp3 } from './build/notification-sound-data.ts';

// Ícones do app do administrador: PNGs reais gravados no build a partir do
// base64 em build/admin-icons-data.ts (logo do Luan sobre fundo escuro com
// selo ADMIN — diferente do ícone da loja, que segue como está).
const ADMIN_ICONS: Record<string, string> = {
  'admin-icon-512.png': adminIcon512,
  'admin-icon-192.png': adminIcon192,
  'admin-apple-touch-icon.png': adminAppleTouchIcon,
  // Maskable (Android/Chrome): logo na zona segura, fundo cheio.
  'admin-icon-maskable-512.png': adminMaskable512,
  'admin-icon-maskable-192.png': adminMaskable192,
  'icon-maskable-512.png': storeMaskable512,
  'icon-maskable-192.png': storeMaskable192,
};

function adminIconsPlugin(): Plugin {
  return {
    name: 'admin-icons',
    configureServer(server) {
      for (const [file, base64] of Object.entries(ADMIN_ICONS)) {
        server.middlewares.use(`/${file}`, (_req, res) => {
          res.setHeader('Content-Type', 'image/png');
          res.end(Buffer.from(base64, 'base64'));
        });
      }
    },
    writeBundle(options) {
      const outDir = options.dir ? path.resolve(options.dir) : path.resolve('dist');
      for (const [file, base64] of Object.entries(ADMIN_ICONS)) {
        fs.writeFileSync(path.join(outDir, file), Buffer.from(base64, 'base64'));
      }
    },
  };
}

// Som de notificação personalizado do Luan: MP3 real gravado no build a
// partir do base64 em build/notification-sound-data.ts (o envio ao GitHub
// só aceita texto). Servido em /sounds/notificacao.mp3.
function notificationSoundPlugin(): Plugin {
  return {
    name: 'notification-sound',
    configureServer(server) {
      server.middlewares.use('/sounds/notificacao.mp3', (_req, res) => {
        res.setHeader('Content-Type', 'audio/mpeg');
        res.end(Buffer.from(notificationSoundMp3, 'base64'));
      });
    },
    writeBundle(options) {
      const outDir = options.dir ? path.resolve(options.dir) : path.resolve('dist');
      fs.mkdirSync(path.join(outDir, 'sounds'), { recursive: true });
      fs.writeFileSync(
        path.join(outDir, 'sounds', 'notificacao.mp3'),
        Buffer.from(notificationSoundMp3, 'base64')
      );
    },
  };
}

const buildVersion = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

function versionManifestPlugin(version: string): Plugin {
  return {
    name: 'version-manifest',
    configureServer(server) {
      server.middlewares.use('/version.json', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ version }));
      });
    },
    writeBundle(options) {
      const outDir = options.dir ? path.resolve(options.dir) : path.resolve('dist');
      fs.writeFileSync(
        path.join(outDir, 'version.json'),
        JSON.stringify({ version }),
        'utf8'
      );
    },
  };
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(buildVersion),
  },
  plugins: [
    react(),
    tailwindcss(),
    versionManifestPlugin(buildVersion),
    adminIconsPlugin(),
    notificationSoundPlugin(),
  ],
  build: {
    rollupOptions: {
      // Dois HTMLs no mesmo domínio: a loja (index.html, manifest da loja)
      // e a administração (admin.html, manifest próprio com start_url
      // /admin) — assim cada um instala como app separado na tela inicial.
      input: {
        main: path.resolve(rootDir, 'index.html'),
        admin: path.resolve(rootDir, 'admin.html'),
      },
    },
  },
});
