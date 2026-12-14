// Протокол ядра: события (ядро → окно) и команды (окно → ядро).

import type { ChatFile } from './chat.js';
import type { FailureKind } from './failure.js';
import type {
  ControlAction,
  GateId,
  LimitTrigger,
  LineComment,
  ManagerMessage,
  PreviewState,
  ReviewResult,
  ReviewTarget,
  RunFile,
  RunMode,
  RunStatus,
  StageId,
  TestResult,
  Workspace,
} from './run.js';
import type { PrFollowupItem } from './pr.js';

/** Чем закончился прогон — для статистики; message — тот же исход словами для человека. */
export type FinishReason =
  | 'done'
  | 'user_stop'
  | 'paused'
  | 'unqueued'
  | 'start_failed'
  | 'stage_failed'
  | 'plan_invalid'
  | 'no_checks'
  | 'checks_red'
  | 'limit_stop'
  | 'cancelled';

/** Решение человека (или автопилота) на воротах. answer — ответы на вопросы уточнения. */
export type GateDecisionKind = 'approve' | 'reject' | 'cancel' | 'accept' | 'fix' | 'answer';

/** Как прогон ушёл с ворот, не получив на них решения. */
export type GateLeftVia = 'control_restart' | 'control_replan' | 'skip_checks' | 'stop' | 'delete';

/** Почему прогон встал на воротах limit: что исчерпало попытки и сколько их было. */
export interface GateLimitInfo {
  cause: 'attempts' | 'loop';
  attempts: number;
  max: number;
  trigger?: LimitTrigger;
}

export type CoreEvent =
  /** Лимиты агентов обновились (подвал боковой панели перечитает). */
  | { type: 'limits.updated' }
  | { type: 'stage.started'; runId: string; stage: StageId; attempt: number }
  | { type: 'agent.output'; runId: string; stage: StageId; text: string }
  | { type: 'tests.result'; runId: string; result: TestResult }
  | { type: 'review.result'; runId: string; result: ReviewResult }
  | {
      type: 'gate.waiting';
      runId: string;
      gate: GateId;
      message?: string;
      /** Ворота limit: кончились попытки реализации или исполнитель и ревьюер ходят по кругу. */
      limit?: GateLimitInfo;
      /** Прогон идёт на автопилоте: на воротах может решить он сам. */
      autopilot?: boolean;
    }
  /** Решение на воротах — от человека или автопилота; пишется до продолжения прогона, раньше следующих ворот. */
  | { type: 'gate.decided'; runId: string; gate: GateId; decision: GateDecisionKind; by: 'human' | 'autopilot'; limit?: GateLimitInfo }
  /** Прогон ушёл с ворот без решения на них: «Переделать попытку», «Вернуться к плану», «Пропустить проверки», «Стоп», удаление. */
  | { type: 'gate.left'; runId: string; gate: GateId; via: GateLeftVia }
  | { type: 'stage.failed'; runId: string; stage: StageId; error: string; kind: FailureKind }
  /** kind — почему прогон не начался (reason: start_failed); у сбоя стадии причина — в stage.failed. */
  | { type: 'run.finished'; runId: string; status: RunStatus; message?: string; reason?: FinishReason; kind?: FailureKind }
  /** Кадр браузера агента визуальной проверки (JPEG base64); null — трансляция закончилась. */
  | { type: 'visual.frame'; runId: string; frame: { data: string; url: string; width: number; height: number } | null }
  /** Вкладки владельца в окне больше не нужны (визуальная проверка или самопроверка кончилась) — окно их закрывает. */
  | { type: 'browser.drop'; owner: string }
  /** Приложение прогона для ручной проверки во вкладке «Браузер». */
  | { type: 'preview.state'; runId: string; state: PreviewState }
  /** Снимок run.json после каждого изменения — UI просто перерисовывается. */
  | { type: 'run.updated'; run: RunFile }
  /** Чат менеджера прогона изменился; thinking — менеджер готовит ответ. */
  | { type: 'manager.updated'; runId: string; messages: ManagerMessage[]; thinking: boolean }
  | { type: 'run.deleted'; runId: string }
  /** Чат изменился: новое сообщение, кусок ответа или конец хода; busy — агент отвечает. */
  | { type: 'chat.updated'; chat: ChatFile; busy: boolean }
  | { type: 'chat.deleted'; chatId: string }
  /** Агент чата вызвал инструмент ядра (app_*, ui_show) — для статистики. */
  | { type: 'agent.tool'; chatId: string; tool: string; ok: boolean };

export interface StartRunInput {
  projectPath: string;
  task: string;
  testCommand: string;
  setupCommand?: string;
  lintCommand?: string;
  mode?: RunMode;
  /** Режим «Ревью кода»: что проверить. task тогда — на чём сосредоточиться (можно пустым). */
  reviewTarget?: ReviewTarget;
  /** Визуальная проверка: команда запуска приложения ({port} — свободный порт) и адрес. */
  runCommand?: string;
  appUrl?: string;
  visual?: boolean;
  autopilot?: boolean;
  visualNotes?: string;
  envFiles?: string[];
  workspace?: Workspace;
  /** Ветка, от которой начать задачу; по умолчанию — текущая ветка проекта. */
  baseBranch?: string;
  /** Своё имя ветки задачи (например, по задаче в Jira); по умолчанию — префикс проекта + id задачи. */
  branch?: string;
  /** Изображения к задаче (скриншоты, макеты) — байты из окна. */
  attachments?: { name: string; data: Uint8Array }[];
  /** Вложения прошлого прогона (следующая часть задачи) — копируются как есть. */
  attachmentPaths?: string[];
}

export type CoreCommand =
  | { type: 'run.start'; input: StartRunInput }
  | { type: 'run.resume'; runId: string }
  /** Вернуть отменённый прогон на стадию, где его отменили, — если рабочая копия ещё на месте. */
  | { type: 'run.restore'; runId: string }
  | { type: 'gate.approve'; runId: string; comment?: string }
  | { type: 'gate.reject'; runId: string; comment: string; lineComments?: LineComment[] }
  | { type: 'gate.cancel'; runId: string }
  /** Попытки исчерпаны: человек принимает как есть и идёт на приёмку. */
  | { type: 'gate.accept'; runId: string }
  /** Ответы на вопросы уточнения (пустой список — продолжить без ответов). */
  | { type: 'gate.answer'; runId: string; answers: { q: string; a: string }[] }
  /** Приёмка: небольшая правка в той же ветке — потом только проверки и снова приёмка, без ревью и визуальной. */
  | { type: 'gate.fix'; runId: string; comment: string; lineComments?: LineComment[] }
  | { type: 'run.stop'; runId: string }
  /** Управление на ходу: заметка, пауза, переделать попытку, вернуться к плану. */
  | { type: 'run.control'; runId: string; action: ControlAction }
  /** Не ждать реализации и проверок: остановить текущую попытку и перейти к ревью (или приёмке). */
  | { type: 'run.skipChecks'; runId: string }
  /** Ещё раз визуальная проверка (например, после правки команды запуска) — с приёмки или остановленного прогона. */
  | { type: 'run.rerunVisual'; runId: string }
  | { type: 'run.merge'; runId: string; target: string }
  /** Отправить ветку в origin и открыть Pull/Merge Request в base. */
  | { type: 'run.pr'; runId: string; base: string }
  /** Влить открытый PR/MR средствами провайдера (gh pr merge / слияние MR в GitLab). */
  | { type: 'run.prMerge'; runId: string }
  | { type: 'run.prFollowup'; runId: string; items: PrFollowupItem[]; note?: string }
  | { type: 'run.updateBranch'; runId: string; from?: string }
  /** Удалить прогон: рабочую копию, данные приложения и, по желанию, ветку purpleflow/<id>. */
  | { type: 'run.delete'; runId: string; deleteBranch: boolean };
