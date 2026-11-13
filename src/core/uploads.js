/* Images pasted or dropped into a comment box or the description editor: sent to the server's file store
   (server/files.js) and written into the comment as markdown, which comments render (markdown.js), or into the
   description as an <img>. The server checks the bytes again; these checks only spare an upload it would refuse. */

export const MAX_IMAGE = 5 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/* The images among a FileList (or array of files), in order. */
export const imagesIn = files => [...(files || [])].filter(f => TYPES.includes(f.type));

/* `![name](url)`, with brackets and line breaks taken out of the name so it cannot end the alt text early. */
export const imageMarkdown = (name, url) => `![${altOf(name)}](${url})`;
const altOf = name =>
  String(name || '')
    .replace(/[[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim() || 'image';

/* `<img>` for the description editor, which keeps it only for a stored image (drawer.js); the name is its alt. */
export const imageHtml = (name, url) => `<img src="${attr(url)}" alt="${attr(altOf(name))}" loading="lazy">`;
const attr = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/* `text` with `img` in place of the selection start..end, on a line of its own; `caret` is just after it. */
export function insertImage(text, start, end, img) {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before && !before.endsWith('\n') ? '\n' : '';
  const trail = after && !after.startsWith('\n') ? '\n' : '';
  return { text: before + lead + img + trail + after, caret: before.length + lead.length + img.length };
}

/* Uploads one image and returns its url, or throws an Error saying why not. */
export async function uploadImage(file, send = fetch) {
  if (!TYPES.includes(file.type)) throw new Error('Only png, jpeg, gif or webp images can be attached');
  if (file.size > MAX_IMAGE) throw new Error(`${file.name || 'That image'} is too big: at most 5 MB`);
  const r = await send('/api/files', { method: 'POST', headers: { 'content-type': file.type }, body: file });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body?.error || `Upload failed (${r.status})`);
  return body.file.url;
}
