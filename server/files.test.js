import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FILE_GRACE_MS, FILE_NAME, imageType, storeFile, unreferencedFiles } from './files.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);

test('imageType knows png, jpeg, gif and webp by their first bytes, and nothing else', () => {
  assert.equal(imageType(PNG), 'png');
  assert.equal(imageType(JPEG), 'jpg');
  assert.equal(imageType(Buffer.from('GIF89a....')), 'gif');
  assert.equal(imageType(Buffer.from('GIF87a....')), 'gif');
  assert.equal(imageType(WEBP), 'webp');
  for (const other of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<html><script>x</script>', 'RIFF\0\0\0\0WAVEfmt ', '', 'GIF8'])
    assert.equal(imageType(Buffer.from(other)), null, other);
  // a png header after anything else is not a png
  assert.equal(imageType(Buffer.concat([Buffer.from(' '), PNG])), null);
});

test('storeFile names a file by its content, writes it once and refuses what is not an image', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gr8r-')), 'files');
  try {
    const name = storeFile(dir, PNG);
    assert.match(name, FILE_NAME);
    assert.match(name, /\.png$/);
    assert.deepEqual(fs.readFileSync(path.join(dir, name)), PNG);
    assert.equal(storeFile(dir, PNG), name);
    assert.notEqual(storeFile(dir, JPEG), name);
    assert.deepEqual(fs.readdirSync(dir).length, 2, 'no temp files are left behind');
    assert.throws(() => storeFile(dir, Buffer.from('<svg/>')), { status: 415 });
  } finally {
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  }
});

test('FILE_NAME only matches a sha256 name with an image extension', () => {
  const hash = 'a'.repeat(64);
  for (const ok of [`${hash}.png`, `${hash}.jpg`, `${hash}.gif`, `${hash}.webp`]) assert.match(ok, FILE_NAME);
  for (const bad of [`${hash}.svg`, `${hash}.PNG`, `${'a'.repeat(63)}.png`, `../${hash}.png`, `${hash}.png/x`, 'state.json', `${hash}.png.tmp`])
    assert.doesNotMatch(bad, FILE_NAME);
});

test('storing an image that is already there makes it new again, so a pruning pass cannot take it mid-use', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr8r-'));
  try {
    const name = storeFile(dir, PNG);
    const old = new Date(Date.now() - 30 * 86400e3);
    fs.utimesSync(path.join(dir, name), old, old);
    storeFile(dir, PNG);
    assert.ok(Date.now() - fs.statSync(path.join(dir, name)).mtimeMs < 60e3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('unreferencedFiles lists stored images no text mentions and older than the grace period, oldest first', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr8r-'));
  const now = Date.UTC(2026, 10, 13);
  const put = (name, days) => {
    fs.writeFileSync(path.join(dir, name), 'x'.repeat(days));
    const t = new Date(now - days * 86400e3);
    fs.utimesSync(path.join(dir, name), t, t);
  };
  const h = c => c.repeat(64);
  try {
    put(`${h('a')}.png`, 30); // unreferenced and old
    put(`${h('b')}.jpg`, 10); // unreferenced and old
    put(`${h('c')}.png`, 30); // in a comment
    put(`${h('d')}.webp`, 30); // only in a snapshot
    put(`${h('e')}.gif`, 6); // too new
    put('notes.txt', 30); // not a stored image
    put(`${h('f')}.png.tmp`, 30);
    const texts = [`{"text":"![x](/files/${h('c')}.png)"}`, `<img src="/files/${h('d')}.webp">`];
    assert.deepEqual(
      unreferencedFiles(dir, texts, { now }).map(f => [f.name, f.size]),
      [
        [`${h('a')}.png`, 30],
        [`${h('b')}.jpg`, 10],
      ],
    );
    assert.equal(FILE_GRACE_MS, 7 * 86400e3);
    assert.deepEqual(unreferencedFiles(path.join(dir, 'missing'), [], { now }), [], 'no files/ yet');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
