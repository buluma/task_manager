/* =====================================================================
   EVENT WIRING
   ===================================================================== */
import { $$ } from '../core/utils.js';
import { S } from '../core/store.js';
import { render } from '../shell/render.js';
import { selectMenu } from '../ui/select.js';
import { A, BLUR, DBL, IN } from './actions.js';

/* Where the last press started decides whether its click dismisses the task drawer. The click's own target can't:
   a drag that leaves the drawer (selecting text, resizing) or a blur that re-renders the drawer under the pointer sends
   the click to an ancestor outside it, and a label's follow-up click on its control has no press at all. A press while
   a picker or mention list is open only closes that, one layer at a time as Escape does. */
let press = null;
document.addEventListener(
  'pointerdown',
  e => {
    const layer = S.ui.pop || S.ui.mention || selectMenu.el;
    press = layer || e.target.closest?.('.drawer, [data-pop-root], .toast') ? null : { x: e.clientX, y: e.clientY };
  },
  true,
);
/* The drawer is alone on screen: nothing layered over it or inside it that Escape would close first. An open comment
   edit or subtask keeps it open so a stray click never discards it. */
const drawerAlone = () =>
  S.ui.drawer && !S.ui.drawerFull && !S.ui.modals.length && !S.ui.palette && !S.ui.cmtEdit && !S.ui.subOpen && !S.ui.composer && !S.ui.editCell;
document.addEventListener(
  'click',
  e => {
    const pressed = press;
    press = null;
    if (S.ui.suppressClick) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const el = e.target.closest('[data-a]');
    const inPop = e.target.closest('[data-pop-root]');
    const drawer = S.ui.drawer;
    // A keyboard click (detail 0) has no press of its own, and a pointer that moved since its press made a drag, such as
    // a column resize or a text selection, not a click.
    const pointerClick = pressed && e.detail > 0 && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) < 5;
    const outsideDrawer = pointerClick && drawerAlone() && !inPop && !e.target.closest('.drawer');
    // Close after the browser's follow-up click on a label's control has run, and leave the drawer if the action opened
    // another task, a modal or the palette meanwhile.
    const closeLater = () => setTimeout(() => S.ui.drawer === drawer && drawerAlone() && A.closeDrawer());
    let dismissed = false;
    if (S.ui.pop && !inPop) {
      const trig = el && (el.dataset.a === 'pop' || el.dataset.a === 'ctxBtn' || el.dataset.a === 'addFilter');
      if (!trig) {
        S.ui.pop = null;
        dismissed = true;
      }
    }
    if (S.ui.mention && !e.target.closest('.cbox') && !(el && el.dataset.a === 'pickMention')) {
      S.ui.mention = null;
      dismissed = true;
    }
    if (!el) {
      if (dismissed) render();
      if (outsideDrawer) closeLater();
      return;
    }
    if (el.tagName === 'BUTTON' || (el.tagName === 'INPUT' && el.type === 'checkbox' && el.dataset.a)) e.preventDefault();
    const fn = A[el.dataset.a];
    const { route, params } = S.ui;
    if (fn) {
      e.stopPropagation();
      fn(el, e);
    }
    // Opening a task switches the drawer, and navigating leaves it to go(), which keeps it on desktop.
    const navigated = S.ui.route !== route || S.ui.params !== params;
    if (outsideDrawer && el.dataset.a !== 'openTask' && !navigated) closeLater();
  },
  false,
);
document.addEventListener('dblclick', e => {
  const el = e.target.closest('[data-dbl]');
  if (el && DBL[el.dataset.dbl]) DBL[el.dataset.dbl](el, e);
});
document.addEventListener('contextmenu', e => {
  const el = e.target.closest('[data-ctx]');
  if (!el || e.target.closest('input,textarea,[contenteditable]')) return;
  e.preventDefault();
  S.ui.pop = { type: 'ctx', ctx: el.dataset.ctx, id: el.dataset.id, key: el.dataset.key, vid: el.dataset.vid, x: e.clientX, y: e.clientY, top: e.clientY };
  if (el.dataset.ctx === 'column') S.ui.pop.key = el.dataset.key;
  render();
});
export const isChangeEl = el => el.matches('select, input[type=checkbox], input[type=radio], input[type=file], input[type=date]');
document.addEventListener('input', e => {
  const el = e.target;
  if (!el.dataset || !el.dataset.in || isChangeEl(el)) return;
  IN[el.dataset.in]?.(el, e);
});
document.addEventListener('change', e => {
  const el = e.target;
  if (!el.dataset || !el.dataset.in || !isChangeEl(el)) return;
  IN[el.dataset.in]?.(el, e);
});
document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target;
  const n = f.dataset.submit;
  if (n && A[n]) A[n](f, e);
});
document.addEventListener('focusout', e => {
  const el = e.target;
  if (el?.dataset?.blur && BLUR[el.dataset.blur]) BLUR[el.dataset.blur](el);
});
document.addEventListener('mouseover', e => {
  const el = e.target.closest?.('[data-hover-i]');
  if (!el || !S.ui.palette) return;
  const i = +el.dataset.hoverI;
  if (S.ui.palette.hl === i) return;
  S.ui.palette.hl = i;
  $$('.pi.hl').forEach(x => x.classList.remove('hl'));
  el.classList.add('hl');
});
addEventListener('resize', () => {
  if (S.ui.pop) {
    S.ui.pop = null;
    render();
  }
});
try {
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (S.prefs.theme === 'system') render();
  });
} catch {
  /* not supported here; safe to skip */
}
