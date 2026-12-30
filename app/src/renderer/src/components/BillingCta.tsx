// Предложения PurpleSchool там, где работа упёрлась в деньги или вход: под ошибкой агента и над полем ввода.
// Кнопка ведёт на тарифы с меткой места (plansUrl) или в настройки; показ и нажатие уходят в статистику.
import { useEffect, useState } from 'react';
import { CreditCard, KeyRound, Sparkles, Wallet, X } from 'lucide-react';
import type { FailureKind } from '@purpleflow/core';
import type { CtaPlace } from '../../../shared/usage-events';
import { balanceAlert, ctaForError, plansUrl, topUpReason } from '../lib/billing';
import { useStore } from '../lib/store';
import { trackCta, useBalance } from '../lib/useBalance';
import { Button } from './ui';

const COPY = {
  balance: {
    icon: <Wallet size={16} />,
    title: 'Закончились токены PurpleSchool',
    text: 'Пополните баланс или оформите подписку — она на 20% дешевле пакетов.',
    action: 'Пополнить',
  },
  trial: {
    icon: <Sparkles size={16} />,
    title: 'Эта модель — по подписке',
    text: 'На пробном балансе работают только модели программы. С подпиской или пакетом откроются все модели.',
    action: 'Оформить подписку',
  },
  auth: {
    icon: <KeyRound size={16} />,
    title: 'Агент не вошёл в аккаунт',
    text: 'Ключ PurpleSchool не подошёл или вход истёк. Откройте «Аккаунт», войдите или выберите действующий ключ.',
    action: 'Открыть аккаунт',
  },
} as const;

/**
 * Плашка под ошибкой агента: кончились токены, модель недоступна на пробном балансе, не подошёл ключ.
 * Ошибка другого рода — ничего. dedupe — id сообщения или прогона: показ считается один раз.
 */
export function BillingCard({
  error,
  kind,
  place,
  dedupe,
  compact,
  retry = 'Затем повторите сообщение — агент продолжит с того же места.',
}: {
  error?: string;
  /** Причина из ядра; нет — старая запись, причина по тексту. */
  kind?: FailureKind;
  place: CtaPlace;
  dedupe: string;
  compact?: boolean;
  /** Что сделать после оплаты или входа: в чате — повторить сообщение, в задаче — «Продолжить». */
  retry?: string;
}) {
  const { go } = useStore();
  const reason = ctaForError(error, kind);
  useEffect(() => {
    if (reason) trackCta('shown', place, reason, dedupe);
  }, [reason, place, dedupe]);
  if (!reason) return null;
  const c = COPY[reason];
  const click = () => trackCta('click', place, reason);
  const button =
    reason === 'auth' ? (
      <Button
        tone="primary"
        onClick={() => {
          click();
          go({ name: 'settings', tab: 'account' });
        }}
      >
        {c.action}
      </Button>
    ) : (
      <a className="btn btn-primary" href={plansUrl(place, reason)} target="_blank" rel="noreferrer" onClick={click}>
        {c.action}
      </a>
    );
  if (compact) return button;
  return (
    <div className="chat-banner chat-offer billing-card" role="note">
      {c.icon}
      <div className="chat-banner-text">
        <strong>{c.title}</strong>
        <p>
          {c.text} {retry}
        </p>
      </div>
      {button}
      {reason === 'trial' && (
        <Button
          tone="ghost"
          onClick={() => {
            trackCta('click', place, 'plans');
            go({ name: 'settings', tab: 'models' });
          }}
        >
          Выбрать пробную модель
        </Button>
      )}
    </div>
  );
}

/** Ссылка в строке ошибки, где плашке нет места: кончились токены или модель не по балансу. Другая ошибка — ничего. */
export function TopUpLink({ error, kind, place }: { error?: string | null; kind?: FailureKind; place: CtaPlace }) {
  const reason = topUpReason(error, kind);
  useEffect(() => {
    if (reason) trackCta('shown', place, reason);
  }, [reason, place]);
  if (!reason) return null;
  return (
    <>
      {' '}
      <a className="link" href={plansUrl(place, reason)} target="_blank" rel="noreferrer" onClick={() => trackCta('click', place, reason)}>
        {reason === 'balance' ? 'Получить токены' : 'Оформить подписку'}
      </a>
    </>
  );
}

const DISMISS_KEY = 'purpleflow.balanceAlert.dismissed';
const today = () => new Date().toISOString().slice(0, 10);

/**
 * «Язычок» над полем ввода: токены кончились, кончаются или подписка без автопродления заканчивается.
 * Только при работе через PurpleSchool. Закрыть можно до завтра; «кончились» возвращается после следующего хода.
 */
export function BalanceStrip() {
  const { state } = useStore();
  const overview = useBalance();
  const viaProxy = Boolean(state.settings?.proxy.enabled && state.settings.proxy.hasKey);
  const alert = viaProxy ? balanceAlert(overview) : null;
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISS_KEY) ?? '');
  const hidden = alert && dismissed === `${alert.reason}:${today()}`;
  const reason = alert && !hidden ? alert.reason : null;
  useEffect(() => {
    if (reason) trackCta('shown', 'compose', reason, today());
  }, [reason]);
  if (!alert || hidden) return null;
  return (
    <div className={`chat-queue billing-strip is-${alert.reason}`} role="status" aria-label="Баланс PurpleSchool">
      <div className="chat-queue-row">
        <CreditCard size={14} className="billing-strip-ico" aria-hidden />
        <span className="chat-queue-text" title={alert.text}>
          <strong>{alert.title}</strong>
          <span className="billing-strip-sub"> · {alert.text}</span>
        </span>
        <a
          className="btn btn-primary billing-strip-btn"
          href={plansUrl('compose', alert.reason)}
          target="_blank"
          rel="noreferrer"
          onClick={() => trackCta('click', 'compose', alert.reason)}
        >
          {alert.action}
        </a>
        <span className="chat-queue-acts">
          <button
            type="button"
            aria-label="Скрыть до завтра"
            title="Скрыть до завтра"
            onClick={() => {
              const v = `${alert.reason}:${today()}`;
              localStorage.setItem(DISMISS_KEY, v);
              setDismissed(v);
            }}
          >
            <X size={13} />
          </button>
        </span>
      </div>
    </div>
  );
}
