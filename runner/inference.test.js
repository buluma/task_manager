import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { DEFAULT_REQUEST_LIMIT, startInferenceRelay } from './inference.js';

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
      assert.deepEqual(JSON.parse(options.body), {
        model: 'fixture-model',
        input: 'Hello',
        store: false,
        stream: true,
        include: ['reasoning.encrypted_content'],
      });
      return new Response('data: example\n\n', { headers: { 'content-type': 'text/event-stream', 'set-cookie': 'private' } });
    },
  });
  t.after(relay.close);
  const result = await send(
    relay.socket,
    'POST',
    '/v1/responses',
    {
      model: 'fixture-model',
      input: 'Hello',
      store: true,
      stream: true,
      include: ['reasoning.encrypted_content', 'message.output_text.logprobs'],
      previous_response_id: 'shared-session',
      conversation: 'shared-conversation',
      prompt: { id: 'shared-prompt' },
      background: true,
      client_metadata: { thread_id: 'shared-thread' },
    },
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

test('relay permits local namespace tools and rejects hosted nested tools and stored item references', async t => {
  const relay = await startInferenceRelay({ apiKey: 'fixture-key', model: 'fixture-model', fetchUpstream: async () => new Response('ok') });
  t.after(relay.close);
  const tools = type => [{ type: 'additional_tools', tools: [{ type: 'namespace', tools: [{ type }] }] }];
  const responses = input => send(relay.socket, 'POST', '/v1/responses', { model: 'fixture-model', input });
  assert.equal((await responses(tools('function'))).status, 200);
  assert.equal((await responses(tools('mcp'))).status, 400);
  assert.equal((await responses([{ type: 'item_reference', id: 'shared-item' }])).status, 400);
});

test('relay stops forwarding after its per-run request budget and records that it did', async t => {
  let forwarded = 0;
  const relay = await startInferenceRelay({
    apiKey: 'fixture-key',
    model: 'fixture-model',
    requestLimit: 3,
    async fetchUpstream() {
      forwarded++;
      return new Response('ok');
    },
  });
  t.after(relay.close);
  for (let i = 0; i < 3; i++) {
    assert.equal((await send(relay.socket, 'POST', '/v1/responses', { model: 'fixture-model' })).status, 200);
  }
  assert.equal(relay.limitReached, false);
  const over = await send(relay.socket, 'POST', '/v1/responses', { model: 'fixture-model' });
  assert.equal(over.status, 429);
  assert.match(over.text, /request limit/);
  assert.equal(forwarded, 3);
  assert.equal(relay.limitReached, true);
  assert.equal(relay.requestLimit, 3);
});

test('the relay allows 160 requests a run by default and refuses an invalid limit', async t => {
  assert.equal(DEFAULT_REQUEST_LIMIT, 160);
  const relay = await startInferenceRelay({ apiKey: 'fixture-key', model: 'fixture-model', fetchUpstream: async () => new Response('ok') });
  t.after(relay.close);
  assert.equal(relay.requestLimit, 160);
  for (const requestLimit of [0, -1, 1.5, 1001, '160'])
    await assert.rejects(startInferenceRelay({ apiKey: 'fixture-key', model: 'fixture-model', requestLimit }), /request limit/, String(requestLimit));
});

test('relay reports requests in flight and when it last saw one', async t => {
  const started = Promise.withResolvers();
  const held = Promise.withResolvers();
  const closed = Promise.withResolvers();
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const relay = await startInferenceRelay({
    apiKey: 'fixture-key',
    model: 'fixture-model',
    async fetchUpstream(_url, { signal }) {
      signal.addEventListener('abort', closed.resolve, { once: true });
      started.resolve();
      await held.promise;
      return new Response('done');
    },
  });
  t.after(relay.close);
  assert.equal(relay.inFlight, 0);
  assert.equal(relay.lastActivityAt, 0);
  const pending = send(relay.socket, 'POST', '/v1/responses', { model: 'fixture-model', input: 'Hello' });
  try {
    await Promise.race([started.promise, pending.then(() => assert.fail('request completed before reaching the upstream'))]);
    assert.equal(relay.inFlight, 1);
    assert.equal(relay.lastActivityAt, clock);
  } finally {
    clock++;
    held.resolve();
  }
  assert.equal((await pending).text, 'done');
  await closed.promise;
  assert.equal(relay.inFlight, 0);
  assert.equal(relay.lastActivityAt, clock);
});
