// Сессии доски в main-процессе: живая доска .canvas на файл (CanvasHost).
//
// Доска одна на файл, сколько бы сессий её ни открыли: правки окна — пачками операций (app/src/shared/canvas.ts),
// по одной, в порядке прихода. Окна получают применённые операции и держат свою копию.
// Сохранение — само, через 500 мс после последней пачки, атомарно и в формате исходного файла (чистые диффы в git).
// Свои записи не считаются правкой снаружи; правка снаружи (Obsidian, git pull) раздаётся окнам целиком.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, ipcMain, type WebContents } from 'electron';
import { boardSurface, staleNodes, surfaceMarkdown, type ChatUiSurface } from '@purpleflow/core';
import {
  applyOps,
  canvasFormat,
  CanvasOpError,
  parseCanvas,
  relPath,
  stringifyCanvas,
  touchedIds,
  type CanvasDoc,
  type CanvasFormat,
  type CanvasOp,
} from '../shared/canvas';
import { featuresOfOps } from '../shared/usage-events';
import { recordFeature } from './usage-events';

interface Batch {
  id: string;
  session: string;
  by: 'human' | 'agent';
  applied: CanvasOp[];
  inverse: CanvasOp[];
  version: number;
  touched: string[];
  /** Ход агента: его правки — одна запись в отмене сессии. */
  turn?: string;
}

interface Live {
  file: string;
  doc: CanvasDoc;
  format: CanvasFormat;
  version: number;
  /** Отмена и повтор правок человека — по сессиям; новая правка сессии очищает её повтор. */
  undo: Map<string, Batch[]>;
  redo: Map<string, Batch[]>;
  /** Текст, который записали мы сами (или прочли): событие fs.watch от своей записи не считается правкой снаружи. */
  lastText: string;
  saveTimer: NodeJS.Timeout | null;
  watcher: fs.FSWatcher | null;
  refs: number;
}

export type CanvasEvent =
  | {
      type: 'ops';
      file: string;
      version: number;
      batch: { id: string; session: string; by: 'human' | 'agent'; applied: CanvasOp[]; touched: string[] };
    }
  | { type: 'reset'; file: string; version: number; doc: CanvasDoc; reason: 'external' | 'undo' }
  | { type: 'error'; file: string; error: string }
  /** Файл на диске совпадает с доской в памяти (записали или нечего было писать). */
  | { type: 'saved'; file: string; version: number };

const SAVE_DELAY = 500;
const UNDO_MAX = 200;

const docs = new Map<string, Live>();
let getWin: () => WebContents | null = () => null;
const emit = (e: CanvasEvent) => getWin()?.send('canvas:event', e);

function load(file: string): Live {
  const cur = docs.get(file);
  if (cur) return cur;
  if (!file.toLowerCase().endsWith('.canvas')) throw new Error('Доска — файл .canvas');
  const text = fs.readFileSync(file, 'utf8');
  const live: Live = {
    file,
    doc: parseCanvas(text),
    format: canvasFormat(text),
    version: 0,
    undo: new Map(),
    redo: new Map(),
    lastText: text,
    saveTimer: null,
    watcher: null,
    refs: 0,
  };
  watch(live);
  docs.set(file, live);
  return live;
}

/** Записать сейчас (атомарно: временный файл и rename). Ошибка — окну, правки остаются в памяти; false. */
function save(live: Live): boolean {
  if (live.saveTimer) clearTimeout(live.saveTimer);
  live.saveTimer = null;
  const text = stringifyCanvas(live.doc, live.format);
  if (text === live.lastText) {
    emit({ type: 'saved', file: live.file, version: live.version });
    return true;
  }
  const tmp = `${live.file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, live.file);
    live.lastText = text;
    emit({ type: 'saved', file: live.file, version: live.version });
    return true;
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* временного файла могло и не быть */
    }
    emit({ type: 'error', file: live.file, error: `Не удалось сохранить доску: ${e instanceof Error ? e.message : String(e)}` });
    return false;
  }
}
function scheduleSave(live: Live) {
  if (live.saveTimer) clearTimeout(live.saveTimer);
  live.saveTimer = setTimeout(() => save(live), SAVE_DELAY);
}

function watch(live: Live) {
  let timer: NodeJS.Timeout | null = null;
  const check = () => {
    let text: string;
    try {
      text = fs.readFileSync(live.file, 'utf8');
    } catch {
      return; // удалили — окно узнает при перечитывании
    }
    if (text === live.lastText) return;
    // Своя правка ещё не записана — она новее: запишем её поверх, как только истечёт задержка.
    if (live.saveTimer) return;
    let doc: CanvasDoc;
    try {
      doc = parseCanvas(text);
    } catch {
      return; // файл дописывается или сломан — дождёмся следующего события
    }
    live.doc = doc;
    live.format = canvasFormat(text);
    live.lastText = text;
    live.version++;
    // Отмена прошлых правок поверх чужого файла применялась бы к другой доске — история обнуляется.
    live.undo.clear();
    live.redo.clear();
    emit({ type: 'reset', file: live.file, version: live.version, doc, reason: 'external' });
  };
  try {
    // За папкой, а не за файлом: атомарная запись (своя, Obsidian, git) подменяет файл через rename.
    const name = path.basename(live.file);
    live.watcher = fs.watch(path.dirname(live.file), (_ev, f) => {
      if (f && f.toString() !== name) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(check, 250);
    });
  } catch {
    live.watcher = null;
  }
}

/** Пачка операций сессии: целиком или никак. */
/** Доска как она сейчас (живая, с несохранёнными правками) — для MCP агента. */
export function liveDoc(file: string): CanvasDoc {
  return load(file).doc;
}

export function applyBatch(file: string, o: { session: string; by: 'human' | 'agent'; ops: CanvasOp[]; turn?: string }): Batch {
  const live = load(file);
  if (!o.ops.length) throw new CanvasOpError('Пустая пачка');
  const { applied, inverse } = applyOps(live.doc, o.ops);
  live.version++;
  const batch: Batch = {
    id: crypto.randomUUID(),
    session: o.session,
    by: o.by,
    applied,
    inverse,
    version: live.version,
    touched: touchedIds(applied),
    ...(o.turn ? { turn: o.turn } : {}),
  };
  // В отмену сессии — и правки агента этой сессии: ⌘Z в окне отменяет ход агента (весь — одной записью).
  {
    const stack = live.undo.get(o.session) ?? [];
    const top = stack[stack.length - 1];
    if (o.by === 'agent' && o.turn && top?.by === 'agent' && top.turn === o.turn) {
      top.applied = [...top.applied, ...batch.applied];
      top.inverse = [...batch.inverse, ...top.inverse];
      top.touched = [...new Set([...top.touched, ...batch.touched])];
      top.version = batch.version;
    } else stack.push(batch);
    if (stack.length > UNDO_MAX) stack.shift();
    live.undo.set(o.session, stack);
    live.redo.delete(o.session);
  }
  scheduleSave(live);
  const { inverse: _drop, ...pub } = batch;
  void _drop;
  emit({ type: 'ops', file, version: live.version, batch: pub });
  return batch;
}

/** ⌘Z: последняя правка человека этой сессии. Чужие правки поверх неё могли сделать отмену невозможной — тогда ok: false. */
export function undo(file: string, session: string): { ok: boolean; version: number } {
  const live = load(file);
  const stack = live.undo.get(session) ?? [];
  const b = stack.pop();
  if (!b) return { ok: false, version: live.version };
  try {
    applyOps(live.doc, b.inverse);
  } catch {
    // Ноду, которую правка трогала, уже удалили — отменить нечего; дальше по стеку не идём, чтобы не отменять вслепую.
    return { ok: false, version: live.version };
  }
  live.redo.set(session, [...(live.redo.get(session) ?? []), b]);
  live.version++;
  scheduleSave(live);
  emit({ type: 'reset', file, version: live.version, doc: live.doc, reason: 'undo' });
  return { ok: true, version: live.version };
}

/** ⇧⌘Z: повторить последнюю отменённую правку — новой пачкой. */
export function redo(file: string, session: string): { ok: boolean; version: number } {
  const live = load(file);
  const stack = live.redo.get(session) ?? [];
  const b = stack.pop();
  if (!b) return { ok: false, version: live.version };
  const kept = [...stack];
  try {
    const next = applyBatch(file, { session, by: 'human', ops: b.applied });
    live.redo.set(session, kept); // applyBatch очистил повтор — возвращаем оставшееся
    return { ok: true, version: next.version };
  } catch {
    live.redo.set(session, kept);
    return { ok: false, version: live.version };
  }
}

/** Записать всё отложенное — перед выходом из приложения. */
export function flushCanvases() {
  for (const live of docs.values()) if (live.saveTimer) save(live);
}

// ——— Файлы нод ———

/**
 * Где на диске файл ноды: сначала относительно папки доски, затем от корня проекта (так пишет пути Obsidian).
 * null — файла нет.
 */
export function resolveRef(canvasFile: string, ref: string, root?: string): string | null {
  if (!ref) return null;
  const tries = [path.resolve(path.dirname(canvasFile), ref), ...(root ? [path.resolve(root, ref)] : [])];
  return tries.find((p) => fs.existsSync(p)) ?? null;
}

/**
 * Пути для нод по файлам с диска: внутри папки доски или проекта — ссылка на месте, снаружи (из Finder) — копия
 * в «<имя доски>.assets/» рядом с доской. Папка — её файлы (без скрытых), по одному уровню.
 */
export function importFiles(canvasFile: string, abs: string[], root?: string): { file: string; dir?: string }[] {
  const dir = path.dirname(canvasFile);
  const within = (p: string, base: string) => p === base || p.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
  const assets = path.join(dir, `${path.basename(canvasFile, path.extname(canvasFile))}.assets`);
  const place = (p: string): string => {
    if (within(p, dir) || (root && within(p, root))) return p;
    fs.mkdirSync(assets, { recursive: true });
    const ext = path.extname(p);
    const base = path.basename(p, ext);
    let target = path.join(assets, path.basename(p));
    for (let i = 2; fs.existsSync(target); i++) target = path.join(assets, `${base}-${i}${ext}`);
    fs.copyFileSync(p, target);
    return target;
  };
  const out: { file: string; dir?: string }[] = [];
  for (const p of abs) {
    const st = fs.statSync(p, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isDirectory()) {
      const label = path.basename(p);
      for (const name of fs.readdirSync(p).sort()) {
        if (name.startsWith('.')) continue;
        const f = path.join(p, name);
        if (fs.statSync(f, { throwIfNoEntry: false })?.isFile()) out.push({ file: relPath(dir, place(f)), dir: label });
      }
    } else if (st.isFile()) out.push({ file: relPath(dir, place(p)) });
  }
  return out;
}

/** Новый документ .md рядом с доской: имя свободное («Документ.md», «Документ 2.md»…). Путь — от папки доски. */
function newDocument(canvasFile: string, name: string): string {
  const dir = path.dirname(canvasFile);
  const clean = name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Документ';
  let target = path.join(dir, `${clean}.md`);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${clean} ${i}.md`);
  fs.writeFileSync(target, `# ${clean}\n\n`);
  return relPath(dir, target);
}

// ——— Документы на доске (DocHost) ———
//
// Открытые в нодах документы .md: один живой текст на путь, пока он открыт хоть в одной ноде. Окно правит
// текст и сохраняет его через doc:save (с хэшем версии, поверх которой правило: файл с тех пор изменили —
// конфликт, а не затирание). Правка снаружи (агент через Edit/Write, git, другой редактор) раздаётся окну.

interface OpenDoc {
  file: string;
  /** Последний текст на диске, который мы знаем (прочли или записали сами). */
  text: string;
  watcher: fs.FSWatcher | null;
  refs: number;
}
const openDocs = new Map<string, OpenDoc>();
const hashOf = (t: string) => crypto.createHash('sha1').update(t).digest('hex');

function watchDoc(d: OpenDoc) {
  let timer: NodeJS.Timeout | null = null;
  const name = path.basename(d.file);
  try {
    d.watcher = fs.watch(path.dirname(d.file), (_ev, f) => {
      if (f && f.toString() !== name) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        let text: string;
        try {
          text = fs.readFileSync(d.file, 'utf8');
        } catch {
          return;
        }
        if (text === d.text) return;
        d.text = text;
        getWin()?.send('canvas:doc', { file: d.file, text, hash: hashOf(text) });
      }, 150);
    });
  } catch {
    d.watcher = null;
  }
}

function docOpen(file: string): { text: string; hash: string } {
  if (!/\.(md|markdown)$/i.test(file)) throw new Error('Документ — файл .md');
  let d = openDocs.get(file);
  if (!d) {
    d = { file, text: fs.readFileSync(file, 'utf8'), watcher: null, refs: 0 };
    watchDoc(d);
    openDocs.set(file, d);
  } else {
    // Пока никто не держал — могли поменять: читаем заново.
    try {
      d.text = fs.readFileSync(file, 'utf8');
    } catch {
      /* удалён — оставим известное */
    }
  }
  d.refs++;
  return { text: d.text, hash: hashOf(d.text) };
}
function docClose(file: string) {
  const d = openDocs.get(file);
  if (!d) return;
  d.refs = Math.max(0, d.refs - 1);
  if (d.refs) return;
  d.watcher?.close();
  openDocs.delete(file);
}
/** Записать, если на диске та версия, поверх которой правили (base); иначе — конфликт с текстом с диска. */
export function docSave(file: string, text: string, base: string): { ok: true; hash: string } | { ok: false; text: string; hash: string } {
  let disk: string | null = null;
  try {
    disk = fs.readFileSync(file, 'utf8');
  } catch {
    /* файла нет — создадим */
  }
  if (disk !== null && hashOf(disk) !== base && disk !== text) return { ok: false, text: disk, hash: hashOf(disk) };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  const d = openDocs.get(file);
  if (d) d.text = text;
  return { ok: true, hash: hashOf(text) };
}

// ——— Комментарии к документам ———
// В данных приложения (а не рядом с файлом): заметки человека к документу, git их не видит.

export interface DocComment {
  id: string;
  /** Выделенный текст, к которому комментарий. */
  quote: string;
  /** Строка начала блока в исходнике (1…), где была цитата. */
  line: number;
  text: string;
  at: string;
  /** Отправлен агенту кнопкой «Исправить по комментариям». */
  sent?: string;
  resolved?: boolean;
}
const commentsFile = (file: string) =>
  path.join(
    app.getPath('userData'),
    'data',
    'canvas-comments',
    `${crypto.createHash('sha1').update(file).digest('hex').slice(0, 20)}.json`,
  );
function commentsGet(file: string): DocComment[] {
  try {
    const v = JSON.parse(fs.readFileSync(commentsFile(file), 'utf8')) as { file: string; comments: DocComment[] };
    return v.file === file && Array.isArray(v.comments) ? v.comments : [];
  } catch {
    return [];
  }
}
function commentsSet(file: string, comments: DocComment[]): DocComment[] {
  const f = commentsFile(file);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (!comments.length) fs.rmSync(f, { force: true });
  else {
    const tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ file, comments }, null, 2));
    fs.renameSync(tmp, f);
  }
  getWin()?.send('canvas:comments', { file, comments });
  return comments;
}

/** Переименовать документ в той же папке: комментарии переезжают с ним. Возвращает новый путь. */
export function docRename(file: string, name: string): string {
  let base = name.trim().replace(/[\\/:]/g, '-');
  if (!base || base === '.md') throw new Error('Пустое название');
  if (!/\.(md|markdown)$/i.test(base)) base += '.md';
  const next = path.join(path.dirname(file), base);
  if (next === file) return file;
  // Только регистр поменяли — на macOS это тот же файл, его можно.
  if (fs.existsSync(next) && next.toLowerCase() !== file.toLowerCase()) throw new Error(`Файл «${base}» уже есть рядом`);
  fs.renameSync(file, next);
  const notes = commentsGet(file);
  if (notes.length) {
    commentsSet(next, notes);
    commentsSet(file, []);
  }
  return next;
}

// ——— IPC окна ———

export function registerCanvasIpc(win: () => WebContents | null) {
  getWin = win;
  ipcMain.handle('canvas:open', (_e, file: string) => {
    const live = load(file);
    live.refs++;
    return { doc: live.doc, version: live.version };
  });
  /** Доска без живого документа — для превью в списках: файл не держится открытым. */
  ipcMain.handle('canvas:peek', (_e, file: string) => {
    const live = docs.get(file);
    if (live) return live.doc;
    try {
      return parseCanvas(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  });
  ipcMain.handle('canvas:close', (_e, file: string) => {
    const live = docs.get(file);
    if (!live) return;
    live.refs = Math.max(0, live.refs - 1);
    if (live.refs) return;
    save(live);
    live.watcher?.close();
    docs.delete(file);
  });
  /** «Сохранить» (⌘S): записать сейчас, не дожидаясь задержки. */
  ipcMain.handle('canvas:save', (_e, file: string) => {
    const live = docs.get(file);
    return live ? save(live) : true;
  });
  ipcMain.handle('canvas:apply', (_e, file: string, session: string, ops: CanvasOp[]) => {
    const b = applyBatch(file, { session, by: 'human', ops });
    recordFeature(...featuresOfOps(ops));
    return { version: b.version };
  });
  ipcMain.handle('canvas:undo', (_e, file: string, session: string) => undo(file, session));
  ipcMain.handle('canvas:redo', (_e, file: string, session: string) => redo(file, session));
  ipcMain.handle('canvas:resolve', (_e, file: string, refs: string[], root?: string) => refs.map((r) => resolveRef(file, r, root)));
  ipcMain.handle('canvas:import', (_e, file: string, abs: string[], root?: string) => importFiles(file, abs, root));
  ipcMain.handle('canvas:new-doc', (_e, file: string, name: string) => newDocument(file, name));
  ipcMain.handle('canvas:doc-open', (_e, file: string) => docOpen(file));
  ipcMain.handle('canvas:doc-close', (_e, file: string) => docClose(file));
  ipcMain.handle('canvas:doc-save', (_e, file: string, text: string, base: string) => docSave(file, text, base));
  // Карточка из чата → нода доски: без кнопок и форм, с markdown-копией в text; null — класть нечего.
  ipcMain.handle('canvas:card', (_e, surface: ChatUiSurface) => {
    const s = boardSurface(surface);
    return s ? { surface: s, text: surfaceMarkdown(s) } : null;
  });
  ipcMain.handle('canvas:stale', (_e, file: string, root?: string) => staleNodes(load(file).doc, file, root));
  ipcMain.handle('canvas:doc-rename', (_e, file: string, name: string) => docRename(file, name));
  ipcMain.handle('canvas:comments-get', (_e, file: string) => commentsGet(file));
  ipcMain.handle('canvas:comments-set', (_e, file: string, comments: DocComment[]) => {
    if (comments.length) recordFeature('canvas_doc_comment');
    return commentsSet(file, comments);
  });
}
