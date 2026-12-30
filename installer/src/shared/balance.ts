// Баланс токенов PurpleSchool: когда он пуст и где его пополнить.

/** Тарифы и пакеты — та же страница, что в PurpleFlow; метки показывают, что человек пришёл из установщика. */
export const TOKENS_URL =
  'https://purpleschool.ru/ai-for-code?utm_source=purpleflow-installer&utm_medium=app&utm_campaign=balance#ai-proxy-plans';

/** Пуст ли кошелёк по ответу GET /public/ai-proxy/overview; null — из ответа не понять. */
export function isEmptyBalance(overview: unknown): boolean | null {
  const b = (overview as { balance?: { remainingUnits?: unknown; usedPercentage?: unknown } | null } | null)?.balance;
  if (!b || b.remainingUnits == null || b.remainingUnits === '') return null;
  const left = Number(b.remainingUnits);
  if (!Number.isFinite(left)) return null;
  return left <= 0 || Number(b.usedPercentage) >= 100;
}
