import { memo, useCallback, useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import {
  Bug,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderGit2,
  FolderInput,
  FolderMinus,
  FolderPlus,
  Gift,
  Keyboard,
  House,
  LayoutDashboard,
  LayoutGrid,
  LayoutList,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PenTool,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Rocket,
  Search,
  Settings,
  Trash2,
  Workflow,
  X,
} from 'lucide-react';
import type { ChatSummary, HistoryFolder, HistoryOrg, ProjectListItem, RunFile, RunSummary } from '@purpleflow/core';
import { useActions, useStore } from '../lib/store';
import { shortPath, when } from '../lib/format';
import { MODES } from '../lib/stages';
import { shownTools } from '../lib/tools';
import { LimitBars } from './LimitBars';
import { bridge, cleanErr } from '../lib/api';
import { openWhatsNew, useUpdateState } from '../lib/update';
import { recentProjects } from '../lib/recentProjects';
import { UpdateButton, updatePending } from './WhatsNew';
import { PillTabs } from './PillTabs';
import { ChatTitleText } from './ChatTitle';
import { Select } from './Dropdown';
import { FileMenu, type FileMenuItem } from './diff/FileMenu';
import { DeleteRunPrompt } from './DeleteRunPrompt';
import { onHistorySearch } from '../lib/historySearch';
import { triggerShortcut } from '../lib/shortcutBus';
import { contextProject, shortcutLabel, withShortcut, type ShortcutId } from '../lib/shortcuts';
import {
  COLLAPSED_KEY,
  EARLIER,
  isCollapsed,
  loadCollapsed,
  projectGroupId,
  setCollapsed,
  type CollapsedGroups,
  type GroupBy,
} from '../lib/sideGroups';
import {
  addFolder,
  arrange,
  EMPTY_ORG,
  forget,
  historyKey,
  moveTo,
  newFolderId,
  removeFolder,
  renameFolder,
  setPinned,
  toggleFolder,
} from '../lib/historyOrg';

const STATUS_WORD: Record<RunSummary['status'], string> = {
  queued: 'в очереди',
  running: 'идёт',
  waiting: 'ждёт вас',
  stopped: 'остановлен',
  cancelled: 'отменён',
  finished: 'готово',
};

type Filter = 'all' | 'chats' | 'tasks' | 'design' | 'canvas';
const FILTER_KEY = 'purpleflow.sideFilter';
const EMPTY: Record<Filter, string> = {
  all: 'Пока пусто. Создайте задачу или чат — они появятся здесь.',
  chats: 'Чатов пока нет.',
  tasks: 'Задач пока нет.',
  design: 'Макетов пока нет. «Создать → Дизайн» — откройте или создайте макет .pen.',
  canvas: 'Досок пока нет. «Создать → Доска» — откройте или создайте доску .canvas.',
};

type Item = { kind: 'run'; at: string; run: RunSummary } | { kind: 'chat'; at: string; chat: ChatSummary };

type HistoryTarget = { kind: Item['kind']; id: string; title: string; design?: boolean; canvas?: boolean };
type HistoryMenu = HistoryTarget & { at: { x: number; y: number }; trigger: HTMLButtonElement };
type FolderMenu = { folder: HistoryFolder; at: { x: number; y: number }; trigger: HTMLButtonElement };
type HistoryOverlay =
  | { menu: HistoryMenu; menuKey: number }
  | { folderMenu: FolderMenu; menuKey: number }
  | { run: RunFile; trigger: HTMLButtonElement }
  | { error: string };
type OpenHistoryMenu = (menu: HistoryMenu) => void;

/** Перетаскивание записи истории на папку или «Закреплённые»: в данных — ключ записи. */
const DRAG_MIME = 'application/x-purpleflow-history';

function historyMenuHandlers(
  target: HistoryTarget,
  open: OpenHistoryMenu,
): Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'onContextMenu' | 'onKeyDown' | 'draggable' | 'onDragStart'> {
  return {
    draggable: true,
    onDragStart: (e) => {
      e.dataTransfer.setData(DRAG_MIME, historyKey(target.kind, target.id));
      e.dataTransfer.effectAllowed = 'move';
    },
    onContextMenu: (e) => {
      e.preventDefault();
      open({ ...target, trigger: e.currentTarget, at: { x: e.clientX, y: e.clientY } });
    },
    onKeyDown: (e) => {
      if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
      e.preventDefault();
      const { left, bottom } = e.currentTarget.getBoundingClientRect();
      open({ ...target, trigger: e.currentTarget, at: { x: left, y: bottom } });
    },
  };
}

const GROUP_KEY = 'purpleflow.sideGroupBy';
/** Сколько строк истории показывать сразу; дальше — ещё столько же, когда список докручен до конца. */
const PAGE = 60;
const NO_PROJECT = 'Без проекта';

type Section = {
  id: string;
  title: string;
  kind: 'waiting' | 'pinned' | 'folder' | 'plain';
  folder?: HistoryFolder;
  /** Группа проекта (по проектам): его путь; у «Без проекта» нет. */
  path?: string;
  /** Обычная группа свёрнута: items пуст, число — в заголовке. */
  collapsed?: boolean;
  items: Item[];
  /** Сколько записей в разделе: у свёрнутой папки items пуст, а число видно в заголовке. */
  count: number;
};

const itemKey = (it: Item) => (it.kind === 'run' ? historyKey('run', it.run.id) : historyKey('chat', it.chat.id));

/**
 * История: прогоны и чаты вместе. Сначала прогоны, ждущие решения человека, потом закреплённые, потом папки,
 * остальное — по дням или по проектам. Внутри каждого раздела — свежие сверху.
 */
function groupItems(runs: RunSummary[], chats: ChatSummary[], by: GroupBy = 'date', org: HistoryOrg = EMPTY_ORG, showEmpty = false) {
  const waiting = runs.filter((r) => r.status === 'waiting');
  const rest: Item[] = [
    ...runs.filter((r) => r.status !== 'waiting').map((r) => ({ kind: 'run' as const, at: r.createdAt, run: r })),
    ...chats.map((c) => ({ kind: 'chat' as const, at: c.activeAt ?? c.updatedAt, chat: c })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const laid = arrange(
    rest.map((it) => ({ key: itemKey(it), it })),
    org,
    showEmpty,
  );
  const day = (iso: string) => new Date(iso).toDateString();
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const weekAgo = new Date(today);
  weekAgo.setDate(today.getDate() - 7);
  const dateGroup = (iso: string): [string, string] => {
    const d = new Date(iso);
    if (day(iso) === today.toDateString()) return ['date:today', 'Сегодня'];
    if (day(iso) === yesterday.toDateString()) return ['date:yesterday', 'Вчера'];
    if (d > weekAgo) return ['date:week', 'На этой неделе'];
    return [EARLIER, 'Ранее'];
  };
  const groups: Section[] = [];
  if (waiting.length) {
    const items = waiting.map((r): Item => ({ kind: 'run', at: r.createdAt, run: r }));
    groups.push({ id: 'waiting', title: 'Ждут вас', kind: 'waiting', items, count: items.length });
  }
  if (laid.pinned.length)
    groups.push({ id: 'pinned', title: 'Закреплённые', kind: 'pinned', items: laid.pinned.map((x) => x.it), count: laid.pinned.length });
  for (const { folder, items } of laid.folders)
    groups.push({
      id: `folder:${folder.id}`,
      title: folder.name,
      kind: 'folder',
      folder,
      items: folder.collapsed ? [] : items.map((x) => x.it),
      count: items.length,
    });
  const plainFrom = groups.length;
  // По проектам: группы — в порядке последней активности (список уже отсортирован), «Без проекта» — в конце.
  // Группа проекта — по пути: одноимённые папки из разных мест не склеиваются.
  const projectGroup = (it: Item): [string, string, string | undefined] => {
    const path = (it.kind === 'run' ? it.run.projectPath : it.chat.projectPath) || undefined;
    return [projectGroupId(path), path ? projectName(path) : NO_PROJECT, path];
  };
  const plain: Section[] = [];
  for (const { it } of laid.rest) {
    const [id, title, path] = by === 'project' ? projectGroup(it) : [...dateGroup(it.at), undefined];
    const g = plain.find((x) => x.id === id);
    if (g) {
      g.items.push(it);
      g.count++;
    } else plain.push({ id, title, kind: 'plain', path, items: [it], count: 1 });
  }
  if (by === 'project') {
    const none = plain.findIndex((g) => g.id === projectGroupId());
    if (none >= 0) plain.push(...plain.splice(none, 1));
  }
  groups.splice(plainFrom, 0, ...plain);
  return groups;
}

/** Первые limit строк истории — по разделам. Пустые и свёрнутые папки строк не занимают, но видны. */
function takeItems(groups: Section[], limit: number) {
  const out: Section[] = [];
  let left = limit;
  for (const g of groups) {
    if (left <= 0) break;
    out.push({ ...g, items: g.items.slice(0, left) });
    left -= g.items.length;
  }
  return out;
}

/**
 * Папки и закреплённые — в ядре (history-folders.json). Изменение видно сразу, запись на диск — следом, по очереди.
 * До загрузки с диска изменения не принимаются: иначе пустое состояние затёрло бы сохранённое.
 */
function useHistoryOrg(onError: (message: string) => void) {
  const [org, setOrg] = useState<HistoryOrg>(EMPTY_ORG);
  const ref = useRef(org);
  const loaded = useRef(false);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const fail = useRef(onError);
  fail.current = onError;
  useEffect(() => {
    void bridge.core
      .getHistoryOrg()
      .then((o) => {
        ref.current = o;
        setOrg(o);
      })
      .catch(() => {})
      .finally(() => (loaded.current = true));
  }, []);
  const update = useCallback((fn: (o: HistoryOrg) => HistoryOrg) => {
    if (!loaded.current) return;
    const next = fn(ref.current);
    if (next === ref.current) return;
    ref.current = next;
    setOrg(next);
    saving.current = saving.current.then(() =>
      bridge.core.saveHistoryOrg(next).catch((e: unknown) => fail.current(`Не удалось сохранить папки: ${cleanErr(e)}`)),
    );
  }, []);
  return [org, update] as const;
}

const projectName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** Поиск по истории: каждое слово запроса — в названии или в имени проекта, без учёта регистра. */
export function matchesQuery(query: string, title: string, project: string | undefined): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${title} ${project ? projectName(project) : 'без проекта'}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** Ширина панели: тянется за правый край, запоминается; двойной клик по краю — обратно по умолчанию. */
const WIDTH_KEY = 'purpleflow.sideWidth';
const SIDE_W = { min: 220, max: 440, def: 264 };
const clampW = (w: number) => Math.round(Math.min(SIDE_W.max, Math.max(SIDE_W.min, w)));
function applySideWidth(w: number) {
  document.documentElement.style.setProperty('--side-w', `${w}px`);
}
try {
  const saved = Number(localStorage.getItem(WIDTH_KEY));
  if (saved) applySideWidth(clampW(saved));
} catch {
  /* по умолчанию */
}

function SideResize() {
  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const left = handle.parentElement!.getBoundingClientRect().left;
    let width = clampW(e.clientX - left);
    document.body.classList.add('is-nav-resizing');
    const move = (ev: PointerEvent) => {
      width = clampW(ev.clientX - left);
      applySideWidth(width);
    };
    const end = () => {
      document.body.classList.remove('is-nav-resizing');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      try {
        localStorage.setItem(WIDTH_KEY, String(width));
      } catch {
        /* без запоминания */
      }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };
  return (
    <div
      className="nav-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Ширина панели"
      title="Потяните, чтобы изменить ширину; двойной клик — как было"
      onPointerDown={start}
      onDoubleClick={() => {
        applySideWidth(SIDE_W.def);
        try {
          localStorage.removeItem(WIDTH_KEY);
        } catch {
          /* ничего */
        }
      }}
    />
  );
}

/** Левая панель: «Создать» (задача или чат), история прогонов и чатов, настройки и инструменты. Сворачивается (⌘B). */
export function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const { state, go } = useStore();
  const v = state.view;
  const update = useUpdateState();
  // История целиком, только чаты или только задачи — выбор запоминается.
  const [filter, setFilterState] = useState<Filter>(() => {
    try {
      const f = localStorage.getItem(FILTER_KEY);
      return f === 'chats' || f === 'tasks' || f === 'design' || f === 'canvas' ? f : 'all';
    } catch {
      return 'all';
    }
  });
  const setFilter = (f: Filter) => {
    setFilterState(f);
    try {
      localStorage.setItem(FILTER_KEY, f);
    } catch {
      /* без запоминания */
    }
  };
  // Поиск по названию и проекту — внутри выбранного фильтра.
  const [query, setQuery] = useState('');
  // Поиск — круглая кнопка справа от фильтра; открытый занимает строку фильтра.
  const [searching, setSearching] = useState(false);
  const closeSearch = () => {
    setQuery('');
    setSearching(false);
  };
  // ⌘⇧F и «Поиск по истории» в палитре — открыть поиск (или вернуть в него фокус).
  useEffect(
    () =>
      onHistorySearch(() => {
        setSearching(true);
        requestAnimationFrame(() => searchRef.current?.focus());
      }),
    [],
  );
  const searchRef = useRef<HTMLInputElement>(null);
  // Группировать по дате или по проектам — выбор справа от первого заголовка, запоминается.
  const [groupBy, setGroupByState] = useState<GroupBy>(() => {
    try {
      return localStorage.getItem(GROUP_KEY) === 'project' ? 'project' : 'date';
    } catch {
      return 'date';
    }
  });
  const setGroupBy = (g: GroupBy) => {
    setGroupByState(g);
    try {
      localStorage.setItem(GROUP_KEY, g);
    } catch {
      /* без запоминания */
    }
  };
  // Свёрнутые группы («Ранее», проекты): явный выбор запоминается, остальное — умолчания (lib/sideGroups).
  const [collapsedGroups, setCollapsedGroups] = useState<CollapsedGroups>(() => {
    try {
      return loadCollapsed(localStorage.getItem(COLLAPSED_KEY));
    } catch {
      return loadCollapsed(null);
    }
  });
  const toggleGroup = (g: Section) =>
    setCollapsedGroups((s) => {
      const next = setCollapsed(s, groupBy, g.id, !g.collapsed);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        /* без запоминания */
      }
      return next;
    });
  const [historyOverlay, setHistoryOverlay] = useState<HistoryOverlay | null>(null);
  const [org, updateOrg] = useHistoryOrg((error) => setHistoryOverlay({ error }));
  // Папка, которой сейчас меняют имя (только что созданная — сразу).
  const [renaming, setRenaming] = useState<string | null>(null);
  // Раздел, над которым тащат запись.
  const [dropOn, setDropOn] = useState<string | null>(null);
  useEffect(() => {
    const end = () => setDropOn(null);
    window.addEventListener('dragend', end);
    return () => window.removeEventListener('dragend', end);
  }, []);
  const createFolder = (key?: string) => {
    const id = newFolderId();
    updateOrg((o) => {
      const next = addFolder(o, 'Новая папка', id).org;
      return key ? setPinned(moveTo(next, key, id), key, false) : next;
    });
    setRenaming(id);
  };
  // Куда бросили запись: в папку (и открепить — чтобы было видно, куда она легла), в «Закреплённые» или обратно в историю.
  const dropZone = (s: Section) => {
    if (s.kind === 'waiting') return {};
    const apply = (key: string) =>
      updateOrg((o) =>
        s.kind === 'pinned'
          ? setPinned(o, key, true)
          : s.kind === 'folder' && s.folder
            ? setPinned(moveTo(o, key, s.folder.id), key, false)
            : setPinned(moveTo(o, key, null), key, false),
      );
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (dropOn !== s.id) setDropOn(s.id);
      },
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOn((d) => (d === s.id ? null : d));
      },
      onDrop: (e: React.DragEvent) => {
        const key = e.dataTransfer.getData(DRAG_MIME);
        setDropOn(null);
        if (!key) return;
        e.preventDefault();
        apply(key);
      },
    };
  };
  const showEmptyFolders = !query.trim() && filter === 'all';
  const allGroups = useMemo(
    () =>
      groupItems(
        filter === 'chats' || filter === 'design' || filter === 'canvas'
          ? []
          : state.runs.filter((r) => matchesQuery(query, r.title, r.projectPath)),
        // «Чаты» — без сессий дизайна, «Дизайн» — только они.
        filter === 'tasks'
          ? []
          : state.chats.filter(
              (c) =>
                (filter === 'chats'
                  ? !c.design && !c.canvas
                  : filter === 'design'
                    ? Boolean(c.design)
                    : filter === 'canvas'
                      ? Boolean(c.canvas)
                      : true) && matchesQuery(query, c.title, c.projectPath),
            ),
        groupBy,
        org,
        showEmptyFolders,
      ),
    [state.runs, state.chats, filter, query, groupBy, org, showEmptyFolders],
  );
  // Открытая сейчас запись и проект — их группы по умолчанию раскрыты. Чат без проекта — проект «''».
  const activeKey =
    v.name === 'run'
      ? historyKey('run', v.runId)
      : (v.name === 'chat' || v.name === 'design' || v.name === 'canvas') && v.chatId
        ? historyKey('chat', v.chatId)
        : null;
  const ctxProject = contextProject(v, state.chats, state.runs);
  const activeProject = ctxProject ?? (activeKey ? '' : null);
  // Пока ищут — всё раскрыто: найденное не должно прятаться в свёрнутой группе.
  const searchingNow = Boolean(query.trim());
  const shownGroups = useMemo(() => {
    if (searchingNow) return allGroups;
    const firstProject = allGroups.find((g) => g.kind === 'plain')?.id;
    return allGroups.map((g) => {
      if (g.kind !== 'plain') return g;
      const hasActive = Boolean(activeKey) && g.items.some((it) => itemKey(it) === activeKey);
      return isCollapsed(groupBy, g.id, collapsedGroups, { hasActive, activeProject, firstProject })
        ? { ...g, items: [], collapsed: true }
        : g;
    });
  }, [allGroups, searchingNow, groupBy, collapsedGroups, activeKey, activeProject]);
  // Длинная история рисуется частями: сначала PAGE строк, ещё PAGE — когда низ списка показался на экране.
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [filter, query, groupBy]);
  const total = useMemo(() => shownGroups.reduce((n, g) => n + g.items.length, 0), [shownGroups]);
  const groups = useMemo(() => takeItems(shownGroups, limit), [shownGroups, limit]);
  // «Новая папка» и «По дате / По проектам» — в заголовке первой обычной группы: группировка касается только её.
  const firstPlain = groups.findIndex((g) => g.kind === 'plain');
  const more = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = more.current;
    if (!el || total <= limit) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setLimit((l) => l + PAGE), { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [total, limit]);
  // Пока не подключён ни один проект — кнопка «Как начать?» открывает онбординг первого проекта.
  const [projects, setProjects] = useState<ProjectListItem[] | null>(null);
  useEffect(() => {
    void bridge.core
      .listProjects()
      .then(setProjects)
      .catch(() => {});
  }, [v.name, state.runs]);
  const noProjects = projects?.length === 0;
  const recent = useMemo(() => recentProjects(projects ?? [], state.chats), [projects, state.chats]);
  const [projMenu, setProjMenu] = useState(false);
  const openProject = (path: string | null) => {
    setProjMenu(false);
    go(path ? { name: 'project', path } : { name: 'projects' });
  };
  const waiting = state.runs.filter((r) => r.status === 'waiting').length;
  const active = useMemo(() => {
    const runs = state.runs.filter((r) => r.status === 'running' || r.status === 'queued' || r.status === 'waiting');
    const chats = state.chats.filter((c) => c.busy);
    const parts = [
      runs.length && `задачи: ${runs.length}`,
      waiting && `ждут вас: ${waiting}`,
      chats.length && `чаты, где отвечает агент: ${chats.length}`,
    ].filter(Boolean);
    return { total: runs.length + chats.length, waiting, title: `В работе — ${parts.join(', ')}. Нажмите, чтобы раскрыть список` };
  }, [state.runs, state.chats, waiting]);
  const mac = bridge.platform === 'darwin';
  const toggleTitle = withShortcut(`${collapsed ? 'Показать' : 'Скрыть'} панель`, 'toggleSidebar', mac);
  const [menu, setMenu] = useState(false);
  const historyMenuKey = useRef(0);
  const openHistoryMenu = useCallback((entry: HistoryMenu) => {
    setHistoryOverlay({ menu: entry, menuKey: ++historyMenuKey.current });
  }, []);
  const openFolderMenu = (folderMenu: FolderMenu) => setHistoryOverlay({ folderMenu, menuKey: ++historyMenuKey.current });
  const groupControls = (
    <span className="side-group-tools">
      <button
        type="button"
        className="side-group-tool"
        aria-label="Новая папка"
        title="Новая папка для чатов и задач"
        onClick={() => createFolder()}
      >
        <FolderPlus size={13} />
      </button>
      <Select<GroupBy>
        className="side-group-by"
        value={groupBy}
        ariaLabel="Группировать историю"
        title="Группировать по дате или по проектам"
        icon={groupBy === 'date' ? <CalendarDays size={12} /> : <FolderGit2 size={12} />}
        minWidth={170}
        options={[
          { value: 'date', label: 'По дате', icon: <CalendarDays size={14} /> },
          { value: 'project', label: 'По проектам', icon: <FolderGit2 size={14} /> },
        ]}
        onChange={setGroupBy}
      />
    </span>
  );
  // Пункты меню записи: закрепить, в папку, из папки — над «Удалить».
  const placeItems = (m: HistoryMenu): FileMenuItem[] => {
    const key = historyKey(m.kind, m.id);
    const pinned = org.pinned.includes(key);
    const inFolder = org.placed[key];
    return [
      {
        id: 'pin',
        label: pinned ? 'Открепить' : 'Закрепить',
        icon: pinned ? <PinOff size={15} /> : <Pin size={15} />,
        run: () => updateOrg((o) => setPinned(o, key, !pinned)),
      },
      ...org.folders
        .filter((f) => f.id !== inFolder)
        .map((f): FileMenuItem => ({
          id: `to-${f.id}`,
          label: `В папку «${f.name}»`,
          icon: <FolderInput size={15} />,
          run: () => updateOrg((o) => setPinned(moveTo(o, key, f.id), key, false)),
        })),
      { id: 'to-new', label: 'В новую папку', icon: <FolderPlus size={15} />, run: () => createFolder(key) },
      ...(inFolder
        ? [{ id: 'out', label: 'Убрать из папки', icon: <FolderMinus size={15} />, run: () => updateOrg((o) => moveTo(o, key, null)) }]
        : []),
    ];
  };
  if (collapsed && historyOverlay) setHistoryOverlay(null);
  const create = (kind: 'task' | 'chat' | 'design' | 'canvas') => {
    setMenu(false);
    go(kind === 'task' ? { name: 'new' } : kind === 'design' || kind === 'canvas' ? { name: kind } : { name: 'chat' });
  };

  if (collapsed) {
    // Свёрнутая панель — узкая колонка иконок: главное под рукой, настройки внизу.
    const rail = (title: string, icon: ReactNode, onClick: () => void, on = false, extra?: ReactNode) => (
      <button type="button" className={`side-icon side-rail-btn ${on ? 'is-on' : ''}`} title={title} aria-label={title} onClick={onClick}>
        {icon}
        {extra}
      </button>
    );
    return (
      <nav className="side-rail drag" aria-label="Панель">
        {rail(
          toggleTitle,
          <PanelLeftOpen size={18} />,
          onToggle,
          false,
          waiting > 0 ? <span className="side-badge">{waiting}</span> : undefined,
        )}
        <span className="side-rail-sep" />
        {rail('Главная', <House size={18} />, () => go({ name: 'home' }), v.name === 'home')}
        {rail(
          withShortcut('Новый чат', 'newChat', mac),
          <MessageSquare size={18} />,
          () => go({ name: 'chat' }),
          v.name === 'chat' && !v.chatId,
        )}
        {rail(withShortcut('Новая задача', 'newTask', mac), <Workflow size={18} />, () => go({ name: 'new' }), v.name === 'new')}
        {rail(
          withShortcut('Новый дизайн', 'newDesign', mac),
          <PenTool size={18} />,
          () => go({ name: 'design' }),
          v.name === 'design' && !v.chatId,
        )}
        {rail(
          withShortcut('Новая доска', 'newCanvas', mac),
          <LayoutDashboard size={18} />,
          () => go({ name: 'canvas' }),
          v.name === 'canvas' && !v.chatId,
        )}
        {rail('Проекты', <FolderGit2 size={18} />, () => go({ name: 'projects' }), v.name === 'projects' || v.name === 'project')}
        <span className="grow" />
        {/* Что сейчас в работе: задачи (идут, в очереди, ждут вас) и чаты, где агент отвечает. Клик — раскрыть панель со списком. */}
        {active.total > 0 && (
          <button
            type="button"
            className={`side-rail-active ${active.waiting ? 'is-waiting' : ''}`}
            aria-label={`В работе: ${active.total}`}
            title={active.title}
            onClick={onToggle}
          >
            <span className="side-rail-active-ring" aria-hidden />
            <span className="side-rail-active-num">{active.total}</span>
          </button>
        )}
        {noProjects && rail('Как начать?', <Rocket size={18} />, () => go({ name: 'start' }))}
        {rail(
          'Что нового',
          <Gift size={18} />,
          openWhatsNew,
          false,
          updatePending(update) || update.kind === 'failed' ? (
            <i className={`side-dot side-rail-dot ${update.kind === 'failed' ? 'is-err' : ''}`} aria-label="Есть обновление" />
          ) : undefined,
        )}
        {rail(withShortcut('Горячие клавиши', 'help', mac), <Keyboard size={18} />, () => triggerShortcut('help'))}
        {rail(withShortcut('Настройки', 'settings', mac), <Settings size={18} />, () => go({ name: 'settings' }), v.name === 'settings')}
      </nav>
    );
  }

  return (
    <aside className="side">
      <SideResize />
      <div className="side-top drag">
        <button type="button" className="side-brand" title="Главная" aria-label="Главная" onClick={() => go({ name: 'home' })}>
          <Mark size={22} />
          <span>PurpleFlow</span>
        </button>
        <button className="side-icon" title={toggleTitle} onClick={onToggle}>
          <PanelLeftClose size={17} />
        </button>
      </div>

      {/* Как строка фильтра ниже: широкая таблетка «Создать» и круглая кнопка «Проекты» справа. Главная — по логотипу. */}
      <div className="side-actions">
        <div className="side-create side-create-new">
          <button
            title="Создать чат, дизайн, доску или задачу"
            aria-label="Создать"
            className={`side-new ${v.name === 'new' || ((v.name === 'chat' || v.name === 'design' || v.name === 'canvas') && !v.chatId) ? 'is-on' : ''}`}
            aria-haspopup="menu"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <Plus size={16} />
            <span className="side-new-label">Создать</span>
            <ChevronDown size={14} className={`side-new-chev ${menu ? 'is-open' : ''}`} />
          </button>
          {menu && (
            <>
              <div className="side-create-scrim" onClick={() => setMenu(false)} />
              <div className="side-create-menu" role="menu">
                <button role="menuitem" onClick={() => create('chat')}>
                  <span className="side-kind is-chat">
                    <MessageSquare size={15} />
                  </span>
                  <span>
                    <strong>Чат</strong>
                    <small>Простые задачи и вопросы по проекту</small>
                  </span>
                  <MenuKbd id="newChat" />
                </button>
                <button role="menuitem" onClick={() => create('design')}>
                  <span className="side-kind is-chat">
                    <PenTool size={15} />
                  </span>
                  <span>
                    <strong>Дизайн</strong>
                    <small>Макет .pen: правите вы и агент</small>
                  </span>
                  <MenuKbd id="newDesign" />
                </button>
                <button role="menuitem" onClick={() => create('canvas')}>
                  <span className="side-kind is-chat">
                    <LayoutDashboard size={15} />
                  </span>
                  <span>
                    <strong>Доска</strong>
                    <small>Документы, прототипы и материалы на одном полотне</small>
                  </span>
                  <MenuKbd id="newCanvas" />
                </button>
                <button role="menuitem" onClick={() => create('task')}>
                  <span className="side-kind is-run">
                    <Workflow size={15} />
                  </span>
                  <span>
                    <strong>Задача</strong>
                    <small>План, реализация, тесты, ревью и приёмка</small>
                  </span>
                  <MenuKbd id="newTask" />
                </button>
              </div>
            </>
          )}
        </div>
        <div className="side-create">
          <button
            className={`side-round ${v.name === 'projects' || v.name === 'project' || projMenu ? 'is-on' : ''}`}
            aria-label="Проекты"
            title="Проекты"
            aria-haspopup={recent.length ? 'menu' : undefined}
            aria-expanded={recent.length ? projMenu : undefined}
            // Проектов ещё нет — сразу на экран «Проекты»: там «Новый проект» и «Открыть папку…».
            onClick={() => (recent.length ? setProjMenu(!projMenu) : go({ name: 'projects' }))}
          >
            <FolderGit2 size={16} />
          </button>
          {projMenu && (
            <>
              <div className="side-create-scrim" onClick={() => setProjMenu(false)} />
              <div className="side-create-menu side-projects-menu" role="menu" aria-label="Последние проекты">
                {recent.map((p) => (
                  <button
                    key={p.path}
                    role="menuitem"
                    className={v.name === 'project' && v.path === p.path ? 'is-on' : ''}
                    title={p.root ?? p.path}
                    onClick={() => openProject(p.path)}
                  >
                    <span className="side-kind">
                      <FolderGit2 size={14} />
                    </span>
                    <span className="side-project-name">
                      <strong>{projectName(p.root ?? p.path)}</strong>
                      <small>{shortPath(p.root ?? p.path)}</small>
                    </span>
                    {p.active > 0 && (
                      <span className="side-project-active" title="Идут, ждут решения или в очереди">
                        {p.active}
                      </span>
                    )}
                  </button>
                ))}
                <div className="side-menu-sep" />
                <button
                  role="menuitem"
                  className="side-projects-all"
                  onClick={() => {
                    setProjMenu(false);
                    go({ name: 'addProject' });
                  }}
                >
                  <FolderPlus size={14} /> Новый проект
                </button>
                <button role="menuitem" className="side-projects-all" onClick={() => openProject(null)}>
                  <LayoutGrid size={14} /> Все проекты
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <div className={`side-filter ${searching ? 'is-searching' : ''}`}>
        {searching ? (
          <div className="side-search">
            <Search size={14} aria-hidden />
            <input
              ref={searchRef}
              autoFocus
              type="search"
              value={query}
              placeholder={filter === 'tasks' ? 'Найти задачу' : filter === 'chats' ? 'Найти чат' : 'Найти чат или задачу'}
              aria-label="Поиск по истории"
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && closeSearch()}
              // Ушли из пустого поиска — снова фильтр.
              onBlur={() => !query.trim() && setSearching(false)}
            />
            <button
              type="button"
              className="side-search-clear"
              aria-label="Закрыть поиск"
              // Не терять фокус до клика: иначе blur закроет поиск раньше.
              onMouseDown={(e) => e.preventDefault()}
              onClick={closeSearch}
            >
              <X size={13} />
            </button>
          </div>
        ) : (
          <>
            <PillTabs<Filter>
              className="tabs"
              value={filter}
              onChange={setFilter}
              minLevel={1}
              items={[
                { id: 'all', label: 'Все', icon: <LayoutList size={14} /> },
                { id: 'chats', label: 'Чаты', icon: <MessageSquare size={14} /> },
                { id: 'design', label: 'Дизайн', icon: <PenTool size={14} /> },
                { id: 'canvas', label: 'Доски', icon: <LayoutDashboard size={14} /> },
                {
                  id: 'tasks',
                  label: 'Задачи',
                  icon: <Workflow size={14} />,
                  extra: waiting ? (
                    <span className="tab-badge is-wait" title="Ждут вашего решения">
                      {waiting}
                    </span>
                  ) : undefined,
                },
              ]}
            />
            <button
              type="button"
              className="side-round"
              aria-label="Поиск по истории"
              title={withShortcut('Найти чат или задачу', 'search', mac)}
              onClick={() => setSearching(true)}
            >
              <Search size={15} />
            </button>
          </>
        )}
      </div>

      {historyOverlay && 'error' in historyOverlay && (
        <p className="side-empty pop-error side-error" role="alert">
          <span>{historyOverlay.error}</span>
          <button
            type="button"
            className="side-error-close"
            aria-label="Закрыть сообщение об ошибке"
            onClick={() => setHistoryOverlay((current) => (current === historyOverlay ? null : current))}
          >
            <X size={13} />
          </button>
        </p>
      )}
      <nav className="side-list tab-enter" key={filter} aria-label="История">
        {!state.runsLoaded && (
          <div className="side-loading" aria-busy="true">
            <span className="spinner" />
            <span>Загружаю историю…</span>
          </div>
        )}
        {!state.runsLoaded && [0, 1, 2].map((i) => <div key={i} className="side-skel" style={{ animationDelay: `${i * 0.15}s` }} />)}
        {state.runsLoaded && groups.length === 0 && <p className="side-empty">{query.trim() ? 'Ничего не нашлось.' : EMPTY[filter]}</p>}
        {groups.map((g, i) => (
          <section
            key={g.id}
            aria-label={g.kind === 'folder' ? `Папка «${g.title}»` : g.title}
            className={`side-group is-${g.kind} ${g.kind === 'waiting' ? 'is-attention' : ''} ${g.collapsed ? 'is-collapsed' : ''} ${dropOn === g.id ? 'is-drop' : ''}`}
            {...dropZone(g)}
          >
            {g.kind === 'folder' && g.folder ? (
              <FolderHead
                folder={g.folder}
                count={g.count}
                renaming={renaming === g.folder.id}
                onToggle={() => updateOrg((o) => toggleFolder(o, g.folder!.id))}
                onRename={(name) => {
                  setRenaming(null);
                  if (name !== null) updateOrg((o) => renameFolder(o, g.folder!.id, name));
                }}
                onMenu={openFolderMenu}
              />
            ) : g.kind === 'plain' ? (
              <PlainHead
                group={g}
                byProject={groupBy === 'project'}
                onToggle={() => toggleGroup(g)}
                onOpenProject={(path) => go({ name: 'home', project: path })}
              >
                {i === firstPlain && groupControls}
              </PlainHead>
            ) : (
              <div className="side-group-head">
                <h4>
                  {g.kind === 'pinned' && <Pin size={11} aria-hidden />}
                  {g.title}
                </h4>
                {firstPlain < 0 && i === groups.length - 1 && groupControls}
              </div>
            )}
            {g.kind === 'folder' && !g.folder?.collapsed && g.count === 0 && (
              <p className="side-folder-empty">Перетащите сюда чат или задачу — или «В папку» в меню записи</p>
            )}
            {g.items.map((it) =>
              it.kind === 'run' ? (
                <RunRow
                  key={it.run.id}
                  r={it.run}
                  on={v.name === 'run' && v.runId === it.run.id}
                  sub={groupBy === 'project' ? when(it.at) : undefined}
                  openMenu={openHistoryMenu}
                />
              ) : (
                <ChatRow
                  key={it.chat.id}
                  c={it.chat}
                  on={(v.name === 'chat' || v.name === 'design' || v.name === 'canvas') && v.chatId === it.chat.id}
                  sub={groupBy === 'project' ? when(it.at) : undefined}
                  openMenu={openHistoryMenu}
                />
              ),
            )}
          </section>
        ))}
        {state.runsLoaded && groups.length > 0 && firstPlain < 0 && groups[groups.length - 1].kind === 'folder' && (
          <div className="side-group-head side-group-tail">{groupControls}</div>
        )}
        {total > limit && <div ref={more} className="side-more" aria-hidden />}
      </nav>
      {historyOverlay && 'menu' in historyOverlay && (
        <FileMenu
          key={historyOverlay.menuKey}
          at={historyOverlay.menu.at}
          title={historyOverlay.menu.title}
          className="history-menu"
          returnFocus={historyOverlay.menu.trigger}
          onClose={() => setHistoryOverlay((current) => (current === historyOverlay ? null : current))}
          items={[
            ...placeItems(historyOverlay.menu),
            {
              id: 'delete',
              label: 'Удалить',
              danger: true,
              icon: <Trash2 size={15} />,
              confirm:
                historyOverlay.menu.kind === 'chat'
                  ? historyOverlay.menu.design
                    ? 'Удалить сессию? Файл макета останется'
                    : historyOverlay.menu.canvas
                      ? 'Удалить сессию? Файл доски останется'
                      : 'Удалить чат?'
                  : undefined,
              run: async () => {
                const { kind, id, trigger } = historyOverlay.menu;
                try {
                  if (kind === 'chat') {
                    await bridge.core.deleteChat(id);
                    updateOrg((o) => forget(o, historyKey('chat', id)));
                  } else {
                    const run = await bridge.core.getRun(id);
                    if (!run) throw new Error('Прогон не найден');
                    setHistoryOverlay((current) => (current === historyOverlay ? { run, trigger } : current));
                  }
                } catch (e) {
                  setHistoryOverlay((current) => (current === historyOverlay ? { error: cleanErr(e) } : current));
                }
              },
            },
          ]}
        />
      )}
      {historyOverlay && 'folderMenu' in historyOverlay && (
        <FileMenu
          key={historyOverlay.menuKey}
          at={historyOverlay.folderMenu.at}
          title={`Папка «${historyOverlay.folderMenu.folder.name}»`}
          className="history-menu"
          returnFocus={historyOverlay.folderMenu.trigger}
          onClose={() => setHistoryOverlay((current) => (current === historyOverlay ? null : current))}
          items={[
            {
              id: 'rename',
              label: 'Переименовать',
              icon: <Pencil size={15} />,
              run: () => setRenaming(historyOverlay.folderMenu.folder.id),
            },
            {
              id: 'delete-folder',
              label: 'Удалить папку',
              danger: true,
              icon: <Trash2 size={15} />,
              confirm: 'Удалить папку? Чаты и задачи останутся',
              run: () => updateOrg((o) => removeFolder(o, historyOverlay.folderMenu.folder.id)),
            },
          ]}
        />
      )}
      {historyOverlay && 'run' in historyOverlay && (
        <DeleteRunPrompt
          run={historyOverlay.run}
          modal
          onClose={() => {
            setHistoryOverlay((current) => (current === historyOverlay ? null : current));
            historyOverlay.trigger.focus();
          }}
        />
      )}

      <div className="side-bottom">
        {noProjects && (
          <button className="side-link side-start" onClick={() => go({ name: 'start' })}>
            <Rocket size={16} /> Как начать?
          </button>
        )}
        {/* Есть обновление — своей строкой над настройками; нет — строки нет. Точки тут нет: кнопка обновления и так видна. */}
        {(updatePending(update) || update.kind === 'failed') && (
          <div className={`side-whatsnew side-update ${update.kind === 'failed' ? 'is-err' : ''}`}>
            <span className="side-update-text">
              {update.kind === 'failed' ? 'Обновление не удалось' : 'version' in update ? `Версия ${update.version}` : 'Новая версия'}
            </span>
            <UpdateButton s={update} compact />
          </div>
        )}
        <div className="side-settings">
          <button
            className={`side-link ${v.name === 'settings' ? 'is-on' : ''}`}
            title={withShortcut('Настройки', 'settings', mac)}
            onClick={() => go({ name: 'settings' })}
          >
            <Settings size={16} /> Настройки
          </button>
          <button className="side-bug" aria-label="Горячие клавиши" onClick={() => triggerShortcut('help')}>
            <Keyboard size={16} />
            <span className="side-tip" role="tooltip">
              <strong>Горячие клавиши</strong>
              <span>
                {shortcutLabel('palette', mac)} — команды и поиск, {shortcutLabel('help', mac)} — все клавиши
              </span>
            </span>
          </button>
          {/* «Что нового» и «Сообщить о проблеме» — значками справа от настроек. */}
          <button className="side-bug" aria-label="Что нового" onClick={openWhatsNew}>
            <Gift size={16} />
            <span className="side-tip" role="tooltip">
              <strong>Что нового</strong>
              <span>Изменения в версиях и обновление приложения</span>
            </span>
          </button>
          <button
            className="side-bug"
            aria-label="Сообщить о проблеме"
            onClick={() =>
              void bridge.reportBug(
                shownTools(state.settings?.enabledAgents).map((t) => ({ name: t, version: state.tools?.[t]?.version ?? undefined })),
              )
            }
          >
            <Bug size={16} />
            <span className="side-tip" role="tooltip">
              <strong>Сообщить о проблеме</strong>
              <span>Откроется issue на GitHub — версия и окружение уже подставлены</span>
            </span>
          </button>
        </div>
        <LimitBars />
      </div>
    </aside>
  );
}

/** Заголовок папки: свернуть или развернуть, число записей, меню (⋯, правая кнопка, Shift+F10); имя меняется прямо здесь. */
function FolderHead({
  folder,
  count,
  renaming,
  onToggle,
  onRename,
  onMenu,
}: {
  folder: HistoryFolder;
  count: number;
  renaming: boolean;
  onToggle: () => void;
  /** null — передумали. */
  onRename: (name: string | null) => void;
  onMenu: (m: FolderMenu) => void;
}) {
  const done = useRef(false);
  useEffect(() => {
    done.current = false;
  }, [renaming]);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onRename(name);
  };
  const toggle = useRef<HTMLButtonElement>(null);
  const menuAt = (el: HTMLButtonElement, at?: { x: number; y: number }) => {
    const r = el.getBoundingClientRect();
    onMenu({ folder, trigger: toggle.current ?? el, at: at ?? { x: r.left, y: r.bottom } });
  };
  return (
    <div className="side-group-head side-folder-head">
      {renaming ? (
        <input
          className="side-folder-input"
          aria-label="Название папки"
          defaultValue={folder.name}
          maxLength={60}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') finish(e.currentTarget.value);
            else if (e.key === 'Escape') {
              e.stopPropagation();
              finish(null);
            }
          }}
          onBlur={(e) => finish(e.currentTarget.value)}
        />
      ) : (
        <button
          ref={toggle}
          type="button"
          className="side-folder-toggle"
          aria-expanded={!folder.collapsed}
          title={folder.collapsed ? 'Развернуть папку' : 'Свернуть папку'}
          onClick={onToggle}
          onContextMenu={(e) => {
            e.preventDefault();
            menuAt(e.currentTarget, { x: e.clientX, y: e.clientY });
          }}
          onKeyDown={(e) => {
            if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
            e.preventDefault();
            menuAt(e.currentTarget);
          }}
        >
          <ChevronRight size={12} className={`side-folder-chev ${folder.collapsed ? '' : 'is-open'}`} aria-hidden />
          <Folder size={13} aria-hidden />
          <span className="side-folder-name">{folder.name}</span>
          <span className="side-folder-count">{count}</span>
        </button>
      )}
      {!renaming && (
        <button
          type="button"
          className="side-group-tool side-folder-more"
          aria-label={`Действия с папкой «${folder.name}»`}
          onClick={(e) => menuAt(e.currentTarget)}
        >
          <MoreHorizontal size={14} />
        </button>
      )}
    </div>
  );
}

/**
 * Заголовок обычной группы: шеврон сворачивает. По дате — весь заголовок кнопка; по проектам название открывает
 * «Что делаем?» в этом проекте, а сворачивает шеврон. Свёрнутая показывает, сколько в ней записей.
 */
function PlainHead({
  group: g,
  byProject,
  onToggle,
  onOpenProject,
  children,
}: {
  group: Section;
  byProject: boolean;
  onToggle: () => void;
  onOpenProject: (path: string) => void;
  children?: ReactNode;
}) {
  const open = !g.collapsed;
  const count = g.collapsed && <span className="side-folder-count">{g.count}</span>;
  const chev = <ChevronRight size={11} className={`side-folder-chev ${open ? 'is-open' : ''}`} aria-hidden />;
  const label = `${open ? 'Свернуть' : 'Развернуть'} «${g.title}»`;
  const projectPath = byProject ? g.path : undefined;
  return (
    <div className="side-group-head side-plain-head">
      {projectPath ? (
        <span className="side-plain-main">
          <button type="button" className="side-plain-chev" aria-expanded={open} aria-label={label} title={label} onClick={onToggle}>
            {chev}
          </button>
          <button
            type="button"
            className="side-plain-title"
            title={`${shortPath(projectPath)}\nЧто делаем в этом проекте`}
            onClick={() => onOpenProject(projectPath)}
          >
            <span className="side-group-title">{g.title}</span>
            {count}
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="side-plain-main side-plain-toggle"
          aria-expanded={open}
          aria-label={label}
          title={label}
          onClick={onToggle}
        >
          {chev}
          <span className="side-group-title">{g.title}</span>
          {count}
        </button>
      )}
      {children}
    </div>
  );
}

/** Прогон задачи: иконка flow, цвет — статус. */
/** sub — подпись под названием вместо проекта: в группах по проектам там дата. */
const RunRow = memo(function RunRow({ r, on, sub, openMenu }: { r: RunSummary; on: boolean; sub?: string; openMenu: OpenHistoryMenu }) {
  const { go } = useActions();
  return (
    <button
      className={`side-run st-${r.status} ${on ? 'is-on' : ''}`}
      disabled={r.missing}
      title={
        r.missing ? `run.json не найден: ${r.runJsonPath}` : `Задача · ${r.title}\n${shortPath(r.projectPath)} · ${STATUS_WORD[r.status]}`
      }
      onClick={() => go({ name: 'run', runId: r.id })}
      {...(!r.missing && historyMenuHandlers({ kind: 'run', id: r.id, title: r.title }, openMenu))}
    >
      <span className="side-kind is-run" aria-label={`Задача · ${STATUS_WORD[r.status]}`}>
        <Workflow size={13} />
        <span className="side-dot" />
      </span>
      <span className="side-run-text">
        <span className="side-run-title">{r.title}</span>
        <span className="side-run-sub">
          <span className="side-run-project">{r.missing ? 'run.json не найден' : (sub ?? projectName(r.projectPath))}</span>
          {!r.missing && <span className="side-run-mode">{MODES.find((m) => m.id === (r.mode ?? 'task'))?.title}</span>}
        </span>
      </span>
    </button>
  );
});

const ChatRow = memo(function ChatRow({ c, on, sub, openMenu }: { c: ChatSummary; on: boolean; sub?: string; openMenu: OpenHistoryMenu }) {
  const { go } = useActions();
  // Сессия дизайна — тоже чат, но с макетом: свой значок, подпись и экран.
  const kind = c.design ? 'Дизайн' : c.canvas ? 'Доска' : 'Чат';
  const file = c.design?.file ?? c.canvas?.file;
  return (
    <button
      className={`side-run side-chat-row ${c.design ? 'is-design' : ''} ${c.canvas ? 'is-canvas' : ''} ${c.busy ? 'st-running' : c.last === 'error' ? 'st-stopped' : c.last === 'ok' ? 'st-finished' : 'st-new'} ${on ? 'is-on' : ''}`}
      title={`${kind} · ${c.title}\n${file ? shortPath(file) : c.projectPath ? shortPath(c.projectPath) : 'без проекта'}`}
      onClick={() => go({ name: c.design ? 'design' : c.canvas ? 'canvas' : 'chat', chatId: c.id })}
      {...historyMenuHandlers({ kind: 'chat', id: c.id, title: c.title, design: Boolean(c.design), canvas: Boolean(c.canvas) }, openMenu)}
    >
      <span
        className="side-kind is-chat"
        aria-label={`${kind} · ${c.busy ? 'агент отвечает' : c.last === 'error' ? 'ошибка' : c.last === 'ok' ? 'ответ готов' : 'новый'}`}
      >
        {c.design ? <PenTool size={13} /> : c.canvas ? <LayoutDashboard size={13} /> : <MessageSquare size={13} />}
        {c.last || c.busy ? <span className="side-dot" /> : null}
      </span>
      <span className="side-run-text">
        <ChatTitleText className="side-run-title" title={c.title} titling={c.titling} />
        <span className="side-run-sub">
          <span className="side-run-project">{sub ?? (c.projectPath ? projectName(c.projectPath) : 'без проекта')}</span>
          <span className="side-run-mode">{kind}</span>
        </span>
      </span>
    </button>
  );
});

/** Знак PurpleSchool (purpleschool.ru): две встречные скобки. */
export function Mark({ size = 30 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size} viewBox="-2 12.5 40 36" aria-hidden>
      <path
        d="M17.4634 38.706C17.3794 38.706 17.2674 38.678 17.1274 38.622C17.0154 38.566 16.8894 38.51 16.7494 38.454L1.62937 28.164C1.23737 27.884 0.929367 27.618 0.705367 27.366C0.509367 27.086 0.411367 26.736 0.411367 26.316V25.014C0.411367 24.594 0.509367 24.258 0.705367 24.006C0.929367 23.754 1.23737 23.488 1.62937 23.208L16.7494 12.918C16.8894 12.834 17.0154 12.764 17.1274 12.708C17.2674 12.652 17.3794 12.624 17.4634 12.624C17.7154 12.624 17.9254 12.708 18.0934 12.876C18.2614 13.044 18.3454 13.254 18.3454 13.506V18C18.3454 18.448 18.2194 18.798 17.9674 19.05C17.7154 19.274 17.4494 19.484 17.1694 19.68L8.01337 25.686L17.1694 31.734C17.4494 31.902 17.7154 32.098 17.9674 32.322C18.2194 32.546 18.3454 32.882 18.3454 33.33V37.866C18.3454 38.118 18.2614 38.328 18.0934 38.496C17.9254 38.636 17.7154 38.706 17.4634 38.706Z"
        fill="#E47AD5"
      />
      <path
        d="M18.5366 22.294C18.6206 22.294 18.7326 22.322 18.8726 22.378C18.9846 22.434 19.1106 22.49 19.2506 22.546L34.3706 32.836C34.7626 33.116 35.0706 33.382 35.2946 33.634C35.4906 33.914 35.5886 34.264 35.5886 34.684L35.5886 35.986C35.5886 36.406 35.4906 36.742 35.2946 36.994C35.0706 37.246 34.7626 37.512 34.3706 37.792L19.2506 48.082C19.1106 48.166 18.9846 48.236 18.8726 48.292C18.7326 48.348 18.6206 48.376 18.5366 48.376C18.2846 48.376 18.0746 48.292 17.9066 48.124C17.7386 47.956 17.6546 47.746 17.6546 47.494L17.6546 43C17.6546 42.552 17.7806 42.202 18.0326 41.95C18.2846 41.726 18.5506 41.516 18.8306 41.32L27.9866 35.314L18.8306 29.266C18.5506 29.098 18.2846 28.902 18.0326 28.678C17.7806 28.454 17.6546 28.118 17.6546 27.67L17.6546 23.134C17.6546 22.882 17.7386 22.672 17.9066 22.504C18.0746 22.364 18.2846 22.294 18.5366 22.294Z"
        fill="#6C38CC"
      />
    </svg>
  );
}

/** Сочетание клавиш справа в пункте меню «Создать». */
function MenuKbd({ id }: { id: ShortcutId }) {
  return <kbd className="side-menu-kbd">{shortcutLabel(id, bridge.platform === 'darwin')}</kbd>;
}
