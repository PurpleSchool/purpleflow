import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCanvas } from '../../../shared/canvas';
import { nodeRef } from './canvasRefs';
import { PICK_RE } from './pickElement';

const doc = parseCanvas(
  JSON.stringify({
    nodes: [
      { id: 'd', type: 'file', file: 'урок 1.md', x: 0, y: 0, width: 400, height: 400 },
      { id: 'v', type: 'file', file: 'src/интервью.mp4', x: -600, y: 0, width: 400, height: 300 },
      { id: 'n', type: 'text', text: '# Главная  мысль\nвторая строка', x: -600, y: 400, width: 200, height: 100 },
      { id: 'g', type: 'group', label: 'Источники', x: -700, y: -50, width: 600, height: 600 },
    ],
    edges: [{ id: 'e', fromNode: 'v', toNode: 'd', label: 'для раздела 2' }],
  }),
);
const at = (id: string) => doc.nodes.find((n) => n.id === id)!;

test('нода доски для чата: метка-чип и описание со связями', () => {
  const r = nodeRef(doc, at('d'), '/p/Доска.canvas', '/p/урок 1.md');
  assert.equal(r.label, 'Документ «урок 1.md»');
  assert.match(r.full, /id `d`/);
  assert.match(r.full, /файл: `\/p\/урок 1\.md`/);
  assert.match(r.full, /материал для этой ноды: видео «интервью\.mp4» \(для раздела 2\)/);
  assert.match(nodeRef(doc, at('v'), '/p/Доска.canvas').full, /эта нода — материал для: документ «урок 1\.md»/);
  // Метка целиком — одним токеном поля ввода.
  assert.deepEqual(`⌖${r.label} `.match(PICK_RE), [`⌖${r.label}`]);
});

test('заметка, рамка и ненайденный файл', () => {
  assert.match(nodeRef(doc, at('n'), '/p/a.canvas').full, /текст: «# Главная мысль вторая строка»/);
  assert.equal(nodeRef(doc, at('n'), '/p/a.canvas').label, 'Заметка «Главная мысль»');
  assert.match(nodeRef(doc, at('g'), '/p/a.canvas').full, /внутри: видео «интервью\.mp4» \(`v`\), заметка/);
  assert.match(nodeRef(doc, at('v'), '/p/a.canvas', null).full, /\(не найден\)/);
});
