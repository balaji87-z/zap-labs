const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeKeyedMutex } = require('./locks');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test('same key runs strictly one-at-a-time (no overlap)', async () => {
  const run = makeKeyedMutex();
  let active = 0;
  let maxActive = 0;
  const task = () => run('k', async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    await delay(15);
    active--;
  });
  await Promise.all([task(), task(), task(), task()]);
  assert.equal(maxActive, 1, 'never more than one holder for a key at once');
});

test('same key preserves FIFO submission order', async () => {
  const run = makeKeyedMutex();
  const order = [];
  const p = [];
  for (let i = 0; i < 5; i++) {
    p.push(run('k', async () => { await delay(5); order.push(i); }));
  }
  await Promise.all(p);
  assert.deepEqual(order, [0, 1, 2, 3, 4]);
});

test('different keys run concurrently', async () => {
  const run = makeKeyedMutex();
  let active = 0;
  let maxActive = 0;
  const task = (k) => run(k, async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    await delay(15);
    active--;
  });
  await Promise.all([task('a'), task('b'), task('c')]);
  assert.equal(maxActive, 3, 'independent keys are not serialized against each other');
});

test('returns fn result and propagates rejection without wedging the chain', async () => {
  const run = makeKeyedMutex();
  assert.equal(await run('k', async () => 42), 42);
  await assert.rejects(run('k', async () => { throw new Error('boom'); }), /boom/);
  // a throwing holder must still release the lock so the next call proceeds
  assert.equal(await run('k', async () => 'after'), 'after');
});

test('keys self-GC when idle', async () => {
  const run = makeKeyedMutex();
  await Promise.all([run('a', async () => {}), run('b', async () => {})]);
  await delay(0);
  assert.equal(run.size(), 0, 'chain map drains to zero when no work is pending');
});
