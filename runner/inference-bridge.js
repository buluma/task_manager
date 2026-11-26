import { spawn } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { once } from 'node:events';

const server = createServer(client => {
  const host = createConnection('/runner/inference.sock');
  client.on('close', () => host.destroy());
  client.on('error', () => host.destroy());
  host.on('error', () => client.destroy());
  client.pipe(host).pipe(client);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}/v1`;
const child = spawn(
  '/runner/codex',
  [
    'exec',
    '--ignore-user-config',
    '--ephemeral',
    '--disable',
    'multi_agent',
    '--disable',
    'multi_agent_v2',
    '--disable',
    'goals',
    '--dangerously-bypass-approvals-and-sandbox',
    '-c',
    'model_provider="gr8r"',
    '-c',
    'model_providers.gr8r.name="Gr8r inference relay"',
    '-c',
    `model_providers.gr8r.base_url=${JSON.stringify(base)}`,
    '-c',
    'model_providers.gr8r.wire_api="responses"',
    '-c',
    'model_providers.gr8r.request_max_retries=0',
    '-c',
    'model_providers.gr8r.stream_max_retries=0',
    '-c',
    'web_search="disabled"',
    '--model',
    process.argv[2],
    '-',
  ],
  { stdio: 'inherit' },
);
try {
  const [status] = await once(child, 'exit');
  process.exit(status ?? 1);
} catch {
  process.exit(1);
}
