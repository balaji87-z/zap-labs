import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The app is served by the main Express host router under /app on the studio
// host — keep base aligned with server/studio.js.
export default defineConfig({
  base: '/app/',
  plugins: [react()],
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
