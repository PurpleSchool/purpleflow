// Сводка доски .canvas (JSON Canvas) для агента: коротко и по смыслу — рамки, ноды с подписями и местом, связи
// «материал для». Вместо сырого JSON: дешевле по токенам и сразу видно устройство доски. Нужна и ядру (в каждый ход
// сессии доски), и MCP-серверу доски в приложении (canvas_overview) — поэтому здесь, без типов приложения.

type Obj = Record<string, unknown>;
export interface CanvasLike {
  nodes?: unknown;
  edges?: unknown;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const EXT: [RegExp, string][] = [
  [/\.(md|markdown|txt)$/i, 'документ'],
  [/\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i, 'картинка'],
  [/\.(mp4|mov|webm|m4v|mkv)$/i, 'видео'],
  [/\.canvas$/i, 'доска'],
  [/\.html?$/i, 'прототип'],
  [/\.pdf$/i, 'pdf'],
];
/** Пункты списка «Вопросы» (pf.questions); не вопросы — null. */
function qaOf(n: Obj): Obj[] | null {
  const pf = n.pf && typeof n.pf === 'object' ? (n.pf as Obj) : null;
  return pf && Array.isArray(pf.questions)
    ? (pf.questions as unknown[]).filter((x): x is Obj => Boolean(x) && typeof x === 'object')
    : null;
}

/** Корень карты (pf.mindmap): {t, c?: [...]}; не карта — null. */
function mapOf(n: Obj): Obj | null {
  const pf = n.pf && typeof n.pf === 'object' ? (n.pf as Obj) : null;
  const m = pf?.mindmap;
  return m && typeof m === 'object' && !Array.isArray(m) ? (m as Obj) : null;
}
const mapKids = (x: Obj): Obj[] =>
  Array.isArray(x.c) ? (x.c as unknown[]).filter((y): y is Obj => Boolean(y) && typeof y === 'object') : [];
const mapSize = (x: Obj): number => mapKids(x).reduce((s, y) => s + 1 + mapSize(y), 0);

export function canvasKind(n: Obj): string {
  const t = str(n.type);
  if (t === 'text') {
    const pf = n.pf && typeof n.pf === 'object' ? (n.pf as Obj) : {};
    if (pf.task === true) return 'задача';
    if (pf.card && typeof pf.card === 'object') return 'карточка';
    if (Array.isArray(pf.questions)) return 'вопросы';
    if (mapOf(n)) return 'карта';
    return 'заметка';
  }
  if (t === 'link') return 'ссылка';
  if (t === 'group') return 'рамка';
  const f = str(n.file);
  return EXT.find(([re]) => re.test(f))?.[1] ?? 'файл';
}

/** Подпись ноды одной строкой: заметка — первая строка текста, файл — путь, ссылка — адрес, рамка — заголовок. */
export function canvasLabel(n: Obj, max = 80): string {
  const t = str(n.type);
  const qs = qaOf(n);
  if (qs) {
    const wait = qs.filter((x) => str(x.state) !== 'answered').length;
    const title = n.pf && typeof n.pf === 'object' ? str((n.pf as Obj).title).trim() : '';
    return `«${title || 'Вопросы'}»: ${qs.length} шт., ждут человека — ${wait}`;
  }
  const map = mapOf(n);
  if (map) return `«${clip(oneLine(str(map.t)) || 'Карта', 80)}»: веток — ${mapSize(map)}`;
  const card = t === 'text' && n.pf && typeof n.pf === 'object' ? (n.pf as Obj).card : null;
  if (card && typeof card === 'object') {
    // Карточка: заголовок и из чего состоит (таблица, график…) — сам текст агент возьмёт canvas_get.
    const c = card as Obj;
    const names: Record<string, string> = {
      text: 'текст',
      stats: 'числа',
      table: 'таблица',
      chart: 'график',
      files: 'файлы',
      image: 'картинка',
    };
    const parts = [...new Set((Array.isArray(c.blocks) ? c.blocks : []).map((b) => names[str((b as Obj)?.type)]).filter(Boolean))];
    return `«${clip(oneLine(str(c.title)), max) || 'без заголовка'}»${parts.length ? ` (${parts.join(', ')})` : ''}`;
  }
  if (t === 'text') {
    const text = str(n.text).trim();
    const lines = text.split('\n').filter((l) => l.trim());
    const head = clip(oneLine((lines[0] ?? '').replace(/^#+\s*/, '')), max);
    return lines.length > 1 ? `«${head}» (+${lines.length - 1} стр.)` : `«${head}»`;
  }
  if (t === 'link') return str(n.url);
  if (t === 'group') return `«${clip(oneLine(str(n.label)), max) || 'без названия'}»`;
  return str(n.file);
}

interface R {
  x: number;
  y: number;
  w: number;
  h: number;
}
const rect = (n: Obj): R => ({ x: num(n.x), y: num(n.y), w: num(n.width), h: num(n.height) });
const inside = (a: R, b: R) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

/**
 * Сводка: заголовок с числами, рамки (что в каждой), ноды (id, вид, подпись, место и размер, рамка, цвет),
 * связи. Длинная доска — обрезается на max знаков с пометкой (подробности — инструментами).
 */
export function canvasSummary(
  doc: CanvasLike,
  o: {
    name?: string;
    selected?: string[];
    max?: number;
    stale?: Record<string, { changed: string[]; added: string[]; removed: string[] }>;
  } = {},
): string {
  const nodes = (Array.isArray(doc.nodes) ? doc.nodes : []).filter(
    (n): n is Obj => Boolean(n) && typeof n === 'object' && typeof (n as Obj).id === 'string',
  );
  const edges = (Array.isArray(doc.edges) ? doc.edges : []).filter((e): e is Obj => Boolean(e) && typeof e === 'object');
  const max = o.max ?? 8000;
  const byId = new Map(nodes.map((n) => [str(n.id), n]));
  const groups = nodes.filter((n) => n.type === 'group');
  // Нода — в самой маленькой рамке, что её целиком вмещает.
  const groupOf = (n: Obj): Obj | null => {
    const r = rect(n);
    let best: Obj | null = null;
    for (const g of groups) {
      if (g === n) continue;
      const gr = rect(g);
      if (inside(r, gr) && (!best || gr.w * gr.h < rect(best).w * rect(best).h)) best = g;
    }
    return best;
  };
  const sel = new Set(o.selected ?? []);
  // Собранные ноды: из чего собраны и устарели ли (материалы поменялись после сборки).
  const built = (n: Obj): string => {
    const pf = n.pf && typeof n.pf === 'object' ? (n.pf as Obj) : {};
    const src = pf.sources && typeof pf.sources === 'object' ? Object.keys(pf.sources as Obj) : null;
    if (!src) return '';
    const st = o.stale?.[str(n.id)];
    if (!st) return `; собрана из ${src.join(', ') || '—'}, свежая`;
    const parts = [
      st.changed.length ? `изменились ${st.changed.join(', ')}` : '',
      st.added.length ? `новые ${st.added.join(', ')}` : '',
      st.removed.length ? `убраны ${st.removed.join(', ')}` : '',
    ].filter(Boolean);
    return `; УСТАРЕЛА — ${parts.join('; ')}`;
  };
  const lines: string[] = [];
  const count = (k: number, one: string, few: string, many: string) => {
    const m10 = k % 10;
    const m100 = k % 100;
    return `${k} ${m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many}`;
  };
  lines.push(
    `Доска${o.name ? ` «${o.name}»` : ''}: ${count(nodes.length, 'нода', 'ноды', 'нод')}, ${count(edges.length, 'связь', 'связи', 'связей')}. Координаты: x — вправо, y — вниз, в пикселях; id — в квадратных скобках.`,
  );
  const pfOf = (n: Obj) => (n.pf && typeof n.pf === 'object' ? (n.pf as Obj) : {});
  const qaRefs = (state: string) =>
    nodes.flatMap((n) => (qaOf(n) ?? []).filter((x) => str(x.state) === state).map((x) => `${str(n.id)}/${str(x.id)}`));
  const openQ = qaRefs('open');
  const proposed = qaRefs('proposed');
  if (openQ.length) lines.push(`Открытые вопросы: ${openQ.join(', ')}.`);
  if (proposed.length) lines.push(`Ответы ждут человека: ${proposed.join(', ')}.`);
  if (!nodes.length) {
    lines.push('Доска пустая.');
    return lines.join('\n');
  }
  if (groups.length) {
    lines.push('', 'Рамки:');
    for (const g of groups) {
      const inner = nodes.filter((n) => n !== g && groupOf(n) === g).map((n) => str(n.id));
      const r = rect(g);
      lines.push(`- [${str(g.id)}] ${canvasLabel(g)} (${r.x},${r.y} ${r.w}×${r.h})${inner.length ? `: ${inner.join(', ')}` : ' — пустая'}`);
    }
  }
  lines.push('', 'Ноды:');
  for (const n of nodes) {
    if (n.type === 'group') continue;
    const r = rect(n);
    const g = groupOf(n);
    const color = str(n.color);
    lines.push(
      `- [${str(n.id)}] ${canvasKind(n)} ${canvasLabel(n)} (${r.x},${r.y} ${r.w}×${r.h})${g ? ` в рамке ${str(g.id)}` : ''}${color ? `, цвет ${color}` : ''}${sel.has(str(n.id)) ? ' — выбрана' : ''}${built(n)}`,
    );
    // Карта — ветками с отступом (до 60 строк; дальше — canvas_get).
    const map = mapOf(n);
    if (map) {
      const out: string[] = [];
      const walk = (x: Obj, depth: number) => {
        for (const y of mapKids(x)) {
          if (out.length >= 60) return;
          out.push(`${'  '.repeat(depth + 1)}- ${clip(oneLine(str(y.t)), 120)}`);
          walk(y, depth + 1);
        }
      };
      walk(map, 0);
      lines.push(...out);
      if (mapSize(map) > out.length) lines.push(`  … ещё веток: ${mapSize(map) - out.length}`);
    }
    // Вопросы — по пунктам: что открыто, что предложено, что решено.
    for (const x of qaOf(n) ?? []) {
      const st = str(x.state);
      const q = clip(oneLine(str(x.q)), 160);
      const a = clip(oneLine(str(x.a)), 160);
      lines.push(
        st === 'answered'
          ? `  - ${str(x.id)} решён: ${q} → ${a}`
          : st === 'proposed'
            ? `  - ${str(x.id)} ответ предложен, ждёт человека: ${q} → ${a}`
            : `  - ${str(x.id)} ОТКРЫТ: ${q}`,
      );
    }
  }
  if (edges.length) {
    lines.push('', 'Связи (A → B: A — материал для B):');
    for (const e of edges) {
      const a = byId.get(str(e.fromNode));
      const b = byId.get(str(e.toNode));
      if (!a || !b) continue;
      const label = str(e.label) ? ` «${clip(oneLine(str(e.label)), 60)}»` : '';
      lines.push(`- [${str(e.id)}] ${str(a.id)} → ${str(b.id)}${label}`);
    }
  }
  let out = lines.join('\n');
  if (out.length > max) {
    const cut = out.slice(0, max);
    out = `${cut.slice(0, cut.lastIndexOf('\n'))}\n… сводка обрезана (доска большая): подробности — canvas_overview и canvas_get.`;
  }
  return out;
}
