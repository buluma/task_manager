import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

const envFile = join(homedir(), '.gr8r', 'runner', 'runner.env');

async function loadServiceEnv() {
  let file;
  try {
    file = await open(envFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid()) throw new Error();
    Object.assign(process.env, parseEnv(await file.readFile('utf8')));
  } catch {
    throw new Error('Gr8r runner requires a user-owned runner.env regular file with mode 600');
  } finally {
    await file?.close();
  }
  // Scheduled ticks use the runner's env file instead of the Gr8r server checkout's .env.
  process.env.GR8R_ENV_FILE = '';
}

try {
  await loadServiceEnv();
  await import('./index.js');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
