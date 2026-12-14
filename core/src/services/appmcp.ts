// Запуск приложения проекта для агента чата: тот же запуск, что у кнопки «Запуск» во вкладке «Браузер», только
// инструментами MCP. Приложение поднимает ядро — вне песочницы агента (она не даёт ему занять порт), на свободном
// порту; человек видит его во вкладке «Запуск» и может остановить. Адрес сервера подписан на чат.
import crypto from 'node:crypto';
import http from 'node:http';
import type { ExtraMcp } from '../agents/common.js';
import type { Kernel } from '../kernel.js';
import { getChat, startChatPreview } from './chat.js';
import { getPreview, stopPreview } from './preview.js';
import { getProjectConfig, saveProjectConfig } from './projects.js';

/** Имя сервера у агента: инструменты видны как purpleflow-app · app_start. */
export const APP_MCP_NAME = 'purpleflow-app';
export const APP_TOOL_NAMES = ['app_start', 'app_status', 'app_logs', 'app_stop'];

type Json = Record<string, unknown>;

const TOOLS = [
  {
    name: 'app_start',
    description:
      'Поднять приложение проекта (dev-сервер) и получить его адрес — для проверки в браузере (pw) и сверки с макетом. Запускает PurpleFlow на свободном порту: свой сервер не поднимай, песочница не даст занять порт. Уже запущено — вернёт адрес. Команда и адрес берутся из настроек проекта; если их там нет — передай command (например «npm run dev -- --port {port}» или «npm run dev», если он читает PORT) и url («http://localhost:{port}»): {port} — свободный порт, их запомнят в проекте. Ожидание — до 2 минут.',
    inputSchema: { type: 'object', properties: { command: { type: 'string' }, url: { type: 'string' } } },
  },
  {
    name: 'app_status',
    description: 'Запущено ли приложение: состояние, адрес, команда, ошибка.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'app_logs',
    description: 'Последние строки вывода dev-сервера — ошибки сборки, падения. lines — сколько строк (по умолчанию 80).',
    inputSchema: { type: 'object', properties: { lines: { type: 'number' } } },
  },
  {
    name: 'app_stop',
    description: 'Остановить приложение (например, чтобы перезапустить с другой командой).',
    inputSchema: { type: 'object', properties: {} },
  },
];

const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
const tail = (s: string | undefined, lines: number) => (s ?? '').split('\n').slice(-lines).join('\n').trim();

let server: { port: number; key: Buffer } | null = null;

const sign = (key: Buffer, kind: string, chatId: string) =>
  crypto
    .createHmac('sha256', key)
    .update(kind === 'app' ? chatId : `${kind}:${chatId}`)
    .digest('hex')
    .slice(0, 32);

async function callTool(k: Kernel, chatId: string, name: string, args: Json) {
  switch (name) {
    case 'app_start': {
      const repo = getChat(k, chatId)?.chat.projectPath;
      if (!repo) return text('У чата нет проекта — запускать нечего.', true);
      const cfg = getProjectConfig(k, repo);
      const command = typeof args.command === 'string' ? args.command.trim() : '';
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      if ((!cfg?.runCommand || !cfg.appUrl) && !(command && url))
        return text(
          'В настройках проекта нет команды запуска и адреса. Посмотри package.json (или аналог) и вызови app_start с command и url, например command «npm run dev -- --port {port}», url «http://localhost:{port}».',
          true,
        );
      if (command && url && (command !== cfg?.runCommand || url !== cfg?.appUrl)) {
        // Запомнить в проекте: в следующий раз — без подсказок (и кнопка «Запуск» у человека заработает).
        if (getPreview(k, chatId).status !== 'idle') await stopPreview(k, chatId);
        const { updatedAt: _u, multiRepo: _m, forge: _f, ...rest } = cfg ?? ({} as Partial<NonNullable<typeof cfg>>);
        void _u;
        void _m;
        void _f;
        saveProjectConfig(k, repo, {
          ...rest,
          setupCommand: rest.setupCommand ?? '',
          lintCommand: rest.lintCommand ?? '',
          testCommand: rest.testCommand ?? '',
          runCommand: command,
          appUrl: url,
        });
      }
      const st = await startChatPreview(k, chatId);
      if (st.status === 'ready')
        return text(`Приложение запущено: ${st.url}\nКоманда: ${st.command}\nОткрой адрес в браузере: pw goto ${st.url}`);
      return text(
        `Приложение не поднялось: ${st.error ?? st.status}.\nКоманда: ${st.command ?? '—'}\nВывод:\n${tail(st.output, 40) || '(пусто)'}`,
        true,
      );
    }
    case 'app_status': {
      const st = getPreview(k, chatId);
      if (st.status === 'idle') return text('Приложение не запущено. app_start — запустить.');
      return text(
        [`Состояние: ${st.status}`, st.url && `Адрес: ${st.url}`, st.command && `Команда: ${st.command}`, st.error && `Ошибка: ${st.error}`]
          .filter(Boolean)
          .join('\n'),
      );
    }
    case 'app_logs': {
      const lines = Math.min(400, Math.max(1, Number(args.lines) || 80));
      const out = tail(getPreview(k, chatId).output, lines);
      return text(out || 'Вывода пока нет.');
    }
    case 'app_stop':
      await stopPreview(k, chatId);
      return text('Остановлено.');
    default:
      return text(`Нет инструмента ${name}`, true);
  }
}

/** Сервер MCP ядра для агента чата: имя, инструменты и их обработчик. */
interface ChatMcp {
  name: string;
  tools: { name: string; description: string; inputSchema: Json }[];
  call: (k: Kernel, chatId: string, name: string, args: Json) => Promise<Json>;
}

const SERVERS: Record<string, ChatMcp> = {
  app: { name: APP_MCP_NAME, tools: TOOLS, call: callTool },
};

/** Ещё один сервер на том же порту (карточки ui_show): путь /<kind>/… */
export function registerChatMcp(kind: string, srv: ChatMcp): void {
  SERVERS[kind] = srv;
}

async function rpc(
  k: Kernel,
  srv: ChatMcp,
  chatId: string,
  m: { id?: number | string; method: string; params?: Json },
): Promise<Json | null> {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: m.id ?? null, result });
  switch (m.method) {
    case 'initialize':
      return reply({
        protocolVersion: (m.params?.protocolVersion as string) ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: srv.name, version: '1' },
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: srv.tools });
    case 'tools/call': {
      const tool = String(m.params?.name ?? '');
      let res: Json;
      try {
        res = await srv.call(k, chatId, tool, (m.params?.arguments as Json) ?? {});
      } catch (e) {
        res = text(e instanceof Error ? e.message : String(e), true);
      }
      k.emit({ type: 'agent.tool', chatId, tool, ok: res.isError !== true });
      return reply(res);
    }
    default:
      return m.method.startsWith('notifications/')
        ? null
        : { jsonrpc: '2.0', id: m.id ?? null, error: { code: -32601, message: `Нет метода ${m.method}` } };
  }
}

/** Сервер — один на ядро, поднимается при первом ходе чата с проектом. */
async function ensureServer(k: Kernel): Promise<{ port: number; key: Buffer }> {
  if (server) return server;
  const key = crypto.randomBytes(32);
  const srv = http.createServer((req, res) => {
    const m = /^\/([a-z]+)\/([A-Za-z0-9_-]+)\/([0-9a-f]{32})$/.exec(req.url ?? '');
    const srv = m ? SERVERS[m[1]] : undefined;
    const chatId = m ? Buffer.from(m[2], 'base64url').toString() : '';
    if (!m || !srv || sign(key, m[1], chatId) !== m[3]) return void res.writeHead(404).end();
    if (req.method !== 'POST') return void res.writeHead(405, { allow: 'POST' }).end();
    let body = '';
    req.on('data', (c: Buffer) => {
      body += c;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on('end', async () => {
      try {
        const msg = JSON.parse(body) as Json | Json[];
        const list = Array.isArray(msg) ? msg : [msg];
        const out = (await Promise.all(list.map((x) => rpc(k, srv, chatId, x as { method: string })))).filter(Boolean);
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
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  // Ядро не держит этим сервером процесс живым.
  srv.unref();
  const port = (srv.address() as { port: number }).port;
  server = { port, key };
  return server;
}

/** Адрес сервера kind для чата: подписан, чужой чат по нему не достать. */
export async function chatMcpUrl(k: Kernel, kind: string, chatId: string): Promise<string | null> {
  const s = await ensureServer(k).catch(() => null);
  if (!s) return null;
  return `http://127.0.0.1:${s.port}/${kind}/${Buffer.from(chatId).toString('base64url')}/${sign(s.key, kind, chatId)}`;
}

/** MCP запуска приложения на ход чата: только у чата с проектом. */
export async function appMcp(k: Kernel, chatId: string): Promise<ExtraMcp | null> {
  const url = await chatMcpUrl(k, 'app', chatId);
  return url ? { name: APP_MCP_NAME, url, tools: APP_TOOL_NAMES } : null;
}
