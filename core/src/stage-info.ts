// Названия стадий и гейты.

import type { AgentKind, RunFile, StageId } from './types.js';

export const STAGE_TITLES: Record<StageId, string> = {
  clarify: 'Уточнение',
  gate0: 'Ответы на вопросы',
  plan: 'План',
  gate1: 'Утверждение плана',
  implement: 'Реализация',
  tests: 'Проверки',
  baseline: 'Базовые проверки',
  visual: 'Визуальная проверка',
  review: 'Ревью',
  gate2: 'Приёмка',
  limit: 'Нужно решение',
  finish: 'Завершение',
};

export function isGate(s: StageId): boolean {
  return s === 'gate0' || s === 'gate1' || s === 'gate2' || s === 'limit';
}

/** Агент, который выполняет стадию; undefined — стадия без агента. */
export function stageAgent(run: Pick<RunFile, 'agents'>, s: StageId): AgentKind | undefined {
  if (s === 'clarify' || s === 'plan') return run.agents.planner;
  if (s === 'implement') return run.agents.executor;
  if (s === 'review') return run.agents.reviewer;
  if (s === 'visual') return run.agents.visual ?? 'claude';
  return undefined;
}
