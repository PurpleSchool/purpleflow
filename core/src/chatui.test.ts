import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseBoardCard, parseUiSurface, surfaceMarkdown } from './chatui.js';
import { applyStep } from './chatparts.js';
import type { ChatAnswer } from './chatparts.js';
import { UI_IMAGE_NAME, uiMcp, uiPaths, uiTurns } from './services/uimcp.js';
import type { Kernel } from './kernel.js';
import type { ChatUiSurface, CoreEvent } from './types.js';

test('карточка ui_show: блоки проверяются, лишнее отбрасывается, ошибка — понятной строкой', () => {
  const ok = parseUiSurface({
    title: 'Сборка',
    extra: 'не нужно',
    blocks: [
      { type: 'text', text: '**Готово**', style: 'x' },
      { type: 'stats', items: [{ label: 'Тесты', value: 361 }] },
      {
        type: 'table',
        columns: ['Файл', 'Строк'],
        rows: [
          ['a.ts', 10],
          ['b.ts', null],
        ],
      },
      { type: 'chart', kind: 'line', labels: ['пн', 'вт'], series: [{ name: 'мс', values: [1, '2'] }] },
      { type: 'buttons', items: ['Да', { label: 'Нет', value: 'no', tone: 'danger' }] },
      {
        type: 'form',
        fields: [
          { name: 'port', kind: 'number', label: 'Порт', value: 3000, min: 1 },
          { name: 'env', kind: 'select', label: 'Среда', options: ['dev', { label: 'Прод', value: 'prod' }] },
          { name: 'agree', kind: 'checkbox', label: 'Согласен' },
        ],
      },
    ],
  });
  assert.ok('surface' in ok);
  const s = ok.surface;
  assert.equal(s.title, 'Сборка');
  assert.ok(!('extra' in s));
  assert.deepEqual(s.blocks[0], { type: 'text', text: '**Готово**' });
  assert.deepEqual(s.blocks[1], { type: 'stats', items: [{ label: 'Тесты', value: '361' }] });
  assert.deepEqual(s.blocks[2], {
    type: 'table',
    columns: ['Файл', 'Строк'],
    rows: [
      ['a.ts', '10'],
      ['b.ts', ''],
    ],
  });
  assert.deepEqual(s.blocks[3], { type: 'chart', kind: 'line', labels: ['пн', 'вт'], series: [{ name: 'мс', values: [1, 2] }] });
  assert.deepEqual(s.blocks[4], { type: 'buttons', items: [{ label: 'Да' }, { label: 'Нет', value: 'no', tone: 'danger' }] });
  assert.deepEqual(s.blocks[5], {
    type: 'form',
    fields: [
      { kind: 'number', name: 'port', label: 'Порт', value: 3000, min: 1 },
      { kind: 'select', name: 'env', label: 'Среда', options: [{ label: 'dev' }, { label: 'Прод', value: 'prod' }] },
      { kind: 'checkbox', name: 'agree', label: 'Согласен' },
    ],
  });

  const bad = (input: unknown) => {
    const r = parseUiSurface(input);
    assert.ok('error' in r, JSON.stringify(input));
    return r.error;
  };
  assert.match(bad({}), /blocks: нужен массив/);
  assert.match(bad({ blocks: [] }), /blocks: пусто/);
  assert.match(bad({ blocks: [{ type: 'html', html: '<script>' }] }), /blocks\[0\]\.type: одно из/);
  assert.match(bad({ blocks: [{ type: 'chart', labels: ['a', 'b'], series: [{ values: [1] }] }] }), /столько же, сколько labels \(2\)/);
  assert.match(bad({ blocks: [{ type: 'chart', labels: ['a'], series: [{ values: ['x'] }] }] }), /нужно число/);
  assert.match(bad({ blocks: [{ type: 'form', fields: [{ name: 'a' }, { name: 'a' }] }] }), /имя a повторяется/);
  assert.match(
    bad({
      blocks: [
        { type: 'form', fields: [{ name: 'a' }] },
        { type: 'form', fields: [{ name: 'b' }] },
      ],
    }),
    /форма — одна/,
  );
  assert.match(bad({ blocks: [{ type: 'buttons', items: [{ label: 'x', tone: 'neon' }] }] }), /tone/);
});

test('карточка ui_show: вызов через MCP кладёт её в текущий ход, без хода и с ошибкой — отказ агенту', async () => {
  const events: CoreEvent[] = [];
  const k = { emit: (e: CoreEvent) => events.push(e) } as unknown as Kernel;
  const mcp = await uiMcp(k, 'chat-1');
  assert.ok(mcp);
  assert.deepEqual(mcp.tools, ['ui_show']);
  const call = async (url: string, body: unknown) => {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return {
      status: r.status,
      json: r.status === 200 ? ((await r.json()) as { result: { content: { text: string }[]; isError?: boolean } }) : null,
    };
  };
  const show = (args: unknown) =>
    call(mcp.url, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ui_show', arguments: args } });

  const list = await call(mcp.url, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal((list.json!.result as unknown as { tools: { name: string }[] }).tools[0].name, 'ui_show');

  // Хода нет — некуда показать.
  let r = await show({ blocks: [{ type: 'text', text: 'привет' }] });
  assert.equal(r.json!.result.isError, true);
  assert.match(r.json!.result.content[0].text, /Ход чата уже закончился/);

  const got: ChatUiSurface[] = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-ui-'));
  uiTurns.set('chat-1', { cwd: dir, images: path.join(dir, '.ui'), put: (s) => got.push(s) });
  try {
    r = await show({ blocks: [{ type: 'buttons', items: ['Да', 'Нет'] }] });
    assert.ok(!r.json!.result.isError);
    assert.match(r.json!.result.content[0].text, /Закончи ход/);
    assert.deepEqual(got, [{ blocks: [{ type: 'buttons', items: [{ label: 'Да' }, { label: 'Нет' }] }] }]);
    r = await show({ blocks: [{ type: 'video' }] });
    assert.equal(r.json!.result.isError, true);
    assert.match(r.json!.result.content[0].text, /Карточка не показана: blocks\[0\]\.type/);
    assert.equal(got.length, 1);
    // Каждый вызов — событие для статистики: без аргументов, с исходом.
    assert.deepEqual(
      events,
      [false, true, false].map((ok) => ({ type: 'agent.tool', chatId: 'chat-1', tool: 'ui_show', ok })),
    );
  } finally {
    uiTurns.delete('chat-1');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Адрес подписан на чат и на сервер: чужой чат и адрес запуска приложения с той же подписью не пускают.
  assert.equal((await call(mcp.url.replace('/ui/', '/app/'), { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 404);
  const other = await uiMcp(k, 'chat-2');
  assert.equal(
    (await call(mcp.url.replace(/\/ui\/[^/]+\//, `/ui/${other!.url.split('/')[4]}/`), { jsonrpc: '2.0', id: 1, method: 'ping' })).status,
    404,
  );
});

test('карточка ui_show: шаг ui — часть ответа', () => {
  const a: ChatAnswer = { parts: [] };
  applyStep(a, { kind: 'text', text: 'Вот:' });
  applyStep(a, { kind: 'ui', id: 'u1', surface: { blocks: [{ type: 'text', text: 'x' }] } });
  assert.deepEqual(a.parts[1], { kind: 'ui', id: 'u1', surface: { blocks: [{ type: 'text', text: 'x' }] } });
});

test('карточка ui_show: плашка, варианты с пояснением, ссылки на файлы и картинка', () => {
  const ok = parseUiSurface({
    blocks: [
      { type: 'text', text: 'Тесты упали', tone: 'danger' },
      { type: 'text', text: 'обычный', tone: 'default' },
      { type: 'buttons', items: [{ label: 'Быстро', hint: 'Патч на месте' }, 'Иначе'] },
      { type: 'files', items: ['src/a.ts', { path: 'b.md', line: 12, label: 'Описание' }] },
      { type: 'image', url: 'https://example.com/x.png', caption: 'Схема' },
    ],
  });
  assert.ok('surface' in ok);
  assert.deepEqual(ok.surface.blocks, [
    { type: 'text', text: 'Тесты упали', tone: 'danger' },
    { type: 'text', text: 'обычный' },
    { type: 'buttons', items: [{ label: 'Быстро', hint: 'Патч на месте' }, { label: 'Иначе' }] },
    { type: 'files', items: [{ path: 'src/a.ts' }, { path: 'b.md', line: 12, label: 'Описание' }] },
    { type: 'image', url: 'https://example.com/x.png', caption: 'Схема' },
  ]);
  const bad = (b: unknown) => {
    const r = parseUiSurface({ blocks: [b] });
    assert.ok('error' in r, JSON.stringify(b));
    return r.error;
  };
  assert.match(bad({ type: 'text', text: 'x', tone: 'neon' }), /tone: одно из info/);
  assert.match(bad({ type: 'files', items: [{ path: 'a', line: 0 }] }), /line: целое, с 1/);
  assert.match(bad({ type: 'image', url: 'http://x/y.png' }), /только https/);
  assert.match(bad({ type: 'image' }), /path: нужна непустая строка/);
});

test('карточка ui_show: пути — от папки агента; картинка копируется в папку чата, чужое не берётся', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-ui-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-ui-out-'));
  try {
    const cwd = path.join(dir, 'proj');
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'src', 'a.ts'), 'x');
    fs.writeFileSync(path.join(cwd, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(outside, 'notes.txt'), 'x');
    const turn = { cwd, images: path.join(dir, 'ui') };
    const r = parseUiSurface(
      {
        blocks: [
          { type: 'files', items: ['src/a.ts', path.join(cwd, 'src', 'a.ts'), path.join(outside, 'notes.txt')] },
          { type: 'image', path: 'shot.png' },
        ],
      },
      uiPaths(turn),
    );
    assert.ok('surface' in r, JSON.stringify(r));
    // Внутри папки — относительный путь (откроется во вкладке «Файлы»), вне — абсолютный.
    assert.deepEqual(r.surface.blocks[0], {
      type: 'files',
      items: [{ path: 'src/a.ts' }, { path: 'src/a.ts' }, { path: path.join(outside, 'notes.txt') }],
    });
    const img = r.surface.blocks[1] as { type: 'image'; file: string };
    assert.match(img.file, UI_IMAGE_NAME);
    assert.ok(fs.existsSync(path.join(turn.images, img.file)));

    const err = (b: unknown) => {
      const x = parseUiSurface({ blocks: [b] }, uiPaths(turn));
      assert.ok('error' in x);
      return x.error;
    };
    assert.match(err({ type: 'files', items: ['нет/такого.ts'] }), /blocks\[0\]\.items\[0\]\.path: нет файла нет\/такого\.ts/);
    assert.match(err({ type: 'image', path: 'src/a.ts' }), /нужна картинка/);
    assert.match(err({ type: 'image', path: 'nope.png' }), /нет файла/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('карточка ui_show: кольцо долей, столбцы друг на друге и лёжа', () => {
  const ok = parseUiSurface({
    blocks: [
      { type: 'chart', kind: 'donut', labels: ['a', 'b'], series: [{ name: 'Доли', values: [3, 1] }] },
      { type: 'chart', kind: 'bar', stacked: true, horizontal: true, labels: ['x'], series: [{ values: [1] }, { values: [2] }] },
    ],
  });
  assert.ok('surface' in ok);
  assert.deepEqual(ok.surface.blocks[1], {
    type: 'chart',
    kind: 'bar',
    labels: ['x'],
    series: [
      { name: 'Ряд 1', values: [1] },
      { name: 'Ряд 2', values: [2] },
    ],
    stacked: true,
    horizontal: true,
  });
  const bad = (b: unknown) => {
    const r = parseUiSurface({ blocks: [b] });
    assert.ok('error' in r, JSON.stringify(b));
    return r.error;
  };
  const two = [{ values: [1, 2] }, { values: [3, 4] }];
  assert.match(bad({ type: 'chart', kind: 'donut', labels: ['a', 'b'], series: two }), /у donut один ряд/);
  assert.match(bad({ type: 'chart', kind: 'donut', labels: ['a', 'b'], series: [{ values: [1, -1] }] }), /не отрицательные/);
  assert.match(bad({ type: 'chart', kind: 'donut', labels: ['a', 'b'], series: [{ values: [0, 0] }] }), /сумма больше нуля/);
  const many = Array.from({ length: 11 }, (_, i) => `d${i}`);
  assert.match(bad({ type: 'chart', kind: 'donut', labels: many, series: [{ values: many.map(() => 1) }] }), /Прочее/);
  assert.match(bad({ type: 'chart', kind: 'line', stacked: true, labels: ['a'], series: [{ values: [1] }] }), /stacked: только у bar/);
  assert.match(bad({ type: 'chart', kind: 'pie', labels: ['a'], series: [{ values: [1] }] }), /bar, line или donut/);
});

test('карточка на доске: без кнопок, форм и картинок из папки; markdown-копия — таблицы и график значениями', () => {
  const r = parseBoardCard({
    title: 'Продажи',
    blocks: [
      { type: 'stats', items: [{ label: 'Всего', value: '1 200' }] },
      { type: 'table', columns: ['Тариф', 'Шт'], rows: [['Pro | год', '10']] },
      { type: 'chart', kind: 'bar', labels: ['янв', 'фев'], series: [{ name: 'Pro', values: [3, 5] }], unit: 'шт' },
      { type: 'buttons', items: [{ label: 'Ок' }] },
    ],
  });
  assert.ok('surface' in r);
  assert.deepEqual(
    r.surface.blocks.map((b) => b.type),
    ['stats', 'table', 'chart'],
  );
  const md = surfaceMarkdown(r.surface);
  assert.match(md, /^\*\*Продажи\*\*/);
  assert.match(md, /- Всего: \*\*1 200\*\*/);
  assert.match(md, /\| Pro \\\| год \| 10 \|/);
  assert.match(md, /График \(столбцы\), шт/);
  assert.match(md, /\| фев \| 5 \|/);
  const only = parseBoardCard({ blocks: [{ type: 'form', fields: [{ kind: 'text', name: 'a', label: 'A' }] }] });
  assert.ok('error' in only && /кнопок и форм/.test(only.error));
  const img = parseBoardCard({ blocks: [{ type: 'image', path: '/tmp/x.png' }] });
  assert.ok('error' in img && /url/.test(img.error), JSON.stringify(img));
});
