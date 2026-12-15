import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { launch, makeSandbox, quit } from './harness';

// Правая панель чата делится на две половины: свой инструмент в каждой. Инструменты раскладываются по ячейкам,
// а не переезжают — терминал не теряет вывод, страница в браузере не перезагружается.
test('панель чата: два инструмента рядом — открыть рядом, строками и столбцами, сменить, закрыть половину', async () => {
  const server = http.createServer((_q, r) =>
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<title>Split</title><h1>Страница</h1>'),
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
    const rail = page.getByRole('navigation', { name: 'Вкладки панели' });
    const side = page.locator('section.chat-side');

    // Терминал с выводом — по нему видно, что при смене раскладки он не перезапускается.
    await rail.getByRole('button', { name: 'Терминал' }).click();
    const term = page.locator('.term-host:visible .xterm');
    await term.waitFor();
    await term.click();
    await page.keyboard.type('echo split-$((20+1))');
    await page.keyboard.press('Enter');
    const termText = () => page.locator('.term-host:visible .xterm-rows').innerText();
    await expect.poll(termText, { timeout: 20_000 }).toContain('split-21');

    // «Открыть рядом» — вторая половина с выбранным инструментом, столбцами; оба значка выбраны.
    await side.getByRole('button', { name: 'Открыть рядом' }).click();
    await page.getByRole('menuitem', { name: /^Браузер/ }).click();
    await expect(side).toHaveClass(/is-split/);
    await expect(side).toHaveClass(/is-row/);
    await expect(rail.getByRole('button', { name: 'Терминал' })).toHaveAttribute('aria-pressed', 'true');
    await expect(rail.getByRole('button', { name: 'Браузер', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(termText).toContain('split-21');

    // Страница в браузере второй половины; метка в ней покажет, перезагружалась ли она.
    await side.locator('.browser-address input').fill(`127.0.0.1:${port}/`);
    await side.locator('.browser-address input').press('Enter');
    const view = page.locator('.chatweb-layer.is-shown webview:not(.is-hidden)');
    await expect.poll(() => view.evaluate((w: Electron.WebviewTag) => w.getTitle())).toBe('Split');
    await view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('window.__kept = 1'));

    // Половины рядом: терминал слева, браузер справа, страница — над своей половиной.
    const cells = async () => {
      const t = (await page.locator('.chat-side-body:not([hidden]):has(.term-host)').boundingBox())!;
      const b = (await page.locator('.chat-side-body:not([hidden]):has(.browser-address)').boundingBox())!;
      const w = (await view.boundingBox())!;
      return { t, b, w };
    };
    let c = await cells();
    expect(c.t.x + c.t.width).toBeLessThanOrEqual(c.b.x);
    expect(c.w.x).toBeGreaterThanOrEqual(c.b.x - 1);
    expect(c.w.x + c.w.width).toBeLessThanOrEqual(c.b.x + c.b.width + 1);

    // Строками: браузер под терминалом; страница та же (не перезагружалась), терминал с выводом.
    await side.getByRole('button', { name: 'Расположить строками' }).click();
    await expect(side).toHaveClass(/is-col/);
    await expect
      .poll(async () => {
        c = await cells();
        return c.t.y + c.t.height <= c.b.y && c.w.y >= c.b.y - 1;
      })
      .toBe(true);
    expect(await view.evaluate((w: Electron.WebviewTag) => w.executeJavaScript('window.__kept'))).toBe(1);
    await expect.poll(termText).toContain('split-21');

    // Название половины — меню: сменить инструмент в ней (терминал → «Сессия»).
    await side.locator('.chat-side-head', { hasText: 'Терминал' }).getByRole('button', { name: 'Сменить инструмент' }).click();
    await page.getByRole('menuitem', { name: /^Сессия/ }).click();
    await expect(side.locator('.chat-side-head', { hasText: 'Сессия' })).toBeVisible();
    await expect(page.locator('.term-host:visible')).toHaveCount(0);
    await expect(rail.getByRole('button', { name: 'Терминал' })).toHaveAttribute('aria-pressed', 'false');

    // Значок открытого инструмента закрывает его половину; ⌥-клик — открыть рядом снова.
    await rail.getByRole('button', { name: 'Браузер', exact: true }).click();
    await expect(side).not.toHaveClass(/is-split/);
    await rail.getByRole('button', { name: 'Терминал' }).click({ modifiers: ['Alt'] });
    await expect(side).toHaveClass(/is-split/);
    await expect.poll(termText).toContain('split-21');

    // Крестик половины закрывает её; остаётся вторая.
    await side.locator('.chat-side-head', { hasText: 'Сессия' }).getByRole('button', { name: 'Закрыть половину' }).click();
    await expect(side).not.toHaveClass(/is-split/);
    await expect(side.locator('.chat-side-head', { hasText: 'Терминал' })).toBeVisible();
    expect(l.errors).toEqual([]);
  } finally {
    await quit(l);
    server.close();
    box.cleanup();
  }
});
