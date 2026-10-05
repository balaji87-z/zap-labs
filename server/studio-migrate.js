#!/usr/bin/env node
// P5a — one-time migration into the DEDICATED studio Supabase project.
// Reads the original project (SUPABASE_URL / SUPABASE_SERVICE_KEY) and copies
// the studio's data across to the dedicated one (STUDIO_SUPABASE_URL /
// STUDIO_SUPABASE_SERVICE_KEY) after `server/studio-schema.sql` has been run:
//   1. component catalog (15 seeded parts)
//   2. validation runs / AI change sets / revisions (small tables)
//   3. auth: the demo account (known password) + any board owner, remapping
//      board ownership to the NEW user ids
//   4. boards themselves, with owner remap and original timestamps
// Idempotent: inserts use resolution=ignore-duplicates; users are looked up
// by email before creation. Contact messages start fresh (the original
// project's table is service-locked; the schema ships in studio-schema.sql).
// Run: node server/studio-migrate.js
const crypto = require('crypto');

const env = {};
for (const line of require('fs').readFileSync(require('path').join(__dirname, '..', '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const OLD = { url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_KEY };
const NEW = { url: env.STUDIO_SUPABASE_URL, key: env.STUDIO_SUPABASE_SERVICE_KEY };
if (!OLD.url || !OLD.key) { console.error('original project envs missing'); process.exit(1); }
if (!NEW.url || !NEW.key || NEW.key.startsWith('your_')) {
  console.error('STUDIO_SUPABASE_URL / STUDIO_SUPABASE_SERVICE_KEY missing in .env');
  process.exit(1);
}
// The demo account's known password (harness + demo logins ride on it).
const DEMO_EMAIL = 'kavinchris007@gmail.com';
const DEMO_PASSWORD = env.DEMO_PASSWORD || 'Cyberr@40';

const log = (m) => console.log('  ' + m);

async function get(base, path) {
  const r = await fetch(base + path, {
    headers: { apikey: base === OLD.url ? OLD.key : NEW.key, Authorization: 'Bearer ' + (base === OLD.url ? OLD.key : NEW.key), Accept: 'application/json' },
  });
  if (!r.ok) throw new Error(`GET ${path} → ${r.status}`);
  return r.json();
}
async function post(base, path, body, prefer = 'resolution=ignore-duplicates,return=representation') {
  const key = base === OLD.url ? OLD.key : NEW.key;
  const r = await fetch(base + path, {
    method: 'POST',
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Prefer: prefer },
    body: JSON.stringify(body),
  });
  if (!r.ok && r.status !== 409) throw new Error(`POST ${path} → ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.headers.get('content-type')?.includes('json') ? r.json().catch(() => []) : [];
}

async function copyTable(table, columns) {
  const rows = await get(OLD.url, `/rest/v1/${table}?select=${columns.join(',')}`);
  if (!rows.length) { log(`${table}: 0 rows — nothing to copy`); return 0; }
  await post(NEW.url, `/rest/v1/${table}?on_conflict=id`, rows);
  log(`${table}: copied ${rows.length} rows`);
  return rows.length;
}

(async () => {
  console.log('P5a migration → ' + NEW.url);

  /* 1. catalog ───────────────────────────────────────────────────────────── */
  await copyTable('hardware_component_catalog',
    ['id', 'name', 'category', 'part_number', 'manufacturer', 'pins', 'symbol', 'footprint',
      'properties', 'datasheet_url', 'source', 'license', 'verification_status', 'version', 'created_at']);

  /* 2. small tables ──────────────────────────────────────────────────────── */
  await copyTable('hardware_validations',
    ['id', 'project_id', 'severity', 'category', 'message', 'component_ids', 'pin_ids', 'net_ids', 'revision', 'created_at']);
  await copyTable('hardware_ai_changes', ['id', 'project_id', 'change_set', 'status', 'created_at']);
  await copyTable('hardware_revisions',
    ['id', 'project_id', 'revision_number', 'user_id', 'change_summary', 'design_snapshot', 'created_at']);

  /* 3. boards + owner remap ──────────────────────────────────────────────── */
  const boards = await get(OLD.url, '/rest/v1/hardware_projects?select=id,user_id,name,description,mode,target_platform,power_source,design,revision,created_at,updated_at');
  const ownerIds = [...new Set(boards.map((b) => b.user_id))];
  const idMap = new Map();   // old user id → new user id

  const adminUsers = await get(OLD.url, '/auth/v1/admin/users?per_page=200');
  const oldUsers = adminUsers.users || [];
  for (const oldId of ownerIds) {
    const oldUser = oldUsers.find((u) => u.id === oldId);
    const email = oldUser?.email || `migrated-${oldId.slice(0, 8)}@users.noreply.zaplabs.me`;
    const meta = oldUser?.user_metadata || {};

    // exists already?
    const existing = await get(NEW.url, `/auth/v1/admin/users?email=${encodeURIComponent(email)}`).catch(() => null);
    const hit = existing && (existing.users || []).find((u) => u.email === email);
    if (hit) { idMap.set(oldId, hit.id); log(`user ${email}: already exists (${hit.id})`); continue; }

    const isDemo = email === DEMO_EMAIL;
    const password = isDemo ? DEMO_PASSWORD : crypto.randomBytes(12).toString('base64url');
    const r = await fetch(NEW.url + '/auth/v1/admin/users', {
      method: 'POST',
      headers: { apikey: NEW.key, Authorization: 'Bearer ' + NEW.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, email_confirm: true, user_metadata: meta }),
    });
    if (!r.ok) throw new Error(`createUser ${email} → ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const created = await r.json();
    idMap.set(oldId, created.id);
    log(`user ${email}: created (${created.id})${isDemo ? ' with demo password' : ' — RANDOM password, reset via forgot-password'}`);
    if (!isDemo) log(`  temp password for ${email}: ${password}`);
  }

  if (boards.length) {
    const remapped = boards.map((b) => ({ ...b, user_id: idMap.get(b.user_id) || b.user_id }));
    await post(NEW.url, '/rest/v1/hardware_projects?on_conflict=id', remapped);
    log(`hardware_projects: copied ${remapped.length} boards (owner remapped)`);
  } else {
    log('hardware_projects: 0 boards — nothing to copy');
  }

  /* 4. verify ────────────────────────────────────────────────────────────── */
  const cat = await get(NEW.url, '/rest/v1/hardware_component_catalog?select=id&limit=1000');
  const bp = await get(NEW.url, '/rest/v1/hardware_projects?select=id&limit=1000');
  log(`verify: new project has ${cat.length} catalog parts, ${bp.length} boards`);

  const grant = await fetch(NEW.url + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: NEW.key },
    body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD }),
  });
  const gj = await grant.json().catch(() => ({}));
  log(`verify: demo account password grant on new project → ${grant.status}${gj.access_token ? ' (tokens issued)' : ''}`);

  console.log('MIGRATION DONE');
  process.exit(0);
})().catch((e) => { console.error('MIGRATION FAILED:', e.message); process.exit(1); });
