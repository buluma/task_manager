export function displayedSelection(selection, displayedIds) {
  const displayed = new Set(displayedIds);
  return [...selection].filter(id => displayed.has(id));
}

export function listDisplay(groups, key, collapsedGroups) {
  const displayGroups = groups.map(group => {
    const groupKey = key + ':' + group.key;
    const collapsed = collapsedGroups[groupKey] ?? Boolean(group.collapsed);
    return { group, groupKey, collapsed, rows: collapsed ? [] : group.tasks };
  });
  const ids = displayGroups.flatMap(({ rows }) => rows.map(t => t.id));
  return { groups: displayGroups, ids };
}
