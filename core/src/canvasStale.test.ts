// Устаревание собранных нод: материалы по стрелкам, задачи, цепочки.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { inputsOf, sourcesNow, staleNodes } from './canvasStale.js';
import { canvasSummary } from './canvasSummary.js';

type N = Record<string, unknown> & { id: string };
const note = (id: string, text: string, extra: Record<string, unknown> = {}): N => ({
  id,
  type: 'text',
  text,
  x: 0,
  y: 0,
  width: 100,
  height: 50,
  ...extra,
});
const edge = (id: string, from: string, to: string, label?: string) => ({ id, fromNode: from, toNode: to, ...(label ? { label } : {}) });

test('материалы: стрелки в ноду; у результата задачи — задача и её входы; рамки — не материал', () => {
  const doc = {
    nodes: [
      note('a', 'A'),
      note('b', 'B'),
      note('t', 'Сделай пост', { pf: { task: true } }),
      note('r', 'Пост'),
      { id: 'g', type: 'group', x: 0, y: 0, width: 9, height: 9 },
    ],
    edges: [edge('e1', 'a', 't'), edge('e2', 'b', 't'), edge('e3', 't', 'r'), edge('e4', 'g', 'r')],
  };
  assert.deepEqual(inputsOf(doc, 't').sort(), ['a', 'b']);
  assert.deepEqual(inputsOf(doc, 'r').sort(), ['a', 'b', 't']);
});

test('устаревание: правка материала, новый и убранный материал; цепочка — после пересборки звена', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-stale-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = path.join(dir, 'b.canvas');
  fs.writeFileSync(path.join(dir, 'lesson.md'), '# Урок\n');
  fs.writeFileSync(path.join(dir, 'post.md'), '# Пост\n');
  const doc = {
    nodes: [
      note('n', 'Тезис'),
      { id: 'd', type: 'file', file: 'lesson.md', x: 0, y: 0, width: 1, height: 1 } as N,
      { id: 'p', type: 'file', file: 'post.md', x: 0, y: 0, width: 1, height: 1 } as N,
    ],
    edges: [edge('e1', 'n', 'd', 'для введения'), edge('e2', 'd', 'p', 'сократи до поста')],
  };
  const set = (id: string) => {
    const n = doc.nodes.find((x) => x.id === id)!;
    n.pf = { sources: sourcesNow(doc, id, board) };
  };
  set('d');
  set('p');
  // Не собиралась — не устаревает; только что собранные — свежие.
  assert.deepEqual(staleNodes(doc, board), {});
  // Правка заметки: устарел урок, пост — пока нет (урок ещё не пересобран).
  doc.nodes[0].text = 'Тезис 2';
  assert.deepEqual(staleNodes(doc, board), { d: { changed: ['n'], added: [], removed: [] } });
  // Пересобрали урок (файл изменился) — теперь устарел пост.
  fs.writeFileSync(path.join(dir, 'lesson.md'), '# Урок\n\nНовое.\n');
  set('d');
  assert.deepEqual(staleNodes(doc, board), { p: { changed: ['d'], added: [], removed: [] } });
  set('p');
  // Новый материал и убранный.
  doc.nodes.push(note('x', 'Ещё материал'));
  doc.edges.push(edge('e3', 'x', 'd'));
  doc.edges.splice(0, 1);
  assert.deepEqual(staleNodes(doc, board), { d: { changed: [], added: ['x'], removed: ['n'] } });
  // Сводка: задача и «УСТАРЕЛА» с причинами; свежая собранная — «свежая».
  const s = canvasSummary(doc, { stale: staleNodes(doc, board) });
  assert.match(s, /\[d\] документ lesson\.md .*; УСТАРЕЛА — новые x; убраны n/);
  assert.match(s, /\[p\] документ post\.md .*; собрана из d, свежая/);
  assert.match(canvasSummary({ nodes: [note('t', 'Сделай пост', { pf: { task: true } })] }), /\[t\] задача «Сделай пост»/);
});
