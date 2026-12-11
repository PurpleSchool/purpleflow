import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EMPTY_CANVAS,
  applyOps,
  autoSides,
  canvasFormat,
  freeSpot,
  kindOfPath,
  mapEdit,
  mapFind,
  mapFromOutline,
  mapMarkdown,
  mapNewId,
  mapProps,
  mapRoot,
  mapWalk,
  nodeKind,
  nodesInGroup,
  nodeTitle,
  orderNode,
  parseCanvas,
  relPath,
  stringifyCanvas,
  type CanvasDoc,
  type CanvasNode,
} from './canvas';

const OBSIDIAN = `{
\t"nodes":[
\t\t{"id":"a1","x":-180,"y":-60,"width":250,"height":60,"type":"text","text":"Привет"},
\t\t{"id":"b2","type":"file","file":"notes/lesson.md","x":200,"y":0,"width":400,"height":400},
\t\t{"id":"g1","type":"group","x":-200,"y":-100,"width":900,"height":600,"label":"Урок"}
\t],
\t"edges":[
\t\t{"id":"e1","fromNode":"a1","fromSide":"right","toNode":"b2","toSide":"left","label":"для раздела 2"}
\t]
}`;

const PRETTY = `{
  "nodes": [
    {
      "id": "a1",
      "type": "link",
      "url": "https://example.com",
      "x": 0,
      "y": 0,
      "width": 300,
      "height": 100,
      "pf": {
        "note": 1
      }
    }
  ],
  "edges": []
}
`;

test('файл без правок записывается байт в байт: стиль Obsidian и обычный JSON', () => {
  for (const t of [OBSIDIAN, PRETTY, EMPTY_CANVAS]) assert.equal(stringifyCanvas(parseCanvas(t), canvasFormat(t)), t);
});

test('пустой файл — пустая доска, не-доска — ошибка', () => {
  assert.deepEqual(parseCanvas(''), { nodes: [], edges: [] });
  assert.throws(() => parseCanvas('[]'));
  assert.throws(() => parseCanvas('{"nodes":{}}'));
});

test('координаты при записи — целые', () => {
  const d = parseCanvas(EMPTY_CANVAS);
  d.nodes.push({ id: 'x', type: 'text', text: '', x: 1.4, y: 2.6, width: 10.5, height: 3 });
  assert.match(stringifyCanvas(d), /"x":1,"y":3,"width":11,"height":3/);
  assert.equal(d.nodes[0].x, 1.4, 'сама доска не меняется');
});

test('операции: пачка и её обратная возвращают доску байт в байт', () => {
  const d = parseCanvas(OBSIDIAN);
  const f = canvasFormat(OBSIDIAN);
  const { inverse } = applyOps(d, [
    { op: 'set', id: 'a1', props: { x: 10, color: '4' } },
    { op: 'add', node: orderNode({ id: 'n', type: 'text', text: 'Новая', x: 0, y: 0, width: 10, height: 10 }) },
    { op: 'link', edge: { id: 'e2', fromNode: 'n', toNode: 'b2' } },
    { op: 'remove', id: 'a1' },
    { op: 'edge', id: 'e2', props: { label: 'материал' } },
  ]);
  assert.equal(d.nodes.length, 3);
  assert.deepEqual(
    d.edges.map((e) => e.id),
    ['e2'],
    'удаление ноды убирает её связи',
  );
  applyOps(d, inverse);
  assert.equal(stringifyCanvas(d, f), OBSIDIAN);
});

test('пачка с ошибкой не меняет доску', () => {
  const d = parseCanvas(OBSIDIAN);
  assert.throws(() =>
    applyOps(d, [
      { op: 'set', id: 'a1', props: { x: 99 } },
      { op: 'link', edge: { id: 'e9', fromNode: 'a1', toNode: 'нет' } },
    ]),
  );
  assert.equal(stringifyCanvas(d, canvasFormat(OBSIDIAN)), OBSIDIAN);
  assert.throws(() => applyOps(d, [{ op: 'set', id: 'a1', props: { type: 'file' } }]), /не меняется/);
  assert.throws(() => applyOps(d, [{ op: 'add', node: { ...d.nodes[0] } }]), /уже есть/);
});

test('null в props убирает поле', () => {
  const d = parseCanvas(OBSIDIAN);
  const { inverse } = applyOps(d, [{ op: 'edge', id: 'e1', props: { label: null } }]);
  assert.equal('label' in d.edges[0], false);
  applyOps(d, inverse);
  assert.equal(d.edges[0].label, 'для раздела 2');
});

test('вид ноды — по расширению файла', () => {
  assert.equal(kindOfPath('a/b.md'), 'document');
  assert.equal(kindOfPath('shot.PNG'), 'image');
  assert.equal(kindOfPath('v.mov'), 'video');
  assert.equal(kindOfPath('x.pdf'), 'file');
  assert.equal(kindOfPath('other.canvas'), 'canvas');
  assert.equal(nodeKind({ id: 'g', type: 'group', x: 0, y: 0, width: 1, height: 1 }), 'group');
});

test('рамка: ноды целиком внутри', () => {
  const d = parseCanvas(OBSIDIAN);
  const g = d.nodes.find((n) => n.id === 'g1')!;
  assert.deepEqual(
    nodesInGroup(d, g).map((n) => n.id),
    ['a1', 'b2'],
  );
});

test('свободное место не наезжает на соседей', () => {
  const doc: CanvasDoc = { nodes: [{ id: 'a', type: 'text', text: '', x: 0, y: 0, width: 100, height: 100 } as CanvasNode], edges: [] };
  const p = freeSpot(doc, { x: 10, y: 10 }, 50, 50);
  assert.ok(p.x >= 140 || p.y >= 140, JSON.stringify(p));
  assert.deepEqual(freeSpot(doc, { x: 500, y: 500 }, 50, 50), { x: 500, y: 500 });
});

test('стороны связи и относительные пути', () => {
  const a = { x: 0, y: 0, w: 10, h: 10 };
  assert.deepEqual(autoSides(a, { x: 100, y: 0, w: 10, h: 10 }), { from: 'right', to: 'left' });
  assert.deepEqual(autoSides(a, { x: 0, y: -100, w: 10, h: 10 }), { from: 'top', to: 'bottom' });
  assert.equal(relPath('/p/boards', '/p/boards/a.md'), 'a.md');
  assert.equal(relPath('/p/boards', '/p/docs/a.md'), '../docs/a.md');
  assert.equal(relPath('C:\\p\\b', 'C:\\p\\b\\x\\y.png'), 'x/y.png');
});

test('карта: конспект → дерево → markdown и обратно, правки копией', () => {
  const root = mapFromOutline('# Оплата по счёту\n\n- Кто платит\n  - юрлицо\n  - ИП\n- Документы\n  * счёт\n  * акт\n');
  assert.equal(root.t, 'Оплата по счёту');
  assert.deepEqual(
    mapWalk(root).map((x) => `${x.id}:${x.t}`),
    ['m1:Оплата по счёту', 'm2:Кто платит', 'm3:юрлицо', 'm4:ИП', 'm5:Документы', 'm6:счёт', 'm7:акт'],
  );
  const md = mapMarkdown(root);
  assert.equal(md, '# Оплата по счёту\n\n- Кто платит\n  - юрлицо\n  - ИП\n- Документы\n  - счёт\n  - акт');
  assert.deepEqual(mapFromOutline(md), root);
  // Без заголовка: один верхний пункт — корень; несколько — корень «Карта».
  assert.equal(mapFromOutline('- Тема\n  - a').t, 'Тема');
  assert.equal(mapFromOutline('- a\n- b').t, 'Карта');
  assert.equal(mapFromOutline('Тема\n- a').c?.[0].t, 'a');
  assert.equal(mapNewId(root), 'm8');
  const where = mapFind(root, 'm4')!;
  assert.equal(where.parent?.id, 'm2');
  assert.equal(where.index, 1);
  const next = mapEdit(root, (r) => mapFind(r, 'm4')!.parent!.c!.splice(1, 1));
  assert.equal(mapWalk(next).length, 6);
  assert.equal(mapWalk(root).length, 7);
  // Нода-карта: вид, название, мусор в pf.mindmap отбрасывается.
  const n = {
    id: 'n',
    type: 'text',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    text: md,
    pf: { mindmap: { ...root, c: [...root.c!, 5, { t: 'без id' }] } },
  } as CanvasNode;
  assert.equal(nodeKind(n), 'mindmap');
  assert.equal(nodeTitle(n), 'Оплата по счёту');
  assert.equal(mapRoot(n)!.c!.length, 2);
  assert.deepEqual(mapProps(n, root).text, md);
});
