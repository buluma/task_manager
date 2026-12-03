/* ---------- tasks moved to closed.json, read from the server ----------
   The server keeps tasks closed long ago in closed.json (server/closed.js), not in the state: GET /api/closed lists
   them by project or text, and GET /api/closed/KEY has one with its comments. Answers are kept a couple of minutes.
   While one is on its way a reader gets undefined (show "Loading…"), and false when the server can't answer. */
import { memberName } from '../core/members.js';
import { ago, esc } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { D, mem, proj, projectHere } from '../core/store.js';
import { render } from '../shell/render.js';
import { stIcon } from './helpers.js';

const TTL = 2 * 60e3;
const cache = new Map(); // url -> { value, until, pending }

function get(url) {
  const hit = cache.get(url);
  if (hit && (hit.pending || hit.until > Date.now())) return hit.value;
  cache.set(url, { value: hit?.value, until: 0, pending: true });
  fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
    .then(r => (r.ok ? r.json() : false))
    .catch(() => false)
    .then(value => {
      cache.set(url, { value, until: Date.now() + TTL });
      render();
    });
  return hit?.value;
}

const listUrl = params => `/api/closed?${new URLSearchParams(params)}`;
export const movedList = params => get(listUrl(params));
export const retryMovedList = params => cache.delete(listUrl(params));
export const movedTask = key => get(`/api/closed/${encodeURIComponent(key)}`);
/* After reopening one, so lists and counts are asked for again. */
export const forgetMoved = () => cache.clear();

export const movedVisible = t => projectHere(proj(t.project));
const plain = html =>
  (html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/* One row per moved task the viewer can see; opens the moved-task view. */
export function movedRows(tasks) {
  return tasks
    .filter(movedVisible)
    .map(
      t =>
        `<button class="row" style="height:32px;font-size:13px;width:100%;text-align:left;gap:8px" data-a="openMoved" data-key="${esc(t.key)}">${stIcon(t.status)}<span class="num faint">${esc(t.key)}</span><span class="grow trunc">${esc(t.title)}</span><span class="faint" style="font-size:12px">${t.closedAt ? esc(ago(t.closedAt)) : ''}</span></button>`,
    )
    .join('');
}

/* "Older closed work" on a project's overview: shown when the project has moved tasks (`n`, from closedOf). */
export function movedPanel(p, n) {
  if (!n) return '';
  const r = movedList({ project: p.id, limit: 50 });
  const body =
    r === undefined
      ? '<span class="faint">Loading…</span>'
      : r === false
        ? '<span class="faint">The server could not list them right now.</span>'
        : movedRows(r.tasks);
  const more =
    r && r.total > r.tasks.length
      ? `<div class="faint" style="font-size:12px;margin-top:6px">Newest ${r.tasks.length} of ${r.total}. Search finds the rest.</div>`
      : '';
  return `<section class="panel"><div class="panel-h"><h2>Older closed work</h2><div class="acts"><span class="faint" style="font-size:12px">${n}</span></div></div><div class="panel-b">${body}${more}</div></section>`;
}

/* The read-only view of one moved task, with Reopen. */
export function movedModal(m, H) {
  const r = movedTask(m.key);
  if (r === undefined) return `${H(esc(m.key))}<div class="modal-b"><span class="faint">Loading…</span></div>`;
  if (!r)
    return `${H(esc(m.key))}<div class="modal-b"><span class="faint">This task is not in the closed archive any more: it may have been reopened.</span></div>`;
  const { task: t, comments } = r;
  const p = proj(t.project);
  const desc = plain(t.desc);
  return `${H(`${esc(t.key)} · ${esc(t.title)}`, `${esc(p?.name || '')} · closed ${t.closedAt ? esc(ago(t.closedAt)) : ''} · kept in the server's closed archive`)}
    <div class="modal-b">
      <div class="row" style="gap:8px;margin-bottom:10px">${stIcon(t.status)}<span>${t.status === 'done' ? 'Done' : 'Cancelled'}</span>${t.assignee ? `<span class="faint">· ${esc(mem(t.assignee)?.name || '')}</span>` : ''}</div>
      ${desc ? `<p style="white-space:pre-wrap;margin:0 0 12px">${esc(desc)}</p>` : ''}
      <div class="eyebrow" style="margin:6px 0">Comments · ${comments.length}</div>
      ${comments.map(c => `<div style="margin-bottom:10px"><div class="faint" style="font-size:12px">${esc(memberName(D(), c.by))} · ${esc(ago(c.at))}</div><div style="white-space:pre-wrap">${esc(c.text)}</div></div>`).join('') || '<span class="faint">No comments</span>'}
    </div>
    <div class="modal-f"><span class="sp"></span><button class="btn btn-secondary" data-a="closeModal">Close</button><button class="btn btn-primary" data-a="reopenMoved" data-key="${esc(t.key)}">${ic('rotate-ccw', 14)}Reopen</button></div>`;
}
