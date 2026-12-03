/* ---------- WORKSPACE TASKS ---------- */
import { ic } from '../core/icons.js';
import { D, S, allTasks, canSee, visibleProjects } from '../core/store.js';
import { equalStateValue } from '../core/merge.js';
import { workspaceViewDraft, workspaceViewKey, workspaceViewSettings, workspaceViews } from '../core/workspace-views.js';
import { esc } from '../core/utils.js';
import { applyView, groupTasks, viewOf, viewToolbar, visibleBoardTasks } from '../shell/view-engine.js';
import { listHtml } from '../components/task-list.js';
import { boardHtml } from '../views/board.js';
import { tableHtml } from '../views/table.js';

export const activeWorkspaceView = () => workspaceViews(D(), S.ui.workspace).find(view => S.ui.params.tab === workspaceViewKey(view.id));

export function tasksView() {
  const saved = activeWorkspaceView();
  const key = saved ? workspaceViewKey(saved.id) : 'tasks';
  const v = viewOf(key);
  const mode = v.mode || 'list';
  const ts = (mode === 'board' ? visibleBoardTasks : applyView)(allTasks(), v);
  const groups = mode === 'board' || mode === 'table' ? null : groupTasks(ts, v.group);
  return { key, mode, ts, groups, saved };
}

export function pageTasks() {
  const { key, mode, ts, groups, saved } = tasksView();
  const draft = saved && S.views[key];
  const modified = draft && !equalStateValue(workspaceViewSettings(draft), workspaceViewSettings(workspaceViewDraft(saved)));
  const right = `<div class="seg">${[
    ['list', 'List', 'list'],
    ['board', 'Board', 'square-kanban'],
    ['table', 'Table', 'table-2'],
  ]
    .map(
      ([k, n, i]) =>
        `<button class="${mode === k ? 'on' : ''}" data-a="setViewMode" data-key="${key}" data-v="${k}">${ic(i, 13)}<span class="hide-m">${n}</span></button>`,
    )
    .join('')}</div>`;
  let body;
  if (mode === 'board') body = boardHtml(ts, key, {});
  else if (mode === 'table') body = tableHtml(ts, key);
  else body = `<div class="list-wrap">${listHtml(groups, key, { cols: ['status', 'assignee', 'priority', 'due', 'project'] })}</div>`;
  return `<div class="page flush">
    <div class="ph"><div><h1>Tasks</h1><p>Every task across ${visibleProjects().filter(canSee).length} projects.</p></div><div class="acts"><button class="btn btn-primary" data-a="newTask">${ic('plus', 14)}New task</button></div></div>
    <nav class="tabs" aria-label="Tasks views">
      <button class="tab ${saved ? '' : 'on'}" ${saved ? '' : 'aria-current="page"'} data-a="go" data-r="tasks">Tasks</button>
      ${workspaceViews(D(), S.ui.workspace)
        .map(
          view =>
            `<button class="tab ${view === saved ? 'on' : ''}" ${view === saved ? 'aria-current="page"' : ''} data-a="go" data-r="tasks" data-tab="${esc(workspaceViewKey(view.id))}">${esc(view.name)}${view === saved && modified ? ' <span class="faint">Modified</span>' : ''}</button>`,
        )
        .join('')}
      <button class="tab" data-a="saveWorkspaceView">${ic('plus', 14)}Save as new view</button>
    </nav>
    ${
      saved
        ? `<div class="toolbar" role="toolbar" aria-label="Saved view actions">
      <button class="btn btn-ghost" data-a="updateWorkspaceView" ${modified ? '' : 'disabled'}>Update view</button>
      <button class="btn btn-ghost" data-a="revertWorkspaceView" ${modified ? '' : 'disabled'}>Revert to saved</button>
      <button class="btn btn-ghost" data-a="renameWorkspaceView">Rename</button>
      <button class="btn btn-ghost" data-a="deleteWorkspaceView">Delete</button>
    </div>`
        : ''
    }
    ${viewToolbar(key, { right, cols: mode === 'table', group: mode !== 'board' })}
    ${body}
  </div>`;
}
