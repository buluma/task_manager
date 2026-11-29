// Minimal template and element operations for description fixtures in the action harness.
// Fixtures use balanced tags, quoted attributes and the entities produced by esc().
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const decode = text => text.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => entities[name]);
const escapeText = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const voidTags = new Set(['br', 'hr', 'img']);

function fragment() {
  return {
    childNodes: [],
    append(node) {
      this.childNodes.push(...(node.nodeType === 11 ? node.childNodes : [node]));
    },
    nodeType: 11,
  };
}

function element(tag) {
  const attributes = new Map();
  return {
    ...fragment(),
    nodeType: 1,
    localName: tag,
    getAttribute: name => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value),
    get innerHTML() {
      return this.childNodes.map(node => node.html).join('');
    },
    get html() {
      const attrs = Array.from(attributes, ([name, value]) => ` ${name}="${escapeText(value).replace(/"/g, '&quot;')}"`).join('');
      return `<${tag}${attrs}>${voidTags.has(tag) ? '' : `${this.innerHTML}</${tag}>`}`;
    },
  };
}

function textNode(value) {
  return { nodeType: 3, nodeValue: value, html: escapeText(value) };
}

export function descriptionTemplate() {
  const content = fragment();
  return {
    ownerDocument: {
      baseURI: 'http://localhost/',
      createElement: element,
      createDocumentFragment: fragment,
      createTextNode: textNode,
    },
    content,
    set innerHTML(html) {
      const stack = [content];
      for (const token of html.match(/<\/?[a-z][^>]*>|[^<]+|</gi) || []) {
        const tag = /^<(\/?)([a-z][\w-]*)/i.exec(token);
        if (!tag) {
          stack.at(-1).append(textNode(decode(token)));
        } else if (tag[1]) {
          if (stack.at(-1).localName === tag[2]) stack.pop();
        } else {
          const node = element(tag[2]);
          for (const [, name, value] of token.matchAll(/([\w-]+)="([^"]*)"/g)) node.setAttribute(name, decode(value));
          stack.at(-1).append(node);
          if (!voidTags.has(tag[2])) stack.push(node);
        }
      }
    },
  };
}
