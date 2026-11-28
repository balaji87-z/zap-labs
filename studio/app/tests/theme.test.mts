// The theme rule the app shares with the marketing site: a stored 'day' or
// 'night' wins; no stored choice follows the system.
// Run: node --test studio/app/tests/theme.test.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTheme, themeChoice } from '../src/theme.ts';

test('a stored choice wins; with none the system decides', () => {
  assert.equal(resolveTheme('day', true), 'day');
  assert.equal(resolveTheme('night', false), 'night');
  assert.equal(resolveTheme('system', true), 'night');
  assert.equal(resolveTheme('system', false), 'day');
});

test('with no browser storage the choice is the system\u2019s', () => {
  assert.equal(themeChoice(), 'system');
});
