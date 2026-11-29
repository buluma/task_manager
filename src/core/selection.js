export function displayedSelection(selection, displayedIds) {
  const displayed = new Set(displayedIds);
  return [...selection].filter(id => displayed.has(id));
}
