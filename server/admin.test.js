const { test } = require('node:test');
const assert = require('node:assert/strict');
const { summarizeInstances, aggregateProgress } = require('./admin');

test('summarizeInstances counts only running, grouped per lab', () => {
  const s = summarizeInstances([
    { labId: 3, status: 'running' },
    { labId: 3, status: 'running' },
    { labId: 7, status: 'running' },
    { labId: 7, status: 'exited' }, // ignored
  ]);
  assert.equal(s.total, 3);
  assert.deepEqual(s.perLab, { 3: 2, 7: 1 });
  assert.equal(s.list.length, 3);
});

test('summarizeInstances handles empty / missing input', () => {
  assert.deepEqual(summarizeInstances(), { total: 0, perLab: {}, list: [] });
});

test('aggregateProgress counts distinct users and per-lab completed/in-progress', () => {
  const a = aggregateProgress([
    { user_id: 'u1', lab_id: 1, status: 'completed' },
    { user_id: 'u1', lab_id: 2, status: 'in_progress' },
    { user_id: 'u2', lab_id: 1, status: 'completed' },
    { user_id: 'u2', lab_id: 2, status: 'completed' },
  ]);
  assert.equal(a.totalUsers, 2);
  assert.equal(a.totalCompletions, 3);
  assert.deepEqual(a.perLab[1], { completed: 2, inProgress: 0 });
  assert.deepEqual(a.perLab[2], { completed: 1, inProgress: 1 });
});

test('aggregateProgress handles empty input', () => {
  assert.deepEqual(aggregateProgress(), { totalUsers: 0, totalCompletions: 0, perLab: {} });
});
