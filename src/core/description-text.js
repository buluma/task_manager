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
const BLOCK = /^(?:blockquote|div|h[1-6]|hr|p)$/;

function attribute(attributes, name) {
  for (const [, key, doubleQuoted, singleQuoted, unquoted] of attributes.matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)) {
    if (key.toLowerCase() === name) return decodeEntities(doubleQuoted ?? singleQuoted ?? unquoted ?? '');
  }
  return '';
}

function proseToText(html, lists = []) {
  let text = '';
  let offset = 0;
  let link;
  for (const match of html.matchAll(TAG)) {
    const [tag, closing, name, attributes] = match;
    text += decodeEntities(html.slice(offset, match.index));
    offset = match.index + tag.length;
    if (!name) continue;
    const element = name.toLowerCase();
    if (element === 'ol' || element === 'ul') {
      if (closing) {
        lists.pop();
        if (!lists.length) text += '\n\n';
        else if (!text.endsWith('\n')) text += '\n';
      } else {
        if (!lists.length) text += '\n\n';
        const start = attribute(attributes, 'start').trim();
        lists.push({ next: element === 'ol' ? (/^[+-]?\d+$/.test(start) ? BigInt(start) : 1n) : null });
      }
    } else if (BLOCK.test(element)) text += '\n\n';
    else if (element === 'br') text += '\n';
    else if (element === 'li' && !closing) {
      const list = lists.at(-1);
      const marker = list?.next != null ? `${list.next++}.` : '-';
      const indent = '  '.repeat(Math.max(0, lists.length - 1));
      // Reuse a newline from the HTML or from the end of a nested list.
      const line = text.replace(/\r?\n[ \t]*$/, '') + '\n';
      text = `${line}${indent}${marker} `;
    } else if (element === 'img' && !closing) {
      const path = attribute(attributes, 'src');
      if (path.startsWith('/files/')) {
        const alt = attribute(attributes, 'alt').trim();
        text += alt ? `${alt} (${path})` : path;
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
  const lists = [];
  return parts
    .map((part, index) => {
      if (index % 2 === 0) {
        const inList = lists.length > 0;
        const prose = proseToText(part, lists)
          .replace(/\n[ \t]*(?=\n)/g, '\n')
          .replace(/\n{3,}/g, '\n\n')
          .trimEnd();
        // A code block can split a list across multiple prose chunks.
        return inList ? prose.replace(/^(?:[ \t]*\r?\n)+/, '') : prose.trimStart();
      }
      const code = proseToText(part);
      const codeTag = part.trimStart().matchAll(TAG).next().value;
      const codeClass = codeTag?.index === 0 && !codeTag[1] && codeTag[2]?.toLowerCase() === 'code' ? attribute(codeTag[3], 'class') : '';
      const language = codeClass.match(/(?:^|\s)language-([\w.+#-]+)(?=\s|$)/)?.[1] ?? '';
      // Use a longer fence if the code already contains a run of backticks.
      let length = 3;
      for (const [run] of code.matchAll(/`{3,}/g)) length = Math.max(length, run.length + 1);
      const fence = '`'.repeat(length);
      return `${fence}${language}\n${code}\n${fence}`;
    })
    .filter(Boolean)
    .join('\n\n');
}
