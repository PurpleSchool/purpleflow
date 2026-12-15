import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CornerDownLeft,
  PenTool,
  ChevronDown,
  Clock,
  Eye,
  FileText,
  FileOutput,
  Folder,
  FolderOpen,
  FolderPlus,
  ImagePlus,
  ListTodo,
  LoaderCircle,
  Lock,
  Paperclip,
  Pencil,
  Plus,
  ShieldOff,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { AgentKind, ChatBgTask, ChatFile, ChatMessage, ChatUiSurface, ProjectListItem } from '@purpleflow/core';
import { AssistantMessage } from './ChatAnswer';
import { BalanceStrip } from '../components/BillingCta';
import { useMentions } from './ChatMentions';
import { Button } from '../components/ui';
import { Select, useOutside } from '../components/Dropdown';
import { AgentModelPicker } from '../components/AgentModelPicker';
import { agentFileBytes } from '../lib/agentImage';
import { useModelOptions } from '../lib/useModelOptions';
import { trialModelOf, trialOptions, useTrialLock } from '../lib/trial';
import { onCoreEvent, useStore } from '../lib/store';
import { shortPath } from '../lib/format';
import { enabledList } from '../lib/tools';
import { ACCESS_OPTIONS, accessOf, accessPatch, type ChatAccess } from '../lib/chatAccess';
import { GenLoginHint, GenMenu, GenPill, genFromText, genPrompt, type GenMode } from '../components/ComposeGen';
import { PICK_MARK, clipRefs, expandPicks, insertPick, pickToken, refToken, splitPicks } from '../lib/pickElement';
import { editsMessage, type PickEdit } from '../components/PickEdits';
import { useChatWeb } from '../lib/chatWeb';
import { PATH_DRAG, chipRange, insertMention, mentionSegments } from '../lib/mentions';
import { ChatSide, ChatSideRail, useChatChanged, useSideExit, useSideWidth, type ChatPane, type SideSplit } from './ChatSide';
import { DictationButton } from '../components/Dictation';
import { PromptImproveButton } from '../components/PromptImprove';
import { usePromptImprovement } from '../lib/usePromptImprovement';
import { TitleSkeleton, useTypedTitle } from '../components/ChatTitle';
import { insertDictation } from '../lib/wav';
import { bridge, cleanErr } from '../lib/api';

const SUGGEST_PROJECT = ['Как устроен этот проект?', 'Где обрабатываются ошибки API?', 'Найди и поправь опечатки в README'];
const SUGGEST_FREE = ['Объясни разницу между rebase и merge', 'Напиши регулярку для email', 'Набросай SQL-миграцию для таблицы заказов'];

const MAX_MB = 20;
const PANE_KEY = 'purpleflow.chatPane';
/** Чаты, где сейчас открыт браузер: он у каждого чата свой и в другие чаты (и после перезапуска) сам не переходит. */
const browserIn = new Set<string>();
/** Вторая половина правой панели — так же: запоминается для всех чатов, кроме браузера (он — в своём чате). */
const SECOND_KEY = 'purpleflow.chatPane2';
const browserBeside = new Set<string>();
/** Как поделена панель (столбцами или строками, доли) — для всех чатов. */
const SPLIT_KEY = 'purpleflow.chatSplit';
const PANES: ChatPane[] = ['session', 'files', 'code', 'git', 'run', 'browser', 'terminal', 'design'];
function readSplit(): SideSplit {
  try {
    const v = JSON.parse(localStorage.getItem(SPLIT_KEY) ?? 'null') as Partial<SideSplit> | null;
    const ratio = Number(v?.ratio);
    return { dir: v?.dir === 'col' ? 'col' : 'row', ratio: ratio >= 0.2 && ratio <= 0.8 ? ratio : 0.5 };
  } catch {
    return { dir: 'row', ratio: 0.5 };
  }
}
const isImage = (f: File) => /^image\/(png|jpe?g|gif|webp|bmp)$/.test(f.type);
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const shownName = (p: string) => baseName(p).replace(/^[a-z0-9]+-/, '');

interface Picked {
  id: string;
  file: File;
  url: string | null;
}

/**
 * Несказанное в поле ввода — у каждого чата своё: ушёл в другой чат (или в дизайн, проекты) и вернулся — текст,
 * вложения, режим «Создать», а у нового чата ещё проект, агент и папки на месте. Ключ — id чата, у нового — 'new'.
 * Живёт, пока открыто окно: вложения — это файлы в памяти. Текст ещё и в localStorage — переживает перезапуск.
 */
interface ComposeDraft {
  original: string | null;
  text: string;
  files: Picked[];
  gen: GenMode | null;
  draft?: NewChatDraft;
  dirs?: string[];
}
const composeDrafts = new Map<string, ComposeDraft>();
const DRAFT_TEXT_KEY = 'purpleflow.chatDraftText';
function storedTexts(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(DRAFT_TEXT_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}
function storeText(key: string, text: string) {
  try {
    const all = storedTexts();
    if (text.trim()) all[key] = text;
    else delete all[key];
    localStorage.setItem(DRAFT_TEXT_KEY, JSON.stringify(all));
  } catch {
    /* хранилище недоступно — черновик живёт только в памяти */
  }
}

type NewChatDraft = {
  projectPath?: string;
  agent: AgentKind;
  model: string;
  effort?: string;
  edits: boolean;
  fullAccess?: boolean;
};

/** Чат с агентом вне конвейера: вопросы по проекту и небольшие правки без плана и ревью. */
export function ChatScreen({
  chatId,
  initialProject,
  initialText,
  embedded = false,
  messageExtra,
  onMessages,
  layout = 'full',
  insert,
  purpose,
  onPinCard,
}: {
  chatId?: string;
  initialProject?: string;
  initialText?: string;
  /** Внутри экрана дизайна: без шапки и правой панели — их место занимает редактор макета. */
  embedded?: boolean;
  /** Под ответом агента — своё (у дизайна: «Отменить правки макета»). */
  messageExtra?: (m: ChatMessage) => ReactNode;
  /** Сообщения чата — когда он загрузился и при каждом изменении (у дизайна: всплывашка с ответом агента над холстом). */
  onMessages?: (messages: ChatMessage[]) => void;
  /**
   * full — лента и поле ввода; feed — только лента; pill — только поле в одну строку: редкое (вложения, папка,
   * картинка, рассуждения) — в меню «+» (у дизайна поле внизу холста, лента — в панели слева).
   */
  layout?: 'full' | 'feed' | 'pill';
  /** Указатели, которые экран вокруг кладёт в поле чипами (у доски: «В чат» на выбранных нодах); n — номер вставки. */
  insert?: { refs: { label: string; full: string }[]; n: number } | null;
  /** Для улучшения промпта: о чём этот чат; по умолчанию встроенный — дизайн. */
  purpose?: 'design' | 'chat';
  /** Чат доски: «На доску» у карточек агента. */
  onPinCard?: (surface: ChatUiSurface) => void;
}) {
  const { state, go } = useStore();
  const settings = state.settings;
  const [chat, setChat] = useState<ChatFile | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(Boolean(chatId));
  // Черновик нового чата: проект, агент, модель и правки до первого сообщения.
  const [draft, setDraft] = useState<NewChatDraft>(() => ({
    projectPath: initialProject,
    agent: settings?.agents.executor ?? 'claude',
    model: '',
    edits: true,
  }));
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [text, setText] = useState(initialText ?? '');
  const [files, setFiles] = useState<Picked[]>([]);
  const sentNew = useRef(false);
  /** Папки для контекста нового чата — до первого сообщения чата ещё нет, они уйдут в createChat. */
  const [draftDirs, setDraftDirs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** Что человек набирает в заголовке: события ответа агента приходят постоянно и иначе затирали бы ввод. */
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  // Название от модели: заглушка, пока думает, потом печать по буквам.
  const typedTitle = useTypedTitle(chat?.title ?? '', chat?.titling);
  const [toTask, setToTask] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Вставка, что была до появления этого поля (поле переехало в панель и обратно), уже в черновике — не повторяем.
  const insertSeen = useRef(insert?.n);
  useEffect(() => {
    if (!insert?.refs.length || insertSeen.current === insert.n) return;
    insertSeen.current = insert.n;
    setText((t) => insert.refs.reduce((acc, r) => insertPick(acc, refToken(r.label, r.full)), t));
    requestAnimationFrame(() => {
      const box = input.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- только новая вставка
  }, [insert?.n]);
  /** Текст из очереди — обратно в поле (поверх уже набранного — над ним). */
  const editInCompose = (t: string) => {
    setText((cur) => (cur.trim() ? `${t}\n${cur}` : t));
    requestAnimationFrame(() => input.current?.focus());
  };
  const mirror = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  // Правая панель запоминается для всех чатов — кроме браузера: он открыт только в своём чате (browserIn).
  const [savedPane, setSavedPane] = useState<ChatPane | null>(() => {
    try {
      const v = localStorage.getItem(PANE_KEY);
      return v === 'session' || v === 'files' || v === 'code' || v === 'git' || v === 'run' || v === 'design' ? v : null;
    } catch {
      return null;
    }
  });
  const [, redrawPane] = useState(0);
  const pane: ChatPane | null = chatId && browserIn.has(chatId) ? 'browser' : savedPane;
  const [savedSecond, setSavedSecond] = useState<ChatPane | null>(() => {
    try {
      const v = localStorage.getItem(SECOND_KEY) as ChatPane | null;
      return v && v !== 'browser' && PANES.includes(v) ? v : null;
    } catch {
      return null;
    }
  });
  const second: ChatPane | null = chatId && browserBeside.has(chatId) ? 'browser' : savedSecond;
  const setSecond = (p: ChatPane | null, { forChat = chatId }: { forChat?: string } = {}) => {
    if (forChat) {
      if (p === 'browser') browserBeside.add(forChat);
      else browserBeside.delete(forChat);
    }
    redrawPane((n) => n + 1);
    if (p === 'browser') return;
    setSavedSecond(p);
    try {
      localStorage.setItem(SECOND_KEY, p ?? '');
    } catch {
      /* без памяти о второй половине */
    }
  };
  const [split, setSplitState] = useState<SideSplit>(readSplit);
  const setSplit = (v: SideSplit) => {
    setSplitState(v);
    try {
      localStorage.setItem(SPLIT_KEY, JSON.stringify(v));
    } catch {
      /* без памяти о раскладке */
    }
  };
  /** Половина, в которой человек работал последней: значок в полосе заменит инструмент в ней. */
  const focusCell = useRef<'a' | 'b'>('a');
  /** remember: false — открыла ссылка, а не человек: для других чатов не запоминаем. */
  const setPane = (p: ChatPane | null, { forChat = chatId, remember = true }: { forChat?: string; remember?: boolean } = {}) => {
    if (forChat) {
      if (p === 'browser') browserIn.add(forChat);
      else browserIn.delete(forChat);
    }
    redrawPane((n) => n + 1);
    if (p === 'browser') return;
    setSavedPane(p);
    if (!remember) return;
    try {
      localStorage.setItem(PANE_KEY, p ?? '');
    } catch {
      /* без памяти о панели */
    }
  };
  /** Инструмент справа из черновика: завести чат (с проектом и папками черновика) и открыть его на этой вкладке. */
  const opening = useRef(false);
  const openDraftPane = async (p: ChatPane) => {
    if (opening.current) return;
    opening.current = true;
    try {
      const created = await bridge.core.createChat(draftDirs.length ? { ...draft, dirs: draftDirs } : draft);
      setPane(p, { forChat: created.id });
      go({ name: 'chat', chatId: created.id });
    } catch (e) {
      setError(cleanErr(e));
    } finally {
      opening.current = false;
    }
  };

  useEffect(() => {
    bridge.core
      .listProjects()
      .then((p) => setProjects(p.filter((x) => x.exists)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!chatId) return;
    let alive = true;
    bridge.core
      .getChat(chatId)
      .then((r) => {
        if (!alive) return;
        setLoading(false);
        if (r) {
          setChat(r.chat);
          setBusy(r.busy);
        } else setError('Чат не найден — возможно, его удалили.');
      })
      .catch((e) => setError(cleanErr(e)));
    const off = onCoreEvent((e) => {
      if (e.type === 'chat.updated' && e.chat.id === chatId) {
        setChat(e.chat);
        setBusy(e.busy);
      }
    });
    return () => {
      alive = false;
      off();
    };
  }, [chatId]);

  // Лента держится у низа, пока человек сам не прокрутил вверх. Чат открывается с последнего сообщения.
  /** Прокручено вверх от последнего сообщения — внизу кнопка «к последнему». */
  const [away, setAway] = useState(false);
  useLayoutEffect(() => {
    stick.current = true;
    setAway(false);
  }, [chatId]);
  useLayoutEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [chat?.messages, busy]);
  // Лента была скрыта (панель чата в «Дизайне» или на доске) или выросла позже (картинки, код, разметка) —
  // при появлении и росте снова к низу, если человек не уходил наверх.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (stick.current && el.clientHeight) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);
  const onScroll = () => {
    const el = list.current;
    if (!el || !el.clientHeight) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setAway(!stick.current);
  };
  const toBottom = () => {
    const el = list.current;
    if (!el) return;
    stick.current = true;
    setAway(false);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };
  // Поле ввода висит поверх ленты: лента прокручивается под ним, а снизу у неё отступ ровно на высоту поля —
  // последнее сообщение всегда можно докрутить выше поля. Поле растёт — лента у низа остаётся у низа.
  const main = useRef<HTMLDivElement>(null);
  const composeWrap = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = composeWrap.current;
    if (!box) return;
    const ro = new ResizeObserver(() => {
      main.current?.style.setProperty('--compose-h', `${box.offsetHeight}px`);
      const el = list.current;
      if (el && stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, []);

  // Поле в одну строку (таблетка): текст перенёсся — таблетка становится двухэтажной: текст на всю ширину, кнопки
  // строкой ниже. Назад — когда текст заметно короче, чем был при переходе (иначе на границе мигало бы туда-сюда).
  const [tall, setTall] = useState(false);
  const tallAt = useRef(0);
  useLayoutEffect(() => {
    if (layout !== 'pill') return;
    const el = input.current;
    if (!el) return;
    if (!text.trim()) {
      setTall(false);
      return;
    }
    if (tall) {
      if (text.length < tallAt.current - 8 && !text.includes('\n')) setTall(false);
      return;
    }
    const cs = getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || 22;
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const prev = el.style.height;
    el.style.height = 'auto';
    // Высота с полями: больше полутора строк — перенёсся.
    const wrapped = el.scrollHeight - pad > line * 1.5;
    el.style.height = prev;
    if (wrapped) {
      tallAt.current = text.length;
      setTall(true);
    }
  }, [text, tall, layout]);

  // Поле ввода растёт по тексту.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    // Высоту меряем через auto, но анимируем от прежней к новой: из auto переход не идёт.
    const prev = el.style.height;
    el.style.height = 'auto';
    const next = `${Math.min(el.scrollHeight, 240)}px`;
    el.style.height = prev;
    void el.offsetHeight;
    el.style.height = next;
    // Длинный текст прокручивается, и у textarea появляется полоса — строки становятся уже. Подложке тот же отступ
    // справа, иначе переносы расходятся и курсор уезжает от текста. Меряем, когда высота уже доросла.
    const gutter = () => {
      const m = mirror.current;
      if (m) m.style.paddingRight = `${Math.max(0, el.offsetWidth - el.clientWidth)}px`;
    };
    gutter();
    el.addEventListener('transitionend', gutter, { once: true });
    return () => el.removeEventListener('transitionend', gutter);
  }, [text, tall]);

  useEffect(() => input.current?.focus(), [chatId]);

  const dirs = chat ? (chat.dirs ?? []) : draftDirs;
  // Макеты, по которым верстают в этом чате (упомянули @файл.pen или вставили блок макета).
  const mockups = chat && !chat.design ? (chat.mockups ?? []) : [];
  const setDirs = (next: string[]) => {
    setError(null);
    if (!chat) return setDraftDirs(next);
    bridge.core.updateChat(chat.id, { dirs: next }).catch((e) => setError(cleanErr(e)));
  };
  const addDirs = (paths: string[]) => {
    const fresh = paths.filter((p) => p && !dirs.includes(p) && p !== projectPath);
    if (fresh.length) setDirs([...dirs, ...fresh]);
  };
  const pickDir = async () => {
    const d = await bridge.pickFolder('Папка для контекста чата');
    if (d) addDirs([d]);
  };
  const addFiles = (list: FileList | File[]) => {
    const all = [...list];
    const big = all.filter((f) => f.size > MAX_MB * 1024 * 1024);
    setError(big.length ? `Файлы больше ${MAX_MB} МБ пропущены: ${big.map((f) => f.name).join(', ')}` : null);
    const ok = all
      .filter((f) => f.size <= MAX_MB * 1024 * 1024)
      .map((f, i) => ({ id: `${Date.now()}-${i}`, file: f, url: isImage(f) ? URL.createObjectURL(f) : null }));
    setFiles((prev) => [...prev, ...ok]);
  };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const pasted = [...(e.clipboardData?.files ?? [])];
      if (pasted.length) {
        e.preventDefault();
        addFiles(pasted);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  // Агент чата мог быть выключен в настройках — отвечает включённый, с моделью по умолчанию (так же решает ядро).
  const enabled = enabledList(settings?.enabledAgents);
  const raw = chat ?? draft;
  const conf = enabled.includes(raw.agent) ? raw : { ...raw, agent: enabled[0], model: '' };
  const access = accessOf(conf);
  const setConf = async (patch: Partial<Pick<ChatFile, 'agent' | 'model' | 'effort' | 'edits' | 'fullAccess'>>) => {
    setError(null);
    if (!chat) return setDraft((d) => ({ ...d, ...patch, ...(patch.agent && patch.model === undefined ? { model: '' } : {}) }));
    try {
      setChat(await bridge.core.updateChat(chat.id, { ...patch, ...(patch.agent && patch.model === undefined ? { model: '' } : {}) }));
    } catch (e) {
      setError(cleanErr(e));
    }
  };

  const queued = Boolean(chat?.messages.some((m) => m.queued));

  // Пробный режим PurpleSchool: прокси пускает только модели программы — у чата с другой моделью ставим пробную.
  const trial = useTrialLock();
  const trialPinned = trial ? (trialModelOf(conf.agent, trial)?.modelName ?? '') : '';
  const offTrial = Boolean(trial && conf.model && conf.model !== trialPinned);
  useEffect(() => {
    if (offTrial) void setConf({ model: trialPinned });
    // setConf пересоздаётся на каждый рендер; достаточно реагировать на смену модели и режима.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offTrial, trialPinned]);

  // Модель по умолчанию — из настроек ролей; поле показывает её, даже когда у чата своей модели нет.
  const [defaultModel, setDefaultModel] = useState<{ agent: AgentKind; model: string } | null>(null);
  useEffect(() => {
    let alive = true;
    bridge.core
      .chatDefaultModel(conf.agent)
      .then((model) => alive && setDefaultModel({ agent: conf.agent, model }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [conf.agent, settings?.models, settings?.agents]);
  // В настройках пусто — модель выбирает CLI; если он уже отвечал этим агентом, показываем, какую выбрал.
  const lastModel =
    chat?.session?.agent === conf.agent ? [...chat.messages].reverse().find((m) => m.role === 'assistant' && m.model)?.model : undefined;
  const fallbackModel = (defaultModel?.agent === conf.agent ? defaultModel.model : '') || lastModel || '';
  const shownModel = conf.model || fallbackModel;

  /** Текст очищается только после ответа ядра — без этого двойной Enter отправил бы сообщение дважды. */
  const sending = useRef(false);
  /** keepDraft — сообщение не из поля (набор правок со страницы): набранное в поле и вложения остаются на месте. */
  const send = async (override?: string, o: { keepDraft?: boolean } = {}): Promise<boolean> => {
    const t = (override ?? text).trim();
    const keep = Boolean(o.keepDraft && override !== undefined);
    // Пока заводится новый чат — второй раз не отправляем (иначе два чата); в существующий — можно сразу следующее.
    if ((!t && (keep || !files.length)) || (sending.current && !chat)) return false;
    // «Создать картинку»: из плашки режима или «/картинка …» в начале сообщения.
    const typed = !gen && override === undefined ? genFromText(t) : null;
    const mode = override === undefined ? (gen ?? typed?.mode ?? null) : null;
    const body = typed ? typed.text : t;
    if (mode && !body.trim()) {
      setError('Опишите, какую картинку нарисовать');
      return false;
    }
    sending.current = true;
    setError(null);
    stick.current = true;
    // Поле — пустое сразу: пока ядро принимает сообщение, человек может набрать следующее, и его нельзя затереть.
    // Не ушло — вернём набранное (если поле так и осталось пустым).
    const sentText = text;
    const sentFiles = files;
    const sentGen = gen;
    if (!keep) {
      setText('');
      setFiles([]);
      setGen(null);
    }
    try {
      const attachments = await Promise.all(
        (keep ? [] : files).map(async (f) => ({ name: f.file.name || 'screenshot.png', data: await agentFileBytes(f.file) })),
      );
      let id = chat?.id;
      if (!id) {
        const created = await bridge.core.createChat(draftDirs.length ? { ...draft, dirs: draftDirs } : draft);
        id = created.id;
      }
      // Элементы страницы: в поле — чипы, агенту — полные описания в конце сообщения.
      const said = expandPicks(body);
      await bridge.core.sendChat(id, mode ? genPrompt(mode, said) : said, attachments);
      if (!keep) for (const f of sentFiles) if (f.url) URL.revokeObjectURL(f.url);
      if (!chat) {
        sentNew.current = true;
        go({ name: 'chat', chatId: id });
      }
      return true;
    } catch (e) {
      setError(cleanErr(e));
      if (override === undefined) {
        if (!liveDraft.current.text.trim()) {
          setText(sentText);
          setOriginal(original);
        }
        setFiles((cur) => (cur.length ? cur : sentFiles));
        setGen((cur) => cur ?? sentGen);
      }
      return false;
    } finally {
      sending.current = false;
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mention.onKeyDown(e)) return;
    // Чип (⌖элемент, @файл, /скилл) стирается целиком — не оставляем огрызок вроде «⌖Прямоугольник «Кнопк».
    const box = e.currentTarget;
    if ((e.key === 'Backspace' || e.key === 'Delete') && box.selectionStart === box.selectionEnd && !e.altKey && !e.metaKey) {
      const r = chipRange(text, box.selectionStart, mention.skillNames, e.key === 'Backspace');
      if (r) {
        e.preventDefault();
        // Пробел после чипа уходит вместе с ним, если перед чипом тоже пробел (или начало строки).
        const end = text[r.end] === ' ' && (r.start === 0 || /\s/.test(text[r.start - 1])) ? r.end + 1 : r.end;
        setText(text.slice(0, r.start) + text.slice(end));
        requestAnimationFrame(() => box.setSelectionRange(r.start, r.start));
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  const makeTask = async () => {
    if (!chat) return;
    setToTask(true);
    setError(null);
    try {
      const d = await bridge.core.chatToTask(chat.id);
      go({ name: 'new', project: d.projectPath || undefined, draft: d });
    } catch (e) {
      setError(cleanErr(e));
    } finally {
      setToTask(false);
    }
  };

  const remove = async () => {
    if (!chat) return;
    if (!confirmDelete) return setConfirmDelete(true);
    await bridge.core.deleteChat(chat.id).catch((e) => setError(cleanErr(e)));
    go({ name: 'chat' });
  };

  const pickProject = async (value: string) => {
    if (value === '__pick') {
      const dir = await bridge.pickFolder('Папка проекта для чата');
      if (dir) setDraft((d) => ({ ...d, projectPath: dir }));
      return;
    }
    setDraft((d) => ({ ...d, projectPath: value || undefined }));
  };

  const [branchVersion, setBranchVersion] = useState(0);
  const changed = useChatChanged(chat, busy, branchVersion);
  const side = useSideWidth();
  const messages = chat?.messages ?? [];
  // На вопросы агента отвечают, пока после них нет сообщения человека.
  const lastUser = messages.reduce((at, m, i) => (m.role === 'user' ? i : at), -1);
  const empty = !loading && messages.length === 0;
  const pill = layout === 'pill';
  // Очередь и фоновые команды — над полем ввода, где бы оно ни стояло: в чате, в панели «Чат» или на холсте.
  const queueBar = chat ? (
    <QueueBar
      chatId={chat.id}
      messages={messages}
      onEdit={(m) => {
        // Сообщение из очереди убираем, чтобы не ушло дважды.
        void bridge.core
          .unqueueChat(chat.id, m.id)
          .then(() => editInCompose(m.text))
          .catch((e) => setError(cleanErr(e)));
      }}
    />
  ) : null;
  const bgBar = <BgBar messages={messages} />;
  const onMessagesRef = useRef(onMessages);
  onMessagesRef.current = onMessages;
  const loadedMessages = chat?.messages;
  useEffect(() => {
    if (loadedMessages) onMessagesRef.current?.(loadedMessages);
  }, [loadedMessages]);
  const projectPath = chat ? chat.projectPath : draft.projectPath;
  const modelOptions = useModelOptions(projectPath);
  /** Режим «Создать»: следующее сообщение — явная просьба сгенерировать картинку. */
  const [gen, setGen] = useState<GenMode | null>(null);
  const signedIn = Boolean(state.settings?.account);
  /** Без входа «Создать» не включает режим, а показывает подсказку войти; повторное нажатие показывает её заново. */
  const [loginHint, setLoginHint] = useState(0);
  useEffect(() => {
    if (signedIn) setLoginHint(0);
  }, [signedIn]);
  const startGen = (kind: GenMode['kind']) => {
    if (!signedIn) {
      setLoginHint((n) => n + 1);
      return;
    }
    setGen({ kind, model: '', ratio: '' });
    requestAnimationFrame(() => input.current?.focus());
  };
  /** «+» вместо отдельных кнопок — там, где для них нет места: таблетка на холсте и поле в панели «Чат». */
  const plus = (
    <ComposePlus
      locked={!signedIn}
      onFiles={() => fileInput.current?.click()}
      onFolder={() => void pickDir()}
      onImage={() => startGen('image')}
    />
  );
  const mention = useMentions({ text, setText, input, projectPath, onCommand: startGen });
  const typedImage = genFromText(text);
  const promptPurpose = gen || typedImage ? 'image' : (purpose ?? (embedded ? 'design' : 'chat'));
  const improveChatPrompt = async (value: string, requestId: string) => {
    const body = typedImage?.text ?? value;
    const prefix = value.slice(0, value.length - body.length);
    const rewritten = prefix + (await bridge.core.improvePrompt(body, promptPurpose, requestId));
    const references = (draft: string) =>
      [
        ...new Set(
          mentionSegments(draft, mention.skillNames)
            .filter((part) => part.kind)
            .map((part) => part.text),
        ),
      ]
        .sort()
        .join('\n');
    if (Boolean(genFromText(rewritten)) !== Boolean(typedImage) || references(value) !== references(rewritten)) {
      throw new Error('В улучшенном запросе изменились команды или упоминания. Исходный текст сохранён.');
    }
    return rewritten;
  };
  // Черновик поля — свой у каждого чата (см. composeDrafts). Лента без поля («Дизайн» слева) его не трогает.
  const improvement = usePromptImprovement({
    text,
    setText,
    input,
    purpose: promptPurpose,
    scope: chatId,
    setError,
    rewrite: improveChatPrompt,
  });
  const { original, setOriginal } = improvement;
  const draftKey = chatId ?? 'new';
  const liveDraft = useRef<ComposeDraft>({ text, original, files, gen });
  liveDraft.current = { text, original, files, gen, ...(chatId ? {} : { draft, dirs: draftDirs }) };
  const firstDraft = useRef(true);
  /** Набранное — в localStorage сразу (переживает перезапуск, а не только переход в другой чат). */
  useEffect(() => {
    if (layout !== 'feed') storeText(draftKey, text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  useLayoutEffect(() => {
    if (layout === 'feed') return;
    const first = firstDraft.current;
    firstDraft.current = false;
    if (draftKey === 'new') sentNew.current = false;
    const saved = composeDrafts.get(draftKey);
    const storedText = storedTexts()[draftKey];
    // Текст, с которым чат открыли нарочно (initialText), важнее отложенного.
    if (!(first && initialText)) {
      setOriginal(saved?.original ?? null);
      setText(saved?.text ?? storedText ?? '');
      setFiles(saved?.files ?? []);
      setGen(saved?.gen ?? null);
      // Новый чат открыли из проекта — его проект важнее отложенного черновика.
      if (saved?.draft && !(first && initialProject && saved.draft.projectPath !== initialProject)) {
        setDraft(saved.draft);
        if (saved.dirs) setDraftDirs(saved.dirs);
      }
    }
    return () => {
      const d = liveDraft.current;
      const empty = !d.text.trim() && !d.files.length && !d.gen;
      // Новый чат только что ушёл первым сообщением — следующий новый начинается с чистого листа.
      if ((empty && !d.draft) || (draftKey === 'new' && sentNew.current)) composeDrafts.delete(draftKey);
      else composeDrafts.set(draftKey, d);
      storeText(draftKey, d.text);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);
  /** Файл или папка из вкладки «Файлы»: «@путь» в поле ввода, курсор — после него. */
  const mentionPath = (rel: string) => {
    const el = input.current;
    const r = insertMention(text, el && document.activeElement === el ? el.selectionStart : text.length, rel);
    setText(r.text);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(r.caret, r.caret);
    });
  };
  /** Набор правок со страницы (вкладка «Браузер»): агенту одним сообщением, элементы — чипами. */
  const sendEdits = (edits: PickEdit[]) => send(editsMessage(edits, pickToken), { keepDraft: true });
  const projectOptions = useMemo(() => {
    const paths = projects.map((p) => p.path);
    if (draft.projectPath && !paths.includes(draft.projectPath)) paths.unshift(draft.projectPath);
    return paths;
  }, [projects, draft.projectPath]);
  // Без проекта (или пока чат грузится) вкладок «Код», «Git» и «Запуск» нет — панель закрыта.
  const usable = (p: ChatPane | null) => ((p === 'code' || p === 'git' || p === 'run') && !chat?.projectPath ? null : p);
  // Первой половины нет, а вторая есть (например, первая без проекта недоступна) — вторая становится единственной.
  const firstPane = usable(pane);
  const secondPane = usable(second) === firstPane ? null : usable(second);
  const sidePane: ChatPane | null = firstPane ?? secondPane;
  const sideSecond: ChatPane | null = firstPane ? secondPane : null;
  /**
   * Значок в полосе или ⌘1…⌘8: открытый инструмент — закрыть (его половина уходит), иначе открыть; ⌥ — рядом,
   * второй половиной. Панель уже поделена — новый инструмент встаёт в половину, где человек работал последней.
   */
  const togglePane = (p: ChatPane, beside: boolean) => {
    if (p === sidePane) {
      if (sideSecond) {
        setPane(sideSecond);
        setSecond(null);
      } else setPane(null);
    } else if (p === sideSecond) setSecond(null);
    else if (!sidePane) setPane(p);
    else if (beside && !sideSecond) setSecond(p);
    else if (sideSecond && (beside || focusCell.current === 'b')) setSecond(p);
    else setPane(p);
  };
  /** Показать инструмент (ссылка, «Открыть браузер»): уже открыт в любой половине — ничего не трогаем. */
  const showPane = (p: ChatPane, o?: { remember?: boolean }) => {
    if (p !== sidePane && p !== sideSecond) setPane(p, o);
  };
  // Агент открыл вкладку в браузере чата (webview) — показываем её.
  // Счётчик — у каждого чата свой: перешли в чат, где агент открывал вкладки раньше, — это не новая вкладка,
  // и закрытый браузер открываться не должен. Сравниваем только в пределах одного чата.
  const webChat = chat?.id ?? '';
  const agentOpened = useChatWeb(webChat).agentOpened;
  const seenOpened = useRef({ chat: webChat, n: agentOpened });
  useEffect(() => {
    const seen = seenOpened.current;
    if (seen.chat === webChat && agentOpened > seen.n) showPane('browser');
    seenOpened.current = { chat: webChat, n: agentOpened };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentOpened, webChat]);
  // Ссылка на файл в карточке агента: вкладка «Файлы» с этим файлом на нужной строке.
  const [reveal, setReveal] = useState<{ path: string; line?: number; n: number } | null>(null);
  const openFile = (path: string, line?: number) => {
    setReveal({ path, line, n: Date.now() });
    showPane('files', { remember: false });
  };
  // Закрытая панель ещё доигрывает анимацию, прежде чем уступить место полосе.
  const [shownPane, closingPane] = useSideExit(sidePane);
  const toolOk = (a: AgentKind) => Boolean(state.tools?.[a]?.path && !state.tools[a].error);

  return (
    <div className={`screen chat-screen ${embedded ? 'is-embedded' : ''}`}>
      {!embedded && (
        <header className="chat-head">
          <div className="chat-head-title">
            {chat?.titling && titleDraft === null ? (
              <TitleSkeleton wide />
            ) : chat ? (
              <input
                className="chat-title"
                value={titleDraft ?? typedTitle}
                aria-label="Название чата"
                onFocus={() => setTitleDraft(chat.title)}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={(e) => {
                  const title = e.target.value;
                  setTitleDraft(null);
                  setChat({ ...chat, title });
                  bridge.core.updateChat(chat.id, { title }).catch((err) => setError(cleanErr(err)));
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
            ) : (
              <h1 className="chat-title">Новый чат</h1>
            )}
          </div>
          <div className="chat-head-actions">
            {chat ? (
              <span className="chat-project" title={projectPath ?? 'Чат без проекта: агент работает во временной папке чата'}>
                <FolderOpen size={14} /> <span>{projectPath ? baseName(projectPath) : 'Без проекта'}</span>
              </span>
            ) : (
              <Select<string>
                className="chat-project-pick"
                ariaLabel="Проект"
                icon={<FolderOpen size={14} />}
                value={draft.projectPath ?? ''}
                minWidth={320}
                onChange={(val) => void pickProject(val)}
                options={[
                  { value: '', label: 'Без проекта', hint: 'Обычный чат, агент не видит код' },
                  ...projectOptions.map((p) => ({ value: p, label: baseName(p), hint: shortPath(p) })),
                  { value: '__pick', label: 'Выбрать папку…', icon: <FolderPlus size={14} /> },
                ]}
              />
            )}
            {chat && (
              <>
                <span className="chat-head-end">
                  <Button
                    tone="ghost"
                    icon={<ListTodo size={15} />}
                    busy={toTask}
                    disabled={busy || !messages.length}
                    onClick={() => void makeTask()}
                    title="Сформулировать задачу по переписке и открыть её в «Новой задаче»"
                  >
                    Сделать задачей
                  </Button>
                  <Button
                    tone={confirmDelete ? 'danger' : 'quiet'}
                    icon={<Trash2 size={15} />}
                    title="Удалить чат"
                    onClick={() => void remove()}
                    onBlur={() => confirmDelete && setTimeout(() => setConfirmDelete(false), 150)}
                  >
                    {confirmDelete ? 'Удалить?' : undefined}
                  </Button>
                </span>
              </>
            )}
          </div>
        </header>
      )}

      <div className={`chat-body ${chat && !embedded ? 'has-side' : ''}`}>
        <div className="chat-main" ref={main}>
          <div className="chat-list" ref={list} onScroll={onScroll} hidden={layout === 'pill'}>
            <div className="chat-feed">
              {loading && (
                <div className="center">
                  <span className="spinner big" />
                </div>
              )}
              {empty && (
                <div className="chat-empty">
                  <h2>{projectPath ? `Спросите о ${baseName(projectPath)}` : 'О чём поговорим?'}</h2>
                  <p>
                    {projectPath
                      ? access === 'full'
                        ? 'Агент видит проект и работает без песочницы: правки, коммиты, процессы — по вашей просьбе, без плана, ревью и приёмки.'
                        : access === 'edits'
                          ? 'Агент видит проект и может вносить небольшие правки по вашей просьбе — без плана, ревью и приёмки. Для заметных изменений заведите задачу.'
                          : 'Агент видит проект, но только читает файлы.'
                      : 'Обычный чат с моделью. Выберите проект сверху, чтобы агент видел код.'}
                  </p>
                  <div className="chat-suggest">
                    {(projectPath ? SUGGEST_PROJECT : SUGGEST_FREE).map((s) => (
                      <button key={s} className="chip" onClick={() => void send(s)}>
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {messages.map((m, i) =>
                m.role === 'user' ? (
                  // Сообщения в очереди — не в ленте, а тонкой полоской над полем ввода.
                  m.queued ? null : (
                    <UserMessage key={m.id} m={m} skills={mention.skillNames} />
                  )
                ) : (
                  <Fragment key={m.id}>
                    <AssistantMessage
                      m={m}
                      answerable={i > lastUser}
                      onAnswer={(t) => void send(t)}
                      chatId={chat?.id}
                      onOpenFile={embedded ? undefined : openFile}
                      onPinCard={onPinCard}
                      onAllowMcp={(t, always) =>
                        chat && void bridge.core.allowChatMcp(chat.id, { ...t, always }).catch((e) => setError(cleanErr(e)))
                      }
                      onPermission={(rid, a) => (chat ? bridge.core.answerChatPermission(chat.id, rid, a) : Promise.resolve())}
                      onGrantFull={
                        access === 'edits' && chat
                          ? () => void bridge.core.grantChatFullAccess(chat.id).catch((e) => setError(cleanErr(e)))
                          : undefined
                      }
                    />
                    {messageExtra?.(m)}
                  </Fragment>
                ),
              )}
            </div>
          </div>
          {away && layout !== 'pill' && (
            <button
              type="button"
              className="chat-down"
              title="К последнему сообщению"
              aria-label="К последнему сообщению"
              onClick={toBottom}
            >
              <ArrowDown size={16} />
            </button>
          )}

          <div className="chat-compose-wrap" ref={composeWrap} hidden={layout === 'feed'}>
            {error && <p className="chat-error">{error}</p>}
            {loginHint > 0 && <GenLoginHint key={loginHint} onClose={() => setLoginHint(0)} />}
            <BalanceStrip />
            {layout !== 'feed' && bgBar}
            {layout !== 'feed' && queueBar}
            <form
              className={`chat-compose ${pill ? 'is-pill' : ''} ${pill && tall ? 'is-tall' : ''}`}
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                // Файл или папка из вкладки «Файлы» — упоминание, а не вложение.
                const rel = e.dataTransfer.getData(PATH_DRAG);
                if (rel) return mentionPath(rel);
                // Папки с диска — в контекст чата целиком, остальное — вложениями.
                const plain: File[] = [];
                const folders: string[] = [];
                for (const item of [...e.dataTransfer.items]) {
                  const file = item.getAsFile();
                  if (!file) continue;
                  if (item.webkitGetAsEntry()?.isDirectory) folders.push(bridge.pathForFile(file));
                  else plain.push(file);
                }
                if (folders.length) addDirs(folders);
                if (plain.length) addFiles(plain);
              }}
            >
              {mention.menu}
              {(files.length > 0 || dirs.length > 0 || mockups.length > 0) && (
                <div className="chat-files">
                  {mockups.map((m) => (
                    <span key={m} className="chat-file is-mockup" title={`Макет — агент верстает по нему (только чтение): ${m}`}>
                      <PenTool size={14} />
                      <span>{baseName(m)}</span>
                      <button
                        type="button"
                        aria-label={`Отключить макет ${baseName(m)}`}
                        onClick={() =>
                          chat &&
                          bridge.core.updateChat(chat.id, { mockups: mockups.filter((x) => x !== m) }).catch((e) => setError(cleanErr(e)))
                        }
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                  {dirs.map((d) => (
                    <span key={d} className="chat-file is-dir" title={d}>
                      <Folder size={14} />
                      <span>{baseName(d)}</span>
                      <button
                        type="button"
                        aria-label={`Убрать папку ${baseName(d)} из контекста`}
                        onClick={() => setDirs(dirs.filter((x) => x !== d))}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                  {files.map((f) => (
                    <span key={f.id} className="chat-file">
                      {f.url ? <img src={f.url} alt="" /> : <FileText size={14} />}
                      <span>{f.file.name || 'скриншот'}</span>
                      <button type="button" aria-label="Убрать" onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))}>
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              {gen && <GenPill mode={gen} onChange={setGen} onClose={() => setGen(null)} />}
              <div className="chat-compose-row">
                {pill && plus}
                <div className="compose-field">
                  {/* Подложка с тем же текстом: «/скилл» и «@путь» в ней — чипы; сам textarea прозрачный поверх. */}
                  <div className="compose-mirror" ref={mirror} aria-hidden>
                    {mentionSegments(text, mention.skillNames).map((seg, i) =>
                      seg.kind === 'pick' ? (
                        // Знак ⌖ занимает своё место в тексте, но виден вместо него значок — курсор не съезжает.
                        <span key={i} className="compose-chip is-pick">
                          <span className="pick-ico">{PICK_MARK}</span>
                          {seg.text.slice(PICK_MARK.length)}
                        </span>
                      ) : seg.kind ? (
                        <span key={i} className={`compose-chip is-${seg.kind}`}>
                          {seg.text}
                        </span>
                      ) : (
                        <span key={i}>{seg.text}</span>
                      ),
                    )}
                    {/* Пустая строка в конце текста иначе не занимает высоту. */}
                    {'\u200b'}
                  </div>
                  <textarea
                    ref={input}
                    rows={1}
                    value={text}
                    placeholder={
                      gen
                        ? 'Опишите картинку: что на ней, стиль, текст…'
                        : pill
                          ? busy
                            ? 'Агент работает — уточнение уйдёт следом'
                            : 'Опишите правку… @ — файл, / — скилл'
                          : busy
                            ? 'Агент отвечает — можно дописать уточнение, оно уйдёт следующим'
                            : conf.edits && projectPath
                              ? 'Спросите или попросите правку… @ — файл, / — скилл'
                              : projectPath
                                ? 'Напишите сообщение… @ — файл, / — скилл'
                                : 'Напишите сообщение… / — скилл'
                    }
                    onChange={(e) => {
                      setText(e.target.value);
                      mention.onInput();
                    }}
                    onSelect={mention.onCaret}
                    onPaste={(e) => {
                      // Скопированный блок макета (⌘C на холсте) — чипом-указателем, а не JSON-ом.
                      // Блоки макета (⌘C в «Дизайне»): один или несколько — чипом на каждый.
                      const refs = clipRefs(e.clipboardData.getData('text/plain'));
                      if (!refs.length) return;
                      e.preventDefault();
                      const box = e.currentTarget;
                      const a = box.selectionStart;
                      const b = box.selectionEnd;
                      const before = text.slice(0, a);
                      const after = text.slice(b);
                      const tokens = refs.map((r) => refToken(r.label, r.full)).join(' ');
                      const insert = `${before && !/\s$/.test(before) ? ' ' : ''}${tokens}${/^\s/.test(after) ? '' : ' '}`;
                      setText(before + insert + after);
                      requestAnimationFrame(() => box.setSelectionRange(a + insert.length, a + insert.length));
                    }}
                    onKeyDown={onKey}
                    onScroll={(e) => mirror.current && (mirror.current.scrollTop = e.currentTarget.scrollTop)}
                  />
                </div>
              </div>
              <div className="chat-compose-bar">
                {!pill && embedded && plus}
                {!pill && !embedded && (
                  <>
                    <button type="button" className="chat-attach" aria-label="Прикрепить файлы" onClick={() => fileInput.current?.click()}>
                      <Paperclip size={16} />
                      <span className="compose-tip" role="tooltip">
                        <strong>Прикрепить файлы</strong>
                        <span>Файлы и картинки. Картинку можно вставить из буфера.</span>
                      </span>
                    </button>
                    <button type="button" className="chat-attach" aria-label="Добавить папку в контекст" onClick={() => void pickDir()}>
                      <FolderPlus size={16} />
                      <span className="compose-tip" role="tooltip">
                        <strong>Добавить папку</strong>
                        <span>Агент сможет читать её файлы. Папку можно перетащить в поле.</span>
                      </span>
                    </button>
                    {/* Создать — не вложение: отдельная таблетка после разделителя. */}
                    <span className="chat-compose-sep" aria-hidden />
                    <GenMenu onPick={startGen} locked={!signedIn} />
                  </>
                )}
                <input
                  ref={fileInput}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    if (e.target.files) addFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <Select<ChatAccess>
                  className={`chat-mode is-${access}`}
                  ariaLabel="Режим"
                  title="Что агенту можно в этом чате"
                  icon={access === 'read' ? <Eye size={14} /> : access === 'edits' ? <Pencil size={14} /> : <ShieldOff size={14} />}
                  value={access}
                  minWidth={300}
                  disabled={busy}
                  onChange={(a) => a !== access && void setConf(accessPatch(a))}
                  options={ACCESS_OPTIONS}
                />
                <AgentModelPicker
                  agents={enabled}
                  agent={conf.agent}
                  model={conf.model}
                  fallback={fallbackModel}
                  options={trial ? trialOptions(enabled, trial) : modelOptions}
                  missing={(a) => !toolOk(a)}
                  disabled={busy}
                  effort={conf.effort ?? ''}
                  onEffort={(effort) => void setConf({ effort })}
                  onPick={(agent, model) => void setConf(agent === conf.agent ? { model } : { agent, model })}
                />
                <span className="chat-compose-end">
                  <PromptImproveButton improvement={improvement} disabled={!(original ?? typedImage?.text ?? text).trim()} />
                  <DictationButton
                    onText={(t) => {
                      const el = input.current;
                      setText((prev) => insertDictation(prev, t, el?.selectionStart ?? prev.length).value);
                      el?.focus();
                    }}
                  />
                  {busy && (
                    <button
                      type="button"
                      className="chat-send is-stop"
                      title={queued ? 'Остановить ответ — сообщения из очереди уйдут сразу' : 'Остановить ответ'}
                      onClick={() => chat && bridge.core.stopChat(chat.id).catch(() => {})}
                    >
                      <Square size={13} />
                    </button>
                  )}
                  {(!busy || text.trim() || files.length > 0) && (
                    <button
                      type="submit"
                      className="chat-send"
                      disabled={!text.trim() && !files.length}
                      aria-label={busy ? 'В очередь: уйдёт после ответа' : 'Отправить'}
                      title={busy ? 'В очередь: уйдёт после ответа' : undefined}
                    >
                      <ArrowUp size={16} />
                    </button>
                  )}
                </span>
              </div>
            </form>
          </div>
        </div>
        {chat && shownPane && !embedded && (
          <ChatSide
            chat={chat}
            busy={busy}
            branchVersion={branchVersion}
            onBranchChange={() => setBranchVersion((v) => v + 1)}
            closing={closingPane}
            pane={shownPane}
            second={shownPane === sidePane ? sideSecond : null}
            split={split}
            onSplit={setSplit}
            onSecond={(p) => setSecond(p)}
            onFocusCell={(c) => (focusCell.current = c)}
            onWiden={side.ensure}
            model={shownModel}
            onSendEdits={sendEdits}
            onRef={(r) => {
              setText((t) => insertPick(t, refToken(r.label, r.full)));
              requestAnimationFrame(() => {
                const box = input.current;
                if (!box) return;
                box.focus();
                box.setSelectionRange(box.value.length, box.value.length);
              });
            }}
            onMention={mentionPath}
            onPane={setPane}
            reveal={reveal}
            onRevealed={() => setReveal(null)}
            width={side.width}
            onResize={side.startResize}
            onResetWidth={side.reset}
          />
        )}
        {/* Полоса значков — всегда справа; выбранный инструмент открывается слева от неё. */}
        {chat && !embedded && (
          <ChatSideRail chat={chat} changed={changed} active={sidePane} second={sideSecond} onOpen={setPane} onToggle={togglePane} />
        )}
        {/* Черновик с проектом: инструменты справа доступны сразу — значок заводит чат и открывает его на этой вкладке
            (например, «Макет» — выбрать блок, который верстать, ещё до первого сообщения). */}
        {!chat && !embedded && draft.projectPath && (
          <ChatSideRail chat={draftRailChat(draft.projectPath)} changed={null} active={null} onOpen={(p) => p && void openDraftPane(p)} />
        )}
      </div>
    </div>
  );
}

/**
 * Очередь — одна и та же полоска над полем ввода в чате, «Дизайне» и на доске:
 * одно сообщение — строкой с действиями; несколько — «N сообщений в очереди» и начало первого, по нажатию
 * раскрывается список, где у каждого: отправить сейчас (прервать текущий ответ), изменить (вернуть текст в поле), убрать.
 */
function QueueBar({ chatId, messages, onEdit }: { chatId: string; messages: ChatMessage[]; onEdit: (m: ChatMessage) => void }) {
  const [open, setOpen] = useState(false);
  const queued = messages.filter((m) => m.role === 'user' && m.queued);
  const many = queued.length > 1;
  // Осталось одно — снова одной строкой; когда наберётся несколько, список снова свёрнут.
  useEffect(() => {
    if (!many) setOpen(false);
  }, [many]);
  if (!queued.length) return null;
  const count =
    queued.length === 1 ? '1 сообщение в очереди' : `${queued.length} ${queued.length < 5 ? 'сообщения' : 'сообщений'} в очереди`;
  const text = (m: ChatMessage) => {
    const files = m.attachments?.length ?? 0;
    const shown = splitPicks(m.text).text.replace(/\s+/g, ' ').trim();
    return (
      <span className="chat-queue-text" title={m.text}>
        {files > 0 && (
          <span className="chat-queue-files">
            <Paperclip size={11} /> {files}
          </span>
        )}
        {shown || (files ? 'Вложения' : '')}
      </span>
    );
  };
  const acts = (m: ChatMessage) => {
    const files = m.attachments?.length ?? 0;
    return (
      <span className="chat-queue-acts">
        <button
          type="button"
          aria-label="Отправить сейчас"
          title="Отправить сейчас — текущий ответ остановится"
          onClick={() => void bridge.core.stopChat(chatId, m.id).catch(() => {})}
        >
          <CornerDownLeft size={14} />
        </button>
        <button
          type="button"
          aria-label="Изменить"
          title={files ? 'С вложениями не изменить — уберите и отправьте заново' : 'Изменить — вернуть текст в поле ввода'}
          disabled={files > 0}
          onClick={() => onEdit(m)}
        >
          <Pencil size={13} />
        </button>
        <button
          type="button"
          aria-label="Убрать из очереди"
          title="Убрать из очереди"
          onClick={() => void bridge.core.unqueueChat(chatId, m.id).catch(() => {})}
        >
          <X size={14} />
        </button>
      </span>
    );
  };
  return (
    <div className={`chat-queue ${open ? 'is-open' : ''}`} role="group" aria-label="Очередь сообщений">
      {many ? (
        <button
          type="button"
          className="chat-queue-head"
          aria-expanded={open}
          title={open ? 'Свернуть очередь' : 'Показать все сообщения в очереди'}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="chat-queue-count">{count}</span>
          {!open && text(queued[0])}
          <ChevronDown size={15} className="chat-queue-chev" aria-hidden />
        </button>
      ) : (
        <div className="chat-queue-row">
          <span className="chat-queue-count">{count}</span>
          {text(queued[0])}
          {acts(queued[0])}
        </div>
      )}
      {many && open && (
        <ul className="chat-queue-list" aria-label="Сообщения в очереди">
          {queued.map((m) => (
            <li key={m.id} className="chat-queue-row">
              <Clock size={12} className="chat-queue-ico" aria-hidden />
              {text(m)}
              {acts(m)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Сколько идёт: 0:42, 12:05, 1:02:13. */
function elapsed(from: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(from)) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * Что агент запустил в фоне и что ещё идёт (сборка, тесты, сервер): полоской рядом с очередью, с таймером.
 * Одна — строкой; несколько — «Выполняется 2 команды», по нажатию список. «Вывод» открывает файл, куда пишет команда.
 */
function BgBar({ messages }: { messages: ChatMessage[] }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const running = messages.filter((m) => m.pending).flatMap((m) => (m.bg ?? []).filter((t) => t.state === 'running'));
  const many = running.length > 1;
  useEffect(() => {
    if (!running.length) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [running.length]);
  useEffect(() => {
    if (!many) setOpen(false);
  }, [many]);
  if (!running.length) return null;
  const commands = running.every((t) => t.type === 'local_bash' || !t.type);
  const n = running.length;
  const noun = commands
    ? n % 10 === 1 && n % 100 !== 11
      ? 'команда'
      : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)
        ? 'команды'
        : 'команд'
    : n % 10 === 1 && n % 100 !== 11
      ? 'фоновая задача'
      : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)
        ? 'фоновые задачи'
        : 'фоновых задач';
  const row = (t: ChatBgTask, head?: string) => (
    <>
      {head ? (
        <span className="chat-queue-count">{head}</span>
      ) : (
        <LoaderCircle size={12} className="chat-tool-spin chat-queue-ico" aria-hidden />
      )}
      <span className="chat-queue-text" title={t.command ?? t.text}>
        {t.text}
      </span>
      <span className="chat-bg-time">{elapsed(t.startedAt, now)}</span>
      {t.output && (
        <span className="chat-queue-acts">
          <button
            type="button"
            aria-label="Вывод команды"
            title={`Открыть вывод: ${t.output}`}
            onClick={() => void bridge.openPath(t.output!)}
          >
            <FileOutput size={13} />
          </button>
        </span>
      )}
    </>
  );
  return (
    <div className={`chat-queue chat-bg ${open ? 'is-open' : ''}`} role="group" aria-label="Выполняется в фоне">
      {many ? (
        <button
          type="button"
          className="chat-queue-head"
          aria-expanded={open}
          title={open ? 'Свернуть' : 'Показать всё, что выполняется'}
          onClick={() => setOpen((v) => !v)}
        >
          <LoaderCircle size={13} className="chat-tool-spin" aria-hidden />
          <span className="chat-queue-count">
            Выполняется {n} {noun}
          </span>
          {!open && <span className="chat-queue-text">{running[0].text}</span>}
          <ChevronDown size={15} className="chat-queue-chev" aria-hidden />
        </button>
      ) : (
        <div className="chat-queue-row">
          <LoaderCircle size={13} className="chat-tool-spin" aria-hidden />
          {row(running[0], commands ? 'Выполняется' : 'В фоне')}
        </div>
      )}
      {many && open && (
        <ul className="chat-queue-list" aria-label="Фоновые задачи">
          {running.map((t) => (
            <li key={t.id} className="chat-queue-row">
              {row(t)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function UserMessage({ m, skills }: { m: ChatMessage; skills: ReadonlySet<string> }) {
  // Раздел с полными описаниями элементов — для агента; в пузыре — только чипы.
  const shown = splitPicks(m.text);
  return (
    <div className="chat-msg is-user">
      {m.attachments?.length ? (
        <div className="chat-msg-files">
          {m.attachments.map((f) => (
            <button key={f} className="chat-file" title={f} onClick={() => void bridge.openPath(f)}>
              <FileText size={13} />
              <span>{shownName(f)}</span>
            </button>
          ))}
        </div>
      ) : null}
      {m.text && (
        <p>
          {/* «/скилл», «@путь» и элементы страницы — чипами, как в поле ввода; описания элементов — в подсказке. */}
          {mentionSegments(shown.text, skills).map((seg, i) =>
            seg.kind === 'pick' ? (
              <span key={i} className="msg-chip is-pick" title={shown.details.get(seg.text.slice(PICK_MARK.length))}>
                <span className="pick-ico">{PICK_MARK}</span>
                {seg.text.slice(PICK_MARK.length)}
              </span>
            ) : seg.kind ? (
              <span key={i} className={`msg-chip is-${seg.kind}`}>
                {seg.text}
              </span>
            ) : (
              <span key={i}>{seg.text}</span>
            ),
          )}
        </p>
      )}
    </div>
  );
}

/** «+» у узкого поля (на холсте и в панели «Чат»): вложения, папка и картинка — одним меню над полем. Рассуждения — в меню модели. */
function ComposePlus({
  locked,
  onFiles,
  onFolder,
  onImage,
}: {
  locked: boolean;
  onFiles: () => void;
  onFolder: () => void;
  onImage: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useOutside(open, [box], () => setOpen(false));
  const act = (f: () => void) => () => {
    setOpen(false);
    f();
  };
  return (
    <span className="compose-plus" ref={box}>
      <button
        type="button"
        className={`chat-attach compose-plus-btn ${open ? 'is-open' : ''}`}
        aria-label="Вложения и настройки"
        aria-expanded={open}
        title="Файлы, папка, картинка"
        onClick={() => setOpen(!open)}
      >
        <Plus size={17} />
      </button>
      {open && (
        <div className="compose-plus-menu" role="menu" aria-label="Вложения и настройки">
          <button type="button" role="menuitem" onClick={act(onFiles)}>
            <Paperclip size={14} /> Прикрепить файлы
          </button>
          <button type="button" role="menuitem" onClick={act(onFolder)}>
            <FolderPlus size={14} /> Добавить папку в контекст
          </button>
          <button type="button" role="menuitem" onClick={act(onImage)}>
            {locked ? <Lock size={14} /> : <ImagePlus size={14} />} Картинка
            {locked && <small>нужен вход в PurpleSchool</small>}
          </button>
        </div>
      )}
    </span>
  );
}

/** Чат-заготовка для полосы инструментов в черновике: проект выбран, сообщений ещё нет. */
function draftRailChat(projectPath: string): ChatFile {
  return { id: '', title: '', projectPath, agent: 'claude', messages: [], createdAt: '', updatedAt: '' } as unknown as ChatFile;
}
