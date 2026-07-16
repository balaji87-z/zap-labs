// Real PostgreSQL (node-postgres) for lab 04 — Blind SQL Injection. A PostgreSQL
// server runs inside the same container (see entrypoint.sh) on 127.0.0.1, so the
// injection is against a genuine database and tools (sqlmap) fingerprint and
// blind-extract exactly as in the wild. Concatenated strings are injectable;
// `$1` parameters are safe.
//
// Unlike lab 03 (UNION — data comes back in the response), this lab's queries
// return NOTHING useful to the attacker: the tracking lookup only ever tells you
// whether a shipment row matched. The secret must be inferred one bit at a time
// through that side channel — the essence of *blind* SQLi.

import { Pool } from 'pg';

const FLAG = process.env.FLAG || 'FLAG{blind_sqli_local_dev}';

// Public shipment records. The tracking endpoint filters on `code`. A known demo
// code is seeded so learners can see the "found" baseline before they attack.
const SHIPMENTS: [string, string, string][] = [
  ['TP-DEMO-1000', 'In transit', 'Portland, OR'],
  ['TP-4417-XG', 'Out for delivery', 'Austin, TX'],
  ['TP-9928-Q2', 'Delivered', 'Newark, NJ'],
  ['TP-3160-LM', 'In transit', 'Denver, CO'],
  ['TP-7745-BK', 'Delayed — weather', 'Buffalo, NY'],
  ['TP-2081-RA', 'Delivered', 'Fresno, CA'],
];

export interface ShipmentRow {
  code: string;
  status: string;
  hub: string;
}

// Connect over loopback to the in-container PostgreSQL. Auth is `trust` for
// localhost (see entrypoint.sh), so no password is needed.
const pool = new Pool({
  host: process.env.PGHOST || '127.0.0.1',
  port: Number(process.env.PGPORT || 5432),
  user: process.env.PGUSER || 'postgres',
  database: process.env.PGDATABASE || 'postgres',
  max: 5,
});

async function waitForPg(timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      if (Date.now() - start > timeoutMs) throw err;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

export async function initDb(): Promise<void> {
  await waitForPg();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS shipments (
      id serial PRIMARY KEY,
      code text NOT NULL,
      status text NOT NULL,
      hub text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id serial PRIMARY KEY,
      username text NOT NULL,
      password text NOT NULL,
      role text NOT NULL
    );
  `);
  const { rows } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM shipments');
  if (rows[0].n === 0) {
    for (const [code, status, hub] of SHIPMENTS) {
      await pool.query('INSERT INTO shipments (code, status, hub) VALUES ($1, $2, $3)', [code, status, hub]);
    }
    // The prize: the admin account's password is the per-instance flag. It is NEVER
    // returned by any endpoint — it can only be inferred through the blind channel.
    await pool.query('INSERT INTO users (username, password, role) VALUES ($1, $2, $3)', [
      'admin', FLAG, 'admin',
    ]);
  }
}

/** Run a raw SQL string (the injectable path). Throws on SQL errors. */
export async function queryRaw(sql: string): Promise<ShipmentRow[]> {
  const res = await pool.query(sql);
  return res.rows as ShipmentRow[];
}

/** Run a parameterized query (the safe path). */
export async function queryParams(sql: string, values: unknown[]): Promise<ShipmentRow[]> {
  const res = await pool.query(sql, values);
  return res.rows as ShipmentRow[];
}
