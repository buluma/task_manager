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
/* How long an image nothing points to is kept: one pasted into a comment draft, which lives only in the browser,
   points nowhere until the comment is posted. */
export const FILE_GRACE_MS = 7 * 86400e3;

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
   an image; a name already there is the same bytes, so it is left alone, only made new again: whoever uploaded it
   is about to point to it, so it must not look like an old orphan to unreferencedFiles. */
export function storeFile(dir, buf) {
  const ext = imageType(buf);
  if (!ext) throw new ApiError(415, 'only png, jpeg, gif or webp images can be uploaded');
  const name = `${crypto.createHash('sha256').update(buf).digest('hex')}.${ext}`;
  const file = path.join(dir, name);
  if (fs.existsSync(file)) {
    const t = new Date();
    fs.utimesSync(file, t, t);
    return name;
  }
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

/* The stored images in `dir` that none of `texts` mentions as /files/NAME and that were last written more than
   `graceMs` before `now`, oldest first, as { name, size, modified }. The texts are whatever could point to an image:
   the state and its backups, searched whole, so a field added later is covered too. */
export function unreferencedFiles(dir, texts, { now = Date.now(), graceMs = FILE_GRACE_MS } = {}) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  return names
    .filter(name => FILE_NAME.test(name))
    .map(name => {
      const st = fs.statSync(path.join(dir, name));
      return { name, size: st.size, modified: new Date(st.mtimeMs).toISOString() };
    })
    .filter(f => now - Date.parse(f.modified) > graceMs && !texts.some(t => t.includes(`/files/${f.name}`)))
    .sort((a, b) => a.modified.localeCompare(b.modified) || a.name.localeCompare(b.name));
}
