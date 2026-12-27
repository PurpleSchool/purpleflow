// Полотно доски: бесконечная плоскость на DOM (не canvas 2D — в нодах живут текст, картинки, видео).
// Один слой с transform: translate() scale(), ноды — абсолютно позиционированные блоки в координатах доски,
// связи — SVG в том же слое. Ноды вне видимой области не монтируются.
//
// Жесты: колесо и тачпад двигают доску, ⌘+колесо и щипок — зум; перетаскивание по пустому — выделение рамкой,
// пробел или средняя кнопка + перетаскивание — сдвиг доски. Нода: клик — выбор, перетаскивание — сдвиг (рамка
// тянет за собой всё, что внутри), ручка в углу — размер, кружки на сторонах — связь. Двойной клик по пустому —
// новая заметка, по заметке и подписи — правка текста.
//
// Правки уходят в main пачками (commit) только на отпускание: файл не переписывается на каждый кадр.
import { memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import {
  AppWindow,
  File,
  FileQuestion,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  LayoutDashboard,
  ListTodo,
  Loader2,
  Play,
  RefreshCw,
} from 'lucide-react';
import {
  autoSides,
  boundsOf,
  intersects,
  isCard,
  qaItems,
  qaTitle,
  qaProps,
  mapProps,
  mapRoot,
  type QaItem,
  type MapItem,
  newId,
  nodeKind,
  nodeTitle,
  nodesInGroup,
  orderEdge,
  orderNode,
  rectOf,
  sidePoint,
  NODE_SIZE,
  type CanvasDoc,
  type CanvasEdge,
  type CanvasNode,
  type CanvasOp,
  type CanvasSide,
  type Rect,
} from '../../../shared/canvas';
import { bridge } from '../lib/api';
import { PATH_DRAG } from '../lib/mentions';
import { comboKey } from '../lib/shortcuts';
import { ProtoFrame, protoViewport } from './CanvasProto';
import { KIND_NAMES, isTask, nodeName, type StaleInfo } from '../lib/canvasRefs';
import { Markdown } from './Markdown';
import { ChatUiCard } from './ChatUiCard';
import { QuestionsBody } from './CanvasQuestions';
import { MindmapBody } from './CanvasMindmap';
import { useFresh } from '../lib/useFresh';
import type { ChatUiSurface } from '@purpleflow/core';

export interface BoardCamera {
  /** Сдвиг слоя на экране, px. */
  x: number;
  y: number;
  zoom: number;
}

export interface CanvasBoardApi {
  /** Показать всё (или выбранные ноды). */
  fit(ids?: string[]): void;
  zoomBy(f: number): void;
  zoomTo(z: number): void;
  /** Середина видимой части — в координатах доски: туда кладутся новые ноды. */
  center(): { x: number; y: number };
  /** Начать правку текста заметки или подписи рамки. */
  edit(id: string): void;
}

/** Палитра JSON Canvas: "1"–"6" — красный, оранжевый, жёлтый, зелёный, голубой, фиолетовый. */
export const PALETTE: Record<string, string> = {
  '1': '#e5484d',
  '2': '#f08c3a',
  '3': '#e2b53e',
  '4': '#46a758',
  '5': '#3ea6c6',
  '6': '#8e7bf0',
};
export const colorOf = (c: unknown): string | undefined =>
  typeof c === 'string' ? (PALETTE[c] ?? (/^#[0-9a-f]{3,8}$/i.test(c) ? c : undefined)) : undefined;

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;
const MIN_W = 80;
const MIN_H = 40;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

type Drag =
  | { kind: 'pan'; sx: number; sy: number; cam: BoardCamera }
  | { kind: 'move'; sx: number; sy: number; ids: string[]; orig: Map<string, Rect>; moved: boolean }
  | { kind: 'resize'; sx: number; sy: number; id: string; orig: Rect }
  | { kind: 'marquee'; start: { x: number; y: number }; add: string[] }
  | { kind: 'link'; from: string; side: CanvasSide };

export interface CanvasBoardProps {
  doc: CanvasDoc;
  /** Файлы нод на диске: путь из ноды → абсолютный (null — нет такого). */
  resolved: Map<string, string | null>;
  /** Меняется, когда файлы могли измениться (ход агента закончился): превью перечитываются. */
  tick: number;
  /** Ноды и связи, которые только что правили: короткая подсветка. */
  flash: Set<string>;
  camera: BoardCamera | null;
  onCamera(c: BoardCamera): void;
  selected: string[];
  onSelect(ids: string[]): void;
  commit(ops: CanvasOp[]): void;
  onUndo(): void;
  onRedo(): void;
  /** ⌘C: выбранные — в буфер указателями для чата. */
  onCopy(ids: string[]): void;
  /** Брошенные на доску файлы (из «Файлов» или Finder) — абсолютные пути и точка на доске. */
  onDropPaths(abs: string[], at: { x: number; y: number }): void;
  /** Корень относительных путей из дерева «Файлы»: проект или папка доски. */
  treeRoot: string;
  /** Сколько полотна слева закрыто панелью: «показать всё» и середина для новых нод — в видимой части. */
  insetLeft?: number;
  apiRef?: Ref<CanvasBoardApi>;
  /** Открыть документ (двойной клик, Enter) — крупно, поверх доски. */
  onOpenDoc(id: string): void;
  /** Собранные ноды, у которых поменялись материалы. */
  stale: Record<string, StaleInfo>;
  /** Агент сейчас пересобирает эти ноды или выполняет эти задачи. */
  running: Set<string>;
  onRefresh(id: string): void;
  onRunTask(id: string): void;
  /** Агента просят предложить ответ на вопрос qid ноды «Вопросы» id. */
  onAskQa(id: string, qid: string): void;
  /** Ветку карты — отдельной заметкой на доске. */
  onMapToNote(id: string, item: string): void;
}

export function CanvasBoard(p: CanvasBoardProps) {
  const { doc, selected, onSelect, commit } = p;
  const view = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [cam, setCamState] = useState<BoardCamera>(() => p.camera ?? { x: 0, y: 0, zoom: 1 });
  const camRef = useRef(cam);
  camRef.current = cam;
  const fitted = useRef(Boolean(p.camera));
  /** Идёт перелёт камеры (rAF); любое прямое движение — колесо, перетаскивание — его отменяет. */
  const flight = useRef(0);
  const applyCam = (c: BoardCamera, persist = true) => {
    camRef.current = c;
    setCamState(c);
    if (persist) p.onCamera(c);
  };
  const setCam = (c: BoardCamera) => {
    cancelAnimationFrame(flight.current);
    flight.current = 0;
    applyCam(c);
  };
  /** Плавный перелёт: точка в центре экрана едет по прямой, масштаб — по логарифму (без «нырка» при сильном зуме). */
  const flyTo = (to: BoardCamera) => {
    const el = view.current;
    const from = camRef.current;
    if (!el || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return setCam(to);
    cancelAnimationFrame(flight.current);
    const sx = el.clientWidth / 2;
    const sy = el.clientHeight / 2;
    const w0 = { x: (sx - from.x) / from.zoom, y: (sy - from.y) / from.zoom };
    const w1 = { x: (sx - to.x) / to.zoom, y: (sy - to.y) / to.zoom };
    const z0 = Math.log(from.zoom);
    const z1 = Math.log(to.zoom);
    const start = performance.now();
    const ms = 320;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      const k = 1 - Math.pow(1 - t, 3);
      if (t >= 1) {
        flight.current = 0;
        return applyCam(to);
      }
      const zoom = Math.exp(z0 + (z1 - z0) * k);
      const wx = w0.x + (w1.x - w0.x) * k;
      const wy = w0.y + (w1.y - w0.y) * k;
      applyCam({ x: sx - wx * zoom, y: sy - wy * zoom, zoom }, false);
      flight.current = requestAnimationFrame(step);
    };
    flight.current = requestAnimationFrame(step);
  };
  useEffect(() => () => cancelAnimationFrame(flight.current), []);
  /** Пока тянут: временные прямоугольники нод (до отпускания в доске их нет). */
  const [live, setLive] = useState<Map<string, Rect> | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [linking, setLinking] = useState<{ from: string; side: CanvasSide; to: { x: number; y: number }; target: string | null } | null>(
    null,
  );
  const [edgeSel, setEdgeSel] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [space, setSpace] = useState(false);
  const drag = useRef<Drag | null>(null);

  useLayoutEffect(() => {
    const el = view.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const byId = useMemo(() => new Map(doc.nodes.map((n) => [n.id, n])), [doc]);
  /** Ноды, добавленные только что (рукой или агентом), — появляются мягко. */
  const fresh = useFresh(doc.nodes.map((n) => n.id));
  const rect = (n: CanvasNode): Rect => live?.get(n.id) ?? rectOf(n);
  const toWorld = (cx: number, cy: number) => {
    const b = view.current!.getBoundingClientRect();
    const c = camRef.current;
    return { x: (cx - b.left - c.x) / c.zoom, y: (cy - b.top - c.y) / c.zoom };
  };

  const fit = (ids?: string[], instant = false) => {
    const go = instant ? setCam : flyTo;
    const list = ids?.length ? doc.nodes.filter((n) => ids.includes(n.id)) : doc.nodes;
    const b = boundsOf(list.map(rectOf));
    const el = view.current;
    if (!el) return;
    const left = p.insetLeft ?? 0;
    const w = el.clientWidth - left;
    const h = el.clientHeight;
    if (!b || w <= 0 || !h) return go({ x: left + w / 2, y: h / 2, zoom: 1 });
    // Сверху шапка, снизу поле чата: вписываем в то, что между ними.
    const pad = 60;
    const top = 70;
    const bottom = 90;
    const zoom = clampZoom(Math.min(1, (w - pad * 2) / Math.max(b.w, 1), (h - top - bottom - pad) / Math.max(b.h, 1)));
    go({ x: left + w / 2 - (b.x + b.w / 2) * zoom, y: top + (h - top - bottom) / 2 - (b.y + b.h / 2) * zoom, zoom });
  };
  const zoomAround = (z: number, sx: number, sy: number, smooth = false) => {
    const c = camRef.current;
    const zoom = clampZoom(z);
    const wx = (sx - c.x) / c.zoom;
    const wy = (sy - c.y) / c.zoom;
    (smooth ? flyTo : setCam)({ x: sx - wx * zoom, y: sy - wy * zoom, zoom });
  };
  useImperativeHandle(p.apiRef, () => ({
    fit,
    // Кнопки и клавиши зума — плавно; колесо и щипок — сразу (они и так непрерывные).
    zoomBy: (f) => zoomAround(camRef.current.zoom * f, size.w / 2, size.h / 2, true),
    zoomTo: (z) => zoomAround(z, size.w / 2, size.h / 2, true),
    center: () => {
      const c = camRef.current;
      const left = p.insetLeft ?? 0;
      return { x: (left + (size.w - left) / 2 - c.x) / c.zoom, y: (size.h / 2 - 10 - c.y) / c.zoom };
    },
    edit: setEditing,
  }));
  // Первое открытие без сохранённой камеры — показать всё, когда узнали размер полотна.
  useEffect(() => {
    if (fitted.current || !size.w) return;
    fitted.current = true;
    fit(undefined, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.w]);

  // Колесо: без ⌘ — сдвиг, с ⌘ или щипок (Chromium шлёт его как ctrlKey) — зум к курсору.
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('textarea, input, .canvas-scroll, .canvas-doc')) {
        if (!e.ctrlKey && !e.metaKey) return;
      }
      e.preventDefault();
      const b = el.getBoundingClientRect();
      const c = camRef.current;
      if (e.ctrlKey || e.metaKey) {
        const f = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
        zoomAround(c.zoom * f, e.clientX - b.left, e.clientY - b.top);
      } else {
        const k = e.deltaMode === 1 ? 16 : 1;
        setCam({ ...c, x: c.x - e.deltaX * k, y: c.y - e.deltaY * k });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ——— Выбор и перетаскивание ———

  const startMove = (e: React.PointerEvent, n: CanvasNode) => {
    const sel = selected.includes(n.id) ? selected : [n.id];
    // Рамка тянет за собой всё, что в ней лежит (и вложенные рамки).
    const ids = new Set(sel);
    for (const id of sel) {
      const x = byId.get(id);
      if (x?.type === 'group') for (const inner of nodesInGroup(doc, x)) ids.add(inner.id);
    }
    const orig = new Map([...ids].map((id) => [id, rectOf(byId.get(id)!)]));
    drag.current = { kind: 'move', sx: e.clientX, sy: e.clientY, ids: [...ids], orig, moved: false };
  };

  const onNodeDown = (e: React.PointerEvent, n: CanvasNode) => {
    if (e.button !== 0 || space) return;
    if (editing === n.id) return;
    e.stopPropagation();
    view.current?.focus({ preventScroll: true });
    setEdgeSel(null);
    if (editing) setEditing(null);
    if (e.shiftKey || e.metaKey) {
      onSelect(selected.includes(n.id) ? selected.filter((id) => id !== n.id) : [...selected, n.id]);
      return;
    }
    if (!selected.includes(n.id)) onSelect([n.id]);
    startMove(e, n);
    view.current?.setPointerCapture(e.pointerId);
  };

  const onBoardDown = (e: React.PointerEvent) => {
    view.current?.focus({ preventScroll: true });
    if (e.button === 1 || (e.button === 0 && space)) {
      e.preventDefault();
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, cam: camRef.current };
      view.current?.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;
    if (editing) setEditing(null);
    setEdgeSel(null);
    const start = toWorld(e.clientX, e.clientY);
    const add = e.shiftKey || e.metaKey ? selected : [];
    if (!add.length) onSelect([]);
    drag.current = { kind: 'marquee', start, add };
    view.current?.setPointerCapture(e.pointerId);
  };

  const nodeAtPoint = (pt: { x: number; y: number }, except?: string): CanvasNode | null => {
    // Сверху — последние в списке; рамка — только если точка не попала ни в одну ноду внутри неё.
    const hit = (n: CanvasNode) => {
      const r = rect(n);
      return pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h;
    };
    const solid = [...doc.nodes].reverse().find((n) => n.type !== 'group' && n.id !== except && hit(n));
    return solid ?? [...doc.nodes].reverse().find((n) => n.type === 'group' && n.id !== except && hit(n)) ?? null;
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const z = camRef.current.zoom;
    if (d.kind === 'pan') {
      setCam({ ...d.cam, x: d.cam.x + e.clientX - d.sx, y: d.cam.y + e.clientY - d.sy });
    } else if (d.kind === 'move') {
      const dx = (e.clientX - d.sx) / z;
      const dy = (e.clientY - d.sy) / z;
      if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
      d.moved = true;
      setLive(new Map([...d.orig].map(([id, r]) => [id, { ...r, x: Math.round(r.x + dx), y: Math.round(r.y + dy) }])));
    } else if (d.kind === 'resize') {
      const w = Math.max(MIN_W, Math.round(d.orig.w + (e.clientX - d.sx) / z));
      const h = Math.max(MIN_H, Math.round(d.orig.h + (e.clientY - d.sy) / z));
      setLive(new Map([[d.id, { ...d.orig, w, h }]]));
    } else if (d.kind === 'marquee') {
      const pt = toWorld(e.clientX, e.clientY);
      const r = {
        x: Math.min(d.start.x, pt.x),
        y: Math.min(d.start.y, pt.y),
        w: Math.abs(pt.x - d.start.x),
        h: Math.abs(pt.y - d.start.y),
      };
      setMarquee(r);
      const inside = doc.nodes
        .filter((n) => intersects(rectOf(n), r) && (n.type !== 'group' || containsRect(r, rectOf(n))))
        .map((n) => n.id);
      onSelect([...new Set([...d.add, ...inside])]);
    } else if (d.kind === 'link') {
      const pt = toWorld(e.clientX, e.clientY);
      const target = nodeAtPoint(pt, d.from);
      setLinking({ from: d.from, side: d.side, to: pt, target: target?.id ?? null });
    }
  };

  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    try {
      view.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* захвата могло и не быть */
    }
    if (!d) return;
    if (d.kind === 'move' && d.moved && live) {
      const ops: CanvasOp[] = [];
      for (const [id, r] of live) {
        const o = d.orig.get(id);
        if (o && (o.x !== r.x || o.y !== r.y)) ops.push({ op: 'set', id, props: { x: r.x, y: r.y } });
      }
      if (ops.length) commit(ops);
    } else if (d.kind === 'resize' && live) {
      const r = live.get(d.id);
      if (r && (r.w !== d.orig.w || r.h !== d.orig.h)) commit([{ op: 'set', id: d.id, props: { width: r.w, height: r.h } }]);
    } else if (d.kind === 'marquee') {
      setMarquee(null);
    } else if (d.kind === 'link') {
      const pt = toWorld(e.clientX, e.clientY);
      const target = nodeAtPoint(pt, d.from);
      setLinking(null);
      if (target) {
        const tr = rectOf(target);
        const exists = doc.edges.some((x) => x.fromNode === d.from && x.toNode === target.id);
        if (!exists) {
          const edge: CanvasEdge = orderEdge({
            id: newId((id) => doc.edges.some((x) => x.id === id)),
            fromNode: d.from,
            fromSide: d.side,
            toNode: target.id,
            toSide: nearestSide(tr, pt),
          });
          commit([{ op: 'link', edge }]);
        }
      }
    }
    // Прямоугольники отпускаем, когда доска уже с правкой: иначе нода на кадр прыгнула бы на старое место.
    if (d.kind === 'move' || d.kind === 'resize') pendingLive.current = true;
    else setLive(null);
  };
  const pendingLive = useRef(false);
  useEffect(() => {
    if (pendingLive.current) {
      pendingLive.current = false;
      setLive(null);
    }
  }, [doc]);
  // Правка не прошла (доску поменяли снаружи) — не держим временное положение вечно.
  useEffect(() => {
    if (!live || drag.current) return;
    const t = window.setTimeout(() => setLive(null), 1500);
    return () => window.clearTimeout(t);
  }, [live]);

  /** Двойной клик по ноде: заметку и рамку — править, документ — открыть, ссылку и файл — снаружи. */
  const openNode = (n: CanvasNode) => {
    const abs = n.type === 'file' ? (p.resolved.get(String(n.file)) ?? null) : null;
    if ((nodeKind(n) === 'document' || nodeKind(n) === 'prototype') && abs) p.onOpenDoc(n.id);
    else if (isCard(n) || qaItems(n)) onSelect([n.id]);
    else if (mapRoot(n)) {
      // Карта правится внутри: фокус в неё — дальше Enter, Tab и стрелки работают по веткам.
      onSelect([n.id]);
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`.canvas-node[data-id="${n.id}"] .canvas-map-view`)?.focus());
    } else if (n.type === 'text' || n.type === 'group') {
      onSelect([n.id]);
      setEditing(n.id);
    } else if (n.type === 'link') window.open(String(n.url));
    else if (abs) void bridge.openPath(abs);
  };

  const onBoardDouble = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.canvas-node, .canvas-edge-label')) return;
    // Нажатие на ноду захватывает указатель доской — двойной клик приходит сюда, а не в ноду. Что под курсором — по точке.
    const under = document.elementFromPoint(e.clientX, e.clientY);
    if (under?.closest('.canvas-edge-label, .canvas-doc')) return;
    const hitId = under?.closest<HTMLElement>('.canvas-node')?.dataset.id;
    const hit = hitId ? byId.get(hitId) : null;
    if (hit) {
      if (editing !== hit.id) openNode(hit);
      return;
    }
    const pt = toWorld(e.clientX, e.clientY);
    const { w, h } = NODE_SIZE.note;
    const node = orderNode({
      id: newId((id) => byId.has(id)),
      type: 'text',
      text: '',
      x: Math.round(pt.x - w / 2),
      y: Math.round(pt.y - h / 2),
      width: w,
      height: h,
    });
    commit([{ op: 'add', node }]);
    onSelect([node.id]);
    setEditing(node.id);
  };

  // ——— Клавиши ———

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('textarea, input, .canvas-doc')) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = comboKey(e);
    if (e.key === ' ') {
      e.preventDefault();
      if (!space) setSpace(true);
    } else if (e.key === 'Escape') {
      onSelect([]);
      setEdgeSel(null);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (edgeSel) {
        commit([{ op: 'unlink', id: edgeSel }]);
        setEdgeSel(null);
      } else if (selected.length) {
        commit(selected.filter((id) => byId.has(id)).map((id) => ({ op: 'remove', id })));
        onSelect([]);
      }
    } else if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) p.onRedo();
      else p.onUndo();
    } else if (mod && key === 'y') {
      e.preventDefault();
      p.onRedo();
    } else if (mod && key === 'a') {
      e.preventDefault();
      onSelect(doc.nodes.map((n) => n.id));
    } else if (mod && key === 'c' && selected.length) {
      e.preventDefault();
      p.onCopy(selected);
    } else if (e.key === 'Enter' && selected.length === 1) {
      const n = byId.get(selected[0]);
      if (n && (n.type === 'text' || n.type === 'group' || nodeKind(n) === 'document')) {
        e.preventDefault();
        openNode(n);
      }
    } else if (mod && (key === '=' || key === '+')) {
      e.preventDefault();
      zoomAround(camRef.current.zoom * 1.2, size.w / 2, size.h / 2);
    } else if (mod && key === '-') {
      e.preventDefault();
      zoomAround(camRef.current.zoom / 1.2, size.w / 2, size.h / 2);
    } else if (e.shiftKey && key === '1') {
      fit();
    } else if (e.key.startsWith('Arrow') && selected.length) {
      e.preventDefault();
      const step = e.shiftKey ? 50 : 10;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      commit(
        selected
          .map((id) => byId.get(id))
          .filter((n): n is CanvasNode => Boolean(n))
          .map((n) => ({ op: 'set', id: n.id, props: { x: n.x + dx, y: n.y + dy } })),
      );
    }
  };
  const onKeyUp = (e: React.KeyboardEvent) => {
    if (e.key === ' ') setSpace(false);
  };

  // ——— Перетаскивание файлов на доску ———

  const onDragOver = (e: React.DragEvent) => {
    const t = e.dataTransfer.types;
    if (t.includes(PATH_DRAG) || t.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };
  const onDrop = (e: React.DragEvent) => {
    const rel = e.dataTransfer.getData(PATH_DRAG);
    const files = [...e.dataTransfer.files].map((f) => bridge.pathForFile(f)).filter(Boolean);
    const abs = rel ? [joinPath(p.treeRoot, rel)] : files;
    if (!abs.length) return;
    e.preventDefault();
    p.onDropPaths(abs, toWorld(e.clientX, e.clientY));
  };

  // ——— Что видно ———

  const visible = useMemo(() => {
    if (!size.w) return [];
    const m = 200 / cam.zoom;
    const vr = { x: -cam.x / cam.zoom - m, y: -cam.y / cam.zoom - m, w: size.w / cam.zoom + m * 2, h: size.h / cam.zoom + m * 2 };
    const keep = new Set([...selected, ...(editing ? [editing] : [])]);
    const list = doc.nodes.filter((n) => keep.has(n.id) || intersects(live?.get(n.id) ?? rectOf(n), vr));
    // Рамки — под нодами.
    return [...list.filter((n) => n.type === 'group'), ...list.filter((n) => n.type !== 'group')];
  }, [doc, cam, size, selected, editing, live]);

  const sel = new Set(selected);
  const selBounds = boundsOf(doc.nodes.filter((n) => sel.has(n.id)).map(rect));

  return (
    <div
      ref={view}
      className={`canvas-view ${space ? 'is-panning' : ''} ${drag.current?.kind === 'pan' ? 'is-grabbing' : ''}`}
      tabIndex={0}
      role="application"
      aria-label="Доска"
      onPointerDown={onBoardDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDoubleClick={onBoardDouble}
      onKeyDown={onKey}
      onKeyUp={onKeyUp}
      onBlur={() => setSpace(false)}
      onDragOver={onDragOver}
      onDrop={onDrop}
      style={{
        backgroundSize: `${24 * cam.zoom}px ${24 * cam.zoom}px`,
        backgroundPosition: `${cam.x}px ${cam.y}px`,
      }}
    >
      <div className="canvas-layer" style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.zoom})` }}>
        <svg className="canvas-edges" aria-hidden>
          {doc.edges.map((e) => {
            const a = byId.get(e.fromNode);
            const b = byId.get(e.toNode);
            if (!a || !b) return null;
            return (
              <EdgePath
                key={e.id}
                edge={e}
                from={rect(a)}
                to={rect(b)}
                selected={edgeSel === e.id}
                flash={p.flash.has(e.id)}
                zoom={cam.zoom}
                onSelect={() => {
                  onSelect([]);
                  setEdgeSel(e.id);
                  view.current?.focus({ preventScroll: true });
                }}
                onEdit={() => setEditing(`edge:${e.id}`)}
              />
            );
          })}
          {linking && byId.get(linking.from) && (
            <path
              className="canvas-edge-draft"
              d={curve(
                sidePoint(rect(byId.get(linking.from)!), linking.side),
                linking.side,
                linking.target && byId.get(linking.target)
                  ? sidePoint(rect(byId.get(linking.target)!), nearestSide(rect(byId.get(linking.target)!), linking.to))
                  : linking.to,
                linking.target && byId.get(linking.target) ? nearestSide(rect(byId.get(linking.target)!), linking.to) : null,
              )}
            />
          )}
        </svg>
        {doc.edges.map((e) => {
          const a = byId.get(e.fromNode);
          const b = byId.get(e.toNode);
          if (!a || !b) return null;
          const isEditing = editing === `edge:${e.id}`;
          if (!e.label && !isEditing) return null;
          const m = edgeMid(e, rect(a), rect(b));
          return (
            <div
              key={e.id}
              className={`canvas-edge-label ${edgeSel === e.id ? 'is-on' : ''}`}
              style={{ left: m.x, top: m.y }}
              onPointerDown={(ev) => {
                ev.stopPropagation();
                onSelect([]);
                setEdgeSel(e.id);
              }}
              onDoubleClick={(ev) => {
                ev.stopPropagation();
                setEditing(`edge:${e.id}`);
              }}
            >
              {isEditing ? (
                <InlineInput
                  value={String(e.label ?? '')}
                  placeholder="Подпись"
                  onDone={(v) => {
                    setEditing(null);
                    if (v !== (e.label ?? '')) commit([{ op: 'edge', id: e.id, props: { label: v || null } }]);
                  }}
                />
              ) : (
                String(e.label)
              )}
            </div>
          );
        })}
        {visible.map((n) => (
          <CanvasNodeView
            key={n.id}
            node={n}
            rect={rect(n)}
            abs={n.type === 'file' ? (p.resolved.get(String(n.file)) ?? null) : null}
            resolving={n.type === 'file' && !p.resolved.has(String(n.file))}
            tick={p.tick}
            selected={sel.has(n.id)}
            single={selected.length === 1 && sel.has(n.id)}
            flash={p.flash.has(n.id)}
            fresh={fresh.has(n.id)}
            editing={editing === n.id}
            linkTarget={linking?.target === n.id}
            zoom={cam.zoom}
            onDown={(e) => onNodeDown(e, n)}
            onResize={(e) => {
              e.stopPropagation();
              if (e.button !== 0) return;
              drag.current = { kind: 'resize', sx: e.clientX, sy: e.clientY, id: n.id, orig: rectOf(n) };
              view.current?.setPointerCapture(e.pointerId);
            }}
            onLink={(e, side) => {
              e.stopPropagation();
              if (e.button !== 0) return;
              drag.current = { kind: 'link', from: n.id, side };
              setLinking({ from: n.id, side, to: sidePoint(rectOf(n), side), target: null });
              view.current?.setPointerCapture(e.pointerId);
            }}
            onOpen={() => openNode(n)}
            stale={p.stale[n.id] ? staleText(doc, p.stale[n.id]) : null}
            running={p.running.has(n.id)}
            onRefresh={() => p.onRefresh(n.id)}
            onRunTask={() => p.onRunTask(n.id)}
            runningQa={[...p.running].filter((k) => k.startsWith(`${n.id}:`)).map((k) => k.slice(n.id.length + 1))}
            onQa={(items, title) => commit([{ op: 'set', id: n.id, props: qaProps(n, items, title) }])}
            onAskQa={(qid) => p.onAskQa(n.id, qid)}
            onMap={(root) => commit([{ op: 'set', id: n.id, props: mapProps(n, root) }])}
            onMapToNote={(item) => p.onMapToNote(n.id, item)}
            onEditDone={(props) => {
              setEditing(null);
              if (props) commit([{ op: 'set', id: n.id, props }]);
              view.current?.focus({ preventScroll: true });
            }}
          />
        ))}
        {marquee && <div className="canvas-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
        {selBounds && selected.length > 1 && !live && (
          <div
            className="canvas-sel-bounds"
            style={{ left: selBounds.x - 6, top: selBounds.y - 6, width: selBounds.w + 12, height: selBounds.h + 12 }}
          />
        )}
      </div>
      {!doc.nodes.length && (
        <div className="canvas-empty">
          <LayoutDashboard size={28} />
          <strong>Доска пустая</strong>
          <span>Перетащите сюда файлы из «Файлов» или Finder, двойной клик — заметка.</span>
        </div>
      )}
    </div>
  );
}

const containsRect = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

const joinPath = (root: string, rel: string) => `${root.replace(/[\\/]+$/, '')}/${rel}`;

/** Сторона прямоугольника, ближайшая к точке. */
function nearestSide(r: Rect, pt: { x: number; y: number }): CanvasSide {
  const d: [CanvasSide, number][] = [
    ['left', Math.abs(pt.x - r.x)],
    ['right', Math.abs(pt.x - (r.x + r.w))],
    ['top', Math.abs(pt.y - r.y)],
    ['bottom', Math.abs(pt.y - (r.y + r.h))],
  ];
  return d.sort((a, b) => a[1] - b[1])[0][0];
}

const NORMAL: Record<CanvasSide, { x: number; y: number }> = {
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

/** Кривая от стороны к стороне: ручки уходят по нормали сторон, как у Obsidian. */
function curve(a: { x: number; y: number }, as: CanvasSide, b: { x: number; y: number }, bs: CanvasSide | null): string {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const k = Math.min(Math.max(dist * 0.4, 40), 220);
  const na = NORMAL[as];
  const c1 = { x: a.x + na.x * k, y: a.y + na.y * k };
  const nb = bs ? NORMAL[bs] : { x: 0, y: 0 };
  const c2 = { x: b.x + nb.x * k, y: b.y + nb.y * k };
  return `M${a.x},${a.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${b.x},${b.y}`;
}

function edgeGeom(e: CanvasEdge, from: Rect, to: Rect) {
  const auto = autoSides(from, to);
  const fs = (e.fromSide as CanvasSide | undefined) ?? auto.from;
  const ts = (e.toSide as CanvasSide | undefined) ?? auto.to;
  return { a: sidePoint(from, fs), b: sidePoint(to, ts), fs, ts };
}
function edgeMid(e: CanvasEdge, from: Rect, to: Rect): { x: number; y: number } {
  const { a, b, fs, ts } = edgeGeom(e, from, to);
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const k = Math.min(Math.max(dist * 0.4, 40), 220);
  const c1 = { x: a.x + NORMAL[fs].x * k, y: a.y + NORMAL[fs].y * k };
  const c2 = { x: b.x + NORMAL[ts].x * k, y: b.y + NORMAL[ts].y * k };
  // Точка кривой Безье при t = 0,5.
  return { x: (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8, y: (a.y + 3 * c1.y + 3 * c2.y + b.y) / 8 };
}

/** Наконечник: треугольник в точке p, смотрит внутрь стороны side. */
function arrowHead(p: { x: number; y: number }, side: CanvasSide, size: number): string {
  const n = NORMAL[side];
  // Направление стрелки — против нормали (в ноду).
  const dx = -n.x;
  const dy = -n.y;
  const bx = p.x - dx * size;
  const by = p.y - dy * size;
  const px = -dy * size * 0.55;
  const py = dx * size * 0.55;
  return `${p.x},${p.y} ${bx + px},${by + py} ${bx - px},${by - py}`;
}

const EdgePath = memo(function EdgePath({
  edge,
  from,
  to,
  selected,
  flash,
  zoom,
  onSelect,
  onEdit,
}: {
  edge: CanvasEdge;
  from: Rect;
  to: Rect;
  selected: boolean;
  flash: boolean;
  zoom: number;
  onSelect(): void;
  onEdit(): void;
}) {
  const { a, b, fs, ts } = edgeGeom(edge, from, to);
  const d = curve(a, fs, b, ts);
  const color = colorOf(edge.color);
  const head = Math.max(10, 10 / Math.max(zoom, 0.5));
  return (
    <g
      className={`canvas-edge ${selected ? 'is-on' : ''} ${flash ? 'is-flash' : ''}`}
      style={color ? { color } : undefined}
      onPointerDown={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onEdit();
      }}
    >
      <path className="canvas-edge-hit" d={d} style={{ strokeWidth: 14 / zoom }} />
      <path className="canvas-edge-line" d={d} style={{ strokeWidth: (selected ? 3 : 2) / Math.min(zoom, 1) }} />
      {edge.toEnd !== 'none' && <polygon className="canvas-edge-head" points={arrowHead(b, ts, head)} />}
      {edge.fromEnd === 'arrow' && <polygon className="canvas-edge-head" points={arrowHead(a, fs, head)} />}
    </g>
  );
});

// ——— Нода ———

const SIDES: CanvasSide[] = ['top', 'right', 'bottom', 'left'];

const CanvasNodeView = memo(function CanvasNodeView({
  node,
  rect,
  abs,
  resolving,
  tick,
  selected,
  single,
  flash,
  fresh,
  editing,
  linkTarget,
  zoom,
  onDown,
  onResize,
  onLink,
  onEditDone,
  onOpen,
  stale,
  running,
  onRefresh,
  onRunTask,
  runningQa,
  onQa,
  onAskQa,
  onMap,
  onMapToNote,
}: {
  node: CanvasNode;
  rect: Rect;
  abs: string | null;
  resolving: boolean;
  tick: number;
  selected: boolean;
  single: boolean;
  flash: boolean;
  fresh: boolean;
  editing: boolean;
  linkTarget: boolean;
  zoom: number;
  onDown(e: React.PointerEvent): void;
  onResize(e: React.PointerEvent): void;
  onLink(e: React.PointerEvent, side: CanvasSide): void;
  onEditDone(props: Record<string, unknown> | null): void;
  onOpen(): void;
  /** Нода устарела: подсказка, что поменялось; null — свежая или не собиралась. */
  stale: string | null;
  running: boolean;
  onRefresh(): void;
  onRunTask(): void;
  runningQa: string[];
  /** title — переименовать список. */
  onQa(items: QaItem[], title?: string): void;
  onAskQa(qid: string): void;
  onMap(root: MapItem): void;
  onMapToNote(item: string): void;
}) {
  const kind = nodeKind(node);
  const color = colorOf(node.color);
  const group = node.type === 'group';
  // Мелко — карточка без подробностей: десятки картинок и превью на обзоре не нужны.
  const far = zoom < 0.35;
  return (
    <div
      className={`canvas-node is-${kind} ${editing ? 'is-editing' : ''} ${selected ? 'is-on' : ''} ${flash ? 'is-flash' : ''} ${fresh ? 'is-new' : ''} ${linkTarget ? 'is-target' : ''} ${color ? 'has-color' : ''}`}
      data-id={node.id}
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        ...(color ? { ['--node-color' as string]: color } : {}),
      }}
      onPointerDown={onDown}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      title={editing ? undefined : node.type === 'file' ? `${String(node.file)}\nДвойной клик — открыть` : undefined}
    >
      {group ? (
        <div className="canvas-group-label" style={{ fontSize: Math.max(13, 13 / zoom) }}>
          {editing ? (
            <InlineInput
              value={String(node.label ?? '')}
              placeholder="Название рамки"
              onDone={(v) => onEditDone(v !== (node.label ?? '') ? { label: v || null } : null)}
            />
          ) : (
            String(node.label ?? '') || <span className="muted">Рамка</span>
          )}
        </div>
      ) : (
        <div className="canvas-card">
          {node.type === 'text' ? (
            isCard(node) ? (
              <div className={`canvas-uicard ${far ? '' : 'canvas-scroll'}`}>
                {far ? (
                  <div className="canvas-uicard-far">{(node.pf?.card as ChatUiSurface).title ?? 'Карточка'}</div>
                ) : (
                  <ChatUiCard surface={node.pf!.card as ChatUiSurface} answerable={false} onAnswer={() => {}} />
                )}
              </div>
            ) : qaItems(node) ? (
              <QuestionsBody items={qaItems(node)!} title={qaTitle(node)} far={far} running={runningQa} onItems={onQa} onAsk={onAskQa} />
            ) : mapRoot(node) ? (
              <MindmapBody root={mapRoot(node)!} far={far} onRoot={onMap} onToNote={onMapToNote} />
            ) : isTask(node) ? (
              <div className="canvas-task">
                <div className="canvas-task-head">
                  <ListTodo size={14} />
                  <strong>Задача</strong>
                  <button
                    type="button"
                    className="canvas-task-run"
                    disabled={running}
                    onPointerDown={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={onRunTask}
                    title="Агент выполнит поручение по входам задачи и положит результат рядом"
                  >
                    {running ? <Loader2 size={13} className="spin" /> : <Play size={13} />}
                    {running ? 'Выполняется…' : 'Запустить'}
                  </button>
                </div>
                <NoteBody node={node} editing={editing} far={far} onDone={onEditDone} task />
              </div>
            ) : (
              <NoteBody node={node} editing={editing} far={far} onDone={onEditDone} />
            )
          ) : node.type === 'link' ? (
            <LinkBody url={String(node.url)} />
          ) : kind === 'prototype' && abs && !far ? (
            <ProtoBody
              name={String(node.file).split(/[\\/]/).pop() ?? ''}
              abs={abs}
              width={node.width}
              height={node.height}
              viewport={protoViewport(node)}
              live={selected && single}
              tick={tick}
            />
          ) : (
            <FileBody
              kind={kind}
              file={String(node.file)}
              abs={abs}
              resolving={resolving}
              tick={tick}
              far={far}
              scroll={selected && single}
            />
          )}
        </div>
      )}
      {stale && !group && (
        <button
          type="button"
          className={`canvas-stale ${running ? 'is-running' : ''}`}
          style={{ ['--k' as string]: String(Math.max(1, 1 / zoom)) }}
          disabled={running}
          title={`Материалы изменились после сборки:\n${stale}\nАгент обновит ноду по изменениям`}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={onRefresh}
        >
          {running ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
          {running ? 'Обновляю…' : 'Устарел · Обновить'}
        </button>
      )}
      {selected && single && !editing && (
        <>
          {SIDES.map((s) => (
            <span
              key={s}
              className={`canvas-port is-${s}`}
              style={{ ['--port' as string]: `${Math.max(10, 10 / zoom)}px` }}
              onPointerDown={(e) => onLink(e, s)}
              title="Потяните к другой ноде — связь"
            />
          ))}
          <span className="canvas-resize" style={{ ['--port' as string]: `${Math.max(12, 12 / zoom)}px` }} onPointerDown={onResize} />
        </>
      )}
    </div>
  );
});

const HEAD_H = 34;

/** Прототип на доске: шапка (за неё таскают, когда страница «живая») и страница. */
function ProtoBody(p: { name: string; abs: string; width: number; height: number; viewport: number; live: boolean; tick: number }) {
  return (
    <div className="canvas-file is-proto">
      <div className="canvas-file-head">
        <AppWindow size={15} />
        <strong>{p.name}</strong>
        <span className="canvas-file-ext">{p.viewport}px</span>
      </div>
      <ProtoFrame abs={p.abs} name={p.name} width={p.width} height={p.height - HEAD_H} viewport={p.viewport} live={p.live} tick={p.tick} />
    </div>
  );
}

/** Подсказка устаревания: что поменялось в материалах, по-человечески. */
function staleText(doc: CanvasDoc, st: StaleInfo): string {
  const list = (ids: string[]) => ids.map((id) => nodeName(doc, id)).join(', ');
  return [
    st.changed.length ? `изменились: ${list(st.changed)}` : '',
    st.added.length ? `новые: ${list(st.added)}` : '',
    st.removed.length ? `убраны: ${list(st.removed)}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function NoteBody({
  node,
  editing,
  far,
  onDone,
  task,
  hint,
}: {
  node: CanvasNode;
  editing: boolean;
  far: boolean;
  onDone(props: Record<string, unknown> | null): void;
  task?: boolean;
  hint?: string;
}) {
  const text = String(node.text ?? '');
  const [draft, setDraft] = useState(text);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing) return;
    setDraft(text);
    requestAnimationFrame(() => {
      const el = area.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  if (editing)
    return (
      <textarea
        ref={area}
        className="canvas-note-edit"
        value={draft}
        placeholder={hint ?? (task ? 'Что сделать с материалами, которые ведут сюда стрелками' : 'Заметка — markdown')}
        onChange={(e) => setDraft(e.target.value)}
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={() => onDone(draft !== text ? { text: draft } : null)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
    );
  if (!text.trim())
    return (
      <div className="canvas-note is-empty">
        {task ? 'Двойной клик — написать поручение агенту' : 'Пустая заметка — двойной клик, чтобы написать'}
      </div>
    );
  if (far) return <div className="canvas-note is-far">{nodeTitle(node)}</div>;
  return <Markdown className="canvas-note" source={text} />;
}

function LinkBody({ url }: { url: string }) {
  let host = url;
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    /* не адрес — покажем как есть */
  }
  return (
    <div className="canvas-file">
      <div className="canvas-file-head">
        <Globe size={15} />
        <strong>{host}</strong>
      </div>
      <span className="canvas-file-sub">{url}</span>
    </div>
  );
}

// ——— Файлы: превью по пути ———

type Loaded = { text?: string; url?: string; mime?: string; tooBig?: boolean; error?: string };
const dirOf = (p: string) => p.replace(/[\\/][^\\/]*$/, '') || p;
const baseOf = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** Содержимое файла для превью: текст (документы) или blob-URL (картинки, видео). */
function useFile(abs: string | null, want: 'text' | 'media' | null, tick: number): Loaded | null {
  const [st, setSt] = useState<Loaded | null>(null);
  useEffect(() => {
    if (!abs || !want) return setSt(null);
    let live = true;
    let url: string | null = null;
    void bridge.core
      .readChatFile(dirOf(abs), baseOf(abs))
      .then((c) => {
        if (!live) return;
        if (want === 'media') {
          if (c.media?.data) {
            url = URL.createObjectURL(new Blob([c.media.data as BlobPart], { type: c.media.mime }));
            setSt({ url, mime: c.media.mime });
          } else setSt({ tooBig: Boolean(c.media?.tooBig), error: c.media ? undefined : 'Не картинка' });
        } else setSt({ text: c.binary ? '' : c.text });
      })
      .catch((e: unknown) => live && setSt({ error: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [abs, want, tick]);
  return st;
}

const FILE_ICON: Record<string, ReactNode> = {
  document: <FileText size={15} />,
  image: <ImageIcon size={15} />,
  video: <Film size={15} />,
  prototype: <AppWindow size={15} />,
  canvas: <LayoutDashboard size={15} />,
  file: <File size={15} />,
};

function FileBody({
  kind,
  file,
  abs,
  resolving,
  tick,
  far,
  scroll,
}: {
  kind: string;
  file: string;
  abs: string | null;
  resolving: boolean;
  tick: number;
  far: boolean;
  /** Нода выбрана: превью документа прокручивается колесом, целиком. */
  scroll: boolean;
}) {
  const want = far ? null : kind === 'document' ? 'text' : kind === 'image' || kind === 'video' ? 'media' : null;
  const data = useFile(abs, want, tick);
  const name = baseOf(file);
  const head = (
    <div className="canvas-file-head">
      {FILE_ICON[kind] ?? <File size={15} />}
      <strong>{name}</strong>
      {kind === 'file' && <span className="canvas-file-ext">{name.includes('.') ? name.split('.').pop() : ''}</span>}
    </div>
  );
  if (!abs && !resolving)
    return (
      <div className="canvas-file is-missing">
        <div className="canvas-file-head">
          <FileQuestion size={15} />
          <strong>{name}</strong>
        </div>
        <span className="canvas-file-sub">Файл не найден: {file}</span>
      </div>
    );
  if (kind === 'image' && data?.url)
    return (
      <div className="canvas-media">
        <img src={data.url} alt={name} draggable={false} />
      </div>
    );
  if (kind === 'video' && data?.url)
    return (
      <div className="canvas-media">
        <video src={data.url} preload="metadata" controls onPointerDown={(e) => e.stopPropagation()} />
      </div>
    );
  if (kind === 'document')
    return (
      <div className="canvas-file is-doc">
        {head}
        {data?.text !== undefined && !far ? (
          data.text.trim() ? (
            <div className={`canvas-doc-preview ${scroll ? 'canvas-scroll is-scroll' : ''}`}>
              <Markdown source={scroll ? data.text : data.text.slice(0, 6000)} />
            </div>
          ) : (
            <span className="canvas-file-sub">Пустой документ</span>
          )
        ) : null}
      </div>
    );
  return (
    <div className="canvas-file">
      {head}
      <span className="canvas-file-sub">
        {data?.tooBig ? 'Слишком большой для превью — двойной клик откроет его' : KIND_NAMES[kind as keyof typeof KIND_NAMES]}
      </span>
    </div>
  );
}

function InlineInput({ value, placeholder, onDone }: { value: string; placeholder: string; onDone(v: string): void }) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const finish = (x: string) => {
    if (done.current) return;
    done.current = true;
    onDone(x.trim());
  };
  return (
    <input
      className="canvas-inline-input"
      autoFocus
      value={v}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={() => finish(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(v);
        else if (e.key === 'Escape') finish(value);
      }}
    />
  );
}
