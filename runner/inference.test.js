import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { startInferenceRelay } from './inference.js';

const send = (socketPath, method, path, body, headers = {}) =>
  new Promise((resolve, reject) => {
    const req = request({ socketPath, method, path, headers: { 'content-type': 'application/json', ...headers } }, res => {
      const parts = [];
      res.on('data', chunk => parts.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(parts).toString(), headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });

test('relay streams the fixed Responses endpoint with host-side authorization', async t => {
  const relay = await startInferenceRelay({
    apiKey: 'fixture-key',
    model: 'fixture-model',
    async fetchUpstream(url, options) {
      assert.equal(url, 'http://127.0.0.1:8317/v1/responses');
      assert.equal(options.headers['x-api-key'], 'fixture-key');
      assert.equal(options.redirect, 'error');
      assert.deepEqual(JSON.parse(options.body), { model: 'fixture-model', input: 'Hello', store: false, stream: true });
      return new Response('data: example\n\n', { headers: { 'content-type': 'text/event-stream', 'set-cookie': 'private' } });
    },
  });
  t.after(relay.close);
  const result = await send(
    relay.socket,
    'POST',
    '/v1/responses',
    { model: 'fixture-model', input: 'Hello', store: true, stream: true },
    { authorization: 'untrusted' },
  );
  assert.equal(result.status, 200);
  assert.equal(result.text, 'data: example\n\n');
  assert.equal(result.headers['content-type'], 'text/event-stream');
  assert.equal(result.headers['set-cookie'], undefined);
});

test('relay blocks other routes, models, hosted tools and upstream error details', async t => {
  let calls = 0;
  const relay = await startInferenceRelay({
    apiKey: 'fixture-key',
    model: 'fixture-model',
    async fetchUpstream() {
      calls++;
      return new Response('upstream private details', { status: 401 });
    },
  });
  t.after(relay.close);
  assert.equal((await send(relay.socket, 'GET', '/v1/models')).status, 404);
  assert.equal((await send(relay.socket, 'POST', '/v1/files', {})).status, 404);
  assert.equal((await send(relay.socket, 'POST', '/v1/responses', { model: 'other' })).status, 400);
  assert.equal((await send(relay.socket, 'POST', '/v1/responses', { model: 'fixture-model', tools: [{ type: 'web_search' }] })).status, 400);
  const result = await send(relay.socket, 'POST', '/v1/responses', { model: 'fixture-model' });
  assert.equal(result.status, 401);
  assert.match(result.text, /HTTP 401/);
  assert.doesNotMatch(result.text, /private details/);
  assert.equal(calls, 1);
  assert.equal(relay.upstreamStatus, 401);
});
