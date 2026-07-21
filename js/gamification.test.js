import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getRank, getNextRankInfo, getLevel, getStreak } from './gamification.js';

test('getRank maps points to the right global rank tier', () => {
  assert.equal(getRank(0), 25);
  assert.equal(getRank(49), 25);
  assert.equal(getRank(50), 10);
  assert.equal(getRank(100), 5);
  assert.equal(getRank(200), 3);
  assert.equal(getRank(300), 2);
  assert.equal(getRank(400), 1);
  assert.equal(getRank(9999), 1);
});

test('getNextRankInfo reports the next tier and progress toward it', () => {
  const at0 = getNextRankInfo(0);
  assert.equal(at0.current, 25);
  assert.equal(at0.next, 10);
  assert.equal(at0.ptsToNext, 50);
  assert.equal(at0.pct, 0);

  const top = getNextRankInfo(400);
  assert.equal(top.next, null);
  assert.equal(top.pct, 100);
});

test('getLevel accumulates XP across levels', () => {
  const l0 = getLevel(0);
  assert.equal(l0.level, 1);
  assert.equal(l0.xpInto, 0);
  assert.equal(l0.xpNeed, 55); // 40 + 1*15

  const l1 = getLevel(55); // exactly clears level 1
  assert.equal(l1.level, 2);
  assert.equal(l1.xpInto, 0);
  assert.equal(l1.xpNeed, 70); // 40 + 2*15

  const mid = getLevel(60); // 5 XP into level 2
  assert.equal(mid.level, 2);
  assert.equal(mid.xpInto, 5);
});

// Streak walks back from "today"; build completion dates relative to now so the test is stable.
const isoDaysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString();
};

test('getStreak counts consecutive completion days from today', () => {
  assert.equal(getStreak([]), 0);
  assert.equal(getStreak([{ completed_at: isoDaysAgo(0) }]), 1);
  assert.equal(getStreak([{ completed_at: isoDaysAgo(0) }, { completed_at: isoDaysAgo(1) }]), 2);
});

test('getStreak tolerates a missing today but breaks on an older gap', () => {
  // started yesterday, still going (no completion today yet) → yesterday + the day before = 2
  assert.equal(getStreak([{ completed_at: isoDaysAgo(1) }, { completed_at: isoDaysAgo(2) }]), 2);
  // nothing today or yesterday → streak broken
  assert.equal(getStreak([{ completed_at: isoDaysAgo(3) }]), 0);
});
