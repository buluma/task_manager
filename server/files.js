/* Images attached to comments. They live on disk in a files/ folder beside the state, never in it: the whole state
   travels on every sync and sits in the browser's localStorage. A file is named by the sha256 of its bytes, so the
   same image is stored once and a name never changes what it points to. Only raster images are taken, recognised by
   their first bytes rather than by what the client claims: an SVG can carry script. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ApiError, rand } from './tasks.js';

export const MAX_FILE = 5 * 1024 * 1024;
export const FILE_TYPES = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
export const FILE_NAME = /^[0-9a-f]{64}\.(?:png|jpg|gif|webp)$/;

const starts = (buf, bytes, at = 0) => buf.length >= at + bytes.length && buf.subarray(at, at + bytes.length).equals(Buffer.from(bytes));

/* The extension for an image's bytes, or null for anything that is not a png, jpeg, gif or webp. */
export function imageType(buf) {
  if (starts(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (starts(buf, [0xff, 0xd8, 0xff])) return 'jpg';
  if (starts(buf, Buffer.from('GIF87a')) || starts(buf, Buffer.from('GIF89a'))) return 'gif';
  if (starts(buf, Buffer.from('RIFF')) && starts(buf, Buffer.from('WEBP'), 8)) return 'webp';
  return null;
}

/* Writes an image into `dir` and returns its name. A temp file renamed into place means a reader never sees half
   an image; a name already there is the same bytes, so it is left alone. */
export function storeFile(dir, buf) {
  const ext = imageType(buf);
  if (!ext) throw new ApiError(415, 'only png, jpeg, gif or webp images can be uploaded');
  const name = `${crypto.createHash('sha256').update(buf).digest('hex')}.${ext}`;
  const file = path.join(dir, name);
  if (fs.existsSync(file)) return name;
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${rand()}.tmp`;
  try {
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return name;
}
