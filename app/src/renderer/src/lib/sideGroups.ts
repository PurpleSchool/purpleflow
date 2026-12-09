// Свёрнутые группы истории в боковой панели («Сегодня», «Ранее», проекты): что выбрал человек — запоминается,
// остальное решают умолчания. По дате свёрнута только «Ранее»; по проектам раскрыт лишь текущий проект.

export type GroupBy = 'date' | 'project';
/** Явный выбор человека: id группы → свёрнута ли. Отдельно для каждого способа группировки. */
export type CollapsedGroups = Record<GroupBy, Record<string, boolean>>;

export const COLLAPSED_KEY = 'purpleflow.sideCollapsed';
export const EARLIER = 'date:earlier';

/** id группы проекта: путь, а не имя — одноимённые папки из разных мест не склеиваются. '' — «Без проекта». */
export const projectGroupId = (path?: string) => `project:${path ?? ''}`;

export function loadCollapsed(raw: string | null): CollapsedGroups {
  const empty: CollapsedGroups = { date: {}, project: {} };
  if (!raw) return empty;
  try {
    const v = JSON.parse(raw) as Partial<CollapsedGroups>;
    const pick = (o: unknown) =>
      o && typeof o === 'object'
        ? Object.fromEntries(Object.entries(o as Record<string, unknown>).filter(([, b]) => typeof b === 'boolean'))
        : {};
    return { date: pick(v.date) as Record<string, boolean>, project: pick(v.project) as Record<string, boolean> };
  } catch {
    return empty;
  }
}

/**
 * Свёрнута ли группа. Явный выбор важнее умолчания. Без него: группа с открытой сейчас записью раскрыта;
 * по дате свёрнута «Ранее»; по проектам раскрыт только текущий проект (нет его — самый свежий).
 */
export function isCollapsed(
  by: GroupBy,
  id: string,
  saved: CollapsedGroups,
  ctx: { hasActive?: boolean; activeProject?: string | null; firstProject?: string },
): boolean {
  const own = saved[by][id];
  if (own !== undefined) return own;
  if (ctx.hasActive) return false;
  if (by === 'date') return id === EARLIER;
  const current = ctx.activeProject != null ? projectGroupId(ctx.activeProject) : ctx.firstProject;
  return id !== current;
}

/** Человек свернул или развернул группу — запомнить. */
export function setCollapsed(saved: CollapsedGroups, by: GroupBy, id: string, collapsed: boolean): CollapsedGroups {
  return { ...saved, [by]: { ...saved[by], [id]: collapsed } };
}
