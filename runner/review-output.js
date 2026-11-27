import { spawn } from 'node:child_process';

export function captureOutput(command, args, limit) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let bytes = 0;
    let head = Buffer.alloc(0);
    let tail = Buffer.alloc(0);
    const half = Math.floor(limit / 2);
    const capture = chunk => {
      bytes += chunk.length;
      if (head.length < half) {
        const take = Math.min(chunk.length, half - head.length);
        head = Buffer.concat([head, chunk.subarray(0, take)]);
        chunk = chunk.subarray(take);
      }
      if (chunk.length >= half) tail = Buffer.from(chunk.subarray(-half));
      else if (chunk.length) tail = Buffer.concat([tail.subarray(Math.max(0, tail.length + chunk.length - half)), chunk]);
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    child.once('error', reject);
    child.once('close', code => {
      const marker = bytes > limit ? '\n[output truncated]\n' : '';
      resolve({ code, bytes, output: head.toString() + marker + tail.toString() });
    });
  });
}
