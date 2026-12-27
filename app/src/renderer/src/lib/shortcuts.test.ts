import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  comboKey,
  comboLabel,
  contextProject,
  matchesQuery,
  matchPane,
  matchShortcut,
  PANE_SHORTCUTS,
  paneLabel,
  shortcutLabel,
  SHORTCUTS,
  withShortcut,
  yieldsTo,
} from './shortcuts';

const key = (code: string, o: { mod?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean; key?: string; repeat?: boolean } = {}) => ({
  code,
  key: o.key ?? code.replace(/^Key/, '').toLowerCase(),
  metaKey: Boolean(o.mod),
  ctrlKey: Boolean(o.ctrl),
  shiftKey: Boolean(o.shift),
  altKey: Boolean(o.alt),
  repeat: Boolean(o.repeat),
});

test('matchShortcut: по физической клавише — работает и в русской раскладке', () => {
  assert.equal(matchShortcut(key('KeyK', { mod: true })), 'palette');
  assert.equal(matchShortcut(key('KeyK', { ctrl: true })), 'palette');
  assert.equal(matchShortcut(key('KeyP', { mod: true, shift: true })), 'palette');
  // ⌘N в русской раскладке: key — «т», code — тот же KeyN.
  assert.equal(matchShortcut(key('KeyN', { mod: true, key: 'т' })), 'newChat');
  assert.equal(matchShortcut(key('KeyN', { mod: true, shift: true })), 'newTask');
  assert.equal(matchShortcut(key('KeyD', { mod: true, shift: true })), 'newDesign');
  assert.equal(matchShortcut(key('KeyB', { mod: true, shift: true })), 'newCanvas');
  assert.equal(matchShortcut(key('KeyB', { mod: true })), 'toggleSidebar');
  assert.equal(matchShortcut(key('KeyF', { mod: true, shift: true })), 'search');
  assert.equal(matchShortcut(key('KeyB', { ctrl: true, key: 'и' })), 'toggleSidebar');
  assert.equal(matchShortcut(key('Comma', { mod: true })), 'settings');
  assert.equal(matchShortcut(key('Slash', { mod: true })), 'help');
  // Не наше: без модификатора, с Alt, автоповтор, чужие сочетания.
  assert.equal(matchShortcut(key('KeyN')), null);
  assert.equal(matchShortcut(key('KeyN', { mod: true, alt: true })), null);
  assert.equal(matchShortcut(key('KeyK', { mod: true, repeat: true })), null);
  assert.equal(matchShortcut(key('KeyC', { mod: true })), null);
  assert.equal(matchShortcut(key('KeyD', { mod: true })), null);
});

test('comboKey: кириллица — по физической клавише, латиница — как набрана', () => {
  assert.equal(comboKey(key('KeyC', { ctrl: true })), 'c');
  assert.equal(comboKey(key('KeyC', { ctrl: true, key: 'с' })), 'c');
  assert.equal(comboKey(key('KeyZ', { ctrl: true, shift: true, key: 'Я' })), 'z');
  // Dvorak: «c» стоит на месте KeyI.
  assert.equal(comboKey(key('KeyI', { ctrl: true, key: 'c' })), 'c');
  assert.equal(comboKey(key('Equal', { ctrl: true, key: '=' })), '=');
  assert.equal(comboKey(key('Escape', { key: 'Escape' })), 'escape');
});

test('у каждого действия свои сочетания — без пересечений', () => {
  const seen = new Map<string, string>();
  for (const s of SHORTCUTS)
    for (const c of s.combos) {
      const id = `${c.mod}-${c.shift}-${c.code}`;
      assert.equal(seen.get(id), undefined, `${s.id} и ${seen.get(id)}`);
      seen.set(id, s.id);
    }
});

test('подписи сочетаний: ⌘ на macOS, Ctrl+ на остальных', () => {
  assert.equal(comboLabel({ mod: true, shift: true, code: 'KeyN' }, true), '⌘⇧N');
  assert.equal(comboLabel({ mod: true, shift: true, code: 'KeyN' }, false), 'Ctrl+Shift+N');
  assert.equal(shortcutLabel('help', true), '⌘/');
  assert.equal(shortcutLabel('settings', false), 'Ctrl+,');
  assert.equal(withShortcut('Новый чат', 'newChat', true), 'Новый чат (⌘N)');
});

test('yieldsTo: терминал и редактор кода оставляют свои клавиши себе', () => {
  const el = (inside: string) => ({ closest: (sel: string) => (sel === inside ? {} : null) }) as unknown as Element;
  // Терминал на Windows/Linux: Ctrl-сочетания — шеллу (Ctrl+K, Ctrl+B).
  assert.equal(yieldsTo(el('.xterm'), 'palette', false, true), true);
  assert.equal(yieldsTo(el('.xterm'), 'toggleSidebar', false, true), true);
  // На macOS ⌘ в терминале — наш, Ctrl — шеллу.
  assert.equal(yieldsTo(el('.xterm'), 'toggleSidebar', true, false), false);
  assert.equal(yieldsTo(el('.xterm'), 'toggleSidebar', true, true), true);
  // Monaco: ⌘K и ⌘/ — редактору, остальное — наше.
  assert.equal(yieldsTo(el('.monaco-editor'), 'palette', true, false), true);
  assert.equal(yieldsTo(el('.monaco-editor'), 'help', true, false), true);
  assert.equal(yieldsTo(el('.monaco-editor'), 'newChat', true, false), false);
  assert.equal(yieldsTo(null, 'palette', true, false), false);
});

test('contextProject: новый чат и задача — в проекте, где человек сейчас', () => {
  const chats = [{ id: 'c1', projectPath: '/p/chat' }, { id: 'c2' }];
  const runs = [{ id: 'r1', projectPath: '/p/run' }];
  assert.equal(contextProject({ name: 'project', path: '/p/x' }, chats, runs), '/p/x');
  // Главная в проекте (клик по проекту в истории): ⌘N открывает чат в нём.
  assert.equal(contextProject({ name: 'home', project: '/p/h' }, chats, runs), '/p/h');
  assert.equal(contextProject({ name: 'home' }, chats, runs), undefined);
  assert.equal(contextProject({ name: 'chat', chatId: 'c1' }, chats, runs), '/p/chat');
  assert.equal(contextProject({ name: 'chat', chatId: 'c2' }, chats, runs), undefined);
  assert.equal(contextProject({ name: 'chat', project: '/p/new' }, chats, runs), '/p/new');
  assert.equal(contextProject({ name: 'run', runId: 'r1' }, chats, runs), '/p/run');
  assert.equal(contextProject({ name: 'home' }, chats, runs), undefined);
});

test('matchesQuery: все слова, без учёта регистра и «ё»', () => {
  assert.ok(matchesQuery('Настройки: Модели агенты', 'настр модел'));
  assert.ok(matchesQuery('Ёлка в проекте', 'елка'));
  assert.ok(!matchesQuery('Новый чат', 'новый задача'));
  assert.ok(matchesQuery('что угодно', '  '));
});

test('matchPane: ⌘1…⌘8 — вкладки панели чата, цифра закреплена за вкладкой', () => {
  assert.equal(matchPane(key('Digit1', { mod: true })), 'session');
  assert.equal(matchPane(key('Digit3', { ctrl: true })), 'code');
  assert.equal(matchPane(key('Digit7', { mod: true })), 'terminal');
  assert.equal(matchPane(key('Digit8', { mod: true })), 'design');
  // Без модификатора, с Shift или Alt, автоповтор, ⌘9 — не наше.
  assert.equal(matchPane(key('Digit2')), null);
  assert.equal(matchPane(key('Digit2', { mod: true, shift: true })), null);
  assert.equal(matchPane(key('Digit2', { mod: true, alt: true })), null);
  assert.equal(matchPane(key('Digit2', { mod: true, repeat: true })), null);
  assert.equal(matchPane(key('Digit9', { mod: true })), null);
  // Цифры не пересекаются с сочетаниями окна.
  for (const p of PANE_SHORTCUTS) assert.equal(matchShortcut(key(p.code, { mod: true })), null);
  assert.equal(new Set(PANE_SHORTCUTS.map((p) => p.code)).size, PANE_SHORTCUTS.length);
  assert.equal(paneLabel('git', true), '⌘4');
  assert.equal(paneLabel('git', false), 'Ctrl+4');
});
