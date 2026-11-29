import { test } from 'node:test';
import assert from 'node:assert/strict';
import { app, fields, S, task, emptyWorkspace } from './app-harness.js';

const IMAGE = `/files/${'a'.repeat(64)}.png`;
const IMAGE_ONLY = `<img src="${IMAGE}">`;
const RICH = `<p>Ship <b>bold</b> &amp; <i>it</i></p><p>Second para</p>${IMAGE_ONLY}`;

function editDescription(desc, edit) {
  const data = emptyWorkspace();
  const project = data.projects[0];
  S.data = {
    ...data,
    tasks: [
      {
        id: 't1',
        key: 'GR-1',
        project: project.id,
        title: 'T',
        status: 'todo',
        priority: 'none',
        assignee: data.me,
        labels: [],
        subtasks: [],
        deps: [],
        desc,
      },
    ],
  };
  S.ui.modals = [];
  app.A.editTask({ dataset: { id: 't1' } });
  fields['#f-title'] = { value: S.ui.form.title };
  fields['#f-desc'] = { value: edit(S.ui.form.desc) };
  try {
    app.A.submitTask();
    return task('t1');
  } finally {
    delete fields['#f-title'];
    delete fields['#f-desc'];
  }
}

for (const [name, edit, priority, suffix] of [
  ['untouched', desc => desc, 'none', ''],
  [
    'priority only',
    desc => {
      S.ui.form.priority = 'high';
      return desc;
    },
    'high',
    '',
  ],
  ['appended text', desc => desc + ' now', 'none', ' now'],
]) {
  test(`editing a rich task description: ${name}`, () => {
    const saved = editDescription(RICH, edit);
    assert.equal(saved.priority, priority);
    assert.match(saved.desc, /^<p>Ship <b>bold<\/b> &amp; <i>it<\/i><\/p><p>Second para<\/p>/);
    assert.ok(saved.desc.includes(`<img src="${IMAGE}"`));
    assert.ok(saved.desc.endsWith(suffix));
    assert.doesNotMatch(saved.desc, /&amp;amp;/);
    if (!suffix) assert.equal(saved.desc, RICH);
  });
}

test('adding a caption keeps an image-only task description', () => {
  const saved = editDescription(IMAGE_ONLY, desc => desc + 'Caption');
  assert.ok(saved.desc.includes(`<img src="${IMAGE}"`));
  assert.ok(saved.desc.endsWith('Caption'));
  assert.doesNotMatch(saved.desc, /&amp;amp;/);
});

test('plain text still saves as an escaped paragraph', () => {
  const saved = editDescription('<p>Before &amp; after</p>', desc => desc + '  2 < 3');
  assert.equal(saved.desc, '<p>Before &amp; after  2 &lt; 3</p>');
});

test('edited description markup only keeps stored images', () => {
  const saved = editDescription(IMAGE_ONLY, desc => desc + '<img src="/files/short.png"><img src="https://example.com/image.png">');
  assert.equal(saved.desc, `<img src="${IMAGE}" alt="" loading="lazy">`);
});
