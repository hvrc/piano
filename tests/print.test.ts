// How the engraved systems are dealt onto printed pages.
import assert from 'node:assert/strict';
import test from 'node:test';
import { paginate } from '../src/render/paging.ts';

test('an empty score prints nothing', () => {
  assert.deepEqual(paginate(0, 5, 6), []);
});

test('a score that fits is one page', () => {
  assert.deepEqual(paginate(4, 5, 6), [[0, 4]]);
  assert.deepEqual(paginate(5, 5, 6), [[0, 5]]);
});

test('the first page holds fewer systems, because the title takes room', () => {
  assert.deepEqual(paginate(11, 5, 6), [
    [0, 5],
    [5, 11],
  ]);
});

test('later pages all take the full count', () => {
  assert.deepEqual(paginate(17, 5, 6), [
    [0, 5],
    [5, 11],
    [11, 17],
  ]);
});

test('every system lands on exactly one page, in order', () => {
  for (const count of [1, 2, 7, 13, 50, 97]) {
    for (const [first, rest] of [
      [1, 1],
      [2, 5],
      [5, 6],
      [4, 11],
    ]) {
      const pages = paginate(count, first, rest);
      assert.equal(pages[0][0], 0);
      assert.equal(pages.at(-1)![1], count);
      for (let i = 1; i < pages.length; i++) assert.equal(pages[i][0], pages[i - 1][1]);
      for (const [a, b] of pages) assert.ok(b > a, 'no empty page');
      assert.ok(pages[0][1] - pages[0][0] <= first);
      for (const [a, b] of pages.slice(1)) assert.ok(b - a <= rest);
    }
  }
});

test('a page always takes at least one system, however little room it has', () => {
  assert.deepEqual(paginate(3, 0, 0), [
    [0, 1],
    [1, 2],
    [2, 3],
  ]);
  assert.deepEqual(paginate(2, -4, 0.5), [
    [0, 1],
    [1, 2],
  ]);
});
