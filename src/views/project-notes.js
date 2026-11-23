import { ic } from '../core/icons.js';
import { documentUrl } from '../core/project-notes.js';
import { mem } from '../core/store.js';
import { esc } from '../core/utils.js';

export function projNotes(p) {
  return `<div class="page project-notes">
    <div class="row" style="justify-content:flex-end;margin-bottom:8px">
      <button class="btn btn-primary btn-sm" data-a="editProjectNote" data-id="${esc(p.id)}">${ic('plus', 14)}Add note</button>
    </div>
    <div class="col" style="gap:8px">
      ${
        (p.notes || [])
          .map(note => {
            const url = documentUrl(note.url);
            const author = mem(note.by)?.name || 'Unknown author';
            return `<article class="panel" style="overflow-wrap:anywhere">
          <div class="panel-h" style="padding-bottom:6px"><div><h2>${esc(note.title)}</h2><div class="muted" style="font-size:var(--fs-sm)">${esc(author)}</div></div><div class="acts">
            <button class="ibtn ibtn-sm" data-a="editProjectNote" data-id="${esc(p.id)}" data-note="${esc(note.id)}" aria-label="Edit ${esc(note.title)}">${ic('pencil', 14)}</button>
            <button class="ibtn ibtn-sm" data-a="deleteProjectNote" data-id="${esc(p.id)}" data-note="${esc(note.id)}" aria-label="Delete ${esc(note.title)}">${ic('trash-2', 14)}</button>
          </div></div>
          ${
            note.body || url
              ? `<div class="panel-b col" style="gap:8px">
            ${note.body ? `<div style="white-space:pre-wrap">${esc(note.body)}</div>` : ''}
            ${url ? `<div><a class="btn btn-secondary btn-sm" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${ic('external-link', 14)} Open document<span class="sr"> for ${esc(note.title)} (opens in a new tab)</span></a></div>` : ''}
          </div>`
              : ''
          }
        </article>`;
          })
          .join('') || '<div class="muted">No notes yet</div>'
      }
    </div>
  </div>`;
}

export function projectNoteModal(p, note, header) {
  return `${header(note ? 'Edit note' : 'Add note', esc(p?.name))}
    <form class="modal-b" id="project-note-form" data-submit="submitProjectNote">
      <div class="field"><label class="label" for="note-title">Title</label><input class="input" id="note-title" value="${esc(note?.title)}" required autofocus></div>
      <div class="field"><label class="label" for="note-body">Note (optional)</label><textarea class="textarea" id="note-body" rows="6">\n${esc(note?.body)}</textarea></div>
      <div class="field"><label class="label" for="note-url">Document URL (optional)</label><input class="input" id="note-url" type="url" value="${esc(note?.url)}" placeholder="https://"></div>
    </form>
    <div class="modal-f">
      <span class="sp"></span><button class="btn btn-secondary" data-a="closeModal">Cancel</button>
      <button class="btn btn-primary" type="submit" form="project-note-form">${note ? 'Save' : 'Add note'}</button>
    </div>`;
}
