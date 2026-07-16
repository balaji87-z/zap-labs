// Real PostgreSQL (node-postgres) for lab 05 — Second-Order SQL Injection. A
// PostgreSQL server runs inside the same container (see entrypoint.sh) on
// 127.0.0.1, so tools (sqlmap) fingerprint and dump it exactly as in the wild.
//
// The defining trait of this lab: the WRITE path is ALWAYS parameterized (safe) —
// your input is stored verbatim, quotes and all. The vulnerability is on the READ
// path, where a *previously stored* value is concatenated into a NEW query. The
// injection is dormant on insert and detonates on retrieval — "second order".

import { Pool } from 'pg';

const FLAG = process.env.FLAG || 'FLAG{second_order_local_dev}';

// The company staff directory. New visitors add their own row via POST /api/profile.
// `admin`'s password is the per-instance flag — never returned by any endpoint, only
// reachable by injecting the second-order read query (UNION into the users column).
const STAFF: [string, string, string, string, string][] = [
  // username        display_name        title                       password  role
  ['admin', 'Site Admin', 'Administrator', FLAG, 'admin'],
  ['j.okafor', 'Joy Okafor', 'Engineering Manager', 'x', 'member'],
  ['l.moreau', 'Luc Moreau', 'Backend Engineer', 'x', 'member'],
  ['s.haddad', 'Sara Haddad', 'Product Designer', 'x', 'member'],
  ['t.nguyen', 'Tan Nguyen', 'Backend Engineer', 'x', 'member'],
  ['e.rossi', 'Elena Rossi', 'Data Analyst', 'x', 'member'],
];

export interface Colleague {
  username: string;
  value: string;
}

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
    CREATE TABLE IF NOT EXISTS staff (
      id serial PRIMARY KEY,
      username text NOT NULL,
      display_name text NOT NULL,
      title text NOT NULL,
      password text NOT NULL DEFAULT '',
      role text NOT NULL DEFAULT 'member'
    );
  `);
  const { rows } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM staff');
  if (rows[0].n === 0) {
    for (const [username, display_name, title, password, role] of STAFF) {
      await pool.query(
        'INSERT INTO staff (username, display_name, title, password, role) VALUES ($1, $2, $3, $4, $5)',
        [username, display_name, title, password, role],
      );
    }
  }
}

/** Store a new profile. ALWAYS parameterized — the write is not the vulnerable path. */
export async function insertProfile(username: string, displayName: string, title: string): Promise<number> {
  const res = await pool.query<{ id: number }>(
    'INSERT INTO staff (username, display_name, title) VALUES ($1, $2, $3) RETURNING id',
    [username, displayName, title],
  );
  return res.rows[0].id;
}

/** Read back a stored profile (parameterized). The returned values are later fed,
 *  by the vulnerable tiers, into a concatenated query — that's the second-order sink. */
export async function getProfile(id: number): Promise<{ display_name: string; title: string } | null> {
  const res = await pool.query<{ display_name: string; title: string }>(
    'SELECT display_name, title FROM staff WHERE id = $1',
    [id],
  );
  return res.rows[0] ?? null;
}

/** Run a raw SQL string (the injectable second-order path). Throws on SQL errors. */
export async function queryRaw(sql: string): Promise<Colleague[]> {
  const res = await pool.query(sql);
  return res.rows as Colleague[];
}

/** Run a parameterized query (the safe path). */
export async function queryParams(sql: string, values: unknown[]): Promise<Colleague[]> {
  const res = await pool.query(sql, values);
  return res.rows as Colleague[];
}
