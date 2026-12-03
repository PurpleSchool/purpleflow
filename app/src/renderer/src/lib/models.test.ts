import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODEL_OPTIONS, PROXY_ONLY_BADGE as badge, PROXY_ONLY_TITLE as badgeTitle, mergeModelOptions, proxyOnly } from './models';

const remote = {
  anthropic: [
    { id: 'claude-fable-5-2', displayName: 'Claude Fable 5.2' },
    { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' },
    { id: 'claude-x', displayName: 'claude-x' },
  ],
  openai: [
    { id: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol' },
    { id: 'gemini-4-argon', displayName: 'Gemini 4 Argon' },
    { id: 'gemini-3.8-flash', displayName: '' },
  ],
};

test('mergeModelOptions: без списка прокси — встроенные', () => {
  assert.deepEqual(mergeModelOptions(null), MODEL_OPTIONS);
});

test('mergeModelOptions: встроенные подсказки сохраняются, модели прокси добавляются без дублей', () => {
  const m = mergeModelOptions(remote);
  assert.deepEqual(
    m.claude.map((o) => o.value),
    [...MODEL_OPTIONS.claude.map((o) => o.value), 'claude-opus-5-5', 'claude-x'],
  );
  // У встроенной модели остаётся наша подсказка, у новой — название с сервера; одинаковое с id не повторяем.
  assert.equal(m.claude[0].hint, MODEL_OPTIONS.claude[0].hint);
  assert.equal(m.claude.find((o) => o.value === 'claude-opus-5-5')!.hint, 'Claude Opus 5.5');
  assert.equal(m.claude.find((o) => o.value === 'claude-x')!.hint, undefined);
});

test('mergeModelOptions: модели не своего семейства видны всегда — с пометкой подписки PurpleSchool', () => {
  const m = mergeModelOptions(remote);
  assert.deepEqual(
    m.codex.find((o) => o.value === 'gpt-6.1-sol'),
    { value: 'gpt-6.1-sol', label: 'gpt-6.1-sol', hint: 'GPT-6.1 Sol' },
  );
  assert.deepEqual(
    m.codex.filter((o) => o.badge === badge),
    [
      { value: 'gemini-4-argon', label: 'gemini-4-argon', hint: 'Gemini 4 Argon', badge, badgeTitle },
      { value: 'gemini-3.8-flash', label: 'gemini-3.8-flash', hint: undefined, badge, badgeTitle },
    ],
  );
});

test('mergeModelOptions: сначала поколение GPT, внутри поколения порядок моделей Codex', () => {
  const ids = ['gpt-5.6-sol', 'gpt-6.1-sol', 'gpt-6.3-sol', 'gpt-6.2-sol'];
  const m = mergeModelOptions({ anthropic: [], openai: ids.map((id) => ({ id, displayName: id })) });
  assert.deepEqual(
    m.codex.map((o) => o.value),
    [
      'gpt-6.3-sol',
      'gpt-6.2-sol',
      'gpt-6.2-astra',
      'gpt-6.1-terra',
      'gpt-6.1-sol',
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6-luna',
      'gpt-5.6-sol',
    ],
  );
});

test('mergeModelOptions: новые версии занимают места своего семейства даже в перемешанном каталоге', () => {
  const ids = ['gemini-3.8-flash', 'deepseek-v4-pro', 'unknown', 'gemini-4-argon', 'deepseek-v4.1-flash'];
  const m = mergeModelOptions({ anthropic: [], openai: ids.map((id) => ({ id, displayName: id })) });
  assert.deepEqual(
    m.codex.slice(MODEL_OPTIONS.codex.length).map((o) => o.value),
    ['gemini-4-argon', 'deepseek-v4.1-flash', 'unknown', 'gemini-3.8-flash', 'deepseek-v4-pro'],
  );
});

test('mergeModelOptions: локальные модели сортируются по версии и дате снимка у своего поставщика', () => {
  const local = [
    'openrouter/anthropic/claude-sonnet-4-2-20261203',
    'ollama/qwen3.8',
    'openrouter/anthropic/claude-sonnet-4-10-20260101',
    'openrouter/qwen/qwen4.20',
    'openrouter/anthropic/claude-sonnet-4-10-20260701',
    'ollama/qwen4.10',
    'ollama/qwen4.10',
    'openrouter/qwen/qwen4.2',
    'ollama/qwen4.2',
  ];
  assert.deepEqual(
    mergeModelOptions(null, local).opencode.map((o) => o.value),
    [
      'openrouter/anthropic/claude-sonnet-4-10-20260701',
      'ollama/qwen4.10',
      'openrouter/anthropic/claude-sonnet-4-10-20260101',
      'openrouter/qwen/qwen4.20',
      'openrouter/anthropic/claude-sonnet-4-2-20261203',
      'ollama/qwen4.2',
      'openrouter/qwen/qwen4.2',
      'ollama/qwen3.8',
    ],
  );
});

test('mergeModelOptions: порядок предыдущих GPT и версий Grok, Kimi, GLM и моделей o-серии', () => {
  const source = [
    'grok-4',
    'kimi-k2',
    'glm-4.6',
    'o3',
    'gpt-5.6-luna',
    'grok-4.1',
    'kimi-k2.5',
    'glm-5',
    'o4-mini',
    'gpt-5.6-terra',
    'gpt-5.6-sol',
  ];
  const options = mergeModelOptions({ anthropic: [], openai: source.map((id) => ({ id, displayName: id })) }).codex;
  assert.deepEqual(
    options.filter((o) => source.includes(o.value)).map((o) => o.value),
    ['grok-4.1', 'kimi-k2.5', 'glm-5', 'o4-mini', 'gpt-5.6-sol', 'grok-4', 'kimi-k2', 'glm-4.6', 'o3', 'gpt-5.6-terra', 'gpt-5.6-luna'],
  );
});

test('mergeModelOptions: версии Ollama без дефиса перед номером и с тегами', () => {
  const source = ['ollama/llama3.2', 'ollama/mistral-small3.1:24b', 'ollama/llama3.3', 'ollama/mistral-small3.2:24b'];
  assert.deepEqual(
    mergeModelOptions(null, source).opencode.map((o) => o.value),
    ['ollama/llama3.3', 'ollama/mistral-small3.2:24b', 'ollama/llama3.2', 'ollama/mistral-small3.1:24b'],
  );
});

test('proxyOnly: только помеченные модели из списка; своё и введённое вручную — нет', () => {
  const m = mergeModelOptions(remote);
  assert.equal(proxyOnly(m.codex, 'gemini-4-argon'), true);
  assert.equal(proxyOnly(m.codex, ' gemini-4-argon '), true);
  assert.equal(proxyOnly(m.codex, 'gpt-6.1-sol'), false);
  assert.equal(proxyOnly(m.codex, 'my-local-model'), false);
  assert.equal(proxyOnly(m.codex, ''), false);
});

test('mergeModelOptions: agy с прокси — только Gemini из прокси, без него — все модели аккаунта Google', () => {
  const account = ['gemini-4-neon-high', 'gemini-3.8-flash-low'];
  // С прокси модели аккаунта скрыты, даже если список пришёл: через прокси они дают 404.
  const proxied = mergeModelOptions(remote, [], account, true);
  assert.deepEqual(
    proxied.agy.map((o) => o.value),
    ['gemini-4-argon', 'gemini-3.8-flash'],
  );
  assert.ok(proxied.agy.every((o) => o.badge === undefined));
  // Своя подписка — только модели аккаунта, моделей прокси в списке нет.
  assert.deepEqual(
    mergeModelOptions(remote, [], account, false).agy.map((o) => o.value),
    account,
  );
  // Аккаунт ещё не ответил — модели прокси: их имена agy принимает и со своим входом.
  assert.deepEqual(
    mergeModelOptions(remote, [], [], false).agy.map((o) => o.value),
    ['gemini-4-argon', 'gemini-3.8-flash'],
  );
  assert.deepEqual(
    mergeModelOptions(null, [], account).agy.map((o) => o.value),
    account,
  );
  assert.deepEqual(mergeModelOptions(null).agy, MODEL_OPTIONS.agy);
});
