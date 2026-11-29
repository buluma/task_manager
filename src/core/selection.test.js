import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayedSelection } from './selection.js';

test('displayed selection includes only displayed IDs and keeps selection order', () => {
  const selection = new Set(['t3', 'hidden', 't1']);
  const displayedIds = ['t1', 'unselected', 't3', 't3'];
  assert.deepEqual(displayedSelection(selection, displayedIds), ['t3', 't1']);
  assert.deepEqual([...selection], ['t3', 'hidden', 't1']);
  assert.deepEqual(displayedIds, ['t1', 'unselected', 't3', 't3']);
});

test('displayed selection is empty without an overlap', () => {
  assert.deepEqual(displayedSelection(new Set(['t1']), ['t2']), []);
  assert.deepEqual(displayedSelection(new Set(['t1']), []), []);
  assert.deepEqual(displayedSelection(new Set(), ['t1']), []);
});
