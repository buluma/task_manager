import { addProjectNote, documentUrl } from '../core/project-notes.js';
import { D, S, canSee, proj } from '../core/store.js';
import { $, uid } from '../core/utils.js';
import { openModal } from '../overlays/modals.js';
import { mutate, toast } from '../ui/toast.js';
import { A, confirmDlg } from './actions.js';

const top = () => S.ui.modals.at(-1);

A.editProjectNote = el => {
  const { id, note } = el.dataset;
  if (canSee(proj(id))) openModal({ type: 'projectNote', project: id, note });
};

A.submitProjectNote = () => {
  const m = top();
  const p = proj(m.project);
  const note = p?.notes?.find(n => n.id === m.note);
  if (!canSee(p) || (m.note && !note)) return toast('This note or project is no longer available', { kind: 'err' });
  const title = $('#note-title').value.trim();
  const body = $('#note-body').value;
  const link = $('#note-url').value.trim();
  const url = documentUrl(link);
  if (!title || (link && !url)) {
    toast(!title ? 'Enter a note title' : 'Enter an HTTP or HTTPS document URL', { kind: 'err' });
    $(title ? '#note-url' : '#note-title').focus();
    return;
  }
  const fields = { title, body, url: url || '' };
  mutate(() => {
    if (note) Object.assign(note, fields);
    else addProjectNote(p, fields, { by: D().me, newId: uid });
    S.ui.modals.pop();
  });
};

A.deleteProjectNote = el => {
  const { id, note } = el.dataset;
  confirmDlg({
    title: 'Delete note?',
    body: 'This will remove the note from this project.',
    ok: 'Delete note',
    danger: true,
    run: () => {
      const p = proj(id);
      if (!canSee(p) || !p.notes?.some(n => n.id === note)) return;
      mutate(() => {
        p.notes = p.notes.filter(n => n.id !== note);
      });
    },
  });
};
