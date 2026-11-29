import { RICH_TEXT_TAGS, isStoredImage } from './markdown.js';

function descriptionTemplate(html) {
  const template = document.createElement('template');
  template.innerHTML = typeof html === 'string' ? html : '';
  return template;
}

export function descriptionForEdit(html) {
  const template = descriptionTemplate(html);
  const nodes = template.content.childNodes;
  const paragraph = nodes.length === 1 && nodes[0].localName === 'p' ? nodes[0] : null;
  const text = paragraph ? paragraph.childNodes : nodes;
  // Keep the plain textarea experience for empty and single-paragraph descriptions.
  const markup = !Array.from(text).every(node => node.nodeType === 3);
  const value = markup ? cleanDescription(template) : Array.from(text, node => node.nodeValue).join('');
  return { markup, value: value.replace(/\r\n?/g, '\n') };
}

const DROP_RICH_TEXT_TAGS = new Set(['embed', 'iframe', 'math', 'noscript', 'object', 'script', 'style', 'svg', 'template']);

/* Task descriptions come from shared workspace state, but the editor only needs a small set of rich-text tags, and
   images stored on this server (uploaded by pasting or dropping one in, or from a markdown description). */
export function safeDescription(html) {
  return cleanDescription(descriptionTemplate(html));
}

function cleanDescription(template) {
  const doc = template.ownerDocument;

  const cleanChildren = node => {
    const fragment = doc.createDocumentFragment();
    for (const child of node.childNodes) {
      const clean = cleanNode(child);
      if (clean) fragment.append(clean);
    }
    return fragment;
  };
  const cleanNode = node => {
    if (node.nodeType === 3) return doc.createTextNode(node.nodeValue);
    if (node.nodeType !== 1) return null;

    const tag = node.localName.toLowerCase();
    if (DROP_RICH_TEXT_TAGS.has(tag)) return null;
    if (tag === 'img') {
      const src = node.getAttribute('src');
      if (!isStoredImage(src)) return null;
      const img = doc.createElement('img');
      img.setAttribute('src', src);
      img.setAttribute('alt', node.getAttribute('alt') || '');
      img.setAttribute('loading', 'lazy');
      return img;
    }
    if (!RICH_TEXT_TAGS.has(tag)) return cleanChildren(node);

    const clean = doc.createElement(tag);
    if (tag === 'a') {
      let url;
      try {
        url = new URL(node.getAttribute('href') || '', doc.baseURI);
      } catch {
        return cleanChildren(node);
      }
      if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return cleanChildren(node);
      clean.setAttribute('href', url.href);
      clean.setAttribute('target', '_blank');
      clean.setAttribute('rel', 'noopener noreferrer');
    }
    clean.append(cleanChildren(node));
    return clean;
  };

  const clean = cleanChildren(template.content);
  const container = doc.createElement('div');
  container.append(clean);
  return container.innerHTML;
}
