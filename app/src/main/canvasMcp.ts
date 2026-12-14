// MCP доски для агента сессии «Доска»: смотреть доску сводкой, класть заметки, документы, ссылки и рамки, связывать,
// двигать и убирать. Правки идут через хозяина доски (canvas.ts) — как правки человека: окно их видит и подсвечивает,
// файл сохраняется сам, а весь ход агента отменяется в окне одним ⌘Z.
//
// Адрес: http://127.0.0.1:<порт>/canvas/<сессия>/<ход>/<доска>/<корень проекта|_>/<подпись> — тот же сервер,
// что у дизайна (design.ts), путь подписан тем же ключом; строит его ядро (core/src/designbridge.ts).

import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { canvasSummary, parseBoardCard, sourcesNow, staleNodes, surfaceMarkdown, type ChatUiSurface } from '@purpleflow/core';
import {
  NODE_SIZE,
  autoSides,
  boundsOf,
  freeSpot,
  isCard,
  qaItems,
  qaMarkdown,
  qaNewId,
  qaProps,
  mapFromOutline,
  mapProps,
  mapRoot,
  mapWalk,
  type QaItem,
  kindOfPath,
  newId,
  orderEdge,
  orderNode,
  rectOf,
  type CanvasDoc,
  type CanvasEdge,
  type CanvasNode,
  type CanvasOp,
  type Rect,
} from '../shared/canvas';
import { addMcpRoute, mcpSigned } from './design';
import { applyBatch, importFiles, liveDoc, resolveRef } from './canvas';
import { briefHelp, briefTool } from './mcpBrief';
import { recordAgentTool } from './usage-events';
import { KIT_DIR, ensureKit, kitGuide } from './proto';

type Json = Record<string, unknown>;
interface Ctx {
  session: string;
  turn: string;
  file: string;
  root?: string;
  /** Адрес с ?brief (agy): главные инструменты объявлены коротко, справка — вызовом без аргументов. */
  brief?: boolean;
}

const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const numOr = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : d);

const colorProp = {
  type: 'string',
  description: 'Цвет: "1" красный, "2" оранжевый, "3" жёлтый, "4" зелёный, "5" голубой, "6" фиолетовый или "#rrggbb"',
};
const geomProps = {
  x: { type: 'number' },
  y: { type: 'number' },
  width: { type: 'number' },
  height: { type: 'number' },
};

export const CANVAS_TOOLS: { name: string; description: string; inputSchema: Json }[] = [
  {
    name: 'canvas_overview',
    description:
      'Доска сейчас: рамки (что в них), ноды (id, вид, подпись, место и размер), связи «A → B: A — материал для B». Сводка уже есть в сообщении хода — зови, если доску меняли с тех пор.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'canvas_get',
    description: 'Ноды целиком: все поля (полный текст заметки), путь файла на диске, входящие и исходящие связи.',
    inputSchema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' } } },
      required: ['ids'],
    },
  },
  {
    name: 'canvas_add',
    description: `Положить ноды и связи — одним вызовом (вся пачка — одна правка; ошибка откатывает всё).
Ноды: type "note" (text — markdown), "card" — карточка: card — как у ui_show ({title?, blocks}: text, stats, table, chart, files, image по url; без кнопок и форм) — таблица, график, числа на доске, "questions" — список вопросов к человеку (questions: [{q, a?}] — a: твой предложенный ответ; label — название списка: к какому ТЗ или теме он; по списку на тему — новые вопросы той же темы добавляй в её список через canvas_questions), "mindmap" — карта: дерево идей вокруг темы (outline — markdown: «# Тема», под ней вложенный список веток) — разложить тему, объём, варианты; "task" — задача: поручение агенту в text, входы — стрелки в неё, результат — стрелка из неё, "file" (file — путь: абсолютный, от проекта или от папки доски; файл должен быть — документ сначала создай Write, потом клади), "link" (url), "group" — рамка (label; around: [id] — обвести эти ноды).
Место: x/y — точно; иначе near (id или ref соседа) и place: right|below|left|above — рядом, без наложений; иначе — справа от всей доски. Размер по умолчанию — по виду.
ref — своё имя новой ноды: на него ссылаются near, around и связи в этом же вызове.
Связи: from → to (id или ref), label — подпись. Стрелка значит «from — материал для to».`,
    inputSchema: {
      type: 'object',
      properties: {
        nodes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              ref: { type: 'string' },
              type: { type: 'string', enum: ['note', 'card', 'questions', 'mindmap', 'task', 'file', 'link', 'group'] },
              outline: { type: 'string', description: 'Для type "mindmap": «# Тема» и вложенный список «- ветка»' },
              questions: {
                type: 'array',
                description: 'Для type "questions"',
                items: { type: 'object', properties: { q: { type: 'string' }, a: { type: 'string' } }, required: ['q'] },
              },
              text: { type: 'string' },
              card: { type: 'object', description: 'Для type "card": {title?, blocks} — схема ui_show' },
              file: { type: 'string' },
              url: { type: 'string' },
              label: { type: 'string' },
              around: { type: 'array', items: { type: 'string' } },
              near: { type: 'string' },
              place: { type: 'string', enum: ['right', 'below', 'left', 'above'] },
              color: colorProp,
              ...geomProps,
            },
            required: ['type'],
          },
        },
        edges: {
          type: 'array',
          items: {
            type: 'object',
            properties: { from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' }, color: colorProp },
            required: ['from', 'to'],
          },
        },
      },
    },
  },
  {
    name: 'canvas_update',
    description:
      'Поменять ноды (текст заметки, card карточки — целиком, outline карты — целиком, подпись рамки, цвет, место, размер; null — убрать поле, например цвет) и связи (label, color). Одна правка на вызов.',
    inputSchema: {
      type: 'object',
      properties: {
        nodes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              text: { type: 'string' },
              card: { type: 'object', description: 'Новая карточка целиком: {title?, blocks}' },
              outline: { type: 'string', description: 'Карта целиком: «# Тема» и вложенный список' },
              label: { type: 'string' },
              url: { type: 'string' },
              color: colorProp,
              ...geomProps,
            },
            required: ['id'],
          },
        },
        edges: {
          type: 'array',
          items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, color: colorProp }, required: ['id'] },
        },
      },
    },
  },
  {
    name: 'canvas_questions',
    description: `Список «Вопросы» (нода type "questions"): вопросы к человеку и ответы. Пункты — id q1, q2… (видны в сводке).
Списков может быть несколько — по одному на ТЗ или тему; title — переименовать список.
add — новые вопросы ({q}; a — если сразу предлагаешь ответ). answer — ответ на вопрос: ложится предложенным, человек принимает кнопкой; accepted: true — только если человек сам дал этот ответ (в чате). edit — переформулировать вопрос. reopen — снова открыть (ответ уберётся). remove — убрать.`,
    inputSchema: {
      type: 'object',
      properties: {
        node: { type: 'string', description: 'id ноды «Вопросы»' },
        title: { type: 'string', description: 'Новое название списка: к какому ТЗ или теме он' },
        add: { type: 'array', items: { type: 'object', properties: { q: { type: 'string' }, a: { type: 'string' } }, required: ['q'] } },
        answer: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, a: { type: 'string' }, accepted: { type: 'boolean' } },
            required: ['id', 'a'],
          },
        },
        edit: {
          type: 'array',
          items: { type: 'object', properties: { id: { type: 'string' }, q: { type: 'string' } }, required: ['id', 'q'] },
        },
        reopen: { type: 'array', items: { type: 'string' } },
        remove: { type: 'array', items: { type: 'string' } },
      },
      required: ['node'],
    },
  },
  {
    name: 'canvas_mark_built',
    description:
      'Отметить ноды собранными: запомнить отпечатки их материалов (что ведёт в них стрелками; у результата задачи — задача и её входы). Зови после того, как собрал или обновил документ, заметку или результат задачи: тогда доска покажет «устарел», когда материал поменяется.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' } },
        from: { type: 'array', items: { type: 'string' }, description: 'Материалы явно, если не те, что по стрелкам' },
      },
      required: ['ids'],
    },
  },
  {
    name: 'canvas_proto_kit',
    description:
      'Набор для HTML-прототипов (pf-kit): кладёт _kit/ (kit.css, kit.js, theme.css) рядом с доской или в dir и отдаёт шпаргалку — каркасы, компоненты, экраны и переходы атрибутами. Зови перед первым прототипом в разговоре.',
    inputSchema: {
      type: 'object',
      properties: { dir: { type: 'string', description: 'Папка прототипов, если не папка доски (от доски, от проекта или абсолютная)' } },
    },
  },
  {
    name: 'canvas_remove',
    description: 'Убрать ноды (с их связями) и связи с доски. Файлы на диске не трогает. Рамка уходит одна, ноды в ней остаются.',
    inputSchema: {
      type: 'object',
      properties: { nodes: { type: 'array', items: { type: 'string' } }, edges: { type: 'array', items: { type: 'string' } } },
    },
  },
];

const PLACE_GAP = 60;

/** Ноды доски — по id, с путями файлов на диске. */
function describe(ctx: Ctx, doc: CanvasDoc, ids: string[]): string {
  const out: string[] = [];
  for (const id of ids) {
    const n = doc.nodes.find((x) => x.id === id);
    if (!n) {
      out.push(`[${id}] — нет такой ноды`);
      continue;
    }
    const abs = n.type === 'file' ? resolveRef(ctx.file, String(n.file), ctx.root) : null;
    const inn = doc.edges.filter((e) => e.toNode === id).map((e) => `${e.fromNode}${e.label ? ` «${e.label}»` : ''} [${e.id}]`);
    const outE = doc.edges.filter((e) => e.fromNode === id).map((e) => `${e.toNode}${e.label ? ` «${e.label}»` : ''} [${e.id}]`);
    out.push(
      [
        `[${id}] ${JSON.stringify(n)}`,
        ...(n.type === 'file' ? [`  файл на диске: ${abs ?? 'не найден'}`] : []),
        ...(inn.length ? [`  материал от: ${inn.join(', ')}`] : []),
        ...(outE.length ? [`  материал для: ${outE.join(', ')}`] : []),
      ].join('\n'),
    );
  }
  return out.join('\n\n');
}

/** Карточка от агента: данные для pf.card и markdown-копия для text. */
function boardCard(input: unknown): { surface: ChatUiSurface; text: string } {
  const r = parseBoardCard(input);
  if ('error' in r) throw new Error(`Карточка: ${r.error}`);
  return { surface: r.surface, text: surfaceMarkdown(r.surface) };
}

/** Путь файла от агента → путь для ноды (как при перетаскивании: в папке доски или проекта — на месте, снаружи — копия). */
function fileRef(ctx: Ctx, p: string): string {
  const dir = path.dirname(ctx.file);
  const tries = path.isAbsolute(p) ? [p] : [path.resolve(dir, p), ...(ctx.root ? [path.resolve(ctx.root, p)] : [])];
  const abs = tries.find((x) => fs.existsSync(x));
  if (!abs) throw new Error(`Нет файла ${p}: сначала создай его (Write), потом клади на доску`);
  if (fs.statSync(abs).isDirectory()) throw new Error(`${p} — папка: клади её файлы по одному`);
  const [item] = importFiles(ctx.file, [abs], ctx.root);
  if (!item) throw new Error(`Не получилось положить ${p}`);
  return item.file;
}

function add(ctx: Ctx, args: Json): string {
  const doc = liveDoc(ctx.file);
  const nodesIn = (Array.isArray(args.nodes) ? args.nodes : []) as Json[];
  const edgesIn = (Array.isArray(args.edges) ? args.edges : []) as Json[];
  if (!nodesIn.length && !edgesIn.length) throw new Error('Пусто: нужны nodes или edges');
  if (nodesIn.length > 100) throw new Error('За раз — до 100 нод');
  const work: CanvasDoc = { nodes: [...doc.nodes], edges: [...doc.edges] };
  const ids = new Set(doc.nodes.map((n) => n.id));
  const refs = new Map<string, string>();
  const idOf = (v: unknown): string => {
    const s = str(v);
    const id = refs.get(s) ?? s;
    if (!work.nodes.some((n) => n.id === id)) throw new Error(`Нет ноды ${s}`);
    return id;
  };
  const fresh = () => {
    const id = newId((x) => ids.has(x));
    ids.add(id);
    return id;
  };
  const ops: CanvasOp[] = [];
  const made: string[] = [];
  for (const n of nodesIn) {
    const type = str(n.type);
    const id = fresh();
    let node: CanvasNode;
    let size: { w: number; h: number };
    if (type === 'note' || type === 'task') {
      size = NODE_SIZE.note;
      node = { id, type: 'text', text: str(n.text), x: 0, y: 0, width: 0, height: 0, ...(type === 'task' ? { pf: { task: true } } : {}) };
    } else if (type === 'card') {
      const c = boardCard(n.card);
      size = NODE_SIZE.card;
      node = { id, type: 'text', text: c.text, x: 0, y: 0, width: 0, height: 0, pf: { card: c.surface } };
    } else if (type === 'mindmap') {
      const root = mapFromOutline(str(n.outline) || str(n.text));
      if (!root.t.trim() && !root.c?.length) throw new Error('Карта пуста: outline — «# Тема» и вложенный список');
      const ws = mapWalk(root).length;
      size = { w: NODE_SIZE.mindmap.w, h: Math.max(NODE_SIZE.mindmap.h, Math.min(1200, 80 + ws * 52)) };
      node = { id, type: 'text', text: '', x: 0, y: 0, width: 0, height: 0 };
      Object.assign(node, mapProps(node, root));
    } else if (type === 'questions') {
      const items: QaItem[] = [];
      for (const x of (Array.isArray(n.questions) ? n.questions : []) as Json[]) {
        if (!str(x?.q).trim()) throw new Error('Вопрос без текста (q)');
        items.push({
          id: qaNewId(items),
          q: str(x.q).trim(),
          ...(str(x.a).trim() ? { a: str(x.a).trim(), state: 'proposed' as const } : { state: 'open' as const }),
        });
      }
      if (!items.length) throw new Error('Список вопросов пуст: questions: [{q}]');
      size = NODE_SIZE.questions;
      const title = str(n.label).trim();
      node = {
        id,
        type: 'text',
        text: qaMarkdown(items, title || undefined),
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        pf: { questions: items, ...(title && title !== 'Вопросы' ? { title } : {}) },
      };
    } else if (type === 'file') {
      const f = fileRef(ctx, str(n.file));
      size = NODE_SIZE[kindOfPath(f)];
      node = { id, type: 'file', file: f, x: 0, y: 0, width: 0, height: 0 };
    } else if (type === 'link') {
      if (!/^https?:\/\//i.test(str(n.url))) throw new Error(`Ссылка — адрес http(s): ${str(n.url)}`);
      size = NODE_SIZE.link;
      node = { id, type: 'link', url: str(n.url), x: 0, y: 0, width: 0, height: 0 };
    } else if (type === 'group') {
      size = NODE_SIZE.group;
      node = { id, type: 'group', ...(str(n.label) ? { label: str(n.label) } : {}), x: 0, y: 0, width: 0, height: 0 };
    } else throw new Error(`Неизвестный type: ${type} (note, card, questions, mindmap, task, file, link, group)`);
    let at: { x: number; y: number };
    let w = numOr(n.width, size.w);
    let h = numOr(n.height, size.h);
    const around = Array.isArray(n.around) ? n.around.map(idOf) : [];
    if (type === 'group' && around.length) {
      // Рамка вокруг нод: их общие границы с полями (сверху — место под заголовок).
      const b = boundsOf(work.nodes.filter((x) => around.includes(x.id)).map(rectOf))!;
      at = { x: b.x - 40, y: b.y - 60 };
      w = b.w + 80;
      h = b.h + 100;
    } else if (typeof n.x === 'number' && typeof n.y === 'number') {
      at = { x: Math.round(n.x), y: Math.round(n.y) };
    } else {
      let want: { x: number; y: number };
      if (n.near) {
        const r: Rect = rectOf(work.nodes.find((x) => x.id === idOf(n.near))!);
        const place = str(n.place) || 'right';
        want =
          place === 'below'
            ? { x: r.x, y: r.y + r.h + PLACE_GAP }
            : place === 'left'
              ? { x: r.x - w - PLACE_GAP, y: r.y }
              : place === 'above'
                ? { x: r.x, y: r.y - h - PLACE_GAP }
                : { x: r.x + r.w + PLACE_GAP, y: r.y };
      } else {
        const b = boundsOf(work.nodes.map(rectOf));
        want = b ? { x: b.x + b.w + 120, y: b.y } : { x: 0, y: 0 };
      }
      // Рамка ничему не мешает лечь под неё; остальное — без наложений.
      at = type === 'group' ? want : freeSpot(work, want, w, h);
    }
    node = orderNode({ ...node, x: at.x, y: at.y, width: w, height: h, ...(str(n.color) ? { color: str(n.color) } : {}) } as CanvasNode);
    // Рамка — под нодами: в начало списка (так её рисуют под остальными и в Obsidian).
    if (type === 'group') {
      work.nodes.unshift(node);
      ops.push({ op: 'add', node, index: 0 });
    } else {
      work.nodes.push(node);
      ops.push({ op: 'add', node });
    }
    if (str(n.ref)) refs.set(str(n.ref), id);
    made.push(
      `${str(n.ref) ? `${str(n.ref)} → ` : ''}[${id}] ${type === 'task' ? 'задача' : type === 'card' ? 'карточка' : type === 'questions' ? 'вопросы' : type === 'mindmap' ? 'карта' : type === 'note' ? 'заметка' : type === 'group' ? 'рамка' : type === 'link' ? 'ссылка' : str(node.file)} (${at.x},${at.y} ${w}×${h})`,
    );
  }
  const eIds = new Set(doc.edges.map((e) => e.id));
  for (const e of edgesIn) {
    const from = idOf(e.from);
    const to = idOf(e.to);
    if (from === to) throw new Error('Связь ноды с самой собой');
    const a = rectOf(work.nodes.find((x) => x.id === from)!);
    const b = rectOf(work.nodes.find((x) => x.id === to)!);
    const sides = autoSides(a, b);
    const id = newId((x) => eIds.has(x));
    eIds.add(id);
    const edge: CanvasEdge = orderEdge({
      id,
      fromNode: from,
      fromSide: sides.from,
      toNode: to,
      toSide: sides.to,
      ...(str(e.label) ? { label: str(e.label) } : {}),
      ...(str(e.color) ? { color: str(e.color) } : {}),
    });
    work.edges.push(edge);
    ops.push({ op: 'link', edge });
    made.push(`связь [${id}] ${from} → ${to}${str(e.label) ? ` «${str(e.label)}»` : ''}`);
  }
  applyBatch(ctx.file, { session: ctx.session, by: 'agent', ops, turn: ctx.turn });
  return `Готово:\n${made.map((m) => `- ${m}`).join('\n')}`;
}

function update(ctx: Ctx, args: Json): string {
  const doc = liveDoc(ctx.file);
  const ops: CanvasOp[] = [];
  const allowed = ['text', 'label', 'url', 'color', 'x', 'y', 'width', 'height'];
  for (const n of (Array.isArray(args.nodes) ? args.nodes : []) as Json[]) {
    const id = str(n.id);
    if (!doc.nodes.some((x) => x.id === id)) throw new Error(`Нет ноды ${id}`);
    const props: Json = {};
    for (const k of allowed) if (k in n) props[k] = typeof n[k] === 'number' ? Math.round(n[k] as number) : n[k];
    const node = doc.nodes.find((x) => x.id === id)!;
    if ('card' in n) {
      if (!isCard(node)) throw new Error(`[${id}] — не карточка: card меняется только у карточки`);
      const c = boardCard(n.card);
      props.text = c.text;
      props.pf = { ...node.pf, card: c.surface };
    } else if ('text' in n && isCard(node)) throw new Error(`[${id}] — карточка: меняй её через card, text — её копия`);
    if ('outline' in n) {
      if (!mapRoot(node)) throw new Error(`[${id}] — не карта: outline меняется только у карты`);
      Object.assign(props, mapProps(node, mapFromOutline(str(n.outline))));
    } else if ('text' in n && mapRoot(node)) throw new Error(`[${id}] — карта: меняй её через outline (целиком), text — её копия`);
    if ('text' in n && qaItems(node)) throw new Error(`[${id}] — вопросы: меняй их через canvas_questions, text — их копия`);
    if (Object.keys(props).length) ops.push({ op: 'set', id, props });
  }
  for (const e of (Array.isArray(args.edges) ? args.edges : []) as Json[]) {
    const id = str(e.id);
    if (!doc.edges.some((x) => x.id === id)) throw new Error(`Нет связи ${id}`);
    const props: Json = {};
    for (const k of ['label', 'color']) if (k in e) props[k] = e[k];
    if (Object.keys(props).length) ops.push({ op: 'edge', id, props });
  }
  if (!ops.length) throw new Error('Нечего менять');
  applyBatch(ctx.file, { session: ctx.session, by: 'agent', ops, turn: ctx.turn });
  return `Готово: правок — ${ops.length}`;
}

function questions(ctx: Ctx, args: Json): string {
  const doc = liveDoc(ctx.file);
  const node = doc.nodes.find((x) => x.id === str(args.node));
  if (!node) throw new Error(`Нет ноды ${str(args.node)}`);
  let items = qaItems(node);
  if (!items) throw new Error(`[${node.id}] — не список вопросов`);
  const arr = (k: string) => (Array.isArray(args[k]) ? (args[k] as Json[]) : []);
  const find = (qid: string) => {
    const it = items!.find((x) => x.id === qid);
    if (!it) throw new Error(`Нет вопроса ${qid} в [${node.id}]: есть ${items!.map((x) => x.id).join(', ') || '—'}`);
    return it;
  };
  const done: string[] = [];
  for (const x of arr('add')) {
    if (!str(x.q).trim()) throw new Error('Вопрос без текста (q)');
    const it: QaItem = {
      id: qaNewId(items),
      q: str(x.q).trim(),
      ...(str(x.a).trim() ? { a: str(x.a).trim(), state: 'proposed' as const } : { state: 'open' as const }),
    };
    items = [...items, it];
    done.push(`добавлен ${it.id}`);
  }
  for (const x of arr('edit')) {
    const it = find(str(x.id));
    if (!str(x.q).trim()) throw new Error(`Пустой вопрос ${it.id}`);
    items = items.map((y) => (y === it ? { ...y, q: str(x.q).trim() } : y));
    done.push(`поправлен ${it.id}`);
  }
  for (const x of arr('answer')) {
    const it = find(str(x.id));
    if (!str(x.a).trim()) throw new Error(`Пустой ответ на ${it.id}`);
    if (it.state === 'answered' && x.accepted !== true)
      throw new Error(`${it.id} уже решён человеком — не меняй его ответ без его просьбы`);
    const state = x.accepted === true ? ('answered' as const) : ('proposed' as const);
    items = items.map((y) => (y.id === it.id ? { ...y, a: str(x.a).trim(), state } : y));
    done.push(`${it.id} — ${state === 'answered' ? 'ответ принят' : 'ответ предложен'}`);
  }
  for (const qid of arr('reopen').map(str)) {
    find(qid);
    items = items.map((y) => (y.id === qid ? { id: y.id, q: y.q, state: 'open' as const } : y));
    done.push(`${qid} открыт`);
  }
  for (const qid of arr('remove').map(str)) {
    find(qid);
    items = items.filter((y) => y.id !== qid);
    done.push(`${qid} убран`);
  }
  const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
  if (title) done.push(`название — «${title}»`);
  if (!done.length) throw new Error('Нечего менять: title, add, answer, edit, reopen или remove');
  applyBatch(ctx.file, {
    session: ctx.session,
    by: 'agent',
    ops: [{ op: 'set', id: node.id, props: qaProps(node, items, title) }],
    turn: ctx.turn,
  });
  return `Готово: ${done.join('; ')}`;
}

function remove(ctx: Ctx, args: Json): string {
  const doc = liveDoc(ctx.file);
  const nodes = (Array.isArray(args.nodes) ? args.nodes : []).map(str);
  const edges = (Array.isArray(args.edges) ? args.edges : []).map(str);
  for (const id of nodes) if (!doc.nodes.some((x) => x.id === id)) throw new Error(`Нет ноды ${id}`);
  for (const id of edges) if (!doc.edges.some((x) => x.id === id)) throw new Error(`Нет связи ${id}`);
  // Связи удаляемых нод уходят вместе с ними (remove) — отдельно их не убираем.
  const gone = new Set(nodes);
  const ops: CanvasOp[] = [
    ...edges
      .filter((id) => {
        const e = doc.edges.find((x) => x.id === id)!;
        return !gone.has(e.fromNode) && !gone.has(e.toNode);
      })
      .map((id) => ({ op: 'unlink' as const, id })),
    ...nodes.map((id) => ({ op: 'remove' as const, id })),
  ];
  if (!ops.length) throw new Error('Нечего убирать');
  applyBatch(ctx.file, { session: ctx.session, by: 'agent', ops, turn: ctx.turn });
  return `Убрано: нод — ${nodes.length}, связей — ${edges.length}`;
}

function markBuilt(ctx: Ctx, args: Json): string {
  const doc = liveDoc(ctx.file);
  const ids = (Array.isArray(args.ids) ? args.ids : []).map(str);
  const from = Array.isArray(args.from) ? args.from.map(str) : undefined;
  if (!ids.length) throw new Error('Нужны ids');
  for (const f of from ?? []) if (!doc.nodes.some((x) => x.id === f)) throw new Error(`Нет ноды ${f}`);
  const ops: CanvasOp[] = [];
  const out: string[] = [];
  for (const id of ids) {
    const n = doc.nodes.find((x) => x.id === id);
    if (!n) throw new Error(`Нет ноды ${id}`);
    const sources = sourcesNow(doc, id, ctx.file, ctx.root, from);
    if (!Object.keys(sources).length) throw new Error(`У ${id} нет материалов: стрелок в неё нет — сначала свяжи материалы с ней`);
    const pf = n.pf && typeof n.pf === 'object' ? (n.pf as Json) : {};
    ops.push({ op: 'set', id, props: { pf: { ...pf, sources, builtAt: new Date().toISOString() } } });
    out.push(`[${id}] собрана из ${Object.keys(sources).join(', ')}`);
  }
  applyBatch(ctx.file, { session: ctx.session, by: 'agent', ops, turn: ctx.turn });
  return out.join('\n');
}

function protoKit(ctx: Ctx, args: Json): string {
  const boardDir = path.dirname(ctx.file);
  let dir = boardDir;
  if (str(args.dir)) {
    const p = str(args.dir);
    const tries = path.isAbsolute(p) ? [p] : [path.resolve(boardDir, p), ...(ctx.root ? [path.resolve(ctx.root, p)] : [])];
    dir = tries.find((x) => fs.existsSync(x) && fs.statSync(x).isDirectory()) ?? tries[0];
    const inside = [boardDir, ...(ctx.root ? [ctx.root] : [])].some((r) => dir === r || dir.startsWith(r + path.sep));
    if (!inside) throw new Error(`${p}: папка прототипов — внутри проекта или папки доски`);
    fs.mkdirSync(dir, { recursive: true });
  }
  const r = ensureKit(dir);
  return [
    `Набор: ${r.dir}${r.changed.length ? ` (положил: ${r.changed.join(', ')})` : ' (уже на месте)'}.`,
    `Прототипы клади в ${dir} — тогда подключение: href="${KIT_DIR}/kit.css", "${KIT_DIR}/theme.css", src="${KIT_DIR}/kit.js". theme.css — поправки проекта (ширина меню, скругления): правь его, а не kit.css. Прототип — серая схема, без цветов.`,
    '',
    kitGuide(),
  ].join('\n');
}

function call(ctx: Ctx, name: string, args: Json) {
  switch (name) {
    case 'canvas_overview':
      return text(
        `${canvasSummary(liveDoc(ctx.file), { name: path.basename(ctx.file), max: 20000, stale: staleNodes(liveDoc(ctx.file), ctx.file, ctx.root) })}\n\nФайл доски: ${ctx.file}${ctx.root ? `\nКорень проекта: ${ctx.root}` : ''}`,
      );
    case 'canvas_get': {
      const ids = (Array.isArray(args.ids) ? args.ids : []).map(str);
      if (!ids.length) return text('Нужны ids', true);
      return text(describe(ctx, liveDoc(ctx.file), ids));
    }
    case 'canvas_add':
      return text(add(ctx, args));
    case 'canvas_update':
      return text(update(ctx, args));
    case 'canvas_remove':
      return text(remove(ctx, args));
    case 'canvas_proto_kit':
      return text(protoKit(ctx, args));
    case 'canvas_mark_built':
      return text(markBuilt(ctx, args));
    case 'canvas_questions':
      return text(questions(ctx, args));
    default:
      return text(`Нет инструмента ${name}`, true);
  }
}

function ctxOf(url: string): Ctx | null {
  const m = /^\/canvas\/([\w-]+)\/([\w-]+)\/([\w-]+)\/([\w-]+)\/([0-9a-f]{32})\/?(\?brief)?$/.exec(url);
  if (!m) return null;
  const [, s, t, f, r, sig, brief] = m;
  if (!mcpSigned(`canvas/${s}/${t}/${f}/${r}`, sig)) return null;
  const dec = (x: string) => Buffer.from(x, 'base64url').toString();
  return { session: dec(s), turn: dec(t), file: dec(f), ...(r !== '_' ? { root: dec(r) } : {}), brief: Boolean(brief) };
}

/** Маршрут /canvas/… на MCP-сервере приложения (поднимает design.ts). */
export function registerCanvasMcp(): void {
  addMcpRoute((url) => {
    const ctx = ctxOf(url);
    if (!ctx) return null;
    return async (m) => {
      const reply = (result: unknown) => ({ jsonrpc: '2.0', id: m.id ?? null, result });
      switch (m.method) {
        case 'initialize':
          return reply({
            protocolVersion: (m.params?.protocolVersion as string) ?? '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'purpleflow-canvas', version: app.getVersion() },
          });
        case 'ping':
          return reply({});
        case 'tools/list':
          return reply({ tools: ctx.brief ? CANVAS_TOOLS.map(briefTool) : CANVAS_TOOLS });
        case 'tools/call': {
          const name = String(m.params?.name ?? '');
          try {
            const args = (m.params?.arguments as Json) ?? {};
            const help = ctx.brief
              ? briefHelp(
                  CANVAS_TOOLS.find((t) => t.name === name),
                  args,
                )
              : null;
            // Справка по инструменту — ещё не его вызов.
            if (help) return reply(text(help));
            const res = call(ctx, name, args);
            recordAgentTool(ctx.session, name, (res as { isError?: boolean }).isError !== true);
            return reply(res);
          } catch (e) {
            recordAgentTool(ctx.session, name, false);
            return reply(text(e instanceof Error ? e.message : String(e), true));
          }
        }
        default:
          return m.method.startsWith('notifications/')
            ? null
            : { jsonrpc: '2.0', id: m.id ?? null, error: { code: -32601, message: `Нет метода ${m.method}` } };
      }
    };
  });
}
