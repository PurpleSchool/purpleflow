// Горячие клавиши окна: один список — для обработчика, подсказок на кнопках, палитры команд и справки (⌘/).
// Чистая логика без React: проверяется юнит-тестами.

export type ShortcutId = 'palette' | 'help' | 'newChat' | 'newTask' | 'newDesign' | 'newCanvas' | 'search' | 'toggleSidebar' | 'settings';

export interface Combo {
  /** ⌘ на macOS, Ctrl на Windows и Linux. */
  mod?: boolean;
  shift?: boolean;
  /** Физическая клавиша (KeyboardEvent.code): работает в любой раскладке — ⌘N и в русской. */
  code: string;
}

export interface Shortcut {
  id: ShortcutId;
  title: string;
  group: 'Общее' | 'Создать' | 'Навигация';
  combos: Combo[];
}

export const SHORTCUTS: Shortcut[] = [
  // ⌘⇧P — для привычных к VS Code.
  {
    id: 'palette',
    title: 'Команды и поиск',
    group: 'Общее',
    combos: [
      { mod: true, code: 'KeyK' },
      { mod: true, shift: true, code: 'KeyP' },
    ],
  },
  { id: 'help', title: 'Все горячие клавиши', group: 'Общее', combos: [{ mod: true, code: 'Slash' }] },
  { id: 'settings', title: 'Настройки', group: 'Общее', combos: [{ mod: true, code: 'Comma' }] },
  { id: 'newChat', title: 'Новый чат', group: 'Создать', combos: [{ mod: true, code: 'KeyN' }] },
  { id: 'newTask', title: 'Новая задача', group: 'Создать', combos: [{ mod: true, shift: true, code: 'KeyN' }] },
  { id: 'newDesign', title: 'Новый дизайн', group: 'Создать', combos: [{ mod: true, shift: true, code: 'KeyD' }] },
  // ⌘⇧B — «board»; ⌘B без Shift остаётся за боковой панелью.
  { id: 'newCanvas', title: 'Новая доска', group: 'Создать', combos: [{ mod: true, shift: true, code: 'KeyB' }] },
  { id: 'search', title: 'Поиск по истории', group: 'Навигация', combos: [{ mod: true, shift: true, code: 'KeyF' }] },
  { id: 'toggleSidebar', title: 'Скрыть или показать панель', group: 'Навигация', combos: [{ mod: true, code: 'KeyB' }] },
];

/** Вкладки правой панели чата. */
export type PaneId = 'session' | 'files' | 'code' | 'git' | 'run' | 'browser' | 'terminal' | 'design';

/**
 * ⌘1…⌘8 — вкладки правой панели чата в порядке полосы. Цифра закреплена за вкладкой, а не за местом:
 * в чате без проекта «Изменений», «Git» и «Запуска» нет, но «Терминал» всё равно ⌘7.
 */
export const PANE_SHORTCUTS: { pane: PaneId; title: string; code: string }[] = [
  { pane: 'session', title: 'Сессия', code: 'Digit1' },
  { pane: 'files', title: 'Файлы', code: 'Digit2' },
  { pane: 'code', title: 'Изменения', code: 'Digit3' },
  { pane: 'git', title: 'Git', code: 'Digit4' },
  { pane: 'run', title: 'Запуск приложения', code: 'Digit5' },
  { pane: 'browser', title: 'Браузер', code: 'Digit6' },
  { pane: 'terminal', title: 'Терминал', code: 'Digit7' },
  { pane: 'design', title: 'Макет', code: 'Digit8' },
];

/** Подпись сочетания вкладки панели: ⌘3 или Ctrl+3. */
export function paneLabel(pane: PaneId, mac: boolean): string {
  const s = PANE_SHORTCUTS.find((x) => x.pane === pane);
  return s ? comboLabel({ mod: true, code: s.code }, mac) : '';
}

/** Клавиши, которые работают на своих экранах, — только для справки. */
export const CONTEXT_SHORTCUTS: { keys: (mac: boolean) => string; title: string; where: string }[] = [
  { keys: (m) => (m ? '⌘↵' : 'Ctrl+Enter'), title: 'Запустить задачу, утвердить план или принять результат', where: 'Задача' },
  { keys: (m) => (m ? '⌘⌥↵' : 'Ctrl+Alt+Enter'), title: 'Исправить выбранные замечания', where: 'Приёмка' },
  { keys: () => 'V', title: 'Отметить файл просмотренным и перейти к следующему', where: 'Дифф' },
  { keys: () => '↑ ↓', title: 'Соседняя стадия в открытой панели стадии', where: 'Задача' },
  { keys: () => '@  /', title: 'Упомянуть файл, вызвать скилл', where: 'Поле ввода' },
  { keys: (m) => (m ? '⌘S' : 'Ctrl+S'), title: 'Сохранить макет', where: 'Дизайн' },
  { keys: (m) => (m ? '⌘Z  ⌘⇧Z' : 'Ctrl+Z  Ctrl+Shift+Z'), title: 'Отменить и вернуть правку макета', where: 'Дизайн' },
  { keys: (m) => (m ? '⌘C  ⌘V' : 'Ctrl+C  Ctrl+V'), title: 'Скопировать и вставить блоки', where: 'Дизайн' },
  { keys: (m) => (m ? '⌘W' : 'Ctrl+W'), title: 'Закрыть вкладку, а когда вкладок нет — спрятать окно', where: 'Везде' },
  { keys: (m) => (m ? '⌘R' : 'Ctrl+R'), title: 'Обновить страницу', where: 'Браузер' },
  { keys: () => 'Esc', title: 'Закрыть окно, меню или снять выделение', where: 'Везде' },
];

const KEY_NAME: Record<string, string> = { Slash: '/', Comma: ',', Period: '.', Enter: '↵' };
const keyName = (code: string) => KEY_NAME[code] ?? code.replace(/^Key|^Digit/, '');

/** Подпись сочетания: ⌘⇧N на macOS, Ctrl+Shift+N на остальных. */
export function comboLabel(c: Combo, mac: boolean): string {
  if (mac) return `${c.mod ? '⌘' : ''}${c.shift ? '⇧' : ''}${keyName(c.code)}`;
  return [c.mod && 'Ctrl', c.shift && 'Shift', keyName(c.code)].filter(Boolean).join('+');
}

/** Подпись основного сочетания действия — для подсказок на кнопках. */
export function shortcutLabel(id: ShortcutId, mac: boolean): string {
  const s = SHORTCUTS.find((x) => x.id === id);
  return s ? comboLabel(s.combos[0], mac) : '';
}

/** «Новый чат (⌘N)» — заголовок кнопки с подсказкой. */
export const withShortcut = (title: string, id: ShortcutId, mac: boolean) => `${title} (${shortcutLabel(id, mac)})`;

type KeyLike = Pick<KeyboardEvent, 'code' | 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'repeat'>;

/**
 * Клавиша сочетания в нижнем регистре. В русской раскладке на Windows и Linux Ctrl+C приходит с key «с» (кириллица) —
 * берём букву с физической клавиши. Латиницу не трогаем: в AZERTY и Dvorak буквы стоят на других местах.
 */
export function comboKey(e: Pick<KeyboardEvent, 'code' | 'key'>): string {
  const key = e.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key;
  return /^Key([A-Z])$/.exec(e.code)?.[1].toLowerCase() ?? key;
}

/** Какое действие нажато; null — не наше. ⌘ и Ctrl принимаются оба, как и раньше (⌘B / Ctrl+B). */
export function matchShortcut(e: KeyLike): ShortcutId | null {
  if (e.altKey || e.repeat) return null;
  const mod = e.metaKey || e.ctrlKey;
  for (const s of SHORTCUTS)
    for (const c of s.combos) if (Boolean(c.mod) === mod && Boolean(c.shift) === e.shiftKey && c.code === e.code) return s.id;
  return null;
}

/** Какая вкладка панели чата нажата (⌘1…⌘8, без Shift); null — не она. */
export function matchPane(e: KeyLike): PaneId | null {
  if (e.altKey || e.repeat || e.shiftKey || !(e.metaKey || e.ctrlKey)) return null;
  return PANE_SHORTCUTS.find((s) => s.code === e.code)?.pane ?? null;
}

/**
 * Где сочетание оставить месту ввода. Редактор кода (Monaco) сам владеет ⌘K и ⌘/ (аккорды, комментарий);
 * терминал на Windows и Linux — всеми Ctrl-сочетаниями (Ctrl+K, Ctrl+N, Ctrl+B — клавиши шелла).
 */
export function yieldsTo(target: Element | null, id: ShortcutId | 'pane', mac: boolean, ctrl: boolean): boolean {
  if (!target) return false;
  if (target.closest('.xterm') && (!mac || ctrl)) return true;
  if (target.closest('.monaco-editor') && (id === 'palette' || id === 'help')) return true;
  return false;
}

/** Совпадение строки с запросом палитры: каждое слово — где-то в тексте, без учёта регистра и «ё». */
export function matchesQuery(text: string, query: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е');
  const hay = norm(text);
  return norm(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

type ViewLike =
  | { name: 'project'; path: string }
  | { name: 'chat'; chatId?: string; project?: string }
  | { name: 'design'; chatId?: string; project?: string }
  | { name: 'canvas'; chatId?: string; project?: string }
  | { name: 'new'; project?: string }
  | { name: 'home'; project?: string }
  | { name: 'run'; runId: string }
  | { name: string };

/** Проект, в котором человек сейчас: новый чат или задача по ⌘N / ⌘⇧N открываются в нём. */
export function contextProject(
  v: ViewLike,
  chats: { id: string; projectPath?: string }[],
  runs: { id: string; projectPath: string }[],
): string | undefined {
  if (v.name === 'project' && 'path' in v) return v.path;
  if (
    (v.name === 'chat' || v.name === 'design' || v.name === 'canvas' || v.name === 'new' || v.name === 'home') &&
    'project' in v &&
    v.project
  )
    return v.project;
  if ((v.name === 'chat' || v.name === 'design' || v.name === 'canvas') && 'chatId' in v && v.chatId)
    return chats.find((c) => c.id === v.chatId)?.projectPath;
  if (v.name === 'run' && 'runId' in v) return runs.find((r) => r.id === v.runId)?.projectPath;
  return undefined;
}
