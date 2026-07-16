// Copies the built Vite SPA (web/dist) into ./public, which the Fastify server
// serves in production. Cross-platform (used by `npm run build`); the Docker build
// does the equivalent copy in its own stage.
import { rmSync, cpSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'web', 'dist');
const dest = path.join(root, 'public');

if (!existsSync(src)) {
  console.error(`copy-public: ${src} not found — run the web build first.`);
  process.exit(1);
}
rmSync(dest, { recursive: true, force: true });
cpSync(src, dest, { recursive: true });
console.log(`copy-public: ${src} -> ${dest}`);
