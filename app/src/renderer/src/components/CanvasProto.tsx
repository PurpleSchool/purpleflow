// HTML-прототип на доске: живая страница в iframe (pf-proto://, sandbox без доступа к окну), и просмотр на весь экран —
// ширина компьютер / планшет / телефон, перезагрузка, замечания кликом по элементу: агент получает, к какому элементу
// (путь, текст) относится замечание, и правит прототип.
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Laptop, MessageSquarePlus, RotateCw, Send, Smartphone, Tablet, Trash2, X } from 'lucide-react';
import { bridge } from '../lib/api';

export const VIEWPORTS = [
  { w: 1280, name: 'Компьютер', icon: <Laptop size={14} /> },
  { w: 768, name: 'Планшет', icon: <Tablet size={14} /> },
  { w: 390, name: 'Телефон', icon: <Smartphone size={14} /> },
];
export const DEFAULT_VIEWPORT = 1280;
/** Ширина, на которой прототип показан на доске (pf.viewport ноды). */
export const protoViewport = (n: { pf?: unknown }): number => {
  const v = n.pf && typeof n.pf === 'object' ? (n.pf as Record<string, unknown>).viewport : undefined;
  return typeof v === 'number' && v >= 240 ? v : DEFAULT_VIEWPORT;
};

/** Адрес прототипа; при правке файлов в его папке — новый (iframe перезагружается). */
export function useProtoUrl(abs: string | null, tick = 0): { url: string | null; error: string | null; reload(): void } {
  const [st, setSt] = useState<{ url: string; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    if (!abs) return setSt(null);
    let live = true;
    bridge.canvas
      .protoUrl(abs)
      .then((r) => {
        if (!live) return;
        setSt(r);
        setError(null);
      })
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [abs]);
  useEffect(() => {
    if (!st) return;
    return bridge.canvas.onProtoChanged((k) => k === st.key && setRev((r) => r + 1));
  }, [st]);
  return { url: st ? `${st.url}?r=${rev}-${tick}` : null, error, reload: () => setRev((r) => r + 1) };
}

/**
 * Размеры iframe — только конечные и положительные, в разумных пределах. Прототип — в своём процессе (другой источник),
 * и Chromium проверяет прямоугольник его виджета: отрицательная, бесконечная или огромная сторона — сообщение
 * отвергается («Message rejected by interface blink.mojom.Widget»), и процесс окна закрывается.
 */
const fit = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const fitScale = (avail: number, viewport: number) => fit(avail / Math.max(1, viewport), 0.05, 1);
const MAX_SIDE = 8000;

const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups';

/** Превью на доске: страница шириной viewport, уменьшенная под ноду. Трогать её можно, когда нода выбрана. */
export function ProtoFrame({
  abs,
  name,
  width,
  height,
  viewport,
  live,
  tick,
}: {
  abs: string;
  name: string;
  width: number;
  height: number;
  viewport: number;
  live: boolean;
  tick: number;
}) {
  const { url, error } = useProtoUrl(abs, tick);
  const scale = fitScale(width, viewport);
  const frameH = fit(height / scale, 1, MAX_SIDE);
  return (
    <div className={`canvas-proto ${live ? 'is-live' : ''}`}>
      <div className="canvas-proto-stage">
        {url ? (
          <iframe
            title={`Прототип ${name}`}
            src={url}
            sandbox={SANDBOX}
            tabIndex={live ? 0 : -1}
            style={{ width: fit(viewport, 1, MAX_SIDE), height: frameH, transform: `scale(${scale})` }}
          />
        ) : (
          <span className="canvas-file-sub">{error ?? 'Загружаю…'}</span>
        )}
      </div>
    </div>
  );
}

export interface ProtoNote {
  id: string;
  /** К чему: путь элемента и его текст (от страницы прототипа). */
  target: string;
  text: string;
  viewport: number;
}

/** Прототип на весь экран: ширина, перезагрузка, замечания по клику — и «Исправить по замечаниям». */
export function ProtoView({
  abs,
  name,
  viewport,
  onViewport,
  onClose,
  onFix,
}: {
  abs: string;
  name: string;
  viewport: number;
  onViewport(w: number): void;
  onClose(): void;
  onFix(notes: ProtoNote[]): Promise<void>;
}) {
  const { url, error, reload } = useProtoUrl(abs);
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<{ target: string; x: number; y: number; text: string } | null>(null);
  const [notes, setNotes] = useState<ProtoNote[]>([]);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (draft) setDraft(null);
      else if (picking) setPicking(false);
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draft, picking, onClose]);

  const pad = 24;
  const scale = box.w ? fitScale(box.w - pad * 2, viewport) : 1;
  const frameH = fit((box.h - pad * 2) / scale, 200, MAX_SIDE);

  /** Клик в режиме замечаний: спросить страницу, что за элемент под точкой (скрипт подкладывает pf-proto). */
  const pick = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / scale;
    const y = (e.clientY - r.top) / scale;
    const at = { x: e.clientX - r.left, y: e.clientY - r.top };
    const id = Math.random().toString(36).slice(2);
    const win = frame.current?.contentWindow;
    let done = false;
    const finish = (target: string) => {
      if (done) return;
      done = true;
      window.removeEventListener('message', onMsg);
      setDraft({ target, ...at, text: '' });
    };
    const onMsg = (m: MessageEvent) => {
      const d = m.data as { pf?: string; id?: string; desc?: string } | null;
      if (m.source === win && d?.pf === 'picked' && d.id === id) finish(String(d.desc ?? ''));
    };
    window.addEventListener('message', onMsg);
    win?.postMessage({ pf: 'pick', id, x, y }, '*');
    window.setTimeout(() => finish(`точка ${Math.round(x)}×${Math.round(y)} при ширине ${viewport}`), 400);
  };

  const saveDraft = () => {
    if (!draft?.text.trim()) return setDraft(null);
    setNotes((n) => [...n, { id: Math.random().toString(36).slice(2), target: draft.target, text: draft.text.trim(), viewport }]);
    setDraft(null);
  };
  const fix = async () => {
    if (!notes.length) return;
    setSending(true);
    try {
      await onFix(notes);
      setNotes([]);
      setPicking(false);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="canvas-doc canvas-protoview" role="dialog" aria-label={`Прототип ${name}`}>
      <div className="canvas-doc-head">
        <span className="canvas-doc-name" title={abs}>
          {name}
        </span>
        <div className="canvas-proto-sizes" role="radiogroup" aria-label="Ширина">
          {VIEWPORTS.map((v) => (
            <button
              key={v.w}
              type="button"
              role="radio"
              aria-checked={viewport === v.w}
              className={viewport === v.w ? 'is-on' : ''}
              title={`${v.name} — ${v.w}px`}
              onClick={() => onViewport(v.w)}
            >
              {v.icon}
              {v.w}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`canvas-doc-btn is-text ${picking ? 'is-on' : ''}`}
          aria-pressed={picking}
          title="Кликните по элементу прототипа и напишите, что поправить"
          onClick={() => setPicking(!picking)}
        >
          <MessageSquarePlus size={14} />
          Замечание
        </button>
        <button type="button" className="canvas-doc-btn" title="Перезагрузить" aria-label="Перезагрузить" onClick={reload}>
          <RotateCw size={14} />
        </button>
        <button
          type="button"
          className="canvas-doc-btn"
          title="Открыть в браузере"
          aria-label="Открыть в браузере"
          onClick={() => void bridge.openPath(abs)}
        >
          <ExternalLink size={14} />
        </button>
        <button type="button" className="canvas-doc-btn" title="Закрыть (Esc)" aria-label="Закрыть" onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      <div className="canvas-protoview-body">
        <div className="canvas-protoview-stage" ref={stage}>
          {url ? (
            <div className="canvas-protoview-frame" style={{ width: viewport * scale, height: frameH * scale }}>
              <iframe
                ref={frame}
                title={`Прототип ${name}`}
                src={url}
                sandbox={SANDBOX}
                style={{ width: fit(viewport, 1, MAX_SIDE), height: frameH, transform: `scale(${scale})` }}
              />
              {picking && <div className="canvas-proto-pick" aria-label="Выбор элемента для замечания" onClick={pick} />}
              {draft && (
                <div className="canvas-proto-draft" style={{ left: Math.min(draft.x, viewport * scale - 280), top: draft.y }}>
                  <span className="canvas-proto-dot" style={{ left: draft.x - Math.min(draft.x, viewport * scale - 280) - 5 }} />
                  <div className="canvas-proto-target">{draft.target}</div>
                  <textarea
                    autoFocus
                    rows={2}
                    placeholder="Что поправить — Enter, чтобы добавить"
                    value={draft.text}
                    onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        saveDraft();
                      }
                    }}
                  />
                </div>
              )}
            </div>
          ) : (
            <span className="canvas-file-sub">{error ?? 'Загружаю…'}</span>
          )}
        </div>
        {notes.length > 0 && (
          <aside className="canvas-doc-list" aria-label="Замечания к прототипу">
            {notes.map((n) => (
              <div key={n.id} className="canvas-doc-note">
                <div className="canvas-proto-target">{n.target}</div>
                <p>{n.text}</p>
                <button
                  type="button"
                  className="canvas-doc-btn"
                  aria-label="Убрать замечание"
                  onClick={() => setNotes((all) => all.filter((x) => x.id !== n.id))}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
            <button type="button" className="canvas-doc-fix" disabled={sending} onClick={() => void fix()}>
              <Send size={14} />
              Исправить по замечаниям ({notes.length})
            </button>
          </aside>
        )}
      </div>
    </div>
  );
}
