import { descriptionToText } from '../src/core/description-text.js';

const MARKER = 'Runner context:';
const ENTRY_POINT =
  /^(?:README(?:\.[^/]+)?|AGENTS\.md|CLAUDE\.md|package\.json|bun\.lockb?|pyproject\.toml|pytest\.ini|go\.mod|Cargo\.toml|Gemfile|Makefile|(?:vite|vitest|jest|playwright)\.config\.[^/]+)$/i;

const TOOLCHAIN_FIELDS = ['node', 'bun', 'cache', 'postInstall'];

export const RUN_CONFIGURATION_CHANGED =
  'The project, repository or runner configuration changed during this run. Confirm routing, base, test and toolchain before returning the task to Todo.';

export function scopedRepositoryConfig(config, repository) {
  if (!repository) return config;
  const { base, test, toolchain } = repository;
  if (
    config.base !== base ||
    config.test !== test ||
    Boolean(config.toolchain) !== Boolean(toolchain) ||
    TOOLCHAIN_FIELDS.some(field => config.toolchain?.[field] !== toolchain?.[field])
  )
    return;
  return { ...config, base, test, toolchain };
}

export async function captureContext(dir, task, route, workspace, inspectBase) {
  const { config } = route;
  // The command is also used verbatim by the independent verifier. Reject oversized configuration instead of shortening it.
  if (config.test.length > 2000 || config.base.length > 240) throw new Error('Runner base branch or verification command exceeds the context limit');
  const { baseCommit, paths } = await inspectBase(dir, config);
  const omitted = new Set();
  function bounded(value, limit, source) {
    const text = String(value ?? '');
    if (text.length > limit) omitted.add(source);
    return text.slice(0, limit);
  }
  function entries(items, limit, source, map) {
    if (items.length > limit) omitted.add(source);
    return items.slice(0, limit).map(map);
  }
  const owner = workspace.members?.find(member => member.role === 'Owner' && !member.agent);
  const comments = (workspace.comments || []).filter(
    comment => owner && comment.task === task.id && comment.by === owner.id && comment.text?.startsWith(MARKER),
  );
  const fields = {
    key: bounded(task.key, 32, 'task key'),
    title: bounded(task.title, 500, 'task title'),
    description: bounded(descriptionToText(task.desc), 32_000, 'description'),
    subtasks: entries(task.subtasks || [], 24, 'subtasks', subtask => ({
      id: bounded(subtask.id, 128, 'subtask IDs'),
      title: bounded(subtask.title, 240, 'subtask titles'),
      done: Boolean(subtask.done),
    })),
    clarifications: entries(comments, 12, 'owner comments', comment => ({
      id: bounded(comment.id, 128, 'comment IDs'),
      text: bounded(comment.text.slice(MARKER.length).trim(), 1000, 'owner comment text'),
    })),
  };
  const mentions = new Set(
    [fields.title, fields.description, ...fields.subtasks.map(item => item.title), ...fields.clarifications.map(item => item.text)].flatMap(text =>
      [...text.matchAll(/`([^`\r\n]+)`|[\p{L}\p{N}_./@+-]+/gu)].map(match => (match[1] || match[0]).replace(/^\.\//, '')),
    ),
  );
  const explicit = [];
  const entryPoints = [];
  const remaining = [];
  for (const path of paths) {
    if (path.length > 240) {
      omitted.add('tracked paths');
      continue;
    }
    if (mentions.has(path)) explicit.push(path);
    else if (ENTRY_POINT.test(path)) entryPoints.push(path);
    else remaining.push(path);
  }
  return {
    routing: { projectId: route.projectId, repo: route.repo },
    task: fields,
    repository: {
      base: config.base,
      baseCommit,
      test: config.test,
      toolchain: config.toolchain
        ? Object.fromEntries(TOOLCHAIN_FIELDS.filter(field => config.toolchain[field] !== undefined).map(field => [field, config.toolchain[field]]))
        : null,
      paths: entries([...explicit, ...entryPoints, ...remaining], 48, 'tracked paths', path => path),
    },
    omitted: [...omitted],
  };
}
