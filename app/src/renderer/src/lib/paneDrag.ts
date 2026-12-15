// Перетаскивание инструментов правой панели чата: заголовок половины или значок полосы тащат в панель —
// на середину половины (поменять местами, заменить) или на её край (встать рядом с этой стороны).
//
// Мышью, а не HTML5 drag-and-drop: страницы браузера лежат в своём слое поверх панели и забрали бы dragover себе.
// Пока тащим, у страниц выключен указатель (класс на body), а подсветку рисует сама панель поверх всего окна.
import { useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import type { PaneId } from './shortcuts';

export type DragFrom = 'a' | 'b' | 'rail';

export interface PaneDrag {
  pane: PaneId;
  from: DragFrom;
  x: number;
  y: number;
}

/** Куда упадёт: половина и место в ней — середина или край. */
export type DropSide = 'center' | 'left' | 'right' | 'top' | 'bottom';

let cur: PaneDrag | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
let dropHandler: ((d: PaneDrag) => void) | null = null;
/** Только что перетаскивали — клик, который браузер пришлёт следом, не открывает меню и не переключает инструмент. */
let justDragged = false;

/** Сдвиг мыши, после которого нажатие становится перетаскиванием (а не кликом). */
const THRESHOLD = 5;

export function startPaneDrag(e: ReactPointerEvent<HTMLElement>, pane: PaneId, from: DragFrom) {
  if (e.button !== 0) return;
  const x0 = e.clientX;
  const y0 = e.clientY;
  let started = false;
  const move = (ev: PointerEvent) => {
    if (!started) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < THRESHOLD) return;
      started = true;
      document.body.classList.add('is-pane-dragging');
    }
    cur = { pane, from, x: ev.clientX, y: ev.clientY };
    emit();
  };
  const end = (drop: boolean) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('keydown', key);
    if (!started) return;
    document.body.classList.remove('is-pane-dragging');
    const d = cur;
    cur = null;
    emit();
    justDragged = true;
    setTimeout(() => (justDragged = false), 0);
    if (drop && d) dropHandler?.(d);
  };
  const up = () => end(true);
  // Esc — передумали: ничего не меняем.
  const key = (ev: KeyboardEvent) => ev.key === 'Escape' && end(false);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('keydown', key);
}

/** Клик после перетаскивания — не клик. */
export const wasDragged = () => justDragged;

/** Панель принимает перетащенное; возвращает отписку. */
export function onPaneDrop(fn: (d: PaneDrag) => void): () => void {
  dropHandler = fn;
  return () => {
    if (dropHandler === fn) dropHandler = null;
  };
}

export function usePaneDrag(): PaneDrag | null {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => cur,
  );
}

/** Место в прямоугольнике половины: четверть у края — этот край, иначе середина. */
export function dropSide(r: { left: number; top: number; width: number; height: number }, x: number, y: number): DropSide {
  const fx = (x - r.left) / r.width;
  const fy = (y - r.top) / r.height;
  const edges: [DropSide, number][] = [
    ['left', fx],
    ['right', 1 - fx],
    ['top', fy],
    ['bottom', 1 - fy],
  ];
  const [side, d] = edges.reduce((m, e) => (e[1] < m[1] ? e : m));
  return d < 0.25 ? side : 'center';
}

/**
 * Новая раскладка после сброса: инструмент T на место side половины cell. first/second — половины по порядку
 * (слева или сверху — первая); null — ничего не меняется.
 */
export function dropLayout(
  layout: { first: PaneId; second: PaneId | null },
  t: PaneId,
  cell: 'a' | 'b',
  side: DropSide,
): { first: PaneId; second: PaneId | null; dir?: 'row' | 'col' } | null {
  const { first, second } = layout;
  const here = cell === 'a' ? first : second;
  const other = cell === 'a' ? second : first;
  if (!here) return null;
  if (side === 'center') {
    if (t === here) return null;
    // Инструмент из соседней половины — меняем местами; новый — встаёт вместо этого.
    if (t === other) return { first: second!, second: first };
    return cell === 'a' ? { first: t, second } : { first, second: t };
  }
  // Край: T встаёт рядом с инструментом этой половины (свою же половину тащат к её краю — рядом с соседней).
  const partner = here === t ? other : here;
  if (!partner) return null;
  const dir = side === 'left' || side === 'right' ? 'row' : 'col';
  const before = side === 'left' || side === 'top';
  return before ? { first: t, second: partner, dir } : { first: partner, second: t, dir };
}
