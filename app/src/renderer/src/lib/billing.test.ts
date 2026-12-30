import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AccountOverview } from '../../../shared/ipc';
import { balanceAlert, ctaForError, plansUrl, shortUnits, topUpReason } from './billing';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const ov = (b: Partial<AccountOverview['balance']>, plan: AccountOverview['currentPlan'] = null): AccountOverview => ({
  balance: {
    totalInitialUnits: '12500000',
    usedUnits: '0',
    usedPercentage: 10,
    remainingUnits: '11000000',
    nonRolloverRemainingUnits: '0',
    averageDailyUnitsSpend: '0',
    estimatedRemainingDays: null,
    ...b,
  },
  currentPlan: plan,
});
const plan = (o: Partial<NonNullable<AccountOverview['currentPlan']>> = {}) => ({
  title: 'Соавтор',
  priceMinor: 249900,
  unitsPerMonth: '12500000',
  nextPaymentAt: '2026-12-20T00:00:00Z',
  isAutoPaymentEnabled: true,
  ...o,
});

test('ссылка на тарифы — с меткой места и причины', () => {
  const u = new URL(plansUrl('chat_error', 'balance'));
  assert.equal(u.origin + u.pathname, 'https://purpleschool.ru/ai-for-code');
  assert.equal(u.hash, '#ai-proxy-plans');
  assert.equal(u.searchParams.get('utm_source'), 'purpleflow');
  assert.equal(u.searchParams.get('utm_campaign'), 'balance');
  assert.equal(u.searchParams.get('utm_content'), 'chat_error');
});

test('предложение по ошибке: баланс, пробный, ключ; прочее — нет', () => {
  assert.equal(ctaForError('claude: закончились токены или кредиты на балансе PurpleSchool.'), 'balance');
  assert.equal(ctaForError('codex: Модель «gpt-6-sol» недоступна на пробном балансе. Оформите подписку'), 'trial');
  assert.equal(ctaForError('claude: прокси PurpleSchool отклонил ключ.'), 'auth');
  assert.equal(ctaForError('claude: нет соединения с прокси PurpleSchool. Проверьте сеть.'), null);
  assert.equal(ctaForError(undefined), null);
  // Причина из ядра важнее слов в тексте.
  assert.equal(ctaForError('Команда подготовки упала: src/billing.ts', 'setup'), null);
  assert.equal(ctaForError('claude: что-то новое', 'balance'), 'balance');
});

test('ссылка у ошибки одним текстом: нехватка токенов и пробный баланс — да, прочие сбои — нет', () => {
  assert.equal(topUpReason('Не получилось ответить: claude: закончились токены или кредиты на балансе PurpleSchool.'), 'balance');
  assert.equal(topUpReason('codex: Модель «gpt-6-sol» недоступна на пробном балансе. Оформите подписку'), 'trial');
  assert.equal(topUpReason('claude: нет соединения с прокси PurpleSchool. Проверьте сеть.'), null);
  assert.equal(topUpReason('Команда упала: src/billing.ts, quota'), null);
  assert.equal(topUpReason('claude: что-то новое', 'balance'), 'balance');
  assert.equal(topUpReason('claude: прокси PurpleSchool отклонил ключ.', 'auth'), null);
  assert.equal(topUpReason(null), null);
});

test('плашка баланса: всё хорошо — нет', () => {
  assert.equal(balanceAlert(null, NOW), null);
  assert.equal(balanceAlert(ov({}, plan()), NOW), null);
});

test('кончились: без подписки — предлагаем подписку', () => {
  const a = balanceAlert(ov({ remainingUnits: '0', usedPercentage: 100 }), NOW)!;
  assert.equal(a.reason, 'balance');
  assert.equal(a.action, 'Выбрать подписку');
  assert.match(a.text, /20% дешевле/);
  assert.equal(balanceAlert(ov({ remainingUnits: '0', usedPercentage: 100 }, plan()), NOW)!.action, 'Пополнить');
});

test('кончаются: от 85% или на 2 дня и меньше — с прогнозом дней', () => {
  const a = balanceAlert(ov({ remainingUnits: '1200000', usedPercentage: 90, estimatedRemainingDays: 1.4 }, plan()), NOW)!;
  assert.equal(a.reason, 'low');
  assert.equal(a.title, 'Осталось 1,2 млн токенов — примерно на 1 день работы');
  assert.doesNotMatch(a.text, /дешевле/);
  assert.equal(balanceAlert(ov({ usedPercentage: 40, estimatedRemainingDays: 2 }, plan()), NOW)!.reason, 'low');
  assert.equal(balanceAlert(ov({ usedPercentage: 40, estimatedRemainingDays: 3 }, plan()), NOW), null);
});

test('подписка без автопродления заканчивается через 3 дня и меньше', () => {
  const a = balanceAlert(ov({}, plan({ isAutoPaymentEnabled: false, nextPaymentAt: '2026-12-06T10:00:00Z' })), NOW)!;
  assert.equal(a.reason, 'expiring');
  assert.match(a.title, /«Соавтор» закончится 6 декабря/);
  assert.equal(a.action, 'Продлить');
  assert.equal(balanceAlert(ov({}, plan({ isAutoPaymentEnabled: false, nextPaymentAt: '2026-12-10T10:00:00Z' })), NOW), null);
  assert.equal(balanceAlert(ov({}, plan({ nextPaymentAt: '2026-12-05T10:00:00Z' })), NOW), null, 'с автопродлением — не пугаем');
});

test('коротко о токенах', () => {
  assert.equal(shortUnits('62500000'), '62,5 млн');
  assert.equal(shortUnits(840_000), '840 тыс.');
  assert.equal(shortUnits('-5'), '0');
});
