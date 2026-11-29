/* =====================================================================
   SETTINGS · AUTH · ONBOARDING · DESIGN SYSTEM · SYSTEM STATES
   ===================================================================== */
import { dOff, esc, fmtDate } from '../core/utils.js';
import { ic, wsLogo } from '../core/icons.js';
import { D, S, me } from '../core/store.js';
import { av, pIcon, prIcon } from '../ui/helpers.js';
import { LABEL_COLORS, PRIOS, sameLabel } from '../core/constants.js';
import { labelList } from '../core/labels.js';
import { MAX_WEIGHT } from '../core/priorities.js';
import { runnerPaused, runnerStatus } from '../core/runner.js';
import { accessPanel, teamsGrid } from './members.js';
import { page404 } from './errors.js';
import { SHORTCUTS } from '../overlays/modals.js';

export const SET_NAV = [
  [
    'General',
    [
      ['workspace', 'Workspace', 'building-2'],
      ['appearance', 'Appearance', 'palette'],
      ['datetime', 'Date & time', 'clock'],
    ],
  ],
  [
    'Workspace',
    [
      ['members', 'Members', 'users'],
      ['teams', 'Teams', 'users-round'],
      ['projects', 'Projects', 'folder-kanban'],
      ['priorities', 'Priorities', 'signal-high'],
      ['labels', 'Labels', 'tag'],
      ['permissions', 'Access & automations', 'shield'],
    ],
  ],
  [
    'Personal',
    [
      ['profile', 'Profile', 'user'],
      ['preferences', 'Preferences', 'sliders-horizontal'],
      ['shortcuts', 'Keyboard shortcuts', 'keyboard'],
    ],
  ],
];
const RUNNER_LOOK = {
  running: ['Running', 'circle-play', 'The runner picks up agent-ready tasks.'],
  pausing: ['Pausing', 'loader', 'The runner finishes the stage it is on, saves it, then stops. It starts nothing new.'],
  paused: ['Paused', 'circle-pause', 'The runner has stopped at a stage boundary and claims nothing. Saved progress continues when you resume.'],
  resuming: ['Resuming', 'loader', 'The runner continues on its next tick, within a minute.'],
};
// The workspace-wide pause (src/core/runner.js): the confirmed state, and the request still being saved, if any.
function runnerPanel() {
  const [label, icon, hint] = RUNNER_LOOK[runnerStatus(D())];
  const pending = S.ui.runnerSave;
  const paused = runnerPaused(D());
  const button = `<button class="btn btn-secondary btn-sm" data-a="runnerPause" data-v="${paused ? 'resume' : 'pause'}" ${pending?.state === 'saving' ? 'disabled' : ''}>${ic(paused ? 'play' : 'pause', 13)}${paused ? 'Resume runner' : 'Pause runner'}</button>`;
  const note =
    pending?.state === 'saving'
      ? '<span class="faint" role="status">Saving…</span>'
      : pending?.state === 'error'
        ? `<span class="err" role="alert">${ic('circle-alert', 12)}Not saved: ${esc(pending.error)}</span>`
        : '';
  return srow(`<span class="row" style="gap:6px" role="status">${ic(icon, 14)}${label}</span>`, hint, `${note}${button}`);
}
export function srow(t, d, ctl) {
  return `<div class="srow"><div><div class="t">${t}</div>${d ? `<div class="d">${d}</div>` : ''}</div><div class="row">${ctl}</div></div>`;
}
export const tog = (k, on, src = 'pref') =>
  `<input type="checkbox" class="toggle" data-in="${src}Toggle" data-k="${k}" ${on ? 'checked' : ''} aria-label="${k}">`;
export const sel = (k, opts, v) =>
  `<select class="select" style="width:auto;min-width:180px" data-in="prefSel" data-k="${k}" aria-label="${k}">${opts
    .map(o => {
      const [val, n] = Array.isArray(o) ? o : [o, o];
      return `<option value="${val}" ${String(v) === String(val) ? 'selected' : ''}>${n}</option>`;
    })
    .join('')}</select>`;
export function pageSettings() {
  const sec = S.ui.params.sec || S.ui.settings || 'appearance';
  const title = SET_NAV.flatMap(g => g[1]).find(x => x[0] === sec) || ['appearance', 'Appearance'];
  return `<div class="set">
    <nav class="set-nav" aria-label="Settings">${SET_NAV.map(([g, items]) => `<div class="gh">${g}</div>${items.map(([k, n, i]) => `<button class="sitem ${sec === k ? 'on' : ''}" data-a="go" data-r="settings" data-sec="${k}">${ic(i, 15)}<span>${n}</span></button>`).join('')}`).join('')}</nav>
    <div class="set-body" data-keep="set:${sec}"><div class="set-in">${settingsBody(sec, title[1])}</div></div>
  </div>`;
}
export function settingsBody(sec, title) {
  const P = S.prefs;
  const d = D();
  const H = lead => `<h1>${title}</h1><p class="lead">${lead}</p>`;
  switch (sec) {
    case 'workspace':
      return (
        H('Your workspace name, address, and identity.') +
        `
      <form data-submit="saveWorkspace">
      <div class="sblock" style="margin-top:0"><div class="row" style="gap:14px;margin-bottom:18px">${wsLogo(d.ws, 52)}<div><div class="label" style="margin-bottom:6px">Workspace icon</div><div class="swatches">${['#2F2E2A', '#5A67D8', '#3B82C4', '#23918A', '#C54B78', '#C48A1E'].map(c => `<button type="button" class="sw ${d.ws.c === c ? 'on' : ''}" style="--c:${c};width:22px;height:22px" data-a="wsColor" data-v="${c}" aria-label="Color ${c}"></button>`).join('')}</div></div></div>
      <div class="col" style="gap:14px;max-width:440px"><div class="field"><label class="label" for="ws-name">Workspace name</label><input class="input" id="ws-name" value="${esc(d.ws.name)}"></div>
      <div><button class="btn btn-primary" data-a="saveWorkspace" id="ws-save">Save changes</button></div></div></div></form>`
      );
    case 'appearance':
      return (
        H('Customize how Gr8r looks on this device.') +
        `
      <div class="sblock" style="margin-top:0"><h2>Theme</h2><div class="themecards" style="margin-top:12px" role="radiogroup" aria-label="Theme">${[
        ['light', 'Light'],
        ['dark', 'Dark'],
        ['system', 'System'],
      ]
        .map(([k, n]) => {
          const L = { bg: '#FBFAF8', s: '#F2F1EE', t: '#1D1C1A', b: '#E3E1DC', a: '#4B5BD6' },
            Dk = { bg: '#1D1D1C', s: '#151514', t: '#ECEAE5', b: '#333230', a: '#8E9AF3' };
          const pv = c =>
            `<div class="s" style="background:${c.s}"><i style="background:${c.b};width:70%"></i><i style="background:${c.a};width:55%"></i><i style="background:${c.b};width:80%"></i><i style="background:${c.b};width:60%"></i></div><div class="m" style="background:${c.bg}"><i style="background:${c.t};width:45%;height:7px"></i><i style="background:${c.b}"></i><i style="background:${c.b};width:80%"></i><i style="background:${c.a};width:30%;height:10px;margin-top:4px"></i></div>`;
          return `<button class="tcard ${P.theme === k ? 'on' : ''}" role="radio" aria-checked="${P.theme === k}" data-a="setTheme" data-v="${k}"><div class="tprev" style="${k === 'system' ? 'grid-template-columns:1fr 1fr;display:grid' : ''}">${k === 'system' ? `<div style="display:grid;grid-template-columns:30% 1fr">${pv(L)}</div><div style="display:grid;grid-template-columns:30% 1fr">${pv(Dk)}</div>` : pv(k === 'light' ? L : Dk)}</div><span class="row" style="font-weight:500;font-size:13px;gap:6px">${ic(k === 'light' ? 'sun' : k === 'dark' ? 'moon' : 'monitor', 14)}${n}${P.theme === k ? `<span class="sp"></span><span style="color:var(--accent)">${ic('circle-check', 15)}</span>` : ''}</span></button>`;
        })
        .join('')}</div></div>
      <div class="sblock"><h2>Accent color</h2>${srow(
        'Accent',
        'Used for primary buttons, focus rings, and selection.',
        `<div class="swatches" role="radiogroup" aria-label="Accent color">${[
          ['indigo', '#4B5BD6'],
          ['blue', '#2F6CD4'],
          ['violet', '#7348CC'],
          ['teal', '#1A7F7A'],
          ['rose', '#B93D68'],
          ['graphite', '#34332F'],
        ]
          .map(
            ([k, c]) =>
              `<button class="sw ${P.accent === k ? 'on' : ''}" style="--c:${c}" role="radio" aria-checked="${P.accent === k}" data-a="setPref" data-k="accent" data-v="${k}" aria-label="${k}" data-tip="${k[0].toUpperCase() + k.slice(1)}">${P.accent === k ? ic('check', 13) : ''}</button>`,
          )
          .join('')}</div>`,
      )}</div>
      <div class="sblock"><h2>Density</h2>
        ${srow('Sidebar density', 'Compact fits more projects on screen.', `<div class="seg">${['comfortable', 'compact'].map(k => `<button class="${P.side === k ? 'on' : ''}" data-a="setPref" data-k="side" data-v="${k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>`)}
        ${srow('Task display', 'Row height in lists and card padding on boards.', `<div class="seg">${['comfortable', 'compact'].map(k => `<button class="${P.density === k ? 'on' : ''}" data-a="setPref" data-k="density" data-v="${k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}</div>`)}
        ${srow(
          'Motion',
          'Reduce animations for drawers, modals, and transitions.',
          sel(
            'motion',
            [
              ['system', 'Follow system'],
              ['reduce', 'Reduce motion'],
            ],
            P.motion,
          ),
        )}
      </div>`
      );
    case 'datetime':
      return (
        H('How dates and times appear across the workspace.') +
        srow(
          'Date format',
          `Preview: <b>${fmtDate(dOff(8))}</b>`,
          sel(
            'dateFmt',
            [
              ['MMM d', 'Oct 1'],
              ['d/M', '1/10'],
              ['M/d', '10/1'],
              ['yyyy-MM-dd', '2026-10-01'],
            ],
            P.dateFmt,
          ),
        ) +
        srow(
          'Start week on',
          'Affects calendars and the timeline.',
          sel(
            'weekStart',
            [
              ['1', 'Monday'],
              ['0', 'Sunday'],
              ['6', 'Saturday'],
            ],
            P.weekStart,
          ),
        )
      );
    case 'members':
      return (
        H(`${d.members.length} people have access to ${esc(d.ws.name)}.`) +
        `<div class="row" style="margin-bottom:12px"><button class="btn btn-primary" data-a="invite">${ic('user-plus', 14)}Add member</button><button class="btn btn-secondary" data-a="go" data-r="members">Open member directory</button></div>
      <div class="panel" style="overflow:hidden">${d.members.map(m => `<div class="mini" style="min-height:52px;cursor:default" data-ctx="member" data-id="${m.id}">${av(m.id, 'md', false)}<div class="grow"><div style="font-weight:500">${esc(m.name)}</div><div class="faint" style="font-size:12px">${esc(m.email)}</div></div>${m.status === 'invited' ? '<span class="badge amber">Invited</span>' : ''}${m.role === 'Owner' ? `<span class="pillbtn">${ic('crown', 13)}Owner</span>` : `<button class="pillbtn bordered" data-a="pop" data-pop="role" data-id="${m.id}">${m.role}${ic('chevron-down', 12)}</button>`}<button class="ibtn ibtn-sm" data-a="ctxBtn" data-ctx="member" data-id="${m.id}" aria-label="Options">${ic('ellipsis', 14)}</button></div>`).join('')}</div>`
      );
    case 'teams':
      return H('Teams group people and projects.') + teamsGrid();
    case 'projects': {
      const arch = d.projects.filter(p => p.archived);
      return (
        H('Defaults for new projects and archived work.') +
        srow(
          'Default project view',
          'The tab that opens when you open a project.',
          sel(
            'defaultTab',
            [
              ['board', 'Board'],
              ['list', 'List'],
              ['table', 'Table'],
              ['overview', 'Overview'],
              ['timeline', 'Timeline'],
            ],
            P.defaultTab || 'board',
          ),
        ) +
        srow('Show completed tasks on boards', '', tog('showDoneBoard', P.showDoneBoard !== false)) +
        `<div class="sblock"><h2>Archived projects</h2>${arch.length ? arch.map(p => `<div class="srow"><div class="row">${pIcon(p, '', 14)}<b style="font-weight:500">${esc(p.name)}</b></div><div class="row"><button class="btn btn-secondary btn-sm" data-a="restoreProject" data-id="${p.id}">Restore</button><button class="btn btn-danger-ghost btn-sm" data-a="delProject" data-id="${p.id}">Delete</button></div></div>`).join('') : `<p class="faint" style="padding:12px 0">No archived projects. Archived projects are hidden from the sidebar but keep all their tasks.</p>`}<div style="margin-top:12px"><button class="btn btn-secondary btn-sm" data-a="go" data-r="archive">${ic('archive', 13)}Open archive</button></div></div>`
      );
    }
    case 'priorities': {
      const used = id => d.tasks.filter(t => (t.priority || 'none') === id).length;
      const weights = cur => {
        const ws = [...new Set([...Array.from({ length: 9 }, (_, i) => i + 1), cur])].filter(Boolean).sort((a, b) => a - b);
        return ws.map(w => `<option value="${w}" ${w === cur ? 'selected' : ''}>Weight ${w}</option>`).join('');
      };
      return (
        H('Rank how pressing work is. Levels sort by weight, highest first, and draw more bars as they rank higher.') +
        `<div class="panel" style="overflow:hidden">${PRIOS.map(p => {
          const n = used(p.id);
          const name = esc(p.name);
          return `<div class="mini edrow" style="cursor:default;gap:12px"><span style="width:20px;display:flex;justify-content:center">${prIcon(p.id)}</span>
          <input class="input grow" value="${name}" maxlength="40" aria-label="Name of ${name}" data-blur="prioName" data-id="${p.id}" data-orig="${name}">
          ${p.id === 'none' ? `<span class="faint" style="min-width:104px;font-size:13px">Always weight 0</span>` : `<select class="select" style="width:auto;min-width:104px" aria-label="Weight of ${name}" data-in="prioWeight" data-id="${p.id}">${weights(p.w)}</select>`}
          <span class="faint" style="min-width:64px;text-align:right;font-size:12px">${n} task${n === 1 ? '' : 's'}</span>
          ${p.id === 'none' ? `<span style="width:30px"></span>` : `<button class="ibtn ibtn-sm" data-a="delPriority" data-id="${p.id}" aria-label="Delete ${name}">${ic('trash-2', 14)}</button>`}</div>`;
        }).join('')}</div>
      <form data-submit="addPriority" class="sblock"><h2>Add a level</h2><div class="row" style="gap:10px;margin-top:12px"><input class="input grow" id="prio-name" placeholder="Name, e.g. Blocker" maxlength="40" aria-label="New level name"><select class="select" id="prio-w" style="width:auto;min-width:104px" aria-label="New level weight">${weights(3)}</select><button class="btn btn-primary">Add level</button></div><p class="hint" style="margin-top:8px">Weights go up to ${MAX_WEIGHT}. Deleting a level moves its tasks to No priority.</p></form>`
      );
    }
    case 'labels': {
      const used = id => d.tasks.filter(t => (t.labels || []).some(l => sameLabel(l, id))).length;
      const colors = cur => LABEL_COLORS.map(c => `<option value="${c}" ${c === cur ? 'selected' : ''}>${c[0].toUpperCase() + c.slice(1)}</option>`).join('');
      return (
        H('Tag tasks across projects. Renaming a label keeps it on its tasks; deleting one takes it off them.') +
        `<div class="panel" style="overflow:hidden">${labelList(d)
          .map(l => {
            const n = used(l.id);
            const name = esc(l.name);
            return `<div class="mini edrow" style="cursor:default;gap:12px"><span class="pdot" style="--c:var(--${l.color});margin:0 6px"></span>
          <input class="input grow" value="${name}" maxlength="40" aria-label="Name of ${name}" data-blur="labelName" data-id="${esc(l.id)}" data-orig="${name}">
          <select class="select" style="width:auto;min-width:104px" aria-label="Colour of ${name}" data-in="labelColor" data-id="${esc(l.id)}">${colors(l.color)}</select>
          <span class="faint" style="min-width:64px;text-align:right;font-size:12px">${n} task${n === 1 ? '' : 's'}</span>
          <button class="ibtn ibtn-sm" data-a="delLabel" data-id="${esc(l.id)}" aria-label="Delete ${name}">${ic('trash-2', 14)}</button></div>`;
          })
          .join('')}</div>
      <form data-submit="addLabel" class="sblock"><h2>Add a label</h2><div class="row" style="gap:10px;margin-top:12px"><input class="input grow" id="label-name" placeholder="Name, e.g. Chore" maxlength="40" aria-label="New label name"><select class="select" id="label-color" style="width:auto;min-width:104px" aria-label="New label colour">${colors('gray')}</select><button class="btn btn-primary">Add label</button></div><p class="hint" style="margin-top:8px">Labels typed onto tasks through the CLI or API show up here too.</p></form>`
      );
    }
    case 'permissions':
      return (
        H('Who works in this workspace and how automation acts.') +
        `<div class="sblock" style="margin-top:0"><h2>Agent runner</h2>${runnerPanel()}</div><div class="sblock"><div style="margin-top:12px">${accessPanel()}</div></div>`
      );
    case 'profile': {
      const err = S.ui.errors.pname2;
      return (
        H('How you appear to others in the workspace.') +
        `<form data-submit="saveProfile" class="col" style="gap:16px;max-width:440px">
      <div class="row" style="gap:14px">${av(d.me, 'xl', false)}<div><div class="label" style="margin-bottom:6px">Avatar color</div><div class="swatches">${['#5A67D8', '#C54B78', '#3B82C4', '#23918A', '#C48A1E', '#8662C9'].map(c => `<button type="button" class="sw ${me().c === c ? 'on' : ''}" style="--c:${c};width:22px;height:22px" data-a="avColor" data-v="${c}" aria-label="Color"></button>`).join('')}</div></div></div>
      <div class="field"><label class="label" for="pf-name">Full name</label><input class="input ${err ? 'is-error' : ''}" id="pf-name" value="${esc(P.name)}">${err ? `<span class="err">${ic('circle-alert', 12)}${err}</span>` : ''}</div>
      <div class="field"><label class="label" for="pf-title">Title</label><input class="input" id="pf-title" value="${esc(P.title)}"></div>
      <div class="field"><label class="label" for="pf-email">Email</label><input class="input" id="pf-email" value="${esc(me().email)}" disabled><span class="hint">Contact a workspace owner to change your sign-in email.</span></div>
      <div><button class="btn btn-primary" data-a="saveProfile" id="pf-save">Save profile</button></div></form>`
      );
    }
    case 'preferences':
      return (
        H('Personal defaults for how you work.') +
        srow(
          'Open on launch',
          'The page you see when Gr8r opens.',
          sel(
            'home',
            [
              ['home', 'Home'],
              ['mytasks', 'My Tasks'],
              ['inbox', 'Inbox'],
            ],
            P.home,
          ),
        ) +
        srow(
          'Open tasks in',
          'Side panel keeps your place in the list.',
          sel(
            'openTasks',
            [
              ['drawer', 'Side panel'],
              ['full', 'Full page'],
            ],
            P.openTasks,
          ),
        ) +
        srow('Confirm before deleting tasks', '', tog('confirmDel', P.confirmDel !== false))
      );
    case 'shortcuts':
      return (
        H('Move faster with the keyboard.') +
        SHORTCUTS.map(
          ([g, list]) =>
            `<div class="sblock" style="margin-top:18px"><h2>${g}</h2>${list.map(([n, k]) => `<div class="srow" style="padding:9px 0"><span>${n}</span><span class="row" style="gap:4px">${k.map((x, i) => `${i && k[0] === 'G' ? '<span class="faint" style="font-size:11px">then</span>' : ''}<kbd>${x}</kbd>`).join('')}</span></div>`).join('')}</div>`,
        ).join('')
      );
  }
  return page404();
}
