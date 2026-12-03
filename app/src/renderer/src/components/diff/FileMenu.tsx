// Меню файла по правой кнопке в списке изменений: действия git и прочее. Опасное — в два нажатия.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface FileMenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  /** Пояснение мелким текстом под названием. */
  hint?: string;
  danger?: boolean;
  /** Необратимое: первое нажатие меняет надпись на этот вопрос, второе — выполняет. */
  confirm?: string;
  disabled?: boolean;
  run: () => void | Promise<void>;
}

export function FileMenu({
  at,
  title,
  items,
  onClose,
  returnFocus,
  className = '',
}: {
  at: { x: number; y: number };
  title: string;
  items: FileMenuItem[];
  onClose: () => void;
  returnFocus?: HTMLElement;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [pos, setPos] = useState(at);
  const close = useCallback(() => {
    if (box.current?.contains(document.activeElement)) returnFocus?.focus();
    onClose();
  }, [onClose, returnFocus]);
  // У края окна меню не должно уходить за экран.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(at.x, innerWidth - r.width - 8)), y: Math.max(8, Math.min(at.y, innerHeight - r.height - 8)) });
  }, [at.x, at.y]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || (e.key === 'Tab' && returnFocus)) close();
    };
    const focus = (e: FocusEvent) => {
      if (e.target instanceof Node && !box.current?.contains(e.target)) onClose();
    };
    window.addEventListener('keydown', key);
    window.addEventListener('blur', onClose);
    if (returnFocus) document.addEventListener('focusin', focus);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', onClose);
      if (returnFocus) document.removeEventListener('focusin', focus);
    };
  }, [close, onClose, returnFocus]);
  useEffect(() => box.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(), []);

  const press = async (it: FileMenuItem) => {
    if (it.confirm && asking !== it.id) {
      setAsking(it.id);
      return;
    }
    setBusy(it.id);
    try {
      await it.run();
    } finally {
      setBusy(null);
      close();
    }
  };

  return createPortal(
    <>
      <div
        className="side-create-scrim file-menu-scrim"
        onClick={close}
        onContextMenu={(e) => {
          e.preventDefault();
          close();
        }}
      />
      <div
        ref={box}
        className={`side-create-menu file-menu ${className}`}
        role="menu"
        aria-label={title}
        style={{ left: pos.x, top: pos.y }}
      >
        <div className="file-menu-title" title={title}>
          {title}
        </div>
        {items.map((it) => (
          <button
            key={it.id}
            type="button"
            role="menuitem"
            className={`${it.danger ? 'is-danger' : ''} ${asking === it.id ? 'is-asking' : ''}`}
            disabled={it.disabled || busy !== null}
            onKeyDown={(e) => {
              if (it.confirm && e.key === 'Enter' && e.repeat) e.preventDefault();
            }}
            onClick={() => void press(it)}
          >
            {it.icon}
            <span>
              <strong>{asking === it.id && it.confirm ? it.confirm : it.label}</strong>
              {it.hint && asking !== it.id && <small>{it.hint}</small>}
            </span>
          </button>
        ))}
      </div>
    </>,
    document.body,
  );
}
