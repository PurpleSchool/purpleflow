import type { ChatFile, CoreCommand, CoreEvent, FailureKind, GateLimitInfo, RunFile } from '@purpleflow/core';
import { nodeKind, type CanvasNode, type CanvasOp, type NodeKind } from './canvas';
import { presetOf } from './presets';

/**
 * Статистика: какие шаги проходят настройка и задачи. Сервер принимает только события и значения из своего белого
 * списка и отклоняет пачку целиком, если что-то не так, поэтому новое событие или поле сначала добавляется
 * в automation (src/core/purpleflow-event), выкатывается, и только потом начинает отправляться отсюда.
 */
export interface UsageEvent {
  name: string;
  occurredAt: string;
  props?: Record<string, string | number | boolean>;
}

type UsageDraft = Omit<UsageEvent, 'occurredAt'>;

/** Как на сервере: имя модели без пробелов и путей; иное не отправляем — сервер отклонил бы всю пачку. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,79}$/;

/** Шаги до первой задачи и причины сбоев — те же списки, что в белом списке сервера. */
export const SETUP_STEPS = [
  'welcome',
  'login',
  'register',
  'key',
  'settings',
  'check',
  'project',
  'project_added',
  'project_skipped',
] as const;
export const SETUP_FAIL_REASONS = ['auth', 'network', 'key', 'tools', 'check', 'project', 'unknown'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
export type SetupFailReason = (typeof SETUP_FAIL_REASONS)[number];

/**
 * Причина сбоя по тексту — только для старых записей: новые ошибки приходят из ядра с причиной (errorKind), и гадать
 * по тексту нельзя — в нём бывают слова из кода и вывода команд («billing.ts» — не про баланс).
 */
const FAILURE_PATTERNS: [FailureKind, RegExp][] = [
  ['trial', /пробном балансе/],
  [
    'auth',
    /не авторизован|отклонил ключ|не подош[её]л|invalid api key|invalid x-api-key|authentication_error|unauthorized|\b401\b|not logged in|\/login|login required/,
  ],
  [
    'balance',
    /закончились токены|квота исчерпана|недостаточно (средств|токенов)|credit balance|insufficient|quota|billing|payment required|\b402\b|out of (tokens|credits)/,
  ],
  ['rate_limit', /лимит запросов|перегружена|rate.?limit|\b429\b|overloaded|\b529\b/],
  ['model', /модель недоступна|model.*(not found|does not exist|not available|unsupported)|unknown model|invalid model/],
  ['network', /нет соединения|enotfound|econnrefused|econnreset|network|fetch failed|connection error|getaddrinfo/],
  ['timeout', /timed? ?out|etimedout|таймаут|время ожидания/],
];

export function failureKind(text: string | undefined): FailureKind {
  const t = (text ?? '').toLowerCase();
  for (const [kind, re] of FAILURE_PATTERNS) if (re.test(t)) return kind;
  return 'other';
}

/** Событие настройки из окна: только известные шаги и причины, остальное отбрасывается. */
export function usageFromSetup(step: unknown, reason?: unknown): UsageDraft | null {
  if (!(SETUP_STEPS as readonly unknown[]).includes(step)) return null;
  if (reason === undefined) return { name: 'setup_step', props: { step: step as string } };
  const r = (SETUP_FAIL_REASONS as readonly unknown[]).includes(reason) ? (reason as string) : 'unknown';
  return { name: 'setup_failed', props: { step: step as string, reason: r } };
}

/**
 * Команда, которую ядро успешно выполнило. run_started — отдельно, по самому прогону (usageFromRunStart);
 * решения на воротах — событием ядра gate.decided: оно приходит раньше следующих ворот и покрывает автопилот.
 */
export function usageFromCommand(cmd: CoreCommand): UsageDraft | null {
  if (cmd.type === 'run.pr') return { name: 'pr_created', props: { runId: cmd.runId } };
  // Результат задачи влит: «Влить» в ветку или слияние открытого PR у провайдера — главный признак, что задача пригодилась.
  if (cmd.type === 'run.merge') return { name: 'run_merged', props: { runId: cmd.runId, via: 'merge' } };
  if (cmd.type === 'run.prMerge') return { name: 'run_merged', props: { runId: cmd.runId, via: 'pr' } };
  return null;
}

/**
 * Работа через PurpleSchool включена или выключена в настройках: выключил — агенты идут через свою подписку или ключ,
 * а не через баланс PurpleSchool. Событие — только на смену, повторное сохранение того же значения не пишется.
 */
export function usageFromProxyToggle(before: boolean, after: boolean): UsageDraft | null {
  return before === after ? null : { name: 'proxy_toggled', props: { enabled: after } };
}

/** Вход в аккаунт PurpleSchool: логин или регистрация; onboarded — уже после первой настройки (из «Аккаунта», подсказки). */
export function usageFromSignIn(via: 'login' | 'register', onboarded: boolean): UsageDraft {
  return { name: 'account_signed_in', props: { via, onboarded } };
}

/** Ворота limit: причина, попытки и что их исчерпало. */
function limitProps(limit: GateLimitInfo | undefined) {
  if (!limit) return {};
  return { cause: limit.cause, attempts: limit.attempts, limit: limit.max, ...(limit.trigger ? { trigger: limit.trigger } : {}) };
}

/** Старт прогона: режим, пресет, агент и модель исполнителя, уровень рассуждений, идёт ли через AI-прокси PurpleSchool. */
export function usageFromRunStart(run: Pick<RunFile, 'id' | 'mode' | 'agents' | 'models' | 'efforts'>, proxy: boolean): UsageDraft {
  const agent = run.agents.executor;
  const model = run.models.executor?.trim() || 'default';
  const effort = run.efforts?.executor;
  return {
    name: 'run_started',
    props: {
      runId: run.id,
      mode: run.mode,
      preset: presetOf(run.agents, run.models),
      agent,
      ...(MODEL_NAME.test(model) ? { model } : {}),
      ...(effort ? { effort } : {}),
      proxy,
    },
  };
}

export function usageFromCoreEvent(e: CoreEvent): UsageDraft | null {
  switch (e.type) {
    case 'gate.waiting':
      return {
        name: 'gate_waiting',
        props: {
          runId: e.runId,
          gate: e.gate,
          ...limitProps(e.limit),
          ...(e.autopilot !== undefined ? { autopilot: e.autopilot } : {}),
        },
      };
    case 'gate.decided':
      return {
        name: 'gate_decided',
        props: { runId: e.runId, gate: e.gate, decision: e.decision, by: e.by, ...limitProps(e.limit) },
      };
    case 'gate.left':
      return { name: 'gate_left', props: { runId: e.runId, gate: e.gate, via: e.via } };
    case 'tests.result':
      return {
        name: 'tests_finished',
        props: { runId: e.runId, passed: e.result.passed, durationMs: Math.max(0, Math.round(e.result.durationMs)) },
      };
    case 'review.result':
      return { name: 'review_finished', props: { runId: e.runId, hasBlocking: e.result.blocking.length > 0 } };
    case 'stage.failed':
      return { name: 'stage_failed', props: { runId: e.runId, stage: e.stage, kind: e.kind } };
    case 'run.finished':
      return e.status === 'finished' || e.status === 'stopped' || e.status === 'cancelled'
        ? {
            name: 'run_finished',
            props: { runId: e.runId, status: e.status, ...(e.reason ? { reason: e.reason } : {}), ...(e.kind ? { kind: e.kind } : {}) },
          }
        : null;
    default:
      return null;
  }
}

/**
 * Предложения оплаты и входа: где показали и почему. Место и причина — из списков, как на сервере;
 * shown — плашку увидели (один раз на плашку), click — нажали кнопку.
 */
export const CTA_PLACES = [
  'chat_error',
  'design_bubble',
  'run_error',
  'compose',
  'sidebar',
  'media_offer',
  'media_settings',
  'account',
  'models',
  'manager',
  'connection',
  'action_error',
] as const;
export const CTA_REASONS = ['balance', 'trial', 'auth', 'low', 'expiring', 'images', 'plans'] as const;
export type CtaPlace = (typeof CTA_PLACES)[number];
export type CtaReason = (typeof CTA_REASONS)[number];

export function usageFromCta(action: unknown, place: unknown, reason: unknown): UsageDraft | null {
  if (action !== 'shown' && action !== 'click') return null;
  if (!(CTA_PLACES as readonly unknown[]).includes(place) || !(CTA_REASONS as readonly unknown[]).includes(reason)) return null;
  return { name: action === 'shown' ? 'cta_shown' : 'cta_clicked', props: { place: place as string, reason: reason as string } };
}

/**
 * Действие в чате, которое ядро успешно выполнило (вызов окна core:call): коммит, PR, задача из чата, новый макет.
 * Аргументы — как у методов ядра; из них берётся только id чата и флаг отправки, текст не трогаем.
 */
export function usageFromChatCall(method: string, args: readonly unknown[]): UsageDraft | null {
  const chatId = args[0];
  if (method === 'newDesignFile') return { name: 'design_file_created' };
  if (method === 'newCanvasFile') return { name: 'canvas_file_created' };
  if (typeof chatId !== 'string' || !CHAT_ID.test(chatId)) return null;
  if (method === 'chatCommit')
    return { name: 'chat_commit', props: { chatId, push: Boolean((args[1] as { push?: boolean } | undefined)?.push) } };
  if (method === 'chatOpenPr') return { name: 'chat_pr_created', props: { chatId } };
  if (method === 'chatToTask') return { name: 'chat_to_task', props: { chatId } };
  return null;
}

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);

/** Инструменты PurpleFlow для агента — список, как на сервере; чужие MCP-серверы сюда не попадают: их имена — данные человека. */
export const AGENT_TOOLS = [
  'canvas_overview',
  'canvas_get',
  'canvas_add',
  'canvas_update',
  'canvas_questions',
  'canvas_mark_built',
  'canvas_proto_kit',
  'canvas_remove',
  'design_execute',
  'design_overview',
  'design_tree',
  'design_node',
  'design_style',
  'design_repeats',
  'design_clone',
  'design_find',
  'design_screenshot',
  'design_set',
  'design_insert',
  'design_move',
  'design_remove',
  'design_variable',
  'design_themes',
  'design_lint',
  'design_image',
  'design_export',
  'design_code',
  'design_tokens',
  'design_assets',
  'design_compare',
  'design_component',
  'design_check',
  'app_start',
  'app_status',
  'app_logs',
  'app_stop',
  'ui_show',
] as const;
export type AgentTool = (typeof AGENT_TOOLS)[number];

/** Чем человек пользуется сам — список, как на сервере. */
export const FEATURES = [
  'canvas_note',
  'canvas_document',
  'canvas_prototype',
  'canvas_media',
  'canvas_file',
  'canvas_map',
  'canvas_task',
  'canvas_questions',
  'canvas_card',
  'canvas_link',
  'canvas_group',
  'canvas_doc_comment',
  'design_edit',
  'design_library',
  'design_tokens_export',
  'improve_prompt',
  'dictation',
  'terminal',
  'chat_browser',
  'run_preview',
  'run_manager',
  'skill_install',
  'mcp_install',
] as const;
export type Feature = (typeof FEATURES)[number];

const NODE_FEATURE: Record<NodeKind, Feature> = {
  document: 'canvas_document',
  note: 'canvas_note',
  card: 'canvas_card',
  questions: 'canvas_questions',
  mindmap: 'canvas_map',
  image: 'canvas_media',
  video: 'canvas_media',
  prototype: 'canvas_prototype',
  file: 'canvas_file',
  canvas: 'canvas_file',
  link: 'canvas_link',
  group: 'canvas_group',
};
const nodeFeature = (n: CanvasNode): Feature => (n.pf?.task === true ? 'canvas_task' : NODE_FEATURE[nodeKind(n)]);

/** Что человек положил на доску: только виды новых нод, без текста и путей. */
export const featuresOfOps = (ops: readonly CanvasOp[]): Feature[] => [
  ...new Set(ops.flatMap((o) => (o.op === 'add' ? [nodeFeature(o.node)] : []))),
];

const CALL_FEATURE: Record<string, Feature> = {
  improvePrompt: 'improve_prompt',
  startPreview: 'run_preview',
  askManager: 'run_manager',
  installSkill: 'skill_install',
  installMcp: 'mcp_install',
};
export const featureOfCall = (method: string): Feature | null => (Object.hasOwn(CALL_FEATURE, method) ? CALL_FEATURE[method] : null);

/** Чем пользовались: раз в день на возможность — видно, сколько людей ею пользуется, а очередь не растёт от каждой правки. */
export class FeatureTracker {
  private day = '';
  private seen = new Set<Feature>();

  use(feature: Feature, now = new Date()): UsageDraft | null {
    const day = now.toDateString();
    if (day !== this.day) {
      this.day = day;
      this.seen.clear();
    }
    if (this.seen.has(feature)) return null;
    this.seen.add(feature);
    return { name: 'feature_used', props: { feature } };
  }
}

/** Как на сервере: id чата из createChat — `chat-<время base36>-<6 hex>`. */
const CHAT_ID = /^chat-[0-9a-z]{1,12}-[0-9a-f]{6}$/;

/**
 * Ходы чата, «Дизайна» и «Доски» из событий ядра chat.updated: busy false → true — ход начался, true → false — кончился.
 * Помнит занятость чатов и вызовы инструментов за ход; по удалению чата забывает его.
 */
export class ChatUsageTracker {
  private busy = new Map<string, boolean>();
  private tools = new Map<string, Map<AgentTool, { calls: number; errors: number }>>();

  /** Агент вызвал инструмент PurpleFlow. Уйдёт в конце хода одним событием на инструмент, а не на каждый вызов. */
  tool(chatId: string, name: string, ok: boolean) {
    if (!CHAT_ID.test(chatId) || !isOneOf(AGENT_TOOLS, name)) return;
    const turn = this.tools.get(chatId) ?? new Map<AgentTool, { calls: number; errors: number }>();
    const n = turn.get(name) ?? { calls: 0, errors: 0 };
    turn.set(name, { calls: n.calls + 1, errors: n.errors + (ok ? 0 : 1) });
    this.tools.set(chatId, turn);
  }

  update(e: CoreEvent, proxy: () => boolean): UsageDraft[] {
    if (e.type === 'chat.deleted') {
      this.busy.delete(e.chatId);
      this.tools.delete(e.chatId);
      return [];
    }
    if (e.type !== 'chat.updated') return [];
    const { chat, busy } = e;
    const was = this.busy.get(chat.id) ?? false;
    this.busy.set(chat.id, busy);
    if (was === busy || !CHAT_ID.test(chat.id)) return [];
    const used = [...(this.tools.get(chat.id) ?? [])];
    this.tools.delete(chat.id);
    if (busy) return [chatTurnStarted(chat, proxy())];
    return [chatTurnFinished(chat), ...used.map(([tool, n]) => agentToolUsed(chat, tool, n))];
  }
}

const surfaceOf = (chat: ChatFile) => (chat.design ? 'design' : chat.canvas ? 'canvas' : 'chat');

/** Как PURPLEFLOW_EVENT_MAX_COUNT на сервере. */
const MAX_COUNT = 1000;

function agentToolUsed(chat: ChatFile, tool: AgentTool, n: { calls: number; errors: number }): UsageDraft {
  return {
    name: 'agent_tool_used',
    props: {
      chatId: chat.id,
      surface: surfaceOf(chat),
      agent: chat.agent,
      tool,
      calls: Math.min(MAX_COUNT, n.calls),
      errors: Math.min(MAX_COUNT, n.errors),
    },
  };
}

function chatTurnStarted(chat: ChatFile, proxy: boolean): UsageDraft {
  const model = chat.model.trim() || 'default';
  return {
    name: 'chat_turn_started',
    props: {
      chatId: chat.id,
      surface: surfaceOf(chat),
      agent: chat.agent,
      ...(MODEL_NAME.test(model) ? { model } : {}),
      proxy,
      project: Boolean(chat.projectPath),
      first: chat.messages.filter((m) => m.role === 'user' && !m.queued).length <= 1,
    },
  };
}

function chatTurnFinished(chat: ChatFile): UsageDraft {
  const answer = [...chat.messages].reverse().find((m) => m.role === 'assistant');
  const status = answer?.stopped ? 'stopped' : answer?.error ? 'error' : 'ok';
  const durationMs = answer?.durationMs;
  return {
    name: 'chat_turn_finished',
    props: {
      chatId: chat.id,
      surface: surfaceOf(chat),
      status,
      ...(status === 'error' ? { kind: answer?.errorKind ?? failureKind(answer?.error) } : {}),
      ...(typeof durationMs === 'number' && durationMs >= 0 && durationMs <= 7 * 24 * 3600_000
        ? { durationMs: Math.round(durationMs) }
        : {}),
    },
  };
}

/** sent — принято; rejected — сервер отказал, повтор не поможет; failed — стоит повторить позже. */
export type UsageSendResult = 'sent' | 'rejected' | 'failed';

/**
 * Белый список, который сервер уже принимает (automation, 04.12.2026).
 * Новое поле сначала выкатывается на сервере; пока не выкатилось, пачку с ним сервер отклоняет целиком —
 * тогда событие уходит урезанным до этого списка, а не теряется вместе с соседями по пачке.
 * Новые причины сбоя, «Доска», agent_tool_used и feature_used (automation, 14.12.2026) сюда допишем, когда сервер с ними
 * выкатится: до тех пор отклонённая пачка уходит без них, а не делится пополам до одиночных запросов.
 */
const OLD_KINDS = ['trial', 'auth', 'balance', 'rate_limit', 'model', 'network', 'timeout', 'other'] as const;
const OLD_SURFACES = ['chat', 'design'] as const;
const SERVER_RULES: Record<string, Record<string, true | readonly string[]>> = {
  app_opened: {},
  app_first_launch: {},
  setup_completed: {},
  setup_step: { step: true },
  setup_failed: { step: true, reason: true },
  run_started: { runId: true, mode: true, preset: true, agent: true, model: true, effort: true, proxy: true },
  gate_waiting: { runId: true, gate: true, cause: true, attempts: true, limit: true, trigger: true, autopilot: true },
  gate_decided: { runId: true, gate: true, decision: true, by: true, cause: true, attempts: true, limit: true, trigger: true },
  gate_left: { runId: true, gate: true, via: true },
  tests_finished: { runId: true, passed: true, durationMs: true },
  review_finished: { runId: true, hasBlocking: true },
  stage_failed: { runId: true, stage: true, kind: OLD_KINDS },
  run_finished: { runId: true, status: true, reason: true },
  pr_created: { runId: true },
  run_merged: { runId: true, via: true },
  proxy_toggled: { enabled: true },
  account_signed_in: { via: true, onboarded: true },
  trial_claimed: {},
  chat_turn_started: { chatId: true, surface: OLD_SURFACES, agent: true, model: true, proxy: true, project: true, first: true },
  chat_turn_finished: { chatId: true, surface: OLD_SURFACES, status: true, kind: OLD_KINDS, durationMs: true },
  chat_commit: { chatId: true, push: true },
  chat_pr_created: { chatId: true },
  chat_to_task: { chatId: true },
  design_file_created: {},
  cta_shown: { place: true, reason: true },
  cta_clicked: { place: true, reason: true },
};

/** Событие в том виде, который примет и старый сервер: то же самое, если урезать нечего; null — такого события он не знает. */
export function downgradeUsage(e: UsageEvent): UsageEvent | null {
  const rules = Object.hasOwn(SERVER_RULES, e.name) ? SERVER_RULES[e.name] : null;
  if (!rules) return null;
  const props = Object.fromEntries(
    Object.entries(e.props ?? {}).filter(([k, v]) => {
      const rule = Object.hasOwn(rules, k) ? rules[k] : undefined;
      return rule === true || (Array.isArray(rule) && rule.includes(v as string));
    }),
  );
  return Object.keys(props).length === Object.keys(e.props ?? {}).length ? e : { ...e, props };
}

const BATCH_SIZE = 50;
const MAX_QUEUED = 500;

export class UsageQueue {
  private items: UsageEvent[] = [];
  private flushing: Promise<void> | null = null;

  constructor(
    private readonly send: (batch: UsageEvent[]) => Promise<UsageSendResult>,
    private readonly downgrade: (e: UsageEvent) => UsageEvent | null = downgradeUsage,
  ) {}

  get size() {
    return this.items.length;
  }

  push(event: UsageEvent) {
    this.items.push(event);
    if (this.items.length > MAX_QUEUED) this.items.shift();
  }

  clear() {
    this.items = [];
  }

  /** Параллельный вызов присоединяется к идущей отправке: одно событие не уйдёт дважды. */
  flush(): Promise<void> {
    this.flushing ??= this.drain().finally(() => (this.flushing = null));
    return this.flushing;
  }

  private async drain() {
    while (this.items.length > 0) {
      const batch = this.items.slice(0, BATCH_SIZE);
      const done = new Set<UsageEvent>();
      const ok = await this.deliver(batch, done);
      // Пока шла отправка, очередь могла быть очищена выключателем.
      this.items = this.items.filter((item) => !done.has(item));
      if (!ok) return;
    }
  }

  /**
   * Сервер отклоняет пачку целиком из-за одного незнакомого поля или значения. Тогда пачка уходит урезанной
   * до того, что он уже принимает, а если и так нет — делится пополам, пока не останется одно плохое событие:
   * выбрасывается только оно. done — отправленные и выброшенные; false — сбой сети, остальное повторим позже.
   */
  private async deliver(batch: UsageEvent[], done: Set<UsageEvent>): Promise<boolean> {
    const result = await this.send(batch);
    if (result === 'failed') return false;
    if (result === 'sent') {
      for (const e of batch) done.add(e);
      return true;
    }
    const lowered = batch.map((e) => this.downgrade(e));
    if (lowered.some((e, i) => e !== batch[i])) {
      const fallback = lowered.filter((e): e is UsageEvent => e !== null);
      const second = fallback.length ? await this.send(fallback) : 'sent';
      if (second === 'failed') return false;
      if (second === 'sent') {
        for (const e of batch) done.add(e);
        return true;
      }
    }
    if (batch.length === 1) {
      done.add(batch[0]);
      return true;
    }
    const mid = Math.ceil(batch.length / 2);
    return (await this.deliver(batch.slice(0, mid), done)) && (await this.deliver(batch.slice(mid), done));
  }
}
