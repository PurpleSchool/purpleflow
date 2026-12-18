// Порты и ожидание запуска приложения для визуальной проверки и превью.

import net from 'node:net';

/**
 * PORT для команды запуска — только если в ней нет {port}: иначе порт уже передан нужному процессу явно,
 * а общий PORT подхватили бы все процессы команды (например, API вместе с фронтом) и столкнулись на одном порту.
 */
export function portEnv(runCommand: string, port: number): Record<string, string> {
  return /\{port(:[\w-]+)?\}/.test(runCommand) ? {} : { PORT: String(port) };
}

/**
 * Подставить свободные порты: {port} — порт приложения, {port:имя} — дополнительные (API, воркер…),
 * у каждого прогона свои — параллельные прогоны не делят один порт и не ходят в чужой API.
 *
 * prefer — порты, которые хочется получить снова ('' — порт приложения, иначе имя): тот же порт — тот же адрес,
 * и у сайта во встроенном браузере сохраняются localStorage и вход. Занят — следующие несколько по порядку, потом любой
 * свободный. ports — что досталось каждому.
 */
export async function expandPorts(
  url: string,
  command: string,
  prefer: Record<string, number> = {},
): Promise<{ port: number; url: string; command: string; ports: Record<string, number> }> {
  const used = new Set<number>();
  const ports: Record<string, number> = {};
  const take = async (name: string) => {
    const want = prefer[name];
    if (want && want > 0 && want < 65536) {
      for (let p = want; p < Math.min(want + PREFER_TRIES, 65536); p++) {
        if (!used.has(p) && (await portFree(p))) return (used.add(p), (ports[name] = p));
      }
    }
    for (let i = 0; i < 20; i++) {
      const p = await freePort();
      if (!used.has(p)) return (used.add(p), (ports[name] = p));
    }
    throw new Error('Не нашлось свободных портов');
  };
  const port = await take('');
  const named = new Map<string, number>();
  for (const m of `${url} ${command}`.matchAll(/\{port:([a-z0-9_-]+)\}/gi)) {
    if (!named.has(m[1])) named.set(m[1], await take(m[1]));
  }
  const fill = (t: string) =>
    t.replace(/\{port:([a-z0-9_-]+)\}/gi, (_, n: string) => String(named.get(n))).replaceAll('{port}', String(port));
  return { port, url: fill(url), command: fill(command), ports };
}

/** Сколько портов подряд пробуем от желаемого, прежде чем взять любой свободный. */
const PREFER_TRIES = 10;

/**
 * Свободен ли порт: на нём никто не слушает (ни IPv4, ни IPv6 localhost) и его можно занять. Одной пробы listen мало:
 * на macOS сервер на 0.0.0.0 не мешает занять тот же порт на 127.0.0.1.
 */
export async function portFree(port: number): Promise<boolean> {
  const answers = (host: string) =>
    new Promise<boolean>((resolve) => {
      const sock = net.connect({ host, port });
      const done = (v: boolean) => {
        sock.destroy();
        resolve(v);
      };
      sock.setTimeout(300, () => done(false));
      sock.once('connect', () => done(true));
      sock.once('error', () => done(false));
    });
  if ((await answers('127.0.0.1')) || (await answers('::1'))) return false;
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

/** Сбои, после которых стоит повторить: системе на миг не хватило буферов или дескрипторов (macOS: ENOBUFS). */
const TRANSIENT_LISTEN = new Set(['ENOBUFS', 'EMFILE', 'ENFILE', 'EAGAIN']);

/**
 * Поднять сервер на 127.0.0.1 и свободном порту. Без обработчика error сбой listen — необработанное исключение,
 * которое роняет процесс (GlitchTip PURPLEFLOW-V: listen ENOBUFS), а ожидающий промис не завершается никогда.
 * Временные сбои повторяем с паузой, остальные и последний — отказом промиса: вызывающий решает, как жить без сервера.
 */
export async function listenLocal(server: net.Server, attempts = 4, delayMs = 250): Promise<number> {
  for (let i = 1; ; i++) {
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = (e: Error) => reject(e);
        server.once('error', fail);
        server.listen(0, '127.0.0.1', () => {
          server.off('error', fail);
          resolve();
        });
      });
      return (server.address() as net.AddressInfo).port;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (i >= attempts || !TRANSIENT_LISTEN.has(code)) throw e;
      await new Promise((r) => setTimeout(r, delayMs * i));
    }
  }
}

/** Свободный TCP-порт на localhost. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Освободить тело ответа, которое не читаем. Непрочитанное тело держит поток на паузе, и когда сервер
 * закрывает соединение, undici падает на assert(!this.paused) необработанным исключением в процессе ядра.
 */
export async function discardBody(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => {});
}

/** Ждём, пока адрес начнёт отвечать (любой HTTP-ответ), или пока процесс не умрёт. */
export async function waitForUrl(url: string, timeoutMs: number, abort: () => boolean): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (abort()) return false;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3000);
      const res = await fetch(url, { signal: ctrl.signal, redirect: 'manual' });
      clearTimeout(timer);
      await discardBody(res);
      return true;
    } catch {
      /* ещё не поднялось */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}
