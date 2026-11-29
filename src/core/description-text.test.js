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
