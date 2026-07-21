import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderLineChart, weeklyPoints } from './charts.js';

test('renderLineChart needs at least two points', () => {
  assert.match(renderLineChart([]), /Not enough data yet/);
  assert.match(renderLineChart([{ label: 'Mon', value: 3 }]), /Not enough data yet/);
});

test('renderLineChart emits an SVG line + one dot per point', () => {
  const svg = renderLineChart([
    { label: 'Mon', value: 1 },
    { label: 'Tue', value: 4 },
    { label: 'Wed', value: 2 },
  ]);
  assert.match(svg, /<svg /);
  assert.match(svg, /<polyline /);
  assert.equal((svg.match(/<circle /g) || []).length, 3);
  assert.equal((svg.match(/<span>/g) || []).length, 3); // x-axis labels
});

test('weeklyPoints returns 7 days, newest last, bucketed by completion date', () => {
  const now = new Date('2026-07-15T12:00:00Z');
  const progress = [
    { completed_at: '2026-07-15T09:00:00Z', score: 10 }, // today
    { completed_at: '2026-07-15T20:00:00Z', score: 5 },  // today
    { completed_at: '2026-07-13T12:00:00Z', score: 20 }, // within window
    { completed_at: '2026-07-01T12:00:00Z', score: 999 }, // outside the 7-day window
  ];
  const data = weeklyPoints(progress, now);
  assert.equal(data.length, 7);
  assert.equal(data[6].value, 15, 'last bucket = today');
  assert.equal(data.reduce((s, d) => s + d.value, 0), 35, 'only in-window scores counted');
});

test('weeklyPoints handles empty/missing progress', () => {
  const data = weeklyPoints([], new Date('2026-07-15T12:00:00Z'));
  assert.equal(data.length, 7);
  assert.ok(data.every((d) => d.value === 0));
});
