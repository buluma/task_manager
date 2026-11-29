import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ENDPOINT = 'http://127.0.0.1:8317/v1/responses';
const MAX_REQUEST = 8 * 1024 * 1024;
// A stop for a runaway worker, not a cost control: a task that runs its tests many times (GR8R-184's ten-run check)
// needed more than the earlier 64. GR8R_RUNNER_REQUEST_LIMIT overrides it (runner/index.js).
export const DEFAULT_REQUEST_LIMIT = 160;
export const MAX_REQUEST_LIMIT = 1000;
const RESPONSE_FIELDS = ['model', 'input', 'instructions', 'tools', 'tool_choice', 'parallel_tool_calls', 'stream', 'reasoning', 'text'];

const localTool = tool => ['function', 'custom'].includes(tool?.type);
const localTools = tools =>
  Array.isArray(tools) && tools.every(tool => localTool(tool) || (tool?.type === 'namespace' && Array.isArray(tool.tools) && tool.tools.every(localTool)));

function errorResponse(res, status, message) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message } }));
}

async function requestBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_REQUEST) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

export async function startInferenceRelay({ apiKey, model, requestLimit = DEFAULT_REQUEST_LIMIT, fetchUpstream = fetch }) {
  if (!Number.isInteger(requestLimit) || requestLimit < 1 || requestLimit > MAX_REQUEST_LIMIT)
    throw new Error(`The inference request limit must be a whole number from 1 to ${MAX_REQUEST_LIMIT}`);
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('A CLIProxyAPI client key is required for the implementation relay');
  if (typeof model !== 'string' || !/^[a-zA-Z0-9.-]+$/.test(model)) throw new Error('A valid CLIProxyAPI model is required');

  const dir = await mkdtemp(join(tmpdir(), 'gr8r-inference-'));
  const socket = join(dir, 'inference.sock');
  let upstreamStatus = null;
  let requests = 0;
  let limitReached = false;
  // The worker's idle check reads these: a long inference call is activity even while the worker prints nothing.
  let inFlight = 0;
  let lastActivityAt = 0;
  const server = createServer(async (req, res) => {
    inFlight++;
    lastActivityAt = Date.now();
    res.once('close', () => {
      inFlight--;
      lastActivityAt = Date.now();
    });
    if (req.method !== 'POST' || req.url !== '/v1/responses') return errorResponse(res, 404, 'Only POST /v1/responses is available');
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    try {
      const body = await requestBody(req);
      if (!body || body.model !== model) return errorResponse(res, 400, 'The request must use the configured model');
      const input = Array.isArray(body.input) ? body.input : [];
      if (input.some(item => item?.type === 'item_reference')) return errorResponse(res, 400, 'Stored input references are unavailable');
      if ((body.tools !== undefined && !localTools(body.tools)) || input.some(item => item?.type === 'additional_tools' && !localTools(item.tools)))
        return errorResponse(res, 400, 'Only local function and custom tools are available');
      if (requests >= requestLimit) {
        limitReached = true;
        return errorResponse(res, 429, 'Inference request limit reached for this run');
      }
      requests++;
      const payload = { store: false };
      for (const field of RESPONSE_FIELDS) if (Object.hasOwn(body, field)) payload[field] = body[field];
      // Codex uses encrypted reasoning to carry its own context while store is false.
      if (Array.isArray(body.include) && body.include.includes('reasoning.encrypted_content')) payload.include = ['reasoning.encrypted_content'];
      // Keep authentication and forwarding policy on the host. Do not forward caller headers or upstream error bodies.
      const upstream = await fetchUpstream(ENDPOINT, {
        method: 'POST',
        redirect: 'error',
        headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: abort.signal,
      });
      upstreamStatus = upstream.ok ? null : upstream.status;
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel();
        return errorResponse(res, upstream.status >= 400 ? upstream.status : 502, `Inference provider returned HTTP ${upstream.status}`);
      }
      res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') || 'application/json' });
      await pipeline(Readable.fromWeb(upstream.body), res);
    } catch {
      if (!res.headersSent && !res.destroyed) errorResponse(res, 502, 'Inference relay request failed');
      else res.destroy();
    }
  });

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return {
    socket,
    get upstreamStatus() {
      return upstreamStatus;
    },
    requestLimit,
    // Set once a request has been refused for the limit, so the runner can say why Codex stopped.
    get limitReached() {
      return limitReached;
    },
    get inFlight() {
      return inFlight;
    },
    get lastActivityAt() {
      return lastActivityAt;
    },
    async close() {
      const closed = new Promise((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
      server.closeAllConnections();
      try {
        await closed;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
