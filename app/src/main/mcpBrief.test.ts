import { test } from 'node:test';
import assert from 'node:assert/strict';
import { briefHelp, briefTool } from './mcpBrief';

const tool = (name: string) => ({
  name,
  description: 'Длинная справка. '.repeat(100),
  inputSchema: {
    type: 'object',
    properties: {
      input: { type: 'string', description: 'Скрипт' },
      edits: { type: 'array', items: { type: 'object', properties: { find: { type: 'string' } }, required: ['find'] } },
    },
  },
});

test('briefTool: design_execute — коротко, без описаний в схеме: agy выбрасывает длинные инструменты (#91)', () => {
  const b = briefTool(tool('design_execute'));
  // Объявления такого размера agy 1.5.18 оставляет и в забитом бюджете; длиннее — проверять на живом agy.
  assert.ok(Buffer.byteLength(b.description) < 260, `${Buffer.byteLength(b.description)} байт`);
  assert.match(b.description, /Без input — справка/);
  assert.deepEqual(b.inputSchema, {
    type: 'object',
    properties: {
      input: { type: 'string' },
      edits: { type: 'array', items: { type: 'object', properties: { find: { type: 'string' } }, required: ['find'] } },
    },
  });
  assert.deepEqual(b._meta, { 'antigravity/alwaysLoad': true });
});

test('briefTool: остальные инструменты — как есть', () => {
  const t = tool('design_code');
  assert.equal(briefTool(t), t);
});

test('briefTool: инструменты доски — коротко, поля нод — в справке по вызову без аргументов', () => {
  for (const name of ['canvas_add', 'canvas_update', 'canvas_questions']) {
    const t = tool(name);
    const b = briefTool(t);
    assert.ok(Buffer.byteLength(JSON.stringify([b.description, b.inputSchema])) < 600, name);
    // Лишний аргумент (agy дописывает toolSummary) — всё равно справка.
    const help = briefHelp(t, { toolSummary: 'x' });
    assert.ok(help?.startsWith(t.description) && help.includes('"edits"'), name);
    assert.equal(briefHelp(t, { input: 'x' }), null);
  }
  assert.equal(briefHelp(tool('canvas_get'), {}), null);
  assert.equal(briefHelp(tool('design_execute'), {}), null);
});
