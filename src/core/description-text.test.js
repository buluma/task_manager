import assert from 'node:assert/strict';
import { test } from 'node:test';
import { descriptionToText } from './description-text.js';
import { markdownToHtml } from './markdown.js';

test('converts markdown descriptions to plain text and preserves the fenced script', () => {
  const path = `/files/${'a'.repeat(64)}.png`;
  const script = '  const message = "a < b & c";\n\n  console.log(\'result\', message);  ';
  const markdown = [
    '# Reproduction',
    '',
    '- First step',
    '- Second step',
    '',
    '[Reference](https://example.com/?a=1&b=2)',
    '',
    `![Screenshot](${path})`,
    '',
    '```js',
    script,
    '```',
  ].join('\n');
  const output = descriptionToText(markdownToHtml(markdown, { images: true }));

  assert.match(output, /^Reproduction\n\n- First step\n- Second step\n\n/);
  assert.match(output, /https:\/\/example\.com\/\?a=1&b=2/);
  assert.equal(output.split(path).length, 2);
  assert.doesNotMatch(output, /<\/?[a-z][^>]*>|&(?:#\d+|[a-z]+);/i);
  assert.ok(output.endsWith(['```', script, '```'].join('\n')));
});

test('handles rich editor blocks and decodes text and URLs once', () => {
  const html = '<DIV>First&nbsp;line<br />Second &#x1f44b;</DIV>' + '<p><a title="1 > 0" href="https://example.com/?q=1&amp;x=2">Link</a> &amp;lt;</p>';
  assert.equal(descriptionToText(html), 'First\u00a0line\nSecond 👋\n\nLink (https://example.com/?q=1&x=2) &lt;');
});

test('keeps image alt text and uploaded paths', () => {
  const html = '<p><a href="/files/a.png"><img src="/files/a.png" alt="Diagram &amp; notes"></a></p><p><img src="/files/b.png"></p>';
  assert.equal(descriptionToText(html), 'Diagram & notes (/files/a.png)\n\n/files/b.png');
});

test('numbers ordered lists and honors their start attribute', () => {
  const html = '<ol><li>One</li><li>Two</li></ol><ol start="0"><li>Zero</li><li>One</li></ol>';
  assert.equal(descriptionToText(html), '1. One\n2. Two\n\n0. Zero\n1. One');
});

test('indents nested ordered and unordered lists and resumes the parent numbering', () => {
  const html = '<ol><li>A<ul><li>B<ol start="4"><li>C</li></ol></li></ul></li><li>D</li></ol>';
  assert.equal(descriptionToText(html), '1. A\n  - B\n    4. C\n2. D');
  assert.equal(descriptionToText('<ul><li>A<ul><li>B</li></ul></li></ul>'), '- A\n  - B');
  const withCode = '<ol><li>A<ul><li>B<pre><code>  x</code></pre></li><li>C</li></ul></li><li>D</li></ol>';
  assert.equal(descriptionToText(withCode), '1. A\n  - B\n\n```\n  x\n```\n\n  - C\n2. D');
});

test('labels code fences without changing code whitespace', () => {
  const code = '  const x = 1;  \r\n\r\n\tconst fence = "```";\n';
  const html = `<pre><code class="highlight language-js">${code}</code></pre>`;
  assert.equal(descriptionToText(html), `\`\`\`\`js\n${code}\n\`\`\`\``);
});
