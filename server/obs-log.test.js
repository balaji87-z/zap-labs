const { test } = require('node:test');
const assert = require('node:assert/strict');
const log = require('./obs-log');

// Capture what a logger call writes to a stream, restore it after.
function capture(stream, fn) {
  const orig = stream.write;
  const out = [];
  stream.write = (s) => { out.push(s); return true; };
  try { fn(); } finally { stream.write = orig; }
  return out.join('');
}

test('info() writes one JSON line to stdout with event + fields', () => {
  const line = capture(process.stdout, () => log.info('lab.launched', { labId: 3, userId: 'u1' }));
  assert.ok(line.endsWith('\n'), 'is newline-terminated (one JSONL record)');
  const obj = JSON.parse(line);
  assert.equal(obj.level, 'info');
  assert.equal(obj.event, 'lab.launched');
  assert.equal(obj.labId, 3);
  assert.equal(obj.userId, 'u1');
  assert.match(obj.t, /^\d{4}-\d{2}-\d{2}T/); // ISO timestamp
});

test('error()/warn() go to stderr', () => {
  const line = capture(process.stderr, () => log.error('lab.launch_failed', { code: 'IMAGE_MISSING' }));
  const obj = JSON.parse(line);
  assert.equal(obj.level, 'error');
  assert.equal(obj.code, 'IMAGE_MISSING');
});

test('caller fields cannot clobber reserved keys (level/event/t)', () => {
  const line = capture(process.stdout, () =>
    log.info('lab.launched', { level: 'low', event: 'spoofed', t: 'nope', labId: 2 }));
  const obj = JSON.parse(line);
  assert.equal(obj.level, 'info');        // log level, not the lab's "low"
  assert.equal(obj.event, 'lab.launched'); // real event, not "spoofed"
  assert.match(obj.t, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(obj.labId, 2);              // non-reserved field still present
});

test('unserializable fields degrade gracefully instead of throwing', () => {
  const circular = {}; circular.self = circular;
  const line = capture(process.stdout, () => log.info('weird', { circular }));
  const obj = JSON.parse(line); // still valid JSON
  assert.equal(obj.event, 'weird');
  assert.equal(obj.err, 'unserializable fields');
});
