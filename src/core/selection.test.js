import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayedSelection, listDisplay } from './selection.js';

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

test('list display applies collapse overrides before collecting row IDs', () => {
  const groups = [
    { key: 'todo', tasks: [{ id: 't1' }] },
    { key: 'done', collapsed: true, tasks: [{ id: 't2' }] },
  ];
  assert.deepEqual(listDisplay(groups, 'tasks', {}).ids, ['t1']);
  assert.deepEqual(listDisplay(groups, 'tasks', { 'tasks:todo': true, 'tasks:done': false }).ids, ['t2']);
});
