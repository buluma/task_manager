/* ---------- drag & drop ---------- */
import { $, $$, addD, diffD, fmtDate, iso, parse } from '../core/utils.js';
import { PR, ST } from '../core/constants.js';
import { D, S, proj, save, task } from '../core/store.js';
import { mutate, toast } from '../ui/toast.js';
import { fxSet, render } from '../shell/render.js';
import { editView, viewOf } from '../shell/view-engine.js';
import { beforeOf, drawnOrders, dropOrders, forceManual, isManual } from '../core/reorder.js';
import { drawerWidth } from '../core/drawer.js';
import { DBL, applyPatch, updateTask } from './actions.js';

export let DRAG = null;
export function clearDropMarks() {
  $$('.drop-line').forEach(x => x.remove());
  $$('.over').forEach(x => x.classList.remove('over'));
  $$('.drop-before,.drop-after').forEach(x => x.classList.remove('drop-before', 'drop-after'));
  $$('.dragging').forEach(x => x.classList.remove('dragging'));
}
document.addEventListener('dragstart', e => {
  const card = e.target.closest?.('[data-drag-card]'),
    row = e.target.closest?.('[data-drag-row]'),
    cal = e.target.closest?.('[data-drag-cal]'),
    sp = e.target.closest?.('[data-drag-proj]');
  const el = card || row || cal || sp;
  if (!el) return;
  DRAG = card
    ? { type: 'card', id: card.dataset.dragCard }
    : row
      ? { type: 'row', id: row.dataset.dragRow }
      : cal
        ? { type: 'cal', id: cal.dataset.dragCal }
        : { type: 'proj', id: sp.dataset.dragProj };
  e.dataTransfer.effectAllowed = 'move';
  try {
    e.dataTransfer.setData('text/plain', DRAG.id);
  } catch {
    /* not supported here; safe to skip */
  }
  const vis = row ? row.closest('.trow') : el;
  if (row)
    try {
      e.dataTransfer.setDragImage(vis, 20, 18);
    } catch {
      /* not supported here; safe to skip */
    }
  S.ui.pop = null;
  setTimeout(() => vis.classList.add('dragging'), 0);
});
document.addEventListener('dragend', () => {
  DRAG = null;
  clearDropMarks();
});
document.addEventListener('dragover', e => {
  if (!DRAG) return;
  if (DRAG.type === 'card') {
    const col = e.target.closest('[data-drop-col]');
    if (!col) return;
    e.preventDefault();
    $$('.bcol.over').forEach(x => x !== col && x.classList.remove('over'));
    col.classList.add('over');
    DRAG.col = col.dataset.dropCol;
    DRAG.before = null;
    const body = col.querySelector('[data-col-body]');
    /* a collapsed column has no cards to aim between: the card goes to its bottom */
    if (!body) {
      $('.drop-line')?.remove();
      return;
    }
    const cards = [...body.querySelectorAll('.kcard:not(.dragging)')];
    const after = cards.find(c => {
      const r = c.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    let line = $('.drop-line');
    if (!line) {
      line = document.createElement('div');
      line.className = 'drop-line';
    }
    const ref = after || body.querySelector('.addcard, .composer');
    if (line.nextSibling !== ref || line.parentNode !== body) body.insertBefore(line, ref);
    DRAG.before = after ? after.dataset.dragCard : null;
  } else if (DRAG.type === 'row') {
    const row = e.target.closest('.trow[data-task-row]');
    if (!row || row.dataset.taskRow === DRAG.id) return;
    e.preventDefault();
    const r = row.getBoundingClientRect();
    const before = e.clientY < r.top + r.height / 2;
    $$('.drop-before,.drop-after').forEach(x => x.classList.remove('drop-before', 'drop-after'));
    row.classList.add(before ? 'drop-before' : 'drop-after');
    DRAG.target = row.dataset.taskRow;
    DRAG.pos = before ? 'before' : 'after';
    DRAG.group = row.dataset.group;
    DRAG.lkey = row.dataset.lkey;
  } else if (DRAG.type === 'cal') {
    const day = e.target.closest('[data-drop-day]');
    if (!day) return;
    e.preventDefault();
    $$('.over').forEach(x => x !== day && x.classList.remove('over'));
    day.classList.add('over');
    DRAG.day = day.dataset.dropDay;
  } else if (DRAG.type === 'proj') {
    const it = e.target.closest('[data-proj-drop]');
    if (!it) return;
    e.preventDefault();
    $$('.drop-before').forEach(x => x.classList.remove('drop-before'));
    it.querySelector('.sitem')?.classList.add('drop-before');
    DRAG.before = it.dataset.projDrop;
  }
});
document.addEventListener('drop', e => {
  if (!DRAG) return;
  e.preventDefault();
  const d = DRAG;
  DRAG = null;
  clearDropMarks();
  if (d.type === 'card' && d.col) {
    const t = task(d.id);
    const moved = t.status !== d.col;
    /* the view and the cards as drawn come from the column dropped on, read now rather than kept from dragover */
    const colEl = e.target.closest?.('[data-drop-col]');
    const here = colEl && colEl.dataset.dropCol === d.col && colEl.querySelector('[data-col-body]') ? colEl : null;
    const v = here?.dataset.key ? viewOf(here.dataset.key) : null;
    const manual = v && isManual(v);
    let orders;
    /* a reorder inside the column, or a drop into one already drawn in manual order, keeps the sequence on
       screen; moving across columns under another sort is a status change and leaves the sort alone */
    if (here && (!moved || manual)) {
      const orderOf = id => task(id)?.order;
      const shown = col => [...col.querySelectorAll('[data-drag-card]')].map(c => c.dataset.dragCard);
      orders = dropOrders(shown(here), t.id, d.before, orderOf);
      if (!orders) return;
      /* this drop switches the board to Manual: the other open columns keep the sequence they are drawn in rather than
         jumping to their stored order (a collapsed one draws no cards to read) */
      if (v && !moved && !manual)
        for (const col of here.closest('.board')?.querySelectorAll('.bcol[data-drop-col]') || [])
          if (col !== here && col.querySelector('[data-col-body]')) Object.assign(orders, drawnOrders(shown(col), orderOf));
    } else {
      const colTs = D()
        .tasks.filter(x => x.status === d.col && x.id !== t.id && !x.archived)
        .sort((a, b) => a.order - b.order);
      let order;
      if (d.before) {
        const i = colTs.findIndex(x => x.id === d.before);
        const prev = colTs[i - 1];
        const nx = colTs[i];
        order = prev ? (prev.order + nx.order) / 2 : nx.order - 1;
      } else order = colTs.length ? colTs[colTs.length - 1].order + 1 : t.order;
      orders = { [t.id]: order };
    }
    let switched = false;
    fxSet({ moved: t.id });
    mutate(() => {
      for (const [id, o] of Object.entries(orders)) {
        const x = task(id);
        if (x && x.order !== o) x.order = o;
      }
      if (moved) applyPatch(t, { status: d.col });
      if (v && !moved && !manual) switched = forceManual(editView(here.dataset.key));
    });
    if (switched) toast('Sorted manually to keep your order', { kind: 'info', ms: 2200 });
    if (moved) toast(`Moved “${t.title}” to ${ST[d.col].name}`, { ms: 2200 });
  } else if (d.type === 'row' && d.target) {
    const t = task(d.id);
    const key = d.lkey;
    const v = key ? viewOf(key) : null;
    /* the rows as drawn, across every group of the list dropped on, so the sequence on screen is what's kept */
    const list = e.target.closest?.('.tlist');
    if (!list) return;
    const shown = [...list.querySelectorAll('[data-task-row]')].map(r => r.dataset.taskRow);
    const orders = dropOrders(shown, t.id, beforeOf(shown, t.id, d.target, d.pos), id => task(id)?.order);
    const patch = {};
    if (v && d.group) {
      const g = v.group;
      if (g === 'status' && ST[d.group]) patch.status = d.group;
      if (g === 'priority' && PR[d.group]) patch.priority = d.group;
      if (g === 'assignee') patch.assignee = d.group === 'none' ? null : d.group;
      if (g === 'project' && proj(d.group)) patch.project = d.group;
    }
    if (!orders && Object.keys(patch).every(k => t[k] === patch[k])) return;
    let switched = false;
    mutate(() => {
      for (const [id, o] of Object.entries(orders || {})) {
        const x = task(id);
        if (x && x.order !== o) x.order = o;
      }
      applyPatch(t, patch);
      if (v && !isManual(v)) switched = forceManual(editView(key));
    });
    if (switched) toast('Sorted manually to keep your order', { kind: 'info', ms: 2200 });
  } else if (d.type === 'cal' && d.day) {
    const t = task(d.id);
    if (t.due === d.day) return;
    const len = t.start && t.due ? diffD(parse(t.due), parse(t.start)) : null;
    fxSet({ moved: t.id });
    updateTask(t.id, { due: d.day, ...(len != null ? { start: iso(addD(parse(d.day), -len)) } : {}) });
    toast(`Rescheduled “${t.title}” to ${fmtDate(d.day)}`, { ms: 2200 });
  } else if (d.type === 'proj' && d.before && d.before !== d.id) {
    const o = D().projOrder.filter(x => x !== d.id);
    o.splice(o.indexOf(d.before), 0, d.id);
    D().projOrder = o;
    save();
    render();
  }
});

/* Sets the task drawer's width while it is dragged or nudged, without a redraw; `keep` saves it as this device's pref. */
export function setDrawerW(grip, want, keep) {
  const w = drawerWidth(want, innerWidth);
  grip.closest('.drawer').style.setProperty('--drawer-w', w + 'px');
  grip.setAttribute('aria-valuenow', w);
  if (keep) {
    S.prefs.drawerW = w;
    save();
  }
}

DBL.resetDrawerW = () => {
  S.prefs.drawerW = null;
  save();
  render();
};

/* timeline bar drag + table column resize + task drawer resize (pointer events) */
document.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  const grip = e.target.closest?.('[data-drawer-rsz]');
  if (grip) {
    e.preventDefault();
    grip.setPointerCapture?.(e.pointerId);
    grip.classList.add('on');
    // The drawer is pinned to the right, so its width is how far the pointer is from the window's right edge.
    const mv = ev => setDrawerW(grip, innerWidth - ev.clientX, false);
    const up = ev => {
      removeEventListener('pointermove', mv);
      removeEventListener('pointerup', up);
      grip.classList.remove('on');
      setDrawerW(grip, innerWidth - ev.clientX, true);
    };
    addEventListener('pointermove', mv);
    addEventListener('pointerup', up);
    return;
  }
  const rz = e.target.closest?.('[data-rsz]');
  if (rz) {
    e.preventDefault();
    e.stopPropagation();
    const c = rz.dataset.rsz,
      key = rz.dataset.key;
    const col = $(`col[data-col="${c}"]`);
    const tbl = rz.closest('table');
    const w0 = col.getBoundingClientRect().width || parseFloat(col.style.width);
    const tw0 = tbl.getBoundingClientRect().width;
    const x0 = e.clientX;
    rz.classList.add('on');
    const mv = ev => {
      const w = Math.max(64, w0 + ev.clientX - x0);
      col.style.width = w + 'px';
      tbl.style.width = tw0 + w - w0 + 'px';
    };
    const up = ev => {
      removeEventListener('pointermove', mv);
      removeEventListener('pointerup', up);
      editView(key).colW[c] = Math.max(64, Math.round(w0 + ev.clientX - x0));
      save();
      S.ui.justResized = true;
      setTimeout(() => {
        S.ui.justResized = false;
      }, 60);
      render();
    };
    addEventListener('pointermove', mv);
    addEventListener('pointerup', up);
    return;
  }
  const b = e.target.closest?.('[data-bar]');
  if (!b) return;
  const x0 = e.clientX;
  const l0 = parseFloat(b.style.left);
  const dw = +b.dataset.dw;
  let moved = false;
  const mv = ev => {
    const dx = ev.clientX - x0;
    if (Math.abs(dx) > 4) {
      moved = true;
      b.classList.add('dragging');
    }
    if (moved) b.style.left = l0 + Math.round(dx / dw) * dw + 'px';
  };
  const up = ev => {
    removeEventListener('pointermove', mv);
    removeEventListener('pointerup', up);
    if (!moved) return;
    S.ui.suppressClick = true;
    setTimeout(() => {
      S.ui.suppressClick = false;
    }, 60);
    const days = Math.round((ev.clientX - x0) / dw);
    const t = task(b.dataset.bar);
    if (!days) {
      render();
      return;
    }
    updateTask(t.id, { due: iso(addD(parse(t.due), days)), start: t.start ? iso(addD(parse(t.start), days)) : null });
    toast(`Moved “${t.title}” ${Math.abs(days)} day${Math.abs(days) > 1 ? 's' : ''} ${days > 0 ? 'later' : 'earlier'}`, { ms: 2200 });
  };
  addEventListener('pointermove', mv);
  addEventListener('pointerup', up);
});
