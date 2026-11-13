import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_IMAGE, imageHtml, imageMarkdown, imagesIn, insertImage, uploadImage } from './uploads.js';

const file = (name, type, size = 10) => ({ name, type, size });

test('imagesIn keeps png, jpeg, gif and webp files and nothing else', () => {
  const list = [
    file('a.png', 'image/png'),
    file('b.svg', 'image/svg+xml'),
    file('c.txt', 'text/plain'),
    file('d.jpg', 'image/jpeg'),
    file('e.webp', 'image/webp'),
    file('f.gif', 'image/gif'),
  ];
  assert.deepEqual(
    imagesIn(list).map(f => f.name),
    ['a.png', 'd.jpg', 'e.webp', 'f.gif'],
  );
  assert.deepEqual(imagesIn(null), []);
  assert.deepEqual(imagesIn(undefined), []);
});

test('imageMarkdown makes an image line whose alt cannot break out of the brackets', () => {
  const url = '/files/x.png';
  assert.equal(imageMarkdown('shot.png', url), '![shot.png](/files/x.png)');
  assert.equal(imageMarkdown('a [b]\nc.png', url), '![a b c.png](/files/x.png)');
  assert.equal(imageMarkdown('', url), '![image](/files/x.png)');
  assert.equal(imageMarkdown(undefined, url), '![image](/files/x.png)');
});

test('imageHtml makes an <img> for the description editor, with the name escaped as its alt', () => {
  const url = '/files/x.png';
  assert.equal(imageHtml('shot.png', url), '<img src="/files/x.png" alt="shot.png" loading="lazy">');
  assert.equal(imageHtml('a "b" <c>\n.png', url), '<img src="/files/x.png" alt="a &quot;b&quot; &lt;c&gt; .png" loading="lazy">');
  assert.equal(imageHtml('', url), '<img src="/files/x.png" alt="image" loading="lazy">');
});

test('insertImage puts the image on its own line at the caret', () => {
  const img = '![a](/files/x.png)';
  assert.deepEqual(insertImage('', 0, 0, img), { text: img, caret: img.length });
  assert.deepEqual(insertImage('look', 4, 4, img), { text: `look\n${img}`, caret: 5 + img.length });
  assert.deepEqual(insertImage('look\n', 5, 5, img), { text: `look\n${img}`, caret: 5 + img.length });
  assert.deepEqual(insertImage('ab', 1, 1, img), { text: `a\n${img}\nb`, caret: 2 + img.length });
  assert.deepEqual(insertImage('a\nb', 2, 2, img), { text: `a\n${img}\nb`, caret: 2 + img.length });
  assert.deepEqual(insertImage('a XX b', 2, 4, img), { text: `a \n${img}\n b`, caret: 3 + img.length }, 'a selection is replaced');
});

test('uploadImage posts the bytes with their type and returns the stored url', async () => {
  const calls = [];
  const f = file('a.png', 'image/png');
  const url = await uploadImage(f, async (route, init) => {
    calls.push([route, init]);
    return { ok: true, json: async () => ({ file: { url: '/files/x.png' } }) };
  });
  assert.equal(url, '/files/x.png');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/api/files');
  assert.deepEqual([calls[0][1].method, calls[0][1].headers['content-type'], calls[0][1].body], ['POST', 'image/png', f]);
});

test('uploadImage refuses big or non-image files before sending, and reports what the server says', async () => {
  const never = async () => assert.fail('nothing should be sent');
  await assert.rejects(uploadImage(file('a.png', 'image/png', MAX_IMAGE + 1), never), /at most 5 MB/);
  await assert.rejects(uploadImage(file('a.svg', 'image/svg+xml'), never), /png, jpeg, gif or webp/);
  const refuse = async () => ({ ok: false, status: 415, json: async () => ({ error: 'only png, jpeg, gif or webp images can be uploaded' }) });
  await assert.rejects(uploadImage(file('a.png', 'image/png'), refuse), /only png/);
  const broken = async () => ({ ok: false, status: 502, json: async () => Promise.reject(new Error('not json')) });
  await assert.rejects(uploadImage(file('a.png', 'image/png'), broken), /502/);
});
