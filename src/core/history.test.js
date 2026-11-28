import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVITY_DAYS, READ_NOTIF_DAYS, pruneHistory } from './history.js';

const DAY = 864e5;
const NOW = Date.UTC(2026, 10, 28, 12);
const ago = days => NOW - days * DAY;

test('activity older than the retention window is dropped, newer or undated activity is kept', () => {
  const data = {
    activity: [{ id: 'a1', at: ago(1) }, { id: 'a2', at: ago(ACTIVITY_DAYS - 1) }, { id: 'a3', at: ago(ACTIVITY_DAYS + 1) }, { id: 'a4' }],
    notifs: [],
  };
  assert.equal(pruneHistory(data, NOW), 1);
  assert.deepEqual(
    data.activity.map(a => a.id),
    ['a1', 'a2', 'a4'],
  );
});

test('read notifications past their window go; unread ones stay however old', () => {
  const data = {
    activity: [],
    notifs: [
      { id: 'n1', read: true, at: ago(READ_NOTIF_DAYS + 1) },
      { id: 'n2', read: true, at: ago(READ_NOTIF_DAYS - 1) },
      { id: 'n3', read: false, at: ago(365) },
      { id: 'n4', at: ago(365) },
    ],
  };
  assert.equal(pruneHistory(data, NOW), 1);
  assert.deepEqual(
    data.notifs.map(n => n.id),
    ['n2', 'n3', 'n4'],
  );
});

test('comments are never pruned, and a workspace without the lists is left alone', () => {
  const comments = [{ id: 'c1', at: ago(1000) }];
  const data = { comments, activity: [], notifs: [] };
  assert.equal(pruneHistory(data, NOW), 0);
  assert.equal(data.comments, comments);
  assert.doesNotThrow(() => pruneHistory({}, NOW));
});

test('nothing to drop leaves the lists as they were', () => {
  const activity = [{ id: 'a1', at: ago(1) }];
  const notifs = [{ id: 'n1', read: true, at: ago(1) }];
  const data = { activity, notifs };
  pruneHistory(data, NOW);
  assert.equal(data.activity, activity);
  assert.equal(data.notifs, notifs);
});
