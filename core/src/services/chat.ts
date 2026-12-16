// Чат: разговор с агентом вне конвейера — потоковый ответ, очередь сообщений, правки проекта, «Сделать задачей».
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emptyUsage, type AgentResult, type AgentStep } from '../agents/common.js';
import { isImageFile } from '../files.js';
import { failureOf } from '../failure.js';
import { Git } from '../git.js';
import { imageDataUrl, writeFiles } from './attachments.js';
import { chatDrewImages, mentionsReference, refsBlock, uploadRefs } from './mediarefs.js';
import { mockupBlock, mockupMcp, mockupsIn } from './mockups.js';
import type { Kernel } from '../kernel.js';
import { resolveForge } from '../forge.js';
import { killGroup } from '../proc.js';
import { writeAtomic } from '../store.js';
import { trace } from '../trace.js';
import { applyStep, partsText, settleParts, type ChatAnswer } from '../chatparts.js';
import type {
  AgentKind,
  ChatFile,
  ChatFileContent,
  ChatGitStatus,
  ChatPrDraft,
  ChatMessage,
  ChatPart,
  ChatSkill,
  ChatSummary,
  DiffFile,
  NextPartDraft,
  PreviewState,
} from '../types.js';
import { effortFor, enabledAgent } from '../types.js';
import { AGY_PROXY_DEFAULT_MODEL, type AgyPermissionAnswer } from '../agents/agy.js';
import { PROXY_DEFAULT_MODEL } from '../agents/opencode.js';
import { agentModel, service, serviceAgent } from './agents.js';
import { findMentions, listSkills, mentionsBlock, walkDirs, walkFiles } from './mentions.js';
import { launchPreview, stopPreview } from './preview.js';
import { chatBrowser, closeChatBrowser } from './chatbrowser.js';
import { appMcp } from './appmcp.js';
import { UI_IMAGE_NAME, uiMcp, uiTurns } from './uimcp.js';
import type { ExtraMcp } from '../agents/common.js';
import { CANVAS_MCP_NAME, DESIGN_MCP_NAME, canvasEndpoint, designEndpoint } from '../designbridge.js';
import { canvasSummary } from '../canvasSummary.js';
import { staleNodes } from '../canvasStale.js';
import { getProjectConfig, knowledgeOf } from './projects.js';
import { multiRepoOf } from './repos.js';

/**
 * Чат — обычный разговор с claude или codex вне конвейера: вопросы по проекту и небольшие правки,
 * которым не нужны план, ревью и приёмка. Каждый ход — запуск CLI, контекст держит его сессия.
 */

/** Сколько последних сообщений пересказать, если сессии CLI нет (сменили агента). */
const HISTORY = 12;
/** Как часто отправлять в окно ответ, который ещё пишется. */
const FLUSH_MS = 120;
/**
 * Сжатие контекста — один долгий запрос к модели без событий: CLI молчит, пока не придёт пересказ. Обычно это минута-
 * три; если запрос оборвался по дороге (прокси, сеть), CLI ждёт до общего таймаута агента — полчаса с плашкой
 * «Сжимаю…». Столько молчания при сжатии — сбой: ход останавливаем и говорим, что делать.
 */
export const compactWatch = { limitMs: 10 * 60_000 };
export const COMPACT_STUCK =
  'Сжатие контекста не закончилось за 10 минут — запрос к модели, похоже, оборвался. Отправьте сообщение ещё раз: сжатие начнётся заново. Если переписка очень большая, дешевле начать новый чат.';

const chatsDir = (k: Kernel) => path.join(k.opts.dataDir, 'chats');
const chatFile = (k: Kernel, id: string) => path.join(chatsDir(k), `${id}.json`);
/** Вложения и рабочая папка чата без проекта. */
const chatFilesDir = (k: Kernel, id: string) => path.join(chatsDir(k), id);
/** Копии картинок из карточек ui_show. */
const chatUiImagesDir = (k: Kernel, id: string) => path.join(chatFilesDir(k, id), 'ui');
const group = (id: string) => `chat:${id}`;

/** Запросы разрешений agy, которые ждут ответа человека: чат → id запроса → ответ (expired — ход кончился без ответа). */
const asks = new Map<string, Map<string, (a: AgyPermissionAnswer | 'expired') => void>>();

/** Ответ человека на запрос разрешения agy в «Правках». */
export function answerChatPermission(id: string, requestId: string, answer: AgyPermissionAnswer): void {
  const r = asks.get(id)?.get(requestId);
  if (!r) throw new Error('Запрос уже не ждёт ответа');
  r(answer);
}

/** Чат, по которому идёт ход: одна копия в памяти, чтобы сообщения в очередь и правки настроек не затирались сохранениями хода. */
const live = new WeakMap<Kernel, Map<string, ChatFile>>();
const liveOf = (k: Kernel) => {
  let m = live.get(k);
  if (!m) live.set(k, (m = new Map()));
  return m;
};

/** Агент сейчас отвечает в чате, который работает в этой папке. */
export function chatBusyIn(k: Kernel, dir: string): boolean {
  const want = path.resolve(dir);
  return [...liveOf(k).values()].some((c) => k.chatBusy.has(c.id) && !!c.projectPath && path.resolve(c.projectPath) === want);
}

/** Чаты, которым сейчас придумывается название. */
const titlingNow = new Set<string>();

function read(k: Kernel, id: string): ChatFile | null {
  const cur = liveOf(k).get(id);
  if (cur) return cur;
  try {
    const chat = JSON.parse(fs.readFileSync(chatFile(k, id), 'utf8')) as ChatFile;
    // Ответ, который писался при закрытии приложения, уже не допишется.
    if (!k.chatBusy.has(id))
      for (const m of chat.messages)
        if (m.pending) {
          Object.assign(m, { pending: false, stopped: true });
          // Приложение закрыли посреди хода — фоновые задачи того агента уже не идут.
          for (const t of m.bg ?? []) if (t.state === 'running') t.state = 'stopped';
        }
    // Название придумывалось, когда приложение закрыли, — заглушка не должна висеть вечно.
    if (chat.titling && !titlingNow.has(id)) delete chat.titling;
    return chat;
  } catch {
    return null;
  }
}

function must(k: Kernel, id: string): ChatFile {
  const c = read(k, id);
  if (!c) throw new Error('Чат не найден');
  return c;
}

/** Удалённые чаты: ход, который ещё доигрывает, не должен воскресить файл. */
const deleted = new Set<string>();

function save(k: Kernel, chat: ChatFile) {
  if (deleted.has(chat.id)) return;
  chat.updatedAt = new Date().toISOString();
  writeAtomic(chatFile(k, chat.id), JSON.stringify(chat, null, 2));
  k.emit({ type: 'chat.updated', chat: structuredClone(chat), busy: k.chatBusy.has(chat.id) });
}

/** Строка чата в истории: last — итог последнего ответа агента. */
export function chatSummary(c: ChatFile, busy: boolean): ChatSummary {
  const answer = [...c.messages].reverse().find((m) => m.role === 'assistant' && !m.pending);
  const last = answer ? (answer.error || answer.stopped ? 'error' : 'ok') : null;
  return {
    id: c.id,
    title: c.title,
    projectPath: c.projectPath,
    agent: c.agent,
    updatedAt: c.updatedAt,
    activeAt: [...c.messages].reverse().find((m) => m.role === 'user')?.at ?? c.createdAt ?? c.updatedAt,
    busy,
    last,
    ...(c.titling ? { titling: true } : {}),
    ...(c.design ? { design: { file: c.design.file, ...(fs.existsSync(c.design.file) ? {} : { missing: true }) } } : {}),
    ...(c.canvas ? { canvas: { file: c.canvas.file, ...(fs.existsSync(c.canvas.file) ? {} : { missing: true }) } } : {}),
  };
}

export function listChats(k: Kernel): ChatSummary[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(chatsDir(k)).filter((f) => f.endsWith('.json'));
  } catch {
    /* чатов ещё нет */
  }
  return files
    .map((f) => read(k, f.slice(0, -5)))
    .filter((c): c is ChatFile => Boolean(c))
    .map((c) => chatSummary(c, k.chatBusy.has(c.id)))
    .sort((a, b) => b.activeAt.localeCompare(a.activeAt));
}

export function getChat(k: Kernel, id: string): { chat: ChatFile; busy: boolean } | null {
  const chat = read(k, id);
  return chat ? { chat, busy: k.chatBusy.has(id) } : null;
}

/**
 * Уровень рассуждений новой сессии дизайна, если не выбран: на high модель думала по 20–110 с на шаг, и всё
 * её рассуждение оставалось в контексте. Для правки макета инструментами хватает medium; в чате его можно поднять.
 */
export const DESIGN_EFFORT = 'medium';

export async function createChat(
  k: Kernel,
  o: {
    projectPath?: string;
    agent?: AgentKind;
    model?: string;
    effort?: string;
    edits?: boolean;
    fullAccess?: boolean;
    dirs?: string[];
    /** Сессия дизайна: макет .pen. Проект — тот, в чьей папке лежит файл (иначе без проекта). */
    designFile?: string;
    /** Сессия доски: файл .canvas. Проект — как у дизайна. */
    canvasFile?: string;
  },
): Promise<ChatFile> {
  const now = new Date().toISOString();
  const agent = o.agent ?? (await serviceAgent(k));
  let projectPath = o.projectPath?.trim() || undefined;
  if (projectPath && !fs.existsSync(projectPath)) throw new Error('Папка проекта не найдена');
  const designFile = o.designFile ? path.resolve(o.designFile) : undefined;
  if (designFile) {
    if (!designFile.toLowerCase().endsWith('.pen')) throw new Error('Макет — файл .pen');
    if (!fs.existsSync(designFile)) throw new Error('Файл макета не найден');
    if (projectPath && !isInside(designFile, projectPath)) projectPath = undefined;
  }
  const canvasFile = !designFile && o.canvasFile ? path.resolve(o.canvasFile) : undefined;
  if (canvasFile) {
    if (!canvasFile.toLowerCase().endsWith('.canvas')) throw new Error('Доска — файл .canvas');
    if (!fs.existsSync(canvasFile)) throw new Error('Файл доски не найден');
    if (projectPath && !isInside(canvasFile, projectPath)) projectPath = undefined;
  }
  const sessionFile = designFile ?? canvasFile;
  const chat: ChatFile = {
    id: `chat-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    title: sessionFile ? path.basename(sessionFile, path.extname(sessionFile)) : 'Новый чат',
    projectPath,
    agent,
    model: o.model ?? '',
    effort: effortFor(agent, o.effort ?? (sessionFile ? DESIGN_EFFORT : undefined)),
    edits: o.edits ?? true,
    ...((o.edits ?? true) && o.fullAccess ? { fullAccess: true } : {}),
    ...(o.dirs?.length ? { dirs: contextDirs(o.dirs, projectPath) } : {}),
    ...(designFile ? { design: { file: designFile } } : {}),
    ...(canvasFile ? { canvas: { file: canvasFile } } : {}),
    // Дизайн и доска до первого запроса зовутся по файлу; по первому запросу модель даёт название по задаче.
    ...(sessionFile ? { autoTitle: true } : {}),
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  fs.mkdirSync(chatsDir(k), { recursive: true });
  save(k, chat);
  return chat;
}

/** Название, агент, модель и правки. Смена агента или правок начинает новую сессию — история уйдёт пересказом. */
export function updateChat(
  k: Kernel,
  id: string,
  patch: Partial<Pick<ChatFile, 'title' | 'agent' | 'model' | 'effort' | 'edits' | 'fullAccess' | 'dirs' | 'mockups' | 'contextLimit'>>,
): ChatFile {
  const chat = must(k, id);
  if (patch.mockups !== undefined) {
    const m = patch.mockups.filter((f) => /\.pen$/i.test(f) && fs.existsSync(f));
    chat.mockups = m.length ? m : undefined;
  }
  if (patch.dirs !== undefined) {
    const dirs = contextDirs(patch.dirs, chat.projectPath);
    chat.dirs = dirs.length ? dirs : undefined;
  }
  if (patch.title !== undefined) {
    chat.title = patch.title.trim().slice(0, 120) || chat.title;
    // Переименовал человек — модель название больше не трогает.
    chat.autoTitle = undefined;
    delete chat.titling;
    titlingNow.delete(id);
  }
  if (patch.agent && patch.agent !== chat.agent) chat.agent = patch.agent;
  if (patch.model !== undefined) chat.model = patch.model.trim();
  // 0 — снова «как в CLI»; меньше 20 тыс. агенту не хватит даже на системный промпт с инструментами.
  if (patch.contextLimit !== undefined)
    chat.contextLimit = patch.contextLimit > 0 ? Math.max(CONTEXT_LIMIT_MIN, Math.round(patch.contextLimit)) : undefined;
  // '' — снова «как в CLI»; уровень, которого новый агент не знает, сбрасывается.
  if (patch.effort !== undefined) chat.effort = patch.effort || undefined;
  chat.effort = effortFor(chat.agent, chat.effort);
  // Правила чата уходят в начале сессии: «только чтение» в ней осталось бы и после включения правок — и наоборот.
  const access = (c: Pick<ChatFile, 'edits' | 'fullAccess'>) => (c.edits ? (c.fullAccess ? 'full' : 'edits') : 'read');
  const was = access(chat);
  if (patch.edits !== undefined) chat.edits = patch.edits;
  if (patch.fullAccess !== undefined) chat.fullAccess = patch.fullAccess || undefined;
  // Полный доступ — только поверх правок.
  if (!chat.edits) chat.fullAccess = undefined;
  if (access(chat) !== was) chat.session = undefined;
  save(k, chat);
  return chat;
}

/**
 * Папки для контекста: только существующие абсолютные каталоги, без повторов и без папки проекта —
 * она у агента и так рабочая. Ошибка — если человек добавил то, что папкой не является.
 */
export function contextDirs(dirs: string[], projectPath?: string): string[] {
  const out: string[] = [];
  for (const raw of dirs) {
    const d = raw.trim();
    if (!d) continue;
    if (!path.isAbsolute(d)) throw new Error(`Нужен полный путь к папке: ${d}`);
    let st: fs.Stats;
    try {
      st = fs.statSync(d);
    } catch {
      throw new Error(`Папка не найдена: ${d}`);
    }
    if (!st.isDirectory()) throw new Error(`Это не папка: ${d}`);
    const norm = path.resolve(d);
    if (projectPath && path.resolve(projectPath) === norm) continue;
    if (!out.includes(norm)) out.push(norm);
  }
  return out;
}

/** Папки чата в промпте хода: пути, чтобы агент знал, где искать. Удалённые с диска — пропускаем. */
/** Остальные репозитории проекта из нескольких репозиториев — абсолютные пути; у обычного проекта пусто. */
function projectMembers(k: Kernel, projectPath: string | undefined): string[] {
  if (!projectPath) return [];
  const multi = multiRepoOf(projectPath, getProjectConfig(k, projectPath)?.multiRepo);
  return multi ? multi.repos.map((rel) => path.join(multi.root, rel)) : [];
}

function membersBlock(members: string[], edits: boolean): string {
  return members.length
    ? `\n\nПроект состоит из нескольких репозиториев: рабочая папка — основной, остальные ниже. Это части одного проекта — ищи, читай${
        edits ? ' и правь' : ''
      } в них наравне с основным:\n${members.map((d) => `- ${d}`).join('\n')}`
    : '';
}

function dirsBlock(dirs: string[]): string {
  return dirs.length
    ? `\n\nПапки, добавленные в контекст чата (читай их, когда нужно для ответа; меняй только по прямой просьбе):\n${dirs.map((d) => `- ${d}`).join('\n')}`
    : '';
}

export async function deleteChat(k: Kernel, id: string): Promise<void> {
  deleted.add(id);
  liveOf(k).delete(id);
  await killGroup(group(id));
  await stopPreview(k, id);
  await closeChatBrowser(k, id, chatFilesDir(k, id)).catch(() => undefined);
  k.chatBusy.delete(id);
  fs.rmSync(chatFile(k, id), { force: true });
  fs.rmSync(chatFilesDir(k, id), { recursive: true, force: true });
  k.emit({ type: 'chat.deleted', chatId: id });
}

export async function stopChat(k: Kernel, id: string, first?: string): Promise<void> {
  // «Отправить сейчас» у сообщения из очереди: оно уходит следующим, остальные ждут своей очереди за ним.
  const chat = first ? liveOf(k).get(id) : undefined;
  const m = chat?.messages.find((x) => x.id === first && x.queued);
  if (chat && m)
    chat.messages = [...chat.messages.filter((x) => x !== m && !x.queued), m, ...chat.messages.filter((x) => x !== m && x.queued)];
  await killGroup(group(id));
}

/** Изменённые файлы рабочей копии с временем изменения — сравнить до и после хода. */
async function snapshot(git: Git, dir: string): Promise<Map<string, number>> {
  const files = await git.dirtyFiles(dir).catch(() => [] as string[]);
  const out = new Map<string, number>();
  for (const f of files) {
    const p = f.replace(/^"|"$/g, '').split(' -> ').pop()!;
    let t = -1;
    try {
      t = fs.statSync(path.join(dir, p)).mtimeMs;
    } catch {
      /* удалён */
    }
    out.set(p, t);
  }
  return out;
}

function systemPrompt(k: Kernel, chat: ChatFile, cwd: string): string {
  const where = chat.projectPath
    ? `Ты работаешь в проекте ${chat.projectPath} — это рабочая папка.`
    : `Проекта нет: рабочая папка ${cwd} — временная папка этого чата.`;
  const rules = !chat.edits
    ? 'Режим только чтения: файлы не меняй, команды, которые что-то меняют, не запускай. Если нужна правка — предложи её текстом или посоветуй завести задачу в PurpleFlow.'
    : chat.fullAccess
      ? 'Режим полного доступа: можно менять файлы, работать с git (коммиты, ветки), управлять процессами и запускать любые команды — но только когда человек об этом просит. Делай ровно то, что попросили, не трогай лишнего; коммиты, пуш и остановку процессов — только по прямой просьбе. В конце коротко перечисли, что сделал.'
      : 'Тебе можно менять файлы проекта, но только когда человек об этом просит. Это небольшие задачи без плана и ревью: делай ровно то, что попросили, не трогай лишнего и не делай коммитов. Git на запись, остановка процессов и файлы вне проекта в этом режиме закрыты песочницей — если без них не обойтись, скажи, что нужен режим «Полный доступ». В конце коротко перечисли, что изменил.';
  let s = `Ты — ассистент в чате PurpleFlow. ${where} ${rules} Отвечай по-русски, по делу, в Markdown.`;
  // После сжатия контекста пути вложений из ранних сообщений теряются, а системный промпт остаётся: без этой строки агент
  // искал скриншоты по всему диску (find /).
  s += `\n\nФайлы, которые человек прикладывает к сообщениям (скриншоты, документы), лежат в ${path.join(chatFilesDir(k, chat.id), 'files')}: потерял путь вложения — смотри там, не ищи по диску.`;
  if (chat.design) s += `\n\n${designBlock(k, chat.design.file, Boolean(designEndpoint(chat.id, 'x', chat.design.file)))}`;
  if (chat.canvas) s += `\n\n## Сессия доски\n\nДоска этой сессии — файл ${chat.canvas.file}.\n\n${k.prompts.raw('chat-canvas.md')}`;
  if (chat.projectPath) {
    const kn = knowledgeOf(k, chat.projectPath);
    const lessons = kn.lessons?.map((l) => `- ${l.text}`).join('\n');
    if (kn.profile) s += `\n\n## Профиль проекта\n\n${kn.profile.trim()}`;
    if (lessons) s += `\n\n## Уроки прошлых прогонов\n\n${lessons}`;
  }
  return s;
}

/** Инструменты MCP доски (app/src/main/canvasMcp.ts): вызываются без подтверждения. */
export const CANVAS_TOOL_NAMES = [
  'canvas_overview',
  'canvas_get',
  'canvas_add',
  'canvas_update',
  'canvas_remove',
  'canvas_mark_built',
  'canvas_proto_kit',
  'canvas_questions',
];

/** Сводка доски в ход: какая она сейчас (человек мог переложить её между ходами). Не прочлась — ничего. */
function canvasBlock(file: string, root?: string): string {
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { nodes?: unknown; edges?: unknown };
    const stale = staleNodes(doc, file, root);
    return `\n\n## Доска сейчас\n\n${canvasSummary(doc, { name: path.basename(file), max: 6000, stale })}`;
  } catch {
    return '';
  }
}

/** Инструменты MCP дизайна (см. app/src/main/design.ts): вызываются без подтверждения. */
export const DESIGN_TOOL_NAMES = [
  'design_overview',
  'design_variable',
  'design_themes',
  'design_lint',
  'design_image',
  'design_export',
  'design_code',
  'design_tokens',
  'design_assets',
  'design_compare',
  'design_check',
  'design_component',
  'design_execute',
];

/** Блок системного промпта сессии дизайна: что за макет и как его править. live — редактор доступен (есть мост MCP). */
function designBlock(k: Kernel, file: string, live: boolean): string {
  const head = `## Сессия дизайна\n\nЧеловек работает с макетом ${file}.`;
  if (!live) return `${head} Редактор сейчас недоступен: файл не правь, читай его (формат .pen — JSON) и отвечай по нему.`;
  return `${head}\n\n${k.prompts.raw('chat-design.md')}`;
}

/** Без сессии CLI (первый ход на этом агенте) — пересказ последних сообщений. */
function historyBlock(messages: ChatMessage[]): string {
  const prev = messages.filter((m) => !m.pending && (m.text.trim() || m.error)).slice(-HISTORY);
  if (!prev.length) return '';
  const lines = prev.map((m) => `${m.role === 'user' ? 'Человек' : 'Ассистент'}: ${m.text.trim().slice(0, 4000) || '(без ответа)'}`);
  return `Предыдущая переписка в этом чате:\n\n${lines.join('\n\n')}\n\n---\n\n`;
}

// Метка времени с номером: два файла с одним именем в одном сообщении не затирают друг друга.
const saveAttachments = (k: Kernel, id: string, files: { name: string; data: Uint8Array }[]): string[] =>
  writeFiles(path.join(chatFilesDir(k, id), 'files'), files, (i) => `${Date.now().toString(36)}-${i}`);

/**
 * Сообщение человека. Если агент свободен — сразу ход; если отвечает — сообщение встаёт в очередь и уходит своим ходом,
 * когда агент ответит на предыдущее: по одному, по порядку. «Прервать и отправить» — это stopChat: ход обрывается,
 * следующее из очереди уходит.
 */
export async function sendChat(k: Kernel, id: string, text: string, files: { name: string; data: Uint8Array }[] = []): Promise<void> {
  if (!text.trim() && !files.length) throw new Error('Пустое сообщение');
  const chat = must(k, id);
  const attachments = saveAttachments(k, id, files);
  const first = !chat.messages.some((m) => m.role === 'user');
  chat.messages.push({
    id: crypto.randomUUID(),
    role: 'user',
    at: new Date().toISOString(),
    text: text.trim(),
    attachments: attachments.length ? attachments : undefined,
    queued: true,
  });
  let naming = false;
  // Дизайн и доска: первый запрос — название по задаче, а до ответа модели остаётся имя файла, не обрезок сообщения.
  if ((chat.design || chat.canvas) && chat.autoTitle && first && text.trim()) {
    if (k.opts.chatTitles !== false) {
      chat.titling = true;
      titlingNow.add(id);
      naming = true;
    }
  } else if (chat.title === 'Новый чат' && text.trim()) {
    chat.title = text.trim().replace(/\s+/g, ' ').slice(0, 60);
    chat.autoTitle = true;
    // Название — сразу, отдельным быстрым запросом по первому сообщению, параллельно с ответом агента.
    // Пока модель думает, на месте названия заглушка, без мелькания текста.
    if (k.opts.chatTitles !== false) {
      chat.titling = true;
      titlingNow.add(id);
      naming = true;
    }
  }
  save(k, chat);
  if (naming) void nameChat(k, id, chat.title).catch(() => undefined);
  if (k.chatBusy.has(id)) return;
  await drive(k, chat);
}

/**
 * Разрешить codex инструмент MCP, в котором он отказал (codex exec не умеет спросить человека),
 * и попросить повторить вызов. always — на весь чат, иначе только на следующий ход. Песочница файлов не меняется.
 */
export async function allowChatMcp(k: Kernel, id: string, t: { server: string; tool: string; always?: boolean }): Promise<void> {
  const chat = must(k, id);
  const tool = { server: t.server, tool: t.tool };
  const has = (l?: { server: string; tool: string }[]) => l?.some((x) => x.server === tool.server && x.tool === tool.tool);
  if (t.always) {
    if (!has(chat.mcpAllow)) chat.mcpAllow = [...(chat.mcpAllow ?? []), tool];
  } else if (!has(chat.mcpOnce)) chat.mcpOnce = [...(chat.mcpOnce ?? []), tool];
  save(k, chat);
  await sendChat(k, id, `Разрешаю вызов ${tool.server} · ${tool.tool} — повтори его.`);
}

/** Агент сам говорит, что нужен полный доступ: правила режима правок просят его назвать режим «Полный доступ». */
const ASKS_FULL_ACCESS = /полн\S* доступ/i;

/**
 * Ход упёрся в ограничения правок. По выводу команды это видно не всегда: codex (0.172) отказ песочницы
 * не присылает событием command_execution — только текстом ответа. Поэтому ещё и по просьбе агента в тексте.
 */
export function needsFullAccess(parts: ChatPart[]): boolean {
  return parts.some((p) => (p.kind === 'tool' && p.sandboxDenied) || (p.kind === 'text' && ASKS_FULL_ACCESS.test(p.text)));
}

/**
 * Песочница правок не пустила команду: включить чату полный доступ и попросить повторить.
 * Смена режима начинает новую сессию — переписка уйдёт агенту пересказом.
 */
export async function grantChatFullAccess(k: Kernel, id: string): Promise<void> {
  if (k.chatBusy.has(id)) throw new Error('Агент отвечает — дайте доступ после ответа');
  updateChat(k, id, { edits: true, fullAccess: true });
  await sendChat(k, id, 'Включил полный доступ — повтори то, что не пустила песочница.');
}

/** Самый маленький «Максимальный контекст»: меньше агенту не хватит даже на системный промпт с инструментами. */
export const CONTEXT_LIMIT_MIN = 20_000;

/** Агенты, которых PurpleFlow сам просит сжать контекст командой /compact (кнопка и порог перед ходом). */
const COMPACTS = new Set<string>(['claude', 'agy']);

/**
 * Сжать контекст сессии claude (/compact): переписка остаётся, агент помнит её в пересказе, окно освобождается.
 * Ответом — уведомление о сжатии; сообщения, присланные во время сжатия, уходят следующим ходом.
 */
export async function compactChat(k: Kernel, id: string): Promise<void> {
  const chat = must(k, id);
  if (!COMPACTS.has(chat.agent) || chat.session?.agent !== chat.agent)
    throw new Error(
      COMPACTS.has(chat.agent) ? 'Сжимать пока нечего — сессия начнётся с первым сообщением' : `${chat.agent} сжимает контекст сам`,
    );
  if (k.chatBusy.has(id)) throw new Error('Агент отвечает — сожмите контекст после ответа');
  await drive(k, chat, true);
}

/**
 * С какого контекста сессию «Дизайна» сжимать перед следующим сообщением. Каждый шаг агента — весь контекст заново:
 * на 250 тыс. токенов шаг шёл ~27 с против ~5 с в начале, а пауза дольше жизни кэша (5 минут) пересылала его целиком.
 * Дизайн копит контекст быстро — скриншоты и ответы инструментов; окно в 1 млн токенов само сжатие не запустит.
 * 120 тыс. оказалось мало: сжатие шло уже после нескольких небольших правок и стирало подробности работы.
 */
export const DESIGN_COMPACT_AT = 200_000;

/** Порог сжатия из настроек моделей: тыс. токенов, 0 — не сжимать. */
export function designCompactAt(s: { designCompactK?: number }): number {
  const k = s.designCompactK;
  if (k === 0) return Infinity;
  return typeof k === 'number' && k > 0 ? k * 1000 : DESIGN_COMPACT_AT;
}

/**
 * Сжать перед ходом, если последний ответ оставил контекст больше порога:
 * - agy с «Максимальным контекстом» — своей настройки порога у agy нет, сжимаем мы (с запасом: ход добавит своё);
 * - сессия «Дизайна» у claude — свой порог (designCompactAt) или «Максимальный контекст» чата.
 * claude, codex и opencode в обычном чате сжимают сами — им порог передан при запуске.
 */
export function needsCompact(chat: ChatFile, at = DESIGN_COMPACT_AT): boolean {
  if (chat.session?.agent !== chat.agent) return false;
  // Последний ответ, а не последний с числом: у ответа-сжатия числа может не быть — иначе сжимали бы каждый ход.
  const last = [...chat.messages].reverse().find((m) => m.role === 'assistant' && !m.queued);
  const used = last?.info?.context ?? 0;
  if (chat.agent === 'agy') return Boolean(chat.contextLimit) && used > chat.contextLimit! * AGY_MARGIN;
  if (!chat.design || chat.agent !== 'claude') return false;
  return used > (chat.contextLimit ?? at);
}

/** agy сжимаем заранее: на этой доле порога — следующий ход его не перескочит. */
const AGY_MARGIN = 0.85;

/** Окно модели из последнего ответа, который его сообщил. */
function lastWindow(chat: ChatFile): number | undefined {
  return [...chat.messages].reverse().find((m) => m.role === 'assistant' && m.info?.contextWindow)?.info?.contextWindow;
}

/** Ходы чата, пока есть очередь; compact — сначала сжать контекст. */
async function drive(k: Kernel, chat: ChatFile, compact = false): Promise<void> {
  const id = chat.id;
  k.chatBusy.add(id);
  liveOf(k).set(id, chat);
  try {
    if (compact) await turn(k, chat, [], true);
    // Пока есть очередь — ход за ходом, по одному сообщению: каждое — отдельная просьба, и агент отвечает на каждую,
    // а не на всё разом (раньше накопленные уходили одним ходом, и агент путал, что к чему).
    for (;;) {
      const next = chat.messages.find((m) => m.queued);
      if (!next || !liveOf(k).has(id)) break;
      if (needsCompact(chat, designCompactAt(k.opts.getSettings()))) await turn(k, chat, [], true);
      await turn(k, chat, [next]);
    }
  } finally {
    k.chatBusy.delete(id);
    if (liveOf(k).get(id) === chat) {
      liveOf(k).delete(id);
      save(k, chat);
    }
  }
}

/** Убрать сообщение из очереди, пока оно не ушло агенту. */
export function unqueueChat(k: Kernel, id: string, messageId: string): ChatFile {
  const chat = must(k, id);
  const m = chat.messages.find((x) => x.id === messageId);
  if (!m?.queued) throw new Error('Сообщение уже ушло агенту');
  chat.messages = chat.messages.filter((x) => x.id !== messageId);
  save(k, chat);
  return chat;
}

/**
 * Один ход: сообщения человека из очереди и ответ агента. Ответ приходит событиями chat.updated по мере генерации.
 * compact — служебный ход без сообщений человека: /compact в текущей сессии claude.
 */
async function turn(k: Kernel, chat: ChatFile, batch: ChatMessage[], compact = false): Promise<void> {
  const id = chat.id;
  const first = compact ? chat.messages.length : chat.messages.indexOf(batch[0]);
  const prevMessages = chat.messages.slice(0, first).filter((m) => !m.queued);
  for (const m of batch) m.queued = undefined;
  // Отправленное встаёт перед ответом, а ещё ждущие в очереди — после него: они уйдут следующими ходами.
  const waiting = chat.messages.filter((m) => m.queued);
  chat.messages = [...chat.messages.filter((m) => !batch.includes(m) && !m.queued), ...batch];
  const attachments = batch.flatMap((m) => m.attachments ?? []);
  const lastAnswer = [...prevMessages].reverse().find((m) => m.role === 'assistant');
  const said = batch
    .map((m) => m.text.trim())
    .filter(Boolean)
    .join('\n\n');
  const text = (lastAnswer?.stopped ? 'Я прервал твой предыдущий ответ.\n\n' : '') + said;
  const at = () => new Date().toISOString();
  const answer: ChatMessage = { id: crypto.randomUUID(), role: 'assistant', at: at(), text: '', parts: [], pending: true };
  chat.messages.push(answer, ...waiting);
  save(k, chat);

  // Шаги ответа копятся здесь и уходят в окно не чаще FLUSH_MS.
  const acc: ChatAnswer = { parts: [] };
  const parts = acc.parts;
  /** Карточка под ответом, если картинку попросили, а рисовать нечем (нет входа или картинки выключены). */
  let offer: 'signup' | 'enable' | null = null;
  let timer: NodeJS.Timeout | null = null;
  const sync = () => {
    answer.parts = structuredClone(parts);
    answer.text = partsText(parts);
    if (acc.model) answer.model = acc.model;
    if (acc.turns != null) answer.turns = acc.turns;
    if (acc.durationMs != null) answer.durationMs = acc.durationMs;
    if (acc.info) answer.info = structuredClone(acc.info);
    if (acc.bg) answer.bg = structuredClone(acc.bg);
  };
  const flush = () => {
    timer = null;
    sync();
    save(k, chat);
  };
  // Промежуточная запись по таймеру: исключение из setTimeout роняет ядро целиком. Итог хода сохранится (или сообщит об ошибке) в конце.
  const flushLater = () => {
    try {
      flush();
    } catch (e) {
      trace('chat: flush', e);
    }
  };
  // Сторож сжатия: началось — заводим, пришло любое следующее событие — снимаем.
  let compactTimer: NodeJS.Timeout | null = null;
  let compactStuck = false;
  const onStep = (st: AgentStep) => {
    if (compactTimer) clearTimeout(compactTimer);
    compactTimer = null;
    if (st.kind === 'notice' && st.key === 'compact' && st.text.startsWith('Сжимаю')) {
      st = { ...st, since: new Date().toISOString() };
      compactTimer = setTimeout(() => {
        compactStuck = true;
        void killGroup(group(id));
      }, compactWatch.limitMs);
    }
    applyStep(acc, st);
    if (!timer) timer = setTimeout(flushLater, FLUSH_MS);
  };
  /** Сразу в окно: карточка запроса не должна ждать следующего куска ответа. */
  const flushNow = () => {
    if (timer) clearTimeout(timer);
    flush();
  };

  let res: AgentResult;
  let changed: string[] | undefined;
  try {
    const s = k.opts.getSettings();
    // Агент чата мог быть выключен в настройках — отвечает включённый, со своей моделью по умолчанию.
    const agent = enabledAgent(s, chat.agent);
    const tools = await k.tools([agent]);
    // Сессия дизайна без проекта работает в папке макета — рядом его картинки.
    const board = chat.design?.file ?? chat.canvas?.file;
    const cwd = chat.projectPath ?? (board ? path.dirname(board) : path.join(chatFilesDir(k, id), 'work'));
    fs.mkdirSync(cwd, { recursive: true });
    // Что изменилось за ход — только для чата с правками в git-репозитории.
    const git =
      !compact && chat.projectPath && chat.edits && (await k.hasTool('git')) ? new Git((await k.tools(['git'])).git, k.opts.env) : null;
    const repo = git && chat.projectPath && (await git.isRepo(chat.projectPath)) ? chat.projectPath : null;
    const before = git && repo ? await snapshot(git, repo) : null;

    const session = chat.session?.agent === agent ? chat.session.id : undefined;
    // Браузер для агента (pw): открывает ядро, экран — во вкладке «Браузер» чата.
    const browser = compact
      ? null
      : await chatBrowser(k, { id, dir: chatFilesDir(k, id), text: said, readOnly: !chat.edits }).catch(() => null);
    // Картинки через MCP PurpleSchool — включены в настройках аккаунта; умеют подключать его claude и codex.
    const media = !compact && s.media && (agent === 'claude' || agent === 'codex') ? s.media : undefined;
    // Картинок нет, а человек просит нарисовать — под ответом карточка: войти в PurpleSchool или включить картинки.
    if (!compact && !media && s.mediaOffer && wantsImage(said)) offer = s.mediaOffer;
    // Приложение проекта: агент поднимает его инструментами (сам — нет: песочница не даст занять порт).
    const app = !compact && chat.projectPath ? await appMcp(k, id).catch(() => null) : null;
    // Карточки интерфейса (кнопки, формы, графики): ядро кладёт их в этот ответ.
    const ui = compact ? null : await uiMcp(k, id).catch(() => null);
    if (ui)
      uiTurns.set(id, {
        cwd,
        images: chatUiImagesDir(k, id),
        put: (surface, uid) => {
          onStep({ kind: 'ui', id: uid, surface });
          flushNow();
        },
      });
    const sys =
      systemPrompt(k, chat, cwd) +
      (browser ? `\n${browser.block}` : '') +
      (app ? `\n\n${k.prompts.raw('chat-app.md')}` : '') +
      (media ? `\n\n${k.prompts.raw('chat-media.md')}` : '');
    const images = attachments.filter(isImageFile);
    const others = attachments.filter((f) => !isImageFile(f));
    let prompt = (session ? '' : historyBlock(prevMessages)) + (text.trim() || 'Посмотри вложения.');
    // Макеты: упомянутые (@файл.pen, блок «⌖» с путём) и приложенные — к макетам чата; читать их — инструментами.
    if (!chat.design && !compact) {
      const found = mockupsIn(said, cwd, attachments).filter((f) => !(chat.mockups ?? []).includes(f));
      if (found.length) {
        chat.mockups = [...(chat.mockups ?? []), ...found];
        save(k, chat);
      }
    }
    const mockups = chat.design || compact ? [] : (chat.mockups ?? []).filter((f) => fs.existsSync(f));
    const plainOthers = others.filter((f) => !/\.pen$/i.test(f));
    if (plainOthers.length) prompt += `\n\nПрикреплённые файлы (открой и прочитай):\n${plainOthers.map((f) => `- ${f}`).join('\n')}`;
    // Фото как референсы generate_image: сервер берёт только ссылки — загружаем, когда их явно хотят пустить в генерацию.
    if (media?.uploadUrl && images.length && (wantsImage(said) || mentionsReference(said) || chatDrewImages(prevMessages))) {
      const cache = (chat.refUrls ??= {});
      prompt += refsBlock(await uploadRefs(images, { url: media.uploadUrl, key: media.key }, cache));
    }
    // @файлы и /скиллы из сообщения — отдельным блоком: CLI в неинтерактивном режиме их сами не разворачивают.
    const dirs = (chat.dirs ?? []).filter((d) => fs.existsSync(d));
    // Проект из нескольких репозиториев: чат идёт в основном, остальные участники — рядом, наравне с ним (#77).
    const members = projectMembers(k, chat.projectPath);
    if (!compact) prompt += membersBlock(members, Boolean(chat.edits)) + dirsBlock(dirs);
    const mentioned = findMentions(said, cwd, listSkills({ projectPath: chat.projectPath, userConfig: Boolean(s.userConfig) }));
    prompt += mentionsBlock({ ...mentioned, files: mentioned.files.filter((f) => !/\.pen$/i.test(f)) });
    prompt += mockupBlock(k, mockups);
    if (chat.canvas && !compact) prompt += canvasBlock(chat.canvas.file, chat.projectPath || undefined);
    if (browser) prompt += `\n\n${browser.note}`;
    // Сжатие — встроенная команда CLI: только она, без истории и вложений.
    if (compact) prompt = '/compact';
    const model = (agent === chat.agent ? chat.model : '') || chatDefaultModel(k, agent) || undefined;
    const effort = agent === chat.agent ? effortFor(agent, chat.effort) : undefined;
    if (effort) answer.effort = effort;
    // Сессия дизайна: MCP-сервер редактора — адрес подписан на этот ход (по нему отменяются правки хода);
    // сам файл агенту текстом не править — только инструментами, иначе он и редактор затрут друг друга.
    const designUrl = chat.design && !compact ? designEndpoint(chat.id, answer.id, chat.design.file) : null;
    // Сессия доски: MCP доски на этот ход — агент кладёт и правит ноды через хозяина доски в приложении.
    const canvasUrl = chat.canvas && !compact ? canvasEndpoint(chat.id, answer.id, chat.canvas.file, chat.projectPath || undefined) : null;
    // MCP хода: редактор макета (сессия дизайна) или макеты на чтение, плюс запуск приложения проекта.
    const mcp: ExtraMcp[] = [
      ...(designUrl
        ? [{ name: DESIGN_MCP_NAME, url: designUrl, tools: DESIGN_TOOL_NAMES }]
        : mockups.length
          ? mockupMcp(chat.id, answer.id, mockups)
          : []),
      ...(canvasUrl ? [{ name: CANVAS_MCP_NAME, url: canvasUrl, tools: CANVAS_TOOL_NAMES }] : []),
      ...(app ? [app] : []),
      ...(ui ? [ui] : []),
    ];
    // Доску правит только её хозяин в окне (CanvasHost): правка файла агентом затёрлась бы следующим сохранением.
    const denyEdit = designUrl ? [chat.design!.file] : chat.canvas ? [chat.canvas.file, ...mockups] : mockups;
    const common = {
      bin: tools[agent],
      cwd,
      ...(mcp.length ? { mcp } : {}),
      ...(denyEdit.length ? { denyEdit } : {}),
      ...(designUrl || chat.canvas ? { noProjectDocs: true } : {}),
      env: browser?.env ?? k.opts.env,
      model,
      effort,
      // «Максимальный контекст» чата: агент сожмёт переписку, подходя к нему. Окно — из прошлых ответов (opencode).
      ...(chat.contextLimit && agent === chat.agent ? { compactAt: chat.contextLimit, contextWindow: lastWindow(chat) } : {}),
      group: group(id),
      timeoutMs: 4 * 60 * 60_000,
      idleTimeoutMs: s.agentTimeoutMin * 60_000,
      onOutput: () => {},
      onStep,
      proxy: s.proxy.baseUrl ? s.proxy : undefined,
      media,
      userConfig: s.userConfig,
      addDirs: [
        ...members,
        ...dirs,
        ...(attachments.length ? [path.dirname(attachments[0])] : []),
        ...(browser ? [browser.dir] : []),
      ].filter((d, i, all) => all.indexOf(d) === i),
    };
    if (agent === 'opencode') {
      let sid = session;
      res = await k.opencode({
        ...common,
        prompt,
        systemPrompt: session ? undefined : sys,
        images,
        readOnly: !chat.edits,
        limited: chat.edits && !chat.fullAccess,
        resumeSession: session,
        onSession: (id) => {
          sid = id;
        },
      });
      if (sid) chat.session = { agent, id: sid };
    } else if (agent === 'agy') {
      let conv = session;
      const waiting = new Map<string, (a: AgyPermissionAnswer | 'expired') => void>();
      asks.set(id, waiting);
      try {
        res = await k.agy({
          ...common,
          prompt,
          systemPrompt: session ? undefined : sys,
          images,
          // В «Правках» действие вне режима решает человек: карточка в ответе, agy ждёт.
          askPermission:
            chat.edits && !chat.fullAccess
              ? (q) =>
                  new Promise<AgyPermissionAnswer>((resolve) => {
                    waiting.set(q.id, (a) => {
                      waiting.delete(q.id);
                      onStep({ kind: 'permission', ...q, state: a === 'deny' ? 'denied' : a });
                      flushNow();
                      resolve(a === 'expired' ? 'deny' : a);
                    });
                    onStep({ kind: 'permission', ...q, state: 'pending' });
                    flushNow();
                  })
              : undefined,
          allowed: chat.agyAllow,
          onAllow: (key) => {
            chat.agyAllow = [...new Set([...(chat.agyAllow ?? []), key])];
          },
          // Режимы чата: решения по каждому запросу разрешения agy (ACP), как песочницы codex и claude.
          readOnly: !chat.edits,
          limited: chat.edits && !chat.fullAccess,
          resumeConversation: session,
          onSession: (sid) => {
            conv = sid;
          },
        });
      } finally {
        // Ход кончился (ответ, стоп, сбой) — неотвеченные карточки гаснут, agy уже не ждёт.
        for (const r of [...waiting.values()]) r('expired');
        asks.delete(id);
      }
      if (conv) chat.session = { agent, id: conv };
    } else if (agent === 'codex') {
      let thread = session;
      res = await k.codex({
        ...common,
        prompt,
        systemPrompt: session ? undefined : sys,
        images,
        sandbox: !chat.edits ? 'read-only' : chat.fullAccess ? 'danger-full-access' : 'workspace-write',
        persist: true,
        resumeThread: session,
        mcpApprove: [...(chat.mcpAllow ?? []), ...(chat.mcpOnce ?? [])],
        onSession: (sid) => {
          thread = sid;
        },
      });
      if (thread) chat.session = { agent, id: thread };
      chat.mcpOnce = undefined;
    } else {
      // Картинки — прямо в сообщении (крупные и тяжёлые — путями для Read): см. claudeImages.
      const sessionId = session ?? crypto.randomUUID();
      res = await k.claude({
        ...common,
        prompt,
        images: images.length ? images : undefined,
        claudeAuth: s.claudeAuth,
        partial: true,
        systemPrompt: session ? undefined : sys,
        resume: session,
        sessionId: session ? undefined : sessionId,
        tools: chat.edits ? undefined : ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'],
        // Правки без полного доступа: bash в песочнице Claude Code — запись только в проект, .git закрыт.
        sandbox: chat.edits && !chat.fullAccess ? cwd : undefined,
        sandboxSockets: browser?.sockets,
      });
      // Сессия сохраняется, только если claude успел её начать.
      if (res.ok || parts.length) chat.session = { agent, id: sessionId };
    }
    // Продолжение упало сразу: сессия могла истечь. Следующее сообщение начнёт новую, история уйдёт пересказом — иначе чат не оживёт.
    if (session && !res.ok && !res.stopped && !parts.length) chat.session = undefined;
    if (git && repo && before) {
      const after = await snapshot(git, repo);
      changed = [...after].filter(([f, t]) => before.get(f) !== t).map(([f]) => f);
      for (const f of before.keys()) if (!after.has(f)) changed.push(f);
    }
  } catch (e) {
    res = { ok: false, text: '', usage: emptyUsage(), error: (e as Error).message, kind: failureOf(e) };
  } finally {
    if (timer) clearTimeout(timer);
    if (compactTimer) clearTimeout(compactTimer);
    uiTurns.delete(id);
  }
  // Остановили мы, а не человек: сжатие зависло. Плашка «Сжимаю…» — ошибкой, ход — с ошибкой, а не «прерван».
  if (compactStuck) {
    for (const [i, p] of parts.entries())
      if (p.kind === 'notice' && p.key === 'compact') parts[i] = { kind: 'notice', level: 'error', key: 'compact', text: COMPACT_STUCK };
    res = { ...res, ok: false, stopped: false, error: COMPACT_STUCK, kind: 'agent_hung' };
  }

  // Сжатие прошло, но CLI не сообщил о нём (старая версия) — всё равно говорим, что сделано.
  if (compact && res.ok && !parts.some((p) => p.kind === 'notice' && p.key === 'compact'))
    parts.push({
      kind: 'notice',
      level: 'info',
      key: 'compact',
      text: 'Контекст переписки сжат: ранние сообщения агент помнит в пересказе',
    });
  // Финальный ответ: если текста не было (ошибка до старта или codex без событий), берём итоговый текст.
  if (!parts.some((p) => p.kind === 'text') && res.text.trim()) parts.push({ kind: 'text', text: res.text.trim() });
  if (offer && !res.stopped) parts.push({ kind: 'offer', offer });
  settleParts(parts, acc.bg);
  sync();
  answer.pending = false;
  answer.usage = res.usage;
  if (changed?.length) answer.changedFiles = [...new Set(changed)];
  if (chat.edits && !chat.fullAccess && !res.stopped && needsFullAccess(parts)) answer.needsFullAccess = true;
  if (res.stopped) answer.stopped = true;
  else if (!res.ok) {
    answer.error = res.error ?? 'Агент не ответил';
    answer.errorKind = res.kind ?? 'other';
  }
  save(k, chat);
  // Название ещё не придумано (ранний запрос не удался) — ещё раз после первого удачного ответа, уже с ним.
  if (titlingNow.has(chat.id)) {
    // Ранний запрос ещё думает — он и поставит название.
  } else if (chat.autoTitle && res.ok && answer.text.trim() && k.opts.chatTitles !== false) {
    void nameChat(k, chat.id, chat.title).catch(() => undefined);
  } else if (chat.autoTitle && chat.titling) {
    // Ответ не удался — заглушка уходит, остаётся название из сообщения; попробуем после следующего ответа.
    delete chat.titling;
    titlingNow.delete(chat.id);
    save(k, chat);
  }
}

/** Промпт названия чата: начало переписки. По нему же фейковый claude в e2e узнаёт этот запрос. */
export const TITLE_PROMPT = 'Придумай короткое название для чата по началу переписки';
/**
 * Модель названия чата — самая младшая у агента чата: название — пара слов, важна скорость.
 * Те же, что «быстрая и дешёвая» в списке моделей окна. У opencode модели свои у каждого — берём его модель по умолчанию.
 */
export const TITLE_MODELS: Partial<Record<AgentKind, string>> = {
  claude: 'haiku',
  codex: 'gpt-6-luna',
  agy: 'gemini-3.8-flash',
};

/** Ответ модели → название: первая строка, без кавычек, разметки и точки в конце. */
export function cleanTitle(text: string): string {
  const line =
    text
      .trim()
      .split('\n')
      .find((l) => l.trim()) ?? '';
  return line
    .replace(/^#+\s*/, '')
    .replace(/^(название|title)\s*:\s*/i, '')
    .replace(/[.。]+$/, '')
    .replace(/^[«"'`*_]+|[»"'`*_]+$/g, '')
    .replace(/[.。]+$/, '')
    .trim()
    .slice(0, 60);
}

/**
 * Название чата от модели: 2–6 слов по первому сообщению и ответу. Человек успел переименовать
 * (название уже не то, с которым начинали) — не трогаем.
 */
async function nameChat(k: Kernel, id: string, was: string): Promise<void> {
  const first = must(k, id);
  const user =
    first.messages
      .find((m) => m.role === 'user')
      ?.text.trim()
      .slice(0, 2000) ?? '';
  const reply =
    first.messages
      .find((m) => m.role === 'assistant' && !m.pending)
      ?.text.trim()
      .slice(0, 2000) ?? '';
  if (!user) {
    titlingNow.delete(id);
    delete first.titling;
    save(k, first);
    return;
  }
  // Окно показывает заглушку, пока модель думает. must() отдаёт живой экземпляр, если идёт ход.
  titlingNow.add(id);
  first.titling = true;
  save(k, first);
  let title = '';
  try {
    const prompt = `${TITLE_PROMPT}: 2–6 слов, на языке переписки, без кавычек и точки в конце. Верни только название.\n\nЧеловек: ${user}${reply ? `\n\nАссистент: ${reply}` : ''}`;
    // Агент чата, его самая младшая модель; не ответила (нет её в прокси или в аккаунте) — модель по умолчанию.
    const agent = enabledAgent(k.opts.getSettings(), first.agent);
    const o = { prompt, agent, group: `${group(id)}:title`, timeoutMs: 60_000 };
    const fast = TITLE_MODELS[agent];
    let res = fast ? await service(k, { ...o, model: fast }) : null;
    if (!res?.ok || !cleanTitle(res.text)) res = await service(k, o);
    title = res.ok ? cleanTitle(res.text) : '';
  } finally {
    titlingNow.delete(id);
    // Пока ждали, чат могли удалить или изменить: берём живой экземпляр (идёт следующий ход) или свежий с диска.
    const chat = read(k, id);
    if (chat) {
      delete chat.titling;
      // Человек успел переименовать — его название остаётся.
      if (title && chat.title === was) chat.title = title;
      if (title) chat.autoTitle = undefined;
      save(k, chat);
    }
  }
}

/** Черновик задачи для конвейера по переписке: формулировку пишет модель, вложения переходят в задачу. */
export async function chatToTask(k: Kernel, id: string): Promise<NextPartDraft> {
  const chat = must(k, id);
  const talk = chat.messages
    .filter((m) => !m.pending && m.text.trim())
    .slice(-30)
    .map((m) => `${m.role === 'user' ? 'Человек' : 'Ассистент'}: ${m.text.trim().slice(0, 6000)}`)
    .join('\n\n');
  if (!talk) throw new Error('В чате пока нечего превращать в задачу');
  const prompt = `Ниже переписка человека с ассистентом о проекте. Сформулируй по ней задачу для разработчика: что сделать и зачем, важные детали и решения из переписки, критерии готовности. Пиши по-русски, коротко и конкретно, в Markdown, без вступления и без обращения к человеку. Верни только текст задачи.\n\n---\n\n${talk}`;
  const res = await service(k, { prompt, group: `${group(id)}:task`, timeoutMs: 3 * 60_000 });
  if (!res.ok || !res.text.trim()) throw new Error(res.error ?? 'Не получилось сформулировать задачу');
  const attachments = chat.messages.flatMap((m) => m.attachments ?? []).filter((f) => fs.existsSync(f));
  return { projectPath: chat.projectPath ?? '', task: res.text.trim(), attachments, rest: [] };
}

/** Git-репозиторий проекта чата, если он есть. */
async function chatRepo(k: Kernel, id: string): Promise<{ git: Git; repo: string } | null> {
  const chat = must(k, id);
  if (!chat.projectPath || !(await k.hasTool('git'))) return null;
  const git = new Git((await k.tools(['git'])).git, k.opts.env);
  return (await git.isRepo(chat.projectPath)) ? { git, repo: chat.projectPath } : null;
}

/** Незакоммиченные изменения проекта чата относительно HEAD — вкладка «Код» в чате. */
export async function chatDiff(k: Kernel, id: string): Promise<DiffFile[]> {
  const r = await chatRepo(k, id);
  return r ? r.git.diff(r.repo, 'HEAD') : [];
}

/** Файлы проекта чата, изменения которых уже в индексе (git add) — значок в «Изменениях». */
export async function chatStaged(k: Kernel, id: string): Promise<string[]> {
  const r = await chatRepo(k, id);
  return r ? r.git.stagedPaths(r.repo) : [];
}

/**
 * Действие git с файлами из «Изменений» чата: в индекс, из индекса или отменить изменения. Пока агент отвечает —
 * нельзя: он сам правит эти файлы, и отмена стёрла бы его работу на полпути.
 */
export async function chatGitAction(k: Kernel, id: string, action: 'stage' | 'unstage' | 'discard', paths: string[]): Promise<void> {
  if (k.chatBusy.has(id)) throw new Error('Агент сейчас отвечает — дождитесь конца ответа.');
  const r = await chatRepo(k, id);
  if (!r) throw new Error('У чата нет git-репозитория.');
  if (!paths.length) return;
  if (action === 'stage') await r.git.stagePaths(r.repo, paths);
  else if (action === 'unstage') await r.git.unstagePaths(r.repo, paths);
  else await r.git.discardPaths(r.repo, paths);
}

/** Ветка проекта чата и её связь с удалённой — строка над «Изменениями». fetch — сперва git fetch (кнопка «Обновить»). */
export async function chatGitStatus(k: Kernel, id: string, fetch = false): Promise<ChatGitStatus | null> {
  const r = await chatRepo(k, id);
  if (!r) return null;
  if (fetch) await r.git.fetchRemote(r.repo).catch(() => {});
  const [info, lastCommit, rewrite, stashes] = await Promise.all([
    r.git.syncInfo(r.repo),
    r.git.lastCommit(r.repo).catch(() => null),
    r.git.canRewrite(r.repo).catch((e) => (e as Error).message),
    r.git.stashList(r.repo).catch(() => []),
  ]);
  const chat = must(k, id);
  return { ...info, lastCommit, rewrite, stashes, pr: (info.branch && chat.prs?.[info.branch]) || null };
}

/** Закоммитить из «Изменений»: индекс, а если он пуст или all — всё. push — сразу отправить. */
export async function chatCommit(
  k: Kernel,
  id: string,
  o: { message: string; all?: boolean; push?: boolean; amend?: boolean },
): Promise<string> {
  if (k.chatBusy.has(id)) throw new Error('Агент сейчас отвечает — дождитесь конца ответа.');
  const r = await chatRepo(k, id);
  if (!r) throw new Error('У чата нет git-репозитория.');
  const hash = await r.git.commitWork(r.repo, o.message, o.all, o.amend);
  if (o.push) {
    try {
      await r.git.push(r.repo);
    } catch (e) {
      throw new Error(`Коммит ${hash} сделан, но не отправлен: ${(e as Error).message}`, { cause: e });
    }
  }
  return hash;
}

/** Отправить или получить коммиты текущей ветки. */
export async function chatGitSync(k: Kernel, id: string, action: 'push' | 'pull'): Promise<void> {
  if (action === 'pull' && k.chatBusy.has(id)) throw new Error('Агент сейчас отвечает — дождитесь конца ответа.');
  const r = await chatRepo(k, id);
  if (!r) throw new Error('У чата нет git-репозитория.');
  if (action === 'push') await r.git.push(r.repo);
  else await r.git.pull(r.repo);
}

/**
 * Остальная работа с git из «Изменений»: отменить последний коммит (вернуть его сообщение), отложить изменения,
 * вернуть или удалить отложенное. Пока агент отвечает — нельзя: он правит эти же файлы.
 */
export async function chatGitMore(
  k: Kernel,
  id: string,
  a: { action: 'undo-commit' } | { action: 'stash'; message?: string } | { action: 'stash-pop' | 'stash-drop'; hash: string },
): Promise<string | void> {
  if (k.chatBusy.has(id) && a.action !== 'stash-drop') throw new Error('Агент сейчас отвечает — дождитесь конца ответа.');
  const r = await chatRepo(k, id);
  if (!r) throw new Error('У чата нет git-репозитория.');
  if (a.action === 'undo-commit') return r.git.undoLastCommit(r.repo);
  if (a.action === 'stash') return r.git.stashSave(r.repo, a.message ?? `Из чата «${must(k, id).title}»`);
  if (a.action === 'stash-pop') return r.git.stashPop(r.repo, a.hash);
  return r.git.stashDrop(r.repo, a.hash);
}

/** Куски файла в индексе и вне его — кнопки «В индекс» и «Из индекса» у изменений в диффе. */
export async function chatHunks(
  k: Kernel,
  id: string,
  file: string,
): Promise<{ staged: [number, number][]; unstaged: [number, number][] }> {
  const r = await chatRepo(k, id);
  if (!r) return { staged: [], unstaged: [] };
  return r.git.hunkRanges(r.repo, file);
}

export async function chatHunkAction(
  k: Kernel,
  id: string,
  file: string,
  action: 'stage' | 'unstage',
  range: [number, number],
): Promise<void> {
  if (k.chatBusy.has(id)) throw new Error('Агент сейчас отвечает — дождитесь конца ответа.');
  const r = await chatRepo(k, id);
  if (!r) throw new Error('У чата нет git-репозитория.');
  await r.git.applyHunk(r.repo, file, action, range);
}

/** Основная ветка для PR: origin/HEAD, иначе main или master на origin. */
async function baseBranch(git: Git, repo: string): Promise<{ base: string; bases: string[] }> {
  const remote = (await git.remoteBranches(repo).catch(() => [] as string[])).filter((b) => b !== 'HEAD');
  const head = await git.originHead(repo).catch(() => null);
  const base = head ?? ['main', 'master', 'develop'].find((b) => remote.includes(b)) ?? remote[0] ?? 'main';
  return { base, bases: [base, ...remote.filter((b) => b !== base)] };
}

/** Черновик PR из «Изменений»: в какую ветку, название по коммитам, описание — их список. */
export async function chatPrDraft(k: Kernel, id: string): Promise<ChatPrDraft> {
  const r = await chatRepo(k, id);
  if (!r) throw new Error('У чата нет git-репозитория.');
  const info = await r.git.syncInfo(r.repo);
  const { base, bases } = await baseBranch(r.git, r.repo);
  const existing = (info.branch && must(k, id).prs?.[info.branch]) || null;
  const empty = { branch: info.branch, base, bases, title: '', body: '', existing };
  if (!info.branch) return { ...empty, reason: 'Рабочая копия не на ветке — переключитесь на ветку во вкладке «Git»' };
  if (info.branch === base) return { ...empty, reason: `Вы на основной ветке ${base} — создайте ветку для PR во вкладке «Git»` };
  const { reason } = await resolveForge(k, r.repo);
  const subjects = await r.git.subjectsSince(r.repo, `origin/${base}`).catch(() => [] as string[]);
  const title = subjects.length === 1 ? subjects[0] : humanBranch(info.branch);
  const body = subjects.length ? subjects.map((s) => `- ${s}`).join('\n') : '';
  return { ...empty, reason, title, body };
}

/** feature/user-login → «User login». */
function humanBranch(b: string): string {
  const s = b
    .replace(/^[^/]+\//, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  return s ? s[0].toUpperCase() + s.slice(1) : b;
}

/** Открыть PR текущей ветки: отправить её, создать PR у провайдера, запомнить в чате. */
export async function chatOpenPr(
  k: Kernel,
  id: string,
  o: { base: string; title: string; body: string },
): Promise<{ url: string; number: number }> {
  if (k.chatBusy.has(id)) throw new Error('Агент сейчас отвечает — дождитесь конца ответа.');
  const r = await chatRepo(k, id);
  if (!r) throw new Error('У чата нет git-репозитория.');
  if (!o.title.trim()) throw new Error('Напишите название PR');
  const info = await r.git.syncInfo(r.repo);
  if (!info.branch) throw new Error('Рабочая копия не на ветке');
  if (info.branch === o.base) throw new Error('Ветка PR и ветка, куда его открыть, совпадают');
  const { forge, reason } = await resolveForge(k, r.repo);
  if (!forge) throw new Error(reason ?? 'Нет провайдера PR');
  const ready = await forge.readiness(r.repo);
  if (ready) throw new Error(ready);
  if (!info.upstream || info.ahead > 0) await r.git.push(r.repo);
  const bodyFile = path.join(os.tmpdir(), `purpleflow-chat-pr-${id}-${Date.now()}.md`);
  fs.writeFileSync(bodyFile, o.body);
  try {
    const pr = await forge.create(r.repo, { base: o.base, head: info.branch, title: o.title.trim(), bodyFile });
    const chat = must(k, id);
    chat.prs = { ...chat.prs, [info.branch]: pr };
    save(k, chat);
    return pr;
  } finally {
    fs.rmSync(bodyFile, { force: true });
  }
}

/** Промпт сообщения коммита. По нему же фейковый claude в e2e узнаёт этот запрос. */
export const COMMIT_PROMPT = 'Напиши сообщение коммита для этих изменений';

/** Сообщение коммита от модели по диффу (что войдёт в коммит) и стилю последних коммитов репозитория. */
export async function chatSuggestCommit(k: Kernel, id: string): Promise<string> {
  const r = await chatRepo(k, id);
  if (!r) throw new Error('У чата нет git-репозитория.');
  const diff = (await r.git.commitDiffText(r.repo)).trim();
  if (!diff) throw new Error('Нечего коммитить — изменений нет');
  const recent = await r.git.recentSubjects(r.repo, 8).catch(() => [] as string[]);
  const style = recent.length
    ? `\n\nПоследние коммиты репозитория — пиши в том же стиле и на том же языке:\n${recent.map((x) => `- ${x}`).join('\n')}`
    : '';
  const prompt = `${COMMIT_PROMPT}: первая строка до 72 символов — что и зачем; если нужно, после пустой строки 1–4 коротких пункта. Без кавычек, без Markdown-заголовков, без подписи. Верни только сообщение.${style}\n\nДифф:\n${diff.slice(0, 24_000)}`;
  const res = await service(k, { prompt, group: `${group(id)}:commit`, timeoutMs: 90_000 });
  const text = res.ok ? cleanCommit(res.text) : '';
  if (!text) throw new Error(res.error ?? 'Не получилось придумать сообщение');
  return text;
}

/** Ответ модели → сообщение коммита: без обёртки ``` и кавычек вокруг. */
export function cleanCommit(text: string): string {
  return text
    .trim()
    .replace(/^```[a-z]*\n?|\n?```$/g, '')
    .replace(/^[«"'`]+|[»"'`]+$/g, '')
    .trim();
}

export async function chatChangedFiles(k: Kernel, id: string): Promise<string[]> {
  const r = await chatRepo(k, id);
  return r ? r.git.changedFiles(r.repo, 'HEAD') : [];
}

/** Приложение проекта чата во вкладке «Браузер»: команды «Запуск приложения» и «Адрес» из настроек проекта. */
export async function startChatPreview(k: Kernel, id: string): Promise<PreviewState> {
  const chat = must(k, id);
  return launchPreview(k, id, () => {
    if (!chat.projectPath) throw new Error('У чата нет проекта — откройте адрес вручную.');
    const cfg = getProjectConfig(k, chat.projectPath);
    if (!cfg?.runCommand || !cfg.appUrl)
      throw new Error('Задайте «Запуск приложения» и «Адрес» в настройках проекта (раздел «Проекты») или откройте адрес вручную.');
    return { repo: chat.projectPath, cwd: chat.projectPath, runCommand: cfg.runCommand, appUrl: cfg.appUrl };
  });
}

/** Рабочая папка чата без проекта: агент работает в ней, вкладка «Файлы» показывает её. */
export function chatWorkDir(k: Kernel, id: string): string {
  must(k, id);
  const dir = path.join(chatFilesDir(k, id), 'work');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Макеты .pen проекта: из того же списка, что «@» — без игнорируемых git. */
export async function listDesignFiles(k: Kernel, projectPath: string): Promise<{ path: string; mtime: number; size: number }[]> {
  const files = (await listChatFiles(k, projectPath)).filter((f) => f.toLowerCase().endsWith('.pen'));
  return files
    .map((f) => {
      const st = fs.statSync(path.join(projectPath, f), { throwIfNoEntry: false });
      return st ? { path: f, mtime: st.mtimeMs, size: st.size } : null;
    })
    .filter((f): f is { path: string; mtime: number; size: number } => Boolean(f))
    .sort((a, b) => b.mtime - a.mtime);
}

/** Доски .canvas проекта — так же, как макеты: из списка «@», свежие первыми. */
export async function listCanvasFiles(k: Kernel, projectPath: string): Promise<{ path: string; mtime: number; size: number }[]> {
  const files = (await listChatFiles(k, projectPath)).filter((f) => f.toLowerCase().endsWith('.canvas'));
  return files
    .map((f) => {
      const st = fs.statSync(path.join(projectPath, f), { throwIfNoEntry: false });
      return st ? { path: f, mtime: st.mtimeMs, size: st.size } : null;
    })
    .filter((f): f is { path: string; mtime: number; size: number } => Boolean(f))
    .sort((a, b) => b.mtime - a.mtime);
}

/** Пустая доска JSON Canvas — в стиле Obsidian (как её пишет окно: app/src/shared/canvas.ts, EMPTY_CANVAS). */
const EMPTY_CANVAS = '{\n\t"nodes":[],\n\t"edges":[]\n}\n';

/** Новая пустая доска. Существующий файл не перезаписывается. */
export function newCanvasFile(file: string): string {
  const target = file.toLowerCase().endsWith('.canvas') ? file : `${file}.canvas`;
  if (fs.existsSync(target)) throw new Error('Такой файл уже есть');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeAtomic(target, EMPTY_CANVAS);
  return target;
}

/** Камера доски сессии — без события в окно: это не правка чата, а место, где человек остановился. */
export function setChatCanvasView(k: Kernel, id: string, view: { camera?: { x: number; y: number; zoom: number } }): void {
  const chat = read(k, id);
  if (!chat?.canvas) return;
  const c = view.camera;
  chat.canvas.view = c && [c.x, c.y, c.zoom].every(Number.isFinite) ? { camera: { x: c.x, y: c.y, zoom: c.zoom } } : undefined;
  writeAtomic(chatFile(k, chat.id), JSON.stringify(chat, null, 2));
}

/** Текст макета для холста. */
export function readDesignFile(file: string): string {
  if (!file.toLowerCase().endsWith('.pen')) throw new Error('Макет — файл .pen');
  return fs.readFileSync(file, 'utf8');
}

/** Новый пустой макет: один фрейм 1440×900. Существующий файл не перезаписывается. */
export function newDesignFile(file: string): string {
  const target = file.toLowerCase().endsWith('.pen') ? file : `${file}.pen`;
  if (fs.existsSync(target)) throw new Error('Такой файл уже есть');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const id = crypto.randomBytes(4).toString('base64url').slice(0, 5);
  const doc = {
    version: PEN_VERSION,
    variables: {},
    children: [{ id, type: 'frame', name: 'Desktop', x: 0, y: 0, width: 1440, height: 900, fill: '#FFFFFF', layout: 'none', children: [] }],
  };
  writeAtomic(target, `${JSON.stringify(doc, null, 2)}\n`);
  return target;
}

/** Версия формата .pen, которую понимает движок макетов (последняя). */
export const PEN_VERSION = '2.25';

const isInside = (file: string, dir: string) => {
  const rel = path.relative(path.resolve(dir), file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** Файлы проекта для «@»: из git (без игнорируемых), без git — обходом папки. */
export async function listChatFiles(k: Kernel, projectPath: string): Promise<string[]> {
  if (!projectPath || !fs.existsSync(projectPath)) return [];
  if (await k.hasTool('git')) {
    const git = new Git((await k.tools(['git'])).git, k.opts.env);
    if (await git.isRepo(projectPath)) {
      const files = await git.listFiles(projectPath).catch(() => null);
      // Удалённые, но ещё не закоммиченные файлы git всё ещё перечисляет.
      if (files) return files.filter((f) => fs.existsSync(path.join(projectPath, f))).slice(0, 20_000);
    }
  }
  return walkFiles(projectPath);
}

/**
 * Папки проекта для дерева «Файлы»: git не хранит папки, и пустые (только что созданные) иначе не видны.
 * С git — неотслеживаемые папки и всё внутри них, без игнорируемых; без git — все папки обходом.
 */
export async function listChatDirs(k: Kernel, projectPath: string): Promise<string[]> {
  if (!projectPath || !fs.existsSync(projectPath)) return [];
  if (await k.hasTool('git')) {
    const git = new Git((await k.tools(['git'])).git, k.opts.env);
    if (await git.isRepo(projectPath)) {
      const dirs = await git.untrackedDirs(projectPath).catch(() => null);
      if (dirs) return [...new Set(dirs.flatMap((d) => walkDirs(projectPath, d, 2_000)))].slice(0, 20_000);
    }
  }
  return walkDirs(projectPath);
}

const MAX_VIEW = 512 * 1024;
const MEDIA: Record<string, { mime: string; max: number }> = {
  png: { mime: 'image/png', max: 25 },
  jpg: { mime: 'image/jpeg', max: 25 },
  jpeg: { mime: 'image/jpeg', max: 25 },
  gif: { mime: 'image/gif', max: 25 },
  webp: { mime: 'image/webp', max: 25 },
  avif: { mime: 'image/avif', max: 25 },
  bmp: { mime: 'image/bmp', max: 25 },
  ico: { mime: 'image/x-icon', max: 25 },
  svg: { mime: 'image/svg+xml', max: 25 },
  mp4: { mime: 'video/mp4', max: 100 },
  m4v: { mime: 'video/mp4', max: 100 },
  webm: { mime: 'video/webm', max: 100 },
  mov: { mime: 'video/quicktime', max: 100 },
  ogv: { mime: 'video/ogg', max: 100 },
};

/**
 * Файл проекта для просмотра во вкладке «Файлы» чата: только внутри папки проекта (и после разворота ссылок).
 * Текст — до 512 КБ; картинки — до 25 МБ, видео — до 100 МБ; прочий двоичный — без содержимого.
 */
export function readChatFile(projectPath: string, rel: string): ChatFileContent {
  const root = fs.realpathSync(projectPath);
  const abs = fs.realpathSync(path.resolve(root, rel));
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('Файл вне папки проекта');
  const st = fs.statSync(abs);
  if (!st.isFile()) throw new Error('Это не файл');
  const media = MEDIA[path.extname(abs).slice(1).toLowerCase()];
  if (media) {
    const tooBig = st.size > media.max * 1024 * 1024;
    return {
      text: '',
      truncated: false,
      binary: true,
      size: st.size,
      media: { mime: media.mime, ...(tooBig ? { tooBig } : { data: new Uint8Array(fs.readFileSync(abs)) }) },
    };
  }
  const fd = fs.openSync(abs, 'r');
  try {
    const buf = Buffer.alloc(Math.min(st.size, MAX_VIEW));
    fs.readSync(fd, buf, 0, buf.length, 0);
    if (buf.subarray(0, 8000).includes(0)) return { text: '', truncated: false, binary: true, size: st.size };
    return { text: buf.toString('utf8'), truncated: st.size > MAX_VIEW, binary: false, size: st.size };
  } finally {
    fs.closeSync(fd);
  }
}

/** Картинка карточки ui_show: data URL копии в папке чата; null — нет такой. */
export function getChatUiImage(k: Kernel, id: string, file: string): string | null {
  if (!UI_IMAGE_NAME.test(file)) return null;
  const full = path.join(chatUiImagesDir(k, id), file);
  return fs.existsSync(full) ? imageDataUrl(full) : null;
}

/** Модель чата по умолчанию для агента: та, что в настройках у роли конвейера с этим агентом. Пусто — решает сам CLI. */
export function chatDefaultModel(k: Kernel, agent: AgentKind): string {
  const s = k.opts.getSettings();
  const model = agentModel(k, agent, s.agents, s.models);
  // opencode с AI-прокси без своей модели идёт в модель прокси по умолчанию — её и показываем.
  if (model || !s.proxy.baseUrl) return model;
  return agent === 'opencode' ? PROXY_DEFAULT_MODEL : agent === 'agy' ? AGY_PROXY_DEFAULT_MODEL : '';
}

/**
 * Скиллы и команды для «/» в чате и экрана проекта. Проектный скилл, которого нет в git, помечаем:
 * прогон в отдельной рабочей копии его не увидит.
 */
export async function listChatSkills(k: Kernel, projectPath?: string): Promise<ChatSkill[]> {
  const skills = listSkills({ projectPath, userConfig: Boolean(k.opts.getSettings().userConfig) });
  const own = projectPath ? skills.filter((s) => s.source === 'project') : [];
  if (!own.length || !projectPath) return skills;
  const tools = await k.tools(['git']).catch(() => null);
  const git = tools && new Git(tools.git, k.opts.env);
  if (!git || !(await git.isRepo(projectPath))) return skills;
  const root = fs.realpathSync(projectPath);
  const tracked = new Set(await git.trackedIn(projectPath, ['.claude', '.codex', '.agents', '.opencode']).catch(() => [] as string[]));
  for (const s of own) {
    const rel = path.relative(root, fs.realpathSync(s.path)).split(path.sep).join('/');
    if (!tracked.has(rel)) s.untracked = true;
  }
  return skills;
}

/** Человек просит нарисовать картинку — по словам сообщения (рисовать без MCP агенту нечем, предлагаем вход или включение). */
export function wantsImage(text: string): boolean {
  return /нарису|нарисова|(сгенерир|созда|сдела)\S*\s+(мне\s+)?(картин|изображени|иконк|логотип|обложк|иллюстрац|аватар|баннер|постер)|\bdraw\b|generate\s+(an?\s+)?(image|picture|icon|logo|illustration)/i.test(
    text,
  );
}
