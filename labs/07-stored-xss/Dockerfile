# ── web build stage: Vite + React + Tailwind SPA ──
FROM node:20-alpine AS web
WORKDIR /web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build          # -> /web/dist

# ── server build stage: compile the Fastify TS API ──
# Debian (glibc) base so the Playwright package installs cleanly; skip the browser
# download here (types are all tsc needs — the browser is installed in the runtime stage).
FROM node:20-bookworm-slim AS build
WORKDIR /app
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build:server   # -> /app/dist

# ── runtime stage: Node + real Chromium (Playwright) for the victim bot ──
FROM node:20-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production SEC_LEVEL=low PORT=3000 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright HOME=/home/node
COPY package*.json ./
# Install prod deps (browser download skipped), then fetch just Chromium + its OS deps.
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --omit=dev \
 && npx playwright install --with-deps chromium \
 && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=web /web/dist ./public
USER node
EXPOSE 3000
# BusyBox wget isn't on Debian; use Node for the healthcheck probe.
HEALTHCHECK --interval=10s --timeout=3s --start-period=8s \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
