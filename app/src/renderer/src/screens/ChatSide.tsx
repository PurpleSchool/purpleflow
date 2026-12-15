import { createPortal } from 'react-dom';
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { ChatDesignPane } from './ChatDesign';
import {
  Activity,
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CircleAlert,
  Columns2,
  CircleCheck,
  Copy,
  ExternalLink,
  FileCode2,
  FolderTree,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Globe,
  ListMinus,
  ListPlus,
  MoreHorizontal,
  MinusCircle,
  PenTool,
  Play,
  PlusCircle,
  RefreshCw,
  Rows2,
  Sparkles,
  SquareTerminal,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { TerminalPane } from '../components/TerminalPane';
import { GitView } from '../components/GitView';
import { ChatFiles } from './ChatFiles';
import { ChatRunPane } from './ChatRunPane';
import { chatSession } from '../lib/chatSession';
import type { PickEdit } from '../components/PickEdits';
import { ChatSessionPane, ContextRing } from './ChatSessionPane';
import type { ChatFile, ChatGitStatus, ChatPrDraft, DiffFile, ProjectConfig } from '@purpleflow/core';
import { BrowserPane, usePreview } from '../components/BrowserPane';
import { ChatWebPane, useChatBrowserAvailable } from '../components/ChatWebPane';
import { DiffReview } from '../components/diff/DiffReview';
import { FileMenu, type FileMenuItem } from '../components/diff/FileMenu';
import { Button, Empty } from '../components/ui';
import { bridge, cleanErr } from '../lib/api';
import { when } from '../lib/format';
import { paneLabel, type PaneId } from '../lib/shortcuts';
import { onPane } from '../lib/shortcutBus';
import { dropLayout, dropSide, onPaneDrop, startPaneDrag, usePaneDrag, wasDragged, type DropSide } from '../lib/paneDrag';

export type ChatPane = PaneId;

/** Счётчик «Изменений» обновляется после хода агента и при смене ветки. */
export function useChatChanged(chat: ChatFile | null, busy: boolean, branchVersion: number): string[] | null {
  const [files, setFiles] = useState<string[] | null>(null);
  const id = chat?.id;
  const project = chat?.projectPath;
  const done = busy ? 'busy' : chat?.updatedAt;
  useEffect(() => {
    if (!id || !project) return setFiles(null);
    let alive = true;
    bridge.core
      .getChatChangedFiles(id)
      .then((f) => alive && setFiles(f))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [id, project, done, branchVersion]);
  return files;
}

const WIDTH_KEY = 'purpleflow.chatSideW';
const MIN_W = 380;

/** Ширина правой панели чата: тянется за ручку слева, запоминается для всех чатов. */
export function useSideWidth() {
  const [width, setWidth] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(WIDTH_KEY));
      return v >= MIN_W ? v : 640;
    } catch {
      return 640;
    }
  });
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = width;
    let w = w0;
    // Чату слева оставляем не меньше 360 px.
    const max = Math.max(MIN_W, (e.currentTarget.closest('.chat-body')?.clientWidth ?? window.innerWidth) - 360);
    const move = (ev: PointerEvent) => {
      w = Math.min(max, Math.max(MIN_W, w0 - (ev.clientX - x0)));
      setWidth(w);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('is-col-resizing', 'is-side-resizing');
      try {
        localStorage.setItem(WIDTH_KEY, String(Math.round(w)));
      } catch {
        /* без памяти о ширине */
      }
    };
    document.body.classList.add('is-col-resizing', 'is-side-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  /** Панели нужна ширина не меньше min (две половины рядом): расширить, но чату слева оставить 360 px. */
  const ensure = (min: number) => {
    const room = (document.querySelector('.chat-body')?.clientWidth ?? window.innerWidth) - 360 - 56;
    const w = Math.max(width, Math.min(min, room));
    if (w === width) return;
    setWidth(w);
    try {
      localStorage.setItem(WIDTH_KEY, String(Math.round(w)));
    } catch {
      /* без памяти о ширине */
    }
  };
  const reset = () => {
    setWidth(640);
    try {
      localStorage.removeItem(WIDTH_KEY);
    } catch {
      /* без памяти о ширине */
    }
  };
  return { width, startResize, reset, ensure };
}

/**
 * Правая панель чата — карточка со вкладками «Сессия», «Код» и «Браузер», как у прогона.
 * Обе вкладки остаются смонтированными — страница в браузере не перезагружается.
 */
export function ChatSide({
  chat,
  busy,
  branchVersion,
  onBranchChange,
  pane,
  onPane,
  width,
  onResize,
  onResetWidth,
  model,
  onSendEdits,
  onRef,
  onMention,
  reveal,
  onRevealed,
  closing = false,
  second = null,
  split = { dir: 'row', ratio: 0.5 },
  onSplit,
  onSecond,
  onFocusCell,
  onWiden,
}: {
  /** Вторая половина панели: свой инструмент рядом с первым (браузер и макет, браузер и терминал…). */
  second?: ChatPane | null;
  /** Как поделена панель: row — столбцами, col — строками; ratio — доля первой половины. */
  split?: SideSplit;
  onSplit?: (s: SideSplit) => void;
  /** Поставить инструмент во вторую половину; null — убрать её. */
  onSecond?: (p: ChatPane | null) => void;
  /** Человек работает в этой половине: значок в полосе заменит инструмент именно в ней. */
  onFocusCell?: (cell: 'a' | 'b') => void;
  /** Панель столбцами — узкой ей тесно: попросить ширину не меньше этой. */
  onWiden?: (min: number) => void;
  chat: ChatFile;
  /** Открыть файл во вкладке «Файлы» (ссылка из карточки агента); onRevealed — открыли. */
  reveal?: { path: string; line?: number; n: number } | null;
  onRevealed?: () => void;
  /** Панель закрывается: доигрывает анимацию, потом её место займёт полоса. */
  closing?: boolean;
  /** Файл или папка из вкладки «Файлы» — «@путь» в поле ввода. */
  onMention: (path: string) => void;
  /** Выбранная модель: своя у чата или по умолчанию. */
  model: string;
  /** Набор правок со страницы во вкладке «Браузер» — агенту одним сообщением; true — ушёл. */
  onSendEdits: (edits: PickEdit[]) => Promise<boolean>;
  /** Блок, выделенный во вкладке «Макет», — указателем «⌖…» в поле ввода чата. */
  onRef: (ref: { label: string; full: string }) => void;
  busy: boolean;
  branchVersion: number;
  onBranchChange: () => void;
  pane: ChatPane;
  onPane: (p: ChatPane | null) => void;
  width: number;
  onResize: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onResetWidth: () => void;
}) {
  const sharedBrowser = useChatBrowserAvailable();
  // Чат без проекта: агент работает во временной папке чата — её и показывает «Файлы».
  const [workDir, setWorkDir] = useState<string | null>(null);
  useEffect(() => {
    if (chat.projectPath) return;
    let alive = true;
    void bridge.core
      .chatWorkDir(chat.id)
      .then((d) => alive && setWorkDir(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [chat.id, chat.projectPath]);
  const [cfg, setCfg] = useState<ProjectConfig | null>(null);
  const preview = usePreview(chat.id);
  useEffect(() => {
    if (chat.projectPath)
      bridge.core
        .getProjectConfig(chat.projectPath)
        .then(setCfg)
        .catch(() => {});
  }, [chat.projectPath]);
  const canRun = Boolean(cfg?.runCommand && cfg.appUrl);
  const box = useRef<HTMLElement>(null);
  const two = second && second !== pane ? second : null;
  /** В какой половине инструмент: a — первая, b — вторая, null — не открыт (смонтированный — скрыт). */
  const cellOf = (p: ChatPane): 'a' | 'b' | null => (p === pane ? 'a' : p === two ? 'b' : null);
  const place = (p: ChatPane) => {
    const c = cellOf(p);
    return {
      hidden: !c,
      'data-cell': c ?? undefined,
      style: c ? { gridArea: c } : undefined,
      onPointerDownCapture: c ? () => onFocusCell?.(c) : undefined,
    };
  };
  /** Перейти к инструменту из другого (Git из «Изменений», браузер из «Запуска»): уже открыт рядом — не трогаем. */
  const show = (p: ChatPane) => {
    if (!cellOf(p)) onPane(p);
  };
  const [menu, setMenu] = useState<{ cell: 'a' | 'b' | 'new'; at: { x: number; y: number }; from: HTMLElement } | null>(null);
  const mac = bridge.platform === 'darwin';
  const choices = paneChoices(chat);
  /** Поставить инструмент: в свою половину (смена) или рядом (новая половина). */
  const choose = (cell: 'a' | 'b' | 'new', p: ChatPane) => {
    if (cell === 'a') {
      if (p === two) onSecond?.(pane);
      onPane(p);
    } else if (cell === 'b') {
      if (p === pane) onPane(two!);
      onSecond?.(p);
    } else {
      onSecond?.(p);
      if (split.dir === 'row') onWiden?.(SPLIT_MIN_W);
    }
  };
  // ——— Перетаскивание: заголовок половины или значок полосы — на середину половины или к её краю ———
  const drag = usePaneDrag();
  /** Прямоугольник половины на экране: её заголовок и инструмент. */
  const cellRect = (cell: 'a' | 'b'): DOMRect | null => {
    const parts = [...(box.current?.querySelectorAll<HTMLElement>(`[data-cell="${cell}"]:not([hidden])`) ?? [])].map((el) =>
      el.getBoundingClientRect(),
    );
    if (!parts.length) return null;
    const l = Math.min(...parts.map((r) => r.left));
    const t = Math.min(...parts.map((r) => r.top));
    return new DOMRect(l, t, Math.max(...parts.map((r) => r.right)) - l, Math.max(...parts.map((r) => r.bottom)) - t);
  };
  const target = (x: number, y: number): { cell: 'a' | 'b'; side: DropSide; rect: DOMRect } | null => {
    for (const cell of two ? (['a', 'b'] as const) : (['a'] as const)) {
      const rect = cellRect(cell);
      if (rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return { cell, side: dropSide(rect, x, y), rect };
    }
    return null;
  };
  const latest = useRef({ target, pane, two, split, onPane, onSecond, onSplit, onWiden });
  latest.current = { target, pane, two, split, onPane, onSecond, onSplit, onWiden };
  useEffect(
    () =>
      onPaneDrop((d) => {
        const { target, pane, two, split, onPane, onSecond, onSplit, onWiden } = latest.current;
        const at = target(d.x, d.y);
        if (!at) return;
        const next = dropLayout({ first: pane, second: two }, d.pane, at.cell, at.side);
        if (!next) return;
        onPane(next.first);
        onSecond?.(next.second);
        const dir = next.dir ?? split.dir;
        if (next.dir && next.dir !== split.dir) onSplit?.({ ...split, dir });
        if (next.second && dir === 'row') onWiden?.(SPLIT_MIN_W);
      }),
    [],
  );
  const over = drag ? target(drag.x, drag.y) : null;
  /** Подсветка места: вся половина (середина) или её половина у края — туда встанет инструмент. */
  const hint = (() => {
    if (!over || !drag) return null;
    const r = over.rect;
    const next = dropLayout({ first: pane, second: two }, drag.pane, over.cell, over.side);
    if (!next) return null;
    const box = { left: r.left, top: r.top, width: r.width, height: r.height };
    if (over.side === 'left' || over.side === 'right') box.width = r.width / 2;
    if (over.side === 'right') box.left = r.left + r.width / 2;
    if (over.side === 'top' || over.side === 'bottom') box.height = r.height / 2;
    if (over.side === 'bottom') box.top = r.top + r.height / 2;
    return box;
  })();
  const closeCell = (cell: 'a' | 'b') => {
    if (cell === 'a' && two) onPane(two);
    onSecond?.(null);
  };
  // Разделитель между половинами: доля первой — от 20 до 80 %.
  const startSplit = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = box.current;
    if (!el) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    let ratio = split.ratio;
    const move = (ev: PointerEvent) => {
      const v = split.dir === 'row' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height;
      ratio = Math.min(0.8, Math.max(0.2, v));
      onSplit?.({ ...split, ratio });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('is-col-resizing', 'is-side-resizing');
    };
    document.body.classList.add('is-col-resizing', 'is-side-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const r = split.ratio;
  const grid = !two
    ? { gridTemplateAreas: '"ah" "a"', gridTemplateRows: 'auto minmax(0, 1fr)', gridTemplateColumns: 'minmax(0, 1fr)' }
    : split.dir === 'row'
      ? {
          gridTemplateAreas: '"ah g bh" "a g b"',
          gridTemplateColumns: `minmax(0, ${r}fr) 12px minmax(0, ${1 - r}fr)`,
          gridTemplateRows: 'auto minmax(0, 1fr)',
        }
      : {
          gridTemplateAreas: '"ah" "a" "g" "bh" "b"',
          gridTemplateRows: `auto minmax(0, ${r}fr) 12px auto minmax(0, ${1 - r}fr)`,
          gridTemplateColumns: 'minmax(0, 1fr)',
        };
  const head = (cell: 'a' | 'b', p: ChatPane) => (
    <header
      key={cell}
      className="chat-side-head"
      data-cell={cell}
      style={{ gridArea: `${cell}h` }}
      onPointerDownCapture={() => onFocusCell?.(cell)}
      // Заголовок — ручка: тащите в другую половину или к краю. Кнопки справа — просто кнопки.
      onPointerDown={(e) => {
        if (!(e.target as HTMLElement).closest('.chat-side-head-btn')) startPaneDrag(e, p, cell);
      }}
    >
      <button
        type="button"
        className="chat-side-pick"
        aria-label="Сменить инструмент"
        title="Сменить инструмент в этой половине"
        aria-haspopup="menu"
        aria-expanded={menu?.cell === cell}
        onClick={(e) => {
          if (wasDragged()) return;
          const b = e.currentTarget.getBoundingClientRect();
          setMenu({ cell, at: { x: b.left, y: b.bottom + 4 }, from: e.currentTarget });
        }}
      >
        {PANE_TITLE[p].icon}
        <h2>{paneTitle(p, chat)}</h2>
        <ChevronDown size={14} className="chat-side-pick-caret" />
      </button>
      <span className="chat-side-head-gap" />
      {!two && (
        <button
          type="button"
          className="chat-side-head-btn"
          aria-label="Открыть рядом"
          title="Открыть рядом второй инструмент (⌥ + значок в полосе)"
          aria-haspopup="menu"
          onClick={(e) => {
            const b = e.currentTarget.getBoundingClientRect();
            setMenu({ cell: 'new', at: { x: b.right - 240, y: b.bottom + 4 }, from: e.currentTarget });
          }}
        >
          <Columns2 size={15} />
        </button>
      )}
      {two && cell === 'a' && (
        <button
          type="button"
          className="chat-side-head-btn"
          aria-label={split.dir === 'row' ? 'Расположить строками' : 'Расположить столбцами'}
          title={split.dir === 'row' ? 'Расположить строками' : 'Расположить столбцами'}
          onClick={() => {
            const dir = split.dir === 'row' ? 'col' : 'row';
            onSplit?.({ ...split, dir });
            if (dir === 'row') onWiden?.(SPLIT_MIN_W);
          }}
        >
          {split.dir === 'row' ? <Rows2 size={15} /> : <Columns2 size={15} />}
        </button>
      )}
      {two && (
        <button
          type="button"
          className="chat-side-head-btn"
          aria-label="Закрыть половину"
          title="Закрыть эту половину"
          onClick={() => closeCell(cell)}
        >
          <X size={15} />
        </button>
      )}
    </header>
  );

  return (
    <section
      ref={box}
      className={`run-main chat-side ${closing ? 'is-closing' : ''} ${two ? `is-split is-${split.dir}` : ''}`}
      style={{ width, ...grid }}
      aria-label="Код и браузер"
    >
      <div
        className="side-resize"
        onPointerDown={onResize}
        onDoubleClick={onResetWidth}
        title="Потяните, чтобы изменить ширину; двойной клик — по умолчанию"
      />
      {/* Заголовок каждой половины: название (по нажатию — сменить инструмент), «Открыть рядом», закрыть. */}
      {head('a', pane)}
      {two && head('b', two)}
      {two && (
        <div
          className="chat-side-split"
          style={{ gridArea: 'g' }}
          role="separator"
          aria-orientation={split.dir === 'row' ? 'vertical' : 'horizontal'}
          aria-label="Граница между половинами"
          onPointerDown={startSplit}
          onDoubleClick={() => onSplit?.({ ...split, ratio: 0.5 })}
          title="Потяните, чтобы поменять доли; двойной клик — поровну"
        />
      )}
      {hint &&
        createPortal(
          <div className="pane-drop" style={hint} aria-hidden>
            <span>{PANE_TITLE[drag!.pane].icon}</span>
          </div>,
          document.body,
        )}
      {menu && (
        <FileMenu
          at={menu.at}
          title={menu.cell === 'new' ? 'Открыть рядом' : 'Инструмент'}
          returnFocus={menu.from}
          onClose={() => setMenu(null)}
          items={choices
            .filter((c) => c.id !== pane && c.id !== two)
            .map((c) => ({
              id: c.id,
              label: c.label,
              icon: PANE_TITLE[c.id].icon,
              hint: paneLabel(c.id, mac),
              run: () => choose(menu.cell, c.id),
            }))}
        />
      )}
      <div className="chat-side-body" {...place('session')}>
        {cellOf('session') && <ChatSessionPane chat={chat} model={model} busy={busy} />}
      </div>
      <div className="chat-side-body" {...place('files')}>
        {/* Без проекта — рабочая папка чата: видно, какие файлы агент создал или поменял. */}
        {cellOf('files') && (chat.projectPath ?? workDir) && (
          <ChatFiles
            projectPath={(chat.projectPath ?? workDir)!}
            refresh={busy ? 'busy' : chat.updatedAt}
            onMention={onMention}
            reveal={reveal}
            onRevealed={onRevealed}
          />
        )}
      </div>
      <div className="chat-side-body" {...place('code')}>
        {/* При смене ветки заново читаем дифф и индекс, сбрасываем режим дополнения прошлого коммита. */}
        {chat.projectPath && <ChatCode key={branchVersion} chat={chat} busy={busy} onGit={() => show('git')} />}
      </div>
      <div className="chat-side-body" {...place('git')}>
        {chat.projectPath && cellOf('git') && (
          <div className="chat-code">
            <GitView projectPath={chat.projectPath} refresh={busy ? 'busy' : chat.updatedAt} onBranchChange={onBranchChange} />
          </div>
        )}
      </div>
      <div className="chat-side-body" {...place('run')}>
        {chat.projectPath && cellOf('run') && (
          <ChatRunPane projectPath={chat.projectPath} cfg={cfg} preview={preview} onOpenBrowser={() => show('browser')} />
        )}
      </div>
      <div className="chat-side-body" {...place('design')}>
        {/* Макет для вёрстки: смонтирован, пока открыт, — холст не перечитывает файл при каждом переключении. */}
        {cellOf('design') && <ChatDesignPane chat={chat} onRef={onRef} />}
      </div>
      <div className="chat-side-body" {...place('terminal')}>
        {/* Терминал — в папке проекта, без проекта — в рабочей папке чата. Оболочки живут и при закрытой панели. */}
        {cellOf('terminal') && <TerminalPane chatId={chat.id} cwd={chat.projectPath ?? workDir} />}
      </div>
      <div className="chat-side-body" {...place('browser')}>
        {/* Браузер общий с агентом (его вкладки и вкладки человека); без него (Windows) — встроенный браузер окна. */}
        {sharedBrowser === null ? null : sharedBrowser ? (
          <ChatWebPane chatId={chat.id} preview={preview} canRun={canRun} busy={busy} onSendEdits={onSendEdits} />
        ) : (
          <BrowserPane
            preview={preview}
            canRun={canRun}
            manual
            editsScope={chat.id}
            onSendEdits={onSendEdits}
            intro={
              canRun
                ? 'Приложение поднимется из папки проекта на свободном порту и откроется прямо здесь.'
                : 'Откройте страницу своего локального сервера — проверьте, что поменял агент.'
            }
          />
        )}
      </div>
    </section>
  );
}

/**
 * Свёрнутая панель — узкая полоса справа: сверху заполнение контекста («Сессия»),
 * ниже — иконки доступных вкладок; клик открывает панель сразу на нужной.
 */
/** Заголовки инструментов панели — те же названия, что в подсказках полосы. */
const PANE_TITLE: Record<ChatPane, { label: string; icon: ReactNode }> = {
  session: { label: 'Сессия', icon: <Activity size={16} /> },
  files: { label: 'Файлы проекта', icon: <FolderTree size={16} /> },
  code: { label: 'Изменения', icon: <FileCode2 size={16} /> },
  git: { label: 'Git', icon: <GitBranch size={16} /> },
  run: { label: 'Запуск приложения', icon: <Play size={16} /> },
  browser: { label: 'Браузер', icon: <Globe size={16} /> },
  terminal: { label: 'Терминал', icon: <SquareTerminal size={16} /> },
  design: { label: 'Макет', icon: <PenTool size={16} /> },
};

/** Как поделена панель: row — две половины рядом, col — одна над другой; ratio — доля первой. */
export interface SideSplit {
  dir: 'row' | 'col';
  ratio: number;
}

/** Ширина панели, при которой две половины рядом ещё удобны. */
const SPLIT_MIN_W = 960;

/** Название инструмента в заголовке половины. */
const paneTitle = (p: ChatPane, chat: ChatFile) => (p === 'files' && !chat.projectPath ? 'Файлы чата' : PANE_TITLE[p].label);

/** Инструменты, которые есть в этом чате (как в полосе значков): без проекта — без «Изменений», Git и «Запуска». */
function paneChoices(chat: ChatFile): { id: ChatPane; label: string }[] {
  const ids: ChatPane[] = [
    'session',
    'files',
    ...(chat.projectPath ? (['code', 'git', 'run'] as const) : []),
    'browser',
    'terminal',
    ...(chat.design ? [] : (['design'] as const)),
  ];
  return ids.map((id) => ({ id, label: paneTitle(id, chat) }));
}

/**
 * Полоса значков справа — всегда на месте. Значок открывает инструмент слева от полосы,
 * повторное нажатие на выбранный — закрывает.
 */
export function ChatSideRail({
  chat,
  changed,
  active,
  second = null,
  onOpen,
  onToggle,
}: {
  chat: ChatFile;
  changed: string[] | null;
  active: ChatPane | null;
  /** Инструмент во второй половине панели — его значок тоже выбран. */
  second?: ChatPane | null;
  onOpen: (p: ChatPane | null) => void;
  /** Значок нажат: открыть или закрыть инструмент; beside — ⌥-клик, открыть рядом. Без него — onOpen. */
  onToggle?: (p: ChatPane, beside: boolean) => void;
}) {
  const isOn = (p: ChatPane) => active === p || second === p;
  const toggle = (p: ChatPane, beside = false) => (onToggle ? onToggle(p, beside) : onOpen(active === p ? null : p));
  const ctx = chatSession(chat).context;
  const preview = usePreview(chat.id);
  // Свои подсказки: системные title в окне Electron появляются не всегда.
  // Полоса обрезает переполнение, поэтому подсказка — fixed, слева от кнопки.
  const [tip, setTip] = useState<{ label: string; top: number; right: number } | null>(null);
  const showTip = (label: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setTip({ label, top: r.top + r.height / 2, right: window.innerWidth - r.left + 8 });
  };
  const live =
    preview.state.status === 'ready' ? (
      <span className="tab-dot is-ok" />
    ) : preview.state.status === 'starting' ? (
      <span className="tab-live" />
    ) : preview.state.status === 'failed' ? (
      <span className="tab-dot is-error" />
    ) : null;
  const items: { id: ChatPane; label: string; icon: ReactNode; extra?: ReactNode }[] = [
    // «Файлы» есть и без проекта — рабочая папка чата.
    { id: 'files', label: chat.projectPath ? 'Файлы проекта' : 'Файлы чата', icon: <FolderTree size={16} /> },
    ...(chat.projectPath
      ? [
          {
            id: 'code' as const,
            label: changed?.length ? `Изменения: ${changed.length}` : 'Изменения',
            icon: <FileCode2 size={16} />,
            extra: changed?.length ? <span className="chat-rail-count">{changed.length}</span> : null,
          },
          { id: 'git' as const, label: 'Git', icon: <GitBranch size={16} /> },
          { id: 'run' as const, label: 'Запуск приложения', icon: <Play size={16} />, extra: live },
        ]
      : []),
    {
      id: 'browser',
      label: 'Браузер',
      icon: <Globe size={16} />,
      extra: preview.state.status === 'ready' ? <span className="tab-dot is-ok" /> : null,
    },
    { id: 'terminal', label: 'Терминал', icon: <SquareTerminal size={16} /> },
    // Макет для вёрстки: выделил блок — указатель на него в поле ввода. В сессии «Дизайн» холст и так рядом.
    ...(chat.design
      ? []
      : [
          {
            id: 'design' as const,
            label: chat.mockups?.length ? `Макет: ${chat.mockups.length}` : 'Макет',
            icon: <PenTool size={16} />,
            extra: chat.mockups?.length ? <span className="chat-rail-count">{chat.mockups.length}</span> : null,
          },
        ]),
  ];
  const mac = bridge.platform === 'darwin';
  const withKey = (label: string, p: ChatPane) => `${label} (${paneLabel(p, mac)})`;
  const sessionTip = withKey(
    ctx ? `Сессия · контекст ${ctx.pct != null ? `${ctx.pct}% окна` : `${Math.round(ctx.used / 1000)} тыс. токенов`}` : 'Сессия',
    'session',
  );
  // ⌘1…⌘8: та же кнопка, что мышью, — открыть вкладку, повторно — закрыть. Вкладки, которой в этом чате нет, клавиша не трогает.
  const here = new Set<ChatPane>(['session', ...items.map((it) => it.id)]);
  const latest = useRef({ here, toggle });
  latest.current = { here, toggle };
  useEffect(
    () =>
      onPane((p) => {
        const { here, toggle } = latest.current;
        if (!here.has(p)) return;
        setTip(null);
        toggle(p);
      }),
    [],
  );
  return (
    <aside className="run-main chat-side is-collapsed" aria-label="Панель чата">
      <button
        className={`chat-rail-session ${isOn('session') ? 'is-on' : ''}`}
        aria-pressed={isOn('session')}
        onPointerDown={(e) => startPaneDrag(e, 'session', 'rail')}
        onClick={(e) => {
          setTip(null);
          if (!wasDragged()) toggle('session', e.altKey);
        }}
        onMouseEnter={(e) => showTip(sessionTip, e.currentTarget)}
        onMouseLeave={() => setTip(null)}
        onFocus={(e) => showTip(sessionTip, e.currentTarget)}
        onBlur={() => setTip(null)}
        aria-label="Сессия"
      >
        <ContextRing pct={ctx?.pct} />
        {ctx?.pct != null && <span className="chat-rail-pct">{ctx.pct}%</span>}
      </button>
      <nav className="chat-rail-tabs" aria-label="Вкладки панели">
        {items.map((it) => (
          <button
            key={it.id}
            className={`chat-rail-tab ${isOn(it.id) ? 'is-on' : ''}`}
            aria-label={it.label}
            aria-pressed={isOn(it.id)}
            onMouseEnter={(e) => showTip(withKey(it.label, it.id), e.currentTarget)}
            onMouseLeave={() => setTip(null)}
            onFocus={(e) => showTip(withKey(it.label, it.id), e.currentTarget)}
            onBlur={() => setTip(null)}
            // Значок можно и перетащить в панель — на место в нужной половине.
            onPointerDown={(e) => startPaneDrag(e, it.id, 'rail')}
            onClick={(e) => {
              setTip(null);
              if (!wasDragged()) toggle(it.id, e.altKey);
            }}
          >
            {it.icon}
            {it.extra}
          </button>
        ))}
      </nav>
      {/* В body, а не в полосе: у полосы свой слой, и открытый «Браузер» (слой страниц выше) накрывал подсказку. */}
      {tip &&
        createPortal(
          <span className="chat-rail-tip" role="tooltip" style={{ top: tip.top, right: tip.right }}>
            {tip.label}
          </span>,
          document.body,
        )}
    </aside>
  );
}

const time = (d: Date) => d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** Незакоммиченные изменения проекта: всё, что сделал агент (и вы), относительно последнего коммита. */
/** Черновики сообщений коммита по чатам: переключение вкладок и чатов их не теряет. */
const commitDrafts = new Map<string, string>();

function ChatCode({ chat, busy, onGit }: { chat: ChatFile; busy: boolean; onGit: () => void }) {
  const [diff, setDiff] = useState<DiffFile[] | null>(null);
  const [staged, setStaged] = useState<Set<string>>(new Set());
  const [sync, setSync] = useState<ChatGitStatus | null>(null);
  const [at, setAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState<'commit' | 'commit-push' | 'push' | 'pull' | 'suggest' | 'more' | null>(null);
  const [amend, setAmend] = useState(false);
  const [menu, setMenu] = useState<{ kind: 'more' | 'stash'; at: { x: number; y: number } } | null>(null);
  const [prOpen, setPrOpen] = useState(false);
  const [message, setMessageState] = useState(() => commitDrafts.get(chat.id) ?? '');
  const setMessage = (v: string) => {
    commitDrafts.set(chat.id, v);
    setMessageState(v);
  };
  useEffect(() => setMessageState(commitDrafts.get(chat.id) ?? ''), [chat.id]);
  const load = async (fetch = false) => {
    setLoading(true);
    setError(null);
    try {
      const [d, s, g] = await Promise.all([
        bridge.core.getChatDiff(chat.id),
        bridge.core.getChatStaged(chat.id).catch(() => []),
        bridge.core.getChatGitStatus(chat.id, fetch).catch(() => null),
      ]);
      setDiff(d);
      setStaged(new Set(s));
      setSync(g);
      setAt(new Date());
    } catch (e) {
      setError(cleanErr(e));
    } finally {
      setLoading(false);
    }
  };
  // Ход агента закончился — код мог поменяться. Вкладку открыли (или сменили чат) — показать сразу, даже пока агент
  // отвечает: иначе до конца ответа или «Обновить» был только спиннер. Во время ответа сами не перечитываем.
  const done = busy ? 'busy' : chat.updatedAt;
  const loadedFor = useRef<string | null>(null);
  useEffect(() => {
    if (busy && loadedFor.current === chat.id) return;
    loadedFor.current = chat.id;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id, done]);

  // Правая кнопка по файлу: git с этим файлом. Переименование — оба пути, иначе старый так и остался бы удалённым.
  const git = async (action: 'stage' | 'unstage' | 'discard', f: DiffFile) => {
    setActionError(null);
    try {
      await bridge.core.chatGitAction(chat.id, action, f.from ? [f.path, f.from] : [f.path]);
    } catch (e) {
      setActionError(cleanErr(e));
    }
    await load();
  };
  // Коммит, отправка, получение и подсказка сообщения: одна операция за раз, ошибка — в полосе сверху.
  const act = async (kind: NonNullable<typeof working>, fn: () => Promise<string | void>) => {
    setWorking(kind);
    setActionError(null);
    setNotice(null);
    try {
      const note = await fn();
      if (note) setNotice(note);
    } catch (e) {
      setActionError(cleanErr(e));
    } finally {
      setWorking(null);
    }
    if (kind !== 'suggest') await load();
  };
  const commit = (push: boolean) =>
    act(push ? 'commit-push' : 'commit', async () => {
      const hash = await bridge.core.chatCommit(chat.id, { message, push, amend });
      setMessage('');
      setAmend(false);
      const what = amend ? `Коммит дополнен: ${hash}` : `Коммит ${hash} сделан`;
      return push ? `${what} и отправлен` : what;
    });
  // Дополнить последний: поле пустое — подставляем его сообщение, снятая галочка возвращает пустое.
  const toggleAmend = (on: boolean) => {
    setAmend(on);
    const last = sync?.lastCommit?.message ?? '';
    if (on && !message.trim()) setMessage(last);
    if (!on && message === last) setMessage('');
  };
  const more = (fn: () => Promise<string | void>) => act('more', fn);
  const openMenu = (kind: 'more' | 'stash') => (e: ReactMouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ kind, at: { x: kind === 'more' ? r.right - 260 : r.left, y: r.bottom + 6 } });
  };
  const allPaths = (diff ?? []).flatMap((f) => (f.from ? [f.path, f.from] : [f.path]));
  const stagedPaths = (diff ?? [])
    .filter((f) => staged.has(f.path) || (f.from && staged.has(f.from)))
    .flatMap((f) => (f.from ? [f.path, f.from] : [f.path]));
  const agentHint = busy ? 'Агент отвечает — после ответа' : undefined;
  const moreItems = (): FileMenuItem[] => [
    {
      id: 'stage-all',
      label: 'Добавить всё в индекс',
      hint: agentHint ?? 'git add -A',
      icon: <ListPlus size={15} />,
      disabled: busy || !diff?.length || stagedPaths.length === allPaths.length,
      run: () => more(async () => bridge.core.chatGitAction(chat.id, 'stage', allPaths)),
    },
    {
      id: 'unstage-all',
      label: 'Убрать всё из индекса',
      hint: agentHint ?? 'Правки остаются в файлах',
      icon: <ListMinus size={15} />,
      disabled: busy || !stagedPaths.length,
      run: () => more(async () => bridge.core.chatGitAction(chat.id, 'unstage', stagedPaths)),
    },
    {
      id: 'stash',
      label: 'Отложить изменения',
      hint: agentHint ?? 'git stash — рабочая копия станет чистой, вернуть можно в «Отложено»',
      icon: <Archive size={15} />,
      disabled: busy || !diff?.length,
      run: () =>
        more(async () => {
          await bridge.core.chatGitMore(chat.id, { action: 'stash', message: message.trim() || undefined });
          return 'Изменения отложены';
        }),
    },
    {
      id: 'undo',
      label: 'Отменить последний коммит',
      hint: agentHint ?? sync?.rewrite ?? (sync?.lastCommit ? `«${sync.lastCommit.subject}» — изменения вернутся в индекс` : undefined),
      icon: <Undo2 size={15} />,
      disabled: busy || Boolean(sync?.rewrite) || !sync?.lastCommit,
      run: () =>
        more(async () => {
          const was = await bridge.core.chatGitMore(chat.id, { action: 'undo-commit' });
          if (was && !message.trim()) setMessage(was);
          return 'Коммит отменён — изменения в индексе';
        }),
    },
    sync?.pr
      ? {
          id: 'pr',
          label: `Открыть PR #${sync.pr.number}`,
          hint: sync.pr.url,
          icon: <GitPullRequest size={15} />,
          run: () => void window.open(sync.pr!.url, '_blank'),
        }
      : {
          id: 'pr',
          label: 'Создать PR…',
          hint: agentHint ?? 'Отправить ветку и открыть Pull Request',
          icon: <GitPullRequest size={15} />,
          disabled: busy || !sync?.branch || !sync.remote,
          run: () => setPrOpen(true),
        },
  ];
  const stashItems = (): FileMenuItem[] =>
    (sync?.stashes ?? []).flatMap((s) => [
      {
        id: `pop:${s.hash}`,
        label: `Вернуть «${s.message}»`,
        hint: agentHint ?? when(s.at),
        icon: <ArchiveRestore size={15} />,
        disabled: busy,
        run: () =>
          more(async () => {
            await bridge.core.chatGitMore(chat.id, { action: 'stash-pop', hash: s.hash });
            return 'Отложенное возвращено';
          }),
      },
      {
        id: `drop:${s.hash}`,
        label: 'Удалить',
        confirm: 'Удалить отложенное? Это необратимо',
        danger: true,
        icon: <Trash2 size={15} />,
        run: () => more(async () => bridge.core.chatGitMore(chat.id, { action: 'stash-drop', hash: s.hash })),
      },
    ]);
  const suggest = () =>
    act('suggest', async () => {
      setMessage(await bridge.core.suggestChatCommit(chat.id));
    });
  const toPush = sync?.ahead ?? 0;
  const canPush = Boolean(sync?.branch && sync.remote && (sync.upstream ? sync.ahead > 0 : true));
  const stagedN = diff ? diff.filter((f) => staged.has(f.path)).length : 0;
  const commitWhat = stagedN ? `${stagedN} из индекса` : `все ${diff?.length ?? 0}`;
  const blocked = busy || working !== null;

  const commitBox = (
    <form
      className="commit-box"
      aria-label="Коммит"
      onSubmit={(e) => {
        e.preventDefault();
        if (message.trim() && !blocked) void commit(false);
      }}
    >
      <small className="commit-scope muted">
        В коммит:{' '}
        {stagedN
          ? `${stagedN} ${stagedN === 1 ? 'файл' : stagedN < 5 ? 'файла' : 'файлов'} из индекса`
          : `все изменения (${diff?.length ?? 0})`}
      </small>
      <div className="commit-input">
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              if (message.trim() && !blocked) void commit(e.shiftKey && canPush);
            }
          }}
          placeholder={busy ? 'Агент отвечает — коммит после ответа' : 'Сообщение коммита'}
          aria-label="Сообщение коммита"
          rows={message.includes('\n') ? 4 : 2}
          spellCheck={false}
          disabled={working === 'suggest'}
        />
        <button
          type="button"
          className="commit-suggest"
          title="Придумать сообщение по изменениям"
          aria-label="Придумать сообщение"
          disabled={blocked}
          onClick={() => void suggest()}
        >
          {working === 'suggest' ? <span className="spinner" /> : <Sparkles size={14} />}
        </button>
      </div>
      {sync?.lastCommit && (
        <label className="commit-amend" title={sync.rewrite ?? `Добавить к «${sync.lastCommit.subject}» вместо нового коммита`}>
          <input
            type="checkbox"
            checked={amend}
            disabled={Boolean(sync.rewrite) || blocked}
            onChange={(e) => toggleAmend(e.target.checked)}
          />
          <span>Дополнить последний коммит</span>
        </label>
      )}
      <div className="commit-acts">
        <Button
          tone="primary"
          type="submit"
          icon={<GitCommitHorizontal size={14} />}
          busy={working === 'commit'}
          disabled={!message.trim() || blocked || (amend && Boolean(sync?.rewrite))}
          title={`${amend ? 'Дополнить последний коммит' : stagedN ? 'Закоммитить то, что в индексе' : 'Закоммитить все изменения'} (⌘↵)`}
          aria-label={amend ? 'Дополнить последний коммит' : `Закоммитить ${commitWhat}`}
        >
          {amend ? 'Дополнить' : 'Закоммитить'}
        </Button>
        {sync?.remote && sync.branch && (
          <Button
            tone="quiet"
            type="button"
            icon={<ArrowUp size={14} />}
            busy={working === 'commit-push'}
            disabled={!message.trim() || blocked}
            className="commit-push"
            title="Закоммитить и сразу отправить (⇧⌘↵)"
            aria-label="Закоммитить и отправить"
            onClick={() => void commit(true)}
          />
        )}
      </div>
    </form>
  );

  const fileMenu = (f: DiffFile): FileMenuItem[] => {
    const isStaged = staged.has(f.path) || Boolean(f.from && staged.has(f.from));
    const full = `${chat.projectPath}/${f.path}`;
    const hint = busy ? 'Агент отвечает — после ответа' : undefined;
    return [
      isStaged
        ? {
            id: 'unstage',
            label: 'Убрать из индекса',
            hint: hint ?? 'git reset — правка остаётся в файле',
            icon: <MinusCircle size={15} />,
            disabled: busy,
            run: () => git('unstage', f),
          }
        : {
            id: 'stage',
            label: 'Добавить в индекс',
            hint: hint ?? 'git add — войдёт в следующий коммит',
            icon: <PlusCircle size={15} />,
            disabled: busy,
            run: () => git('stage', f),
          },
      {
        id: 'discard',
        label: f.status === 'A' ? 'Удалить новый файл' : 'Отменить изменения',
        hint: hint ?? (f.status === 'A' ? 'Файла нет в последнем коммите' : 'Вернуть как в последнем коммите'),
        confirm: f.status === 'A' ? 'Удалить файл? Это необратимо' : 'Отменить правки? Это необратимо',
        danger: true,
        icon: <Undo2 size={15} />,
        disabled: busy,
        run: () => git('discard', f),
      },
      ...(f.status !== 'D'
        ? [{ id: 'open', label: 'Открыть файл', icon: <ExternalLink size={15} />, run: () => void bridge.openPath(full) }]
        : []),
      { id: 'copy', label: 'Копировать путь', icon: <Copy size={15} />, run: () => void navigator.clipboard.writeText(f.path) },
    ];
  };

  return (
    <div className="chat-code">
      <div className="chat-code-bar">
        {sync ? (
          <div className="git-sync" aria-label="Ветка">
            <button className="git-sync-branch" onClick={onGit} title="Ветки и история — вкладка «Git»">
              <GitBranch size={14} />
              <span className="mono">{sync.branch ?? 'detached HEAD'}</span>
              {sync.upstream
                ? (sync.ahead > 0 || sync.behind > 0) && (
                    <span
                      className="muted git-sync-ab"
                      title={`Относительно ${sync.upstream}: впереди на ${sync.ahead}, позади на ${sync.behind}`}
                    >
                      ↑{sync.ahead} ↓{sync.behind}
                    </span>
                  )
                : sync.branch &&
                  sync.remote && (
                    <span className="git-chip" title="Ветки ещё нет на удалённом">
                      не отправлена
                    </span>
                  )}
            </button>
            {sync.upstream && sync.behind > 0 && (
              <Button
                tone="quiet"
                icon={<ArrowDown size={14} />}
                busy={working === 'pull'}
                disabled={blocked}
                onClick={() =>
                  void act('pull', async () => {
                    await bridge.core.chatGitSync(chat.id, 'pull');
                    return 'Коммиты получены';
                  })
                }
                title={`Получить ${sync.behind} из ${sync.upstream} (git pull --ff-only)`}
              >
                Получить {sync.behind}
              </Button>
            )}
            {Boolean(sync.stashes?.length) && (
              <button
                className="git-sync-chip"
                onClick={openMenu('stash')}
                aria-label="Отложенные изменения"
                title="Отложенные изменения (git stash)"
              >
                <Archive size={13} />
                <span>Отложено {sync.stashes!.length}</span>
              </button>
            )}
            {sync.pr && (
              <a
                className="git-sync-chip is-pr"
                href={sync.pr.url}
                target="_blank"
                rel="noreferrer"
                title={`Открыть PR #${sync.pr.number}`}
              >
                <GitPullRequest size={13} />
                <span>PR #{sync.pr.number}</span>
              </a>
            )}
            {canPush && (
              <Button
                tone="quiet"
                icon={<ArrowUp size={14} />}
                busy={working === 'push'}
                disabled={working !== null}
                onClick={() =>
                  void act('push', async () => {
                    await bridge.core.chatGitSync(chat.id, 'push');
                    return 'Отправлено';
                  })
                }
                title={sync.upstream ? `Отправить в ${sync.upstream}` : 'Отправить ветку на origin'}
              >
                Отправить{toPush ? ` ${toPush}` : ''}
              </Button>
            )}
          </div>
        ) : (
          <span className="muted">Незакоммиченные изменения проекта</span>
        )}
        <span className="grow" />
        {busy && <span className="muted code-at">{at ? `на ${time(at)} · ` : ''}агент работает — обновится после ответа</span>}
        {at && !busy && <span className="code-at">в {time(at)}</span>}
        <Button
          tone="quiet"
          icon={<RefreshCw size={14} />}
          busy={loading}
          onClick={() => void load(true)}
          title="Перечитать изменения и удалённые ветки (git fetch)"
        >
          Обновить
        </Button>
        {sync && (
          <button
            className="git-sync-more"
            onClick={openMenu('more')}
            aria-label="Ещё действия git"
            title="Ещё: всё в индекс, отложить, отменить коммит, PR"
          >
            {working === 'more' ? <span className="spinner" /> : <MoreHorizontal size={16} />}
          </button>
        )}
      </div>
      {menu && (
        <FileMenu
          at={menu.at}
          title={menu.kind === 'more' ? 'Git' : 'Отложенные изменения'}
          items={menu.kind === 'more' ? moreItems() : stashItems()}
          onClose={() => setMenu(null)}
        />
      )}
      {prOpen && (
        <PrDialog
          chatId={chat.id}
          onClose={() => setPrOpen(false)}
          onOpened={(pr) => {
            setPrOpen(false);
            setNotice(`PR #${pr.number} открыт`);
            void load();
          }}
        />
      )}
      {actionError && (
        <div className="chat-code-error" role="alert">
          <CircleAlert size={14} /> {actionError}
        </div>
      )}
      {notice && !actionError && (
        <div className="chat-code-note" role="status">
          <CircleCheck size={14} /> {notice}
        </div>
      )}
      {error ? (
        <Empty icon={<CircleAlert />} title="Не удалось получить дифф">
          {error}
        </Empty>
      ) : !diff ? (
        <div className="center">
          <span className="spinner big" />
        </div>
      ) : !diff.length ? (
        <Empty icon={<FileCode2 />} title="Изменений нет">
          Рабочая копия совпадает с последним коммитом. Попросите агента что-нибудь поправить — изменения появятся здесь.
        </Empty>
      ) : (
        <DiffReview
          files={diff}
          viewedKey={`chat:${chat.id}`}
          visualItems={[]}
          comments={[]}
          onComments={() => {}}
          readOnly
          tab="code"
          onTab={() => {}}
          fileMenu={chat.projectPath ? fileMenu : undefined}
          listFooter={commitBox}
          hunks={{
            ranges: (p) => bridge.core.getChatHunks(chat.id, p),
            act: async (p, action, range) => {
              setActionError(null);
              try {
                await bridge.core.chatHunkAction(chat.id, p, action, range);
              } catch (e) {
                setActionError(cleanErr(e));
              }
              await load();
            },
            disabled: busy,
          }}
          fileBadge={(p) =>
            staged.has(p) ? (
              <span className="file-staged" title="Изменения в индексе (git add)">
                в индексе
              </span>
            ) : null
          }
        />
      )}
    </div>
  );
}

/** PR из «Изменений»: ветка уходит на origin, PR открывается у провайдера (GitHub или GitLab из настроек проекта). */
function PrDialog({
  chatId,
  onClose,
  onOpened,
}: {
  chatId: string;
  onClose: () => void;
  onOpened: (pr: { url: string; number: number }) => void;
}) {
  const [draft, setDraft] = useState<ChatPrDraft | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [base, setBase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    bridge.core
      .getChatPrDraft(chatId)
      .then((d) => {
        setDraft(d);
        setTitle(d.title);
        setBody(d.body);
        setBase(d.base);
      })
      .catch((e) => setError(cleanErr(e)));
  }, [chatId]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [busy, onClose]);
  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      onOpened(await bridge.core.chatOpenPr(chatId, { base, title, body }));
    } catch (e) {
      setError(cleanErr(e));
    } finally {
      setBusy(false);
    }
  };
  return createPortal(
    <>
      <div className="pop-backdrop" onClick={() => !busy && onClose()} />
      <form
        className="pr-dialog"
        role="dialog"
        aria-label="Новый Pull Request"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && draft && !draft.reason && title.trim()) void open();
        }}
      >
        <strong>
          <GitPullRequest size={16} /> Новый Pull Request
        </strong>
        {!draft && !error ? (
          <div className="center">
            <span className="spinner" />
          </div>
        ) : draft ? (
          <>
            <p className="muted pr-dialog-route">
              <span className="mono">{draft.branch}</span> →{' '}
              <select value={base} onChange={(e) => setBase(e.target.value)} aria-label="Куда открыть PR" disabled={busy}>
                {draft.bases.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </p>
            {draft.reason ? (
              <p className="pop-error">{draft.reason}</p>
            ) : (
              <>
                <input
                  className="input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Название"
                  aria-label="Название PR"
                  autoFocus
                  disabled={busy}
                />
                <textarea
                  className="input"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="Описание (необязательно)"
                  aria-label="Описание PR"
                  rows={6}
                  disabled={busy}
                />
              </>
            )}
          </>
        ) : null}
        {error && <p className="pop-error">{error}</p>}
        <div className="pop-actions">
          <Button tone="quiet" type="button" onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button tone="primary" type="submit" busy={busy} disabled={!draft || Boolean(draft.reason) || !title.trim()}>
            Открыть PR
          </Button>
        </div>
      </form>
    </>,
    document.body,
  );
}

/**
 * Панель справа появляется и уходит с анимацией: при закрытии она ещё ~0,25 с остаётся на месте
 * (closing), а уже потом её место занимает свёрнутая полоса.
 */
export function useSideExit<T>(value: T | null, ms = 260): [T | null, boolean] {
  const [shown, setShown] = useState<T | null>(value);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (value !== null) {
      setShown(value);
      setClosing(false);
      return;
    }
    let reduce = false;
    try {
      reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      /* без настроек — с анимацией */
    }
    if (reduce) {
      setShown(null);
      return;
    }
    setClosing(true);
    const t = window.setTimeout(() => {
      setShown(null);
      setClosing(false);
    }, ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return [shown, closing];
}
