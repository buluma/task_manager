import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, listeners, S, emptyWorkspace } from './app-harness.js';

const { A } = app;

function openRecentSearches() {
  S.data = { ...emptyWorkspace(), recentSearches: ['homepage', 'wireframes'] };
  S.data.projects[0].name = 'Homepage redesign';
  A.openSearch();
  const index = S.ui.palette._flat.findIndex(item => item.name === 'homepage');
  assert.ok(index >= 0);
  return index;
}

function assertHomepageSearch() {
  assert.ok(S.ui.palette);
  assert.equal(S.ui.palette.mode, 'search');
  assert.equal(S.ui.palette.q, 'homepage');
  assert.ok(S.ui.palette._flat.some(item => item.name === 'Homepage redesign'));
}

test('clicking a recent search opens its query and results', () => {
  const index = openRecentSearches();

  A.palRun({ dataset: { i: String(index) } });

  assertHomepageSearch();
});

test('pressing Enter on a recent search opens its query and results', () => {
  const index = openRecentSearches();
  S.ui.palette.hl = index;
  const event = { key: 'Enter', target: { matches: () => true }, preventDefault() {} };

  for (const listener of listeners.keydown) listener(event);

  assertHomepageSearch();
});

test('Search workspace opens an empty search palette', t => {
  const previousTheme = S.prefs.theme;
  S.prefs.theme = 'light';
  t.after(() => {
    S.prefs.theme = previousTheme;
  });
  S.data = emptyWorkspace();
  A.openPalette();
  const index = S.ui.palette._flat.findIndex(item => item.name === 'Search workspace');
  assert.ok(index >= 0);

  A.palRun({ dataset: { i: String(index) } });

  assert.equal(S.ui.palette.mode, 'search');
  assert.equal(S.ui.palette.q, '');
});
