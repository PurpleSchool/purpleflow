// Проверка карточки ui_show: из того, что прислал агент, — только известные блоки и поля, в пределах.
// Ошибка — понятной строкой: агент прочтёт её в ответе инструмента и пришлёт заново.
import type { ChatUiBlock, ChatUiField, ChatUiNote, ChatUiOption, ChatUiSurface, ChatUiTone } from './model/chatui.js';

/**
 * Пути из карточки — к месту: file — путь файла для ссылки (от папки чата или абсолютный), image — имя копии картинки.
 * Бросают Error с понятным текстом (нет файла, не картинка) — он уйдёт агенту.
 */
export interface UiPaths {
  file(p: string): string;
  image(p: string): string;
}

const MAX_BLOCKS = 20;
const MAX_ITEMS = 40;
const MAX_POINTS = 200;
const MAX_SERIES = 6;
const MAX_SLICES = 10;
const MAX_ROWS = 200;
const MAX_TEXT = 8000;

class Bad extends Error {}

/** Без папки (проверка формы, тесты): пути как есть. */
const AS_IS: UiPaths = { file: (p) => p, image: (p) => p };
const NOTES: ChatUiNote[] = ['info', 'success', 'warning', 'danger'];

type J = Record<string, unknown>;
const obj = (v: unknown, where: string): J => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Bad(`${where}: нужен объект`);
  return v as J;
};
const arr = (v: unknown, where: string, max: number, min = 1): unknown[] => {
  if (!Array.isArray(v)) throw new Bad(`${where}: нужен массив`);
  if (v.length < min) throw new Bad(`${where}: пусто`);
  if (v.length > max) throw new Bad(`${where}: не больше ${max}`);
  return v;
};
const str = (v: unknown, where: string, max = 300): string => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string' || !v.trim()) throw new Bad(`${where}: нужна непустая строка`);
  return v.length > max ? v.slice(0, max) : v;
};
const optStr = (v: unknown, where: string, max = 300): string | undefined => (v == null || v === '' ? undefined : str(v, where, max));
const num = (v: unknown, where: string): number => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Bad(`${where}: нужно число`);
  return n;
};
const optNum = (v: unknown, where: string): number | undefined => (v == null || v === '' ? undefined : num(v, where));
const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

function options(v: unknown, where: string): ChatUiOption[] {
  return arr(v, where, MAX_ITEMS).map((o, i) => {
    const w = `${where}[${i}]`;
    if (typeof o === 'string' || typeof o === 'number') return { label: str(o, w) };
    const x = obj(o, w);
    return defined({ label: str(x.label, `${w}.label`), value: optStr(x.value, `${w}.value`, 2000) });
  });
}

const FIELD_KINDS = ['text', 'textarea', 'number', 'select', 'radio', 'checkboxes', 'checkbox'] as const;

function field(v: unknown, where: string): ChatUiField {
  const x = obj(v, where);
  const kind = (x.kind ?? x.type ?? 'text') as ChatUiField['kind'];
  if (!FIELD_KINDS.includes(kind)) throw new Bad(`${where}.kind: одно из ${FIELD_KINDS.join(', ')}`);
  const name = str(x.name, `${where}.name`, 80);
  const label = str(x.label ?? x.name, `${where}.label`);
  const required = x.required === true ? true : undefined;
  switch (kind) {
    case 'text':
    case 'textarea':
      return defined({
        kind,
        name,
        label,
        placeholder: optStr(x.placeholder, `${where}.placeholder`),
        value: optStr(x.value, `${where}.value`, MAX_TEXT),
        required,
      });
    case 'number':
      return defined({
        kind,
        name,
        label,
        placeholder: optStr(x.placeholder, `${where}.placeholder`),
        value: optNum(x.value, `${where}.value`),
        min: optNum(x.min, `${where}.min`),
        max: optNum(x.max, `${where}.max`),
        required,
      });
    case 'select':
    case 'radio':
      return defined({
        kind,
        name,
        label,
        options: options(x.options, `${where}.options`),
        value: optStr(x.value, `${where}.value`),
        required,
      });
    case 'checkboxes':
      return defined({
        kind,
        name,
        label,
        options: options(x.options, `${where}.options`),
        value: x.value == null ? undefined : arr(x.value, `${where}.value`, MAX_ITEMS, 0).map((s, i) => str(s, `${where}.value[${i}]`)),
      });
    case 'checkbox':
      return defined({ kind, name, label, value: x.value === true ? true : undefined });
  }
}

const TONES: ChatUiTone[] = ['default', 'primary', 'danger'];

/** Ошибка пути (нет файла) — к месту в карточке. */
function at<T>(where: string, f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof Bad) throw e;
    throw new Bad(`${where}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

function block(v: unknown, where: string, paths: UiPaths): ChatUiBlock {
  const x = obj(v, where);
  switch (x.type) {
    case 'text': {
      const tone = x.tone == null || x.tone === 'default' ? undefined : (x.tone as ChatUiNote);
      if (tone && !NOTES.includes(tone)) throw new Bad(`${where}.tone: одно из ${NOTES.join(', ')}`);
      return defined({ type: 'text' as const, text: str(x.text, `${where}.text`, MAX_TEXT), tone });
    }
    case 'files':
      return {
        type: 'files',
        items: arr(x.items, `${where}.items`, MAX_ITEMS).map((it, i) => {
          const w = `${where}.items[${i}]`;
          const y = typeof it === 'string' ? { path: it } : obj(it, w);
          const line = optNum(y.line, `${w}.line`);
          if (line != null && (!Number.isInteger(line) || line < 1)) throw new Bad(`${w}.line: целое, с 1`);
          const raw = str(y.path, `${w}.path`, 1000);
          return defined({ path: at(`${w}.path`, () => paths.file(raw)), line, label: optStr(y.label, `${w}.label`, 120) });
        }),
      };
    case 'image': {
      const caption = optStr(x.caption, `${where}.caption`);
      const url = optStr(x.url, `${where}.url`, 2000);
      if (url) {
        if (!/^https:\/\//i.test(url)) throw new Bad(`${where}.url: только https://`);
        return defined({ type: 'image' as const, url, caption });
      }
      const raw = str(x.path, `${where}.path`, 1000);
      return defined({ type: 'image' as const, file: at(`${where}.path`, () => paths.image(raw)), caption });
    }
    case 'stats':
      return {
        type: 'stats',
        items: arr(x.items, `${where}.items`, 12).map((it, i) => {
          const y = obj(it, `${where}.items[${i}]`);
          return defined({
            label: str(y.label, `${where}.items[${i}].label`),
            value: str(y.value, `${where}.items[${i}].value`, 60),
            hint: optStr(y.hint, `${where}.items[${i}].hint`),
          });
        }),
      };
    case 'table': {
      const columns = arr(x.columns, `${where}.columns`, 12).map((c, i) => str(c, `${where}.columns[${i}]`, 80));
      const rows = arr(x.rows, `${where}.rows`, MAX_ROWS, 0).map((r, i) =>
        arr(r, `${where}.rows[${i}]`, columns.length, 0).map((c) => (c == null ? '' : typeof c === 'string' ? c.slice(0, 500) : String(c))),
      );
      return { type: 'table', columns, rows };
    }
    case 'chart': {
      const kind = x.kind ?? 'bar';
      if (kind !== 'bar' && kind !== 'line' && kind !== 'donut') throw new Bad(`${where}.kind: bar, line или donut`);
      const labels = arr(x.labels, `${where}.labels`, MAX_POINTS).map((l, i) => str(l, `${where}.labels[${i}]`, 40));
      const series = arr(x.series, `${where}.series`, MAX_SERIES).map((s, i) => {
        const y = obj(s, `${where}.series[${i}]`);
        const values = arr(y.values, `${where}.series[${i}].values`, MAX_POINTS).map((n, j) =>
          num(n, `${where}.series[${i}].values[${j}]`),
        );
        if (values.length !== labels.length) throw new Bad(`${where}.series[${i}].values: столько же, сколько labels (${labels.length})`);
        return { name: str(y.name ?? `Ряд ${i + 1}`, `${where}.series[${i}].name`, 60), values };
      });
      if (kind === 'donut') {
        if (series.length !== 1) throw new Bad(`${where}.series: у donut один ряд — доли по labels`);
        if (labels.length > MAX_SLICES) throw new Bad(`${where}.labels: у donut не больше ${MAX_SLICES} долей — мелкие сложи в «Прочее»`);
        const v = series[0].values;
        if (v.some((n) => n < 0)) throw new Bad(`${where}.series[0].values: у donut доли не отрицательные`);
        if (!v.some((n) => n > 0)) throw new Bad(`${where}.series[0].values: у donut сумма больше нуля`);
      }
      const flag = (name: 'stacked' | 'horizontal') => {
        if (x[name] !== true) return undefined;
        if (kind !== 'bar') throw new Bad(`${where}.${name}: только у bar`);
        return true;
      };
      return defined({
        type: 'chart' as const,
        kind,
        labels,
        series,
        unit: optStr(x.unit, `${where}.unit`, 20),
        title: optStr(x.title, `${where}.title`),
        stacked: flag('stacked'),
        horizontal: flag('horizontal'),
      });
    }
    case 'buttons':
      return {
        type: 'buttons',
        items: arr(x.items, `${where}.items`, 8).map((b, i) => {
          const w = `${where}.items[${i}]`;
          if (typeof b === 'string') return { label: str(b, w, 60) };
          const y = obj(b, w);
          const tone = y.tone == null ? undefined : (y.tone as ChatUiTone);
          if (tone && !TONES.includes(tone)) throw new Bad(`${w}.tone: одно из ${TONES.join(', ')}`);
          return defined({
            label: str(y.label, `${w}.label`, 60),
            value: optStr(y.value, `${w}.value`, 2000),
            tone,
            hint: optStr(y.hint, `${w}.hint`, 300),
          });
        }),
      };
    case 'form': {
      const fields = arr(x.fields, `${where}.fields`, 20).map((f, i) => field(f, `${where}.fields[${i}]`));
      const names = new Set<string>();
      for (const f of fields) {
        if (names.has(f.name)) throw new Bad(`${where}.fields: имя ${f.name} повторяется`);
        names.add(f.name);
      }
      return defined({ type: 'form' as const, fields, submit: optStr(x.submit, `${where}.submit`, 60) });
    }
    default:
      throw new Bad(`${where}.type: одно из text, stats, table, chart, buttons, form, files, image`);
  }
}

/** Карточка из аргументов ui_show или текст ошибки для агента. paths — где искать файлы и картинки. */
export function parseUiSurface(input: unknown, paths: UiPaths = AS_IS): { surface: ChatUiSurface } | { error: string } {
  try {
    const x = obj(input, 'карточка');
    const blocks = arr(x.blocks, 'blocks', MAX_BLOCKS).map((b, i) => block(b, `blocks[${i}]`, paths));
    if (blocks.filter((b) => b.type === 'form').length > 1) throw new Bad('blocks: форма — одна на карточку');
    return { surface: defined({ title: optStr(x.title, 'title', 120), blocks }) };
  } catch (e) {
    if (e instanceof Bad) return { error: e.message };
    throw e;
  }
}

// ——— Карточка на доске ———
// На доске карточка — заметка (text — её markdown-копия: её видят Obsidian, сводка доски и отпечатки сборки)
// с данными в pf.card. Кнопки и формы — разговор с агентом, на доске им отвечать некому: их не берём.
// Картинки — только по https-ссылке (копия картинки живёт в папке чата, а доска с чатом не связана).

/** Только то, что имеет смысл на доске; ничего не осталось — null. */
export function boardSurface(s: ChatUiSurface): ChatUiSurface | null {
  const blocks = s.blocks.filter((b) => b.type !== 'buttons' && b.type !== 'form' && !(b.type === 'image' && !b.url));
  return blocks.length ? defined({ title: s.title, blocks }) : null;
}

const cell = (v: string) => v.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** Markdown-копия карточки: заголовок, текст, числа, таблица; график — таблицей значений. */
export function surfaceMarkdown(s: ChatUiSurface): string {
  const out: string[] = [];
  if (s.title) out.push(`**${s.title}**`);
  const table = (head: string[], rows: string[][]) =>
    [
      `| ${head.map(cell).join(' | ')} |`,
      `|${head.map(() => ' --- ').join('|')}|`,
      ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`),
    ].join('\n');
  for (const b of s.blocks) {
    switch (b.type) {
      case 'text':
        out.push(b.text);
        break;
      case 'stats':
        out.push(b.items.map((i) => `- ${i.label}: **${i.value}**${i.hint ? ` (${i.hint})` : ''}`).join('\n'));
        break;
      case 'table':
        out.push(table(b.columns, b.rows));
        break;
      case 'chart': {
        const kind = b.kind === 'donut' ? 'кольцо' : b.kind === 'line' ? 'линии' : 'столбцы';
        out.push(
          `График (${kind})${b.title ? `: ${b.title}` : ''}${b.unit ? `, ${b.unit}` : ''}\n\n` +
            table(
              ['', ...b.series.map((x) => x.name)],
              b.labels.map((l, i) => [l, ...b.series.map((x) => (x.values[i] ?? '').toString())]),
            ),
        );
        break;
      }
      case 'files':
        out.push(b.items.map((f) => `- ${f.label ?? f.path}${f.line ? `:${f.line}` : ''}`).join('\n'));
        break;
      case 'image':
        if (b.url) out.push(`![${b.caption ?? ''}](${b.url})`);
        break;
      default:
        break;
    }
  }
  return out.join('\n\n');
}

/** Карточка для доски от агента (схема ui_show) или текст ошибки. */
export function parseBoardCard(input: unknown): { surface: ChatUiSurface } | { error: string } {
  const r = parseUiSurface(input, {
    file: (p) => p,
    image: () => {
      throw new Bad('картинка на доске — только url (https://)');
    },
  });
  if ('error' in r) return r;
  const s = boardSurface(r.surface);
  if (!s) return { error: 'на доске нет кнопок и форм — нужны text, stats, table, chart, files или image (url)' };
  return { surface: s };
}
