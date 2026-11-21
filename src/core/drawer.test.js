import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRAWER_MIN, DRAWER_ROOM, DRAWER_W, drawerWidth } from './drawer.js';

test('drawerWidth keeps a width that fits, rounded to a whole pixel', () => {
  assert.equal(drawerWidth(700.4, 1600), 700);
});

test('drawerWidth falls back to the default for no width or a bad one', () => {
  for (const w of [null, undefined, NaN, 'wide']) assert.equal(drawerWidth(w, 1600), DRAWER_W, String(w));
});

test('drawerWidth never goes below the minimum', () => {
  assert.equal(drawerWidth(100, 1600), DRAWER_MIN);
});

test('drawerWidth leaves room for the page beside it', () => {
  assert.equal(drawerWidth(1500, 1600), 1600 - DRAWER_ROOM);
});

test('on a window too small for both, the minimum wins', () => {
  assert.equal(drawerWidth(900, DRAWER_MIN + 10), DRAWER_MIN);
});
