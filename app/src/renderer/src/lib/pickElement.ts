// «Указать элемент» во вкладке «Браузер»: подсветка под курсором, клик — описание элемента для чата.

export interface PickedElement {
  url: string;
  tag: string;
  id?: string;
  classes?: string[];
  /** Видимый текст элемента, коротко. */
  text?: string;
  selector: string;
  /** Компоненты React или Vue от ближайшего наружу. */
  components?: string[];
  /** Файл компонента, если сборка его сообщает (dev-сборки React до 19 и Vue). */
  source?: string;
  attrs?: Record<string, string>;
  width: number;
  height: number;
  /** Где элемент был в окне страницы, когда его выбрали (CSS-пиксели страницы), и ширина окна страницы. */
  rect?: { x: number; y: number; w: number; h: number; vw: number };
}

/**
 * Скрипт для webview: возвращает Promise с описанием выбранного элемента или null (Escape, отмена).
 * Клики по странице, пока идёт выбор, до неё не доходят — кнопки и ссылки не срабатывают.
 */
export const PICK_SCRIPT = `(() => new Promise((resolve) => {
  if (window.__pfPick) window.__pfPick.cancel();
  const ACCENT = '#8a74ee';
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid ' + ACCENT + ';background:rgba(138,116,238,0.14);border-radius:4px;display:none;box-sizing:border-box';
  const tip = document.createElement('div');
  tip.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;background:' + ACCENT + ';color:#fff;font:600 11px/1.4 ui-monospace,Menlo,monospace;padding:2px 6px;border-radius:4px;display:none;white-space:nowrap;max-width:60vw;overflow:hidden;text-overflow:ellipsis';
  const cursor = document.createElement('style');
  cursor.textContent = '*{cursor:crosshair!important}';
  document.documentElement.append(box, tip, cursor);
  let cur = null;

  const cssId = (s) => /^[A-Za-z_][\\w-]*$/.test(s);
  const short = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id && cssId(el.id)) return s + '#' + el.id;
    const cls = [...el.classList].filter(cssId).slice(0, 2);
    if (cls.length) s += '.' + cls.join('.');
    return s;
  };
  const selector = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.body && n !== document.documentElement && parts.length < 5; n = n.parentElement) {
      let s = short(n);
      if (n.id && cssId(n.id)) { parts.unshift(s); break; }
      const p = n.parentElement;
      if (p) {
        const same = [...p.children].filter((c) => c.tagName === n.tagName);
        if (same.length > 1) s += ':nth-of-type(' + (same.indexOf(n) + 1) + ')';
      }
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const components = (el) => {
    const names = [];
    let source;
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    for (let f = key ? el[key] : null; f && names.length < 4; f = f.return) {
      const t = f.type;
      const name = typeof t === 'function' ? t.displayName || t.name : t && typeof t === 'object' ? t.displayName || (t.render && (t.render.displayName || t.render.name)) : null;
      if (name && /^[A-Z]/.test(name) && !names.includes(name)) names.push(name);
      if (!source && f._debugSource) source = f._debugSource.fileName + ':' + f._debugSource.lineNumber;
    }
    for (let n = el; n && !names.length; n = n.parentElement) {
      let c = n.__vueParentComponent;
      while (c && names.length < 4) {
        const name = c.type && (c.type.name || c.type.__name);
        if (name && !names.includes(name)) names.push(name);
        if (!source && c.type && c.type.__file) source = c.type.__file;
        c = c.parent;
      }
    }
    return { names, source };
  };
  const ATTRS = ['href', 'src', 'alt', 'placeholder', 'aria-label', 'role', 'name', 'type', 'data-testid'];
  const describe = (el) => {
    const r = el.getBoundingClientRect();
    const attrs = {};
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v) attrs[a] = v.length > 160 ? v.slice(0, 160) + '…' : v;
    }
    const raw = (el.innerText || el.value || '').replace(/\\s+/g, ' ').trim();
    const c = components(el);
    return {
      url: location.href,
      tag: el.tagName.toLowerCase(),
      id: el.id || undefined,
      classes: [...el.classList].slice(0, 6),
      text: raw ? (raw.length > 160 ? raw.slice(0, 160) + '…' : raw) : undefined,
      selector: selector(el),
      components: c.names.length ? c.names : undefined,
      source: c.source,
      attrs: Object.keys(attrs).length ? attrs : undefined,
      width: Math.round(r.width),
      height: Math.round(r.height),
      rect: { x: r.left, y: r.top, w: r.width, h: r.height, vw: innerWidth },
    };
  };

  const move = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === box || el === tip) return;
    cur = el;
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    const c = components(el).names[0];
    tip.textContent = (c ? c + ' · ' : '') + short(el) + ' ' + Math.round(r.width) + '×' + Math.round(r.height);
    Object.assign(tip.style, { display: 'block', left: Math.max(4, r.left) + 'px', top: (r.top > 24 ? r.top - 22 : r.bottom + 4) + 'px' });
  };
  const swallow = (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
  const click = (e) => {
    swallow(e);
    const el = cur || document.elementFromPoint(e.clientX, e.clientY);
    done(el ? describe(el) : null);
  };
  const key = (e) => { if (e.key === 'Escape') { swallow(e); done(null); } };
  const BLOCK = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'contextmenu'];
  const done = (v) => {
    removeEventListener('mousemove', move, true);
    removeEventListener('click', click, true);
    removeEventListener('keydown', key, true);
    for (const t of BLOCK) removeEventListener(t, swallow, true);
    box.remove(); tip.remove(); cursor.remove();
    delete window.__pfPick;
    resolve(v);
  };
  window.__pfPick = { cancel: () => done(null) };
  addEventListener('mousemove', move, true);
  addEventListener('click', click, true);
  addEventListener('keydown', key, true);
  for (const t of BLOCK) addEventListener(t, swallow, true);
}))()`;

export const CANCEL_PICK_SCRIPT = 'window.__pfPick && window.__pfPick.cancel()';

/**
 * Отметки набора правок на странице: рамка и номер у каждого выбранного элемента (номер — как в списке правок).
 * Пустой список снимает отметки. Номера следуют за прокруткой и размером страницы.
 */
export function markScript(marks: { selector: string; n: number }[]): string {
  return `(() => {
  const marks = ${JSON.stringify(marks)};
  const old = window.__pfMarks;
  if (old) old.stop();
  if (!marks.length) return;
  const layer = document.createElement('div');
  layer.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none';
  document.documentElement.append(layer);
  const items = [];
  for (const m of marks) {
    let el = null;
    try { el = document.querySelector(m.selector); } catch {}
    if (!el) continue;
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;border:2px solid #8a74ee;border-radius:4px;box-sizing:border-box;background:rgba(138,116,238,0.08)';
    const n = document.createElement('div');
    n.textContent = m.n;
    n.style.cssText = 'position:fixed;min-width:18px;height:18px;padding:0 4px;box-sizing:border-box;border-radius:9px;background:#8a74ee;color:#fff;font:700 11px/18px system-ui,sans-serif;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.3)';
    layer.append(box, n);
    items.push({ el, box, n });
  }
  let raf = 0;
  const place = () => {
    raf = 0;
    for (const it of items) {
      const r = it.el.getBoundingClientRect();
      const shown = it.el.isConnected && r.width + r.height > 0;
      it.box.style.display = it.n.style.display = shown ? 'block' : 'none';
      if (!shown) continue;
      Object.assign(it.box.style, { left: r.left - 2 + 'px', top: r.top - 2 + 'px', width: r.width + 4 + 'px', height: r.height + 4 + 'px' });
      Object.assign(it.n.style, { left: Math.max(2, r.left - 9) + 'px', top: Math.max(2, r.top - 9) + 'px' });
    }
  };
  const later = () => { if (!raf) raf = requestAnimationFrame(place); };
  place();
  addEventListener('scroll', later, true);
  addEventListener('resize', later);
  const timer = setInterval(later, 500);
  window.__pfMarks = { stop: () => { removeEventListener('scroll', later, true); removeEventListener('resize', later); clearInterval(timer); cancelAnimationFrame(raf); layer.remove(); delete window.__pfMarks; } };
})()`;
}

const ATTR_LABEL: Record<string, string> = {
  href: 'ссылка',
  src: 'src',
  alt: 'alt',
  placeholder: 'placeholder',
  'aria-label': 'aria-label',
  role: 'role',
  name: 'name',
  type: 'type',
  'data-testid': 'data-testid',
};

/** Адрес без протокола и хвостового «/» у корня: localhost:3000/pricing. */
function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/^([^/]+)\/$/, '$1');
}

/** Описание элемента для поля ввода чата: агент поймёт, о чём речь, и найдёт его в коде. */
export function formatPick(p: PickedElement): string {
  const head = `<${p.tag}${p.id ? `#${p.id}` : ''}${p.classes?.length ? '.' + p.classes.slice(0, 3).join('.') : ''}>`;
  const lines = [`Элемент на странице ${shortUrl(p.url)}: ${head}${p.text ? ` «${p.text}»` : ''}`];
  if (p.components?.length) lines.push(`- компонент: ${p.components.join(' ← ')}${p.source ? ` (${p.source})` : ''}`);
  else if (p.source) lines.push(`- файл: ${p.source}`);
  lines.push(`- селектор: ${p.selector}`);
  for (const [k, v] of Object.entries(p.attrs ?? {})) lines.push(`- ${ATTR_LABEL[k] ?? k}: ${v}`);
  lines.push(`- размер: ${p.width}×${p.height}`);
  return lines.join('\n');
}

/** Знак элемента в поле ввода: «⌖PrimaryButton «Продолжить»» — чип, а полное описание уходит агенту при отправке. */
export const PICK_MARK = '⌖';
/** Раздел с полными описаниями в конце сообщения: агент читает его, а пузырь сообщения прячет. */
export const PICKS_HEADER = '— Элементы со страницы —';

/** Полные описания выбранных элементов по их метке — до отправки сообщения (и для подсказки на чипе). */
const picked = new Map<string, string>();

/** Что это за элемент — по-человечески, как типы блоков в макете: «Кнопка», «Заголовок»… */
const KINDS: [RegExp, string][] = [
  [/^(button)$/, 'Кнопка'],
  [/^a$/, 'Ссылка'],
  [/^h[1-6]$/, 'Заголовок'],
  [/^(img|picture|svg|video|canvas)$/, 'Картинка'],
  [/^(input|textarea|select)$/, 'Поле'],
  [/^(p|span|label|strong|em|b|i|small)$/, 'Текст'],
  [/^(ul|ol)$/, 'Список'],
  [/^li$/, 'Пункт'],
  [/^nav$/, 'Меню'],
  [/^header$/, 'Шапка'],
  [/^footer$/, 'Подвал'],
  [/^form$/, 'Форма'],
  [/^table$/, 'Таблица'],
];
function kindOf(p: PickedElement): string {
  const role = p.attrs?.role;
  if (role === 'button') return 'Кнопка';
  if (role === 'link') return 'Ссылка';
  return KINDS.find(([re]) => re.test(p.tag))?.[1] ?? 'Блок';
}

/** Короткая метка, как у блока макета: компонент (или вид элемента) и начало видимого текста. */
export function pickLabel(p: PickedElement): string {
  const name = p.components?.at(-1) ?? kindOf(p);
  const text = (p.text ?? '').replace(/\s+/g, ' ').replace(/[«»]/g, '"').trim();
  return `${name}${text ? ` «${text.length > 16 ? `${text.slice(0, 15).trimEnd()}…` : text}»` : ''}`;
}

/** Элемент → токен для поля ввода; полное описание запоминаем до отправки. */
export function pickToken(p: PickedElement): string {
  const label = pickLabel(p);
  picked.set(label, formatPick(p));
  return `${PICK_MARK}${label}`;
}

/** Указатель с готовым описанием (блок макета и т. п.): токен для поля ввода, описание — агенту при отправке. */
export function refToken(label: string, full: string): string {
  picked.set(label, full);
  return `${PICK_MARK}${label}`;
}

/** Указатель в буфере обмена: ⌘C на блоке макета → ⌘V в поле чата вставляет его чипом. */
export interface ClipRef {
  label: string;
  full: string;
}
export function clipRef(text: string): ClipRef | null {
  return clipRefs(text)[0] ?? null;
}
/** Все указатели из буфера: несколько выделенных блоков — purpleflowRefs, один — purpleflowRef. */
export function clipRefs(text: string): ClipRef[] {
  if (!text.startsWith('{')) return [];
  const ok = (r: unknown): r is ClipRef => !!r && typeof (r as ClipRef).label === 'string' && typeof (r as ClipRef).full === 'string';
  try {
    const v = JSON.parse(text) as { purpleflowRef?: unknown; purpleflowRefs?: unknown };
    if (Array.isArray(v.purpleflowRefs)) return v.purpleflowRefs.filter(ok);
    return ok(v.purpleflowRef) ? [v.purpleflowRef] : [];
  } catch {
    return [];
  }
}

/** Токены элементов в тексте: «⌖Имя» и, если есть, « «текст»». */
export const PICK_RE = new RegExp(`${PICK_MARK}[^\\s«${PICK_MARK}]+(?: «[^»\\n]*»)?`, 'g');

/** Вставить токен в текст поля — в конец через пробел, курсор после: сразу дописать просьбу. */
export function insertPick(text: string, token: string): string {
  const before = text.replace(/\s+$/, '');
  return `${before ? `${before} ` : ''}${token} `;
}

/** Перед отправкой: к тексту с токенами — полные описания элементов, чтобы агент нашёл их в коде. */
export function expandPicks(text: string): string {
  const blocks: string[] = [];
  for (const m of new Set(text.match(PICK_RE) ?? [])) {
    const full = picked.get(m.slice(PICK_MARK.length));
    if (full) blocks.push(`${m}:\n${full}`);
  }
  return blocks.length ? `${text}\n\n${PICKS_HEADER}\n${blocks.join('\n\n')}` : text;
}

/** Отправленное сообщение: текст без раздела описаний и описания по меткам — для подсказки на чипе. */
export function splitPicks(text: string): { text: string; details: Map<string, string> } {
  const i = text.indexOf(`\n\n${PICKS_HEADER}\n`);
  if (i < 0) return { text, details: new Map() };
  const details = new Map<string, string>();
  for (const block of text.slice(i + PICKS_HEADER.length + 3).split(/\n\n(?=⌖)/)) {
    const nl = block.indexOf(':\n');
    if (block.startsWith(PICK_MARK) && nl > 0) details.set(block.slice(PICK_MARK.length, nl), block.slice(nl + 2));
  }
  return { text: text.slice(0, i), details };
}
