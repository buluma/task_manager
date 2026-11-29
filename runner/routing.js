import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// The rules behind these routes, and how to use the same mapping when assigning a task by hand, are in docs/model-routing.md.
export const ROUTES = ['routine', 'complex'];
export const ROUTING_MODES = ['off', 'shadow', 'on'];
export const REVIEW_MODEL = /^claude-[\w.-]+$/;
const MODEL = /^[a-z0-9][\w.-]{0,79}$/;

const ROUTES_FILE = fileURLToPath(new URL('./routes.json', import.meta.url));
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const pair = value =>
  isObject(value) && Object.keys(value).sort().join() === 'implementation,review' && REVIEW_MODEL.test(value.review) && MODEL.test(value.implementation);

export function parseRoutes(value) {
  if (!isObject(value) || Object.keys(value).sort().join() !== [...ROUTES].sort().join() || !ROUTES.every(route => pair(value[route])))
    throw new Error('Invalid model routes: expected routine and complex, each with a claude-* review model and an implementation model');
  return value;
}

export async function readRoutes(path = ROUTES_FILE) {
  let value;
  try {
    value = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid model routes: could not read ${path} (${error.message})`);
  }
  return parseRoutes(value);
}

// `fallback` is the configured pair. Only routing "on" changes the models a run uses; "shadow" records what it would use.
export function selectModels({ mode, route, reason, routes, fallback }) {
  const decision = { mode, ...(route && { route, reason }) };
  if (mode === 'on') return { ...decision, ...routes[route] };
  if (mode === 'shadow') return { ...decision, ...fallback, proposed: routes[route] };
  return { ...decision, ...fallback };
}

export function validModels(models) {
  if (!isObject(models) || !ROUTING_MODES.includes(models.mode)) return false;
  const routed = ROUTES.includes(models.route) && typeof models.reason === 'string';
  if (models.mode !== 'off' ? !routed : models.route !== undefined && !routed) return false;
  if (models.proposed !== undefined && !pair(models.proposed)) return false;
  return REVIEW_MODEL.test(models.review) && MODEL.test(models.implementation);
}
