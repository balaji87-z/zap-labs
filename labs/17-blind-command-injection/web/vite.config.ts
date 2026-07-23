import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base: './' keeps asset URLs relative so the built SPA works when Fastify serves
// index.html from any path. During `npm run dev` we proxy the API to the Fastify
// server so the SPA and the vulnerable backend share an origin.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/robots.txt': 'http://localhost:3000',
    },
  },
});
