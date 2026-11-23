export function documentUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value.trim())) return null;
  try {
    return new URL(value.trim()).href;
  } catch {
    return null;
  }
}

export function addProjectNote(project, fields, { by, newId }) {
  const notes = (project.notes ??= []);
  let id;
  do id = newId('note');
  while (notes.some(note => note.id === id));
  const note = { id, ...fields, by };
  notes.push(note);
  return note;
}
