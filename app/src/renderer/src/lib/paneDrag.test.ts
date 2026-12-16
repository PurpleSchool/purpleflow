import assert from 'node:assert/strict';
import test from 'node:test';
import { stripIndex } from './paneDrag';
import { NO_PANES, closePane, openPane, parseGroups, showPane, togglePane, usableGroups, type PaneGroups } from './paneGroups';

test('stripIndex: место — по серединам вкладок левее указателя', () => {
  assert.equal(stripIndex([50, 150, 250], 10), 0);
  assert.equal(stripIndex([50, 150, 250], 200), 2);
  assert.equal(stripIndex([50, 150, 250], 900), 3);
});

test('панели: значок полосы открывает во второй панели, ⌥ — рядом с чатом, повторно — закрывает', () => {
  let g: PaneGroups = togglePane(NO_PANES, 'browser');
  assert.deepEqual(g, { main: [], side: ['browser'], mainActive: null, sideActive: 'browser' });
  g = togglePane(g, 'design', true);
  assert.deepEqual(g.main, ['design']);
  assert.equal(g.mainActive, 'design');
  // Открыт за другой вкладкой — выбрать; виден — закрыть, выбранной становится соседняя (в первой панели — чат).
  g = togglePane(g, 'terminal');
  assert.equal(g.sideActive, 'terminal');
  g = togglePane(g, 'browser');
  assert.equal(g.sideActive, 'browser');
  g = togglePane(g, 'browser');
  assert.deepEqual(g.side, ['terminal']);
  assert.equal(g.sideActive, 'terminal');
  g = togglePane(g, 'design');
  assert.deepEqual(g.main, []);
  assert.equal(g.mainActive, null, 'остался чат');
});

test('панели: перетаскивание — переезд между панелями и порядок вкладок', () => {
  let g: PaneGroups = { main: [], side: ['browser', 'terminal', 'design'], mainActive: null, sideActive: 'design' };
  g = openPane(g, 'browser', 'main');
  assert.deepEqual(g, { main: ['browser'], side: ['terminal', 'design'], mainActive: 'browser', sideActive: 'design' });
  // В своей панели — на новое место: индекс считается по полосе до переноса.
  g = openPane(g, 'terminal', 'side', 2);
  assert.deepEqual(g.side, ['design', 'terminal']);
  g = openPane(g, 'terminal', 'side', 0);
  assert.deepEqual(g.side, ['terminal', 'design']);
  // Последний инструмент уехал — второй панели нет.
  g = openPane(openPane(g, 'terminal', 'main', 0), 'design', 'main');
  assert.deepEqual(g, { main: ['terminal', 'browser', 'design'], side: [], mainActive: 'design', sideActive: null });
  assert.deepEqual(closePane(g, 'design').mainActive, 'browser');
  assert.equal(showPane(g, 'files').sideActive, 'files');
});

test('панели: без проекта — без «Изменений»; из сохранённого — только знакомое и без повторов', () => {
  const g: PaneGroups = { main: ['git'], side: ['code', 'files'], mainActive: 'git', sideActive: 'code' };
  assert.deepEqual(
    usableGroups(g, (p) => p !== 'git' && p !== 'code'),
    { main: [], side: ['files'], mainActive: null, sideActive: 'files' },
  );
  assert.deepEqual(
    parseGroups({ main: ['browser', 'nope', 'browser'], side: ['browser', 'files'], mainActive: 'x' }, ['browser', 'files']),
    {
      main: ['browser'],
      side: ['files'],
      mainActive: null,
      sideActive: 'files',
    },
  );
  assert.equal(parseGroups('x', ['files']), null);
});
