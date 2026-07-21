const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const makeWallet = require('./wallet');
const { STARTING_COINS } = require('./coins');

// A tiny in-memory fake of the PostgREST endpoints wallet.js calls, installed as global.fetch.
// Exercises the real read-modify-write logic (spend, idempotency, insufficient funds) without a DB.
function installFakeSupabase() {
  const wallets = new Map(); // userId -> coins
  const unlocks = new Set(); // `${userId}:${labId}`
  const mkResp = (status, text = '') => ({
    ok: status >= 200 && status < 300,
    status,
    async json() { return JSON.parse(text || 'null'); },
    async text() { return text; },
  });
  const jsonResp = (obj) => mkResp(200, JSON.stringify(obj));

  global.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const table = u.pathname.split('/').pop();
    const method = (opts.method || 'GET').toUpperCase();
    const body = opts.body ? JSON.parse(opts.body) : null;
    const uid = (u.searchParams.get('user_id') || '').replace('eq.', '');
    const labId = (u.searchParams.get('lab_id') || '').replace('eq.', '');

    if (table === 'user_wallet') {
      if (method === 'GET') return wallets.has(uid) ? jsonResp([{ coins: wallets.get(uid) }]) : jsonResp([]);
      if (method === 'POST') {
        if (wallets.has(body.user_id)) return mkResp(409, 'conflict');
        wallets.set(body.user_id, body.coins);
        return mkResp(201);
      }
      if (method === 'PATCH') { wallets.set(uid, body.coins); return mkResp(204); }
    }
    if (table === 'user_unlocks') {
      if (method === 'GET') {
        const rows = [...unlocks]
          .filter((k) => k.startsWith(`${uid}:`) && (!labId || k === `${uid}:${labId}`))
          .map((k) => ({ lab_id: Number(k.split(':')[1]) }));
        return jsonResp(rows);
      }
      if (method === 'POST') {
        const key = `${body.user_id}:${body.lab_id}`;
        if (unlocks.has(key)) return mkResp(409, 'conflict');
        unlocks.add(key);
        return mkResp(201);
      }
    }
    return mkResp(404, 'not found');
  };
  return { wallets, unlocks };
}

let realFetch;
beforeEach(() => { realFetch = global.fetch; });
afterEach(() => { global.fetch = realFetch; });

const wallet = () => makeWallet({ SUPABASE_URL: 'http://sb.test', SERVICE_KEY: 'svc' });

test('ensureWallet lazily creates with the starting grant, then is stable', async () => {
  installFakeSupabase();
  const w = wallet();
  assert.equal(await w.ensureWallet('u1'), STARTING_COINS);
  assert.equal(await w.ensureWallet('u1'), STARTING_COINS); // no double-grant
});

test('award adds (and subtracts) coins', async () => {
  installFakeSupabase();
  const w = wallet();
  await w.ensureWallet('u1');
  assert.equal(await w.award('u1', 30), STARTING_COINS + 30);
  assert.equal(await w.award('u1', -50), STARTING_COINS - 20);
});

test('purchaseUnlock spends once and is idempotent on repeat', async () => {
  installFakeSupabase();
  const w = wallet();
  const first = await w.purchaseUnlock('u1', 7, 50);
  assert.deepEqual(
    { ok: first.ok, already: first.alreadyUnlocked, coins: first.coins },
    { ok: true, already: false, coins: STARTING_COINS - 50 },
  );
  const second = await w.purchaseUnlock('u1', 7, 50);
  assert.equal(second.ok, true);
  assert.equal(second.alreadyUnlocked, true);
  assert.equal(second.coins, STARTING_COINS - 50, 'no second charge');
});

test('purchaseUnlock refuses when funds are insufficient', async () => {
  installFakeSupabase();
  const w = wallet();
  await w.ensureWallet('u2');
  await w.award('u2', -(STARTING_COINS - 10)); // leave 10 coins
  const r = await w.purchaseUnlock('u2', 3, 50);
  assert.equal(r.ok, false);
  assert.equal(r.insufficient, true);
  assert.equal(r.coins, 10);
  assert.equal(await w.isUnlocked('u2', 3), false, 'a refused purchase grants nothing');
});

test('getState returns balance + owned unlocks', async () => {
  installFakeSupabase();
  const w = wallet();
  await w.purchaseUnlock('u3', 1, 50);
  await w.purchaseUnlock('u3', 2, 50);
  const state = await w.getState('u3');
  assert.equal(state.coins, STARTING_COINS - 100);
  assert.deepEqual(state.unlocks.sort(), [1, 2]);
});
