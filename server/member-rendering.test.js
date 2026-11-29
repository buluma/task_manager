import { test } from 'node:test';
import assert from 'node:assert/strict';
import { S, emptyWorkspace } from './app-harness.js';
import { addComment } from './comments.js';
import { changeCtx } from './tasks.js';
import { addTask } from '../src/core/tasks.js';
import { removeMember } from '../src/core/members.js';

const { drawerHtml } = await import('../src/overlays/drawer.js');
const { inboxItem } = await import('../src/pages/inbox.js');
const { actHtml } = await import('../src/components/task-list.js');

test('comment history names current and removed members consistently', () => {
  const data = (S.data = emptyWorkspace());
  const author = { id: 'agent-taylor', name: 'Taylor & Co.', agent: true };
  data.members.push(author);
  const now = Date.now();
  const task = addTask(data, data.projects[0], { title: 'Review the draft' }, changeCtx(data, now));
  data.actor = author.id;
  const comment = addComment(data, task.key, { text: 'Looks good' }, now);
  delete data.actor;
  comment.re = { '👍': [author.id, data.me] };

  const [activity] = data.activity;
  const [notification] = data.notifs;
  function renderedNames() {
    S.ui.drawerTab = 'comments';
    const comments = drawerHtml(task);
    S.ui.drawerTab = 'activity';
    return {
      comment: comments.match(/class="who"><b>([^<]*)<\/b>/)?.[1],
      reaction: comments.match(/data-a="react"[^>]* title="([^"]*)"/)?.[1],
      drawerActivity: drawerHtml(task).match(/class="grow"><b>([^<]*)<\/b> commented on/)?.[1],
      inbox: inboxItem(notification, false).match(/<b style="font-weight:600">([^<]*)<\/b>/)?.[1],
      feed: actHtml(activity).match(/class="grow"><b>([^<]*)<\/b>/)?.[1],
    };
  }

  const currentName = 'Taylor &amp; Co.';
  assert.deepEqual(renderedNames(), {
    comment: currentName,
    reaction: currentName + ', Me',
    drawerActivity: currentName,
    inbox: currentName,
    feed: currentName,
  });

  removeMember(data, author);
  const fallback = 'Former member';
  assert.deepEqual(renderedNames(), {
    comment: fallback,
    reaction: fallback + ', Me',
    drawerActivity: fallback,
    inbox: fallback,
    feed: fallback,
  });
});
