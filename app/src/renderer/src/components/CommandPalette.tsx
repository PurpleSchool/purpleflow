// Палитра команд (⌘K): действия, история чатов и задач, проекты и вкладки настроек — одним полем поиска с клавиатуры.
import type { ProjectListItem } from '@purpleflow/core';
import {
  FolderGit2,
  House,
  Keyboard,
  LayoutDashboard,
  MessageSquare,
  PanelLeft,
  PenTool,
  Search,
  Settings,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { bridge } from '../lib/api';
import { shortPath, when } from '../lib/format';
import { recentProjects } from '../lib/recentProjects';
import { matchesQuery, shortcutLabel, type ShortcutId } from '../lib/shortcuts';
import { useStore, type SettingsTab } from '../lib/store';
import { useDialogClose } from '../lib/useDialogClose';

export interface PaletteItem {
  id: string;
  group: string;
  title: string;
  hint?: string;
  icon: ReactNode;
  shortcut?: ShortcutId;
  /** Для поиска, сверх названия и подсказки. */
  keywords?: string;
  run: () => void;
}

/** Сколько записей истории показывать, пока запрос пуст, и сколько — при поиске. */
const RECENT = 6;
const FOUND = 30;

const icon = (I: LucideIcon) => <I size={15} />;

export function CommandPalette({ onClose: closeNow, actions }: { onClose: () => void; actions: Record<ShortcutId, () => void> }) {
  const { closing, close } = useDialogClose(closeNow);
  const { state, go } = useStore();
  const mac = bridge.platform === 'darwin';
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    input.current?.focus();
    void bridge.core
      .listProjects()
      .then(setProjects)
      .catch(() => {});
  }, []);

  // Действие выполняется после закрытия: экран, который оно откроет, не должен мигнуть под уходящим окном.
  const runAndClose = (fn: () => void) => () => {
    closeNow();
    fn();
  };

  const items = useMemo<PaletteItem[]>(() => {
    const act = (id: ShortcutId, title: string, I: LucideIcon, hint?: string, keywords?: string): PaletteItem => ({
      id: `act-${id}`,
      group: 'Действия',
      title,
      hint,
      icon: icon(I),
      shortcut: id,
      keywords,
      run: runAndClose(actions[id]),
    });
    const out: PaletteItem[] = [
      act('newChat', 'Новый чат', MessageSquare, 'Вопросы и небольшие правки', 'создать chat'),
      act('newTask', 'Новая задача', Workflow, 'План, реализация, проверки и приёмка', 'создать task прогон'),
      act('newDesign', 'Новый дизайн', PenTool, 'Макет .pen', 'создать design макет'),
      {
        id: 'new-canvas',
        group: 'Действия',
        title: 'Новая доска',
        hint: 'Документы и материалы на одном полотне',
        icon: icon(LayoutDashboard),
        keywords: 'создать canvas доска',
        run: runAndClose(() => go({ name: 'canvas' })),
      },
      act('search', 'Поиск по истории', Search, 'Чаты и задачи в боковой панели', 'найти'),
      act('toggleSidebar', 'Скрыть или показать панель', PanelLeft, undefined, 'sidebar боковая'),
      act('help', 'Горячие клавиши', Keyboard, 'Все сочетания клавиш', 'shortcuts клавиатура'),
      {
        id: 'go-home',
        group: 'Действия',
        title: 'Главная',
        icon: icon(House),
        keywords: 'home',
        run: runAndClose(() => go({ name: 'home' })),
      },
      {
        id: 'go-projects',
        group: 'Действия',
        title: 'Проекты',
        icon: icon(FolderGit2),
        keywords: 'projects',
        run: runAndClose(() => go({ name: 'projects' })),
      },
    ];
    const tabs: [SettingsTab, string, string][] = [
      ['account', 'Аккаунт', 'PurpleSchool, прокси, ключи'],
      ['models', 'Модели', 'агенты, пресеты, роли'],
      ['tools', 'Инструменты', 'claude, codex, git, пути'],
      ['stats', 'Статистика', 'расход, прогоны'],
      ['window', 'Приложение', 'тема, окно, уведомления'],
    ];
    for (const [tab, title, hint] of tabs)
      out.push({
        id: `settings-${tab}`,
        group: 'Настройки',
        title: `Настройки: ${title}`,
        hint,
        icon: icon(Settings),
        shortcut: tab === 'account' ? 'settings' : undefined,
        keywords: 'settings',
        run: runAndClose(() => go({ name: 'settings', tab })),
      });
    for (const p of recentProjects(projects, state.chats, 50)) {
      const name =
        shortPath(p.root ?? p.path)
          .split('/')
          .pop() ?? p.path;
      out.push({
        id: `project-${p.path}`,
        group: 'Проекты',
        title: name,
        hint: shortPath(p.root ?? p.path),
        icon: icon(FolderGit2),
        keywords: 'проект',
        run: runAndClose(() => go({ name: 'project', path: p.path })),
      });
    }
    // История — свежие сверху: чаты и задачи вместе.
    const history = [
      ...state.chats.map((c) => ({
        at: c.updatedAt,
        item: {
          id: `chat-${c.id}`,
          group: 'История',
          title: c.title || 'Без названия',
          hint: `${c.design ? 'Дизайн' : c.canvas ? 'Доска' : 'Чат'} · ${c.projectPath ? shortPath(c.projectPath) : 'без проекта'} · ${when(c.updatedAt)}`,
          icon: icon(c.design ? PenTool : c.canvas ? LayoutDashboard : MessageSquare),
          run: runAndClose(() => go({ name: c.design ? 'design' : c.canvas ? 'canvas' : 'chat', chatId: c.id })),
        } satisfies PaletteItem,
      })),
      ...state.runs
        .filter((r) => !r.missing)
        .map((r) => ({
          at: r.updatedAt,
          item: {
            id: `run-${r.id}`,
            group: 'История',
            title: r.title,
            hint: `Задача · ${shortPath(r.projectPath)} · ${when(r.updatedAt)}`,
            icon: icon(Workflow),
            run: runAndClose(() => go({ name: 'run', runId: r.id })),
          } satisfies PaletteItem,
        })),
    ]
      .sort((a, b) => b.at.localeCompare(a.at))
      .map((x) => x.item);
    return [...out, ...history];
    // runAndClose и actions стабильны на время жизни окна.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, state.chats, state.runs]);

  const shown = useMemo(() => {
    const q = query.trim();
    if (!q) {
      // Пусто: действия и несколько последних записей истории; проекты и настройки — по поиску.
      const history = items.filter((x) => x.group === 'История').slice(0, RECENT);
      return [...items.filter((x) => x.group === 'Действия'), ...history];
    }
    const found = items.filter((x) => matchesQuery(`${x.title} ${x.hint ?? ''} ${x.keywords ?? ''}`, q));
    const history = found.filter((x) => x.group === 'История').slice(0, FOUND);
    return [...found.filter((x) => x.group !== 'История'), ...history];
  }, [items, query]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((a) => (shown.length ? (a + step + shown.length) % shown.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      shown[active]?.run();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };

  let lastGroup = '';
  return createPortal(
    <div className={`qs-scrim palette-scrim ${closing ? 'is-closing' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="qs palette" role="dialog" aria-modal aria-label="Команды и поиск">
        <div className="palette-search">
          <Search size={16} />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
            placeholder="Команда, чат, задача или проект…"
            spellCheck={false}
            role="combobox"
            aria-label="Команда или поиск"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={shown[active] ? `${listId}-${active}` : undefined}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="palette-list" ref={list} role="listbox" id={listId} aria-label="Результаты">
          {!shown.length && <p className="palette-empty">Ничего не найдено</p>}
          {shown.map((it, i) => {
            const head = it.group !== lastGroup ? it.group : null;
            lastGroup = it.group;
            return (
              <div key={it.id} role="presentation">
                {head && (
                  <div className="palette-group" aria-hidden>
                    {head}
                  </div>
                )}
                <div
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  data-i={i}
                  className={`palette-item ${i === active ? 'is-active' : ''}`}
                  onMouseMove={() => i !== active && setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={it.run}
                >
                  <span className="palette-icon">{it.icon}</span>
                  <span className="palette-text">
                    <span className="palette-title">{it.title}</span>
                    {it.hint && <span className="palette-hint">{it.hint}</span>}
                  </span>
                  {it.shortcut && <kbd>{shortcutLabel(it.shortcut, mac)}</kbd>}
                </div>
              </div>
            );
          })}
        </div>
        <footer className="palette-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> выбрать
          </span>
          <span>
            <kbd>↵</kbd> открыть
          </span>
          <span>
            <kbd>{shortcutLabel('help', mac)}</kbd> все клавиши
          </span>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
