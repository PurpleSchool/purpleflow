// Ноды доски для чата: короткая метка-чип («Документ «урок.md»») и описание, по которому агент найдёт ноду —
// id, вид, путь к файлу, текст заметки, адрес ссылки, что лежит в рамке.
import {
  nodeKind,
  nodeTitle,
  nodesInGroup,
  qaItems,
  qaTitle,
  type CanvasDoc,
  type CanvasNode,
  type NodeKind,
} from '../../../shared/canvas';

export const KIND_NAMES: Record<NodeKind, string> = {
  document: 'Документ',
  note: 'Заметка',
  card: 'Карточка',
  questions: 'Вопросы',
  mindmap: 'Карта',
  image: 'Картинка',
  video: 'Видео',
  prototype: 'Прототип',
  file: 'Файл',
  canvas: 'Доска',
  link: 'Ссылка',
  group: 'Рамка',
};

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Указатель на ноду для поля чата; abs — путь к файлу ноды на диске (если нашёлся). */
export function nodeRef(doc: CanvasDoc, n: CanvasNode, canvasFile: string, abs?: string | null): { label: string; full: string } {
  const kind = nodeKind(n);
  const name = KIND_NAMES[kind];
  const title = oneLine(nodeTitle(n));
  const lines = [`Нода доски ${baseName(canvasFile)}: ${name.toLowerCase()}, id \`${n.id}\``];
  if (n.type === 'file') lines.push(`- файл: \`${abs ?? n.file}\`${abs ? '' : ' (не найден)'}`);
  if (n.type === 'text') lines.push(`- текст: «${clip(oneLine(String(n.text ?? '')), 400)}»`);
  if (n.type === 'link') lines.push(`- адрес: ${n.url}`);
  if (n.type === 'group') {
    const inner = nodesInGroup(doc, n);
    lines.push(
      inner.length
        ? `- внутри: ${inner.map((x) => `${KIND_NAMES[nodeKind(x)].toLowerCase()} «${clip(oneLine(nodeTitle(x)), 60)}» (\`${x.id}\`)`).join(', ')}`
        : '- пустая',
    );
  }
  const links = doc.edges.filter((e) => e.fromNode === n.id || e.toNode === n.id);
  for (const e of links) {
    const other = doc.nodes.find((x) => x.id === (e.fromNode === n.id ? e.toNode : e.fromNode));
    if (!other) continue;
    const otherName = `${KIND_NAMES[nodeKind(other)].toLowerCase()} «${clip(oneLine(nodeTitle(other)), 60)}»`;
    const label = e.label ? ` (${oneLine(String(e.label))})` : '';
    lines.push(e.fromNode === n.id ? `- эта нода — материал для: ${otherName}${label}` : `- материал для этой ноды: ${otherName}${label}`);
  }
  // Пробелы — внутри «»: так метку узнаёт поле ввода; кавычки-ёлочки внутри названия ломали бы её.
  const short = clip(title, 28).replace(/[«»]/g, '"');
  return { label: `${name}${short ? ` «${short}»` : ''}`, full: lines.join('\n') };
}

// ——— Сборка: материалы, задачи и сообщения агенту ———

export interface StaleInfo {
  changed: string[];
  added: string[];
  removed: string[];
}

/** Задача — заметка с pf.task: поручение агенту; входы — стрелки в неё, результаты — стрелки из неё. */
export const isTask = (n: CanvasNode | undefined): boolean =>
  Boolean(n && n.type === 'text' && n.pf && typeof n.pf === 'object' && (n.pf as Record<string, unknown>).task === true);
/** Нода собрана агентом (в pf записаны отпечатки её материалов). */
export const isBuilt = (n: CanvasNode | undefined): boolean =>
  Boolean(n?.pf && typeof n.pf === 'object' && (n.pf as Record<string, unknown>).sources);

/** Материалы ноды — как в ядре (core/src/canvasStale.ts): стрелки в неё; через задачу — ещё и её входы. */
export function inputsOf(doc: CanvasDoc, id: string): string[] {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const into = (to: string) =>
    doc.edges
      .filter((e) => e.toNode === to)
      .map((e) => e.fromNode)
      .filter((f) => byId.has(f) && byId.get(f)!.type !== 'group');
  const out = new Set<string>();
  for (const f of into(id)) {
    if (f === id) continue;
    out.add(f);
    if (isTask(byId.get(f))) for (const g of into(f)) if (g !== id) out.add(g);
  }
  return [...out];
}

/** «[id] документ «урок.md»» — как в сводке доски у агента. */
export function nodeName(doc: CanvasDoc, id: string): string {
  const n = doc.nodes.find((x) => x.id === id);
  if (!n) return `[${id}] (убрана с доски)`;
  const kind = isTask(n) ? 'задача' : KIND_NAMES[nodeKind(n)].toLowerCase();
  return `[${id}] ${kind} «${clip(oneLine(nodeTitle(n)), 60)}»`;
}

/** Материалы списком, с подписями связей — подпись говорит, как материал использовать. */
function inputsList(doc: CanvasDoc, id: string): string {
  const ins = inputsOf(doc, id);
  if (!ins.length) return '';
  return ins
    .map((f) => {
      const e = doc.edges.find((x) => x.fromNode === f && x.toNode === id) ?? doc.edges.find((x) => x.fromNode === f);
      return `- ${nodeName(doc, f)}${e?.label ? ` — «${oneLine(String(e.label))}»` : ''}`;
    })
    .join('\n');
}

const HOW_TO_WRITE =
  'Документ правь по его файлу (Edit, точечно); заметку — canvas_update. Подпись связи — указание, как использовать этот материал.';

/** Пересобрать устаревшую ноду: что поменялось в материалах — правим только то, что из этого следует. */
export function refreshMessage(doc: CanvasDoc, id: string, st: StaleInfo | undefined): string {
  const list = (ids: string[]) => ids.map((x) => nodeName(doc, x)).join(', ');
  const task = doc.edges.map((e) => (e.toNode === id ? doc.nodes.find((n) => n.id === e.fromNode) : undefined)).find((n) => isTask(n));
  return [
    `Обнови ${nodeName(doc, id)}: её материалы изменились после сборки.`,
    ...(st?.changed.length ? [`- изменились: ${list(st.changed)}`] : []),
    ...(st?.added.length ? [`- новые: ${list(st.added)}`] : []),
    ...(st?.removed.length ? [`- убраны: ${list(st.removed)}`] : []),
    '',
    `Материалы сейчас:\n${inputsList(doc, id) || '— нет'}`,
    '',
    task
      ? `Это результат задачи ${nodeName(doc, task.id)}: «${oneLine(String(task.text ?? ''))}». Выполни её заново для этого результата.`
      : 'Поменяй то, что следует из этих изменений; остальное оставь как есть.',
    HOW_TO_WRITE,
    `После — canvas_mark_built для ${id}.`,
  ].join('\n');
}

/** Выполнить задачу: входы, уже есть ли результаты (обновить их, а не плодить новые). */
export function runTaskMessage(doc: CanvasDoc, id: string): string {
  const t = doc.nodes.find((n) => n.id === id);
  const results = doc.edges
    .filter((e) => e.fromNode === id)
    .map((e) => e.toNode)
    .filter((x) => doc.nodes.some((n) => n.id === x));
  const inputs = inputsList(doc, id);
  return [
    `Выполни задачу ${nodeName(doc, id)} на доске:`,
    `«${String(t?.text ?? '').trim()}»`,
    '',
    inputs ? `Входы (материал → задача):\n${inputs}` : 'Входов нет — работай по тексту задачи.',
    '',
    results.length
      ? `Результаты уже есть: ${results.map((r) => nodeName(doc, r)).join(', ')} — обнови их, новые не создавай.`
      : 'Результата ещё нет: положи его справа от задачи (короткое — заметкой, длинное — документом .md рядом с доской) и свяжи задачу с ним.',
    HOW_TO_WRITE,
    'Потом canvas_mark_built для каждого результата.',
  ].join('\n');
}

/** Собрать ноду из того, что ведёт в неё стрелками (впервые). */
export function buildMessage(doc: CanvasDoc, id: string): string {
  return [
    `Собери ${nodeName(doc, id)} из материалов, что ведут в неё стрелками:`,
    inputsList(doc, id),
    '',
    'Если в ней уже есть текст — дополни и перестрой его по материалам, а не пиши заново с нуля.',
    HOW_TO_WRITE,
    `Потом canvas_mark_built для ${id}.`,
  ].join('\n');
}

/** Все устаревшие — по порядку цепочки: сначала те, из которых собраны другие. */
export function refreshAllMessage(doc: CanvasDoc, stale: Record<string, StaleInfo>): string {
  const ids = Object.keys(stale);
  const depth = new Map<string, number>();
  const d = (id: string, seen = new Set<string>()): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const v = Math.max(0, ...inputsOf(doc, id).map((x) => d(x, seen) + 1));
    depth.set(id, v);
    return v;
  };
  ids.sort((a, b) => d(a) - d(b));
  return [
    `Обнови устаревшие ноды доски по порядку (${ids.length}):`,
    ...ids.map((id, i) => {
      const st = stale[id];
      const parts = [
        st.changed.length ? `изменились ${st.changed.join(', ')}` : '',
        st.added.length ? `новые ${st.added.join(', ')}` : '',
        st.removed.length ? `убраны ${st.removed.join(', ')}` : '',
      ].filter(Boolean);
      return `${i + 1}. ${nodeName(doc, id)} — ${parts.join('; ')}`;
    }),
    '',
    'По каждой: поменяй то, что следует из изменений материалов (результат задачи — выполни задачу заново), остальное оставь. Обновил ноду — canvas_mark_built для неё. Если от этого устарели ноды дальше по цепочке (canvas_overview покажет «УСТАРЕЛА»), обнови и их.',
    HOW_TO_WRITE,
  ].join('\n');
}

/** Агенту: предложить ответ на вопрос qid из ноды «Вопросы» id; принимает человек. */
export function proposeMessage(doc: CanvasDoc, id: string, qid: string): string {
  const node = doc.nodes.find((n) => n.id === id);
  const item = qaItems(node)?.find((x) => x.id === qid);
  return [
    `Предложи ответ на вопрос ${qid} из списка «${qaTitle(node)}» [${id}]:`,
    `«${(item?.q ?? '').trim()}»`,
    '',
    `Материалы списка (стрелки в него):\n${inputsList(doc, id) || '— нет: опирайся на доску, проект и разговор'}`,
    '',
    `Запиши ответ: canvas_questions {node: "${id}", answer: [{id: "${qid}", a: "…"}]} — он ляжет предложенным, принимает человек. Ответ — что решили и коротко почему; есть варианты — выбери один и скажи, почему не другие.`,
    'Без человека не решить (нужны его данные или выбор) — не выдумывай: допиши в вопрос, чего не хватает (canvas_questions edit), и скажи об этом.',
  ].join('\n');
}
