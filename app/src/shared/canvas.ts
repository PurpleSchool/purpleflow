// Доска (.canvas): формат JSON Canvas 1.0 (https://jsoncanvas.org), как у Obsidian, и операции над ним.
// Общий модуль для main (хозяин файла, CanvasHost) и окна (полотно): без Node и без DOM.
//
// В файле — только типы нод из спецификации: text, file, link, group. Наши «документ», «картинка», «видео», «файл» —
// это file, вид определяет расширение. Свои поля — только в объекте pf у ноды или связи.

export type CanvasSide = 'top' | 'right' | 'bottom' | 'left';
export type CanvasEnd = 'none' | 'arrow';

interface NodeBase {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** "1"–"6" (палитра) или "#rrggbb". */
  color?: string;
  pf?: Record<string, unknown>;
  [k: string]: unknown;
}
export interface CanvasTextNode extends NodeBase {
  type: 'text';
  text: string;
}
export interface CanvasFileNode extends NodeBase {
  type: 'file';
  /** Путь относительно папки .canvas (у досок Obsidian — бывает от корня хранилища). */
  file: string;
  subpath?: string;
}
export interface CanvasLinkNode extends NodeBase {
  type: 'link';
  url: string;
}
export interface CanvasGroupNode extends NodeBase {
  type: 'group';
  label?: string;
  background?: string;
  backgroundStyle?: 'cover' | 'ratio' | 'repeat';
}
export type CanvasNode = CanvasTextNode | CanvasFileNode | CanvasLinkNode | CanvasGroupNode;

export interface CanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: CanvasSide;
  fromEnd?: CanvasEnd;
  toNode: string;
  toSide?: CanvasSide;
  toEnd?: CanvasEnd;
  color?: string;
  label?: string;
  pf?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface CanvasDoc {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  [k: string]: unknown;
}

/**
 * Операция над доской. props: значение null — убрать поле. index — куда вставить (по умолчанию в конец):
 * нужен, чтобы отмена удаления вернула ноду на прежнее место и файл не менялся порядком.
 */
export type CanvasOp =
  | { op: 'add'; node: CanvasNode; index?: number }
  | { op: 'set'; id: string; props: Record<string, unknown> }
  | { op: 'remove'; id: string }
  | { op: 'link'; edge: CanvasEdge; index?: number }
  | { op: 'unlink'; id: string }
  | { op: 'edge'; id: string; props: Record<string, unknown> };

export class CanvasOpError extends Error {}

// ——— Чтение и запись ———

/** Как записан файл: стиль Obsidian (нода — строка) или обычный JSON с отступом; конечный перевод строки. */
export interface CanvasFormat {
  style: 'lines' | 'pretty';
  indent: string;
  newline: boolean;
}

/** Формат новой доски: как пишет Obsidian — нода на строку, табуляция. Правка ноды — одна строка в диффе git. */
export const DEFAULT_FORMAT: CanvasFormat = { style: 'lines', indent: '\t', newline: true };

export function parseCanvas(text: string): CanvasDoc {
  const t = text.replace(/^\uFEFF/, '').trim();
  const raw: unknown = t ? JSON.parse(t) : {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Это не доска .canvas: ожидался объект JSON');
  const doc = raw as Record<string, unknown>;
  const nodes = doc.nodes === undefined ? [] : doc.nodes;
  const edges = doc.edges === undefined ? [] : doc.edges;
  if (!Array.isArray(nodes) || !Array.isArray(edges)) throw new Error('Это не доска .canvas: nodes и edges — списки');
  // Порядок ключей верхнего уровня — как в файле (nodes и edges обычно первые): запись не переставит их.
  const out = doc as CanvasDoc;
  out.nodes = nodes.filter(isNode);
  out.edges = edges.filter(isEdge);
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
function isNode(v: unknown): v is CanvasNode {
  return isObj(v) && typeof v.id === 'string' && typeof v.type === 'string';
}
function isEdge(v: unknown): v is CanvasEdge {
  return isObj(v) && typeof v.id === 'string' && typeof v.fromNode === 'string' && typeof v.toNode === 'string';
}

export function canvasFormat(text: string): CanvasFormat {
  const newline = /\n\s*$/.test(text) || !text.trim();
  if (!text.trim()) return DEFAULT_FORMAT;
  // Стиль Obsidian: «"nodes":[» без пробела и ноды строками «{"id":…}».
  const lines = /"nodes":\[/.test(text) || /^\s*\{"id":/m.test(text);
  const m = /\n([ \t]+)"/.exec(text);
  const indent = m ? m[1] : lines ? '\t' : '  ';
  return { style: lines ? 'lines' : 'pretty', indent, newline };
}

/** Координаты и размеры — целые (так требует спецификация). */
function rounded<T extends Record<string, unknown>>(o: T): T {
  let copy: Record<string, unknown> | null = null;
  for (const k of ['x', 'y', 'width', 'height']) {
    const v = o[k];
    if (typeof v === 'number' && !Number.isInteger(v)) (copy ??= { ...o })[k] = Math.round(v);
  }
  return (copy ?? o) as T;
}

export function stringifyCanvas(doc: CanvasDoc, f: CanvasFormat = DEFAULT_FORMAT): string {
  const top = { ...doc, nodes: doc.nodes.map(rounded), edges: doc.edges };
  let text: string;
  if (f.style === 'pretty') text = JSON.stringify(top, null, f.indent);
  else {
    const i = f.indent;
    const list = (items: unknown[]) => (items.length ? `[\n${items.map((n) => `${i}${i}${JSON.stringify(n)}`).join(',\n')}\n${i}]` : '[]');
    const parts = Object.entries(top).map(([k, v]) =>
      (k === 'nodes' || k === 'edges') && Array.isArray(v)
        ? `${i}${JSON.stringify(k)}:${list(v)}`
        : `${i}${JSON.stringify(k)}:${JSON.stringify(v)}`,
    );
    text = `{\n${parts.join(',\n')}\n}`;
  }
  return f.newline ? `${text}\n` : text;
}

/** Пустая доска — так её пишет и ядро (core/src/services/chat.ts, newCanvasFile). */
export const EMPTY_CANVAS = '{\n\t"nodes":[],\n\t"edges":[]\n}\n';

// ——— Операции ———

const clone = <T>(v: T): T => structuredClone(v);

/** Порядок ключей новой ноды — как в спецификации: так новые ноды выглядят в файле привычно для Obsidian. */
export function orderNode(n: CanvasNode): CanvasNode {
  const first = [
    'id',
    'type',
    'text',
    'file',
    'subpath',
    'url',
    'label',
    'background',
    'backgroundStyle',
    'x',
    'y',
    'width',
    'height',
    'color',
  ];
  const out: Record<string, unknown> = {};
  for (const k of first) if (n[k] !== undefined) out[k] = n[k];
  for (const [k, v] of Object.entries(n)) if (!(k in out) && k !== 'pf' && v !== undefined) out[k] = v;
  if (n.pf !== undefined) out.pf = n.pf;
  return out as CanvasNode;
}
export function orderEdge(e: CanvasEdge): CanvasEdge {
  const first = ['id', 'fromNode', 'fromSide', 'fromEnd', 'toNode', 'toSide', 'toEnd', 'color', 'label'];
  const out: Record<string, unknown> = {};
  for (const k of first) if (e[k] !== undefined) out[k] = e[k];
  for (const [k, v] of Object.entries(e)) if (!(k in out) && k !== 'pf' && v !== undefined) out[k] = v;
  if (e.pf !== undefined) out.pf = e.pf;
  return out as CanvasEdge;
}

/** Поля, которые операция set не меняет: id — ключ, type — вид ноды (сменить вид — удалить и добавить). */
const FIXED = new Set(['id', 'type']);

/** Поменять поля объекта на месте (порядок ключей сохраняется); вернуть прежние значения (null — поля не было). */
function patch(target: Record<string, unknown>, props: Record<string, unknown>): Record<string, unknown> {
  const prev: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (FIXED.has(k)) throw new CanvasOpError(`Поле ${k} не меняется`);
    prev[k] = k in target ? clone(target[k]) : null;
    if (v === null || v === undefined) delete target[k];
    else target[k] = clone(v);
  }
  return prev;
}

function applyOne(doc: CanvasDoc, o: CanvasOp): CanvasOp[] {
  switch (o.op) {
    case 'add': {
      if (!isNode(o.node)) throw new CanvasOpError('Нода без id или типа');
      if (doc.nodes.some((n) => n.id === o.node.id)) throw new CanvasOpError(`Нода ${o.node.id} уже есть`);
      const at = o.index === undefined ? doc.nodes.length : Math.max(0, Math.min(o.index, doc.nodes.length));
      doc.nodes.splice(at, 0, clone(o.node));
      return [{ op: 'remove', id: o.node.id }];
    }
    case 'set': {
      const n = doc.nodes.find((x) => x.id === o.id);
      if (!n) throw new CanvasOpError(`Ноды ${o.id} нет`);
      return [{ op: 'set', id: o.id, props: patch(n, o.props) }];
    }
    case 'remove': {
      const at = doc.nodes.findIndex((x) => x.id === o.id);
      if (at < 0) throw new CanvasOpError(`Ноды ${o.id} нет`);
      const [node] = doc.nodes.splice(at, 1);
      // Связи ноды уходят вместе с ней; отмена вернёт их на прежние места (по возрастанию индекса).
      const gone: CanvasOp[] = [];
      for (let i = doc.edges.length - 1; i >= 0; i--) {
        const e = doc.edges[i];
        if (e.fromNode === o.id || e.toNode === o.id) {
          doc.edges.splice(i, 1);
          gone.unshift({ op: 'link', edge: e, index: i });
        }
      }
      // Отмена: сначала нода, потом её связи — по возрастанию индекса, каждая на своё место.
      return [{ op: 'add', node, index: at }, ...gone];
    }
    case 'link': {
      const e = o.edge;
      if (!isEdge(e)) throw new CanvasOpError('Связь без id или концов');
      if (doc.edges.some((x) => x.id === e.id)) throw new CanvasOpError(`Связь ${e.id} уже есть`);
      for (const id of [e.fromNode, e.toNode]) if (!doc.nodes.some((n) => n.id === id)) throw new CanvasOpError(`Ноды ${id} нет`);
      const at = o.index === undefined ? doc.edges.length : Math.max(0, Math.min(o.index, doc.edges.length));
      doc.edges.splice(at, 0, clone(e));
      return [{ op: 'unlink', id: e.id }];
    }
    case 'unlink': {
      const at = doc.edges.findIndex((x) => x.id === o.id);
      if (at < 0) throw new CanvasOpError(`Связи ${o.id} нет`);
      const [edge] = doc.edges.splice(at, 1);
      return [{ op: 'link', edge, index: at }];
    }
    case 'edge': {
      const e = doc.edges.find((x) => x.id === o.id);
      if (!e) throw new CanvasOpError(`Связи ${o.id} нет`);
      for (const k of ['fromNode', 'toNode'])
        if (typeof o.props[k] === 'string' && !doc.nodes.some((n) => n.id === o.props[k]))
          throw new CanvasOpError(`Ноды ${String(o.props[k])} нет`);
      return [{ op: 'edge', id: o.id, props: patch(e, o.props) }];
    }
    default:
      throw new CanvasOpError(`Неизвестная операция ${(o as { op?: string }).op}`);
  }
}

/**
 * Применить пачку целиком или никак. inverse — обратные операции в порядке применения: applyOps(doc, inverse)
 * возвращает доску к виду до пачки.
 */
export function applyOps(doc: CanvasDoc, ops: CanvasOp[]): { applied: CanvasOp[]; inverse: CanvasOp[] } {
  const undo: CanvasOp[][] = [];
  try {
    for (const o of ops) undo.push(applyOne(doc, o));
  } catch (e) {
    for (const inv of undo.reverse()) for (const o of inv) applyOne(doc, o);
    throw e instanceof CanvasOpError ? e : new CanvasOpError(e instanceof Error ? e.message : String(e));
  }
  return { applied: clone(ops), inverse: undo.reverse().flat() };
}

/** Ноды и связи, которых коснулась пачка: для подсветки правок. */
export function touchedIds(ops: CanvasOp[]): string[] {
  const ids = new Set<string>();
  for (const o of ops) {
    if (o.op === 'add') ids.add(o.node.id);
    else if (o.op === 'link') ids.add(o.edge.id);
    else ids.add(o.id);
  }
  return [...ids];
}

// ——— Виды нод ———

export type NodeKind =
  'document' | 'note' | 'card' | 'questions' | 'mindmap' | 'image' | 'video' | 'prototype' | 'file' | 'link' | 'group' | 'canvas';

const IMAGE = /\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i;
const VIDEO = /\.(mp4|mov|webm|m4v|ogv)$/i;

/** Карточка (таблица, график, числа) — заметка с данными в pf.card; text — её markdown-копия. */
export function isCard(n: CanvasNode): boolean {
  return n.type === 'text' && Boolean(n.pf && typeof n.pf.card === 'object' && n.pf.card);
}

/**
 * Вопросы — заметка с pf.questions: список «вопрос — ответ» в одной ноде; text — его markdown-копия (её видят
 * Obsidian, сводка доски и отпечатки сборки). state: open — ждёт ответа; proposed — агент предложил ответ, человек
 * ещё не принял; answered — ответ принят. Списков на доске может быть несколько (по одному на ТЗ или тему):
 * у каждого своё название — pf.title.
 */
export type QaState = 'open' | 'proposed' | 'answered';
export interface QaItem {
  id: string;
  q: string;
  a?: string;
  state: QaState;
}
const QA_STATES: QaState[] = ['open', 'proposed', 'answered'];

/** Вопросы ноды; не вопросы — null. Битые пункты пропускаем. */
export function qaItems(n: CanvasNode | undefined): QaItem[] | null {
  const v = n?.type === 'text' ? n.pf?.questions : null;
  if (!Array.isArray(v)) return null;
  return v
    .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
    .map((x) => ({
      id: String(x.id ?? ''),
      q: String(x.q ?? ''),
      ...(typeof x.a === 'string' && x.a.trim() ? { a: x.a } : {}),
      state: QA_STATES.includes(x.state as QaState) ? (x.state as QaState) : 'open',
    }))
    .filter((x) => x.id);
}

/** Сколько вопросов ждут человека: без ответа или с непринятым ответом агента. */
export const qaPending = (items: QaItem[]): number => items.filter((x) => x.state !== 'answered').length;

/** Новый id пункта: q1, q2, … — коротко, чтобы агент на него ссылался. */
export function qaNewId(items: QaItem[]): string {
  const max = items.reduce((m, x) => Math.max(m, Number(/^q(\d+)$/.exec(x.id)?.[1] ?? 0)), 0);
  return `q${max + 1}`;
}

/** Название списка: pf.title или «Вопросы». */
export function qaTitle(n: CanvasNode | undefined): string {
  const t = n?.pf?.title;
  return typeof t === 'string' && t.trim() ? t.trim() : 'Вопросы';
}

/** Markdown-копия списка. */
export function qaMarkdown(items: QaItem[], title = 'Вопросы'): string {
  const lines = [`**${title.trim() || 'Вопросы'}**`, ''];
  items.forEach((x, i) => {
    lines.push(`${i + 1}. ${x.q.trim() || '…'}`);
    if (x.state === 'answered') lines.push(`   — ответ: ${(x.a ?? '').trim()}`);
    else if (x.state === 'proposed') lines.push(`   — предложен ответ (не принят): ${(x.a ?? '').trim()}`);
    else lines.push('   — открыт');
  });
  return lines.join('\n');
}

/** Правка ноды вопросов: список (и название, если дано) и его копия в text — одной операцией. */
export function qaProps(n: CanvasNode, items: QaItem[], title?: string): Record<string, unknown> {
  const t = title === undefined ? qaTitle(n) : title.trim() || 'Вопросы';
  const pf: Record<string, unknown> = { ...n.pf, questions: items };
  if (t === 'Вопросы') delete pf.title;
  else pf.title = t;
  return { pf, text: qaMarkdown(items, t) };
}

/**
 * Карта (mind map) — заметка с pf.mindmap: дерево идей вокруг темы в одной ноде. text — его markdown-копия
 * («# Тема» и вложенный список): её читают Obsidian, сводка доски и отпечатки сборки. Ветки — не стрелки доски:
 * стрелки значат «материал для», а карта целиком может быть материалом для документа.
 */
export interface MapItem {
  id: string;
  t: string;
  c?: MapItem[];
  /** Ветка свёрнута (дети скрыты на доске, в копии и сводке — есть). */
  fold?: boolean;
}

function mapClean(v: unknown, depth = 0): MapItem | null {
  if (!v || typeof v !== 'object' || depth > 32) return null;
  const o = v as Record<string, unknown>;
  const id = String(o.id ?? '');
  if (!id) return null;
  const c = Array.isArray(o.c) ? o.c.map((x) => mapClean(x, depth + 1)).filter((x): x is MapItem => Boolean(x)) : [];
  return { id, t: String(o.t ?? ''), ...(c.length ? { c } : {}), ...(o.fold === true && c.length ? { fold: true } : {}) };
}

/** Корень карты ноды; не карта — null. */
export function mapRoot(n: CanvasNode | undefined): MapItem | null {
  return n?.type === 'text' ? mapClean(n.pf?.mindmap) : null;
}

/** Все пункты карты по порядку (обход в глубину). */
export function mapWalk(root: MapItem): MapItem[] {
  return [root, ...(root.c ?? []).flatMap(mapWalk)];
}

/** Новый id пункта: m1, m2, … */
export function mapNewId(root: MapItem): string {
  const max = mapWalk(root).reduce((m, x) => Math.max(m, Number(/^m(\d+)$/.exec(x.id)?.[1] ?? 0)), 0);
  return `m${max + 1}`;
}

/** Markdown-копия: «# Тема», под ней ветки вложенным списком. */
export function mapMarkdown(root: MapItem): string {
  const lines = [`# ${root.t.trim() || 'Карта'}`, ''];
  const walk = (items: MapItem[] | undefined, depth: number) => {
    for (const x of items ?? []) {
      lines.push(`${'  '.repeat(depth)}- ${x.t.trim() || '…'}`);
      walk(x.c, depth + 1);
    }
  };
  walk(root.c, 0);
  return lines.join('\n').trimEnd();
}

/**
 * Карта из markdown-конспекта (так её пишет агент): «# Тема» — корень, вложенный список — ветки.
 * Без заголовка: один пункт верхнего уровня — он и корень, иначе корень — «Карта».
 */
export function mapFromOutline(text: string): MapItem {
  let n = 0;
  const id = () => `m${++n}`;
  let title: string | null = null;
  const top: MapItem[] = [];
  const stack: { indent: number; item: MapItem }[] = [];
  for (const raw of text.replace(/\t/g, '  ').split('\n')) {
    if (!raw.trim()) continue;
    const m = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/.exec(raw);
    // Первая строка не пунктом списка («# Тема» или просто «Тема») — корень.
    if (!m && title === null && !top.length) {
      title = raw
        .trim()
        .replace(/^#{1,6}\s+/, '')
        .trim();
      continue;
    }
    const indent = m ? m[1].length : (stack[stack.length - 1]?.indent ?? -2) + 2;
    const t = (m ? m[2] : raw.trim()).trim();
    if (!t) continue;
    const item: MapItem = { id: '', t };
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack[stack.length - 1]?.item;
    if (parent) (parent.c ??= []).push(item);
    else top.push(item);
    stack.push({ indent, item });
  }
  const root: MapItem =
    title !== null
      ? { id: '', t: title, ...(top.length ? { c: top } : {}) }
      : top.length === 1
        ? top[0]
        : { id: '', t: 'Карта', ...(top.length ? { c: top } : {}) };
  // id — по порядку обхода: m1 — корень.
  for (const x of mapWalk(root)) x.id = id();
  return root;
}

/** Правка карты: дерево и его копия в text — одной операцией. */
export function mapProps(n: CanvasNode, root: MapItem): Record<string, unknown> {
  return { pf: { ...n.pf, mindmap: root }, text: mapMarkdown(root) };
}

/** Где пункт: родитель и место среди детей; корень — parent null. */
export function mapFind(root: MapItem, id: string): { item: MapItem; parent: MapItem | null; index: number } | null {
  if (root.id === id) return { item: root, parent: null, index: 0 };
  const walk = (p: MapItem): ReturnType<typeof mapFind> => {
    for (const [i, x] of (p.c ?? []).entries()) {
      if (x.id === id) return { item: x, parent: p, index: i };
      const r = walk(x);
      if (r) return r;
    }
    return null;
  };
  return walk(root);
}

/** Новая карта с правкой f над копией дерева (исходное не трогаем). */
export function mapEdit(root: MapItem, f: (copy: MapItem) => void): MapItem {
  const copy = structuredClone(root);
  f(copy);
  return copy;
}

/** Вид файла по расширению: .md — документ, картинки, видео, остальное — файл. */
export function kindOfPath(p: string): Exclude<NodeKind, 'note' | 'link' | 'group'> {
  if (/\.(md|markdown)$/i.test(p)) return 'document';
  if (/\.canvas$/i.test(p)) return 'canvas';
  if (/\.html?$/i.test(p)) return 'prototype';
  if (IMAGE.test(p)) return 'image';
  if (VIDEO.test(p)) return 'video';
  return 'file';
}

export function nodeKind(n: CanvasNode): NodeKind {
  if (n.type === 'text') return isCard(n) ? 'card' : qaItems(n) ? 'questions' : mapRoot(n) ? 'mindmap' : 'note';
  if (n.type === 'link') return 'link';
  if (n.type === 'group') return 'group';
  if (n.type === 'file') return kindOfPath(String(n.file ?? ''));
  return 'file';
}

/** Размер новой ноды по виду. */
export const NODE_SIZE: Record<NodeKind, { w: number; h: number }> = {
  document: { w: 400, h: 400 },
  note: { w: 260, h: 140 },
  card: { w: 520, h: 360 },
  questions: { w: 440, h: 360 },
  mindmap: { w: 640, h: 420 },
  image: { w: 360, h: 260 },
  video: { w: 480, h: 300 },
  prototype: { w: 640, h: 440 },
  file: { w: 300, h: 90 },
  canvas: { w: 300, h: 90 },
  link: { w: 380, h: 120 },
  group: { w: 600, h: 400 },
};

/** id в стиле Obsidian: 16 шестнадцатеричных знаков. */
export function newId(taken?: (id: string) => boolean): string {
  for (;;) {
    let id = '';
    for (let i = 0; i < 16; i++) id += Math.floor(Math.random() * 16).toString(16);
    if (!taken?.(id)) return id;
  }
}

// ——— Геометрия ———

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const rectOf = (n: CanvasNode): Rect => ({ x: n.x, y: n.y, w: n.width, h: n.height });

export function boundsOf(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const inside = (a: Rect, b: Rect) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
export const intersects = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Ноды внутри рамки (целиком в её прямоугольнике): двигаются вместе с ней. Рамки внутри — тоже. */
export function nodesInGroup(doc: CanvasDoc, group: CanvasNode): CanvasNode[] {
  const g = rectOf(group);
  return doc.nodes.filter((n) => n.id !== group.id && inside(rectOf(n), g));
}

/** Точка на стороне ноды, к которой крепится связь. */
export function sidePoint(r: Rect, side: CanvasSide): { x: number; y: number } {
  if (side === 'top') return { x: r.x + r.w / 2, y: r.y };
  if (side === 'bottom') return { x: r.x + r.w / 2, y: r.y + r.h };
  if (side === 'left') return { x: r.x, y: r.y + r.h / 2 };
  return { x: r.x + r.w, y: r.y + r.h / 2 };
}

/** Стороны связи, если в файле их нет: ближайшие друг к другу стороны двух нод. */
export function autoSides(a: Rect, b: Rect): { from: CanvasSide; to: CanvasSide } {
  const dx = b.x + b.w / 2 - (a.x + a.w / 2);
  const dy = b.y + b.h / 2 - (a.y + a.h / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? { from: 'right', to: 'left' } : { from: 'left', to: 'right' };
  return dy >= 0 ? { from: 'bottom', to: 'top' } : { from: 'top', to: 'bottom' };
}

/** Свободное место для ноды w×h около точки: сдвигаемся вправо и вниз, пока не перестанем наезжать на соседей. */
export function freeSpot(doc: CanvasDoc, at: { x: number; y: number }, w: number, h: number, gap = 40): { x: number; y: number } {
  const solid = doc.nodes.filter((n) => n.type !== 'group').map(rectOf);
  let r = { x: Math.round(at.x), y: Math.round(at.y), w, h };
  for (let i = 0; i < 200; i++) {
    const hit = solid.find((s) => intersects({ x: r.x - gap / 2, y: r.y - gap / 2, w: r.w + gap, h: r.h + gap }, s));
    if (!hit) return { x: r.x, y: r.y };
    r = i % 2 ? { ...r, y: hit.y + hit.h + gap } : { ...r, x: hit.x + hit.w + gap };
  }
  return { x: r.x, y: r.y };
}

// ——— Пути ———

const norm = (p: string) => p.replace(/\\/g, '/');

/** Путь to относительно папки from (оба абсолютные), через «/». */
export function relPath(fromDir: string, to: string): string {
  const a = norm(fromDir).replace(/\/+$/, '').split('/').filter(Boolean);
  const b = norm(to).split('/').filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/') || '.';
}

/** Короткая подпись ноды: имя файла, адрес, начало заметки или заголовок рамки. */
export function nodeTitle(n: CanvasNode): string {
  if (n.type === 'file') return String(n.file).split('/').pop() ?? String(n.file);
  if (n.type === 'link') return String(n.url);
  if (n.type === 'group') return String(n.label ?? 'Рамка');
  if (qaItems(n)) return qaTitle(n);
  const map = mapRoot(n);
  if (map) return map.t.trim() || 'Карта';
  const line = String(n.text ?? '')
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find(Boolean);
  return line ?? 'Заметка';
}
