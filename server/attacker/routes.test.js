const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const attackerRoutes = require('./routes');

let server, base;
const resolveUserId = async (req) => {
  const auth = req.headers.authorization || '';
  return auth === 'Bearer good-token' ? 'user-1' : null;
};

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/attacker', attackerRoutes(resolveUserId));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());

test('POST /instance rejects oversized targets with 400 before launching', async () => {
  const r = await fetch(`${base}/api/attacker/instance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer good-token' },
    body: JSON.stringify({ target: 'x'.repeat(513) }),
  });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /too long/i);
});

test('POST /instance requires authentication', async () => {
  const r = await fetch(`${base}/api/attacker/instance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ target: 'lab-1' }),
  });
  assert.equal(r.status, 401);
});
