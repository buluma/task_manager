import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RICH_TEXT_TAGS, isStoredImage, markMentions, markdownToHtml } from './markdown.js';

const md = markdownToHtml;

test('paragraphs and line breaks', () => {
  assert.equal(md('one\ntwo\n\nthree'), '<p>one<br>two</p><p>three</p>');
  assert.equal(md('  \n  '), '');
});

test('headings map to small heading levels', () => {
  assert.equal(md('# Big'), '<h3>Big</h3>');
  assert.equal(md('## Mid'), '<h4>Mid</h4>');
  assert.equal(md('### Small\n#### Smaller\n###### Tiny'), '<h5>Small</h5><h6>Smaller</h6><h6>Tiny</h6>');
  assert.equal(md('#nospace'), '<p>#nospace</p>');
});

test('inline styles: bold, italic, strike and code', () => {
  assert.equal(
    md('a **bold** and *it* and _it2_ and ~~gone~~ and `code`'),
    '<p>a <b>bold</b> and <i>it</i> and <i>it2</i> and <s>gone</s> and <code>code</code></p>',
  );
});

test('inline code is literal: markdown inside it is not interpreted', () => {
  assert.equal(md('`**not bold** <b>`'), '<p><code>**not bold** &lt;b&gt;</code></p>');
});

test('words that only look like emphasis are left alone', () => {
  assert.equal(md('snake_case_name and src/*.js and 2 * 3 * 4'), '<p>snake_case_name and src/*.js and 2 * 3 * 4</p>');
});

test('bullet and numbered lists', () => {
  assert.equal(md('* one\n* two **b**\n\n1. first\n2. second'), '<ul><li>one</li><li>two <b>b</b></li></ul><ol><li>first</li><li>second</li></ol>');
  assert.equal(md('- dash\n- items'), '<ul><li>dash</li><li>items</li></ul>');
  assert.equal(md('text\n* then list'), '<p>text</p><ul><li>then list</li></ul>');
});

test('fenced code blocks keep their text verbatim, escaped', () => {
  assert.equal(md('```\n[WARN] a < b && c\n  indented\n```'), '<pre><code>[WARN] a &lt; b &amp;&amp; c\n  indented</code></pre>');
  assert.equal(md('```js\nlet x = 1;\n```\nafter'), '<pre><code>let x = 1;</code></pre><p>after</p>');
  assert.equal(md('```\nunclosed'), '<pre><code>unclosed</code></pre>');
});

test('tables are kept as aligned preformatted text', () => {
  assert.equal(md('| a | b |\n| -- | -- |\n| 1 | 2 |'), '<pre>| a | b |\n| -- | -- |\n| 1 | 2 |</pre>');
});

test('blockquotes and rules', () => {
  assert.equal(md('> quoted\n> more'), '<blockquote>quoted<br>more</blockquote>');
  assert.equal(md('above\n\n---\n\nbelow'), '<p>above</p><hr><p>below</p>');
});

test('links: markdown links and bare URLs for http(s) and mailto, nothing else', () => {
  assert.equal(
    md('[docs](https://example.com/a?b=1&c=2)'),
    '<p><a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs</a></p>',
  );
  assert.equal(
    md('see http://10.0.0.189:3190, ok.'),
    '<p>see <a href="http://10.0.0.189:3190" target="_blank" rel="noopener noreferrer">http://10.0.0.189:3190</a>, ok.</p>',
  );
  assert.equal(md('[x](javascript:alert(1))'), '<p>[x](javascript:alert(1))</p>');
  assert.equal(md('[mail](mailto:a@b.co)'), '<p><a href="mailto:a@b.co" target="_blank" rel="noopener noreferrer">mail</a></p>');
});

test('HTML in the input is always escaped, whatever the position', () => {
  const html = md('<script>alert(1)</script>\n\n# <img src=x onerror=alert(1)>\n\n* <b onclick=x>\n\n> <i>\n\n[<u>t</u>](https://e.co/"onmouseover="x)');
  assert.doesNotMatch(html, /<script|<img|<b onclick|<i>|<u>|onmouseover="x/);
  assert.match(html, /&lt;script&gt;/);
});

test('markMentions wraps @Name in text only, never inside a tag or a link address', () => {
  const html = markdownToHtml('Thanks @Ada Lovelace, see https://example.com/@Ada and **@Me**');
  const out = markMentions(html, ['Ada Lovelace', 'Ada', 'Me']);
  assert.match(out, /Thanks <span class="mention">@Ada Lovelace<\/span>,/);
  assert.match(out, /href="https:\/\/example.com\/@Ada"/);
  assert.match(out, /<b><span class="mention">@Me<\/span><\/b>/);
  assert.match(out, />https:\/\/example.com\/@Ada<\/a>/); // nor in a link's text
  assert.equal(out.match(/class="mention"/g).length, 2);
});

test('markMentions matches escaped names, so a name with markup characters stays inert', () => {
  const out = markMentions(markdownToHtml('hi @<b>x</b>'), ['<b>x</b>']);
  assert.match(out, /<span class="mention">@&lt;b&gt;x&lt;\/b&gt;<\/span>/);
  assert.doesNotMatch(out, /<b>x<\/b>/);
});

test('images: with images on, a stored /files/ image renders, linked to itself; nothing else does', () => {
  const url = '/files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png';
  const img = alt => `<a class="md-img" href="${url}" target="_blank" rel="noopener noreferrer"><img src="${url}" alt="${alt}" loading="lazy"></a>`;
  const on = text => md(text, { images: true });
  assert.equal(on(`see\n\n![shot.png](${url})`), `<p>see</p><p>${img('shot.png')}</p>`);
  assert.equal(on(`![a "quoted" <b>](${url})`), `<p>${img('a &quot;quoted&quot; &lt;b&gt;')}</p>`);
  assert.equal(on(`![](${url})`), `<p>${img('')}</p>`);
  assert.equal(on(`![*not em*](${url})`), `<p>${img('*not em*')}</p>`, 'alt text is not formatted');
  assert.equal(on(`- ![x](${url})`), `<ul><li>${img('x')}</li></ul>`);
  // only stored images: no other origin, path, type or form
  for (const other of [
    '![x](https://evil.example/a.png)',
    '![x](/files/../state.json)',
    `![x](/files/${'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'.slice(1)}.png)`,
    '![x](/files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.svg)',
    '![x](javascript:alert(1))',
    '![x](data:image/png;base64,AAAA)',
  ])
    assert.doesNotMatch(on(other), /<img/, other);
  assert.equal(on('`![x](' + url + ')`'), `<p><code>![x](${url})</code></p>`, 'code spans stay literal');
  // without the option, image markdown stays text
  assert.equal(md(`![shot.png](${url})`), `<p>![shot.png](${url})</p>`);
});

test('markMentions leaves an image alt alone', () => {
  const html = md('![@Ada](/files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png) @Ada', { images: true });
  assert.equal(markMentions(html, ['Ada']).match(/class="mention"/g).length, 1);
});

test('isStoredImage accepts only a /files/ url the server stores', () => {
  const name = 'a'.repeat(64);
  for (const ext of ['png', 'jpg', 'gif', 'webp']) assert.equal(isStoredImage(`/files/${name}.${ext}`), true, ext);
  for (const other of [
    `/files/${name}.svg`,
    `/files/${name.slice(1)}.png`,
    `/files/${name}.png?x`,
    `https://evil.example/files/${name}.png`,
    `//evil.example/files/${name}.png`,
    '/files/../state.json',
    'data:image/png;base64,AAAA',
    '',
    null,
  ])
    assert.equal(isStoredImage(other), false, String(other));
});

test('the description editor keeps every tag a markdown description can have', () => {
  const text = [
    '# h3',
    '## h4',
    '### h5',
    '#### h6',
    '**b** *i* ~~s~~ `code` [link](https://x.example)',
    '- one',
    '1. two',
    '> quote',
    '---',
    '```',
    'pre',
    '```',
    `![x](/files/${'c'.repeat(64)}.png)`,
  ].join('\n\n');
  const tags = new Set([...md(text, { images: true }).matchAll(/<([a-z0-9]+)/g)].map(m => m[1]));
  tags.delete('img'); // kept by its own check, isStoredImage
  for (const tag of ['h3', 'h4', 'h5', 'h6', 'b', 'i', 's', 'code', 'a', 'ul', 'ol', 'li', 'blockquote', 'hr', 'pre', 'p'])
    assert.ok(tags.has(tag), `sample makes ${tag}`);
  assert.deepEqual(
    [...tags].filter(t => !RICH_TEXT_TAGS.has(t)),
    [],
  );
});
