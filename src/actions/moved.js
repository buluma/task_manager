/* ---------- tasks moved to closed.json: the read-only view, and reopening one ----------
   Reopening puts the task back in this tab's state as To Do and saves; the server keeps it and drops it from
   closed.json (server/closed.js reconcileSave). */
import { D, save } from '../core/store.js';
import { reopenMoved } from '../core/closed-work.js';
import { closeModal, openModal } from '../overlays/modals.js';
import { forgetMoved, movedTask } from '../ui/moved.js';
import { toast } from '../ui/toast.js';
import { A, asMe } from './actions.js';

A.openMoved = el => openModal({ type: 'moved', key: el.dataset.key });

A.reopenMoved = el => {
  const r = movedTask(el.dataset.key);
  if (!r) return;
  let t;
  try {
    t = reopenMoved(D(), r.task, r.comments, asMe());
  } catch (e) {
    toast(e.message, { kind: 'err' });
    return;
  }
  save();
  forgetMoved();
  closeModal();
  A.openTask({ dataset: { id: t.id }, isConnected: false });
  toast(`${t.key} reopened`);
};
