// «Максимальный контекст» чата: каждый агент получает порог авто-сжатия своим способом, agy сжимает PurpleFlow.
import assert from 'node:assert/strict';
import test from 'node:test';
import { claudeEnv } from './agents/claude.js';
import { codexArgs } from './agents/codex.js';
import { opencodeBuffer, opencodeConfig } from './agents/opencode.js';
import { needsCompact } from './services/chat.js';

test('claude: окно авто-сжатия — CLAUDE_CODE_AUTO_COMPACT_WINDOW; без порога — не трогаем', () => {
  assert.equal(claudeEnv({ env: {}, compactAt: 150_000 }).CLAUDE_CODE_AUTO_COMPACT_WINDOW, '150000');
  assert.equal(claudeEnv({ env: {} }).CLAUDE_CODE_AUTO_COMPACT_WINDOW, undefined);
});

test('codex: model_auto_compact_token_limit — и в новой сессии, и при resume', () => {
  const has = (a: string[]) => a.some((x, i) => a[i - 1] === '-c' && x === 'model_auto_compact_token_limit=150000');
  assert.ok(has(codexArgs({ cwd: '/p', sandbox: 'read-only', compactAt: 150_000 }, { lastFile: '/l' })));
  assert.ok(has(codexArgs({ cwd: '/p', sandbox: 'read-only', compactAt: 150_000, resumeThread: 't' }, { lastFile: '/l' })));
  assert.ok(!codexArgs({ cwd: '/p', sandbox: 'read-only' }, { lastFile: '/l' }).join(' ').includes('auto_compact'));
});

test('opencode: свободная доля окна (compaction.buffer); окно неизвестно — как у opencode', () => {
  assert.equal(opencodeBuffer(150_000, 200_000), '25%');
  assert.equal(opencodeBuffer(100_000, 1_000_000), '90%');
  assert.equal(opencodeBuffer(199_000, 200_000), '1%');
  assert.equal(opencodeBuffer(150_000, undefined), undefined);
  assert.equal(opencodeBuffer(300_000, 200_000), undefined, 'порог больше окна — не нужен');
  assert.deepEqual(JSON.parse(opencodeConfig({ compactAt: 150_000, contextWindow: 200_000 })!), { compaction: { buffer: '25%' } });
  assert.equal(opencodeConfig({ compactAt: 150_000 }), undefined);
});

test('agy: своего порога нет — PurpleFlow сжимает перед ходом, подходя к максимальному контексту', () => {
  const chat = (over: object, context?: number) =>
    ({
      agent: 'agy',
      session: { agent: 'agy', id: 's' },
      messages: [{ role: 'assistant', info: context === undefined ? undefined : { context } }],
      ...over,
    }) as unknown as Parameters<typeof needsCompact>[0];
  assert.equal(needsCompact(chat({ contextLimit: 100_000 }, 90_000)), true);
  assert.equal(needsCompact(chat({ contextLimit: 100_000 }, 50_000)), false);
  assert.equal(needsCompact(chat({}, 900_000)), false, 'без порога — как в CLI');
  assert.equal(
    needsCompact(chat({ contextLimit: 100_000, session: { agent: 'claude', id: 's' } }, 90_000)),
    false,
    'сессия другого агента',
  );
  // claude в обычном чате сжимает сам по переданному порогу; в «Дизайне» порог чата заменяет порог дизайна.
  const claude = { agent: 'claude', session: { agent: 'claude', id: 's' } };
  assert.equal(needsCompact(chat({ ...claude, contextLimit: 100_000 }, 150_000)), false);
  assert.equal(needsCompact(chat({ ...claude, contextLimit: 100_000, design: { file: '/a.pen' } }, 150_000)), true);
});
