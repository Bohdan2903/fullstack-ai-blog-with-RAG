// The page-number window of the client's pagination (client/src/pagination.js, plain JS).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageWindow } from '../client/src/pagination.js';

const shape = (page, pages) => pageWindow(page, pages).map((p) => (typeof p === 'string' ? '…' : p));

test('few pages: all of them, no gaps', () => {
  assert.deepEqual(shape(1, 1), [1]);
  assert.deepEqual(shape(2, 5), [1, 2, 3, 4, 5]);
});

test('many pages: first, last and two around the current one, with gaps', () => {
  assert.deepEqual(shape(1, 20), [1, 2, 3, '…', 20]);
  assert.deepEqual(shape(10, 20), [1, '…', 8, 9, 10, 11, 12, '…', 20]);
  assert.deepEqual(shape(20, 20), [1, '…', 18, 19, 20]);
  assert.deepEqual(shape(4, 20), [1, 2, 3, 4, 5, 6, '…', 20]);
});

test('gap keys are unique, so React can use them as keys', () => {
  const keys = pageWindow(10, 20).map(String);
  assert.equal(new Set(keys).size, keys.length);
});
