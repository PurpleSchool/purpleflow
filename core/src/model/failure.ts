// Причина сбоя — категория для статистики и подсказок вместо текста ошибки: в тексте бывают пути, ключи и куски кода.

/**
 * trial, auth, balance, rate_limit, model, network — доступ и модель; timeout — вышло время; agent_hung — агент молчал
 * и остановлен; agent_exit — завершился без ответа; agent_limit — предел ходов, токенов или бюджета; bad_answer — ответ
 * не в том формате; tool_missing — CLI нет или не запустился; setup — подготовка проекта; app_start — приложение
 * не поднялось; workspace — git, рабочая копия, OpenSpec; disk — место на диске.
 */
export type FailureKind =
  | 'trial'
  | 'auth'
  | 'balance'
  | 'rate_limit'
  | 'model'
  | 'network'
  | 'timeout'
  | 'agent_hung'
  | 'agent_exit'
  | 'agent_limit'
  | 'bad_answer'
  | 'tool_missing'
  | 'setup'
  | 'app_start'
  | 'workspace'
  | 'disk'
  | 'other';
