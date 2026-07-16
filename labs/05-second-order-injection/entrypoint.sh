#!/bin/sh
# Boot a throwaway in-container PostgreSQL, then hand off to the Node app. The DB is
# ephemeral (PGDATA lives on the container's writable layer, wiped when the instance
# is reaped) and listens only on the loopback, so the app reaches it but nothing
# outside the container can. `trust` auth on localhost keeps it password-free.
set -e

export PGDATA="${PGDATA:-/pgdata}"

# First boot: initialise the cluster. fsync/sync off — this data is disposable, and
# it keeps cold-start fast enough for the health check.
if [ ! -s "$PGDATA/PG_VERSION" ]; then
  initdb --username=postgres --auth=trust --no-locale --encoding=UTF8 --no-sync "$PGDATA" >/dev/null 2>&1
fi

# Start PostgreSQL locally with a small footprint (fits the 256 MB limit) and wait
# until it accepts connections.
pg_ctl -D "$PGDATA" -w -t 30 \
  -o "-c listen_addresses=127.0.0.1 -c shared_buffers=32MB -c max_connections=20 -c fsync=off -c full_page_writes=off" \
  start

# Hand off to the app (PID 1 replacement so signals reach Node).
exec node /app/dist/server.js
