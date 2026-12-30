// Оплата и вход PurpleSchool: почему предлагаем, куда ведём и когда предупреждать заранее.
// Только чистые функции — их проверяют тесты; хук баланса — в useBalance.ts, плашки — в components/BillingCta.tsx.
import type { FailureKind } from '@purpleflow/core';
import type { AccountOverview } from '../../../shared/ipc';
import { failureKind, type CtaPlace, type CtaReason } from '../../../shared/usage-events';

const PLANS_PAGE = 'https://purpleschool.ru/ai-for-code';

/** Страница тарифов с меткой, откуда пришёл человек: так в Метрике видно, сколько оплат дало приложение. */
export function plansUrl(place: CtaPlace, reason: CtaReason): string {
  const q = new URLSearchParams({ utm_source: 'purpleflow', utm_medium: 'app', utm_campaign: reason, utm_content: place });
  return `${PLANS_PAGE}?${q.toString()}#ai-proxy-plans`;
}

/** Что предложить по ошибке агента: пополнить, оформить подписку (пробный баланс) или войти заново. known — причина из ядра. */
export function ctaForError(error: string | undefined, known?: FailureKind): Extract<CtaReason, 'balance' | 'trial' | 'auth'> | null {
  if (!error) return null;
  const kind = known ?? failureKind(error);
  return kind === 'balance' || kind === 'trial' || kind === 'auth' ? kind : null;
}

/**
 * То же для ошибки, пришедшей одним текстом (сканирование, улучшение промпта, чат менеджера): узнаём только сообщения
 * ядра целиком — в чужом тексте слова «баланс» или «billing» ничего не значат.
 */
export function topUpReason(error: string | null | undefined, known?: FailureKind): Extract<CtaReason, 'balance' | 'trial'> | null {
  if (!error) return null;
  if (known) return known === 'balance' || known === 'trial' ? known : null;
  if (/закончились токены или кредиты на балансе PurpleSchool/.test(error)) return 'balance';
  return /Модель «[^»]+» недоступна на пробном балансе/.test(error) ? 'trial' : null;
}

/** Плашка над полем ввода: токены кончились, кончаются или подписка без автопродления вот-вот закончится. */
export interface BalanceAlert {
  reason: Extract<CtaReason, 'balance' | 'low' | 'expiring'>;
  title: string;
  text: string;
  action: string;
}

const LOW_PCT = 85;
const LOW_DAYS = 2;
const EXPIRING_DAYS = 3;
const DAY = 24 * 3600_000;

/** Токены коротко: 1,2 млн, 840 тыс. */
export function shortUnits(units: string | number): string {
  const n = Number(units);
  if (!Number.isFinite(n)) return String(units);
  if (n >= 1e6) return `${(n / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} млн`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} тыс.`;
  return String(Math.max(0, Math.round(n)));
}

const daysWord = (n: number) =>
  n % 10 === 1 && n % 100 !== 11 ? 'день' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'дня' : 'дней';

/**
 * Нужна ли плашка и какая. Порядок: кончились → подписка без автопродления заканчивается → кончаются.
 * Подписки нет — подсказываем, что подписка дешевле пакетов (200 ₽ за 1M против 250 ₽).
 */
export function balanceAlert(o: AccountOverview | null, now = Date.now()): BalanceAlert | null {
  if (!o) return null;
  const b = o.balance;
  const left = Number(b.remainingUnits);
  const plan = o.currentPlan;
  const cheaper = plan ? '' : ' Подписка на 20% дешевле пакетов и продлевается сама.';
  if (!Number.isFinite(left)) return null;
  if (left <= 0 || b.usedPercentage >= 100)
    return {
      reason: 'balance',
      title: 'Токены закончились',
      text: `Агенты через PurpleSchool не ответят, пока вы не пополните баланс.${cheaper}`,
      action: plan ? 'Пополнить' : 'Выбрать подписку',
    };
  if (plan && !plan.isAutoPaymentEnabled && plan.nextPaymentAt) {
    const until = Date.parse(plan.nextPaymentAt) - now;
    if (until >= 0 && until <= EXPIRING_DAYS * DAY) {
      const date = new Date(plan.nextPaymentAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
      return {
        reason: 'expiring',
        title: `Подписка «${plan.title}» закончится ${date}`,
        text: `Автопродление выключено, на балансе ${shortUnits(left)} токенов. Продлите, чтобы агенты не остановились.`,
        action: 'Продлить',
      };
    }
  }
  const days = b.estimatedRemainingDays;
  if (b.usedPercentage >= LOW_PCT || (days !== null && days <= LOW_DAYS)) {
    const howLong =
      days !== null && days > 0 ? ` — примерно на ${Math.max(1, Math.round(days))} ${daysWord(Math.max(1, Math.round(days)))} работы` : '';
    return {
      reason: 'low',
      title: `Осталось ${shortUnits(left)} токенов${howLong}`,
      text: `Пополните заранее, чтобы агент не остановился посреди задачи.${cheaper}`,
      action: plan ? 'Пополнить' : 'Выбрать подписку',
    };
  }
  return null;
}
