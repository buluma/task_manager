/* ---------- history retention ----------
   Activity and notifications only ever grew, and the whole state travels on every sync. Activity older than
   ACTIVITY_DAYS and read notifications older than READ_NOTIF_DAYS are dropped; unread notifications stay however
   old, and comments are never pruned. Activity only feeds the history views (feeds, a task's history), so those
   show the last ACTIVITY_DAYS. The server applies this on every write and the app on every save, so both drop the
   same records and a tab does not keep sending back what the server already dropped. */
export const ACTIVITY_DAYS = 90;
export const READ_NOTIF_DAYS = 30;
const DAY = 864e5;

/* Returns how many records it dropped; a list with nothing to drop is left as it was. */
export function pruneHistory(data, now) {
  let dropped = 0;
  const keep = (key, stays) => {
    const list = data[key];
    if (!Array.isArray(list)) return;
    const kept = list.filter(stays);
    if (kept.length === list.length) return;
    dropped += list.length - kept.length;
    data[key] = kept;
  };
  // A record with no date is kept: `undefined < cutoff` is false.
  keep('activity', a => !(a.at < now - ACTIVITY_DAYS * DAY));
  keep('notifs', n => !(n.read && n.at < now - READ_NOTIF_DAYS * DAY));
  return dropped;
}
