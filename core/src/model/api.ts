import type { LimitsSnapshot } from './limits.js';
import type { HistoryOrg } from './history.js';
// API ядра, доступное окну: каждый метод выполняется в utilityProcess и вызывается через IPC.
// Orchestrator реализует этот интерфейс; список методов для моста — CORE_METHODS в app/src/shared/ipc.ts.
import type { ChatBrowserAction } from '../services/chatbrowser.js';
import type {
  ChatFile,
  ChatFileContent,
  ChatSkill,
  ChatSummary,
  McpEntry,
  McpHit,
  McpInstall,
  McpScope,
  McpStatus,
  SkillHit,
} from './chat.js';
import type { ChatGitStatus, ChatPrDraft, GitGraph } from './git.js';
import type { MergeCheck, PrDetails, PrStatus } from './pr.js';
import type {
  AiCommands,
  CommandIssue,
  EnvCheck,
  NextPartDraft,
  ForgeDetectionInfo,
  ProjectBranches,
  ProjectConfig,
  ProjectConfigInput,
  DetectedProject,
  ProjectKnowledge,
  ProjectLesson,
  ProjectListItem,
  ProjectOverview,
  ProjectStats,
} from './project.js';
import type { CoreCommand } from './protocol.js';
import type { DiffFile, ManagerMessage, ModeSuggestion, PreviewState, RunFile, RunSummary } from './run.js';
import type {
  AgentKind,
  ConnectionCheck,
  NodeInfo,
  NodeInstallResult,
  StorageItem,
  ToolInfo,
  ToolInstallResult,
  ToolName,
} from './settings.js';

export interface ChangeDocs {
  proposal: string;
  tasks: string;
  design: string;
  specs: { path: string; content: string }[];
}

export type PromptPurpose = 'chat' | 'design' | 'image' | 'task' | 'review' | 'manager' | 'feedback';

export interface CoreApi {
  dispatch(cmd: CoreCommand): Promise<{ runId: string }>;
  listRuns(): Promise<RunSummary[]>;
  getRun(id: string): Promise<RunFile | null>;
  getLog(id: string): Promise<string>;
  getDiff(id: string): Promise<DiffFile[]>;
  /** Изменённые файлы без содержимого — счётчик на вкладке «Код». */
  getChangedFiles(id: string): Promise<string[]>;
  getChangeDocs(id: string): Promise<ChangeDocs>;
  detectTools(): Promise<Record<ToolName, ToolInfo>>;
  /** Поставить недостающий инструмент; окно передаёт только имя, команда зашита в ядре. */
  installTool(name: ToolName): Promise<ToolInstallResult>;
  detectNode(): Promise<NodeInfo>;
  /** Поставить Node.js в свою папку: адрес и контрольная сумма зашиты в ядре. */
  installNode(): Promise<NodeInstallResult>;
  testConnection(): Promise<ConnectionCheck[]>;
  /** repoRoot — папка лежит внутри другого репозитория (не его корень); тогда isRepo = false. */
  detectProject(dir: string): Promise<DetectedProject>;
  /** Проект с нуля: git init, .gitignore и первый коммит. */
  initRepo(dir: string): Promise<DetectedProject>;
  isDriving(id: string): Promise<boolean>;
  listBranches(id: string): Promise<{ branches: string[]; current: string | null; suggested: string | null }>;
  /** Перед влитием: отставание от target (по умолчанию — предложенной ветки), конфликты, пересечения с другими прогонами. */
  mergeCheck(id: string, target?: string): Promise<MergeCheck | null>;
  getAttachment(id: string, index: number): Promise<string | null>;
  detectCommandsAI(dir: string): Promise<AiCommands>;
  getProjectConfig(dir: string): Promise<ProjectConfig | null>;
  /** Лимиты Claude и Codex для подвала боковой панели. */
  getLimits(): Promise<LimitsSnapshot>;
  improvePrompt(draft: string, purpose?: PromptPurpose, requestId?: string): Promise<string>;
  cancelImprovePrompt(requestId: string): Promise<void>;
  suggestMode(task: string): Promise<ModeSuggestion>;
  getVisualShot(id: string, file: string): Promise<string | null>;
  /** Проверка команд без запуска: скрипты npm/pnpm/yarn есть в package.json нужной папки. */
  checkCommands(dir: string, cmds: Record<string, string>): Promise<Record<string, CommandIssue[]>>;
  getKnowledge(dir: string): Promise<ProjectKnowledge>;
  saveKnowledge(dir: string, k: ProjectKnowledge): Promise<ProjectKnowledge>;
  saveKnowledgeProfile(dir: string, profile: string, expectedProfile?: string): Promise<ProjectKnowledge>;
  removeKnowledgeLesson(dir: string, lesson: ProjectLesson): Promise<ProjectKnowledge>;
  refreshProfile(dir: string): Promise<ProjectKnowledge>;
  prReady(id: string): Promise<string | null>;
  getPrStatus(id: string): Promise<PrStatus | null>;
  getPrDetails(id: string): Promise<PrDetails | null>;
  getStorage(): Promise<StorageItem[]>;
  cleanStorage(id: StorageItem['id']): Promise<number>;
  startPreview(id: string): Promise<PreviewState>;
  stopPreview(id: string): Promise<void>;
  getPreview(id: string): Promise<PreviewState>;
  saveProjectConfig(dir: string, cfg: ProjectConfigInput): Promise<ProjectConfig>;
  /** Провайдер PR/MR по origin проекта и сохранённые настройки. */
  detectForge(dir: string): Promise<ForgeDetectionInfo>;
  listProjects(): Promise<ProjectListItem[]>;
  projectOverview(dir: string): Promise<ProjectOverview>;
  forgetProject(dir: string): Promise<void>;
  /** Удалить проект из PurpleFlow вместе с его задачами и чатами; папку проекта и ветки git не трогает. */
  deleteProject(dir: string): Promise<{ runs: number; chats: number }>;
  projectBranches(dir: string, fetch?: boolean): Promise<ProjectBranches>;
  cleanWorkingCopy(dir: string, how: 'stash' | 'discard'): Promise<{ files: number }>;
  checkEnvironment(dir: string): Promise<EnvCheck>;
  nextPartDraft(runId: string): Promise<NextPartDraft | null>;
  projectStats(dir: string): Promise<ProjectStats>;
  /** Чат менеджера прогона; thinking — ответ ещё готовится. */
  getManagerChat(id: string): Promise<{ messages: ManagerMessage[]; thinking: boolean }>;
  /** images — скриншоты и макеты к вопросу; только изображения. */
  askManager(id: string, text: string, images?: { name: string; data: Uint8Array }[]): Promise<ManagerMessage[]>;
  /** Изображение из чата менеджера для показа в окне: data URL; null — файла нет или он не из этого чата. */
  getManagerImage(id: string, file: string): Promise<string | null>;
  resolveManagerAction(id: string, messageId: string, apply: boolean): Promise<ManagerMessage[]>;
  /** Папки и закреплённые записи истории в боковой панели. Сохранение возвращает то, что записано (после проверки). */
  getHistoryOrg(): Promise<HistoryOrg>;
  saveHistoryOrg(org: HistoryOrg): Promise<HistoryOrg>;
  /** Чаты: разговор с агентом вне конвейера. Ответ приходит событиями chat.updated. */
  listChats(): Promise<ChatSummary[]>;
  getChat(id: string): Promise<{ chat: ChatFile; busy: boolean } | null>;
  createChat(o: {
    projectPath?: string;
    agent?: AgentKind;
    model?: string;
    effort?: string;
    edits?: boolean;
    fullAccess?: boolean;
    dirs?: string[];
    /** Сессия дизайна по этому макету .pen. */
    designFile?: string;
    /** Сессия доски по этому файлу .canvas. */
    canvasFile?: string;
  }): Promise<ChatFile>;
  updateChat(
    id: string,
    patch: Partial<Pick<ChatFile, 'title' | 'agent' | 'model' | 'effort' | 'edits' | 'fullAccess' | 'dirs' | 'mockups' | 'contextLimit'>>,
  ): Promise<ChatFile>;
  deleteChat(id: string): Promise<void>;
  sendChat(id: string, text: string, files?: { name: string; data: Uint8Array }[]): Promise<void>;
  /** Разрешить codex отклонённый инструмент MCP и попросить повторить вызов. */
  allowChatMcp(id: string, tool: { server: string; tool: string; always?: boolean }): Promise<void>;
  /** Песочница правок не пустила команду: полный доступ этому чату и просьба повторить. */
  grantChatFullAccess(id: string): Promise<void>;
  /** Ответ на запрос разрешения agy в «Правках»: once — один раз, always — до конца чата, deny — отказ. */
  answerChatPermission(id: string, requestId: string, answer: 'once' | 'always' | 'deny'): Promise<void>;
  /** first — сообщение из очереди, которое уйти следующим («Отправить сейчас»). */
  stopChat(id: string, first?: string): Promise<void>;
  /** Убрать сообщение из очереди, пока агент его не получил. */
  unqueueChat(id: string, messageId: string): Promise<ChatFile>;
  /** Ветка проекта чата и связь с удалённой; fetch — сперва git fetch. null — у чата нет репозитория. */
  getChatGitStatus(id: string, fetch?: boolean): Promise<ChatGitStatus | null>;
  /** Коммит из «Изменений»: индекс, а если пуст или all — всё; push — сразу отправить. Вернуть короткий хеш. */
  chatCommit(id: string, o: { message: string; all?: boolean; push?: boolean; amend?: boolean }): Promise<string>;
  /** Отменить последний коммит (вернуть его сообщение), отложить изменения, вернуть или удалить отложенное. */
  chatGitMore(
    id: string,
    a: { action: 'undo-commit' } | { action: 'stash'; message?: string } | { action: 'stash-pop' | 'stash-drop'; hash: string },
  ): Promise<string | void>;
  /** Куски файла: staged — по строкам HEAD, unstaged — по строкам рабочей копии. */
  getChatHunks(id: string, file: string): Promise<{ staged: [number, number][]; unstaged: [number, number][] }>;
  chatHunkAction(id: string, file: string, action: 'stage' | 'unstage', range: [number, number]): Promise<void>;
  getChatPrDraft(id: string): Promise<ChatPrDraft>;
  chatOpenPr(id: string, o: { base: string; title: string; body: string }): Promise<{ url: string; number: number }>;
  chatGitSync(id: string, action: 'push' | 'pull'): Promise<void>;
  /** Сообщение коммита от модели по тому, что войдёт в коммит. */
  suggestChatCommit(id: string): Promise<string>;
  chatToTask(id: string): Promise<NextPartDraft>;
  /** Незакоммиченные изменения проекта чата относительно HEAD. */
  getChatDiff(id: string): Promise<DiffFile[]>;
  /** Файлы проекта для «@» в поле ввода чата (пути от корня проекта). */
  listChatFiles(projectPath: string): Promise<string[]>;
  /** Папки проекта для дерева «Файлы», в том числе пустые (git их не перечисляет). */
  listChatDirs(projectPath: string): Promise<string[]>;
  /** Макеты .pen проекта (пути относительно корня), свежие первыми. */
  listDesignFiles(projectPath: string): Promise<{ path: string; mtime: number; size: number }[]>;
  /** Текст макета .pen. */
  readDesignFile(file: string): Promise<string>;
  /** Создать пустой макет; возвращает путь (с .pen). */
  newDesignFile(file: string): Promise<string>;
  /** Доски .canvas проекта (пути относительно корня), свежие первыми. */
  listCanvasFiles(projectPath: string): Promise<{ path: string; mtime: number; size: number }[]>;
  /** Создать пустую доску; возвращает путь (с .canvas). */
  newCanvasFile(file: string): Promise<string>;
  /** Сохранить вид на доску сессии (камеру): при возврате доска откроется там же. */
  setChatCanvasView(id: string, view: { camera?: { x: number; y: number; zoom: number } }): Promise<void>;
  /** Рабочая папка чата без проекта — для вкладки «Файлы». */
  chatWorkDir(id: string): Promise<string>;
  /** Человек управляет браузером агента чата из вкладки «Браузер»: навигация, телефон, мышь, клавиши, скрипт выбора. */
  controlChatBrowser(id: string, action: ChatBrowserAction): Promise<unknown>;
  /** Есть ли браузер чата на этой машине (Chrome); нет — окно показывает свой встроенный браузер. */
  /** webview — настоящие вкладки окна (мост main), stream — Chrome без окна с трансляцией, false — нет. */
  chatBrowserAvailable(): Promise<boolean>;
  /** Файл проекта для просмотра в чате: до 512 КБ, двоичный — без содержимого. */
  readChatFile(projectPath: string, rel: string): Promise<ChatFileContent>;
  /** Картинка из карточки ui_show: data URL; null — нет такой. */
  getChatUiImage(id: string, file: string): Promise<string | null>;
  /** Вкладка «Git»: ветки и история с графом (только просмотр). */
  getGitGraph(projectPath: string, limit?: number): Promise<GitGraph>;
  /** Переключить рабочую копию на ветку (origin/x — на локальную x) или создать новую; вернуть открытую ветку. */
  /** carry — правки мешают переключению: отложить их, переключиться и вернуть на новой ветке. */
  switchGitBranch(projectPath: string, name: string, create?: boolean, carry?: boolean): Promise<string>;
  /** Дифф коммита относительно первого родителя. */
  getGitCommitDiff(projectPath: string, hash: string): Promise<DiffFile[]>;
  /** Скиллы и команды для «/»: из проекта и, если агенты видят настройки пользователя, из ~/.claude и ~/.codex. */
  listChatSkills(projectPath?: string): Promise<ChatSkill[]>;
  /** MCP-серверы включённых агентов: проекта и ваши. */
  listMcp(projectPath?: string): Promise<McpEntry[]>;
  /** Поиск в официальном реестре MCP. */
  searchMcp(query: string): Promise<McpHit[]>;
  installMcp(o: {
    projectPath?: string;
    scope: McpScope;
    agents: AgentKind[];
    name: string;
    install: McpInstall;
    values: Record<string, string>;
  }): Promise<{ servers: McpEntry[]; failed: { agent: AgentKind; error: string }[] }>;
  removeMcp(o: { projectPath?: string; agent: AgentKind; name: string; scope: McpScope; local?: boolean }): Promise<McpEntry[]>;
  copyMcp(o: { projectPath?: string; agent: AgentKind; name: string; scope: McpScope; to: AgentKind }): Promise<McpEntry[]>;
  /** Изменить адрес или команду и значения ключей сервера (пустое значение — оставить прежнее). */
  updateMcp(o: {
    projectPath?: string;
    agent: AgentKind;
    name: string;
    scope: McpScope;
    local?: boolean;
    target?: string;
    values?: Record<string, string>;
  }): Promise<McpEntry[]>;
  /** Работают ли MCP-серверы: подключаются ли они сейчас. */
  checkMcp(projectPath?: string): Promise<McpStatus[]>;
  /** Каталог скиллов skills.sh. */
  searchSkills(query: string): Promise<SkillHit[]>;
  /** Поставить скилл через `npx skills` для включённых агентов; без projectPath — глобально. */
  installSkill(o: { projectPath?: string; source: string; skill: string; agents?: AgentKind[] }): Promise<ChatSkill[]>;
  /** Скопировать скилл другому агенту — в каталог скиллов, который тот читает. */
  copySkill(o: { projectPath?: string; name: string; source: 'project' | 'user'; to: AgentKind }): Promise<ChatSkill[]>;
  /** Удалить скилл; leftovers — что не убрал `skills` CLI (положено руками): окно отправит в корзину. */
  removeSkill(o: { projectPath?: string; name: string; source: 'project' | 'user' }): Promise<{ skills: ChatSkill[]; leftovers: string[] }>;
  /** Сжать контекст сессии claude в чате (/compact); идёт в фоне, как ход. */
  compactChat(id: string): Promise<void>;
  /** Модель чата по умолчанию для агента (из настроек ролей); пусто — модель выбирает CLI. */
  chatDefaultModel(agent: AgentKind): Promise<string>;
  /** Модели opencode «провайдер/модель» из его настроенных провайдеров; opencode выключен или не найден — пусто. */
  /** dir — папка проекта: подмешиваются провайдеры из его opencode.json. */
  listOpencodeModels(dir?: string): Promise<string[]>;
  /** Модели agy (слаги `agy models`, зависят от тарифа Google-аккаунта); agy выключен или не найден — пусто. */
  listAgyModels(): Promise<string[]>;
  getChatChangedFiles(id: string): Promise<string[]>;
  /** Файлы проекта чата, изменения которых уже в индексе (git add). */
  getChatStaged(id: string): Promise<string[]>;
  /** «Изменения» чата: добавить в индекс, убрать из индекса или отменить изменения файлов (пути от корня проекта). */
  chatGitAction(id: string, action: 'stage' | 'unstage' | 'discard', paths: string[]): Promise<void>;
}
