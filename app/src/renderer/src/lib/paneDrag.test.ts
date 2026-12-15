import assert from 'node:assert/strict';
import test from 'node:test';
import { dropLayout, dropSide } from './paneDrag';

test('dropSide: четверть у края — этот край, иначе середина', () => {
  const r = { left: 100, top: 100, width: 400, height: 200 };
  assert.equal(dropSide(r, 300, 200), 'center');
  assert.equal(dropSide(r, 110, 200), 'left');
  assert.equal(dropSide(r, 490, 200), 'right');
  assert.equal(dropSide(r, 300, 110), 'top');
  assert.equal(dropSide(r, 300, 290), 'bottom');
});

test('dropLayout: середина — поменять местами или заменить', () => {
  const two = { first: 'terminal', second: 'browser' } as const;
  // Соседний инструмент на середину — местами.
  assert.deepEqual(dropLayout(two, 'browser', 'a', 'center'), { first: 'browser', second: 'terminal' });
  // Новый (из полосы) — вместо этого.
  assert.deepEqual(dropLayout(two, 'design', 'b', 'center'), { first: 'terminal', second: 'design' });
  // Сам на себя — ничего.
  assert.equal(dropLayout(two, 'terminal', 'a', 'center'), null);
});

test('dropLayout: край — рядом с этой стороны, столбцами или строками', () => {
  const one = { first: 'browser', second: null } as const;
  assert.deepEqual(dropLayout(one, 'design', 'a', 'right'), { first: 'browser', second: 'design', dir: 'row' });
  assert.deepEqual(dropLayout(one, 'design', 'a', 'top'), { first: 'design', second: 'browser', dir: 'col' });
  // Единственную половину к её же краю — некуда.
  assert.equal(dropLayout(one, 'browser', 'a', 'left'), null);
  const two = { first: 'terminal', second: 'browser' } as const;
  // Вторую половину — к верхнему краю первой: строками, она сверху.
  assert.deepEqual(dropLayout(two, 'browser', 'a', 'top'), { first: 'browser', second: 'terminal', dir: 'col' });
  // Свою половину к своему краю — рядом с соседней.
  assert.deepEqual(dropLayout(two, 'browser', 'b', 'bottom'), { first: 'terminal', second: 'browser', dir: 'col' });
  // Новый к краю первой — рядом с ней, вторая уступает место.
  assert.deepEqual(dropLayout(two, 'design', 'a', 'left'), { first: 'design', second: 'terminal', dir: 'row' });
});
