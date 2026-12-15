// Сессии дизайна в main-процессе: живой документ .pen на файл (DesignHost) и MCP-сервер для агента.
//
// Документ один на файл, сколько бы сессий его ни открыли: правки человека (окно) и агента (MCP) — операциями
// над исходным JSON, по одной пачке, в порядке прихода. Окна получают применённые операции и держат свою копию.
// Файл сохраняет только хозяин (атомарно, в формате исходного), правки снаружи (git pull, редактор) подхватываются.
//
// MCP: http://127.0.0.1:<порт>/mcp/<чат>/<ход>/<файл>/<подпись> — путь подписан ключом запуска, ядро строит его
// само (core/src/designbridge.ts); «ход» — id ответа агента: по нему отменяются все правки этого хода.
import { ScoutWatch } from './designScout';
import { briefTool } from './mcpBrief';
import { patchFailed, rememberFailed, runScript, updateFailed } from './designExec';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { BrowserWindow, app, clipboard, dialog, ipcMain, type WebContents } from 'electron';
import { nodesFromClipboard } from '../../../design/src/clipboard';
import { fixOps, lintDesign, rawValues, tokensForLint } from '../../../design/src/lint';
import { tokenSet, tokensCss, tokensJson, tokensTailwind } from '../../../design/src/codegen';
import { ELEMENTS_SNIPPET, type ElementsResult } from '../../../design/src/compareElements';
import type { PenFile } from '../../../design/src/types';
import { normalizePen, pagesOf } from '../../../design/src/pages';
import { detachOps, instanceNode, makeComponentOps, toLibraryOps, unmakeComponentOps } from '../../../design/src/components';
import { cloneOps, styleDigest } from '../../../design/src/inspect';
import { findRepeats, replaceWithInstanceOps } from '../../../design/src/repeats';
import { applyOps, OpError, penFormat, stringifyPen, touched, type DesignOp, type RawNode, type RawPen } from '../../../design/src/ops';
import { recordAgentTool, recordFeature } from './usage-events';

export interface Batch {
  id: string;
  session: string;
  by: 'human' | 'agent';
  /** Ход агента (id ответа в чате) — для «Отменить ход». */
  turn?: string;
  applied: DesignOp[];
  inverse: DesignOp[];
  version: number;
  touched: string[];
  undone?: boolean;
}

interface Live {
  file: string;
  raw: RawPen;
  format: { indent: number | string; newline: boolean };
  version: number;
  /** Версия, на которой узел (корневой id) менялся в последний раз — конфликт при отмене. */
  nodeVersion: Map<string, number>;
  history: Batch[];
  /** Отменённые правки человека по сессиям — для повтора (⇧⌘Z); новая правка сессии его очищает. */
  redo: Map<string, Batch[]>;
  /** Сколько пачек журнала уже на диске: «Не сохранять» выкидывает остальные (иначе отмена потом откатывала бы несуществующее). */
  savedHistory: number;
  draftTimer: NodeJS.Timeout | null;
  /** Текст, который записали мы сами: событие fs.watch от своей записи не считается правкой снаружи. */
  lastText: string;
  watcher: fs.FSWatcher | null;
  refs: number;
  /**
   * Записан ли документ на диск. Автосохранения нет — только «Сохранить» (⌘S): saved — как на диске, dirty — есть
   * несохранённые правки, error — запись не удалась, conflict — файл изменили снаружи поверх несохранённого.
   */
  saveState: SaveState;
  saveError: string | null;
  /** Номер загрузки: файл закрыли и открыли снова — версии начинаются заново, а номер другой. */
  gen: number;
}
let loads = 0;
export type SaveState = 'saved' | 'dirty' | 'error' | 'conflict';

export type DesignEvent =
  | { type: 'ops'; file: string; version: number; batch: Omit<Batch, 'inverse'> }
  | { type: 'reset'; file: string; version: number; raw: RawPen; reason: 'external' | 'undo' }
  /** Агент взялся за узлы (смотрит или правит) — окно показывает его курсор и подсветку. */
  | { type: 'focus'; file: string; session: string; paths: string[]; edit: boolean };

const docs = new Map<string, Live>();
let getWin: () => WebContents | null = () => null;
const emit = (e: DesignEvent) => getWin()?.send('design:event', e);

const historyFile = (file: string) =>
  path.join(app.getPath('userData'), 'data', 'designs', `${crypto.createHash('sha1').update(file).digest('hex').slice(0, 16)}.jsonl`);

/** Черновик несохранённого: правки переживают перезапуск, а сам файл меняется только по «Сохранить». */
const draftFile = (file: string) => historyFile(file).replace(/\.jsonl$/, '.draft.json');
const sha = (text: string) => crypto.createHash('sha1').update(text).digest('hex');
interface Draft {
  /** хэш файла на диске, поверх которого правки: файл с тех пор менялся — конфликт */
  base: string;
  /** несохранённые пачки журнала (по id) — «Выбросить» уберёт их из журнала */
  unsaved: string[];
  raw: RawPen;
}

function load(file: string): Live {
  const cur = docs.get(file);
  if (cur) return cur;
  if (!file.toLowerCase().endsWith('.pen')) throw new Error('Макет — файл .pen');
  const text = fs.readFileSync(file, 'utf8');
  const raw = normalizePen(JSON.parse(text) as RawPen);
  if (!Array.isArray(raw.children)) throw new Error('Это не макет .pen: нет children');
  const live: Live = {
    file,
    raw,
    format: penFormat(text),
    version: 0,
    nodeVersion: new Map(),
    history: [],
    redo: new Map(),
    savedHistory: 0,
    draftTimer: null,
    lastText: text,
    watcher: null,
    refs: 0,
    saveState: 'saved',
    saveError: null,
    gen: ++loads,
  };
  live.history = readHistory(file);
  live.savedHistory = live.history.length;
  restoreDraft(live);
  watch(live);
  docs.set(file, live);
  return live;
}

/** Журнал пачек (ходы агента переживают перезапуск: «Отменить ход» работает и потом). */
function readHistory(file: string): Batch[] {
  try {
    return fs
      .readFileSync(historyFile(file), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Batch)
      .slice(-500)
      .map((b) => ({ ...b, version: -1 })); // версии прошлого запуска не сравнимы с нынешними
  } catch {
    return [];
  }
}
function appendHistory(file: string, b: Batch) {
  try {
    fs.mkdirSync(path.dirname(historyFile(file)), { recursive: true });
    fs.appendFileSync(historyFile(file), `${JSON.stringify(b)}\n`);
  } catch {
    /* журнал — удобство, не обязанность */
  }
}

/** Черновик прошлого запуска — поверх файла: несохранённые правки на месте, файл не тронут. */
function restoreDraft(live: Live) {
  let d: Draft;
  try {
    d = JSON.parse(fs.readFileSync(draftFile(live.file), 'utf8')) as Draft;
  } catch {
    return;
  }
  if (!d?.raw || !Array.isArray(d.raw.children)) return;
  live.raw = d.raw;
  const unsaved = new Set(d.unsaved ?? []);
  const first = live.history.findIndex((b) => unsaved.has(b.id));
  live.savedHistory = first < 0 ? live.history.length : first;
  live.saveState = d.base === sha(live.lastText) ? 'dirty' : 'conflict';
  live.saveError = live.saveState === 'conflict' ? 'Файл изменили снаружи, а здесь есть несохранённые правки' : null;
}
/** Записать черновик сейчас (выход, отложенная запись после правок). */
function writeDraft(live: Live) {
  if (live.draftTimer) clearTimeout(live.draftTimer);
  live.draftTimer = null;
  if (live.saveState === 'saved') return;
  const d: Draft = { base: sha(live.lastText), unsaved: live.history.slice(live.savedHistory).map((b) => b.id), raw: live.raw };
  try {
    fs.mkdirSync(path.dirname(draftFile(live.file)), { recursive: true });
    const tmp = `${draftFile(live.file)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(d));
    fs.renameSync(tmp, draftFile(live.file));
  } catch {
    /* черновик — страховка, не обязанность */
  }
}
function scheduleDraft(live: Live) {
  if (live.draftTimer) clearTimeout(live.draftTimer);
  live.draftTimer = setTimeout(() => writeDraft(live), 1500);
}
function removeDraft(live: Live) {
  if (live.draftTimer) clearTimeout(live.draftTimer);
  live.draftTimer = null;
  try {
    fs.rmSync(draftFile(live.file), { force: true });
  } catch {
    /* нет — и хорошо */
  }
}

/** Состояние записи — окну: в шапке сессии «Сохранено / Не сохранено» и кнопка «Сохранить». */
function setSaveState(live: Live, state: SaveState, error: string | null = null) {
  if (live.saveState === state && live.saveError === error) return;
  live.saveState = state;
  live.saveError = error;
  getWin()?.send('design:save-state', { file: live.file, state, error });
}
/** Правка в памяти — на диск только по «Сохранить». Конфликт с файлом снаружи остаётся конфликтом до решения. */
function markDirty(live: Live) {
  if (live.saveState === 'saved') setSaveState(live, 'dirty');
  scheduleDraft(live);
}
/** Записать на диск (атомарно). Не бросает: ошибка записи — в состоянии, правки остаются в памяти. */
function save(live: Live): boolean {
  const text = stringifyPen(live.raw, live.format);
  if (text !== live.lastText) {
    const tmp = `${live.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, live.file);
    } catch (e) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* временного файла могло и не быть */
      }
      setSaveState(live, 'error', e instanceof Error ? e.message : String(e));
      return false;
    }
    live.lastText = text;
  }
  live.savedHistory = live.history.length;
  removeDraft(live);
  setSaveState(live, 'saved');
  return true;
}
/** Выбросить несохранённое: документ — снова как на диске, пачки после сохранения — из журнала. */
function revert(live: Live): void {
  let text: string;
  try {
    text = fs.readFileSync(live.file, 'utf8');
  } catch (e) {
    setSaveState(live, 'error', e instanceof Error ? e.message : String(e));
    return;
  }
  const raw = normalizePen(JSON.parse(text) as RawPen);
  if (!Array.isArray(raw.children)) throw new Error('Это не макет .pen: нет children');
  dropUnsaved(live);
  removeDraft(live);
  live.raw = raw;
  live.format = penFormat(text);
  live.lastText = text;
  live.version++;
  for (const n of raw.children) if (n.id) live.nodeVersion.set(n.id, live.version);
  setSaveState(live, 'saved');
  emit({ type: 'reset', file: live.file, version: live.version, raw, reason: 'external' });
}
/** Пачки журнала, которых нет на диске, — прочь (из памяти и из файла журнала). */
function dropUnsaved(live: Live) {
  if (live.history.length === live.savedHistory) return;
  live.history = live.history.slice(0, live.savedHistory);
  live.redo.clear();
  try {
    fs.writeFileSync(historyFile(live.file), live.history.map((b) => `${JSON.stringify(b)}\n`).join(''));
  } catch {
    /* журнал — удобство, не обязанность */
  }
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
    try {
      const raw = normalizePen(JSON.parse(text) as RawPen);
      if (!Array.isArray(raw.children)) return;
      // Несохранённое не затираем: пусть человек решит — «Сохранить» перезапишет файл, «Взять с диска» возьмёт его.
      if (live.saveState !== 'saved') {
        setSaveState(live, 'conflict', 'Файл изменили снаружи, а здесь есть несохранённые правки');
        writeDraft(live);
        return;
      }
      live.raw = raw;
      live.format = penFormat(text);
      live.lastText = text;
      live.version++;
      for (const n of raw.children) if (n.id) live.nodeVersion.set(n.id, live.version);
      emit({ type: 'reset', file: live.file, version: live.version, raw, reason: 'external' });
    } catch {
      /* файл дописывается — дождёмся следующего события */
    }
  };
  try {
    // Следим за папкой, а не за файлом: атомарная запись (своя и редакторов, git) подменяет файл через rename,
    // и наблюдение за самим файлом после первой записи смотрело бы на удалённый.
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

/** Пачка операций сессии; by — человек или агент. Ошибка — документ не меняется. */
export function applyBatch(file: string, o: { session: string; by: 'human' | 'agent'; turn?: string; ops: DesignOp[] }): Batch {
  const live = load(file);
  if (!o.ops.length) throw new OpError('Пустая пачка');
  const { applied, inverse } = applyOps(live.raw, o.ops);
  return recordApplied(file, { ...o, applied, inverse });
}

/**
 * Записать пачку, уже применённую к макету (скрипт design_execute правит макет по ходу): версия, история, событие
 * окнам. Одна пачка — одна правка в истории и один ⌘Z.
 */
export function recordApplied(
  file: string,
  o: { session: string; by: 'human' | 'agent'; turn?: string; applied: DesignOp[]; inverse: DesignOp[] },
): Batch {
  const live = load(file);
  const { applied, inverse } = o;
  live.version++;
  const ids = [...new Set(applied.flatMap(touched))];
  for (const id of ids) live.nodeVersion.set(id, live.version);
  const batch: Batch = {
    id: crypto.randomUUID(),
    session: o.session,
    by: o.by,
    ...(o.turn ? { turn: o.turn } : {}),
    applied,
    inverse,
    version: live.version,
    touched: ids,
  };
  live.history.push(batch);
  if (o.by === 'human') live.redo.delete(o.session);
  appendHistory(file, batch);
  markDirty(live);
  const { inverse: _drop, ...pub } = batch;
  void _drop;
  emit({ type: 'ops', file, version: live.version, batch: pub });
  return batch;
}

/**
 * Отменить пачки сессии: ход агента (turn) или последнюю правку человека. Если те же узлы с тех пор менял кто-то ещё —
 * без force не отменяет, а возвращает их список.
 */
export function undo(
  file: string,
  o: { session: string; turn?: string; force?: boolean },
): { ok: true; version: number } | { ok: false; conflicts: string[]; nothing?: boolean } {
  const live = load(file);
  const mine = o.turn
    ? live.history.filter((b) => !b.undone && b.session === o.session && b.turn === o.turn)
    : (() => {
        const last = [...live.history].reverse().find((b) => !b.undone && b.session === o.session && b.by === 'human');
        return last ? [last] : [];
      })();
  if (!mine.length) return { ok: false, conflicts: [], nothing: true };
  const set = new Set(mine);
  const after = live.history.filter((b) => !b.undone && !set.has(b) && b.version > Math.min(...mine.map((m) => m.version)));
  const conflicts = [...new Set(mine.flatMap((b) => b.touched).filter((id) => after.some((a) => a.touched.includes(id))))];
  if (conflicts.length && !o.force) return { ok: false, conflicts };
  for (const b of [...mine].reverse()) {
    try {
      applyOps(live.raw, b.inverse);
    } catch {
      /* часть уже изменена другими — отменяем, что можно */
    }
    b.undone = true;
  }
  if (!o.turn) live.redo.set(o.session, [...(live.redo.get(o.session) ?? []), ...mine]);
  live.version++;
  markDirty(live);
  emit({ type: 'reset', file, version: live.version, raw: live.raw, reason: 'undo' });
  return { ok: true, version: live.version };
}

/** Повторить последнюю отменённую правку человека сессии — новой пачкой. */
export function redo(file: string, session: string): { ok: boolean; version: number } {
  const live = load(file);
  const stack = live.redo.get(session) ?? [];
  const b = stack.pop();
  if (!b) return { ok: false, version: live.version };
  const kept = [...stack];
  const next = applyBatch(file, { session, by: 'human', ops: b.applied });
  live.redo.set(session, kept); // applyBatch очистил повтор — возвращаем оставшееся
  return { ok: true, version: next.version };
}

/** Есть ли у хода агента правки (для кнопки «Отменить правки» под ответом). */
export const turnEdits = (file: string, session: string): string[] => {
  const live = docs.get(file) ?? (fs.existsSync(file) ? load(file) : null);
  return live ? [...new Set(live.history.filter((b) => !b.undone && b.session === session && b.turn).map((b) => b.turn!))] : [];
};

// ——— IPC окна ———

export function registerDesignIpc(win: () => WebContents | null) {
  getWin = win;
  ipcMain.handle('design:open', (_e, file: string) => {
    const live = load(file);
    live.refs++;
    return { raw: live.raw, version: live.version };
  });
  ipcMain.handle('design:save-state', (_e, file: string) => {
    const live = docs.get(file);
    return live ? { state: live.saveState, error: live.saveError } : { state: 'saved', error: null };
  });
  // «Сохранить» и ⌘S — единственный путь на диск.
  ipcMain.handle('design:save', (_e, file: string) => {
    const live = docs.get(file);
    if (!live) return { state: 'saved', error: null };
    save(live);
    return { state: live.saveState, error: live.saveError };
  });
  // «Не сохранять» / «Взять с диска»: несохранённое — прочь, документ — как на диске.
  ipcMain.handle('design:revert', (_e, file: string) => {
    const live = docs.get(file);
    if (!live) return { state: 'saved', error: null };
    revert(live);
    return { state: live.saveState, error: live.saveError };
  });
  ipcMain.handle('design:close', (_e, file: string) => {
    const live = docs.get(file);
    if (!live) return;
    live.refs = Math.max(0, live.refs - 1);
    // С несохранённым документ остаётся в памяти: вернётесь в сессию — правки на месте, при выходе спросим.
    if (!live.refs && live.saveState !== 'saved') writeDraft(live);
    if (!live.refs && live.saveState === 'saved') {
      live.watcher?.close();
      docs.delete(file);
    }
  });
  ipcMain.handle('design:apply', (_e, file: string, session: string, ops: DesignOp[]) => {
    const b = applyBatch(file, { session, by: 'human', ops });
    recordFeature('design_edit');
    return { version: b.version, applied: b.applied };
  });
  ipcMain.handle('design:undo', (_e, file: string, o: { session: string; turn?: string; force?: boolean }) => undo(file, o));
  ipcMain.handle('design:thumb', (_e, file: string) => thumb(file));
  ipcMain.handle('design:add-image', (_e, file: string, image: string) => addImage(file, image));
  ipcMain.handle('design:pick-image', async (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    const opts = {
      title: 'Картинка',
      properties: ['openFile' as const],
      filters: [{ name: 'Картинки', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif'] }],
    };
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : r.filePaths[0];
  });
  // Вставка из Pen и Figma: их буфер — HTML с упакованными узлами; разбор здесь (схеме Figma нужен eval, в окне его нет).
  ipcMain.handle('design:clipboard', async () => {
    try {
      for (const item of await clipboard.read()) {
        if (!item.types.includes('text/html')) continue;
        const r = nodesFromClipboard(await (await item.getType('text/html')).text());
        if (r) return r;
      }
      return null;
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  });
  // Общая дизайн-система — библиотека .lib.pen рядом с макетом (как у Pen): какие есть в папке и создать новую.
  // Токены для кода: CSS-переменные, тема Tailwind или JSON — в файл, который выберет человек (по умолчанию — проект).
  ipcMain.handle('design:export-tokens', async (e, file: string, format: string, dir?: string) => {
    const live = load(file);
    const imports: Record<string, PenFile> = {};
    for (const [alias, f] of libraries(file, live.raw))
      try {
        imports[alias] = load(f).raw as unknown as PenFile;
      } catch {
        /* системы нет — только свои токены */
      }
    const set = tokenSet(live.raw as unknown as PenFile, imports);
    if (!Object.keys(set.base).length) throw new Error('В макете нет токенов — заведите их во вкладке «Система»');
    const name = format === 'tailwind' ? 'tailwind.tokens.js' : format === 'json' ? 'tokens.json' : 'tokens.css';
    const w = BrowserWindow.fromWebContents(e.sender);
    const opts = { title: 'Токены для кода', defaultPath: path.join(dir || path.dirname(file), name) };
    const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, format === 'tailwind' ? tokensTailwind(set) : format === 'json' ? tokensJson(set) : tokensCss(set));
    recordFeature('design_tokens_export');
    return r.filePath;
  });
  ipcMain.handle('design:libraries', (_e, dir: string) => {
    try {
      return fs
        .readdirSync(dir)
        .filter((f) => f.toLowerCase().endsWith('.lib.pen'))
        .sort()
        .map((f) => path.join(dir, f));
    } catch {
      return [];
    }
  });
  ipcMain.handle('design:create-library', (_e, file: string, raw: RawPen) => {
    if (!file.toLowerCase().endsWith('.lib.pen')) throw new Error('Библиотека — файл .lib.pen');
    if (fs.existsSync(file)) throw new Error(`Файл уже есть: ${path.basename(file)}`);
    fs.writeFileSync(file, `${JSON.stringify({ version: '2.25', ...raw, children: raw.children ?? [] }, null, 2)}\n`, { flag: 'wx' });
    recordFeature('design_library');
    return file;
  });
  ipcMain.handle('design:redo', (_e, file: string, session: string) => redo(file, session));
  ipcMain.handle('design:turns', (_e, file: string, session: string) => turnEdits(file, session));
  ipcMain.handle('design:reply', (_e, id: string, result: unknown) => {
    pendingRender.get(id)?.(result as RenderResult);
    pendingRender.delete(id);
  });
}

/** Перед выходом: несохранённое — в черновики (без вопросов): при следующем запуске правки на месте, файл не тронут. */
export function persistDrafts() {
  for (const live of docs.values()) writeDraft(live);
}

// ——— Отрисовка через окно (скриншоты и экспорт для агента) ———

type RenderResult =
  { ok: true; data: Uint8Array; mime: string; width: number; height: number; info?: unknown } | { ok: false; error: string };
const pendingRender = new Map<string, (r: RenderResult) => void>();

function renderInWindow(req: {
  file: string;
  path?: string;
  scale: number;
  format: 'png' | 'svg';
  fit?: number;
  code?: string;
  compare?: Uint8Array;
  elements?: string;
  check?: boolean;
}): Promise<RenderResult> {
  const wc = getWin();
  if (!wc) return Promise.resolve({ ok: false, error: 'Окно PurpleFlow закрыто — нечем отрисовать макет' });
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingRender.delete(id);
      resolve({ ok: false, error: 'Окно не ответило за 30 секунд' });
    }, 30_000);
    pendingRender.set(id, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
    // Версия документа: окно держит собранный макет и пересобирает его, только если файл с тех пор менялся.
    const live = docs.get(req.file);
    wc.send('design:render', { id, ...req, version: live ? `${live.gen}:${live.version}` : undefined });
  });
}

type Content = { type: 'image'; data: string; mimeType: string } | { type: 'text'; text: string };

// ——— Снимки сверки в истории чата ———
// Картинку «макет | страница | отличия» агент получает в ответе, а в чат она не попадает: ответ инструмента в истории —
// только текст. Поэтому сохраняем её файлом и пишем строку «Снимок сверки «подпись»: путь» первой в ответе — окно чата
// находит её в выводе шага и показывает картинку прямо в ответе, и после перезапуска тоже.

/** Папка снимков сверки; окно читает картинки только из неё (media:fetch). */
export const checkShotsDir = () => path.join(app.getPath('userData'), 'design-checks');

/** Снимки старше этого удаляем при следующей сверке: каждый — несколько мегабайт. */
const SHOT_TTL = 90 * 24 * 3600_000;

function saveCheckShot(data: Uint8Array, caption: string): string | null {
  try {
    const dir = checkShotsDir();
    fs.mkdirSync(dir, { recursive: true });
    const now = Date.now();
    for (const f of fs.readdirSync(dir)) {
      const st = fs.statSync(path.join(dir, f), { throwIfNoEntry: false });
      if (st && now - st.mtimeMs > SHOT_TTL) fs.rmSync(path.join(dir, f), { force: true });
    }
    const file = path.join(dir, `${new Date(now).toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}.png`);
    fs.writeFileSync(file, data);
    return `Снимок сверки «${caption.replace(/[«»\n]/g, ' ').trim()}»: ${file}`;
  } catch {
    return null;
  }
}

/** Ответ сверки текстом и картинкой «макет | страница | отличия» — для design_compare и design_check. */
function compareContent(r: Extract<RenderResult, { ok: true }>, shot: boolean): Content[] {
  const i = r.info as {
    mismatch?: number;
    regions?: { x: number; y: number; w: number; h: number; share: number }[];
    frame?: { width: number; height: number };
    page?: { width: number; height: number };
    heightDelta?: number;
    elements?: ElementsResult;
  };
  const lines: string[] = [];
  if (shot && i.frame && i.page) {
    lines.push(
      `Отличается ${i.mismatch}% пикселей (фрейм ${i.frame.width}×${i.frame.height}, страница ${i.page.width}×${i.page.height}).`,
      Math.abs(i.heightDelta ?? 0) > 4
        ? `Страница ${(i.heightDelta ?? 0) > 0 ? 'выше' : 'ниже'} макета на ${Math.abs(i.heightDelta ?? 0)} px (в единицах макета).`
        : 'Высота совпадает.',
      i.regions?.length
        ? `Где больше всего отличий (x,y w×h в макете — смотри эти места в макете):\n${i.regions.map((g) => `- ${g.x},${g.y} ${g.w}×${g.h}: ${g.share}%`).join('\n')}`
        : 'Крупных областей с отличиями нет.',
    );
  }
  const e = i.elements;
  if (e) {
    lines.push(
      `По элементам: сопоставлено ${e.matched}, с расхождениями ${e.diffs.length}, нет на странице ${e.missing.length}${e.origin ? '' : ' (корня с data-name фрейма нет — координаты от угла страницы)'}.`,
    );
    if (e.diffs.length)
      lines.push(
        e.diffs
          .slice(0, 60)
          .map((d) => `- «${d.name}» (${d.path}): ${d.issues.join(', ')}`)
          .join('\n') + (e.diffs.length > 60 ? `\n…и ещё ${e.diffs.length - 60}` : ''),
      );
    if (e.missing.length)
      lines.push(
        `Нет на странице (data-name): ${e.missing
          .slice(0, 40)
          .map((m) => `«${m.name}» ${m.path}`)
          .join(', ')}${e.missing.length > 40 ? ` и ещё ${e.missing.length - 40}` : ''}`,
      );
    if (!e.diffs.length && !e.missing.length && e.matched) lines.push('Все сопоставленные блоки совпадают с макетом.');
  }
  if (shot) lines.push('Картинка: макет | страница | отличия красным.');
  const out: Content[] = [];
  if (shot) out.push({ type: 'image', data: Buffer.from(r.data).toString('base64'), mimeType: 'image/png' });
  out.push({ type: 'text', text: lines.join('\n') });
  return out;
}

/** Доля отличий для подписи снимка. */
const mismatchOf = (r: Extract<RenderResult, { ok: true }>) => `отличия ${(r.info as { mismatch?: number }).mismatch ?? '?'}%`;

/** Самая высокая страница, которую снимаем целиком (в CSS-пикселях). */
const PAGE_MAX_H = 12000;

/**
 * Открыть страницу в скрытом окне шириной как фрейм, снять целиком и собрать элементы с data-name. Анимации,
 * переходы и плавная прокрутка выключены, страница один раз прокручена до конца — чтобы подгрузилось ленивое.
 */
async function capturePage(url: string, width: number, height: number): Promise<{ png: Uint8Array; elements: string; height: number }> {
  const w = Math.max(200, Math.round(width));
  const win = new BrowserWindow({
    show: false,
    width: w,
    height: Math.max(200, Math.round(height)),
    useContentSize: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, partition: 'purpleflow-check' },
  });
  try {
    win.webContents.setZoomFactor(1);
    await win.loadURL(url);
    await win.webContents.insertCSS(
      '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}html{scroll-behavior:auto!important}',
    );
    const full = Number(
      await win.webContents.executeJavaScript(`(async () => {
        await document.fonts?.ready;
        const h = () => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
        for (let y = 0; y < h() && y < ${PAGE_MAX_H}; y += innerHeight) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); }
        scrollTo(0, 0);
        await new Promise((r) => setTimeout(r, 150));
        return h();
      })()`),
    );
    const pageH = Math.min(PAGE_MAX_H, Math.max(200, Math.round(full || height)));
    win.setContentSize(w, pageH);
    // Дождаться кадра нового размера.
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 1200);
      win.webContents.once('paint', () => {
        clearTimeout(t);
        setTimeout(resolve, 250);
      });
      win.webContents.invalidate();
    });
    const img = await win.webContents.capturePage({ x: 0, y: 0, width: w, height: pageH });
    const sized = img.getSize().width === w ? img : img.resize({ width: w });
    const elements = String(await win.webContents.executeJavaScript(`(${ELEMENTS_SNIPPET})()`));
    return { png: new Uint8Array(sized.toPNG()), elements, height: pageH };
  } finally {
    win.destroy();
  }
}

// ——— Превью макетов в списках: первый фрейм, кэш на диске по пути и времени изменения ———

let thumbQueue: Promise<unknown> = Promise.resolve();
export function thumb(file: string): Promise<Uint8Array | null> {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return Promise.resolve(null);
  }
  const dir = path.join(app.getPath('userData'), 'data', 'designs', 'thumbs');
  const cached = path.join(dir, `${crypto.createHash('sha1').update(file).digest('hex').slice(0, 16)}-${Math.round(st.mtimeMs)}.png`);
  if (fs.existsSync(cached)) return Promise.resolve(new Uint8Array(fs.readFileSync(cached)));
  // По одному: каждый макет — свой разбор и раскладка в окне.
  const job = thumbQueue.then(async () => {
    const r = await renderInWindow({ file, scale: 1, format: 'png', fit: 480 });
    if (!r.ok) return null;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(cached, r.data);
    return r.data;
  });
  thumbQueue = job.catch(() => null);
  return job;
}

// ——— MCP-сервер для агента ———

let port = 0;
const key = crypto.randomBytes(32);
const sign = (s: string) => crypto.createHmac('sha256', key).update(s).digest('hex').slice(0, 32);

export const designBridge = (): { port: number; key: string } | null => (port ? { port, key: key.toString('hex') } : null);

/** Подпись пути ключом запуска верна (другие маршруты того же сервера: доска). */
export function mcpSigned(tail: string, sig: string): boolean {
  const want = Buffer.from(sign(tail));
  const got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
type McpHandler = (m: {
  id?: number | string;
  method: string;
  params?: Record<string, unknown>;
}) => Promise<Record<string, unknown> | null>;
const routes: ((url: string) => McpHandler | null)[] = [];
/** Ещё один MCP на том же сервере (адрес подписан тем же ключом): по адресу — обработчик или null. */
export function addMcpRoute(match: (url: string) => McpHandler | null): void {
  routes.push(match);
}

const scout = new ScoutWatch();

interface Ctx {
  session: string;
  turn: string;
  file: string;
  /** Только чтение: макет не правится (верстальщику в чате и задаче); код, токены, ассеты и сверка — можно. */
  readonly?: boolean;
  /** Адрес с ?brief (agy): design_execute объявлен коротко, справка — вызовом без input. На права не влияет, поэтому не в подписи. */
  brief?: boolean;
}

function ctxOf(url: string | undefined): Ctx | null {
  const m = /^\/mcp\/([\w-]+)\/([\w-]+)\/([\w-]+)(?:\/(ro))?\/([0-9a-f]{32})\/?(\?brief)?$/.exec(url ?? '');
  if (!m) return null;
  const [, s, t, f, ro, sig, brief] = m;
  const want = Buffer.from(sign(`${s}/${t}/${f}${ro ? '/ro' : ''}`));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  return {
    session: Buffer.from(s, 'base64url').toString(),
    turn: Buffer.from(t, 'base64url').toString(),
    file: Buffer.from(f, 'base64url').toString(),
    readonly: Boolean(ro),
    brief: Boolean(brief),
  };
}

type Json = Record<string, unknown>;
const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

const pathProp = { type: 'string', description: 'Адрес узла: id или «экземпляр/узел» для узла внутри экземпляра компонента' };
const pathsProp = { type: 'array', items: { type: 'string' }, description: 'Несколько адресов — одним вызовом' };
/** Сколько знаков каркаса отдаём прямо в ответ: дальше — файлом. Каркас экрана бывает в 30 тыс. знаков, и он едет
 *  в каждом следующем запросе агента. */
const CODE_INLINE = 8000;

/** Каркас в ответ — целиком, если короткий; иначе файл (свой out или временный) и его начало. */
function codeBody(code: string, format: string, out: string | null): string[] {
  if (!out && code.length <= CODE_INLINE) return [code];
  const file =
    out ?? path.join(app.getPath('temp'), 'purpleflow-design-code', `${crypto.randomUUID()}.${format === 'jsx' ? 'tsx' : format}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, code);
  if (out && code.length <= CODE_INLINE) return [`Записано: ${file}`, '', code];
  const head = code.slice(0, 2000);
  return [
    `Каркас — ${code.length} знаков, записан в файл: ${file}. Читай его частями (Read с offset/limit) там, где верстаешь.`,
    '',
    `Начало:\n${head.slice(0, head.lastIndexOf('\n') > 0 ? head.lastIndexOf('\n') : head.length)}\n…`,
  ];
}

/**
 * Что сессия «Дизайна» больше не видит: всё это делает design_execute одним скриптом, а описание каждого инструмента
 * уходило в контекст на каждом шаге. Вызов по имени работает (старые сессии, проверки).
 */
export const DESIGN_LEGACY_TOOLS = new Set([
  'design_tree',
  'design_node',
  'design_find',
  'design_set',
  'design_insert',
  'design_move',
  'design_remove',
  'design_clone',
  'design_repeats',
  'design_style',
  'design_screenshot',
]);

/**
 * Что видит верстальщик (макет только на чтение, обычный чат или задача): вход в макет, чтение скриптом, каркас кода,
 * токены, ассеты и сверка. Остальное ему не нужно, а описания занимали контекст на каждом шаге; вызов по имени
 * работает, правящие инструменты отказывают. Список — как DESIGN_READ_TOOL_NAMES в core/src/services/mockups.ts.
 */
export const DESIGN_READ_TOOLS = new Set([
  'design_overview',
  'design_execute',
  'design_code',
  'design_tokens',
  'design_assets',
  'design_check',
]);

export const DESIGN_TOOLS: { name: string; description: string; inputSchema: Json; write?: boolean }[] = [
  {
    name: 'design_execute',
    description: `Главный инструмент: скрипт на JavaScript над макетом — чтение, отбор, правки, проверка и скриншот за ОДИН вызов (каждый вызов — весь контекст заново, поэтому делай за вызов законченный шаг). Все правки скрипта — одна правка в истории; ошибка откатывает все.
API: Get(path,{depth}) — узел (дети до depth, по умолчанию 2); Get(path,(n,c)=>…,{resolveInstances}) и Get((n,c)=>…) — обход поддерева или всего макета, возвращает не-undefined результаты visitor; c — объект: c.depth (0 — экран), c.index, c.screen, c.parent, c.skipChildren(), c.bounds — {x,y,width,height} на холсте после раскладки (размер по тексту — приблизительно); других параметров у Get нет — незнакомый даст ошибку; n.children — id детей. Print(...) — строки в ответ (печатай компактно, строка на узел). Insert(parent|null,node)→id (узел с детьми целиком); Copy(path,parent?,{...свойства, descendants:{id или уникальное имя:{…}}})→id (без parent — рядом; копия компонента — экземпляр); Update(path,props) (null — убрать; путь «экземпляр/узел» — переопределение); Replace(path,node)→id; Move(path,parent,index?); Delete(path); GetVariables(); SetVariables({имя:{type,value}}); MakeComponent(path); Repeats({limit}) и Repeats({of:id}); ToInstances(component,[id]); Style(path) — сводка стиля; FindEmptySpace({width,height},nearId?)→{x,y}; Check([id]) — раскладка числами: размеры детей и что обрезано, вылезло, схлопнулось; TakeScreenshot([id]) — картинка. Check и TakeScreenshot срабатывают после записи правок, до 6 и 4 узлов.
Переменные без const/let (x = Insert(…)) доступны в следующих вызовах. Упал — исправь правкой: editId из ответа и edits [{find, replace}], скрипт заново не присылай.`,
    inputSchema: {
      type: 'object',
      properties: {
        input: { type: 'string', description: 'Скрипт. Без комментариев, коротко: циклы и помощники вместо повторов.' },
        editId: { type: 'string', description: 'id упавшего скрипта из ответа — вместе с edits' },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: { find: { type: 'string' }, replace: { type: 'string' }, all: { type: 'boolean' } },
            required: ['find', 'replace'],
          },
        },
      },
    },
  },
  {
    name: 'design_overview',
    description: 'Макет: фреймы верхнего уровня (id · тип «имя» · размер), компоненты (reusable), переменные. Начинай с него.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'design_tree',
    description:
      'Дерево узла отступами, узел — строкой: тип id «имя» размер, раскладка, @x,y, "текст", →компонент. depth — глубина (по умолчанию 2, до 8), глубже — «(+N внутри)»; не больше 300 строк. Несколько веток сразу — paths (до 10): один вызов вместо нескольких.',
    inputSchema: { type: 'object', properties: { path: pathProp, paths: pathsProp, depth: { type: 'number' } } },
  },
  {
    name: 'design_node',
    description:
      'Все свойства узла как в файле (с $переменными), без детей; длинный контур вектора — сокращённо. Несколько узлов сразу — paths (до 20): один вызов вместо нескольких.',
    inputSchema: { type: 'object', properties: { path: pathProp, paths: pathsProp } },
  },
  {
    name: 'design_style',
    description:
      'Сводка стиля экрана или блока одним ответом: стили текста (шрифт, кегль, начертание, интерлиньяж) с примером, цвета текста, заливок и обводок, скругления, отступы и шаги, тени, компоненты и иконки — с числом использований, токенами как $имя. Чтобы повторить стиль образца — это вместо обхода узлов по одному и design_code.',
    inputSchema: { type: 'object', properties: { path: pathProp }, required: ['path'] },
  },
  {
    name: 'design_repeats',
    description:
      'Блоки, нарисованные копиями, а не экземплярами: одинаковое устройство (типы, раскладка, порядок детей) в нескольких местах — кандидаты в компоненты. Строка на блок: сколько копий, узлов в копии, имя, id копий и экраны. Для сборки дизайн-системы: выбери образец, design_component make, затем replace остальных копий. of — id одной копии: все id копий этого блока (для replace).',
    inputSchema: { type: 'object', properties: { minCopies: { type: 'number' }, limit: { type: 'number' }, of: { type: 'string' } } },
  },
  {
    name: 'design_clone',
    write: true,
    description:
      'Копия экрана или блока по образцу — быстрый старт нового экрана в стиле макета: новые id, экземпляры внутри остаются экземплярами (копия компонента — обычный узел). Фрейм верхнего уровня встаёт правее образца (или x, y), блок — следом за образцом (или parent, index). changes — правки по id узлов образца: { "<id>": { content, fill, … } }, id самого образца — корень копии; texts — замена текстов по всей копии: { "было": "стало" }. Ответ — id копии и новые id узлов, которые правил.',
    inputSchema: {
      type: 'object',
      properties: {
        path: pathProp,
        parent: { type: ['string', 'null'] },
        index: { type: 'number' },
        x: { type: 'number' },
        y: { type: 'number' },
        changes: { type: 'object' },
        texts: { type: 'object' },
      },
      required: ['path'],
    },
  },
  {
    name: 'design_find',
    description: 'Найти узлы по имени, тексту или типу (до 50): строкой на узел, «⊂ id» — родитель.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, type: { type: 'string' } } },
  },
  {
    name: 'design_screenshot',
    description:
      'PNG фрейма или узла — посмотреть результат глазами. Без scale — вписано в 1024 px по длинной стороне (хватает почти всегда); scale — точный масштаб, если нужны мелкие детали.',
    inputSchema: { type: 'object', properties: { path: pathProp, scale: { type: 'number' } }, required: ['path'] },
  },
  {
    name: 'design_set',
    write: true,
    description:
      'Изменить свойства узлов: [{ path, props }]. null — удалить свойство. id и children так не меняются (для них design_move/insert/remove). Одна пачка — одна правка для отмены.',
    inputSchema: {
      type: 'object',
      properties: { changes: { type: 'array', items: { type: 'object', properties: { path: pathProp, props: { type: 'object' } } } } },
      required: ['changes'],
    },
  },
  {
    name: 'design_insert',
    write: true,
    description:
      'Вставить узел или поддерево (JSON в формате .pen: type, свойства, children) в parent (null — фрейм верхнего уровня) на позицию index. id можно не задавать — выдадутся.',
    inputSchema: {
      type: 'object',
      properties: { parent: { type: ['string', 'null'] }, index: { type: 'number' }, node: { type: 'object' } },
      required: ['node'],
    },
  },
  {
    name: 'design_move',
    write: true,
    description: 'Переместить узел в parent (null — верхний уровень) на позицию index.',
    inputSchema: {
      type: 'object',
      properties: { path: pathProp, parent: { type: ['string', 'null'] }, index: { type: 'number' } },
      required: ['path'],
    },
  },
  {
    name: 'design_remove',
    write: true,
    description: 'Удалить узлы.',
    inputSchema: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } } }, required: ['paths'] },
  },
  {
    name: 'design_variable',
    write: true,
    description:
      'Создать или изменить переменную (токен): value — { type: "color" | "number" | "string", value }; значение по темам — value: [{ value, theme: { mode: "dark" } }, …]; null — удалить. Имя «ds:имя» — токен общей системы: правка уходит в её файл (оси тем в её значениях — без псевдонима).',
    inputSchema: { type: 'object', properties: { name: { type: 'string' }, value: {} }, required: ['name'] },
  },
  {
    name: 'design_themes',
    write: true,
    description:
      'Оси тем документа: { "mode": ["light", "dark"] } (первое значение — по умолчанию); null — убрать темы. library: "ds" — темы общей системы. Тему фрейма задаёт его свойство theme (Update в design_execute) (при общей системе — ось с псевдонимом: { "ds:mode": "dark" }).',
    inputSchema: { type: 'object', properties: { value: {}, library: { type: 'string' } }, required: ['value'] },
  },
  {
    name: 'design_lint',
    write: true,
    description:
      'Проверка согласованности с дизайн-системой: где значения вписаны прямо, хотя есть токен (точно или почти), и частые значения без токена. path — один фрейм (по умолчанию весь макет). fix: true — привязать совпавшие и почти совпавшие к токенам одной правкой. Фреймы с metadata { lint: "free" } не проверяются.',
    inputSchema: { type: 'object', properties: { path: pathProp, fix: { type: 'boolean' } } },
  },
  {
    name: 'design_image',
    write: true,
    description:
      'Картинку из файла (путь от папки макета или абсолютный) или по ссылке http(s) (например, из generate_image) — в заливку узла: файл копируется (или скачивается) в <макет>.assets/ рядом с макетом. mode: fill | fit | stretch | tile.',
    inputSchema: {
      type: 'object',
      properties: { path: pathProp, image: { type: 'string' }, mode: { type: 'string' } },
      required: ['path', 'image'],
    },
  },
  {
    name: 'design_export',
    description: 'Экспорт фрейма или узла в PNG (scale 1–4) или SVG — файл в папку out (от папки макета, по умолчанию рядом с ним).',
    inputSchema: {
      type: 'object',
      properties: { path: pathProp, format: { type: 'string', enum: ['png', 'svg'] }, scale: { type: 'number' }, out: { type: 'string' } },
      required: ['path'],
    },
  },
  {
    name: 'design_code',
    description: `Каркас кода фрейма или блока по макету: точная раскладка (flex, gap, padding, размеры, «растянуть»/«по содержимому»), цвета, скругления, тени, текст. Значения, привязанные к токенам, — CSS-переменными var(--имя) (их выгружает design_tokens). format: html (по умолчанию, стили в style), jsx (React), css (классы + отдельный CSS). Это заготовка: перенеси в стек проекта (его компоненты, классы, Tailwind), не вставляй вслепую. Для верстки, а не чтобы изучать стиль макета — для этого Style и TakeScreenshot в design_execute. Большой каркас (больше ~${CODE_INLINE} знаков) ложится в файл: ответ — путь и начало, читай файл частями. out — свой путь файла (абсолютный или от папки макета).`,
    inputSchema: {
      type: 'object',
      properties: { path: pathProp, format: { type: 'string', enum: ['html', 'jsx', 'css'] }, out: { type: 'string' } },
      required: ['path'],
    },
  },
  {
    name: 'design_tokens',
    description:
      'Выгрузить токены дизайн-системы (свои и общей системы) в файл проекта: format css — CSS-переменные (:root и [data-mode="dark"] для тем), tailwind — theme.extend на этих переменных, json — Design Tokens. out — путь файла (абсолютный или от папки макета). Перезаписывает файл.',
    inputSchema: {
      type: 'object',
      properties: { format: { type: 'string', enum: ['css', 'tailwind', 'json'] }, out: { type: 'string' } },
      required: ['format', 'out'],
    },
  },
  {
    name: 'design_assets',
    description:
      'Выгрузить картинки и иконки макета в папку проекта: paths — узлы (иконки, иллюстрации, логотипы), format svg (по умолчанию для векторов) или png (scale 1–4), out — папка (абсолютная или от папки макета). Имя файла — по имени узла.',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' } },
        format: { type: 'string', enum: ['png', 'svg'] },
        scale: { type: 'number' },
        out: { type: 'string' },
      },
      required: ['paths', 'out'],
    },
  },
  {
    name: 'design_compare',
    description:
      'Сверить свёрстанную страницу с макетом. Два слоя, можно оба сразу. image — PNG-скриншот страницы (путь), снятый в ширину фрейма (pw resize до ширины фрейма, затем pw screenshot): доля отличающихся пикселей (pixelmatch, сглаживание не считается), области с отличиями в координатах макета и картинка «макет | страница | отличия красным». elements — элементы страницы с data-name (каркас design_code их ставит): JSON-строка или путь к файлу с выводом `pw eval "' +
      ELEMENTS_SNIPPET.replace(/"/g, '\\"') +
      '"`; ответ — конкретные расхождения по блокам: положение и размер (от корня-фрейма), фон и цвет текста, кегль, начертание, скругление, поля, отступ, и блоки макета, которых нет на странице. Пиксельная разница меньше ~2% — обычно шрифты.',
    inputSchema: {
      type: 'object',
      properties: { path: pathProp, image: { type: 'string' }, elements: { type: 'string' } },
      required: ['path'],
    },
  },
  {
    name: 'design_component',
    write: true,
    description:
      'Компоненты. action: "make" — сделать узел path компонентом (reusable: копии ставь его экземплярами); "unmake" — перестать быть компонентом (только если экземпляров нет); "detach" — экземпляр path превратить в обычную копию (связь с компонентом пропадёт); "to_library" — перенести блок path в общую систему (library — её псевдоним, по умолчанию первая подключённая): в системе появится компонент, в макете на месте блока — его экземпляр, свои токены блока переедут вместе с ним, экземпляры компонента макета перейдут на систему; "instance" — вставить экземпляр компонента component («id» своего, «ds:id» из системы) в parent (null — верхний уровень, тогда x, y) на позицию index; "replace" — копии paths (или path) заменить экземплярами своего компонента component: устройство должно совпадать с компонентом, отличия копий (тексты, цвета, иконки) лягут переопределениями — на холсте ничего не изменится; все замены — одна правка.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['make', 'unmake', 'detach', 'to_library', 'instance', 'replace'] },
        path: pathProp,
        paths: pathsProp,
        component: { type: 'string' },
        parent: { type: ['string', 'null'] },
        index: { type: 'number' },
        x: { type: 'number' },
        y: { type: 'number' },
        library: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'design_check',
    description:
      'Сверить страницу с макетом одним вызовом: откроет url в скрытом окне ровно в ширину фрейма (анимации выключены, страница прокручена для ленивой подгрузки), снимет её целиком, соберёт элементы с data-name и сверит — пиксели и расхождения по блокам. Несколько разрешений сразу — checks: [{path: фрейм десктопа, url}, {path: фрейм мобилки, url}] (до 4). Настраивать окно, скриншот и eval самому не нужно. url — адрес приложения (app_start вернёт его), со страницей: http://localhost:5173/flow.',
    inputSchema: {
      type: 'object',
      properties: {
        path: pathProp,
        url: { type: 'string' },
        checks: {
          type: 'array',
          items: { type: 'object', properties: { path: pathProp, url: { type: 'string' } }, required: ['path'] },
        },
      },
    },
  },
];

function findRaw(raw: RawPen, id: string): RawNode | undefined {
  const walk = (list: RawNode[]): RawNode | undefined => {
    for (const n of list) {
      if (n.id === id) return n;
      const inner = n.children && walk(n.children);
      if (inner) return inner;
    }
    return undefined;
  };
  return walk(raw.children);
}

/** Один адрес (path) или несколько (paths, не больше max): ответ по каждому, ошибка у одного — строкой, не всем ответом. */
function each(args: Json, max: number, one: (p: string) => string, sep: string): string {
  const list = Array.isArray(args.paths) && args.paths.length ? args.paths.map(String) : args.path !== undefined ? [String(args.path)] : [];
  if (!list.length) throw new OpError('Нужен path или paths');
  if (list.length === 1) return one(list[0]);
  const shown = list.slice(0, max).map((p) => {
    try {
      return one(p);
    } catch (e) {
      return `${p}: ${(e as Error).message}`;
    }
  });
  return shown.join(sep) + (list.length > max ? `${sep}…ещё ${list.length - max} — следующим вызовом` : '');
}

/** Узел по адресу; внутри экземпляра — узел компонента с переопределениями экземпляра поверх. */
function nodeAt(raw: RawPen, p: string): RawNode {
  const [head, ...sub] = p.split('/').filter(Boolean);
  let n = head ? findRaw(raw, head) : undefined;
  if (!n) throw new OpError(`Нет узла ${p}`);
  if (!sub.length) return n;
  const inst = n;
  for (const seg of sub) {
    const master: RawNode | undefined = n?.type === 'ref' ? findRaw(raw, String(n.ref)) : n;
    n = master?.children?.find((c) => c.id === seg);
    if (!n) throw new OpError(`Нет узла ${p}`);
  }
  const ov = (inst.descendants as Record<string, Json> | undefined)?.[sub.join('/')];
  return { ...n, ...(ov ?? {}) };
}

// ——— Ответы инструментов — компактно: на большом макете (десятки тысяч узлов) каждый символ — токены агента. ———

/** Короткое значение свойства: строки как есть, остальное — сжатым JSON; длинное — обрезано. */
function brief(v: unknown, max = 80): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
const sizeOf = (n: RawNode) =>
  n.width !== undefined || n.height !== undefined ? `${brief(n.width ?? '?', 30)}×${brief(n.height ?? '?', 30)}` : '';

/** Узел одной строкой: тип id «имя» размер, раскладка, @x,y, "текст", →компонент. */
function line(n: RawNode): string {
  const parts = [`${n.type ?? '?'} ${n.id ?? ''}`.trim()];
  if (n.name) parts.push(`«${brief(n.name, 60)}»`);
  const sz = sizeOf(n);
  if (sz) parts.push(sz);
  if (n.layout && n.layout !== 'none') parts.push(`${String(n.layout)}${n.gap ? ` gap ${brief(n.gap)}` : ''}`);
  if (n.x !== undefined || n.y !== undefined) parts.push(`@${brief(n.x ?? 0, 20)},${brief(n.y ?? 0, 20)}`);
  if (typeof n.content === 'string') parts.push(`"${brief(n.content.replace(/\s+/g, ' '), 80)}"`);
  if (n.ref) parts.push(`→${String(n.ref)}`);
  if (n.reusable) parts.push('компонент');
  if (n.enabled === false) parts.push('скрыт');
  return parts.join(' ');
}

/** Дерево отступами, не больше limit строк; глубже depth — только число вложенных. */
function outline(root: RawNode, depth: number, limit = 300): string {
  const out: string[] = [];
  let cut = 0;
  const walk = (n: RawNode, d: number) => {
    if (out.length >= limit) {
      cut++;
      return;
    }
    const kids = n.children?.length ?? 0;
    out.push(`${'  '.repeat(d)}${line(n)}${kids && d >= depth ? ` (+${kids} внутри)` : ''}`);
    if (d < depth) n.children?.forEach((c) => walk(c, d + 1));
  };
  walk(root, 0);
  if (cut) out.push(`…ещё ${cut} узлов — запроси design_tree нужной ветки`);
  return out.join('\n');
}

/** Свойства узла без детей; длинные строки (контур вектора, большой текст) — сокращённо. */
function nodeProps(n: RawNode): Json {
  const o: Json = {};
  for (const [k, v] of Object.entries(n)) {
    if (k === 'children') o.children = `${(v as unknown[]).length} узлов`;
    else if (k === 'geometry' && typeof v === 'string' && v.length > 200) o.geometry = `<контур, ${v.length} символов>`;
    else if (typeof v === 'string' && v.length > 2000) o[k] = `${v.slice(0, 2000)}… (${v.length} символов)`;
    else o[k] = v;
  }
  return o;
}

/** Библиотеки макета (общая дизайн-система): псевдоним → абсолютный путь (в imports — относительный, URI-кодированный). */
function libraries(file: string, raw: RawPen): Map<string, string> {
  const m = new Map<string, string>();
  for (const [alias, rel] of Object.entries((raw.imports ?? {}) as Record<string, string>)) {
    if (typeof rel !== 'string' || rel.startsWith('pencil:')) continue;
    const dec = rel
      .split('/')
      .map((s) => {
        try {
          return decodeURIComponent(s);
        } catch {
          return s;
        }
      })
      .join(path.sep);
    m.set(alias, path.resolve(path.dirname(file), dec));
  }
  return m;
}

const varLines = (vars: Json, prefix = '') =>
  Object.entries(vars).map(([k, v]) => {
    const val = v && typeof v === 'object' && 'value' in (v as Json) ? (v as Json).value : v;
    return `$${prefix}${k} = ${brief(val, 60)}`;
  });
const themeLine = (themes: unknown, prefix = '') =>
  themes && typeof themes === 'object' && Object.keys(themes).length
    ? `${Object.entries(themes as Record<string, string[]>)
        .map(([axis, l]) => `${prefix}${axis} = ${l.join(' | ')}`)
        .join('; ')} (первое — по умолчанию)`
    : null;

async function callTool(ctx: Ctx, name: string, args: Json) {
  const live = load(ctx.file);
  const raw = live.raw;
  if (ctx.readonly && (DESIGN_TOOLS.find((t) => t.name === name)?.write ?? false) && !(name === 'design_lint' && !args.fix))
    return text('Макет здесь только для чтения: правят его в сессии «Дизайн». Код, токены, ассеты и сверка — можно.', true);
  /** Путь из аргумента: абсолютный или от папки макета. */
  const fromMockup = (p: unknown) => path.resolve(path.dirname(ctx.file), String(p ?? '.'));
  const importsRaw = () => {
    const imports: Record<string, PenFile> = {};
    for (const [alias, f] of libraries(ctx.file, raw))
      try {
        imports[alias] = load(f).raw as unknown as PenFile;
      } catch {
        /* системы нет — без неё */
      }
    return imports;
  };
  const focus = (paths: unknown[], edit = false) => {
    const list = paths.map((p) => (p === undefined || p === null ? '' : String(p))).filter(Boolean);
    if (list.length) emit({ type: 'focus', file: ctx.file, session: ctx.session, paths: list.slice(0, 20), edit });
  };
  const write = (ops: DesignOp[]) => {
    const b = applyBatch(ctx.file, { session: ctx.session, by: 'agent', turn: ctx.turn, ops });
    focus(b.touched, true);
    return text(`Готово, версия ${b.version}. Изменено: ${b.touched.join(', ')}`);
  };
  /** Правка в файле общей системы (библиотеке макета). */
  const writeTo = (lib: string, ops: DesignOp[]) => {
    const b = applyBatch(lib, { session: ctx.session, by: 'agent', turn: ctx.turn, ops });
    return text(`Готово, общая система ${path.basename(lib)}. Изменено: ${b.touched.join(', ')}`);
  };
  // Куда смотрит агент: узел из аргументов — до работы инструмента (правки — ещё и после, по изменённым узлам).
  if (['design_tree', 'design_node', 'design_screenshot', 'design_export', 'design_image', 'design_move'].includes(name))
    focus([args.path]);
  else if (name === 'design_set' && Array.isArray(args.changes))
    focus(
      (args.changes as { path?: unknown }[]).map((c) => c.path),
      true,
    );
  else if (name === 'design_insert') focus([args.parent], true);
  else if (name === 'design_remove' && Array.isArray(args.paths)) focus(args.paths, true);
  else if (name === 'design_component') focus([args.path ?? args.parent], true);
  else if (name === 'design_style' || name === 'design_clone') focus([args.path]);
  else if ((name === 'design_tree' || name === 'design_node') && Array.isArray(args.paths)) focus(args.paths);
  switch (name) {
    case 'design_overview': {
      const comps: string[] = [];
      const walk = (list: RawNode[]) => {
        for (const n of list) {
          if (n.reusable) comps.push(`${n.id} «${brief(n.name ?? '', 50)}»`);
          if (n.children) walk(n.children);
        }
      };
      walk(raw.children);
      const MAX = 150;
      const frameLine = (n: RawNode) =>
        `${n.id} · ${n.type}${n.name ? ` «${brief(n.name, 60)}»` : ''} · ${sizeOf(n)}${n.reusable ? ' · компонент' : ''}`;
      // Несколько страниц — фреймы под заголовком своей страницы; одна (или файл без страниц) — просто список.
      const pages = pagesOf(raw);
      const frames: string[] = [];
      let shown = 0;
      if (pages.length > 1) {
        const byId = new Map(raw.children.map((n) => [n.id, n] as const));
        for (const p of pages) {
          frames.push(`Страница «${p.name}» (${p.frames.length}):`);
          for (const id of p.frames) {
            const n = byId.get(id);
            if (n && shown++ < MAX) frames.push(`  ${frameLine(n)}`);
          }
        }
      } else frames.push(...raw.children.slice(0, MAX).map(frameLine));
      if (raw.children.length > MAX) frames.push(`…ещё ${raw.children.length - MAX} — найди обходом Get в design_execute`);
      const vars = varLines((raw.variables ?? {}) as Json);
      // Общая система: её токены, темы и компоненты — с псевдонимом («$ds:имя», ref «ds:id», тема «ds:mode»).
      const libLines: string[] = [];
      for (const [alias, f] of libraries(ctx.file, raw)) {
        let lib: RawPen;
        try {
          lib = load(f).raw;
        } catch {
          libLines.push(`Общая система «${alias}» (${f}) — не найдена`);
          continue;
        }
        const lcomps: string[] = [];
        const lwalk = (list: RawNode[]) => {
          for (const n of list) {
            if (n.reusable) lcomps.push(`${alias}:${n.id} «${brief(n.name ?? '', 50)}»`);
            if (n.children) lwalk(n.children);
          }
        };
        lwalk(lib.children);
        const lv = varLines((lib.variables ?? {}) as Json, `${alias}:`);
        libLines.push(
          `Общая система «${alias}» — ${path.basename(f)}, одна на все макеты, где подключена. Бери токены и компоненты отсюда.`,
          `  Темы: ${themeLine(lib.themes, `${alias}:`) ?? 'нет'}`,
          `  Компоненты (${lcomps.length}): ${lcomps.slice(0, 200).join(', ') || 'нет'}`,
          `  Токены (${lv.length}):${lv.length ? `\n  ${lv.join('\n  ')}` : ' нет'}`,
        );
      }
      return text(
        [
          `Файл: ${ctx.file}`,
          ...libLines,
          `Фреймы (${raw.children.length}), id · тип «имя» · размер:`,
          ...frames,
          comps.length
            ? `Компоненты (${comps.length}): ${comps.slice(0, 200).join(', ')}${comps.length > 200 ? ', …' : ''}`
            : 'Компонентов нет',
          `Темы макета: ${themeLine(raw.themes) ?? 'нет'}`,
          vars.length ? `Переменные макета (${vars.length}):\n${vars.join('\n')}` : 'Переменных макета нет',
        ].join('\n'),
      );
    }
    case 'design_tree': {
      const depth = Math.max(0, Math.min(8, Number(args.depth ?? 2)));
      return text(each(args, 10, (p) => outline(nodeAt(raw, p), depth), '\n\n'));
    }
    case 'design_node':
      return text(each(args, 20, (p) => JSON.stringify(nodeProps(nodeAt(raw, p))), '\n'));
    case 'design_style': {
      const libs = importsRaw();
      const nameOf = (ref: string) => {
        const [alias, id] = ref.includes(':') ? ref.split(':') : [null, ref];
        const src = alias ? (libs[alias] as unknown as RawPen | undefined) : raw;
        return src ? (findRaw(src, id)?.name as string | undefined) : undefined;
      };
      return text(styleDigest(nodeAt(raw, String(args.path)), nameOf));
    }
    case 'design_execute': {
      let code: string;
      const editId = typeof args.editId === 'string' && Array.isArray(args.edits) ? args.editId : undefined;
      if (editId) code = patchFailed(editId, args.edits as unknown as { find: string; replace: string; all?: boolean }[]);
      else if (typeof args.input === 'string' && args.input.trim()) code = args.input;
      else if (ctx.brief && !args.editId) return text(DESIGN_TOOLS.find((t) => t.name === 'design_execute')!.description);
      else return text('Нужен input — скрипт, или editId с edits — правка упавшего', true);
      const r = runScript({ raw, code, session: ctx.session, readonly: ctx.readonly });
      if (!r.ok) {
        const id = editId ?? rememberFailed(code);
        if (editId) updateFailed(editId, code);
        return text(`${r.text}\nЧини правкой: editId "${id}", edits [{find, replace}] — скрипт целиком заново не присылай.`, true);
      }
      if (r.applied.length) {
        const b = recordApplied(ctx.file, { session: ctx.session, by: 'agent', turn: ctx.turn, applied: r.applied, inverse: r.inverse });
        focus(b.touched, true);
      }
      const content: Content[] = [{ type: 'text', text: r.text }];
      for (const id of r.checks) {
        const c = await renderInWindow({ file: ctx.file, path: id, scale: 1, format: 'png', check: true });
        content.push({ type: 'text', text: c.ok ? String((c.info as { report?: string }).report ?? '') : `Проверка ${id}: ${c.error}` });
      }
      for (const id of r.shots) {
        const c = await renderInWindow({ file: ctx.file, path: id, scale: 1, format: 'png', fit: 1024 });
        if (c.ok)
          content.push(
            { type: 'image', data: Buffer.from(c.data).toString('base64'), mimeType: 'image/png' },
            { type: 'text', text: `${id}: ${c.width}×${c.height}` },
          );
        else content.push({ type: 'text', text: `Скриншот ${id}: ${c.error}` });
      }
      return { content, wrote: r.applied.length > 0 };
    }
    case 'design_repeats': {
      if (args.of) {
        const g = findRepeats(raw, { minCopies: 2, limit: 100_000, nested: true }).find((x) =>
          x.copies.some((c) => c.id === String(args.of)),
        );
        if (!g) return text(`${String(args.of)} — не копия повторяющегося блока`, true);
        return text(`${g.copies.length} × «${g.name}» (${g.nodes} узлов): ${g.copies.map((c) => c.id).join(', ')}`);
      }
      const groups = findRepeats(raw, {
        minCopies: typeof args.minCopies === 'number' ? args.minCopies : undefined,
        limit: typeof args.limit === 'number' ? Math.min(60, args.limit) : undefined,
      });
      if (!groups.length) return text('Повторяющихся блоков нет: всё повторяющееся — уже компоненты.');
      return text(
        groups
          .map((g) => {
            const screens = [...new Set(g.copies.map((c) => c.screen))];
            const ids = g.copies.slice(0, 8).map((c) => c.id);
            return `${g.copies.length} × «${g.name}» (${g.nodes} узлов): ${ids.join(', ')}${g.copies.length > 8 ? ` …+${g.copies.length - 8}` : ''}; экраны: ${screens.slice(0, 3).join('; ')}${screens.length > 3 ? ` …+${screens.length - 3}` : ''}`;
          })
          .join('\n') + '\nВсе id копий блока — design_repeats с of: <id любой копии>.',
      );
    }
    case 'design_clone': {
      const r = cloneOps(raw, String(args.path), {
        parent: args.parent === undefined ? undefined : args.parent === null ? null : String(args.parent),
        index: typeof args.index === 'number' ? args.index : undefined,
        x: typeof args.x === 'number' ? args.x : undefined,
        y: typeof args.y === 'number' ? args.y : undefined,
        changes: args.changes && typeof args.changes === 'object' ? (args.changes as Record<string, Json>) : undefined,
        texts: args.texts && typeof args.texts === 'object' ? (args.texts as Record<string, string>) : undefined,
      });
      const b = applyBatch(ctx.file, { session: ctx.session, by: 'agent', turn: ctx.turn, ops: r.ops });
      focus([r.root], true);
      const changed = Object.keys((args.changes as Json | undefined) ?? {})
        .map((id) => `${id}→${r.ids.get(id)}`)
        .join(', ');
      return text(
        `Готово, версия ${b.version}. Копия ${String(args.path)} — ${r.root}, узлов ${r.ids.size}.${changed ? ` Правленные: ${changed}.` : ''} Дальше — design_tree ${r.root}.`,
      );
    }
    case 'design_find': {
      const q = String(args.query ?? '').toLowerCase();
      const type = args.type ? String(args.type) : '';
      const out: string[] = [];
      let more = 0;
      const walk = (list: RawNode[], parent?: string) => {
        for (const n of list) {
          const hay = `${n.name ?? ''} ${typeof n.content === 'string' ? n.content : ''}`.toLowerCase();
          if ((!type || n.type === type) && (!q || hay.includes(q))) {
            if (out.length < 50) out.push(`${line(n)}${parent ? ` ⊂ ${parent}` : ''}`);
            else more++;
          }
          if (n.children) walk(n.children, n.id);
        }
      };
      walk(raw.children);
      if (more) out.push(`…ещё ${more} — уточни запрос`);
      return text(out.length ? out.join('\n') : 'Ничего не нашлось');
    }
    case 'design_screenshot': {
      // Без масштаба — вписать в 1024 px по длинной стороне: больше агенту не разглядеть, а платит он за пиксели.
      const scale = Math.min(4, Math.max(0.1, Number(args.scale ?? 1)));
      const r = await renderInWindow({
        file: ctx.file,
        path: String(args.path),
        scale,
        format: 'png',
        fit: args.scale === undefined ? 1024 : undefined,
      });
      if (!r.ok) return text(r.error, true);
      return {
        content: [
          { type: 'image', data: Buffer.from(r.data).toString('base64'), mimeType: 'image/png' },
          { type: 'text', text: `${r.width}×${r.height}` },
        ],
      };
    }
    case 'design_set': {
      const changes = Array.isArray(args.changes) ? (args.changes as { path: string; props: Json }[]) : [];
      return write(changes.map((c) => ({ op: 'set', path: String(c.path), props: c.props ?? {} })));
    }
    case 'design_insert':
      return write([
        {
          op: 'insert',
          parent: args.parent === undefined || args.parent === null ? null : String(args.parent),
          index: typeof args.index === 'number' ? args.index : undefined,
          node: args.node as RawNode,
        },
      ]);
    case 'design_move':
      return write([
        {
          op: 'move',
          path: String(args.path),
          parent: args.parent === undefined || args.parent === null ? null : String(args.parent),
          index: typeof args.index === 'number' ? args.index : undefined,
        },
      ]);
    case 'design_remove': {
      const paths = Array.isArray(args.paths) ? args.paths.map(String) : [];
      return write(paths.map((p) => ({ op: 'remove', path: p })));
    }
    case 'design_component': {
      const p = String(args.path ?? '');
      switch (String(args.action)) {
        case 'make':
        case 'unmake': {
          const ops = args.action === 'make' ? makeComponentOps(raw, p) : unmakeComponentOps(raw, p);
          return ops.length ? write(ops) : text(args.action === 'make' ? `${p} уже компонент` : `${p} и так не компонент`);
        }
        case 'detach':
          return write(detachOps(raw, p, importsRaw() as unknown as Record<string, RawPen>));
        case 'instance': {
          const ref = String(args.component ?? '');
          if (!ref) return text('Укажи component: «id» своего компонента или «ds:id» из общей системы', true);
          const parent = args.parent === undefined || args.parent === null ? null : String(args.parent);
          const at = typeof args.x === 'number' && typeof args.y === 'number' ? { x: args.x, y: args.y } : undefined;
          return write([
            { op: 'insert', parent, index: typeof args.index === 'number' ? args.index : undefined, node: instanceNode(ref, at) },
          ]);
        }
        case 'to_library': {
          const libs = libraries(ctx.file, raw);
          const alias = args.library ? String(args.library) : [...libs.keys()][0];
          const lib = alias ? libs.get(alias) : undefined;
          if (!lib) return text('Общая система не подключена: подключи её в imports макета (вкладка «Система»)', true);
          const r = toLibraryOps(raw, load(lib).raw, p, alias, {
            // Картинки — от папки системы.
            rebase: (u) =>
              path
                .relative(path.dirname(lib), path.resolve(path.dirname(ctx.file), u))
                .split(path.sep)
                .join('/'),
          });
          writeTo(lib, r.libOps);
          write(r.mockOps);
          return text(`Готово: компонент ${r.ref} в общей системе ${path.basename(lib)}, в макете на месте ${p} — его экземпляр.`);
        }
        case 'replace': {
          const comp = String(args.component ?? '');
          if (!comp) return text('Укажи component — id своего компонента', true);
          const list = Array.isArray(args.paths) && args.paths.length ? args.paths.map(String) : p ? [p] : [];
          const ops: DesignOp[] = [];
          const failed: string[] = [];
          for (const one of list.slice(0, 200))
            try {
              ops.push(...replaceWithInstanceOps(raw, one, comp));
            } catch (e) {
              failed.push(`${one}: ${(e as Error).message}`);
            }
          if (!ops.length) return text(`Ничего не заменено.${failed.length ? `\n${failed.join('\n')}` : ''}`, true);
          const b = applyBatch(ctx.file, { session: ctx.session, by: 'agent', turn: ctx.turn, ops });
          focus(b.touched.slice(0, 20), true);
          return text(
            `Готово, версия ${b.version}. Экземплярами ${comp} стали ${ops.length / 2} копий.${failed.length ? `\nНе заменены:\n${failed.join('\n')}` : ''}${list.length > 200 ? `\nОстальные ${list.length - 200} — следующим вызовом.` : ''}`,
          );
        }
        default:
          return text('action — make, unmake, detach, to_library, instance или replace', true);
      }
    }
    case 'design_variable': {
      // «ds:имя» — токен общей системы: правка уходит в её файл.
      const full = String(args.name);
      const at = full.indexOf(':');
      if (at > 0) {
        const lib = libraries(ctx.file, raw).get(full.slice(0, at));
        if (!lib) return text(`Нет общей системы «${full.slice(0, at)}» в imports макета`, true);
        return writeTo(lib, [{ op: 'var', name: full.slice(at + 1), value: args.value ?? null }]);
      }
      return write([{ op: 'var', name: full, value: args.value ?? null }]);
    }
    case 'design_lint': {
      const imports: Record<string, PenFile> = {};
      for (const [alias, f] of libraries(ctx.file, raw))
        try {
          imports[alias] = load(f).raw as unknown as PenFile;
        } catch {
          /* системы нет — проверяем по своим токенам */
        }
      const issues = lintDesign(raw, tokensForLint(raw as unknown as PenFile, imports), {
        root: args.path ? String(args.path) : undefined,
      });
      const bindable = issues.filter((i) => i.kind !== 'raw');
      const rawLine = () => {
        const r = rawValues(issues).slice(0, 15);
        return r.length
          ? `Без токена, частые: ${r.map((x) => `${x.value} ×${x.count} (${x.props.join(', ')})`).join('; ')}`
          : 'Значений без токена нет.';
      };
      if (args.fix && bindable.length) {
        const ops = fixOps(raw, bindable);
        const b = applyBatch(ctx.file, { session: ctx.session, by: 'agent', turn: ctx.turn, ops });
        focus(b.touched, true);
        return text(`Привязано к токенам: ${bindable.length} мест в ${ops.length} узлах.\n${rawLine()}`);
      }
      const groups = new Map<string, { n: number; ids: string[] }>();
      for (const i of bindable) {
        const k = `${i.kind === 'exact' ? '=' : '≈'} ${i.prop} ${i.value} → ${'$'}${i.token}`;
        const g = groups.get(k) ?? { n: 0, ids: [] };
        g.n++;
        if (g.ids.length < 5) g.ids.push(i.path);
        groups.set(k, g);
      }
      const lines = [`Можно привязать: ${bindable.length} мест (= совпал, ≈ почти).`];
      for (const [k, g] of [...groups].sort((a, b) => b[1].n - a[1].n).slice(0, 40))
        lines.push(`${k} ×${g.n}: ${g.ids.join(', ')}${g.n > g.ids.length ? ', …' : ''}`);
      lines.push(rawLine());
      return text(lines.join('\n'));
    }
    case 'design_code': {
      const format = ['html', 'jsx', 'css'].includes(String(args.format)) ? String(args.format) : 'html';
      const r = await renderInWindow({ file: ctx.file, path: String(args.path), scale: 1, format: 'png', code: format });
      if (!r.ok) return text(r.error, true);
      const info = (r.info ?? {}) as { css?: string; tokens?: string[]; images?: string[]; nodes?: number; truncated?: number };
      return text(
        [
          `Каркас ${format}: ${info.nodes ?? 0} узлов, ${r.width}×${r.height}${info.truncated ? `, не влезло ${info.truncated} — запроси ветки отдельно` : ''}.`,
          info.tokens?.length
            ? `Токены (var(--…), выгрузи design_tokens): ${info.tokens.join(', ')}`
            : 'Токенов нет — значения вписаны прямо.',
          info.images?.length ? `Картинки (пути от макета): ${info.images.join(', ')}` : '',
          '',
          ...codeBody(
            `${new TextDecoder().decode(r.data)}${info.css ? `\n\nCSS:\n${info.css}` : ''}`,
            format,
            args.out ? fromMockup(args.out) : null,
          ),
        ]
          .filter((x) => x !== '')
          .join('\n'),
      );
    }
    case 'design_tokens': {
      const format = String(args.format);
      const set = tokenSet(raw as unknown as PenFile, importsRaw());
      const body = format === 'tailwind' ? tokensTailwind(set) : format === 'json' ? tokensJson(set) : tokensCss(set);
      const out = fromMockup(args.out);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, body);
      return text(`Записано: ${out} — токенов ${Object.keys(set.base).length}, тем с отличиями ${Object.keys(set.themed).length}.`);
    }
    case 'design_assets': {
      const paths = Array.isArray(args.paths) ? args.paths.map(String).slice(0, 50) : [];
      const dir = fromMockup(args.out);
      fs.mkdirSync(dir, { recursive: true });
      const done: string[] = [];
      const failed: string[] = [];
      for (const p of paths) {
        let n: RawNode;
        try {
          n = nodeAt(raw, p);
        } catch {
          failed.push(`${p}: нет узла`);
          continue;
        }
        const vector = ['path', 'icon', 'polygon', 'ellipse', 'line'].includes(String(n.type));
        const format = args.format === 'png' || args.format === 'svg' ? String(args.format) : vector ? 'svg' : 'png';
        const scale = Math.min(4, Math.max(1, Number(args.scale ?? 2)));
        const r = await renderInWindow({ file: ctx.file, path: p, scale, format: format as 'png' | 'svg' });
        if (!r.ok) {
          failed.push(`${p}: ${r.error}`);
          continue;
        }
        const base =
          String(n.name ?? n.id ?? 'asset')
            .toLowerCase()
            .replace(/[\\/:*?"<>|\s]+/g, '-')
            .replace(/^-+|-+$/g, '') || String(n.id);
        let out = path.join(dir, `${base}${format === 'png' && scale > 1 ? `@${scale}x` : ''}.${format}`);
        for (let i = 2; done.includes(out); i++) out = path.join(dir, `${base}-${i}.${format}`);
        fs.writeFileSync(out, r.data);
        done.push(out);
      }
      return text(
        [done.length ? `Сохранено (${done.length}):\n${done.join('\n')}` : 'Ничего не сохранено.', ...failed].join('\n'),
        !done.length,
      );
    }
    case 'design_compare': {
      if (!args.image && !args.elements) return text('Нужен image (скриншот страницы) и/или elements (элементы с data-name)', true);
      let shot: Uint8Array | undefined;
      if (args.image) {
        const img = fromMockup(args.image);
        if (!fs.existsSync(img)) return text(`Нет файла ${img}`, true);
        shot = new Uint8Array(fs.readFileSync(img));
      }
      let elements: string | undefined;
      if (args.elements) {
        const e = String(args.elements).trim();
        if (/^[[{"]/.test(e)) elements = e;
        else {
          const f = fromMockup(e);
          if (!fs.existsSync(f)) return text(`Нет файла ${f}`, true);
          elements = fs.readFileSync(f, 'utf8');
        }
      }
      const r = await renderInWindow({ file: ctx.file, path: String(args.path), scale: 1, format: 'png', compare: shot, elements });
      if (!r.ok) return text(r.error, true);
      const parts = compareContent(r, Boolean(shot));
      const line = shot ? saveCheckShot(r.data, `${String(args.path)} · ${mismatchOf(r)}`) : null;
      return { content: line ? [{ type: 'text', text: line }, ...parts] : parts };
    }
    case 'design_check': {
      // Страница по адресу против фреймов: сама откроет её в ширину каждого фрейма, снимет целиком, соберёт элементы
      // с data-name и сверит — агенту не нужно настраивать окно, скриншот и eval самому.
      const list: { path: string; url: string }[] = Array.isArray(args.checks)
        ? (args.checks as Json[]).map((c) => ({ path: String(c.path ?? ''), url: String(c.url ?? args.url ?? '') }))
        : [{ path: String(args.path ?? ''), url: String(args.url ?? '') }];
      if (!list.length || list.some((c) => !c.path || !c.url))
        return text('Нужны path (фрейм) и url (страница) — или checks: [{path, url}]', true);
      if (list.length > 4) return text('Не больше 4 сверок за вызов', true);
      const content: Content[] = [];
      const shots: string[] = [];
      for (const c of list) {
        if (!/^https?:\/\//i.test(c.url)) return text(`url — адрес страницы http(s): ${c.url}`, true);
        const size = await renderInWindow({ file: ctx.file, path: c.path, scale: 1, format: 'png', code: 'css' });
        if (!size.ok) return text(size.error, true);
        const head = `## ${c.path} · ${size.width}px — ${c.url}`;
        let page: { png: Uint8Array; elements: string; height: number };
        try {
          page = await capturePage(c.url, size.width, size.height);
        } catch (e) {
          content.push({ type: 'text', text: `${head}\nСтраница не открылась: ${e instanceof Error ? e.message : String(e)}` });
          continue;
        }
        const r = await renderInWindow({
          file: ctx.file,
          path: c.path,
          scale: 1,
          format: 'png',
          compare: page.png,
          elements: page.elements,
        });
        if (!r.ok) return text(r.error, true);
        const parts = compareContent(r, true);
        const t = parts.find((x): x is { type: 'text'; text: string } => x.type === 'text');
        if (t) t.text = `${head}\n${t.text}`;
        content.push(...parts);
        const line = saveCheckShot(r.data, `${c.path} · ${size.width}px · ${mismatchOf(r)}`);
        if (line) shots.push(line);
      }
      // Строки снимков — первыми: в историю чата уходит только начало ответа.
      return { content: shots.length ? [{ type: 'text', text: shots.join('\n') }, ...content] : content };
    }
    case 'design_themes': {
      const v = args.value;
      if (v !== null && (typeof v !== 'object' || Array.isArray(v) || !Object.values(v as Json).every((l) => Array.isArray(l) && l.length)))
        return text('value — { ось: [значения…] } или null', true);
      const op: DesignOp = { op: 'themes', value: (v as Record<string, string[]> | null) ?? null };
      if (args.library) {
        const lib = libraries(ctx.file, raw).get(String(args.library));
        if (!lib) return text(`Нет общей системы «${String(args.library)}» в imports макета`, true);
        return writeTo(lib, [op]);
      }
      return write([op]);
    }
    case 'design_image': {
      const rel = await addImage(ctx.file, String(args.image));
      const mode = ['fill', 'fit', 'stretch', 'tile'].includes(String(args.mode)) ? String(args.mode) : 'fill';
      const res = write([{ op: 'set', path: String(args.path), props: { fill: { type: 'image', url: rel, mode } } }]);
      res.content[0].text += `. Картинка: ${rel}`;
      return res;
    }
    case 'design_export': {
      const format = args.format === 'svg' ? 'svg' : 'png';
      const scale = Math.min(4, Math.max(1, Number(args.scale ?? 2)));
      const r = await renderInWindow({ file: ctx.file, path: String(args.path), scale, format });
      if (!r.ok) return text(r.error, true);
      const dir = path.resolve(path.dirname(ctx.file), String(args.out ?? '.'));
      fs.mkdirSync(dir, { recursive: true });
      const n = nodeAt(raw, String(args.path));
      const base = String(n.name ?? n.id ?? 'frame').replace(/[\\/:*?"<>|]+/g, '-');
      const out = path.join(dir, format === 'svg' ? `${base}.svg` : `${base}${scale > 1 ? `@${scale}x` : ''}.png`);
      fs.writeFileSync(out, r.data);
      return text(`Сохранено: ${out}`);
    }
  }
  return text(`Нет инструмента ${name}`, true);
}

/** Картинку — в <макет>.assets/ рядом с макетом; путь в .pen — относительный. Ссылка http(s) — скачивается туда же. */
export async function addImage(file: string, image: string): Promise<string> {
  if (!/^https?:\/\//i.test(image)) return copyImage(file, image);
  const r = await fetch(image);
  if (!r.ok) throw new OpError(`Картинка не скачалась: HTTP ${r.status}`);
  const type = r.headers.get('content-type') ?? '';
  const ext = /png/.test(type)
    ? '.png'
    : /jpe?g/.test(type)
      ? '.jpg'
      : /webp/.test(type)
        ? '.webp'
        : /gif/.test(type)
          ? '.gif'
          : /svg/.test(type)
            ? '.svg'
            : '';
  const name = (path.basename(new URL(image).pathname) || 'image').replace(/[^\w.-]+/g, '-');
  const base = path.extname(name) ? name : `${name}${ext || '.png'}`;
  const assets = `${file.replace(/\.pen$/i, '')}.assets`;
  fs.mkdirSync(assets, { recursive: true });
  let target = path.join(assets, base);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(assets, `${path.parse(base).name}-${i}${path.extname(base)}`);
  fs.writeFileSync(target, Buffer.from(await r.arrayBuffer()));
  return path.relative(path.dirname(file), target).split(path.sep).join('/');
}

function copyImage(file: string, image: string): string {
  const src = path.resolve(path.dirname(file), image);
  if (!fs.existsSync(src)) throw new OpError(`Нет файла ${image}`);
  if (!/\.(png|jpe?g|webp|gif|svg|avif)$/i.test(src)) throw new OpError('Картинка — png, jpg, webp, gif, svg или avif');
  const assets = `${file.replace(/\.pen$/i, '')}.assets`;
  const dir = path.dirname(file);
  // Уже рядом с макетом — без копии.
  const inside = path.relative(dir, src);
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) return inside.split(path.sep).join('/');
  fs.mkdirSync(assets, { recursive: true });
  let target = path.join(assets, path.basename(src));
  for (let i = 2; fs.existsSync(target); i++) target = path.join(assets, `${path.parse(src).name}-${i}${path.extname(src)}`);
  fs.copyFileSync(src, target);
  return path.relative(dir, target).split(path.sep).join('/');
}

async function rpc(ctx: Ctx, m: { id?: number | string; method: string; params?: Json }): Promise<Json | null> {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: m.id ?? null, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: m.id ?? null, error: { code, message } });
  switch (m.method) {
    case 'initialize':
      return reply({
        protocolVersion: (m.params?.protocolVersion as string) ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'purpleflow-design', version: app.getVersion() },
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({
        tools: DESIGN_TOOLS.filter((t) => (ctx.readonly ? DESIGN_READ_TOOLS.has(t.name) : !DESIGN_LEGACY_TOOLS.has(t.name))).map(
          ({ write: _w, ...t }) => (void _w, ctx.brief ? briefTool(t) : t),
        ),
      });
    case 'tools/call': {
      const name = String(m.params?.name ?? '');
      const input = (m.params?.arguments as Json) ?? {};
      try {
        const res = (await callTool(ctx, name, input)) as {
          content: { type: string; text?: string }[];
          isError?: boolean;
          wrote?: boolean;
        };
        // Разведка без правок затянулась — напоминание прямо в ответе. Ошибка правки — не правка.
        const write = ((DESIGN_TOOLS.find((t) => t.name === name)?.write ?? false) || Boolean(res.wrote)) && !res.isError;
        delete res.wrote;
        // Справка по design_execute (agy, вызов без скрипта) — ещё не его вызов.
        if (!(ctx.brief && name === 'design_execute' && !input.input && !input.editId)) recordAgentTool(ctx.session, name, !res.isError);
        const nudge = ctx.readonly ? null : scout.note(`${ctx.session}/${ctx.turn}`, name, write);
        if (nudge) res.content = [...res.content, { type: 'text', text: nudge.trim() }];
        return reply(res);
      } catch (e) {
        recordAgentTool(ctx.session, name, false);
        return reply(text(e instanceof Error ? e.message : String(e), true));
      }
    }
    default:
      return m.method.startsWith('notifications/') ? null : fail(-32601, `Нет метода ${m.method}`);
  }
}

/** Поднять MCP-сервер дизайна (один на запуск) — до ядра: ядру при старте нужен его адрес. */
export async function startDesignMcp(): Promise<void> {
  const server = http.createServer((req, res) => {
    const ctx = ctxOf(req.url);
    const other = ctx ? null : (routes.map((r) => r(req.url ?? '')).find(Boolean) ?? null);
    if (!ctx && !other) return void res.writeHead(404).end();
    const handle: McpHandler = ctx ? (m) => rpc(ctx, m) : other!;
    if (req.method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
    let body = '';
    req.on('data', (c: Buffer) => {
      body += c;
      if (body.length > 20_000_000) req.destroy();
    });
    req.on('end', async () => {
      try {
        const msg = JSON.parse(body) as Json | Json[];
        const list = Array.isArray(msg) ? msg : [msg];
        const out = (await Promise.all(list.map((m) => handle(m as { method: string })))).filter(Boolean);
        if (!out.length) return void res.writeHead(202).end();
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(Array.isArray(msg) ? out : out[0]));
      } catch (e) {
        res
          .writeHead(400, { 'content-type': 'application/json' })
          .end(
            JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: e instanceof Error ? e.message : 'bad request' } }),
          );
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
}
