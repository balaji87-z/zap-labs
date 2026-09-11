# ZAP-LABS · Lab 20 — Business Logic / Price Manipulation ("Cartflow"). node:20-alpine, no DB, no bot.
# ── web build stage: Vite + React + Tailwind SPA ──
FROM node:20-alpine AS web
WORKDIR /web
COPY web/package*.json ./
RUN npm config set fetch-timeout 120000 && npm config set fetch-retries 5 && npm ci
COPY web/ ./
RUN npm run build          # -> /web/dist

# ── server build stage: compile the Fastify TS API ──
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm config set fetch-timeout 120000 && npm config set fetch-retries 5 && npm ci
COPY src ./src
RUN npm run build:server   # -> /app/dist

# ── runtime stage ──
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production SEC_LEVEL=low PORT=3000
COPY package*.json ./
RUN npm config set fetch-timeout 120000 && npm config set fetch-retries 5 && npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=web /web/dist ./public
USER node
EXPOSE 3000
# Probe 127.0.0.1 (not localhost): BusyBox wget prefers ::1, but the app binds
# IPv4 0.0.0.0, so `localhost` would wrongly report unhealthy.
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "dist/server.js"]
