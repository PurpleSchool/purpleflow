import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium, expect, test } from '@playwright/test';
import { launch, makeSandbox, quit } from './harness';

// Браузер чата — настоящие webview окна, общие с агентом через мост CDP (app/src/main/chatweb.ts).

function findPw(dir: string): string | null {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const r = findPw(p);
      if (r) return r;
    } else if (e.name === 'pw' && dir.endsWith('browser')) return p;
  }
  return null;
}

test('браузер чата: вкладки — настоящие webview, живут при закрытой панели, индикатор загрузки у своей вкладки', async () => {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? '');
    const slow = req.url?.startsWith('/slow');
    setTimeout(
      () => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<title>T${req.url}</title><h1>${req.url}</h1>`),
      slow ? 2500 : 0,
    );
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const l = await launch(makeSandbox(), { PURPLEFLOW_CHAT_BROWSER: 'on' });
  try {
    const page = l.page;
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await page.locator('.chat-compose textarea').fill('Привет');
    await page.keyboard.press('Enter');
    await page.locator('.chat-msg.is-assistant').waitFor();
    await page.getByRole('button', { name: 'Браузер', exact: true }).first().click();
    const side = page.locator('.chat-panes > .chat-side-body:not([hidden])');
    // Браузер без вкладок — обычная строка браузера и пустая «Новая вкладка», без webview.
    const tabs = side.getByRole('tab');
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toContainText('Новая вкладка');
    await expect(page.locator('.chatweb-layer')).toHaveCount(0);
    await side.locator('.browser-address input').fill(`127.0.0.1:${port}/a`);
    await side.locator('.browser-address input').press('Enter');
    await expect(tabs.first()).toContainText('T/a');
    // Страница — в webview слоя окна, ровно над местом в панели.
    const view = page.locator('.chatweb-layer.is-shown webview:not(.is-hidden)');
    await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.getURL())).toContain('/a');
    // Панель может ещё выезжать — ждём, пока слой встанет ровно на место.
    const slotWidth = async () => Math.round((await side.locator('.chatweb-slot').boundingBox())!.width);
    await expect
      .poll(async () => {
        const slot = (await side.locator('.chatweb-slot').boundingBox())!;
        const layer = (await page.locator('.chatweb-layer.is-shown').boundingBox())!;
        return Math.abs(slot.x - layer.x) + Math.abs(slot.y - layer.y) + Math.abs(slot.width - layer.width);
      })
      .toBeLessThan(2);

    // Размер страницы на выбор: «Телефон» — настоящие 390 пикселей и мобильный user agent, «По панели» — обратно.
    const sizeBtn = side.getByRole('button', { name: 'Размер страницы' });
    await sizeBtn.click();
    await page.getByRole('menuitemradio', { name: /Телефон/ }).click();
    await expect(sizeBtn).toContainText('390×844');
    await expect
      .poll(() =>
        view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('innerWidth + "|" + navigator.userAgent.includes("iPhone")')),
      )
      .toBe('390|true');
    await sizeBtn.click();
    await page.getByRole('menuitemradio', { name: /По панели/ }).click();
    await expect(sizeBtn).not.toContainText('×');
    await expect
      .poll(() =>
        view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('innerWidth + "|" + navigator.userAgent.includes("iPhone")')),
      )
      .toBe(`${await slotWidth()}|false`);

    // Инструменты разработчика страницы: кнопка открывает DevTools вкладки и закрывает их.
    const devtools = side.getByRole('button', { name: 'Инструменты разработчика' });
    await devtools.click();
    await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.isDevToolsOpened())).toBe(true);
    await devtools.click();
    await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.isDevToolsOpened())).toBe(false);

    // Медленная страница во второй вкладке: индикатор — только у неё.
    await side.getByRole('button', { name: 'Новая вкладка' }).click();
    await side.locator('.browser-address input').fill(`127.0.0.1:${port}/slow`);
    await side.locator('.browser-address input').press('Enter');
    await expect(tabs).toHaveCount(2);
    await expect(side.getByRole('progressbar')).toHaveCount(1);
    await expect(tabs.nth(1).locator('.spinner')).toHaveCount(1);
    await tabs.first().click();
    await expect(side.getByRole('progressbar')).toHaveCount(0);
    await expect(tabs.nth(1).locator('.spinner')).toHaveCount(1);
    await expect(tabs.nth(1)).toContainText('T/slow', { timeout: 10_000 });
    await expect(tabs.nth(1).locator('.spinner')).toHaveCount(0);

    // Панель закрыли и открыли — страницы не перезагружались.
    const before = hits.length;
    await page.getByRole('button', { name: 'Браузер', exact: true }).first().click();
    await expect(page.locator('.chatweb-layer.is-shown')).toHaveCount(0);
    await page.getByRole('button', { name: 'Браузер', exact: true }).first().click();
    await expect(page.locator('.chatweb-layer.is-shown')).toHaveCount(1);
    await expect(side.locator('.browser-address input')).toHaveValue(new RegExp(`${port}/a`));
    expect(hits.length).toBe(before);
  } finally {
    await quit(l);
    server.close();
  }
});

test('браузер чата: набор правок — указал элемент, написал правку, ещё один — и всё агенту одним сообщением', async () => {
  const server = http.createServer((_req, res) =>
    res
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(
        `<title>Shop</title><body style="padding:40px"><h1>Лучшие курсы по программированию</h1><button class="buy" style="padding:12px">Купить курс</button></body>`,
      ),
  );
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const box = makeSandbox();
  const l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
  try {
    const page = l.page;
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await page.locator('.chat-compose textarea').fill('Привет');
    await page.keyboard.press('Enter');
    await page.locator('.chat-msg.is-assistant').waitFor();
    await page.getByRole('button', { name: 'Браузер', exact: true }).first().click();
    const side = page.locator('.chat-panes > .chat-side-body:not([hidden])');
    await side.locator('.browser-address input').fill(`127.0.0.1:${port}/`);
    await side.locator('.browser-address input').press('Enter');
    const view = page.locator('.chatweb-layer.is-shown webview:not(.is-hidden)');
    await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.getTitle())).toBe('Shop');
    // Набранное в поле чата набор правок не трогает.
    await page.locator('.chat-compose textarea').fill('черновик');

    const pick = async (sel: string) => {
      await expect(side.locator('.browser-pick-hint')).toHaveCount(1);
      // Подсказка — сразу, а скрипт выбора в странице подключается чуть позже.
      await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('Boolean(window.__pfPick)'))).toBe(true);
      const at = await view.evaluate(
        (w: Electron.WebviewTag, s: string) =>
          w.executeJavaScript(
            `(() => { const r = document.querySelector(${JSON.stringify(s)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
          ) as Promise<{ x: number; y: number }>,
        sel,
      );
      // Мышь — прямо в страницу: клик мышью окна до гостевой страницы webview в тесте доходит не всегда.
      await view.evaluate(async (w: Electron.WebviewTag, p: { x: number; y: number }) => {
        const x = Math.round(p.x);
        const y = Math.round(p.y);
        w.sendInputEvent({ type: 'mouseMove', x, y });
        await new Promise((r) => setTimeout(r, 50));
        w.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        w.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      }, at);
    };
    await side.getByRole('button', { name: 'Указать элемент' }).click();
    await pick('h1');
    // У элемента — окно правки, как замечание к строке в ревью; курсор сразу в нём.
    const pop = page.getByRole('dialog', { name: 'Правка элемента' });
    await expect(pop.locator('.msg-chip')).toHaveText(/Заголовок «Лучшие курсы по…»/);
    const h1 = await view.evaluate((w: Electron.WebviewTag) =>
      w.executeJavaScript('document.querySelector("h1").getBoundingClientRect().bottom'),
    );
    const vb = (await view.boundingBox())!;
    // Окно «всплывает» — ждём, пока встанет на место: сразу под элементом.
    await expect.poll(async () => Math.abs((await pop.boundingBox())!.y - (vb.y + h1 + 8))).toBeLessThan(4);
    await expect(pop.getByLabel('Что поменять')).toBeFocused();
    await page.keyboard.type('сделай крупнее');
    // Enter — правка добавлена, и сразу выбор следующего элемента.
    await page.keyboard.press('Enter');
    await expect(pop).toHaveCount(0);
    await pick('button');
    await expect(pop.locator('.msg-chip')).toHaveText(/Кнопка «Купить курс»/);
    await expect(pop.getByLabel('Что поменять')).toBeFocused();
    await page.keyboard.type('сделай зелёной');
    await page.keyboard.press('Enter');
    // Снова идёт выбор; кнопка «Указать элемент» его выключает.
    await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('Boolean(window.__pfPick)'))).toBe(true);
    await side.getByRole('button', { name: 'Указать элемент' }).click();
    await expect(side.locator('.browser-pick-hint')).toHaveCount(0);
    // Выбранные элементы отмечены на странице номерами.
    await expect
      .poll(() => view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('document.querySelectorAll("body > *").length')))
      .toBeGreaterThan(0);
    await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('Boolean(window.__pfMarks)'))).toBe(true);

    // Внизу — только счётчик и «Отправить»; список — по «Показать», правку там можно поправить.
    const tray = side.getByRole('region', { name: 'Набор правок' });
    await expect(tray.locator('.pick-edits-count')).toHaveText('2');
    await expect(tray.locator('li')).toHaveCount(0);
    await tray.getByRole('button', { name: /Показать/ }).click();
    await expect(tray.locator('.msg-chip')).toHaveText([/Заголовок «Лучшие курсы по…»/, /Кнопка «Купить курс»/]);
    await expect(tray.getByLabel('Правка 2')).toHaveValue('сделай зелёной');

    await tray.getByRole('button', { name: 'Отправить', exact: true }).click();
    await expect(tray).toHaveCount(0);
    const msg = page.locator('.chat-msg.is-user').last();
    await expect(msg).toContainText('Правки на странице:');
    await expect(msg.locator('.msg-chip.is-pick')).toHaveText([/Заголовок «Лучшие курсы по…»/, /Кнопка «Купить курс»/]);
    await expect(page.locator('.chat-compose textarea')).toHaveValue('черновик');
    // Агенту — правки и полные описания элементов.
    await expect
      .poll(
        () =>
          box
            .calls()
            .map((c) => c.prompt)
            .find((p) => p.includes('Правки на странице')) ?? '',
      )
      .toMatch(
        /1\. ⌖Заголовок «Лучшие курсы по…» — сделай крупнее[\s\S]*2\. ⌖Кнопка «Купить курс» — сделай зелёной[\s\S]*селектор: button\.buy/,
      );
    await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('Boolean(window.__pfMarks)'))).toBe(false);
  } finally {
    await quit(l);
    server.close();
  }
});

test('браузер чата: куки и localStorage сайтов переживают перезапуск PurpleFlow', async () => {
  // /login ставит куку на месяц и пишет localStorage; любая страница показывает в заголовке, что сохранилось.
  const server = http.createServer((req, res) => {
    const head: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' };
    if (req.url === '/login') head['set-cookie'] = 'sid=abc; Max-Age=2592000; Path=/';
    res.writeHead(200, head).end(
      `<script>if (location.pathname === '/login') localStorage.setItem('token', 't1');
document.title = 'c=' + (document.cookie.includes('sid=abc') ? 1 : 0) + ' ls=' + (localStorage.getItem('token') || '-');</script>`,
    );
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const box = makeSandbox();
  const open = async (l: Awaited<ReturnType<typeof launch>>, url: string) => {
    const page = l.page;
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await page.locator('.chat-compose textarea').fill('Привет');
    await page.keyboard.press('Enter');
    await page.locator('.chat-msg.is-assistant').last().waitFor();
    await page.getByRole('button', { name: 'Браузер', exact: true }).first().click();
    const side = page.locator('.chat-panes > .chat-side-body:not([hidden])');
    await side.locator('.browser-address input').fill(url);
    await side.locator('.browser-address input').press('Enter');
    return page.locator('.chatweb-layer.is-shown webview:not(.is-hidden)');
  };
  let l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
  try {
    const view = await open(l, `127.0.0.1:${port}/login`);
    await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.getTitle())).toBe('c=1 ls=t1');
    await quit(l);
    l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
    const again = await open(l, `127.0.0.1:${port}/home`);
    await expect.poll(() => again.evaluate((w: Electron.WebviewTag) => w.getTitle())).toBe('c=1 ls=t1');
  } finally {
    await quit(l);
    server.close();
  }
});

test('браузер чата: агент подключился заранее (пустая вкладка моста) — панель не открывается, перешёл на адрес — открывается', async () => {
  const server = http.createServer((_q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end('<title>Agent</title>'));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const box = makeSandbox();
  const l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
  try {
    const page = l.page;
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await page.locator('.chat-compose textarea').fill('Поправь страницу входа');
    await page.keyboard.press('Enter');
    await page.locator('.chat-msg.is-assistant').waitFor();
    const findChat = (dir: string): string | null => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
          const r = findChat(p);
          if (r) return r;
        } else if (path.basename(dir) === 'chats' && e.name.endsWith('.json')) return e.name.slice(0, -5);
      }
      return null;
    };
    const chatId = findChat(box.profile)!;
    expect(chatId).toBeTruthy();
    // Так мост открывает вкладку, когда pw агента подключается, а вкладок ещё нет.
    await l.app.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.getAllWindows()[0].webContents.send('chatweb:open', id, 'about:blank', 'req-1');
    }, chatId);
    const layer = page.locator('.chatweb-layer webview');
    await expect(layer).toHaveCount(1);
    await page.waitForTimeout(500);
    await expect(page.locator('.chat-side .browser')).toHaveCount(0);
    // Агент перешёл на страницу — теперь показываем.
    await layer.evaluate((w: Electron.WebviewTag, url: string) => w.loadURL(url), `http://127.0.0.1:${port}/`);
    await expect(page.locator('.chat-side .browser')).toHaveCount(1);
    await expect(page.locator('.chat-side .browser-address input')).toHaveValue(new RegExp(`${port}`));
  } finally {
    await quit(l);
    server.close();
  }
});

// С настоящим Playwright CLI (npx скачивает его при первом запуске — долго): PURPLEFLOW_E2E_PW=1.
test('браузер чата: агент через pw видит и ведёт те же вкладки, что человек', async () => {
  test.skip(!process.env.PURPLEFLOW_E2E_PW, 'нужен Playwright CLI из npx: PURPLEFLOW_E2E_PW=1');
  test.setTimeout(240_000);
  const server = http.createServer((req, res) => {
    res
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(
        `<title>T${req.url}</title><h1 style="font-size:60px">${req.url}</h1><button onclick="this.textContent='нажато'">Кнопка</button><input placeholder="поле">`,
      );
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const box = makeSandbox();
  const l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
  const pw = async (...a: string[]) => {
    const t = Date.now();
    try {
      const r = await promisify(execFile)(findPw(box.root)!, a, { timeout: 30_000 });
      return `[${Date.now() - t}ms] ${r.stdout}`;
    } catch (e) {
      return `[ERR ${Date.now() - t}ms] ${(e as { stdout?: string }).stdout} ${(e as Error).message}`;
    }
  };
  try {
    const page = l.page;
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await page.locator('.chat-compose textarea').fill('открой сайт');
    await page.keyboard.press('Enter');
    await page.locator('.chat-msg.is-assistant').waitFor({ timeout: 180_000 });
    await expect.poll(() => Boolean(findPw(box.root)), { timeout: 30_000 }).toBe(true);
    const side = page.locator('.chat-panes > .chat-side-body:not([hidden])');
    await expect(side.getByRole('tab')).toHaveCount(1, { timeout: 30_000 });
    // Агент сразу открывает свою вкладку — пустая заглушка, открытая под подключение, закрывается.
    expect(await pw('tab-new', `http://127.0.0.1:${port}/start`)).not.toContain('[ERR');
    await expect(side.locator('.browser-address input')).toHaveValue(new RegExp(`${port}/start`));
    await expect(side.getByRole('tab')).toHaveCount(1);
    await expect(side.getByRole('tab', { name: /about:blank/ })).toHaveCount(0);
    expect(await pw('goto', `http://127.0.0.1:${port}/a`)).not.toContain('[ERR');
    await expect(side.locator('.browser-address input')).toHaveValue(new RegExp(`${port}/a`));
    expect(await pw('tab-new', `http://127.0.0.1:${port}/b`)).not.toContain('[ERR');
    await expect(side.getByRole('tab')).toHaveCount(2);
    await expect(side.locator('.browser-address input')).toHaveValue(new RegExp(`${port}/b`));
    expect(await pw('click', 'e3')).not.toContain('[ERR');
    expect(await pw('fill', 'e4', 'привет')).not.toContain('[ERR');
    expect(await pw('eval', 'document.querySelector("button").textContent + "|" + document.querySelector("input").value')).toContain(
      'нажато|привет',
    );
    // Человек открывает свою вкладку и кликает мышью — агент это видит.
    await side.getByRole('button', { name: 'Новая вкладка' }).click();
    await side.locator('.browser-address input').fill(`127.0.0.1:${port}/c`);
    await side.locator('.browser-address input').press('Enter');
    await expect(side.getByRole('tab')).toHaveCount(3);
    await expect(side.getByRole('tab').nth(2)).toContainText('T/c');
    expect(await pw('tab-list')).toContain(`${port}/c`);
    expect(await pw('tab-select', '2')).not.toContain('[ERR');
    // Центр кнопки в странице — от агента; клик — мышью человека по webview в панели.
    const [bx, by] = JSON.parse(
      /"(\[[\d.,]+\])"/.exec(
        await pw(
          'eval',
          'JSON.stringify((({x, y, width, height}) => [x + width / 2, y + height / 2])(document.querySelector("button").getBoundingClientRect()))',
        ),
      )![1],
    ) as number[];
    const slot = (await side.locator('.chatweb-slot').boundingBox())!;
    await page.mouse.click(slot.x + bx, slot.y + by);
    expect(await pw('eval', 'document.querySelector("button").textContent')).toContain('нажато');
    // Агент закрывает свою вкладку.
    expect(await pw('tab-close', '1')).not.toContain('[ERR');
    await expect(side.getByRole('tab')).toHaveCount(2);
    // Сессия Playwright умерла (сокет пропал — её процесс выходит сам): следующая команда pw подключается заново,
    // вкладки окна на месте, агент продолжает без «is not open».
    const socks = path.join(box.root, 's', 'cli');
    for (const f of fs.readdirSync(socks)) fs.rmSync(path.join(socks, f), { force: true });
    await expect.poll(async () => pw('tab-list'), { timeout: 30_000 }).toContain(`${port}/c`);
    const healed = await pw('tab-list');
    expect(healed).not.toContain('is not open');
    await expect(side.getByRole('tab')).toHaveCount(2);
    // Новая сессия начинает с какой-то из вкладок — агент выбирает нужную, как после любого переподключения.
    const idx = healed
      .split('\n')
      .find((l) => l.includes(`${port}/c`))
      ?.match(/^\s*-?\s*(\d+)/)?.[1];
    expect(idx, healed).toBeTruthy();
    expect(await pw('tab-select', idx!)).not.toContain('[ERR');
    // Панель закрыта — страницы живы, агент работает и делает снимок.
    await page.getByRole('button', { name: 'Браузер', exact: true }).first().click();
    await expect(page.locator('.chatweb-layer.is-shown')).toHaveCount(0);
    expect(await pw('goto', `http://127.0.0.1:${port}/d`)).not.toContain('[ERR');
    expect(await pw('screenshot', '--filename', 'hidden.png')).not.toContain('[ERR');
    // Вернулись — страница та же, без перезагрузки.
    await page.getByRole('button', { name: 'Браузер', exact: true }).first().click();
    await expect(side.locator('.browser-address input')).toHaveValue(new RegExp(`${port}/d`));
    // pw resize: страница получает настоящий размер, в панели — уменьшенная целиком; клик человека попадает куда надо.
    await pw('goto', `http://127.0.0.1:${port}/r`);
    expect(await pw('resize', '390', '844')).not.toContain('[ERR');
    await expect(side.getByRole('button', { name: 'Размер страницы' })).toContainText('390×844');
    expect(await pw('eval', 'innerWidth + "x" + innerHeight')).toContain('390x844');
    const view = page.locator('.chatweb-layer.is-shown webview:not(.is-hidden)');
    const [rx, ry] = JSON.parse(
      /"(\[[\d.,]+\])"/.exec(
        await pw(
          'eval',
          'JSON.stringify((({x, y, width, height}) => [x + width / 2, y + height / 2])(document.querySelector("button").getBoundingClientRect()))',
        ),
      )![1],
    ) as number[];
    const vb = (await view.boundingBox())!;
    const scale = vb.width / 390;
    expect(scale).toBeLessThan(1);
    await page.mouse.click(vb.x + rx * scale, vb.y + ry * scale);
    expect(await pw('eval', 'document.querySelector("button").textContent')).toContain('нажато');
    // «По панели» в меню размера возвращает размер панели.
    await side.getByRole('button', { name: 'Размер страницы' }).click();
    await page.getByRole('menuitemradio', { name: /По панели/ }).click();
    await expect(side.getByRole('button', { name: 'Размер страницы' })).not.toContainText('×');
    const slotBox = (await side.locator('.chatweb-slot').boundingBox())!;
    expect(await pw('eval', 'innerWidth')).toContain(String(Math.round(slotBox.width)));
    // Закрыли браузер, ушли в другой чат и вернулись — панель так и закрыта: вкладки агента открывались раньше,
    // новыми они не стали.
    await page.getByRole('button', { name: 'Браузер', exact: true }).first().click();
    await expect(page.locator('.chatweb-layer.is-shown')).toHaveCount(0);
    await page.getByRole('button', { name: 'Создать', exact: true }).first().click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await page.locator('.chat-compose textarea').fill('второй чат');
    await page.keyboard.press('Enter');
    await page.locator('.chat-msg.is-assistant').waitFor({ timeout: 180_000 });
    await page
      .getByRole('navigation', { name: 'История' })
      .getByText(/открой сайт/i)
      .first()
      .click();
    await expect(page.locator('.chat-msg.is-user').first()).toContainText('открой сайт');
    await page.waitForTimeout(500);
    await expect(page.locator('.chatweb-layer.is-shown')).toHaveCount(0);
    await page.getByRole('button', { name: 'Браузер', exact: true }).first().click();
    // Новое подключение к мосту (pw переподключился) вытесняет прежнее и видит те же вкладки.
    const daemons = (await promisify(execFile)('ps', ['-axo', 'command'])).stdout;
    const ep = /--cdp=(ws:\/\/127\.0\.0\.1:\d+\/cdp\/\S+)/.exec(daemons)![1];
    const again = await chromium.connectOverCDP(ep);
    await expect.poll(() => again.contexts()[0].pages().length).toBe(2);
    const last = again.contexts()[0].pages()[1];
    await last.goto(`http://127.0.0.1:${port}/e`);
    await expect(side.locator('.browser-address input')).toHaveValue(new RegExp(`${port}/e`));
    await again.close();
  } finally {
    await quit(l);
    server.close();
  }
});

// Визуальная проверка задачи с настоящим pw: агент работает во вкладке окна (своя сессия прогона), человек видит её
// на экране задачи, размер агента — в кнопке размера; после стадии вкладки закрываются. PURPLEFLOW_E2E_PW=1.
test('браузер чата: data:-адрес от агента не роняет приложение — страница открывается по http моста', async () => {
  test.skip(!process.env.PURPLEFLOW_E2E_PW, 'нужен Playwright CLI из npx: PURPLEFLOW_E2E_PW=1');
  test.setTimeout(240_000);
  const box = makeSandbox();
  const l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
  const pw = async (...a: string[]) => {
    try {
      return (await promisify(execFile)(findPw(box.root)!, a, { timeout: 30_000 })).stdout;
    } catch (e) {
      return `[ERR] ${(e as { stdout?: string }).stdout} ${(e as Error).message}`;
    }
  };
  try {
    const page = l.page;
    await page.getByRole('button', { name: 'Создать', exact: true }).click();
    await page.getByRole('menuitem', { name: /Чат/ }).click();
    await page.locator('.chat-compose textarea').fill('открой страницу');
    await page.keyboard.press('Enter');
    await page.locator('.chat-msg.is-assistant').waitFor({ timeout: 180_000 });
    await expect.poll(() => Boolean(findPw(box.root)), { timeout: 30_000 }).toBe(true);
    // Так агенты смотрят свою HTML-страницу (file: CLI не пускает). Раньше <webview> на data: ронял главный процесс.
    const html = '<!doctype html><title>График</title><h1 id="h">Продажи тарифов</h1>';
    const url = `data:text/html;base64,${Buffer.from(html).toString('base64')}`;
    expect(await pw('tab-new', url)).not.toContain('[ERR');
    expect(await pw('eval', 'document.title + "|" + document.getElementById("h").textContent + "|" + location.protocol')).toContain(
      'График|Продажи тарифов|http:',
    );
    expect(await pw('goto', `data:text/html,${encodeURIComponent('<title>Второй</title><p>ок</p>')}`)).not.toContain('[ERR');
    expect(await pw('eval', 'document.title')).toContain('Второй');
    expect(await l.app.evaluate(() => process.pid)).toBeGreaterThan(0);
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
  }
});

test('визуальная проверка: браузер агента — живая вкладка на экране задачи', async () => {
  test.skip(!process.env.PURPLEFLOW_E2E_PW, 'нужен Playwright CLI из npx: PURPLEFLOW_E2E_PW=1');
  test.setTimeout(300_000);
  const box = makeSandbox();
  const pwLog = path.join(box.root, 'pw.log');
  const l = await launch(box, { PURPLEFLOW_CHAT_BROWSER: 'on' });
  try {
    const page = l.page;
    const task = 'Добавь функцию mul в src/math.js ДЕРЖИ_БРАУЗЕР';
    await page.evaluate(
      ({ repo, task }) =>
        (window as unknown as { purpleflow: { core: { dispatch: (c: unknown) => Promise<unknown> } } }).purpleflow.core.dispatch({
          type: 'run.start',
          input: {
            projectPath: repo,
            task,
            testCommand: '',
            mode: 'quick',
            visual: true,
            runCommand: `node -e "require('http').createServer((q,s)=>s.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end('<title>Калькулятор</title><h1>Калькулятор</h1>')).listen({port})"`,
            appUrl: 'http://127.0.0.1:{port}',
          },
        }),
      { repo: box.repo, task },
    );
    await page.getByText(task).first().click();
    await page.getByRole('tab', { name: /Браузер/ }).click();
    // Страница приложения — в webview слоя окна, а не трансляцией.
    const view = page.locator('.chatweb-layer.is-shown webview:not(.is-hidden)');
    await expect
      .poll(() => view.evaluate((w: Electron.WebviewTag) => w.getTitle()).catch(() => ''), { timeout: 180_000 })
      .toBe('Калькулятор');
    expect(await view.getAttribute('partition')).toMatch(/^purpleflow-run-/);
    // Агент задал телефонную ширину — она в кнопке размера и у самой страницы.
    await expect(page.getByRole('button', { name: 'Размер страницы' })).toContainText('390×844', { timeout: 30_000 });
    await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('innerWidth'))).toBe(390);
    // Стадия кончилась — вкладки прогона закрыты, скриншот агента сохранён.
    await expect(page.locator('.chatweb-layer')).toHaveCount(0, { timeout: 60_000 });
    const log = fs.readFileSync(pwLog, 'utf8');
    expect(log).not.toContain('ERR');
    expect(log).toContain('mobile.png');
  } finally {
    await quit(l);
  }
});
