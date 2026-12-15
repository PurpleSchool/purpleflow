// Набор правок со страницы: указал элемент — прямо у него окно «что поменять» (как замечание к строке в ревью кода),
// добавил — выбираешь следующий. Внизу панели — только счётчик и «Отправить»; список раскрывается по клику.
// Весь набор уходит агенту одним сообщением: элементы — короткими чипами, как блоки макета, полные описания — агенту.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronUp, MessageSquarePlus, Send, X } from 'lucide-react';
import { PICK_MARK, pickLabel, type PickedElement } from '../lib/pickElement';
import { PromptTextArea } from './PromptImprove';
import { Button } from './ui';

export interface PickEdit {
  id: string;
  el: PickedElement;
  note: string;
}

// Набор живёт, пока открыто приложение: закрыли панель или ушли в другой чат — правки на месте.
const sets = new Map<string, PickEdit[]>();
const subs = new Set<() => void>();
const EMPTY: PickEdit[] = [];
const MOD = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+';
const write = (scope: string, next: PickEdit[]) => {
  if (next.length) sets.set(scope, next);
  else sets.delete(scope);
  for (const f of subs) f();
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

export function usePickEdits(scope: string) {
  const edits = useSyncExternalStore(subscribe, () => sets.get(scope) ?? EMPTY);
  const cur = () => sets.get(scope) ?? EMPTY;
  return {
    edits,
    add: (el: PickedElement, note: string) => write(scope, [...cur(), { id: crypto.randomUUID(), el, note }]),
    note: (id: string, note: string) =>
      write(
        scope,
        cur().map((e) => (e.id === id ? { ...e, note } : e)),
      ),
    remove: (id: string) =>
      write(
        scope,
        cur().filter((e) => e.id !== id),
      ),
    clear: () => write(scope, []),
  };
}

/** Отметки на странице: правки с этой страницы и та, что пишется сейчас; номер — как в списке. */
export function marksFor(edits: PickEdit[], url: string, draft?: PickedElement | null) {
  const bare = (u: string) => u.replace(/#.*$/, '');
  const all = draft ? [...edits.map((e) => e.el), draft] : edits.map((e) => e.el);
  return all.flatMap((el, i) => (bare(el.url) === bare(url) ? [{ selector: el.selector, n: i + 1 }] : []));
}

/** Сообщение агенту: пронумерованные правки, у каждой — чип элемента. */
export function editsMessage(edits: PickEdit[], token: (el: PickedElement) => string): string {
  const lines = edits.map((e, i) => {
    const note = e.note.replace(/\s+/g, ' ').trim();
    return `${i + 1}. ${token(e.el)}${note ? ` — ${note}` : ''}`;
  });
  return `${edits.length > 1 ? 'Правки на странице' : 'Правка на странице'}:\n${lines.join('\n')}`;
}

/** Чип элемента — как в поле ввода чата и в сообщении. */
function Chip({ el }: { el: PickedElement }) {
  return (
    <span className="msg-chip is-pick" title={el.selector}>
      <span className="pick-ico">{PICK_MARK}</span>
      {pickLabel(el)}
    </span>
  );
}

const POP_W = 340;

/**
 * Окно правки у выбранного элемента. Страница — webview поверх панели, поэтому окно — в портале над окном приложения;
 * место считаем по прямоугольнику элемента в странице и по webview на экране.
 */
export function PickEditPopover({
  el,
  view,
  n,
  onAdd,
  onCancel,
}: {
  el: PickedElement;
  /** webview страницы: где он на экране. */
  view: HTMLElement | null;
  n: number;
  onAdd: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const place = () => {
    const v = view?.getBoundingClientRect();
    const r = el.rect;
    const h = box.current?.offsetHeight ?? 180;
    if (!v || !r) return { left: Math.max(8, innerWidth - POP_W - 24), top: Math.max(8, innerHeight - h - 24) };
    // Страница может быть уменьшена под панель (размер устройства шире панели).
    const k = r.vw ? v.width / r.vw : 1;
    const top = v.top + r.y * k;
    const bottom = top + r.h * k;
    const left = Math.min(Math.max(v.left + 8, v.left + r.x * k), v.right - POP_W - 8);
    // Под элементом, если влезает в страницу; иначе над ним; иначе — внизу страницы.
    const y = bottom + 8 + h <= v.bottom ? bottom + 8 : top - 8 - h >= v.top ? top - 8 - h : v.bottom - h - 8;
    return { left: Math.round(Math.max(8, left)), top: Math.round(Math.max(8, y)) };
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => setAt(place()), [el, view]);
  // Страница под окном ещё сдвигается (ушла подсказка выбора, слой webview догоняет панель) — окно едет за ней.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const p = place();
      setAt((cur) => (cur && cur.left === p.left && cur.top === p.top ? cur : p));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [el, view]);
  // Фокус — в поле. Клик по странице отдаёт фокус webview чуть позже, чем окно открылось, — забираем его, пока
  // окно только появилось (и только если человек сам никуда не ушёл).
  useEffect(() => {
    let n = 0;
    const timer = setInterval(() => {
      const a = document.activeElement;
      if (a === input.current || ++n > 10) return clearInterval(timer);
      if (!a || a === document.body || a.tagName === 'WEBVIEW') input.current?.focus();
    }, 30);
    input.current?.focus();
    return () => clearInterval(timer);
  }, []);
  const add = () => onAdd(note.trim());
  return createPortal(
    <div
      ref={box}
      className="composer is-open pick-edit-pop"
      role="dialog"
      aria-label="Правка элемента"
      style={at ? { left: at.left, top: at.top, width: POP_W } : { visibility: 'hidden', width: POP_W }}
    >
      <div className="composer-head">
        <MessageSquarePlus size={15} />
        <span className="pick-edits-n">{n}</span>
        <Chip el={el} />
      </div>
      <PromptTextArea
        inputRef={input}
        rows={2}
        placeholder="Что поменять в этом элементе"
        aria-label="Что поменять"
        value={note}
        setText={setNote}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            add();
          }
        }}
      />
      <div className="composer-actions">
        <span className="pick-edit-hint">Enter — добавить, ⇧Enter — новая строка</span>
        <Button tone="quiet" onClick={onCancel}>
          Отмена
        </Button>
        <Button tone="primary" onClick={add}>
          Добавить
        </Button>
      </div>
    </div>,
    document.body,
  );
}

/** Полоса под страницей: сколько правок и «Отправить»; список — по «Показать». */
export function PickEditsBar({ scope, onSend }: { scope: string; onSend: (edits: PickEdit[]) => Promise<boolean> }) {
  const { edits, note, remove, clear } = usePickEdits(scope);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if (!edits.length) setOpen(false);
  }, [edits.length]);
  if (!edits.length) return null;
  const send = async () => {
    setSending(true);
    try {
      if (await onSend(edits)) clear();
    } finally {
      setSending(false);
    }
  };
  return (
    <div className={`pick-edits ${open ? 'is-open' : ''}`} role="region" aria-label="Набор правок">
      {open && (
        <ol className="pick-edits-list">
          {edits.map((e, i) => (
            <li key={e.id}>
              <span className="pick-edits-n">{i + 1}</span>
              <Chip el={e.el} />
              <input
                value={e.note}
                onChange={(ev) => note(e.id, ev.target.value)}
                placeholder="Что поменять?"
                aria-label={`Правка ${i + 1}`}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) void send();
                }}
              />
              <button type="button" className="pick-edits-remove" aria-label={`Убрать правку ${i + 1}`} onClick={() => remove(e.id)}>
                <X size={13} />
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="pick-edits-foot">
        <button type="button" className="pick-edits-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <strong>Правки</strong>
          <span className="pick-edits-count">{edits.length}</span>
          <span className="pick-edits-more">{open ? 'Скрыть' : 'Показать'}</span>
          {open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        </button>
        <button type="button" className="pick-edits-clear" onClick={clear}>
          Очистить
        </button>
        <Button
          tone="primary"
          icon={<Send size={14} />}
          busy={sending}
          title={`Отправить агенту (${MOD}Enter)`}
          onClick={() => void send()}
        >
          Отправить
        </Button>
      </div>
    </div>
  );
}
