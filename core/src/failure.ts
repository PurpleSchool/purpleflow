import type { FailureKind } from './model/failure.js';

/** Ошибка с причиной: её называет тот, кто знает, что сломалось, — по тексту причину не угадать. */
export class FailureError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Причина пойманной ошибки; место на диске кончается где угодно — его узнаём по коду. */
export function failureOf(e: unknown): FailureKind {
  if ((e as NodeJS.ErrnoException | null)?.code === 'ENOSPC' || /^ENOSPC\b/.test((e as Error | null)?.message ?? '')) return 'disk';
  return e instanceof FailureError ? e.kind : 'other';
}
