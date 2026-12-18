import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { expandPorts, freePort, listenLocal, portFree } from './net.js';

const listen = (port: number, host = '127.0.0.1') =>
  new Promise<net.Server>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(port, host, () => resolve(srv));
  });
const close = (srv: net.Server) => new Promise<void>((r) => srv.close(() => r()));

test('portFree: занятый порт — нет, освобождённый — да', async () => {
  const port = await freePort();
  const srv = await listen(port);
  assert.equal(await portFree(port), false);
  await close(srv);
  assert.equal(await portFree(port), true);
});

test('portFree: сервер на всех адресах (0.0.0.0) тоже занимает порт', async () => {
  const port = await freePort();
  const srv = await listen(port, '0.0.0.0');
  try {
    assert.equal(await portFree(port), false);
  } finally {
    await close(srv);
  }
});

test('expandPorts: желаемый порт свободен — он и достаётся, с {port:имя} — тоже свои', async () => {
  const app = await freePort();
  const api = await freePort();
  const r = await expandPorts('http://localhost:{port}', 'API={port:api} npm run dev', { '': app, api });
  assert.equal(r.port, app);
  assert.equal(r.url, `http://localhost:${app}`);
  assert.equal(r.command, `API=${api} npm run dev`);
  assert.deepEqual(r.ports, { '': app, api });
});

test('expandPorts: желаемый порт занят — соседний по порядку, а не случайный', async () => {
  const want = await freePort();
  const srv = await listen(want);
  try {
    const r = await expandPorts('http://localhost:{port}', 'npm start', { '': want });
    assert.notEqual(r.port, want);
    // Обычно — следующий; если и он чем-то занят на машине, то всё равно из ближайших.
    assert.ok(r.port > want && r.port < want + 10, `порт ${r.port} рядом с ${want}`);
  } finally {
    await close(srv);
  }
});

test('expandPorts: без желаемых — любые свободные, как раньше', async () => {
  const r = await expandPorts('http://localhost:{port}', 'npm start');
  assert.ok(r.port > 0);
  assert.deepEqual(Object.keys(r.ports), ['']);
});

test('listenLocal: временный сбой listen повторяет, иной — отдаёт отказом, а не роняет процесс', async () => {
  // Сервер, у которого первые listen падают с заданными кодами.
  const flaky = (codes: string[]) => {
    const srv = net.createServer();
    const real = srv.listen.bind(srv);
    let n = 0;
    srv.listen = ((...args: Parameters<net.Server['listen']>) => {
      const code = codes[n++];
      if (!code) return real(...args);
      queueMicrotask(() => srv.emit('error', Object.assign(new Error(`listen ${code}`), { code })));
      return srv;
    }) as net.Server['listen'];
    return srv;
  };

  const ok = flaky(['ENOBUFS', 'ENOBUFS']);
  const port = await listenLocal(ok, 4, 1);
  assert.ok(port > 0);
  assert.equal(ok.listenerCount('error'), 0, 'обработчики попыток сняты');
  await close(ok);

  await assert.rejects(listenLocal(flaky(['EACCES']), 4, 1), /EACCES/);
  await assert.rejects(listenLocal(flaky(['ENOBUFS', 'ENOBUFS', 'ENOBUFS']), 3, 1), /ENOBUFS/);
});
