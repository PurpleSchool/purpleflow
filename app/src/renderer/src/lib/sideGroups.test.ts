import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EARLIER, isCollapsed, loadCollapsed, projectGroupId, setCollapsed } from './sideGroups';

const none = loadCollapsed(null);

test('сворачивание групп: по дате свёрнута только «Ранее», и та раскрыта, если в ней открытая запись', () => {
  assert.equal(isCollapsed('date', 'date:today', none, {}), false);
  assert.equal(isCollapsed('date', 'date:week', none, {}), false);
  assert.equal(isCollapsed('date', EARLIER, none, {}), true);
  assert.equal(isCollapsed('date', EARLIER, none, { hasActive: true }), false);
});

test('сворачивание групп: по проектам раскрыт текущий проект, без него — самый свежий', () => {
  const a = projectGroupId('/p/a');
  const b = projectGroupId('/p/b');
  assert.equal(isCollapsed('project', a, none, { activeProject: '/p/a', firstProject: b }), false);
  assert.equal(isCollapsed('project', b, none, { activeProject: '/p/a', firstProject: b }), true);
  assert.equal(isCollapsed('project', b, none, { activeProject: null, firstProject: b }), false);
  assert.equal(isCollapsed('project', a, none, { activeProject: null, firstProject: b }), true);
  // Открыт чат без проекта — раскрыта «Без проекта».
  assert.equal(isCollapsed('project', projectGroupId(), none, { activeProject: '', firstProject: b }), false);
});

test('сворачивание групп: явный выбор важнее умолчаний и хранится отдельно для дат и проектов', () => {
  const a = projectGroupId('/p/a');
  let s = setCollapsed(none, 'project', a, true);
  s = setCollapsed(s, 'date', EARLIER, false);
  assert.equal(isCollapsed('project', a, s, { activeProject: '/p/a', hasActive: true }), true);
  assert.equal(isCollapsed('date', EARLIER, s, {}), false);
  assert.equal(isCollapsed('date', a, s, {}), false);
  assert.deepEqual(loadCollapsed(JSON.stringify(s)), s);
});

test('сворачивание групп: битое или чужое значение в хранилище — как пустое', () => {
  assert.deepEqual(loadCollapsed('{'), none);
  assert.deepEqual(loadCollapsed('{"date":{"date:earlier":"да","date:today":true},"project":5}'), {
    date: { 'date:today': true },
    project: {},
  });
});
