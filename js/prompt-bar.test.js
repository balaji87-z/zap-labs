import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseToken } from './prompt-bar.js';

test('parseToken detects trailing @ and / triggers', () => {
  assert.deepEqual(parseToken('hello @la'), { kind: 'at', query: 'la', start: 6 });
  assert.deepEqual(parseToken('/sum'), { kind: 'slash', query: 'sum', start: 0 });
  assert.equal(parseToken('no trigger here'), null);
  assert.equal(parseToken('email@x.com'), null); // mid-word @ is not a trigger
  assert.equal(parseToken(''), null);
});

test('parseToken lowercases the query', () => {
  assert.equal(parseToken('@LABS').query, 'labs');
});
