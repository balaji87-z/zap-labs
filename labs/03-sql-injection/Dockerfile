# ── web build stage: Vite + React + Tailwind SPA ──
FROM node:20-alpine AS web
WORKDIR /web
COPY web/package*.json ./
RUN npm config set fetch-timeout 120000 && npm config set fetch-retries 5 && npm ci
COPY web/ ./
RUN npm run build          # -> /web/dist

# ── production deps (pure-JS: pg, fastify, @fastify/static) ──
FROM node:20-alpine AS deps
WORKDIR /app
COPY package*.json ./
RUN npm config set fetch-timeout 120000 && npm config set fetch-retries 5 && npm ci --omit=dev && npm cache clean --force

# ── server build stage: compile the Fastify TS API ──
FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm config set fetch-timeout 120000 && npm config set fetch-retries 5 && npm ci
COPY src ./src
RUN npm run build:server   # -> /app/dist

# ── runtime stage: real PostgreSQL + Node in one hardened, ephemeral container ──
FROM postgres:16-alpine
WORKDIR /app
# Node runtime (pg is pure JS, so the deps copied below run as-is).
RUN apk add --no-cache nodejs
ENV NODE_ENV=production SEC_LEVEL=low PORT=3000 PGDATA=/pgdata
# Disposable PGDATA outside the image's declared VOLUME, owned by the postgres user.
RUN mkdir -p /pgdata && chown -R postgres:postgres /pgdata
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=web /web/dist ./public
COPY package.json ./
COPY entrypoint.sh /usr/local/bin/lab-entrypoint.sh
# Normalise line endings (in case the file was authored on Windows) and mark exec.
RUN sed -i 's/\r$//' /usr/local/bin/lab-entrypoint.sh && chmod +x /usr/local/bin/lab-entrypoint.sh
USER postgres
EXPOSE 3000
# Longer start-period: first boot runs initdb + starts PostgreSQL before the app.
# Probe 127.0.0.1 (not localhost): BusyBox wget prefers ::1, but the app binds IPv4.
HEALTHCHECK --interval=10s --timeout=3s --start-period=25s \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
ENTRYPOINT ["/bin/sh", "/usr/local/bin/lab-entrypoint.sh"]
