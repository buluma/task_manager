/* Members, teams and project milestones. Member and team changes go through src/core/members.js and teams.js, as
   the app's do, under the app's rules: Admin, Member and Guest can be given; the Owner keeps their role and, like
   you, cannot be removed; agents keep the Agent role. The app does not log these changes, so neither does the API.
   Milestones ({ name, date } on a project) have no editor in the app; the API is their only writer. */
import { PCOLORS, TEAMS_SEED } from '../src/core/constants.js';
import { addMembers, removeMember } from '../src/core/members.js';
import { addTeam, removeTeam, setTeamMembers, teamsOf } from '../src/core/teams.js';
import { MilestoneError, addMilestone as addTo, changeMilestone, removeMilestone } from '../src/core/milestones.js';
import { findProject } from './projects.js';
import { ApiError, bad, rand } from './tasks.js';

const ROLES = ['Admin', 'Member', 'Guest'];
const ICON = /^[a-z0-9-]{1,40}$/;
const MAX_NAME = 80;
const MAX_EMAIL_LENGTH = 254;
const newId = prefix => prefix + rand();

function validEmail(email) {
  if (!email || email.length > MAX_EMAIL_LENGTH) return false;
  let at = -1;
  let dot = -1;
  for (let i = 0; i < email.length; i++) {
    const char = email[i];
    if (char.trim() === '') return false;
    if (char === '@') {
      if (at !== -1) return false;
      at = i;
    } else if (char === '.' && at !== -1 && dot === -1) {
      dot = i;
    }
  }
  return at > 0 && dot > at + 1 && dot < email.length - 1;
}

const body = (input, allowed) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('body must be a JSON object');
  for (const k of Object.keys(input)) if (!allowed.includes(k)) throw bad(`unknown field: ${k}`);
  return input;
};
const text = (v, field, { required = true } = {}) => {
  if (typeof v !== 'string' || (required && !v.trim())) throw bad(`${field} must be a non-empty string`);
  if (v.trim().length > MAX_NAME) throw bad(`${field} must be at most ${MAX_NAME} characters`);
  return v.trim();
};
const role = v => {
  if (!ROLES.includes(v)) throw bad(`role must be one of: ${ROLES.join(', ')}`);
  return v;
};

/* ---------- members ---------- */

export const listMembers = data => data.members;

/* By id or email, ignoring case. */
export function findMember(data, ref) {
  const r = String(ref).toLowerCase();
  const m = data.members.find(m => m.id.toLowerCase() === r || (m.email && m.email.toLowerCase() === r));
  if (!m) throw new ApiError(404, `no member ${ref}`);
  return m;
}

/* A team named by id or name ('' or null means none), as stored on a member or project. */
const teamRef = (data, v) => {
  if (v === null || v === '') return '';
  if (typeof v !== 'string') throw bad('team must be a team id or name, or null');
  return findTeam(data, v, () => bad(`unknown team: ${v}`)).id;
};

export function createMembers(data, input) {
  const f = body(input, ['email', 'emails', 'role', 'team']);
  const emails = f.emails ?? (f.email === undefined ? undefined : [f.email]);
  if (!Array.isArray(emails) || !emails.length) throw bad('send email (one address) or emails (a list)');
  const normalizedEmails = emails.map(e => {
    if (typeof e !== 'string' || e.length > MAX_EMAIL_LENGTH || !validEmail(e.trim())) {
      throw bad('each email must be a valid address of at most 254 characters');
    }
    return e.trim();
  });
  const r = f.role === undefined ? 'Member' : role(f.role);
  const team = f.team === undefined ? '' : teamRef(data, f.team);
  return addMembers(data, normalizedEmails, { role: r, team }, newId);
}

export function patchMember(data, ref, input) {
  const f = body(input, ['name', 'title', 'role', 'team']);
  if (!Object.keys(f).length) throw bad('no fields to update');
  const m = findMember(data, ref);
  const out = {};
  if ('name' in f) out.name = text(f.name, 'name');
  if ('title' in f) out.title = text(f.title, 'title', { required: false });
  if ('role' in f && f.role !== m.role) {
    if (m.role === 'Owner') throw bad('the owner keeps the Owner role');
    if (m.agent) throw bad('agents keep the Agent role');
    out.role = role(f.role);
  }
  if ('team' in f) out.team = teamRef(data, f.team);
  return Object.assign(m, out);
}

export function deleteMember(data, ref) {
  const m = findMember(data, ref);
  if (m.role === 'Owner' || m.id === data.me) throw new ApiError(409, `${m.name} is the workspace owner and cannot be removed`);
  removeMember(data, m);
  return m;
}

/* ---------- teams ---------- */

/* Reading never seeds: a workspace without teams shows the defaults the app would create on first use. */
export const listTeams = data => data.teams ?? TEAMS_SEED;

function findTeam(data, ref, missing = () => new ApiError(404, `no team ${ref}`)) {
  const r = String(ref).toLowerCase();
  const t = listTeams(data).find(t => t.id.toLowerCase() === r || t.name.toLowerCase() === r);
  if (!t) throw missing();
  return t;
}

function teamFields(data, f, self) {
  const out = {};
  if ('name' in f) {
    out.name = text(f.name, 'name');
    if (listTeams(data).some(t => t !== self && t.name.toLowerCase() === out.name.toLowerCase())) throw bad(`a team called ${out.name} already exists`);
  }
  if ('desc' in f) out.desc = text(f.desc, 'desc', { required: false });
  if ('icon' in f) {
    if (typeof f.icon !== 'string' || !ICON.test(f.icon)) throw bad('icon must be a Lucide icon name, like "users"');
    out.icon = f.icon;
  }
  if ('color' in f) {
    if (!Object.hasOwn(PCOLORS, f.color)) throw bad(`color must be one of: ${Object.keys(PCOLORS).join(', ')}`);
    out.c = PCOLORS[f.color];
  }
  if ('members' in f) {
    if (!Array.isArray(f.members)) throw bad('members must be a list of member ids');
    out.members = f.members.map(id => {
      const m = data.members.find(m => m.id === id);
      if (!m) throw bad(`unknown member: ${id}`);
      return m.id;
    });
  }
  return out;
}

export function createTeam(data, input) {
  const f = body(input, ['name', 'desc', 'icon', 'color', 'members']);
  if (f.name === undefined) throw bad('name is required');
  const { members, ...fields } = teamFields(data, { icon: 'users', color: 'teal', ...f });
  const t = addTeam(data, fields, newId);
  if (members) setTeamMembers(data, t, members);
  return t;
}

export function patchTeam(data, ref, input) {
  const f = body(input, ['name', 'desc', 'icon', 'color', 'members']);
  if (!Object.keys(f).length) throw bad('no fields to update');
  teamsOf(data); // editing a default team makes the defaults the workspace's own
  const t = findTeam(data, ref);
  const { members, ...fields } = teamFields(data, f, t);
  Object.assign(t, fields);
  if (members) setTeamMembers(data, t, members);
  return t;
}

export function deleteTeam(data, ref) {
  teamsOf(data);
  const t = findTeam(data, ref);
  removeTeam(data, t);
  return t;
}

/* ---------- milestones ---------- */

/* The rules live in src/core/milestones.js, shared with the app; its errors become ApiErrors here. */
const api = fn => {
  try {
    return fn();
  } catch (e) {
    throw e instanceof MilestoneError ? new ApiError(e.status, e.message) : e;
  }
};
export const listMilestones = (data, key) => findProject(data, key).milestones || [];
export const addMilestone = (data, key, input) => api(() => addTo(findProject(data, key), input));
export const patchMilestone = (data, key, name, input) => api(() => changeMilestone(findProject(data, key), name, input));
export const deleteMilestone = (data, key, name) => api(() => removeMilestone(findProject(data, key), name));
