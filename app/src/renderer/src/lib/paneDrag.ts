// Перетаскивание инструментов чата: вкладку панели или значок полосы тащат в любую из двух панелей —
// на её вкладки (встать на это место) или на содержимое (в конец); к правому краю чата — открыть вторую панель.
//
// Мышью, а не HTML5 drag-and-drop: страницы браузера лежат в своём слое поверх панели и забрали бы dragover себе.
// Пока тащим, у страниц выключен указатель (класс на body), а подсветку рисует сама панель поверх всего окна.
import { useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import type { GroupId } from './paneGroups';
import type { PaneId } from './shortcuts';

export type DragFrom = GroupId | 'rail';

export interface PaneDrag {
  pane: PaneId;
  from: DragFrom;
  x: number;
  y: number;
}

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

/** Место вкладки в полосе: сколько вкладок левее указателя (по их серединам). */
export const stripIndex = (centers: number[], x: number) => centers.filter((c) => c < x).length;
