// Раскладка чата — две панели со вкладками, как в терминале. В первой всегда чат (его вкладку не закрыть и не унести),
// рядом с ним — любые инструменты; во второй — только инструменты. Инструмент открыт не больше чем в одной панели.
// Здесь — только чистые преобразования раскладки: что откроется, закроется и куда переедет.
import type { PaneId } from './shortcuts';

export type GroupId = 'main' | 'side';

export interface PaneGroups {
  /** Инструменты рядом с чатом в первой панели (вкладка «Чат» — всегда первая, её здесь нет). */
  main: PaneId[];
  /** Инструменты второй панели; пусто — второй панели нет. */
  side: PaneId[];
  /** Выбранная вкладка первой панели; null — чат. */
  mainActive: PaneId | null;
  /** Выбранная вкладка второй панели. */
  sideActive: PaneId | null;
}

export const NO_PANES: PaneGroups = { main: [], side: [], mainActive: null, sideActive: null };

export const groupOf = (g: PaneGroups, p: PaneId): GroupId | null => (g.main.includes(p) ? 'main' : g.side.includes(p) ? 'side' : null);

/** Инструмент виден: открыт и выбран в своей панели. */
export const isShown = (g: PaneGroups, p: PaneId) => g.mainActive === p || g.sideActive === p;

const activeKey = (id: GroupId) => (id === 'main' ? 'mainActive' : 'sideActive');

/** Закрыть вкладку: выбранной становится соседняя слева (в первой панели — в конце концов чат). */
export function closePane(g: PaneGroups, p: PaneId): PaneGroups {
  const id = groupOf(g, p);
  if (!id) return g;
  const list = g[id];
  const i = list.indexOf(p);
  const rest = list.filter((x) => x !== p);
  const next = { ...g, [id]: rest };
  if (g[activeKey(id)] === p) next[activeKey(id)] = rest[Math.max(0, i - 1)] ?? null;
  return next;
}

/** Открыть инструмент в панели to на месте index (по умолчанию — в конце) и выбрать его; из другой панели — переезжает. */
export function openPane(g: PaneGroups, p: PaneId, to: GroupId, index?: number): PaneGroups {
  const from = groupOf(g, p);
  // Своя же панель: место считается без самого инструмента.
  const own = from === to ? g[to].indexOf(p) : -1;
  const base = from ? closePane(g, p) : g;
  const list = [...base[to]];
  let at = index ?? list.length;
  if (own >= 0 && index !== undefined && index > own) at -= 1;
  list.splice(Math.max(0, Math.min(list.length, at)), 0, p);
  return { ...base, [to]: list, [activeKey(to)]: p };
}

/** Выбрать открытую вкладку; не открыта — открыть во второй панели. */
export function showPane(g: PaneGroups, p: PaneId): PaneGroups {
  const id = groupOf(g, p);
  if (!id) return openPane(g, p, 'side');
  return g[activeKey(id)] === p ? g : { ...g, [activeKey(id)]: p };
}

/** Значок в полосе: виден — закрыть, открыт за другой вкладкой — выбрать, иначе открыть (⌥ — рядом с чатом). */
export function togglePane(g: PaneGroups, p: PaneId, beside = false): PaneGroups {
  if (isShown(g, p)) return closePane(g, p);
  if (groupOf(g, p)) return showPane(g, p);
  return openPane(g, p, beside ? 'main' : 'side');
}

/** Выбрать вкладку «Чат» в первой панели. */
export const showChat = (g: PaneGroups): PaneGroups => (g.mainActive ? { ...g, mainActive: null } : g);

/** Только инструменты, которые есть в этом чате (без проекта нет «Изменений», Git и «Запуска»). */
export function usableGroups(g: PaneGroups, ok: (p: PaneId) => boolean): PaneGroups {
  let out = g;
  for (const p of [...g.main, ...g.side]) if (!ok(p)) out = closePane(out, p);
  return out;
}

/** Раскладка из сохранённого: лишнее и повторы — прочь; выбранная вкладка — из открытых. */
export function parseGroups(v: unknown, known: readonly PaneId[]): PaneGroups | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const seen = new Set<PaneId>();
  const list = (x: unknown) =>
    (Array.isArray(x) ? x : []).filter(
      (p): p is PaneId => known.includes(p as PaneId) && !seen.has(p as PaneId) && Boolean(seen.add(p as PaneId)),
    );
  const main = list(o.main);
  const side = list(o.side);
  const pick = (x: unknown, l: PaneId[]) => (l.includes(x as PaneId) ? (x as PaneId) : null);
  return { main, side, mainActive: pick(o.mainActive, main), sideActive: pick(o.sideActive, side) ?? side[0] ?? null };
}
