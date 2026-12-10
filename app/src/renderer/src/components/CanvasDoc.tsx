import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ExternalLink, Maximize2, MessageSquare, MessageSquarePlus, Minimize2, Send, Trash2, X } from 'lucide-react';
import type { DocComment } from '../../../shared/ipc';
import { bridge } from '../lib/api';
import { MdEditor } from './MdEditor';

/**
 * Документ .md на доске — целиком: читать (с прокруткой и выделением), оставлять комментарии к выделенному
 * тексту, править исходник. Тот же вид — в ноде (после двойного клика) и развёрнутым поверх доски.
 */

// ——— Текст документа: открыт, пока виден; правки сохраняются сами, чужие правки приходят ———

type SaveState = 'saved' | 'dirty' | 'saving' | 'conflict' | 'error';

function useDocText(abs: string) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<SaveState>('saved');
  /** Текст с диска, пока висит конфликт: файл изменили, а у нас несохранённое. */
  const [theirs, setTheirs] = useState<{ text: string; hash: string } | null>(null);
  const base = useRef('');
  const draft = useRef<string | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    setText(null);
    setError(null);
    bridge.canvas
      .docOpen(abs)
      .then((d) => {
        if (!live) return;
        base.current = d.hash;
        setText(d.text);
      })
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    const off = bridge.canvas.onDoc((e) => {
      if (e.file !== abs || e.hash === base.current) return;
      if (draft.current === null) {
        base.current = e.hash;
        setText(e.text);
      } else setTheirs({ text: e.text, hash: e.hash });
    });
    return () => {
      live = false;
      off();
      void flush();
      void bridge.canvas.docClose(abs);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abs]);

  const flush = async () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    const t = draft.current;
    if (t === null) return;
    setState('saving');
    try {
      const r = await bridge.canvas.docSave(abs, t, base.current);
      if (r.ok) {
        base.current = r.hash;
        if (draft.current === t) {
          draft.current = null;
          setState('saved');
        }
      } else {
        setTheirs({ text: r.text, hash: r.hash });
        setState('conflict');
      }
    } catch {
      setState('error');
    }
  };

  const edit = (t: string) => {
    draft.current = t;
    setText(t);
    if (theirs) return;
    setState('dirty');
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 600);
  };

  /** Конфликт: взять с диска или оставить своё (записать поверх). */
  const resolve = (keep: 'theirs' | 'mine') => {
    if (!theirs) return;
    base.current = theirs.hash;
    setTheirs(null);
    if (keep === 'theirs') {
      draft.current = null;
      setText(theirs.text);
      setState('saved');
    } else void flush();
  };

  return { text, error, state: theirs ? ('conflict' as const) : state, edit, flush, resolve };
}

function useComments(abs: string) {
  const [list, setList] = useState<DocComment[]>([]);
  useEffect(() => {
    let live = true;
    void bridge.canvas.commentsGet(abs).then((c) => live && setList(c));
    const off = bridge.canvas.onComments((e) => e.file === abs && setList(e.comments));
    return () => {
      live = false;
      off();
    };
  }, [abs]);
  const save = (next: DocComment[]) => {
    setList(next);
    void bridge.canvas.commentsSet(abs, next);
  };
  return [list, save] as const;
}

// ——— Подсветка комментариев: CSS Custom Highlight, без правки разметки ———
// Реестр подсветок общий на окно, а видов документа может быть несколько: собираем диапазоны всех.

const ranges = new Map<string, { all: Range[]; on: Range[] }>();
function paint() {
  const reg = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  const H = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (!reg || !H) return;
  const all = [...ranges.values()];
  reg.set('pf-comment', new H(...all.flatMap((r) => r.all)));
  reg.set('pf-comment-on', new H(...all.flatMap((r) => r.on)));
}

const squash = (s: string) => s.replace(/\s+/g, '');

/** Где в отрисованном тексте цитата: сравниваем без пробелов — переносы между абзацами в выделении не мешают. */
function findQuote(root: HTMLElement, quote: string): Range | null {
  const want = squash(quote);
  if (!want) return null;
  const map: { node: Text; at: number }[] = [];
  let flat = '';
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const s = n.data;
    for (let i = 0; i < s.length; i++) {
      if (/\s/.test(s[i])) continue;
      flat += s[i];
      map.push({ node: n, at: i });
    }
  }
  const i = flat.indexOf(want);
  if (i < 0) return null;
  const a = map[i];
  const b = map[i + want.length - 1];
  const r = document.createRange();
  r.setStart(a.node, a.at);
  r.setEnd(b.node, b.at + 1);
  return r;
}

/** Строка исходника, где начинается цитата (по первым словам) — подсказка агенту, где искать. */
function lineOf(source: string, quote: string): number {
  const head = squash(quote).slice(0, 24);
  if (!head) return 0;
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const tail = squash(lines.slice(i, i + 3).join(''));
    if (tail.replace(/[*_`#>[\]()-]/g, '').includes(head.replace(/[*_`#>[\]()-]/g, '').slice(0, 12))) return i + 1;
  }
  return 0;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const ago = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

// ——— Вид документа ———

export interface DocViewProps {
  abs: string;
  name: string;
  /** Развёрнут поверх доски: комментарии — колонкой справа. */
  wide?: boolean;
  /** «Развернуть» / «Свернуть». */
  onToggleWide?(): void;
  onClose(): void;
  /** «Исправить по комментариям»: отправить их агенту. */
  onFix(comments: DocComment[]): Promise<void>;
  /** Новое название файла (клик по названию в шапке). */
  onRename?(name: string): Promise<void>;
}

export function DocView({ abs, name, wide, onToggleWide, onClose, onFix, onRename }: DocViewProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const renameDone = async (v: string | null) => {
    setRenaming(null);
    const next = v?.trim();
    if (!onRename || !next || next === name || next === name.replace(/\.(md|markdown)$/i, '')) return;
    // Сначала — несохранённое: иначе вид со старым путём допишет его под старым именем.
    await doc.flush();
    await onRename(next).catch(() => {});
  };
  const id = useMemo(() => Math.random().toString(36).slice(2), []);
  const doc = useDocText(abs);
  const [comments, setComments] = useComments(abs);
  const [showList, setShowList] = useState(Boolean(wide));
  const [active, setActive] = useState<string | null>(null);
  const [pick, setPick] = useState<{ quote: string; x: number; y: number; writing: boolean } | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [found, setFound] = useState<Set<string>>(new Set());
  const body = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  /** Текст в редакторе (.ProseMirror): в нём ищем цитаты и выделение. */
  const [textRoot, setTextRoot] = useState<HTMLElement | null>(null);
  /** Текст в редакторе перерисовался (правка человека, текст снаружи) — подсветку искать заново. */
  const [rev, setRev] = useState(0);
  useEffect(() => {
    if (!textRoot) return;
    let raf = 0;
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setRev((r) => r + 1));
    });
    mo.observe(textRoot, { childList: true, subtree: true, characterData: true });
    return () => {
      mo.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [textRoot]);

  useEffect(() => setShowList(Boolean(wide)), [wide]);
  // Выделение сняли (клик мимо) — «Комментировать» прячется; пока пишут комментарий — нет.
  useEffect(() => {
    if (!pick || pick.writing) return;
    const h = () => {
      const s = window.getSelection();
      if (!s || s.isCollapsed) setPick(null);
    };
    document.addEventListener('selectionchange', h);
    return () => document.removeEventListener('selectionchange', h);
  }, [pick]);
  // Только что открыли — фокус в документ: Esc закрывает, ⌘A выделяет текст, а не ноды.
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);

  // Подсветка: после каждой отрисовки текста ищем цитаты заново.
  useLayoutEffect(() => {
    const el = textRoot;
    if (!el || doc.text === null) {
      ranges.delete(id);
      paint();
      return;
    }
    const all: Range[] = [];
    const on: Range[] = [];
    const ok = new Set<string>();
    for (const c of comments) {
      const r = findQuote(el, c.quote);
      if (!r) continue;
      ok.add(c.id);
      all.push(r);
      if (c.id === active) on.push(r);
    }
    ranges.set(id, { all, on });
    paint();
    setFound((cur) => (cur.size === ok.size && [...ok].every((x) => cur.has(x)) ? cur : ok));
    // Редактор перерисовывает текст после замены не сразу — подсветка догоняет на следующем кадре.
  }, [id, comments, active, doc.text, textRoot, rev]);
  useEffect(
    () => () => {
      ranges.delete(id);
      paint();
    },
    [id],
  );

  const onMouseUp = () => {
    const sel = window.getSelection();
    const el = textRoot;
    if (!sel || !el || sel.isCollapsed || !sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    if (!el.contains(r.commonAncestorContainer)) return;
    const quote = sel.toString().trim();
    if (!quote) return;
    const rects = r.getClientRects();
    const last = rects[rects.length - 1] ?? r.getBoundingClientRect();
    setPick({ quote: clip(quote, 600), x: last.right, y: last.bottom, writing: false });
  };

  // Клик по подсвеченному тексту — его комментарий.
  const onClick = (e: React.MouseEvent) => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const el = textRoot;
    if (!el) return;
    const caret = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (!caret) return;
    const hit = comments.find((c) => {
      const r = findQuote(el, c.quote);
      return r && r.isPointInRange(caret.startContainer, caret.startOffset);
    });
    setActive(hit?.id ?? null);
    if (hit) setShowList(true);
  };

  const addComment = () => {
    if (!pick || !draft.trim()) return;
    const c: DocComment = {
      id: Math.random().toString(36).slice(2, 10),
      quote: pick.quote,
      line: lineOf(doc.text ?? '', pick.quote),
      text: draft.trim(),
      at: new Date().toISOString(),
    };
    setComments([...comments, c]);
    setPick(null);
    setDraft('');
    setActive(c.id);
    if (wide) setShowList(true);
    window.getSelection()?.removeAllRanges();
  };

  const pending = comments.filter((c) => !c.sent);
  const fix = async () => {
    if (!pending.length || sending) return;
    setSending(true);
    try {
      await doc.flush();
      await onFix(pending);
      const at = new Date().toISOString();
      setComments(comments.map((c) => (c.sent ? c : { ...c, sent: at })));
    } finally {
      setSending(false);
    }
  };

  const goTo = (c: DocComment) => {
    setActive(c.id);
    requestAnimationFrame(() => {
      const el = body.current;
      const r = textRoot && findQuote(textRoot, c.quote);
      if (!el || !r) return;
      const box = el.getBoundingClientRect();
      const at = r.getBoundingClientRect();
      // Масштаб доски: экранные пиксели → пиксели прокрутки.
      const k = el.offsetHeight ? box.height / el.offsetHeight : 1;
      el.scrollTop += (at.top - box.top) / k - el.clientHeight / 3;
    });
  };

  const stateText =
    doc.state === 'saving' || doc.state === 'dirty'
      ? 'Сохраняю…'
      : doc.state === 'error'
        ? 'Не сохранилось'
        : doc.state === 'conflict'
          ? 'Файл изменили'
          : null;

  return (
    <div
      ref={root}
      className={`canvas-doc ${wide ? 'is-wide' : ''} ${showList ? 'has-list' : ''}`}
      tabIndex={-1}
      role="document"
      aria-label={`Документ ${name}`}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          if (pick) setPick(null);
          else onClose();
        }
      }}
    >
      <div className="canvas-doc-head">
        {renaming !== null ? (
          <input
            className="canvas-doc-rename"
            autoFocus
            value={renaming}
            aria-label="Название документа"
            onChange={(e) => setRenaming(e.target.value)}
            onFocus={(e) => e.target.setSelectionRange(0, e.target.value.replace(/\.(md|markdown)$/i, '').length)}
            onBlur={() => void renameDone(renaming)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') {
                e.stopPropagation();
                setRenaming(null);
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="canvas-doc-name"
            title={onRename ? `${abs}\nНажмите, чтобы переименовать` : abs}
            disabled={!onRename}
            onClick={() => setRenaming(name)}
          >
            {name}
          </button>
        )}
        {stateText && <span className={`canvas-doc-state is-${doc.state}`}>{stateText}</span>}
        <button
          type="button"
          className={`canvas-doc-btn ${showList ? 'is-on' : ''}`}
          title="Комментарии"
          aria-label="Комментарии"
          onClick={() => setShowList(!showList)}
        >
          <MessageSquare size={14} />
          {comments.length > 0 && <span className="canvas-doc-count">{comments.length}</span>}
        </button>
        <button
          type="button"
          className="canvas-doc-btn"
          title="Открыть в системе"
          aria-label="Открыть в системе"
          onClick={() => void bridge.openPath(abs)}
        >
          <ExternalLink size={14} />
        </button>
        {onToggleWide && (
          <button
            type="button"
            className="canvas-doc-btn"
            title={wide ? 'Свернуть в ноду' : 'Развернуть'}
            aria-label={wide ? 'Свернуть' : 'Развернуть'}
            onClick={onToggleWide}
          >
            {wide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        )}
        <button type="button" className="canvas-doc-btn" title="Закрыть (Esc)" aria-label="Закрыть документ" onClick={onClose}>
          <X size={14} />
        </button>
      </div>

      {doc.state === 'conflict' && (
        <div className="canvas-doc-conflict" role="alert">
          Файл изменили снаружи, пока вы правили.
          <button type="button" onClick={() => doc.resolve('theirs')}>
            Взять с диска
          </button>
          <button type="button" onClick={() => doc.resolve('mine')}>
            Оставить моё
          </button>
        </div>
      )}

      <div className="canvas-doc-main">
        {doc.error ? (
          <div className="canvas-doc-empty">{doc.error}</div>
        ) : doc.text === null ? (
          <div className="canvas-doc-empty">Открываю…</div>
        ) : (
          <div ref={body} className="canvas-doc-body canvas-scroll" onMouseUp={onMouseUp} onClick={onClick}>
            <MdEditor value={doc.text} onChange={doc.edit} rootRef={setTextRoot} />
          </div>
        )}

        {showList && (
          <aside className="canvas-doc-list" aria-label="Комментарии к документу">
            <div className="canvas-doc-list-scroll canvas-scroll">
              {!comments.length && (
                <p className="canvas-doc-hint">
                  Выделите текст — появится «Комментировать». Потом «Исправить по комментариям» отправит их агенту.
                </p>
              )}
              {comments.map((c) => (
                <div
                  key={c.id}
                  className={`canvas-doc-note ${c.id === active ? 'is-on' : ''} ${c.sent ? 'is-sent' : ''} ${found.has(c.id) ? '' : 'is-gone'}`}
                  onClick={() => goTo(c)}
                >
                  <blockquote>{clip(c.quote, 160)}</blockquote>
                  <p>{c.text}</p>
                  <div className="canvas-doc-note-foot">
                    <span>
                      {ago(c.at)}
                      {c.sent ? ' · отправлен агенту' : ''}
                      {!found.has(c.id) ? ' · этого текста больше нет' : ''}
                    </span>
                    {(c.sent || !found.has(c.id)) && (
                      <button
                        type="button"
                        title="Готово — убрать"
                        aria-label="Готово"
                        onClick={(e) => {
                          e.stopPropagation();
                          setComments(comments.filter((x) => x.id !== c.id));
                        }}
                      >
                        <Check size={13} />
                      </button>
                    )}
                    <button
                      type="button"
                      title="Удалить"
                      aria-label="Удалить комментарий"
                      onClick={(e) => {
                        e.stopPropagation();
                        setComments(comments.filter((x) => x.id !== c.id));
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {comments.length > 0 && (
              <button type="button" className="canvas-doc-fix" disabled={!pending.length || sending} onClick={() => void fix()}>
                <Send size={13} />
                {pending.length ? `Исправить по комментариям (${pending.length})` : 'Все отправлены агенту'}
              </button>
            )}
          </aside>
        )}
      </div>

      {pick &&
        createPortal(
          <div
            className={`canvas-doc-pop ${pick.writing ? 'is-writing' : ''}`}
            style={{
              left: Math.min(pick.x, window.innerWidth - (pick.writing ? 330 : 170)),
              top: Math.min(pick.y + 8, window.innerHeight - 160),
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => {
              // Не сбрасываем выделение кликом по кнопке.
              if (!pick.writing) e.preventDefault();
            }}
          >
            {pick.writing ? (
              <>
                <blockquote>{clip(pick.quote, 120)}</blockquote>
                <textarea
                  autoFocus
                  rows={3}
                  value={draft}
                  placeholder="Что здесь не так или что изменить"
                  aria-label="Комментарий"
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      addComment();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setPick(null);
                      setDraft('');
                    }
                  }}
                />
                <div className="canvas-doc-pop-foot">
                  <button type="button" onClick={() => setPick(null)}>
                    Отмена
                  </button>
                  <button type="button" className="is-primary" disabled={!draft.trim()} onClick={addComment}>
                    Добавить
                  </button>
                </div>
              </>
            ) : (
              <button type="button" className="canvas-doc-pop-btn" onClick={() => setPick({ ...pick, writing: true })}>
                <MessageSquarePlus size={14} />
                Комментировать
              </button>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
