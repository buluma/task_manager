import assert from 'node:assert/strict';
import { test } from 'node:test';
import { app, listeners, S, emptyWorkspace } from './app-harness.js';
import { TEAMS_SEED } from '../src/core/constants.js';
const { paletteHtml } = await import('../src/overlays/palette.js');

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

test('Alt+Left and Alt+Right cycle search scopes without intercepting plain arrows', t => {
  const { press } = openScopedSearch(t);
  assert.equal(S.ui.palette.scope, 'all');
  S.ui.palette.hl = 3;

  for (const scope of ['tasks', 'projects', 'people', 'comments', 'all']) {
    assert.equal(press('ArrowRight', { altKey: true }), true);
    assert.equal(S.ui.palette.scope, scope);
    assert.equal(S.ui.palette.hl, 0);
  }
  for (const scope of ['comments', 'people']) {
    assert.equal(press('ArrowLeft', { altKey: true }), true);
    assert.equal(S.ui.palette.scope, scope);
  }
  for (const key of ['ArrowRight', 'ArrowLeft']) {
    assert.equal(press(key), false);
    assert.equal(S.ui.palette.scope, 'people');
  }
});

test('scope clicks select a tab and expose its relationship to the results', t => {
  openScopedSearch(t);
  A.palScope({ dataset: { v: 'tasks' } });
  assert.equal(S.ui.palette.scope, 'tasks');

  const html = paletteHtml();
  assert.match(html, /role="tablist"[^>]*aria-label="[^"]+"/);
  const results = html.match(/<div[^>]*id="([^"]+)"[^>]*role="listbox"/);
  assert.ok(results);
  const tabs = html.match(/<button role="tab"[^>]*>/g);
  assert.equal(tabs?.length, 5);
  const ids = new Set();
  for (const tab of tabs) {
    const selected = tab.includes('data-v="tasks"');
    assert.ok(tab.includes(`aria-selected="${selected}"`));
    assert.ok(tab.includes(`aria-controls="${results[1]}"`));
    assert.ok(tab.includes('tabindex="-1"'));
    const id = tab.match(/\sid="([^"]+)"/);
    assert.ok(id);
    ids.add(id[1]);
  }
  assert.equal(ids.size, tabs.length);
  assert.equal(tabs.filter(tab => tab.includes('aria-selected="true"')).length, 1);
});

test('Tab and Shift+Tab switch modes and Enter runs the highlighted result', t => {
  const { press } = openScopedSearch(t);
  assert.equal(press('Tab'), true);
  assert.equal(S.ui.palette.mode, 'cmd');
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    assert.equal(press(key, { altKey: true }), false);
    assert.equal(S.ui.palette.scope, 'all');
  }
  assert.equal(press('Tab', { shiftKey: true }), true);
  assert.equal(S.ui.palette.mode, 'search');

  S.ui.palette.hl = 1;
  const run = t.mock.method(A, 'palRun', () => {});
  assert.equal(press('Enter'), true);
  assert.deepEqual(
    run.mock.calls.map(call => call.arguments),
    [[{ dataset: { i: 1 } }]],
  );
});

function openScopedSearch(t) {
  const previousWindow = globalThis.window;
  globalThis.window ??= {};
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  });
  S.data = { ...emptyWorkspace(), teams: TEAMS_SEED.map(team => ({ ...team })) };
  A.openSearch();
  return {
    press(key, modifiers = {}) {
      const event = {
        key,
        target: { id: 'pal-in', matches: () => true, dataset: {} },
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...modifiers,
      };
      for (const listener of listeners.keydown) listener(event);
      return event.defaultPrevented;
    },
  };
}
