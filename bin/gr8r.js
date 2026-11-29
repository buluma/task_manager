#!/usr/bin/env node
/* gr8r: manage tasks on the sync server from the shell. See `gr8r help`. */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadRepoEnv } from '../server/env.js';
import { localIso } from '../server/tasks.js';

loadRepoEnv();

const TOKEN = process.env.GR8R_TOKEN;
/* The agent writes are attributed to: --as NAME, else $GR8R_AGENT, else the workspace owner. Set in main(). */
let AGENT;
const BASE = (process.env.GR8R_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
/* A host that silently drops packets would otherwise hang the CLI forever. */
const TIMEOUT_MS = Number(process.env.GR8R_TIMEOUT_MS) || 10000;
const HELP = `usage: gr8r <command> [options]   (server: $GR8R_URL, default http://127.0.0.1:8787; token: $GR8R_TOKEN)

  list [--status S] [--priority P] [--project KEY] [--cycle current|none|DATE] [--query TEXT] [--pr yes|no] [--workspace personal|work] [--archived] [--moved]
  show KEY
  add TITLE [--project KEY] [--status S] [--priority P] [--assignee M] [--due DATE] [--start DATE] [--cycle current|DATE]
            [--label L ...] [--desc TEXT [--markdown]] [--estimate E] [--completed DATE (done tasks)]
            [--recur Daily|Weekly|"Every 2 weeks"|Monthly]
  set KEY [--title T] [--project KEY] [--status S] [--priority P] [--assignee M|none] [--due DATE|none] [--start DATE|none] [--cycle current|DATE|none]
          [--label L ... | --label none] [--desc TEXT [--markdown]] [--estimate E|none] [--completed DATE|none] [--recur ...|none]
  done KEY            mark complete
  rm KEY              archive            restore KEY    bring an archived task back
  rm KEY --purge      delete an archived task for good
  subtask add KEY TITLE        subtask done|reopen|rm KEY SUBTASK_ID
  deps KEY                     dep add|rm KEY OTHER_KEY   (KEY waits for OTHER_KEY; deps also lists what KEY blocks)
  comments KEY
  comment KEY TEXT [--at DATE]   add a comment (--at backdates it)
  comment edit KEY COMMENT_ID TEXT   replace a comment's text (keeps its author and date)
  comment rm KEY COMMENT_ID
  pr link KEY URL                record a GitHub PR on a task (a comment; linking twice is a no-op)
  attach KEY FILE [TEXT]         upload a png, jpeg, gif or webp image (at most 5 MB) and comment it on the task, under TEXT
  file get URL [-o PATH]         download an attached image (/files/... from a comment) to PATH, default its name here
  file prune [--apply]           list uploaded images nothing points to (older than 7 days, in no backup); --apply deletes them
  projects [--archived] [--workspace personal|work]
  project show KEY
  project add NAME [--key KEY] [--desc TEXT] [--color C] [--icon I] [--status S] [--due DATE] [--lead MEMBER] [--repo OWNER/NAME] [--workspace personal|work] [--agent-pickup true|false]
  project set KEY [--name N] [--desc TEXT] [--color C] [--icon I] [--status S] [--due DATE|none] [--lead MEMBER] [--repo OWNER/NAME|none] [--workspace personal|work] [--agent-pickup true|false]
  project rm KEY      archive          project restore KEY    bring it back
  project rm KEY --purge    delete an archived project and its tasks for good
  notify TEXT [--task KEY] [--snippet TEXT] [--type needs|comment|update|mention|assign]   raise an Inbox item (use with --as; needs = asking for you)
  inbox [--unread]               list Inbox items      inbox read|unread ID   mark one
  agent add NAME                 register an agent, so its writes show under its own name
  agent list
  runner [status]                the agent runner's pause: running, pausing, paused or resuming
  runner pause|resume            stop the runner at its next stage boundary (it claims nothing new), or let it continue
  members                        member add EMAIL... [--role Admin|Member|Guest] [--team T]
  member set ID|EMAIL [--name N] [--title T] [--role R] [--team T|none]      member rm ID|EMAIL
  teams                          team add NAME [--desc TEXT] [--icon I] [--color C] [--member ID ...]
  team set ID|NAME [--name N] [--desc TEXT] [--icon I] [--color C] [--member ID ... | --member none]   team rm ID|NAME
  milestones KEY                 milestone add KEY NAME --date DATE
  milestone set KEY NAME [--name N] [--date DATE]                            milestone rm KEY NAME
  labels                         label add NAME [--color C]     label set ID [--name N] [--color C]     label rm ID
  priorities
  priority add NAME --weight 1-99 [--id ID]
  priority set ID [--name N] [--weight 1-99]
  priority rm ID [--replace ID]    tasks on it move to ID (default none)

  status: backlog todo progress review done cancelled     priority: see \`gr8r priorities\` (default urgent high medium low none)
  project status: planning active risk hold complete
  --as NAME (or $GR8R_AGENT) on any command logs the write to that agent instead of you.
  Add --json to any command for machine-readable output.`;

const OPTIONS = {
  status: { type: 'string' },
  priority: { type: 'string' },
  project: { type: 'string' },
  cycle: { type: 'string' },
  query: { type: 'string', short: 'q' },
  archived: { type: 'boolean' },
  moved: { type: 'boolean' },
  pr: { type: 'string' },
  purge: { type: 'boolean' },
  apply: { type: 'boolean' },
  markdown: { type: 'boolean' },
  title: { type: 'string' },
  due: { type: 'string' },
  start: { type: 'string' },
  label: { type: 'string', multiple: true },
  desc: { type: 'string' },
  estimate: { type: 'string' },
  assignee: { type: 'string' },
  completed: { type: 'string' },
  recur: { type: 'string' },
  at: { type: 'string' },
  as: { type: 'string' },
  task: { type: 'string' },
  snippet: { type: 'string' },
  type: { type: 'string' },
  unread: { type: 'boolean' },
  name: { type: 'string' },
  key: { type: 'string' },
  color: { type: 'string' },
  icon: { type: 'string' },
  lead: { type: 'string' },
  repo: { type: 'string' },
  'agent-pickup': { type: 'string' },
  workspace: { type: 'string' },
  weight: { type: 'string' },
  id: { type: 'string' },
  replace: { type: 'string' },
  role: { type: 'string' },
  team: { type: 'string' },
  member: { type: 'string', multiple: true },
  date: { type: 'string' },
  out: { type: 'string', short: 'o' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
};

class CliError extends Error {}

const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;
/* What the server takes as an image upload, by extension; it checks the bytes itself. */
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
/* A stored image's name, at the end of a /files/ path or URL, or on its own. */
const FILE_REF = /(?:^|\/files\/)([0-9a-f]{64}\.(?:png|jpg|gif|webp))$/;

async function send(method, route, body, type) {
  try {
    return await fetch(BASE + route, {
      method,
      headers: {
        ...(type && { 'content-type': type }),
        ...(TOKEN && { authorization: `Bearer ${TOKEN}` }),
        ...(AGENT && { 'x-gr8r-agent': AGENT }),
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    if (e.name === 'TimeoutError') throw new CliError(`${BASE} did not answer within ${TIMEOUT_MS / 1000}s. Check GR8R_URL and that the server is running`);
    throw new CliError(`cannot reach ${BASE} (${e.cause?.code || e.cause?.message || e.message}). Set GR8R_URL to the server, e.g. http://100.x.y.z:8787`);
  }
}

/* `body` is sent as JSON, or as-is with `type` (an upload). */
async function api(method, route, body, type) {
  const res = await send(method, route, body && (type ? body : JSON.stringify(body)), body && (type || 'application/json'));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new CliError(data.error || `server answered ${res.status}`);
  return data;
}

/* "none" clears the fields that can be empty; for priority it is a real value. */
const CLEARABLE = ['due', 'start', 'cycle', 'estimate', 'completed', 'recur', 'repo', 'assignee'];
function fields(v, keys) {
  const out = {};
  for (const k of keys) if (v[k] !== undefined) out[k] = CLEARABLE.includes(k) && v[k] === 'none' ? null : v[k];
  if (v.markdown && out.desc !== undefined) out.descFormat = 'markdown';
  if (v.label) out.labels = v.label.length === 1 && v.label[0] === 'none' ? [] : v.label;
  return out;
}

/* Descriptions are small HTML: keep paragraph and line breaks, drop the tags, decode the entities the server writes. */
const safeTerminalText = value => {
  const text = value instanceof Error ? value.stack || value.message : String(value);
  let safe = '';
  for (const char of text) {
    const code = char.charCodeAt(0);
    if (char === '\n') safe += char;
    else if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) safe += `\\u${code.toString(16).padStart(4, '0')}`;
    else safe += char;
  }
  return safe;
};
const print = (stream, value) => stream.call(console, safeTerminalText(value));

const stripTags = html => {
  let out = '';
  let tagStart = -1;
  for (let i = 0; i < html.length; i++) {
    if (tagStart === -1) {
      if (html[i] === '<') tagStart = i;
      else out += html[i];
    } else if (html[i] === '>') {
      out += i === tagStart + 1 ? '<>' : ' ';
      tagStart = -1;
    }
  }
  return tagStart === -1 ? out : out + html.slice(tagStart);
};
const strip = html =>
  stripTags(
    (html || '')
      .replace(/<li>/g, '\n• ')
      .replace(/<\/(?:p|h[1-6]|pre|blockquote|ul|ol)>/g, '\n\n')
      .replace(/<hr>/g, '\n---\n')
      .replace(/<br\s*\/?>/g, '\n'),
  )
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
const memberRow = m => `${m.id.padEnd(16)} ${(m.role || '').padEnd(7)} ${m.name}${m.email ? `  <${m.email}>` : ''}${m.team ? `  [${m.team}]` : ''}`;
const projectRow = p => `${p.key.padEnd(8)} ${p.name}${p.archived ? '  [archived]' : ''}`;
const prioRow = p => `${p.id.padEnd(10)} ${String(p.w).padEnd(3)} ${p.name.padEnd(12)} ${p.tasks} task${p.tasks === 1 ? '' : 's'}`;
const row = t =>
  `${t.key.padEnd(8)} ${t.status.padEnd(9)} ${t.priority.padEnd(7)} ${t.title}${t.cycle ? `  [cycle ${t.cycle}]` : ''}${t.archived ? '  [archived]' : ''}`;
function detail(t) {
  const lines = [
    `${t.key}  ${t.title}`,
    `status    ${t.status}`,
    `priority  ${t.priority}`,
    `assignee  ${t.assignee || '-'}`,
    `start     ${t.start || '-'}`,
    `due       ${t.due || '-'}`,
    `cycle     ${t.cycle || '-'}${t.carried ? `  (carried over ${t.carried}x)` : ''}`,
    `labels    ${t.labels.length ? t.labels.join(', ') : '-'}`,
  ];
  if (strip(t.desc)) lines.push('', strip(t.desc));
  if (t.subtasks?.length) lines.push('', 'subtasks', ...t.subtasks.map(s => `${s.done ? '[x]' : '[ ]'} ${s.title}  (${s.id})`));
  return lines.join('\n');
}

async function main(argv) {
  const {
    values: v,
    positionals: [cmd, ...rest],
  } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  if (!cmd || cmd === 'help' || v.help) return print(console.log, HELP);
  AGENT = v.as ?? process.env.GR8R_AGENT;
  const out = (data, text) => print(console.log, v.json ? JSON.stringify(data, null, 2) : text);
  const key = () => {
    if (rest.length !== 1) throw new CliError(`${cmd} needs exactly one task key`);
    return encodeURIComponent(rest[0]);
  };
  switch (cmd) {
    case 'list': {
      const q = new URLSearchParams();
      for (const [flag, name] of [
        ['status', 'status'],
        ['priority', 'priority'],
        ['project', 'project'],
        ['cycle', 'cycle'],
        ['query', 'q'],
        ['pr', 'pr'],
        ['workspace', 'workspace'],
      ])
        if (v[flag]) q.set(name, v[flag]);
      if (v.archived) q.set('archived', '1');
      if (v.moved) q.set('moved', '1');
      const { tasks } = await api('GET', `/api/tasks?${q}`);
      return out(tasks, tasks.length ? tasks.map(row).join('\n') : 'no tasks');
    }
    case 'show': {
      const { task } = await api('GET', `/api/tasks/${key()}`);
      return out(task, detail(task));
    }
    case 'add': {
      if (rest.length < 1) throw new CliError('add needs a title');
      const body = {
        title: rest.join(' '),
        ...fields(v, ['project', 'status', 'priority', 'assignee', 'due', 'start', 'cycle', 'desc', 'estimate', 'completed', 'recur']),
      };
      const { task } = await api('POST', '/api/tasks', body);
      return out(task, `created ${task.key}  ${task.title}`);
    }
    case 'set': {
      const body = fields(v, ['title', 'project', 'status', 'priority', 'assignee', 'due', 'start', 'cycle', 'desc', 'estimate', 'completed', 'recur']);
      const { task } = await api('PATCH', `/api/tasks/${key()}`, body);
      return out(task, `updated ${task.key}  ${task.status}  ${task.title}`);
    }
    case 'done': {
      const { task, next } = await api('PATCH', `/api/tasks/${key()}`, { status: 'done' });
      return out(task, `done ${task.key}  ${task.title}${next ? `\nnext ${next.key}  due ${next.due}` : ''}`);
    }
    case 'rm': {
      const { task } = await api('DELETE', `/api/tasks/${key()}${v.purge ? '?purge=1' : ''}`);
      return out(task, `${v.purge ? 'deleted' : 'archived'} ${task.key}  ${task.title}`);
    }
    case 'restore': {
      const { task } = await api('PATCH', `/api/tasks/${key()}`, { archived: false });
      return out(task, `restored ${task.key}  ${task.title}`);
    }
    case 'subtask': {
      const [sub, taskKey, ...tail] = rest;
      const enc = encodeURIComponent;
      if (sub === 'add') {
        if (!taskKey || !tail.length) throw new CliError('subtask add needs a task key and a title');
        const { subtask } = await api('POST', `/api/tasks/${enc(taskKey)}/subtasks`, { title: tail.join(' ') });
        return out(subtask, `added subtask ${subtask.id} to ${taskKey.toUpperCase()}  ${subtask.title}`);
      }
      if (!['done', 'reopen', 'rm'].includes(sub)) throw new CliError(`unknown subtask command: ${sub ?? '(none)'}\n\n${HELP}`);
      if (!taskKey || tail.length !== 1) throw new CliError(`subtask ${sub} needs a task key and a subtask id`);
      const route = `/api/tasks/${enc(taskKey)}/subtasks/${enc(tail[0])}`;
      const { subtask } = sub === 'rm' ? await api('DELETE', route) : await api('PATCH', route, { done: sub === 'done' });
      return out(subtask, `${sub === 'rm' ? 'removed' : sub === 'done' ? 'completed' : 'reopened'} subtask ${subtask.id}  ${subtask.title}`);
    }
    case 'deps': {
      const { deps, blocking = [] } = await api('GET', `/api/tasks/${key()}/deps`);
      const rows = list => list.map(d => `  ${d.key.padEnd(8)} ${d.status.padEnd(9)} ${d.title}`).join('\n');
      const text = [deps.length && `waits for\n${rows(deps)}`, blocking.length && `blocks\n${rows(blocking)}`].filter(Boolean).join('\n\n');
      // --json keeps printing the dependency list alone, as it did before `blocks` existed.
      return out(deps, text || 'no dependencies');
    }
    case 'dep': {
      const [sub, taskKey, otherKey] = rest;
      if (!['add', 'rm'].includes(sub)) throw new CliError(`unknown dep command: ${sub ?? '(none)'}\n\n${HELP}`);
      if (!taskKey || !otherKey || rest.length !== 3) throw new CliError(`dep ${sub} needs two task keys`);
      const enc = encodeURIComponent;
      const { deps } =
        sub === 'add'
          ? await api('POST', `/api/tasks/${enc(taskKey)}/deps`, { on: otherKey })
          : await api('DELETE', `/api/tasks/${enc(taskKey)}/deps/${enc(otherKey)}`);
      return out(
        deps,
        `${taskKey.toUpperCase()} ${sub === 'add' ? 'now waits for' : 'no longer waits for'} ${otherKey.toUpperCase()} (${deps.length} dependenc${deps.length === 1 ? 'y' : 'ies'})`,
      );
    }
    case 'comments': {
      const { comments } = await api('GET', `/api/tasks/${key()}/comments`);
      const when = at => new Date(at).toISOString().slice(0, 16).replace('T', ' ');
      return out(
        comments,
        comments.length ? comments.map(c => `${when(c.at)}  ${c.id}${c.edited ? '  (edited)' : ''}\n${c.text}`).join('\n\n') : 'no comments',
      );
    }
    case 'comment': {
      if (rest[0] === 'rm') {
        if (rest.length !== 3) throw new CliError('comment rm needs a task key and a comment id');
        const { comment } = await api('DELETE', `/api/tasks/${encodeURIComponent(rest[1])}/comments/${encodeURIComponent(rest[2])}`);
        return out(comment, `deleted comment ${comment.id}`);
      }
      if (rest[0] === 'edit') {
        if (rest.length < 4) throw new CliError('comment edit needs a task key, a comment id and the new text');
        const [, taskKey, id, ...words] = rest;
        const route = `/api/tasks/${encodeURIComponent(taskKey)}/comments/${encodeURIComponent(id)}`;
        const { comment } = await api('PATCH', route, { text: words.join(' ') });
        return out(comment, `edited comment ${comment.id} on ${taskKey.toUpperCase()}`);
      }
      if (rest.length < 2) throw new CliError('comment needs a task key and some text');
      const [taskKey, ...words] = rest;
      const { comment } = await api('POST', `/api/tasks/${encodeURIComponent(taskKey)}/comments`, { text: words.join(' '), ...(v.at && { at: v.at }) });
      return out(comment, `commented on ${taskKey.toUpperCase()}  ${comment.id}`);
    }
    case 'pr': {
      if (rest[0] !== 'link') throw new CliError(`unknown pr command: ${rest[0] ?? '(none)'}\n\n${HELP}`);
      if (rest.length !== 3) throw new CliError('pr link needs a task key and a PR url');
      const [, taskKey, prUrl] = rest;
      if (!PR_URL.test(prUrl)) throw new CliError('not a GitHub PR url (https://github.com/OWNER/REPO/pull/N)');
      const { comment, created } = await api('POST', `/api/tasks/${encodeURIComponent(taskKey)}/pr-link`, { url: prUrl });
      return out(comment, created ? `linked ${taskKey.toUpperCase()}  ${prUrl}` : `${prUrl} is already linked to ${taskKey.toUpperCase()}`);
    }
    case 'attach': {
      if (rest.length < 2) throw new CliError('attach needs a task key and an image file');
      const [taskKey, file, ...words] = rest;
      const type = IMAGE_TYPES[path.extname(file).toLowerCase()];
      if (!type) throw new CliError(`${file}: only png, jpeg, gif or webp images can be attached`);
      let bytes;
      try {
        bytes = fs.readFileSync(file);
      } catch (e) {
        throw new CliError(`cannot read ${file} (${e.code || e.message})`);
      }
      const route = `/api/tasks/${encodeURIComponent(taskKey)}`;
      // Look the task up first, so a mistyped key does not leave an upload nothing points to.
      await api('GET', route);
      const { file: stored } = await api('POST', '/api/files', bytes, type);
      const alt = path.basename(file).replace(/[[\]\n]/g, '');
      const text = `${words.length ? `${words.join(' ')}\n\n` : ''}![${alt}](${stored.url})`;
      const { comment } = await api('POST', `${route}/comments`, { text });
      return out({ comment, file: stored }, `attached ${path.basename(file)} to ${taskKey.toUpperCase()}  ${stored.url}`);
    }
    case 'file': {
      if (rest[0] === 'prune' && rest.length === 1) {
        const { files } = await api(v.apply ? 'DELETE' : 'GET', '/api/files/unreferenced');
        const kb = n => `${Math.max(1, Math.round(n / 1024))} KB`;
        const total = `${files.length} unreferenced image${files.length === 1 ? '' : 's'} (${kb(files.reduce((n, f) => n + f.size, 0))})`;
        if (!files.length) return out(files, 'no unreferenced images');
        const lines = files.map(f => `${f.name}  ${kb(f.size)}  last written ${localIso(new Date(f.modified))}`);
        return out(files, [...lines, v.apply ? `deleted ${total}` : `${total}; run with --apply to delete`].join('\n'));
      }
      if (rest[0] !== 'get' || rest.length !== 2) throw new CliError(`file needs: get URL [-o PATH] | prune [--apply]\n\n${HELP}`);
      const name = rest[1].match(FILE_REF)?.[1];
      if (!name) throw new CliError(`not a gr8r file: ${rest[1]} (expected /files/<sha256>.<png|jpg|gif|webp>)`);
      // Always from this server: the name is all that is taken from a full URL.
      const res = await send('GET', `/files/${name}`);
      if (!res.ok) throw new CliError(res.status === 404 ? `no such file: ${name}` : `server answered ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      const dest = v.out ?? name;
      try {
        fs.writeFileSync(dest, bytes, { flag: 'wx' });
      } catch (e) {
        throw new CliError(e.code === 'EEXIST' ? `${dest} already exists` : `cannot write ${dest} (${e.code || e.message})`);
      }
      return out({ path: dest, size: bytes.length, type: res.headers.get('content-type') }, `saved ${dest} (${bytes.length} bytes)`);
    }
    case 'notify': {
      if (!rest.length) throw new CliError('notify needs some text');
      const body = { text: rest.join(' '), ...(v.task && { task: v.task }), ...(v.snippet && { snippet: v.snippet }), ...(v.type && { type: v.type }) };
      const { notification } = await api('POST', '/api/notifications', body);
      return out(notification, `notified  ${notification.id}`);
    }
    case 'inbox': {
      const [sub, id, ...extra] = rest;
      if (sub !== undefined) {
        if (!['read', 'unread'].includes(sub) || !id || extra.length) throw new CliError(`inbox needs: (nothing) | read ID | unread ID\n\n${HELP}`);
        const { notification } = await api('PATCH', `/api/notifications/${encodeURIComponent(id)}`, { read: sub === 'read' });
        return out(notification, `marked ${id} ${sub}`);
      }
      const { notifications } = await api('GET', `/api/notifications${v.unread ? '?unread=1' : ''}`);
      const line = n => `${n.read ? ' ' : '*'} ${n.id.padEnd(9)} ${(n.from || '-').padEnd(10)} ${n.text.padEnd(16)} ${(n.key || '-').padEnd(8)} ${n.snippet}`;
      return out(notifications, notifications.length ? notifications.map(line).join('\n') : 'inbox is empty');
    }
    case 'agent': {
      const [sub, ...args] = rest;
      if (sub === 'list' && !args.length) {
        const { agents } = await api('GET', '/api/agents');
        return out(agents, agents.length ? agents.map(a => `${a.id.padEnd(16)} ${a.name}`).join('\n') : 'no agents');
      }
      if (sub === 'add' && args.length) {
        const { agent } = await api('POST', '/api/agents', { name: args.join(' ') });
        return out(agent, `added agent ${agent.name}  ${agent.id}`);
      }
      throw new CliError(`agent needs: add NAME | list\n\n${HELP}`);
    }
    case 'runner': {
      const [sub = 'status', ...args] = rest;
      const line = r => `${r.status}${r.pausedAt ? `  (${r.paused ? 'paused' : 'resumed'} ${new Date(r.pausedAt).toISOString()} by ${r.pausedBy})` : ''}`;
      if (sub === 'status' && !args.length) {
        const { runner } = await api('GET', '/api/runner');
        return out(runner, line(runner));
      }
      if ((sub === 'pause' || sub === 'resume') && !args.length) {
        const { runner } = await api('PATCH', '/api/runner', { paused: sub === 'pause' });
        return out(runner, line(runner));
      }
      throw new CliError(`runner needs: status | pause | resume\n\n${HELP}`);
    }
    case 'projects': {
      const pq = new URLSearchParams();
      if (v.archived) pq.set('archived', '1');
      if (v.workspace) pq.set('workspace', v.workspace);
      const { projects } = await api('GET', `/api/projects${pq.toString() ? `?${pq}` : ''}`);
      return out(projects, projects.map(projectRow).join('\n'));
    }
    case 'project': {
      const [sub, ...args] = rest;
      const one = () => {
        if (args.length !== 1) throw new CliError(`project ${sub} needs exactly one project key`);
        return encodeURIComponent(args[0]);
      };
      const body = () => {
        const patch = fields(v, ['name', 'desc', 'status', 'color', 'icon', 'due', 'lead', 'repo', 'workspace']);
        const pickup = v['agent-pickup'];
        if (pickup !== undefined) {
          if (!['true', 'false'].includes(pickup)) throw new CliError('--agent-pickup needs true or false');
          patch.agentPickup = pickup === 'true';
        }
        return patch;
      };
      switch (sub) {
        case 'show': {
          const { project } = await api('GET', `/api/projects/${one()}`);
          return out(
            project,
            [
              projectRow(project),
              `workspace ${project.workspace || 'personal'}`,
              project.repo && `repo      ${project.repo}`,
              `agent pickup ${project.agentPickup === true ? 'enabled' : 'disabled'}`,
              project.desc && `\n${project.desc}`,
            ]
              .filter(Boolean)
              .join('\n'),
          );
        }
        case 'add': {
          if (!args.length) throw new CliError('project add needs a name');
          const { project } = await api('POST', '/api/projects', { name: args.join(' '), ...(v.key && { key: v.key }), ...body() });
          return out(project, `created ${project.key}  ${project.name}`);
        }
        case 'set': {
          const { project } = await api('PATCH', `/api/projects/${one()}`, { ...(v.key && { key: v.key }), ...body() });
          return out(project, `updated ${project.key}  ${project.name}`);
        }
        case 'rm': {
          const res = await api('DELETE', `/api/projects/${one()}${v.purge ? '?purge=1' : ''}`);
          const { project } = res;
          if (!v.purge) return out(project, `archived ${project.key}  ${project.name}`);
          return out(res, `deleted ${project.key}  ${project.name} (${res.tasks} task${res.tasks === 1 ? '' : 's'})`);
        }
        case 'restore': {
          const { project } = await api('PATCH', `/api/projects/${one()}`, { archived: false });
          return out(project, `restored ${project.key}  ${project.name}`);
        }
        default:
          throw new CliError(`unknown project command: ${sub ?? '(none)'}\n\n${HELP}`);
      }
    }
    case 'members': {
      const { members } = await api('GET', '/api/members');
      return out(members, members.map(memberRow).join('\n'));
    }
    case 'member': {
      const [sub, ...args] = rest;
      const one = () => {
        if (args.length !== 1) throw new CliError(`member ${sub} needs exactly one member id or email`);
        return encodeURIComponent(args[0]);
      };
      const team = v.team === undefined ? {} : { team: v.team === 'none' ? null : v.team };
      switch (sub) {
        case 'add': {
          if (!args.length) throw new CliError('member add needs one or more email addresses');
          const { members } = await api('POST', '/api/members', { emails: args, ...(v.role && { role: v.role }), ...team });
          return out(members, members.length ? members.map(m => `added ${memberRow(m)}`).join('\n') : 'already members: nothing added');
        }
        case 'set': {
          const { member } = await api('PATCH', `/api/members/${one()}`, { ...fields(v, ['name', 'title', 'role']), ...team });
          return out(member, `updated ${memberRow(member)}`);
        }
        case 'rm': {
          const { member } = await api('DELETE', `/api/members/${one()}`);
          return out(member, `removed ${member.name}`);
        }
        default:
          throw new CliError(`unknown member command: ${sub ?? '(none)'}\n\n${HELP}`);
      }
    }
    case 'teams': {
      const { teams } = await api('GET', '/api/teams');
      return out(teams, teams.map(t => `${t.id.padEnd(12)} ${t.name}`).join('\n'));
    }
    case 'team': {
      const [sub, ...args] = rest;
      const one = () => {
        if (args.length !== 1) throw new CliError(`team ${sub} needs exactly one team id or name (quote a name with spaces)`);
        return encodeURIComponent(args[0]);
      };
      const body = () => ({
        ...fields(v, ['name', 'desc', 'icon', 'color']),
        ...(v.member && { members: v.member.length === 1 && v.member[0] === 'none' ? [] : v.member }),
      });
      switch (sub) {
        case 'add': {
          if (!args.length) throw new CliError('team add needs a name');
          const { team } = await api('POST', '/api/teams', { ...body(), name: args.join(' ') });
          return out(team, `created ${team.id}  ${team.name}`);
        }
        case 'set': {
          const { team } = await api('PATCH', `/api/teams/${one()}`, body());
          return out(team, `updated ${team.id}  ${team.name}`);
        }
        case 'rm': {
          const { team } = await api('DELETE', `/api/teams/${one()}`);
          return out(team, `deleted ${team.name} (its members and projects are kept, with no team)`);
        }
        default:
          throw new CliError(`unknown team command: ${sub ?? '(none)'}\n\n${HELP}`);
      }
    }
    case 'milestones': {
      if (rest.length !== 1) throw new CliError('milestones needs a project key');
      const { milestones } = await api('GET', `/api/projects/${encodeURIComponent(rest[0])}/milestones`);
      return out(milestones, milestones.length ? milestones.map(m => `${m.date}  ${m.name}`).join('\n') : 'no milestones');
    }
    case 'milestone': {
      const [sub, projectKey, ...name] = rest;
      if (!projectKey || !name.length) throw new CliError(`milestone ${sub ?? ''} needs a project key and a milestone name`);
      const route = `/api/projects/${encodeURIComponent(projectKey)}/milestones`;
      const named = `${route}/${encodeURIComponent(name.join(' '))}`;
      switch (sub) {
        case 'add': {
          const { milestone } = await api('POST', route, { name: name.join(' '), date: v.date });
          return out(milestone, `added ${milestone.date}  ${milestone.name}`);
        }
        case 'set': {
          const { milestone } = await api('PATCH', named, fields(v, ['name', 'date']));
          return out(milestone, `updated ${milestone.date}  ${milestone.name}`);
        }
        case 'rm': {
          const { milestone } = await api('DELETE', named);
          return out(milestone, `removed ${milestone.name}`);
        }
        default:
          throw new CliError(`unknown milestone command: ${sub ?? '(none)'}\n\n${HELP}`);
      }
    }
    case 'labels': {
      const { labels } = await api('GET', '/api/labels');
      return out(labels, labels.map(l => `${l.id.padEnd(16)} ${l.color.padEnd(7)} ${l.name}  (${l.tasks} task${l.tasks === 1 ? '' : 's'})`).join('\n'));
    }
    case 'label': {
      const [sub, ...args] = rest;
      const id = () => {
        if (args.length !== 1) throw new CliError(`label ${sub} needs exactly one label id (quote one with spaces)`);
        return encodeURIComponent(args[0]);
      };
      switch (sub) {
        case 'add': {
          if (!args.length) throw new CliError('label add needs a name');
          const { label } = await api('POST', '/api/labels', { name: args.join(' '), ...fields(v, ['color']) });
          return out(label, `added ${label.name}  ${label.color}`);
        }
        case 'set': {
          const { label } = await api('PATCH', `/api/labels/${id()}`, fields(v, ['name', 'color']));
          return out(label, `updated ${label.id}  ${label.color}  ${label.name}`);
        }
        case 'rm': {
          const res = await api('DELETE', `/api/labels/${id()}`);
          return out(res, `removed the label from ${res.removed} task${res.removed === 1 ? '' : 's'}`);
        }
        default:
          throw new CliError(`unknown label command: ${sub ?? '(none)'}\n\n${HELP}`);
      }
    }
    case 'priorities': {
      const { priorities } = await api('GET', '/api/priorities');
      return out(priorities, priorities.map(prioRow).join('\n'));
    }
    case 'priority': {
      const [sub, ...args] = rest;
      const weight = v.weight === undefined ? {} : { w: Number(v.weight) };
      const one = () => {
        if (args.length !== 1) throw new CliError(`priority ${sub} needs exactly one priority id`);
        return encodeURIComponent(args[0]);
      };
      switch (sub) {
        case 'add': {
          if (!args.length) throw new CliError('priority add needs a name');
          const { priority } = await api('POST', '/api/priorities', { name: args.join(' '), ...(v.id && { id: v.id }), ...weight });
          return out(priority, `created ${priority.id}  ${priority.w}  ${priority.name}`);
        }
        case 'set': {
          const { priority } = await api('PATCH', `/api/priorities/${one()}`, { ...(v.name && { name: v.name }), ...weight });
          return out(priority, `updated ${priority.id}  ${priority.w}  ${priority.name}`);
        }
        case 'rm': {
          const { moved } = await api('DELETE', `/api/priorities/${one()}${v.replace ? `?replace=${encodeURIComponent(v.replace)}` : ''}`);
          return out({ moved }, `deleted ${args[0]}, moved ${moved} task${moved === 1 ? '' : 's'} to ${v.replace || 'none'}`);
        }
        default:
          throw new CliError(`unknown priority command: ${sub ?? '(none)'}\n\n${HELP}`);
      }
    }
    default:
      throw new CliError(`unknown command: ${cmd}\n\n${HELP}`);
  }
}

main(process.argv.slice(2)).catch(e => {
  print(console.error, e instanceof CliError || e.code?.startsWith('ERR_PARSE_ARGS') ? `error: ${e.message}` : e);
  process.exit(1);
});
