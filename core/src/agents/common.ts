import type { ChatMcpServer, ChatQuestion, ChatTodo, ChatUiSurface, FailureKind, PermissionState, TokenUsage } from '../types.js';

/** MCP-инструмент: сервер и имя. */
export interface McpTool {
  server: string;
  tool: string;
}

/** Дополнительный MCP-сервер: имя, адрес и инструменты, которые можно вызывать без подтверждения. */
export interface ExtraMcp {
  name: string;
  url: string;
  tools: string[];
}

/** MCP-сервер генерации медиа PurpleSchool. */
export interface MediaMcp {
  url: string;
  key: string;
}
/** Имя сервера у агента: инструменты видны как purpleschool · generate_image. */
export const MEDIA_MCP_NAME = 'purpleschool';
/** Переменная окружения агента с ключом: claude подставляет её в заголовок, codex берёт как bearer token. */
export const MEDIA_KEY_ENV = 'PURPLEFLOW_MEDIA_KEY';
/** Инструменты сервера, которые codex вызывает без подтверждения (платные — только по просьбе человека, это в их описании). */
export const MEDIA_TOOLS = ['list_models', 'generate_image', 'get_image_task'];

export interface AgentRunOptions {
  bin: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  prompt: string;
  systemPrompt?: string;
  model?: string;
  /** Уровень рассуждений; нет — как в настройках CLI. claude: --effort, codex: model_reasoning_effort. */
  effort?: string;
  /**
   * Сжимать контекст, когда он подходит к этому числу токенов (чат: «Максимальный контекст»). Нет — как в CLI.
   * claude: CLAUDE_CODE_AUTO_COMPACT_WINDOW, codex: model_auto_compact_token_limit, opencode: compaction.buffer.
   */
  compactAt?: number;
  /** Окно модели, токенов (из прошлых ходов): opencode задаёт порог долей окна. */
  contextWindow?: number;
  timeoutMs: number;
  /** Остановить агента, если он столько молчит; общий timeoutMs — жёсткий потолок. */
  idleTimeoutMs?: number;
  group: string;
  onOutput: (text: string) => void;
  proxy?: { baseUrl: string; apiKey: string; codexBaseUrl?: string };
  claudeAuth?: 'login' | 'env';
  /** Подключать настройки пользователя (MCP, скиллы, плагины) вместо изолированного запуска. */
  userConfig?: boolean;
  /** Дополнительные каталоги, доступные агенту (вложения задачи). */
  addDirs?: string[];
  /** Изображения, прикреплённые к промпту (codex -i). */
  images?: string[];
  /** Ограничить набор инструментов агента (например, только чтение). */
  tools?: string[];
  /** claude: начать сессию с этим ID (она сохраняется, чтобы продолжить её в следующей попытке). */
  sessionId?: string;
  /** claude: продолжить сохранённую сессию. */
  resume?: string;
  /** Шаги ответа для чата: текст по мере генерации и вызовы инструментов, без ANSI. */
  onStep?: (step: AgentStep) => void;
  /** claude: присылать текст кусками по мере генерации (--include-partial-messages). */
  partial?: boolean;
  /** claude: папка проекта — bash в песочнице Claude Code, запись только в неё, .git закрыт (правки в чате без полного доступа). */
  sandbox?: string;
  /** claude в песочнице: папки с unix-сокетами, к которым можно подключаться (браузер чата, открытый ядром снаружи). */
  sandboxSockets?: string[];
  /** MCP PurpleSchool для картинок, видео и озвучки: адрес и ключ аккаунта (ключ уходит агенту через окружение, не в аргументах). */
  media?: MediaMcp;
  /** Ещё MCP-серверы по http без ключа (адрес сам подписан): например, дизайн PurpleFlow. tools — без подтверждения. */
  mcp?: ExtraMcp[];
  /** claude: запретить правку этих файлов инструментами (макет .pen правится только через MCP дизайна). */
  denyEdit?: string[];
  /**
   * Не подгружать инструкции проекта (CLAUDE.md, AGENTS.md) в каждый запрос: в сессии дизайна они не нужны, а большой
   * AGENTS.md — десятки тысяч токенов на каждом шаге. Агент может прочитать их сам, если понадобится.
   */
  noProjectDocs?: boolean;
  /** codex: ID сессии (thread), чтобы продолжить её в следующем ходе чата. */
  onSession?: (id: string) => void;
}

/**
 * Шаг ответа агента для чата.
 * text/thinking: delta — кусок, который дописывается к предыдущему; fresh — начало нового блока.
 * tool: повтор с тем же id обновляет вызов (сначала имя, потом аргументы); parent — вызов субагента внутри Task/Agent.
 * tool_result: итог вызова по id. notice: key — следующее уведомление с тем же ключом заменяет предыдущее.
 */
export type BgState = 'running' | 'completed' | 'failed' | 'stopped';

export type AgentStep =
  | { kind: 'text'; text: string; delta?: boolean; fresh?: boolean }
  | { kind: 'thinking'; text: string; delta?: boolean }
  | { kind: 'tool'; text: string; id?: string; parent?: string; detail?: string }
  | { kind: 'tool_result'; id: string; ok: boolean; output?: string; parent?: string; approval?: McpTool }
  | { kind: 'todos'; items: ChatTodo[] }
  | { kind: 'question'; id?: string; questions: ChatQuestion[] }
  | { kind: 'permission'; id: string; text: string; detail?: string; reason: string; state: PermissionState }
  | { kind: 'notice'; level: 'info' | 'warn' | 'error'; text: string; key?: string; since?: string }
  /** Карточка интерфейса (ui_show): присылает не агент, а ядро — по вызову инструмента. */
  | { kind: 'ui'; id: string; surface: ChatUiSurface }
  /**
   * Фоновая задача агента (команда с run_in_background, фоновый субагент): запустилась или закончилась.
   * Ход идёт, пока она не кончится и агент не ответит на её итог, — в чате видно, что сейчас выполняется.
   */
  | { kind: 'bg'; id: string; state: BgState; tool?: string; text?: string; type?: string; output?: string; summary?: string }
  /** Лимит агента (окно, статус, израсходовано) — ядро запоминает для подвала боковой панели. */
  | { kind: 'limit'; window: string; status: 'allowed' | 'allowed_warning' | 'rejected'; pct?: number; resetsAt?: number }
  | {
      kind: 'meta';
      model?: string;
      turns?: number;
      durationMs?: number;
      /** Сколько токенов контекста занято после последнего обращения к модели. */
      context?: number;
      /** Размер окна контекста модели. */
      contextWindow?: number;
      cwd?: string;
      version?: string;
      mcp?: ChatMcpServer[];
    };

export interface AgentResult {
  ok: boolean;
  /** Последний ответ агента (финальное сообщение). */
  text: string;
  usage: TokenUsage;
  error?: string;
  /** Причина ошибки — категория для статистики и подсказок. */
  kind?: FailureKind;
  stopped?: boolean;
  /** Остановлен по таймауту (завис или работал слишком долго). */
  timedOut?: boolean;
}

export const emptyUsage = (): TokenUsage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function addUsage(a: TokenUsage, b: Partial<TokenUsage>): TokenUsage {
  return {
    input: a.input + (b.input ?? 0),
    output: a.output + (b.output ?? 0),
    cacheRead: a.cacheRead + (b.cacheRead ?? 0),
    cacheWrite: a.cacheWrite + (b.cacheWrite ?? 0),
    costUsd: a.costUsd != null || b.costUsd != null ? (a.costUsd ?? 0) + (b.costUsd ?? 0) : undefined,
  };
}

// ANSI для живого лога в xterm.
export const c = {
  dim: (s: string) => `\x1b[2m${s}\x1b[22m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
  violet: (s: string) => `\x1b[38;2;178;165;245m${s}\x1b[39m`,
  sky: (s: string) => `\x1b[38;2;132;180;214m${s}\x1b[39m`,
  mint: (s: string) => `\x1b[38;2;116;196;160m${s}\x1b[39m`,
  amber: (s: string) => `\x1b[38;2;214;173;102m${s}\x1b[39m`,
  coral: (s: string) => `\x1b[38;2;223;126;141m${s}\x1b[39m`,
};

/** xterm требует \r\n. */
export const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n');

/** Первые max символов, но не посреди эмодзи: половина пары показалась бы сломанным знаком. */
export function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  const next = s.charCodeAt(max);
  const split = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return s.slice(0, split ? max - 1 : max);
}

/** Обрезанный текст с числом отброшенных символов; влез целиком — без пометки. */
export function clipText(s: string, max: number): string {
  const head = cut(s, max);
  return head.length < s.length ? `${head}\n… (+${s.length - head.length})` : s;
}

export function clip(s: string, max = 600): string {
  const t = s.trim();
  const head = cut(t, max);
  return head.length < t.length ? head + c.dim(` … (+${t.length - head.length})`) : t;
}

/** Агентское окружение: без маркера родительской сессии Claude Code, из-за которого вложенный запуск ведёт себя иначе. */
export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const e = { ...env };
  delete e.CLAUDECODE;
  delete e.ELECTRON_RUN_AS_NODE;
  e.NO_COLOR = '1';
  return e;
}

/** Сбой агента: сообщение человеку и причина. */
export interface Failure {
  kind: FailureKind;
  error: string;
}
const failure = (kind: FailureKind, error: string): Failure => ({ kind, error });

/** Понятное сообщение для типовых сбоев агента. */
export const explainError = (agent: string, raw: string, auth: 'proxy' | 'login' | 'env' = 'proxy'): string =>
  explainFailure(agent, raw, auth).error;

export function requestTooLarge(agent: string, raw: string): Failure | undefined {
  const status = /\b(?:http(?:\/\d+(?:\.\d+)?)?|status(?:[ _]?code)?)["']?[ \t]*[:=]?[ \t]*["']?413\b/i;
  const standalone = /^[ \t]*(?:error:[ \t]*)?413(?: content too large)?[ \t]*$/im;
  if (status.test(raw) || standalone.test(raw) || /\b(?:payload too large|request entity too large|request_too_large)\b/i.test(raw))
    return failure(
      'agent_limit',
      `${agent}: История чата и вложения слишком большие для одного запроса. Создайте новый чат и кратко опишите в нём, что уже сделано`,
    );
}

/** Советы codex exec resume могут идти сразу за причиной сбоя в той же строке. */
export function stripCodexHints(raw: string): string {
  const hint =
    /[ \t]*(?:-[ \t]*)?\bTo (?:review requests yourself, run this turn from the TUI\.|change the thread['’]s saved reviewer, pass\b.*|disable approval prompts for this and future turns, pass\b.*)/gi;
  const cleaned = raw.replace(hint, '');
  return cleaned === raw ? raw : cleaned.trim();
}

/** То же с причиной: её определяет та же ветка, что выбрала сообщение. */
export function explainFailure(agent: string, raw: string, auth: 'proxy' | 'login' | 'env' = 'proxy'): Failure {
  raw = stripAnsi(raw);
  if (agent === 'codex') raw = stripCodexHints(raw);
  const limit = requestTooLarge(agent, raw);
  if (limit) return limit;
  // Пробный баланс PurpleSchool: прокси объясняет сам, какая модель доступна и где оформить подписку.
  const trial = /Модель «[^»]+» недоступна на пробном балансе[^"\n]*/.exec(raw);
  if (trial) return failure('trial', `${agent}: ${trial[0].replace(/\\n/g, ' ').trim()}`);
  const t = raw.toLowerCase();
  if (
    /invalid api key|invalid x-api-key|authentication_error|unauthorized|\b401\b|not logged in|please run \/login|login required/.test(t)
  ) {
    if (auth === 'env')
      return failure(
        'auth',
        `${agent}: ключ из окружения (ANTHROPIC_API_KEY или ANTHROPIC_AUTH_TOKEN, адрес — ANTHROPIC_BASE_URL) не подошёл. Проверьте их в файле шелла или в настройках, во вкладке «Модели», выключите «Ключ Claude из окружения».`,
      );
    if (auth === 'login')
      return failure(
        'auth',
        `${agent}: агент не авторизован. Выполните в терминале «${agent}» и войдите в аккаунт, либо войдите в аккаунт PurpleSchool в настройках.`,
      );
    return failure('auth', `${agent}: прокси PurpleSchool отклонил ключ. Выберите действующий ключ в настройках, во вкладке «Аккаунт».`);
  }
  if (/credit balance|insufficient|quota|billing|payment required|\b402\b|out of (tokens|credits)/.test(t)) {
    return failure('balance', `${agent}: закончились токены или кредиты на балансе PurpleSchool.`);
  }
  if (/rate.?limit|\b429\b|overloaded|\b529\b/.test(t)) {
    return failure('rate_limit', `${agent}: превышен лимит запросов или модель перегружена. Повторите позже.`);
  }
  if (/model.*(not found|does not exist|not available|unsupported)|unknown model|invalid model/.test(t)) {
    return failure('model', `${agent}: модель недоступна. Проверьте имя модели для роли в настройках.`);
  }
  if (/enotfound|econnrefused|etimedout|network|fetch failed|connection error|getaddrinfo/.test(t)) {
    return failure('network', `${agent}: нет соединения с прокси PurpleSchool. Проверьте сеть.`);
  }
  // Длинные строки без пробелов — base64 картинок и прочий бинарный мусор, причину они не объясняют.
  const line = raw
    .trim()
    .split('\n')
    .filter((l) => l.trim() && !/^[A-Za-z0-9+/=]{80,}$/.test(l.trim()))
    .slice(-3)
    .join(' ')
    .slice(0, 400);
  const kind = /timed? ?out/.test(t)
    ? 'timeout'
    : /prompt is too long|context (length|window)|maximum context/.test(t)
      ? 'agent_limit'
      : !line || /^код выхода \S+$/.test(line)
        ? 'agent_exit'
        : 'other';
  return failure(kind, `${agent}: ${line || 'завершился с ошибкой без сообщения'}`);
}

/** Без ANSI-последовательностей — вывод инструментов для чата. */
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

/** Вывод инструмента для чата: без ANSI и base64, не длиннее max. */
export function plainOutput(s: string, max = 2000): string {
  const t = stripAnsi(s)
    .split('\n')
    .filter((l) => !/^[A-Za-z0-9+/=]{200,}$/.test(l.trim()))
    .join('\n')
    .trim();
  return clipText(t, max);
}

/** Шаг без пустых полей: в файле чата и в сравнениях не остаётся undefined. */
export function defined<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}
