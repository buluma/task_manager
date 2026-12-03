import { TCOLS } from './table-columns.js';

export const workspaceViews = (data, scope) => data.savedViews.filter(view => view.project === null && view.workspace === scope);
export const workspaceViewKey = id => 'wv:' + encodeURIComponent(id);

export const workspaceViewDrafts = (data, views) =>
  (data.savedViews || [])
    .filter(view => view.project === null)
    .map(view => views[workspaceViewKey(view.id)])
    .filter(Boolean);

/* Drops drafts (wv:<id> in the synced views) whose saved view is gone, e.g. deleted on another device. */
export function pruneWorkspaceViewDrafts(data, views) {
  const kept = new Set((data.savedViews || []).filter(view => view.project === null).map(view => workspaceViewKey(view.id)));
  for (const key of Object.keys(views)) if (key.startsWith('wv:') && !kept.has(key)) delete views[key];
  return views;
}

export const workspaceViewNameKey = name => name.trim().toLowerCase();

export function workspaceViewNameTaken(data, scope, name, exceptId) {
  return workspaceViews(data, scope).some(view => view.id !== exceptId && workspaceViewNameKey(view.name) === workspaceViewNameKey(name));
}

export function workspaceViewSettings(view) {
  return structuredClone({
    filters: view.filters,
    sort: view.sort,
    group: view.group,
    layout: view.mode || 'list',
    visibleColumns: TCOLS.filter(([id]) => id === 'title' || !view.hidden.includes(id)).map(([id]) => id),
    q: view.q,
    colW: view.colW,
  });
}

export function workspaceViewDraft(saved) {
  return structuredClone({
    filters: saved.filters,
    sort: saved.sort,
    group: saved.group,
    mode: saved.layout,
    hidden: TCOLS.filter(([id]) => !saved.visibleColumns.includes(id)).map(([id]) => id),
    q: saved.q || '',
    colW: saved.colW || {},
  });
}
