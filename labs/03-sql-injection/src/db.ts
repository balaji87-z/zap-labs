// Real PostgreSQL (node-postgres) for lab 03. A PostgreSQL server runs inside the
// same container (see entrypoint.sh) listening on 127.0.0.1 — so the injection is
// against a genuine database and automated tools (sqlmap) fingerprint and dump it
// exactly as they would in the wild. Concatenated strings are injectable; `$1`
// parameters are safe.

import { Pool } from 'pg';

const FLAG = process.env.FLAG || 'FLAG{sqli_union_local_dev}';

// Storefront catalogue. `category` is the column the (vulnerable) legacy endpoint
// filters on. The vulnerable projection selects exactly (name, blurb) — two text
// columns — so a 2-column UNION lines up cleanly for the classic teaching payload.
const PRODUCTS: [string, string, string, number][] = [
  ['Aurora Desk Lamp', 'Warm-dimming LED desk lamp with a USB-C passthrough.', 'lighting', 39],
  ['Nimbus Wireless Mouse', 'Silent-click ergonomic mouse with a 70-day battery.', 'accessories', 25],
  ['Terra Notebook A5', 'Recycled dotted-grid notebook, lies flat when open.', 'stationery', 12],
  ['Halcyon Headphones', 'Over-ear ANC headphones tuned for long focus sessions.', 'audio', 149],
  ['Beacon Standing Mat', 'Anti-fatigue mat for sit/stand desks.', 'office', 55],
  ['Pulse Mechanical Keyboard', 'Hot-swap 75% board with PBT keycaps.', 'accessories', 89],
  ['Cirrus Webcam 2K', 'Sharp 1440p webcam with a privacy shutter.', 'accessories', 64],
  ['Fable Desk Plant', 'Low-light potted pothos in a ceramic planter.', 'decor', 18],
];

export interface Row {
  name: string;
  blurb: string;
}

// Connect over the local loopback to the in-container PostgreSQL. Auth is `trust`
// for localhost (see entrypoint.sh), so no password is needed.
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
    CREATE TABLE IF NOT EXISTS products (
      id serial PRIMARY KEY,
      name text NOT NULL,
      blurb text NOT NULL,
      category text NOT NULL,
      price integer NOT NULL
    );
    CREATE TABLE IF NOT EXISTS users (
      id serial PRIMARY KEY,
      username text NOT NULL,
      password text NOT NULL,
      role text NOT NULL
    );
  `);
  const { rows } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM products');
  if (rows[0].n === 0) {
    for (const [name, blurb, category, price] of PRODUCTS) {
      await pool.query('INSERT INTO products (name, blurb, category, price) VALUES ($1, $2, $3, $4)', [
        name, blurb, category, price,
      ]);
    }
    // The prize: the admin account's password is the per-instance flag.
    await pool.query('INSERT INTO users (username, password, role) VALUES ($1, $2, $3)', [
      'admin', FLAG, 'admin',
    ]);
  }
}

/** Run a raw SQL string (the injectable path). Throws on SQL errors (error-based). */
export async function queryRaw(sql: string): Promise<Row[]> {
  const res = await pool.query(sql);
  return res.rows as Row[];
}

/** Run a parameterized query (the safe path). */
export async function queryParams(sql: string, values: unknown[]): Promise<Row[]> {
  const res = await pool.query(sql, values);
  return res.rows as Row[];
}
