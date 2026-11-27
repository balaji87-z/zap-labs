import { createReadStream, cpSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Blockly's sprites, cursors and sounds — the Code view loads them from
// /app/blockly-media/ (CodeStage's `media` option). They ship inside the
// blockly package, so the build copies them from there instead of relying on
// a public/ directory the repo does not track; the dev server serves the same
// files from the same place.
function blocklyMedia(): Plugin {
  const from = fileURLToPath(new URL('./node_modules/blockly/media', import.meta.url));
  const types: Record<string, string> = {
    '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.cur': 'image/x-icon',
    '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  };
  let outDir = 'dist';
  return {
    name: 'zs-blockly-media',
    configResolved(config) { outDir = path.resolve(config.root, config.build.outDir); },
    configureServer(server) {
      server.middlewares.use('/app/blockly-media', (req, res, next) => {
        const file = path.join(from, decodeURIComponent((req.url || '').split('?')[0]));
        if (!file.startsWith(from) || !existsSync(file) || !statSync(file).isFile()) { next(); return; }
        res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      cpSync(from, path.join(outDir, 'blockly-media'), { recursive: true });
    },
  };
}

// The app is served by the main Express host router under /app on the studio
// host — keep base aligned with server/studio.js.
export default defineConfig({
  base: '/app/',
  plugins: [react(), blocklyMedia()],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000' },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    legalComments: 'none',
  },
});
