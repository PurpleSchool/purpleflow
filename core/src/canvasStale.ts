// Доска как граф зависимостей: собранная нода (документ, заметка, результат задачи) помнит отпечатки своих
// материалов — pf.sources {id: отпечаток} в .canvas. Материал поменялся, добавился или пропал — нода устарела,
// и её можно пересобрать. Цепочки работают сами: пересобрали B — у него новый отпечаток, и устарел C, собранный из B.
//
// Материалы ноды — то, что ведёт в неё стрелками. Задача (заметка с pf.task) — поручение агенту: её результат
// собран из самой задачи и её входов.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

type Obj = Record<string, unknown>;
export interface CanvasGraph {
  nodes?: unknown;
  edges?: unknown;
}
export interface StaleInfo {
  /** Материал есть и в записи, и сейчас, но изменился. */
  changed: string[];
  /** Новый материал: связь появилась после сборки. */
  added: string[];
  /** Был при сборке, а теперь нет (ноду или связь убрали). */
  removed: string[];
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const nodesOf = (d: CanvasGraph) =>
  (Array.isArray(d.nodes) ? d.nodes : []).filter((n): n is Obj => Boolean(n) && typeof n === 'object' && typeof (n as Obj).id === 'string');
const edgesOf = (d: CanvasGraph) => (Array.isArray(d.edges) ? d.edges : []).filter((e): e is Obj => Boolean(e) && typeof e === 'object');
const pfOf = (n: Obj): Obj => (n.pf && typeof n.pf === 'object' ? (n.pf as Obj) : {});

export const isTask = (n: Obj) => n.type === 'text' && pfOf(n).task === true;

/** Записанные при сборке отпечатки материалов (null — нода не собиралась). */
export function builtSources(n: Obj): Record<string, string> | null {
  const s = pfOf(n).sources;
  return s && typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, string>) : null;
}

/**
 * Материалы ноды: всё, что ведёт в неё стрелками (кроме рамок); если в неё ведёт задача — ещё и входы задачи
 * (результат задачи собран из её поручения и того, что ей дали).
 */
export function inputsOf(doc: CanvasGraph, id: string): string[] {
  const nodes = new Map(nodesOf(doc).map((n) => [str(n.id), n]));
  const edges = edgesOf(doc);
  const into = (to: string) =>
    edges
      .filter((e) => str(e.toNode) === to)
      .map((e) => str(e.fromNode))
      .filter((f) => nodes.has(f) && nodes.get(f)!.type !== 'group');
  const out = new Set<string>();
  for (const f of into(id)) {
    if (f === id) continue;
    out.add(f);
    if (isTask(nodes.get(f)!)) for (const g of into(f)) if (g !== id) out.add(g);
  }
  return [...out];
}

const sha = (s: string | Buffer) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const BIG = 5 * 1024 * 1024;

/** Где файл ноды: от папки доски, потом от корня проекта (как у Obsidian). */
export function resolveNodeFile(canvasFile: string, ref: string, root?: string): string | null {
  if (!ref) return null;
  const tries = [path.resolve(path.dirname(canvasFile), ref), ...(root ? [path.resolve(root, ref)] : [])];
  return tries.find((p) => fs.existsSync(p)) ?? null;
}

/**
 * Отпечатки содержимого нод: заметка — текст, файл — содержимое (большой — размер и время правки), ссылка — адрес.
 * Только нужные ids — файлы читаем лишь у тех, кто кому-то материал.
 */
export function canvasHashes(doc: CanvasGraph, canvasFile: string, root?: string, ids?: Iterable<string>): Map<string, string> {
  const want = ids ? new Set(ids) : null;
  const out = new Map<string, string>();
  for (const n of nodesOf(doc)) {
    const id = str(n.id);
    if (want && !want.has(id)) continue;
    if (n.type === 'text') out.set(id, sha(`t:${str(n.text)}`));
    else if (n.type === 'link') out.set(id, sha(`l:${str(n.url)}`));
    else if (n.type === 'file') {
      const abs = resolveNodeFile(canvasFile, str(n.file), root);
      if (!abs) out.set(id, 'missing');
      else
        try {
          const st = fs.statSync(abs);
          out.set(id, st.size > BIG ? sha(`f:${st.size}:${st.mtimeMs}`) : sha(fs.readFileSync(abs)));
        } catch {
          out.set(id, 'missing');
        }
    }
  }
  return out;
}

/** Отпечатки материалов ноды сейчас — то, что запишется в pf.sources при сборке. */
export function sourcesNow(doc: CanvasGraph, id: string, canvasFile: string, root?: string, from?: string[]): Record<string, string> {
  const ids = from ?? inputsOf(doc, id);
  const h = canvasHashes(doc, canvasFile, root, ids);
  return Object.fromEntries(ids.filter((x) => h.has(x)).map((x) => [x, h.get(x)!]));
}

/** Устаревшие собранные ноды: что именно поменялось. Несобранных и свежих — нет в ответе. */
export function staleNodes(doc: CanvasGraph, canvasFile: string, root?: string): Record<string, StaleInfo> {
  const built = nodesOf(doc)
    .map((n) => ({ id: str(n.id), src: builtSources(n) }))
    .filter((x): x is { id: string; src: Record<string, string> } => Boolean(x.src));
  if (!built.length) return {};
  const inputs = new Map(built.map((b) => [b.id, inputsOf(doc, b.id)]));
  const need = new Set(built.flatMap((b) => [...Object.keys(b.src), ...inputs.get(b.id)!]));
  const h = canvasHashes(doc, canvasFile, root, need);
  const out: Record<string, StaleInfo> = {};
  for (const b of built) {
    const now = inputs.get(b.id)!;
    const was = Object.keys(b.src);
    const info: StaleInfo = {
      changed: now.filter((x) => x in b.src && h.get(x) !== b.src[x]),
      added: now.filter((x) => !(x in b.src)),
      removed: was.filter((x) => !now.includes(x)),
    };
    if (info.changed.length || info.added.length || info.removed.length) out[b.id] = info;
  }
  return out;
}
