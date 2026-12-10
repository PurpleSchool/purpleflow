// HTML-прототипы на доске: файл .html показывается вживую в iframe окна.
//
// Отдаём их своей схемой pf-proto://<ключ>/<путь>: ключ выдаётся на папку прототипа, и по нему видны только файлы
// внутри этой папки (рядом лежащие css, js, картинки тоже работают). Страница живёт в iframe с sandbox без
// allow-same-origin — у неё нет доступа ни к окну, ни к bridge. Папку смотрим: файл поменялся — окно перезагружает iframe.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, ipcMain, protocol, type WebContents } from 'electron';

export const PROTO_SCHEME = 'pf-proto';

protocol.registerSchemesAsPrivileged([
  { scheme: PROTO_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
};

// Прототип — набросок: свои скрипты и стили, картинки и шрифты отовсюду; уходить с него формами нельзя.
const CSP =
  "default-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src * data: blob:; font-src * data:; connect-src 'self' https:; form-action 'none'";

// Подкладываем в страницу: окно спрашивает «что под точкой» (режим замечаний) — страница отвечает путём элемента и текстом.
const PICKER = `<script data-pf-picker>(function(){addEventListener('message',function(e){var d=e.data;if(!d||d.pf!=='pick')return;
var el=document.elementFromPoint(d.x,d.y),p=[],n=el;while(n&&n.nodeType===1&&n!==document.documentElement&&p.length<5){
var s=n.tagName.toLowerCase();if(n.id)s+='#'+n.id;else if(typeof n.className==='string'&&n.className.trim())s+='.'+n.className.trim().split(/\\s+/).slice(0,2).join('.');
p.unshift(s);n=n.parentElement;}var t=el?(el.innerText||el.getAttribute('aria-label')||el.getAttribute('alt')||el.getAttribute('placeholder')||'').replace(/\\s+/g,' ').trim():'';
if(t.length>80)t=t.slice(0,79)+'…';e.source.postMessage({pf:'picked',id:d.id,desc:p.join(' > ')+(t?' «'+t+'»':'')},'*');});})();</script>`;

function withPicker(html: Buffer): Buffer {
  const s = html.toString('utf8');
  const i = s.search(/<\/body>/i);
  return Buffer.from(i >= 0 ? s.slice(0, i) + PICKER + s.slice(i) : s + PICKER, 'utf8');
}

// ——— Набор для прототипов (pf-kit): kit.css, kit.js, theme.css и шпаргалка ———

/** Папка набора в приложении (в сборке — рядом с ресурсами). */
export function kitSource(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'proto-kit') : path.join(app.getAppPath(), 'proto-kit');
}
const KIT_FILES = ['kit.css', 'kit.js'];
export const KIT_DIR = '_kit';

/**
 * Положить набор в <dir>/_kit: kit.css и kit.js — обновляются до версии приложения, theme.css — только если его нет
 * (это тема проекта, её правят). Возвращает, что сделано.
 */
export function ensureKit(dir: string): { dir: string; changed: string[] } {
  const src = kitSource();
  const dst = path.join(dir, KIT_DIR);
  fs.mkdirSync(dst, { recursive: true });
  const changed: string[] = [];
  for (const f of KIT_FILES) {
    const want = fs.readFileSync(path.join(src, f));
    const to = path.join(dst, f);
    const have = fs.existsSync(to) ? fs.readFileSync(to) : null;
    if (!have || !have.equals(want)) {
      fs.writeFileSync(to, want);
      changed.push(f);
    }
  }
  const theme = path.join(dst, 'theme.css');
  if (!fs.existsSync(theme)) {
    fs.copyFileSync(path.join(src, 'theme.css'), theme);
    changed.push('theme.css');
  }
  return { dir: dst, changed };
}
export const kitGuide = (): string => fs.readFileSync(path.join(kitSource(), 'GUIDE.md'), 'utf8');

interface Root {
  dir: string;
  watcher: fs.FSWatcher | null;
  timer: NodeJS.Timeout | null;
}
const roots = new Map<string, Root>();
const byDir = new Map<string, string>();
let target: () => WebContents | null = () => null;

function keyFor(dir: string): string {
  const have = byDir.get(dir);
  if (have) return have;
  const key = crypto.randomBytes(9).toString('hex');
  const r: Root = { dir, watcher: null, timer: null };
  try {
    r.watcher = fs.watch(dir, () => {
      if (r.timer) clearTimeout(r.timer);
      r.timer = setTimeout(() => {
        const wc = target();
        if (wc && !wc.isDestroyed()) wc.send('canvas:proto-changed', key);
      }, 150);
    });
  } catch {
    /* папку не смотреть — перезагрузка руками */
  }
  roots.set(key, r);
  byDir.set(dir, key);
  return key;
}

/** Адрес прототипа для iframe. */
export function protoUrl(abs: string): { url: string; key: string } {
  const file = path.resolve(abs);
  if (!/\.html?$/i.test(file)) throw new Error('Прототип — файл .html');
  if (!fs.existsSync(file)) throw new Error(`Нет файла ${file}`);
  const key = keyFor(path.dirname(file));
  return { url: `${PROTO_SCHEME}://${key}/${encodeURIComponent(path.basename(file))}`, key };
}

export function registerProto(getTarget: () => WebContents | null): void {
  target = getTarget;
  protocol.handle(PROTO_SCHEME, async (req) => {
    const u = new URL(req.url);
    const root = roots.get(u.hostname);
    if (!root) return new Response('Нет такого прототипа', { status: 404 });
    let rel: string;
    try {
      rel = decodeURIComponent(u.pathname).replace(/^\/+/, '') || 'index.html';
    } catch {
      return new Response('Плохой путь', { status: 400 });
    }
    let file = path.resolve(root.dir, rel);
    if (file !== root.dir && !file.startsWith(root.dir + path.sep)) return new Response('Мимо папки прототипа', { status: 403 });
    // Набора рядом нет (прототип принесли без _kit) — отдаём из приложения, чтобы прототип не развалился.
    const kit = new RegExp(`^${KIT_DIR}/(kit\\.css|kit\\.js|theme\\.css)$`).exec(rel);
    if (kit && !fs.existsSync(file)) file = path.join(kitSource(), kit[1]);
    try {
      const st = await fs.promises.stat(file);
      if (!st.isFile()) return new Response('Не файл', { status: 404 });
      const body = await fs.promises.readFile(file);
      const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
      const isHtml = type.startsWith('text/html');
      return new Response(new Uint8Array(isHtml ? withPicker(body) : body), {
        headers: {
          'content-type': type,
          'cache-control': 'no-store',
          ...(isHtml ? { 'content-security-policy': CSP } : {}),
        },
      });
    } catch {
      return new Response('Нет файла', { status: 404 });
    }
  });
  ipcMain.handle('canvas:proto-url', (_e, abs: string) => protoUrl(abs));
}

export function closeProtos(): void {
  for (const r of roots.values()) r.watcher?.close();
  roots.clear();
  byDir.clear();
}
