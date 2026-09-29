import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAssistantPayload, shouldRetryAssist, assistBackoffMs, effortToLevel,
  ASSIST_MAX_SEND_HISTORY, ASSIST_RETRIES, ASSIST_TIMEOUT_MS, EFFORT_LEVELS,
  AssistantPanel,
} from './assistant-ui.js';

test('hint payload requires a valid lab id and clamps level', () => {
  const p = buildAssistantPayload('hint', { labId: 3, level: 2, history: [{ role: 'user', content: 'hi' }] });
  assert.equal(p.url, '/api/assistant/hint');
  assert.deepEqual(p.body, { mode: 'hint', labId: 3, level: 2, history: [{ role: 'user', content: 'hi' }] });
  assert.equal(buildAssistantPayload('hint', { labId: '7', level: 99, history: [] }).body.level, 1);
  assert.throws(() => buildAssistantPayload('hint', { labId: null, history: [] }), (e) => e.status === 400);
  assert.throws(() => buildAssistantPayload('hint', { labId: 1, history: [{ role: 'system', content: 'x' }] }), (e) => /history/i.test(e.error));
});

test('chat payload needs no lab and caps history length', () => {
  const long = Array.from({ length: 30 }, (_, i) => ({ role: 'user', content: `m${i}` }));
  const p = buildAssistantPayload('chat', { history: long });
  assert.equal(p.url, '/api/assistant/chat');
  assert.equal(p.body.history.length, ASSIST_MAX_SEND_HISTORY);
  assert.equal(p.body.history[0].content, `m${30 - ASSIST_MAX_SEND_HISTORY}`);
});

test('retry policy: only transient statuses, bounded attempts', () => {
  for (const s of [0, 502, 504]) assert.equal(shouldRetryAssist(s, 0), true, `retry ${s}`);
  for (const s of [400, 401, 403, 404, 429, 503]) assert.equal(shouldRetryAssist(s, 0), false, `final ${s}`);
  assert.equal(shouldRetryAssist(502, ASSIST_RETRIES), false);
  assert.equal(shouldRetryAssist(502, 99), false);
});

test('backoff grows then caps', () => {
  const b0 = assistBackoffMs(0);
  const b1 = assistBackoffMs(1);
  const b2 = assistBackoffMs(2);
  assert.ok(b1 >= b0 && b2 >= b1, 'non-decreasing');
  assert.equal(assistBackoffMs(99), b2, 'capped');
});

test('client timeout exceeds the server deadline', () => {
  assert.ok(ASSIST_TIMEOUT_MS > 150000, 'must outlast the 150s server budget');
  assert.equal(ASSIST_RETRIES, 3);
});

test('effort labels map to hint levels', () => {
  assert.deepEqual(EFFORT_LEVELS, ['Nudge', 'Guided', 'Deep dive']);
  assert.equal(effortToLevel('Nudge'), 1);
  assert.equal(effortToLevel('Guided'), 2);
  assert.equal(effortToLevel('Deep dive'), 3);
  assert.equal(effortToLevel('nonsense'), 1);
  assert.equal(effortToLevel(undefined), 1);
});

test('clearCurrent drops only the active thread', () => {
  const p = new AssistantPanel();
  p.mode = 'hint';
  p.labId = 1;
  p.pushHistory('user', 'q1');
  p.labId = 2;
  p.pushHistory('user', 'q2');
  assert.equal(p.history().length, 1);
  p.clearCurrent();
  assert.deepEqual(p.history(), []);
  p.labId = 1;
  assert.equal(p.history().length, 1, 'other threads survive');
  assert.equal(p.history()[0].content, 'q1');
});
