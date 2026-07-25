const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const metrics = require('./metrics');

beforeEach(() => metrics._reset());

test('inc() accumulates and value() reads back', () => {
  metrics.counter('c_total', 'help');
  assert.equal(metrics.value('c_total'), 0);
  metrics.inc('c_total');
  metrics.inc('c_total', 3);
  assert.equal(metrics.value('c_total'), 4);
});

test('inc() auto-creates an unregistered counter', () => {
  metrics.inc('surprise_total', 2);
  assert.equal(metrics.value('surprise_total'), 2);
});

test('render() emits Prometheus text with HELP/TYPE and values', async () => {
  metrics.counter('launches_total', 'launched');
  metrics.inc('launches_total', 5);
  const out = await metrics.render();
  assert.match(out, /# HELP launches_total launched/);
  assert.match(out, /# TYPE launches_total counter/);
  assert.match(out, /^launches_total 5$/m);
});

test('render() evaluates gauge fns live (and tolerates async)', async () => {
  metrics.gauge('running', async () => 7, 'running now');
  const out = await metrics.render();
  assert.match(out, /# TYPE running gauge/);
  assert.match(out, /^running 7$/m);
});

test('render() does not throw if a gauge fn rejects (reports 0)', async () => {
  metrics.gauge('flaky', async () => { throw new Error('docker down'); });
  const out = await metrics.render();
  assert.match(out, /^flaky 0$/m);
});
