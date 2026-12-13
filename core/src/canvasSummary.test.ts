// Сводка доски для агента: рамки, ноды, связи — коротко и без сырого JSON.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canvasSummary } from './canvasSummary.js';

const doc = {
  nodes: [
    { id: 'g1', type: 'group', label: 'Источники', x: -540, y: -80, width: 360, height: 260 },
    { id: 'n1', type: 'text', text: '# Главная мысль\nвторая строка\n\nтретья', x: -500, y: 0, width: 260, height: 120, color: '4' },
    { id: 'd1', type: 'file', file: 'docs/lesson.md', x: 0, y: 0, width: 400, height: 400 },
    { id: 'i1', type: 'file', file: 'img/shot.png', x: 500, y: 0, width: 300, height: 200 },
    { id: 'l1', type: 'link', url: 'https://example.com/a', x: 500, y: 300, width: 300, height: 100 },
  ],
  edges: [
    { id: 'e1', fromNode: 'n1', toNode: 'd1', label: 'для введения' },
    { id: 'e2', fromNode: 'gone', toNode: 'd1' },
  ],
};

test('сводка доски: рамки с содержимым, ноды с видом, местом и цветом, связи «материал для»', () => {
  const s = canvasSummary(doc, { name: 'board.canvas', selected: ['d1'] });
  assert.match(s, /^Доска «board\.canvas»: 5 нод, 2 связи\./);
  assert.match(s, /- \[g1\] «Источники» \(-540,-80 360×260\): n1/);
  assert.match(s, /- \[n1\] заметка «Главная мысль» \(\+2 стр\.\) \(-500,0 260×120\) в рамке g1, цвет 4/);
  assert.match(s, /- \[d1\] документ docs\/lesson\.md \(0,0 400×400\) — выбрана/);
  assert.match(s, /- \[i1\] картинка img\/shot\.png/);
  assert.match(s, /- \[l1\] ссылка https:\/\/example\.com\/a/);
  assert.match(s, /- \[e1\] n1 → d1 «для введения»/);
  // Связь к несуществующей ноде — не показываем.
  assert.doesNotMatch(s, /gone/);
});

test('пустая доска и обрезка длинной', () => {
  assert.match(canvasSummary({ nodes: [], edges: [] }), /0 нод, 0 связей\..*\nДоска пустая\./);
  const many = {
    nodes: Array.from({ length: 400 }, (_, i) => ({
      id: `n${i}`,
      type: 'text',
      text: `Заметка ${i}`,
      x: i * 300,
      y: 0,
      width: 260,
      height: 120,
    })),
    edges: [],
  };
  const s = canvasSummary(many, { max: 2000 });
  assert.ok(s.length < 2200);
  assert.match(s, /сводка обрезана/);
  // Битый ввод — не падаем.
  assert.match(canvasSummary({ nodes: 'x' as unknown, edges: null as unknown }), /0 нод/);
});

test('карточка в сводке — «карточка» с заголовком', () => {
  const s = canvasSummary({
    nodes: [
      {
        id: 'c1',
        type: 'text',
        text: '**Продажи**\n\n| a |',
        x: 0,
        y: 0,
        width: 520,
        height: 360,
        pf: { card: { title: 'Продажи', blocks: [{ type: 'table' }, { type: 'chart' }, { type: 'chart' }] } },
      },
    ],
    edges: [],
  });
  assert.match(s, /- \[c1\] карточка «Продажи» \(таблица, график\) \(0,0 520×360\)/);
});

test('вопросы в сводке: пункты со статусом и строки «Открытые вопросы», «Ответы ждут человека»', () => {
  const s = canvasSummary({
    nodes: [
      {
        id: 'qa',
        type: 'text',
        text: '**Вопросы**',
        x: 0,
        y: 0,
        width: 440,
        height: 360,
        pf: {
          questions: [
            { id: 'q1', q: 'Кто выставляет счёт?', state: 'open' },
            { id: 'q2', q: 'Валюта?', a: 'Рубли', state: 'answered' },
            { id: 'q3', q: 'Лимит?', a: 'До 500 000 ₽', state: 'proposed' },
          ],
        },
      },
    ],
    edges: [],
  });
  assert.match(s, /\nОткрытые вопросы: qa\/q1\.\nОтветы ждут человека: qa\/q3\./);
  assert.match(s, /- \[qa\] вопросы «Вопросы»: 3 шт\., ждут человека — 2/);
  assert.match(s, /\n {2}- q1 ОТКРЫТ: Кто выставляет счёт\?/);
  assert.match(s, /\n {2}- q2 решён: Валюта\? → Рубли/);
  assert.match(s, /\n {2}- q3 ответ предложен, ждёт человека: Лимит\? → До 500 000 ₽/);
});

test('карта в сводке: тема, число веток и ветки с отступом', () => {
  const doc = {
    nodes: [
      {
        id: 'mm',
        type: 'text',
        x: 0,
        y: 0,
        width: 640,
        height: 420,
        text: '# Оплата\n\n- Кто платит\n  - юрлицо\n- Документы',
        pf: {
          mindmap: {
            id: 'm1',
            t: 'Оплата',
            c: [
              { id: 'm2', t: 'Кто платит', c: [{ id: 'm3', t: 'юрлицо' }] },
              { id: 'm4', t: 'Документы' },
            ],
          },
        },
      },
    ],
    edges: [],
  };
  const s = canvasSummary(doc);
  assert.match(s, /- \[mm\] карта «Оплата»: веток — 3 \(0,0 640×420\)/);
  assert.match(s, /\n {2}- Кто платит\n {4}- юрлицо\n {2}- Документы/);
});
