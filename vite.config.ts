import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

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
  plugins: [react(), tailwindcss(), versionManifestPlugin(buildVersion)],
});
