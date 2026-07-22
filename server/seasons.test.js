const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isoWeek, seasonId, weekStart, currentSeason, hasEnded, settleableSeasons, pickWinner } = require('./seasons');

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

const NOW = new Date('2026-07-22T15:30:00Z'); // ISO 2026-W30

test('hasEnded: past weeks ended, current week has not', () => {
  assert.equal(hasEnded('2026-W29', NOW), true);
  assert.equal(hasEnded('2025-W52', NOW), true);
  assert.equal(hasEnded('2026-W30', NOW), false); // current
  assert.equal(hasEnded('2026-W31', NOW), false); // future
});

test('settleableSeasons: ended + scored + not already settled, deduped & sorted', () => {
  const scored = ['2026-W28', '2026-W29', '2026-W30', '2026-W29'];
  const settled = ['2026-W28'];
  assert.deepEqual(settleableSeasons(scored, settled, NOW), ['2026-W29']);
  assert.deepEqual(settleableSeasons(['2026-W30'], [], NOW), []); // current not settleable
  assert.deepEqual(settleableSeasons([], [], NOW), []);
});

test('pickWinner: highest points, ties break to earliest updated_at then user_id', () => {
  assert.equal(pickWinner([]), null);
  assert.equal(pickWinner([{ user_id: 'a', points: 0 }]), null); // nobody scored
  assert.equal(pickWinner([{ user_id: 'a', points: 5 }, { user_id: 'b', points: 9 }]).user_id, 'b');
  // tie on points → earlier updated_at wins
  const tie = pickWinner([
    { user_id: 'a', points: 7, updated_at: '2026-07-21T10:00:00Z' },
    { user_id: 'b', points: 7, updated_at: '2026-07-21T09:00:00Z' },
  ]);
  assert.equal(tie.user_id, 'b');
});
