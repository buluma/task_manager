import assert from 'node:assert/strict';
import { test } from 'node:test';
import { S, emptyWorkspace } from './app-harness.js';
import { TEAMS_SEED } from '../src/core/constants.js';
import { removeMember } from '../src/core/members.js';

const { pageSearch } = await import('../src/pages/search.js');

test('comment search results show a fallback author after member removal and still open the task', () => {
  const ws = emptyWorkspace();
  ws.teams = TEAMS_SEED.map(team => ({ ...team }));
  const author = {
    id: 'm2',
    name: 'Ada Lovelace',
    email: 'ada@x.io',
    role: 'Member',
    team: 'product',
    title: 'Member',
    c: '#888',
    status: 'active',
    last: 0,
    tz: '',
  };
  ws.members.push(author);
  ws.projects[0].members.push(author.id);
  ws.tasks = [
    { id: 't1', key: 'GR-1', project: 'p1', title: 'Engine', desc: '', status: 'todo', assignee: author.id, subtasks: [], deps: [], labels: [], order: 1 },
  ];
  ws.comments = [{ id: 'c1', task: 't1', by: author.id, text: 'zebracorn analytical engine', at: Date.now() - 60000 }];
  S.data = ws;
  Object.assign(S.ui, { searchQ: 'zebracorn', searchCat: 'all' });

  assert.match(pageSearch(), />Ada Lovelace<\/b> on Engine/);

  removeMember(S.data, author);

  const html = pageSearch();
  assert.match(html, /data-a="openTask" data-id="t1">.*>Former member<\/b> on Engine.*analytical engine/);
});
