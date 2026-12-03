/* ---------- CYCLES ---------- */
import { esc, fmtDate } from '../core/utils.js';
import { ic } from '../core/icons.js';
import { D, S, allTasks, closedHere, currentCycle, isOpen } from '../core/store.js';
import { carriedInto, cycleBreakdown, cycleEnd, cycleStats, pastCycles } from '../core/cycles.js';
import { applyView, viewOf, viewToolbar } from '../shell/view-engine.js';
import { listHtml } from '../components/task-list.js';
import { movedList, movedRows, movedVisible } from '../ui/moved.js';
import { stIcon } from '../ui/helpers.js';

/* Previous cycles shown at first, and how many more each "older" click reveals (S.ui.pastCycles, this tab only). */
export const PAST_STEP = 8;
const range = id => `${fmtDate(id)} – ${fmtDate(cycleEnd(id))}`;

function pastRow(tasks, id, moved) {
  const { total, done, carried } = cycleStats(tasks, id, moved);
  return `<button class="row" data-a="openCycleBreakdown" data-id="${esc(id)}" style="width:100%;text-align:left;gap:12px;padding:8px var(--gutter);border-bottom:1px solid var(--divider);font-size:13px">
    <span class="grow">${esc(range(id))}</span>
    <span class="prog green" style="max-width:120px;flex:none;width:120px"><i style="--p:${total ? done / total : 0}"></i></span>
    <span class="num muted" style="width:90px;text-align:right">${done}/${total} done</span>
    <span class="num faint" style="width:90px;text-align:right">${carried ? `${carried} carried` : ''}</span>
    ${ic('chevron-right', 14)}
  </button>`;
}

export function cycleBreakdownModal({ id }, H) {
  const header = H(`Cycle · ${esc(range(id))}`);
  const result = movedList({ cycle: id });
  let status = '';
  if (result === undefined) status = '<div role="status">Loading closed work…</div>';
  if (result === false)
    status = `<div><p role="alert">Could not load closed work. Showing local tasks only.</p>
      <button class="btn btn-secondary" data-a="retryCycleBreakdown" data-id="${esc(id)}">Retry</button></div>`;

  const tasks = new Map(allTasks().map(t => [t.id, t]));
  const liveIds = new Set(D().tasks.map(t => t.id));
  for (const t of result?.tasks || []) {
    if (!liveIds.has(t.id) && movedVisible(t)) tasks.set(t.id, t);
  }
  const { done, carried } = cycleBreakdown([...tasks.values()], id);
  const section = (label, members) => `<section style="margin-bottom:16px">
    <h3 class="eyebrow">${label} · ${members.length}</h3>
    ${
      members
        .map(t =>
          liveIds.has(t.id)
            ? `<button class="row" style="height:32px;font-size:13px;width:100%;text-align:left;gap:8px" data-a="openTask" data-id="${esc(t.id)}">${stIcon(t.status)}<span class="num faint">${esc(t.key)}</span><span class="grow trunc">${esc(t.title)}</span></button>`
            : movedRows([t]),
        )
        .join('') || '<p class="faint">No tasks</p>'
    }
  </section>`;
  return `${header}<div class="modal-b">${status}${section('Done', done)}${section('Carried forward', carried)}</div>`;
}

export function cyclesView() {
  const key = 'cycles';
  const cur = currentCycle();
  const v = viewOf(key);
  const tasks = allTasks();
  const inCycle = applyView(
    tasks.filter(t => t.cycle === cur && isOpen(t)),
    v,
  );
  const done = applyView(
    tasks.filter(t => t.cycle === cur && !isOpen(t)),
    v,
  );
  const backlog = applyView(
    tasks.filter(t => !t.cycle && isOpen(t)),
    v,
  );
  const me = D().me;
  const groups = [
    { key: 'cycle', name: 'This cycle', html: ic('refresh-cw', 14), tasks: inCycle, set: { cycle: cur, assignee: me } },
    {
      key: 'done',
      name: 'Done',
      html: `<span style="color:var(--green)">${ic('circle-check', 14)}</span>`,
      tasks: done,
      set: { cycle: cur, status: 'done', assignee: me },
      collapsed: true,
    },
    { key: 'backlog', name: 'Backlog', html: ic('inbox', 14), tasks: backlog, set: { status: 'backlog', assignee: me } },
  ];
  return { key, cur, tasks, me, groups };
}

export function pageCycles() {
  const { key, cur, tasks, me, groups } = cyclesView();
  const moved = closedHere(); // tasks closed long ago, counted but no longer in the app's state
  const { total, done: nDone } = cycleStats(tasks, cur, moved);
  const carried = carriedInto(tasks, cur);
  const allPast = pastCycles(tasks, cur, moved);
  const past = allPast.slice(0, S.ui.pastCycles || PAST_STEP);
  const older = allPast.length - past.length;
  return `<div class="page flush">
    <div class="ph"><div><h1>Cycle · ${esc(range(cur))}</h1>
      <p>${nDone} of ${total} done${carried ? ` · ${carried} carried over from earlier` : ''}. Unfinished work rolls into the next cycle automatically.</p></div>
      <div class="acts"><button class="btn btn-secondary" data-a="quickAdd">${ic('zap', 14)}Quick add</button><button class="btn btn-primary" data-a="newTask" data-assignee="${me}">${ic('plus', 14)}New task</button></div></div>
    <div style="padding:0 var(--gutter) 12px"><div class="prog green"><i style="--p:${total ? nDone / total : 0}"></i></div></div>
    ${viewToolbar(key, { group: false })}
    <div class="list-wrap">${listHtml(groups, key, { cols: ['status', 'priority', 'due', 'cycle'], complete: true, drag: false, keepEmpty: true })}</div>
    ${
      past.length
        ? `<div class="eyebrow" style="padding:20px var(--gutter) 6px">Previous cycles</div>${past.map(id => pastRow(tasks, id, moved)).join('')}${
            older
              ? `<button class="btn btn-ghost" style="margin:8px var(--gutter)" data-a="morePastCycles">Show ${Math.min(older, PAST_STEP)} of ${older} older cycle${older === 1 ? '' : 's'}</button>`
              : ''
          }`
        : ''
    }
  </div>`;
}
