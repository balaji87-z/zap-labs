# ZAP-LABS · Lab 13 — Content-Type Bypass ("Pixelvault"). Runs a real Chromium moderator bot
# (Playwright) so uploaded active content executes exactly as in a human's browser.
# ── web build stage: Vite + React + Tailwind SPA ──
FROM node:20-alpine AS web
WORKDIR /web
COPY web/package*.json ./
RUN npm config set fetch-timeout 120000 && npm config set fetch-retries 5 && npm ci
COPY web/ ./
RUN npm run build          # -> /web/dist

# ── server build stage: compile the Fastify TS API ──
# Debian (glibc) base so the Playwright package installs cleanly; skip the browser
# download here (types are all tsc needs — the browser lives in the shared base image).
FROM node:20-bookworm-slim AS build
WORKDIR /app
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY package*.json tsconfig.json ./
RUN npm config set fetch-timeout 120000 && npm config set fetch-retries 5 && npm ci
COPY src ./src
RUN npm run build:server   # -> /app/dist

# ── runtime stage: shared Chromium base (Playwright) — see labs/_base-chromium ──
# Chromium + its OS deps are inherited from zaplabs/base-chromium (built once, shared by
# labs 06–09 and 13) instead of installed per-image. The harness builds that base first.
FROM zaplabs/base-chromium
WORKDIR /app
ENV NODE_ENV=production SEC_LEVEL=low PORT=3000 HOME=/home/node
COPY package*.json ./
# Install prod deps only; the browser is already present (PLAYWRIGHT_BROWSERS_PATH from base).
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=web /web/dist ./public
USER node
EXPOSE 3000
# BusyBox wget isn't on Debian; use Node for the healthcheck probe.
HEALTHCHECK --interval=10s --timeout=3s --start-period=8s \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
