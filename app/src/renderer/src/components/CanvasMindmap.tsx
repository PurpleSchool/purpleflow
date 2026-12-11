// Нода «Карта» на доске: дерево идей вокруг темы, ветки вправо и раскладываются сами.
// Клавиатура как в обычных mind map: Enter — соседняя ветка, Tab — дочерняя, ⇧Tab — на уровень выше,
// Delete — убрать, пробел — свернуть, стрелки — по веткам; F2 или двойной клик — правка текста.
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Network, Plus, StickyNote } from 'lucide-react';
import { mapEdit, mapFind, mapNewId, mapWalk, type MapItem } from '../../../shared/canvas';
import { useFresh } from '../lib/useFresh';

const ROW = 30;
const GAP_Y = 22; // зазор вмещает «+» соседней ветки, не наезжая на следующую
const GAP_X = 44;
const PAD = 16;

interface Placed {
  item: MapItem;
  depth: number;
  x: number;
  y: number;
  w: number;
  h: number;
  parent: Placed | null;
}

/** Ширина текста шрифтом карты — измеряем по-настоящему (оценка по числу букв режет кириллицу). */
let measureCtx: CanvasRenderingContext2D | null = null;
function textWidth(t: string, px: number, weight: number): number {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return [...t].length * px * 0.6;
  const family = getComputedStyle(document.body).fontFamily || 'sans-serif';
  measureCtx.font = `${weight} ${px}px ${family}`;
  return measureCtx.measureText(t).width;
}

/** Ширина пункта по тексту: однострочный, длинный — с многоточием (полный — в подсказке). */
function widthOf(t: string, depth: number): number {
  const s = t.trim() || '…';
  if (depth === 0) return Math.min(320, Math.max(90, Math.ceil(textWidth(s, 14, 600)) + 32));
  return Math.min(260, Math.max(48, Math.ceil(textWidth(s, 12.5, depth === 1 ? 500 : 400)) + 24));
}

/** Раскладка: корень слева, дети — столбиком правее родителя, родитель по центру своего столбика. */
function layout(root: MapItem): { placed: Placed[]; w: number; h: number } {
  const placed: Placed[] = [];
  const sizeOf = (x: MapItem): number => {
    const kids = x.fold ? [] : (x.c ?? []);
    if (!kids.length) return ROW;
    return Math.max(ROW, kids.reduce((s, k) => s + sizeOf(k), 0) + GAP_Y * (kids.length - 1));
  };
  let maxX = 0;
  const place = (item: MapItem, depth: number, x: number, top: number, parent: Placed | null) => {
    const span = sizeOf(item);
    const w = widthOf(item.t, depth);
    const h = depth === 0 ? 38 : ROW;
    const p: Placed = { item, depth, x, y: top + span / 2 - h / 2, w, h, parent };
    placed.push(p);
    maxX = Math.max(maxX, x + w);
    let y = top;
    for (const k of item.fold ? [] : (item.c ?? [])) {
      const s = sizeOf(k);
      place(k, depth + 1, x + w + GAP_X, y, p);
      y += s + GAP_Y;
    }
  };
  const total = sizeOf(root);
  place(root, 0, PAD, PAD, null);
  return { placed, w: maxX + PAD, h: total + PAD * 2 };
}

const stop = {
  onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
  onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
};

export function MindmapBody({
  root,
  far,
  onRoot,
  onToNote,
}: {
  root: MapItem;
  far: boolean;
  onRoot(root: MapItem): void;
  /** Ветку — отдельной заметкой на доске (со стрелкой от карты). */
  onToNote(id: string): void;
}) {
  // Новая карта без темы — сразу правка темы.
  const [sel, setSel] = useState<string | null>(() => (root.t.trim() || far ? null : root.id));
  const [edit, setEdit] = useState<string | null>(() => (root.t.trim() || far ? null : root.id));
  /** Только что созданный пункт: отмена правки его убирает. */
  const fresh = useRef<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const { placed, w, h } = useMemo(() => layout(root), [root]);
  const count = mapWalk(root).length - 1;
  /** Только что добавленные ветки — появляются мягко; остальные переезжают на новые места (transition в CSS). */
  const born = useFresh(placed.map((p) => p.item.id));

  // Выбранный пункт — в видимой части (карта больше ноды — прокручивается).
  useLayoutEffect(() => {
    if (!sel || !box.current) return;
    box.current.querySelector<HTMLElement>(`[data-map="${sel}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [sel, placed]);

  // Последнее своё дерево: правка уходит в main и возвращается пропсом не сразу — быстрые нажатия подряд
  // (Tab, Enter, ⇧Tab) должны строиться на нём, а не на ещё старом root.
  const latest = useRef(root);
  const seen = useRef(root);
  if (seen.current !== root) {
    seen.current = root;
    latest.current = root;
  }
  const tree = () => latest.current;
  const commit = (next: MapItem) => {
    latest.current = next;
    onRoot(next);
  };
  const focusBox = () => box.current?.focus({ preventScroll: true });
  /** Новый пустой пункт рядом с at (в дереве r — копии) и сразу правка его текста. */
  const insert = (r: MapItem, at: string, where: 'child' | 'sibling'): string => {
    const id = mapNewId(r);
    const f = mapFind(r, at)!;
    if (where === 'child' || !f.parent) {
      f.item.c = [...(f.item.c ?? []), { id, t: '' }];
      delete f.item.fold;
    } else f.parent.c!.splice(f.index + 1, 0, { id, t: '' });
    return id;
  };
  const begin = (id: string) => {
    fresh.current = id;
    setSel(id);
    setEdit(id);
  };
  const add = (where: 'child' | 'sibling', at = sel ?? tree().id) => {
    let id = '';
    commit(mapEdit(tree(), (r) => (id = insert(r, at, where))));
    begin(id);
  };
  const remove = (id: string) => {
    const f = mapFind(tree(), id);
    if (!f?.parent) return;
    const after = f.parent.c![f.index + 1]?.id ?? f.parent.c![f.index - 1]?.id ?? f.parent.id;
    commit(mapEdit(tree(), (r) => mapFind(r, id)!.parent!.c!.splice(f.index, 1)));
    setSel(after);
  };
  /** Текст пункта; пустой — пункт уходит. then — сразу новый пункт (той же правкой: дерево из props ещё старое). */
  const setText = (id: string, t: string, then?: 'child' | 'sibling') => {
    const f = mapFind(tree(), id);
    if (!f) return;
    const v = t.trim();
    if (!v && f.parent) return remove(id);
    if (!then) {
      if (v && v !== f.item.t) commit(mapEdit(tree(), (r) => (mapFind(r, id)!.item.t = v)));
      return;
    }
    let next = '';
    commit(
      mapEdit(tree(), (r) => {
        if (v) mapFind(r, id)!.item.t = v;
        next = insert(r, id, then);
      }),
    );
    begin(next);
  };
  const outdent = (id: string) => {
    const f = mapFind(tree(), id);
    if (!f?.parent) return;
    const up = mapFind(tree(), f.parent.id)!;
    if (!up.parent) return;
    commit(
      mapEdit(tree(), (r) => {
        const me = mapFind(r, id)!;
        me.parent!.c!.splice(me.index, 1);
        if (!me.parent!.c!.length) delete me.parent!.c;
        const p = mapFind(r, up.item.id)!;
        p.parent!.c!.splice(p.index + 1, 0, me.item);
      }),
    );
  };
  const indent = (id: string) => {
    const f = mapFind(tree(), id);
    if (!f?.parent || f.index === 0) return;
    const prev = f.parent.c![f.index - 1].id;
    commit(
      mapEdit(tree(), (r) => {
        const me = mapFind(r, id)!;
        me.parent!.c!.splice(me.index, 1);
        const p = mapFind(r, prev)!.item;
        p.c = [...(p.c ?? []), me.item];
        delete p.fold;
      }),
    );
  };
  const fold = (id: string) => {
    const f = mapFind(tree(), id);
    if (!f?.item.c?.length) return;
    commit(
      mapEdit(tree(), (r) => {
        const it = mapFind(r, id)!.item;
        if (it.fold) delete it.fold;
        else it.fold = true;
      }),
    );
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (edit) return; // поле правки само обрабатывает клавиши
    // Клавиши карты — не доске (Delete там удаляет ноду целиком).
    const cur = sel ? mapFind(tree(), sel) : null;
    const go = (id: string | undefined) => id && setSel(id);
    let done = true;
    if (e.key === 'Escape') {
      if (sel) setSel(null);
      else done = false;
    } else if (!cur) {
      if (e.key === 'Enter' || e.key === 'Tab' || e.key.startsWith('Arrow')) setSel(tree().id);
      else done = false;
    } else if (e.key === 'Enter') add('sibling');
    else if (e.key === 'Tab' && e.shiftKey) outdent(cur.item.id);
    else if (e.key === 'Tab') add('child');
    else if (e.key === 'Delete' || e.key === 'Backspace') remove(cur.item.id);
    else if (e.key === 'F2') setEdit(cur.item.id);
    else if (e.key === ' ') fold(cur.item.id);
    else if (e.key === 'ArrowLeft') go(cur.parent?.id);
    else if (e.key === 'ArrowRight') {
      if (cur.item.fold) fold(cur.item.id);
      go(cur.item.c?.[0]?.id);
    } else if (e.key === 'ArrowUp') go(cur.parent?.c?.[cur.index - 1]?.id);
    else if (e.key === 'ArrowDown') go(cur.parent?.c?.[cur.index + 1]?.id);
    else if (e.key === ']' && (e.metaKey || e.ctrlKey)) indent(cur.item.id);
    else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Печать по выбранному пункту — сразу правка с этой буквы.
      setEdit(cur.item.id);
      done = false;
    } else done = false;
    if (done) {
      e.preventDefault();
      e.stopPropagation();
    } else if (sel) e.stopPropagation();
  };

  const selItem = sel ? mapFind(root, sel) : null;
  const hint = edit
    ? 'Enter — готово · Tab — и дочерняя · Esc — отмена'
    : selItem
      ? selItem.parent
        ? 'Tab — дочерняя · Enter — соседняя · Delete — убрать'
        : 'Tab или Enter — новая ветка'
      : count
        ? 'Выберите ветку или нажмите «+»'
        : '«+» справа от темы — первая ветка';
  return (
    <div className="canvas-map">
      <div className="canvas-map-head">
        <Network size={14} />
        <strong>Карта</strong>
        <span className="canvas-map-count">{count ? `веток: ${count}` : 'пусто'}</span>
        {!far && <span className="canvas-map-hint">{hint}</span>}
        {selItem?.parent && !edit && (
          <button
            type="button"
            className="canvas-map-btn"
            {...stop}
            onClick={() => onToNote(selItem.item.id)}
            title="Ветку — отдельной заметкой на доске, со стрелкой от карты"
          >
            <StickyNote size={12} /> В заметку
          </button>
        )}
      </div>
      {far ? (
        <div className="canvas-map-far">{root.t || 'Карта'}</div>
      ) : (
        <div
          ref={box}
          className="canvas-map-view canvas-scroll"
          tabIndex={0}
          role="tree"
          aria-label={`Карта «${root.t || 'Карта'}»`}
          onKeyDown={onKey}
          onPointerDown={(e) => {
            // Пустое место карты — снять выбор пункта; ноду при этом можно двигать как обычно.
            if (!(e.target as HTMLElement).closest('[data-map]')) setSel(null);
          }}
        >
          <div className="canvas-map-stage" style={{ width: w, height: h }}>
            <svg className="canvas-map-links" width={w} height={h} aria-hidden>
              {placed
                .filter((p) => p.parent)
                .map((p) => {
                  const a = p.parent!;
                  const x1 = a.x + a.w;
                  const y1 = a.y + a.h / 2;
                  const x2 = p.x;
                  const y2 = p.y + p.h / 2;
                  const mx = (x1 + x2) / 2;
                  // Путь — CSS-свойством d: при перестройке карты линия плавно едет за ветками, а не перескакивает.
                  const d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
                  return (
                    <path
                      key={p.item.id}
                      className={born.has(p.item.id) ? 'is-new' : undefined}
                      style={{ d: `path("${d}")` } as React.CSSProperties}
                    />
                  );
                })}
            </svg>
            {placed.map((p) => {
              const kids = p.item.c?.length ?? 0;
              const on = sel === p.item.id;
              return (
                <div
                  key={p.item.id}
                  role="treeitem"
                  aria-selected={on}
                  aria-expanded={kids ? !p.item.fold : undefined}
                  data-map={p.item.id}
                  className={`canvas-map-item ${p.depth === 0 ? 'is-root' : `is-d${Math.min(p.depth, 3)}`} ${on ? 'is-on' : ''} ${born.has(p.item.id) ? 'is-new' : ''}`}
                  style={{ left: p.x, top: p.y, width: p.w, height: p.h }}
                  title={edit === p.item.id ? undefined : p.item.t}
                  {...stop}
                  onClick={() => {
                    setSel(p.item.id);
                    focusBox();
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setSel(p.item.id);
                    setEdit(p.item.id);
                  }}
                >
                  {edit === p.item.id ? (
                    <MapField
                      value={p.item.t}
                      placeholder={p.depth === 0 ? 'Тема' : 'Идея'}
                      onDone={(v, then) => {
                        const id = p.item.id;
                        const wasFresh = fresh.current === id;
                        fresh.current = null;
                        setEdit(null);
                        if (v === null) {
                          // Отмена: новый пустой пункт уходит, старый остаётся как был.
                          if (wasFresh && p.depth > 0) remove(id);
                        } else setText(id, v, v.trim() ? then : undefined);
                        focusBox();
                      }}
                    />
                  ) : (
                    <span>{p.item.t || <span className="muted">{p.depth === 0 ? 'Тема' : '…'}</span>}</span>
                  )}
                  {edit !== p.item.id && !p.item.fold && (
                    <button
                      type="button"
                      className={`canvas-map-add is-child ${p.depth === 0 && !kids ? 'is-shown' : ''}`}
                      {...stop}
                      onClick={(e) => {
                        e.stopPropagation();
                        add('child', p.item.id);
                      }}
                      title="Дочерняя ветка (Tab)"
                      aria-label={`Дочерняя ветка: ${p.item.t || 'тема'}`}
                    >
                      <Plus size={10} />
                    </button>
                  )}
                  {edit !== p.item.id && p.depth > 0 && (
                    <button
                      type="button"
                      className="canvas-map-add is-sibling"
                      {...stop}
                      onClick={(e) => {
                        e.stopPropagation();
                        add('sibling', p.item.id);
                      }}
                      title="Соседняя ветка (Enter)"
                      aria-label={`Соседняя ветка: ${p.item.t || 'ветка'}`}
                    >
                      <Plus size={10} />
                    </button>
                  )}
                  {kids > 0 && p.item.fold && (
                    <button
                      type="button"
                      className="canvas-map-fold"
                      {...stop}
                      onClick={(e) => {
                        e.stopPropagation();
                        fold(p.item.id);
                      }}
                      title="Развернуть ветку"
                      aria-label={`Развернуть: ${kids}`}
                    >
                      {kids}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** Поле правки пункта: Enter — готово, Tab — готово и дочерняя ветка, Esc — отмена. */
function MapField({
  value,
  placeholder,
  onDone,
}: {
  value: string;
  placeholder: string;
  onDone(v: string | null, then?: 'child' | 'sibling'): void;
}) {
  const done = useRef(false);
  const finish = (v: string | null, then?: 'child' | 'sibling') => {
    if (done.current) return;
    done.current = true;
    onDone(v, then);
  };
  return (
    <input
      className="canvas-map-field"
      autoFocus
      defaultValue={value}
      placeholder={placeholder}
      aria-label={placeholder}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(e.currentTarget.value);
        } else if (e.key === 'Tab') {
          e.preventDefault();
          finish(e.currentTarget.value, e.shiftKey ? undefined : 'child');
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(value || null);
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}
