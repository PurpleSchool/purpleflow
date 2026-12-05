import { X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactElement, ReactNode } from 'react';
import { Button } from './ui';

// Штрихи перечислены в порядке прорисовки. У каждого своя нормализованная длина.
const iconStrokes = {
  success: ['M4 12.5 9.5 18 20 6.5'],
  info: ['M10 10h2v8m-2 0h4', 'M12 5.5v.1'],
  warning: ['M10.4 4.5a1.85 1.85 0 0 1 3.2 0l8 13.8a1.8 1.8 0 0 1-1.6 2.7H4a1.8 1.8 0 0 1-1.6-2.7Z', 'M12 9v4.5', 'M12 17v.1'],
  error: ['M6 6l12 12', 'M18 6 6 18'],
};

/** Переиспользуемое оформление. Штрихи задаются в координатах 24×24 и рисуются по очереди. */
export type CustomToastTone = { color?: string } & ({ strokes: readonly string[]; icon?: never } | { icon: ReactElement; strokes?: never });

export type ToastMessage = {
  /** Сообщение с тем же id обновляет карточку и запускает отсчёт заново. */
  id?: string;
  tone?: keyof typeof iconStrokes | CustomToastTone;
  title: string;
  description?: string;
  /** null оставляет карточку открытой. По умолчанию сообщение с действием ждёт нажатия. */
  durationMs?: number | null;
  action?: { label: string; run: () => void };
};

type ToastEntry = ToastMessage & { id: string; revision: number; closing?: boolean; durationMs: number | null };
type ToastApi = { showToast: (message: ToastMessage) => string; dismissToast: (id: string) => void };

const ToastContext = createContext<ToastApi | null>(null);

export function useToast() {
  const api = useContext(ToastContext);
  if (!api) throw new Error('ToastProvider отсутствует');
  return api;
}

const MAX_VISIBLE = 3;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<ToastEntry[]>([]);
  const sequence = useRef(0);
  const viewport = useRef<HTMLOListElement>(null);

  const showToast = useCallback((message: ToastMessage) => {
    const revision = ++sequence.current;
    const entry = {
      ...message,
      id: message.id ?? crypto.randomUUID(),
      revision,
      durationMs: message.durationMs === undefined ? (message.action ? null : 4000) : message.durationMs,
    };
    setEntries((current) => {
      if (current.some(({ id }) => id === entry.id)) return current.map((toast) => (toast.id === entry.id ? entry : toast));
      return [...current, entry];
    });
    return entry.id;
  }, []);

  const dismissToast = useCallback((id: string, revision?: number) => {
    setEntries((current) => {
      const index = current.findIndex((entry) => entry.id === id && (revision === undefined || entry.revision === revision));
      if (index < 0 || current[index].closing) return current;
      if (index >= MAX_VISIBLE) return current.filter((entry) => entry.id !== id);
      return current.map((entry, i) => (i === index ? { ...entry, closing: true } : entry));
    });
  }, []);

  const removeToast = useCallback((revision: number) => {
    setEntries((current) => current.filter((entry) => entry.revision !== revision));
  }, []);

  useLayoutEffect(() => {
    if (entries.length) viewport.current?.showPopover();
    else viewport.current?.hidePopover();
  }, [entries]);

  const api = useMemo(() => ({ showToast, dismissToast }), [showToast, dismissToast]);
  // Отсчёт начинается, когда карточка дошла до видимой части списка.
  const visible = entries.slice(0, MAX_VISIBLE);
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toast-announcer" role="status" aria-atomic="false" aria-relevant="additions">
        {visible.map(({ revision, title, description, action }) => (
          <div key={revision}>{[title, description, action && `Доступно действие «${action.label}»`].filter(Boolean).join('. ')}</div>
        ))}
      </div>
      <ol ref={viewport} className="toast-stack" popover="manual" aria-label="Уведомления">
        {visible.map((entry) => (
          <ToastCard key={entry.id} entry={entry} dismiss={dismissToast} remove={removeToast} />
        ))}
      </ol>
    </ToastContext.Provider>
  );
}

function ToastCard({
  entry,
  dismiss,
  remove,
}: {
  entry: ToastEntry;
  dismiss: (id: string, revision: number) => void;
  remove: (revision: number) => void;
}) {
  const { id, revision, tone = 'info', durationMs, title, description, action } = entry;
  const custom = typeof tone === 'object' ? tone : undefined;
  const strokes = typeof tone === 'string' ? iconStrokes[tone] : tone.strokes;
  const item = useRef<HTMLLIElement>(null);
  const remaining = useRef(durationMs ?? 0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;

  useEffect(() => {
    remaining.current = durationMs ?? 0;
  }, [durationMs, revision]);

  useEffect(() => {
    if (durationMs === null || paused || entry.closing) return;
    const started = performance.now();
    const timer = window.setTimeout(() => dismiss(id, revision), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - started));
    };
  }, [dismiss, durationMs, entry.closing, id, paused, revision]);

  useLayoutEffect(() => {
    const card = item.current;
    if (!entry.closing || !card) return;
    let cancelled = false;
    const finish = () => {
      if (cancelled) return;
      if (card.contains(document.activeElement)) {
        const neighbor = card.parentElement?.querySelector<HTMLButtonElement>('.toast-card:not([data-closing]) .toast-close');
        if (neighbor) neighbor.focus({ preventScroll: true });
        else card.parentElement?.hidePopover();
      }
      remove(revision);
    };
    // Без анимации (в том числе при reduced motion) карточку можно убрать сразу.
    const fade = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? null
      : card.animate(
          [
            { opacity: getComputedStyle(card).opacity, transform: getComputedStyle(card).transform },
            { opacity: 0, transform: 'translateX(8px)' },
          ],
          { duration: 220, easing: 'ease-out', fill: 'forwards' },
        );
    if (fade) void fade.finished.then(finish, () => {});
    else finish();
    return () => {
      cancelled = true;
      fade?.cancel();
    };
  }, [entry.closing, remove, revision]);

  const close = () => dismiss(id, revision);

  return (
    <li
      ref={item}
      className="toast-card"
      data-tone={typeof tone === 'string' ? tone : 'custom'}
      style={custom?.color ? ({ '--toast-mark-fill': custom.color } as CSSProperties) : undefined}
      data-closing={entry.closing || undefined}
      data-paused={paused || undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
    >
      <span className="toast-mark" aria-hidden="true" key={revision}>
        {durationMs !== null && (
          <svg className="toast-clock" viewBox="0 0 40 40" focusable="false">
            <circle cx="20" cy="20" r="18" pathLength="100" style={{ animationDuration: `${durationMs}ms` }} />
          </svg>
        )}
        {strokes ? (
          <svg
            className="toast-glyph"
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            focusable="false"
          >
            {strokes.map((d, index) => (
              <path key={index} style={{ animationDelay: `${index * 75}ms` }} d={d} pathLength="1" />
            ))}
          </svg>
        ) : (
          custom?.icon
        )}
      </span>
      <div className="toast-copy">
        <strong>{title}</strong>
        {description && <span>{description}</span>}
        {action && (
          <Button
            type="button"
            tone="quiet"
            className="toast-action"
            onClick={() => {
              if (entry.closing) return;
              action.run();
              close();
            }}
          >
            {action.label}
          </Button>
        )}
      </div>
      <Button
        type="button"
        tone="quiet"
        className="toast-close"
        icon={<X size={15} aria-hidden="true" />}
        aria-label="Закрыть уведомление"
        onClick={close}
      />
    </li>
  );
}
