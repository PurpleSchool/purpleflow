// Сессия «Доска»: файл .canvas с документами, заметками, картинками, видео и ссылками и чат с агентом на всю доску.
// Без chatId — первый шаг новой сессии: выбрать доску (из проекта, недавнюю, с диска или создать новую).
// С chatId — редактор: полотно, слева «Файлы» (перетаскивание на доску) и «Чат», поле ввода — внизу поверх доски.
//
// Доску держит main (app/src/main/canvas.ts): одна на файл, правки — пачками операций, сохраняется сама.
// Этап 1 (docs/canvas-sessions.md): доска и чат; агент читает .canvas и файлы по ссылкам, правит документы .md.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Copy,
  Ellipsis,
  FilePlus2,
  FolderOpen,
  FolderSearch,
  Frame,
  LayoutDashboard,
  Link2,
  ListTodo,
  CircleHelp,
  Maximize,
  RefreshCw,
  MessageSquarePlus,
  MessagesSquare,
  Minus,
  PanelLeftClose,
  Plus,
  Search,
  StickyNote,
  Network,
  Trash2,
  TriangleAlert,
  X,
  FolderTree,
  Globe,
  Save,
  Check,
} from 'lucide-react';
import type { ChatFile, ChatMessage, ChatUiSurface, ProjectListItem } from '@purpleflow/core';
import {
  applyOps,
  autoSides,
  boundsOf,
  freeSpot,
  kindOfPath,
  mapFind,
  mapMarkdown,
  mapRoot,
  mapWalk,
  newId,
  nodeKind,
  NODE_SIZE,
  orderNode,
  qaItems,
  qaMarkdown,
  qaNewId,
  qaPending,
  qaProps,
  rectOf,
  touchedIds,
  type CanvasDoc,
  type CanvasNode,
  type CanvasOp,
} from '../../../shared/canvas';
import { ProtoView, protoViewport, type ProtoNote } from '../components/CanvasProto';
import { useStore } from '../lib/store';
import { bridge, cleanErr } from '../lib/api';
import { shortPath, when } from '../lib/format';
import {
  buildMessage,
  inputsOf,
  isBuilt,
  isTask,
  nodeRef,
  refreshAllMessage,
  proposeMessage,
  refreshMessage,
  runTaskMessage,
  type StaleInfo,
} from '../lib/canvasRefs';
import { usePaneWidth } from '../lib/usePaneWidth';
import { Button } from '../components/ui';
import { Select, useOutside } from '../components/Dropdown';
import { CanvasBoard, PALETTE, type BoardCamera, type CanvasBoardApi } from '../components/CanvasBoard';
import { BillingCard } from '../components/BillingCta';
import { DocView } from '../components/CanvasDoc';
import type { DocComment } from '../../../shared/ipc';
import { ChatScreen } from './Chat';
import { moveCompose } from '../lib/composeMove';
import { formatPick, pickLabel } from '../lib/pickElement';
import { ChatFiles } from './ChatFiles';
import { ChatWebPane, useChatBrowserAvailable } from '../components/ChatWebPane';
import { useChatWeb } from '../lib/chatWeb';
import { bubbleText } from './Design';

const SIDE_KEY = 'purpleflow.canvasSide';
const SIDE_W_KEY = 'purpleflow.canvasSideWidth';
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const dirName = (p: string) => p.replace(/[\\/][^\\/]*$/, '') || p;

export function CanvasScreen({ chatId, initialProject }: { chatId?: string; initialProject?: string }) {
  return chatId ? <CanvasEditor key={chatId} chatId={chatId} /> : <CanvasPicker initialProject={initialProject} />;
}

/** Проект, в чьей папке лежит файл (самый глубокий из подходящих); нет — без проекта. */
function projectOf(file: string, projects: ProjectListItem[]): string | undefined {
  return projects
    .map((p) => p.path)
    .filter((p) => file.startsWith(p.endsWith('/') ? p : `${p}/`))
    .sort((a, b) => b.length - a.length)[0];
}

// ——— Первый шаг: выбор файла ———

function CanvasPicker({ initialProject }: { initialProject?: string }) {
  const { state, go } = useStore();
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [project, setProject] = useState<string>(initialProject ?? '');
  const [files, setFiles] = useState<{ path: string; mtime: number }[] | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void bridge.core
      .listProjects()
      .then((list) => {
        const ok = list.filter((p) => p.exists);
        setProjects(ok);
        if (!initialProject && ok[0]) setProject((cur) => cur || ok[0].path);
      })
      .catch(() => {});
  }, [initialProject]);
  useEffect(() => {
    if (!project) return setFiles([]);
    setFiles(null);
    let live = true;
    void bridge.core
      .listCanvasFiles(project)
      .then((f) => live && setFiles(f))
      .catch(() => live && setFiles([]));
    return () => {
      live = false;
    };
  }, [project]);

  const recent = useMemo(() => {
    const seen = new Set<string>();
    return state.chats.filter((c) => c.canvas && !c.canvas.missing && !seen.has(c.canvas.file) && seen.add(c.canvas.file)).slice(0, 6);
  }, [state.chats]);
  const q = query.trim().toLowerCase();
  const shown = (files ?? []).filter((f) => !q || f.path.toLowerCase().includes(q));

  const open = async (file: string) => {
    setBusy(true);
    setError(null);
    try {
      const chat = await bridge.core.createChat({
        canvasFile: file,
        projectPath: projectOf(file, projects),
        agent: state.settings?.agents.executor,
      });
      go({ name: 'canvas', chatId: chat.id });
    } catch (e) {
      setError(cleanErr(e));
      setBusy(false);
    }
  };
  const openFromDisk = async () => {
    const f = await bridge.pickCanvas(project || undefined);
    if (f) await open(f);
  };
  const create = async () => {
    const f = await bridge.saveCanvas(project || undefined);
    if (!f) return;
    try {
      await open(await bridge.core.newCanvasFile(f));
    } catch (e) {
      setError(cleanErr(e));
    }
  };

  return (
    <div className="screen design-pick canvas-pick">
      <header className="design-pick-head">
        <span className="design-pick-icon">
          <LayoutDashboard size={20} />
        </span>
        <div>
          <h1>Новая доска</h1>
          <p className="muted">Документы, заметки, картинки, видео и ссылки на одном полотне — и чат с агентом по всей доске.</p>
        </div>
      </header>
      {error && <p className="inline-error">{error}</p>}
      <div className="design-pick-actions">
        <Button tone="primary" icon={<Plus size={15} />} onClick={() => void create()} disabled={busy}>
          Новая доска…
        </Button>
        <Button icon={<FolderOpen size={15} />} onClick={() => void openFromDisk()} disabled={busy}>
          Открыть файл…
        </Button>
      </div>

      <section className="panel design-pick-panel">
        <header className="design-pick-bar">
          <h3>Доски в проекте</h3>
          <Select<string>
            className="design-pick-project"
            ariaLabel="Проект"
            icon={<FolderOpen size={14} />}
            value={project}
            minWidth={300}
            placeholder="Выберите проект"
            onChange={setProject}
            options={projects.map((p) => ({ value: p.path, label: baseName(p.path), hint: shortPath(p.path) }))}
          />
          <label className="design-pick-search">
            <Search size={13} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Найти доску" aria-label="Найти доску" />
          </label>
        </header>
        {!project ? (
          <p className="muted">Проектов пока нет — откройте файл с диска или создайте новую доску.</p>
        ) : files === null ? (
          <p className="muted">Ищу доски…</p>
        ) : shown.length === 0 ? (
          <p className="muted">{q ? 'Ничего не нашлось.' : 'В этом проекте досок .canvas нет — создайте новую или откройте файл.'}</p>
        ) : (
          <ul className="design-files" aria-label="Доски в проекте">
            {shown.map((f) => (
              <li key={f.path}>
                <button type="button" disabled={busy} onClick={() => void open(`${project}/${f.path}`)}>
                  <CanvasThumb file={`${project}/${f.path}`} />
                  <span className="design-file-name">{baseName(f.path)}</span>
                  <span className="design-file-dir">{dirName(f.path) === f.path ? '' : dirName(f.path)}</span>
                  <span className="design-file-when">{when(new Date(f.mtime).toISOString())}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {recent.length > 0 && (
        <section className="panel design-pick-panel">
          <header className="design-pick-bar">
            <h3>Недавние</h3>
          </header>
          <ul className="design-files" aria-label="Недавние доски">
            {recent.map((c) => (
              <li key={c.id}>
                <button type="button" disabled={busy} onClick={() => void open(c.canvas!.file)}>
                  <CanvasThumb file={c.canvas!.file} />
                  <span className="design-file-name">{baseName(c.canvas!.file)}</span>
                  <span className="design-file-dir">{shortPath(dirName(c.canvas!.file))}</span>
                  <span className="design-file-when">{when(c.updatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Превью доски: раскладка прямоугольниками, без содержимого нод. */
export function CanvasThumb({ file }: { file: string }) {
  const [doc, setDoc] = useState<CanvasDoc | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void bridge.canvas
      .peek(file)
      .then((d) => live && setDoc(d))
      .catch(() => live && setDoc(null));
    return () => {
      live = false;
    };
  }, [file]);
  const b = doc ? boundsOf(doc.nodes.map(rectOf)) : null;
  return (
    <span className="canvas-thumb" aria-hidden>
      {doc && b ? (
        <svg viewBox={`${b.x - 20} ${b.y - 20} ${b.w + 40} ${b.h + 40}`} preserveAspectRatio="xMidYMid meet">
          {doc.nodes.map((n) => (
            <rect
              key={n.id}
              x={n.x}
              y={n.y}
              width={n.width}
              height={n.height}
              rx={Math.min(n.width, n.height) * 0.06}
              className={n.type === 'group' ? 'is-group' : ''}
              style={n.color && PALETTE[String(n.color)] ? { fill: PALETTE[String(n.color)] } : undefined}
            />
          ))}
        </svg>
      ) : (
        <LayoutDashboard size={22} />
      )}
    </span>
  );
}

// ——— Редактор ———

type Loaded = { doc: CanvasDoc; version: number } | { error: string; missing?: boolean } | null;
type Side = 'files' | 'chat' | 'browser';

function CanvasEditor({ chatId }: { chatId: string }) {
  const { go, state } = useStore();
  const [chat, setChat] = useState<ChatFile | null>(null);
  // Название меняется и без этого экрана (модель по первому запросу, переименование в истории) — берём его из списка чатов.
  const liveTitle = state.chats.find((c) => c.id === chatId)?.title;
  useEffect(() => {
    if (liveTitle) setChat((c) => (c && c.title !== liveTitle ? { ...c, title: liveTitle } : c));
  }, [liveTitle]);
  const [loaded, setLoaded] = useState<Loaded>(null);
  const [selected, setSelected] = useState<string[]>([]);
  /** Документ, развёрнутый поверх доски (id ноды). */
  const [expanded, setExpanded] = useState<string | null>(null);
  const [resolved, setResolved] = useState<Map<string, string | null>>(() => new Map());
  const [tick, setTick] = useState(0);
  /** Собранные ноды, чьи материалы поменялись после сборки (считает main по отпечаткам). */
  const [stale, setStale] = useState<Record<string, StaleInfo>>({});
  /** Ноды, которые агент сейчас пересобирает или задачи, которые выполняет. */
  const [running, setRunning] = useState<Set<string>>(() => new Set());
  const [flash, setFlash] = useState<Set<string>>(() => new Set());
  const [note, setNote] = useState<string | null>(null);
  /** Версия доски в памяти и последняя записанная в файл: разные — есть несохранённое. */
  const [changed, setChanged] = useState(0);
  const [saved, setSaved] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [insert, setInsert] = useState<{ refs: { label: string; full: string }[]; n: number } | null>(null);
  const [more, setMore] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  useOutside(more, [moreRef], () => {
    setMore(false);
    setConfirmDelete(false);
  });
  const board = useRef<CanvasBoardApi>(null);
  const sideW = usePaneWidth(SIDE_W_KEY, 340, 260, 620, 'right');
  const [side, setSideState] = useState<Side | null>(() => {
    try {
      const v = localStorage.getItem(SIDE_KEY);
      return v === 'none' ? null : v === 'files' || v === 'browser' ? v : 'chat';
    } catch {
      return 'chat';
    }
  });
  const setSide = (v: Side | null) => {
    // Чат открылся или закрылся — поле ввода переезжает между холстом и панелью плавно.
    moveCompose(() => setSideState(v), (side === 'chat') !== (v === 'chat'));
    try {
      localStorage.setItem(SIDE_KEY, v ?? 'none');
    } catch {
      /* без запоминания */
    }
  };
  useEffect(() => {
    if (!note) return;
    const t = window.setTimeout(() => setNote(null), 4000);
    return () => window.clearTimeout(t);
  }, [note]);

  useEffect(() => {
    let live = true;
    void bridge.core.getChat(chatId).then((r) => live && setChat(r?.chat ?? null));
    return () => {
      live = false;
    };
  }, [chatId]);
  const file = chat?.canvas?.file;
  const root = chat?.projectPath;
  const treeRoot = root ?? (file ? dirName(file) : '');

  // Живая доска: копия доски из main, правки приходят событиями (свои — тоже: так у всех окон одна очередь).
  const docRef = useRef<{ doc: CanvasDoc; version: number } | null>(null);
  useEffect(() => {
    if (!file) return;
    let live = true;
    void bridge.canvas
      .open(file)
      .then((r) => {
        if (!live) return;
        docRef.current = { doc: r.doc, version: r.version };
        setLoaded({ doc: r.doc, version: r.version });
      })
      .catch((e: unknown) => {
        if (!live) return;
        const msg = cleanErr(e);
        setLoaded({ error: msg, missing: /ENOENT|no such file/i.test(msg) });
      });
    const off = bridge.canvas.onEvent((e) => {
      if (e.file !== file) return;
      if (e.type === 'error') return setNote(e.error);
      if (e.type === 'saved') return setSaved(e.version);
      setChanged(e.version);
      // Правка снаружи уже в файле — сохранять нечего.
      if (e.type === 'reset' && e.reason === 'external') setSaved(e.version);
      const cur = docRef.current;
      if (e.type === 'reset' || !cur) {
        docRef.current = { doc: structuredClone(e.type === 'reset' ? e.doc : cur!.doc), version: e.version };
        if (e.type === 'reset' && e.reason === 'external') setNote('Доску изменили снаружи — показываю новую версию');
      } else {
        const doc = structuredClone(cur.doc);
        try {
          applyOps(doc, e.batch.applied);
          docRef.current = { doc, version: e.version };
        } catch {
          // Разошлись с main — берём доску целиком.
          void bridge.canvas.peek(file).then((d) => {
            if (!d) return;
            docRef.current = { doc: d, version: e.version };
            setLoaded({ doc: d, version: e.version });
          });
          return;
        }
        if (e.batch.by === 'agent' || e.batch.session !== chatId) {
          const ids = new Set(touchedIds(e.batch.applied));
          setFlash(ids);
          window.setTimeout(() => setFlash((f) => (f === ids ? new Set() : f)), 1600);
        }
      }
      setLoaded({ ...docRef.current! });
    });
    return () => {
      live = false;
      off();
      void bridge.canvas.close(file);
    };
  }, [file, chatId]);
  const doc = loaded && 'doc' in loaded ? loaded.doc : null;

  // Файлы нод: где лежат на диске. Ссылки, которых ещё нет в карте, — дорешиваются; ход агента — всё заново.
  const refsKey = useMemo(
    () => (doc ? [...new Set(doc.nodes.filter((n) => n.type === 'file').map((n) => String(n.file)))].sort().join('\n') : ''),
    [doc],
  );
  useEffect(() => {
    if (!file || !refsKey) return;
    const refs = refsKey.split('\n');
    let live = true;
    void bridge.canvas
      .resolve(file, refs, root)
      .then((abs) => live && setResolved(new Map(refs.map((r, i) => [r, abs[i]]))))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [file, refsKey, root, tick]);

  // Устаревание: пересчёт при правке доски, после хода агента, при возврате в окно и правке документа снаружи.
  const staleTimer = useRef<number | null>(null);
  const recountStale = () => {
    if (!file) return;
    if (staleTimer.current) window.clearTimeout(staleTimer.current);
    staleTimer.current = window.setTimeout(() => {
      void bridge.canvas
        .stale(file, root ?? undefined)
        .then(setStale)
        .catch(() => {});
    }, 250);
  };
  useEffect(() => {
    recountStale();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, loaded && 'version' in loaded ? loaded.version : 0, tick, root]);
  useEffect(() => {
    const onFocus = () => recountStale();
    window.addEventListener('focus', onFocus);
    const off = bridge.canvas.onDoc(() => recountStale());
    return () => {
      window.removeEventListener('focus', onFocus);
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, root]);

  // Сообщения чата: ход агента закончился — превью документов перечитываются; ответ — всплывашкой, пока чат скрыт.
  /** null — чат ещё не загружен. */
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const last = [...(messages ?? [])].reverse().find((m) => !m.queued);
  const reply = last?.role === 'assistant' ? last : null;
  const working = Boolean(reply?.pending);
  // Браузер агента — вкладкой панели (как в чате); открыл агент новую вкладку — показываем её.
  const hasBrowser = useChatBrowserAvailable();
  const agentOpened = useChatWeb(chatId).agentOpened;
  const seenOpened = useRef(agentOpened);
  useEffect(() => {
    if (agentOpened > seenOpened.current && side !== 'browser') setSide('browser');
    seenOpened.current = agentOpened;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentOpened]);
  /** Ширина открытой панели: страницам в браузере нужно место — не уже 520. */
  const paneW = side === 'browser' ? Math.max(sideW.width, 520) : sideW.width;
  const dirty = changed > saved;
  const saveNow = () => {
    if (!file) return;
    // Удачно — кнопка сама станет «Сохранено»; ошибка придёт событием.
    void bridge.canvas.save(file).catch((e) => setNote(cleanErr(e)));
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'KeyS' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      e.preventDefault();
      saveNow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);
  const wasWorking = useRef(false);
  useEffect(() => {
    if (wasWorking.current && !working) {
      setTick((t) => t + 1);
      setRunning(new Set());
    }
    wasWorking.current = working;
  }, [working]);
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const [hover, setHover] = useState(false);
  // Решает первая загрузка чата, пусть и пустая: быстрый ответ приходит сразу законченным, и по первым сообщениям его
  // не отличить от старого.
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || !messages) return;
    seeded.current = true;
    if (reply && !reply.pending) setHiddenFor(reply.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- только первая загрузка
  }, [messages]);
  useEffect(() => {
    if (!reply || reply.pending || hover || hiddenFor === reply.id) return;
    const t = window.setTimeout(() => setHiddenFor(reply.id), 8000);
    return () => window.clearTimeout(t);
  }, [reply, hover, hiddenFor]);
  const asks = Boolean(
    reply &&
    (reply.needsFullAccess ||
      reply.parts?.some((p) => p.kind === 'question' || p.kind === 'offer' || (p.kind === 'permission' && p.state === 'pending'))),
  );
  useEffect(() => {
    if (asks && seeded.current && hiddenFor !== reply?.id) setSide('chat');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asks, reply?.id]);
  const bubble = reply && !reply.pending && hiddenFor !== reply.id && side !== 'chat' ? reply : null;

  // Камера — в сессию, чтобы вернуться туда же; не на каждый кадр.
  const camTimer = useRef<number | null>(null);
  const onCamera = (c: BoardCamera) => {
    setZoom(c.zoom);
    if (camTimer.current) window.clearTimeout(camTimer.current);
    camTimer.current = window.setTimeout(() => void bridge.core.setChatCanvasView(chatId, { camera: c }).catch(() => {}), 800);
  };

  // ——— Правки ———

  const commit = (ops: CanvasOp[]) => {
    if (!file || !ops.length) return;
    void bridge.canvas.apply(file, chatId, ops).catch((e) => setNote(cleanErr(e)));
  };
  const undo = () => file && void bridge.canvas.undo(file, chatId).then((r) => !r.ok && setNote('Отменять больше нечего'));
  const redo = () => file && void bridge.canvas.redo(file, chatId).then((r) => !r.ok && setNote('Повторять нечего'));
  const taken = (id: string) => Boolean(doc?.nodes.some((n) => n.id === id));

  const addNode = (partial: Omit<CanvasNode, 'id' | 'x' | 'y' | 'width' | 'height'> & Partial<CanvasNode>, kindSize = NODE_SIZE.note) => {
    if (!doc) return null;
    const c = board.current?.center() ?? { x: 0, y: 0 };
    const w = partial.width ?? kindSize.w;
    const h = partial.height ?? kindSize.h;
    const at = freeSpot(doc, { x: c.x - w / 2, y: c.y - h / 2 }, w, h);
    const node = orderNode({ ...partial, id: newId(taken), x: at.x, y: at.y, width: w, height: h } as CanvasNode);
    commit([{ op: 'add', node }]);
    setSelected([node.id]);
    return node;
  };
  const pinCard = async (surface: ChatUiSurface) => {
    const r = await bridge.canvas.card(surface).catch(() => null);
    if (!r) return setNote('На доску класть нечего: кнопки и формы остаются в чате');
    addNode({ type: 'text', text: r.text, pf: { card: r.surface } }, NODE_SIZE.card);
  };
  const addNote = () => {
    const n = addNode({ type: 'text', text: '' });
    if (n) requestAnimationFrame(() => board.current?.edit(n.id));
  };
  const addDocument = async () => {
    if (!file) return;
    try {
      const rel = await bridge.canvas.newDocument(file, 'Документ');
      addNode({ type: 'file', file: rel }, NODE_SIZE.document);
      setNote(`Создан ${rel} рядом с доской`);
    } catch (e) {
      setNote(cleanErr(e));
    }
  };
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const addLink = (url: string) => {
    const u = url.trim();
    if (!u) return;
    addNode({ type: 'link', url: /^[a-z]+:\/\//i.test(u) ? u : `https://${u}` }, NODE_SIZE.link);
  };
  /** Рамка вокруг выбранных или пустая посередине. */
  const addGroup = () => {
    if (!doc) return;
    const chosen = doc.nodes.filter((n) => selected.includes(n.id));
    const b = boundsOf(chosen.map(rectOf));
    if (!b) return void addNode({ type: 'group', label: 'Рамка' }, NODE_SIZE.group);
    const pad = 40;
    const node = orderNode({
      id: newId(taken),
      type: 'group',
      label: 'Рамка',
      x: b.x - pad,
      y: b.y - pad - 30,
      width: b.w + pad * 2,
      height: b.h + pad * 2 + 30,
    });
    // Рамка — в начало списка: так она под нодами и в Obsidian.
    commit([{ op: 'add', node, index: 0 }]);
    setSelected([node.id]);
    requestAnimationFrame(() => board.current?.edit(node.id));
  };

  /** Файлы, брошенные на доску: по одной ноде на файл, папка — рамка с её файлами сеткой. */
  const dropPaths = async (abs: string[], at: { x: number; y: number }) => {
    if (!file || !doc) return;
    let items: { file: string; dir?: string }[];
    try {
      items = await bridge.canvas.importFiles(file, abs, root);
    } catch (e) {
      return setNote(cleanErr(e));
    }
    if (!items.length) return setNote('Нечего добавить: папка пустая или файл не найден');
    const ops: CanvasOp[] = [];
    const work: CanvasDoc = { nodes: [...doc.nodes], edges: [] };
    const ids = new Set(doc.nodes.map((n) => n.id));
    const fresh = () => {
      const id = newId((x) => ids.has(x));
      ids.add(id);
      return id;
    };
    const loose = items.filter((i) => !i.dir);
    let cursor = { x: at.x, y: at.y };
    for (const it of loose) {
      const s = NODE_SIZE[kindOfPath(it.file)];
      const p = freeSpot(work, { x: cursor.x - s.w / 2, y: cursor.y - s.h / 2 }, s.w, s.h);
      const node = orderNode({ id: fresh(), type: 'file', file: it.file, x: p.x, y: p.y, width: s.w, height: s.h });
      work.nodes.push(node);
      ops.push({ op: 'add', node });
      cursor = { x: p.x + s.w + 40 + s.w / 2, y: cursor.y };
    }
    // Папки: файлы сеткой по 3 в ряд внутри рамки с именем папки.
    const dirs = [...new Set(items.filter((i) => i.dir).map((i) => i.dir!))];
    for (const d of dirs) {
      const list = items.filter((i) => i.dir === d);
      const cell = { w: 420, h: 340 };
      const cols = Math.min(3, list.length);
      const rows = Math.ceil(list.length / cols);
      const gw = cols * cell.w + 40;
      const gh = rows * cell.h + 80;
      const g = freeSpot(work, { x: cursor.x, y: cursor.y }, gw, gh);
      const group = orderNode({ id: fresh(), type: 'group', label: d, x: g.x, y: g.y, width: gw, height: gh });
      work.nodes.push(group);
      ops.push({ op: 'add', node: group, index: 0 });
      list.forEach((it, i) => {
        const s = NODE_SIZE[kindOfPath(it.file)];
        const x = g.x + 20 + (i % cols) * cell.w;
        const y = g.y + 60 + Math.floor(i / cols) * cell.h;
        ops.push({
          op: 'add',
          node: orderNode({
            id: fresh(),
            type: 'file',
            file: it.file,
            x,
            y,
            width: Math.min(s.w, cell.w - 20),
            height: Math.min(s.h, cell.h - 20),
          }),
        });
      });
      cursor = { x: g.x + gw + 60, y: cursor.y };
    }
    commit(ops);
  };

  const refsFor = (ids: string[]) =>
    doc && file
      ? doc.nodes
          .filter((n) => ids.includes(n.id))
          .map((n) => nodeRef(doc, n, file, n.type === 'file' ? (resolved.get(String(n.file)) ?? null) : undefined))
      : [];
  const toChat = (ids: string[]) => {
    const refs = refsFor(ids);
    if (!refs.length) return;
    setInsert((cur) => ({ refs, n: (cur?.n ?? 0) + 1 }));
  };
  /** «Исправить по комментариям»: агенту — нода документа и комментарии с цитатами; ответ — в ленте чата. */
  const fixDoc = async (id: string, comments: DocComment[]) => {
    const n = doc?.nodes.find((x) => x.id === id);
    if (!doc || !file || !n) return;
    const ref = nodeRef(doc, n, file, resolved.get(String(n.file)) ?? null);
    const list = comments
      .map((c, i) => {
        const q = c.quote.replace(/\s+/g, ' ').trim();
        return `${i + 1}. К тексту «${q.length > 400 ? `${q.slice(0, 399)}…` : q}»${c.line ? ` (около строки ${c.line})` : ''}:\n   ${c.text}`;
      })
      .join('\n');
    const msg = [
      `Исправь документ по моим комментариям (${comments.length}). Цитата показывает, к чему комментарий; сколько менять — решай по смыслу: выделен заголовок и просят переделать — значит, весь его раздел или пункт. То, к чему комментарии не относятся, не трогай. В ответе коротко — что сделал по каждому.`,
      '',
      ref.full,
      '',
      'Комментарии:',
      list,
    ].join('\n');
    try {
      await bridge.core.sendChat(chatId, msg);
    } catch (e) {
      setNote(cleanErr(e));
      throw e;
    }
  };

  const fixProto = async (id: string, notes: ProtoNote[]) => {
    const n = doc?.nodes.find((x) => x.id === id);
    if (!doc || !file || !n) return;
    const ref = nodeRef(doc, n, file, resolved.get(String(n.file)) ?? null);
    const msg = [
      `Поправь прототип по моим замечаниям (${notes.length}). У каждого — элемент, к которому оно (путь в DOM и его текст), и ширина экрана, на которой я смотрел. Правь файл прототипа точечно (Edit); остальное не трогай. В ответе коротко — что сделал по каждому.`,
      '',
      ref.full,
      '',
      'Замечания:',
      ...notes.map((x, i) => `${i + 1}. ${x.target} (ширина ${x.viewport}px):\n   ${x.text}`),
    ].join('\n');
    try {
      await bridge.core.sendChat(chatId, msg);
      setRunning((cur) => new Set([...cur, id]));
    } catch (e) {
      setNote(cleanErr(e));
      throw e;
    }
  };

  /** Переименовать файл документа: на диске и во всех нодах доски, что на него ссылаются. */
  const renameDoc = async (id: string, name: string) => {
    const n = doc?.nodes.find((x) => x.id === id);
    const abs = n ? resolved.get(String(n.file)) : null;
    if (!doc || !n || !abs) return;
    try {
      const next = await bridge.canvas.docRename(abs, name);
      const base = next.split(/[\\/]/).pop() ?? '';
      commit(
        doc.nodes
          .filter((x) => x.type === 'file' && resolved.get(String(x.file)) === abs)
          .map((x) => ({ op: 'set' as const, id: x.id, props: { file: String(x.file).replace(/[^\\/]*$/, base) } })),
      );
    } catch (e) {
      setNote(cleanErr(e));
      throw e;
    }
  };

  /** Поручение агенту по доске: в чат, а ноды — «в работе», пока идёт ход. */
  const ask = async (msg: string, ids: string[]) => {
    try {
      await bridge.core.sendChat(chatId, msg);
      setRunning((cur) => new Set([...cur, ...ids]));
    } catch (e) {
      setNote(cleanErr(e));
    }
  };
  const refreshNode = (id: string) => doc && void ask(refreshMessage(doc, id, stale[id]), [id]);
  const runTask = (id: string) => {
    if (!doc) return;
    const t = doc.nodes.find((n) => n.id === id);
    if (!String(t?.text ?? '').trim()) return setNote('Задача пустая — двойной клик, чтобы написать поручение');
    const results = doc.edges.filter((e) => e.fromNode === id).map((e) => e.toNode);
    void ask(runTaskMessage(doc, id), [id, ...results]);
  };
  const buildNode = (id: string) => doc && void ask(buildMessage(doc, id), [id]);
  const staleIds = Object.keys(stale).filter((id) => doc?.nodes.some((n) => n.id === id));
  const refreshAll = () => doc && staleIds.length && void ask(refreshAllMessage(doc, stale), staleIds);
  // Вопросы: сколько ждут человека — по всем нодам «Вопросы» доски.
  const qaNodes = (doc?.nodes ?? []).filter((n) => qaItems(n));
  const pendingQa = qaNodes.reduce((k, n) => k + qaPending(qaItems(n)!), 0);
  const qCursor = useRef(0);
  const nextQuestion = () => {
    const withPending = qaNodes.filter((n) => qaPending(qaItems(n)!));
    if (!withPending.length) return;
    const n = withPending[qCursor.current++ % withPending.length];
    setSelected([n.id]);
    board.current?.fit([n.id]);
  };
  // «Вопрос»: новый пункт в выбранной ноде «Вопросы», иначе в первой на доске; нет ни одной — новая нода.
  const addQuestion = () => {
    if (!doc) return;
    // Выбран список — пункт в него; нет — новый список: их может быть несколько, по одному на ТЗ или тему.
    const target = qaNodes.find((n) => selected.includes(n.id));
    if (target) {
      const items = qaItems(target)!;
      commit([{ op: 'set', id: target.id, props: qaProps(target, [...items, { id: qaNewId(items), q: '', state: 'open' }]) }]);
      setSelected([target.id]);
      board.current?.fit([target.id]);
      return;
    }
    const items = [{ id: 'q1', q: '', state: 'open' as const }];
    addNode({ type: 'text', text: qaMarkdown(items), pf: { questions: items } }, NODE_SIZE.questions);
  };
  const addMap = () => {
    const root = { id: 'm1', t: '' };
    // Пустая карта сама открывает правку темы.
    addNode({ type: 'text', text: mapMarkdown(root), pf: { mindmap: root } }, NODE_SIZE.mindmap);
  };
  /** Ветка карты — заметкой справа от карты, со стрелкой от карты: ветка разрослась — думать о ней отдельно. */
  const branchToNote = (id: string, item: string) => {
    const map = doc?.nodes.find((n) => n.id === id);
    const root = mapRoot(map);
    const it = root && mapFind(root, item)?.item;
    if (!doc || !map || !it) return;
    const text = mapMarkdown(it).replace(/^# /, '### ');
    const w = NODE_SIZE.note.w + 40;
    const h = Math.max(NODE_SIZE.note.h, 60 + mapWalk(it).length * 22);
    const at = freeSpot(doc, { x: map.x + map.width + 80, y: map.y }, w, h);
    const node = orderNode({ id: newId(taken), type: 'text', text, x: at.x, y: at.y, width: w, height: h } as CanvasNode);
    const sides = autoSides(rectOf(map), rectOf(node));
    commit([
      { op: 'add', node },
      {
        op: 'link',
        edge: { id: newId(taken), fromNode: map.id, fromSide: sides.from, toNode: node.id, toSide: sides.to, label: it.t.slice(0, 40) },
      },
    ]);
    setSelected([node.id]);
  };
  const askQa = (id: string, qid: string) => doc && void ask(proposeMessage(doc, id, qid), [`${id}:${qid}`]);
  const addTask = () => {
    const n = addNode({ type: 'text', text: '', pf: { task: true } });
    if (n) requestAnimationFrame(() => board.current?.edit(n.id));
  };

  const copyRefs = (ids: string[]) => {
    const refs = refsFor(ids);
    if (!refs.length) return;
    void navigator.clipboard.writeText(JSON.stringify({ purpleflowRef: refs[0], purpleflowRefs: refs }));
    setNote(`Скопировано нод: ${refs.length} — ⌘V в чате вставит ссылки на них`);
  };
  const recolor = (color: string | null) => commit(selected.map((id) => ({ op: 'set', id, props: { color } })));

  const remove = async () => {
    if (!confirmDelete) return setConfirmDelete(true);
    await bridge.core.deleteChat(chatId).catch(() => {});
    go({ name: 'canvas' });
  };
  const rename = async (t: string) => {
    setTitleDraft(null);
    const v = t.trim();
    if (!chat || !v || v === chat.title) return;
    try {
      setChat(await bridge.core.updateChat(chat.id, { title: v }));
    } catch (e) {
      setNote(cleanErr(e));
    }
  };

  if (!chat) return <div className="screen canvas-editor" aria-busy="true" />;
  const selCount = selected.filter(taken).length;
  return (
    <div
      className={`screen canvas-editor ${side ? 'has-side' : ''}`}
      style={{ ['--canvas-side-w' as string]: `${paneW}px`, ['--canvas-tabs-w' as string]: hasBrowser ? '262px' : '220px' }}
    >
      {/* Левая панель — «Файлы» (перетаскивание на доску) и «Чат» (лента; поле ввода — внизу поверх доски). */}
      {/* Свёрнута — остаются вкладки с названиями (как в «Дизайне»): нажатие открывает панель. */}
      <aside className="canvas-side">
        <div className="canvas-tabs" role="tablist" aria-label="Панели доски">
          <SideTab id="chat" active={side} onOpen={setSide} icon={<MessagesSquare size={14} />} label="Чат" live={working} />
          <SideTab id="files" active={side} onOpen={setSide} icon={<FolderTree size={14} />} label="Файлы" />
          {hasBrowser && <SideTab id="browser" active={side} onOpen={setSide} icon={<Globe size={14} />} label="Браузер" iconOnly />}
          <button
            type="button"
            className="canvas-tabs-close"
            aria-label="Закрыть панель"
            title="Закрыть панель"
            tabIndex={side ? 0 : -1}
            onClick={() => setSide(null)}
          >
            <PanelLeftClose size={15} />
          </button>
        </div>
        <div className="canvas-side-pane design-side-chat" hidden={side !== 'chat'}>
          {/* Чат открыт — поле ввода в панели, под лентой (новый экземпляр подхватывает черновик). */}
          <ChatScreen
            key={side === 'chat' ? 'full' : 'feed'}
            chatId={chatId}
            embedded
            layout={side === 'chat' ? 'full' : 'feed'}
            insert={side === 'chat' ? insert : undefined}
            onMessages={setMessages}
            purpose="chat"
            onPinCard={(s) => void pinCard(s)}
          />
        </div>
        <div className="canvas-side-pane" hidden={side !== 'files'}>
          {treeRoot && (
            <>
              <p className="canvas-side-hint">Перетащите файл или папку на доску. «+» — добавить в середину доски.</p>
              <ChatFiles
                projectPath={treeRoot}
                refresh={String(tick)}
                onMention={(rel) => void dropPaths([`${treeRoot}/${rel}`], board.current?.center() ?? { x: 0, y: 0 })}
              />
            </>
          )}
        </div>
        {/* Браузер общий с агентом доски: он показывает, что делает, а человек может войти на сайт. */}
        {hasBrowser && (
          <div className="canvas-side-pane canvas-side-browser" hidden={side !== 'browser'}>
            <ChatWebPane
              chatId={chatId}
              canRun={false}
              busy={working}
              onPick={(el) => setInsert((cur) => ({ refs: [{ label: pickLabel(el), full: formatPick(el) }], n: (cur?.n ?? 0) + 1 }))}
            />
          </div>
        )}
        <div
          className="pane-resize is-right"
          role="separator"
          aria-orientation="vertical"
          aria-label="Ширина панели"
          title="Потяните, чтобы изменить ширину. Двойной щелчок — как было"
          {...sideW.handle}
        />
      </aside>

      <div className="canvas-center">
        {loaded && 'error' in loaded ? (
          <div className="design-missing">
            <TriangleAlert size={20} />
            <strong>{loaded.missing ? 'Файл доски не найден' : 'Не удалось открыть доску'}</strong>
            <p className="muted">{loaded.missing ? file : loaded.error}</p>
            {loaded.missing && (
              <Button
                icon={<FolderSearch size={15} />}
                onClick={async () => {
                  const f = await bridge.pickCanvas(file ? dirName(file) : undefined);
                  if (!f) return;
                  const fresh = await bridge.core.createChat({ canvasFile: f, projectPath: chat.projectPath, agent: chat.agent });
                  await bridge.core.deleteChat(chatId).catch(() => {});
                  go({ name: 'canvas', chatId: fresh.id });
                }}
              >
                Указать файл…
              </Button>
            )}
          </div>
        ) : doc ? (
          <CanvasBoard
            apiRef={board}
            doc={doc}
            resolved={resolved}
            tick={tick}
            flash={flash}
            camera={chat.canvas?.view?.camera ?? null}
            onCamera={onCamera}
            selected={selected}
            onSelect={setSelected}
            commit={commit}
            onUndo={undo}
            onRedo={redo}
            onCopy={copyRefs}
            onDropPaths={(abs, at) => void dropPaths(abs, at)}
            treeRoot={treeRoot}
            insetLeft={side ? paneW + 24 : 0}
            stale={stale}
            running={running}
            onRefresh={refreshNode}
            onRunTask={runTask}
            onAskQa={askQa}
            onMapToNote={branchToNote}
            onOpenDoc={(id) => {
              // Панель выбранного не должна лечь на шапку документа.
              setSelected([]);
              setExpanded(id);
            }}
          />
        ) : null}

        {/* Открытый документ — крупно поверх доски; поле чата снизу остаётся видно. */}
        {(() => {
          const n = expanded && doc?.nodes.find((x) => x.id === expanded);
          const abs = n && n.type === 'file' ? resolved.get(String(n.file)) : null;
          if (!n || !abs) return null;
          if (nodeKind(n) === 'prototype')
            return (
              <div className="canvas-doc-overlay" style={{ left: (side ? paneW + 24 : 0) + 16 }}>
                <ProtoView
                  key={abs}
                  abs={abs}
                  name={String(n.file).split(/[\\/]/).pop() ?? ''}
                  viewport={protoViewport(n)}
                  onViewport={(w) =>
                    commit([{ op: 'set', id: n.id, props: { pf: { ...(n.pf && typeof n.pf === 'object' ? n.pf : {}), viewport: w } } }])
                  }
                  onClose={() => setExpanded(null)}
                  onFix={(notes) => fixProto(n.id, notes)}
                />
              </div>
            );
          return (
            <div className="canvas-doc-overlay" style={{ left: (side ? paneW + 24 : 0) + 16 }}>
              <DocView
                key={abs}
                abs={abs}
                name={String(n.file).split(/[\\/]/).pop() ?? ''}
                wide
                onClose={() => setExpanded(null)}
                onFix={(c) => fixDoc(n.id, c)}
                onRename={(name) => renameDoc(n.id, name)}
              />
            </div>
          );
        })()}

        {/* Шапка — таблеткой сверху: название, файл, добавление нод, масштаб, меню. */}
        <div className="canvas-dock">
          <input
            className="design-title"
            aria-label="Название сессии"
            value={titleDraft ?? chat.title}
            size={Math.max(6, Math.min(32, (titleDraft ?? chat.title).length + 1))}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={(e) => void rename(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                setTitleDraft(null);
                requestAnimationFrame(() => e.currentTarget.blur());
              }
            }}
          />
          <button
            type="button"
            className={`canvas-save ${dirty ? 'is-dirty' : ''}`}
            title={dirty ? 'Сохранить в файл сейчас (⌘S). Доска и так сохраняется сама через полсекунды' : 'Всё сохранено в файл (⌘S)'}
            onClick={saveNow}
          >
            {dirty ? <Save size={14} /> : <Check size={14} />}
            <span>{dirty ? 'Сохранить' : 'Сохранено'}</span>
          </button>
          <span className="canvas-dock-sep" />
          <DockBtn title="Мельче (⌘−)" onClick={() => board.current?.zoomBy(1 / 1.2)} icon={<Minus size={14} />} />
          <button type="button" className="canvas-zoom" title="100%" onClick={() => board.current?.zoomTo(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <DockBtn title="Крупнее (⌘+)" onClick={() => board.current?.zoomBy(1.2)} icon={<Plus size={14} />} />
          <DockBtn title="Показать всё (⇧1)" onClick={() => board.current?.fit()} icon={<Maximize size={14} />} />
          <span className="canvas-dock-sep" />
          <div className="design-more" ref={moreRef}>
            <DockBtn title="Ещё" onClick={() => setMore(!more)} icon={<Ellipsis size={15} />} />
            {more && (
              <div className="design-menu" role="menu">
                {pendingQa > 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMore(false);
                      nextQuestion();
                    }}
                  >
                    <CircleHelp size={14} />
                    <span>
                      Открытые вопросы ({pendingQa})<small>Показать следующий открытый вопрос</small>
                    </span>
                  </button>
                )}
                {staleIds.length > 0 && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={working}
                    onClick={() => {
                      setMore(false);
                      refreshAll();
                    }}
                  >
                    <RefreshCw size={14} />
                    <span>
                      Обновить устаревшее ({staleIds.length})<small>Агент обновит ноды по порядку цепочки</small>
                    </span>
                  </button>
                )}
                {(pendingQa > 0 || staleIds.length > 0) && <span className="design-menu-sep" />}
                {file && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMore(false);
                      void bridge.openPath(dirName(file));
                    }}
                  >
                    <LayoutDashboard size={14} />
                    <span>
                      Показать файл в папке
                      <small>{shortPath(file)}</small>
                    </span>
                  </button>
                )}
                <div className="design-menu-info" title={chat.projectPath ?? 'Доска вне подключённых проектов'}>
                  <FolderOpen size={14} />
                  <span>
                    {chat.projectPath ? baseName(chat.projectPath) : 'Без проекта'}
                    <small>{chat.projectPath ? shortPath(chat.projectPath) : 'Доска вне подключённых проектов'}</small>
                  </span>
                </div>
                <span className="design-menu-sep" />
                <button type="button" role="menuitem" className={confirmDelete ? 'is-danger' : ''} onClick={() => void remove()}>
                  <Trash2 size={14} />
                  <span>
                    {confirmDelete ? 'Точно удалить сессию?' : 'Удалить сессию'}
                    <small>Файл доски и документы останутся</small>
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Инструменты — колонкой справа: всё, что можно положить на доску руками. */}
        <div className="canvas-tools" role="toolbar" aria-label="Добавить на доску" aria-orientation="vertical">
          <ToolBtn
            label="Заметка · двойной клик по доске"
            title="Заметка (двойной клик по доске)"
            onClick={addNote}
            icon={<StickyNote size={15} />}
          />
          <ToolBtn
            label="Документ .md"
            title="Новый документ .md рядом с доской"
            onClick={() => void addDocument()}
            icon={<FilePlus2 size={15} />}
          />
          <ToolBtn
            label="Карта"
            title="Карта: дерево идей вокруг темы. Enter — соседняя ветка, Tab — дочерняя"
            onClick={addMap}
            icon={<Network size={15} />}
          />
          <ToolBtn
            label="Задача для агента"
            title="Задача для агента: поручение, входы — стрелки в неё, результат — стрелка из неё"
            onClick={addTask}
            icon={<ListTodo size={15} />}
          />
          <ToolBtn
            label="Вопрос — в выбранный список или новый"
            title="Вопрос — в выбранный список «Вопросы»; ничего не выбрано — новый список (по одному на ТЗ или тему)"
            onClick={addQuestion}
            icon={<CircleHelp size={15} />}
          />
          <ToolBtn label="Ссылка" title="Ссылка на страницу" onClick={() => setLinkDraft('')} icon={<Link2 size={15} />} />
          <ToolBtn
            label="Рамка — вокруг выбранных"
            title={selCount ? 'Рамка вокруг выбранных' : 'Рамка'}
            onClick={addGroup}
            icon={<Frame size={15} />}
          />
        </div>

        {linkDraft !== null && (
          <form
            className="canvas-link-form"
            onSubmit={(e) => {
              e.preventDefault();
              addLink(linkDraft);
              setLinkDraft(null);
            }}
          >
            <Link2 size={14} />
            <input
              autoFocus
              value={linkDraft}
              placeholder="https://…"
              aria-label="Адрес ссылки"
              onChange={(e) => setLinkDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setLinkDraft(null)}
            />
            <Button tone="primary" type="submit" disabled={!linkDraft.trim()}>
              Добавить
            </Button>
            <button type="button" className="canvas-dock-btn" aria-label="Отмена" onClick={() => setLinkDraft(null)}>
              <X size={14} />
            </button>
          </form>
        )}

        {/* Выбранные ноды: цвет, в чат, скопировать, удалить. */}
        {selCount > 0 && linkDraft === null && (
          <div className="canvas-selbar" role="toolbar" aria-label="Выбранные ноды">
            <span className="canvas-selbar-count">{selCount === 1 ? '1 нода' : `${selCount} ${plural(selCount)}`}</span>
            <span className="canvas-dock-sep" />
            {Object.entries(PALETTE).map(([k, c]) => (
              <button
                key={k}
                type="button"
                className="canvas-swatch"
                style={{ background: c }}
                aria-label={`Цвет ${k}`}
                title="Цвет"
                onClick={() => recolor(k)}
              />
            ))}
            <button
              type="button"
              className="canvas-swatch is-none"
              aria-label="Без цвета"
              title="Без цвета"
              onClick={() => recolor(null)}
            />
            <span className="canvas-dock-sep" />
            {(() => {
              const n = selCount === 1 ? doc?.nodes.find((x) => x.id === selected[0]) : undefined;
              if (!doc || !n || isTask(n) || isBuilt(n) || n.type === 'group' || !inputsOf(doc, n.id).length) return null;
              return (
                <button
                  type="button"
                  className="canvas-selbar-btn"
                  disabled={running.has(n.id)}
                  onClick={() => buildNode(n.id)}
                  title="Агент соберёт эту ноду из материалов, что ведут в неё стрелками, и запомнит их — потом доска покажет, когда она устарела"
                >
                  <RefreshCw size={14} />
                  Собрать из связанных
                </button>
              );
            })()}
            <button
              type="button"
              className="canvas-selbar-btn"
              onClick={() => toChat(selected)}
              title="Вставить в поле чата ссылки на выбранные ноды"
            >
              <MessageSquarePlus size={14} />В чат
            </button>
            <DockBtn title="Скопировать для чата (⌘C)" onClick={() => copyRefs(selected)} icon={<Copy size={14} />} />
            <DockBtn
              title="Удалить с доски (файлы останутся)"
              onClick={() => {
                commit(selected.filter(taken).map((id) => ({ op: 'remove', id })));
                setSelected([]);
              }}
              icon={<Trash2 size={14} />}
            />
          </div>
        )}

        {note && (
          <span key={note} className="design-toast" role="status">
            {note}
          </span>
        )}

        {/* Поле ввода — внизу доски, пока панель «Чат» закрыта; открыта — поле в ней. */}
        {side !== 'chat' && (
          <div className={`design-compose ${working ? 'is-working' : ''}`}>
            <ChatScreen chatId={chatId} embedded layout="pill" insert={insert} purpose="chat" />
          </div>
        )}
        {bubble && (
          <div className="design-chat-bar">
            <div
              key={bubble.id}
              className={`design-bubble ${bubble.error ? 'is-error' : ''}`}
              role="status"
              aria-label="Ответ агента"
              onMouseEnter={() => setHover(true)}
              onMouseLeave={() => setHover(false)}
            >
              <div className="design-bubble-text">
                <span>{bubbleText(bubble)}</span>
              </div>
              <div className="design-bubble-actions">
                {bubble.error && !bubble.stopped && (
                  <BillingCard compact error={bubble.error} kind={bubble.errorKind} place="design_bubble" dedupe={bubble.id} />
                )}
                <button type="button" onClick={() => setSide('chat')}>
                  Открыть чат
                </button>
                <button type="button" className="design-bubble-close" aria-label="Скрыть ответ" onClick={() => setHiddenFor(bubble.id)}>
                  <X size={13} />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const plural = (n: number) => (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'ноды' : 'нод');

function SideTab({
  id,
  active,
  onOpen,
  icon,
  label,
  live,
  iconOnly = false,
}: {
  id: Side;
  active: Side | null;
  onOpen(v: Side | null): void;
  icon: ReactNode;
  label: string;
  live?: boolean;
  /** Только значком (название — подсказкой), как «Браузер» в «Дизайне». */
  iconOnly?: boolean;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active === id}
      className={`${active === id ? 'is-on' : ''} ${iconOnly ? 'is-icon' : ''}`}
      aria-label={iconOnly ? label : undefined}
      title={iconOnly ? label : undefined}
      onClick={() => onOpen(active === id ? null : id)}
    >
      {icon}
      {!iconOnly && <span>{label}</span>}
      {live && <span className="tab-live" aria-label="Агент работает" />}
    </button>
  );
}

function DockBtn({ title, onClick, icon }: { title: string; onClick(): void; icon: ReactNode }) {
  return (
    <button type="button" className="canvas-dock-btn" title={title} aria-label={title} onClick={onClick}>
      {icon}
    </button>
  );
}

function ToolBtn({ label, title, onClick, icon }: { label: string; title: string; onClick(): void; icon: ReactNode }) {
  return (
    // Подпись — своей подсказкой при наведении (сразу, без задержки системной); полное описание — для экранного диктора.
    <button type="button" className="canvas-tool" aria-label={title} onClick={onClick}>
      {icon}
      <span>{label}</span>
    </button>
  );
}
