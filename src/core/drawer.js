/* ---------- task drawer width ----------
   The side panel can be dragged wider or narrower from its left edge. The width is a per-device pref (`drawerW`, in px,
   null for the default), since what fits depends on the screen. It never goes below DRAWER_MIN, and never leaves less
   than DRAWER_ROOM of the page beside it, unless the window is too small for both, when the minimum wins. */
export const DRAWER_W = 620;
export const DRAWER_MIN = 420;
export const DRAWER_ROOM = 240;
/* How far one arrow key press moves the edge. */
export const DRAWER_STEP = 32;

export function drawerWidth(w, viewport) {
  const want = typeof w === 'number' && Number.isFinite(w) ? w : DRAWER_W;
  const max = Math.max(DRAWER_MIN, viewport - DRAWER_ROOM);
  return Math.round(Math.min(max, Math.max(DRAWER_MIN, want)));
}
