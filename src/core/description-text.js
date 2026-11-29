const ENTITIES = new Map([
  ['amp', '&'],
  ['apos', "'"],
  ['gt', '>'],
  ['lt', '<'],
  ['nbsp', '\u00a0'],
  ['quot', '"'],
]);

function decodeEntities(text) {
  return text.replace(/&(#(?:\d+|x[\da-f]+)|[a-z]+);/gi, (entity, name) => {
    if (name[0] !== '#') return ENTITIES.get(name.toLowerCase()) ?? entity;
    const hex = name[1].toLowerCase() === 'x';
    const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '\ufffd';
  });
}

const TAG = /<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi;
const BLOCK = /^(?:blockquote|div|h[1-6]|hr|ol|p|ul)$/;

function attribute(attributes, name) {
  for (const [, key, doubleQuoted, singleQuoted, unquoted] of attributes.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)) {
    if (key.toLowerCase() === name) return decodeEntities(doubleQuoted ?? singleQuoted ?? unquoted ?? '');
  }
  return '';
}

function proseToText(html) {
  let text = '';
  let offset = 0;
  let link;
  for (const match of html.matchAll(TAG)) {
    const [tag, closing, name, attributes] = match;
    text += decodeEntities(html.slice(offset, match.index));
    offset = match.index + tag.length;
    if (!name) continue;
    const element = name.toLowerCase();
    if (BLOCK.test(element)) text += '\n\n';
    else if (element === 'br') text += '\n';
    else if (element === 'li' && !closing) text += '\n- ';
    else if (element === 'img' && !closing) {
      const path = attribute(attributes, 'src');
      if (path.startsWith('/files/')) {
        text += path;
        if (link?.url === path) link = undefined;
      }
    } else if (element === 'a') {
      if (!closing) link = { url: attribute(attributes, 'href'), start: text.length };
      else if (link) {
        const label = text.slice(link.start).trim();
        if (link.url && label !== link.url) text += label ? ` (${link.url})` : link.url;
        link = undefined;
      }
    }
  }
  return text + decodeEntities(html.slice(offset));
}

export function descriptionToText(html) {
  const parts = String(html ?? '').split(/<pre(?:\s[^>]*)?>([\s\S]*?)<\/pre\s*>/gi);
  return parts
    .map((part, index) => {
      if (index % 2 === 0)
        return proseToText(part)
          .replace(/\n[ \t]*(?=\n)/g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trim();
      const code = proseToText(part);
      // Use a longer fence if the code already contains a run of backticks.
      let length = 3;
      for (const [run] of code.matchAll(/`{3,}/g)) length = Math.max(length, run.length + 1);
      const fence = '`'.repeat(length);
      return `${fence}\n${code}\n${fence}`;
    })
    .filter(Boolean)
    .join('\n\n');
}
