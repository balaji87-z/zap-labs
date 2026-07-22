const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isoWeek, seasonId, weekStart, currentSeason } = require('./seasons');

test('isoWeek: known ISO-8601 boundary cases', () => {
  // 2026-01-01 (Thu) is in ISO week 1 of 2026.
  assert.deepEqual(isoWeek(new Date('2026-01-01T12:00:00Z')), { year: 2026, week: 1 });
  // 2021-01-01 (Fri) belongs to ISO week 53 of 2020.
  assert.deepEqual(isoWeek(new Date('2021-01-01T00:00:00Z')), { year: 2020, week: 53 });
});

test('seasonId: zero-padded, sortable, stable within a week', () => {
  assert.equal(seasonId(new Date('2026-01-01T00:00:00Z')), '2026-W01');
  const mon = seasonId(new Date('2026-07-20T00:00:00Z')); // Mon
  const sun = seasonId(new Date('2026-07-26T23:59:59Z')); // Sun of the same ISO week
  assert.equal(mon, sun);
  assert.ok('2026-W01' < '2026-W02'); // lexical order == chronological
});

test('weekStart: is the Monday 00:00 UTC of the containing week', () => {
  const s = weekStart(new Date('2026-07-22T15:30:00Z')); // a Wednesday
  assert.equal(s.getUTCDay(), 1); // Monday
  assert.equal(s.toISOString(), '2026-07-20T00:00:00.000Z');
});

test('currentSeason: id + a 7-day [start, end) window', () => {
  const s = currentSeason(new Date('2026-07-22T15:30:00Z'));
  assert.equal(s.id, seasonId(new Date('2026-07-22T15:30:00Z')));
  assert.equal(s.start, '2026-07-20T00:00:00.000Z');
  assert.equal(s.end, '2026-07-27T00:00:00.000Z');
});
